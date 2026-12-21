-- Money rows are final (spec 0002, build step 3).
-- These rules are held by triggers and indexes, so a bug in a function
-- cannot break them:
--   1. A money row can be inserted but never updated, deleted or truncated.
--   2. A row is reversed or released at most once.
--   3. Allocations can never add up to more than the charge, and allocations
--      plus draws can never add up to more than the payment.
--   4. A reversal row matches the row it reverses.

-- ---------------------------------------------------------------------------
-- 1. No change, by any role, also inside a security definer function
-- ---------------------------------------------------------------------------
create function app.reject_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = 'money_rows_are_final';
end;
$$;

create trigger charges_no_change
  before update or delete on public.charges
  for each row execute function app.reject_change();
create trigger charges_no_truncate
  before truncate on public.charges
  for each statement execute function app.reject_change();

create trigger payments_no_change
  before update or delete on public.payments
  for each row execute function app.reject_change();
create trigger payments_no_truncate
  before truncate on public.payments
  for each statement execute function app.reject_change();

create trigger allocations_no_change
  before update or delete on public.allocations
  for each row execute function app.reject_change();
create trigger allocations_no_truncate
  before truncate on public.allocations
  for each statement execute function app.reject_change();

create trigger payment_draws_no_change
  before update or delete on public.payment_draws
  for each row execute function app.reject_change();
create trigger payment_draws_no_truncate
  before truncate on public.payment_draws
  for each statement execute function app.reject_change();

-- ---------------------------------------------------------------------------
-- 2. Reversed or released at most once
-- ---------------------------------------------------------------------------
create unique index charges_reverses_charge_key
  on public.charges (reverses_charge_id);
create unique index payments_reverses_payment_key
  on public.payments (reverses_payment_id);
create unique index allocations_reverses_allocation_key
  on public.allocations (reverses_allocation_id);
create unique index payment_draws_reverses_draw_key
  on public.payment_draws (reverses_draw_id);

-- ---------------------------------------------------------------------------
-- 3. Allocation limits
-- ---------------------------------------------------------------------------
-- Locks the charge row and the payment row first ("for no key update" is a
-- lock, not an update), so two inserts at the same moment are counted one
-- after the other.
create function app.check_allocation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_charge   public.charges;
  v_payment  public.payments;
  v_original public.allocations;
  v_on_charge  bigint;
  v_on_payment bigint;
begin
  select * into v_charge from public.charges where id = new.charge_id for no key update;
  select * into v_payment from public.payments where id = new.payment_id for no key update;

  if v_charge.id is null or v_payment.id is null
     or new.club_id <> v_charge.club_id
     or new.club_id <> v_payment.club_id
     or v_payment.direction <> 'in'
     or v_payment.reverses_payment_id is not null
     or v_charge.reverses_charge_id is not null
     or exists (select 1 from public.charges where reverses_charge_id = v_charge.id) then
    raise exception using errcode = 'P0001', message = 'over_allocated';
  end if;

  -- A release row matches its original and is always whole.
  if new.reverses_allocation_id is not null then
    select * into v_original from public.allocations where id = new.reverses_allocation_id;
    if v_original.id is null
       or v_original.reverses_allocation_id is not null
       or v_original.payment_id <> new.payment_id
       or v_original.charge_id <> new.charge_id
       or v_original.source <> new.source
       or new.amount_sen <> -v_original.amount_sen then
      raise exception using errcode = 'P0001', message = 'over_allocated';
    end if;
  end if;

  select coalesce(sum(amount_sen), 0) + new.amount_sen into v_on_charge
    from public.allocations
   where charge_id = new.charge_id;
  if v_on_charge < 0 or v_on_charge > v_charge.amount_sen then
    raise exception using errcode = 'P0001', message = 'over_allocated';
  end if;

  select coalesce((select sum(amount_sen) from public.allocations where payment_id = new.payment_id), 0)
       + coalesce((select sum(amount_sen) from public.payment_draws where source_payment_id = new.payment_id), 0)
       + new.amount_sen
    into v_on_payment;
  if v_on_payment < 0 or v_on_payment > v_payment.amount_sen then
    raise exception using errcode = 'P0001', message = 'over_allocated';
  end if;

  return new;
end;
$$;

create trigger allocations_check
  before insert on public.allocations
  for each row execute function app.check_allocation();

