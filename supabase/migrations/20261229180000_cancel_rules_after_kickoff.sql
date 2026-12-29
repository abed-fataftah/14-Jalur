-- Cancel rules, no shows and credits (spec 0011), build step 5: after
-- kickoff. During the 7 days after kickoff the owner or a helper with
-- bookings can mark a no show (who owes the full charge unless let off),
-- anyone owing for a late drop or a no show can be let off with a reason,
-- and a game stopped partway charges one lower price, saved again as often
-- as needed. The player record counts no shows, late drops, late payments
-- and games played, for the player and the admins who may see it.
--
-- Functions changed here start from their latest definition:
--   app.record_activity, app.admin_add_booking,
--   app.admin_remove_booking, app.game_pay_board
--                                            20261229160000_cancel_rules_late_rules.sql
--   app.merge_people                         20261229140000_waitlist_merge.sql

-- ---------------------------------------------------------------------------
-- 1. Columns (data model sketch)
-- ---------------------------------------------------------------------------
alter table public.games
  add column stopped_at        timestamptz,
  add column stopped_price_sen integer,
  add constraint games_stopped_check check (
    (stopped_at is null) = (stopped_price_sen is null)
    and (stopped_price_sen is null or stopped_price_sen >= 0)
  );

alter table public.bookings
  add column let_off_sen          integer,
  add column no_show_at           timestamptz,
  add column no_show_by_person_id uuid references public.people (id) on delete restrict,
  add column owed_before_stop_sen integer,
  add constraint bookings_let_off_sen_check check (let_off_sen is null or let_off_sen > 0),
  add constraint bookings_no_show_check check (
    (no_show_at is null) = (no_show_by_person_id is null)
    and (no_show_at is null or status = 'active')
  ),
  add constraint bookings_owed_before_stop_check
    check (owed_before_stop_sen is null or owed_before_stop_sen > 0);

create index bookings_no_show_by_idx
  on public.bookings (no_show_by_person_id)
  where no_show_by_person_id is not null;

-- The record reads no shows as well as late drops.
drop index public.bookings_record_idx;
create index bookings_record_idx
  on public.bookings (person_id)
  where no_show_at is not null or late_drop_at is not null;

-- ---------------------------------------------------------------------------
-- 2. The new activity actions (spec 0007)
-- ---------------------------------------------------------------------------
alter table public.activity drop constraint activity_action_check;
alter table public.activity add constraint activity_action_check check (action in (
  'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
  'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
  'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
  'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved', 'people_merged',
  'merge_undone', 'member_joined', 'undo', 'proof_sent', 'proof_withdrawn',
  'proof_approved', 'proof_rejected', 'payment_settings_changed', 'cash_recorded',
  'cash_handed_over', 'booking_expired', 'block_exempt_changed', 'statement_imported',
  'notice_retried', 'unpaid_reminded', 'notice_settings_changed', 'waitlist_joined',
  'waitlist_left', 'waitlist_moved', 'waitlist_removed', 'waitlist_settings_changed',
  'late_drop_refilled', 'cancel_settings_changed', 'no_show_marked', 'no_show_cleared',
  'charge_let_off', 'game_stopped'
));

-- ---------------------------------------------------------------------------
-- 3. The 7 days (AC-10, AC-16)
-- ---------------------------------------------------------------------------
-- Marks and stops work on an open game from kickoff until kickoff plus
-- 7 days.
create function app.require_mark_window(p_game public.games, p_now timestamptz)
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
  if p_now < p_game.starts_at then
    raise exception using errcode = 'P0001', message = 'game_not_started';
  end if;
  if p_now >= p_game.starts_at + interval '7 days' then
    raise exception using errcode = 'P0001', message = 'mark_window_closed';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. No shows (AC-10, AC-11)
