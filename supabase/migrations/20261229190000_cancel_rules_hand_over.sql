-- Cancel rules, no shows and credits (spec 0011), build step 6: hand over.
-- When the owner switches it on, a booked player can offer their spot to
-- one active member they pick by name. The player keeps the spot and the
-- bill until the friend says yes. Accepting ends the first booking with its
-- charge reversed (no late drop) and books the friend on the same spot, for
-- the same amount and with the same free leaving time, so a hand over never
-- adds free time. An offer still waiting ends by itself when the first
-- booking ends, the friend gets booked in the game, the game is cancelled,
-- or it starts.
--
-- Functions changed here start from their latest definition:
--   app.record_activity, app.merge_people    20261229180000_cancel_rules_after_kickoff.sql
--   app.undo_merge                           20261229140000_waitlist_merge.sql
--   app.has_free_hold                        20261229150000_cancel_rules_leaving.sql
--   app.late_drop_sweep                      20261229160000_cancel_rules_late_rules.sql
--   app.notice_still_needed                  20261229110000_waitlist_every_spot.sql

-- ---------------------------------------------------------------------------
-- 1. The table (data model sketch)
-- ---------------------------------------------------------------------------
create table public.spot_handovers (
  id             uuid primary key default gen_random_uuid(),
  club_id        uuid not null references public.clubs (id) on delete restrict,
  game_id        uuid not null references public.games (id) on delete restrict,
  booking_id     uuid not null references public.bookings (id) on delete restrict,
  from_person_id uuid not null references public.people (id) on delete restrict,
  to_person_id   uuid not null references public.people (id) on delete restrict,
  new_booking_id uuid references public.bookings (id) on delete restrict,
  status         text not null default 'waiting',
  created_at     timestamptz not null default now(),
  ended_at       timestamptz,
  constraint spot_handovers_status_check
    check (status in ('waiting', 'accepted', 'declined', 'withdrawn', 'ended')),
  constraint spot_handovers_people_check check (from_person_id <> to_person_id),
  constraint spot_handovers_ended_at_check check ((status = 'waiting') = (ended_at is null)),
  -- new_booking_id only on an accepted offer. That an accepted offer has one
  -- is checked at commit (spot_handovers_accepted_check below), because the
  -- offer is marked accepted before the friend's booking exists.
  constraint spot_handovers_new_booking_check
    check (new_booking_id is null or status = 'accepted')
);

alter table public.spot_handovers enable row level security;
revoke all on public.spot_handovers from anon, authenticated;

create unique index spot_handovers_waiting_booking_key
  on public.spot_handovers (booking_id) where status = 'waiting';
create index spot_handovers_waiting_to_idx
  on public.spot_handovers (to_person_id) where status = 'waiting';
create index spot_handovers_club_idx on public.spot_handovers (club_id);
create index spot_handovers_game_idx on public.spot_handovers (game_id, from_person_id);
create index spot_handovers_booking_idx on public.spot_handovers (booking_id);
create index spot_handovers_from_idx on public.spot_handovers (from_person_id);
create index spot_handovers_to_idx on public.spot_handovers (to_person_id);
create index spot_handovers_new_booking_idx on public.spot_handovers (new_booking_id);

-- An accepted offer names the friend's booking by the end of the transaction.
create function app.check_handover_accepted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.spot_handovers h
     where h.id = new.id and h.status = 'accepted' and h.new_booking_id is null
  ) then
    raise exception using errcode = '23514', message = 'spot_handovers_accepted_check';
  end if;
  return null;
end;
$$;

create constraint trigger spot_handovers_accepted_check
  after insert or update on public.spot_handovers
  deferrable initially deferred
  for each row execute function app.check_handover_accepted();

