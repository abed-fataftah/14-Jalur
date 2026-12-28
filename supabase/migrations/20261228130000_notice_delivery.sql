-- Spec 0009, build step 2: delivery and failure. A send that fails for a
-- moment is tried again on its own pace (1, 5, 15, 60 minutes), Twilio's
-- status reports move a notice forward, a WhatsApp message to the club's
-- number gets one automatic reply a day, the owner sees failed sends on the
-- Messages screen and can retry one, and the minute tick marks a notice
-- whose job died as failed.

-- ---------------------------------------------------------------------------
-- 1. Tables and indexes
-- ---------------------------------------------------------------------------
-- The last automatic reply per phone (AC-22). Only the number and the time:
-- the incoming message itself is never stored. Rows older than 90 days are
-- removed by the purge (build step 5).
create table public.whatsapp_auto_replies (
  phone           text primary key,
  last_replied_at timestamptz not null default now(),
  constraint whatsapp_auto_replies_phone_check check (phone ~ '^\+[1-9][0-9]{7,14}$')
);
alter table public.whatsapp_auto_replies enable row level security;
revoke all on public.whatsapp_auto_replies from anon, authenticated;

-- The stuck notice check reads waiting notices by send time, and asks
-- whether a notice still has an open job.
create index notices_waiting_idx on public.notices (send_after)
  where whatsapp_status = 'waiting';
create index jobs_open_record_idx on public.jobs (record_id)
  where status in ('due', 'running') and record_id is not null;

-- The Messages screen's All view: the club's notices newest first.
create index notices_club_list_idx on public.notices (club_id, created_at desc, id desc);

-- ---------------------------------------------------------------------------
-- 2. The activity record learns notice_retried (spec 0007)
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
  'booking_expired', 'block_exempt_changed', 'statement_imported',
  'notice_retried'
));

-- From its latest definition (20261227160000_receipt_reading_statement.sql),
-- with one new action. Unchanged otherwise.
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
    when 'notice_retried' then
      v_area := 'players';
      v_after_keys := array['notice_id', 'kind'];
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

-- ---------------------------------------------------------------------------
-- 3. The send_notice retry pace (AC-19)
-- ---------------------------------------------------------------------------
-- From the foundation (20261220225927_foundation.sql). A failed send_notice
-- try waits 1, 5, 15 then 60 minutes before the next (the try count is
-- already raised by the claim), five tries in all. Other kinds keep the old
-- pace: due again at once.
create or replace function app.finish_job(p_actor app.actor, p_job_id uuid, p_ok boolean, p_error text)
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
         due_at = case
                    when not p_ok and tries < app.job_max_tries() and kind = 'send_notice'
                      then now() + app.send_notice_wait(tries)
                    else due_at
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

-- How long a send_notice job waits after its nth failed try.
create function app.send_notice_wait(p_tries integer)
returns interval
language sql
immutable
set search_path = ''
as $$
  select case
    when p_tries <= 1 then interval '1 minute'
    when p_tries = 2 then interval '5 minutes'
    when p_tries = 3 then interval '15 minutes'
    else interval '60 minutes'
  end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Twilio's status reports (AC-20)