-- ---------------------------------------------------------------------------
-- The owner or a helper with bookings marks an active booking as a no show,
-- never their own. It owes the full charge made at booking. With "Still
-- owes" off the mark also lets them off, which needs payments over them.
-- Marking a booking already marked changes nothing.
create function app.mark_no_show(
  p_actor      app.actor,
  p_request_id uuid,
  p_booking_id uuid,
  p_still_owes boolean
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
  v_live     public.charges;
  v_let_off  integer;
  v_owes     integer := 0;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'mark_no_show');
  if v_result is not null then
    return v_result;
  end if;
  if p_still_owes is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  v_seen := app.find_admin_booking(p_booking_id);
  v_game := app.lock_game(v_seen.game_id);
  v_now := clock_timestamp();
  select * into v_booking from public.bookings where id = p_booking_id for update;

  perform app.require_power(p_actor, v_game.club_id, 'bookings', v_booking.person_id);
  if app.resolve_person(v_booking.person_id) = p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'own_mark_not_allowed';
  end if;
  perform app.require_mark_window(v_game, v_now);
  if v_booking.status <> 'active' or v_booking.game_id <> v_game.id then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;
  if v_booking.no_show_at is not null then
    return app.save_request(
      p_request_id, p_actor, 'mark_no_show',
      jsonb_build_object('booking_id', v_booking.id, 'activity_id', null)
    );
  end if;

  select * into v_live from public.charges c where c.id = app.live_charge_id(v_booking.id);
  if not p_still_owes and v_live.id is not null then
    perform app.require_power(p_actor, v_game.club_id, 'payments', v_booking.person_id);
    -- What they would owe without the let off, before any stop price.
    v_let_off := coalesce(v_booking.owed_before_stop_sen, v_live.amount_sen);
    update public.bookings
       set let_off_sen = v_let_off, owed_before_stop_sen = null
     where id = v_booking.id;
    perform app.set_booking_charge(p_actor, v_booking.id, 0, 'no_show_let_off');
  else
    v_owes := coalesce(v_live.amount_sen, 0);
  end if;

  update public.bookings
     set no_show_at = v_now, no_show_by_person_id = p_actor.person_id
   where id = v_booking.id;
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'no_show_marked', p_request_id, v_game.id, v_booking.id,
    null, v_live.id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object('owes_sen', v_owes, 'let_off_sen', v_let_off)),
    null, array[v_booking.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'mark_no_show',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

create function api.mark_no_show(request_id uuid, booking_id uuid, still_owes boolean)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.mark_no_show(app.current_actor(), request_id, booking_id, still_owes);
$$;

-- Takes the mark off. A charge the mark let off comes back (never one let
-- off separately), at the stop price at most, and that needs payments over
-- them. Clearing a booking with no mark changes nothing.
create function app.clear_no_show(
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
  v_mark     jsonb;
  v_restore  integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'clear_no_show');
  if v_result is not null then
    return v_result;
  end if;

  v_seen := app.find_admin_booking(p_booking_id);
  v_game := app.lock_game(v_seen.game_id);
  v_now := clock_timestamp();
  select * into v_booking from public.bookings where id = p_booking_id for update;

  perform app.require_power(p_actor, v_game.club_id, 'bookings', v_booking.person_id);
  if app.resolve_person(v_booking.person_id) = p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'own_mark_not_allowed';
  end if;
  perform app.require_mark_window(v_game, v_now);
  if v_booking.status <> 'active' or v_booking.game_id <> v_game.id then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;
  if v_booking.no_show_at is null then
    return app.save_request(
      p_request_id, p_actor, 'clear_no_show',
      jsonb_build_object('booking_id', v_booking.id, 'activity_id', null)
    );
  end if;

  -- The mark being taken off: did it let them off?
  select a.after into v_mark
    from public.activity a
   where a.booking_id = v_booking.id and a.action = 'no_show_marked'
   order by a.created_at desc, a.id desc
   limit 1;

  if v_mark ? 'let_off_sen' and v_booking.let_off_sen is not null then
    perform app.require_power(p_actor, v_game.club_id, 'payments', v_booking.person_id);
    v_restore := v_booking.let_off_sen;
    if v_game.stopped_at is not null then
      v_restore := least(v_restore, v_game.stopped_price_sen);
    end if;
    -- On a stopped game what they owed before the stop is kept for the
    -- next price.
    update public.bookings
       set let_off_sen = null,
           owed_before_stop_sen = case when v_game.stopped_at is not null
                                       then v_booking.let_off_sen end
     where id = v_booking.id;
    if v_restore > 0 then
      perform app.set_booking_charge(p_actor, v_booking.id, v_restore, 'no_show_cleared');
    end if;
  end if;

  update public.bookings
     set no_show_at = null, no_show_by_person_id = null
   where id = v_booking.id;
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'no_show_cleared', p_request_id, v_game.id, v_booking.id,
    null, app.live_charge_id(v_booking.id), null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object('restored_sen', v_restore)),
    null, array[v_booking.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'clear_no_show',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

create function api.clear_no_show(request_id uuid, booking_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.clear_no_show(app.current_actor(), request_id, booking_id);
$$;

-- ---------------------------------------------------------------------------
-- 5. Let off (AC-12)
-- ---------------------------------------------------------------------------
-- A late dropper or a no show who still has a charge is let off by the
-- owner or a helper with payments over them, never themself, with a
-- reason. The charge is reversed, paid money becomes its payer's credit,
-- and what they would have owed is kept in let_off_sen, so no later price,
-- stop or undo charges them again. Works while the game is open.
create function app.let_off(
  p_actor      app.actor,
  p_request_id uuid,
  p_booking_id uuid,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_reason   text := nullif(btrim(coalesce(p_reason, '')), '');
  v_seen     public.bookings;
  v_booking  public.bookings;
  v_game     public.games;
  v_live     public.charges;
  v_let_off  integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'let_off');
  if v_result is not null then
    return v_result;
  end if;

  v_seen := app.find_admin_booking(p_booking_id);
  v_game := app.lock_game(v_seen.game_id);
  select * into v_booking from public.bookings where id = p_booking_id for update;

  perform app.require_power(p_actor, v_game.club_id, 'payments', v_booking.person_id);
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;
  if char_length(v_reason) > 200 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if v_game.status <> 'open' then
    raise exception using errcode = 'P0001', message = 'game_not_open';
  end if;
  if v_booking.game_id <> v_game.id
     or (v_booking.late_drop_at is null and v_booking.no_show_at is null) then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;

  select * into v_live from public.charges c where c.id = app.live_charge_id(v_booking.id);
  if v_live.id is null then
    raise exception using errcode = 'P0001', message = 'nothing_owed';
  end if;

  v_let_off := coalesce(v_booking.owed_before_stop_sen, v_live.amount_sen);
  update public.bookings
     set let_off_sen = v_let_off, owed_before_stop_sen = null
   where id = v_booking.id;
  perform app.set_booking_charge(p_actor, v_booking.id, 0, 'let_off');
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'charge_let_off', p_request_id, v_game.id, v_booking.id,
    null, v_live.id, null,
    jsonb_build_object('amount_sen', v_live.amount_sen),
    jsonb_build_object('let_off_sen', v_let_off),
    v_reason, array[v_booking.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'let_off',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

create function api.let_off(request_id uuid, booking_id uuid, reason text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.let_off(app.current_actor(), request_id, booking_id, reason);
$$;

-- ---------------------------------------------------------------------------
-- 6. Stopping a game (AC-16, AC-17)
-- ---------------------------------------------------------------------------
-- During the 7 days the owner, or a helper with games and payments over
-- everyone whose charge changes, sets one price from 0 to the game price.
-- Each live charge becomes the lower of that price and what was owed before
-- the first stop (no shows and late droppers included). Someone let off
-- stays let off. Saving again works every charge out again from what was
-- owed before the first stop. Raises games.version.
create function app.stop_game(
  p_actor            app.actor,
  p_request_id       uuid,
  p_game_id          uuid,
  p_expected_version integer,
  p_price_sen        integer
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
  v_changes  jsonb;
  v_people   uuid[];
  v_person   uuid;
  v_count    integer;
  v_version  integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'stop_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  perform app.require_power(p_actor, v_game.club_id, 'games', null);
  if not app.is_active_owner(p_actor, v_game.club_id) and not exists (
    select 1
      from public.club_members m
      join public.helper_powers h on h.member_id = m.id
     where m.club_id = v_game.club_id
       and m.person_id = p_actor.person_id
       and m.status = 'active'
       and h.power = 'payments'
       and h.revoked_at is null
  ) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_expected_version is null or p_expected_version <> v_game.version then
    raise exception using errcode = 'P0001', message = 'game_changed';
  end if;
  perform app.require_mark_window(v_game, v_now);
  if p_price_sen is null or p_price_sen < 0 or p_price_sen > v_game.price_sen then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  -- Every booking of the game, locked in id order before the money.
  perform 1 from public.bookings b
   where b.game_id = p_game_id
   order by b.id
     for update;

  -- What each one owed before the first stop is kept, so a later price is
  -- worked out from it.
  update public.bookings b
     set owed_before_stop_sen = c.amount_sen
    from public.charges c
   where b.game_id = p_game_id
     and b.owed_before_stop_sen is null
     and b.let_off_sen is null
     and c.id = app.live_charge_id(b.id);

  select coalesce(jsonb_agg(jsonb_build_object('booking_id', x.id, 'amount_sen', x.amount)
                            order by x.id), '[]'::jsonb),
         coalesce(array_agg(distinct x.person_id), '{}'::uuid[]),
         count(*)
    into v_changes, v_people, v_count
    from (
      select b.id, b.person_id,
             least(p_price_sen, b.owed_before_stop_sen) as amount,
             c.amount_sen as live
        from public.bookings b
        join public.charges c on c.id = app.live_charge_id(b.id)
       where b.game_id = p_game_id
         and b.let_off_sen is null
    ) x
   where x.amount <> x.live;

  if not app.is_active_owner(p_actor, v_game.club_id) then
    foreach v_person in array v_people loop
      perform app.require_power(p_actor, v_game.club_id, 'payments', v_person);
    end loop;
  end if;

  perform app.set_booking_charges(p_actor, v_changes, 'game_stopped');

  update public.games
     set stopped_at = coalesce(stopped_at, v_now),
         stopped_price_sen = p_price_sen,
         version = version + 1
   where id = p_game_id
  returning version into v_version;

  perform app.signal_game(p_game_id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'game_stopped', p_request_id, v_game.id, null, null, null, null,
    jsonb_strip_nulls(jsonb_build_object('stopped_price_sen', v_game.stopped_price_sen)),
    jsonb_build_object('stopped_price_sen', p_price_sen, 'changed_count', v_count),
    null, v_people
  );

  return app.save_request(
    p_request_id, p_actor, 'stop_game',
    jsonb_build_object(
      'changed_count', v_count, 'version', v_version, 'activity_id', v_activity
    )
  );
end;
$$;

create function api.stop_game(
  request_id       uuid,
  game_id          uuid,
  expected_version integer,
  price_sen        integer
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.stop_game(app.current_actor(), request_id, game_id, expected_version, price_sen);
$$;

-- ---------------------------------------------------------------------------
-- 7. The player record (AC-13, AC-14)
-- ---------------------------------------------------------------------------
-- No shows, late drops (refilled and let off ones marked), late payments
-- and games played: the count in the last 6 months and all time, and the
-- games behind each, newest first, 30 a page. A late payment is a booking
-- charge fully covered after its game's local date plus pay_due_days, or
-- still open after that date. Cancelled games count for nothing. Only the
-- person, the owner and helpers with bookings read it.
create function app.player_record(
  p_actor     app.actor,
  p_person_id uuid,
  p_page      integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_person uuid;
  v_tz     text;
  v_due    integer;
  v_today  date;
  v_since  timestamptz := now() - interval '6 months';
  v_limit  constant integer := 30;
  v_offset integer;
begin
  if v_club is null or p_person_id is null
     or p_page is null or p_page < 0 or p_page > 1000 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_person := app.resolve_person(p_person_id);
  if p_actor.kind <> 'person' or p_actor.person_id is distinct from v_person then
    perform app.require_power(p_actor, v_club, 'bookings', v_person);
  end if;
  v_offset := p_page * v_limit;

  select c.time_zone, c.pay_due_days, (now() at time zone c.time_zone)::date
    into v_tz, v_due, v_today
    from public.clubs c
   where c.id = v_club;

  return (
    with bk as (
      select b.id, b.status, b.no_show_at, b.late_drop_at, b.refilled_by_booking_id,
             b.let_off_sen, gm.id as game_id, gm.name, gm.starts_at, gm.duration_minutes,
             gm.players_per_side, (gm.starts_at at time zone v_tz)::date as game_date
        from public.bookings b
        join public.games gm on gm.id = b.game_id
       where b.club_id = v_club
         and b.person_id = v_person
         and gm.status <> 'cancelled'
    ),
    pay as (
      select bk.*, cs.open_sen,
             (select max(p.received_at)
                from public.allocations a
                join public.payments p on p.id = a.payment_id
               where a.charge_id = cs.charge_id
                 and a.reverses_allocation_id is null
                 and not exists (
                   select 1 from public.allocations r where r.reverses_allocation_id = a.id
                 )) as covered_at
        from bk
        join public.charge_states cs on cs.booking_id = bk.id
       where cs.kind = 'booking'
         and not cs.reversed
    ),
    items as (
      select 'played' as list, bk.game_id, bk.name, bk.starts_at, bk.players_per_side,
             null::boolean as refilled, null::boolean as let_off, null::boolean as still_open
        from bk
       where bk.status = 'active'
         and bk.no_show_at is null
         and bk.starts_at + make_interval(mins => bk.duration_minutes) <= now()
      union all
      select 'no_shows', bk.game_id, bk.name, bk.starts_at, bk.players_per_side,
             null, bk.let_off_sen is not null, null
        from bk
       where bk.no_show_at is not null
      union all
      select 'late_drops', bk.game_id, bk.name, bk.starts_at, bk.players_per_side,
             bk.refilled_by_booking_id is not null, bk.let_off_sen is not null, null
        from bk
       where bk.late_drop_at is not null
      union all
      select 'late_payments', pay.game_id, pay.name, pay.starts_at, pay.players_per_side,
             null, null, pay.open_sen > 0
        from pay
       where (pay.open_sen = 0
              and (pay.covered_at at time zone v_tz)::date > pay.game_date + v_due)
          or (pay.open_sen > 0 and v_today > pay.game_date + v_due)
    ),
    lists as (
      select l.list from (values ('played'), ('no_shows'), ('late_drops'), ('late_payments')) l (list)
    )
    select jsonb_build_object(
      'display_name', app.activity_name(v_club, v_person),
      'page', p_page,
      'lists', (
        select jsonb_object_agg(lists.list, jsonb_build_object(
                 'recent', (select count(*) from items i
                             where i.list = lists.list and i.starts_at > v_since),
                 'all', (select count(*) from items i where i.list = lists.list),
                 'more', (select count(*) from items i where i.list = lists.list)
                           > v_offset + v_limit,
                 'games', coalesce((
                   select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                            'game_id', p.game_id,
                            'name', p.name,
                            'starts_at', p.starts_at,
                            'players_per_side', p.players_per_side,
                            'refilled', p.refilled,
                            'let_off', p.let_off,
                            'still_open', p.still_open
                          )) order by p.starts_at desc, p.game_id)
                     from (
                       select i.* from items i
                        where i.list = lists.list
                        order by i.starts_at desc, i.game_id
                        limit v_limit offset v_offset
                     ) p
                 ), '[]'::jsonb)
               ))
          from lists
      )
    )
  );
end;
$$;

-- For the owner and helpers with bookings, by member id (AC-13).
create function app.member_record(p_actor app.actor, p_member_id uuid, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  select m.person_id into v_person
    from public.club_members m
   where m.id = p_member_id
     and m.club_id = app.actor_club(p_actor)
     and m.status <> 'merged';
  if v_person is null then
    raise exception using errcode = 'P0001', message = 'member_not_found';
  end if;
  return app.player_record(p_actor, v_person, p_page);
end;
$$;

create function api.player_record(member_id uuid, page integer default 0)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.member_record(app.current_actor(), member_id, page);
$$;

-- The caller's own record (AC-14).
create function api.my_record(page integer default 0)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.player_record(a, a.person_id, page) from app.current_actor() a;
$$;

-- ---------------------------------------------------------------------------
-- 8. Functions recreated from their latest definition
-- ---------------------------------------------------------------------------

create or replace function app.record_activity(p_actor app.actor, p_club_id uuid, p_action text, p_request_id uuid, p_game_id uuid, p_booking_id uuid, p_member_id uuid, p_charge_id uuid, p_payment_id uuid, p_before jsonb, p_after jsonb, p_reason text, p_person_ids uuid[], p_undoes_activity_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    when 'statement_imported' then
      v_area := 'payments';
      v_after_keys := array['statement_id', 'new_count', 'skipped_count', 'matched_count'];
    when 'notice_retried' then
      v_area := 'players';
      v_after_keys := array['notice_id', 'kind'];
    when 'unpaid_reminded' then
      v_area := 'payments';
      v_after_keys := array['count'];
    when 'notice_settings_changed' then
      v_area := 'owner';
      v_before_keys := array['game_reminder_hours', 'chase_every_days', 'quiet_start', 'quiet_end'];
      v_after_keys := array['game_reminder_hours', 'chase_every_days', 'quiet_start', 'quiet_end'];
    when 'waitlist_joined' then
      v_area := 'bookings';
      v_after_keys := array['entry_id'];
    when 'waitlist_left' then
      v_area := 'bookings';
      v_before_keys := array['entry_id'];
      v_after_keys := array['status'];
    when 'waitlist_moved' then
      v_area := 'bookings';
      v_before_keys := array['entry_id', 'rank'];
      v_after_keys := array['rank'];
    when 'waitlist_removed' then
      v_area := 'bookings';
      v_before_keys := array['entry_id', 'rank'];
      v_after_keys := array['status'];
    when 'waitlist_settings_changed' then
      v_area := 'owner';
      v_before_keys := array['offer_minutes', 'rush_hours'];
      v_after_keys := array['offer_minutes', 'rush_hours'];
    when 'late_drop_refilled' then
      v_area := 'bookings';
      v_after_keys := array['by_booking_id', 'amount_sen'];
    when 'cancel_settings_changed' then
      v_area := 'owner';
      v_before_keys := array['cancel_hours', 'late_rule', 'late_part_percent', 'hand_over_on'];
      v_after_keys := array['cancel_hours', 'late_rule', 'late_part_percent', 'hand_over_on'];
    when 'no_show_marked' then
      v_area := 'bookings';
      v_after_keys := array['owes_sen'];
    when 'no_show_cleared' then
      v_area := 'bookings';
    when 'charge_let_off' then
      v_area := 'payments';
      v_before_keys := array['amount_sen'];
      v_after_keys := array['let_off_sen'];
    when 'game_stopped' then
      v_area := 'games';
      v_after_keys := array['stopped_price_sen', 'changed_count'];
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
$function$;

create or replace function app.admin_remove_booking(
  p_actor        app.actor,
  p_request_id   uuid,
  p_booking_id   uuid,
  p_dropped_late boolean default false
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
  v_late     boolean := coalesce(p_dropped_late, false);
  v_drop     record;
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
  -- Spec 0011 AC-10: from kickoff, Remove becomes No show.
  if v_game.starts_at <= v_now then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;
  if v_late then
    if not app.leave_is_late(v_booking, v_now) then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
  end if;

  select slot_no into v_slot from public.spots where id = v_booking.spot_id;
  select * into v_drop
    from app.drop_booking(
      p_actor, v_game, v_booking, case when v_late then 'cancelled' else 'removed' end,
      'booking_removed', v_late, v_now
    );
  perform app.signal_game(v_game.id);
  if v_late then
    perform app.signal_payments(v_game.club_id);
  end if;

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_ended', p_request_id, v_game.id, v_booking.id,
    null, v_drop.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', case when v_late then 'cancelled' else 'removed' end,
      'late', case when v_late then true end,
      'by_admin', case when v_late then true end,
      'late_rule', v_drop.late_rule,
      'owes_sen', case when v_late then v_drop.owes_sen end,
      'reversed_charge_id', v_drop.reversed_charge_id,
      'amount_sen', v_drop.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  -- Spec 0009 AC-2: after the activity row.
  perform app.notify_booking_removed(p_actor, v_booking.id, v_activity);

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(v_game.id);

  return app.save_request(
    p_request_id, p_actor, 'admin_remove_booking',
    jsonb_strip_nulls(jsonb_build_object(
      'booking_id', v_booking.id,
      'owes_sen', case when v_late then v_drop.owes_sen end,
      'activity_id', v_activity
    ))
  );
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
  v_charge   uuid;
  v_amount   integer;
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
  v_charge := v_placed.charge_id;
  v_amount := v_placed.amount_sen;
  -- Spec 0011 AC-17: on a stopped game they pay the lower of the normal
  -- price and the stop price, and the normal one is kept for a later price.
  if v_game.stopped_at is not null and v_placed.charge_id is not null
     and v_placed.amount_sen > v_game.stopped_price_sen then
    update public.bookings
       set owed_before_stop_sen = v_placed.amount_sen
     where id = v_placed.booking_id;
    perform app.set_booking_charge(
      p_actor, v_placed.booking_id, v_game.stopped_price_sen, 'game_stopped'
    );
    v_charge := app.live_charge_id(v_placed.booking_id);
    v_amount := v_game.stopped_price_sen;
  end if;
  -- Spec 0011 AC-7: a late dropper booked again comes back.
  perform app.settle_come_back(v_game, v_person, v_now);
  -- Spec 0010 AC-16: a waiting person's place ends as booked.
  v_waited := app.end_waiting_as_booked(
    p_game_id, v_person, v_placed.booking_id, v_spot.id, 'app', v_now
  );
  perform app.signal_game(p_game_id);

  -- A walk up made here is part of this row, not a member_joined row.
  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_placed', p_request_id, v_game.id, v_placed.booking_id,
    null, v_charge, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', v_spot.slot_no,
      'charge_id', v_charge,
      'amount_sen', v_amount,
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
    select b.id from public.bookings b
     where b.game_id = v_game.id
       and (b.status = 'active' or b.late_drop_at is not null)
  );

  return (
    with s as (
      select * from app.booking_pay_states(v_ids)
    ),
    rows as (
      select b.id as booking_id, b.person_id, sp.slot_no, s.state, s.owed_sen,
             b.late_drop_at, b.refilled_by_booking_id, b.no_show_at, b.let_off_sen,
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
                 'dropped_late_at', r.late_drop_at,
                 'refilled_by_name', (select app.activity_name(v_club, rb.person_id)
                                        from public.bookings rb
                                       where rb.id = r.refilled_by_booking_id),
                 'hold_until', r.hold_until,
                 'no_show', case when r.no_show_at is not null then true end,
                 'let_off_sen', r.let_off_sen,
                 'can_let_off', (r.late_drop_at is not null or r.no_show_at is not null)
                                and v_game.status = 'open'
                                and app.live_charge_id(r.booking_id) is not null
                                and app.has_power(p_actor, v_club, 'payments', r.person_id),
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
               )) order by r.late_drop_at nulls first, r.slot_no)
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

create or replace function app.merge_people(p_actor app.actor, p_request_id uuid, p_keep_person_id uuid, p_merge_person_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_waiting_games uuid[];
  v_waiting_game  uuid;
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

  -- 1. The lock order: the games either waits in (spec 0010), both phones,
  -- then both people in id order.
  perform app.lock_waiting_games(p_keep_person_id, p_merge_person_id);
  perform app.lock_phones(array(
    select phone from public.people where id in (p_keep_person_id, p_merge_person_id)
  ));
  perform 1 from public.people
   where id in (p_keep_person_id, p_merge_person_id)
   order by id
     for update;
  -- A place taken between the two locks above.
  v_waiting_games := app.lock_waiting_games(p_keep_person_id, p_merge_person_id);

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

  -- Who marked a no show (spec 0011).
  for v_row in select id from public.bookings where no_show_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bookings', v_row.id, 'no_show_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bookings set no_show_by_person_id = v_keep.id where no_show_by_person_id = v_lose.id;

  for v_row in select id from public.people where responsible_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('people', v_row.id, 'responsible_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.people set responsible_person_id = v_keep.id where responsible_person_id = v_lose.id;

  for v_row in select id from public.people where merged_into_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('people', v_row.id, 'merged_into_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.people set merged_into_id = v_keep.id where merged_into_id = v_lose.id;

  -- Receipts and what they cover (spec 0008).
  for v_row in select id from public.payment_proofs where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('payment_proofs', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.payment_proofs set person_id = v_keep.id where person_id = v_lose.id;

  for v_row in select id from public.payment_proofs where uploaded_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('payment_proofs', v_row.id, 'uploaded_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.payment_proofs set uploaded_by_person_id = v_keep.id where uploaded_by_person_id = v_lose.id;

  for v_row in select id from public.payment_proofs where decided_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('payment_proofs', v_row.id, 'decided_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.payment_proofs set decided_by_person_id = v_keep.id where decided_by_person_id = v_lose.id;

  for v_row in select id from public.payment_proof_targets where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('payment_proof_targets', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.payment_proof_targets set person_id = v_keep.id where person_id = v_lose.id;

  -- Bank statements (spec 0008, child 4).
  for v_row in select id from public.bank_statements where uploaded_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bank_statements', v_row.id, 'uploaded_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bank_statements set uploaded_by_person_id = v_keep.id where uploaded_by_person_id = v_lose.id;

  -- Notices (spec 0009, AC-25), as receiver and as the person a notice is
  -- about. Dedupe keys are not rewritten.
  for v_row in select id from public.notices where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('notices', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.notices set person_id = v_keep.id where person_id = v_lose.id;

  for v_row in select id from public.notices where about_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('notices', v_row.id, 'about_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.notices set about_person_id = v_keep.id where about_person_id = v_lose.id;

  -- Waiting places (spec 0010, AC-26), after the clashes are closed.
  perform app.close_clashing_waits(v_keep.id, v_lose.id, clock_timestamp());
  for v_row in select id from public.waitlist_entries where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('waitlist_entries', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.waitlist_entries set person_id = v_keep.id where person_id = v_lose.id;

  for v_row in select id from public.waitlist_entries where added_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('waitlist_entries', v_row.id, 'added_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.waitlist_entries set added_by_person_id = v_keep.id where added_by_person_id = v_lose.id;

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

  -- The kept person's bell now counts the moved notices.
  perform app.signal_person(v_keep.id);

  -- Spec 0010: the queues these two were in are looked at again.
  foreach v_waiting_game in array v_waiting_games loop
    perform app.signal_game(v_waiting_game);
    perform app.fill_waitlist(v_waiting_game);
  end loop;

  return app.save_request(
    p_request_id, p_actor, 'merge_people',
    jsonb_build_object('merge_id', v_merge, 'activity_id', v_activity)
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 9. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
grant execute on function app.mark_no_show(app.actor, uuid, uuid, boolean) to authenticated;
grant execute on function api.mark_no_show(uuid, uuid, boolean) to authenticated;
grant execute on function app.clear_no_show(app.actor, uuid, uuid) to authenticated;
grant execute on function api.clear_no_show(uuid, uuid) to authenticated;
grant execute on function app.let_off(app.actor, uuid, uuid, text) to authenticated;
grant execute on function api.let_off(uuid, uuid, text) to authenticated;
grant execute on function app.stop_game(app.actor, uuid, uuid, integer, integer) to authenticated;
grant execute on function api.stop_game(uuid, uuid, integer, integer) to authenticated;
grant execute on function app.player_record(app.actor, uuid, integer) to authenticated;
grant execute on function app.member_record(app.actor, uuid, integer) to authenticated;
grant execute on function api.player_record(uuid, integer) to authenticated;
grant execute on function api.my_record(integer) to authenticated;
