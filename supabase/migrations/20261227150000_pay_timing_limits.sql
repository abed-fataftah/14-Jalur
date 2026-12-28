-- Payment proof and approval (spec 0008), child 3: pay timing and limits.
-- A pay first game gives a player who books it a hold: pay or send a
-- receipt before it ends, or the minute tick frees the spot. A receipt stops
-- the hold; a rejection (or the first withdrawal) starts it again. Social
-- money owed past the club's due days is overdue, and past the block days
-- it stops the payer booking themselves, unless an admin gave an exception.
--
-- Functions changed here start from their latest definition:
--   app.create_game, app.update_game,
--   app.game_columns                          20261226140000_activity_record_owner.sql
--   app.book_spot                             20261226130000_activity_record_bookings.sql
--   app.end_booking                           20261226120000_activity_record.sql
--   app.send_proof, app.withdraw_proof,
--   app.reject_proof, app.save_payment_settings,
--   app.pay_screen                            20261227120000_payment_proofs.sql
--   app.owed_list                             20261227130000_payment_proofs_screens.sql
--   app.record_activity, app.undo_activity    20261227140000_cash_handovers.sql
--   app.run_database_job                      20261220225927_foundation.sql

-- ---------------------------------------------------------------------------
-- 1. Columns (umbrella data model, child 3)
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column pay_due_days   integer not null default 3,
  add column pay_block_days integer not null default 10,
  add constraint clubs_pay_due_days_check check (pay_due_days between 1 and 30),
  add constraint clubs_pay_block_days_check
    check (pay_block_days > pay_due_days and pay_block_days <= 60);

alter table public.games
  add column payment_timing text not null default 'later',
  add column hold_minutes   integer,
  add constraint games_payment_timing_check check (payment_timing in ('later', 'first')),
  add constraint games_hold_minutes_check check (
    (payment_timing = 'first') = (hold_minutes is not null)
    and (hold_minutes is null or hold_minutes in (30, 60, 120, 1440))
  );

-- hold_until is set only while a booking is active. Not a check constraint:
-- an admin swap lifts both bookings for a moment inside one statement group.
-- app.end_booking clears it, and every reader asks for active bookings.
alter table public.bookings drop constraint bookings_status_check;
alter table public.bookings
  add constraint bookings_status_check
    check (status in ('active', 'cancelled', 'removed', 'expired')),
  add column hold_until                 timestamptz,
  add column hold_restarted_by_withdraw boolean not null default false;

create index bookings_hold_idx on public.bookings (hold_until) where hold_until is not null;

alter table public.club_members
  add column block_exempt      boolean not null default false,
  add column block_exempt_note text,
  add constraint club_members_block_exempt_check check (
    block_exempt = (block_exempt_note is not null)
    and (block_exempt_note is null or char_length(block_exempt_note) between 1 and 200)
  );

-- ---------------------------------------------------------------------------
-- 2. The new activity actions (spec 0007)
-- ---------------------------------------------------------------------------
alter table public.activity drop constraint activity_action_check;
alter table public.activity add constraint activity_action_check check (action in (
  'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
  'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
  'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
  'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved',
  'people_merged', 'merge_undone', 'member_joined', 'undo',
  'proof_sent', 'proof_withdrawn', 'proof_approved', 'proof_rejected',
  'payment_settings_changed', 'cash_recorded', 'cash_handed_over',
  'booking_expired', 'block_exempt_changed'
));

-- ---------------------------------------------------------------------------
-- 3. Holds (AC-31 to AC-35)
-- ---------------------------------------------------------------------------
-- The game form's payment choice: pay later with no hold, or pay first with
-- one of the four hold lengths (AC-30).
create function app.check_payment_timing(p_timing text, p_hold_minutes integer)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_timing is null
     or p_timing not in ('later', 'first')
     or (p_timing = 'later' and p_hold_minutes is not null)
     or (p_timing = 'first' and (p_hold_minutes is null or p_hold_minutes not in (30, 60, 120, 1440))) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
end;
$$;

