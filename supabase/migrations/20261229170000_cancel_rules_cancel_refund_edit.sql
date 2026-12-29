-- Cancel rules, no shows and credits (spec 0011), build steps 3 and 4:
-- cancelled games, refunds and edits.
-- A cancelled game settles everyone's money at once: every live booking
-- charge is reversed and money already paid becomes its payer's credit. An
-- admin can record money sent back, by transfer or cash, from real money
-- only (never a grant). Editing a game with bookings follows set rules: a
-- new price for everyone booked or only for new bookings, more free time
-- after a change of time or place, and fewer spots moving the last to book
-- to the top of the waitlist.
--
-- Functions changed here start from their latest definition:
--   app.record_payment                       20261227120000_payment_proofs.sql
--   app.person_money                         20261227140000_cash_handovers.sql
--   app.cancel_game, app.notify_game_cancelled,
--   app.notify_game_changed                  20261229110000_waitlist_every_spot.sql
--   app.update_game                          20261229160000_cancel_rules_late_rules.sql

-- ---------------------------------------------------------------------------
-- 1. Refunds (AC-22, AC-23, AC-24)
-- ---------------------------------------------------------------------------

-- What can be paid back to a payer: the unused money of their family's live
-- "in" payments that did not come from a grant (credit given by hand).
create function app.refundable_sen(p_club_id uuid, p_person_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(ps.unused_sen), 0)::bigint
    from public.payment_states ps
   where ps.club_id = p_club_id
     and ps.direction = 'in'
     and ps.method <> 'grant'
     and not ps.reversed
     and ps.payer_person_id in (select app.family_of(app.resolve_person(p_person_id)));
$$;

-- An admin records money sent back to a player: by transfer (payments
-- power over them) or cash (cash power, and the caller may hold cash).
-- Never on their own money. A cash refund names who handed it over, by the
-- rules of record_cash: the caller, or for the owner an active cash holder.
-- A helper can not hand back more cash than they hold; the owner can.
create function app.record_refund(
  p_actor             app.actor,
  p_request_id        uuid,
  p_payer_person_id   uuid,
  p_method            text,
  p_amount_sen        integer,
  p_paid_by_person_id uuid,
  p_note              text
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
  v_payer    uuid;
  v_paid_by  uuid;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_payment  uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'record_refund');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if p_payer_person_id is null
     or not exists (select 1 from public.people where id = p_payer_person_id)
     or p_method is null or p_method not in ('transfer', 'cash')
     or (p_method = 'transfer' and p_paid_by_person_id is not null)
     or char_length(coalesce(v_note, '')) > 200 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_payer := app.resolve_person(p_payer_person_id);

  if p_method = 'transfer' then
    perform app.require_power(p_actor, v_club, 'payments', v_payer);
  else
    if not app.is_cash_holder(v_club, p_actor.person_id) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
    perform app.require_power(p_actor, v_club, 'cash', v_payer);
  end if;

  if p_amount_sen is null or p_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  if p_method = 'cash' then
    v_paid_by := app.resolve_person(coalesce(p_paid_by_person_id, p_actor.person_id));
    if v_paid_by <> p_actor.person_id then
      v_member := app.actor_member(p_actor, v_club);
      if v_member.role <> 'owner' or not app.is_cash_holder(v_club, v_paid_by) then
        raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
      end if;
    end if;
    if v_paid_by = v_payer then
      raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
    end if;
  end if;

  perform app.lock_club_money(v_club);

  if p_amount_sen > app.refundable_sen(v_club, v_payer) then
    raise exception using errcode = 'P0001', message = 'not_enough_credit';
  end if;
  -- A helper hands back only cash they hold. The owner's held amount may go
  -- below zero.
  if p_method = 'cash'
     and not exists (
       select 1 from public.club_members m
        where m.club_id = v_club and m.person_id = v_paid_by and m.role = 'owner'
     )
     and p_amount_sen > app.cash_held(v_club, v_paid_by) then
    raise exception using errcode = 'P0001', message = 'more_than_held';
  end if;

  v_payment := app.record_payment(
    p_actor, v_club, v_payer, 'out', p_method, p_amount_sen,
    v_paid_by, now(), v_note, null, null
  );

  v_activity := app.record_activity(
    p_actor, v_club, 'payment_recorded', p_request_id, null, null, null, null, v_payment,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'direction', 'out',
      'method', p_method,
      'amount_sen', p_amount_sen,
      'charge_ids', '[]'::jsonb,
      'payer_person_id', v_payer,
      'paid_by_person_id', v_paid_by
    )),
    v_note,
    array[v_payer, v_paid_by]
  );

  perform app.signal_payment(v_payment);

  return app.save_request(
    p_request_id, p_actor, 'record_refund',
    jsonb_build_object(
      'payment_id', v_payment,
      'credit_sen', (select b.credit_sen from app.balance(v_club, v_payer) b),
      'refundable_sen', app.refundable_sen(v_club, v_payer),
      'activity_id', v_activity
    )
  );
