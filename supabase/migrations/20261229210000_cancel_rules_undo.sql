-- Cancel rules, no shows and credits (spec 0011), build step 7, part two:
-- the undos of AC-28. A no show mark, a let off, a stop, a refund (reason
-- required, as for every money action) and a late drop can be undone. The
-- undo of a late drop is the undo of leaving: it needs the spot free,
-- brings back the full charge with the money already on it (the stop price
-- at most), and removes the late mark; it is refused once the drop was
-- refilled, let off or removed by coming back. Undoing a booking is refused
-- while it is marked as a no show. No show and stop undos work only in the
-- 7 days; a let off undo needs the game open. Cancelling a game and an
-- accepted hand over can not be undone.
--
-- Functions changed here start from their latest definition:
--   app.activity_power, app.undo_activity    20261229130000_waitlist_owner_tools.sql
--   app.activity_undoable                    20261229160000_cancel_rules_late_rules.sql

-- Whether the actor may stop a game (AC-16), as app.require_stop_power asks.
create function app.can_stop(p_actor app.actor, p_club_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_stop_power(p_actor, p_club_id);
  return true;
exception when others then
  return false;
end;
$$;

create or replace function app.activity_power(p_row activity, OUT needed_power text, OUT subject_person_id uuid)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  case
    when p_row.action in ('booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended') then
      needed_power := 'bookings';
      select b.person_id into subject_person_id from public.bookings b where b.id = p_row.booking_id;
    -- Spec 0011: a no show mark is the bookings power's, a let off the
    -- payments power's, both over the person. A stop is checked on its own
    -- (app.require_stop_power), so it names the games power and nobody.
    when p_row.action = 'no_show_marked' then
      needed_power := 'bookings';
      select b.person_id into subject_person_id from public.bookings b where b.id = p_row.booking_id;
    when p_row.action = 'charge_let_off' then
      needed_power := 'payments';
      select b.person_id into subject_person_id from public.bookings b where b.id = p_row.booking_id;
    when p_row.action = 'game_stopped' then
      needed_power := 'games';
    when p_row.action = 'waitlist_removed' then
      needed_power := 'bookings';
      select e.person_id into subject_person_id
        from public.waitlist_entries e
       where e.id = app.try_uuid(p_row.before ->> 'entry_id');
    when p_row.action = 'charge_added' then
      needed_power := 'payments';
      select c.person_id into subject_person_id from public.charges c where c.id = p_row.charge_id;
    when p_row.action = 'payment_recorded' then
      select case when p.method = 'cash' then 'cash' else 'payments' end, p.payer_person_id
        into needed_power, subject_person_id
        from public.payments p
       where p.id = p_row.payment_id;
    when p_row.action in ('proof_approved', 'proof_rejected') then
      needed_power := 'payments';
      select pp.person_id into subject_person_id
        from public.payment_proofs pp
       where pp.id = app.try_uuid(p_row.after ->> 'proof_id');
    when p_row.action = 'cash_recorded' then
      needed_power := 'cash';
      select p.payer_person_id into subject_person_id
        from public.payments p
       where p.id = p_row.payment_id;
    when p_row.action in ('role_changed', 'powers_changed', 'cash_handed_over') then
      needed_power := 'owner';
    else
      needed_power := null;
  end case;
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
       'waitlist_removed', 'no_show_marked', 'charge_let_off', 'game_stopped'
     )
     or p_row.actor_kind <> 'person'
     or p_row.imported then
    return false;
  end if;
  if exists (select 1 from public.activity u where u.undoes_activity_id = p_row.id) then
    return false;
  end if;

  -- Spec 0011 AC-28: a stop, for who may stop, in the 7 days, at the price
  -- it set.
  if p_row.action = 'game_stopped' then
    select * into v_game from public.games g where g.id = p_row.game_id;
    return app.can_stop(p_actor, p_row.club_id)
       and v_game.status = 'open'
       and now() >= v_game.starts_at
       and now() < v_game.starts_at + interval '7 days'
       and v_game.stopped_price_sen is not distinct from (p_row.after ->> 'stopped_price_sen')::integer;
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
  -- Spec 0011 AC-28: a no show mark in the 7 days; a let off while the game is open.
  if p_row.action in ('no_show_marked', 'charge_let_off') then
    select * into v_game from public.games g where g.id = p_row.game_id;
    if v_game.id is null or v_game.status <> 'open' then
      return false;
    end if;
    if p_row.action = 'no_show_marked'
       and (now() < v_game.starts_at or now() >= v_game.starts_at + interval '7 days') then
      return false;
    end if;
    return app.resolve_person((select b.person_id from public.bookings b where b.id = p_row.booking_id))
           is distinct from p_actor.person_id;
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

