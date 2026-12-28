-- Game creation and weekly games (spec 0005).
-- Adds the game name, formation, weekly series and an edit version to games,
-- the game_series table, the one function that lays out and reshapes spots,
-- the rule functions for fields, games and series with their api wrappers,
-- and a new minute tick that opens each series' next game.

-- ---------------------------------------------------------------------------
-- 1. Pure helpers (immutable, no grant)
-- ---------------------------------------------------------------------------

-- The same rule as parseFormation in src/lib/pitch/formations.ts: two to four
-- lines of one to five players, adding up to the outfield count.
create function app.formation_valid(p_formation text, p_players_per_side integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_formation ~ '^[1-5](-[1-5]){1,3}$'
    and (
      select sum(line::integer)
        from unnest(string_to_array(p_formation, '-')) as line
    ) = p_players_per_side - 1,
    false
  );
$$;

-- The first preset of FORMATION_PRESETS for the formats the club plays, else
-- the lines generatedLines makes, joined by "-".
create function app.default_formation(p_players_per_side integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_players_per_side
    when 5 then '1-2-1'
    when 6 then '2-2-1'
    when 7 then '2-3-1'
    when 8 then '3-3-1'
    when 9 then '3-3-2'
    when 11 then '4-4-2'
    else (
      with sizes as (
        select greatest(p_players_per_side - 1, 0) as outfield
      ), shape as (
        select outfield,
               case
                 when outfield <= 1 then 1
                 when outfield <= 4 then 2
                 when outfield <= 10 then 3
                 else 4
               end as line_count
          from sizes
      )
      select string_agg(
               (outfield / line_count + case when i < outfield % line_count then 1 else 0 end)::text,
               '-' order by i
             )
        from shape, generate_series(0, line_count - 1) as i
       where outfield > 0
    )
  end;
$$;

-- The layout of AC-2, the same as spotPositions in src/lib/pitch/positions.ts
-- and spotRoles in src/lib/pitch/roles.ts. Slots 1 to n are one side: slot 1
-- the keeper, then each line from the keeper outward, left to right. Slots
-- n+1 to 2n are the same side mirrored. Slots above 2n are the bench (any).
-- With positions matter off, every spot is any.
create function app.spot_roles(
  p_players_per_side integer,
  p_formation        text,
  p_player_limit     integer,
  p_positions_matter boolean
)
returns table (slot_no integer, role text)
language sql
immutable
set search_path = ''
as $$
  with lines as (
    select line_no::integer as line_no,
           size::integer as size,
           count(*) over () as line_count
      from unnest(string_to_array(p_formation, '-')) with ordinality as l (size, line_no)
  ), side as (
    select 1 as pos, 'keeper'::text as role
    union all
    select (1 + row_number() over (order by l.line_no, g))::integer,
           case
             when l.line_count = 1 then 'midfielder'
             when l.line_no = 1 then 'defender'
             when l.line_no = l.line_count then 'forward'
             else 'midfielder'
           end
      from lines l
      cross join lateral generate_series(1, l.size) as g
  )
  select s.slot_no,
         case
           when not p_positions_matter or s.slot_no > 2 * p_players_per_side then 'any'
           else coalesce(
             (select side.role from side where side.pos = ((s.slot_no - 1) % p_players_per_side) + 1),
             'any'
           )
         end
    from generate_series(1, p_player_limit) as s (slot_no)
   order by s.slot_no;
$$;

-- ---------------------------------------------------------------------------
-- 2. Weekly series
-- ---------------------------------------------------------------------------
create table public.game_series (
  id               uuid primary key default gen_random_uuid(),
  club_id          uuid not null references public.clubs (id) on delete restrict,
  name             text,
  field_id         uuid not null references public.fields (id) on delete restrict,
  weekday          smallint not null,
  start_time       time not null,
  duration_minutes integer not null,
  players_per_side integer not null,
  formation        text not null,
  player_limit     integer not null,
  price_sen        integer not null,
  field_cost_sen   integer,
  positions_matter boolean not null,
  -- Set means it no longer repeats. A stopped series never runs again.
  stopped_at       timestamptz,
  created_at       timestamptz not null default now(),
  constraint game_series_name_check
    check (name is null or (char_length(name) between 1 and 60 and name = btrim(name))),
  constraint game_series_weekday_check check (weekday between 1 and 7),
  constraint game_series_start_time_check
    check (extract(minute from start_time)::integer % 15 = 0 and extract(second from start_time) = 0),
  constraint game_series_duration_minutes_check check (duration_minutes in (60, 90, 120)),
  constraint game_series_players_per_side_check check (players_per_side between 3 and 11),
  constraint game_series_formation_check check (app.formation_valid(formation, players_per_side)),
  constraint game_series_player_limit_check
    check (player_limit between 2 * players_per_side and 3 * players_per_side),
  constraint game_series_price_sen_check check (price_sen >= 0),
  constraint game_series_field_cost_sen_check check (field_cost_sen >= 0)
);
alter table public.game_series enable row level security;
revoke all on public.game_series from anon, authenticated;

create index game_series_club_idx on public.game_series (club_id);
create index game_series_running_idx on public.game_series (club_id) where stopped_at is null;
create index game_series_field_idx on public.game_series (field_id);

-- ---------------------------------------------------------------------------
-- 3. Games: name, formation, series and an edit version
-- ---------------------------------------------------------------------------
alter table public.games
  add column name      text,
  add column formation text,
  add column series_id uuid references public.game_series (id) on delete restrict,
  -- Raised by one only by app.update_game and app.cancel_game. Bookings never
  -- touch it, so a booking never makes an edit stale.
  add column version   integer not null default 1;

-- One series never has two games at the same start. Also serves series_id
-- lookups, so no second index on series_id is needed.
create unique index games_series_starts_key
  on public.games (series_id, starts_at)
  where series_id is not null;

-- ---------------------------------------------------------------------------
-- 4. Spots: the one function that lays them out and reshapes them
-- ---------------------------------------------------------------------------
-- Takes the game as it is now saved, and makes its spots match: slots 1 to
-- player_limit open with the roles of app.spot_roles, every slot above closed.
-- Nobody is dropped (AC-7). Bookings are handled oldest first.
--   Formation change (positions matter on before and after): a booking on the
--   pitch whose slot keeps its role stays. Otherwise it goes to the free
--   pitch spot with its old role and the lowest slot on its own side, else
--   the lowest free pitch spot, else the lowest free bench spot.
--   Positions matter switched: nobody moves, only roles are written again.
--   Fewer spots: a booking above the new limit goes to the lowest free bench
--   spot that stays, else the lowest free pitch spot. Refused with
--   spots_below_booked only when the bookings outnumber the new limit.
--   More spots: closed spots reopen, then new ones are added.
-- Formation moves run first, then the spot count. Every move is planned
-- first, so a booking can take a spot another moving booking leaves.
create function app.reshape_spots(p_game_id uuid)
returns void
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
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Bring every existing game into the new rules, then add the checks
-- ---------------------------------------------------------------------------
update public.games
   set formation = app.default_formation(players_per_side),
       player_limit = least(greatest(player_limit, 2 * players_per_side), 3 * players_per_side);

do $$
declare
  v_game record;
begin
  for v_game in select id from public.games order by created_at, id loop
    perform app.reshape_spots(v_game.id);
  end loop;
end;
$$;

alter table public.games
  alter column formation set not null,
  add constraint games_name_check
    check (name is null or (char_length(name) between 1 and 60 and name = btrim(name))),
  add constraint games_formation_check check (app.formation_valid(formation, players_per_side)),
  add constraint games_player_limit_range_check
    check (player_limit between 2 * players_per_side and 3 * players_per_side),
  add constraint games_version_check check (version >= 1);

-- ---------------------------------------------------------------------------
-- 6. Shared rule helpers
-- ---------------------------------------------------------------------------

-- Checks a game's details as typed in the form and returns the start as a
-- club local date and time. Postgres holds a direct wrapper call to the same
-- rules as the form (AC-3).
create function app.check_game_input(
  p_local_date       text,
  p_local_start      text,
  p_duration_minutes integer,
  p_players_per_side integer,
  p_formation        text,
  p_player_limit     integer,
  p_price_sen        integer,
  p_field_cost_sen   integer,
  p_positions_matter boolean,
  p_name             text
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
     or (p_name is not null and char_length(btrim(p_name)) > 60) then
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

-- An active field of the club, or field_not_found.
create function app.require_field(p_club_id uuid, p_field_id uuid)
returns public.fields
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_field public.fields;
begin
  select * into v_field from public.fields where id = p_field_id;
  if not found or v_field.club_id <> p_club_id or v_field.archived_at is not null then
    raise exception using errcode = 'P0001', message = 'field_not_found';
  end if;
  return v_field;
end;
$$;

-- Tells open game pages to read again (spec 0001). No data in the message.
create function app.signal_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'game:' || p_game_id::text, true);
end;
$$;

-- Takes the locks for a write to one game, in the one order every writer
-- uses (update, cancel, stop and the tick): the series row first when the
-- game has one, then the game row. Returns the game, or game_not_found.
create function app.lock_game(p_game_id uuid)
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
    raise exception using errcode = 'P0001', message = 'game_not_found';
  end if;
  if v_series_id is not null then
    perform 1 from public.game_series where id = v_series_id for update;
  end if;
  select * into v_game from public.games where id = p_game_id for update;
  -- Only update_game moves a game to another series, and it holds this
  -- game's lock to do it, so a change here is rare. Lock the new one too.
  if v_game.series_id is not null and v_game.series_id is distinct from v_series_id then
    perform 1 from public.game_series where id = v_game.series_id for update;
  end if;
  return v_game;
end;
$$;

-- Makes a running series from a saved game. Returns the series id.
create function app.series_from_game(p_game public.games, p_time_zone text)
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
    players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter
  ) values (
    p_game.club_id, p_game.name, p_game.field_id,
    extract(isodow from v_local)::smallint, v_local::time, p_game.duration_minutes,
    p_game.players_per_side, p_game.formation, p_game.player_limit,
    p_game.price_sen, p_game.field_cost_sen, p_game.positions_matter
  )
  returning id into v_series_id;
  update public.games set series_id = v_series_id where id = p_game.id;
  return v_series_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Fields
