-- Spec 0009, build step 5: close the surface. Notices and auto reply rows
-- older than 90 days are removed by a daily purge job (AC-25), and a merge
-- moves the merged person's notices to the kept person, both as receiver
-- and as the person a notice is about, storing each moved row in the merge
-- record so an undo moves back exactly those (AC-25, spec 0004).
--
-- Functions changed here start from their latest definition:
--   app.run_database_job                20261227150000_pay_timing_limits.sql
--   app.notice_sweep                    20261228150000_notice_payments.sql
--   app.merge_people, app.undo_merge    20261227160000_receipt_reading_statement.sql

-- ---------------------------------------------------------------------------
-- 1. The purge (AC-25)
-- ---------------------------------------------------------------------------
-- How long notices and auto reply rows are kept.
create function app.notice_keep_for() returns interval
language sql immutable set search_path = '' as $$ select interval '90 days'; $$;

-- Removes one club's notices older than 90 days, and every auto reply row
-- older than 90 days (that table is not per club). A purged notice frees
-- its dedupe key, which is safe: every key is tied to a game, booking,
-- receipt or date that does not come back after 90 days. A merge record
-- that still lists a purged notice skips it on undo.
create function app.purge_notices(p_club_id uuid, p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.notices
   where club_id = p_club_id
     and created_at < p_now - app.notice_keep_for();

  delete from public.whatsapp_auto_replies
   where last_replied_at < p_now - app.notice_keep_for();
end;
$$;

create or replace function app.run_database_job(p_job public.jobs)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  case p_job.kind
    when 'expire_hold' then
      perform app.expire_hold(app.system_actor(), p_job.record_id);
    when 'purge_notices' then
      perform app.purge_notices((p_job.payload ->> 'club_id')::uuid);
    else
      raise exception using errcode = 'P0001', message = 'unknown_job_kind';
  end case;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The sweep enqueues the daily purge
-- ---------------------------------------------------------------------------
create or replace function app.notice_sweep(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
  v_r      record;
  v_key    text;
  v_club   public.clubs;
  v_local  timestamp;
  v_today  date;
  v_first  date;
  v_values jsonb;
begin
  -- Game reminders (AC-5).
  for v_r in
    select b.id as booking_id, b.person_id, g.id as game_id, g.club_id, g.starts_at,
           f.name as field_name, s.slot_no, s.role as slot_role
      from public.games g
      join public.clubs c on c.id = g.club_id
      join public.bookings b on b.game_id = g.id and b.status = 'active'
      join public.spots s on s.id = b.spot_id
      left join public.fields f on f.id = g.field_id
     where g.status = 'open'
       and g.starts_at > p_now
       -- The longest reminder window, so the games index does the work.
       and g.starts_at <= p_now + interval '72 hours'
       and g.starts_at - make_interval(hours => c.game_reminder_hours) <= p_now
       and b.created_at < g.starts_at - make_interval(hours => c.game_reminder_hours)
       and not exists (
         select 1
           from public.notices n
          where n.club_id = g.club_id
            and n.dedupe_key = 'game_reminder:' || g.id::text || ':' || b.person_id::text
                               || ':' || extract(epoch from g.starts_at)::bigint::text
       )
     order by g.starts_at, b.created_at, b.id
  loop
    v_key := 'game_reminder:' || v_r.game_id::text || ':' || v_r.person_id::text
             || ':' || extract(epoch from v_r.starts_at)::bigint::text;
    perform app.notify(
      app.system_actor(), v_r.club_id, 'game_reminder', v_r.person_id,
      v_r.game_id, v_r.booking_id, null, null,
      jsonb_build_object(
        'starts_at', v_r.starts_at,
        'field_name', v_r.field_name,
        'slot_no', v_r.slot_no,
        'slot_role', v_r.slot_role
      ),
      v_key,
      false
    );
  end loop;

  -- The chase (AC-10, AC-11), club by club.
  for v_club in select * from public.clubs order by id loop
    v_local := p_now at time zone v_club.time_zone;
    continue when extract(minute from v_local) <> 0;
    continue when app.next_send_time(v_club.id, p_now, false) <> p_now;
    v_today := v_local::date;

    for v_r in
      select o.*
        from app.overdue_payers(v_club.id, p_now) o
       where not o.proof_waiting
       order by o.payer_person_id
    loop
      v_values := jsonb_build_object('total_sen', v_r.total_sen, 'games', v_r.games);

      if v_today = v_r.oldest_date + v_club.pay_block_days and not v_r.block_exempt then
        perform app.notify(
          app.system_actor(), v_club.id, 'block_warning', v_r.payer_person_id,
          null, null, null, null,
          v_values || jsonb_build_object(
            'block_on', to_char(v_r.oldest_date + v_club.pay_block_days + 1, 'YYYY-MM-DD')
          ),
          'block_warning:' || v_r.payer_person_id::text || ':' || v_today::text,
          false,
          p_now
        );
        -- The warning replaces a chase of the same day still waiting.
        for v_person in
          with replaced as (
            update public.notices n
               set whatsapp_status = 'replaced', status_at = now()
             where n.club_id = v_club.id
               and n.dedupe_key = 'chase:' || v_r.payer_person_id::text || ':' || v_today::text
               and n.whatsapp_status = 'waiting'
            returning n.person_id
          )
          select distinct r.person_id from replaced r
        loop
          perform app.signal_person(v_person);
        end loop;
      else
        v_first := v_r.oldest_date + v_club.pay_due_days + 1;
        if v_today >= v_first and (v_today - v_first) % v_club.chase_every_days = 0 then
          perform app.notify(
            app.system_actor(), v_club.id, 'payment_overdue', v_r.payer_person_id,
            null, null, null, null,
            v_values || jsonb_build_object('blocked', v_r.blocked),
            'chase:' || v_r.payer_person_id::text || ':' || v_today::text,
            false,
            p_now
          );
        end if;
      end if;
    end loop;
  end loop;

  -- Stuck notices (AC-19): a waiting notice more than an hour past its
  -- send time with no open send_notice job (the job died) becomes failed
  -- with unknown, so it shows on the Messages screen.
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

  -- The daily purge (AC-25): at or after 04:00 club time, one purge_notices
  -- job per club per local date. The local date is kept in the payload, so
  -- the check follows p_now and two sweeps on the same day enqueue one.
  for v_club in select * from public.clubs order by id loop
    v_local := p_now at time zone v_club.time_zone;
    continue when v_local::time < time '04:00';
    v_today := v_local::date;
    perform pg_advisory_xact_lock(hashtextextended('purge_notices:' || v_club.id::text, 0));
    continue when exists (
      select 1
        from public.jobs j
       where j.kind = 'purge_notices'
         and j.payload ->> 'club_id' = v_club.id::text
         and j.payload ->> 'local_date' = v_today::text
    );
    perform app.enqueue_job(
      'purge_notices', 'database', null, now(),
      jsonb_build_object('club_id', v_club.id, 'local_date', v_today::text)
    );
  end loop;
end;
$$;


-- ---------------------------------------------------------------------------
-- 3. Merges move notices, and the undo moves back exactly those (AC-25)
-- ---------------------------------------------------------------------------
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

  -- Notices (spec 0009, AC-25), as receiver and as the person a notice is
  -- about. Dedupe keys are not rewritten.
  for v_row in select id from public.notices where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('notices', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.notices set person_id = v_keep.id where person_id = v_lose.id;

  for v_row in select id from public.notices where about_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('notices', v_row.id, 'about_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.notices set about_person_id = v_keep.id where about_person_id = v_lose.id;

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

  -- The kept person's bell now counts the moved notices.
  perform app.signal_person(v_keep.id);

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
        'bank_statements', 'notices'
      ) then
        raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
      end if;
      -- A notice purged since the merge (90 days) has nothing to move back,
      -- and never blocks the undo.
      if v_entry ->> 'table' = 'notices' and not exists (
        select 1 from public.notices where id = (v_entry ->> 'id')::uuid
      ) then
        continue;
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

  perform app.signal_person(v_keep.id);
  perform app.signal_person(v_lose.id);

  return app.save_request(
    p_request_id, p_actor, 'undo_merge',
    jsonb_build_object('merge_id', v_merge.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Grants: the purge runs only inside the tick
-- ---------------------------------------------------------------------------
revoke execute on function app.notice_keep_for() from public, anon, authenticated;
revoke execute on function app.purge_notices(uuid, timestamptz) from public, anon, authenticated;
