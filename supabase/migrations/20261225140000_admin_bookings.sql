-- Pitch booking (spec 0006), the admin side: add a player or a walk up,
-- move or swap, and remove. The owner, or a helper with the bookings power,
-- on an open game until its end (start plus length), before or after
-- kickoff. The keeper hold never applies to admins. Every write takes the
-- game lock before the money lock, like the player writes.

-- ---------------------------------------------------------------------------
-- 1. Helpers. None is granted to any role.
-- ---------------------------------------------------------------------------

-- The checks every admin write runs after the permission check, in the fixed
-- check order: game_not_open, then game_ended (start plus length passed).
create function app.require_admin_write(p_game public.games, p_now timestamptz)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if p_game.starts_at + make_interval(mins => p_game.duration_minutes) <= p_now then
    raise exception using errcode = 'P0001', message = 'game_ended';
  end if;
end;
$$;

-- Refuses a member row that is not active: blocked gives member_blocked,
-- any other status not_a_member. A row of nulls (no row) passes, for the
-- caller to handle.
create function app.require_active_row(p_member public.club_members)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_member.id is null or p_member.status = 'active' then
    return;
  end if;
  if p_member.status = 'blocked' then
    raise exception using errcode = 'P0001', message = 'member_blocked';
  end if;
  raise exception using errcode = 'P0001', message = 'not_a_member';
end;
$$;

-- The booking an admin write names, locked, after its game is locked. A
-- booking that is gone, ended, or moved to another game is booking_not_found.
-- Returns the booking as it was before the lock, so the caller can name its
-- game and person for the permission check before the status check.
create function app.find_admin_booking(p_booking_id uuid)
returns public.bookings
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
begin
  select * into v_booking from public.bookings where id = p_booking_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;
  return v_booking;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Add a player or a walk up (AC-13)
-- ---------------------------------------------------------------------------
-- Exactly one of p_person_id or p_walk_up_name. With a phone, the save
-- decides who it is: a person holding that phone is followed through a merge
-- and booked (the typed name is then ignored), and gets a walk_up member row
-- when they have none in the club. Otherwise a new walk up person and member
-- row are made. Repeated walk up names are allowed.
create function app.admin_add_booking(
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
  v_member   public.club_members;
  v_full     text;
  v_spot     public.spots;
  v_id       uuid;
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
  elsif v_member.id is null then
    select full_name into v_full from public.people where id = v_person;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (
      v_game.club_id, v_person, 'player', 'walk_up',
      left(btrim(coalesce(v_full, v_name)), 40), 'active'
    );
  end if;

  v_id := app.place_booking(p_actor, v_game, v_spot, v_person);
  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'admin_add_booking',
    jsonb_build_object(
      'booking_id', v_id, 'person_id', v_person, 'existing_person', v_existing
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Move or swap (AC-14)
-- ---------------------------------------------------------------------------
-- Target free: a plain move. Target held by the booking the admin saw
-- (p_expected_holder_booking_id): the two trade spots in one save, with the
-- lift and reactivate step of app.reshape_spots. Held by anyone else:
-- spot_taken. Charges never change.
create function app.admin_move_booking(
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
  v_result  jsonb;
  v_seen    public.bookings;
  v_booking public.bookings;
  v_holder  public.bookings;
  v_game    public.games;
  v_now     timestamptz;
  v_spot    public.spots;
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
      jsonb_build_object('booking_id', v_booking.id, 'swapped_booking_id', null)
    );
  end if;

  select * into v_holder
    from public.bookings
   where spot_id = v_spot.id and status = 'active'
     for update;

  if v_holder.id is null then
    begin
      update public.bookings set spot_id = v_spot.id where id = v_booking.id;
    exception when unique_violation then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end;
  elsif v_holder.id = p_expected_holder_booking_id then
    -- Lift both so the one active booking per spot index lets them trade.
    -- Nothing outside this transaction ever sees the lifted state.
    update public.bookings
       set status = 'removed', ended_at = v_now
     where id in (v_booking.id, v_holder.id);
    update public.bookings
       set spot_id = v_spot.id, status = 'active', ended_at = null
     where id = v_booking.id;
    update public.bookings
       set spot_id = v_booking.spot_id, status = 'active', ended_at = null
     where id = v_holder.id;
  else
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;

  perform app.signal_game(v_game.id);

  return app.save_request(
    p_request_id, p_actor, 'admin_move_booking',
    jsonb_build_object(
      'booking_id', v_booking.id,
      'swapped_booking_id', case when v_holder.id is null then null else v_holder.id end
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Remove (AC-15)
-- ---------------------------------------------------------------------------
create function app.admin_remove_booking(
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
  v_result  jsonb;
  v_seen    public.bookings;
  v_booking public.bookings;
  v_game    public.games;
  v_now     timestamptz;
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

  perform app.end_booking(p_actor, v_booking, 'removed', 'booking_removed', v_now);
  perform app.signal_game(v_game.id);

  return app.save_request(
    p_request_id, p_actor, 'admin_remove_booking',
    jsonb_build_object('booking_id', v_booking.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Wrappers and grants. app.current_actor() raises not_signed_in when
-- app.session_alive() is false.
-- ---------------------------------------------------------------------------
create function api.admin_add_booking(
  request_id    uuid,
  game_id       uuid,
  slot_no       integer,
  -- Exactly one of person_id or walk_up_name.
  person_id     uuid default null,
  walk_up_name  text default null,
  walk_up_phone text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.admin_add_booking(
    app.current_actor(), request_id, game_id, slot_no, person_id, walk_up_name, walk_up_phone
  );
$$;

create function api.admin_move_booking(
  request_id                 uuid,
  booking_id                 uuid,
  slot_no                    integer,
  -- The booking the admin saw on the target, set after the swap confirm.
  expected_holder_booking_id uuid default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.admin_move_booking(
    app.current_actor(), request_id, booking_id, slot_no, expected_holder_booking_id
  );
$$;

create function api.admin_remove_booking(request_id uuid, booking_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.admin_remove_booking(app.current_actor(), request_id, booking_id);
$$;

grant execute on function app.admin_add_booking(app.actor, uuid, uuid, integer, uuid, text, text)
  to authenticated;
grant execute on function app.admin_move_booking(app.actor, uuid, uuid, integer, uuid)
  to authenticated;
grant execute on function app.admin_remove_booking(app.actor, uuid, uuid) to authenticated;

grant execute on function api.admin_add_booking(uuid, uuid, integer, uuid, text, text)
  to authenticated;
grant execute on function api.admin_move_booking(uuid, uuid, integer, uuid) to authenticated;
grant execute on function api.admin_remove_booking(uuid, uuid) to authenticated;
