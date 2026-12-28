-- Payment proof and approval (spec 0008), child 1: receipts and approval.
-- A player sends a receipt picture with what it covers; the owner or a
-- payments helper approves it (one "in" payment through app.record_payment,
-- linked by payments.proof_id) or rejects it with a reason. Every booking's
-- money state is worked out at read time by app.booking_pay_states, never
-- stored. Approvals and rejections are undone from the activity record.
--
-- Functions changed here start from their latest definition:
--   app.record_payment, app.reverse_payment   20261221124545_money_corrections.sql
--   app.record_activity, app.activity_power,
--   app.activity_undoable                      20261226120000_activity_record.sql
--   app.undo_activity                          20261226150000_activity_record_money.sql
--   app.merge_people, app.undo_merge           20261226140000_activity_record_owner.sql

-- ---------------------------------------------------------------------------
-- 1. Club payment settings (AC-21)
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column payee_names text[] not null default '{}',
  add column payment_qr_path text,
  add column bank_name text,
  add column bank_account_no text,
  add column bank_account_holder text,
  add constraint clubs_payee_names_check check (cardinality(payee_names) <= 5),
  add constraint clubs_bank_name_check check (char_length(bank_name) between 1 and 80),
  add constraint clubs_bank_account_no_check
    check (bank_account_no ~ '^[0-9 ]+$'
           and char_length(replace(bank_account_no, ' ', '')) between 6 and 20),
  add constraint clubs_bank_account_holder_check
    check (char_length(bank_account_holder) between 1 and 80);

-- ---------------------------------------------------------------------------
-- 2. Payment proofs: one receipt picture and what it covers
-- ---------------------------------------------------------------------------
create table public.payment_proofs (
  id                    uuid primary key default gen_random_uuid(),
  club_id               uuid not null references public.clubs (id) on delete restrict,
  -- The sender: whose money it is, and the payer of the approval payment.
  person_id             uuid not null references public.people (id) on delete restrict,
  -- The sender, or the admin who attached it for them.
  uploaded_by_person_id uuid not null references public.people (id) on delete restrict,
  path                  text not null,
  -- SHA-256 of the original picture as the browser reported it. Advisory.
  fingerprint           text not null,
  -- SHA-256 of the stored bytes, written by the reading job (child 4).
  stored_hash           text,
  method                text not null,
  claimed_amount_sen    integer not null,
  status                text not null default 'sent',
  reject_reason         text,
  decided_by_person_id  uuid references public.people (id) on delete restrict,
  decided_at            timestamptz,
  -- Raised on every status change. A stale screen gets proof_changed.
  version               integer not null default 1,
  created_at            timestamptz not null default now(),
  constraint payment_proofs_path_key unique (path),
  constraint payment_proofs_fingerprint_check check (fingerprint ~ '^[0-9a-f]{64}$'),
  constraint payment_proofs_stored_hash_check check (stored_hash ~ '^[0-9a-f]{64}$'),
  constraint payment_proofs_method_check check (method in ('qr', 'transfer')),
  constraint payment_proofs_claimed_amount_sen_check
    check (claimed_amount_sen between 1 and 999999),
  constraint payment_proofs_status_check
    check (status in ('sent', 'approved', 'rejected', 'withdrawn')),
  constraint payment_proofs_reject_reason_check check (
    reject_reason in ('amount_mismatch', 'unreadable', 'wrong_account', 'already_used',
                      'no_money_arrived')
  ),
  constraint payment_proofs_rejected_check
    check ((status = 'rejected') = (reject_reason is not null)),
  constraint payment_proofs_decided_check
    check ((status in ('approved', 'rejected')) = (decided_by_person_id is not null)),
  constraint payment_proofs_decided_at_check
    check ((decided_by_person_id is null) = (decided_at is null)),
  constraint payment_proofs_version_check check (version >= 1)
);
alter table public.payment_proofs enable row level security;
revoke all on public.payment_proofs from anon, authenticated;

create index payment_proofs_queue_idx on public.payment_proofs (club_id, status, created_at);
create index payment_proofs_person_idx on public.payment_proofs (person_id, created_at);
create index payment_proofs_fingerprint_idx on public.payment_proofs (fingerprint);
create index payment_proofs_uploaded_by_idx on public.payment_proofs (uploaded_by_person_id);
create index payment_proofs_decided_by_idx on public.payment_proofs (decided_by_person_id);

-- Only these moves: sent to approved, rejected or withdrawn; approved or
-- rejected back to sent (undo). withdrawn is final. Every move raises the
-- version by one. Apart from the status group, only the people columns may
-- change (a merge repoints them), and stored_hash may be written once.
create function app.check_proof_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = 'P0001', message = 'proof_rows_are_final';
  end if;

  if new.id <> old.id
     or new.club_id <> old.club_id
     or new.path <> old.path
     or new.fingerprint <> old.fingerprint
     or new.method <> old.method
     or new.claimed_amount_sen <> old.claimed_amount_sen
     or new.created_at <> old.created_at
     or (old.stored_hash is not null and new.stored_hash is distinct from old.stored_hash) then
    raise exception using errcode = 'P0001', message = 'proof_rows_are_final';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'sent' and new.status in ('approved', 'rejected', 'withdrawn'))
      or (old.status in ('approved', 'rejected') and new.status = 'sent')
    ) or new.version <> old.version + 1 then
      raise exception using errcode = 'P0001', message = 'proof_changed';
    end if;
  elsif new.version <> old.version
     or new.reject_reason is distinct from old.reject_reason
     or new.decided_at is distinct from old.decided_at
     or (new.decided_by_person_id is null) <> (old.decided_by_person_id is null) then
    raise exception using errcode = 'P0001', message = 'proof_changed';
  end if;

  return new;
end;
$$;

create trigger payment_proofs_change_check
  before update or delete on public.payment_proofs
  for each row execute function app.check_proof_change();
create trigger payment_proofs_no_truncate
  before truncate on public.payment_proofs
  for each statement execute function app.reject_change();