-- ---------------------------------------------------------------------------
-- 2. An offer ends by itself (AC-27)
-- ---------------------------------------------------------------------------
-- Ends the waiting offers that match, and tells the game page.
create function app.end_handovers(p_ids uuid[], p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_games uuid[];
  v_game  uuid;
begin
  with ended as (
    update public.spot_handovers h
       set status = 'ended', ended_at = p_now
     where h.id = any (coalesce(p_ids, '{}'::uuid[])) and h.status = 'waiting'
    returning h.game_id
  )
  select coalesce(array_agg(distinct e.game_id), '{}') into v_games from ended e;
  foreach v_game in array v_games loop
    perform app.signal_game(v_game);
  end loop;
  return cardinality(v_games);
end;
$$;

-- The first booking ended (left, removed, expired, cut, handed over): its
-- waiting offer ends.
create function app.bookings_end_handovers()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.end_handovers(array(
    select h.id from public.spot_handovers h
     where h.booking_id = new.id and h.status = 'waiting'
  ), clock_timestamp());
  return null;
end;
$$;

create trigger bookings_end_handovers
  after update of status on public.bookings
  for each row
  when (old.status = 'active' and new.status <> 'active')
  execute function app.bookings_end_handovers();

-- The friend got booked in that game by any path: offers to them end.
create function app.bookings_end_handovers_to()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.end_handovers(array(
    select h.id from public.spot_handovers h
     where h.game_id = new.game_id
       and h.status = 'waiting'
       and app.resolve_person(h.to_person_id) = app.resolve_person(new.person_id)
  ), clock_timestamp());
  return null;
end;
$$;

create trigger bookings_end_handovers_to
  after insert on public.bookings
  for each row
  when (new.status = 'active')
  execute function app.bookings_end_handovers_to();

-- The game was cancelled: every waiting offer in it ends.
create function app.games_end_handovers()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.end_handovers(array(
    select h.id from public.spot_handovers h
     where h.game_id = new.id and h.status = 'waiting'
  ), clock_timestamp());
  return null;
end;
$$;

create trigger games_end_handovers
  after update of status on public.games
  for each row
  when (old.status = 'open' and new.status <> 'open')
  execute function app.games_end_handovers();

-- ---------------------------------------------------------------------------
-- 3. A handed over booking never holds a free hold (AC-3, AC-26)
-- ---------------------------------------------------------------------------
create or replace function app.has_free_hold(p_booking public.bookings, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_booking.status = 'active'
     and p_booking.hold_until is not null
     and p_booking.hold_until > p_now
     and (select s.state from app.booking_pay_state(p_booking.id) s) in ('unpaid', 'rejected')
     and app.hold_is_free(p_booking)
     and not exists (
       select 1 from public.spot_handovers h where h.new_booking_id = p_booking.id
     );
$$;

-- ---------------------------------------------------------------------------
-- 4. The lists that grow: activity actions and notice kinds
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
  'charge_let_off', 'game_stopped', 'handover_offered', 'handover_withdrawn',
  'handover_declined', 'handover_accepted'
));

alter table public.notices drop constraint notices_kind_check;
alter table public.notices add constraint notices_kind_check check (kind in (
  'booking_received', 'booking_moved', 'booking_removed', 'game_changed',
  'game_cancelled', 'game_reminder', 'next_game_open', 'receipt_approved',
  'receipt_rejected', 'hold_expired', 'payment_overdue', 'block_warning',
  'unpaid_reminder', 'waitlist_offer', 'waitlist_rush', 'waitlist_withdrawn',
  'waitlist_removed', 'waitlist_not_filled', 'handover_offered', 'handover_answered'
));

alter table public.notice_templates drop constraint notice_templates_kind_check;
alter table public.notice_templates add constraint notice_templates_kind_check check (kind in (
  'booking_received', 'booking_received_pay', 'booking_moved', 'booking_removed',
  'game_changed', 'game_cancelled', 'game_reminder', 'next_game_open',
  'receipt_approved', 'receipt_rejected', 'hold_expired', 'payment_overdue',
  'block_warning', 'unpaid_reminder', 'waitlist_offer', 'waitlist_rush',
  'waitlist_withdrawn', 'waitlist_removed', 'waitlist_not_filled',
  'handover_offered', 'handover_answered'
));

