-- Spec 0008, child 4: receipt reading and statement matching.
--
-- After a receipt is sent, a background job (runner 'app', kind
-- 'read_receipt') asks the Claude API to read the reference, date, amount
-- and beneficiary from the picture and saves them here with the checks they
-- raise. The owner can also import a Maybank CSV statement; its money in
-- lines are paired one to one with receipts. The reader and the statement
-- only ever add warnings: neither changes a proof's status or any money row.

-- ---------------------------------------------------------------------------
-- 1. Readings (AC-41, AC-45)
-- ---------------------------------------------------------------------------
create table public.receipt_readings (
  proof_id     uuid primary key references public.payment_proofs (id) on delete restrict,
  club_id      uuid not null references public.clubs (id) on delete restrict,
  status       text not null default 'pending',
  reference_id text,
  paid_at      timestamptz,
  amount_sen   integer,
  payee_name   text,
  -- The checks found when the reading was saved. Live checks are worked
  -- out on every queue read and never stored.
  checks       text[] not null default '{}',
  model        text,
  read_at      timestamptz,
  created_at   timestamptz not null default now(),
  constraint receipt_readings_status_check check (status in ('pending', 'read', 'failed')),
  constraint receipt_readings_amount_check check (amount_sen > 0),
  constraint receipt_readings_reference_check check (char_length(reference_id) between 1 and 100),
  constraint receipt_readings_payee_check check (char_length(payee_name) between 1 and 200),
  constraint receipt_readings_model_check check (char_length(model) between 1 and 100),
  constraint receipt_readings_checks_check check (
    checks <@ array['amount_differs', 'wrong_account', 'payee_unchecked', 'old_date', 'unreadable']
  ),
  constraint receipt_readings_read_at_check check ((status = 'pending') = (read_at is null)),
  constraint receipt_readings_pending_check check (
    status <> 'pending'
    or (reference_id is null and paid_at is null and amount_sen is null and payee_name is null
        and checks = '{}')
  )
);
alter table public.receipt_readings enable row level security;
revoke all on public.receipt_readings from anon, authenticated;

create index receipt_readings_reference_idx
  on public.receipt_readings (club_id, reference_id)
  where reference_id is not null;
create index receipt_readings_club_amount_idx
  on public.receipt_readings (club_id, amount_sen)
  where status = 'read';

create index payment_proofs_stored_hash_idx
  on public.payment_proofs (stored_hash)
  where stored_hash is not null;

-- pending to read or failed, never back. A saved reading is final.
create function app.check_reading_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = 'P0001', message = 'reading_rows_are_final';
  end if;
  if old.status <> 'pending'
     or new.proof_id <> old.proof_id
     or new.club_id <> old.club_id
     or new.created_at <> old.created_at then
    raise exception using errcode = 'P0001', message = 'reading_rows_are_final';
  end if;
  return new;
end;
$$;

create trigger receipt_readings_change_check
  before update or delete on public.receipt_readings
  for each row execute function app.check_reading_change();
create trigger receipt_readings_no_truncate
  before truncate on public.receipt_readings
  for each statement execute function app.reject_change();

-- Every new proof gets its pending reading and one reading job, in the same
-- transaction as api.send_proof (AC-41).
create function app.start_reading()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.receipt_readings (proof_id, club_id) values (new.id, new.club_id);
  perform app.enqueue_job('read_receipt', 'app', new.id);
  return null;
end;
$$;

create trigger payment_proofs_start_reading
  after insert on public.payment_proofs
  for each row execute function app.start_reading();

-- Receipts sent before this migration are read too.
insert into public.receipt_readings (proof_id, club_id)
select pp.id, pp.club_id
  from public.payment_proofs pp
 where not exists (select 1 from public.receipt_readings r where r.proof_id = pp.id);

select app.enqueue_job('read_receipt', 'app', pp.id)
  from public.payment_proofs pp
 where pp.status = 'sent';

-- A reading job out of tries leaves its reading failed and unreadable
-- (AC-44), whether the last try failed or its lease ran out.
create function app.fail_reading_job()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club uuid;
begin
  update public.receipt_readings
     set status = 'failed',
         checks = array['unreadable'],
         read_at = now()
   where proof_id = new.record_id
     and status = 'pending'
  returning club_id into v_club;
  if v_club is not null then
    perform app.signal_payments(v_club);
  end if;
  return null;
end;
$$;

create trigger jobs_reading_failed
  after update of status on public.jobs
  for each row
  when (new.kind = 'read_receipt' and new.status = 'failed' and old.status <> 'failed')
  execute function app.fail_reading_job();

