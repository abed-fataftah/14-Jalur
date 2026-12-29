-- Spec 0010, build step 4: the owner tools. See, add to, reorder and remove
-- from the queue, undo a removal, and the two waitlist settings.

-- ---------------------------------------------------------------------------
-- 1. Find a club player, or find or make a walk up
-- ---------------------------------------------------------------------------
-- Shared by adding a booking and adding to the waitlist (spec 0006 AC-13).
-- The caller holds the game lock and has checked the bookings power.
create function app.find_or_add_player(
  p_club_id uuid, p_person_id uuid, p_walk_up_name text, p_walk_up_phone text,
  out person_id uuid, out existing boolean, out created boolean
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name   text := btrim(coalesce(p_walk_up_name, ''));
  v_phone  text := nullif(btrim(coalesce(p_walk_up_phone, '')), '');
  v_member public.club_members;
  v_full   text;
begin
  existing := false;
  created := false;

  if (p_person_id is null) = (p_walk_up_name is null) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_person_id is not null then
    person_id := app.resolve_person(p_person_id);
    select * into v_member
      from public.club_members m
     where m.club_id = p_club_id and m.person_id = find_or_add_player.person_id;
    if v_member.id is null then
      raise exception using errcode = 'P0001', message = 'not_a_member';
    end if;
    perform app.require_active_row(v_member);
    existing := true;
    return;
  end if;

  if char_length(v_name) not between 1 and 40 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if v_phone is not null then
    if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
      raise exception using errcode = 'P0001', message = 'invalid_phone';
    end if;
    perform app.lock_phone(v_phone);
    select p.id into person_id from public.people p where p.phone = v_phone;
    if person_id is not null then
      person_id := app.resolve_person(person_id);
      existing := true;
      select * into v_member
        from public.club_members m
       where m.club_id = p_club_id and m.person_id = find_or_add_player.person_id;
      perform app.require_active_row(v_member);
    end if;
  end if;

  -- The writes. A known person with no member row in the club gets one.
  if person_id is null then
    insert into public.people (full_name, phone)
    values (v_name, v_phone)
    returning id into person_id;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (p_club_id, find_or_add_player.person_id, 'player', 'walk_up', v_name, 'active');
    created := true;
  elsif v_member.id is null then
    select p.full_name into v_full from public.people p where p.id = find_or_add_player.person_id;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (
      p_club_id, find_or_add_player.person_id, 'player', 'walk_up',
      left(btrim(coalesce(v_full, v_name)), 40), 'active'
    );
  end if;
end;
$$;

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
  v_player   record;
  v_person   uuid;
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

  select * into v_player
    from app.find_or_add_player(v_game.club_id, p_person_id, p_walk_up_name, p_walk_up_phone);
  v_person := v_player.person_id;

  perform app.require_admin_write(v_game, v_now);

  if v_player.existing and exists (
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
    )) || jsonb_build_object('walk_up_created', v_player.created),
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
      'existing_person', v_player.existing, 'activity_id', v_activity
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The queue, changed by an admin
-- ---------------------------------------------------------------------------
create function app.admin_add_waiting(
  p_actor app.actor, p_request_id uuid, p_game_id uuid, p_person_id uuid,
  p_walk_up_name text, p_walk_up_phone text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_player   record;
  v_entry    uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_add_waiting');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  perform app.require_power(p_actor, v_game.club_id, 'bookings', p_person_id);
  select * into v_player
    from app.find_or_add_player(v_game.club_id, p_person_id, p_walk_up_name, p_walk_up_phone);

  if v_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if v_game.starts_at <= v_now then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
  if exists (
    select 1 from public.bookings b
     where b.game_id = p_game_id and b.person_id = v_player.person_id and b.status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
     where e.game_id = p_game_id and e.person_id = v_player.person_id and e.status = 'waiting'
  ) then
    raise exception using errcode = 'P0001', message = 'already_waiting';
  end if;
  if (app.takeable_spot(
       v_game,
       (select m.favourite_position from public.club_members m
         where m.club_id = v_game.club_id and m.person_id = v_player.person_id),
       v_now
     )).id is not null then
    raise exception using errcode = 'P0001', message = 'spot_free';
  end if;

  v_entry := app.add_waiting(p_actor, v_game, v_player.person_id);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'waitlist_joined', p_request_id, v_game.id, null, null, null, null,
    '{}'::jsonb, jsonb_build_object('entry_id', v_entry), null, array[v_player.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'admin_add_waiting',
    jsonb_build_object(
      'entry_id', v_entry, 'person_id', v_player.person_id,
      'existing_person', v_player.existing, 'activity_id', v_activity
    )
  );
end;
$$;

-- Gives every waiting place a new position from 1 up, in this order.
create function app.renumber_waiting(p_entry_ids uuid[])
returns void
language sql
security definer
set search_path = ''
as $$
  update public.waitlist_entries e
     set "position" = x.n
    from unnest(p_entry_ids) with ordinality as x (id, n)
   where e.id = x.id;
$$;

-- The entry an admin acts on, its game locked, the power checked and the entry
-- still waiting before kickoff.
create function app.lock_admin_waiting(
  p_actor app.actor, p_entry_id uuid, out entry public.waitlist_entries, out game public.games
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_game_id uuid;
begin
  select e.game_id into v_game_id from public.waitlist_entries e where e.id = p_entry_id;
  if v_game_id is null then
    raise exception using errcode = 'P0001', message = 'not_waiting';
  end if;
  game := app.lock_game(v_game_id);
  select * into entry from public.waitlist_entries e where e.id = p_entry_id for update;
  perform app.require_power(p_actor, game.club_id, 'bookings', entry.person_id);
  if entry.status <> 'waiting' then
    raise exception using errcode = 'P0001', message = 'not_waiting';
  end if;
  if game.starts_at <= clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
end;
$$;

create function app.admin_move_waiting(
  p_actor app.actor, p_request_id uuid, p_entry_id uuid, p_before_entry_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_locked   record;
  v_entry    public.waitlist_entries;
  v_order    uuid[];
  v_rest     uuid[];
  v_rank     integer;
  v_at       integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_move_waiting');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_locked from app.lock_admin_waiting(p_actor, p_entry_id);
  v_entry := v_locked.entry;
  v_order := array(
    select r.entry_id from app.waitlist_ranks(v_entry.game_id) r order by r.rank
  );
  if p_before_entry_id is not null and not (p_before_entry_id = any (v_order)) then
    raise exception using errcode = 'P0001', message = 'not_waiting';
  end if;
  v_rank := array_position(v_order, v_entry.id);
  v_rest := array_remove(v_order, v_entry.id);
  v_at := case
    when p_before_entry_id is null then cardinality(v_rest) + 1
    when p_before_entry_id = v_entry.id then v_rank
    else array_position(v_rest, p_before_entry_id)
  end;

  if v_at = v_rank then
    -- Already there: success with no write, no signal and no record.
    return app.save_request(
      p_request_id, p_actor, 'admin_move_waiting', jsonb_build_object('activity_id', null)
    );
  end if;

  perform app.renumber_waiting(v_rest[:v_at - 1] || v_entry.id || v_rest[v_at:]);
  perform app.signal_game(v_entry.game_id);
  v_activity := app.record_activity(
    p_actor, v_entry.club_id, 'waitlist_moved', p_request_id, v_entry.game_id,
    null, null, null, null,
    jsonb_build_object('entry_id', v_entry.id, 'rank', v_rank),
    jsonb_build_object('rank', v_at),
    null, array[v_entry.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'admin_move_waiting', jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

create function app.admin_remove_waiting(p_actor app.actor, p_request_id uuid, p_entry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_locked   record;
  v_entry    public.waitlist_entries;
  v_game     public.games;
  v_order    uuid[];
  v_rank     integer;
  v_offer    uuid;
  v_now      timestamptz;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_remove_waiting');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_locked from app.lock_admin_waiting(p_actor, p_entry_id);
  v_entry := v_locked.entry;
  v_game := v_locked.game;
  v_now := clock_timestamp();
  v_order := array(
    select r.entry_id from app.waitlist_ranks(v_entry.game_id) r order by r.rank
  );
  v_rank := array_position(v_order, v_entry.id);

  select o.id into v_offer
    from public.waitlist_offers o where o.entry_id = v_entry.id and o.status = 'live';
  if v_offer is not null then
    perform app.withdraw_offer(v_offer, false, false, v_now);
  end if;
  update public.waitlist_entries
     set status = 'removed', ended_at = v_now
   where id = v_entry.id;
  perform app.signal_game(v_entry.game_id);

  v_activity := app.record_activity(
    p_actor, v_entry.club_id, 'waitlist_removed', p_request_id, v_entry.game_id,
    null, null, null, null,
    jsonb_strip_nulls(jsonb_build_object(
      'entry_id', v_entry.id, 'rank', v_rank, 'next_entry_id', v_order[v_rank + 1]
    )),
    jsonb_build_object('status', 'removed'),
    null, array[v_entry.person_id]
  );
  perform app.notify(
    p_actor, v_game.club_id, 'waitlist_removed', v_entry.person_id,
    v_game.id, null, null, v_activity,
    app.notice_game_values(v_game),
    'waitlist_removed:' || v_activity::text,
    app.kickoff_soon(v_game.starts_at)
  );
  perform app.fill_waitlist(v_entry.game_id);

  return app.save_request(
    p_request_id, p_actor, 'admin_remove_waiting', jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Undo a removal
-- ---------------------------------------------------------------------------
create or replace function app.activity_power(p_row activity, OUT needed_power text, OUT subject_person_id uuid)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  case
    when p_row.action in ('booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended') then
      needed_power := 'bookings';
      select b.person_id into subject_person_id from public.bookings b where b.id = p_row.booking_id;
    when p_row.action = 'waitlist_removed' then
      needed_power := 'bookings';
      select e.person_id into subject_person_id
        from public.waitlist_entries e
       where e.id = app.try_uuid(p_row.before ->> 'entry_id');
    when p_row.action = 'charge_added' then
      needed_power := 'payments';
      select c.person_id into subject_person_id from public.charges c where c.id = p_row.charge_id;
    when p_row.action = 'payment_recorded' then
      select case when p.method = 'cash' then 'cash' else 'payments' end, p.payer_person_id
        into needed_power, subject_person_id
        from public.payments p
       where p.id = p_row.payment_id;
    when p_row.action in ('proof_approved', 'proof_rejected') then
      needed_power := 'payments';
      select pp.person_id into subject_person_id
        from public.payment_proofs pp
       where pp.id = app.try_uuid(p_row.after ->> 'proof_id');
    when p_row.action = 'cash_recorded' then
      needed_power := 'cash';
      select p.payer_person_id into subject_person_id
        from public.payments p
       where p.id = p_row.payment_id;
    when p_row.action in ('role_changed', 'powers_changed', 'cash_handed_over') then
      needed_power := 'owner';
    else
      needed_power := null;
  end case;
end;
$function$;

create or replace function app.activity_undoable(p_row activity, p_actor app.actor)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_power record;
  v_game  public.games;
begin
  if p_row.action not in (
       'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
       'charge_added', 'payment_recorded', 'role_changed', 'powers_changed',
       'proof_approved', 'proof_rejected', 'cash_recorded', 'cash_handed_over',
       'waitlist_removed'
     )
     or p_row.actor_kind <> 'person'
     or p_row.imported then
    return false;
  end if;
  if exists (select 1 from public.activity u where u.undoes_activity_id = p_row.id) then
    return false;
  end if;

  select * into v_power from app.activity_power(p_row);
  if v_power.needed_power is null then
    return false;
  end if;
  if v_power.needed_power = 'owner' then
    if not app.is_active_owner(p_actor, p_row.club_id) then
      return false;
    end if;
  elsif v_power.subject_person_id is null
     or not app.has_power(p_actor, p_row.club_id, v_power.needed_power, v_power.subject_person_id) then
    return false;
  end if;

  if p_row.action like 'booking\_%' then
    select * into v_game from public.games g where g.id = p_row.game_id;
    if v_game.id is null
       or v_game.status <> 'open'
       or v_game.starts_at + make_interval(mins => v_game.duration_minutes) <= now() then
      return false;
    end if;
  end if;
  if p_row.action = 'waitlist_removed' then
    return exists (
      select 1
        from public.games g
        join public.waitlist_entries e on e.game_id = g.id
       where g.id = p_row.game_id
         and g.status = 'open'
         and g.starts_at > now()
         and e.id = app.try_uuid(p_row.before ->> 'entry_id')
         and e.status = 'removed'
    );
  end if;
  return true;
end;
$function$;

-- Back in the queue: in front of whoever was next, else at the same number,
-- else last (AC-24). The caller holds the game lock.
create function app.restore_waiting(p_game public.games, p_before jsonb, p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry public.waitlist_entries;
  v_order uuid[];
  v_at    integer;
begin
  select * into v_entry
    from public.waitlist_entries
   where id = app.try_uuid(p_before ->> 'entry_id') and game_id = p_game.id
     for update;
  if p_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if p_game.starts_at <= p_now then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
     where e.game_id = p_game.id and e.person_id = v_entry.person_id and e.status = 'waiting'
  ) then
    raise exception using errcode = 'P0001', message = 'already_waiting';
  end if;
  if exists (
    select 1 from public.bookings b
     where b.game_id = p_game.id and b.person_id = v_entry.person_id and b.status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;
  if v_entry.id is null or v_entry.status <> 'removed' then
    raise exception using errcode = 'P0001', message = 'undo_changed_since';
  end if;

  v_order := array(select r.entry_id from app.waitlist_ranks(p_game.id) r order by r.rank);
  v_at := coalesce(
    array_position(v_order, app.try_uuid(p_before ->> 'next_entry_id')),
    least((p_before ->> 'rank')::integer, cardinality(v_order) + 1)
  );
  update public.waitlist_entries
     set status = 'waiting', ended_at = null
   where id = v_entry.id;
  perform app.renumber_waiting(v_order[:v_at - 1] || v_entry.id || v_order[v_at:]);
  return v_at;
end;
$$;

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
       'proof_approved', 'proof_rejected', 'cash_recorded', 'cash_handed_over',
       'waitlist_removed'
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
  elsif v_row.action = 'waitlist_removed' then
    -- The subject lock: the game.
    v_game := app.lock_game(v_row.game_id);
    v_now := clock_timestamp();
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

    when 'waitlist_removed' then
      -- Back in the queue, near where they were (spec 0010 AC-24).
      v_slot := app.restore_waiting(v_game, v_row.before, v_now);
      v_before := jsonb_build_object('status', 'removed');
      v_after := jsonb_build_object('status', 'waiting', 'rank', v_slot);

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
    when 'waitlist_removed' then
      -- No new message, and one not sent yet has nothing left to say.
      update public.notices
         set whatsapp_status = 'not_needed', status_at = now()
       where club_id = v_club
         and dedupe_key = 'waitlist_removed:' || v_row.id::text
         and whatsapp_status = 'waiting';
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
-- 4. The two settings (AC-25)
-- ---------------------------------------------------------------------------
create function app.save_waitlist_settings(
  p_actor app.actor, p_request_id uuid, p_offer_minutes integer, p_rush_hours integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_old      public.clubs;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'save_waitlist_settings');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  if p_offer_minutes is null or p_offer_minutes not between 15 and 1440
     or p_rush_hours is null or p_rush_hours not between 0 and 48 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_old from public.clubs where id = v_club for no key update;
  update public.clubs
     set offer_minutes = p_offer_minutes, rush_hours = p_rush_hours
   where id = v_club;

  v_activity := app.record_activity(
    p_actor, v_club, 'waitlist_settings_changed', p_request_id, null, null, null, null, null,
    jsonb_build_object('offer_minutes', v_old.offer_minutes, 'rush_hours', v_old.rush_hours),
    jsonb_build_object('offer_minutes', p_offer_minutes, 'rush_hours', p_rush_hours),
    null, '{}'::uuid[]
  );

  return app.save_request(
    p_request_id, p_actor, 'save_waitlist_settings', jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. What the owner sees (AC-17)
-- ---------------------------------------------------------------------------
-- The queue in order, with what each row needs to say its state, and who each
-- offered spot is held for. Null for anyone without the games or bookings
-- power.
create function app.waitlist_queue(p_viewer_person_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app.actor := row('person', p_viewer_person_id)::app.actor;
  v_game  public.games;
begin
  select * into v_game from public.games where id = p_game_id;
  if v_game.id is null
     or not (
       app.has_power(v_actor, v_game.club_id, 'bookings')
       or app.has_power(v_actor, v_game.club_id, 'games')
     ) then
    return null;
  end if;

  return jsonb_build_object(
    'rows', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'entry_id', r.entry_id,
               'person_id', r.person_id,
               'rank', r.rank,
               'name', r.name,
               'last4', app.last4(r.person_id),
               'walk_up', m.member_kind = 'walk_up',
               'offered_until', (
                 select o.expires_at from public.waitlist_offers o
                  where o.entry_id = r.entry_id and o.status = 'live'
               ),
               'reachable', app.is_reachable(r.person_id),
               'owed_sen', case
                 when app.is_pay_blocked(v_game.club_id, app.payer_for(r.person_id))
                   then (select b.owed_sen
                           from app.balance(v_game.club_id, app.payer_for(r.person_id)) b)
               end,
               'last_offer', (
                 select o.status from public.waitlist_offers o
                  where o.entry_id = r.entry_id
                  order by o.created_at desc, o.id desc
                  limit 1
               )
             ) order by r.rank), '[]'::jsonb)
        from app.waitlist_ranks(p_game_id) r
        left join public.club_members m
          on m.club_id = v_game.club_id and m.person_id = r.person_id
    ),
    'offers', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'slot_no', s.slot_no, 'offer_id', o.id, 'person_id', r.person_id, 'name', r.name
             ) order by s.slot_no), '[]'::jsonb)
        from public.waitlist_offers o
        join public.spots s on s.id = o.spot_id
        join app.waitlist_ranks(p_game_id) r on r.entry_id = o.entry_id
       where o.game_id = p_game_id and o.status = 'live'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The doors
-- ---------------------------------------------------------------------------
create function api.admin_add_waiting(
  request_id uuid, game_id uuid, person_id uuid default null,
  walk_up_name text default null, walk_up_phone text default null
)
returns jsonb
language sql
set search_path = ''
as $$
  select app.admin_add_waiting(
    app.current_actor(), request_id, game_id, person_id, walk_up_name, walk_up_phone
  );
$$;

create function api.admin_move_waiting(
  request_id uuid, entry_id uuid, before_entry_id uuid default null
)
returns jsonb
language sql
set search_path = ''
as $$
  select app.admin_move_waiting(app.current_actor(), request_id, entry_id, before_entry_id);
$$;

create function api.admin_remove_waiting(request_id uuid, entry_id uuid)
returns jsonb
language sql
set search_path = ''
as $$
  select app.admin_remove_waiting(app.current_actor(), request_id, entry_id);
$$;

create function api.save_waitlist_settings(
  request_id uuid, offer_minutes integer, rush_hours integer
)
returns jsonb
language sql
set search_path = ''
as $$
  select app.save_waitlist_settings(app.current_actor(), request_id, offer_minutes, rush_hours);
$$;

create function api.system_waitlist_queue(viewer_person_id uuid, game_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select app.waitlist_queue(viewer_person_id, game_id);
$$;

grant execute on function app.admin_add_waiting(app.actor, uuid, uuid, uuid, text, text) to authenticated;
grant execute on function api.admin_add_waiting(uuid, uuid, uuid, text, text) to authenticated;
grant execute on function app.admin_move_waiting(app.actor, uuid, uuid, uuid) to authenticated;
grant execute on function api.admin_move_waiting(uuid, uuid, uuid) to authenticated;
grant execute on function app.admin_remove_waiting(app.actor, uuid, uuid) to authenticated;
grant execute on function api.admin_remove_waiting(uuid, uuid) to authenticated;
grant execute on function app.save_waitlist_settings(app.actor, uuid, integer, integer) to authenticated;
grant execute on function api.save_waitlist_settings(uuid, integer, integer) to authenticated;
grant execute on function app.waitlist_queue(uuid, uuid) to service_role;
grant execute on function api.system_waitlist_queue(uuid, uuid) to service_role;