-- ---------------------------------------------------------------------------
-- 5. The two notices (spec 0011, Notices)
-- ---------------------------------------------------------------------------
-- handover_offered to the friend: who offers, the price, and whether they
-- could still leave free after taking it (one sentence in the template).
create function app.notify_handover_offered(
  p_actor       app.actor,
  p_handover_id uuid,
  p_activity_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer   public.spot_handovers;
  v_game    public.games;
  v_booking public.bookings;
begin
  select * into v_offer from public.spot_handovers h where h.id = p_handover_id;
  select * into v_game from public.games g where g.id = v_offer.game_id;
  select * into v_booking from public.bookings b where b.id = v_offer.booking_id;
  return app.notify(
    p_actor, v_offer.club_id, 'handover_offered', v_offer.to_person_id, v_game.id, null,
    null, p_activity_id,
    app.notice_game_values(v_game) || jsonb_build_object(
      'from_name', app.activity_name(v_offer.club_id, v_offer.from_person_id),
      'price_sen', coalesce(
        (select c.amount_sen from public.charges c where c.id = app.live_charge_id(v_booking.id)),
        0
      ),
      'free_until', v_booking.free_until,
      'handover_id', v_offer.id
    ),
    'handover_offered:' || v_offer.id::text,
    app.kickoff_soon(v_game.starts_at)
  );
end;
$$;

-- handover_answered to the first player, for a yes and for a no.
create function app.notify_handover_answered(
  p_actor       app.actor,
  p_handover_id uuid,
  p_activity_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer public.spot_handovers;
  v_game  public.games;
begin
  select * into v_offer from public.spot_handovers h where h.id = p_handover_id;
  select * into v_game from public.games g where g.id = v_offer.game_id;
  return app.notify(
    p_actor, v_offer.club_id, 'handover_answered', v_offer.from_person_id, v_game.id, null,
    null, p_activity_id,
    app.notice_game_values(v_game) || jsonb_build_object(
      'to_name', app.activity_name(v_offer.club_id, v_offer.to_person_id),
      'accepted', v_offer.status = 'accepted'
    ),
    'handover_answered:' || v_offer.id::text,
    app.kickoff_soon(v_game.starts_at)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Offering a spot (AC-25)
-- ---------------------------------------------------------------------------
create function app.offer_spot(
  p_actor        app.actor,
  p_request_id   uuid,
  p_game_id      uuid,
  p_to_person_id uuid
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
  v_to       uuid;
  v_offer    uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'offer_spot');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  perform app.require_player_write(p_actor, v_game, v_now);
  if not (select c.hand_over_on from public.clubs c where c.id = v_game.club_id) then
    raise exception using errcode = 'P0001', message = 'hand_over_off';
  end if;

  select * into v_booking
    from public.bookings b
   where b.game_id = p_game_id and b.person_id = p_actor.person_id and b.status = 'active'
     for update;
  if v_booking.id is null then
    raise exception using errcode = 'P0001', message = 'not_booked';
  end if;

  v_to := app.resolve_person(p_to_person_id);
  if v_to is null or v_to = p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if not exists (
    select 1 from public.club_members m
     where m.club_id = v_game.club_id and m.person_id = v_to and m.status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  if exists (
    select 1 from public.bookings b
     where b.game_id = p_game_id and b.person_id = v_to and b.status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;
  if exists (
    select 1 from public.spot_handovers h
     where h.booking_id = v_booking.id and h.status = 'waiting'
  ) then
    raise exception using errcode = 'P0001', message = 'already_offered';
  end if;
  if (select count(*) from public.spot_handovers h
       where h.game_id = p_game_id
         and app.resolve_person(h.from_person_id) = p_actor.person_id) >= 5 then
    raise exception using errcode = 'P0001', message = 'too_many_handovers';
  end if;

  insert into public.spot_handovers
    (club_id, game_id, booking_id, from_person_id, to_person_id, created_at)
  values
    (v_game.club_id, v_game.id, v_booking.id, p_actor.person_id, v_to, v_now)
  returning id into v_offer;
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'handover_offered', p_request_id, v_game.id, v_booking.id,
    null, null, null,
    '{}'::jsonb, jsonb_build_object('handover_id', v_offer, 'to_person_id', v_to),
    null, array[p_actor.person_id, v_to]
  );
  perform app.notify_handover_offered(p_actor, v_offer, v_activity);

  return app.save_request(
    p_request_id, p_actor, 'offer_spot',
    jsonb_build_object('handover_id', v_offer, 'activity_id', v_activity)
  );
end;
$$;

create function api.offer_spot(request_id uuid, game_id uuid, to_person_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.offer_spot(app.current_actor(), request_id, game_id, to_person_id);
$$;

-- ---------------------------------------------------------------------------
-- 7. Taking an offer back (AC-25)
-- ---------------------------------------------------------------------------
-- handover_ended also answers an offer that is not yours, so ids can't be
-- probed.
create function app.withdraw_handover(p_actor app.actor, p_request_id uuid, p_handover_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_offer    public.spot_handovers;
  v_game     public.games;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'withdraw_handover');
  if v_result is not null then
    return v_result;
  end if;
  if p_actor.person_id is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_offer from public.spot_handovers h where h.id = p_handover_id;
  if v_offer.id is null then
    raise exception using errcode = 'P0001', message = 'handover_ended';
  end if;
  -- The lock order: game, booking, then the offer.
  v_game := app.lock_game(v_offer.game_id);
  perform 1 from public.bookings b where b.id = v_offer.booking_id for update;
  select * into v_offer from public.spot_handovers h where h.id = p_handover_id for update;
  if v_offer.status <> 'waiting'
     or app.resolve_person(v_offer.from_person_id) <> p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'handover_ended';
  end if;

  update public.spot_handovers
     set status = 'withdrawn', ended_at = clock_timestamp()
   where id = v_offer.id;
  perform app.signal_game(v_game.id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'handover_withdrawn', p_request_id, v_game.id, v_offer.booking_id,
    null, null, null,
    '{}'::jsonb, jsonb_build_object('handover_id', v_offer.id),
    null, array[v_offer.from_person_id, v_offer.to_person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'withdraw_handover', jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

create function api.withdraw_handover(request_id uuid, handover_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.withdraw_handover(app.current_actor(), request_id, handover_id);
$$;

-- ---------------------------------------------------------------------------
-- 8. Answering an offer (AC-26)
-- ---------------------------------------------------------------------------
-- No: the offer ends as declined and the first player is told. Yes: the
-- usual booking checks, then in one transaction the first booking ends with
-- its charge reversed and no late drop, and the friend is booked on that
-- spot for what the first player was charged, with their free_until. On a
-- pay first game a friend who has not paid gets a hold, never longer than
-- what was left of the first player's own running hold. A check that fails
-- is shown only to the friend: the offer stays waiting.
create function app.answer_handover(
  p_actor       app.actor,
  p_request_id  uuid,
  p_handover_id uuid,
  p_accept      boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result     jsonb;
  v_offer      public.spot_handovers;
  v_game       public.games;
  v_now        timestamptz;
  v_first      public.bookings;
  v_spot       public.spots;
  v_amount     integer;
  v_first_hold timestamptz;
  v_end        record;
  v_placed     record;
  v_activity   uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'answer_handover');
  if v_result is not null then
    return v_result;
  end if;
  if p_actor.person_id is null or p_accept is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_offer from public.spot_handovers h where h.id = p_handover_id;
  if v_offer.id is null then
    raise exception using errcode = 'P0001', message = 'handover_ended';
  end if;
  -- The lock order: game, the first booking, then the offer.
  v_game := app.lock_game(v_offer.game_id);
  select * into v_first from public.bookings b where b.id = v_offer.booking_id for update;
  select * into v_offer from public.spot_handovers h where h.id = p_handover_id for update;
  v_now := clock_timestamp();
  if v_offer.status <> 'waiting'
     or app.resolve_person(v_offer.to_person_id) <> p_actor.person_id
     or v_first.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'handover_ended';
  end if;

  if not p_accept then
    update public.spot_handovers
       set status = 'declined', ended_at = v_now
     where id = v_offer.id;
    perform app.signal_game(v_game.id);
    v_activity := app.record_activity(
      p_actor, v_game.club_id, 'handover_declined', p_request_id, v_game.id, v_first.id,
      null, null, null,
      '{}'::jsonb, jsonb_build_object('handover_id', v_offer.id),
      null, array[v_offer.from_person_id, p_actor.person_id]
    );
    perform app.notify_handover_answered(p_actor, v_offer.id, v_activity);
    return app.save_request(
      p_request_id, p_actor, 'answer_handover',
      jsonb_build_object('accepted', false, 'activity_id', v_activity)
    );
  end if;

  -- The usual checks, the friend's own: blocked, started, overdue, booked.
  if not (select c.hand_over_on from public.clubs c where c.id = v_game.club_id) then
    raise exception using errcode = 'P0001', message = 'hand_over_off';
  end if;
  perform app.require_player_write(p_actor, v_game, v_now);
  if app.is_pay_blocked(v_game.club_id, app.payer_for(p_actor.person_id)) then
    raise exception using errcode = 'P0001', message = 'payment_overdue';
  end if;
  if exists (
    select 1 from public.bookings b
     where b.game_id = v_game.id and b.person_id = p_actor.person_id and b.status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;

  -- The friend's price: what the first player was charged (value sourcing).
  v_amount := coalesce(
    (select c.amount_sen from public.charges c where c.id = app.live_charge_id(v_first.id)),
    0
  );
  if v_amount > 0 and not app.payer_in_club(v_game.club_id, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'payer_not_a_member';
  end if;
  v_first_hold := case when app.has_running_hold(v_first.id) then v_first.hold_until end;
  select * into v_spot from public.spots s where s.id = v_first.spot_id;

  -- Marked first, so the ends below leave this offer alone.
  update public.spot_handovers
     set status = 'accepted', ended_at = v_now
   where id = v_offer.id;

  select * into v_end
    from app.end_booking(p_actor, v_first, 'cancelled', 'handed_over', v_now);
  select * into v_placed
    from app.place_booking(
      p_actor, v_game, v_spot, p_actor.person_id, v_amount, v_first.free_until, false
    );
  update public.spot_handovers set new_booking_id = v_placed.booking_id where id = v_offer.id;

  if v_game.payment_timing = 'first'
     and v_placed.charge_id is not null
     and (select s.state from app.booking_pay_state(v_placed.booking_id) s) = 'unpaid' then
    perform app.start_hold(
      v_placed.booking_id,
      least(
        v_now + make_interval(mins => v_game.hold_minutes),
        v_game.starts_at,
        coalesce(v_first_hold, 'infinity'::timestamptz)
      )
    );
  end if;
  -- Spec 0011 AC-7: a late dropper of this game who takes a friend's spot
  -- comes back. Spec 0010: a waiting place ends as booked.
  perform app.settle_come_back(v_game, p_actor.person_id, v_now);
  perform app.end_waiting_as_booked(
    v_game.id, p_actor.person_id, v_placed.booking_id, v_spot.id, 'app', v_now
  );
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'handover_accepted', p_request_id, v_game.id, v_first.id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'handover_id', v_offer.id,
      'new_booking_id', v_placed.booking_id,
      'amount_sen', v_amount,
      'reversed_charge_id', v_end.reversed_charge_id
    )),
    null, array[v_offer.from_person_id, p_actor.person_id]
  );
  perform app.notify_handover_answered(p_actor, v_offer.id, v_activity);

  return app.save_request(
    p_request_id, p_actor, 'answer_handover',
    jsonb_build_object(
      'accepted', true, 'booking_id', v_placed.booking_id, 'activity_id', v_activity
    )
  );
end;
$$;

create function api.answer_handover(request_id uuid, handover_id uuid, accept boolean)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.answer_handover(app.current_actor(), request_id, handover_id, accept);
$$;

-- ---------------------------------------------------------------------------
-- 9. What the game page shows about handing over (AC-25, AC-26)
-- ---------------------------------------------------------------------------
-- For a booked viewer: whether they may offer now, the offer they have out,
-- and how many they have left. For anyone: the offers made to them in this
-- game. A refusal or a friend's money trouble never shows to the first
-- player (AC-26).
create function app.handover_view(p_viewer_person_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_game    public.games;
  v_on      boolean;
  v_open    boolean;
  v_booking public.bookings;
  v_used    integer := 0;
  v_sent    jsonb;
  v_got     jsonb;
begin
  select * into v_game from public.games g where g.id = p_game_id;
  if v_game.id is null or p_viewer_person_id is null then
    return null;
  end if;
  select c.hand_over_on into v_on from public.clubs c where c.id = v_game.club_id;
  v_open := v_game.status = 'open' and v_game.starts_at > clock_timestamp();

  select * into v_booking
    from public.bookings b
   where b.game_id = p_game_id and b.person_id = p_viewer_person_id and b.status = 'active';
  if v_booking.id is not null then
    select count(*) into v_used
      from public.spot_handovers h
     where h.game_id = p_game_id
       and app.resolve_person(h.from_person_id) = p_viewer_person_id;
    select jsonb_build_object(
             'handover_id', h.id,
             'to_name', app.activity_name(h.club_id, h.to_person_id),
             'created_at', h.created_at
           )
      into v_sent
      from public.spot_handovers h
     where h.booking_id = v_booking.id and h.status = 'waiting';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'handover_id', h.id,
           'from_name', app.activity_name(h.club_id, h.from_person_id),
           'price_sen', coalesce(
             (select c.amount_sen from public.charges c where c.id = app.live_charge_id(b.id)), 0
           ),
           'free_until', b.free_until,
           'slot_no', s.slot_no
         ) order by h.created_at, h.id), '[]'::jsonb)
    into v_got
    from public.spot_handovers h
    join public.bookings b on b.id = h.booking_id
    join public.spots s on s.id = b.spot_id
   where h.game_id = p_game_id
     and h.status = 'waiting'
     and app.resolve_person(h.to_person_id) = p_viewer_person_id
     and v_open;

  return jsonb_build_object(
    'on', v_on,
    'can_offer', coalesce(v_on and v_open and v_booking.id is not null
                          and v_sent is null and v_used < 5, false),
    'offers_left', greatest(0, 5 - v_used),
    'sent', case when v_open then v_sent end,
    'received', case when v_on then v_got else '[]'::jsonb end
  );
end;
$$;

create function api.system_handover_view(viewer_person_id uuid, game_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select app.handover_view(viewer_person_id, game_id);
$$;

-- The games with an offer waiting for this person, for the games list.
create function app.handovers_waiting_for(p_person_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct h.game_id), '{}')
    from public.spot_handovers h
    join public.games g on g.id = h.game_id
   where h.status = 'waiting'
     and app.resolve_person(h.to_person_id) = app.resolve_person(p_person_id)
     and g.status = 'open'
     and g.starts_at > now();
$$;

create function api.system_handovers_waiting_for(person_id uuid)
returns uuid[]
language sql
stable
set search_path = ''
as $$
  select app.handovers_waiting_for(person_id);
$$;

-- ---------------------------------------------------------------------------
-- 10. The minute sweep ends offers of games that started (AC-27)
-- ---------------------------------------------------------------------------
create or replace function app.late_drop_sweep(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id   uuid;
  v_game public.games;
begin
  -- Hand overs: an offer still waiting at kickoff ends.
  begin
    perform app.end_handovers(array(
      select h.id
        from public.spot_handovers h
        join public.games g on g.id = h.game_id
       where h.status = 'waiting' and g.starts_at <= p_now
    ), p_now);
  exception when others then
    raise warning 'app.late_drop_sweep hand overs failed: %', sqlerrm;
  end;

  for v_id in
    select distinct g.id
      from public.bookings d
      join public.games g on g.id = d.game_id
     where d.late_drop_at is not null
       and d.refilled_by_booking_id is null
       and g.status = 'open'
       and g.starts_at + make_interval(mins => g.duration_minutes) + interval '1 hour' > p_now
     order by g.id
  loop
    begin
      v_game := app.try_lock_game(v_id);
      if v_game.id is not null then
        perform app.settle_late_drops(v_game, p_now);
      end if;
    exception when others then
      raise warning 'app.late_drop_sweep failed for %: %', v_id, sqlerrm;
    end;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. A hand over notice is still needed only while the offer waits
-- ---------------------------------------------------------------------------
create or replace function app.notice_still_needed(p_notice notices)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_booking public.bookings;
  v_game    public.games;
  v_entry   public.waitlist_entries;
  v_payer   uuid := app.resolve_person(coalesce(p_notice.about_person_id, p_notice.person_id));
begin
  -- Spec 0011: an offer is worth telling only while it still waits.
  if p_notice.kind = 'handover_offered' then
    return exists (
      select 1 from public.spot_handovers h
       where h.id = app.try_uuid(p_notice."values" ->> 'handover_id')
         and h.status = 'waiting'
    );
  end if;

  if p_notice.kind in ('payment_overdue', 'block_warning') then
    if not exists (select 1 from app.overdue_charges(p_notice.club_id, v_payer))
       or exists (
         select 1 from app.overdue_charges(p_notice.club_id, v_payer) o where o.proof_waiting
       ) then
      return false;
    end if;
    if p_notice.kind = 'block_warning' then
      return not coalesce((
        select m.block_exempt from public.club_members m
         where m.club_id = p_notice.club_id and m.person_id = v_payer
      ), false);
    end if;
    return true;
  end if;

  if p_notice.kind = 'unpaid_reminder' then
    select * into v_game from public.games where id = p_notice.game_id;
    if v_game.id is null or v_game.status = 'cancelled' then
      return false;
    end if;
    return exists (
      select 1
        from public.charge_states cs
        join public.bookings b on b.id = cs.booking_id
       where b.game_id = v_game.id
         and cs.club_id = p_notice.club_id
         and cs.pot = 'social'
         and cs.kind = 'booking'
         and cs.open_sen > 0
         and cs.payer_person_id in (select app.family_of(v_payer))
         and not exists (
           select 1 from app.booking_pay_state(b.id) s where s.state = 'proof_sent'
         )
    );
  end if;

  if p_notice.kind = 'waitlist_offer' then
    return exists (
      select 1 from public.waitlist_offers o
       where o.id = app.try_uuid(split_part(p_notice.dedupe_key, ':', 2))
         and o.status = 'live'
    );
  end if;

  if p_notice.kind = 'waitlist_rush' then
    select * into v_entry
      from public.waitlist_entries e
     where e.id = app.try_uuid(p_notice."values" ->> 'entry_id');
    select * into v_game from public.games where id = p_notice.game_id;
    return coalesce(v_entry.status = 'waiting', false)
       and v_game.status = 'open'
       and v_game.starts_at > now()
       and (app.takeable_spot(
             v_game,
             (select m.favourite_position from public.club_members m
               where m.club_id = v_game.club_id and m.person_id = v_entry.person_id),
             now()
           )).id is not null;
  end if;

  if p_notice.kind not in ('game_reminder', 'game_changed') then
    return true;
  end if;

  select * into v_booking from public.bookings where id = p_notice.booking_id;
  select * into v_game from public.games where id = p_notice.game_id;
  if p_notice.kind = 'game_changed' and p_notice.booking_id is null then
    -- Sent to someone who was waiting: still waiting, or booked since.
    return coalesce(v_game.status <> 'cancelled', false)
       and (
         exists (
           select 1 from public.waitlist_entries e
            where e.game_id = v_game.id and e.person_id = v_payer and e.status = 'waiting'
         )
         or exists (
           select 1 from public.bookings b
            where b.game_id = v_game.id and b.person_id = v_payer and b.status = 'active'
         )
       );
  end if;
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
$function$;

-- ---------------------------------------------------------------------------
-- 12. Functions recreated from their latest definition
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
    when 'handover_offered' then
      v_area := 'bookings';
      v_after_keys := array['handover_id', 'to_person_id'];
    when 'handover_withdrawn', 'handover_declined' then
      v_area := 'bookings';
      v_after_keys := array['handover_id'];
    when 'handover_accepted' then
      v_area := 'bookings';
      v_after_keys := array['handover_id', 'new_booking_id', 'amount_sen'];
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

  -- Hand overs (spec 0011). A waiting offer that would now be to oneself,
  -- or to someone already booked in its game, ends first.
  perform app.end_handovers(array(
    select h.id from public.spot_handovers h
     where h.status = 'waiting'
       and h.to_person_id in (v_keep.id, v_lose.id)
       and (
         h.from_person_id in (v_keep.id, v_lose.id)
         or exists (
           select 1 from public.bookings b
            where b.game_id = h.game_id
              and b.status = 'active'
              and b.person_id in (v_keep.id, v_lose.id)
         )
       )
  ), clock_timestamp());
  for v_row in select id from public.spot_handovers where from_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('spot_handovers', v_row.id, 'from_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.spot_handovers set from_person_id = v_keep.id where from_person_id = v_lose.id;

  for v_row in select id from public.spot_handovers where to_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('spot_handovers', v_row.id, 'to_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.spot_handovers set to_person_id = v_keep.id where to_person_id = v_lose.id;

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

create or replace function app.undo_merge(p_actor app.actor, p_request_id uuid, p_merge_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_waiting_games uuid[];
  v_waiting_game  uuid;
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

  -- Spec 0010: the games either waits in come before every other lock.
  select * into v_merge from public.person_merges where id = p_merge_id;
  perform app.lock_waiting_games(v_merge.winner_person_id, v_merge.loser_person_id);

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
  -- A place taken between the two locks above.
  v_waiting_games := app.lock_waiting_games(v_merge.winner_person_id, v_merge.loser_person_id);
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
      if v_entry ->> 'table' not in (
        'bookings', 'people', 'club_members', 'payment_proofs', 'payment_proof_targets',
        'bank_statements', 'notices', 'waitlist_entries', 'spot_handovers'
      ) then
        raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
      end if;
      -- A notice purged since the merge (90 days) has nothing to move back,
      -- and never blocks the undo.
      if v_entry ->> 'table' = 'notices' and not exists (
        select 1 from public.notices where id = (v_entry ->> 'id')::uuid
      ) then
        continue;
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

  perform app.signal_person(v_keep.id);
  perform app.signal_person(v_lose.id);

  -- Spec 0010: the queues these two were in are looked at again.
  foreach v_waiting_game in array v_waiting_games loop
    perform app.signal_game(v_waiting_game);
    perform app.fill_waitlist(v_waiting_game);
  end loop;

  return app.save_request(
    p_request_id, p_actor, 'undo_merge',
    jsonb_build_object('merge_id', v_merge.id, 'activity_id', v_activity)
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 13. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
revoke execute on function app.check_handover_accepted() from public, anon, authenticated;
revoke execute on function app.end_handovers(uuid[], timestamptz) from public, anon, authenticated;
revoke execute on function app.bookings_end_handovers() from public, anon, authenticated;
revoke execute on function app.bookings_end_handovers_to() from public, anon, authenticated;
revoke execute on function app.games_end_handovers() from public, anon, authenticated;
revoke execute on function app.notify_handover_offered(app.actor, uuid, uuid) from public, anon, authenticated;
revoke execute on function app.notify_handover_answered(app.actor, uuid, uuid) from public, anon, authenticated;
revoke execute on function app.handover_view(uuid, uuid) from public, anon, authenticated;
revoke execute on function api.system_handover_view(uuid, uuid) from public, anon, authenticated;
revoke execute on function app.handovers_waiting_for(uuid) from public, anon, authenticated;
revoke execute on function api.system_handovers_waiting_for(uuid) from public, anon, authenticated;

grant execute on function app.offer_spot(app.actor, uuid, uuid, uuid) to authenticated;
grant execute on function api.offer_spot(uuid, uuid, uuid) to authenticated;
grant execute on function app.withdraw_handover(app.actor, uuid, uuid) to authenticated;
grant execute on function api.withdraw_handover(uuid, uuid) to authenticated;
grant execute on function app.answer_handover(app.actor, uuid, uuid, boolean) to authenticated;
grant execute on function api.answer_handover(uuid, uuid, boolean) to authenticated;
grant execute on function app.handover_view(uuid, uuid) to service_role;
grant execute on function api.system_handover_view(uuid, uuid) to service_role;
grant execute on function app.handovers_waiting_for(uuid) to service_role;
grant execute on function api.system_handovers_waiting_for(uuid) to service_role;
