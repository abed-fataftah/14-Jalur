-- Foundation (spec 0001). The empty frame every later feature builds on:
-- three schemas, default grants removed, the actor type, the request log,
-- the jobs queue, pending uploads, the minute tick and the live signal rule.
-- This file holds no secrets. Secrets live in Supabase Vault per environment.

-- ---------------------------------------------------------------------------
-- 1. Schemas
-- ---------------------------------------------------------------------------
-- public: every table. No browser access at all.
-- app:    the real rule functions. Not exposed to the Data API.
-- api:    thin wrappers only. The one schema the Data API exposes.
create schema if not exists app;
create schema if not exists api;

-- ---------------------------------------------------------------------------
-- 2. Remove the default grants. Every later grant is written out by hand.
-- ---------------------------------------------------------------------------
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;

-- Postgres lets everyone run a new function unless told otherwise. This
-- turns that off for every function the migrations create, in all schemas.
alter default privileges for role postgres
  revoke execute on functions from public;

revoke all on schema app from public, anon, authenticated, service_role;
revoke all on schema api from public, anon, authenticated, service_role;

-- A caller needs "usage" on a schema before it can run anything inside it.
-- anon gets none: a visitor can never run a business action.
-- The api wrappers run as the caller (security invoker), so the caller also
-- needs usage on app. That is safe: app is not exposed to the Data API, and
-- each app function still needs its own hand written execute grant.
grant usage on schema api to authenticated, service_role;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The actor: who is doing a change
-- ---------------------------------------------------------------------------
-- kind is 'person' or 'system'. For 'system', person_id is null.
create type app.actor as (kind text, person_id uuid);

create function app.system_actor()
returns app.actor
language sql
immutable
set search_path = ''
as $$
  select row('system', null)::app.actor;
$$;

