-- Pitch booking (spec 0006), the player side: book, move and leave.
--   1. keepers_open_hours on games and weekly series, and the game
--      functions that read or copy it
--   2. Shared booking helpers
--   3. app.book_spot, app.move_my_booking, app.leave_game
--   4. Wrappers and grants
-- Every booking write takes the game lock (app.lock_game) before the money
-- lock (inside app.add_charge and app.reverse_charge), never the other way.

-- ---------------------------------------------------------------------------
-- 1. Keeper spots open to everyone a set time before kickoff (AC-4)
-- ---------------------------------------------------------------------------
alter table public.games
  add column keepers_open_hours integer not null default 24,
  add constraint games_keepers_open_hours_check check (keepers_open_hours between 0 and 72);

alter table public.game_series
  add column keepers_open_hours integer not null default 24,
  add constraint game_series_keepers_open_hours_check check (keepers_open_hours between 0 and 72);

-- The wrappers change signature, so the old ones go first, then the app
-- functions they call, then the shared input check.
drop function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer, text
);
drop function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, text
);
drop function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean, text, boolean
);
drop function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, integer,
  boolean, text, text, boolean
);
drop function app.check_game_input(
  text, text, integer, integer, text, integer, integer, integer, boolean, text
);

-- Checks a game's details as typed in the form and returns the start as a
-- club local date and time (spec 0005, AC-3), now with the keeper hours.
create function app.check_game_input(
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
  p_keepers_open_hours integer
)
returns timestamp
language plpgsql
stable
set search_path = ''
as $$
declare
  v_date date;
  v_hour integer;
  v_minute integer;
begin
  if p_local_date is null or p_local_date !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  begin
    v_date := p_local_date::date;
  exception when others then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end;
  if to_char(v_date, 'YYYY-MM-DD') <> p_local_date then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_local_start is null or p_local_start !~ '^\d{2}:\d{2}$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_hour := split_part(p_local_start, ':', 1)::integer;
  v_minute := split_part(p_local_start, ':', 2)::integer;
  if v_hour < 6 or v_hour > 23 or v_minute not in (0, 15, 30, 45) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_duration_minutes is null or p_duration_minutes not in (60, 90, 120)
     or p_players_per_side is null or p_players_per_side not in (5, 6, 7, 8, 9, 11)
     or p_price_sen is null or p_price_sen < 0 or p_price_sen > 999999
     or (p_field_cost_sen is not null and (p_field_cost_sen < 0 or p_field_cost_sen > 999999))
     or p_positions_matter is null
     or (p_name is not null and char_length(btrim(p_name)) > 60)
     or p_keepers_open_hours is null or p_keepers_open_hours < 0 or p_keepers_open_hours > 72 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if not app.formation_valid(p_formation, p_players_per_side) then
    raise exception using errcode = 'P0001', message = 'invalid_formation';
  end if;

  if p_player_limit is null
     or p_player_limit < 2 * p_players_per_side
     or p_player_limit > 3 * p_players_per_side then
    raise exception using errcode = 'P0001', message = 'invalid_spot_count';
  end if;

  return v_date + make_time(v_hour, v_minute, 0);
end;
$$;

