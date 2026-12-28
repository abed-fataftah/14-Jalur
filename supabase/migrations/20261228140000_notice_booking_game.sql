-- Spec 0009, build step 3: booking and game notices. An admin move or
-- remove, a booking undo, a game edit (gathered for 10 minutes), a cancel
-- and a newly opened weekly game each write their notices in their own
-- transaction. The minute sweep makes the game reminders. A player can
-- switch off game reminders and "next game open" messages.

-- ---------------------------------------------------------------------------
-- 1. Settings: how long before kickoff the reminder goes (AC-5)
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column game_reminder_hours integer not null default 24,
  add constraint clubs_game_reminder_hours_check check (game_reminder_hours between 1 and 72);

-- ---------------------------------------------------------------------------
-- 2. app.notify learns an optional send time
-- ---------------------------------------------------------------------------
-- From 20261228120000_notices.sql, with p_send_at: the earliest time the
-- WhatsApp copy may go (the 10 minute game_changed gathering). Quiet hours
-- still apply on top of it. Unchanged otherwise.
drop function app.notify(app.actor, uuid, text, uuid, uuid, uuid, uuid, uuid, jsonb, text, boolean);

create function app.notify(
  p_actor       app.actor,
  p_club_id     uuid,
  p_kind        text,
  p_person_id   uuid,
  p_game_id     uuid,
  p_booking_id  uuid,
  p_proof_id    uuid,
  p_activity_id uuid,
  p_values      jsonb,
  p_dedupe_key  text,
  p_urgent      boolean,
  p_send_at     timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person      public.people;
  v_member      public.club_members;
  v_responsible public.people;
  v_receiver    uuid;
  v_about       uuid;
  v_values      jsonb := coalesce(p_values, '{}'::jsonb);
  v_status      text := 'waiting';
  v_switch_on   boolean;
  v_send_after  timestamptz;
  v_id          uuid;
begin
  -- Who acted is kept on the activity row, not here.
  perform p_actor;

  select * into v_person from public.people where id = p_person_id;
  if v_person.id is null
     or v_person.merged_into_id is not null
     or v_person.removed_at is not null then
    return null;
  end if;

  select * into v_member
    from public.club_members
   where club_id = p_club_id and person_id = v_person.id;
  if v_member.status in ('removed', 'merged') then
    return null;
  end if;

  if v_person.phone is not null then
    v_receiver := v_person.id;
  elsif v_person.responsible_person_id is not null then
    select * into v_responsible
      from public.people
     where id = app.resolve_person(v_person.responsible_person_id);
    if v_responsible.phone is not null and v_responsible.removed_at is null then
      v_receiver := v_responsible.id;
      v_about := v_person.id;
      v_values := v_values || jsonb_build_object(
        'about_name', coalesce(v_member.display_name, v_person.full_name)
      );
    end if;
  end if;

  if v_receiver is null then
    -- No phone of their own and no responsible person with one: no second hop.
    v_receiver := v_person.id;
    v_status := 'no_recipient';
  else
    -- A routed notice follows the receiver's switches.
    select case p_kind
             when 'game_reminder' then m.remind_games
             when 'next_game_open' then m.notify_next_game
             else true
           end
      into v_switch_on
      from public.club_members m
     where m.club_id = p_club_id and m.person_id = v_receiver;
    if v_switch_on is false then
      v_status := 'opted_out';
    end if;
  end if;

  v_send_after := app.next_send_time(p_club_id, coalesce(p_send_at, now()), p_urgent);

  insert into public.notices (
    club_id, person_id, about_person_id, kind, game_id, booking_id, proof_id,
    activity_id, "values", dedupe_key, urgent, send_after, whatsapp_status
  )
  values (
    p_club_id, v_receiver, v_about, p_kind, p_game_id, p_booking_id, p_proof_id,
    p_activity_id, v_values, p_dedupe_key, p_urgent, v_send_after, v_status
  )
  on conflict (club_id, dedupe_key) do nothing
  returning id into v_id;

  if v_id is null then
    return null;
  end if;

  if v_status = 'waiting' then
    perform app.enqueue_job('send_notice', 'app', v_id, v_send_after);
  end if;
  perform app.signal_person(v_receiver);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Small shared pieces
-- ---------------------------------------------------------------------------
-- A game notice is urgent when kickoff is within 12 hours (AC-14).
create function app.kickoff_soon(p_starts_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_starts_at <= now() + interval '12 hours';
$$;

-- What every game notice says about the game: kickoff and field name.
create function app.notice_game_values(p_game public.games)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'starts_at', p_game.starts_at,
    'field_name', (select f.name from public.fields f where f.id = p_game.field_id)
  );
$$;

-- ---------------------------------------------------------------------------
-- 4. The notices for booking and game events
-- ---------------------------------------------------------------------------
-- booking_moved for one booking whose spot an admin (or an undo) changed
-- (AC-2). The from spot is given; the to spot is where it is now. One per
-- person per activity, so a swap tells both.
create function app.notify_booking_moved(
  p_actor        app.actor,
  p_booking_id   uuid,
  p_activity_id  uuid,
  p_from_slot_no integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_game    public.games;
  v_to      public.spots;
  v_from    public.spots;
begin
  select * into v_booking from public.bookings where id = p_booking_id;
  select * into v_game from public.games where id = v_booking.game_id;
  select * into v_to from public.spots where id = v_booking.spot_id;
  select * into v_from from public.spots where game_id = v_game.id and slot_no = p_from_slot_no;

  return app.notify(
    p_actor, v_game.club_id, 'booking_moved', v_booking.person_id,
    v_game.id, v_booking.id, null, p_activity_id,
    app.notice_game_values(v_game) || jsonb_build_object(
      'from_slot_no', p_from_slot_no,
      'from_slot_role', coalesce(v_from.role, 'any'),
      'to_slot_no', v_to.slot_no,
      'to_slot_role', v_to.role
    ),
    'booking_moved:' || p_activity_id::text || ':' || v_booking.person_id::text,
    app.kickoff_soon(v_game.starts_at)
  );
end;
$$;

-- booking_removed for a booking an admin (or an undo) ended (AC-2).
create function app.notify_booking_removed(
  p_actor       app.actor,
  p_booking_id  uuid,
  p_activity_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_game    public.games;
begin
  select * into v_booking from public.bookings where id = p_booking_id;
  select * into v_game from public.games where id = v_booking.game_id;

  return app.notify(
    p_actor, v_game.club_id, 'booking_removed', v_booking.person_id,
    v_game.id, v_booking.id, null, p_activity_id,
    app.notice_game_values(v_game),
    'booking_removed:' || v_booking.id::text,
    app.kickoff_soon(v_game.starts_at)
  );
end;
$$;

-- game_changed after a game edit (AC-3). Only kickoff, field and price
-- count. The values hold the changed ones before and after, and the
-- kickoff as it is now, so the message can always name the game. Each active booking gets one notice, gathered for 10 minutes: a
-- later edit before it is sent updates "after" and keeps "before" from the
-- first edit, and when the two end up equal the notice is not needed.
create function app.notify_game_changed(
  p_actor       app.actor,
  p_old         public.games,
  p_new         public.games,
  p_activity_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old_vals jsonb;
  v_new_vals jsonb;
  v_booking  public.bookings;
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

  for v_booking in
    select * from public.bookings b
     where b.game_id = p_new.id and b.status = 'active'
     order by b.created_at, b.id
  loop
    -- The notice still gathering for this booking, if any. Locked, so a
    -- send at the same moment runs before or after this, never between.
    select * into v_row
      from public.notices n
     where n.game_id = p_new.id
       and n.booking_id = v_booking.id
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
        p_actor, p_new.club_id, 'game_changed', v_booking.person_id,
        p_new.id, v_booking.id, null, p_activity_id,
        jsonb_build_object('starts_at', p_new.starts_at, 'before', v_before, 'after', v_after),
        'game_changed:' || p_new.id::text || ':' || v_booking.person_id::text
          || ':' || p_activity_id::text,
        v_urgent,
        case when v_urgent then now() else now() + interval '10 minutes' end
      );
    end if;
  end loop;
end;
$$;

-- game_cancelled to every active booking (AC-4). First every notice of the
-- game still waiting to go, except hold_expired, is replaced and never sent.
create function app.notify_game_cancelled(
  p_actor       app.actor,
  p_game        public.games,
  p_activity_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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
end;
$$;

-- next_game_open for a weekly game just opened (AC-6): each active account
-- or managed member who played in this series in the last 56 days (an
-- active booking, or one ended at or after kickoff). Blocked members are
-- left out on purpose: they cannot book.
create function app.notify_next_game_open(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_game   public.games;
  v_values jsonb;
  v_person uuid;
begin
  select * into v_game from public.games where id = p_game_id;
  if v_game.series_id is null then
    return;
  end if;
  v_values := app.notice_game_values(v_game) || jsonb_build_object('price_sen', v_game.price_sen);

  for v_person in
    with played as (
      select distinct app.resolve_person(b.person_id) as person_id
        from public.bookings b
        join public.games pg on pg.id = b.game_id
       where pg.series_id = v_game.series_id
         and pg.id <> v_game.id
         and pg.starts_at >= now() - interval '56 days'
         and pg.starts_at <= now()
         and (
           b.status = 'active'
           or (b.status in ('cancelled', 'removed') and b.ended_at >= pg.starts_at)
         )
    )
    select p.person_id
      from played p
      join public.club_members m
        on m.club_id = v_game.club_id and m.person_id = p.person_id
     where m.member_kind in ('account', 'managed')
       and m.status = 'active'
     order by p.person_id
  loop
    perform app.notify(
      app.system_actor(), v_game.club_id, 'next_game_open', v_person,
      v_game.id, null, null, null,
      v_values,
      'next_game_open:' || v_game.id::text || ':' || v_person::text,
      false
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Checked again just before sending (AC-13)
-- ---------------------------------------------------------------------------
-- False when the reason for the notice has gone. game_reminder: the booking
-- is still active, the game open, not kicked off, and kickoff is still the
-- time the reminder names (a moved kickoff gets its own reminder).
-- game_changed: the booking is still active and the game not cancelled.
-- Build step 4 adds the payment kinds. Every other kind always sends.
create function app.notice_still_needed(p_notice public.notices)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_game    public.games;
begin
  if p_notice.kind not in ('game_reminder', 'game_changed') then
    return true;
  end if;

  select * into v_booking from public.bookings where id = p_notice.booking_id;
  select * into v_game from public.games where id = p_notice.game_id;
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
$$;

-- ---------------------------------------------------------------------------
-- 6. The hooks: each function from its latest definition, plus its notices
-- ---------------------------------------------------------------------------
-- admin_move_booking, from its latest definition (20261226130000_activity_record_bookings.sql), plus its notices.
create or replace function app.admin_move_booking(
  p_actor                       app.actor,
  p_request_id                  uuid,
  p_booking_id                  uuid,
  p_slot_no                     integer,
  p_expected_holder_booking_id  uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
    begin
      update public.bookings set spot_id = v_spot.id where id = v_booking.id;
    exception when unique_violation then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end;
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

  return app.save_request(
    p_request_id, p_actor, 'admin_move_booking',
    jsonb_build_object(
      'booking_id', v_booking.id,
      'swapped_booking_id', case when v_holder.id is null then null else v_holder.id end,
      'activity_id', v_activity
    )
  );
end;
$$;

-- admin_remove_booking, from its latest definition (20261226120000_activity_record.sql), plus its notices.
create or replace function app.admin_remove_booking(
  p_actor      app.actor,
  p_request_id uuid,
  p_booking_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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

  return app.save_request(
    p_request_id, p_actor, 'admin_remove_booking',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

-- undo_activity, from its latest definition (20261227150000_pay_timing_limits.sql), plus its notices.
create or replace function app.undo_activity(
  p_actor       app.actor,
  p_request_id  uuid,
  p_activity_id uuid,
  p_reason      text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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

  return app.save_request(
    p_request_id, p_actor, 'undo_activity',
    jsonb_build_object('undo_activity_id', v_undo, 'activity_id', v_row.id)
  );
end;
$$;

-- update_game, from its latest definition (20261227150000_pay_timing_limits.sql), plus its notices.
create or replace function app.update_game(
  p_actor              app.actor,
  p_request_id         uuid,
  p_game_id            uuid,
  p_expected_version   integer,
  p_field_id           uuid,
  p_local_date         text,
  p_local_start        text,
  p_duration_minutes   integer,
  p_players_per_side   integer,
  p_formation          text,
  p_player_limit       integer,
  p_price_sen          integer,
  p_field_cost_sen     integer,
  p_positions_matter   boolean,
  p_name               text,
  p_apply_to           text,
  p_repeat_weekly      boolean,
  p_keepers_open_hours integer,
  p_payment_timing     text,
  p_hold_minutes       integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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

  return app.save_request(
    p_request_id, p_actor, 'update_game',
    jsonb_build_object('game_id', p_game_id, 'version', v_game.version, 'activity_id', v_activity)
  );
end;
$$;

-- cancel_game, from its latest definition (20261226140000_activity_record_owner.sql), plus its notices.
create or replace function app.cancel_game(
  p_actor       app.actor,
  p_request_id  uuid,
  p_game_id     uuid,
  p_stop_series boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_game     public.games;
  v_count    integer := 0;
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
  perform app.notify_game_cancelled(p_actor, v_game, v_activity);

  return app.save_request(
    p_request_id, p_actor, 'cancel_game',
    jsonb_build_object('game_id', p_game_id, 'activity_id', v_activity)
  );
end;
$$;

-- open_series_games, from its latest definition (20261226140000_activity_record_owner.sql), plus its notices.
create or replace function app.open_series_games()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id        uuid;
  v_series    public.game_series;
  v_time_zone text;
  v_latest    timestamptz;
  v_after     timestamptz;
  v_local     timestamp;
  v_date      date;
  v_starts_at timestamptz;
  v_game_id   uuid;
begin
  for v_id in select id from public.game_series where stopped_at is null order by created_at, id loop
    begin
      select * into v_series from public.game_series where id = v_id for update skip locked;
      if not found or v_series.stopped_at is not null then
        continue;
      end if;

      if exists (
        select 1 from public.games
         where series_id = v_series.id
           and starts_at + make_interval(mins => duration_minutes) > now()
      ) then
        continue;
      end if;

      select starts_at + make_interval(mins => duration_minutes) into v_latest
        from public.games
       where series_id = v_series.id
       order by starts_at desc
       limit 1;
      if v_latest is null then
        continue;
      end if;

      select time_zone into v_time_zone from public.clubs where id = v_series.club_id;
      v_after := greatest(v_latest, now());
      v_local := v_after at time zone v_time_zone;
      v_date := v_local::date + ((v_series.weekday - extract(isodow from v_local)::integer + 7) % 7);
      v_starts_at := (v_date + v_series.start_time) at time zone v_time_zone;
      if v_starts_at <= v_after then
        v_starts_at := ((v_date + 7) + v_series.start_time) at time zone v_time_zone;
      end if;

      v_game_id := null;
      insert into public.games (
        club_id, field_id, starts_at, duration_minutes, players_per_side, formation,
        price_sen, player_limit, field_cost_sen, positions_matter, name, series_id,
        keepers_open_hours
      ) values (
        v_series.club_id, v_series.field_id, v_starts_at, v_series.duration_minutes,
        v_series.players_per_side, v_series.formation, v_series.price_sen,
        v_series.player_limit, v_series.field_cost_sen, v_series.positions_matter,
        v_series.name, v_series.id, v_series.keepers_open_hours
      )
      on conflict (series_id, starts_at) where series_id is not null do nothing
      returning id into v_game_id;

      if v_game_id is not null then
        perform app.reshape_spots(v_game_id);
        perform app.record_activity(
          app.system_actor(), v_series.club_id, 'game_opened', null, v_game_id,
          null, null, null, null,
          '{}'::jsonb,
          jsonb_build_object('series_id', v_series.id, 'starts_at', v_starts_at),
          null, '{}'::uuid[]
        );
        -- Spec 0009 AC-6: tell who played this series lately.
        perform app.notify_next_game_open(v_game_id);
      end if;
    exception when others then
      raise warning 'app.open_series_games: series % failed: %', v_id, sqlerrm;
    end;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Sending checks the reason again
-- ---------------------------------------------------------------------------
-- prepare_notice, from 20261228120000_notices.sql, with the AC-13 check.
create or replace function app.prepare_notice(p_actor app.actor, p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice   public.notices;
  v_person   public.people;
  v_member   public.club_members;
  v_club     public.clubs;
  v_template text;
  v_locale   text;
  v_sid      text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_notice from public.notices where id = p_notice_id for update;
  if v_notice.id is null or v_notice.whatsapp_status <> 'waiting' then
    return null;
  end if;

  -- The switch, read again: it may have gone off since the notice was made.
  select * into v_member
    from public.club_members
   where club_id = v_notice.club_id and person_id = v_notice.person_id;
  if (v_notice.kind = 'game_reminder' and v_member.remind_games is false)
     or (v_notice.kind = 'next_game_open' and v_member.notify_next_game is false) then
    update public.notices
       set whatsapp_status = 'opted_out', status_at = now()
     where id = v_notice.id;
    return null;
  end if;

  -- The reason, read again (AC-13): gone means not needed, not sent.
  if not app.notice_still_needed(v_notice) then
    update public.notices
       set whatsapp_status = 'not_needed', status_at = now()
     where id = v_notice.id;
    perform app.signal_person(v_notice.person_id);
    return null;
  end if;

  -- The receiver's phone, read again.
  select * into v_person from public.people where id = v_notice.person_id;
  if v_person.phone is null then
    update public.notices
       set whatsapp_status = 'no_recipient', status_at = now()
     where id = v_notice.id;
    perform app.signal_person(v_notice.person_id);
    return null;
  end if;

  v_template := case
    when v_notice.kind = 'booking_received'
         and coalesce((v_notice."values" ->> 'payable')::boolean, false)
      then 'booking_received_pay'
    else v_notice.kind
  end;

  select t.content_sid, t.locale into v_sid, v_locale
    from public.notice_templates t
   where t.kind = v_template
     and t.locale in (v_person.locale, 'en')
   order by (t.locale = v_person.locale) desc
   limit 1;

  if v_sid is null then
    update public.notices
       set whatsapp_status = 'failed', failure_reason = 'template_missing', status_at = now()
     where id = v_notice.id;
    perform app.signal_person(v_notice.person_id);
    return null;
  end if;

  select * into v_club from public.clubs where id = v_notice.club_id;

  return jsonb_build_object(
    'notice_id', v_notice.id,
    'kind', v_notice.kind,
    'template', v_template,
    'locale', v_locale,
    'phone', v_person.phone,
    'values', v_notice."values",
    'content_sid', v_sid,
    'club_time_zone', v_club.time_zone,
    'currency', v_club.currency,
    'game_id', v_notice.game_id,
    'booking_id', v_notice.booking_id,
    'proof_id', v_notice.proof_id
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. The minute sweep makes the game reminders (AC-5)
-- ---------------------------------------------------------------------------
-- From 20261228130000_notice_delivery.sql, with the game reminders before
-- the stuck notice check. A booking in an open game gets one reminder once
-- kickoff is within the club's reminder hours, unless it was made inside
-- that window. The key names the kickoff, so a moved kickoff gets its own.
-- p_now is for tests.
create or replace function app.notice_sweep(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
  v_r      record;
  v_key    text;
begin
  for v_r in
    select b.id as booking_id, b.person_id, g.id as game_id, g.club_id, g.starts_at,
           f.name as field_name, s.slot_no, s.role as slot_role
      from public.games g
      join public.clubs c on c.id = g.club_id
      join public.bookings b on b.game_id = g.id and b.status = 'active'
      join public.spots s on s.id = b.spot_id
      left join public.fields f on f.id = g.field_id
     where g.status = 'open'
       and g.starts_at > p_now
       -- The longest reminder window, so the games index does the work.
       and g.starts_at <= p_now + interval '72 hours'
       and g.starts_at - make_interval(hours => c.game_reminder_hours) <= p_now
       and b.created_at < g.starts_at - make_interval(hours => c.game_reminder_hours)
       and not exists (
         select 1
           from public.notices n
          where n.club_id = g.club_id
            and n.dedupe_key = 'game_reminder:' || g.id::text || ':' || b.person_id::text
                               || ':' || extract(epoch from g.starts_at)::bigint::text
       )
     order by g.starts_at, b.created_at, b.id
  loop
    v_key := 'game_reminder:' || v_r.game_id::text || ':' || v_r.person_id::text
             || ':' || extract(epoch from v_r.starts_at)::bigint::text;
    perform app.notify(
      app.system_actor(), v_r.club_id, 'game_reminder', v_r.person_id,
      v_r.game_id, v_r.booking_id, null, null,
      jsonb_build_object(
        'starts_at', v_r.starts_at,
        'field_name', v_r.field_name,
        'slot_no', v_r.slot_no,
        'slot_role', v_r.slot_role
      ),
      v_key,
      false
    );
  end loop;

  -- Stuck notices (AC-19): a waiting notice more than an hour past its
  -- send time with no open send_notice job (the job died) becomes failed
  -- with unknown, so it shows on the Messages screen.
  for v_person in
    with stuck as (
      update public.notices n
         set whatsapp_status = 'failed',
             failure_reason = 'unknown',
             status_at = now()
       where n.whatsapp_status = 'waiting'
         and n.send_after < p_now - interval '1 hour'
         and not exists (
           select 1
             from public.jobs j
            where j.record_id = n.id
              and j.kind = 'send_notice'
              and j.status in ('due', 'running')
         )
      returning n.person_id
    )
    select distinct s.person_id from stuck s
  loop
    perform app.signal_person(v_person);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. The two notice switches (AC-17)
-- ---------------------------------------------------------------------------
-- The caller's own switches in their club. Settings, safe to repeat: no
-- request_id and not recorded. A switch that goes off also stops a notice
-- of that kind still waiting to go (prepare_notice reads it again).
create function app.save_notice_switches(
  p_actor            app.actor,
  p_remind_games     boolean,
  p_notify_next_game boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club   uuid;
  v_member public.club_members;
begin
  if p_actor.kind is distinct from 'person' then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  if p_remind_games is null or p_notify_next_game is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  v_club := app.actor_club(p_actor);
  select * into v_member
    from public.club_members m
   where m.club_id = v_club and m.person_id = p_actor.person_id
     for update;
  if v_member.id is null or v_member.status in ('removed', 'merged') then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;

  update public.club_members
     set remind_games = p_remind_games,
         notify_next_game = p_notify_next_game
   where id = v_member.id;

  return jsonb_build_object(
    'remind_games', p_remind_games,
    'notify_next_game', p_notify_next_game
  );
end;
$$;

-- The viewer's switches, for /notices. Null when they are not a member.
create function app.notice_switches(p_viewer_person_id uuid, p_club_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'remind_games', m.remind_games,
           'notify_next_game', m.notify_next_game
         )
    from public.club_members m
   where m.club_id = p_club_id
     and m.person_id = p_viewer_person_id
     and m.status not in ('removed', 'merged');
$$;

-- ---------------------------------------------------------------------------
-- 10. Wrappers
-- ---------------------------------------------------------------------------
create function api.save_notice_switches(remind_games boolean, notify_next_game boolean)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.save_notice_switches(app.current_actor(), remind_games, notify_next_game);
$$;

create function api.system_notice_switches(viewer_person_id uuid, club_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.notice_switches(viewer_person_id, club_id);
$$;

-- ---------------------------------------------------------------------------
-- 11. Grants
-- ---------------------------------------------------------------------------
revoke execute on function app.kickoff_soon(timestamptz) from public, anon, authenticated;
revoke execute on function app.notice_game_values(public.games) from public, anon, authenticated;
revoke execute on function app.notify_booking_moved(app.actor, uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function app.notify_booking_removed(app.actor, uuid, uuid) from public, anon, authenticated;
revoke execute on function app.notify_game_changed(app.actor, public.games, public.games, uuid) from public, anon, authenticated;
revoke execute on function app.notify_game_cancelled(app.actor, public.games, uuid) from public, anon, authenticated;
revoke execute on function app.notify_next_game_open(uuid) from public, anon, authenticated;
revoke execute on function app.notice_still_needed(public.notices) from public, anon, authenticated;
revoke execute on function app.notify(app.actor, uuid, text, uuid, uuid, uuid, uuid, uuid, jsonb, text, boolean, timestamptz) from public, anon, authenticated;

grant execute on function app.save_notice_switches(app.actor, boolean, boolean) to authenticated;
grant execute on function api.save_notice_switches(boolean, boolean) to authenticated;

grant execute on function app.notice_switches(uuid, uuid) to service_role;
grant execute on function api.system_notice_switches(uuid, uuid) to service_role;
