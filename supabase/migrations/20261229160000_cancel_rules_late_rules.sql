-- Cancel rules, no shows and credits (spec 0011), build step 2: late rules.
-- Under "free if refilled" a late drop stops owing once someone new books
-- the game and keeps the booking past its own free time. A late dropper who
-- is booked again in the same game comes back: the drop and its charge go.
-- The admin's Remove can mark a late drop, every game carries its own
-- cutoff, and the owner sets the club's cancel rules.
--
-- Functions changed here start from their latest definition:
--   app.record_activity, app.book_person     20261229100000_waitlist.sql
--   app.admin_add_booking,
--   app.activity_undoable                    20261229130000_waitlist_owner_tools.sql
--   app.tick, app.update_game,
--   app.admin_remove_booking                 20261229110000_waitlist_every_spot.sql
--   app.create_game, app.game_columns        20261227150000_pay_timing_limits.sql
--   app.series_from_game                     20261225120000_pitch_booking.sql
--   app.open_series_games                    20261228140000_notice_booking_game.sql
--   app.game_pay_board                       20261229150000_cancel_rules_leaving.sql

-- ---------------------------------------------------------------------------
-- 1. The new activity actions (spec 0007)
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
  'late_drop_refilled', 'cancel_settings_changed'
));

-- ---------------------------------------------------------------------------
-- 2. Coming back and refills (AC-6, AC-7)
-- ---------------------------------------------------------------------------

-- A running hold: set, and the booking still unpaid or rejected (spec 0008).
create function app.has_running_hold(p_booking_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.bookings b
     where b.id = p_booking_id and b.hold_until is not null
  ) and (select s.state from app.booking_pay_state(p_booking_id) s) in ('unpaid', 'rejected');
$$;