-- ---------------------------------------------------------------------------
-- 2. Small helpers
-- ---------------------------------------------------------------------------
-- Text to a timestamp, or null when it is not one.
create function app.try_timestamptz(p_text text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  return p_text::timestamptz;
exception when others then
  return null;
end;
$$;

-- Text to a whole number, or null when it is not one.
create function app.try_bigint(p_text text)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
begin
  return p_text::bigint;
exception when others then
  return null;
end;
$$;

-- A name as compared with the club's payee names: lower case, letters and
-- digits only.
create function app.payee_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(lower(coalesce(p_name, '')), '[^[:alnum:]]', '', 'g');
$$;

-- Whether a read payee name is one of the club's (AC-45): equal, or one
-- starts with the other and the shorter has at least 8 characters, because
-- receipts often cut names short.
create function app.payee_matches(p_name text, p_names text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1
      from unnest(coalesce(p_names, '{}'::text[])) as n (name)
     cross join lateral (select app.payee_key(p_name) as a, app.payee_key(n.name) as b) k
     where k.a <> ''
       and k.b <> ''
       and (
         k.a = k.b
         or (least(char_length(k.a), char_length(k.b)) >= 8
             and (starts_with(k.a, k.b) or starts_with(k.b, k.a)))
       )
  );
$$;

-- A bank reference as compared between a reading and a statement line.
create function app.reference_key(p_reference text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(upper(regexp_replace(coalesce(p_reference, ''), '\s', '', 'g')), '');
$$;

-- What the proof's targets owe now (AC-46).
create function app.proof_owed_now(p_proof public.payment_proofs)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(l.open_sen), 0)::bigint
    from app.targets_charge_list(
      p_proof.club_id, p_proof.person_id, app.proof_targets_json(p_proof.id)
    ) l;
$$;

-- When the earliest charge the proof reaches was made: the open charges its
-- targets name, and the charges its payments covered.
create function app.proof_earliest_charge(p_proof public.payment_proofs)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select min(c.created_at)
    from public.charges c
   where c.id in (
     select l.charge_id
       from app.targets_charge_list(
         p_proof.club_id, p_proof.person_id, app.proof_targets_json(p_proof.id)
       ) l
     union
     select a.charge_id
       from public.allocations a
       join public.payments p on p.id = a.payment_id
      where p.proof_id = p_proof.id
   );
$$;

-- The time a payment made from this proof is received (umbrella): the time
-- read from the receipt when it falls in the 14 days up to the sending
-- time, else the sending time. A read date never moves a payment further.
create function app.proof_received_at(p_proof public.payment_proofs)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select r.paid_at
      from public.receipt_readings r
     where r.proof_id = p_proof.id
       and r.status = 'read'
       and r.paid_at between p_proof.created_at - interval '14 days' and p_proof.created_at
  ), p_proof.created_at);
$$;

-- ---------------------------------------------------------------------------
-- 3. The checks saved with a reading (AC-45)
-- ---------------------------------------------------------------------------
create function app.reading_checks(
  p_proof      public.payment_proofs,
  p_status     text,
  p_reference  text,
  p_paid_at    timestamptz,
  p_amount_sen integer,
  p_payee      text
)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   public.clubs;
  v_checks text[] := '{}';
  v_paid   date;
  v_first  timestamptz;
