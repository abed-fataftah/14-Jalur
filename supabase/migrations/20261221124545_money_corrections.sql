-- Money corrections (spec 0002, build step 4).
-- Nothing that touches money is ever erased. A mistake is undone by a new
-- row that points at the old one: a charge reversal, a payment reversal, or
-- a refund that is tied to the payments it takes money from.

-- ---------------------------------------------------------------------------
-- 1. record_payment, now with refunds (direction "out")
-- ---------------------------------------------------------------------------
-- In: covers the named charges first, in the order given, then the sender's
-- own oldest open charges. Whatever is left stays as the sender's credit.
-- Out: a refund. It can never be larger than the payer's unused credit, and
-- it draws on the payer's unused payments, oldest first, in full.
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
  p_charge_ids            uuid[] default null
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
         and (p_method = 'grant' or coalesce(cardinality(p_charge_ids), 0) > 0)) then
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

  if p_direction = 'out' then
    select b.credit_sen into v_credit from app.balance(p_club_id, v_payer) b;
    if p_amount_sen > v_credit then
      raise exception using errcode = 'P0001', message = 'not_enough_credit';
    end if;
  end if;

  insert into public.payments
    (club_id, payer_person_id, direction, method, amount_sen, received_at,
     received_by_person_id, note, actor_kind, actor_person_id)
  values
    (p_club_id, v_payer, p_direction, p_method, p_amount_sen,
     coalesce(p_received_at, now()), v_received_by, p_note,
     p_actor.kind, p_actor.person_id)
  returning id into v_id;

  v_left := p_amount_sen;

  if p_direction = 'out' then
    for v_source in
      select ps.payment_id, ps.unused_sen
        from public.payment_states ps
        join public.payments p on p.id = ps.payment_id
       where ps.club_id = p_club_id
         and ps.direction = 'in'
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