-- ---------------------------------------------------------------------------
-- 4. Draw limits
-- ---------------------------------------------------------------------------
create function app.check_payment_draw()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source   public.payments;
  v_out      public.payments;
  v_original public.payment_draws;
  v_on_source bigint;
  v_on_out    bigint;
begin
  -- Both rows are locked in id order, so two inserts can never wait on
  -- each other.
  perform 1
     from public.payments
    where id in (new.source_payment_id, new.out_payment_id)
    order by id
      for no key update;
  select * into v_source from public.payments where id = new.source_payment_id;
  select * into v_out from public.payments where id = new.out_payment_id;

  if v_source.id is null or v_out.id is null
     or new.club_id <> v_source.club_id
     or new.club_id <> v_out.club_id
     or v_source.direction <> 'in'
     or v_source.reverses_payment_id is not null
     or v_out.direction <> 'out' then
    raise exception using errcode = 'P0001', message = 'over_allocated';
  end if;

  -- A release row matches its original and is always whole.
  if new.reverses_draw_id is not null then
    select * into v_original from public.payment_draws where id = new.reverses_draw_id;
    if v_original.id is null
       or v_original.reverses_draw_id is not null
       or v_original.out_payment_id <> new.out_payment_id
       or v_original.source_payment_id <> new.source_payment_id
       or new.amount_sen <> -v_original.amount_sen then
      raise exception using errcode = 'P0001', message = 'over_allocated';
    end if;
  end if;

  select coalesce((select sum(amount_sen) from public.allocations where payment_id = new.source_payment_id), 0)
       + coalesce((select sum(amount_sen) from public.payment_draws where source_payment_id = new.source_payment_id), 0)
       + new.amount_sen
    into v_on_source;
  if v_on_source < 0 or v_on_source > v_source.amount_sen then
    raise exception using errcode = 'P0001', message = 'over_allocated';
  end if;

  select coalesce(sum(amount_sen), 0) + new.amount_sen into v_on_out
    from public.payment_draws
   where out_payment_id = new.out_payment_id;
  if v_on_out < 0 or v_on_out > v_out.amount_sen then
    raise exception using errcode = 'P0001', message = 'over_allocated';
  end if;

  return new;
end;
$$;

create trigger payment_draws_check
  before insert on public.payment_draws
  for each row execute function app.check_payment_draw();

-- ---------------------------------------------------------------------------
-- 5. The shape of a charge reversal
-- ---------------------------------------------------------------------------
-- A reversal row copies its original, has exactly the minus amount, cannot
-- reverse a reversal, and needs every sen set against the original to be
-- released first. The lock on the original makes a new allocation and a
-- reversal of the same charge wait for each other.
create function app.check_charge_reversal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_original public.charges;
begin
  if new.reverses_charge_id is null then
    return new;
  end if;

  select * into v_original
    from public.charges
   where id = new.reverses_charge_id
     for no key update;

  if v_original.id is null
     or v_original.reverses_charge_id is not null
     or new.club_id <> v_original.club_id
     or new.person_id <> v_original.person_id
     or new.payer_person_id <> v_original.payer_person_id
     or new.pot <> v_original.pot
     or new.kind <> v_original.kind
     or new.booking_id is distinct from v_original.booking_id
     or new.amount_sen <> -v_original.amount_sen
     or (select coalesce(sum(amount_sen), 0)
           from public.allocations
          where charge_id = v_original.id) <> 0 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  return new;
end;
$$;

create trigger charges_reversal_check
  before insert on public.charges
  for each row execute function app.check_charge_reversal();

-- ---------------------------------------------------------------------------
-- 6. The shape of a payment reversal
-- ---------------------------------------------------------------------------
-- A reversal row has the opposite direction and the same amount, method,
-- payer and club as its original, and cannot reverse a reversal.
create function app.check_payment_reversal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_original public.payments;
begin
  if new.reverses_payment_id is null then
    return new;
  end if;

  select * into v_original
    from public.payments
   where id = new.reverses_payment_id
     for no key update;

  if v_original.id is null
     or v_original.reverses_payment_id is not null
     or new.club_id <> v_original.club_id
     or new.direction = v_original.direction
     or new.amount_sen <> v_original.amount_sen
     or new.method <> v_original.method
     or new.payer_person_id <> v_original.payer_person_id then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  return new;
end;
$$;

create trigger payments_reversal_check
  before insert on public.payments
  for each row execute function app.check_payment_reversal();