-- ---------------------------------------------------------------------------
-- 3. Proof targets: what one receipt covers, in the order the sender gave
-- ---------------------------------------------------------------------------
create table public.payment_proof_targets (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete restrict,
  proof_id   uuid not null references public.payment_proofs (id) on delete restrict,
  position   integer not null,
  kind       text not null,
  booking_id uuid references public.bookings (id) on delete restrict,
  person_id  uuid references public.people (id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint payment_proof_targets_position_check check (position between 1 and 10),
  constraint payment_proof_targets_kind_check check (kind in ('booking', 'person', 'balance')),
  constraint payment_proof_targets_booking_check
    check ((kind = 'booking') = (booking_id is not null)),
  constraint payment_proof_targets_person_check
    check ((kind = 'person') = (person_id is not null)),
  constraint payment_proof_targets_position_key unique (proof_id, position)
);
alter table public.payment_proof_targets enable row level security;
revoke all on public.payment_proof_targets from anon, authenticated;

create unique index payment_proof_targets_booking_key
  on public.payment_proof_targets (proof_id, booking_id) where booking_id is not null;
create unique index payment_proof_targets_person_key
  on public.payment_proof_targets (proof_id, person_id) where person_id is not null;
create unique index payment_proof_targets_balance_key
  on public.payment_proof_targets (proof_id) where kind = 'balance';
create index payment_proof_targets_club_idx on public.payment_proof_targets (club_id);
create index payment_proof_targets_booking_idx on public.payment_proof_targets (booking_id);
create index payment_proof_targets_person_idx on public.payment_proof_targets (person_id);

-- Add only. A merge may repoint person_id, nothing else changes.
create function app.check_proof_target_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     or new.id <> old.id
     or new.club_id <> old.club_id
     or new.proof_id <> old.proof_id
     or new.position <> old.position
     or new.kind <> old.kind
     or new.booking_id is distinct from old.booking_id
     or new.created_at <> old.created_at then
    raise exception using errcode = 'P0001', message = 'proof_rows_are_final';
  end if;
  return new;
end;
$$;

create trigger payment_proof_targets_change_check
  before update or delete on public.payment_proof_targets
  for each row execute function app.check_proof_target_change();
create trigger payment_proof_targets_no_truncate
  before truncate on public.payment_proof_targets
  for each statement execute function app.reject_change();

-- ---------------------------------------------------------------------------
-- 4. payments.proof_id: the proof an approval payment came from. Copied onto
-- the reversal row. Not unique: an undo then a new approval leaves a
-- reversed payment and a new one for the same proof.
-- ---------------------------------------------------------------------------
alter table public.payments
  add column proof_id uuid references public.payment_proofs (id) on delete restrict;
create index payments_proof_idx on public.payments (proof_id);

-- ---------------------------------------------------------------------------
-- 5. Storage buckets (private). Pictures are shrunk in the browser first.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('receipts', 'receipts', false, 3145728, array['image/jpeg', 'image/webp']),
  ('club-assets', 'club-assets', false, 3145728, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 6. The payments live signal: one topic per club, members only
-- ---------------------------------------------------------------------------
create policy "members can receive payment signals"
  on realtime.messages
  for select
  to authenticated
  using (realtime.topic() like 'payments:%' and extension = 'broadcast');

-- Tells open money screens (queue, board, owed list, money pages) to read
-- again. No data in the message.
create function app.signal_payments(p_club_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'payments:' || p_club_id::text, true);
end;
$$;

-- Signals the club's money screens and every game whose bookings the proof
-- names or whose charges its payments touched, so the pitch states update.
create function app.signal_proof(p_proof_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club uuid;
  v_game uuid;
begin
  select club_id into v_club from public.payment_proofs where id = p_proof_id;
  if v_club is null then
    return;
  end if;
  for v_game in
    select b.game_id
      from public.payment_proof_targets t
      join public.bookings b on b.id = t.booking_id
     where t.proof_id = p_proof_id
    union
    select b.game_id
      from public.payments p
      join public.allocations a on a.payment_id = p.id
      join public.charges c on c.id = a.charge_id
      join public.bookings b on b.id = c.booking_id
     where p.proof_id = p_proof_id
  loop
    perform app.signal_game(v_game);
  end loop;
  perform app.signal_payments(v_club);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. The new activity actions (spec 0007)
-- ---------------------------------------------------------------------------
alter table public.activity drop constraint activity_action_check;
alter table public.activity add constraint activity_action_check check (action in (
  'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
  'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
  'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
  'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved',
  'people_merged', 'merge_undone', 'member_joined', 'undo',
  'proof_sent', 'proof_withdrawn', 'proof_approved', 'proof_rejected',
  'payment_settings_changed'
));

-- ---------------------------------------------------------------------------
-- 8. Changed functions
-- ---------------------------------------------------------------------------
-- record_payment takes the proof an approval comes from. The parameter is
-- new, so the function is dropped and made again (an overload would make
-- every existing call ambiguous).
drop function app.record_payment(
  app.actor, uuid, uuid, text, text, integer, uuid, timestamptz, text, uuid[]
);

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

  if p_direction = 'out' then
    select b.credit_sen into v_credit from app.balance(p_club_id, v_payer) b;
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

-- A payment reversal keeps the proof of the payment it reverses.
create or replace function app.reverse_payment(p_actor app.actor, p_payment_id uuid, p_reason text)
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
     received_by_person_id, reverses_payment_id, note, actor_kind, actor_person_id,
     proof_id)
  values
    (v_payment.club_id, v_payment.payer_person_id,
     case when v_payment.direction = 'in' then 'out' else 'in' end,
     v_payment.method, v_payment.amount_sen, v_payment.received_at,
     v_payment.received_by_person_id, v_payment.id, p_reason,
     p_actor.kind, p_actor.person_id, v_payment.proof_id)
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

-- The new actions: proof_sent, proof_withdrawn, proof_approved,
-- proof_rejected and payment_settings_changed, all in the payments area.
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
    when p_row.action in ('role_changed', 'powers_changed') then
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
       'proof_approved', 'proof_rejected'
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

-- Undo of proof_approved (reason required, as for money) and
-- proof_rejected (reason optional: no money moves).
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
       'proof_approved', 'proof_rejected'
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
  if v_row.action in ('charge_added', 'payment_recorded', 'proof_approved')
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

-- Merges repoint every receipt column that points at a person.
create or replace function app.merge_people(
  p_actor           app.actor,
  p_request_id      uuid,
  p_keep_person_id  uuid,
  p_merge_person_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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

  -- 1. The lock order: both phones, then both people in id order.
  perform app.lock_phones(array(
    select phone from public.people where id in (p_keep_person_id, p_merge_person_id)
  ));
  perform 1 from public.people
   where id in (p_keep_person_id, p_merge_person_id)
   order by id
     for update;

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

  return app.save_request(
    p_request_id, p_actor, 'merge_people',
    jsonb_build_object('merge_id', v_merge, 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.undo_merge(p_actor app.actor, p_request_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
        'bookings', 'people', 'club_members', 'payment_proofs', 'payment_proof_targets'
      ) then
        raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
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

  return app.save_request(
    p_request_id, p_actor, 'undo_merge',
    jsonb_build_object('merge_id', v_merge.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Small helpers
-- ---------------------------------------------------------------------------
-- A uuid from text, or null when the text is not one. Never raises.
create function app.try_uuid(p_text text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  return p_text::uuid;
exception when invalid_text_representation then
  return null;
end;
$$;

-- True for an active owner, and for an active helper holding payments live:
-- who may open the receipts queue and the owed list. Never raises.
create function app.is_payments_admin(p_actor app.actor, p_club_id uuid)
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
                   where h.member_id = m.id and h.power = 'payments' and h.revoked_at is null
               )))
      from public.club_members m
     where p_actor.kind = 'person'
       and m.club_id = p_club_id
       and m.person_id = p_actor.person_id
  ), false);
$$;

-- The last 4 digits of a person's phone, following a merge. Null with none.
create function app.last4(p_person_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select right(k.phone, 4)
    from public.people p
    join public.people k on k.id = coalesce(p.merged_into_id, p.id)
   where p.id = p_person_id;
$$;

-- ---------------------------------------------------------------------------
-- 10. What a target covers (umbrella "What an approval does with the money")
-- ---------------------------------------------------------------------------
-- The open live charges one target adds, oldest first: a booking target its
-- booking's charges; a person target the open social charges whose payer is
-- in that person's family; the balance target the same for the sender.
create function app.target_charges(
  p_club_id    uuid,
  p_sender     uuid,
  p_kind       text,
  p_booking_id uuid,
  p_person_id  uuid
)
returns table (charge_id uuid, open_sen bigint, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select cs.charge_id, cs.open_sen, c.created_at
    from public.charge_states cs
    join public.charges c on c.id = cs.charge_id
   where cs.club_id = p_club_id
     and cs.open_sen > 0
     and (
       (p_kind = 'booking' and cs.booking_id = p_booking_id)
       or (p_kind = 'person' and cs.pot = 'social'
           and cs.payer_person_id in (select app.family_of(app.resolve_person(p_person_id))))
       or (p_kind = 'balance' and cs.pot = 'social'
           and cs.payer_person_id in (select app.family_of(app.resolve_person(p_sender))))
     )
   order by c.created_at, c.id;
$$;

-- The one ordered charge list a set of targets makes (a jsonb array of
-- {kind, booking_id, person_id} in order): charges taken in target order,
-- each charge once, counted under the first target that names it.
create function app.targets_charge_list(p_club_id uuid, p_sender uuid, p_targets jsonb)
returns table (charge_id uuid, open_sen bigint, target_no integer, ord integer)
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select x.e ->> 'kind' as kind,
           app.try_uuid(x.e ->> 'booking_id') as booking_id,
           app.try_uuid(x.e ->> 'person_id') as person_id,
           x.n
      from jsonb_array_elements(coalesce(p_targets, '[]'::jsonb)) with ordinality as x (e, n)
  ),
  c as (
    select tc.charge_id, tc.open_sen, t.n,
           row_number() over (order by t.n, tc.created_at, tc.charge_id) as ord
      from t
      cross join lateral app.target_charges(p_club_id, p_sender, t.kind, t.booking_id, t.person_id) tc
  ),
  firsts as (
    select distinct on (c.charge_id) c.charge_id, c.open_sen, c.n, c.ord
      from c
     order by c.charge_id, c.ord
  )
  select f.charge_id, f.open_sen, f.n::integer, f.ord::integer
    from firsts f
   order by f.ord;
$$;

-- A proof's targets as the jsonb array the two functions above take.
create function app.proof_targets_json(p_proof_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'kind', t.kind, 'booking_id', t.booking_id, 'person_id', t.person_id
           ))
           order by t.position
         ), '[]'::jsonb)
    from public.payment_proof_targets t
   where t.proof_id = p_proof_id;
$$;

-- Each target with what it owes now, a name and the game it is about, for
-- the pay screen, the queue and the detail view.
create function app.targets_view(p_club_id uuid, p_sender uuid, p_targets jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select x.e ->> 'kind' as kind,
           app.try_uuid(x.e ->> 'booking_id') as booking_id,
           app.try_uuid(x.e ->> 'person_id') as person_id,
           x.n
      from jsonb_array_elements(coalesce(p_targets, '[]'::jsonb)) with ordinality as x (e, n)
  ),
  owed as (
    select l.target_no, sum(l.open_sen)::bigint as owed_sen
      from app.targets_charge_list(p_club_id, p_sender, p_targets) l
     group by l.target_no
  )
  select coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'position', t.n,
             'kind', t.kind,
             'booking_id', t.booking_id,
             'person_id', t.person_id,
             'display_name', case
               when t.kind = 'person' then app.activity_name(p_club_id, t.person_id)
               when t.kind = 'booking' then app.activity_name(p_club_id, b.person_id)
               else app.activity_name(p_club_id, p_sender)
             end,
             'starts_at', g.starts_at,
             'field_name', f.name,
             'owed_sen', coalesce(o.owed_sen, 0)
           ))
           order by t.n
         ), '[]'::jsonb)
    from t
    left join owed o on o.target_no = t.n
    left join public.bookings b on t.kind = 'booking' and b.id = t.booking_id
    left join public.games g on g.id = b.game_id
    left join public.fields f on f.id = g.field_id;
