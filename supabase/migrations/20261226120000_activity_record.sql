-- Activity record and undo (spec 0007), build step 1: the thread. An admin
-- removes a player, the change is recorded, the owner game page reads it,
-- and Undo puts the player back on a new booking.
--
-- The record is add only: every recorded write adds one activity row (and
-- one activity_people row per person the change is about) in its own
-- transaction, and nothing in it is ever updated or deleted. An undo is a
-- new row too. Later build steps make every other write record itself.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table public.activity (
  id                 uuid primary key default gen_random_uuid(),
  club_id            uuid not null references public.clubs (id) on delete restrict,
  action             text not null,
  area               text not null,
  actor_kind         text not null,
  actor_person_id    uuid references public.people (id) on delete restrict,
  request_id         uuid,
  game_id            uuid references public.games (id) on delete restrict,
  -- For a swap, the dragged booking (the other one is in "after").
  booking_id         uuid references public.bookings (id) on delete restrict,
  member_id          uuid references public.club_members (id) on delete restrict,
  charge_id          uuid references public.charges (id) on delete restrict,
  payment_id         uuid references public.payments (id) on delete restrict,
  -- Ids, slot numbers, roles, powers, amounts, statuses and at most the last
  -- 4 digits of a phone. Never a name, a full phone or a file path (AC-15).
  before             jsonb not null default '{}'::jsonb,
  after              jsonb not null default '{}'::jsonb,
  reason             text,
  undoes_activity_id uuid references public.activity (id) on delete restrict,
  imported           boolean not null default false,
  -- The moment of recording (clock_timestamp), so a write that waited on a
  -- lock still sorts by when it happened. Imported rows carry their own time.
  created_at         timestamptz not null default clock_timestamp(),
  constraint activity_action_check check (action in (
    'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
    'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
    'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
    'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved',
    'people_merged', 'merge_undone', 'member_joined', 'undo'
  )),
  constraint activity_area_check
    check (area in ('bookings', 'games', 'payments', 'cash', 'players', 'owner')),
  constraint activity_actor_kind_check check (actor_kind in ('person', 'system', 'unknown')),
  constraint activity_actor_check check ((actor_kind = 'person') = (actor_person_id is not null)),
  constraint activity_unknown_actor_check check (actor_kind <> 'unknown' or imported),
  constraint activity_reason_check
    check (reason is null or char_length(reason) between 1 and 200),
  constraint activity_undo_check check ((action = 'undo') = (undoes_activity_id is not null)),
  constraint activity_imported_check check (not imported or undoes_activity_id is null),
  constraint activity_shape_check
    check (jsonb_typeof(before) = 'object' and jsonb_typeof(after) = 'object')
);
alter table public.activity enable row level security;
revoke all on public.activity from anon, authenticated;

create index activity_club_feed_idx on public.activity (club_id, created_at desc, id desc);
create index activity_game_idx on public.activity (game_id, created_at desc, id desc);
create index activity_club_area_idx on public.activity (club_id, area, created_at desc, id desc);
create index activity_actor_person_idx on public.activity (actor_person_id);
create index activity_booking_idx on public.activity (booking_id);
create index activity_member_idx on public.activity (member_id);
create index activity_charge_idx on public.activity (charge_id);
create index activity_payment_idx on public.activity (payment_id);
-- One row per request.
create unique index activity_request_key on public.activity (request_id)
  where request_id is not null;
-- A row is undone at most once (the backstop for the advisory lock).
create unique index activity_undoes_key on public.activity (undoes_activity_id)
  where undoes_activity_id is not null;

create table public.activity_people (
  activity_id uuid not null references public.activity (id) on delete restrict,
  person_id   uuid not null references public.people (id) on delete restrict,
  primary key (activity_id, person_id)
);
alter table public.activity_people enable row level security;
revoke all on public.activity_people from anon, authenticated;

create index activity_people_person_idx on public.activity_people (person_id, activity_id);

