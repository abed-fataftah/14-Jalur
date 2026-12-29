-- Spec 0010, build step 2: every way a spot opens, and passing on. The admin
-- actions, an expired hold, an undo and a game edit all end with
-- app.fill_waitlist, and the minute tick sweeps what time alone changes:
-- offers that ran out, messages that failed, keeper opening, the rush window
-- and kickoff.

-- ---------------------------------------------------------------------------
-- 1. The sweep never waits for a game
-- ---------------------------------------------------------------------------
-- The same rows in the same order as app.lock_game, or nothing at all when
-- one is busy. The tick is one transaction that may already hold a club's
-- money lock, so waiting here could deadlock with a booking.
create function app.try_lock_game(p_game_id uuid)
returns public.games
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_series_id uuid;
  v_game      public.games;
begin
  select series_id into v_series_id from public.games where id = p_game_id;
  if not found then
    return null;
  end if;
  if v_series_id is not null then
    perform 1 from public.game_series where id = v_series_id for update skip locked;
    if not found then
      return null;
    end if;
  end if;
  select * into v_game from public.games where id = p_game_id for update skip locked;
  if v_game.id is null then
    return null;
  end if;
  if v_game.series_id is not null and v_game.series_id is distinct from v_series_id then
    perform 1 from public.game_series where id = v_game.series_id for update skip locked;
    if not found then
      return null;
    end if;
  end if;
  return v_game;
end;
$$;

-- Ends every waiting place of a game as closed, offers taken back silently.
-- Returns the people who were waiting, in queue order.
create function app.close_waitlist(p_game_id uuid, p_now timestamptz)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_people uuid[];
  v_offer  uuid;
begin
  v_people := array(
    select r.person_id from app.waitlist_ranks(p_game_id) r order by r.rank
  );
  for v_offer in
    select o.id from public.waitlist_offers o
     where o.game_id = p_game_id and o.status = 'live'
     order by o.id
  loop
    perform app.withdraw_offer(v_offer, false, false, p_now);
  end loop;
  update public.waitlist_entries
     set status = 'closed', ended_at = p_now
   where game_id = p_game_id and status = 'waiting';
  return v_people;
end;
$$;

create function app.waitlist_sweep(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid;
  v_game   public.games;
  v_entry  record;
  v_told   jsonb;
begin
  -- Games still to play: someone waits, and a spot or an offer may need work.
  for v_id in
    select g.id
      from public.games g
     where g.status = 'open'
       and g.starts_at > p_now
       and exists (
         select 1 from public.waitlist_entries e where e.game_id = g.id and e.status = 'waiting'
       )
       and (
         exists (
           select 1 from public.waitlist_offers o where o.game_id = g.id and o.status = 'live'
         )
         or exists (
           select 1 from public.spots s
            where s.game_id = g.id and s.status = 'open' and not app.spot_held(s.id)
         )
       )
     order by g.starts_at, g.id
  loop
    begin
      v_game := app.try_lock_game(v_id);
      if v_game.id is not null then
        perform app.fill_waitlist(v_id, p_now);
      end if;
    exception when others then
      raise warning 'app.waitlist_sweep fill failed for %: %', v_id, sqlerrm;
    end;
  end loop;

  -- Games that started, or ended another way, with someone still waiting.
  for v_id in
    select distinct g.id
      from public.waitlist_entries e
      join public.games g on g.id = e.game_id
     where e.status = 'waiting' and (g.status <> 'open' or g.starts_at <= p_now)
     order by g.id
  loop
    begin
      v_game := app.try_lock_game(v_id);
      if v_game.id is null or (v_game.status = 'open' and v_game.starts_at > p_now) then
        continue;
      end if;
      select jsonb_agg(jsonb_build_object('entry_id', r.entry_id, 'person_id', r.person_id)
                       order by r.rank)
        into v_told
        from app.waitlist_ranks(v_id) r;
      perform app.close_waitlist(v_id, p_now);
      if v_game.status = 'open' then
        for v_entry in
          select (t ->> 'entry_id')::uuid as entry_id, (t ->> 'person_id')::uuid as person_id
            from jsonb_array_elements(coalesce(v_told, '[]'::jsonb)) as t
        loop
          perform app.notify(
            app.system_actor(), v_game.club_id, 'waitlist_not_filled', v_entry.person_id,
            v_id, null, null, null,
            app.notice_game_values(v_game),
            'waitlist_not_filled:' || v_entry.entry_id::text,
            true
          );
        end loop;
      end if;
      perform app.signal_game(v_id);
    exception when others then
      raise warning 'app.waitlist_sweep close failed for %: %', v_id, sqlerrm;
    end;
  end loop;
end;
$$;

create or replace function app.tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job      public.jobs;
  v_error    text;
  v_base_url text;
  v_secret   text;
  v_bypass   text;
  v_headers  jsonb;
begin
  -- 1. Pure data work, done right here with a system actor.
  for v_job in
    select *
      from public.jobs
     where runner = 'database'
       and status = 'due'
       and due_at <= now()
     order by due_at
     limit 200
       for update skip locked
  loop
    begin
      perform app.run_database_job(v_job);
      update public.jobs
         set status = 'done', tries = tries + 1, finished_at = now(), last_error = null
       where id = v_job.id;
    exception when others then
      v_error := left(sqlerrm, 500);
      update public.jobs
         set tries = tries + 1,
             last_error = v_error,
             status = case when tries + 1 >= app.job_max_tries() then 'failed' else 'due' end,
             finished_at = case when tries + 1 >= app.job_max_tries() then now() else null end
       where id = v_job.id;
    end;
  end loop;

  -- 2. Weekly games (spec 0005): open each series' next game.
  perform app.open_series_games();

  -- 3. Notices (spec 0009): the sweep. An error here is logged and never
  -- stops the rest of the tick.
  begin
    perform app.notice_sweep(now());
  exception when others then
    raise warning 'app.notice_sweep failed: %', sqlerrm;
  end;

  -- 4. The waitlist (spec 0010), in its own block for the same reason.
  begin
    perform app.waitlist_sweep(now());
  exception when others then
    raise warning 'app.waitlist_sweep failed: %', sqlerrm;
  end;

  -- 5. Work that touches the outside world: wake the app, which claims it.
  if not exists (
    select 1
      from public.jobs
     where runner = 'app'
       and (
         (status = 'due' and due_at <= now())
         or (status = 'running' and lease_until < now())
       )
  ) then
    return;
  end if;

  select decrypted_secret into v_base_url from vault.decrypted_secrets where name = 'app_base_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'jobs_secret';
  select decrypted_secret into v_bypass from vault.decrypted_secrets where name = 'vercel_bypass_secret';

  if v_base_url is null or v_secret is null then
    raise warning 'app.tick: app_base_url or jobs_secret is missing from Vault, jobs call skipped';
    return;
  end if;

  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'Authorization', 'Bearer ' || v_secret
  );
  if v_bypass is not null then
    v_headers := v_headers || jsonb_build_object('x-vercel-protection-bypass', v_bypass);
  end if;

  perform net.http_post(
    url := rtrim(v_base_url, '/') || '/api/jobs/run',
    body := '{}'::jsonb,
    headers := v_headers,
    timeout_milliseconds := 30000
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. Offers on a spot someone else needs
-- ---------------------------------------------------------------------------
-- An admin or an undo put a person on this spot. An offer it held for someone
-- else moves to another free spot or is taken back. Call it once the spot the
-- person left (if any) is free, so the offer can move there.
create function app.take_back_offer(p_spot_id uuid, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer uuid;
begin
  select o.id into v_offer
    from public.waitlist_offers o where o.spot_id = p_spot_id and o.status = 'live';
  if v_offer is not null then
    perform app.withdraw_offer(v_offer, true, true, p_now);
  end if;
end;
$$;

-- An admin takes an offered spot only by naming the offer they saw (AC-21).
create function app.require_expected_offer(
  p_spot_id uuid, p_person_id uuid, p_expected_offer_id uuid
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if app.offered_to_other(p_spot_id, p_person_id) and not exists (
    select 1 from public.waitlist_offers o
     where o.spot_id = p_spot_id and o.status = 'live' and o.id = p_expected_offer_id
  ) then
    raise exception using errcode = 'P0001', message = 'spot_offered';
  end if;
end;
$$;

drop function api.admin_add_booking(uuid, uuid, integer, uuid, text, text);
drop function app.admin_add_booking(app.actor, uuid, uuid, integer, uuid, text, text);
create or replace function app.admin_add_booking(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_slot_no integer, p_person_id uuid, p_walk_up_name text, p_walk_up_phone text, p_expected_offer_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_name     text := btrim(coalesce(p_walk_up_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_walk_up_phone, '')), '');
  v_person   uuid;
  v_existing boolean := false;
  v_created  boolean := false;
  v_member   public.club_members;
  v_full     text;
  v_spot     public.spots;
  v_placed   record;
  v_waited   boolean;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_add_booking');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();

  -- Member checks: the actor's power, then the subject's member row.
  perform app.require_power(p_actor, v_game.club_id, 'bookings', p_person_id);

  if (p_person_id is null) = (p_walk_up_name is null) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_person_id is not null then
    v_person := app.resolve_person(p_person_id);
    select * into v_member
      from public.club_members
     where club_id = v_game.club_id and person_id = v_person;
    if v_member.id is null then
      raise exception using errcode = 'P0001', message = 'not_a_member';
    end if;
    perform app.require_active_row(v_member);
    v_existing := true;
  else
    if char_length(v_name) not between 1 and 40 then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    if v_phone is not null then
      if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
        raise exception using errcode = 'P0001', message = 'invalid_phone';
      end if;
      perform app.lock_phone(v_phone);
      select id into v_person from public.people where phone = v_phone;
      if v_person is not null then
        v_person := app.resolve_person(v_person);
        v_existing := true;
        select * into v_member
          from public.club_members
         where club_id = v_game.club_id and person_id = v_person;
        perform app.require_active_row(v_member);
      end if;
    end if;
  end if;

  perform app.require_admin_write(v_game, v_now);

  if v_existing and exists (
    select 1 from public.bookings
     where game_id = p_game_id and person_id = v_person and status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;

  v_spot := app.open_spot(p_game_id, p_slot_no);
  if app.spot_held(v_spot.id) then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;
  perform app.require_expected_offer(v_spot.id, v_person, p_expected_offer_id);

  -- The writes. A known person with no member row in the club gets one.
  if v_person is null then
    insert into public.people (full_name, phone)
    values (v_name, v_phone)
    returning id into v_person;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (v_game.club_id, v_person, 'player', 'walk_up', v_name, 'active');
    v_created := true;
  elsif v_member.id is null then
    select full_name into v_full from public.people where id = v_person;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (
      v_game.club_id, v_person, 'player', 'walk_up',
      left(btrim(coalesce(v_full, v_name)), 40), 'active'
    );
  end if;

  select * into v_placed from app.place_booking(p_actor, v_game, v_spot, v_person);
  -- Spec 0010 AC-16: a waiting person's place ends as booked.
  v_waited := app.end_waiting_as_booked(
    p_game_id, v_person, v_placed.booking_id, v_spot.id, 'app', v_now
  );
  perform app.signal_game(p_game_id);

  -- A walk up made here is part of this row, not a member_joined row.
  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_placed', p_request_id, v_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', v_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen,
      'from_waitlist', case when v_waited then true end
    )) || jsonb_build_object('walk_up_created', v_created),
    null, array[v_person]
  );

  -- Spec 0009 AC-1: after the activity row, in the same transaction.
  perform app.notify_booking_received(p_actor, v_placed.booking_id, v_activity);

  -- Spec 0010 AC-21: an offer to someone else moves on or is taken back.
  perform app.take_back_offer(v_spot.id, v_now);
  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'admin_add_booking',
    jsonb_build_object(
      'booking_id', v_placed.booking_id, 'person_id', v_person,
      'existing_person', v_existing, 'activity_id', v_activity
    )
  );