-- ---------------------------------------------------------------------------
-- 2. Reverse a charge
-- ---------------------------------------------------------------------------
-- Releases the money set against the charge (it becomes credit of whoever
-- sent it), then adds the reversal row with the minus amount. A rain off, a
-- free cancel and a forgiven debt are all this one step.
create function app.reverse_charge(p_actor app.actor, p_charge_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_charge  public.charges;
  v_alloc   record;
  v_senders uuid[] := '{}';
  v_sender  uuid;
  v_id      uuid;
begin
  -- Money rows never change, so reading the charge before the lock is safe.
  select * into v_charge from public.charges where id = p_charge_id;
  if not found or v_charge.reverses_charge_id is not null then
    raise exception using errcode = 'P0001', message = 'charge_not_found';
  end if;

  perform app.lock_club_money(v_charge.club_id);

  if exists (select 1 from public.charges where reverses_charge_id = p_charge_id) then
    raise exception using errcode = 'P0001', message = 'charge_already_reversed';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;

  for v_alloc in
    select a.id, a.payment_id, a.amount_sen, a.source, p.payer_person_id as sender
      from public.allocations a
      join public.payments p on p.id = a.payment_id
     where a.charge_id = p_charge_id
       and a.reverses_allocation_id is null
       and not exists (
         select 1 from public.allocations r where r.reverses_allocation_id = a.id
       )
     order by a.created_at, a.id
  loop
    insert into public.allocations
      (club_id, payment_id, charge_id, amount_sen, source, reverses_allocation_id,
       actor_kind, actor_person_id)
    values
      (v_charge.club_id, v_alloc.payment_id, p_charge_id, -v_alloc.amount_sen,
       v_alloc.source, v_alloc.id, p_actor.kind, p_actor.person_id);
    v_senders := v_senders || v_alloc.sender;
  end loop;

  insert into public.charges
    (club_id, person_id, payer_person_id, pot, kind, amount_sen, reverses_charge_id,
     booking_id, reason, actor_kind, actor_person_id)
  values
    (v_charge.club_id, v_charge.person_id, v_charge.payer_person_id, v_charge.pot,
     v_charge.kind, -v_charge.amount_sen, v_charge.id, v_charge.booking_id, p_reason,
     p_actor.kind, p_actor.person_id)
  returning id into v_id;

  -- The released money may now cover other open charges.
  perform app.apply_credit(p_actor, v_charge.club_id, v_charge.payer_person_id);
  for v_sender in select distinct s from unnest(v_senders) s
  loop
    perform app.apply_credit(p_actor, v_charge.club_id, v_sender);
  end loop;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Reverse a payment
-- ---------------------------------------------------------------------------
-- An "in" payment (an approval made by mistake): the charges it covered are
-- reopened and the whole payment is drawn out, so nothing of it is left to
-- spend. If part of it was refunded, the refund must be reversed first.
-- An "out" payment (a refund recorded by mistake): the money it drew is
-- handed back to the payments it came from.
create function app.reverse_payment(p_actor app.actor, p_payment_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_alloc   record;
  v_draw    record;
  v_payers  uuid[] := '{}';
  v_payer   uuid;
  v_id      uuid;
begin
  -- Money rows never change, so reading the payment before the lock is safe.
  select * into v_payment from public.payments where id = p_payment_id;
  if not found or v_payment.reverses_payment_id is not null then
    raise exception using errcode = 'P0001', message = 'payment_not_found';
  end if;

  perform app.lock_club_money(v_payment.club_id);

  if exists (select 1 from public.payments where reverses_payment_id = p_payment_id) then
    raise exception using errcode = 'P0001', message = 'payment_already_reversed';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;

  if v_payment.direction = 'in' then
    if exists (
      select 1
        from public.payment_draws d
       where d.source_payment_id = p_payment_id
         and d.reverses_draw_id is null
         and not exists (
           select 1 from public.payment_draws r where r.reverses_draw_id = d.id
         )
    ) then
      raise exception using errcode = 'P0001', message = 'payment_already_refunded';
    end if;

    for v_alloc in
      select a.id, a.charge_id, a.amount_sen, a.source, c.payer_person_id as charge_payer
        from public.allocations a
        join public.charges c on c.id = a.charge_id
       where a.payment_id = p_payment_id
         and a.reverses_allocation_id is null
         and not exists (
           select 1 from public.allocations r where r.reverses_allocation_id = a.id
         )
       order by a.created_at, a.id
    loop
      insert into public.allocations
        (club_id, payment_id, charge_id, amount_sen, source, reverses_allocation_id,
         actor_kind, actor_person_id)
      values
        (v_payment.club_id, p_payment_id, v_alloc.charge_id, -v_alloc.amount_sen,
         v_alloc.source, v_alloc.id, p_actor.kind, p_actor.person_id);
      v_payers := v_payers || v_alloc.charge_payer;
    end loop;
  else
    for v_draw in
      select d.id, d.source_payment_id, d.amount_sen
        from public.payment_draws d
       where d.out_payment_id = p_payment_id
         and d.reverses_draw_id is null
         and not exists (
           select 1 from public.payment_draws r where r.reverses_draw_id = d.id
         )
       order by d.created_at, d.id
    loop
      insert into public.payment_draws
        (club_id, out_payment_id, source_payment_id, amount_sen, reverses_draw_id,
         actor_kind, actor_person_id)
      values
        (v_payment.club_id, p_payment_id, v_draw.source_payment_id, -v_draw.amount_sen,
         v_draw.id, p_actor.kind, p_actor.person_id);
    end loop;
  end if;

  -- Every column is copied from the original but the direction and the note.
  insert into public.payments
    (club_id, payer_person_id, direction, method, amount_sen, received_at,
     received_by_person_id, reverses_payment_id, note, actor_kind, actor_person_id)
  values
    (v_payment.club_id, v_payment.payer_person_id,
     case when v_payment.direction = 'in' then 'out' else 'in' end,
     v_payment.method, v_payment.amount_sen, v_payment.received_at,
     v_payment.received_by_person_id, v_payment.id, p_reason,
     p_actor.kind, p_actor.person_id)
  returning id into v_id;

  if v_payment.direction = 'in' then
    -- One draw for the whole amount, so nothing of the payment is left unused.
    insert into public.payment_draws
      (club_id, out_payment_id, source_payment_id, amount_sen, actor_kind, actor_person_id)
    values
      (v_payment.club_id, v_id, p_payment_id, v_payment.amount_sen,
       p_actor.kind, p_actor.person_id);
  end if;

  -- Other credit may now cover the reopened charges, and money handed back
  -- by a reversed refund may cover the payer's open charges.
  perform app.apply_credit(p_actor, v_payment.club_id, v_payment.payer_person_id);
  for v_payer in select distinct s from unnest(v_payers) s
  loop
    perform app.apply_credit(p_actor, v_payment.club_id, v_payer);
  end loop;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. System actions and wrappers
-- ---------------------------------------------------------------------------
-- released_sen is the money the release rows of this step freed. It is read
-- under the club's money lock, just before the helper writes them.
create function app.system_reverse_charge(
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

  return app.save_request(
    p_request_id, p_actor, 'system_reverse_charge',
    jsonb_build_object('reversal_charge_id', v_id, 'released_sen', coalesce(v_released, 0))
  );
end;
$$;

create function app.system_reverse_payment(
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

  return app.save_request(
    p_request_id, p_actor, 'system_reverse_payment',
    jsonb_build_object('reversal_payment_id', v_id, 'released_sen', coalesce(v_released, 0))
  );
end;
$$;

create function api.system_reverse_charge(request_id uuid, charge_id uuid, reason text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.system_reverse_charge(app.system_actor(), request_id, charge_id, reason);
$$;

create function api.system_reverse_payment(request_id uuid, payment_id uuid, reason text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.system_reverse_payment(app.system_actor(), request_id, payment_id, reason);
$$;

grant execute on function app.system_reverse_charge(app.actor, uuid, uuid, text) to service_role;
grant execute on function app.system_reverse_payment(app.actor, uuid, uuid, text) to service_role;
grant execute on function api.system_reverse_charge(uuid, uuid, text) to service_role;
grant execute on function api.system_reverse_payment(uuid, uuid, text) to service_role;
