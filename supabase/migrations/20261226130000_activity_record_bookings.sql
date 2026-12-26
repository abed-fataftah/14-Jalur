-- Activity record and undo (spec 0007), build step 2: every booking write
-- records itself and returns activity_id, and every booking change can be
-- undone. Each function starts from its latest definition (spec 0006, and
-- 20261226120000_activity_record.sql for book_spot and admin_add_booking).
-- A write that changes nothing (a move to the spot already held) records
-- nothing and returns activity_id null.

-- ---------------------------------------------------------------------------
-- 1. The swap step, pulled out of admin_move_booking
-- ---------------------------------------------------------------------------
-- Two active bookings of one game trade spots in one save. Both are lifted
-- first so the one active booking per spot index lets them trade; nothing
-- outside the transaction ever sees the lifted state. The caller holds the
-- game lock and both booking rows.
create function app.swap_bookings(p_a_id uuid, p_b_id uuid, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a_spot uuid;
  v_b_spot uuid;
begin
  select spot_id into v_a_spot from public.bookings where id = p_a_id;
  select spot_id into v_b_spot from public.bookings where id = p_b_id;
  update public.bookings
     set status = 'removed', ended_at = p_now
   where id in (p_a_id, p_b_id);
  update public.bookings
     set spot_id = v_b_spot, status = 'active', ended_at = null
   where id = p_a_id;
  update public.bookings
     set spot_id = v_a_spot, status = 'active', ended_at = null
   where id = p_b_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Player writes
-- ---------------------------------------------------------------------------
create or replace function app.book_spot(
  p_actor      app.actor,
  p_request_id uuid,
  p_game_id    uuid,
  p_slot_no    integer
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
  v_member   public.club_members;
  v_position text;
  v_spot     public.spots;
  v_placed   record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'book_spot');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  -- The real time now: a write that queued behind a burst is judged when it runs.
  v_now := clock_timestamp();
  v_member := app.require_player_write(p_actor, v_game, v_now);
  v_position := coalesce(v_member.favourite_position, 'any');

  if exists (
    select 1 from public.bookings
     where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;

  if p_slot_no is not null then
    v_spot := app.open_spot(p_game_id, p_slot_no);
    if app.spot_held(v_spot.id) then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end if;
    if app.keeper_held(v_game, v_spot, v_position, v_now) then
      raise exception using errcode = 'P0001', message = 'keeper_spot_held';
    end if;
  else
    if not exists (
      select 1 from public.spots s
       where s.game_id = p_game_id and s.status = 'open' and not app.spot_held(s.id)
    ) then
      raise exception using errcode = 'P0001', message = 'game_full';
    end if;

    select s.* into v_spot
      from public.spots s
     where s.game_id = p_game_id
       and s.status = 'open'
       and not app.spot_held(s.id)
       and not app.keeper_held(v_game, s, v_position, v_now)
     order by (s.role = v_position) desc, s.slot_no
     limit 1;
    if not found then
      raise exception using errcode = 'P0001', message = 'keeper_spot_held';
    end if;
  end if;

  select * into v_placed from app.place_booking(p_actor, v_game, v_spot, p_actor.person_id);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_placed', p_request_id, v_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', v_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen
    )) || jsonb_build_object('walk_up_created', false),
    null, array[p_actor.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'book_spot',
    jsonb_build_object(
      'booking_id', v_placed.booking_id, 'slot_no', v_spot.slot_no, 'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.move_my_booking(
  p_actor      app.actor,
  p_request_id uuid,
  p_game_id    uuid,
  p_slot_no    integer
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
  v_member   public.club_members;
  v_booking  public.bookings;
  v_spot     public.spots;
  v_from     integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'move_my_booking');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  v_member := app.require_player_write(p_actor, v_game, v_now);

  select * into v_booking
    from public.bookings
   where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
     for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_booked';
  end if;

  v_spot := app.open_spot(p_game_id, p_slot_no);
  if v_spot.id = v_booking.spot_id then
    -- Already there: success with no write, no signal and no record.
    return app.save_request(
      p_request_id, p_actor, 'move_my_booking',
      jsonb_build_object(
        'booking_id', v_booking.id, 'slot_no', v_spot.slot_no, 'activity_id', null
      )
    );
  end if;
  if app.spot_held(v_spot.id) then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;
  if app.keeper_held(v_game, v_spot, v_member.favourite_position, v_now) then
    raise exception using errcode = 'P0001', message = 'keeper_spot_held';
  end if;

  select slot_no into v_from from public.spots where id = v_booking.spot_id;
  begin
    update public.bookings set spot_id = v_spot.id where id = v_booking.id;
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end;
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_moved', p_request_id, v_game.id, v_booking.id,
    null, null, null,
    jsonb_build_object('slot_no', v_from),
    jsonb_build_object('slot_no', v_spot.slot_no),
    null, array[v_booking.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'move_my_booking',
    jsonb_build_object(
      'booking_id', v_booking.id, 'slot_no', v_spot.slot_no, 'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.leave_game(
  p_actor      app.actor,
  p_request_id uuid,
  p_game_id    uuid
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
  v_booking  public.bookings;
  v_slot     integer;
  v_end      record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'leave_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  perform app.require_player_write(p_actor, v_game, v_now);

  select * into v_booking
    from public.bookings
   where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
     for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_booked';
  end if;

  select slot_no into v_slot from public.spots where id = v_booking.spot_id;
  select * into v_end
    from app.end_booking(p_actor, v_booking, 'cancelled', 'booking_left', v_now);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_ended', p_request_id, v_game.id, v_booking.id,
    null, v_end.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'cancelled',
      'reversed_charge_id', v_end.reversed_charge_id,
      'amount_sen', v_end.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'leave_game',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Admin writes
-- ---------------------------------------------------------------------------
create or replace function app.admin_add_booking(
  p_actor         app.actor,
  p_request_id    uuid,
  p_game_id       uuid,
  p_slot_no       integer,
  p_person_id     uuid,
  p_walk_up_name  text,
  p_walk_up_phone text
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
  v_name     text := btrim(coalesce(p_walk_up_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_walk_up_phone, '')), '');
  v_person   uuid;
  v_existing boolean := false;
  v_created  boolean := false;
  v_member   public.club_members;
  v_full     text;
  v_spot     public.spots;
  v_placed   record;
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
  perform app.signal_game(p_game_id);

  -- A walk up made here is part of this row, not a member_joined row.
  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_placed', p_request_id, v_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', v_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen
    )) || jsonb_build_object('walk_up_created', v_created),
    null, array[v_person]
  );

  return app.save_request(
    p_request_id, p_actor, 'admin_add_booking',
    jsonb_build_object(
      'booking_id', v_placed.booking_id, 'person_id', v_person,
      'existing_person', v_existing, 'activity_id', v_activity
    )
  );