-- AC-7: a late dropper of this game who is booked in it again, with no
-- running hold on the new booking, comes back. The late marks go, the old
-- charge is reversed, and the new booking frees nobody else. Pass a person
-- to settle only them (the booking paths), or none for the whole game (the
-- sweep). The caller holds the game lock.
create function app.settle_come_back(
  p_game      public.games,
  p_person_id uuid,
  p_now       timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_drop     record;
  v_charge   public.charges;
  v_activity uuid;
  v_count    integer := 0;
begin
  for v_drop in
    select d.*, nb.id as new_booking_id
      from public.bookings d
      join public.bookings nb
        on nb.game_id = d.game_id
       and nb.status = 'active'
       and app.resolve_person(nb.person_id) = app.resolve_person(d.person_id)
     where d.game_id = p_game.id
       and d.late_drop_at is not null
       and d.refilled_by_booking_id is null
       and (p_person_id is null
            or app.resolve_person(d.person_id) = app.resolve_person(p_person_id))
       and not app.has_running_hold(nb.id)
     order by d.late_drop_at, d.id
       for update of d
  loop
    select * into v_charge from public.charges c where c.id = app.live_charge_id(v_drop.id);
    update public.bookings
       set late_drop_at = null, late_rule = null
     where id = v_drop.id;
    update public.bookings set counts_as_refill = false where id = v_drop.new_booking_id;
    if v_charge.id is not null then
      perform app.reverse_charge(app.system_actor(), v_charge.id, 'came_back');
    end if;
    v_activity := app.record_activity(
      app.system_actor(), p_game.club_id, 'late_drop_refilled', null, p_game.id, v_drop.id,
      null, v_charge.id, null,
      '{}'::jsonb,
      jsonb_build_object(
        'by_booking_id', v_drop.new_booking_id,
        'amount_sen', coalesce(v_charge.amount_sen, 0),
        'came_back', true
      ),
      null, array[v_drop.person_id]
    );
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    perform app.signal_payments(p_game.club_id);
  end if;
  return v_count;
end;
$$;

-- AC-6 and AC-7 for one game: first everyone who came back, then the
-- refills. Under "free if refilled" each new booking frees one late dropper,
-- the earliest drop first, once it is active, past its own free time, with
-- no running hold, and made after the drop by someone who was not booked in
-- the game at that moment. A handed over booking, one put back by an undo
-- and one that brought back a late dropper never count. The caller holds
-- the game lock. Returns how many drops it settled.
create function app.settle_late_drops(p_game public.games, p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count    integer;
  v_drop     public.bookings;
  v_by       public.bookings;
  v_charge   public.charges;
  v_activity uuid;
begin
  v_count := app.settle_come_back(p_game, null, p_now);

  for v_drop in
    select d.*
      from public.bookings d
     where d.game_id = p_game.id
       and d.late_drop_at is not null
       and d.late_rule = 'free_if_refilled'
       and d.refilled_by_booking_id is null
       and app.live_charge_id(d.id) is not null
     order by d.late_drop_at, d.id
       for update
  loop
    select nb.* into v_by
      from public.bookings nb
     where nb.game_id = p_game.id
       and nb.status = 'active'
       and nb.counts_as_refill
       and nb.created_at > v_drop.late_drop_at
       and nb.free_until <= p_now
       and not app.has_running_hold(nb.id)
       and app.resolve_person(nb.person_id) <> app.resolve_person(v_drop.person_id)
       and not exists (
         select 1 from public.bookings used where used.refilled_by_booking_id = nb.id
       )
       -- Its person was not booked in the game when the drop happened.
       and not exists (
         select 1 from public.bookings ob
          where ob.game_id = p_game.id
            and app.resolve_person(ob.person_id) = app.resolve_person(nb.person_id)
            and ob.created_at <= v_drop.late_drop_at
            and (ob.ended_at is null or ob.ended_at > v_drop.late_drop_at)
       )
     order by nb.created_at, nb.id
     limit 1
       for update;
    exit when v_by.id is null;

    select * into v_charge from public.charges c where c.id = app.live_charge_id(v_drop.id);
    update public.bookings set refilled_by_booking_id = v_by.id where id = v_drop.id;
    perform app.reverse_charge(app.system_actor(), v_charge.id, 'late_drop_refilled');
    v_activity := app.record_activity(
      app.system_actor(), p_game.club_id, 'late_drop_refilled', null, p_game.id, v_drop.id,
      null, v_charge.id, null,
      '{}'::jsonb,
      jsonb_build_object('by_booking_id', v_by.id, 'amount_sen', v_charge.amount_sen),
      null, array[v_drop.person_id]
    );
    v_count := v_count + 1;
    v_by := null;
  end loop;

  if v_count > 0 then
    perform app.signal_game(p_game.id);
    perform app.signal_payments(p_game.club_id);
  end if;
  return v_count;
end;
$$;

-- The minute sweep (AC-6, AC-7): open games with a drop still to settle,
-- until an hour after they end. One block per game, and a game someone else
-- holds is skipped for a minute, never waited for (spec 0010).
create function app.late_drop_sweep(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id   uuid;
  v_game public.games;
begin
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
-- 3. The admin's Remove can mark a late drop (AC-8)
-- ---------------------------------------------------------------------------
drop function api.admin_remove_booking(uuid, uuid);
drop function app.admin_remove_booking(app.actor, uuid, uuid);

-- Before kickoff, "They dropped late" on works exactly like the player's own
-- late drop and the booking ends as cancelled; it is refused with
-- invalid_input while the player still has free time or a free hold. Off
-- removes them free, as before.
create function app.admin_remove_booking(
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
  if v_late then
    if v_game.starts_at <= v_now then
      raise exception using errcode = 'P0001', message = 'game_started';
    end if;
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

create function api.admin_remove_booking(
  request_id   uuid,
  booking_id   uuid,
  dropped_late boolean default false
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.admin_remove_booking(app.current_actor(), request_id, booking_id, dropped_late);
$$;

-- ---------------------------------------------------------------------------
-- 4. The club's cancel rules (AC-5, AC-32)
-- ---------------------------------------------------------------------------
-- Only the owner changes them. A change applies to later games and later
-- drops: no existing game, series or drop changes.
create function app.save_cancel_settings(
  p_actor             app.actor,
  p_request_id        uuid,
  p_cancel_hours      integer,
  p_late_rule         text,
  p_late_part_percent integer,
  p_hand_over_on      boolean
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
  v_new      public.clubs;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'save_cancel_settings');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  perform app.require_owner(p_actor, v_club);
  if p_cancel_hours is null or p_cancel_hours not between 0 and 168
     or p_late_rule is null or p_late_rule not in ('full', 'part', 'free_if_refilled')
     or p_late_part_percent is null or p_late_part_percent not between 1 and 99
     or p_hand_over_on is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_old from public.clubs where id = v_club for update;
  update public.clubs
     set cancel_hours = p_cancel_hours,
         late_rule = p_late_rule,
         late_part_percent = p_late_part_percent,
         hand_over_on = p_hand_over_on
   where id = v_club
  returning * into v_new;

  if (v_old.cancel_hours, v_old.late_rule, v_old.late_part_percent, v_old.hand_over_on)
     is distinct from
     (v_new.cancel_hours, v_new.late_rule, v_new.late_part_percent, v_new.hand_over_on) then
    v_activity := app.record_activity(
      p_actor, v_club, 'cancel_settings_changed', p_request_id, null, null, null, null, null,
      jsonb_build_object(
        'cancel_hours', v_old.cancel_hours, 'late_rule', v_old.late_rule,
        'late_part_percent', v_old.late_part_percent, 'hand_over_on', v_old.hand_over_on
      ),
      jsonb_build_object(
        'cancel_hours', v_new.cancel_hours, 'late_rule', v_new.late_rule,
        'late_part_percent', v_new.late_part_percent, 'hand_over_on', v_new.hand_over_on
      ),
      null, '{}'::uuid[]
    );
  end if;

  return app.save_request(
    p_request_id, p_actor, 'save_cancel_settings',
    jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

create function api.save_cancel_settings(
  request_id        uuid,
  cancel_hours      integer,
  late_rule         text,
  late_part_percent integer,
  hand_over_on      boolean
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.save_cancel_settings(
    app.current_actor(), request_id, cancel_hours, late_rule, late_part_percent, hand_over_on
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. The cutoff on every game and series (AC-1). The wrappers change
-- signature, so the old ones go first, then the app functions they call.
-- ---------------------------------------------------------------------------
drop function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer,
  integer, text, text, integer
);
drop function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text, text, integer
);
drop function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean,
  text, boolean, integer, text, integer
);
drop function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer,
  integer, boolean, text, text, boolean, integer, text, integer
);

-- ---------------------------------------------------------------------------
-- 6. Functions recreated from their latest definition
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

create or replace function app.book_person(
  p_actor app.actor, p_game public.games, p_spot public.spots, p_person_id uuid,
  p_request_id uuid, p_via text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now      timestamptz := clock_timestamp();
  v_placed   record;
  v_waited   boolean;
  v_activity uuid;
  v_notice   uuid;
begin
  select * into v_placed from app.place_booking(p_actor, p_game, p_spot, p_person_id);
  -- Pay first: a booking still unpaid after the charge and any credit gets
  -- a hold that never runs past kickoff (spec 0008, AC-31).
  if p_game.payment_timing = 'first'
     and v_placed.charge_id is not null
     and (select s.state from app.booking_pay_state(v_placed.booking_id) s) = 'unpaid' then
    perform app.start_hold(
      v_placed.booking_id,
      least(v_now + make_interval(mins => p_game.hold_minutes), p_game.starts_at)
    );
  end if;
  -- Spec 0011 AC-7: a late dropper booked again comes back.
  perform app.settle_come_back(p_game, p_person_id, v_now);
  v_waited := app.end_waiting_as_booked(
    p_game.id, p_person_id, v_placed.booking_id, p_spot.id, p_via, v_now
  );
  perform app.signal_game(p_game.id);

  v_activity := app.record_activity(
    p_actor, p_game.club_id, 'booking_placed', p_request_id, p_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', p_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen,
      'from_waitlist', case when v_waited then true end
    )) || jsonb_build_object('walk_up_created', false),
    null, array[p_person_id]
  );

  -- Spec 0009 AC-1: after the activity row, in the same transaction.
  v_notice := app.notify_booking_received(
    p_actor, v_placed.booking_id, v_activity, p_via = 'whatsapp'
  );

  return jsonb_build_object(
    'booking_id', v_placed.booking_id, 'slot_no', p_spot.slot_no,
    'activity_id', v_activity, 'notice_id', v_notice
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
     or p_row.imported
     -- Undoing a late drop comes with its own rules (spec 0011 AC-28).
     or coalesce((p_row.after ->> 'late')::boolean, false) then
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

create or replace function app.tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- 3. Notices (spec 0009): the sweep. An error here is logged and never
  -- stops the rest of the tick.
  begin
    perform app.notice_sweep(now());
  exception when others then
    raise warning 'app.notice_sweep failed: %', sqlerrm;
  end;

  -- 4. The waitlist (spec 0010), in its own block for the same reason.
  begin
    perform app.waitlist_sweep(now());
  exception when others then
    raise warning 'app.waitlist_sweep failed: %', sqlerrm;
  end;

  -- 4b. Late drops (spec 0011): refills and coming back, in its own block.
  begin
    perform app.late_drop_sweep(now());
  exception when others then
    raise warning 'app.late_drop_sweep failed: %', sqlerrm;
  end;

  -- 5. Work that touches the outside world: wake the app, which claims it.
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
$function$;

create or replace function app.game_columns()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'price_sen', 'starts_at', 'duration_minutes', 'field_id', 'players_per_side',
    'formation', 'player_limit', 'field_cost_sen', 'positions_matter', 'name',
    'keepers_open_hours', 'payment_timing', 'hold_minutes',
    'cancel_hours'
  ];
$$;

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
  p_hold_minutes       integer,
  -- Empty: the club's cancel hours (spec 0011, AC-1).
  p_cancel_hours       integer default null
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
  if p_cancel_hours is not null and p_cancel_hours not between 0 and 168 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select time_zone into v_time_zone from public.clubs where id = v_field.club_id;
  v_starts_at := v_local at time zone v_time_zone;
  if v_starts_at <= now() then
    raise exception using errcode = 'P0001', message = 'start_in_past';
  end if;

  insert into public.games (
    club_id, field_id, starts_at, duration_minutes, players_per_side, formation,
    price_sen, player_limit, field_cost_sen, positions_matter, name, keepers_open_hours,
    payment_timing, hold_minutes, cancel_hours
  ) values (
    v_field.club_id, p_field_id, v_starts_at, p_duration_minutes, p_players_per_side, p_formation,
    p_price_sen, p_player_limit, p_field_cost_sen, p_positions_matter,
    nullif(btrim(coalesce(p_name, '')), ''), p_keepers_open_hours,
    p_payment_timing, p_hold_minutes,
    coalesce(p_cancel_hours, (select c.cancel_hours from public.clubs c where c.id = v_field.club_id))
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

create or replace function app.update_game(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_expected_version integer, p_field_id uuid, p_local_date text, p_local_start text, p_duration_minutes integer, p_players_per_side integer, p_formation text, p_player_limit integer, p_price_sen integer, p_field_cost_sen integer, p_positions_matter boolean, p_name text, p_apply_to text, p_repeat_weekly boolean, p_keepers_open_hours integer, p_payment_timing text, p_hold_minutes integer, p_cancel_hours integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- Empty keeps the game's cutoff (spec 0011, AC-1).
  if p_cancel_hours is not null and p_cancel_hours not between 0 and 168 then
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
         payment_timing = p_payment_timing,
         hold_minutes = p_hold_minutes,
         cancel_hours = coalesce(p_cancel_hours, cancel_hours),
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

  -- Spec 0011 AC-19: changing only the cutoff can make free time later,
  -- never earlier.
  if v_game.cancel_hours <> v_old.cancel_hours then
    update public.bookings b
       set free_until = least(
             v_game.starts_at,
             greatest(b.free_until, v_game.starts_at - make_interval(hours => v_game.cancel_hours))
           )
     where b.game_id = p_game_id and b.status = 'active';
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
           keepers_open_hours = p_keepers_open_hours,
           cancel_hours = v_game.cancel_hours
     where id = v_series.id
       and (name, field_id, weekday, start_time, duration_minutes, players_per_side, formation,
            player_limit, price_sen, field_cost_sen, positions_matter, keepers_open_hours,
            cancel_hours)
           is distinct from
           (v_name, p_field_id, extract(isodow from v_local)::smallint, v_local::time,
            p_duration_minutes, p_players_per_side, p_formation, p_player_limit, p_price_sen,
            p_field_cost_sen, p_positions_matter, p_keepers_open_hours, v_game.cancel_hours);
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

  -- Spec 0009 AC-3: after the activity row, gathered per booking.
  perform app.notify_game_changed(p_actor, v_old, v_game, v_activity);

  -- Spec 0010: offers and held messages follow the new details, then the
  -- free spots are looked at again.
  perform app.refresh_offers(v_old, v_game, clock_timestamp());
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'update_game',
    jsonb_build_object('game_id', p_game_id, 'version', v_game.version, 'activity_id', v_activity)
  );
end;
$function$;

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
    keepers_open_hours, cancel_hours
  ) values (
    p_game.club_id, p_game.name, p_game.field_id,
    extract(isodow from v_local)::smallint, v_local::time, p_game.duration_minutes,
    p_game.players_per_side, p_game.formation, p_game.player_limit,
    p_game.price_sen, p_game.field_cost_sen, p_game.positions_matter,
    p_game.keepers_open_hours, p_game.cancel_hours
  )
  returning id into v_series_id;
  update public.games set series_id = v_series_id where id = p_game.id;
  return v_series_id;
end;
$$;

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
        keepers_open_hours, cancel_hours
      ) values (
        v_series.club_id, v_series.field_id, v_starts_at, v_series.duration_minutes,
        v_series.players_per_side, v_series.formation, v_series.price_sen,
        v_series.player_limit, v_series.field_cost_sen, v_series.positions_matter,
        v_series.name, v_series.id, v_series.keepers_open_hours, v_series.cancel_hours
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
        -- Spec 0009 AC-6: tell who played this series lately.
        perform app.notify_next_game_open(v_game_id);
      end if;
    exception when others then
      raise warning 'app.open_series_games: series % failed: %', v_id, sqlerrm;
    end;
  end loop;
end;
$$;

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
             b.late_drop_at, b.refilled_by_booking_id,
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


-- The game wrappers, now that the functions they call exist.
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
  hold_minutes       integer default null,
  -- Empty means the club's cancel hours (spec 0011, AC-1).
  cancel_hours       integer default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.create_game(
    app.current_actor(), request_id, field_id, local_date, local_start, duration_minutes,
    players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter,
    name, repeat_weekly, keepers_open_hours, payment_timing, hold_minutes, cancel_hours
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
  hold_minutes       integer default null,
  -- Empty keeps the game's cutoff (spec 0011, AC-1).
  cancel_hours       integer default null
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
    payment_timing, hold_minutes, cancel_hours
  );
$$;


-- ---------------------------------------------------------------------------
-- 7. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
grant execute on function app.admin_remove_booking(app.actor, uuid, uuid, boolean) to authenticated;
grant execute on function api.admin_remove_booking(uuid, uuid, boolean) to authenticated;
grant execute on function app.save_cancel_settings(app.actor, uuid, integer, text, integer, boolean)
  to authenticated;
grant execute on function api.save_cancel_settings(uuid, integer, text, integer, boolean)
  to authenticated;
grant execute on function app.create_game(
  app.actor, uuid, uuid, text, text, integer, integer, text, integer, integer, integer, boolean,
  text, boolean, integer, text, integer, integer
) to authenticated;
grant execute on function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer,
  integer, boolean, text, text, boolean, integer, text, integer, integer
) to authenticated;
grant execute on function api.create_game(
  uuid, uuid, text, text, integer, integer, text, integer, integer, boolean, boolean, integer,
  integer, text, text, integer, integer
) to authenticated;
grant execute on function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text, text, integer, integer
) to authenticated;