-- Makes a running series from a saved game, keeper hours included.
create or replace function app.series_from_game(p_game public.games, p_time_zone text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_local     timestamp := p_game.starts_at at time zone p_time_zone;
  v_series_id uuid;
begin
  insert into public.game_series (
    club_id, name, field_id, weekday, start_time, duration_minutes,
    players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter,
    keepers_open_hours
  ) values (
    p_game.club_id, p_game.name, p_game.field_id,
    extract(isodow from v_local)::smallint, v_local::time, p_game.duration_minutes,
    p_game.players_per_side, p_game.formation, p_game.player_limit,
    p_game.price_sen, p_game.field_cost_sen, p_game.positions_matter,
    p_game.keepers_open_hours
  )
  returning id into v_series_id;
  update public.games set series_id = v_series_id where id = p_game.id;
  return v_series_id;
end;
$$;

create function app.create_game(
  p_actor              app.actor,
  p_request_id         uuid,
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
  p_repeat_weekly      boolean,
  p_keepers_open_hours integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result    jsonb;
  v_field     public.fields;
  v_member    public.club_members;
  v_time_zone text;
  v_local     timestamp;
  v_starts_at timestamptz;
  v_game      public.games;
  v_series_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'create_game');
  if v_result is not null then
    return v_result;
  end if;

  -- The club is the field's club. A field in a club the actor is not in is
  -- not found, so nobody learns another club's fields.
  select * into v_field from public.fields where id = p_field_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'field_not_found';
  end if;
  v_member := app.actor_member(p_actor, v_field.club_id);
  if p_actor.kind = 'person' and v_member.id is null then
    raise exception using errcode = 'P0001', message = 'field_not_found';
  end if;
  perform app.require_power(p_actor, v_field.club_id, 'games', null);
  perform app.require_field(v_field.club_id, p_field_id);

  v_local := app.check_game_input(
    p_local_date, p_local_start, p_duration_minutes, p_players_per_side, p_formation,
    p_player_limit, p_price_sen, p_field_cost_sen, p_positions_matter, p_name,
    p_keepers_open_hours
  );
  if p_repeat_weekly is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select time_zone into v_time_zone from public.clubs where id = v_field.club_id;
  v_starts_at := v_local at time zone v_time_zone;
  if v_starts_at <= now() then
    raise exception using errcode = 'P0001', message = 'start_in_past';
  end if;

  insert into public.games (
    club_id, field_id, starts_at, duration_minutes, players_per_side, formation,
    price_sen, player_limit, field_cost_sen, positions_matter, name, keepers_open_hours
  ) values (
    v_field.club_id, p_field_id, v_starts_at, p_duration_minutes, p_players_per_side, p_formation,
    p_price_sen, p_player_limit, p_field_cost_sen, p_positions_matter,
    nullif(btrim(coalesce(p_name, '')), ''), p_keepers_open_hours
  )
  returning * into v_game;

  perform app.reshape_spots(v_game.id);

  if p_repeat_weekly then
    v_series_id := app.series_from_game(v_game, v_time_zone);
  end if;

  return app.save_request(
    p_request_id, p_actor, 'create_game',
    jsonb_build_object('game_id', v_game.id, 'series_id', v_series_id)
  );
end;
$$;

create function app.update_game(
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
  p_keepers_open_hours integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result    jsonb;
  v_game      public.games;
  v_series    public.game_series;
  v_running   boolean;
  v_time_zone text;
  v_local     timestamp;
  v_starts_at timestamptz;
  v_name      text := nullif(btrim(coalesce(p_name, '')), '');
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'update_game');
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
         version = version + 1
   where id = p_game_id
  returning * into v_game;

  perform app.reshape_spots(p_game_id);

  if v_game.series_id is not null then
    select * into v_series from public.game_series where id = v_game.series_id;
  end if;
  v_running := v_series.id is not null and v_series.stopped_at is null;

  if v_running and not p_repeat_weekly then
    -- Turning repeat off stops the series. Stopping wins over apply_to.
    update public.game_series set stopped_at = now() where id = v_series.id;
  elsif v_running and p_apply_to = 'series' then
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
     where id = v_series.id;
  elsif not v_running and p_repeat_weekly then
    perform app.series_from_game(v_game, v_time_zone);
  end if;

  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'update_game',
    jsonb_build_object('game_id', p_game_id, 'version', v_game.version)
  );
end;
$$;

-- The tick's series step (spec 0005), now copying the keeper hours.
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
      end if;
    exception when others then
      raise warning 'app.open_series_games: series % failed: %', v_id, sqlerrm;
    end;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Shared booking helpers. None is granted to any role.
-- ---------------------------------------------------------------------------

-- The member row a player write acts as: active passes, blocked gives
-- member_blocked, missing or any other status not_a_member.
create function app.require_bookable_member(p_actor app.actor, p_club_id uuid)
returns public.club_members
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
begin
  v_member := app.actor_member(p_actor, p_club_id);
  if v_member.id is null then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  if v_member.status = 'blocked' then
    raise exception using errcode = 'P0001', message = 'member_blocked';
  end if;
  if v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  return v_member;
end;
$$;