-- Merges never repoint these two tables (AC-14): the rows keep the person
-- as they were, and the per player read collects the whole merge family.

-- ---------------------------------------------------------------------------
-- 2. Add only, for every role, also inside a security definer function (AC-2)
-- ---------------------------------------------------------------------------
create function app.reject_activity_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = 'activity_is_final';
end;
$$;

create trigger activity_no_change
  before update or delete on public.activity
  for each row execute function app.reject_activity_change();
create trigger activity_no_truncate
  before truncate on public.activity
  for each statement execute function app.reject_activity_change();

create trigger activity_people_no_change
  before update or delete on public.activity_people
  for each row execute function app.reject_activity_change();
create trigger activity_people_no_truncate
  before truncate on public.activity_people
  for each statement execute function app.reject_activity_change();

-- ---------------------------------------------------------------------------
-- 3. Recording
-- ---------------------------------------------------------------------------
-- Adds one activity row and its people, and returns its id. Called once by
-- each top level write, after its own writes and before app.save_request,
-- never by an inner helper. Checks the action and the keys its shape needs
-- (invalid_input), and sets the area from the action: payment rows from the
-- payment's method, an undo row from the row it undoes.
create function app.record_activity(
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

-- ---------------------------------------------------------------------------
-- 4. Who may undo what
-- ---------------------------------------------------------------------------
-- The boolean twin of app.require_power: the same rules, never raises.
create function app.has_power(
  p_actor             app.actor,
  p_club_id           uuid,
  p_power             text,
  p_subject_person_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_power(p_actor, p_club_id, p_power, p_subject_person_id);
  return true;
exception when sqlstate 'P0001' then
  return false;
end;
$$;

-- True for an active owner of the club. Never raises.
create function app.is_active_owner(p_actor app.actor, p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select m.role = 'owner' and m.status = 'active'
      from public.club_members m
     where p_actor.kind = 'person'
       and m.club_id = p_club_id
       and m.person_id = p_actor.person_id
  ), false);
$$;

-- The power undoing a row needs, in one place: a booking row needs bookings
-- on the booking's person, a charge payments on the charge's person, a
-- payment payments (cash for a cash payment) on the payer, and a role or
-- power change the owner ('owner'). Null for a row no power can undo.
create function app.activity_power(
  p_row                 public.activity,
  out needed_power      text,
  out subject_person_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  case
    when p_row.action in ('booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended') then
      needed_power := 'bookings';
      select b.person_id into subject_person_id from public.bookings b where b.id = p_row.booking_id;
    when p_row.action = 'charge_added' then
      needed_power := 'payments';
      select c.person_id into subject_person_id from public.charges c where c.id = p_row.charge_id;
    when p_row.action = 'payment_recorded' then
      select case when p.method = 'cash' then 'cash' else 'payments' end, p.payer_person_id
        into needed_power, subject_person_id
        from public.payments p
       where p.id = p_row.payment_id;
    when p_row.action in ('role_changed', 'powers_changed') then
      needed_power := 'owner';
    else
      needed_power := null;
  end case;
end;
$$;

-- The undo test of AC-6, for the read's can_undo: an undoable action, done
-- by a person, not imported, not undone yet, the actor holds the power it
-- needs, and for a booking row the game is open and not over. Conflicts
-- with what changed since are checked only on the tap.
create function app.activity_undoable(p_row public.activity, p_actor app.actor)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_power record;
  v_game  public.games;
begin
  if p_row.action not in (
       'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
       'charge_added', 'payment_recorded', 'role_changed', 'powers_changed'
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
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The booking core steps return what they wrote
-- ---------------------------------------------------------------------------
-- Both change their return type, so each is dropped and made again. Their
-- callers that use the return (book_spot, admin_add_booking) are made again
-- below from their latest definition; leave_game calls end_booking with
-- perform, which takes any return.
drop function app.place_booking(app.actor, public.games, public.spots, uuid);
drop function app.end_booking(app.actor, public.bookings, text, text, timestamptz);

-- Writes one active booking and, when the amount is above zero, its charge
-- (spec 0006 AC-2). The amount: null means the spot's own price, else the
-- game's, read under the game lock; 0 means no charge, so no charge is
-- written and the payer check is skipped; any other value is charged as
-- given (the undo of a booking end, spec 0007 AC-7). The payer is checked
-- first, so a booking is never written without the charge it calls for.
-- Returns the booking, and the charge and its amount (empty when none).
create function app.place_booking(
  p_actor          app.actor,
  p_game           public.games,
  p_spot           public.spots,
  p_person_id      uuid,
  p_amount_sen     integer default null,
  out booking_id   uuid,
  out charge_id    uuid,
  out amount_sen   integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_price      integer := coalesce(p_amount_sen, p_spot.price_sen, p_game.price_sen);
  v_constraint text;
begin
  if v_price < 0 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if v_price > 0 and not exists (
    select 1 from public.club_members m
     where m.club_id = p_game.club_id and m.person_id = app.payer_for(p_person_id)
  ) then
    raise exception using errcode = 'P0001', message = 'payer_not_a_member';
  end if;

  begin
    insert into public.bookings (club_id, game_id, spot_id, person_id, booked_by_person_id)
    values (p_game.club_id, p_game.id, p_spot.id, p_person_id, p_actor.person_id)
    returning id into booking_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'bookings_active_spot_key' then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end if;
    raise exception using errcode = 'P0001', message = 'already_booked';
  end;

  if v_price > 0 then
    charge_id := app.add_charge(
      p_actor, p_game.club_id, p_person_id, 'social', 'booking', v_price, booking_id
    );
    amount_sen := v_price;
  end if;
end;
$$;

-- Ends an active booking (left or removed) and reverses its booking charge
-- when it has one that is not reversed yet. Money already set against the
-- charge becomes credit (spec 0002). Nothing to reverse is not an error.
-- Returns the charge it reversed and that charge's amount (empty when none).
create function app.end_booking(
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
     set status = p_status, ended_at = p_now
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

-- ---------------------------------------------------------------------------
-- 6. The callers of place_booking, from their latest definition (spec 0006).
-- Only the place_booking call changes. Build step 2 makes them record.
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

  v_id := (app.place_booking(p_actor, v_game, v_spot, p_actor.person_id)).booking_id;
  perform app.signal_game(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'book_spot',
    jsonb_build_object('booking_id', v_id, 'slot_no', v_spot.slot_no)
  );
end;
$$;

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

  v_id := (app.place_booking(p_actor, v_game, v_spot, v_person)).booking_id;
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
-- 7. Remove, now recorded (AC-1)
-- ---------------------------------------------------------------------------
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

  return app.save_request(
    p_request_id, p_actor, 'admin_remove_booking',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Undo (AC-6, AC-7, AC-10, AC-11)
-- ---------------------------------------------------------------------------
-- Runs the exact opposite of one recorded change, only when the subject
-- still looks as the change left it, through the same steps and locks as
-- the forward write, and records an undo row. Refusals in the fixed order
-- of AC-10. This step holds the booking_ended branch; later build steps add
-- the others. The result names the new undo row (undo_activity_id) and the
-- row it undid (activity_id).
create function app.undo_activity(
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
  v_person  uuid;
  v_member  public.club_members;
  v_spot    public.spots;
  v_amount  integer;
  v_placed  record;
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

  case v_row.action
    when 'booking_ended' then
      -- The subject locks, then the admin write window.
      v_game := app.lock_game(v_row.game_id);
      v_now := clock_timestamp();
      perform app.require_admin_write(v_game, v_now);

      -- The conflict checks, in the order of AC-7. Every person check
      -- follows merges first.
      select * into v_booking from public.bookings b where b.id = v_row.booking_id;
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
      perform app.signal_game(v_game.id);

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

-- ---------------------------------------------------------------------------
-- 9. The read (AC-3 to AC-5)
-- ---------------------------------------------------------------------------
-- The name a person shows with in the record: their display name in the
-- club, following a merge to the kept person, else their full name. Read
-- at display time, so a rename shows everywhere.
create function app.activity_name(p_club_id uuid, p_person_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select m.display_name
       from public.club_members m
      where m.club_id = p_club_id and m.person_id = coalesce(p.merged_into_id, p.id)),
    (select k.full_name from public.people k where k.id = coalesce(p.merged_into_id, p.id))
  )
    from public.people p
   where p.id = p_person_id;
$$;

-- The people of one row: id, name and the last 4 phone digits only.
create function app.activity_people_json(p_activity_id uuid, p_club_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'person_id', ap.person_id,
           'display_name', app.activity_name(p_club_id, ap.person_id),
           'last4', right(k.phone, 4)
         ) order by ap.person_id), '[]'::jsonb)
    from public.activity_people ap
    join public.people p on p.id = ap.person_id
    join public.people k on k.id = coalesce(p.merged_into_id, p.id)
   where ap.activity_id = p_activity_id;
$$;

-- The areas a viewer reads, from their member row and live powers: the
-- owner all of them, an active helper the areas of their powers (no area
-- maps to team yet), anyone else none.
create function app.activity_areas(p_viewer_person_id uuid, p_club_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
  v_areas  text[];
begin
  select * into v_member
    from public.club_members m
   where m.club_id = p_club_id and m.person_id = p_viewer_person_id;
  if v_member.id is null or v_member.status <> 'active' then
    return '{}';
  end if;
  if v_member.role = 'owner' then
    return array['bookings', 'games', 'payments', 'cash', 'players', 'owner'];
  end if;
  if v_member.role <> 'helper' then
    return '{}';
  end if;
  select coalesce(array_agg(h.power), '{}') into v_areas
    from public.helper_powers h
   where h.member_id = v_member.id
     and h.revoked_at is null
     and h.power in ('bookings', 'games', 'payments', 'cash', 'players');
  return v_areas;
end;
$$;

-- The record, newest first, for one viewer: only the areas they read, then
-- the filters (one game, one person's merge family, one area, who did it),
-- keyset paged on (created_at, id). Returns up to max_rows + 1 rows; the
-- extra row only tells the caller another page follows.
create function app.list_activity(
  p_viewer_person_id uuid,
  p_club_id          uuid,
  p_game_id          uuid,
  p_family_person_id uuid,
  p_area             text,
  p_actor_filter     text,
  p_after_created_at timestamptz,
  p_after_id         uuid,
  p_max_rows         integer
)
returns table (
  id                 uuid,
  created_at         timestamptz,
  action             text,
  area               text,
  actor_kind         text,
  actor_person_id    uuid,
  actor_name         text,
  game_id            uuid,
  game_starts_at     timestamptz,
  game_field_name    text,
  people             jsonb,
  before             jsonb,
  after              jsonb,
  reason             text,
  undoes_activity_id uuid,
  original           jsonb,
  undone             jsonb,
  imported           boolean,
  can_undo           boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_areas        text[] := app.activity_areas(p_viewer_person_id, p_club_id);
  v_viewer       app.actor := row('person', p_viewer_person_id)::app.actor;
  v_limit        integer := least(greatest(coalesce(p_max_rows, 30), 1), 100);
  v_family       uuid[];
  v_actor_family uuid[];
begin
  if p_viewer_person_id is null or cardinality(v_areas) = 0 then
    return;
  end if;
  if p_family_person_id is not null then
    v_family := array(select app.family_of(app.resolve_person(p_family_person_id)));
  end if;
  if p_actor_filter is not null and p_actor_filter not in ('system', 'unknown') then
    if p_actor_filter !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    -- Actors are never repointed by a merge: match the whole family.
    v_actor_family := array(select app.family_of(app.resolve_person(p_actor_filter::uuid)));
  end if;

  return query
  with page as (
    select a.id, a.created_at
      from public.activity a
     where a.club_id = p_club_id
       and a.area = any (v_areas)
       and (p_game_id is null or a.game_id = p_game_id)
       and (p_area is null or a.area = p_area)
       and (
         v_family is null
         or exists (
           select 1 from public.activity_people ap
            where ap.activity_id = a.id and ap.person_id = any (v_family)
         )
       )
       and (
         p_actor_filter is null
         or (p_actor_filter = 'system' and a.actor_kind = 'system')
         or (p_actor_filter = 'unknown' and a.actor_kind = 'unknown')
         or (v_actor_family is not null and a.actor_person_id = any (v_actor_family))
       )
       and (
         p_after_created_at is null
         or p_after_id is null
         or (a.created_at, a.id) < (p_after_created_at, p_after_id)
       )
     order by a.created_at desc, a.id desc
     limit v_limit + 1
  )
  select a.id,
         a.created_at,
         a.action,
         a.area,
         a.actor_kind,
         a.actor_person_id,
         case when a.actor_kind = 'person' then app.activity_name(a.club_id, a.actor_person_id) end,
         a.game_id,
         g.starts_at,
         f.name,
         app.activity_people_json(a.id, a.club_id),
         a.before,
         a.after,
         a.reason,
         a.undoes_activity_id,
         case when o.id is null then null else jsonb_build_object(
           'action', o.action,
           'before', o.before,
           'after', o.after,
           'people', app.activity_people_json(o.id, o.club_id)
         ) end,
         case when u.id is null then null else jsonb_build_object(
           'id', u.id,
           'actor_name', app.activity_name(u.club_id, u.actor_person_id),
           'created_at', u.created_at
         ) end,
         a.imported,
         app.activity_undoable(a, v_viewer)
    from page
    join public.activity a on a.id = page.id
    left join public.games g on g.id = a.game_id
    left join public.fields f on f.id = g.field_id
    left join public.activity o on o.id = a.undoes_activity_id
    left join public.activity u on u.undoes_activity_id = a.id
   order by a.created_at desc, a.id desc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Wrappers and grants
-- ---------------------------------------------------------------------------
-- app.current_actor() raises not_signed_in when app.session_alive() is false.
create function api.undo_activity(request_id uuid, activity_id uuid, reason text default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.undo_activity(app.current_actor(), request_id, activity_id, reason);
$$;

-- Server only (secret key): viewer_person_id comes from getCaller().
create function api.system_list_activity(
  viewer_person_id uuid,
  club_id          uuid,
  game_id          uuid default null,
  family_person_id uuid default null,
  area             text default null,
  actor_filter     text default null,
  after_created_at timestamptz default null,
  after_id         uuid default null,
  max_rows         integer default 30
)
returns table (
  id                 uuid,
  created_at         timestamptz,
  action             text,
  area               text,
  actor_kind         text,
  actor_person_id    uuid,
  actor_name         text,
  game_id            uuid,
  game_starts_at     timestamptz,
  game_field_name    text,
  people             jsonb,
  before             jsonb,
  after              jsonb,
  reason             text,
  undoes_activity_id uuid,
  original           jsonb,
  undone             jsonb,
  imported           boolean,
  can_undo           boolean
)
language sql
security invoker
set search_path = ''
as $$
  select * from app.list_activity(
    viewer_person_id, club_id, game_id, family_person_id, area, actor_filter,
    after_created_at, after_id, max_rows
  );
$$;

grant execute on function app.undo_activity(app.actor, uuid, uuid, text) to authenticated;
grant execute on function api.undo_activity(uuid, uuid, text) to authenticated;

grant execute on function app.list_activity(
  uuid, uuid, uuid, uuid, text, text, timestamptz, uuid, integer
) to service_role;
grant execute on function api.system_list_activity(
  uuid, uuid, uuid, uuid, text, text, timestamptz, uuid, integer
) to service_role;