begin
  if p_status = 'failed' then
    return array['unreadable'];
  end if;
  select * into v_club from public.clubs where id = p_proof.club_id;

  if p_amount_sen is not null and p_amount_sen <> p_proof.claimed_amount_sen then
    v_checks := v_checks || 'amount_differs'::text;
  end if;

  if coalesce(cardinality(v_club.payee_names), 0) = 0 then
    v_checks := v_checks || 'payee_unchecked'::text;
  elsif p_payee is not null and not app.payee_matches(p_payee, v_club.payee_names) then
    v_checks := v_checks || 'wrong_account'::text;
  end if;

  -- Club local dates only, never times: a player who pays a minute after
  -- booking is never flagged.
  if p_paid_at is not null then
    v_paid := (p_paid_at at time zone v_club.time_zone)::date;
    v_first := app.proof_earliest_charge(p_proof);
    if (v_first is not null and v_paid < (v_first at time zone v_club.time_zone)::date)
       or v_paid < (p_proof.created_at at time zone v_club.time_zone)::date - 14 then
      v_checks := v_checks || 'old_date'::text;
    end if;
  end if;

  if p_amount_sen is null or p_paid_at is null or p_reference is null then
    v_checks := v_checks || 'unreadable'::text;
  end if;

  return v_checks;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Bank statements (AC-49 to AC-51)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('statements', 'statements', false, 2097152, array['text/csv'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create table public.bank_statements (
  id                    uuid primary key default gen_random_uuid(),
  club_id               uuid not null references public.clubs (id) on delete restrict,
  bank                  text not null,
  -- The original file in the statements bucket.
  path                  text not null,
  period_from           date not null,
  period_to             date not null,
  line_count            integer not null,
  uploaded_by_person_id uuid not null references public.people (id) on delete restrict,
  created_at            timestamptz not null default now(),
  constraint bank_statements_bank_check check (bank in ('maybank')),
  constraint bank_statements_path_key unique (path),
  constraint bank_statements_period_check check (period_from <= period_to),
  constraint bank_statements_line_count_check check (line_count between 1 and 5000)
);
alter table public.bank_statements enable row level security;
revoke all on public.bank_statements from anon, authenticated;

create index bank_statements_club_idx on public.bank_statements (club_id, created_at);
create index bank_statements_uploaded_by_idx on public.bank_statements (uploaded_by_person_id);

-- A statement never changes, except a merge repointing who uploaded it.
create function app.check_statement_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     or new.id <> old.id
     or new.club_id <> old.club_id
     or new.bank <> old.bank
     or new.path <> old.path
     or new.period_from <> old.period_from
     or new.period_to <> old.period_to
     or new.line_count <> old.line_count
     or new.created_at <> old.created_at then
    raise exception using errcode = 'P0001', message = 'statement_rows_are_final';
  end if;
  return new;
end;
$$;

create trigger bank_statements_change_check
  before update or delete on public.bank_statements
  for each row execute function app.check_statement_change();
create trigger bank_statements_no_truncate
  before truncate on public.bank_statements
  for each statement execute function app.reject_change();

create table public.bank_statement_lines (
  id               uuid primary key default gen_random_uuid(),
  club_id          uuid not null references public.clubs (id) on delete restrict,
  statement_id     uuid not null references public.bank_statements (id) on delete restrict,
  posted_at        timestamptz not null,
  -- Money in only.
  amount_sen       integer not null,
  reference        text,
  description      text not null,
  -- The line's position in the file.
  line_no          integer not null,
  -- SHA-256 of the line's values, so a line already stored is skipped.
  line_key         text not null,
  match_state      text not null default 'none',
  matched_proof_id uuid references public.payment_proofs (id) on delete restrict,
  created_at       timestamptz not null default now(),
  constraint bank_statement_lines_amount_check check (amount_sen > 0),
  constraint bank_statement_lines_reference_check check (char_length(reference) between 1 and 100),
  constraint bank_statement_lines_description_check check (char_length(description) <= 500),
  constraint bank_statement_lines_line_no_check check (line_no >= 1),
  constraint bank_statement_lines_line_key_check check (line_key ~ '^[0-9a-f]{64}$'),
  constraint bank_statement_lines_match_state_check
    check (match_state in ('none', 'matched', 'ambiguous')),
  constraint bank_statement_lines_matched_check
    check ((match_state = 'matched') = (matched_proof_id is not null)),
  constraint bank_statement_lines_key_unique unique (club_id, line_key)
);
alter table public.bank_statement_lines enable row level security;
revoke all on public.bank_statement_lines from anon, authenticated;

create index bank_statement_lines_statement_idx on public.bank_statement_lines (statement_id);
create unique index bank_statement_lines_proof_key
  on public.bank_statement_lines (matched_proof_id)
  where matched_proof_id is not null;
create index bank_statement_lines_open_idx
  on public.bank_statement_lines (club_id, posted_at)
  where match_state <> 'matched';

-- Only the match columns change after insert. Lines are never removed.
create function app.check_statement_line_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     or new.id <> old.id
     or new.club_id <> old.club_id
     or new.statement_id <> old.statement_id
     or new.posted_at <> old.posted_at
     or new.amount_sen <> old.amount_sen
     or new.reference is distinct from old.reference
     or new.description <> old.description
     or new.line_no <> old.line_no
     or new.line_key <> old.line_key
     or new.created_at <> old.created_at then
    raise exception using errcode = 'P0001', message = 'statement_rows_are_final';
  end if;
  return new;
end;
$$;

create trigger bank_statement_lines_change_check
  before update or delete on public.bank_statement_lines
  for each row execute function app.check_statement_line_change();
create trigger bank_statement_lines_no_truncate
  before truncate on public.bank_statement_lines
  for each statement execute function app.reject_change();

-- Pairs statement lines with receipts, one to one (AC-50). For each line
-- not yet matched, oldest first, the candidates are unmatched proofs that
-- are sent or approved, read with the same amount, paid on the same club
-- day or one day either side. The same reference wins; else exactly one
-- candidate matches; two or more leave the line ambiguous. Returns how many
-- lines this run matched. Runs after every import and every saved reading.
create function app.match_statement(p_club_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz      text;
  v_line    record;
  v_by_ref  uuid;
  v_only    uuid;
  v_count   integer;
  v_matched integer := 0;
begin
  -- One run at a time per club, so two runs never pick the same proof.
  perform pg_advisory_xact_lock(hashtextextended('match_statement:' || p_club_id::text, 0));
  select time_zone into v_tz from public.clubs where id = p_club_id;

  for v_line in
    select l.id, l.posted_at, l.amount_sen, l.reference, l.match_state
      from public.bank_statement_lines l
     where l.club_id = p_club_id
       and l.match_state <> 'matched'
     order by l.posted_at, l.line_no, l.id
  loop
    with candidates as (
      select pp.id, r.reference_id
        from public.payment_proofs pp
        join public.receipt_readings r on r.proof_id = pp.id
       where pp.club_id = p_club_id
         and pp.status in ('sent', 'approved')
         and r.status = 'read'
         and r.amount_sen = v_line.amount_sen
         and abs((r.paid_at at time zone v_tz)::date - (v_line.posted_at at time zone v_tz)::date) <= 1
         and not exists (
           select 1 from public.bank_statement_lines m where m.matched_proof_id = pp.id
         )
    )
    select (select c.id from candidates c
             where app.reference_key(v_line.reference) is not null
               and app.reference_key(c.reference_id) = app.reference_key(v_line.reference)
             order by c.id
             limit 1),
           (select min(c.id::text)::uuid from candidates c),
           (select count(*) from candidates)
      into v_by_ref, v_only, v_count;

    if v_by_ref is not null or v_count = 1 then
      update public.bank_statement_lines
         set match_state = 'matched',
             matched_proof_id = coalesce(v_by_ref, v_only)
       where id = v_line.id;
      v_matched := v_matched + 1;
    elsif v_count >= 2 then
      if v_line.match_state <> 'ambiguous' then
        update public.bank_statement_lines set match_state = 'ambiguous' where id = v_line.id;
      end if;
    elsif v_line.match_state <> 'none' then
      update public.bank_statement_lines set match_state = 'none' where id = v_line.id;
    end if;
  end loop;

  return v_matched;
end;
$$;

-- A proof that leaves sent or approved gives its line back (AC-50), in the
-- same transaction. The next run may match the line again.
create function app.unmatch_proof_lines()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bank_statement_lines
     set match_state = 'none',
         matched_proof_id = null
   where matched_proof_id = new.id;
  return null;
end;
$$;

create trigger payment_proofs_unmatch_lines
  after update of status on public.payment_proofs
  for each row
  when (new.status not in ('sent', 'approved'))
  execute function app.unmatch_proof_lines();

-- What the statements say about one proof: 'confirmed' (a line is matched
-- to it), 'no_money' (read, paid inside an imported period, and no line
-- matched) or 'unchecked'.
create function app.proof_bank(p_proof public.payment_proofs)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.bank_statement_lines l where l.matched_proof_id = p_proof.id
    ) then 'confirmed'
    when exists (
      select 1
        from public.receipt_readings r
        join public.clubs c on c.id = r.club_id
        join public.bank_statements s on s.club_id = r.club_id
       where r.proof_id = p_proof.id
         and r.status = 'read'
         and r.paid_at is not null
         and (r.paid_at at time zone c.time_zone)::date between s.period_from and s.period_to
    ) then 'no_money'
    else 'unchecked'
  end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Saving a reading (AC-43, AC-44), for the reading job only
-- ---------------------------------------------------------------------------
-- What the job needs to read a receipt: the picture's path and whether the
-- reading still waits.
create function app.reading_source(p_actor app.actor, p_proof_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_path   text;
  v_status text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  select pp.path, r.status into v_path, v_status
    from public.payment_proofs pp
    left join public.receipt_readings r on r.proof_id = pp.id
   where pp.id = p_proof_id;
  if v_path is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  return jsonb_build_object('path', v_path, 'reading_status', coalesce(v_status, 'pending'));
end;
$$;

-- Saves what the reader found: {status: 'read', stored_hash, reference_id,
-- paid_at, amount_sen, payee_name} or {status: 'failed', stored_hash}. A
-- reading already saved is left as it is, so a job run twice is harmless.
-- Saves even when the proof was decided meanwhile. Never changes a proof's
-- status or any money row.
create function app.save_reading(
  p_actor    app.actor,
  p_proof_id uuid,
  p_fields   jsonb,
  p_model    text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proof   public.payment_proofs;
  v_reading public.receipt_readings;
  v_status  text;
  v_hash    text;
  v_ref     text;
  v_payee   text;
  v_amount  bigint;
  v_paid    timestamptz;
  v_checks  text[];
  v_matched integer;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_proof from public.payment_proofs where id = p_proof_id for update;
  if v_proof.id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  select * into v_reading from public.receipt_readings where proof_id = p_proof_id for update;
  if v_reading.proof_id is null then
    raise exception using errcode = 'P0001', message = 'proof_not_found';
  end if;
  if v_reading.status <> 'pending' then
    return jsonb_build_object('status', v_reading.status, 'checks', to_jsonb(v_reading.checks),
                              'saved', false);
  end if;

  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_status := p_fields ->> 'status';
  v_hash := p_fields ->> 'stored_hash';
  if v_status is null or v_status not in ('read', 'failed')
     or (v_hash is not null and v_hash !~ '^[0-9a-f]{64}$') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if v_hash is not null and v_proof.stored_hash is null then
    update public.payment_proofs set stored_hash = v_hash where id = v_proof.id;
    v_proof.stored_hash := v_hash;
  end if;

  if v_status = 'read' then
    v_ref := left(nullif(btrim(p_fields ->> 'reference_id'), ''), 100);
    v_payee := left(nullif(btrim(p_fields ->> 'payee_name'), ''), 200);
    v_amount := app.try_bigint(p_fields ->> 'amount_sen');
    if v_amount is not null and v_amount not between 1 and 99999999 then
      v_amount := null;
    end if;
    v_paid := app.try_timestamptz(p_fields ->> 'paid_at');
  end if;

  v_checks := app.reading_checks(v_proof, v_status, v_ref, v_paid, v_amount::integer, v_payee);

  update public.receipt_readings
     set status = v_status,
         reference_id = v_ref,
         paid_at = v_paid,
         amount_sen = v_amount::integer,
         payee_name = v_payee,
         checks = v_checks,
         model = left(nullif(btrim(p_model), ''), 100),
         read_at = now()
   where proof_id = v_proof.id;

  -- A receipt read after a statement import is matched at once (AC-43).
  v_matched := app.match_statement(v_proof.club_id);

  perform app.signal_payments(v_proof.club_id);

  return jsonb_build_object(
    'status', v_status,
    'checks', to_jsonb(v_checks),
    'saved', true,
    'matched_count', v_matched
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The live checks and the two piles (AC-46, AC-47)
-- ---------------------------------------------------------------------------
-- Checks worked out at read time, each a jsonb object with its code and the
-- detail the warning shows. The reuse checks leave out the proof itself and
-- every proof of the same sender that was never approved, so "Send again"
-- with the same picture never flags itself; a match with an approved proof
-- or with another person's proof always flags.
create function app.proof_live_checks(
  p_proof   public.payment_proofs,
  p_reading public.receipt_readings
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_checks jsonb := '[]'::jsonb;
  v_sender uuid := app.resolve_person(p_proof.person_id);
  v_owed   bigint;
  v_other  record;
  v_same_ref record;
begin
  if p_reading.status = 'read' and p_reading.amount_sen is not null and p_proof.status = 'sent' then
    v_owed := app.proof_owed_now(p_proof);
    if p_reading.amount_sen < v_owed then
      v_checks := v_checks || jsonb_build_array(jsonb_build_object(
        'code', 'amount_short', 'owed_sen', v_owed, 'read_sen', p_reading.amount_sen
      ));
    elsif p_reading.amount_sen > v_owed then
      v_checks := v_checks || jsonb_build_array(jsonb_build_object(
        'code', 'amount_over', 'owed_sen', v_owed, 'read_sen', p_reading.amount_sen
      ));
    end if;
  end if;

  select o.id, o.created_at, o.person_id into v_other
    from public.payment_proofs o
   where o.club_id = p_proof.club_id
     and o.id <> p_proof.id
     and (
       (p_proof.stored_hash is not null and o.stored_hash = p_proof.stored_hash)
       or ((p_proof.stored_hash is null or o.stored_hash is null)
           and o.fingerprint = p_proof.fingerprint)
     )
     and not (o.status <> 'approved' and app.resolve_person(o.person_id) = v_sender)
   order by o.created_at, o.id
   limit 1;
  if v_other.id is not null then
    v_checks := v_checks || jsonb_build_array(jsonb_build_object(
      'code', 'picture_reused',
      'proof_id', v_other.id,
      'at', v_other.created_at,
      'name', app.activity_name(p_proof.club_id, v_other.person_id)
    ));
  end if;

  if p_reading.reference_id is not null then
    select o.id, o.created_at, o.person_id into v_same_ref
      from public.receipt_readings r
      join public.payment_proofs o on o.id = r.proof_id
     where r.club_id = p_proof.club_id
       and r.reference_id = p_reading.reference_id
       and o.id <> p_proof.id
       and not (o.status <> 'approved' and app.resolve_person(o.person_id) = v_sender)
     order by o.created_at, o.id
     limit 1;
    if v_same_ref.id is not null then
      v_checks := v_checks || jsonb_build_array(jsonb_build_object(
        'code', 'reference_reused',
        'proof_id', v_same_ref.id,
        'at', v_same_ref.created_at,
        'name', app.activity_name(p_proof.club_id, v_same_ref.person_id)
      ));
    end if;
  end if;

  if app.proof_bank(p_proof) = 'no_money' then
    v_checks := v_checks || jsonb_build_array(jsonb_build_object('code', 'no_money_found'));
  end if;

  return v_checks;
end;
$$;

-- The reading part of a queue row: the reading, every check (stored first,
-- then live), the bank mark, and the pile. Matches holds a sent proof with
-- a clean, complete reading that the viewer may decide and did not send.
create function app.proof_reading_view(p_actor app.actor, p_proof public.payment_proofs)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_reading public.receipt_readings;
  v_checks  jsonb;
  v_matches boolean;
begin
  select * into v_reading from public.receipt_readings where proof_id = p_proof.id;
  v_checks := coalesce((
                select jsonb_agg(jsonb_build_object('code', c) order by n)
                  from unnest(v_reading.checks) with ordinality as x (c, n)
              ), '[]'::jsonb)
              || app.proof_live_checks(p_proof, v_reading);
  v_matches := p_proof.status = 'sent'
               and v_reading.status is not distinct from 'read'
               and jsonb_array_length(v_checks) = 0
               and app.resolve_person(p_proof.person_id) <> p_actor.person_id
               and app.can_decide_proof(p_actor, p_proof);
  return jsonb_build_object(
    'reading', case when v_reading.proof_id is null then null else jsonb_build_object(
      'status', v_reading.status,
      'reference_id', v_reading.reference_id,
      'paid_at', v_reading.paid_at,
      'amount_sen', v_reading.amount_sen,
      'payee_name', v_reading.payee_name
    ) end,
    'checks', v_checks,
    'bank_confirmed', app.proof_bank(p_proof) = 'confirmed',
    'pile', case when v_matches then 'matches' else 'needs_look' end
  );
end;
$$;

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
  ) || app.proof_reading_view(p_actor, p_proof);
$$;

-- The receipts queue split in two (AC-47): every Matches row, in queue
-- order, with their count, read total and how many the bank confirmed; and
-- one page of "Needs a look" (20 a page).
create or replace function app.proof_queue(p_actor app.actor, p_page integer)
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
    with visible as materialized (
      select app.proof_row(p_actor, pp) as row, pp.created_at, pp.id
        from public.payment_proofs pp
       where pp.club_id = v_club
         and pp.status = 'sent'
         and app.proof_visible_to_admin(p_actor, pp)
    ),
    matches as (
      select * from visible where row ->> 'pile' = 'matches'
    ),
    look as (
      select * from visible where row ->> 'pile' = 'needs_look'
    )
    select jsonb_build_object(
      'waiting', (select count(*) from visible),
      'total', (select count(*) from look),
      'rows', coalesce((
        select jsonb_agg(l.row order by l.created_at, l.id)
          from (select * from look order by created_at, id offset v_page * 20 limit 20) l
      ), '[]'::jsonb),
      'matches', coalesce((
        select jsonb_agg(m.row order by m.created_at, m.id) from matches m
      ), '[]'::jsonb),
      'matches_sen', (
        select coalesce(sum((m.row -> 'reading' ->> 'amount_sen')::bigint), 0) from matches m
      ),
      'matches_confirmed', (
        select count(*) from matches m where (m.row ->> 'bank_confirmed')::boolean
      )
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Uploads: statements join receipts and the club QR (AC-49)
-- ---------------------------------------------------------------------------
create or replace function app.start_upload(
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
  if p_purpose in ('club_qr', 'statement') then
    perform app.require_owner(p_actor, v_club);
  end if;
  if p_purpose is null or p_purpose not in ('receipt', 'club_qr', 'statement')
     or p_ext is null
     or (p_purpose = 'statement' and p_ext <> 'csv')
     or (p_purpose <> 'statement' and p_ext not in ('jpg', 'webp'))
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
    'bucket', case p_purpose
                when 'club_qr' then 'club-assets'
                when 'statement' then 'statements'
                else 'receipts'
              end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Importing a statement (AC-49, AC-50), owner only
-- ---------------------------------------------------------------------------
-- p_lines: a jsonb array of money in lines, each {line_no, posted_at,
-- amount_sen, reference, description, balance_sen}. line_key is the
-- SHA-256 of bank, time, amount, reference, description and the running
-- balance when the file has one, else the line's place among lines of the
-- file with the same other values, so a line already stored is skipped
-- while two real, identical transfers in one minute stay two lines.
create function app.import_statement(
  p_actor             app.actor,
  p_request_id        uuid,
  p_pending_upload_id uuid,
  p_bank              text,
  p_lines             jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result    jsonb;
  v_club      uuid;
  v_tz        text;
  v_upload    public.pending_uploads;
  v_statement uuid;
  v_total     integer;
  v_new       integer;
  v_matched   integer;
  v_from      date;
  v_to        date;
  v_activity  uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'import_statement');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  perform app.require_owner(p_actor, v_club);

  if p_bank is distinct from 'maybank'
     or p_lines is null or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) not between 1 and 5000 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(p_lines) as x (e)
     where jsonb_typeof(x.e) <> 'object'
        or app.try_timestamptz(x.e ->> 'posted_at') is null
        or coalesce(app.try_bigint(x.e ->> 'amount_sen') between 1 and 99999999, false) is false
        or coalesce(app.try_bigint(x.e ->> 'line_no') between 1 and 1000000, false) is false
        or jsonb_typeof(x.e -> 'description') is distinct from 'string'
        or char_length(x.e ->> 'description') > 500
        or (x.e ? 'reference' and jsonb_typeof(x.e -> 'reference') not in ('string', 'null'))
        or char_length(x.e ->> 'reference') > 100
        or (x.e ? 'balance_sen' and jsonb_typeof(x.e -> 'balance_sen') <> 'null'
            and app.try_bigint(x.e ->> 'balance_sen') is null)
  ) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_upload
    from public.pending_uploads u
   where u.id = p_pending_upload_id
     and u.person_id = p_actor.person_id
     and u.purpose = 'statement'
     and u.expires_at > now()
     for update;
  if v_upload.id is null or not exists (
    select 1 from storage.objects o where o.bucket_id = 'statements' and o.name = v_upload.path
  ) then
    raise exception using errcode = 'P0001', message = 'upload_not_found';
  end if;

  select time_zone into v_tz from public.clubs where id = v_club;
  select min((app.try_timestamptz(x.e ->> 'posted_at') at time zone v_tz)::date),
         max((app.try_timestamptz(x.e ->> 'posted_at') at time zone v_tz)::date),
         count(*)
    into v_from, v_to, v_total
    from jsonb_array_elements(p_lines) as x (e);

  insert into public.bank_statements
    (club_id, bank, path, period_from, period_to, line_count, uploaded_by_person_id)
  values (v_club, p_bank, v_upload.path, v_from, v_to, v_total, p_actor.person_id)
  returning id into v_statement;

  with parsed as (
    select app.try_timestamptz(x.e ->> 'posted_at') as posted_at,
           (x.e ->> 'amount_sen')::integer as amount_sen,
           nullif(btrim(x.e ->> 'reference'), '') as reference,
           btrim(x.e ->> 'description') as description,
           app.try_bigint(x.e ->> 'balance_sen') as balance_sen,
           (x.e ->> 'line_no')::integer as line_no
      from jsonb_array_elements(p_lines) as x (e)
  ),
  keyed as (
    select p.*,
           encode(sha256(convert_to(concat_ws('|',
             p_bank,
             to_char(p.posted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'),
             p.amount_sen::text,
             coalesce(p.reference, ''),
             p.description,
             case
               when p.balance_sen is not null then 'balance:' || p.balance_sen::text
               else 'place:' || row_number() over (
                 partition by p.posted_at, p.amount_sen, p.reference, p.description
                 order by p.line_no
               )::text
             end
           ), 'UTF8')), 'hex') as line_key
      from parsed p
  ),
  inserted as (
    insert into public.bank_statement_lines
      (club_id, statement_id, posted_at, amount_sen, reference, description, line_no, line_key)
    select v_club, v_statement, k.posted_at, k.amount_sen, k.reference, k.description,
           k.line_no, k.line_key
      from keyed k
    on conflict (club_id, line_key) do nothing
    returning 1
  )
  select count(*) into v_new from inserted;

  delete from public.pending_uploads where id = v_upload.id;

  v_matched := app.match_statement(v_club);

  v_activity := app.record_activity(
    p_actor, v_club, 'statement_imported', p_request_id, null, null, null, null, null,
    '{}'::jsonb,
    jsonb_build_object(
      'statement_id', v_statement,
      'new_count', v_new,
      'skipped_count', v_total - v_new,
      'matched_count', v_matched,
      'period_from', v_from,
      'period_to', v_to
    ),
    null,
    null
  );

  perform app.signal_payments(v_club);

  return app.save_request(
    p_request_id, p_actor, 'import_statement',
    jsonb_build_object(
      'statement_id', v_statement,
      'new_count', v_new,
      'skipped_count', v_total - v_new,
      'matched_count', v_matched,
      'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. The Statement tab (AC-51), owner only. 30 rows a page per list.
-- ---------------------------------------------------------------------------
create function app.statement_view(p_actor app.actor, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club uuid := app.actor_club(p_actor);
  v_tz   text;
  v_page integer := greatest(coalesce(p_page, 0), 0);
begin
  perform app.require_owner(p_actor, v_club);
  select time_zone into v_tz from public.clubs where id = v_club;

  return (
    with found as (
      select pp.id, pp.status, pp.person_id, l.posted_at, l.amount_sen, l.reference,
             l.description
        from public.bank_statement_lines l
        join public.payment_proofs pp on pp.id = l.matched_proof_id
       where l.club_id = v_club
    ),
    missing as (
      select pp.id, pp.status, pp.person_id, pp.claimed_amount_sen, r.amount_sen, r.paid_at
        from public.payment_proofs pp
        join public.receipt_readings r on r.proof_id = pp.id
       where pp.club_id = v_club
         and pp.status in ('sent', 'approved')
         and r.status = 'read'
         and exists (
           select 1 from public.bank_statements s
            where s.club_id = v_club
              and (r.paid_at at time zone v_tz)::date between s.period_from and s.period_to
         )
         and not exists (
           select 1 from public.bank_statement_lines l where l.matched_proof_id = pp.id
         )
    ),
    loose as (
      select l.id, l.posted_at, l.amount_sen, l.reference, l.description, l.match_state
        from public.bank_statement_lines l
       where l.club_id = v_club
         and l.match_state <> 'matched'
    )
    select jsonb_build_object(
      'imports', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'statement_id', s.id,
                 'bank', s.bank,
                 'period_from', s.period_from,
                 'period_to', s.period_to,
                 'line_count', s.line_count,
                 'created_at', s.created_at,
                 'uploaded_by_name', app.activity_name(v_club, s.uploaded_by_person_id)
               ) order by s.created_at desc, s.id desc)
          from (
            select * from public.bank_statements
             where club_id = v_club
             order by created_at desc, id desc
             limit 12
          ) s
      ), '[]'::jsonb),
      'found_total', (select count(*) from found),
      'found', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'proof_id', f.id,
                 'status', f.status,
                 'sender_name', app.activity_name(v_club, f.person_id),
                 'posted_at', f.posted_at,
                 'amount_sen', f.amount_sen,
                 'reference', f.reference,
                 'description', f.description
               ) order by f.posted_at desc, f.id)
          from (select * from found order by posted_at desc, id offset v_page * 30 limit 30) f
      ), '[]'::jsonb),
      'missing_total', (select count(*) from missing),
      'missing', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'proof_id', m.id,
                 'status', m.status,
                 'sender_name', app.activity_name(v_club, m.person_id),
                 'sender_member_id', (
                   select cm.id from public.club_members cm
                    where cm.club_id = v_club and cm.person_id = app.resolve_person(m.person_id)
                 ),
                 'claimed_amount_sen', m.claimed_amount_sen,
                 'amount_sen', m.amount_sen,
                 'paid_at', m.paid_at
               ) order by m.paid_at desc, m.id)
          from (select * from missing order by paid_at desc, id offset v_page * 30 limit 30) m
      ), '[]'::jsonb),
      'loose_total', (select count(*) from loose),
      'loose', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'line_id', o.id,
                 'posted_at', o.posted_at,
                 'amount_sen', o.amount_sen,
                 'reference', o.reference,
                 'description', o.description,
                 'ambiguous', o.match_state = 'ambiguous'
               ) order by o.posted_at desc, o.id)
          from (select * from loose order by posted_at desc, id offset v_page * 30 limit 30) o
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. The activity record learns statement_imported (spec 0007)
-- ---------------------------------------------------------------------------
alter table public.activity drop constraint activity_action_check;
alter table public.activity add constraint activity_action_check check (action in (
  'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
  'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
  'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
  'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved',
  'people_merged', 'merge_undone', 'member_joined', 'undo',
  'proof_sent', 'proof_withdrawn', 'proof_approved', 'proof_rejected',
  'payment_settings_changed', 'cash_recorded', 'cash_handed_over',
  'booking_expired', 'block_exempt_changed', 'statement_imported'
));