end;
$function$;

create function api.admin_add_booking(
  request_id uuid, game_id uuid, slot_no integer, person_id uuid default null,
  walk_up_name text default null, walk_up_phone text default null,
  expected_offer_id uuid default null
)
returns jsonb
language sql
set search_path = ''
as $$
  select app.admin_add_booking(
    app.current_actor(), request_id, game_id, slot_no, person_id, walk_up_name, walk_up_phone,
    expected_offer_id
  );
$$;

drop function api.admin_move_booking(uuid, uuid, integer, uuid);
drop function app.admin_move_booking(app.actor, uuid, uuid, integer, uuid);
create or replace function app.admin_move_booking(p_actor app.actor, p_request_id uuid, p_booking_id uuid, p_slot_no integer, p_expected_holder_booking_id uuid, p_expected_offer_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_seen     public.bookings;
  v_booking  public.bookings;
  v_holder   public.bookings;
  v_game     public.games;
  v_now      timestamptz;
  v_spot     public.spots;
  v_from     integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_move_booking');
  if v_result is not null then
    return v_result;
  end if;

  v_seen := app.find_admin_booking(p_booking_id);
  v_game := app.lock_game(v_seen.game_id);
  v_now := clock_timestamp();
  select * into v_booking from public.bookings where id = p_booking_id for update;

  perform app.require_power(p_actor, v_game.club_id, 'bookings', v_booking.person_id);
  perform app.require_admin_write(v_game, v_now);
  if v_booking.status <> 'active' or v_booking.game_id <> v_game.id then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;

  v_spot := app.open_spot(v_game.id, p_slot_no);
  if v_spot.id = v_booking.spot_id then
    return app.save_request(
      p_request_id, p_actor, 'admin_move_booking',
      jsonb_build_object(
        'booking_id', v_booking.id, 'swapped_booking_id', null, 'activity_id', null
      )
    );
  end if;

  select * into v_holder
    from public.bookings
   where spot_id = v_spot.id and status = 'active'
     for update;
  select slot_no into v_from from public.spots where id = v_booking.spot_id;

  if v_holder.id is null then
    perform app.require_expected_offer(v_spot.id, v_booking.person_id, p_expected_offer_id);
    begin
      update public.bookings set spot_id = v_spot.id where id = v_booking.id;
    exception when unique_violation then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end;
    perform app.pass_on_opening(v_game, v_booking.spot_id, v_spot, v_now);
    v_activity := app.record_activity(
      p_actor, v_game.club_id, 'booking_moved', p_request_id, v_game.id, v_booking.id,
      null, null, null,
      jsonb_build_object('slot_no', v_from),
      jsonb_build_object('slot_no', v_spot.slot_no),
      null, array[v_booking.person_id]
    );
  elsif v_holder.id = p_expected_holder_booking_id then
    perform app.swap_bookings(v_booking.id, v_holder.id, v_now);
    v_activity := app.record_activity(
      p_actor, v_game.club_id, 'booking_swapped', p_request_id, v_game.id, v_booking.id,
      null, null, null,
      jsonb_build_object(
        'slot_no', v_from,
        'other_booking_id', v_holder.id,
        'other_person_id', v_holder.person_id,
        'other_slot_no', v_spot.slot_no
      ),
      jsonb_build_object('slot_no', v_spot.slot_no, 'other_slot_no', v_from),
      null, array[v_booking.person_id, v_holder.person_id]
    );
  else
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;

  -- Spec 0009 AC-2: after the activity row. A swap tells both.
  perform app.notify_booking_moved(p_actor, v_booking.id, v_activity, v_from);
  if v_holder.id is not null then
    perform app.notify_booking_moved(p_actor, v_holder.id, v_activity, v_spot.slot_no);
  end if;
  perform app.signal_game(v_game.id);

  -- Spec 0010 AC-21: an offer to someone else moves on or is taken back.
  perform app.take_back_offer(v_spot.id, v_now);
  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(v_game.id);

  return app.save_request(
    p_request_id, p_actor, 'admin_move_booking',
    jsonb_build_object(
      'booking_id', v_booking.id,
      'swapped_booking_id', case when v_holder.id is null then null else v_holder.id end,
      'activity_id', v_activity
    )
  );
end;
$function$;

create function api.admin_move_booking(
  request_id uuid, booking_id uuid, slot_no integer,
  expected_holder_booking_id uuid default null, expected_offer_id uuid default null
)
returns jsonb
language sql
set search_path = ''
as $$
  select app.admin_move_booking(
    app.current_actor(), request_id, booking_id, slot_no, expected_holder_booking_id,
    expected_offer_id
  );
$$;

grant execute on function app.admin_add_booking(app.actor, uuid, uuid, integer, uuid, text, text, uuid) to authenticated;
grant execute on function api.admin_add_booking(uuid, uuid, integer, uuid, text, text, uuid) to authenticated;
grant execute on function app.admin_move_booking(app.actor, uuid, uuid, integer, uuid, uuid) to authenticated;
grant execute on function api.admin_move_booking(uuid, uuid, integer, uuid, uuid) to authenticated;

create or replace function app.admin_remove_booking(p_actor app.actor, p_request_id uuid, p_booking_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_seen     public.bookings;
  v_booking  public.bookings;
  v_game     public.games;
  v_now      timestamptz;
  v_slot     integer;
  v_end      record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_remove_booking');
  if v_result is not null then
    return v_result;
  end if;

  v_seen := app.find_admin_booking(p_booking_id);
  v_game := app.lock_game(v_seen.game_id);
  v_now := clock_timestamp();
  select * into v_booking from public.bookings where id = p_booking_id for update;

  perform app.require_power(p_actor, v_game.club_id, 'bookings', v_booking.person_id);
  perform app.require_admin_write(v_game, v_now);
  if v_booking.status <> 'active' or v_booking.game_id <> v_game.id then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;

  select slot_no into v_slot from public.spots where id = v_booking.spot_id;
  select * into v_end
    from app.end_booking(p_actor, v_booking, 'removed', 'booking_removed', v_now);
  perform app.signal_game(v_game.id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_ended', p_request_id, v_game.id, v_booking.id,
    null, v_end.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'removed',
      'reversed_charge_id', v_end.reversed_charge_id,
      'amount_sen', v_end.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  -- Spec 0009 AC-2: after the activity row.
  perform app.notify_booking_removed(p_actor, v_booking.id, v_activity);

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(v_game.id);

  return app.save_request(
    p_request_id, p_actor, 'admin_remove_booking',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$function$;

create or replace function app.expire_hold(p_actor app.actor, p_booking_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_booking  public.bookings;
  v_game     public.games;
  v_state    text;
  v_slot     integer;
  v_end      record;
  v_activity uuid;
begin
  select * into v_booking from public.bookings b where b.id = p_booking_id;
  if v_booking.id is null or v_booking.status <> 'active' or v_booking.hold_until is null then
    return;
  end if;

  v_game := app.lock_game(v_booking.game_id);
  select * into v_booking from public.bookings b where b.id = p_booking_id for update;
  if v_booking.status <> 'active' or v_booking.hold_until is null then
    return;
  end if;

  select s.state into v_state from app.booking_pay_state(p_booking_id) s;
  if v_state not in ('unpaid', 'rejected') or v_game.status <> 'open' then
    update public.bookings set hold_until = null where id = p_booking_id;
    perform app.signal_game(v_game.id);
    return;
  end if;
  if v_booking.hold_until > now() then
    return;
  end if;

  select s.slot_no into v_slot from public.spots s where s.id = v_booking.spot_id;
  select * into v_end
    from app.end_booking(p_actor, v_booking, 'expired', 'hold_expired', clock_timestamp());
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_expired', null, v_game.id, v_booking.id,
    null, v_end.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'expired',
      'reversed_charge_id', v_end.reversed_charge_id,
      'amount_sen', v_end.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  -- Spec 0009 AC-9: after the activity row.
  perform app.notify(
    p_actor, v_game.club_id, 'hold_expired', v_booking.person_id,
    v_game.id, v_booking.id, null, v_activity,
    app.notice_game_values(v_game),
    'hold_expired:' || v_booking.id::text,
    true
  );

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(v_game.id);
end;
$function$;

create or replace function app.undo_activity(p_actor app.actor, p_request_id uuid, p_activity_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result  jsonb;
  v_club    uuid;
  v_viewer  public.club_members;
  v_row     public.activity;
  v_power   record;
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  v_people  uuid[];
  v_game    public.games;
  v_now     timestamptz;
  v_booking public.bookings;
  v_other   public.bookings;
  v_person  uuid;
  v_member  public.club_members;
  v_spot    public.spots;
  v_slot    integer;
  v_other_slot integer;
  v_amount  integer;
  v_placed  record;
  v_end     record;
  v_live    text[];
  v_powers  text[];
  v_before  jsonb;
  v_after   jsonb;
  v_target_booking uuid;
  v_target_charge  uuid;
  v_undo    uuid;
  v_open     bigint;
  v_released bigint;
  v_reversal uuid;
  v_payment  public.payments;
  v_proof    public.payment_proofs;
  v_handover public.cash_handovers;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'undo_activity');
  if v_result is not null then
    return v_result;
  end if;

  -- Only the owner or an active helper, before anything about the row is
  -- told, so a player can't probe activity ids.
  v_club := app.actor_club(p_actor);
  v_viewer := app.actor_member(p_actor, v_club);
  if v_viewer.id is null
     or v_viewer.status <> 'active'
     or v_viewer.role not in ('owner', 'helper') then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_row from public.activity a where a.id = p_activity_id and a.club_id = v_club;
  if not found then
    raise exception using errcode = 'P0001', message = 'activity_not_found';
  end if;
  if v_row.action not in (
       'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
       'charge_added', 'payment_recorded', 'role_changed', 'powers_changed',
       'proof_approved', 'proof_rejected', 'cash_recorded', 'cash_handed_over'
     )
     or v_row.actor_kind <> 'person'
     or v_row.imported then
    raise exception using errcode = 'P0001', message = 'activity_not_undoable';
  end if;
  if exists (select 1 from public.activity u where u.undoes_activity_id = v_row.id) then
    raise exception using errcode = 'P0001', message = 'activity_already_undone';
  end if;
  -- Two admins undoing the same row: the second waits here, then sees it undone.
  perform pg_advisory_xact_lock(hashtextextended(p_activity_id::text, 7));
  if exists (select 1 from public.activity u where u.undoes_activity_id = v_row.id) then
    raise exception using errcode = 'P0001', message = 'activity_already_undone';
  end if;

  -- The power the original needs.
  select * into v_power from app.activity_power(v_row);
  if v_power.needed_power = 'owner' then
    perform app.require_owner(p_actor, v_club);
  elsif v_power.needed_power is null or v_power.subject_person_id is null then
    raise exception using errcode = 'P0001', message = 'activity_not_undoable';
  else
    perform app.require_power(p_actor, v_club, v_power.needed_power, v_power.subject_person_id);
  end if;

  -- The reason: required for money, optional otherwise, 1 to 200 characters.
  if v_row.action in (
       'charge_added', 'payment_recorded', 'proof_approved', 'cash_recorded', 'cash_handed_over'
     )
     and (v_reason is null or char_length(v_reason) > 200) then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select coalesce(array_agg(ap.person_id), '{}'::uuid[]) into v_people
    from public.activity_people ap
   where ap.activity_id = v_row.id;

  if v_row.action like 'booking\_%' then
    -- The subject locks (the game, then the booking rows), then the admin
    -- write window.
    v_game := app.lock_game(v_row.game_id);
    v_now := clock_timestamp();
    select * into v_booking from public.bookings b where b.id = v_row.booking_id for update;
    if v_row.action = 'booking_swapped' then
      select * into v_other
        from public.bookings b
       where b.id = (v_row.before ->> 'other_booking_id')::uuid
         for update;
    end if;
    perform app.require_admin_write(v_game, v_now);
    select s.slot_no into v_slot from public.spots s where s.id = v_booking.spot_id;
  elsif v_row.action in ('role_changed', 'powers_changed') then
    -- The subject lock: the member row. A member no longer active has
    -- changed since.
    select * into v_member
      from public.club_members m
     where m.id = v_row.member_id and m.club_id = v_club
       for update;
    if v_member.id is null or v_member.status <> 'active' then
      raise exception using errcode = 'P0001', message = 'undo_changed_since';
    end if;
  elsif v_row.action in ('charge_added', 'payment_recorded', 'cash_recorded', 'cash_handed_over') then
    -- The subject lock: the club's money.
    perform app.lock_club_money(v_club);
  elsif v_row.action in ('proof_approved', 'proof_rejected') then
    -- The subject locks, in the umbrella order: the bookings whose hold the
    -- proof touches, the proof, then the money.
    perform app.lock_hold_bookings(app.try_uuid(v_row.after ->> 'proof_id'));
    select * into v_proof
      from public.payment_proofs pp
     where pp.id = app.try_uuid(v_row.after ->> 'proof_id') and pp.club_id = v_club
       for update;
    perform app.lock_club_money(v_club);
  end if;

  case v_row.action
    when 'booking_placed' then
      -- Still active on the spot the add left it on: end it, and reverse
      -- its charge with reason undo (money paid becomes credit). A walk up
      -- the add made stays as a person and member.
      if v_booking.status <> 'active' or v_slot <> (v_row.after ->> 'slot_no')::integer then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      select * into v_end from app.end_booking(p_actor, v_booking, 'removed', 'undo', v_now);
      v_target_booking := v_booking.id;
      v_target_charge := v_end.reversed_charge_id;
      v_before := jsonb_build_object('slot_no', v_slot, 'status', 'active');
      v_after := jsonb_strip_nulls(jsonb_build_object(
        'status', 'removed',
        'reversed_charge_id', v_end.reversed_charge_id,
        'amount_sen', v_end.amount_sen
      ));

    when 'booking_moved' then
      -- Still active where the move left it, and the old spot open and free.
      if v_booking.status <> 'active' or v_slot <> (v_row.after ->> 'slot_no')::integer then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      v_spot := app.open_spot(v_game.id, (v_row.before ->> 'slot_no')::integer);
      if app.spot_held(v_spot.id) then
        raise exception using errcode = 'P0001', message = 'spot_taken';
      end if;
      begin
        update public.bookings set spot_id = v_spot.id where id = v_booking.id;
      exception when unique_violation then
        raise exception using errcode = 'P0001', message = 'spot_taken';
      end;
      perform app.pass_on_opening(v_game, v_booking.spot_id, v_spot, v_now);
      v_target_booking := v_booking.id;
      v_before := jsonb_build_object('slot_no', v_slot);
      v_after := jsonb_build_object('slot_no', v_spot.slot_no);

    when 'booking_swapped' then
      -- Both still active on the spots the swap left them on: trade back.
      select s.slot_no into v_other_slot from public.spots s where s.id = v_other.spot_id;
      if v_booking.status <> 'active'
         or v_other.id is null
         or v_other.status <> 'active'
         or v_slot <> (v_row.after ->> 'slot_no')::integer
         or v_other_slot <> (v_row.after ->> 'other_slot_no')::integer then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      perform app.swap_bookings(v_booking.id, v_other.id, v_now);
      v_target_booking := v_booking.id;
      v_before := jsonb_build_object('slot_no', v_slot, 'other_slot_no', v_other_slot);
      v_after := jsonb_build_object('slot_no', v_other_slot, 'other_slot_no', v_slot);

    when 'booking_ended' then
      -- The conflict checks, in the order of AC-7. Every person check
      -- follows merges first.
      v_person := app.resolve_person(v_booking.person_id);
      if exists (
        select 1 from public.bookings b
         where b.game_id = v_game.id and b.person_id = v_person and b.status = 'active'
      ) then
        raise exception using errcode = 'P0001', message = 'already_booked';
      end if;
      v_spot := app.open_spot(v_game.id, (v_row.before ->> 'slot_no')::integer);
      if app.spot_held(v_spot.id) then
        raise exception using errcode = 'P0001', message = 'spot_taken';
      end if;
      select * into v_member
        from public.club_members m
       where m.club_id = v_game.club_id and m.person_id = v_person;
      if v_member.id is null then
        raise exception using errcode = 'P0001', message = 'not_a_member';
      end if;
      perform app.require_active_row(v_member);

      -- A new booking on that spot (an ended booking never comes back), at
      -- what was owed, never today's price: 0 when the end reversed no charge.
      v_amount := case
        when v_row.after ? 'reversed_charge_id' then (v_row.after ->> 'amount_sen')::integer
        else 0
      end;
      select * into v_placed from app.place_booking(p_actor, v_game, v_spot, v_person, v_amount);
      perform app.end_waiting_as_booked(
        v_game.id, v_person, v_placed.booking_id, v_spot.id, 'app', v_now
      );
      v_target_booking := v_placed.booking_id;
      v_target_charge := v_placed.charge_id;
      v_before := jsonb_build_object('booking_id', v_booking.id, 'status', v_booking.status);
      v_after := jsonb_strip_nulls(jsonb_build_object(
        'slot_no', v_spot.slot_no,
        'status', 'active',
        'new_booking_id', v_placed.booking_id,
        'new_charge_id', v_placed.charge_id,
        'amount_sen', v_placed.amount_sen
      ));

    when 'role_changed' then
      -- Only the role is compared. Undoing a promotion demotes the member
      -- and revokes every live power, later ones too (by design, AC-9).
      if v_member.role is distinct from v_row.after ->> 'role' then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      if coalesce(v_row.before ->> 'role', '') not in ('player', 'helper') then
        raise exception using errcode = 'P0001', message = 'activity_not_undoable';
      end if;
      v_live := app.live_powers(v_member.id);
      perform app.set_role_core(p_actor, v_member, v_row.before ->> 'role');
      -- A helper demoted to player gets the powers the demotion revoked.
      v_powers := array(select jsonb_array_elements_text(v_row.before -> 'powers'));
      if cardinality(v_powers) > 0 then
        select * into v_member from public.club_members m where m.id = v_row.member_id;
        perform app.set_helper_powers_core(p_actor, v_member, v_powers);
      end if;
      v_before := jsonb_build_object('role', v_row.after ->> 'role', 'powers', to_jsonb(v_live));
      v_after := jsonb_build_object(
        'role', v_row.before ->> 'role',
        'powers', to_jsonb(app.live_powers(v_row.member_id))
      );

    when 'powers_changed' then
      -- Still a helper whose live set equals the set the change left.
      v_live := app.live_powers(v_member.id);
      if v_member.role <> 'helper'
         or v_live is distinct from array(
           select p from jsonb_array_elements_text(v_row.after -> 'powers') as p order by p
         ) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      v_powers := array(select jsonb_array_elements_text(v_row.before -> 'powers'));
      v_before := jsonb_build_object('powers', to_jsonb(v_live));
      v_after := jsonb_build_object(
        'powers', to_jsonb(app.set_helper_powers_core(p_actor, v_member, v_powers))
      );

    when 'charge_added' then
      -- Not reversed since (read under the money lock), then reverse it
      -- with the reason. Money set against it becomes the sender's credit.
      if exists (select 1 from public.charges r where r.reverses_charge_id = v_row.charge_id) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      select cs.open_sen, cs.allocated_sen into v_open, v_released
        from public.charge_states cs
       where cs.charge_id = v_row.charge_id;
      v_reversal := app.reverse_charge(p_actor, v_row.charge_id, v_reason);
      v_target_charge := v_row.charge_id;
      v_before := jsonb_build_object('status', 'live', 'open_sen', coalesce(v_open, 0));
      v_after := jsonb_build_object(
        'status', 'reversed',
        'reversal_id', v_reversal,
        'released_sen', coalesce(v_released, 0)
      );

    when 'payment_recorded' then
      -- Not reversed since (read under the money lock), then reverse it
      -- with the reason. The charges it covered open again.
      if exists (select 1 from public.payments r where r.reverses_payment_id = v_row.payment_id) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      select * into v_payment from public.payments p where p.id = v_row.payment_id;
      if v_payment.method = 'cash' and v_payment.direction = 'in'
         and app.cash_held(v_club, v_payment.received_by_person_id) < v_payment.amount_sen then
        raise exception using errcode = 'P0001', message = 'cash_already_handed_over';
      end if;
      if v_payment.direction = 'in' then
        select coalesce(sum(a.amount_sen), 0) into v_released
          from public.allocations a
         where a.payment_id = v_row.payment_id;
      else
        select coalesce(sum(d.amount_sen), 0) into v_released
          from public.payment_draws d
         where d.out_payment_id = v_row.payment_id;
      end if;
      v_reversal := app.reverse_payment(p_actor, v_row.payment_id, v_reason);
      v_before := jsonb_build_object('status', 'live');
      v_after := jsonb_build_object(
        'status', 'reversed',
        'reversal_id', v_reversal,
        'released_sen', coalesce(v_released, 0)
      );
    when 'proof_approved' then
      -- Still approved and its payment not reversed (read under the money
      -- lock): reverse the payment with the reason (the charges it covered
      -- open again), then the proof goes back to the queue.
      if v_proof.id is null
         or v_proof.status <> 'approved'
         or exists (select 1 from public.payments r where r.reverses_payment_id = v_row.payment_id) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      select coalesce(sum(a.amount_sen), 0) into v_released
        from public.allocations a
       where a.payment_id = v_row.payment_id;
      v_reversal := app.reverse_payment(p_actor, v_row.payment_id, v_reason);
      update public.payment_proofs
         set status = 'sent', decided_by_person_id = null, decided_at = null,
             version = version + 1
       where id = v_proof.id;
      -- Back to sent: it reaches its bookings again, so no hold runs (AC-35).
      perform app.clear_proof_holds(v_proof.id);
      v_before := jsonb_build_object('status', 'approved');
      v_after := jsonb_build_object(
        'status', 'sent',
        'reversal_id', v_reversal,
        'released_sen', coalesce(v_released, 0)
      );

    when 'proof_rejected' then
      -- Still rejected: back to the queue. No money moves.
      if v_proof.id is null or v_proof.status <> 'rejected' then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      update public.payment_proofs
         set status = 'sent', reject_reason = null, decided_by_person_id = null,
             decided_at = null, version = version + 1
       where id = v_proof.id;
      -- The hold the rejection started ends again (AC-35).
      perform app.clear_proof_holds(v_proof.id);
      v_before := jsonb_build_object('status', 'rejected');
      v_after := jsonb_build_object('status', 'sent');
    when 'cash_recorded' then
      -- Not reversed since, and the receiver still holds at least this
      -- much (else hand it back first by undoing the handover). The
      -- charges it covered open again; a withdrawn receipt stays withdrawn.
      if exists (select 1 from public.payments r where r.reverses_payment_id = v_row.payment_id) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      select * into v_payment from public.payments p where p.id = v_row.payment_id;
      if app.cash_held(v_club, v_payment.received_by_person_id) < v_payment.amount_sen then
        raise exception using errcode = 'P0001', message = 'cash_already_handed_over';
      end if;
      select coalesce(sum(a.amount_sen), 0) into v_released
        from public.allocations a
       where a.payment_id = v_row.payment_id;
      -- The games to tell, read before the reversal releases the allocations.
      perform app.signal_payment(v_row.payment_id);
      v_reversal := app.reverse_payment(p_actor, v_row.payment_id, v_reason);
      v_before := jsonb_build_object('status', 'live');
      v_after := jsonb_build_object(
        'status', 'reversed',
        'reversal_id', v_reversal,
        'released_sen', coalesce(v_released, 0)
      );

    when 'cash_handed_over' then
      -- Not reversed since (read under the money lock): a reversal row with
      -- the minus amount gives the cash back to the helper.
      select * into v_handover
        from public.cash_handovers h
       where h.id = app.try_uuid(v_row.after ->> 'handover_id') and h.club_id = v_club;
      if v_handover.id is null
         or exists (select 1 from public.cash_handovers r where r.reverses_handover_id = v_handover.id) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      insert into public.cash_handovers
        (club_id, from_person_id, to_person_id, amount_sen, reverses_handover_id, note,
         actor_kind, actor_person_id)
      values
        (v_club, v_handover.from_person_id, v_handover.to_person_id, -v_handover.amount_sen,
         v_handover.id, v_reason, p_actor.kind, p_actor.person_id)
      returning id into v_reversal;
      perform app.signal_payments(v_club);
      v_before := jsonb_build_object('status', 'live');
      v_after := jsonb_build_object('status', 'reversed', 'reversal_id', v_reversal);
    else
      raise exception using errcode = 'P0001', message = 'activity_not_undoable';
  end case;

  if v_game.id is not null then
    perform app.signal_game(v_game.id);
  end if;
  if v_proof.id is not null then
    perform app.signal_proof(v_proof.id);
  end if;

  begin
    v_undo := app.record_activity(
      p_actor, v_club, 'undo', p_request_id, v_row.game_id, v_target_booking, v_row.member_id,
      v_target_charge, v_row.payment_id, v_before, v_after, v_reason, v_people, v_row.id
    );
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'activity_already_undone';
  end;

  -- Spec 0009 AC-2: an undo that ends, restores or moves a booking sends
  -- what the matching forward action sends, after the undo row.
  case v_row.action
    when 'booking_placed' then
      perform app.notify_booking_removed(p_actor, v_booking.id, v_undo);
    when 'booking_moved' then
      perform app.notify_booking_moved(p_actor, v_booking.id, v_undo, v_slot);
    when 'booking_swapped' then
      perform app.notify_booking_moved(p_actor, v_booking.id, v_undo, v_slot);
      perform app.notify_booking_moved(p_actor, v_other.id, v_undo, v_other_slot);
    when 'booking_ended' then
      perform app.notify_booking_received(p_actor, v_placed.booking_id, v_undo);
    else
      null;
  end case;

  -- Spec 0010 AC-23: an undo wins over a live offer on the spot it needs. Then
  -- whatever this freed goes to the waitlist, in this transaction.
  if v_spot.id is not null then
    perform app.take_back_offer(v_spot.id, v_now);
  end if;
  if v_game.id is not null then
    perform app.fill_waitlist(v_game.id);
  end if;

  return app.save_request(
    p_request_id, p_actor, 'undo_activity',
    jsonb_build_object('undo_activity_id', v_undo, 'activity_id', v_row.id)
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Game edits and cancels
-- ---------------------------------------------------------------------------
create or replace function app.reshape_spots(p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_game      public.games;
  v_n         integer;
  v_pitch     integer;
  v_limit     integer;
  v_old_max   integer;
  v_old_pm    boolean;
  v_new_role  text[];
  v_old_role  text[] := '{}';
  v_old_open  boolean[] := '{}';
  v_holder    integer[] := '{}';
  v_ids       uuid[] := '{}';
  v_from      integer[] := '{}';
  v_to        integer[] := '{}';
  v_row       record;
  v_i         integer;
  v_slot      integer;
  v_target    integer;
  v_side      integer;
  v_count     integer;
  v_movers    uuid[];
  v_moves     jsonb;
  v_opened    timestamptz[] := '{}';
  v_now       timestamptz := clock_timestamp();
begin
  select * into v_game from public.games where id = p_game_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'game_not_found';
  end if;

  v_n := v_game.players_per_side;
  v_pitch := 2 * v_n;
  v_limit := v_game.player_limit;

  select coalesce(max(slot_no), 0) into v_old_max from public.spots where game_id = p_game_id;

  select array_agg(r.role order by r.slot_no) into v_new_role
    from app.spot_roles(v_n, v_game.formation, v_limit, v_game.positions_matter) as r;

  for v_row in
    select slot_no, role, status, coalesce(freed_at, created_at) as opened_at
      from public.spots where game_id = p_game_id
  loop
    v_opened[v_row.slot_no] := v_row.opened_at;
    v_old_role[v_row.slot_no] := v_row.role;
    v_old_open[v_row.slot_no] := v_row.status = 'open';
  end loop;

  -- Positions mattered before when a pitch spot had a named role.
  v_old_pm := exists (
    select 1 from public.spots
     where game_id = p_game_id and slot_no <= v_pitch and status = 'open' and role <> 'any'
  );

  -- The active bookings, oldest first, and the slot each holds now.
  for v_row in
    select b.id, s.slot_no
      from public.bookings b
      join public.spots s on s.id = b.spot_id
     where b.game_id = p_game_id and b.status = 'active'
     order by b.created_at, b.id
  loop
    v_ids := v_ids || v_row.id;
    v_from := v_from || v_row.slot_no;
    v_to := v_to || v_row.slot_no;
    v_holder[v_row.slot_no] := array_length(v_ids, 1);
  end loop;

  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count > v_limit then
    raise exception using errcode = 'P0001', message = 'spots_below_booked';
  end if;

  -- Formation moves. First every booking that must move leaves its spot, so
  -- the plan can give that spot to another one.
  if v_old_pm and v_game.positions_matter then
    for v_i in 1 .. v_count loop
      v_slot := v_from[v_i];
      if v_slot <= v_pitch and v_old_role[v_slot] is distinct from v_new_role[v_slot] then
        v_holder[v_slot] := null;
        v_to[v_i] := null;
      end if;
    end loop;

    for v_i in 1 .. v_count loop
      if v_to[v_i] is not null then
        continue;
      end if;
      v_slot := v_from[v_i];
      v_side := case when v_slot <= v_n then 1 else 2 end;
      v_target := null;

      -- The lowest free pitch spot with its old role, on its own side.
      for v_slot in (case when v_side = 1 then 1 else v_n + 1 end) .. (case when v_side = 1 then v_n else v_pitch end) loop
        if v_holder[v_slot] is null
           and coalesce(v_old_open[v_slot], false)
           and v_new_role[v_slot] = v_old_role[v_from[v_i]] then
          v_target := v_slot;
          exit;
        end if;
      end loop;

      -- Else the lowest free pitch spot.
      if v_target is null then
        for v_slot in 1 .. v_pitch loop
          if v_holder[v_slot] is null and coalesce(v_old_open[v_slot], false) then
            v_target := v_slot;
            exit;
          end if;
        end loop;
      end if;

      -- Else the lowest free bench spot that is open now.
      if v_target is null then
        for v_slot in (v_pitch + 1) .. v_old_max loop
          if v_holder[v_slot] is null and coalesce(v_old_open[v_slot], false) then
            v_target := v_slot;
            exit;
          end if;
        end loop;
      end if;

      if v_target is null then
        raise exception using errcode = 'P0001', message = 'spots_below_booked';
      end if;
      v_to[v_i] := v_target;
      v_holder[v_target] := v_i;
    end loop;
  end if;

  -- Fewer spots: bookings above the new limit move down, oldest first.
  for v_i in 1 .. v_count loop
    if v_to[v_i] <= v_limit then
      continue;
    end if;
    v_holder[v_to[v_i]] := null;
    v_target := null;
    for v_slot in (v_pitch + 1) .. v_limit loop
      if v_holder[v_slot] is null then
        v_target := v_slot;
        exit;
      end if;
    end loop;
    if v_target is null then
      for v_slot in 1 .. least(v_pitch, v_limit) loop
        if v_holder[v_slot] is null then
          v_target := v_slot;
          exit;
        end if;
      end loop;
    end if;
    if v_target is null then
      raise exception using errcode = 'P0001', message = 'spots_below_booked';
    end if;
    v_to[v_i] := v_target;
    v_holder[v_target] := v_i;
  end loop;

  -- The moves, oldest booking first, for the record.
  select coalesce(jsonb_agg(jsonb_build_object(
           'booking_id', v_ids[i],
           'person_id', b.person_id,
           'from_slot', v_from[i],
           'to_slot', v_to[i]
         ) order by i), '[]'::jsonb)
    into v_moves
    from generate_series(1, v_count) as i
    join public.bookings b on b.id = v_ids[i]
   where v_to[i] <> v_from[i];

  -- Write the spots: missing slots are added, 1 to the limit open with their
  -- new roles, every slot above closed.
  insert into public.spots (club_id, game_id, slot_no, role, status, freed_at)
  select v_game.club_id, p_game_id, g, v_new_role[g], 'open', v_now
    from generate_series(v_old_max + 1, v_limit) as g;

  update public.spots s
     set status = 'open', role = v_new_role[s.slot_no],
         -- Opened again (spec 0010).
         freed_at = case when s.status = 'open' then s.freed_at else v_now end
   where s.game_id = p_game_id
     and s.slot_no <= v_limit
     and (s.status <> 'open' or s.role <> v_new_role[s.slot_no]);

  -- Move the bookings. Lifting the moving ones first frees their spots in
  -- the one active booking per spot index, so two can trade places. Nothing
  -- outside this transaction ever sees the lifted state.
  select coalesce(array_agg(v_ids[i]), '{}') into v_movers
    from generate_series(1, v_count) as i
   where v_to[i] <> v_from[i];

  if cardinality(v_movers) > 0 then
    update public.bookings
       set status = 'removed', ended_at = now()
     where id = any (v_movers);

    update public.bookings b
       set spot_id = s.id, status = 'active', ended_at = null
      from generate_series(1, v_count) as i
      join public.spots s on s.game_id = p_game_id and s.slot_no = v_to[i]
     where b.id = v_ids[i]
       and v_to[i] <> v_from[i];

    -- A spot left behind counts as open since the free spot its chain of
    -- moves ended on (spec 0010), so nobody is asked again.
    for v_i in 1 .. v_count loop
      if v_to[v_i] = v_from[v_i] or v_from[v_i] = any (v_to) then
        continue;
      end if;
      v_target := v_to[v_i];
      while v_target = any (v_from) loop
        v_target := v_to[array_position(v_from, v_target)];
      end loop;
      update public.spots
         set freed_at = coalesce(v_opened[v_target], v_now)
       where game_id = p_game_id and slot_no = v_from[v_i];
    end loop;
  end if;

  update public.spots
     set status = 'closed'
   where game_id = p_game_id
     and slot_no > v_limit
     and status <> 'closed';

  return v_moves;
end;
$function$;

-- The offers of a game whose details just changed (AC-22). A moved start
-- takes back offers nobody was told about yet, so the fill makes them again
-- with the new times. The rest never run past the new kickoff, and a message
-- still held for the morning says the new details.
create function app.refresh_offers(p_old public.games, p_new public.games, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer public.waitlist_offers;
begin
  for v_offer in
    select * from public.waitlist_offers
     where game_id = p_new.id and status = 'live' order by created_at, id
  loop
    if p_new.starts_at <> p_old.starts_at and app.offer_unsent(v_offer.id) then
      perform app.withdraw_offer(v_offer.id, false, false, p_now);
      continue;
    end if;
    update public.waitlist_offers
       set expires_at = least(expires_at, p_new.starts_at)
     where id = v_offer.id
    returning * into v_offer;
    update public.notices n
       set "values" = n."values" || app.notice_game_values(p_new) || jsonb_build_object(
             'price_sen', coalesce(s.price_sen, p_new.price_sen),
             'expires_at', v_offer.expires_at
           )
      from public.spots s
     where s.id = v_offer.spot_id
       and n.club_id = v_offer.club_id
       and n.dedupe_key = 'waitlist_offer:' || v_offer.id::text
       and n.whatsapp_status = 'waiting';
  end loop;
end;
$$;

create or replace function app.update_game(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_expected_version integer, p_field_id uuid, p_local_date text, p_local_start text, p_duration_minutes integer, p_players_per_side integer, p_formation text, p_player_limit integer, p_price_sen integer, p_field_cost_sen integer, p_positions_matter boolean, p_name text, p_apply_to text, p_repeat_weekly boolean, p_keepers_open_hours integer, p_payment_timing text, p_hold_minutes integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result    jsonb;
  v_old       public.games;
  v_game      public.games;
  v_series    public.game_series;
  v_running   boolean;
  v_time_zone text;
  v_local     timestamp;
  v_starts_at timestamptz;
  v_name      text := nullif(btrim(coalesce(p_name, '')), '');
  v_moves     jsonb;
  v_count     integer;
  v_series_change text;
  v_before    jsonb;
  v_after     jsonb;
  v_people    uuid[];
  v_activity  uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'update_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_old := v_game;
  perform app.require_power(p_actor, v_game.club_id, 'games', null);
  if v_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if v_game.starts_at <= now() then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
  if p_expected_version is distinct from v_game.version then
    raise exception using errcode = 'P0001', message = 'game_changed';
  end if;

  v_local := app.check_game_input(
    p_local_date, p_local_start, p_duration_minutes, p_players_per_side, p_formation,
    p_player_limit, p_price_sen, p_field_cost_sen, p_positions_matter, p_name,
    p_keepers_open_hours
  );
  if p_apply_to is null or p_apply_to not in ('this', 'series') or p_repeat_weekly is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  perform app.check_payment_timing(p_payment_timing, p_hold_minutes);
  -- An archived field the game already uses may stay. A new one must be active.
  if p_field_id is distinct from v_game.field_id then
    perform app.require_field(v_game.club_id, p_field_id);
  end if;

  if p_players_per_side <> v_game.players_per_side
     and exists (select 1 from public.bookings where game_id = p_game_id and status = 'active') then
    raise exception using errcode = 'P0001', message = 'format_locked';
  end if;

  select time_zone into v_time_zone from public.clubs where id = v_game.club_id;
  v_starts_at := v_local at time zone v_time_zone;
  if v_starts_at <= now() then
    raise exception using errcode = 'P0001', message = 'start_in_past';
  end if;

  update public.games
     set field_id = p_field_id,
         starts_at = v_starts_at,
         duration_minutes = p_duration_minutes,
         players_per_side = p_players_per_side,
         formation = p_formation,
         player_limit = p_player_limit,
         price_sen = p_price_sen,
         field_cost_sen = p_field_cost_sen,
         positions_matter = p_positions_matter,
         name = v_name,
         keepers_open_hours = p_keepers_open_hours,
         payment_timing = p_payment_timing,
         hold_minutes = p_hold_minutes,
         version = version + 1
   where id = p_game_id
  returning * into v_game;

  -- A change applies to new bookings only; switching to pay later ends
  -- every running hold of the game (AC-30).
  if v_game.payment_timing = 'later' then
    update public.bookings
       set hold_until = null
     where game_id = p_game_id and hold_until is not null;
  end if;

  v_moves := app.reshape_spots(p_game_id);

  if v_game.series_id is not null then
    select * into v_series from public.game_series where id = v_game.series_id;
  end if;
  v_running := v_series.id is not null and v_series.stopped_at is null;

  if v_running and not p_repeat_weekly then
    -- Turning repeat off stops the series. Stopping wins over apply_to.
    update public.game_series set stopped_at = now() where id = v_series.id;
    v_series_change := 'stopped';
  elsif v_running and p_apply_to = 'series' then
    -- Recorded as rewritten only when the series really changed.
    update public.game_series
       set name = v_name,
           field_id = p_field_id,
           weekday = extract(isodow from v_local)::smallint,
           start_time = v_local::time,
           duration_minutes = p_duration_minutes,
           players_per_side = p_players_per_side,
           formation = p_formation,
           player_limit = p_player_limit,
           price_sen = p_price_sen,
           field_cost_sen = p_field_cost_sen,
           positions_matter = p_positions_matter,
           keepers_open_hours = p_keepers_open_hours
     where id = v_series.id
       and (name, field_id, weekday, start_time, duration_minutes, players_per_side, formation,
            player_limit, price_sen, field_cost_sen, positions_matter, keepers_open_hours)
           is distinct from
           (v_name, p_field_id, extract(isodow from v_local)::smallint, v_local::time,
            p_duration_minutes, p_players_per_side, p_formation, p_player_limit, p_price_sen,
            p_field_cost_sen, p_positions_matter, p_keepers_open_hours);
    get diagnostics v_count = row_count;
    if v_count > 0 then
      v_series_change := 'rewritten';
    end if;
  elsif not v_running and p_repeat_weekly then
    perform app.series_from_game(v_game, v_time_zone);
    v_series_change := 'started';
  end if;

  perform app.signal_game(p_game_id);

  -- The changed columns only, both sides; then the moves and the series.
  select coalesce(jsonb_object_agg(c.col, to_jsonb(v_old) -> c.col), '{}'::jsonb),
         coalesce(jsonb_object_agg(c.col, to_jsonb(v_game) -> c.col), '{}'::jsonb)
    into v_before, v_after
    from unnest(app.game_columns()) as c (col)
   where to_jsonb(v_old) -> c.col is distinct from to_jsonb(v_game) -> c.col;

  if v_before <> '{}'::jsonb or jsonb_array_length(v_moves) > 0 or v_series_change is not null then
    if jsonb_array_length(v_moves) > 0 then
      v_after := v_after || jsonb_build_object('moved', v_moves);
    end if;
    if v_series_change is not null then
      v_after := v_after || jsonb_build_object('series', v_series_change);
    end if;
    v_people := array(select (m ->> 'person_id')::uuid from jsonb_array_elements(v_moves) as m);
    v_activity := app.record_activity(
      p_actor, v_game.club_id, 'game_updated', p_request_id, v_game.id, null, null, null, null,
      v_before, v_after, null, v_people
    );
  end if;

  -- Spec 0009 AC-3: after the activity row, gathered per booking.
  perform app.notify_game_changed(p_actor, v_old, v_game, v_activity);

  -- Spec 0010: offers and held messages follow the new details, then the
  -- free spots are looked at again.
  perform app.refresh_offers(v_old, v_game, clock_timestamp());
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'update_game',
    jsonb_build_object('game_id', p_game_id, 'version', v_game.version, 'activity_id', v_activity)
  );
end;
$function$;

create or replace function app.notify_game_changed(p_actor app.actor, p_old games, p_new games, p_activity_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old_vals jsonb;
  v_new_vals jsonb;
  v_who      record;
  v_row      public.notices;
  v_orig     jsonb;
  v_before   jsonb;
  v_after    jsonb;
  v_urgent   boolean;
  v_send     timestamptz;
begin
  if (p_old.starts_at, p_old.field_id, p_old.price_sen)
     is not distinct from (p_new.starts_at, p_new.field_id, p_new.price_sen) then
    return;
  end if;

  v_old_vals := app.notice_game_values(p_old) || jsonb_build_object('price_sen', p_old.price_sen);
  v_new_vals := app.notice_game_values(p_new) || jsonb_build_object('price_sen', p_new.price_sen);

  -- Everyone booked, then everyone waiting (spec 0010 AC-22).
  for v_who in
    select b.person_id, b.id as booking_id, 0 as part, b.created_at, b.id
      from public.bookings b
     where b.game_id = p_new.id and b.status = 'active'
    union all
    select e.person_id, null::uuid, 1, e.created_at, e.id
      from public.waitlist_entries e
     where e.game_id = p_new.id and e.status = 'waiting'
     order by part, created_at, id
  loop
    -- The notice still gathering for this booking or waiting place, if any. Locked, so a
    -- send at the same moment runs before or after this, never between.
    select * into v_row
      from public.notices n
     where n.game_id = p_new.id
       and n.booking_id is not distinct from v_who.booking_id
       and (
         v_who.booking_id is not null
         or coalesce(n.about_person_id, n.person_id) = v_who.person_id
       )
       and n.kind = 'game_changed'
       and n.whatsapp_status = 'waiting'
       and n.send_after > now()
     order by n.created_at desc
     limit 1
       for update;

    -- The values before the first edit: what the gathering row kept, and
    -- for anything it did not change, the game as it was before this edit.
    v_orig := v_old_vals || coalesce(v_row."values" -> 'before', '{}'::jsonb);

    select jsonb_object_agg(k, v_orig -> k), jsonb_object_agg(k, v_new_vals -> k)
      into v_before, v_after
      from jsonb_object_keys(v_new_vals) as k
     where case
             -- Times compare as times, whatever zone wrote the text.
             when k = 'starts_at'
               then (v_orig ->> k)::timestamptz is distinct from (v_new_vals ->> k)::timestamptz
             else v_orig -> k is distinct from v_new_vals -> k
           end;

    v_urgent := app.kickoff_soon(least((v_orig ->> 'starts_at')::timestamptz, p_new.starts_at));

    if v_row.id is not null then
      if v_before is null then
        -- Edited back to how it was: nothing to tell.
        update public.notices
           set whatsapp_status = 'not_needed', status_at = now()
         where id = v_row.id;
      else
        v_send := case when v_urgent then now() else v_row.send_after end;
        update public.notices
           set "values" = (v_row."values" - 'before' - 'after' - 'starts_at')
                          || jsonb_build_object(
                               'starts_at', p_new.starts_at, 'before', v_before, 'after', v_after
                             ),
               urgent = v_urgent,
               send_after = v_send
         where id = v_row.id;
        update public.jobs
           set due_at = v_send
         where record_id = v_row.id
           and kind = 'send_notice'
           and status = 'due';
      end if;
      perform app.signal_person(v_row.person_id);
    elsif v_before is not null then
      perform app.notify(
        p_actor, p_new.club_id, 'game_changed', v_who.person_id,
        p_new.id, v_who.booking_id, null, p_activity_id,
        jsonb_build_object('starts_at', p_new.starts_at, 'before', v_before, 'after', v_after),
        'game_changed:' || p_new.id::text || ':' || v_who.person_id::text
          || ':' || p_activity_id::text,
        v_urgent,
        case when v_urgent then now() else now() + interval '10 minutes' end
      );
    end if;
  end loop;
end;
$function$;

drop function app.notify_game_cancelled(app.actor, public.games, uuid);
create or replace function app.notify_game_cancelled(p_actor app.actor, p_game games, p_activity_id uuid, p_waiting uuid[] DEFAULT '{}'::uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_person  uuid;
  v_booking public.bookings;
  v_values  jsonb := app.notice_game_values(p_game);
begin
  for v_person in
    with replaced as (
      update public.notices n
         set whatsapp_status = 'replaced', status_at = now()
       where n.game_id = p_game.id
         and n.whatsapp_status = 'waiting'
         and n.kind <> 'hold_expired'
      returning n.person_id
    )
    select distinct r.person_id from replaced r
  loop
    perform app.signal_person(v_person);
  end loop;

  for v_booking in
    select * from public.bookings b
     where b.game_id = p_game.id and b.status = 'active'
     order by b.created_at, b.id
  loop
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_booking.person_id,
      p_game.id, v_booking.id, null, p_activity_id,
      v_values,
      'game_cancelled:' || p_game.id::text || ':' || v_booking.person_id::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;

  -- Everyone who was waiting (spec 0010 AC-22).
  foreach v_person in array p_waiting loop
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_person,
      p_game.id, null, null, p_activity_id,
      v_values,
      'game_cancelled:' || p_game.id::text || ':' || v_person::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;
end;
$function$;

create or replace function app.cancel_game(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_stop_series boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_game     public.games;
  v_count    integer := 0;
  v_waiting  uuid[];
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'cancel_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  perform app.require_power(p_actor, v_game.club_id, 'games', null);
  if v_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if v_game.starts_at <= now() then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
  if p_stop_series is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  -- Only the status changes. Bookings and charges stay for feature 11.
  update public.games
     set status = 'cancelled', version = version + 1
   where id = p_game_id;

  if p_stop_series and v_game.series_id is not null then
    update public.game_series
       set stopped_at = now()
     where id = v_game.series_id and stopped_at is null;
    get diagnostics v_count = row_count;
  end if;

  -- Spec 0010: the queue closes with the game.
  v_waiting := app.close_waitlist(p_game_id, clock_timestamp());

  perform app.signal_game(p_game_id);

  -- series_stopped is what happened, not what was asked.
  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'game_cancelled', p_request_id, v_game.id, null, null, null, null,
    jsonb_build_object('status', v_game.status),
    jsonb_build_object('status', 'cancelled', 'series_stopped', v_count > 0),
    null, '{}'::uuid[]
  );

  -- Spec 0009 AC-4: after the activity row. Waiting notices of the game
  -- are replaced first.
  perform app.notify_game_cancelled(p_actor, v_game, v_activity, v_waiting);

  return app.save_request(
    p_request_id, p_actor, 'cancel_game',
    jsonb_build_object('game_id', p_game_id, 'activity_id', v_activity)
  );
end;
$function$;

create or replace function app.notice_still_needed(p_notice notices)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_booking public.bookings;
  v_game    public.games;
  v_entry   public.waitlist_entries;
  v_payer   uuid := app.resolve_person(coalesce(p_notice.about_person_id, p_notice.person_id));
begin
  if p_notice.kind in ('payment_overdue', 'block_warning') then
    if not exists (select 1 from app.overdue_charges(p_notice.club_id, v_payer))
       or exists (
         select 1 from app.overdue_charges(p_notice.club_id, v_payer) o where o.proof_waiting
       ) then
      return false;
    end if;
    if p_notice.kind = 'block_warning' then
      return not coalesce((
        select m.block_exempt from public.club_members m
         where m.club_id = p_notice.club_id and m.person_id = v_payer
      ), false);
    end if;
    return true;
  end if;

  if p_notice.kind = 'unpaid_reminder' then
    select * into v_game from public.games where id = p_notice.game_id;
    if v_game.id is null or v_game.status = 'cancelled' then
      return false;
    end if;
    return exists (
      select 1
        from public.charge_states cs
        join public.bookings b on b.id = cs.booking_id
       where b.game_id = v_game.id
         and cs.club_id = p_notice.club_id
         and cs.pot = 'social'
         and cs.kind = 'booking'
         and cs.open_sen > 0
         and cs.payer_person_id in (select app.family_of(v_payer))
         and not exists (
           select 1 from app.booking_pay_state(b.id) s where s.state = 'proof_sent'
         )
    );
  end if;

  if p_notice.kind = 'waitlist_offer' then
    return exists (
      select 1 from public.waitlist_offers o
       where o.id = app.try_uuid(split_part(p_notice.dedupe_key, ':', 2))
         and o.status = 'live'
    );
  end if;

  if p_notice.kind = 'waitlist_rush' then
    select * into v_entry
      from public.waitlist_entries e
     where e.id = app.try_uuid(p_notice."values" ->> 'entry_id');
    select * into v_game from public.games where id = p_notice.game_id;
    return coalesce(v_entry.status = 'waiting', false)
       and v_game.status = 'open'
       and v_game.starts_at > now()
       and (app.takeable_spot(
             v_game,
             (select m.favourite_position from public.club_members m
               where m.club_id = v_game.club_id and m.person_id = v_entry.person_id),
             now()
           )).id is not null;
  end if;

  if p_notice.kind not in ('game_reminder', 'game_changed') then
    return true;
  end if;

  select * into v_booking from public.bookings where id = p_notice.booking_id;
  select * into v_game from public.games where id = p_notice.game_id;
  if p_notice.kind = 'game_changed' and p_notice.booking_id is null then
    -- Sent to someone who was waiting: still waiting, or booked since.
    return coalesce(v_game.status <> 'cancelled', false)
       and (
         exists (
           select 1 from public.waitlist_entries e
            where e.game_id = v_game.id and e.person_id = v_payer and e.status = 'waiting'
         )
         or exists (
           select 1 from public.bookings b
            where b.game_id = v_game.id and b.person_id = v_payer and b.status = 'active'
         )
       );
  end if;
  if v_booking.id is null or v_booking.status <> 'active' or v_game.id is null then
    return false;
  end if;

  if p_notice.kind = 'game_changed' then
    return v_game.status <> 'cancelled';
  end if;

  return v_game.status = 'open'
     and v_game.starts_at > now()
     and (p_notice."values" ->> 'starts_at')::timestamptz = v_game.starts_at;
end;
$function$;