end;
$$;

create function api.record_refund(
  request_id        uuid,
  payer_person_id   uuid,
  method            text,
  amount_sen        integer,
  paid_by_person_id uuid default null,
  note              text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.record_refund(
    app.current_actor(), request_id, payer_person_id, method, amount_sen,
    paid_by_person_id, note
  );
$$;

-- ---------------------------------------------------------------------------
-- 2. A cancelled game settles everyone's money (AC-15)
-- ---------------------------------------------------------------------------
drop function app.notify_game_cancelled(app.actor, public.games, uuid, uuid[]);

-- Everyone booked, every late dropper whose charge the cancel reversed, and
-- everyone who was waiting. A person whose own payment came back hears how
-- much (p_released, from set_booking_charges); someone else's payment is
-- not mentioned.
create function app.notify_game_cancelled(
  p_actor       app.actor,
  p_game        public.games,
  p_activity_id uuid,
  p_waiting     uuid[] default '{}'::uuid[],
  p_released    jsonb default '[]'::jsonb,
  p_reversed    uuid[] default '{}'::uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person  uuid;
  v_booking public.bookings;
  v_values  jsonb := app.notice_game_values(p_game);
  v_credit  bigint;
begin
  for v_person in
    with replaced as (
      update public.notices n
         set whatsapp_status = 'replaced', status_at = now()
       where n.game_id = p_game.id
         and n.whatsapp_status = 'waiting'
         and n.kind <> 'hold_expired'
      returning n.person_id
    )
    select distinct r.person_id from replaced r
  loop
    perform app.signal_person(v_person);
  end loop;

  for v_booking in
    select * from public.bookings b
     where b.game_id = p_game.id
       and (b.status = 'active' or b.id = any (coalesce(p_reversed, '{}'::uuid[])))
     order by b.created_at, b.id
  loop
    v_credit := app.released_for(p_released, app.resolve_person(v_booking.person_id));
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_booking.person_id,
      p_game.id, v_booking.id, null, p_activity_id,
      v_values || case when v_credit > 0
                       then jsonb_build_object('credit_sen', v_credit)
                       else '{}'::jsonb end,
      'game_cancelled:' || p_game.id::text || ':' || v_booking.person_id::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;

  -- Everyone who was waiting (spec 0010 AC-22).
  foreach v_person in array p_waiting loop
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_person,
      p_game.id, null, null, p_activity_id,
      v_values,
      'game_cancelled:' || p_game.id::text || ':' || v_person::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;
end;
$$;

create or replace function app.cancel_game(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_stop_series boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_game     public.games;
  v_count    integer := 0;
  v_waiting  uuid[];
  v_changes  jsonb;
  v_reversed uuid[];
  v_released jsonb;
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

  -- Every booking the cancel touches, locked in id order before the money.
  perform 1 from public.bookings b
   where b.game_id = p_game_id
   order by b.id
     for update;

  update public.games
     set status = 'cancelled', version = version + 1
   where id = p_game_id;

  if p_stop_series and v_game.series_id is not null then
    update public.game_series
       set stopped_at = now()
     where id = v_game.series_id and stopped_at is null;
    get diagnostics v_count = row_count;
  end if;

  -- Spec 0010: the queue closes with the game.
  v_waiting := app.close_waitlist(p_game_id, clock_timestamp());

  -- Spec 0011 AC-15: running holds end, and every live booking charge is
  -- reversed, late droppers included. Money already paid becomes credit of
  -- whoever paid it. The bookings stay active as a record.
  update public.bookings b
     set hold_until = null
   where b.game_id = p_game_id and b.hold_until is not null;

  select coalesce(jsonb_agg(jsonb_build_object('booking_id', b.id, 'amount_sen', 0)
                            order by b.id), '[]'::jsonb),
         coalesce(array_agg(b.id order by b.id), '{}')
    into v_changes, v_reversed
    from public.bookings b
   where b.game_id = p_game_id
     and app.live_charge_id(b.id) is not null;
  v_released := app.set_booking_charges(p_actor, v_changes, 'game_cancelled');

  perform app.signal_game(p_game_id);

  -- series_stopped is what happened, not what was asked.
  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'game_cancelled', p_request_id, v_game.id, null, null, null, null,
    jsonb_build_object('status', v_game.status),
    jsonb_build_object(
      'status', 'cancelled', 'series_stopped', v_count > 0,
      'reversed_count', cardinality(v_reversed)
    ),
    null, '{}'::uuid[]
  );

  -- Spec 0009 AC-4: after the activity row. Waiting notices of the game
  -- are replaced first.
  perform app.notify_game_cancelled(
    p_actor, v_game, v_activity, v_waiting, v_released, v_reversed
  );

  return app.save_request(
    p_request_id, p_actor, 'cancel_game',
    jsonb_build_object('game_id', p_game_id, 'activity_id', v_activity)
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Recreated money functions
-- ---------------------------------------------------------------------------
create or replace function app.record_payment(
  p_actor                 app.actor,
  p_club_id               uuid,
  p_payer_person_id       uuid,
  p_direction             text,
  p_method                text,
  p_amount_sen            integer,
  p_received_by_person_id uuid default null,
  p_received_at           timestamptz default null,
  p_note                  text default null,
  p_charge_ids            uuid[] default null,
  p_proof_id              uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payer       uuid;
  v_received_by uuid;
  v_id          uuid;
  v_left        bigint;
  v_take        bigint;
  v_credit      bigint;
  v_charge_id   uuid;
  v_state       public.charge_states;
  v_source      record;
begin
  perform app.lock_club_money(p_club_id);

  if p_amount_sen is null or p_amount_sen <= 0 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;
  if p_direction is null or p_direction not in ('in', 'out')
     or p_method is null or p_method not in ('transfer', 'qr', 'cash', 'grant')
     or (p_method = 'cash' and p_received_by_person_id is null)
     or (p_direction = 'out'
         and (p_method = 'grant' or coalesce(cardinality(p_charge_ids), 0) > 0
              or p_proof_id is not null)) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if p_method = 'grant' and (p_note is null or btrim(p_note) = '') then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;

  v_payer := app.resolve_person(p_payer_person_id);
  if p_received_by_person_id is not null then
    v_received_by := app.resolve_person(p_received_by_person_id);
  end if;

  if not exists (
    select 1 from public.club_members
     where club_id = p_club_id and person_id = v_payer
  ) then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;

  -- Spec 0011 AC-22: a refund pays out only real money, never a grant.
  if p_direction = 'out' then
    v_credit := app.refundable_sen(p_club_id, v_payer);
    if p_amount_sen > v_credit then
      raise exception using errcode = 'P0001', message = 'not_enough_credit';
    end if;
  end if;

  insert into public.payments
    (club_id, payer_person_id, direction, method, amount_sen, received_at,
     received_by_person_id, note, actor_kind, actor_person_id, proof_id)
  values
    (p_club_id, v_payer, p_direction, p_method, p_amount_sen,
     coalesce(p_received_at, now()), v_received_by, p_note,
     p_actor.kind, p_actor.person_id, p_proof_id)
  returning id into v_id;

  v_left := p_amount_sen;

  if p_direction = 'out' then
    for v_source in
      select ps.payment_id, ps.unused_sen
        from public.payment_states ps
        join public.payments p on p.id = ps.payment_id
       where ps.club_id = p_club_id
         and ps.direction = 'in'
         and ps.method <> 'grant'
         and ps.payer_person_id in (select app.family_of(v_payer))
         and ps.unused_sen > 0
       order by p.received_at, p.id
    loop
      v_take := least(v_left, v_source.unused_sen);
      insert into public.payment_draws
        (club_id, out_payment_id, source_payment_id, amount_sen, actor_kind, actor_person_id)
      values
        (p_club_id, v_id, v_source.payment_id, v_take, p_actor.kind, p_actor.person_id);
      v_left := v_left - v_take;
      exit when v_left = 0;
    end loop;
    return v_id;
  end if;

  foreach v_charge_id in array coalesce(p_charge_ids, '{}'::uuid[])
  loop
    select * into v_state
      from public.charge_states
     where charge_id = v_charge_id and club_id = p_club_id;
    if not found or v_state.reversed then
      raise exception using errcode = 'P0001', message = 'charge_not_found';
    end if;

    -- A charge that is already paid is skipped.
    v_take := least(v_state.open_sen, v_left);
    if v_take > 0 then
      insert into public.allocations
        (club_id, payment_id, charge_id, amount_sen, source, actor_kind, actor_person_id)
      values
        (p_club_id, v_id, v_charge_id, v_take, 'named', p_actor.kind, p_actor.person_id);
      v_left := v_left - v_take;
    end if;
  end loop;

  perform app.apply_credit(p_actor, p_club_id, v_payer);
  return v_id;
end;
$$;

create or replace function app.person_money(p_actor app.actor, p_person_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club    uuid := app.require_active_club(p_actor);
  v_person  uuid;
  v_balance record;
begin
  v_person := app.money_subject(p_actor, v_club, p_person_id);
  select * into v_balance from app.balance(v_club, v_person);

  return jsonb_build_object(
    'person_id', v_person,
    'display_name', app.activity_name(v_club, v_person),
    'is_self', v_person = p_actor.person_id,
    'can_record_cash', v_person <> p_actor.person_id
                       and app.has_power(p_actor, v_club, 'cash', v_person),
    'owed_sen', v_balance.owed_sen,
    'credit_sen', v_balance.credit_sen,
    -- Spec 0011 AC-22, AC-24: what can be paid back, and who may do it.
    'refundable_sen', app.refundable_sen(v_club, v_person),
    'can_refund_transfer', v_person <> p_actor.person_id
                           and app.has_power(p_actor, v_club, 'payments', v_person),
    'can_refund_cash', v_person <> p_actor.person_id
                       and app.is_cash_holder(v_club, p_actor.person_id)
                       and app.has_power(p_actor, v_club, 'cash', v_person),
    'open_charges', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'charge_id', cs.charge_id,
               'booking_id', cs.booking_id,
               'kind', cs.kind,
               'pot', cs.pot,
               'amount_sen', cs.amount_sen,
               'open_sen', cs.open_sen,
               'created_at', c.created_at,
               'starts_at', g.starts_at,
               'field_name', f.name,
               'booking_active', b.status = 'active',
               'for_name', case when app.resolve_person(cs.person_id) <> v_person
                                then app.activity_name(v_club, cs.person_id) end
             )) order by c.created_at, c.id)
        from public.charge_states cs
        join public.charges c on c.id = cs.charge_id
        left join public.bookings b on b.id = cs.booking_id
        left join public.games g on g.id = b.game_id
        left join public.fields f on f.id = g.field_id
       where cs.club_id = v_club
         and cs.open_sen > 0
         and cs.payer_person_id in (select app.family_of(v_person))
    ), '[]'::jsonb),
    'proofs', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'proof_id', pp.id,
               'version', pp.version,
               'status', pp.status,
               'method', pp.method,
               'claimed_amount_sen', pp.claimed_amount_sen,
               'approved_amount_sen', app.proof_payment_amount(pp.id),
               'reject_reason', pp.reject_reason,
               'created_at', pp.created_at,
               'can_withdraw', pp.status = 'sent' and (
                 app.resolve_person(pp.person_id) = p_actor.person_id
                 or app.resolve_person(pp.uploaded_by_person_id) = p_actor.person_id
               ),
               'targets', app.targets_view(v_club, pp.person_id, app.proof_targets_json(pp.id))
             )) order by pp.created_at desc, pp.id desc)
        from (
          select * from public.payment_proofs x
           where x.club_id = v_club
             and x.person_id in (select app.family_of(v_person))
           order by x.created_at desc, x.id desc
           limit 30
        ) pp
    ), '[]'::jsonb),
    'paid_for_me', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'payer_name', app.activity_name(v_club, p.payer_person_id),
               'amount_sen', a.amount_sen,
               'starts_at', g.starts_at,
               'at', a.created_at
             )) order by a.created_at desc, a.id desc)
        from (
          select a.*
            from public.allocations a
            join public.charges c on c.id = a.charge_id
            join public.payments p on p.id = a.payment_id
           where a.club_id = v_club
             and c.payer_person_id in (select app.family_of(v_person))
             and p.payer_person_id not in (select app.family_of(v_person))
             and a.reverses_allocation_id is null
             and not exists (select 1 from public.allocations r where r.reverses_allocation_id = a.id)
           order by a.created_at desc, a.id desc
           limit 30
        ) a
        join public.payments p on p.id = a.payment_id
        join public.charges c on c.id = a.charge_id
        left join public.bookings b on b.id = c.booking_id
        left join public.games g on g.id = b.game_id
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Editing a game with bookings (AC-18 to AC-21). The signatures change,
-- so the wrapper and the functions go first.
-- ---------------------------------------------------------------------------
drop function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text, text, integer, integer
);
drop function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer,
  integer, boolean, text, text, boolean, integer, text, integer, integer
);
drop function app.notify_game_changed(app.actor, public.games, public.games, uuid);