-- ---------------------------------------------------------------------------
-- 4. Request log: makes every write safe to repeat
-- ---------------------------------------------------------------------------
create table public.request_log (
  request_id      uuid primary key,
  actor_kind      text not null check (actor_kind in ('person', 'system')),
  actor_person_id uuid,
  action          text not null,
  result          jsonb not null,
  created_at      timestamptz not null default now(),
  check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.request_log enable row level security;
revoke all on public.request_log from anon, authenticated;

-- Returns the stored result of an earlier call with this id, or null.
-- A repeat by a different actor or for a different action is refused.
create function app.find_request(p_request_id uuid, p_actor app.actor, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.request_log;
begin
  if p_request_id is null then
    raise exception using errcode = 'P0001', message = 'request_id_missing';
  end if;

  select * into v_row from public.request_log where request_id = p_request_id;
  if not found then
    return null;
  end if;

  if v_row.action <> p_action
     or v_row.actor_kind <> p_actor.kind
     or v_row.actor_person_id is distinct from p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'request_id_reused';
  end if;

  return v_row.result;
end;
$$;

-- Stores the result of a write, in the same transaction as the write.
create function app.save_request(p_request_id uuid, p_actor app.actor, p_action text, p_result jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.request_log (request_id, actor_kind, actor_person_id, action, result)
  values (p_request_id, p_actor.kind, p_actor.person_id, p_action, p_result);
  return p_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Jobs: the one queue for timers and outgoing work
-- ---------------------------------------------------------------------------
create table public.jobs (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null,
  -- 'database': pure data work, done by the minute tick itself.
  -- 'app': touches the outside world, done by POST /api/jobs/run.
  runner      text not null check (runner in ('database', 'app')),
  record_id   uuid,
  payload     jsonb not null default '{}'::jsonb,
  due_at      timestamptz not null default now(),
  status      text not null default 'due' check (status in ('due', 'running', 'done', 'failed')),
  tries       integer not null default 0 check (tries >= 0),
  lease_until timestamptz,
  last_error  text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.jobs enable row level security;
revoke all on public.jobs from anon, authenticated;

create index jobs_open_idx on public.jobs (due_at) where status in ('due', 'running');

-- A job gets 5 tries. A running job is leased for 5 minutes.
create function app.job_max_tries() returns integer
language sql immutable set search_path = '' as $$ select 5; $$;

create function app.job_lease() returns interval
language sql immutable set search_path = '' as $$ select interval '5 minutes'; $$;

create function app.enqueue_job(
  p_kind      text,
  p_runner    text,
  p_record_id uuid default null,
  p_due_at    timestamptz default now(),
  p_payload   jsonb default '{}'::jsonb
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  insert into public.jobs (kind, runner, record_id, due_at, payload)
  values (p_kind, p_runner, p_record_id, coalesce(p_due_at, now()), coalesce(p_payload, '{}'::jsonb))
  returning id;
$$;

-- Hands out due 'app' jobs. "for update skip locked" means two overlapping
-- calls can never take the same job.
create function app.claim_jobs(p_actor app.actor, p_max integer)
returns setof public.jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  -- Out of tries: mark failed so it stays visible.
  update public.jobs
     set status = 'failed',
         finished_at = now(),
         last_error = coalesce(last_error, 'lease_expired')
   where tries >= app.job_max_tries()
     and (status = 'due' or (status = 'running' and lease_until < now()));

  return query
  with picked as (
    select id
      from public.jobs
     where runner = 'app'
       and tries < app.job_max_tries()
       and (
         (status = 'due' and due_at <= now())
         or (status = 'running' and lease_until < now())
       )
     order by due_at
     limit greatest(1, least(coalesce(p_max, 20), 100))
       for update skip locked
  )
  update public.jobs j
     set status = 'running',
         tries = j.tries + 1,
         lease_until = now() + app.job_lease()
    from picked
   where j.id = picked.id
  returning j.*;
end;
$$;

-- Records how a claimed job ended. A failed try becomes due again until the
-- tries run out.
create function app.finish_job(p_actor app.actor, p_job_id uuid, p_ok boolean, p_error text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  update public.jobs
     set status = case
                    when p_ok then 'done'
                    when tries >= app.job_max_tries() then 'failed'
                    else 'due'
                  end,
         lease_until = null,
         last_error = case when p_ok then null else left(coalesce(p_error, 'unknown_error'), 500) end,
         finished_at = case when p_ok or tries >= app.job_max_tries() then now() else null end
   where id = p_job_id
     and status = 'running'
  returning status into v_status;

  if v_status is null then
    raise exception using errcode = 'P0001', message = 'job_not_running';
  end if;

  return v_status;
end;
$$;

-- The wrappers the server calls with the secret key. System work only.
create function api.system_claim_jobs(max_jobs integer default 20)
returns setof public.jobs
language sql
security invoker
set search_path = ''
as $$
  select * from app.claim_jobs(app.system_actor(), max_jobs);
$$;

create function api.system_finish_job(job_id uuid, ok boolean, error text default null)
returns text
language sql
security invoker
set search_path = ''
as $$
  select app.finish_job(app.system_actor(), job_id, ok, error);
$$;

grant execute on function app.system_actor() to service_role;
grant execute on function app.claim_jobs(app.actor, integer) to service_role;
grant execute on function app.finish_job(app.actor, uuid, boolean, text) to service_role;
grant execute on function api.system_claim_jobs(integer) to service_role;
grant execute on function api.system_finish_job(uuid, boolean, text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Pending uploads: a file path the server made, waiting to be recorded
-- ---------------------------------------------------------------------------
-- person_id gets its link to the person table in feature 3.
create table public.pending_uploads (
  id          uuid primary key default gen_random_uuid(),
  path        text not null unique,
  person_id   uuid not null,
  purpose     text not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at  timestamptz not null default (now() + interval '15 minutes'),
  created_at  timestamptz not null default now()
);
alter table public.pending_uploads enable row level security;
revoke all on public.pending_uploads from anon, authenticated;

create index pending_uploads_person_idx on public.pending_uploads (person_id);
create index pending_uploads_expires_idx on public.pending_uploads (expires_at);

-- ---------------------------------------------------------------------------
-- 7. The minute tick
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Runs one 'database' job. Features add their own kinds here.
create function app.run_database_job(p_job public.jobs)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- No kinds yet. Example for later:
  --   when 'free_unpaid_spot' then perform app.free_unpaid_spot(app.system_actor(), p_job.record_id);
  raise exception using errcode = 'P0001', message = 'unknown_job_kind';
end;
$$;

create function app.tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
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

  -- 2. Work that touches the outside world: wake the app, which claims it.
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
$$;

select cron.schedule('app-tick', '* * * * *', 'select app.tick()');

-- ---------------------------------------------------------------------------
-- 8. Live signals
-- ---------------------------------------------------------------------------
-- Topics are private channels. Anyone may listen on game:<id>. Nobody but
-- the database may send, because there is no insert rule at all.
create policy "anyone can receive game signals"
  on realtime.messages
  for select
  to anon, authenticated
  using (realtime.topic() like 'game:%' and extension = 'broadcast');