-- ---------------------------------------------------------------------------
-- Finds the notice by the id in the callback URL, so a report that comes
-- before the send result is saved still lands, and fills an empty sid.
-- queued, accepted, sending and sent change nothing. delivered and read move
-- forward only (waiting < sent < delivered < read). failed and undelivered
-- become failed from waiting, sent or delivered, never from read. An unknown
-- notice id, or a status not listed, is ignored.
create function app.notice_status(
  p_actor     app.actor,
  p_notice_id uuid,
  p_sid       text,
  p_status    text,
  p_reason    text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice public.notices;
  v_sid    text := nullif(btrim(coalesce(p_sid, '')), '');
  v_rank   integer;
  v_next   text;
  v_reason text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_notice from public.notices where id = p_notice_id for update;
  if v_notice.id is null then
    return;
  end if;

  if v_notice.whatsapp_sid is null and v_sid is not null then
    update public.notices set whatsapp_sid = v_sid where id = v_notice.id;
  end if;

  v_rank := case v_notice.whatsapp_status
    when 'waiting' then 0
    when 'sent' then 1
    when 'delivered' then 2
    when 'read' then 3
  end;
  if v_rank is null then
    -- failed, opted_out, no_recipient, not_needed, replaced: a report moves none.
    return;
  end if;

  case p_status
    when 'delivered' then
      if v_rank < 2 then
        v_next := 'delivered';
      end if;
    when 'read' then
      if v_rank < 3 then
        v_next := 'read';
      end if;
    when 'failed', 'undelivered' then
      if v_rank < 3 then
        v_next := 'failed';
        v_reason := case
          when p_reason in (
            'invalid_number', 'not_on_whatsapp', 'blocked_by_user', 'template_rejected',
            'outside_allowed_countries', 'template_missing', 'twilio_unavailable', 'unknown'
          ) then p_reason
          else 'unknown'
        end;
      end if;
    else
      -- queued, accepted, sending, sent, or anything new: nothing changes.
      null;
  end case;

  if v_next is null then
    return;
  end if;

  update public.notices
     set whatsapp_status = v_next,
         failure_reason = v_reason,
         status_at = now()
   where id = v_notice.id;
  perform app.signal_person(v_notice.person_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The automatic reply to a message sent to the club's number (AC-22)
-- ---------------------------------------------------------------------------
-- At most one reply per number in 24 hours, decided by one atomic upsert.
-- A number that belongs to an active member also gets the owner's name and
-- phone in that member's club; any other number gets the general text and
-- no personal details. Returns {reply: false} when no reply is due.
create function app.auto_reply(p_actor app.actor, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phone  text := btrim(coalesce(p_phone, ''));
  v_due    text;
  v_person public.people;
  v_member public.club_members;
  v_club   uuid;
  v_owner_name  text;
  v_owner_phone text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    return jsonb_build_object('reply', false);
  end if;

  insert into public.whatsapp_auto_replies as r (phone, last_replied_at)
  values (v_phone, now())
  on conflict (phone) do update
     set last_replied_at = now()
   where r.last_replied_at < now() - interval '24 hours'
  returning r.phone into v_due;

  if v_due is null then
    return jsonb_build_object('reply', false);
  end if;

  select * into v_person
    from public.people p
   where p.phone = v_phone
     and p.merged_into_id is null
     and p.removed_at is null;

  if v_person.id is not null then
    select * into v_member
      from public.club_members m
     where m.person_id = v_person.id
       and m.status = 'active'
     order by (m.club_id = app.default_club_id()) desc, m.created_at
     limit 1;
  end if;

  if v_member.id is null then
    return jsonb_build_object('reply', true, 'known', false, 'locale', 'en');
  end if;

  v_club := v_member.club_id;
  select m.display_name, p.phone
    into v_owner_name, v_owner_phone
    from public.club_members m
    join public.people p on p.id = m.person_id
   where m.club_id = v_club
     and m.role = 'owner'
     and m.status = 'active'
   order by m.created_at
   limit 1;

  return jsonb_build_object(
    'reply', true,
    'known', true,
    'locale', coalesce(v_person.locale, 'en'),
    'owner_name', v_owner_name,
    'owner_phone', v_owner_phone
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The Messages screen and Retry (AC-21)
-- ---------------------------------------------------------------------------
-- The notices the viewer may see, newest first: every row is filtered by the
-- players power over its receiver. Failed only, or every notice that was
-- meant to go by WhatsApp (no_recipient, not_needed and replaced are never
-- shown: they are not failures). Shows only the last 4 digits of a phone.
create function app.list_messages(
  p_viewer_person_id uuid,
  p_club_id          uuid,
  p_failed_only      boolean,
  p_after_created_at timestamptz,
  p_after_id         uuid,
  p_max_rows         integer
)
returns table (
  id              uuid,
  person_id       uuid,
  display_name    text,
  last4           text,
  about_name      text,
  kind            text,
  game_id         uuid,
  whatsapp_status text,
  failure_reason  text,
  send_after      timestamptz,
  status_at       timestamptz,
  created_at      timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app.actor := row('person', p_viewer_person_id)::app.actor;
begin
  perform app.require_power(v_actor, p_club_id, 'players', null);

  return query
  select n.id, n.person_id,
         coalesce(m.display_name, p.full_name),
         right(p.phone, 4),
         n."values" ->> 'about_name',
         n.kind, n.game_id, n.whatsapp_status, n.failure_reason,
         n.send_after, n.status_at, n.created_at
    from public.notices n
    join public.people p on p.id = n.person_id
    left join public.club_members m on m.club_id = n.club_id and m.person_id = n.person_id
   where n.club_id = p_club_id
     and (
       (coalesce(p_failed_only, true) and n.whatsapp_status = 'failed')
       or (not coalesce(p_failed_only, true)
           and n.whatsapp_status not in ('no_recipient', 'not_needed', 'replaced'))
     )
     and (
       p_after_created_at is null
       or (n.created_at, n.id) < (p_after_created_at, coalesce(p_after_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
     )
     and app.has_power(v_actor, p_club_id, 'players', n.person_id)
   order by n.created_at desc, n.id desc
   limit greatest(1, least(coalesce(p_max_rows, 30), 100));
end;
$$;

-- How many failed notices the viewer may see: the owner shell's nav count.
-- Zero for anyone without the players power, never an error.
create function app.failed_notice_count(p_viewer_person_id uuid, p_club_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app.actor := row('person', p_viewer_person_id)::app.actor;
begin
  if not app.has_power(v_actor, p_club_id, 'players', null) then
    return 0;
  end if;
  return (
    select count(*)::integer
      from public.notices n
     where n.club_id = p_club_id
       and n.whatsapp_status = 'failed'
       and app.has_power(v_actor, p_club_id, 'players', n.person_id)
  );
end;
$$;

-- Sends a failed notice again. Locks the row, so a double tap sends once:
-- the second finds it waiting and gets notice_not_failed. Recorded as
-- notice_retried, then one send_notice job.
create function app.retry_notice(p_actor app.actor, p_request_id uuid, p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_notice   public.notices;
  v_member   uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'retry_notice');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_notice
    from public.notices n
   where n.id = p_notice_id
     and n.club_id = v_club
     for update;
  if v_notice.id is null then
    raise exception using errcode = 'P0001', message = 'notice_not_found';
  end if;

  perform app.require_power(p_actor, v_club, 'players', v_notice.person_id);

  if v_notice.whatsapp_status <> 'failed' then
    raise exception using errcode = 'P0001', message = 'notice_not_failed';
  end if;

  update public.notices
     set whatsapp_status = 'waiting',
         failure_reason = null,
         send_after = now(),
         status_at = now()
   where id = v_notice.id;

  select m.id into v_member
    from public.club_members m
   where m.club_id = v_club and m.person_id = v_notice.person_id;

  v_activity := app.record_activity(
    p_actor, v_club, 'notice_retried', p_request_id, v_notice.game_id, null, v_member, null, null,
    '{}'::jsonb,
    jsonb_build_object('notice_id', v_notice.id, 'kind', v_notice.kind),
    null,
    array[v_notice.person_id]
  );

  perform app.enqueue_job('send_notice', 'app', v_notice.id, now());
  perform app.signal_person(v_notice.person_id);

  return app.save_request(
    p_request_id, p_actor, 'retry_notice',
    jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. The notice sweep in the minute tick
-- ---------------------------------------------------------------------------
-- Stuck notices (AC-19): a waiting notice more than an hour past its send
-- time with no open send_notice job (the job died) becomes failed with
-- unknown, so it shows on the Messages screen. Build steps 3 and 4 add the
-- reminders and the chase here. p_now is for tests.
create function app.notice_sweep(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  for v_person in
    with stuck as (
      update public.notices n
         set whatsapp_status = 'failed',
             failure_reason = 'unknown',
             status_at = now()
       where n.whatsapp_status = 'waiting'
         and n.send_after < p_now - interval '1 hour'
         and not exists (
           select 1
             from public.jobs j
            where j.record_id = n.id
              and j.kind = 'send_notice'
              and j.status in ('due', 'running')
         )
      returning n.person_id
    )
    select distinct s.person_id from stuck s
  loop
    perform app.signal_person(v_person);
  end loop;
end;
$$;

-- From its latest definition (20261224150000_game_creation.sql), with the
-- notice sweep after the weekly games. An error in the sweep is logged and
-- never stops the rest of the tick.
create or replace function app.tick()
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

  -- 2. Weekly games (spec 0005): open each series' next game.
  perform app.open_series_games();

  -- 3. Notices (spec 0009): the sweep. An error here is logged and never
  -- stops the rest of the tick.
  begin
    perform app.notice_sweep(now());
  exception when others then
    raise warning 'app.notice_sweep failed: %', sqlerrm;
  end;

  -- 4. Work that touches the outside world: wake the app, which claims it.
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

-- ---------------------------------------------------------------------------
-- 8. Wrappers
-- ---------------------------------------------------------------------------
create function api.retry_notice(request_id uuid, notice_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.retry_notice(app.current_actor(), request_id, notice_id);
$$;

create function api.system_notice_status(
  notice_id uuid,
  sid       text,
  status    text,
  reason    text default null
)
returns void
language sql
security invoker
set search_path = ''
as $$
  select app.notice_status(app.system_actor(), notice_id, sid, status, reason);
$$;

create function api.system_auto_reply(phone text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.auto_reply(app.system_actor(), phone);
$$;

create function api.system_list_messages(
  viewer_person_id uuid,
  club_id          uuid,
  failed_only      boolean default true,
  after_created_at timestamptz default null,
  after_id         uuid default null,
  max_rows         integer default 30
)
returns table (
  id              uuid,
  person_id       uuid,
  display_name    text,
  last4           text,
  about_name      text,
  kind            text,
  game_id         uuid,
  whatsapp_status text,
  failure_reason  text,
  send_after      timestamptz,
  status_at       timestamptz,
  created_at      timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.list_messages(
    viewer_person_id, club_id, failed_only, after_created_at, after_id, max_rows
  );
$$;

create function api.system_failed_notice_count(viewer_person_id uuid, club_id uuid)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select app.failed_notice_count(viewer_person_id, club_id);
$$;

-- ---------------------------------------------------------------------------
-- 9. Grants
-- ---------------------------------------------------------------------------
revoke execute on function app.send_notice_wait(integer) from public, anon, authenticated;
revoke execute on function app.notice_sweep(timestamptz) from public, anon, authenticated;

grant execute on function app.retry_notice(app.actor, uuid, uuid) to authenticated;
grant execute on function api.retry_notice(uuid, uuid) to authenticated;

grant execute on function app.notice_status(app.actor, uuid, text, text, text) to service_role;
grant execute on function app.auto_reply(app.actor, text) to service_role;
grant execute on function app.list_messages(uuid, uuid, boolean, timestamptz, uuid, integer) to service_role;
grant execute on function app.failed_notice_count(uuid, uuid) to service_role;
grant execute on function api.system_notice_status(uuid, text, text, text) to service_role;
grant execute on function api.system_auto_reply(text) to service_role;
grant execute on function api.system_list_messages(uuid, uuid, boolean, timestamptz, uuid, integer) to service_role;
grant execute on function api.system_failed_notice_count(uuid, uuid) to service_role;