end;
$$;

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

-- ---------------------------------------------------------------------------
-- 4. Undo, now with every booking branch (AC-7)
-- ---------------------------------------------------------------------------
-- The booking undos run only while the booking still looks exactly as the
-- change left it, else undo_changed_since. The money branches come in
-- build step 4, the role and power branches in build step 3.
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
  v_before  jsonb;
  v_after   jsonb;
  v_target_booking uuid;
  v_target_charge  uuid;
  v_undo    uuid;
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
       'charge_added', 'payment_recorded', 'role_changed', 'powers_changed'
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
  if v_row.action in ('charge_added', 'payment_recorded')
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
    else
      raise exception using errcode = 'P0001', message = 'activity_not_undoable';
  end case;

  if v_game.id is not null then
    perform app.signal_game(v_game.id);
  end if;

  begin
    v_undo := app.record_activity(
      p_actor, v_club, 'undo', p_request_id, v_row.game_id, v_target_booking, v_row.member_id,
      v_target_charge, v_row.payment_id, v_before, v_after, v_reason, v_people, v_row.id
    );
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'activity_already_undone';
  end;

  return app.save_request(
    p_request_id, p_actor, 'undo_activity',
    jsonb_build_object('undo_activity_id', v_undo, 'activity_id', v_row.id)
  );
end;
$$;
