-- Payment proof and approval (spec 0008), child 2: cash and handovers.
-- Cash is a normal "in" payment with method cash and received_by_person_id
-- (spec 0002), marked from the board, a money view or the receipts queue.
-- Handovers to the owner are a small add only table. What a person holds is
-- worked out from those rows by app.cash_held, never stored.
--
-- cash_handovers is a money table: its people columns are never repointed by
-- a merge (spec 0004, step 10); every read follows the merge family instead.
--
-- Functions changed here start from their latest definition:
--   app.record_activity, app.activity_power, app.activity_undoable,
--   app.undo_activity, app.person_money, app.proof_row
--                                         20261227120000_payment_proofs.sql
--   app.game_pay_board                    20261227130000_payment_proofs_screens.sql

-- ---------------------------------------------------------------------------
-- 1. Handovers: cash a helper gave to the owner (AC-28). Add only.
-- ---------------------------------------------------------------------------
create table public.cash_handovers (
  id                   uuid primary key default gen_random_uuid(),
  club_id              uuid not null references public.clubs (id) on delete restrict,
  from_person_id       uuid not null references public.people (id) on delete restrict,
  to_person_id         uuid not null references public.people (id) on delete restrict,
  -- Above zero, except on a reversal row (the minus amount).
  amount_sen           integer not null,
  reverses_handover_id uuid references public.cash_handovers (id) on delete restrict,
  note                 text,
  actor_kind           text not null,
  actor_person_id      uuid references public.people (id) on delete restrict,
  created_at           timestamptz not null default now(),
  constraint cash_handovers_amount_check
    check (amount_sen <> 0 and (amount_sen > 0) = (reverses_handover_id is null)),
  constraint cash_handovers_people_check check (from_person_id <> to_person_id),
  constraint cash_handovers_note_check check (char_length(note) between 1 and 200),
  constraint cash_handovers_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint cash_handovers_actor_check
    check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.cash_handovers enable row level security;
revoke all on public.cash_handovers from anon, authenticated;

create index cash_handovers_from_idx on public.cash_handovers (club_id, from_person_id, created_at);
create index cash_handovers_from_person_idx on public.cash_handovers (from_person_id);
create index cash_handovers_to_person_idx on public.cash_handovers (to_person_id);
create index cash_handovers_actor_person_idx on public.cash_handovers (actor_person_id);
create unique index cash_handovers_reverses_key on public.cash_handovers (reverses_handover_id);

create trigger cash_handovers_no_change
  before update or delete on public.cash_handovers
  for each row execute function app.reject_change();
create trigger cash_handovers_no_truncate
  before truncate on public.cash_handovers
  for each statement execute function app.reject_change();

-- A reversal row matches the handover it reverses and is whole.
create function app.check_handover_reversal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_original public.cash_handovers;
begin
  if new.reverses_handover_id is null then
    return new;
  end if;
  select * into v_original from public.cash_handovers where id = new.reverses_handover_id;
  if v_original.id is null
     or v_original.reverses_handover_id is not null
     or v_original.club_id <> new.club_id
     or v_original.from_person_id <> new.from_person_id
     or v_original.to_person_id <> new.to_person_id
     or new.amount_sen <> -v_original.amount_sen then
    raise exception using errcode = 'P0001', message = 'money_rows_are_final';
  end if;
  return new;
end;
$$;

create trigger cash_handovers_reversal_check
  before insert on public.cash_handovers
  for each row execute function app.check_handover_reversal();

-- ---------------------------------------------------------------------------
-- 2. The new activity actions (spec 0007)
-- ---------------------------------------------------------------------------
alter table public.activity drop constraint activity_action_check;
alter table public.activity add constraint activity_action_check check (action in (
  'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
  'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
  'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
  'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved',
  'people_merged', 'merge_undone', 'member_joined', 'undo',
  'proof_sent', 'proof_withdrawn', 'proof_approved', 'proof_rejected',
  'payment_settings_changed', 'cash_recorded', 'cash_handed_over'
));

-- ---------------------------------------------------------------------------
-- 3. Held cash (AC-27), worked out from rows
-- ---------------------------------------------------------------------------
-- What a person holds: their live cash "in" payments as the receiver, minus
-- live cash refunds they handed over, minus live handovers from them. "Live"
-- is not a reversal row and not reversed. Follows the merge family.
create function app.cash_held(p_club_id uuid, p_person_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  with fam as (
    select app.family_of(app.resolve_person(p_person_id)) as person_id
  )
  select coalesce((
           select sum(case when p.direction = 'in' then p.amount_sen else -p.amount_sen end)
             from public.payments p
            where p.club_id = p_club_id
              and p.method = 'cash'
              and p.received_by_person_id in (select person_id from fam)
              and p.reverses_payment_id is null
              and not exists (select 1 from public.payments r where r.reverses_payment_id = p.id)
         ), 0)::bigint
       - coalesce((
           select sum(h.amount_sen)
             from public.cash_handovers h
            where h.club_id = p_club_id
              and h.from_person_id in (select person_id from fam)
              and h.reverses_handover_id is null
              and not exists (
                select 1 from public.cash_handovers r where r.reverses_handover_id = h.id
              )
         ), 0)::bigint;
$$;

-- Whether a person may hold the club's cash now: the active owner, or an
-- active helper with cash live.
create function app.is_cash_holder(p_club_id uuid, p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select m.status = 'active'
       and (m.role = 'owner'
            or (m.role = 'helper' and exists (
                  select 1 from public.helper_powers h
                   where h.member_id = m.id and h.power = 'cash' and h.revoked_at is null
               )))
      from public.club_members m
     where m.club_id = p_club_id
       and m.person_id = app.resolve_person(p_person_id)
  ), false);
$$;

-- Tells open money screens and every game whose charges a payment's live
-- allocations touch to read again.
create function app.signal_payment(p_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club uuid;
  v_game uuid;
begin
  select club_id into v_club from public.payments where id = p_payment_id;
  if v_club is null then
    return;
  end if;
  for v_game in
    select distinct b.game_id
      from public.allocations a
      join public.charges c on c.id = a.charge_id
      join public.bookings b on b.id = c.booking_id
     where a.payment_id = p_payment_id
  loop
    perform app.signal_game(v_game);
  end loop;
  perform app.signal_payments(v_club);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Marking cash (AC-23 to AC-26)
-- ---------------------------------------------------------------------------
-- One cash "in" payment from the payer, received by the caller (or, for the
-- owner, someone he picks). With a booking it covers the booking's open
-- charges; with a proof it covers the proof's targets and withdraws the
-- proof; with neither it covers the payer's open social charges oldest
-- first. Anything over becomes the payer's credit (spec 0002).
create function app.record_cash(
  p_actor                 app.actor,
  p_request_id            uuid,
  p_payer_person_id       uuid,
  p_amount_sen            integer,
  p_booking_id            uuid,
  p_received_by_person_id uuid,
  p_proof_id              uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result      jsonb;
  v_club        uuid;
  v_member      public.club_members;
  v_payer       uuid;
  v_booking     public.bookings;
  v_proof       public.payment_proofs;
  v_booking_payer uuid;
  v_received_by uuid;
  v_charges     uuid[];
  v_payment     uuid;
  v_allocated   jsonb;
  v_credit      bigint;
  v_covered     uuid[];
  v_people      uuid[];
  v_activity    uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'record_cash');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if p_payer_person_id is null
     or not exists (select 1 from public.people where id = p_payer_person_id) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_payer := app.resolve_person(p_payer_person_id);

  -- not_allowed: only the owner or a helper with cash live, with cash over
  -- the payer; with a proof also payments over the sender and every person
  -- it names (only someone who may see the receipt may close it). Nobody
  -- marks cash on their own money.
  if not app.is_cash_holder(v_club, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_proof_id is not null then
    select * into v_proof
      from public.payment_proofs pp
     where pp.id = p_proof_id and pp.club_id = v_club;
    if v_proof.id is null then
      raise exception using errcode = 'P0001', message = 'proof_not_found';
    end if;
    if app.resolve_person(v_proof.person_id) <> v_payer then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    perform app.require_proof_decider(p_actor, v_club, v_proof);
  end if;
  perform app.require_power(p_actor, v_club, 'cash', v_payer);

  if p_amount_sen is null or p_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  if p_booking_id is not null then
    if p_proof_id is not null then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    -- The lock order: the booking, then the money.
    select * into v_booking
      from public.bookings b
     where b.id = p_booking_id and b.club_id = v_club
       for update;
    if v_booking.id is null or v_booking.status not in ('active', 'expired') then
      raise exception using errcode = 'P0001', message = 'booking_not_found';
    end if;
    select c.payer_person_id into v_booking_payer
      from public.charges c
     where c.booking_id = v_booking.id
       and c.reverses_charge_id is null
       and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)
     order by c.created_at desc, c.id desc
     limit 1;
    if app.resolve_person(coalesce(v_booking_payer, app.payer_for(v_booking.person_id))) <> v_payer then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
  end if;

  -- The receiver: the caller, or for the owner the owner or an active
  -- helper with cash. A helper names only themselves. Never the payer.
  v_received_by := app.resolve_person(coalesce(p_received_by_person_id, p_actor.person_id));
  if v_received_by <> p_actor.person_id then
    v_member := app.actor_member(p_actor, v_club);
    if v_member.role <> 'owner' or not app.is_cash_holder(v_club, v_received_by) then
      raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
    end if;
  end if;
  if v_received_by = v_payer then
    raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
  end if;

  if p_proof_id is not null then
    -- The lock order: the bookings the proof names, then the proof.
    perform 1
       from public.bookings b
      where b.id in (
        select t.booking_id from public.payment_proof_targets t
         where t.proof_id = v_proof.id and t.kind = 'booking'
      )
      order by b.id
        for update;
    select * into v_proof from public.payment_proofs pp where pp.id = v_proof.id for update;
    if v_proof.status <> 'sent' then
      raise exception using errcode = 'P0001', message = 'proof_changed';
    end if;
  end if;

  perform app.lock_club_money(v_club);

  if p_proof_id is not null then
    select coalesce(array_agg(l.charge_id order by l.ord), '{}') into v_charges
      from app.targets_charge_list(v_club, v_payer, app.proof_targets_json(v_proof.id)) l;
  elsif p_booking_id is not null then
    select coalesce(array_agg(tc.charge_id order by tc.created_at, tc.charge_id), '{}')
      into v_charges
      from app.target_charges(v_club, v_payer, 'booking', v_booking.id, null) tc;
  else
    select coalesce(array_agg(tc.charge_id order by tc.created_at, tc.charge_id), '{}')
      into v_charges
      from app.target_charges(v_club, v_payer, 'balance', null, null) tc;
  end if;

  v_payment := app.record_payment(
    p_actor, v_club, v_payer, 'in', 'cash', p_amount_sen,
    v_received_by, now(), null, v_charges, null
  );

  v_allocated := app.payment_allocated(v_payment);
  select ps.unused_sen into v_credit from public.payment_states ps where ps.payment_id = v_payment;

  -- "Paid cash instead": the receipt closes in the same step (AC-24).
  if p_proof_id is not null then
    update public.payment_proofs
       set status = 'withdrawn', version = version + 1
     where id = v_proof.id;
  end if;

  select coalesce(array_agg(distinct (e ->> 'charge_id')::uuid), '{}'),
         coalesce(array_agg(distinct (e ->> 'person_id')::uuid), '{}')
    into v_covered, v_people
    from jsonb_array_elements(v_allocated) e;

  v_activity := app.record_activity(
    p_actor, v_club, 'cash_recorded', p_request_id, v_booking.game_id, v_booking.id, null, null,
    v_payment,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'amount_sen', p_amount_sen,
      'credit_sen', coalesce(v_credit, 0),
      'charge_ids', to_jsonb(v_covered),
      'payer_person_id', v_payer,
      'received_by_person_id', v_received_by,
      'withdrawn_proof_id', v_proof.id
    )),
    null,
    array[v_payer, v_received_by] || v_people
  );

  perform app.signal_payment(v_payment);
  if v_proof.id is not null then
    perform app.signal_proof(v_proof.id);
  end if;

  return app.save_request(
    p_request_id, p_actor, 'record_cash',
    jsonb_build_object(
      'payment_id', v_payment,
      'allocated', v_allocated,
      'credit_sen', coalesce(v_credit, 0),
      'payer_name', app.activity_name(v_club, v_payer),
      'received_by_name', app.activity_name(v_club, v_received_by),
      'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Handing cash to the owner (AC-28)
-- ---------------------------------------------------------------------------
create function app.record_handover(
  p_actor          app.actor,
  p_request_id     uuid,
  p_from_person_id uuid,
  p_amount_sen     integer,
  p_note           text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_from     uuid;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_held     bigint;
  v_id       uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'record_handover');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  if p_amount_sen is null or p_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  -- From someone of the club who is not the owner, with a short note at most.
  if p_from_person_id is null
     or not exists (select 1 from public.people where id = p_from_person_id) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_from := app.resolve_person(p_from_person_id);
  if v_from = p_actor.person_id
     or not exists (
       select 1 from public.club_members m where m.club_id = v_club and m.person_id = v_from
     )
     or char_length(v_note) > 200 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  perform app.lock_club_money(v_club);
  v_held := app.cash_held(v_club, v_from);
  if p_amount_sen > v_held then
    raise exception using errcode = 'P0001', message = 'more_than_held';
  end if;

  insert into public.cash_handovers
    (club_id, from_person_id, to_person_id, amount_sen, note, actor_kind, actor_person_id)
  values
    (v_club, v_from, p_actor.person_id, p_amount_sen, v_note, p_actor.kind, p_actor.person_id)
  returning id into v_id;

  v_activity := app.record_activity(
    p_actor, v_club, 'cash_handed_over', p_request_id, null, null, null, null, null,
    jsonb_build_object('held_sen', v_held),
    jsonb_build_object(
      'handover_id', v_id,
      'from_person_id', v_from,
      'amount_sen', p_amount_sen
    ),
    v_note,
    array[v_from, p_actor.person_id]
  );

  perform app.signal_payments(v_club);

  return app.save_request(
    p_request_id, p_actor, 'record_handover',
    jsonb_build_object(
      'handover_id', v_id,
      'from_name', app.activity_name(v_club, v_from),
      'held_sen', v_held - p_amount_sen,
      'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Reads: the cash page and who may receive cash
-- ---------------------------------------------------------------------------
-- One person's cash entries, newest first: cash taken, cash refunds handed
-- out, and handovers to the owner. Reversal rows are not entries; the entry
-- they reverse shows as reversed.
create function app.cash_entries(p_club_id uuid, p_person_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with fam as (
    select app.family_of(app.resolve_person(p_person_id)) as person_id
  ),
  entries as (
    select case when p.direction = 'in' then 'cash_in' else 'refund' end as kind,
           p.amount_sen::bigint as amount_sen,
           p.created_at as at,
           p.payer_person_id as other_person_id,
           exists (select 1 from public.payments r where r.reverses_payment_id = p.id) as reversed,
           p.id
      from public.payments p
     where p.club_id = p_club_id
       and p.method = 'cash'
       and p.received_by_person_id in (select person_id from fam)
       and p.reverses_payment_id is null
    union all
    select 'handover',
           h.amount_sen::bigint,
           h.created_at,
           h.to_person_id,
           exists (select 1 from public.cash_handovers r where r.reverses_handover_id = h.id),
           h.id
      from public.cash_handovers h
     where h.club_id = p_club_id
       and h.from_person_id in (select person_id from fam)
       and h.reverses_handover_id is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id,
           'kind', e.kind,
           'amount_sen', e.amount_sen,
           'at', e.at,
           'other_name', app.activity_name(p_club_id, e.other_person_id),
           'reversed', e.reversed
         ) order by e.at desc, e.id desc), '[]'::jsonb)
    from (select * from entries order by at desc, id desc limit 50) e;
$$;

-- The cash page (AC-27). The owner sees everyone who holds cash or may hold
-- it (himself first), and one person's entries when he names them. A helper
-- with cash sees only their own held amount and entries.
create function app.cash_page(p_actor app.actor, p_person_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_member public.club_members;
  v_person uuid;
begin
  v_member := app.actor_member(p_actor, v_club);
  if v_member.id is null or v_member.status <> 'active'
     or not app.is_cash_holder(v_club, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  if v_member.role <> 'owner' then
    if p_person_id is not null and app.resolve_person(p_person_id) <> p_actor.person_id then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
    v_person := p_actor.person_id;
  elsif p_person_id is not null then
    if not exists (select 1 from public.people where id = p_person_id) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
    v_person := app.resolve_person(p_person_id);
  end if;

  if v_person is not null then
    return jsonb_build_object(
      'is_owner', v_member.role = 'owner',
      'people', jsonb_build_array(jsonb_build_object(
        'person_id', v_person,
        'display_name', app.activity_name(v_club, v_person),
        'held_sen', app.cash_held(v_club, v_person),
        'is_owner', v_person = (
          select m.person_id from public.club_members m
           where m.club_id = v_club and m.role = 'owner' and m.status = 'active'
           limit 1
        )
      )),
      'entries', app.cash_entries(v_club, v_person)
    );
  end if;

  return (
    with candidates as (
      select m.person_id
        from public.club_members m
       where m.club_id = v_club
         and app.is_cash_holder(v_club, m.person_id)
      union
      select app.resolve_person(p.received_by_person_id)
        from public.payments p
       where p.club_id = v_club and p.method = 'cash'
      union
      select app.resolve_person(h.from_person_id)
        from public.cash_handovers h
       where h.club_id = v_club
    ),
    held as (
      select c.person_id,
             app.cash_held(v_club, c.person_id) as held_sen,
             c.person_id = p_actor.person_id as is_owner,
             app.is_cash_holder(v_club, c.person_id) as may_hold
        from candidates c
       where c.person_id is not null
    )
    select jsonb_build_object(
      'is_owner', true,
      'people', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'person_id', h.person_id,
                 'display_name', app.activity_name(v_club, h.person_id),
                 'held_sen', h.held_sen,
                 'is_owner', h.is_owner
               ) order by h.is_owner desc, h.held_sen desc,
                          app.activity_name(v_club, h.person_id), h.person_id)
          from held h
         where h.is_owner or h.may_hold or h.held_sen <> 0
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- Who the caller may name as having received cash (AC-25): for the owner,
-- himself and every active helper with cash; for a helper, only themselves.
create function app.cash_receivers(p_actor app.actor)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_member public.club_members;
begin
  v_member := app.actor_member(p_actor, v_club);
  if v_member.id is null or not app.is_cash_holder(v_club, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'person_id', m.person_id,
             'display_name', app.activity_name(v_club, m.person_id),
             'is_self', m.person_id = p_actor.person_id
           ) order by m.person_id <> p_actor.person_id,
                      app.activity_name(v_club, m.person_id), m.person_id)
      from public.club_members m
     where m.club_id = v_club
       and app.is_cash_holder(v_club, m.person_id)
       and (v_member.role = 'owner' or m.person_id = p_actor.person_id)
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Changed functions
-- ---------------------------------------------------------------------------
-- The new actions: cash_recorded and cash_handed_over, both in the cash area.
create or replace function app.record_activity(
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

-- Undoing cash needs cash over the payer; a handover is the owner's.
create or replace function app.activity_power(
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
$$;

create or replace function app.activity_undoable(p_row public.activity, p_actor app.actor)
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
       'charge_added', 'payment_recorded', 'role_changed', 'powers_changed',
       'proof_approved', 'proof_rejected', 'cash_recorded', 'cash_handed_over'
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

-- Undo of cash_recorded (cash over the payer, refused once the cash was
-- handed over) and cash_handed_over (owner only, a reversal row).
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
  v_proof    public.payment_proofs;
  v_handover public.cash_handovers;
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
       'proof_approved', 'proof_rejected', 'cash_recorded', 'cash_handed_over'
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
    -- The subject locks, in the umbrella order: the proof, then the money.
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

  return app.save_request(
    p_request_id, p_actor, 'undo_activity',
    jsonb_build_object('undo_activity_id', v_undo, 'activity_id', v_row.id)
  );
end;
$$;

-- The board (AC-23): who holds the cash of a paid row, the booking's payer,
-- and whether the caller may mark cash for it.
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
    select b.id from public.bookings b where b.game_id = v_game.id and b.status = 'active'
  );

  return (
    with s as (
      select * from app.booking_pay_states(v_ids)
    ),
    rows as (
      select b.id as booking_id, b.person_id, sp.slot_no, s.state, s.owed_sen,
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
               )) order by r.slot_no)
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

-- The money view (AC-24): whether the caller may mark cash for this person.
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

-- A queue row (AC-24): whether "Paid cash instead" shows.
create or replace function app.proof_row(p_actor app.actor, p_proof public.payment_proofs)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'proof_id', p_proof.id,
    'version', p_proof.version,
    'status', p_proof.status,
    'sender_person_id', p_proof.person_id,
    'sender_name', app.activity_name(p_proof.club_id, p_proof.person_id),
    'last4', app.last4(p_proof.person_id),
    'method', p_proof.method,
    'claimed_amount_sen', p_proof.claimed_amount_sen,
    'created_at', p_proof.created_at,
    'path', p_proof.path,
    'can_decide', app.can_decide_proof(p_actor, p_proof),
    'can_cash_instead', p_proof.status = 'sent'
                        and app.can_decide_proof(p_actor, p_proof)
                        and app.has_power(p_actor, p_proof.club_id, 'cash', p_proof.person_id),
    'targets', app.targets_view(
      p_proof.club_id, p_proof.person_id, app.proof_targets_json(p_proof.id)
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- 8. api wrappers (the caller is app.current_actor(), which checks the
-- session first)
-- ---------------------------------------------------------------------------
create function api.record_cash(
  request_id            uuid,
  payer_person_id       uuid,
  amount_sen            integer,
  booking_id            uuid default null,
  received_by_person_id uuid default null,
  proof_id              uuid default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.record_cash(
    app.current_actor(), request_id, payer_person_id, amount_sen, booking_id,
    received_by_person_id, proof_id
  );
$$;

create function api.record_handover(
  request_id     uuid,
  from_person_id uuid,
  amount_sen     integer,
  note           text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.record_handover(app.current_actor(), request_id, from_person_id, amount_sen, note);
$$;

create function api.cash_held(person_id uuid default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.cash_page(app.current_actor(), person_id);
$$;

create function api.cash_receivers()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.cash_receivers(app.current_actor());
$$;

-- ---------------------------------------------------------------------------
-- 9. Grants: the app functions the wrappers call, and the wrappers
-- ---------------------------------------------------------------------------
grant execute on function app.record_cash(app.actor, uuid, uuid, integer, uuid, uuid, uuid)
  to authenticated;
grant execute on function app.record_handover(app.actor, uuid, uuid, integer, text)
  to authenticated;
grant execute on function app.cash_page(app.actor, uuid) to authenticated;
grant execute on function app.cash_receivers(app.actor) to authenticated;

grant execute on function api.record_cash(uuid, uuid, integer, uuid, uuid, uuid) to authenticated;
grant execute on function api.record_handover(uuid, uuid, integer, text) to authenticated;
grant execute on function api.cash_held(uuid) to authenticated;
grant execute on function api.cash_receivers() to authenticated;