create or replace function app.undo_activity(p_actor app.actor, p_request_id uuid, p_activity_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_late     boolean;
  v_full     integer;
  v_restore  integer;
  v_stop     jsonb;
  v_each     uuid;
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
       'proof_approved', 'proof_rejected', 'cash_recorded', 'cash_handed_over',
       'waitlist_removed', 'no_show_marked', 'charge_let_off', 'game_stopped'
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
  if v_row.action = 'game_stopped' then
    -- Spec 0011: as for a stop, games and payments (checked per person below).
    perform app.require_stop_power(p_actor, v_club);
  elsif v_power.needed_power = 'owner' then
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
  elsif v_row.action in ('no_show_marked', 'charge_let_off', 'game_stopped') then
    -- Spec 0011. The subject locks: the game, then its bookings in id order
    -- (a stop) or the one booking.
    v_game := app.lock_game(v_row.game_id);
    v_now := clock_timestamp();
    if v_row.action = 'game_stopped' then
      perform 1 from public.bookings b where b.game_id = v_game.id order by b.id for update;
    else
      select * into v_booking from public.bookings b where b.id = v_row.booking_id for update;
    end if;
  elsif v_row.action = 'waitlist_removed' then
    -- The subject lock: the game.
    v_game := app.lock_game(v_row.game_id);
    v_now := clock_timestamp();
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
      -- the add made stays as a person and member. Not while it is marked
      -- as a no show (spec 0011 AC-28).
      if v_booking.status <> 'active' or v_slot <> (v_row.after ->> 'slot_no')::integer
         or v_booking.no_show_at is not null then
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
      perform app.pass_on_opening(v_game, v_booking.spot_id, v_spot, v_now);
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
      -- Spec 0011 AC-28: a late drop can come back only while it still
      -- owes its own charge: not once refilled, let off or ended by coming
      -- back.
      v_late := coalesce((v_row.after ->> 'late')::boolean, false);
      if v_late and (
           v_booking.late_drop_at is null
           or v_booking.refilled_by_booking_id is not null
           or v_booking.let_off_sen is not null
         ) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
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
      -- A late drop owes the full charge it had before the drop: before a
      -- "part" cut, else before a stop, else its live charge (spec 0011).
      if v_late then
        v_full := coalesce(
          (select c.amount_sen
             from public.charges r
             join public.charges c on c.id = r.reverses_charge_id
            where r.booking_id = v_booking.id and r.reason = 'late_drop'
            order by r.created_at desc, r.id desc
            limit 1),
          v_booking.owed_before_stop_sen,
          (select c.amount_sen from public.charges c where c.id = app.live_charge_id(v_booking.id)),
          0
        );
      else
        v_full := case
          when v_row.after ? 'reversed_charge_id' then (v_row.after ->> 'amount_sen')::integer
          else 0
        end;
      end if;
      -- On a stopped game it comes back at the stop price at most.
      v_amount := case
        when v_game.stopped_at is not null then least(v_full, v_game.stopped_price_sen)
        else v_full
      end;
      -- The old free leaving time comes back too, and the booking frees no
      -- late dropper (spec 0011 AC-6).
      select * into v_placed
        from app.place_booking(
          p_actor, v_game, v_spot, v_person,
          case when v_late then 0 else v_amount end,
          v_booking.free_until, false
        );
      if v_late then
        -- The old charge, with the money already on it, moves to the new
        -- booking, and the late mark goes.
        update public.bookings
           set late_drop_at = null, late_rule = null, owed_before_stop_sen = null
         where id = v_booking.id;
        perform app.set_booking_charge(p_actor, v_booking.id, v_amount, 'undo', v_placed.booking_id);
      end if;
      if v_game.stopped_at is not null and v_full > v_amount then
        update public.bookings set owed_before_stop_sen = v_full where id = v_placed.booking_id;
      end if;
      perform app.end_waiting_as_booked(
        v_game.id, v_person, v_placed.booking_id, v_spot.id, 'app', v_now
      );
      v_target_booking := v_placed.booking_id;
      v_target_charge := app.live_charge_id(v_placed.booking_id);
      v_before := jsonb_build_object('booking_id', v_booking.id, 'status', v_booking.status);
      v_after := jsonb_strip_nulls(jsonb_build_object(
        'slot_no', v_spot.slot_no,
        'status', 'active',
        'new_booking_id', v_placed.booking_id,
        'new_charge_id', v_target_charge,
        'amount_sen', nullif(v_amount, 0)
      ));

    when 'no_show_marked' then
      -- Spec 0011 AC-28: the mark is taken off, as clear_no_show does. A
      -- charge this mark let off comes back, at the stop price at most.
      perform app.require_mark_window(v_game, v_now);
      if app.resolve_person(v_booking.person_id) = p_actor.person_id then
        raise exception using errcode = 'P0001', message = 'own_mark_not_allowed';
      end if;
      if v_booking.status <> 'active' or v_booking.no_show_at is null or exists (
        select 1 from public.activity a
         where a.booking_id = v_booking.id
           and a.action in ('no_show_marked', 'no_show_cleared')
           and a.created_at > v_row.created_at
      ) then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      if v_row.after ? 'let_off_sen' and v_booking.let_off_sen is not null then
        perform app.require_power(p_actor, v_club, 'payments', v_booking.person_id);
        v_restore := v_booking.let_off_sen;
        if v_game.stopped_at is not null then
          v_restore := least(v_restore, v_game.stopped_price_sen);
        end if;
        update public.bookings
           set let_off_sen = null,
               owed_before_stop_sen = case when v_game.stopped_at is not null
                                           then v_booking.let_off_sen end
         where id = v_booking.id;
        if v_restore > 0 then
          perform app.set_booking_charge(p_actor, v_booking.id, v_restore, 'undo');
        end if;
      end if;
      update public.bookings
         set no_show_at = null, no_show_by_person_id = null
       where id = v_booking.id;
      perform app.signal_payments(v_club);
      v_target_booking := v_booking.id;
      v_target_charge := app.live_charge_id(v_booking.id);
      v_before := jsonb_build_object('no_show', true);
      v_after := jsonb_strip_nulls(jsonb_build_object(
        'no_show', false, 'restored_sen', v_restore
      ));

    when 'charge_let_off' then
      -- Spec 0011 AC-28: the charge this let off reversed comes back, at
      -- the stop price at most, while the game is open.
      if v_game.status <> 'open' then
        raise exception using errcode = 'P0001', message = 'game_not_open';
      end if;
      if v_booking.let_off_sen is distinct from (v_row.after ->> 'let_off_sen')::integer
         or app.live_charge_id(v_booking.id) is not null then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      v_restore := v_booking.let_off_sen;
      if v_game.stopped_at is not null then
        v_restore := least(v_restore, v_game.stopped_price_sen);
      end if;
      update public.bookings
         set let_off_sen = null,
             owed_before_stop_sen = case when v_game.stopped_at is not null
                                         then v_booking.let_off_sen end
       where id = v_booking.id;
      if v_restore > 0 then
        perform app.set_booking_charge(p_actor, v_booking.id, v_restore, 'undo');
      end if;
      perform app.signal_payments(v_club);
      v_target_booking := v_booking.id;
      v_target_charge := app.live_charge_id(v_booking.id);
      v_before := jsonb_build_object('let_off_sen', v_booking.let_off_sen);
      v_after := jsonb_build_object('restored_sen', v_restore);

    when 'game_stopped' then
      -- Spec 0011 AC-28: the price goes back to the one before this stop,
      -- or to no stop, in the 7 days, while the price is still this one.
      perform app.require_mark_window(v_game, v_now);
      if v_game.stopped_price_sen is distinct from (v_row.after ->> 'stopped_price_sen')::integer then
        raise exception using errcode = 'P0001', message = 'undo_changed_since';
      end if;
      v_stop := app.apply_stop_price(
        p_actor, v_game, (v_row.before ->> 'stopped_price_sen')::integer
      );
      if not app.is_active_owner(p_actor, v_club) then
        for v_each in
          select distinct (x.e ->> 'person_id')::uuid from jsonb_array_elements(v_stop -> 'changes') x (e)
        loop
          perform app.require_power(p_actor, v_club, 'payments', v_each);
        end loop;
      end if;
      update public.games
         set stopped_at = case when v_row.before ? 'stopped_price_sen' then stopped_at end,
             stopped_price_sen = (v_row.before ->> 'stopped_price_sen')::integer,
             version = version + 1
       where id = v_game.id;
      perform app.signal_payments(v_club);
      v_before := jsonb_build_object('stopped_price_sen', v_game.stopped_price_sen);
      v_after := jsonb_strip_nulls(jsonb_build_object(
        'stopped_price_sen', (v_row.before ->> 'stopped_price_sen')::integer,
        'changed_count', jsonb_array_length(v_stop -> 'changes')
      ));

    when 'waitlist_removed' then
      -- Back in the queue, near where they were (spec 0010 AC-24).
      v_slot := app.restore_waiting(v_game, v_row.before, v_now);
      v_before := jsonb_build_object('status', 'removed');
      v_after := jsonb_build_object('status', 'waiting', 'rank', v_slot);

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

  -- Spec 0009 AC-2: an undo that ends, restores or moves a booking sends
  -- what the matching forward action sends, after the undo row.
  case v_row.action
    when 'booking_placed' then
      perform app.notify_booking_removed(p_actor, v_booking.id, v_undo);
    when 'booking_moved' then
      perform app.notify_booking_moved(p_actor, v_booking.id, v_undo, v_slot);
    when 'booking_swapped' then
      perform app.notify_booking_moved(p_actor, v_booking.id, v_undo, v_slot);
      perform app.notify_booking_moved(p_actor, v_other.id, v_undo, v_other_slot);
    when 'booking_ended' then
      perform app.notify_booking_received(p_actor, v_placed.booking_id, v_undo);
    when 'waitlist_removed' then
      -- No new message, and one not sent yet has nothing left to say.
      update public.notices
         set whatsapp_status = 'not_needed', status_at = now()
       where club_id = v_club
         and dedupe_key = 'waitlist_removed:' || v_row.id::text
         and whatsapp_status = 'waiting';
    else
      null;
  end case;

  -- Spec 0010 AC-23: an undo wins over a live offer on the spot it needs. Then
  -- whatever this freed goes to the waitlist, in this transaction.
  if v_spot.id is not null then
    perform app.take_back_offer(v_spot.id, v_now);
  end if;
  if v_game.id is not null then
    perform app.fill_waitlist(v_game.id);
  end if;

  return app.save_request(
    p_request_id, p_actor, 'undo_activity',
    jsonb_build_object('undo_activity_id', v_undo, 'activity_id', v_row.id)
  );
end;
$function$;

revoke execute on function app.can_stop(app.actor, uuid) from public, anon, authenticated;