-- True when a keeper spot is held from this player at this moment (AC-4):
-- positions matter, the spot is for a keeper, the player's favourite
-- position is not keeper (empty counts as any), and kickoff is further away
-- than the game's keeper hours. Admin writes never ask.
create function app.keeper_held(
  p_game     public.games,
  p_spot     public.spots,
  p_position text,
  p_now      timestamptz
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_game.positions_matter
     and p_spot.role = 'keeper'
     and coalesce(p_position, 'any') <> 'keeper'
     and p_game.keepers_open_hours > 0
     and p_now < p_game.starts_at - make_interval(hours => p_game.keepers_open_hours);
$$;

-- Writes one active booking and, when the price is above zero, its charge
-- (AC-2). The price is the spot's own, else the game's, read under the game
-- lock. The payer is checked first, so a booking is never written without
-- the charge its price calls for. The unique indexes are the backstop for
-- the checks the caller already ran.
create function app.place_booking(
  p_actor     app.actor,
  p_game      public.games,
  p_spot      public.spots,
  p_person_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_price      integer := coalesce(p_spot.price_sen, p_game.price_sen);
  v_id         uuid;
  v_constraint text;
begin
  if v_price > 0 and not exists (
    select 1 from public.club_members
     where club_id = p_game.club_id and person_id = app.payer_for(p_person_id)
  ) then
    raise exception using errcode = 'P0001', message = 'payer_not_a_member';
  end if;

  begin
    insert into public.bookings (club_id, game_id, spot_id, person_id, booked_by_person_id)
    values (p_game.club_id, p_game.id, p_spot.id, p_person_id, p_actor.person_id)
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'bookings_active_spot_key' then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end if;
    raise exception using errcode = 'P0001', message = 'already_booked';
  end;

  if v_price > 0 then
    perform app.add_charge(
      p_actor, p_game.club_id, p_person_id, 'social', 'booking', v_price, v_id
    );
  end if;
  return v_id;
end;
$$;

-- Ends an active booking (left or removed) and reverses its booking charge
-- when it has one that is not reversed yet. Money already set against the
-- charge becomes credit (spec 0002). Nothing to reverse is not an error.
create function app.end_booking(
  p_actor   app.actor,
  p_booking public.bookings,
  p_status  text,
  p_reason  text,
  p_now     timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_charge_id uuid;
begin
  update public.bookings
     set status = p_status, ended_at = p_now
   where id = p_booking.id;

  select c.id into v_charge_id
    from public.charges c
   where c.booking_id = p_booking.id
     and c.kind = 'booking'
     and c.reverses_charge_id is null
     and not exists (select 1 from public.charges r where r.reverses_charge_id = c.id)
   order by c.created_at, c.id
   limit 1;

  if v_charge_id is not null then
    perform app.reverse_charge(p_actor, v_charge_id, p_reason);
  end if;
end;
$$;

-- The open spot of a game at a slot, or spot_not_found (closed, or out of range).
create function app.open_spot(p_game_id uuid, p_slot_no integer)
returns public.spots
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_spot public.spots;
begin
  select * into v_spot
    from public.spots
   where game_id = p_game_id and slot_no = p_slot_no and status = 'open';
  if not found then
    raise exception using errcode = 'P0001', message = 'spot_not_found';
  end if;
  return v_spot;
end;
$$;

-- True when the spot holds an active booking.
create function app.spot_held(p_spot_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.bookings where spot_id = p_spot_id and status = 'active');
$$;

-- The checks every player write runs after the game lock, in the fixed
-- check order: member, game_not_open, game_started. Returns the member row.
create function app.require_player_write(
  p_actor app.actor,
  p_game  public.games,
  p_now   timestamptz
)
returns public.club_members
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
begin
  v_member := app.require_bookable_member(p_actor, p_game.club_id);
  if p_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if p_game.starts_at <= p_now then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
  return v_member;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Player writes. Each acts only on the caller's own person, before kickoff.
-- ---------------------------------------------------------------------------

-- Books the caller onto a spot (AC-2). With no slot, Postgres picks (AC-3):
-- the lowest open spot whose role is the player's favourite position, else
-- the lowest open spot, both among the spots the player may take.
create function app.book_spot(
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
  v_id       uuid;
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

  v_id := app.place_booking(p_actor, v_game, v_spot, p_actor.person_id);
  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'book_spot',
    jsonb_build_object('booking_id', v_id, 'slot_no', v_spot.slot_no)
  );
end;
$$;

-- Moves the caller's own booking to another open spot (AC-5). The row keeps
-- its id and its charge. Moving to the spot already held changes nothing.
create function app.move_my_booking(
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
  v_result  jsonb;
  v_game    public.games;
  v_now     timestamptz;
  v_member  public.club_members;
  v_booking public.bookings;
  v_spot    public.spots;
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
    -- Already there: success with no write and no signal.
    return app.save_request(
      p_request_id, p_actor, 'move_my_booking',
      jsonb_build_object('booking_id', v_booking.id, 'slot_no', v_spot.slot_no)
    );
  end if;
  if app.spot_held(v_spot.id) then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;
  if app.keeper_held(v_game, v_spot, v_member.favourite_position, v_now) then
    raise exception using errcode = 'P0001', message = 'keeper_spot_held';
  end if;

  begin
    update public.bookings set spot_id = v_spot.id where id = v_booking.id;
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end;
  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'move_my_booking',
    jsonb_build_object('booking_id', v_booking.id, 'slot_no', v_spot.slot_no)
  );
end;
$$;

-- The caller leaves a game before kickoff (AC-6): the booking is cancelled,
-- its charge reversed with reason booking_left, and the spot opens.
create function app.leave_game(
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
  v_result  jsonb;
  v_game    public.games;
  v_now     timestamptz;
  v_booking public.bookings;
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

  perform app.end_booking(p_actor, v_booking, 'cancelled', 'booking_left', v_now);
  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'leave_game',
    jsonb_build_object('booking_id', v_booking.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Wrappers. Each runs as the caller; app.current_actor() raises
-- not_signed_in when app.session_alive() is false. Player wrappers take no
-- person id: they act on the caller's own person.
-- ---------------------------------------------------------------------------
create function api.create_game(
  request_id         uuid,
  field_id           uuid,
  local_date         text,
  local_start        text,
  duration_minutes   integer,
  players_per_side   integer,
  formation          text,
  player_limit       integer,
  price_sen          integer,
  positions_matter   boolean,
  repeat_weekly      boolean,
  keepers_open_hours integer,
  -- Empty means no field cost and no typed name.
  field_cost_sen     integer default null,
  name               text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.create_game(
    app.current_actor(), request_id, field_id, local_date, local_start, duration_minutes,
    players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter,
    name, repeat_weekly, keepers_open_hours
  );
$$;

create function api.update_game(
  request_id         uuid,
  game_id            uuid,
  expected_version   integer,
  field_id           uuid,
  local_date         text,
  local_start        text,
  duration_minutes   integer,
  players_per_side   integer,
  formation          text,
  player_limit       integer,
  price_sen          integer,
  positions_matter   boolean,
  apply_to           text,
  repeat_weekly      boolean,
  keepers_open_hours integer,
  -- Empty means no field cost and no typed name.
  field_cost_sen     integer default null,
  name               text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.update_game(
    app.current_actor(), request_id, game_id, expected_version, field_id, local_date,
    local_start, duration_minutes, players_per_side, formation, player_limit, price_sen,
    field_cost_sen, positions_matter, name, apply_to, repeat_weekly, keepers_open_hours
  );
$$;

create function api.book_spot(request_id uuid, game_id uuid, slot_no integer default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.book_spot(app.current_actor(), request_id, game_id, slot_no);
$$;

create function api.move_my_booking(request_id uuid, game_id uuid, slot_no integer)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.move_my_booking(app.current_actor(), request_id, game_id, slot_no);
$$;

create function api.leave_game(request_id uuid, game_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.leave_game(app.current_actor(), request_id, game_id);
$$;

-- ---------------------------------------------------------------------------
-- 5. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
grant execute on function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean,
  text, boolean, integer
) to authenticated;
grant execute on function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, integer,
  boolean, text, text, boolean, integer
) to authenticated;
grant execute on function app.book_spot(app.actor, uuid, uuid, integer) to authenticated;
grant execute on function app.move_my_booking(app.actor, uuid, uuid, integer) to authenticated;
grant execute on function app.leave_game(app.actor, uuid, uuid) to authenticated;

grant execute on function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer,
  integer, text
) to authenticated;
grant execute on function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text
) to authenticated;
grant execute on function api.book_spot(uuid, uuid, integer) to authenticated;
grant execute on function api.move_my_booking(uuid, uuid, integer) to authenticated;
grant execute on function api.leave_game(uuid, uuid) to authenticated;
