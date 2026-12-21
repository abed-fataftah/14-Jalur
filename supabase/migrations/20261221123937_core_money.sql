-- Core money (spec 0002, build step 2).
-- Money is kept as lists that are only ever added to: what is owed
-- (charges), what was received or paid out (payments), which money covers
-- which debt (allocations) and which payment money going back out comes
-- from (payment_draws). A balance is never stored. It is summed from rows.
-- The guards that make these rows final arrive in the next migration.

-- ---------------------------------------------------------------------------
-- 1. Person merges (global). Feature 5 owns the merge action that fills it.
-- ---------------------------------------------------------------------------
create table public.person_merges (
  id               uuid primary key default gen_random_uuid(),
  loser_person_id  uuid not null references public.people (id) on delete restrict,
  winner_person_id uuid not null references public.people (id) on delete restrict,
  -- One entry per plain row that was repointed: table, row id, column.
  moved            jsonb not null default '[]'::jsonb,
  actor_kind       text not null,
  actor_person_id  uuid references public.people (id) on delete restrict,
  undone_at        timestamptz,
  created_at       timestamptz not null default now(),
  constraint person_merges_winner_check check (winner_person_id <> loser_person_id),
  constraint person_merges_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint person_merges_actor_check
    check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.person_merges enable row level security;
revoke all on public.person_merges from anon, authenticated;

create unique index person_merges_live_loser_key
  on public.person_merges (loser_person_id)
  where undone_at is null;
create index person_merges_loser_idx on public.person_merges (loser_person_id);
create index person_merges_winner_idx on public.person_merges (winner_person_id);
create index person_merges_actor_person_idx on public.person_merges (actor_person_id);

-- ---------------------------------------------------------------------------
-- 2. Charges: what is owed
-- ---------------------------------------------------------------------------
create table public.charges (
  id                 uuid primary key default gen_random_uuid(),
  club_id            uuid not null references public.clubs (id) on delete restrict,
  -- Who the charge is about.
  person_id          uuid not null references public.people (id) on delete restrict,
  -- Whose balance it lands on. Copied when the charge is made, never moved.
  payer_person_id    uuid not null references public.people (id) on delete restrict,
  pot                text not null,
  kind               text not null,
  -- Above zero, except on a reversal row, which has the minus amount.
  amount_sen         integer not null,
  reverses_charge_id uuid references public.charges (id) on delete restrict,
  booking_id         uuid references public.bookings (id) on delete restrict,
  reason             text,
  actor_kind         text not null,
  actor_person_id    uuid references public.people (id) on delete restrict,
  created_at         timestamptz not null default now(),
  constraint charges_pot_check check (pot in ('social', 'team')),
  constraint charges_kind_check check (kind in ('booking', 'adjustment')),
  constraint charges_amount_sen_check
    check (amount_sen <> 0 and (amount_sen > 0) = (reverses_charge_id is null)),
  constraint charges_booking_id_check check (kind <> 'booking' or booking_id is not null),
  constraint charges_reason_check check (
    (kind <> 'adjustment' and reverses_charge_id is null)
    or (reason is not null and btrim(reason) <> '')
  ),
  constraint charges_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint charges_actor_check check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.charges enable row level security;
revoke all on public.charges from anon, authenticated;

create index charges_payer_idx on public.charges (club_id, payer_person_id, created_at);
create index charges_payer_person_idx on public.charges (payer_person_id);
create index charges_booking_idx on public.charges (booking_id);
create index charges_person_idx on public.charges (person_id);
create index charges_actor_person_idx on public.charges (actor_person_id);

-- ---------------------------------------------------------------------------
-- 3. Payments: money really received (in) or paid back out (out)
-- ---------------------------------------------------------------------------
create table public.payments (
  id                    uuid primary key default gen_random_uuid(),
  club_id               uuid not null references public.clubs (id) on delete restrict,
  -- Who sent the money, or who received a refund.
  payer_person_id       uuid not null references public.people (id) on delete restrict,
  direction             text not null,
  method                text not null,
  -- The amount really received or paid out.
  amount_sen            integer not null,
  -- When the money really moved.
  received_at           timestamptz not null default now(),
  -- For cash: the admin who took the money or handed it over.
  received_by_person_id uuid references public.people (id) on delete restrict,
  reverses_payment_id   uuid references public.payments (id) on delete restrict,
  note                  text,
  actor_kind            text not null,
  actor_person_id       uuid references public.people (id) on delete restrict,
  created_at            timestamptz not null default now(),
  constraint payments_direction_check check (direction in ('in', 'out')),
  constraint payments_method_check check (method in ('transfer', 'qr', 'cash', 'grant')),
  constraint payments_amount_sen_check check (amount_sen > 0),
  constraint payments_received_by_check
    check (method <> 'cash' or received_by_person_id is not null),
  constraint payments_note_check check (
    (method <> 'grant' and reverses_payment_id is null)
    or (note is not null and btrim(note) <> '')
  ),
  -- A grant is credit given by hand with no money received. It goes out
  -- only as the reversal of a grant.
  constraint payments_grant_check
    check (method <> 'grant' or direction = 'in' or reverses_payment_id is not null),
  constraint payments_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint payments_actor_check check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.payments enable row level security;
revoke all on public.payments from anon, authenticated;

create index payments_payer_idx on public.payments (club_id, payer_person_id, received_at);
create index payments_payer_person_idx on public.payments (payer_person_id);
create index payments_received_by_person_idx on public.payments (received_by_person_id);
create index payments_actor_person_idx on public.payments (actor_person_id);

-- ---------------------------------------------------------------------------
-- 4. Allocations: which payment covers which charge
-- ---------------------------------------------------------------------------
create table public.allocations (
  id                     uuid primary key default gen_random_uuid(),
  club_id                uuid not null references public.clubs (id) on delete restrict,
  payment_id             uuid not null references public.payments (id) on delete restrict,
  charge_id              uuid not null references public.charges (id) on delete restrict,
  -- Above zero, except on a release row, which has the minus amount.
  amount_sen             integer not null,
  -- named: the sender asked for this charge. auto: credit used oldest first.
  source                 text not null,
  reverses_allocation_id uuid references public.allocations (id) on delete restrict,
  actor_kind             text not null,
  actor_person_id        uuid references public.people (id) on delete restrict,
  created_at             timestamptz not null default now(),
  constraint allocations_amount_sen_check
    check (amount_sen <> 0 and (amount_sen > 0) = (reverses_allocation_id is null)),
  constraint allocations_source_check check (source in ('named', 'auto')),
  constraint allocations_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint allocations_actor_check
    check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.allocations enable row level security;
revoke all on public.allocations from anon, authenticated;

create index allocations_club_idx on public.allocations (club_id);
create index allocations_charge_idx on public.allocations (charge_id);
create index allocations_payment_idx on public.allocations (payment_id);
create index allocations_actor_person_idx on public.allocations (actor_person_id);

-- ---------------------------------------------------------------------------
-- 5. Payment draws: which payment money going back out comes from
-- ---------------------------------------------------------------------------
-- The unused part of an "in" payment is its amount, minus the allocations
-- from it, minus the draws on it. This one number is what stops refunded
-- money from being spent again.
create table public.payment_draws (
  id                uuid primary key default gen_random_uuid(),
  club_id           uuid not null references public.clubs (id) on delete restrict,
  -- A refund, or the reversal of an "in" payment.
  out_payment_id    uuid not null references public.payments (id) on delete restrict,
  -- The "in" payment the money is taken from.
  source_payment_id uuid not null references public.payments (id) on delete restrict,
  -- Above zero, except on a release row, which has the minus amount.
  amount_sen        integer not null,
  reverses_draw_id  uuid references public.payment_draws (id) on delete restrict,
  actor_kind        text not null,
  actor_person_id   uuid references public.people (id) on delete restrict,
  created_at        timestamptz not null default now(),
  constraint payment_draws_amount_sen_check
    check (amount_sen <> 0 and (amount_sen > 0) = (reverses_draw_id is null)),
  constraint payment_draws_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint payment_draws_actor_check
    check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.payment_draws enable row level security;
revoke all on public.payment_draws from anon, authenticated;

create index payment_draws_club_idx on public.payment_draws (club_id);
create index payment_draws_out_payment_idx on public.payment_draws (out_payment_id);
create index payment_draws_source_payment_idx on public.payment_draws (source_payment_id);
create index payment_draws_actor_person_idx on public.payment_draws (actor_person_id);

-- ---------------------------------------------------------------------------
-- 6. The two read views
-- ---------------------------------------------------------------------------
-- Later features read "is this booking paid" from charge_states, never from
-- a stored flag. Both views run with the rights of whoever asks.
create view public.charge_states
with (security_invoker = true)
as
select c.id as charge_id,
       c.club_id,
       c.person_id,
       c.payer_person_id,
       c.pot,
       c.kind,
       c.booking_id,
       c.amount_sen,
       (r.id is not null) as reversed,
       coalesce(a.allocated_sen, 0)::bigint as allocated_sen,
       (case
          when r.id is not null then 0
          else c.amount_sen - coalesce(a.allocated_sen, 0)
        end)::bigint as open_sen
  from public.charges c
  left join public.charges r on r.reverses_charge_id = c.id
  left join lateral (
    select sum(al.amount_sen) as allocated_sen
      from public.allocations al
     where al.charge_id = c.id
  ) a on true
 where c.reverses_charge_id is null;

create view public.payment_states
with (security_invoker = true)
as
select p.id as payment_id,
       p.club_id,
       p.payer_person_id,
       p.direction,
       p.method,
       p.amount_sen,
       (r.id is not null) as reversed,
       coalesce(a.allocated_sen, 0)::bigint as allocated_sen,
       coalesce(d.drawn_sen, 0)::bigint as drawn_sen,
       (case
          when p.direction = 'in'
            then p.amount_sen - coalesce(a.allocated_sen, 0) - coalesce(d.drawn_sen, 0)
          else 0
        end)::bigint as unused_sen
  from public.payments p
  left join public.payments r on r.reverses_payment_id = p.id
  left join lateral (
    select sum(al.amount_sen) as allocated_sen
      from public.allocations al
     where al.payment_id = p.id
  ) a on true
  left join lateral (
    select sum(dr.amount_sen) as drawn_sen
      from public.payment_draws dr
     where dr.source_payment_id = p.id
  ) d on true
 where p.reverses_payment_id is null;

revoke all on public.charge_states from anon, authenticated;
revoke all on public.payment_states from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Inner helpers that change nothing
-- ---------------------------------------------------------------------------
-- The inner helpers trust their caller for permission. None of them is
-- granted to any role, except the two reads the api wrappers call.

-- The winner for a merged person, and the same id otherwise.
create function app.resolve_person(p_person_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select coalesce(merged_into_id, id) into v_id
    from public.people
   where id = p_person_id;
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'person_not_found';
  end if;
  return v_id;
end;
$$;

-- Whose balance a new charge for this person lands on: the responsible
-- person when there is one, else the person.
create function app.payer_for(p_person_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_person      uuid := app.resolve_person(p_person_id);
  v_responsible uuid;
begin
  select responsible_person_id into v_responsible
    from public.people
   where id = v_person;
  if v_responsible is null then
    return v_person;
  end if;
  return app.resolve_person(v_responsible);
end;
$$;

-- The family of a person who is not merged: that person plus everyone
-- merged into them. Every money sum for a person goes through this.
create function app.family_of(p_person_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id
    from public.people
   where id = p_person_id or merged_into_id = p_person_id;
$$;

-- The one lock for all money of a club. Held until the transaction ends, so
-- the money steps of one club run one at a time. "for no key update" does
-- not block new rows that point at the club, so bookings are not slowed.
create function app.lock_club_money(p_club_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.clubs where id = p_club_id for no key update;
  if not found then
    raise exception using errcode = 'P0001', message = 'club_not_found';
  end if;
end;
$$;

-- What the payer still owes and their unused credit in one club, worked out
-- only from rows. Asking with a merged person's id gives the winner's answer.
create function app.balance(p_club_id uuid, p_person_id uuid)
returns table (owed_sen bigint, credit_sen bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_person uuid := app.resolve_person(p_person_id);
begin
  return query
  select
    (select coalesce(sum(cs.open_sen), 0)::bigint
       from public.charge_states cs
      where cs.club_id = p_club_id
        and cs.payer_person_id in (select app.family_of(v_person))),
    (select coalesce(sum(ps.unused_sen), 0)::bigint
       from public.payment_states ps
      where ps.club_id = p_club_id
        and ps.direction = 'in'
        and ps.payer_person_id in (select app.family_of(v_person)));
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Inner helpers that write money
-- ---------------------------------------------------------------------------

-- Uses the payer's credit on their open charges, oldest charge first and
-- oldest payment first. Returns the sen newly allocated.
create function app.apply_credit(p_actor app.actor, p_club_id uuid, p_payer_person_id uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payer   uuid;
  v_charge  record;
  v_payment record;
  v_open    bigint;
  v_take    bigint;
  v_total   bigint := 0;
begin
  perform app.lock_club_money(p_club_id);
  v_payer := app.resolve_person(p_payer_person_id);

  for v_charge in
    select cs.charge_id, cs.open_sen
      from public.charge_states cs
      join public.charges c on c.id = cs.charge_id
     where cs.club_id = p_club_id
       and cs.payer_person_id in (select app.family_of(v_payer))
       and cs.open_sen > 0
     order by c.created_at, c.id
  loop
    v_open := v_charge.open_sen;

    for v_payment in
      select ps.payment_id, ps.unused_sen
        from public.payment_states ps
        join public.payments p on p.id = ps.payment_id
       where ps.club_id = p_club_id
         and ps.direction = 'in'
         and ps.payer_person_id in (select app.family_of(v_payer))
         and ps.unused_sen > 0
       order by p.received_at, p.id
    loop
      v_take := least(v_open, v_payment.unused_sen);
      insert into public.allocations
        (club_id, payment_id, charge_id, amount_sen, source, actor_kind, actor_person_id)
      values
        (p_club_id, v_payment.payment_id, v_charge.charge_id, v_take, 'auto',
         p_actor.kind, p_actor.person_id);
      v_open := v_open - v_take;
      v_total := v_total + v_take;
      exit when v_open = 0;
    end loop;

    -- The credit ran out before this charge was covered.
    exit when v_open > 0;
  end loop;

  return v_total;
end;
$$;

-- Adds a charge and covers it at once with credit the payer already has.
create function app.add_charge(
  p_actor      app.actor,
  p_club_id    uuid,
  p_person_id  uuid,
  p_pot        text,
  p_kind       text,
  p_amount_sen integer,
  p_booking_id uuid default null,
  p_reason     text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person  uuid;
  v_payer   uuid;
  v_booking public.bookings;
  v_id      uuid;
begin
  perform app.lock_club_money(p_club_id);

  if p_amount_sen is null or p_amount_sen <= 0 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;
  if p_pot is null or p_pot not in ('social', 'team')
     or p_kind is null or p_kind not in ('booking', 'adjustment')
     or (p_kind = 'booking' and p_booking_id is null) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if p_kind = 'adjustment' and (p_reason is null or btrim(p_reason) = '') then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;

  v_person := app.resolve_person(p_person_id);
  v_payer := app.payer_for(v_person);

  if not exists (
    select 1 from public.club_members
     where club_id = p_club_id and person_id = v_payer
  ) then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;

  if p_booking_id is not null then
    select * into v_booking from public.bookings where id = p_booking_id;
    if not found
       or v_booking.club_id <> p_club_id
       or app.resolve_person(v_booking.person_id) <> v_person then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
  end if;

  insert into public.charges
    (club_id, person_id, payer_person_id, pot, kind, amount_sen, booking_id, reason,
     actor_kind, actor_person_id)
  values
    (p_club_id, v_person, v_payer, p_pot, p_kind, p_amount_sen, p_booking_id, p_reason,
     p_actor.kind, p_actor.person_id)
  returning id into v_id;

  perform app.apply_credit(p_actor, p_club_id, v_payer);
  return v_id;
end;
$$;

-- Records money received. It covers the named charges first, in the order
-- given, then the sender's own oldest open charges. Whatever is left stays
-- as the sender's credit. Refunds (direction "out") arrive with the
-- corrections migration.
create function app.record_payment(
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
  v_charge_id   uuid;
  v_state       public.charge_states;
begin
  perform app.lock_club_money(p_club_id);

  if p_amount_sen is null or p_amount_sen <= 0 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;
  if p_direction is distinct from 'in'
     or p_method is null or p_method not in ('transfer', 'qr', 'cash', 'grant')
     or (p_method = 'cash' and p_received_by_person_id is null) then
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

  insert into public.payments
    (club_id, payer_person_id, direction, method, amount_sen, received_at,
     received_by_person_id, note, actor_kind, actor_person_id)
  values
    (p_club_id, v_payer, 'in', p_method, p_amount_sen, coalesce(p_received_at, now()),
     v_received_by, p_note, p_actor.kind, p_actor.person_id)
  returning id into v_id;

  v_left := p_amount_sen;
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
-- 9. System actions: the request safe doors for server work and for tests
-- ---------------------------------------------------------------------------
-- Each one refuses any actor that is not the system, then takes a lock on
-- the request id so two calls with one id run one after the other. A repeat
-- returns the stored result and writes nothing.
create function app.system_add_charge(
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
  v_result jsonb;
  v_id     uuid;
  v_open   bigint;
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

  return app.save_request(
    p_request_id, p_actor, 'system_add_charge',
    jsonb_build_object('charge_id', v_id, 'open_sen', v_open)
  );
end;
$$;

create function app.system_record_payment(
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
  v_result jsonb;
  v_id     uuid;
  v_state  public.payment_states;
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

  return app.save_request(
    p_request_id, p_actor, 'system_record_payment',
    jsonb_build_object(
      'payment_id', v_id,
      'allocated_sen', v_state.allocated_sen,
      'unused_sen', v_state.unused_sen
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Wrappers: what the server calls with the secret key
-- ---------------------------------------------------------------------------
create function api.system_add_charge(
  request_id uuid,
  club_id    uuid,
  person_id  uuid,
  pot        text,
  kind       text,
  amount_sen integer,
  booking_id uuid default null,
  reason     text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.system_add_charge(
    app.system_actor(), request_id, club_id, person_id, pot, kind, amount_sen,
    booking_id, reason
  );
$$;

create function api.system_record_payment(
  request_id            uuid,
  club_id               uuid,
  payer_person_id       uuid,
  direction             text,
  method                text,
  amount_sen            integer,
  received_by_person_id uuid default null,
  received_at           timestamptz default null,
  note                  text default null,
  charge_ids            uuid[] default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.system_record_payment(
    app.system_actor(), request_id, club_id, payer_person_id, direction, method,
    amount_sen, received_by_person_id, received_at, note, charge_ids
  );
$$;

create function api.system_balance(club_id uuid, person_id uuid)
returns table (owed_sen bigint, credit_sen bigint)
language sql
security invoker
set search_path = ''
as $$
  select b.owed_sen, b.credit_sen from app.balance(club_id, person_id) b;
$$;

grant execute on function app.system_add_charge(
  app.actor, uuid, uuid, uuid, text, text, integer, uuid, text
) to service_role;
grant execute on function app.system_record_payment(
  app.actor, uuid, uuid, uuid, text, text, integer, uuid, timestamptz, text, uuid[]
) to service_role;
-- The read wrapper runs as the caller, so the caller needs the inner read.
grant execute on function app.balance(uuid, uuid) to service_role;

grant execute on function api.system_add_charge(
  uuid, uuid, uuid, text, text, integer, uuid, text
) to service_role;
grant execute on function api.system_record_payment(
  uuid, uuid, uuid, text, text, integer, uuid, timestamptz, text, uuid[]
) to service_role;
grant execute on function api.system_balance(uuid, uuid) to service_role;