-- ---------------------------------------------------------------------------
-- 11. Replaced functions: the record learns statement_imported, merges move
-- who uploaded a statement (spec 0004), and an approval takes its received
-- time from the reading (umbrella). Unchanged apart from those lines.
-- ---------------------------------------------------------------------------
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

  -- Bank statements (spec 0008, child 4).
  for v_row in select id from public.bank_statements where uploaded_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bank_statements', v_row.id, 'uploaded_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bank_statements set uploaded_by_person_id = v_keep.id where uploaded_by_person_id = v_lose.id;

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
        'bookings', 'people', 'club_members', 'payment_proofs', 'payment_proof_targets',
        'bank_statements'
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


create or replace function app.approve_proof(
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

  -- received_at is the time read from the receipt when it is close to the
  -- sending time, else the sending time (umbrella, child 4).
  v_payment := app.record_payment(
    p_actor, v_club, v_proof.person_id, 'in', v_proof.method, p_amount_sen,
    null, app.proof_received_at(v_proof), null, v_charges, v_proof.id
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


-- ---------------------------------------------------------------------------
-- 12. api wrappers
-- ---------------------------------------------------------------------------
-- The reading job (server, secret key): what to read, and saving it.
create function api.system_reading_source(proof_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.reading_source(app.system_actor(), proof_id);
$$;

create function api.system_save_reading(proof_id uuid, fields jsonb, model text default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.save_reading(app.system_actor(), proof_id, fields, model);
$$;

-- The owner's statement import and the Statement tab (the caller is
-- app.current_actor(), which checks the session first).
create function api.import_statement(
  request_id        uuid,
  pending_upload_id uuid,
  bank              text,
  lines             jsonb
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.import_statement(app.current_actor(), request_id, pending_upload_id, bank, lines);
$$;

create function api.statement_view(page integer default 0)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.statement_view(app.current_actor(), page);
$$;

-- ---------------------------------------------------------------------------
-- 13. Grants
-- ---------------------------------------------------------------------------
grant execute on function app.reading_source(app.actor, uuid) to service_role;
grant execute on function app.save_reading(app.actor, uuid, jsonb, text) to service_role;
grant execute on function api.system_reading_source(uuid) to service_role;
grant execute on function api.system_save_reading(uuid, jsonb, text) to service_role;

grant execute on function app.import_statement(app.actor, uuid, uuid, text, jsonb) to authenticated;
grant execute on function app.statement_view(app.actor, integer) to authenticated;
grant execute on function api.import_statement(uuid, uuid, text, jsonb) to authenticated;
grant execute on function api.statement_view(integer) to authenticated;
