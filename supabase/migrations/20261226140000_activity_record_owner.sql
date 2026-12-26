-- Activity record and undo (spec 0007), build step 3: games, roles,
-- powers, phones, merges and sign ups record themselves and return
-- activity_id, and a role or power change can be undone by the owner.
--   1. Core steps pulled out: app.live_powers, app.set_role_core,
--      app.set_helper_powers_core
--   2. app.reshape_spots returns its moves (dropped and made again: the
--      return type changes; its three callers are made again below)
--   3. Games: create_game, update_game, cancel_game, stop_series,
--      open_series_games, add_field
--   4. Owner: set_role, set_helper_powers, system_set_owner, move_phone,
--      merge_people, undo_merge
--   5. Players: complete_sign_up
--   6. Undo, now with the role and power branches (AC-9)
-- Each function starts from its latest definition: create_game, update_game
-- and open_series_games from 20261225120000_pitch_booking.sql,
-- system_set_owner and undo_merge from 20261224120000_review_fixes.sql,
-- undo_activity from 20261226130000_activity_record_bookings.sql, the rest
-- from the migration that made them. A write that changes nothing records
-- nothing and returns activity_id null. A merge never repoints the record
-- (AC-14): merge_people and undo_merge keep their repoint lists unchanged.

-- ---------------------------------------------------------------------------
-- 1. Core role and power steps (no request handling, no recording)
-- ---------------------------------------------------------------------------
-- A member's live powers, sorted, so two sets compare as equal arrays.
create function app.live_powers(p_member_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(h.power order by h.power), '{}')
    from public.helper_powers h
   where h.member_id = p_member_id and h.revoked_at is null;
$$;