-- Spec 0011 AC-21: a price change reaches a booked player only when it was
-- applied to them (p_repriced, on a spot with no price of its own). The
-- people moved to the waitlist by this save (p_moved) hear nothing here. A
-- booking whose free until time moved (p_free_before holds the old times)
-- carries the new one.
create function app.notify_game_changed(
  p_actor       app.actor,
  p_old         games,
  p_new         games,
  p_activity_id uuid,
  p_repriced    boolean default false,
  p_moved       uuid[] default '{}'::uuid[],
  p_free_before jsonb default '{}'::jsonb
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old_vals jsonb;
  v_new_vals jsonb;
  v_who      record;
  v_row      public.notices;
  v_orig     jsonb;
  v_before   jsonb;
  v_after    jsonb;
  v_urgent   boolean;
  v_send     timestamptz;
  v_vals     jsonb;
  v_was      jsonb;
  v_free     timestamptz;
begin
  if (p_old.starts_at, p_old.field_id, p_old.price_sen)
     is not distinct from (p_new.starts_at, p_new.field_id, p_new.price_sen) then
    return;
  end if;

  v_old_vals := app.notice_game_values(p_old) || jsonb_build_object('price_sen', p_old.price_sen);
  v_new_vals := app.notice_game_values(p_new) || jsonb_build_object('price_sen', p_new.price_sen);

  -- Everyone booked, then everyone waiting (spec 0010 AC-22).
  for v_who in
    select b.person_id, b.id as booking_id, 0 as part, b.created_at, b.id,
           s.price_sen as spot_price_sen, b.free_until
      from public.bookings b
      join public.spots s on s.id = b.spot_id
     where b.game_id = p_new.id and b.status = 'active'
    union all
    select e.person_id, null::uuid, 1, e.created_at, e.id, null::integer, null::timestamptz
      from public.waitlist_entries e
     where e.game_id = p_new.id and e.status = 'waiting'
       and not (e.person_id = any (coalesce(p_moved, '{}'::uuid[])))
     order by part, created_at, id
  loop
    -- The notice still gathering for this booking or waiting place, if any. Locked, so a
    -- send at the same moment runs before or after this, never between.
    select * into v_row
      from public.notices n
     where n.game_id = p_new.id
       and n.booking_id is not distinct from v_who.booking_id
       and (
         v_who.booking_id is not null
         or coalesce(n.about_person_id, n.person_id) = v_who.person_id
       )
       and n.kind = 'game_changed'
       and n.whatsapp_status = 'waiting'
       and n.send_after > now()
     order by n.created_at desc
     limit 1
       for update;

    -- The values before the first edit: what the gathering row kept, and
    -- for anything it did not change, the game as it was before this edit.
    v_orig := v_old_vals || coalesce(v_row."values" -> 'before', '{}'::jsonb);
    v_vals := v_new_vals;

    -- A booked player hears of a price change only when it reached them,
    -- unless an earlier edit still gathering already did.
    if v_who.booking_id is not null
       and not (coalesce(p_repriced, false) and v_who.spot_price_sen is null)
       and not coalesce(v_row."values" -> 'before' ? 'price_sen', false) then
      v_vals := v_vals - 'price_sen';
    end if;

    -- The new free until time, when this save moved it.
    v_free := null;
    v_was := coalesce(p_free_before, '{}'::jsonb) -> (v_who.booking_id::text);
    if v_who.booking_id is not null and v_was is not null
       and (v_was #>> '{}')::timestamptz is distinct from v_who.free_until then
      v_free := v_who.free_until;
    end if;

    select jsonb_object_agg(k, v_orig -> k), jsonb_object_agg(k, v_vals -> k)
      into v_before, v_after
      from jsonb_object_keys(v_vals) as k
     where case
             -- Times compare as times, whatever zone wrote the text.
             when k = 'starts_at'
               then (v_orig ->> k)::timestamptz is distinct from (v_vals ->> k)::timestamptz
             else v_orig -> k is distinct from v_vals -> k
           end;

    v_urgent := app.kickoff_soon(least((v_orig ->> 'starts_at')::timestamptz, p_new.starts_at));

    if v_row.id is not null then
      if v_before is null then
        -- Edited back to how it was: nothing to tell.
        update public.notices
           set whatsapp_status = 'not_needed', status_at = now()
         where id = v_row.id;
      else
        v_send := case when v_urgent then now() else v_row.send_after end;
        update public.notices
           set "values" = (v_row."values" - 'before' - 'after' - 'starts_at')
                          || jsonb_build_object(
                               'starts_at', p_new.starts_at, 'before', v_before, 'after', v_after
                             )
                          || case when v_free is not null
                                  then jsonb_build_object('free_until', v_free)
                                  else '{}'::jsonb end,
               urgent = v_urgent,
               send_after = v_send
         where id = v_row.id;
        update public.jobs
           set due_at = v_send
         where record_id = v_row.id
           and kind = 'send_notice'
           and status = 'due';
      end if;
      perform app.signal_person(v_row.person_id);
    elsif v_before is not null then
      perform app.notify(
        p_actor, p_new.club_id, 'game_changed', v_who.person_id,
        p_new.id, v_who.booking_id, null, p_activity_id,
        jsonb_build_object('starts_at', p_new.starts_at, 'before', v_before, 'after', v_after)
          || case when v_free is not null
                  then jsonb_build_object('free_until', v_free)
                  else '{}'::jsonb end,
        'game_changed:' || p_new.id::text || ':' || v_who.person_id::text
          || ':' || p_activity_id::text,
        v_urgent,
        case when v_urgent then now() else now() + interval '10 minutes' end
      );
    end if;
  end loop;
end;
$function$;

create function app.update_game(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_expected_version integer, p_field_id uuid, p_local_date text, p_local_start text, p_duration_minutes integer, p_players_per_side integer, p_formation text, p_player_limit integer, p_price_sen integer, p_field_cost_sen integer, p_positions_matter boolean, p_name text, p_apply_to text, p_repeat_weekly boolean, p_keepers_open_hours integer, p_payment_timing text, p_hold_minutes integer, p_cancel_hours integer DEFAULT NULL::integer, p_reprice_booked boolean DEFAULT false, p_move_booking_ids uuid[] DEFAULT NULL::uuid[])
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
  v_reprice   boolean := false;
  v_movers    uuid[] := '{}';
  v_mover     public.bookings;
  v_min_pos   integer;
  v_i         integer := 0;
  v_to_list   jsonb := '[]'::jsonb;
  v_moved_people uuid[] := '{}';
  v_changes   jsonb;
  v_repriced  integer := 0;
  v_unpaid    text;
  v_free_before jsonb := '{}'::jsonb;
  v_subject   uuid;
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

  -- Spec 0011: the bookings this save may change, locked in id order
  -- before any money step.
  perform 1 from public.bookings b
   where b.game_id = p_game_id and b.status = 'active'
   order by b.id
     for update;

  -- AC-20: fewer spots than people booked moves the last to book to the
  -- waitlist. The form names them first; a list that is not exactly them
  -- means someone booked or left since the dialog opened.
  select coalesce(array_agg(x.id order by x.created_at, x.id), '{}') into v_movers
    from (
      select b.id, b.created_at
        from public.bookings b
       where b.game_id = p_game_id and b.status = 'active'
       order by b.created_at desc, b.id desc
       limit greatest(
         (select count(*) from public.bookings b2
           where b2.game_id = p_game_id and b2.status = 'active') - p_player_limit,
         0)
    ) x;
  if cardinality(v_movers) > 0 and coalesce(cardinality(p_move_booking_ids), 0) = 0 then
    raise exception using errcode = 'P0001', message = 'spots_below_booked';
  end if;
  if coalesce(cardinality(p_move_booking_ids), 0) > 0
     and (cardinality(v_movers) <> (select count(distinct m) from unnest(p_move_booking_ids) m)
          or exists (select 1 from unnest(p_move_booking_ids) m where not (m = any (v_movers)))) then
    raise exception using errcode = 'P0001', message = 'booked_changed';
  end if;

  -- AC-18: the new price for everyone booked needs the owner, or a helper
  -- with payments over each person whose charge changes.
  if p_reprice_booked is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_reprice := p_reprice_booked and p_price_sen is distinct from v_game.price_sen;
  if v_reprice and not app.is_active_owner(p_actor, v_game.club_id) then
    for v_subject in
      select distinct app.resolve_person(b.person_id)
        from public.bookings b
        join public.spots s on s.id = b.spot_id
       where b.game_id = p_game_id and b.status = 'active'
         and s.price_sen is null
         and not (b.id = any (v_movers))
    loop
      perform app.require_power(p_actor, v_game.club_id, 'payments', v_subject);
    end loop;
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

  -- AC-20: the last to book leave their spots, free, and go to the top of
  -- the waitlist, earliest booker first.
  if cardinality(v_movers) > 0 then
    select coalesce(min(e."position"), 1) into v_min_pos
      from public.waitlist_entries e
     where e.game_id = p_game_id and e.status = 'waiting';
    for v_mover in
      select * from public.bookings b
       where b.id = any (v_movers)
       order by b.created_at, b.id
    loop
      v_i := v_i + 1;
      perform app.end_booking(p_actor, v_mover, 'removed', 'spots_cut', clock_timestamp());
      update public.waitlist_entries e
         set "position" = v_min_pos - cardinality(v_movers) + v_i - 1
       where e.game_id = p_game_id and e.person_id = v_mover.person_id and e.status = 'waiting';
      if not found then
        insert into public.waitlist_entries
          (club_id, game_id, person_id, added_by_person_id, "position")
        values
          (v_game.club_id, p_game_id, v_mover.person_id, p_actor.person_id,
           v_min_pos - cardinality(v_movers) + v_i - 1);
      end if;
      v_to_list := v_to_list || jsonb_build_array(jsonb_build_object(
        'booking_id', v_mover.id, 'person_id', v_mover.person_id
      ));
      v_moved_people := v_moved_people || v_mover.person_id;
    end loop;
  end if;

  v_moves := app.reshape_spots(p_game_id);

  -- AC-18: everyone booked on a spot with no price of its own pays the new
  -- price. A rise is extra owed, a drop becomes credit. (Only an ended
  -- booking or one after kickoff can be let off, so none is active here.)
  -- Every payer who would owe more must still be a member,
  -- else the whole save is refused and names them.
  if v_reprice then
    select string_agg(app.activity_name(v_game.club_id, b.person_id), ', '
                      order by b.created_at, b.id)
      into v_unpaid
      from public.bookings b
      join public.spots s on s.id = b.spot_id
      left join public.charges c on c.id = app.live_charge_id(b.id)
     where b.game_id = p_game_id and b.status = 'active'
       and s.price_sen is null
       and p_price_sen > coalesce(c.amount_sen, 0)
       and not exists (
         select 1 from public.club_members m
          where m.club_id = v_game.club_id
            and m.person_id = app.resolve_person(coalesce(c.payer_person_id, app.payer_for(b.person_id)))
       );
    if v_unpaid is not null then
      raise exception using errcode = 'P0001', message = 'payer_not_a_member', detail = v_unpaid;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('booking_id', b.id, 'amount_sen', p_price_sen)
                              order by b.id), '[]'::jsonb),
           count(*) filter (where coalesce(c.amount_sen, 0) <> p_price_sen)
      into v_changes, v_repriced
      from public.bookings b
      join public.spots s on s.id = b.spot_id
      left join public.charges c on c.id = app.live_charge_id(b.id)
     where b.game_id = p_game_id and b.status = 'active'
       and s.price_sen is null;
    perform app.set_booking_charges(p_actor, v_changes, 'price_changed');
  end if;

  -- AC-19: a new date, start time or field, or a rise for everyone booked,
  -- gives each booking at least 24 hours from now or the new cutoff, never
  -- past the new kickoff. Changing only the cutoff can make free time later,
  -- never earlier.
  select coalesce(jsonb_object_agg(b.id::text, to_jsonb(b.free_until)), '{}'::jsonb)
    into v_free_before
    from public.bookings b
   where b.game_id = p_game_id and b.status = 'active';
  if v_game.starts_at <> v_old.starts_at
     or v_game.field_id is distinct from v_old.field_id
     or (v_reprice and p_price_sen > v_old.price_sen) then
    update public.bookings b
       set free_until = least(
             v_game.starts_at,
             greatest(
               b.free_until,
               now() + interval '24 hours',
               v_game.starts_at - make_interval(hours => v_game.cancel_hours)
             )
           )
     where b.game_id = p_game_id and b.status = 'active';
  elsif v_game.cancel_hours <> v_old.cancel_hours then
    update public.bookings b
       set free_until = least(
             v_game.starts_at,
             greatest(b.free_until, v_game.starts_at - make_interval(hours => v_game.cancel_hours))
           )
     where b.game_id = p_game_id and b.status = 'active';
  end if;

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

  if v_before <> '{}'::jsonb or jsonb_array_length(v_moves) > 0 or v_series_change is not null
     or jsonb_array_length(v_to_list) > 0 then
    if v_reprice then
      v_after := v_after || jsonb_build_object('repriced', v_repriced);
    end if;
    if jsonb_array_length(v_to_list) > 0 then
      v_after := v_after || jsonb_build_object('to_waitlist', v_to_list);
    end if;
    if jsonb_array_length(v_moves) > 0 then
      v_after := v_after || jsonb_build_object('moved', v_moves);
    end if;
    if v_series_change is not null then
      v_after := v_after || jsonb_build_object('series', v_series_change);
    end if;
    v_people := array(select (m ->> 'person_id')::uuid from jsonb_array_elements(v_moves) as m)
                || v_moved_people;
    v_activity := app.record_activity(
      p_actor, v_game.club_id, 'game_updated', p_request_id, v_game.id, null, null, null, null,
      v_before, v_after, null, v_people
    );
  end if;

  -- Spec 0009 AC-3: after the activity row, gathered per booking.
  perform app.notify_game_changed(
    p_actor, v_old, v_game, v_activity, v_reprice, v_moved_people, v_free_before
  );
  if cardinality(v_moved_people) > 0 then
    perform app.signal_game(p_game_id);
  end if;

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
  cancel_hours       integer default null,
  -- Spec 0011 AC-18: the new price for everyone booked, not only new bookings.
  reprice_booked     boolean default false,
  -- Spec 0011 AC-20: the people the dialog named to move to the waitlist.
  move_booking_ids   uuid[] default null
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
    payment_timing, hold_minutes, cancel_hours, reprice_booked, move_booking_ids
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
grant execute on function app.record_refund(app.actor, uuid, uuid, text, integer, uuid, text)
  to authenticated;
grant execute on function api.record_refund(uuid, uuid, text, integer, uuid, text)
  to authenticated;
grant execute on function app.update_game(
  app.actor, uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer,
  integer, boolean, text, text, boolean, integer, text, integer, integer, boolean, uuid[]
) to authenticated;
grant execute on function api.update_game(
  uuid, uuid, integer, uuid, text, text, integer, integer, text, integer, integer, boolean,
  text, boolean, integer, integer, text, text, integer, integer, boolean, uuid[]
) to authenticated;
