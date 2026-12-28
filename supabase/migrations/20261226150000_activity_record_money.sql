-- Activity record and undo (spec 0007), build step 4: money records itself
-- and a person's money change can be undone with a reason.
--   1. system_add_charge, system_record_payment, system_reverse_charge and
--      system_reverse_payment record charge_added, payment_recorded,
--      charge_reversed and payment_reversed, and return activity_id
--   2. Undo, now with the money branches (AC-8)
-- Each function starts from its latest definition: the four system writes
-- from 20261221123937_core_money.sql and 20261221124545_money_corrections.sql,
-- undo_activity from 20261226140000_activity_record_owner.sql. Money moved
-- inside a booking write (the charge on booking, the reversal on leave) stays
-- part of that booking's row: add_charge, reverse_charge and reverse_payment
-- are inner helpers and never record. Today only the system writes money, so
-- every money row is a system row and none is undoable yet; feature 8 adds
-- person money writes, which record the same actions.

-- ---------------------------------------------------------------------------
-- 1. The system money writes record themselves (AC-1)
-- ---------------------------------------------------------------------------
create or replace function app.system_add_charge(
  p_actor      app.actor,
  p_request_id uuid,
  p_club_id    uuid,
  p_person_id  uuid,
  p_pot        text,
  p_kind       text,
  p_amount_sen integer,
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
  v_id       uuid;
  v_open     bigint;
  v_charge   public.charges;
  v_game_id  uuid;
  v_activity uuid;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'system_add_charge');
  if v_result is not null then
    return v_result;
  end if;

  v_id := app.add_charge(
    p_actor, p_club_id, p_person_id, p_pot, p_kind, p_amount_sen, p_booking_id, p_reason
  );
  select open_sen into v_open from public.charge_states where charge_id = v_id;
  select * into v_charge from public.charges where id = v_id;
  if v_charge.booking_id is not null then
    select game_id into v_game_id from public.bookings where id = v_charge.booking_id;
  end if;

  v_activity := app.record_activity(
    p_actor, v_charge.club_id, 'charge_added', p_request_id, v_game_id, v_charge.booking_id,
    null, v_id, null,
    '{}'::jsonb,
    jsonb_build_object(
      'amount_sen', v_charge.amount_sen,
      'pot', v_charge.pot,
      'kind', v_charge.kind,
      'person_id', v_charge.person_id,
      'payer_person_id', v_charge.payer_person_id
    ),
    null, array[v_charge.person_id, v_charge.payer_person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'system_add_charge',
    jsonb_build_object('charge_id', v_id, 'open_sen', v_open, 'activity_id', v_activity)
  );
end;
$$;

-- charge_ids names the charges this payment covered (its own allocation
-- rows, named and automatic), oldest first. A refund covers none.
create or replace function app.system_record_payment(
  p_actor                 app.actor,
  p_request_id            uuid,
  p_club_id               uuid,
  p_payer_person_id       uuid,
  p_direction             text,
  p_method                text,
  p_amount_sen            integer,
  p_received_by_person_id uuid,
  p_received_at           timestamptz,
  p_note                  text,
  p_charge_ids            uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_id       uuid;
  v_state    public.payment_states;
  v_payment  public.payments;
  v_covered  uuid[];
  v_activity uuid;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'system_record_payment');
  if v_result is not null then
    return v_result;
  end if;

  v_id := app.record_payment(
    p_actor, p_club_id, p_payer_person_id, p_direction, p_method, p_amount_sen,
    p_received_by_person_id, p_received_at, p_note, p_charge_ids
  );
  select * into v_state from public.payment_states where payment_id = v_id;
  select * into v_payment from public.payments where id = v_id;
  select coalesce(array_agg(covered.charge_id order by covered.first_at, covered.charge_id), '{}')
    into v_covered
    from (
      select a.charge_id, min(a.created_at) as first_at
        from public.allocations a
       where a.payment_id = v_id
       group by a.charge_id
    ) covered;

  v_activity := app.record_activity(
    p_actor, v_payment.club_id, 'payment_recorded', p_request_id, null, null, null, null, v_id,
    '{}'::jsonb,
    jsonb_build_object(
      'direction', v_payment.direction,
      'method', v_payment.method,
      'amount_sen', v_payment.amount_sen,
      'charge_ids', to_jsonb(v_covered)
    ),
    null, array[v_payment.payer_person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'system_record_payment',
    jsonb_build_object(
      'payment_id', v_id,
      'allocated_sen', v_state.allocated_sen,
      'unused_sen', v_state.unused_sen,
      'activity_id', v_activity
    )
  );
end;
$$;

-- released_sen is the money the release rows of this step freed. It is read
-- under the club's money lock, just before the helper writes them. The row
-- names the reversal charge; reverses_charge_id names the charge reversed.
create or replace function app.system_reverse_charge(
  p_actor      app.actor,
  p_request_id uuid,
  p_charge_id  uuid,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club_id  uuid;
  v_released bigint;
  v_id       uuid;
  v_charge   public.charges;
  v_game_id  uuid;
  v_activity uuid;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'system_reverse_charge');
  if v_result is not null then
    return v_result;
  end if;

  select club_id into v_club_id from public.charges where id = p_charge_id;
  if found then
    perform app.lock_club_money(v_club_id);
    select allocated_sen into v_released
      from public.charge_states
     where charge_id = p_charge_id;
  end if;

  v_id := app.reverse_charge(p_actor, p_charge_id, p_reason);

  select * into v_charge from public.charges where id = p_charge_id;
  if v_charge.booking_id is not null then
    select game_id into v_game_id from public.bookings where id = v_charge.booking_id;
  end if;

  v_activity := app.record_activity(
    p_actor, v_charge.club_id, 'charge_reversed', p_request_id, v_game_id, v_charge.booking_id,
    null, v_id, null,
    '{}'::jsonb,
    jsonb_build_object(
      'reverses_charge_id', v_charge.id,
      'amount_sen', v_charge.amount_sen,
      'released_sen', coalesce(v_released, 0),
      'person_id', v_charge.person_id
    ),
    left(btrim(p_reason), 200), array[v_charge.person_id, v_charge.payer_person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'system_reverse_charge',
    jsonb_build_object(
      'reversal_charge_id', v_id,
      'released_sen', coalesce(v_released, 0),
      'activity_id', v_activity
    )
  );
end;
$$;

-- The row names the reversal payment (it copies the method, so the area
-- follows it); reverses_payment_id names the payment reversed.
create or replace function app.system_reverse_payment(
  p_actor      app.actor,
  p_request_id uuid,
  p_payment_id uuid,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_payment  public.payments;
  v_released bigint;
  v_id       uuid;
  v_activity uuid;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'system_reverse_payment');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_payment from public.payments where id = p_payment_id;
  if found then
    perform app.lock_club_money(v_payment.club_id);
    if v_payment.direction = 'in' then
      select coalesce(sum(amount_sen), 0) into v_released
        from public.allocations
       where payment_id = p_payment_id;
    else
      select coalesce(sum(amount_sen), 0) into v_released
        from public.payment_draws
       where out_payment_id = p_payment_id;
    end if;
  end if;

  v_id := app.reverse_payment(p_actor, p_payment_id, p_reason);

  v_activity := app.record_activity(
    p_actor, v_payment.club_id, 'payment_reversed', p_request_id, null, null, null, null, v_id,
    '{}'::jsonb,
    jsonb_build_object(
      'reverses_payment_id', v_payment.id,
      'amount_sen', v_payment.amount_sen,
      'released_sen', coalesce(v_released, 0)
    ),
    left(btrim(p_reason), 200), array[v_payment.payer_person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'system_reverse_payment',
    jsonb_build_object(
      'reversal_payment_id', v_id,
      'released_sen', coalesce(v_released, 0),
      'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Undo, now with the money branches (AC-8)
-- ---------------------------------------------------------------------------
-- A money undo needs a reason and payments (cash for a cash payment) on the
-- person whose money it is, so nobody undoes their own money. Under the
-- money lock it first checks for a live reversal of the charge or payment
-- (undo_changed_since), so charge_already_reversed and
-- payment_already_reversed never reach the caller. charge_added reverses
-- the charge: money set against it is released as the sender's credit.
-- payment_recorded reverses the payment: the charges it covered open again
-- and other credit of the payer covers them. Other errors of reverse_charge
-- and reverse_payment (payment_already_refunded) pass through unchanged.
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
  elsif v_row.action in ('charge_added', 'payment_recorded') then
    -- The subject lock: the club's money.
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