-- Sets a member's role and keeps its history in role_changes. Making a
-- player revokes every live power. The caller holds the member row lock and
-- has checked who may do it and that the role is a new one.
create function app.set_role_core(
  p_actor  app.actor,
  p_member public.club_members,
  p_role   text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.club_members set role = p_role where id = p_member.id;
  insert into public.role_changes
    (club_id, member_id, old_role, new_role, actor_kind, actor_person_id)
  values
    (p_member.club_id, p_member.id, p_member.role, p_role, p_actor.kind, p_actor.person_id);

  if p_role = 'player' then
    perform app.revoke_all_powers(p_actor, p_member.id);
  end if;
end;
$$;

-- Sets a helper's live powers to exactly the set given: powers not in it
-- are revoked, missing ones granted, so helper_powers keeps its history.
-- Returns the live set after, sorted. The caller holds the member row lock.
create function app.set_helper_powers_core(
  p_actor  app.actor,
  p_member public.club_members,
  p_powers text[]
)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_wanted text[];
begin
  if p_powers is null
     or exists (
       select 1 from unnest(p_powers) as p (power)
        where p.power is null
           or p.power not in ('bookings', 'games', 'payments', 'cash', 'players', 'team')
     ) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select coalesce(array_agg(distinct p.power order by p.power), '{}')
    into v_wanted
    from unnest(p_powers) as p (power);

  update public.helper_powers
     set revoked_at = now(),
         revoked_by_person_id = p_actor.person_id
   where member_id = p_member.id
     and revoked_at is null
     and power <> all (v_wanted);

  insert into public.helper_powers (club_id, member_id, power, granted_by_person_id)
  select p_member.club_id, p_member.id, w.power, p_actor.person_id
    from unnest(v_wanted) as w (power)
   where not exists (
     select 1 from public.helper_powers h
      where h.member_id = p_member.id and h.power = w.power and h.revoked_at is null
   );

  return app.live_powers(p_member.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The reshape returns its moves
-- ---------------------------------------------------------------------------
drop function app.reshape_spots(uuid);

-- Lays out a game's spots for its format and player limit (spec 0005), as
-- before, and returns the bookings it moved, oldest first, as
-- [{booking_id, person_id, from_slot, to_slot}]: '[]' when none moved. A
-- reshape never ends a booking.
--   Positions matter switched: nobody moves, only roles are written again.
--   Fewer spots: a booking above the new limit goes to the lowest free bench
--   spot that stays, else the lowest free pitch spot. Refused with
--   spots_below_booked only when the bookings outnumber the new limit.
--   More spots: closed spots reopen, then new ones are added.
-- Formation moves run first, then the spot count. Every move is planned
-- first, so a booking can take a spot another moving booking leaves.
create function app.reshape_spots(p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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

  for v_row in select slot_no, role, status from public.spots where game_id = p_game_id loop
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
  insert into public.spots (club_id, game_id, slot_no, role, status)
  select v_game.club_id, p_game_id, g, v_new_role[g], 'open'
    from generate_series(v_old_max + 1, v_limit) as g;

  update public.spots s
     set status = 'open', role = v_new_role[s.slot_no]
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
  end if;

  update public.spots
     set status = 'closed'
   where game_id = p_game_id
     and slot_no > v_limit
     and status <> 'closed';

  return v_moves;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Games
-- ---------------------------------------------------------------------------
create or replace function app.create_game(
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
  v_activity  uuid;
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

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'game_created', p_request_id, v_game.id, null, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'starts_at', v_game.starts_at,
      'field_id', v_game.field_id,
      'players_per_side', v_game.players_per_side,
      'price_sen', v_game.price_sen,
      'player_limit', v_game.player_limit,
      'weekly', p_repeat_weekly
    ),
    null, '{}'::uuid[]
  );

  return app.save_request(
    p_request_id, p_actor, 'create_game',
    jsonb_build_object('game_id', v_game.id, 'series_id', v_series_id, 'activity_id', v_activity)
  );
end;
$$;

-- The game columns an edit can change, in the order a sentence names them.
create function app.game_columns()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'price_sen', 'starts_at', 'duration_minutes', 'field_id', 'players_per_side',
    'formation', 'player_limit', 'field_cost_sen', 'positions_matter', 'name',
    'keepers_open_hours'
  ];
$$;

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
  p_keepers_open_hours integer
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

  return app.save_request(
    p_request_id, p_actor, 'update_game',
    jsonb_build_object('game_id', p_game_id, 'version', v_game.version, 'activity_id', v_activity)
  );
end;
$$;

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

  return app.save_request(
    p_request_id, p_actor, 'cancel_game',
    jsonb_build_object('game_id', p_game_id, 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.stop_series(p_actor app.actor, p_request_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_game     public.games;
  v_count    integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'stop_series');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  perform app.require_power(p_actor, v_game.club_id, 'games', null);

  update public.game_series
     set stopped_at = now()
   where id = v_game.series_id and stopped_at is null;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception using errcode = 'P0001', message = 'series_not_running';
  end if;

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'series_stopped', p_request_id, v_game.id, null, null, null, null,
    '{}'::jsonb, jsonb_build_object('series_id', v_game.series_id), null, '{}'::uuid[]
  );

  return app.save_request(
    p_request_id, p_actor, 'stop_series',
    jsonb_build_object('series_id', v_game.series_id, 'activity_id', v_activity)
  );
end;
$$;

-- The tick's series step (spec 0005), now recording one game_opened row per
-- game it opens, as the system. Recording runs inside the series' own block:
-- when it fails, that series is skipped with the warning and tried again on
-- the next tick.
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
      end if;
    exception when others then
      raise warning 'app.open_series_games: series % failed: %', v_id, sqlerrm;
    end;
  end loop;
end;
$$;

create or replace function app.add_field(
  p_actor      app.actor,
  p_request_id uuid,
  p_name       text,
  p_address    text,
  p_map_url    text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club_id  uuid;
  v_name     text := btrim(coalesce(p_name, ''));
  v_address  text := nullif(btrim(coalesce(p_address, '')), '');
  v_map_url  text := nullif(btrim(coalesce(p_map_url, '')), '');
  v_id       uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'add_field');
  if v_result is not null then
    return v_result;
  end if;

  v_club_id := app.actor_club(p_actor);
  if v_club_id is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_power(p_actor, v_club_id, 'games', null);

  if char_length(v_name) not between 1 and 60
     or char_length(coalesce(v_address, '')) > 200
     or (v_map_url is not null and (v_map_url !~ '^https://[^\s]+$' or char_length(v_map_url) > 2000)) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  begin
    insert into public.fields (club_id, name, address, map_url)
    values (v_club_id, v_name, v_address, v_map_url)
    returning id into v_id;
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'field_name_taken';
  end;

  v_activity := app.record_activity(
    p_actor, v_club_id, 'field_added', p_request_id, null, null, null, null, null,
    '{}'::jsonb, jsonb_build_object('field_id', v_id), null, '{}'::uuid[]
  );

  return app.save_request(
    p_request_id, p_actor, 'add_field',
    jsonb_build_object('field_id', v_id, 'name', v_name, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Owner: roles, powers, phones and merges
-- ---------------------------------------------------------------------------
create or replace function app.set_role(
  p_actor      app.actor,
  p_request_id uuid,
  p_member_id  uuid,
  p_role       text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_member   public.club_members;
  v_powers   text[];
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'set_role');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_member from public.club_members where id = p_member_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'member_not_found';
  end if;

  perform app.require_owner(p_actor, v_member.club_id);

  if v_member.role = 'owner' then
    raise exception using errcode = 'P0001', message = 'owner_role_fixed';
  end if;
  if v_member.member_kind <> 'account' or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_role is null or p_role not in ('player', 'helper') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if v_member.role = p_role then
    return app.save_request(
      p_request_id, p_actor, 'set_role',
      jsonb_build_object(
        'member_id', v_member.id, 'role', p_role, 'changed', false, 'activity_id', null
      )
    );
  end if;

  v_powers := app.live_powers(v_member.id);
  perform app.set_role_core(p_actor, v_member, p_role);

  v_activity := app.record_activity(
    p_actor, v_member.club_id, 'role_changed', p_request_id, null, null, v_member.id, null, null,
    jsonb_build_object('role', v_member.role, 'powers', to_jsonb(v_powers)),
    jsonb_build_object('role', p_role, 'powers', to_jsonb(app.live_powers(v_member.id))),
    null, array[v_member.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'set_role',
    jsonb_build_object(
      'member_id', v_member.id, 'role', p_role, 'changed', true, 'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.set_helper_powers(
  p_actor      app.actor,
  p_request_id uuid,
  p_member_id  uuid,
  p_powers     text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_member   public.club_members;
  v_before   text[];
  v_live     text[];
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'set_helper_powers');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_member from public.club_members where id = p_member_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'member_not_found';
  end if;

  perform app.require_owner(p_actor, v_member.club_id);

  if v_member.role <> 'helper' then
    raise exception using errcode = 'P0001', message = 'not_a_helper';
  end if;

  v_before := app.live_powers(v_member.id);
  v_live := app.set_helper_powers_core(p_actor, v_member, p_powers);

  -- The same set as before changes nothing and records nothing.
  if v_live is distinct from v_before then
    v_activity := app.record_activity(
      p_actor, v_member.club_id, 'powers_changed', p_request_id, null, null, v_member.id,
      null, null,
      jsonb_build_object('powers', to_jsonb(v_before)),
      jsonb_build_object('powers', to_jsonb(v_live)),
      null, array[v_member.person_id]
    );
  end if;

  return app.save_request(
    p_request_id, p_actor, 'set_helper_powers',
    jsonb_build_object('member_id', v_member.id, 'powers', to_jsonb(v_live), 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.system_set_owner(
  p_actor        app.actor,
  p_request_id   uuid,
  p_club_id      uuid,
  p_phone        text,
  p_display_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_name     text;
  v_owner    public.club_members;
  v_person   public.people;
  v_member   public.club_members;
  v_moved    jsonb;
  v_powers   text[];
  v_activity uuid;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'system_set_owner');
  if v_result is not null then
    return v_result;
  end if;

  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_name := app.clean_display_name(p_display_name);
  if not exists (select 1 from public.clubs where id = p_club_id) then
    raise exception using errcode = 'P0001', message = 'club_not_found';
  end if;

  -- One run at a time per club, so two first runs cannot both make an owner.
  perform pg_advisory_xact_lock(hashtextextended('owner:' || p_club_id::text, 0));

  select * into v_owner
    from public.club_members
   where club_id = p_club_id and role = 'owner'
     for update;

  -- The club has an owner: the same phone changes nothing, a new phone
  -- moves the owner's account the way a lost phone is moved.
  if found then
    select * into v_person from public.people where id = v_owner.person_id;
    if v_person.phone = p_phone then
      return app.save_request(
        p_request_id, p_actor, 'system_set_owner',
        jsonb_build_object(
          'status', 'no_change', 'person_id', v_person.id, 'member_id', v_owner.id,
          'activity_id', null
        )
      );
    end if;
    v_moved := app.move_phone_core(p_actor, v_person.id, p_phone);
    v_activity := app.record_activity(
      p_actor, p_club_id, 'phone_moved', p_request_id, null, null, v_owner.id, null, null,
      jsonb_build_object('last4', v_moved -> 'old_last4'),
      jsonb_build_object('last4', v_moved -> 'new_last4'),
      null, array[v_person.id]
    );
    return app.save_request(
      p_request_id, p_actor, 'system_set_owner',
      jsonb_build_object('status', 'owner_moved', 'member_id', v_owner.id)
        || v_moved
        || jsonb_build_object('activity_id', v_activity)
    );
  end if;

  -- No owner yet: the person with that phone, or a new pending record.
  perform app.lock_phone(p_phone);
  select * into v_person from public.people where phone = p_phone for update;

  if not found then
    perform app.require_free_display_name(p_club_id, v_name, null);
    insert into public.people (full_name, phone)
    values (v_name, p_phone)
    returning * into v_person;
  elsif v_person.merged_into_id is not null or v_person.removed_at is not null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_member
    from public.club_members
   where club_id = p_club_id and person_id = v_person.id
     for update;

  if not found then
    perform app.require_free_display_name(p_club_id, v_name, null);
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (p_club_id, v_person.id, 'player', 'account', v_name, 'active')
    returning * into v_member;
  -- A blocked member could not act as owner (app.require_owner needs active).
  elsif v_member.member_kind <> 'account' or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  v_powers := app.live_powers(v_member.id);
  perform app.set_role_core(p_actor, v_member, 'owner');
  perform app.revoke_all_powers(p_actor, v_member.id);

  v_activity := app.record_activity(
    p_actor, p_club_id, 'role_changed', p_request_id, null, null, v_member.id, null, null,
    jsonb_build_object('role', v_member.role, 'powers', to_jsonb(v_powers)),
    jsonb_build_object('role', 'owner', 'powers', to_jsonb('{}'::text[])),
    null, array[v_person.id]
  );

  return app.save_request(
    p_request_id, p_actor, 'system_set_owner',
    jsonb_build_object(
      'status', 'owner_set', 'person_id', v_person.id, 'member_id', v_member.id,
      'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.move_phone(
  p_actor      app.actor,
  p_request_id uuid,
  p_person_id  uuid,
  p_phone      text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_target   public.club_members;
  v_moved    jsonb;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'move_phone');
  if v_result is not null then
    return v_result;
  end if;

  -- The club the owner runs, and the target's row in it.
  select club_id into v_club
    from public.club_members
   where person_id = p_actor.person_id and role = 'owner';
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  select * into v_target
    from public.club_members
   where club_id = v_club and person_id = p_person_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'person_not_found';
  end if;
  -- The owner's own phone moves only through the secret key script.
  if v_target.role = 'owner' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  v_moved := app.move_phone_core(p_actor, p_person_id, p_phone);

  -- The last 4 digits only, never the full phone (AC-15).
  v_activity := app.record_activity(
    p_actor, v_club, 'phone_moved', p_request_id, null, null, v_target.id, null, null,
    jsonb_build_object('last4', v_moved -> 'old_last4'),
    jsonb_build_object('last4', v_moved -> 'new_last4'),
    null, array[p_person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'move_phone',
    v_moved || jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

create or replace function app.merge_people(
  p_actor           app.actor,
  p_request_id      uuid,
  p_keep_person_id  uuid,
  p_merge_person_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid := app.actor_club(p_actor);
  v_actor_m  public.club_members;
  v_keep     public.people;
  v_lose     public.people;
  v_keep_m   public.club_members;
  v_lose_m   public.club_members;
  v_moved    jsonb := '[]'::jsonb;
  v_row      record;
  v_game     uuid;
  v_merge    uuid;
  v_club_id  uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'merge_people');
  if v_result is not null then
    return v_result;
  end if;

  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_power(p_actor, v_club, 'players');

  if p_keep_person_id is null or p_merge_person_id is null
     or p_keep_person_id = p_merge_person_id then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;

  -- 1. The lock order: both phones, then both people in id order.
  perform app.lock_phones(array(
    select phone from public.people where id in (p_keep_person_id, p_merge_person_id)
  ));
  perform 1 from public.people
   where id in (p_keep_person_id, p_merge_person_id)
   order by id
     for update;

  select * into v_keep from public.people where id = p_keep_person_id;
  select * into v_lose from public.people where id = p_merge_person_id;
  if v_keep.id is null or v_lose.id is null then
    raise exception using errcode = 'P0001', message = 'person_not_found';
  end if;

  -- 2. What can be merged at all.
  if v_keep.merged_into_id is not null or v_keep.removed_at is not null
     or v_lose.merged_into_id is not null or v_lose.removed_at is not null then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;
  select * into v_keep_m from public.club_members
   where club_id = v_club and person_id = v_keep.id for update;
  select * into v_lose_m from public.club_members
   where club_id = v_club and person_id = v_lose.id for update;
  if v_keep_m.id is null or v_lose_m.id is null then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  if v_lose_m.role <> 'player' or v_keep_m.role = 'helper'
     or v_lose_m.status not in ('active', 'blocked')
     or v_keep_m.status not in ('active', 'blocked') then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;
  -- The one level rule for responsible links.
  if v_keep.responsible_person_id is not null
     and exists (select 1 from public.people where responsible_person_id = v_lose.id) then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;

  -- 3. A helper merges players' records only, never their own or their
  -- guests', and never one holding credit.
  v_actor_m := app.actor_member(p_actor, v_club);
  if v_actor_m.role = 'helper' then
    if v_keep_m.role <> 'player'
       or v_lose_m.role <> 'player'
       or v_keep.id = p_actor.person_id
       or v_lose.id = p_actor.person_id
       or (v_keep.responsible_person_id is not null
           and app.resolve_person(v_keep.responsible_person_id) = p_actor.person_id)
       or (v_lose.responsible_person_id is not null
           and app.resolve_person(v_lose.responsible_person_id) = p_actor.person_id)
       or (select b.credit_sen from app.balance(v_club, v_lose.id) b) > 0 then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
  end if;

  -- 4. Two sign ins cannot become one.
  if v_keep.auth_user_id is not null and v_lose.auth_user_id is not null then
    raise exception using errcode = 'P0001', message = 'merge_two_accounts';
  end if;

  -- 5. One person cannot hold two spots in one game.
  select a.game_id into v_game
    from public.bookings a
    join public.bookings b on b.game_id = a.game_id
   where a.person_id = v_lose.id and a.status = 'active'
     and b.person_id = v_keep.id and b.status = 'active'
   limit 1;
  if v_game is not null then
    raise exception using errcode = 'P0001', message = 'merge_booking_clash', detail = v_game::text;
  end if;

  -- 6. Repoint what points at the merged record. The activity record is
  -- never repointed (spec 0007, AC-14).
  for v_row in select id from public.bookings where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bookings', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bookings set person_id = v_keep.id where person_id = v_lose.id;

  for v_row in select id from public.bookings where booked_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bookings', v_row.id, 'booked_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bookings set booked_by_person_id = v_keep.id where booked_by_person_id = v_lose.id;

  for v_row in select id from public.people where responsible_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('people', v_row.id, 'responsible_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.people set responsible_person_id = v_keep.id where responsible_person_id = v_lose.id;

  for v_row in select id from public.people where merged_into_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('people', v_row.id, 'merged_into_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.people set merged_into_id = v_keep.id where merged_into_id = v_lose.id;

  -- 7. Identity, in separate steps so the unique rules hold at every step:
  -- first empty the merged record, then fill the kept one.
  v_moved := v_moved
    || app.moved_entry('people', v_lose.id, 'phone', v_lose.phone, null)
    || app.moved_entry('people', v_lose.id, 'auth_user_id', v_lose.auth_user_id::text, null);
  update public.people set phone = null, auth_user_id = null where id = v_lose.id;

  if v_lose.auth_user_id is not null then
    v_moved := v_moved
      || app.moved_entry('people', v_keep.id, 'phone', v_keep.phone, v_lose.phone)
      || app.moved_entry('people', v_keep.id, 'auth_user_id', null, v_lose.auth_user_id::text);
    update public.people
       set phone = v_lose.phone, auth_user_id = v_lose.auth_user_id
     where id = v_keep.id;

    if v_keep_m.member_kind <> 'account' then
      v_moved := v_moved || app.moved_entry('club_members', v_keep_m.id, 'member_kind', v_keep_m.member_kind, 'account');
      update public.club_members set member_kind = 'account' where id = v_keep_m.id;
    end if;
    if v_keep.responsible_person_id is not null then
      v_moved := v_moved || app.moved_entry('people', v_keep.id, 'responsible_person_id', v_keep.responsible_person_id::text, null);
      update public.people set responsible_person_id = null where id = v_keep.id;
    end if;
  elsif v_keep.phone is null and v_lose.phone is not null then
    v_moved := v_moved || app.moved_entry('people', v_keep.id, 'phone', null, v_lose.phone);
    update public.people set phone = v_lose.phone where id = v_keep.id;
  end if;

  -- 8. A block on either record stays on the kept one.
  if v_lose_m.status = 'blocked' and v_keep_m.status <> 'blocked' then
    v_moved := v_moved || app.moved_entry('club_members', v_keep_m.id, 'status', v_keep_m.status, 'blocked');
    update public.club_members set status = 'blocked' where id = v_keep_m.id;
  end if;

  -- 9. The merged record now points at the kept one.
  v_moved := v_moved
    || app.moved_entry('people', v_lose.id, 'merged_into_id', null, v_keep.id::text)
    || app.moved_entry('club_members', v_lose_m.id, 'status', v_lose_m.status, 'merged');
  update public.people set merged_into_id = v_keep.id where id = v_lose.id;
  update public.club_members set status = 'merged' where id = v_lose_m.id;

  -- 10. The record of it.
  insert into public.person_merges
    (loser_person_id, winner_person_id, moved, actor_kind, actor_person_id)
  values
    (v_lose.id, v_keep.id, v_moved, p_actor.kind, p_actor.person_id)
  returning id into v_merge;

  -- 11. The kept record's balance now includes the merged one's money.
  for v_club_id in
    select distinct club_id from public.club_members
     where person_id in (v_keep.id, v_lose.id)
  loop
    perform app.lock_club_money(v_club_id);
    perform app.apply_credit(p_actor, v_club_id, v_keep.id);
  end loop;

  v_activity := app.record_activity(
    p_actor, v_club, 'people_merged', p_request_id, null, null, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'merge_id', v_merge, 'keep_person_id', v_keep.id, 'merged_person_id', v_lose.id
    ),
    null, array[v_keep.id, v_lose.id]
  );

  return app.save_request(
    p_request_id, p_actor, 'merge_people',
    jsonb_build_object('merge_id', v_merge, 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.undo_merge(p_actor app.actor, p_request_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid := app.actor_club(p_actor);
  v_merge    public.person_merges;
  v_keep     public.people;
  v_lose     public.people;
  v_entry    jsonb;
  v_auth     text;
  v_phone    text;
  v_current  text;
  v_club_id  uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'undo_merge');
  if v_result is not null then
    return v_result;
  end if;

  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  select * into v_merge from public.person_merges where id = p_merge_id for update;
  if not found or v_merge.undone_at is not null then
    raise exception using errcode = 'P0001', message = 'merge_not_found';
  end if;

  -- The lock order: every phone the undo touches, then both people.
  perform app.lock_phones(array(
    select e ->> 'from' from jsonb_array_elements(v_merge.moved) e where e ->> 'column' = 'phone'
    union
    select e ->> 'to' from jsonb_array_elements(v_merge.moved) e where e ->> 'column' = 'phone'
  ));
  perform 1 from public.people
   where id in (v_merge.winner_person_id, v_merge.loser_person_id)
   order by id
     for update;
  select * into v_keep from public.people where id = v_merge.winner_person_id;
  select * into v_lose from public.people where id = v_merge.loser_person_id;

  if v_keep.merged_into_id is not null then
    raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
  end if;

  -- A sign in to move back must still exist with the phone it had.
  v_auth := (
    select e ->> 'from' from jsonb_array_elements(v_merge.moved) e
     where e ->> 'table' = 'people' and (e ->> 'id')::uuid = v_lose.id
       and e ->> 'column' = 'auth_user_id'
  );
  if v_auth is not null then
    v_phone := (
      select e ->> 'from' from jsonb_array_elements(v_merge.moved) e
       where e ->> 'table' = 'people' and (e ->> 'id')::uuid = v_lose.id
         and e ->> 'column' = 'phone'
    );
    if not exists (
      select 1 from auth.users u
       where u.id = v_auth::uuid
         and app.e164_from_auth(u.phone) is not distinct from v_phone
    ) or v_keep.auth_user_id is distinct from v_auth::uuid then
      raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
    end if;
  end if;

  -- Put every value back, newest first. A unique rule broken on the way
  -- (phone, sign in, display name, one booking per game) blocks the undo.
  begin
    for v_entry in
      select e from jsonb_array_elements(v_merge.moved) with ordinality as x (e, n)
       order by n desc
    loop
      if v_entry ->> 'table' not in ('bookings', 'people', 'club_members') then
        raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
      end if;
      -- A value changed again since the merge is not the merge's to put back.
      execute format(
        'select %I::text from public.%I where id = %L',
        v_entry ->> 'column', v_entry ->> 'table', v_entry ->> 'id'
      ) into v_current;
      if v_current is distinct from v_entry ->> 'to' then
        raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
      end if;
      execute format(
        'update public.%I set %I = %L where id = %L',
        v_entry ->> 'table', v_entry ->> 'column', v_entry ->> 'from', v_entry ->> 'id'
      );
    end loop;
  exception
    when unique_violation or check_violation then
      raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
  end;

  -- A sign in gained since the merge keeps the phone it was proven with.
  if exists (
    select 1 from public.people p
      join auth.users u on u.id = p.auth_user_id
     where p.id in (v_keep.id, v_lose.id)
       and p.phone is distinct from app.e164_from_auth(u.phone)
  ) then
    raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
  end if;

  update public.person_merges set undone_at = now() where id = v_merge.id;

  for v_club_id in
    select distinct club_id from public.club_members
     where person_id in (v_keep.id, v_lose.id)
  loop
    perform app.lock_club_money(v_club_id);
    perform app.apply_credit(p_actor, v_club_id, v_keep.id);
    perform app.apply_credit(p_actor, v_club_id, v_lose.id);
  end loop;

  v_activity := app.record_activity(
    p_actor, v_club, 'merge_undone', p_request_id, null, null, null, null, null,
    '{}'::jsonb, jsonb_build_object('merge_id', v_merge.id), null, array[v_keep.id, v_lose.id]
  );

  return app.save_request(
    p_request_id, p_actor, 'undo_merge',
    jsonb_build_object('merge_id', v_merge.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Players: a sign up records member_joined
-- ---------------------------------------------------------------------------
-- The actor is the person the sign up made or claimed. claimed is true when
-- the sign up took over a person or member row that already existed. The
-- branch where the person and their member row already exist writes
-- nothing and records nothing.
create or replace function app.complete_sign_up(
  p_auth_user_id       uuid,
  p_request_id         uuid,
  p_display_name       text,
  p_favourite_position text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_logged    public.request_log;
  v_club      uuid := app.default_club_id();
  v_name      text;
  v_position  text := coalesce(p_favourite_position, 'any');
  v_auth      record;
  v_phone     text;
  v_person    public.people;
  v_member    public.club_members;
  v_claimed   boolean := false;
  v_joined    boolean := false;
  v_took_over boolean := false;
  v_activity  uuid;
begin
  if p_request_id is null then
    raise exception using errcode = 'P0001', message = 'request_id_missing';
  end if;
  if p_auth_user_id is null then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;

  -- 1. A repeat returns the stored result. There is no person actor before
  -- the first call, so the stored actor is the person it made or claimed.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_logged from public.request_log where request_id = p_request_id;
  if found then
    if v_logged.action <> 'complete_sign_up'
       or not exists (
         select 1 from public.people
          where id = v_logged.actor_person_id and auth_user_id = p_auth_user_id
       ) then
      raise exception using errcode = 'P0001', message = 'request_id_reused';
    end if;
    return v_logged.result;
  end if;

  v_name := app.clean_display_name(p_display_name);
  if v_position not in ('keeper', 'defender', 'midfielder', 'forward', 'any') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  -- 2. The sign in, read from Auth, never from the browser. Only a confirmed
  -- phone can make or claim a person.
  select u.phone, u.phone_confirmed_at into v_auth
    from auth.users u
   where u.id = p_auth_user_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  v_phone := app.e164_from_auth(v_auth.phone);
  if v_phone is null or v_auth.phone_confirmed_at is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  -- 3. The lock order: the phone first, then the person row.
  perform app.lock_phone(v_phone);

  select * into v_person
    from public.people
   where auth_user_id = p_auth_user_id
     for update;

  if found then
    -- 5. A person already has this sign in (another tab got there first).
    select * into v_member
      from public.club_members
     where club_id = v_club and person_id = v_person.id;
    if not found then
      perform app.require_free_display_name(v_club, v_name, null);
      insert into public.club_members
        (club_id, person_id, role, member_kind, display_name, status, favourite_position)
      values
        (v_club, v_person.id, 'player', 'account', v_name, 'active', v_position)
      returning * into v_member;
      v_joined := true;
      v_took_over := true;
    end if;
  else
    -- 6. A record with this phone and no sign in: take it over.
    select * into v_person
      from public.people
     where phone = v_phone
       and auth_user_id is null
       and merged_into_id is null
       and removed_at is null
       for update;

    if found then
      v_claimed := true;
      v_joined := true;
      v_took_over := true;
      select * into v_member
        from public.club_members
       where club_id = v_club and person_id = v_person.id
         for update;

      if found and v_member.status = 'removed' then
        raise exception using errcode = 'P0001', message = 'account_unavailable';
      end if;

      update public.people
         set auth_user_id = p_auth_user_id,
             responsible_person_id = null
       where id = v_person.id
      returning * into v_person;

      if v_member.id is not null then
        perform app.require_free_display_name(v_club, v_name, v_member.id);
        update public.club_members
           set member_kind = 'account',
               display_name = v_name,
               favourite_position = v_position
         where id = v_member.id
        returning * into v_member;
      else
        perform app.require_free_display_name(v_club, v_name, null);
        insert into public.club_members
          (club_id, person_id, role, member_kind, display_name, status, favourite_position)
        values
          (v_club, v_person.id, 'player', 'account', v_name, 'active', v_position)
        returning * into v_member;
      end if;
    else
      -- 7. A new person. Another record holding this phone (with a sign in
      -- of its own, or merged away) means the phone cannot be used here.
      if exists (select 1 from public.people where phone = v_phone) then
        raise exception using errcode = 'P0001', message = 'account_unavailable';
      end if;

      perform app.require_free_display_name(v_club, v_name, null);
      insert into public.people (full_name, phone, auth_user_id)
      values (v_name, v_phone, p_auth_user_id)
      returning * into v_person;

      insert into public.club_members
        (club_id, person_id, role, member_kind, display_name, status, favourite_position)
      values
        (v_club, v_person.id, 'player', 'account', v_name, 'active', v_position)
      returning * into v_member;
      v_joined := true;
    end if;
  end if;

  if v_joined then
    v_activity := app.record_activity(
      row('person', v_person.id)::app.actor, v_club, 'member_joined', p_request_id,
      null, null, v_member.id, null, null,
      '{}'::jsonb,
      jsonb_build_object('member_kind', v_member.member_kind, 'claimed', v_took_over),
      null, array[v_person.id]
    );
  end if;

  return app.save_request(
    p_request_id,
    row('person', v_person.id)::app.actor,
    'complete_sign_up',
    jsonb_build_object(
      'status', 'ready',
      'person_id', v_person.id,
      'member_id', v_member.id,
      'claimed', v_claimed,
      'activity_id', v_activity
    )
  );
exception
  -- Two sign ups racing past the name check meet the unique index here.
  when unique_violation then
    if sqlerrm like '%club_members_display_name_key%' then
      raise exception using
        errcode = 'P0001',
        message = 'display_name_taken',
        detail = app.suggest_display_name(v_club, v_name, v_member.id);
    end if;
    raise;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Undo, now with the role and power branches (AC-9)
-- ---------------------------------------------------------------------------
-- Owner only (the power check through app.activity_power). The member must
-- still be active. role_changed compares only the role: it sets the role
-- back and gives back the powers a demotion revoked. powers_changed runs
-- only while the member is a helper whose live set still equals the one the
-- change left. Both go through the core steps, so role_changes and
-- helper_powers keep their history. The money branches come in build step 4.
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