$$;

-- ---------------------------------------------------------------------------
-- 11. Booking money state (umbrella), worked out, never stored
-- ---------------------------------------------------------------------------
-- One row per booking, set based so a list asks once. First match wins:
-- free (no live charge), paid / paid_credit (nothing open), proof_sent (a
-- sent proof reaches it), rejected (the newest decided proof reaching it
-- was rejected), unpaid. A proof reaches a booking through a booking target
-- on it, a person target on the charge's payer, or the balance target of a
-- proof the payer sent. Every person check follows merges.
create function app.booking_pay_states(p_booking_ids uuid[])
returns table (
  booking_id        uuid,
  state             text,
  owed_sen          bigint,
  paid_by_person_id uuid,
  waiting_proof_id  uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  with b as (
    select bk.id, bk.club_id from public.bookings bk where bk.id = any(p_booking_ids)
  ),
  ch as (
    select cs.booking_id, cs.charge_id, cs.open_sen, cs.payer_person_id
      from public.charge_states cs
     where cs.booking_id = any(p_booking_ids)
       and not cs.reversed
  ),
  agg as (
    select ch.booking_id,
           sum(ch.open_sen)::bigint as open_sen,
           app.resolve_person((array_agg(ch.payer_person_id))[1]) as payer
      from ch
     group by ch.booking_id
  ),
  alloc as (
    select ch.booking_id, a.source, a.created_at, a.id, p.payer_person_id as sender
      from ch
      join public.allocations a on a.charge_id = ch.charge_id
      join public.payments p on p.id = a.payment_id
     where a.reverses_allocation_id is null
       and not exists (
         select 1 from public.allocations r where r.reverses_allocation_id = a.id
       )
  ),
  reach as (
    select agg.booking_id, pp.id as proof_id, pp.status, pp.decided_at, pp.created_at
      from agg
      join b on b.id = agg.booking_id
      join public.payment_proofs pp on pp.club_id = b.club_id
     where pp.status in ('sent', 'approved', 'rejected')
       and exists (
         select 1 from public.payment_proof_targets t
          where t.proof_id = pp.id
            and (
              (t.kind = 'booking' and t.booking_id = agg.booking_id)
              or (t.kind = 'person'
                  and t.person_id in (select app.family_of(agg.payer)))
              or (t.kind = 'balance'
                  and pp.person_id in (select app.family_of(agg.payer)))
            )
       )
  )
  select b.id,
         case
           when agg.booking_id is null then 'free'
           when agg.open_sen = 0
                and exists (select 1 from alloc a where a.booking_id = b.id and a.source = 'named')
             then 'paid'
           when agg.open_sen = 0
                and exists (select 1 from alloc a where a.booking_id = b.id)
             then 'paid_credit'
           when agg.open_sen = 0 then 'paid'
           when exists (select 1 from reach r where r.booking_id = b.id and r.status = 'sent')
             then 'proof_sent'
           when (select r.status from reach r
                  where r.booking_id = b.id and r.status in ('approved', 'rejected')
                  order by r.decided_at desc, r.proof_id
                  limit 1) = 'rejected'
             then 'rejected'
           else 'unpaid'
         end,
         coalesce(agg.open_sen, 0)::bigint,
         (select case when app.resolve_person(a.sender) <> agg.payer
                      then app.resolve_person(a.sender) end
            from alloc a
           where a.booking_id = b.id and a.source = 'named'
           order by a.created_at desc, a.id desc
           limit 1),
         (select r.proof_id from reach r
           where r.booking_id = b.id and r.status = 'sent'
           order by r.created_at, r.proof_id
           limit 1)
    from b
    left join agg on agg.booking_id = b.id;
$$;

-- The state of one booking (the umbrella's app.booking_pay_state).
create function app.booking_pay_state(p_booking_id uuid)
returns table (
  state             text,
  owed_sen          bigint,
  paid_by_person_id uuid,
  waiting_proof_id  uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.state, s.owed_sen, s.paid_by_person_id, s.waiting_proof_id
    from app.booking_pay_states(array[p_booking_id]) s;
$$;

-- ---------------------------------------------------------------------------
-- 12. Uploads: the first step of the two step upload (spec 0001, AC-4)
-- ---------------------------------------------------------------------------
-- Saves a pending upload with a path the server made. The action then makes
-- the signed upload link for that path with the storage service client.
create function app.start_upload(
  p_actor       app.actor,
  p_purpose     text,
  p_fingerprint text,
  p_ext         text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_member public.club_members;
  v_path   text;
  v_id     uuid;
begin
  v_member := app.actor_member(p_actor, v_club);
  if v_member.id is null or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  if p_purpose = 'club_qr' then
    perform app.require_owner(p_actor, v_club);
  end if;
  if p_purpose is null or p_purpose not in ('receipt', 'club_qr')
     or p_ext is null or p_ext not in ('jpg', 'webp')
     or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  -- A loop of uploads that are never sent can not fill the table.
  if (select count(*) from public.pending_uploads u
       where u.person_id = p_actor.person_id and u.expires_at > now()) >= 20 then
    raise exception using errcode = 'P0001', message = 'too_many_waiting';
  end if;

  v_path := v_club::text || '/' || p_actor.person_id::text || '/'
            || gen_random_uuid()::text || '.' || p_ext;
  insert into public.pending_uploads (path, person_id, purpose, fingerprint)
  values (v_path, p_actor.person_id, p_purpose, p_fingerprint)
  returning id into v_id;

  return jsonb_build_object(
    'pending_upload_id', v_id,
    'path', v_path,
    'bucket', case when p_purpose = 'club_qr' then 'club-assets' else 'receipts' end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. Sending a receipt (AC-2 to AC-6)
-- ---------------------------------------------------------------------------
create function app.send_proof(
  p_actor              app.actor,
  p_request_id         uuid,
  p_pending_upload_id  uuid,
  p_sender_person_id   uuid,
  p_method             text,
  p_claimed_amount_sen integer,
  p_targets            jsonb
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
  v_upload   public.pending_uploads;
  v_sender   uuid;
  v_t        record;
  v_kind     text;
  v_id       uuid;
  v_booking  public.bookings;
  v_targets  jsonb := '[]'::jsonb;
  v_dropped  uuid[] := '{}';
  v_seen_b   uuid[] := '{}';
  v_seen_p   uuid[] := '{}';
  v_balances integer := 0;
  v_proof    uuid;
  v_first    public.bookings;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'send_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  v_member := app.actor_member(p_actor, v_club);
  if v_member.id is null or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;

  select * into v_upload
    from public.pending_uploads u
   where u.id = p_pending_upload_id
     and u.person_id = p_actor.person_id
     and u.purpose = 'receipt'
     and u.expires_at > now()
     for update;
  if v_upload.id is null or not exists (
    select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = v_upload.path
  ) then
    raise exception using errcode = 'P0001', message = 'upload_not_found';
  end if;

  -- The sender: the caller, or a player an admin with payments attaches for.
  if p_sender_person_id is null or p_sender_person_id = p_actor.person_id then
    v_sender := p_actor.person_id;
  else
    if not exists (select 1 from public.people where id = p_sender_person_id) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
    v_sender := app.resolve_person(p_sender_person_id);
    if v_sender <> p_actor.person_id and (
      not exists (
        select 1 from public.club_members m where m.club_id = v_club and m.person_id = v_sender
      )
      or not app.has_power(p_actor, v_club, 'payments', v_sender)
    ) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
  end if;

  if p_claimed_amount_sen is null or p_claimed_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;
  if p_method is null or p_method not in ('qr', 'transfer') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_targets is null or jsonb_typeof(p_targets) <> 'array'
     or jsonb_array_length(p_targets) not between 1 and 10 then
    raise exception using errcode = 'P0001', message = 'invalid_targets';
  end if;
  for v_t in
    select x.e, x.n from jsonb_array_elements(p_targets) with ordinality as x (e, n) order by x.n
  loop
    if jsonb_typeof(v_t.e) <> 'object' then
      raise exception using errcode = 'P0001', message = 'invalid_targets';
    end if;
    v_kind := v_t.e ->> 'kind';
    if v_kind = 'booking' then
      v_id := app.try_uuid(v_t.e ->> 'booking_id');
      select * into v_booking from public.bookings b where b.id = v_id and b.club_id = v_club;
      if v_booking.id is null or v_booking.id = any(v_seen_b) then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_seen_b := v_seen_b || v_booking.id;
      -- A booking no longer active is dropped, not refused (AC-5).
      if v_booking.status <> 'active' then
        v_dropped := v_dropped || v_booking.id;
        continue;
      end if;
      v_targets := v_targets || jsonb_build_array(
        jsonb_build_object('kind', 'booking', 'booking_id', v_booking.id)
      );
    elsif v_kind = 'person' then
      v_id := app.try_uuid(v_t.e ->> 'person_id');
      if v_id is null or not exists (select 1 from public.people where id = v_id) then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_id := app.resolve_person(v_id);
      if v_id = any(v_seen_p) or not exists (
        select 1 from public.club_members m where m.club_id = v_club and m.person_id = v_id
      ) then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_seen_p := v_seen_p || v_id;
      v_targets := v_targets || jsonb_build_array(
        jsonb_build_object('kind', 'person', 'person_id', v_id)
      );
    elsif v_kind = 'balance' then
      v_balances := v_balances + 1;
      if v_balances > 1 then
        raise exception using errcode = 'P0001', message = 'invalid_targets';
      end if;
      v_targets := v_targets || jsonb_build_array(jsonb_build_object('kind', 'balance'));
    else
      raise exception using errcode = 'P0001', message = 'invalid_targets';
    end if;
  end loop;

  if (select count(*) from public.payment_proofs pp
       where pp.club_id = v_club
         and pp.status = 'sent'
         and pp.person_id in (select app.family_of(v_sender))) >= 10 then
    raise exception using errcode = 'P0001', message = 'too_many_waiting';
  end if;

  -- Everything was dropped: the money still lands on the sender's balance.
  if jsonb_array_length(v_targets) = 0 then
    v_targets := jsonb_build_array(jsonb_build_object('kind', 'balance'));
  end if;

  begin
    insert into public.payment_proofs
      (club_id, person_id, uploaded_by_person_id, path, fingerprint, method, claimed_amount_sen)
    values
      (v_club, v_sender, p_actor.person_id, v_upload.path, v_upload.fingerprint, p_method,
       p_claimed_amount_sen)
    returning id into v_proof;
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'upload_not_found';
  end;

  insert into public.payment_proof_targets (club_id, proof_id, position, kind, booking_id, person_id)
  select v_club, v_proof, x.n, x.e ->> 'kind', (x.e ->> 'booking_id')::uuid,
         (x.e ->> 'person_id')::uuid
    from jsonb_array_elements(v_targets) with ordinality as x (e, n);

  delete from public.pending_uploads where id = v_upload.id;

  select b.* into v_first
    from public.payment_proof_targets t
    join public.bookings b on b.id = t.booking_id
   where t.proof_id = v_proof
   order by t.position
   limit 1;

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_sent', p_request_id, v_first.game_id, v_first.id, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'proof_id', v_proof,
      'method', p_method,
      'claimed_amount_sen', p_claimed_amount_sen,
      'target_count', jsonb_array_length(v_targets),
      'sender_person_id', v_sender
    ),
    null,
    array[v_sender] || v_seen_p
  );

  perform app.signal_proof(v_proof);

  return app.save_request(
    p_request_id, p_actor, 'send_proof',
    jsonb_build_object(
      'proof_id', v_proof,
      'dropped_booking_ids', to_jsonb(v_dropped),
      'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 14. Withdrawing a waiting receipt (AC-7)
-- ---------------------------------------------------------------------------
create function app.withdraw_proof(
  p_actor      app.actor,
  p_request_id uuid,
  p_proof_id   uuid,
  p_version    integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_proof    public.payment_proofs;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'withdraw_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  select * into v_proof
    from public.payment_proofs pp
   where pp.id = p_proof_id and pp.club_id = v_club
     for update;
  if v_proof.id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  if app.resolve_person(v_proof.person_id) <> p_actor.person_id
     and app.resolve_person(v_proof.uploaded_by_person_id) <> p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if v_proof.status <> 'sent' or v_proof.version <> p_version then
    raise exception using errcode = 'P0001', message = 'proof_changed';
  end if;

  update public.payment_proofs
     set status = 'withdrawn', version = version + 1
   where id = v_proof.id;

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_withdrawn', p_request_id, null, null, null, null, null,
    jsonb_build_object('status', 'sent'),
    jsonb_build_object('proof_id', v_proof.id, 'status', 'withdrawn'),
    null, array[v_proof.person_id]
  );

  perform app.signal_proof(v_proof.id);

  return app.save_request(
    p_request_id, p_actor, 'withdraw_proof',
    jsonb_build_object('proof_id', v_proof.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 15. Deciding a receipt (AC-10 to AC-13)
-- ---------------------------------------------------------------------------
-- Who may decide this proof: an active owner, or a helper with payments
-- live (else not_allowed), with power over the sender and over every person
-- a person target names, never on their own money (own_payment_not_allowed).
create function app.require_proof_decider(
  p_actor app.actor,
  p_club_id uuid,
  p_proof public.payment_proofs
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject uuid;
begin
  if not app.is_payments_admin(p_actor, p_club_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  for v_subject in
    select p_proof.person_id
    union all
    select t.person_id from public.payment_proof_targets t
     where t.proof_id = p_proof.id and t.kind = 'person'
  loop
    perform app.require_power(p_actor, p_club_id, 'payments', v_subject);
  end loop;
end;
$$;

-- True when the caller may decide the proof. Never raises.
create function app.can_decide_proof(p_actor app.actor, p_proof public.payment_proofs)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_proof_decider(p_actor, p_proof.club_id, p_proof);
  return true;
exception when sqlstate 'P0001' then
  return false;
end;
$$;

-- The checks and locks both decisions share, in the AC-13 order and the
-- umbrella lock order: the bookings the proof names, then the proof row.
-- Returns the locked proof.
create function app.lock_proof_for_decision(
  p_actor    app.actor,
  p_club_id  uuid,
  p_proof_id uuid,
  p_version  integer
)
returns public.payment_proofs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proof public.payment_proofs;
begin
  select * into v_proof
    from public.payment_proofs pp
   where pp.id = p_proof_id and pp.club_id = p_club_id;
  if v_proof.id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  perform app.require_proof_decider(p_actor, p_club_id, v_proof);

  perform 1
     from public.bookings b
    where b.id in (
      select t.booking_id from public.payment_proof_targets t
       where t.proof_id = p_proof_id and t.kind = 'booking'
    )
    order by b.id
      for update;
  select * into v_proof from public.payment_proofs pp where pp.id = p_proof_id for update;

  if v_proof.status <> 'sent' or v_proof.version is distinct from p_version then
    raise exception using errcode = 'P0001', message = 'proof_changed';
  end if;
  return v_proof;
end;
$$;

-- The live allocations of a payment, as the result and the sentence need
-- them: charge, person, booking, amount, the person's name and the game.
create function app.payment_allocated(p_payment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'charge_id', a.charge_id,
             'person_id', c.person_id,
             'booking_id', c.booking_id,
             'amount_sen', a.amount_sen,
             'source', a.source,
             'display_name', app.activity_name(a.club_id, c.person_id),
             'starts_at', g.starts_at
           ))
           order by a.created_at, a.id
         ), '[]'::jsonb)
    from public.allocations a
    join public.charges c on c.id = a.charge_id
    left join public.bookings b on b.id = c.booking_id
    left join public.games g on g.id = b.game_id
   where a.payment_id = p_payment_id
     and a.reverses_allocation_id is null
     and not exists (select 1 from public.allocations r where r.reverses_allocation_id = a.id);
$$;

create function app.approve_proof(
  p_actor      app.actor,
  p_request_id uuid,
  p_proof_id   uuid,
  p_version    integer,
  p_amount_sen integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result    jsonb;
  v_club      uuid;
  v_proof     public.payment_proofs;
  v_charges   uuid[];
  v_payment   uuid;
  v_allocated jsonb;
  v_credit    bigint;
  v_covered   uuid[];
  v_people    uuid[];
  v_first     public.bookings;
  v_activity  uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'approve_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  v_proof := app.lock_proof_for_decision(p_actor, v_club, p_proof_id, p_version);
  if p_amount_sen is null or p_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  perform app.lock_club_money(v_club);

  select coalesce(array_agg(l.charge_id order by l.ord), '{}') into v_charges
    from app.targets_charge_list(v_club, v_proof.person_id, app.proof_targets_json(v_proof.id)) l;

  -- received_at is the proof's own time until child 4 reads the receipt.
  v_payment := app.record_payment(
    p_actor, v_club, v_proof.person_id, 'in', v_proof.method, p_amount_sen,
    null, v_proof.created_at, null, v_charges, v_proof.id
  );

  v_allocated := app.payment_allocated(v_payment);
  select ps.unused_sen into v_credit from public.payment_states ps where ps.payment_id = v_payment;

  update public.payment_proofs
     set status = 'approved',
         decided_by_person_id = p_actor.person_id,
         decided_at = now(),
         version = version + 1
   where id = v_proof.id;

  select coalesce(array_agg(distinct (e ->> 'charge_id')::uuid), '{}'),
         coalesce(array_agg(distinct (e ->> 'person_id')::uuid), '{}')
    into v_covered, v_people
    from jsonb_array_elements(v_allocated) e;

  select b.* into v_first
    from public.payment_proof_targets t
    join public.bookings b on b.id = t.booking_id
   where t.proof_id = v_proof.id
   order by t.position
   limit 1;

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_approved', p_request_id, v_first.game_id, v_first.id, null, null,
    v_payment,
    jsonb_build_object('status', 'sent'),
    jsonb_build_object(
      'proof_id', v_proof.id,
      'amount_sen', p_amount_sen,
      'credit_sen', coalesce(v_credit, 0),
      'charge_ids', to_jsonb(v_covered),
      'sender_person_id', v_proof.person_id
    ),
    null,
    array[v_proof.person_id] || v_people
  );

  perform app.signal_proof(v_proof.id);

  return app.save_request(
    p_request_id, p_actor, 'approve_proof',
    jsonb_build_object(
      'proof_id', v_proof.id,
      'payment_id', v_payment,
      'allocated', v_allocated,
      'credit_sen', coalesce(v_credit, 0),
      'sender_name', app.activity_name(v_club, v_proof.person_id),
      'activity_id', v_activity
    )
  );
end;
$$;

create function app.reject_proof(
  p_actor      app.actor,
  p_request_id uuid,
  p_proof_id   uuid,
  p_version    integer,
  p_reason     text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_proof    public.payment_proofs;
  v_first    public.bookings;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'reject_proof');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  v_proof := app.lock_proof_for_decision(p_actor, v_club, p_proof_id, p_version);
  if p_reason is null or p_reason not in (
    'amount_mismatch', 'unreadable', 'wrong_account', 'already_used', 'no_money_arrived'
  ) then
    raise exception using errcode = 'P0001', message = 'invalid_reason';
  end if;

  update public.payment_proofs
     set status = 'rejected',
         reject_reason = p_reason,
         decided_by_person_id = p_actor.person_id,
         decided_at = now(),
         version = version + 1
   where id = v_proof.id;

  select b.* into v_first
    from public.payment_proof_targets t
    join public.bookings b on b.id = t.booking_id
   where t.proof_id = v_proof.id
   order by t.position
   limit 1;

  v_activity := app.record_activity(
    p_actor, v_club, 'proof_rejected', p_request_id, v_first.game_id, v_first.id, null, null, null,
    jsonb_build_object('status', 'sent'),
    jsonb_build_object(
      'proof_id', v_proof.id,
      'reason', p_reason,
      'claimed_amount_sen', v_proof.claimed_amount_sen,
      'sender_person_id', v_proof.person_id
    ),
    null, array[v_proof.person_id]
  );

  perform app.signal_proof(v_proof.id);

  return app.save_request(
    p_request_id, p_actor, 'reject_proof',
    jsonb_build_object('proof_id', v_proof.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 16. Club payment settings (AC-21)
-- ---------------------------------------------------------------------------
-- Replaces every setting on each save. An empty qr upload with remove_qr
-- false keeps the QR. Returns the old QR path when it changed, so the action
-- removes that object through the Storage API.
create function app.save_payment_settings(
  p_actor                app.actor,
  p_request_id           uuid,
  p_payee_names          text[],
  p_bank_name            text,
  p_bank_account_no      text,
  p_bank_account_holder  text,
  p_qr_pending_upload_id uuid,
  p_remove_qr            boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_names    text[];
  v_bank     text := nullif(btrim(coalesce(p_bank_name, '')), '');
  v_account  text := nullif(btrim(coalesce(p_bank_account_no, '')), '');
  v_holder   text := nullif(btrim(coalesce(p_bank_account_holder, '')), '');
  v_old      public.clubs;
  v_upload   public.pending_uploads;
  v_qr_path  text;
  v_qr       text;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'save_payment_settings');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  v_names := array(
    select btrim(n) from unnest(coalesce(p_payee_names, '{}'::text[])) with ordinality as x (n, i)
     order by i
  );
  if cardinality(v_names) > 5
     or exists (select 1 from unnest(v_names) n where char_length(n) not between 1 and 80)
     or char_length(v_bank) > 80
     or char_length(v_holder) > 80
     or (v_account is not null and (
           v_account !~ '^[0-9 ]+$'
           or char_length(replace(v_account, ' ', '')) not between 6 and 20
        ))
     or (p_qr_pending_upload_id is not null and coalesce(p_remove_qr, false)) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_old from public.clubs where id = v_club for no key update;

  if p_qr_pending_upload_id is not null then
    select * into v_upload
      from public.pending_uploads u
     where u.id = p_qr_pending_upload_id
       and u.person_id = p_actor.person_id
       and u.purpose = 'club_qr'
       and u.expires_at > now()
       for update;
    if v_upload.id is null or not exists (
      select 1 from storage.objects o where o.bucket_id = 'club-assets' and o.name = v_upload.path
    ) then
      raise exception using errcode = 'P0001', message = 'upload_not_found';
    end if;
    delete from public.pending_uploads where id = v_upload.id;
    v_qr_path := v_upload.path;
    v_qr := 'set';
  elsif coalesce(p_remove_qr, false) then
    v_qr_path := null;
    v_qr := 'removed';
  else
    v_qr_path := v_old.payment_qr_path;
    v_qr := 'kept';
  end if;

  update public.clubs
     set payee_names = v_names,
         payment_qr_path = v_qr_path,
         bank_name = v_bank,
         bank_account_no = v_account,
         bank_account_holder = v_holder
   where id = v_club;

  v_activity := app.record_activity(
    p_actor, v_club, 'payment_settings_changed', p_request_id, null, null, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'qr', v_qr,
      'payee_count', cardinality(v_names),
      'bank_set', v_bank is not null or v_account is not null or v_holder is not null
    ),
    null, '{}'::uuid[]
  );

  perform app.signal_payments(v_club);

  return app.save_request(
    p_request_id, p_actor, 'save_payment_settings',
    jsonb_strip_nulls(jsonb_build_object(
      'activity_id', v_activity,
      'old_qr_path', case
        when v_old.payment_qr_path is distinct from v_qr_path then v_old.payment_qr_path
      end
    ))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 17. Reads
-- ---------------------------------------------------------------------------
-- The caller's club when they are an active member of it, else not_a_member.
create function app.require_active_club(p_actor app.actor)
returns uuid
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
  if v_member.id is null or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  return v_club;
end;
$$;

-- Whose money a money read is about: the caller when no person is named or
-- it is the caller, else a member the caller holds payments over.
create function app.money_subject(p_actor app.actor, p_club_id uuid, p_person_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  if p_person_id is null or p_person_id = p_actor.person_id then
    return p_actor.person_id;
  end if;
  if not exists (select 1 from public.people where id = p_person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  v_person := app.resolve_person(p_person_id);
  if v_person = p_actor.person_id then
    return v_person;
  end if;
  if not exists (
       select 1 from public.club_members m where m.club_id = p_club_id and m.person_id = v_person
     )
     or not app.has_power(p_actor, p_club_id, 'payments', v_person) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return v_person;
end;
$$;

-- The pay screen (AC-1, AC-2): the sender, the default targets and what the
-- chosen targets owe now, the bank fields and whether a QR exists. A
-- booking opens as the target only when its charge payer is the sender.
-- With p_targets, the owed sums are for those targets (the amount updates
-- when the player changes what the receipt covers).
create function app.pay_screen(
  p_actor      app.actor,
  p_booking_id uuid,
  p_person_id  uuid,
  p_targets    jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club    uuid := app.require_active_club(p_actor);
  v_sender  uuid;
  v_booking uuid;
  v_targets jsonb;
  v_clean   jsonb := '[]'::jsonb;
  v_t       record;
  v_id      uuid;
  v_balance record;
  v_club_row public.clubs;
begin
  v_sender := app.money_subject(p_actor, v_club, p_person_id);

  if p_booking_id is not null and exists (
    select 1
      from public.charge_states cs
      join public.bookings b on b.id = cs.booking_id
     where cs.booking_id = p_booking_id
       and b.club_id = v_club
       and b.status = 'active'
       and not cs.reversed
       and cs.payer_person_id in (select app.family_of(v_sender))
  ) then
    v_booking := p_booking_id;
  end if;

  if p_targets is not null and jsonb_typeof(p_targets) = 'array' then
    -- Only well formed targets in the club count; the send checks again.
    for v_t in
      select x.e from jsonb_array_elements(p_targets) with ordinality as x (e, n)
       order by x.n limit 10
    loop
      if v_t.e ->> 'kind' = 'balance' then
        v_clean := v_clean || jsonb_build_array(jsonb_build_object('kind', 'balance'));
      elsif v_t.e ->> 'kind' = 'booking' then
        v_id := app.try_uuid(v_t.e ->> 'booking_id');
        if exists (select 1 from public.bookings b where b.id = v_id and b.club_id = v_club) then
          v_clean := v_clean || jsonb_build_array(
            jsonb_build_object('kind', 'booking', 'booking_id', v_id)
          );
        end if;
      elsif v_t.e ->> 'kind' = 'person' then
        v_id := app.try_uuid(v_t.e ->> 'person_id');
        if exists (
          select 1 from public.club_members m
           where m.club_id = v_club and m.person_id = v_id and m.status = 'active'
        ) then
          v_clean := v_clean || jsonb_build_array(
            jsonb_build_object('kind', 'person', 'person_id', v_id)
          );
        end if;
      end if;
    end loop;
    v_targets := v_clean;
  elsif v_booking is not null then
    v_targets := jsonb_build_array(jsonb_build_object('kind', 'booking', 'booking_id', v_booking));
  else
    v_targets := jsonb_build_array(jsonb_build_object('kind', 'balance'));
  end if;

  select * into v_balance from app.balance(v_club, v_sender);
  select * into v_club_row from public.clubs where id = v_club;

  return jsonb_build_object(
    'sender_person_id', v_sender,
    'sender_name', app.activity_name(v_club, v_sender),
    'is_self', v_sender = p_actor.person_id,
    'booking_id', v_booking,
    'targets', app.targets_view(v_club, v_sender, v_targets),
    'total_sen', (
      select coalesce(sum(l.open_sen), 0)
        from app.targets_charge_list(v_club, v_sender, v_targets) l
    ),
    'owed_sen', v_balance.owed_sen,
    'credit_sen', v_balance.credit_sen,
    'bank_name', v_club_row.bank_name,
    'bank_account_no', v_club_row.bank_account_no,
    'bank_account_holder', v_club_row.bank_account_holder,
    'has_qr', v_club_row.payment_qr_path is not null
  );
end;
$$;

-- The club QR's object path, for active members only (AC-22).
create function app.club_qr_path(p_actor app.actor)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select c.payment_qr_path from public.clubs c where c.id = app.require_active_club(p_actor);
$$;

-- Active members by display name for "Add a person" (AC-2): names only.
create function app.search_members_for_pay(p_actor app.actor, p_text text)
returns table (person_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club uuid := app.require_active_club(p_actor);
  v_text text := btrim(coalesce(p_text, ''));
begin
  if char_length(v_text) not between 1 and 40 then
    return;
  end if;
  v_text := replace(replace(replace(v_text, '\', '\\'), '%', '\%'), '_', '\_');
  return query
  select m.person_id, m.display_name
    from public.club_members m
   where m.club_id = v_club
     and m.status = 'active'
     and m.member_kind in ('account', 'managed')
     and m.person_id <> p_actor.person_id
     and m.display_name ilike '%' || v_text || '%'
   order by lower(m.display_name)
   limit 10;
end;
$$;

-- A proof as a queue or detail row. Path is for the server's signed link.
create function app.proof_row(p_actor app.actor, p_proof public.payment_proofs)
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
    'targets', app.targets_view(
      p_proof.club_id, p_proof.person_id, app.proof_targets_json(p_proof.id)
    )
  );
$$;

-- Whether the caller sees this proof in admin views: power over the sender,
-- or their own (shown with Approve and Reject off).
create function app.proof_visible_to_admin(p_actor app.actor, p_proof public.payment_proofs)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.resolve_person(p_proof.person_id) = p_actor.person_id
      or app.has_power(p_actor, p_proof.club_id, 'payments', p_proof.person_id);
$$;

-- The receipts queue (AC-9): every sent proof of the club, oldest first, 20
-- a page, for the owner and payments helpers.
create function app.proof_queue(p_actor app.actor, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club uuid := app.actor_club(p_actor);
  v_page integer := greatest(coalesce(p_page, 0), 0);
begin
  if not app.is_payments_admin(p_actor, v_club) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return (
    with visible as (
      select pp as proof, pp.created_at, pp.id
        from public.payment_proofs pp
       where pp.club_id = v_club
         and pp.status = 'sent'
         and app.proof_visible_to_admin(p_actor, pp)
    )
    select jsonb_build_object(
      'total', (select count(*) from visible),
      'rows', coalesce((
        select jsonb_agg(app.proof_row(p_actor, v.proof) order by v.created_at, v.id)
          from (
            select * from visible order by created_at, id offset v_page * 20 limit 20
          ) v
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- One proof with the sender's last 5 other proofs (AC-9).
create function app.proof_detail(p_actor app.actor, p_proof_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club  uuid := app.actor_club(p_actor);
  v_proof public.payment_proofs;
begin
  if not app.is_payments_admin(p_actor, v_club) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  select * into v_proof from public.payment_proofs pp where pp.id = p_proof_id and pp.club_id = v_club;
  if v_proof.id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  if not app.proof_visible_to_admin(p_actor, v_proof) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  return app.proof_row(p_actor, v_proof) || jsonb_build_object(
    'reject_reason', v_proof.reject_reason,
    'is_own', app.resolve_person(v_proof.person_id) = p_actor.person_id,
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object(
               'proof_id', r.id,
               'status', r.status,
               'claimed_amount_sen', r.claimed_amount_sen,
               'approved_amount_sen', app.proof_payment_amount(r.id),
               'reject_reason', r.reject_reason,
               'created_at', r.created_at
             ) order by r.created_at desc, r.id desc)
        from (
          select * from public.payment_proofs o
           where o.club_id = v_club
             and o.id <> v_proof.id
             and o.person_id in (select app.family_of(app.resolve_person(v_proof.person_id)))
           order by o.created_at desc, o.id desc
           limit 5
        ) r
    ), '[]'::jsonb)
  );
end;
$$;

-- The amount of a proof's live approval payment, or null.
create function app.proof_payment_amount(p_proof_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select p.amount_sen
    from public.payments p
   where p.proof_id = p_proof_id
     and p.direction = 'in'
     and p.reverses_payment_id is null
     and not exists (select 1 from public.payments r where r.reverses_payment_id = p.id)
   order by p.created_at desc
   limit 1;
$$;

-- A receipt picture's path, only for who may see it (AC-14): the owner or a
-- payments helper over the sender, the sender, and the uploader.
create function app.proof_image(p_actor app.actor, p_proof_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club  uuid := app.actor_club(p_actor);
  v_proof public.payment_proofs;
begin
  select * into v_proof from public.payment_proofs pp where pp.id = p_proof_id and pp.club_id = v_club;
  if v_proof.id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  if app.resolve_person(v_proof.person_id) = p_actor.person_id
     or app.resolve_person(v_proof.uploaded_by_person_id) = p_actor.person_id
     or (app.is_payments_admin(p_actor, v_club)
         and app.has_power(p_actor, v_club, 'payments', v_proof.person_id)) then
    return v_proof.path;
  end if;
  raise exception using errcode = 'P0001', message = 'not_allowed';
end;
$$;

-- The paid and unpaid board of one game (AC-17), for the owner and helpers
-- with payments or cash. Any game, past ones included.
create function app.game_pay_board(p_actor app.actor, p_game_id uuid)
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
             s.paid_by_person_id, s.waiting_proof_id,
             (select p.method
                from public.charges c
                join public.allocations a on a.charge_id = c.id
                join public.payments p on p.id = a.payment_id
               where c.booking_id = b.id
                 and a.reverses_allocation_id is null
                 and not exists (
                   select 1 from public.allocations r where r.reverses_allocation_id = a.id
                 )
               order by a.created_at desc, a.id desc
               limit 1) as method,
             (select coalesce(sum(a.amount_sen), 0)
                from public.charges c
                join public.allocations a on a.charge_id = c.id
               where c.booking_id = b.id
                 and c.reverses_charge_id is null
                 and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)) as collected_sen
        from s
        join public.bookings b on b.id = s.booking_id
        join public.spots sp on sp.id = b.spot_id
    )
    select jsonb_build_object(
      'rows', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                 'booking_id', r.booking_id,
                 'person_id', r.person_id,
                 'display_name', app.activity_name(v_club, r.person_id),
                 'slot_no', r.slot_no,
                 'state', r.state,
                 'owed_sen', r.owed_sen,
                 'paid_by_name', case when r.paid_by_person_id is not null
                                      then app.activity_name(v_club, r.paid_by_person_id) end,
                 'method', r.method,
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

-- Everyone who owes (AC-18), oldest open charge first, 30 a page, for the
-- owner and payments helpers (only payers their power covers).
create function app.owed_list(p_actor app.actor, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club uuid := app.actor_club(p_actor);
  v_page integer := greatest(coalesce(p_page, 0), 0);
begin
  if not app.is_payments_admin(p_actor, v_club) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return (
    with open as (
      select coalesce(p.merged_into_id, p.id) as payer, cs.open_sen, c.created_at
        from public.charge_states cs
        join public.charges c on c.id = cs.charge_id
        join public.people p on p.id = cs.payer_person_id
       where cs.club_id = v_club and cs.open_sen > 0
    ),
    payers as (
      select o.payer, sum(o.open_sen)::bigint as owed_sen, min(o.created_at) as oldest_at
        from open o
       group by o.payer
    ),
    visible as (
      select * from payers p where app.has_power(p_actor, v_club, 'payments', p.payer)
    )
    select jsonb_build_object(
      'total', (select count(*) from visible),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'person_id', v.payer,
                 'display_name', app.activity_name(v_club, v.payer),
                 'last4', app.last4(v.payer),
                 'owed_sen', v.owed_sen,
                 'credit_sen', (select b.credit_sen from app.balance(v_club, v.payer) b),
                 'oldest_at', v.oldest_at,
                 'waiting', (select count(*) from public.payment_proofs pp
                              where pp.club_id = v_club and pp.status = 'sent'
                                and pp.person_id in (select app.family_of(v.payer)))
               ) order by v.oldest_at, v.payer)
          from (select * from visible order by oldest_at, payer offset v_page * 30 limit 30) v
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- A person's money page (AC-19): owed and credit, open charges, receipts
-- newest first, and payments other people made for them.
create function app.person_money(p_actor app.actor, p_person_id uuid)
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

-- The caller's own owed and credit, for the "You owe" banner (AC-20).
-- Empty for anyone who is not an active member.
create function app.my_balance(p_actor app.actor)
returns table (owed_sen bigint, credit_sen bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   uuid := app.actor_club(p_actor);
  v_member public.club_members := app.actor_member(p_actor, v_club);
begin
  if v_member.id is null or v_member.status <> 'active' then
    return;
  end if;
  return query select b.owed_sen, b.credit_sen from app.balance(v_club, p_actor.person_id) b;
end;
$$;

-- The caller's own booking state in a game (AC-8, the pitch), or nothing
-- when they hold no active booking there.
create function app.my_booking_pay_state(p_actor app.actor, p_game_id uuid)
returns table (
  booking_id   uuid,
  state        text,
  owed_sen     bigint,
  paid_by_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, s.state, s.owed_sen,
         case when s.paid_by_person_id is not null
              then app.activity_name(b.club_id, s.paid_by_person_id) end
    from public.bookings b
    cross join lateral app.booking_pay_states(array[b.id]) s
   where b.game_id = p_game_id
     and b.status = 'active'
     and b.person_id = p_actor.person_id;
$$;

-- ---------------------------------------------------------------------------
-- 18. api wrappers (the caller is app.current_actor(), which checks the
-- session first)
-- ---------------------------------------------------------------------------
create function api.start_upload(purpose text, fingerprint text, ext text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.start_upload(app.current_actor(), purpose, fingerprint, ext);
$$;

create function api.send_proof(
  request_id         uuid,
  pending_upload_id  uuid,
  method             text,
  claimed_amount_sen integer,
  targets            jsonb,
  sender_person_id   uuid default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.send_proof(
    app.current_actor(), request_id, pending_upload_id, sender_person_id, method,
    claimed_amount_sen, targets
  );
$$;

create function api.withdraw_proof(request_id uuid, proof_id uuid, version integer)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.withdraw_proof(app.current_actor(), request_id, proof_id, version);
$$;

create function api.approve_proof(request_id uuid, proof_id uuid, version integer, amount_sen integer)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.approve_proof(app.current_actor(), request_id, proof_id, version, amount_sen);
$$;

create function api.reject_proof(request_id uuid, proof_id uuid, version integer, reason text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.reject_proof(app.current_actor(), request_id, proof_id, version, reason);
$$;

create function api.save_payment_settings(
  request_id           uuid,
  payee_names          text[],
  bank_name            text default null,
  bank_account_no      text default null,
  bank_account_holder  text default null,
  qr_pending_upload_id uuid default null,
  remove_qr            boolean default false
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.save_payment_settings(
    app.current_actor(), request_id, payee_names, bank_name, bank_account_no,
    bank_account_holder, qr_pending_upload_id, remove_qr
  );
$$;

create function api.pay_screen(
  booking_id uuid default null,
  person_id  uuid default null,
  targets    jsonb default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.pay_screen(app.current_actor(), booking_id, person_id, targets);
$$;

create function api.club_qr_path()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select app.club_qr_path(app.current_actor());
$$;

create function api.search_members_for_pay(search text)
returns table (person_id uuid, display_name text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.search_members_for_pay(app.current_actor(), search);
$$;

create function api.proof_queue(page integer default 0)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.proof_queue(app.current_actor(), page);
$$;

create function api.proof_detail(proof_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.proof_detail(app.current_actor(), proof_id);
$$;

create function api.proof_image(proof_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select app.proof_image(app.current_actor(), proof_id);
$$;

create function api.game_pay_board(game_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.game_pay_board(app.current_actor(), game_id);
$$;

create function api.owed_list(page integer default 0)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.owed_list(app.current_actor(), page);
$$;

create function api.person_money(person_id uuid default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.person_money(app.current_actor(), person_id);
$$;

create function api.my_balance()
returns table (owed_sen bigint, credit_sen bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.my_balance(app.current_actor());
$$;

create function api.my_booking_pay_state(game_id uuid)
returns table (booking_id uuid, state text, owed_sen bigint, paid_by_name text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.my_booking_pay_state(app.current_actor(), game_id);
$$;

-- ---------------------------------------------------------------------------
-- 19. Grants: the app functions the wrappers call, and the wrappers
-- ---------------------------------------------------------------------------
grant execute on function app.start_upload(app.actor, text, text, text) to authenticated;
grant execute on function app.send_proof(app.actor, uuid, uuid, uuid, text, integer, jsonb)
  to authenticated;
grant execute on function app.withdraw_proof(app.actor, uuid, uuid, integer) to authenticated;
grant execute on function app.approve_proof(app.actor, uuid, uuid, integer, integer)
  to authenticated;
grant execute on function app.reject_proof(app.actor, uuid, uuid, integer, text) to authenticated;
grant execute on function app.save_payment_settings(
  app.actor, uuid, text[], text, text, text, uuid, boolean
) to authenticated;
grant execute on function app.pay_screen(app.actor, uuid, uuid, jsonb) to authenticated;
grant execute on function app.club_qr_path(app.actor) to authenticated;
grant execute on function app.search_members_for_pay(app.actor, text) to authenticated;
grant execute on function app.proof_queue(app.actor, integer) to authenticated;
grant execute on function app.proof_detail(app.actor, uuid) to authenticated;
grant execute on function app.proof_image(app.actor, uuid) to authenticated;
grant execute on function app.game_pay_board(app.actor, uuid) to authenticated;
grant execute on function app.owed_list(app.actor, integer) to authenticated;
grant execute on function app.person_money(app.actor, uuid) to authenticated;
grant execute on function app.my_balance(app.actor) to authenticated;
grant execute on function app.my_booking_pay_state(app.actor, uuid) to authenticated;

grant execute on function api.start_upload(text, text, text) to authenticated;
grant execute on function api.send_proof(uuid, uuid, text, integer, jsonb, uuid) to authenticated;
grant execute on function api.withdraw_proof(uuid, uuid, integer) to authenticated;
grant execute on function api.approve_proof(uuid, uuid, integer, integer) to authenticated;
grant execute on function api.reject_proof(uuid, uuid, integer, text) to authenticated;
grant execute on function api.save_payment_settings(
  uuid, text[], text, text, text, uuid, boolean
) to authenticated;
grant execute on function api.pay_screen(uuid, uuid, jsonb) to authenticated;
grant execute on function api.club_qr_path() to authenticated;
grant execute on function api.search_members_for_pay(text) to authenticated;
grant execute on function api.proof_queue(integer) to authenticated;
grant execute on function api.proof_detail(uuid) to authenticated;
grant execute on function api.proof_image(uuid) to authenticated;
grant execute on function api.game_pay_board(uuid) to authenticated;
grant execute on function api.owed_list(integer) to authenticated;
grant execute on function api.person_money(uuid) to authenticated;
grant execute on function api.my_balance() to authenticated;
grant execute on function api.my_booking_pay_state(uuid) to authenticated;