-- ---------------------------------------------------------------------------
create function app.add_field(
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
  v_result  jsonb;
  v_club_id uuid;
  v_name    text := btrim(coalesce(p_name, ''));
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_map_url text := nullif(btrim(coalesce(p_map_url, '')), '');
  v_id      uuid;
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

  return app.save_request(
    p_request_id, p_actor, 'add_field',
    jsonb_build_object('field_id', v_id, 'name', v_name)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Games
-- ---------------------------------------------------------------------------
create function app.create_game(
  p_actor            app.actor,
  p_request_id       uuid,
  p_field_id         uuid,
  p_local_date       text,
  p_local_start      text,
  p_duration_minutes integer,
  p_players_per_side integer,
  p_formation        text,
  p_player_limit     integer,
  p_price_sen        integer,
  p_field_cost_sen   integer,
  p_positions_matter boolean,
  p_name             text,
  p_repeat_weekly    boolean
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
    p_player_limit, p_price_sen, p_field_cost_sen, p_positions_matter, p_name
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
    price_sen, player_limit, field_cost_sen, positions_matter, name
  ) values (
    v_field.club_id, p_field_id, v_starts_at, p_duration_minutes, p_players_per_side, p_formation,
    p_price_sen, p_player_limit, p_field_cost_sen, p_positions_matter,
    nullif(btrim(coalesce(p_name, '')), '')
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
  p_actor            app.actor,
  p_request_id       uuid,
  p_game_id          uuid,
  p_expected_version integer,
  p_field_id         uuid,
  p_local_date       text,
  p_local_start      text,
  p_duration_minutes integer,
  p_players_per_side integer,
  p_formation        text,
  p_player_limit     integer,
  p_price_sen        integer,
  p_field_cost_sen   integer,
  p_positions_matter boolean,
  p_name             text,
  p_apply_to         text,
  p_repeat_weekly    boolean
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
    p_player_limit, p_price_sen, p_field_cost_sen, p_positions_matter, p_name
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
           positions_matter = p_positions_matter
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

create function app.cancel_game(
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
  v_result jsonb;
  v_game   public.games;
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
  end if;

  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'cancel_game',
    jsonb_build_object('game_id', p_game_id)
  );
end;
$$;

create function app.stop_series(p_actor app.actor, p_request_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_game   public.games;
  v_count  integer;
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

  return app.save_request(
    p_request_id, p_actor, 'stop_series',
    jsonb_build_object('series_id', v_game.series_id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. The tick opens each running series' next game
-- ---------------------------------------------------------------------------
-- Once a series' latest game has ended (cancelled ones included), opens the
-- next one at the first series weekday and start after that end and after
-- now, so after an outage it skips to the next future week. Each series runs
-- in its own block: a failure is a warning in the database logs, the series
-- stays running and is tried again next minute.
create function app.open_series_games()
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
        price_sen, player_limit, field_cost_sen, positions_matter, name, series_id
      ) values (
        v_series.club_id, v_series.field_id, v_starts_at, v_series.duration_minutes,
        v_series.players_per_side, v_series.formation, v_series.price_sen,
        v_series.player_limit, v_series.field_cost_sen, v_series.positions_matter,
        v_series.name, v_series.id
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

-- The foundation tick (spec 0001) with one new step: after the database
-- jobs, open the next game of each weekly series. Every other step is kept.
create or replace function app.tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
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

  -- 3. Work that touches the outside world: wake the app, which claims it.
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
$$;

-- ---------------------------------------------------------------------------
-- 10. Wrappers. Each runs as the caller; app.current_actor() raises
-- not_signed_in when app.session_alive() is false.
-- ---------------------------------------------------------------------------
create function api.add_field(request_id uuid, name text, address text default null, map_url text default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.add_field(app.current_actor(), request_id, name, address, map_url);
$$;

create function api.create_game(
  request_id       uuid,
  field_id         uuid,
  local_date       text,
  local_start      text,
  duration_minutes integer,
  players_per_side integer,
  formation        text,
  player_limit     integer,
  price_sen        integer,
  positions_matter boolean,
  repeat_weekly    boolean,
  -- Empty means no field cost and no typed name.
  field_cost_sen   integer default null,
  name             text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.create_game(
    app.current_actor(), request_id, field_id, local_date, local_start, duration_minutes,
    players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter,
    name, repeat_weekly
  );
$$;

create function api.update_game(
  request_id       uuid,
  game_id          uuid,
  expected_version integer,
  field_id         uuid,
  local_date       text,
  local_start      text,
  duration_minutes integer,
  players_per_side integer,
  formation        text,
  player_limit     integer,
  price_sen        integer,
  positions_matter boolean,
  apply_to         text,
  repeat_weekly    boolean,
  -- Empty means no field cost and no typed name.
  field_cost_sen   integer default null,
  name             text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.update_game(
    app.current_actor(), request_id, game_id, expected_version, field_id, local_date,
    local_start, duration_minutes, players_per_side, formation, player_limit, price_sen,
    field_cost_sen, positions_matter, name, apply_to, repeat_weekly
  );
$$;

create function api.cancel_game(request_id uuid, game_id uuid, stop_series boolean)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.cancel_game(app.current_actor(), request_id, game_id, stop_series);
$$;

create function api.stop_series(request_id uuid, game_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.stop_series(app.current_actor(), request_id, game_id);
$$;

-- ---------------------------------------------------------------------------
-- 11. Grants. The helpers, reshape_spots and the tick functions have none,
-- with one exception: the games and game_series checks call
-- app.formation_valid as the writing role, so the server's secret key role,
-- which may write those tables directly, can run it. It reads no data.
-- ---------------------------------------------------------------------------
grant execute on function app.formation_valid(text, integer) to service_role;

grant execute on function app.add_field(app.actor, uuid, text, text, text) to authenticated;
grant execute on function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean, text, boolean
) to authenticated;
grant execute on function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, integer,
  boolean, text, text, boolean
) to authenticated;
grant execute on function app.cancel_game(app.actor, uuid, uuid, boolean) to authenticated;
grant execute on function app.stop_series(app.actor, uuid, uuid) to authenticated;

grant execute on function api.add_field(uuid, text, text, text) to authenticated;
grant execute on function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer, text
) to authenticated;
grant execute on function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, text
) to authenticated;
grant execute on function api.cancel_game(uuid, uuid, boolean) to authenticated;
grant execute on function api.stop_series(uuid, uuid) to authenticated;
