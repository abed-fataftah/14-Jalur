-- Spec 0009, AC-20 and AC-21: Retry sends a new message for the same notice,
-- but the notice kept the first message's id. A late report for the first
-- message then marked the new one as failed. Retry now sets the old id aside
-- and clears it, so the new message's id is stored, and a report that
-- carries an old id is ignored.
alter table public.notices
  add column replaced_sids text[] not null default '{}';

-- From 20261228130000_notice_delivery.sql, ignoring replaced messages.
create or replace function app.notice_status(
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

  -- A late report for a message that Retry replaced says nothing about the
  -- new one.
  if v_sid = any (v_notice.replaced_sids) then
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

-- From 20261228130000_notice_delivery.sql, setting the old message id aside.
create or replace function app.retry_notice(p_actor app.actor, p_request_id uuid, p_notice_id uuid)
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
         replaced_sids = case
           when whatsapp_sid is null then replaced_sids
           else replaced_sids || whatsapp_sid
         end,
         whatsapp_sid = null,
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