-- The active bookings on pay first games that a proof reaches (umbrella
-- "reaches"): a booking target on it, a person target in the family of its
-- charge's payer, or the balance target of a proof that payer sent. Only
-- those bookings can carry a hold. Every person check follows merges.
create function app.proof_hold_bookings(p_proof_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct b.id
    from public.payment_proofs pp
    join public.payment_proof_targets t on t.proof_id = pp.id
    join public.bookings b on b.club_id = pp.club_id and b.status = 'active'
    join public.games g on g.id = b.game_id and g.payment_timing = 'first'
   where pp.id = p_proof_id
     and (
       (t.kind = 'booking' and t.booking_id = b.id)
       or (t.kind in ('person', 'balance') and exists (
             select 1
               from public.charge_states cs
              where cs.booking_id = b.id
                and not cs.reversed
                and (case when t.kind = 'person' then t.person_id else pp.person_id end)
                    in (select app.family_of(app.resolve_person(cs.payer_person_id)))
           ))
     );
$$;

-- Locks those bookings in id order (umbrella lock order: bookings before the
-- proof). Nothing to lock is not an error.
create function app.lock_hold_bookings(p_proof_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_proof_id is null then
    return;
  end if;
  perform 1
     from public.bookings b
    where b.id in (select app.proof_hold_bookings(p_proof_id))
    order by b.id
      for update;
end;
$$;

-- A sent proof stops the timer of every booking it reaches (AC-33). The
-- expire_hold job already queued finds no hold and does nothing.
create function app.clear_proof_holds(p_proof_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.lock_hold_bookings(p_proof_id);
  update public.bookings b
     set hold_until = null
   where b.id in (select app.proof_hold_bookings(p_proof_id))
     and b.hold_until is not null;
end;
$$;

-- Sets a booking's hold and queues the job that checks it when it ends.
create function app.start_hold(p_booking_id uuid, p_until timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bookings set hold_until = p_until where id = p_booking_id and status = 'active';
  perform app.enqueue_job('expire_hold', 'database', p_booking_id, p_until);
end;
$$;

-- After a proof is rejected or withdrawn (AC-35): every booking it reaches
-- that sits on a pay first game, was booked by its own player, is still
-- unpaid or rejected (so no other sent proof reaches it), and whose game is
-- open and not started gets a fresh hold capped at kickoff. A withdrawal
-- restarts a booking's hold only once; a later one ends the hold now, so the
-- next tick frees the spot unless it is paid. The caller holds the booking
-- locks (app.lock_hold_bookings) and has already changed the proof.
create function app.restart_proof_holds(p_proof_id uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_now timestamptz := now();
begin
  for v_row in
    select b.id, b.hold_restarted_by_withdraw, g.hold_minutes, g.starts_at
      from public.bookings b
      join public.games g on g.id = b.game_id
      cross join lateral app.booking_pay_state(b.id) s
     where b.id in (select app.proof_hold_bookings(p_proof_id))
       and b.booked_by_person_id is not null
       and app.resolve_person(b.booked_by_person_id) = app.resolve_person(b.person_id)
       and s.state in ('unpaid', 'rejected')
       and g.status = 'open'
       and g.starts_at > v_now
     order by b.id
  loop
    if p_kind = 'withdraw' and v_row.hold_restarted_by_withdraw then
      perform app.start_hold(v_row.id, v_now);
    else
      perform app.start_hold(
        v_row.id, least(v_now + make_interval(mins => v_row.hold_minutes), v_row.starts_at)
      );
      if p_kind = 'withdraw' then
        update public.bookings set hold_restarted_by_withdraw = true where id = v_row.id;
      end if;
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Overdue and blocked (AC-37, AC-38)
-- ---------------------------------------------------------------------------
-- The payer's overdue charges: social booking charges still open whose
-- game's local date plus the club's due days is before today, both in the
-- club time zone. blocks: past the block days too. proof_waiting: a sent
-- proof reaches the booking. Team charges and charges with no game never
-- show here.
create function app.overdue_charges(p_club_id uuid, p_person_id uuid)
returns table (
  charge_id     uuid,
  booking_id    uuid,
  game_id       uuid,
  game_date     date,
  days_overdue  integer,
  open_sen      bigint,
  blocks        boolean,
  proof_waiting boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with club as (
    select c.id, c.pay_due_days, c.pay_block_days,
           (now() at time zone c.time_zone)::date as today, c.time_zone
      from public.clubs c
     where c.id = p_club_id
  ),
  open as (
    select cs.charge_id, cs.booking_id, g.id as game_id,
           (g.starts_at at time zone club.time_zone)::date as game_date,
           cs.open_sen, club.today, club.pay_due_days, club.pay_block_days
      from club
      join public.charge_states cs on cs.club_id = club.id
      join public.bookings b on b.id = cs.booking_id
      join public.games g on g.id = b.game_id
     where cs.payer_person_id in (select app.family_of(app.resolve_person(p_person_id)))
       and cs.pot = 'social'
       and cs.kind = 'booking'
       and cs.open_sen > 0
  )
  select o.charge_id, o.booking_id, o.game_id, o.game_date,
         (o.today - (o.game_date + o.pay_due_days))::integer,
         o.open_sen,
         o.today > o.game_date + o.pay_block_days,
         exists (
           select 1 from app.booking_pay_state(o.booking_id) s where s.state = 'proof_sent'
         )
    from open o
   where o.today > o.game_date + o.pay_due_days
   order by o.game_date, o.charge_id;
$$;

-- The block rule without the exception: a charge past the block days with
-- no sent proof reaching its booking. The owed list shows it as a badge.
create function app.pay_block_due(p_club_id uuid, p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.overdue_charges(p_club_id, p_person_id) o
     where o.blocks and not o.proof_waiting
  );
$$;

-- A payer is blocked (AC-38): the block rule holds and their member row has
-- no exception.
create function app.is_pay_blocked(p_club_id uuid, p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not coalesce((
           select m.block_exempt from public.club_members m
            where m.club_id = p_club_id and m.person_id = app.resolve_person(p_person_id)
         ), false)
     and app.pay_block_due(p_club_id, p_person_id);
$$;

-- ---------------------------------------------------------------------------
-- 5. Changed functions
-- ---------------------------------------------------------------------------
-- The game writes and the payment settings take new parameters, so the old
-- wrappers go first, then the app functions they call.
drop function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer,
  integer, text
);
drop function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text
);
drop function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean,
  text, boolean, integer
);
drop function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer,
  integer, boolean, text, text, boolean, integer
);
drop function api.save_payment_settings(uuid, text[], text, text, text, uuid, boolean);
drop function app.save_payment_settings(app.actor, uuid, text[], text, text, text, uuid, boolean);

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
  perform app.check_payment_timing(p_payment_timing, p_hold_minutes);

  select time_zone into v_time_zone from public.clubs where id = v_field.club_id;
  v_starts_at := v_local at time zone v_time_zone;
  if v_starts_at <= now() then
    raise exception using errcode = 'P0001', message = 'start_in_past';
  end if;

  insert into public.games (
    club_id, field_id, starts_at, duration_minutes, players_per_side, formation,
    price_sen, player_limit, field_cost_sen, positions_matter, name, keepers_open_hours,
    payment_timing, hold_minutes
  ) values (
    v_field.club_id, p_field_id, v_starts_at, p_duration_minutes, p_players_per_side, p_formation,
    p_price_sen, p_player_limit, p_field_cost_sen, p_positions_matter,
    nullif(btrim(coalesce(p_name, '')), ''), p_keepers_open_hours,
    p_payment_timing, p_hold_minutes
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

create or replace function app.game_columns()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'price_sen', 'starts_at', 'duration_minutes', 'field_id', 'players_per_side',
    'formation', 'player_limit', 'field_cost_sen', 'positions_matter', 'name',
    'keepers_open_hours', 'payment_timing', 'hold_minutes'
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

  return app.save_request(
    p_request_id, p_actor, 'update_game',
    jsonb_build_object('game_id', p_game_id, 'version', v_game.version, 'activity_id', v_activity)
  );
end;
$$;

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
  -- After member_blocked (in require_player_write): money long overdue
  -- stops a new self booking (AC-38).
  if app.is_pay_blocked(v_game.club_id, app.payer_for(p_actor.person_id)) then
    raise exception using errcode = 'P0001', message = 'payment_overdue';
  end if;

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
  -- Pay first: a booking still unpaid after the charge and any credit gets
  -- a hold that never runs past kickoff (AC-31).
  if v_game.payment_timing = 'first'
     and v_placed.charge_id is not null
     and (select s.state from app.booking_pay_state(v_placed.booking_id) s) = 'unpaid' then
    perform app.start_hold(
      v_placed.booking_id,
      least(v_now + make_interval(mins => v_game.hold_minutes), v_game.starts_at)
    );
  end if;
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

create or replace function app.end_booking(
  p_actor                app.actor,
  p_booking              public.bookings,
  p_status               text,
  p_reason               text,
  p_now                  timestamptz,
  out reversed_charge_id uuid,
  out amount_sen         integer
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bookings b
     set status = p_status, ended_at = p_now, hold_until = null
   where b.id = p_booking.id;

  select c.id, c.amount_sen into reversed_charge_id, amount_sen
    from public.charges c
   where c.booking_id = p_booking.id
     and c.kind = 'booking'
     and c.reverses_charge_id is null
     and not exists (select 1 from public.charges r where r.reverses_charge_id = c.id)
   order by c.created_at, c.id
   limit 1;

  if reversed_charge_id is not null then
    perform app.reverse_charge(p_actor, reversed_charge_id, p_reason);
  end if;
end;
$$;

create or replace function app.send_proof(
  p_actor              app.actor,
  p_request_id         uuid,
  p_pending_upload_id  uuid,
  p_sender_person_id   uuid,
  p_method             text,
  p_claimed_amount_sen integer,
  p_targets            jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_member   public.club_members;
  v_upload   public.pending_uploads;
  v_sender   uuid;
  v_t        record;
  v_kind     text;
  v_id       uuid;
  v_booking  public.bookings;
  v_targets  jsonb := '[]'::jsonb;
  v_dropped  uuid[] := '{}';
  v_seen_b   uuid[] := '{}';
  v_seen_p   uuid[] := '{}';
  v_balances integer := 0;
  v_proof    uuid;
  v_first    public.bookings;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'send_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  v_member := app.actor_member(p_actor, v_club);
  if v_member.id is null or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;

  select * into v_upload
    from public.pending_uploads u
   where u.id = p_pending_upload_id
     and u.person_id = p_actor.person_id
     and u.purpose = 'receipt'
     and u.expires_at > now()
     for update;
  if v_upload.id is null or not exists (
    select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = v_upload.path
  ) then
    raise exception using errcode = 'P0001', message = 'upload_not_found';
  end if;

  -- The sender: the caller, or a player an admin with payments attaches for.
  if p_sender_person_id is null or p_sender_person_id = p_actor.person_id then
    v_sender := p_actor.person_id;
  else
    if not exists (select 1 from public.people where id = p_sender_person_id) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
    v_sender := app.resolve_person(p_sender_person_id);
    if v_sender <> p_actor.person_id and (
      not exists (
        select 1 from public.club_members m where m.club_id = v_club and m.person_id = v_sender
      )
      or not app.has_power(p_actor, v_club, 'payments', v_sender)
    ) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
  end if;

  if p_claimed_amount_sen is null or p_claimed_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;
  if p_method is null or p_method not in ('qr', 'transfer') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_targets is null or jsonb_typeof(p_targets) <> 'array'
     or jsonb_array_length(p_targets) not between 1 and 10 then
    raise exception using errcode = 'P0001', message = 'invalid_targets';
  end if;
  -- The bookings the targets name, locked in id order before anything reads
  -- their status, so a hold expiring at the same moment either ends first
  -- (and the booking is dropped) or sees this receipt (AC-34).
  perform 1
     from public.bookings b
    where b.club_id = v_club
      and b.id in (
        select app.try_uuid(x.e ->> 'booking_id')
          from jsonb_array_elements(p_targets) as x (e)
         where jsonb_typeof(x.e) = 'object'
      )
    order by b.id
      for update;

  for v_t in
    select x.e, x.n from jsonb_array_elements(p_targets) with ordinality as x (e, n) order by x.n
  loop
    if jsonb_typeof(v_t.e) <> 'object' then
      raise exception using errcode = 'P0001', message = 'invalid_targets';
    end if;
    v_kind := v_t.e ->> 'kind';
    if v_kind = 'booking' then
      v_id := app.try_uuid(v_t.e ->> 'booking_id');
      select * into v_booking from public.bookings b where b.id = v_id and b.club_id = v_club;
      if v_booking.id is null or v_booking.id = any(v_seen_b) then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_seen_b := v_seen_b || v_booking.id;
      -- A booking no longer active is dropped, not refused (AC-5).
      if v_booking.status <> 'active' then
        v_dropped := v_dropped || v_booking.id;
        continue;
      end if;
      v_targets := v_targets || jsonb_build_array(
        jsonb_build_object('kind', 'booking', 'booking_id', v_booking.id)
      );
    elsif v_kind = 'person' then
      v_id := app.try_uuid(v_t.e ->> 'person_id');
      if v_id is null or not exists (select 1 from public.people where id = v_id) then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_id := app.resolve_person(v_id);
      if v_id = any(v_seen_p) or not exists (
        select 1 from public.club_members m where m.club_id = v_club and m.person_id = v_id
      ) then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_seen_p := v_seen_p || v_id;
      v_targets := v_targets || jsonb_build_array(
        jsonb_build_object('kind', 'person', 'person_id', v_id)
      );
    elsif v_kind = 'balance' then
      v_balances := v_balances + 1;
      if v_balances > 1 then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_targets := v_targets || jsonb_build_array(jsonb_build_object('kind', 'balance'));
    else
      raise exception using errcode = 'P0001', message = 'invalid_targets';
    end if;
  end loop;

  if (select count(*) from public.payment_proofs pp
       where pp.club_id = v_club
         and pp.status = 'sent'
         and pp.person_id in (select app.family_of(v_sender))) >= 10 then
    raise exception using errcode = 'P0001', message = 'too_many_waiting';
  end if;

  -- Everything was dropped: the money still lands on the sender's balance.
  if jsonb_array_length(v_targets) = 0 then
    v_targets := jsonb_build_array(jsonb_build_object('kind', 'balance'));
  end if;

  begin
    insert into public.payment_proofs
      (club_id, person_id, uploaded_by_person_id, path, fingerprint, method, claimed_amount_sen)
    values
      (v_club, v_sender, p_actor.person_id, v_upload.path, v_upload.fingerprint, p_method,
       p_claimed_amount_sen)
    returning id into v_proof;
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'upload_not_found';
  end;

  insert into public.payment_proof_targets (club_id, proof_id, position, kind, booking_id, person_id)
  select v_club, v_proof, x.n, x.e ->> 'kind', (x.e ->> 'booking_id')::uuid,
         (x.e ->> 'person_id')::uuid
    from jsonb_array_elements(v_targets) with ordinality as x (e, n);

  delete from public.pending_uploads where id = v_upload.id;

  -- A receipt stops the pay first timer of every booking it reaches (AC-33).
  perform app.clear_proof_holds(v_proof);

  select b.* into v_first
    from public.payment_proof_targets t
    join public.bookings b on b.id = t.booking_id
   where t.proof_id = v_proof
   order by t.position
   limit 1;

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_sent', p_request_id, v_first.game_id, v_first.id, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'proof_id', v_proof,
      'method', p_method,
      'claimed_amount_sen', p_claimed_amount_sen,
      'target_count', jsonb_array_length(v_targets),
      'sender_person_id', v_sender
    ),
    null,
    array[v_sender] || v_seen_p
  );

  perform app.signal_proof(v_proof);

  return app.save_request(
    p_request_id, p_actor, 'send_proof',
    jsonb_build_object(
      'proof_id', v_proof,
      'dropped_booking_ids', to_jsonb(v_dropped),
      'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.withdraw_proof(
  p_actor      app.actor,
  p_request_id uuid,
  p_proof_id   uuid,
  p_version    integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_proof    public.payment_proofs;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'withdraw_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  -- Umbrella lock order: the bookings whose hold this may restart, then
  -- the proof.
  perform app.lock_hold_bookings(p_proof_id);
  select * into v_proof
    from public.payment_proofs pp
   where pp.id = p_proof_id and pp.club_id = v_club
     for update;
  if v_proof.id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  if app.resolve_person(v_proof.person_id) <> p_actor.person_id
     and app.resolve_person(v_proof.uploaded_by_person_id) <> p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if v_proof.status <> 'sent' or v_proof.version <> p_version then
    raise exception using errcode = 'P0001', message = 'proof_changed';
  end if;

  update public.payment_proofs
     set status = 'withdrawn', version = version + 1
   where id = v_proof.id;

  perform app.restart_proof_holds(v_proof.id, 'withdraw');

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_withdrawn', p_request_id, null, null, null, null, null,
    jsonb_build_object('status', 'sent'),
    jsonb_build_object('proof_id', v_proof.id, 'status', 'withdrawn'),
    null, array[v_proof.person_id]
  );

  perform app.signal_proof(v_proof.id);

  return app.save_request(
    p_request_id, p_actor, 'withdraw_proof',
    jsonb_build_object('proof_id', v_proof.id, 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.reject_proof(
  p_actor      app.actor,
  p_request_id uuid,
  p_proof_id   uuid,
  p_version    integer,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_proof    public.payment_proofs;
  v_first    public.bookings;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'reject_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  perform app.lock_hold_bookings(p_proof_id);
  v_proof := app.lock_proof_for_decision(p_actor, v_club, p_proof_id, p_version);
  if p_reason is null or p_reason not in (
    'amount_mismatch', 'unreadable', 'wrong_account', 'already_used', 'no_money_arrived'
  ) then
    raise exception using errcode = 'P0001', message = 'invalid_reason';
  end if;

  update public.payment_proofs
     set status = 'rejected',
         reject_reason = p_reason,
         decided_by_person_id = p_actor.person_id,
         decided_at = now(),
         version = version + 1
   where id = v_proof.id;

  -- A rejection always starts the pay first timer again (AC-35).
  perform app.restart_proof_holds(v_proof.id, 'reject');

  select b.* into v_first
    from public.payment_proof_targets t
    join public.bookings b on b.id = t.booking_id
   where t.proof_id = v_proof.id
   order by t.position
   limit 1;

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_rejected', p_request_id, v_first.game_id, v_first.id, null, null, null,
    jsonb_build_object('status', 'sent'),
    jsonb_build_object(
      'proof_id', v_proof.id,
      'reason', p_reason,
      'claimed_amount_sen', v_proof.claimed_amount_sen,
      'sender_person_id', v_proof.person_id
    ),
    null, array[v_proof.person_id]
  );

  perform app.signal_proof(v_proof.id);

  return app.save_request(
    p_request_id, p_actor, 'reject_proof',
    jsonb_build_object('proof_id', v_proof.id, 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.save_payment_settings(
  p_actor                app.actor,
  p_request_id           uuid,
  p_payee_names          text[],
  p_bank_name            text,
  p_bank_account_no      text,
  p_bank_account_holder  text,
  p_qr_pending_upload_id uuid,
  p_remove_qr            boolean,
  p_pay_due_days         integer,
  p_pay_block_days       integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_names    text[];
  v_bank     text := nullif(btrim(coalesce(p_bank_name, '')), '');
  v_account  text := nullif(btrim(coalesce(p_bank_account_no, '')), '');
  v_holder   text := nullif(btrim(coalesce(p_bank_account_holder, '')), '');
  v_old      public.clubs;
  v_upload   public.pending_uploads;
  v_qr_path  text;
  v_qr       text;
  v_activity uuid;
  v_due      integer;
  v_block    integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'save_payment_settings');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  -- Left out, the day limits keep their current values (AC-36).
  select coalesce(p_pay_due_days, c.pay_due_days), coalesce(p_pay_block_days, c.pay_block_days)
    into v_due, v_block
    from public.clubs c
   where c.id = v_club;

  v_names := array(
    select btrim(n) from unnest(coalesce(p_payee_names, '{}'::text[])) with ordinality as x (n, i)
     order by i
  );
  if cardinality(v_names) > 5
     or exists (select 1 from unnest(v_names) n where char_length(n) not between 1 and 80)
     or char_length(v_bank) > 80
     or char_length(v_holder) > 80
     or (v_account is not null and (
           v_account !~ '^[0-9 ]+$'
           or char_length(replace(v_account, ' ', '')) not between 6 and 20
        ))
     or (p_qr_pending_upload_id is not null and coalesce(p_remove_qr, false))
     or v_due is null or v_due not between 1 and 30
     or v_block is null or v_block <= v_due
     or v_block > 60 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_old from public.clubs where id = v_club for no key update;

  if p_qr_pending_upload_id is not null then
    select * into v_upload
      from public.pending_uploads u
     where u.id = p_qr_pending_upload_id
       and u.person_id = p_actor.person_id
       and u.purpose = 'club_qr'
       and u.expires_at > now()
       for update;
    if v_upload.id is null or not exists (
      select 1 from storage.objects o where o.bucket_id = 'club-assets' and o.name = v_upload.path
    ) then
      raise exception using errcode = 'P0001', message = 'upload_not_found';
    end if;
    delete from public.pending_uploads where id = v_upload.id;
    v_qr_path := v_upload.path;
    v_qr := 'set';
  elsif coalesce(p_remove_qr, false) then
    v_qr_path := null;
    v_qr := 'removed';
  else
    v_qr_path := v_old.payment_qr_path;
    v_qr := 'kept';
  end if;

  update public.clubs
     set payee_names = v_names,
         payment_qr_path = v_qr_path,
         bank_name = v_bank,
         bank_account_no = v_account,
         bank_account_holder = v_holder,
         pay_due_days = v_due,
         pay_block_days = v_block
   where id = v_club;

  v_activity := app.record_activity(
    p_actor, v_club, 'payment_settings_changed', p_request_id, null, null, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'qr', v_qr,
      'payee_count', cardinality(v_names),
      'bank_set', v_bank is not null or v_account is not null or v_holder is not null,
      'pay_due_days', v_due,
      'pay_block_days', v_block
    ),
    null, '{}'::uuid[]
  );

  perform app.signal_payments(v_club);

  return app.save_request(
    p_request_id, p_actor, 'save_payment_settings',
    jsonb_strip_nulls(jsonb_build_object(
      'activity_id', v_activity,
      'old_qr_path', case
        when v_old.payment_qr_path is distinct from v_qr_path then v_old.payment_qr_path
      end
    ))
  );
end;
$$;

create or replace function app.record_activity(
  p_actor              app.actor,
  p_club_id            uuid,
  p_action             text,
  p_request_id         uuid,
  p_game_id            uuid,
  p_booking_id         uuid,
  p_member_id          uuid,
  p_charge_id          uuid,
  p_payment_id         uuid,
  p_before             jsonb,
  p_after              jsonb,
  p_reason             text,
  p_person_ids         uuid[],
  p_undoes_activity_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before      jsonb := coalesce(p_before, '{}'::jsonb);
  v_after       jsonb := coalesce(p_after, '{}'::jsonb);
  v_before_keys text[] := '{}';
  v_after_keys  text[] := '{}';
  v_area        text;
  v_method      text;
  v_id          uuid;
begin
  case p_action
    when 'booking_placed' then
      v_area := 'bookings';
      v_after_keys := array['slot_no', 'walk_up_created'];
    when 'booking_moved' then
      v_area := 'bookings';
      v_before_keys := array['slot_no'];
      v_after_keys := array['slot_no'];
    when 'booking_swapped' then
      v_area := 'bookings';
      v_before_keys := array['slot_no', 'other_booking_id', 'other_person_id', 'other_slot_no'];
      v_after_keys := array['slot_no', 'other_slot_no'];
    when 'booking_ended' then
      v_area := 'bookings';
      v_before_keys := array['slot_no'];
      v_after_keys := array['status'];
    when 'booking_expired' then
      v_area := 'bookings';
      v_before_keys := array['slot_no'];
      v_after_keys := array['status'];
    when 'block_exempt_changed' then
      v_area := 'payments';
      v_before_keys := array['on'];
      v_after_keys := array['person_id', 'on'];
    when 'game_created' then
      v_area := 'games';
      v_after_keys := array[
        'starts_at', 'field_id', 'players_per_side', 'price_sen', 'player_limit', 'weekly'
      ];
    when 'game_updated' then
      v_area := 'games';
    when 'game_cancelled' then
      v_area := 'games';
      v_before_keys := array['status'];
      v_after_keys := array['status', 'series_stopped'];
    when 'series_stopped' then
      v_area := 'games';
      v_after_keys := array['series_id'];
    when 'game_opened' then
      v_area := 'games';
      v_after_keys := array['series_id', 'starts_at'];
    when 'field_added' then
      v_area := 'games';
      v_after_keys := array['field_id'];
    when 'charge_added' then
      v_area := 'payments';
      v_after_keys := array['amount_sen', 'pot', 'kind', 'person_id', 'payer_person_id'];
    when 'charge_reversed' then
      v_area := 'payments';
      v_after_keys := array['reverses_charge_id', 'amount_sen', 'released_sen'];
    when 'payment_recorded', 'payment_reversed' then
      select method into v_method from public.payments where id = p_payment_id;
      if found then
        v_area := case when v_method = 'cash' then 'cash' else 'payments' end;
      end if;
      v_after_keys := case
        when p_action = 'payment_recorded'
          then array['direction', 'method', 'amount_sen', 'charge_ids']
        else array['reverses_payment_id', 'amount_sen']
      end;
    when 'role_changed' then
      v_area := 'owner';
      v_before_keys := array['role', 'powers'];
      v_after_keys := array['role', 'powers'];
    when 'powers_changed' then
      v_area := 'owner';
      v_before_keys := array['powers'];
      v_after_keys := array['powers'];
    when 'phone_moved' then
      v_area := 'owner';
      v_before_keys := array['last4'];
      v_after_keys := array['last4'];
    when 'people_merged' then
      v_area := 'owner';
      v_after_keys := array['merge_id', 'keep_person_id', 'merged_person_id'];
    when 'merge_undone' then
      v_area := 'owner';
      v_after_keys := array['merge_id'];
    when 'member_joined' then
      v_area := 'players';
      v_after_keys := array['member_kind', 'claimed'];
    when 'proof_sent' then
      v_area := 'payments';
      v_after_keys := array['proof_id', 'method', 'claimed_amount_sen', 'target_count'];
    when 'proof_withdrawn' then
      v_area := 'payments';
      v_before_keys := array['status'];
      v_after_keys := array['proof_id', 'status'];
    when 'proof_approved' then
      v_area := 'payments';
      v_after_keys := array['proof_id', 'amount_sen', 'credit_sen', 'charge_ids'];
    when 'proof_rejected' then
      v_area := 'payments';
      v_after_keys := array['proof_id', 'reason'];
    when 'payment_settings_changed' then
      v_area := 'payments';
      v_after_keys := array['qr', 'payee_count', 'bank_set'];
    when 'cash_recorded' then
      v_area := 'cash';
      v_after_keys := array[
        'amount_sen', 'credit_sen', 'charge_ids', 'payer_person_id', 'received_by_person_id'
      ];
    when 'cash_handed_over' then
      v_area := 'cash';
      v_after_keys := array['handover_id', 'from_person_id', 'amount_sen'];
    when 'undo' then
      select area into v_area from public.activity where id = p_undoes_activity_id;
    else
      raise exception using errcode = 'P0001', message = 'invalid_input';
  end case;

  if v_area is null
     or p_club_id is null
     or (p_action = 'undo') <> (p_undoes_activity_id is not null)
     or jsonb_typeof(v_before) <> 'object'
     or jsonb_typeof(v_after) <> 'object'
     or not (v_before ?& v_before_keys)
     or not (v_after ?& v_after_keys) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  insert into public.activity
    (club_id, action, area, actor_kind, actor_person_id, request_id, game_id, booking_id,
     member_id, charge_id, payment_id, before, after, reason, undoes_activity_id, created_at)
  values
    (p_club_id, p_action, v_area, p_actor.kind, p_actor.person_id, p_request_id, p_game_id,
     p_booking_id, p_member_id, p_charge_id, p_payment_id, v_before, v_after,
     nullif(btrim(coalesce(p_reason, '')), ''), p_undoes_activity_id, clock_timestamp())
  returning id into v_id;

  insert into public.activity_people (activity_id, person_id)
  select distinct v_id, person
    from unnest(coalesce(p_person_ids, '{}'::uuid[])) as person
   where person is not null;

  return v_id;
end;
$$;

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

  return app.save_request(
    p_request_id, p_actor, 'undo_activity',
    jsonb_build_object('undo_activity_id', v_undo, 'activity_id', v_row.id)
  );
end;
$$;

create or replace function app.owed_list(p_actor app.actor, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club uuid := app.actor_club(p_actor);
  v_page integer := greatest(coalesce(p_page, 0), 0);
begin
  if not app.is_payments_admin(p_actor, v_club) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return (
    with open as (
      select coalesce(p.merged_into_id, p.id) as payer, cs.open_sen, c.created_at
        from public.charge_states cs
        join public.charges c on c.id = cs.charge_id
        join public.people p on p.id = cs.payer_person_id
       where cs.club_id = v_club and cs.open_sen > 0
    ),
    payers as (
      select o.payer, sum(o.open_sen)::bigint as owed_sen, min(o.created_at) as oldest_at
        from open o
       group by o.payer
    ),
    visible as (
      select * from payers p where app.has_power(p_actor, v_club, 'payments', p.payer)
    )
    select jsonb_build_object(
      'total', (select count(*) from visible),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'person_id', v.payer,
                 'member_id', (select m.id from public.club_members m
                                where m.club_id = v_club and m.person_id = v.payer),
                 'display_name', app.activity_name(v_club, v.payer),
                 'last4', app.last4(v.payer),
                 'owed_sen', v.owed_sen,
                 'credit_sen', (select b.credit_sen from app.balance(v_club, v.payer) b),
                 'oldest_at', v.oldest_at,
                 'waiting', (select count(*) from public.payment_proofs pp
                              where pp.club_id = v_club and pp.status = 'sent'
                                and pp.person_id in (select app.family_of(v.payer))),
                 'blocked', app.pay_block_due(v_club, v.payer),
                 'exempt', coalesce(m.block_exempt, false),
                 'exempt_note', m.block_exempt_note,
                 'can_exempt', v.payer <> p_actor.person_id
               ) order by v.oldest_at, v.payer)
          from (select * from visible order by oldest_at, payer offset v_page * 30 limit 30) v
          left join public.club_members m on m.club_id = v_club and m.person_id = v.payer
      ), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function app.pay_screen(
  p_actor      app.actor,
  p_booking_id uuid,
  p_person_id  uuid,
  p_targets    jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club    uuid := app.require_active_club(p_actor);
  v_sender  uuid;
  v_booking uuid;
  v_targets jsonb;
  v_clean   jsonb := '[]'::jsonb;
  v_t       record;
  v_id      uuid;
  v_balance record;
  v_club_row public.clubs;
  v_freed   boolean := false;
  v_hold    jsonb;
begin
  v_sender := app.money_subject(p_actor, v_club, p_person_id);

  if p_booking_id is not null and exists (
    select 1
      from public.charge_states cs
      join public.bookings b on b.id = cs.booking_id
     where cs.booking_id = p_booking_id
       and b.club_id = v_club
       and b.status = 'active'
       and not cs.reversed
       and cs.payer_person_id in (select app.family_of(v_sender))
  ) then
    v_booking := p_booking_id;
  elsif p_booking_id is not null and exists (
    select 1
      from public.bookings b
     where b.id = p_booking_id
       and b.club_id = v_club
       and b.status = 'expired'
       and app.payer_for(b.person_id) in (select app.family_of(v_sender))
  ) then
    -- "Your spot was freed" (AC-34): the timer ended before the receipt.
    v_freed := true;
  end if;

  if v_booking is not null then
    select jsonb_build_object(
             'hold_until', b.hold_until,
             'seconds_left', greatest(0, ceil(extract(epoch from b.hold_until - now())))::integer
           )
      into v_hold
      from public.bookings b
      cross join lateral app.booking_pay_state(b.id) s
     where b.id = v_booking
       and b.hold_until is not null
       and s.state in ('unpaid', 'rejected');
  end if;

  if p_targets is not null and jsonb_typeof(p_targets) = 'array' then
    -- Only well formed targets in the club count; the send checks again.
    for v_t in
      select x.e from jsonb_array_elements(p_targets) with ordinality as x (e, n)
       order by x.n limit 10
    loop
      if v_t.e ->> 'kind' = 'balance' then
        v_clean := v_clean || jsonb_build_array(jsonb_build_object('kind', 'balance'));
      elsif v_t.e ->> 'kind' = 'booking' then
        v_id := app.try_uuid(v_t.e ->> 'booking_id');
        if exists (select 1 from public.bookings b where b.id = v_id and b.club_id = v_club) then
          v_clean := v_clean || jsonb_build_array(
            jsonb_build_object('kind', 'booking', 'booking_id', v_id)
          );
        end if;
      elsif v_t.e ->> 'kind' = 'person' then
        v_id := app.try_uuid(v_t.e ->> 'person_id');
        if exists (
          select 1 from public.club_members m
           where m.club_id = v_club and m.person_id = v_id and m.status = 'active'
        ) then
          v_clean := v_clean || jsonb_build_array(
            jsonb_build_object('kind', 'person', 'person_id', v_id)
          );
        end if;
      end if;
    end loop;
    v_targets := v_clean;
  elsif v_booking is not null then
    v_targets := jsonb_build_array(jsonb_build_object('kind', 'booking', 'booking_id', v_booking));
  else
    v_targets := jsonb_build_array(jsonb_build_object('kind', 'balance'));
  end if;

  select * into v_balance from app.balance(v_club, v_sender);
  select * into v_club_row from public.clubs where id = v_club;

  return jsonb_build_object(
    'sender_person_id', v_sender,
    'sender_name', app.activity_name(v_club, v_sender),
    'is_self', v_sender = p_actor.person_id,
    'booking_id', v_booking,
    'targets', app.targets_view(v_club, v_sender, v_targets),
    'total_sen', (
      select coalesce(sum(l.open_sen), 0)
        from app.targets_charge_list(v_club, v_sender, v_targets) l
    ),
    'owed_sen', v_balance.owed_sen,
    'credit_sen', v_balance.credit_sen,
    'bank_name', v_club_row.bank_name,
    'bank_account_no', v_club_row.bank_account_no,
    'bank_account_holder', v_club_row.bank_account_holder,
    'has_qr', v_club_row.payment_qr_path is not null,
    'booking_freed', v_freed,
    'hold', v_hold
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The expire_hold job (AC-34)
-- ---------------------------------------------------------------------------
-- Takes the game lock, then the booking lock, and checks again: the booking
-- is active, its hold is set and has passed, and it is still unpaid or
-- rejected. Then it ends the booking as expired, reverses its charge (money
-- set against it becomes credit) and records booking_expired. A hold no
-- longer needed (paid, a receipt sent, or the game no longer open) is
-- cleared; a hold that has not ended yet (it was restarted) is left alone.
create function app.expire_hold(p_actor app.actor, p_booking_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_game    public.games;
  v_state   text;
  v_slot    integer;
  v_end     record;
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

  perform app.record_activity(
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
end;
$$;

-- The minute tick's pure data jobs.
create or replace function app.run_database_job(p_job public.jobs)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  case p_job.kind
    when 'expire_hold' then
      perform app.expire_hold(app.system_actor(), p_job.record_id);
    else
      raise exception using errcode = 'P0001', message = 'unknown_job_kind';
  end case;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Reads
-- ---------------------------------------------------------------------------
-- The caller's holds, overdue charges and whether they are blocked, for the
-- pitch, the pay screen and the owe banner (AC-32, AC-37, AC-38). A hold
-- shows only while its booking is unpaid or rejected. seconds_left comes
-- from the database clock, never the phone's. Null for a non member.
create function app.my_pay_status(p_actor app.actor)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_member public.club_members := app.actor_member(p_actor, v_club);
  v_payer  uuid;
begin
  if v_member.id is null or v_member.status <> 'active' then
    return null;
  end if;
  v_payer := app.payer_for(p_actor.person_id);

  return jsonb_build_object(
    'holds', coalesce((
      select jsonb_agg(jsonb_build_object(
               'booking_id', b.id,
               'game_id', b.game_id,
               'hold_until', b.hold_until,
               'seconds_left',
               greatest(0, ceil(extract(epoch from b.hold_until - now())))::integer
             ) order by b.hold_until, b.id)
        from public.bookings b
        cross join lateral app.booking_pay_state(b.id) s
       where b.club_id = v_club
         and b.status = 'active'
         and b.hold_until is not null
         and b.person_id in (select app.family_of(p_actor.person_id))
         and s.state in ('unpaid', 'rejected')
    ), '[]'::jsonb),
    'overdue', coalesce((
      select jsonb_agg(jsonb_build_object(
               'charge_id', o.charge_id,
               'booking_id', o.booking_id,
               'game_id', o.game_id,
               'game_date', o.game_date,
               'days_overdue', o.days_overdue,
               'open_sen', o.open_sen
             ) order by o.game_date, o.charge_id)
        from app.overdue_charges(v_club, v_payer) o
    ), '[]'::jsonb),
    'blocked', app.is_pay_blocked(v_club, v_payer),
    'owed_sen', (select b.owed_sen from app.balance(v_club, v_payer) b)
  );
end;
$$;

-- The club's active members whose payer is blocked, with what the payer
-- owes and the day the oldest charge became overdue, for the admin add
-- dialog warning (AC-39). The server calls it for bookings holders only.
create function app.blocked_payers(p_club_id uuid)
returns table (person_id uuid, owed_sen bigint, overdue_since date)
language sql
stable
security definer
set search_path = ''
as $$
  select m.person_id,
         (select bal.owed_sen from app.balance(p_club_id, app.payer_for(m.person_id)) bal),
         (select min(o.game_date) + c.pay_due_days + 1
            from app.overdue_charges(p_club_id, app.payer_for(m.person_id)) o)
    from public.club_members m
    join public.clubs c on c.id = m.club_id
   where m.club_id = p_club_id
     and m.status = 'active'
     and app.is_pay_blocked(p_club_id, app.payer_for(m.person_id));
$$;

-- ---------------------------------------------------------------------------
-- 8. The exception (AC-40)
-- ---------------------------------------------------------------------------
-- Turns a member's block exception on, with a note of 1 to 200 characters,
-- or off. The owner or a helper with payments over that person; never on
-- oneself. The note is kept on the member row and as the activity reason.
create function app.set_block_exempt(
  p_actor      app.actor,
  p_request_id uuid,
  p_person_id  uuid,
  p_on         boolean,
  p_note       text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_person   uuid;
  v_member   public.club_members;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'set_block_exempt');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null or p_person_id is null
     or not exists (select 1 from public.people where id = p_person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  v_person := app.resolve_person(p_person_id);
  perform app.require_power(p_actor, v_club, 'payments', v_person);
  if p_on is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_member
    from public.club_members m
   where m.club_id = v_club and m.person_id = v_person
     for update;
  if v_member.id is null or v_member.status not in ('active', 'blocked') then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  if p_on and (v_note is null or char_length(v_note) > 200) then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;

  update public.club_members
     set block_exempt = p_on,
         block_exempt_note = case when p_on then v_note end
   where id = v_member.id;

  v_activity := app.record_activity(
    p_actor, v_club, 'block_exempt_changed', p_request_id, null, null, v_member.id, null, null,
    jsonb_build_object('on', v_member.block_exempt),
    jsonb_build_object('person_id', v_person, 'on', p_on),
    case when p_on then v_note end,
    array[v_person]
  );

  perform app.signal_payments(v_club);

  return app.save_request(
    p_request_id, p_actor, 'set_block_exempt',
    jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. api wrappers (the caller is app.current_actor(), which checks the
-- session first)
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
  name               text default null,
  payment_timing     text default 'later',
  hold_minutes       integer default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.create_game(
    app.current_actor(), request_id, field_id, local_date, local_start, duration_minutes,
    players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter,
    name, repeat_weekly, keepers_open_hours, payment_timing, hold_minutes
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
  name               text default null,
  payment_timing     text default 'later',
  hold_minutes       integer default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.update_game(
    app.current_actor(), request_id, game_id, expected_version, field_id, local_date,
    local_start, duration_minutes, players_per_side, formation, player_limit, price_sen,
    field_cost_sen, positions_matter, name, apply_to, repeat_weekly, keepers_open_hours,
    payment_timing, hold_minutes
  );
$$;

create function api.save_payment_settings(
  request_id           uuid,
  payee_names          text[],
  bank_name            text default null,
  bank_account_no      text default null,
  bank_account_holder  text default null,
  qr_pending_upload_id uuid default null,
  remove_qr            boolean default false,
  pay_due_days         integer default null,
  pay_block_days       integer default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.save_payment_settings(
    app.current_actor(), request_id, payee_names, bank_name, bank_account_no,
    bank_account_holder, qr_pending_upload_id, remove_qr, pay_due_days, pay_block_days
  );
$$;

create function api.set_block_exempt(request_id uuid, person_id uuid, "on" boolean, note text default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.set_block_exempt(app.current_actor(), request_id, person_id, "on", note);
$$;

create function api.my_pay_status()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.my_pay_status(app.current_actor());
$$;

create function api.system_blocked_payers(club_id uuid)
returns table (person_id uuid, owed_sen bigint, overdue_since date)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.blocked_payers(club_id);
$$;

-- ---------------------------------------------------------------------------
-- 10. Grants: the app functions the wrappers call, and the wrappers
-- ---------------------------------------------------------------------------
grant execute on function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean,
  text, boolean, integer, text, integer
) to authenticated;
grant execute on function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer,
  integer, boolean, text, text, boolean, integer, text, integer
) to authenticated;
grant execute on function app.save_payment_settings(
  app.actor, uuid, text[], text, text, text, uuid, boolean, integer, integer
) to authenticated;
grant execute on function app.set_block_exempt(app.actor, uuid, uuid, boolean, text) to authenticated;
grant execute on function app.my_pay_status(app.actor) to authenticated;

grant execute on function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer,
  integer, text, text, integer
) to authenticated;
grant execute on function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text, text, integer
) to authenticated;
grant execute on function api.save_payment_settings(
  uuid, text[], text, text, text, uuid, boolean, integer, integer
) to authenticated;
grant execute on function api.set_block_exempt(uuid, uuid, boolean, text) to authenticated;
grant execute on function api.my_pay_status() to authenticated;

grant execute on function app.blocked_payers(uuid) to service_role;
grant execute on function api.system_blocked_payers(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 11. The board shows when a running hold ends (AC-32), from its latest
-- definition in 20261227140000_cash_handovers.sql.
-- ---------------------------------------------------------------------------
create or replace function app.game_pay_board(p_actor app.actor, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_member public.club_members;
  v_game   public.games;
  v_ids    uuid[];
begin
  select * into v_game from public.games g where g.id = p_game_id and g.club_id = v_club;
  if v_game.id is null then
    raise exception using errcode = 'P0001', message = 'game_not_found';
  end if;
  v_member := app.actor_member(p_actor, v_club);
  if v_member.id is null or v_member.status <> 'active' or not (
    v_member.role = 'owner'
    or (v_member.role = 'helper' and exists (
          select 1 from public.helper_powers h
           where h.member_id = v_member.id and h.power in ('payments', 'cash')
             and h.revoked_at is null
       ))
  ) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  v_ids := array(
    select b.id from public.bookings b where b.game_id = v_game.id and b.status = 'active'
  );

  return (
    with s as (
      select * from app.booking_pay_states(v_ids)
    ),
    rows as (
      select b.id as booking_id, b.person_id, sp.slot_no, s.state, s.owed_sen,
             case when s.state in ('unpaid', 'rejected') then b.hold_until end as hold_until,
             s.paid_by_person_id, s.waiting_proof_id, s.reject_reason,
             lp.method,
             lp.received_by_person_id,
             coalesce(
               (select c.payer_person_id
                  from public.charges c
                 where c.booking_id = b.id
                   and c.reverses_charge_id is null
                   and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)
                 order by c.created_at desc, c.id desc
                 limit 1),
               app.payer_for(b.person_id)
             ) as payer_person_id,
             (select coalesce(sum(a.amount_sen), 0)
                from public.charges c
                join public.allocations a on a.charge_id = c.id
               where c.booking_id = b.id
                 and c.reverses_charge_id is null
                 and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)) as collected_sen
        from s
        join public.bookings b on b.id = s.booking_id
        join public.spots sp on sp.id = b.spot_id
        left join lateral (
          select p.method, p.received_by_person_id
            from public.charges c
            join public.allocations a on a.charge_id = c.id
            join public.payments p on p.id = a.payment_id
           where c.booking_id = b.id
             and a.reverses_allocation_id is null
             and not exists (
               select 1 from public.allocations r where r.reverses_allocation_id = a.id
             )
           order by a.created_at desc, a.id desc
           limit 1
        ) lp on true
    )
    select jsonb_build_object(
      'rows', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                 'booking_id', r.booking_id,
                 'person_id', r.person_id,
                 'display_name', app.activity_name(v_club, r.person_id),
                 'slot_no', r.slot_no,
                 'hold_until', r.hold_until,
                 'state', r.state,
                 'reject_reason', r.reject_reason,
                 'member_id', (select m.id from public.club_members m
                                where m.club_id = v_club and m.person_id = r.person_id),
                 'owed_sen', r.owed_sen,
                 'paid_by_name', case when r.paid_by_person_id is not null
                                      then app.activity_name(v_club, r.paid_by_person_id) end,
                 'method', r.method,
                 'payer_person_id', app.resolve_person(r.payer_person_id),
                 'cash_with_name', case when r.method = 'cash' and r.state in ('paid', 'paid_credit')
                                        then app.activity_name(v_club, r.received_by_person_id) end,
                 'can_record_cash', app.has_power(p_actor, v_club, 'cash', r.payer_person_id),
                 'waiting_proof_id', case when app.has_power(p_actor, v_club, 'payments', r.person_id)
                                          then r.waiting_proof_id end,
                 'can_add_receipt', app.has_power(p_actor, v_club, 'payments', r.person_id)
               )) order by r.slot_no)
          from rows r
      ), '[]'::jsonb),
      'paid', (select count(*) from rows where state in ('paid', 'paid_credit')),
      'proof_sent', (select count(*) from rows where state = 'proof_sent'),
      'unpaid', (select count(*) from rows where state = 'unpaid'),
      'rejected', (select count(*) from rows where state = 'rejected'),
      'collected_sen', (select coalesce(sum(collected_sen), 0) from rows),
      'owed_sen', (select coalesce(sum(owed_sen), 0) from rows)
    )
  );
end;
$$;

