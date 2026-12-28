-- Spec 0009, build step 1: the notices thread. A booking writes a
-- booking_received notice in its own transaction (app.notify), a send_notice
-- job sends it through the jobs route, a private person:<id> signal tells the
-- bell, and the player reads and marks their notices.

-- ---------------------------------------------------------------------------
-- 1. Settings: quiet hours on the club, the two switches on the member
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column quiet_start time not null default '22:00',
  add column quiet_end   time not null default '08:00',
  add constraint clubs_quiet_hours_check check (quiet_start <> quiet_end);

alter table public.club_members
  add column remind_games     boolean not null default true,
  add column notify_next_game boolean not null default true;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
-- One row per recipient per event. Not money: rows can be removed (purge).
create table public.notices (
  id              uuid primary key default gen_random_uuid(),
  club_id         uuid not null references public.clubs (id) on delete restrict,
  -- The receiver, after routing (AC-15).
  person_id       uuid not null references public.people (id) on delete restrict,
  -- Set only when the notice is about someone else (a routed or covered person).
  about_person_id uuid references public.people (id) on delete restrict,
  kind            text not null,
  game_id         uuid references public.games (id) on delete restrict,
  booking_id      uuid references public.bookings (id) on delete restrict,
  proof_id        uuid references public.payment_proofs (id) on delete restrict,
  activity_id     uuid references public.activity (id) on delete restrict,
  -- What the message says, as a snapshot. Never a phone number.
  "values"        jsonb not null default '{}'::jsonb,
  dedupe_key      text not null,
  urgent          boolean not null default false,
  send_after      timestamptz not null default now(),
  whatsapp_status text not null,
  whatsapp_sid    text,
  failure_reason  text,
  status_at       timestamptz not null default now(),
  read_at         timestamptz,
  created_at      timestamptz not null default now(),
  constraint notices_kind_check check (kind in (
    'booking_received', 'booking_moved', 'booking_removed', 'game_changed',
    'game_cancelled', 'game_reminder', 'next_game_open', 'receipt_approved',
    'receipt_rejected', 'hold_expired', 'payment_overdue', 'block_warning',
    'unpaid_reminder'
  )),
  constraint notices_whatsapp_status_check check (whatsapp_status in (
    'waiting', 'sent', 'delivered', 'read', 'failed', 'opted_out',
    'no_recipient', 'not_needed', 'replaced'
  )),
  constraint notices_failure_reason_check check (failure_reason in (
    'invalid_number', 'not_on_whatsapp', 'blocked_by_user', 'template_rejected',
    'outside_allowed_countries', 'template_missing', 'twilio_unavailable', 'unknown'
  )),
  -- A reason is kept only on a failed notice.
  constraint notices_failure_reason_status_check
    check ((failure_reason is not null) = (whatsapp_status = 'failed')),
  constraint notices_values_check check (jsonb_typeof("values") = 'object'),
  constraint notices_dedupe_key_check check (char_length(dedupe_key) between 1 and 200),
  constraint notices_club_dedupe_key unique (club_id, dedupe_key)
);
alter table public.notices enable row level security;
revoke all on public.notices from anon, authenticated;

create index notices_person_list_idx on public.notices (person_id, created_at desc, id desc);
create index notices_failed_idx on public.notices (club_id, created_at desc)
  where whatsapp_status = 'failed';
create index notices_game_kind_idx on public.notices (game_id, kind);
create index notices_about_person_idx on public.notices (about_person_id)
  where about_person_id is not null;
create index notices_booking_idx on public.notices (booking_id) where booking_id is not null;
create index notices_proof_idx on public.notices (proof_id) where proof_id is not null;
create index notices_activity_idx on public.notices (activity_id) where activity_id is not null;
create unique index notices_whatsapp_sid_key on public.notices (whatsapp_sid)
  where whatsapp_sid is not null;

-- The reminder sweep (build step 3) reads open games by kickoff.
create index games_status_starts_idx on public.games (status, starts_at);

-- The approved Twilio Content template for each template name and language.
-- Filled by hand per environment (docs/setup/environments.md), fake ids in
-- supabase/seed.sql. Not per club: one Twilio account per environment.
create table public.notice_templates (
  kind        text not null,
  locale      text not null,
  content_sid text not null,
  updated_at  timestamptz not null default now(),
  constraint notice_templates_pkey primary key (kind, locale),
  constraint notice_templates_kind_check check (kind in (
    'booking_received', 'booking_received_pay', 'booking_moved', 'booking_removed',
    'game_changed', 'game_cancelled', 'game_reminder', 'next_game_open',
    'receipt_approved', 'receipt_rejected', 'hold_expired', 'payment_overdue',
    'block_warning', 'unpaid_reminder'
  )),
  constraint notice_templates_locale_check check (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  constraint notice_templates_content_sid_check check (content_sid ~ '^HX[0-9a-f]{32}$')
);
alter table public.notice_templates enable row level security;
revoke all on public.notice_templates from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. When a notice that is not urgent may be sent (AC-14)
-- ---------------------------------------------------------------------------
-- Quiet runs from quiet_start up to just before quiet_end, in club time,
-- and may cross midnight. A quiet moment moves to the next quiet_end.
create function app.next_send_time(p_club_id uuid, p_t timestamptz, p_urgent boolean)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_zone  text;
  v_start time;
  v_end   time;
  v_local timestamp;
  v_time  time;
  v_quiet boolean;
  v_until timestamp;
begin
  if p_urgent then
    return p_t;
  end if;

  select c.time_zone, c.quiet_start, c.quiet_end
    into v_zone, v_start, v_end
    from public.clubs c
   where c.id = p_club_id;
  if v_zone is null then
    return p_t;
  end if;

  v_local := p_t at time zone v_zone;
  v_time := v_local::time;
  v_quiet := case
    when v_start < v_end then v_time >= v_start and v_time < v_end
    else v_time >= v_start or v_time < v_end
  end;
  if not v_quiet then
    return p_t;
  end if;

  v_until := v_local::date + v_end;
  if v_until <= v_local then
    v_until := v_until + interval '1 day';
  end if;
  return v_until at time zone v_zone;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Making a notice
-- ---------------------------------------------------------------------------
-- The one way a notice is made. Called by app functions after their own
-- writes and after app.record_activity, in the same transaction, so a write
-- that rolls back leaves no notice. Routes a person with no phone to their
-- responsible person (one hop), applies the receiver's switch, holds a
-- notice that is not urgent through quiet hours, and enqueues the send.
-- Returns the notice id, or null when the key already existed or the person
-- is removed or merged away.
create function app.notify(
  p_actor      app.actor,
  p_club_id    uuid,
  p_kind       text,
  p_person_id  uuid,
  p_game_id    uuid,
  p_booking_id uuid,
  p_proof_id   uuid,
  p_activity_id uuid,
  p_values     jsonb,
  p_dedupe_key text,
  p_urgent     boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person      public.people;
  v_member      public.club_members;
  v_responsible public.people;
  v_receiver    uuid;
  v_about       uuid;
  v_values      jsonb := coalesce(p_values, '{}'::jsonb);
  v_status      text := 'waiting';
  v_switch_on   boolean;
  v_send_after  timestamptz;
  v_id          uuid;
begin
  -- Who acted is kept on the activity row, not here.
  perform p_actor;

  select * into v_person from public.people where id = p_person_id;
  if v_person.id is null
     or v_person.merged_into_id is not null
     or v_person.removed_at is not null then
    return null;
  end if;

  select * into v_member
    from public.club_members
   where club_id = p_club_id and person_id = v_person.id;
  if v_member.status in ('removed', 'merged') then
    return null;
  end if;

  if v_person.phone is not null then
    v_receiver := v_person.id;
  elsif v_person.responsible_person_id is not null then
    select * into v_responsible
      from public.people
     where id = app.resolve_person(v_person.responsible_person_id);
    if v_responsible.phone is not null and v_responsible.removed_at is null then
      v_receiver := v_responsible.id;
      v_about := v_person.id;
      v_values := v_values || jsonb_build_object(
        'about_name', coalesce(v_member.display_name, v_person.full_name)
      );
    end if;
  end if;

  if v_receiver is null then
    -- No phone of their own and no responsible person with one: no second hop.
    v_receiver := v_person.id;
    v_status := 'no_recipient';
  else
    -- A routed notice follows the receiver's switches.
    select case p_kind
             when 'game_reminder' then m.remind_games
             when 'next_game_open' then m.notify_next_game
             else true
           end
      into v_switch_on
      from public.club_members m
     where m.club_id = p_club_id and m.person_id = v_receiver;
    if v_switch_on is false then
      v_status := 'opted_out';
    end if;
  end if;

  v_send_after := app.next_send_time(p_club_id, now(), p_urgent);

  insert into public.notices (
    club_id, person_id, about_person_id, kind, game_id, booking_id, proof_id,
    activity_id, "values", dedupe_key, urgent, send_after, whatsapp_status
  )
  values (
    p_club_id, v_receiver, v_about, p_kind, p_game_id, p_booking_id, p_proof_id,
    p_activity_id, v_values, p_dedupe_key, p_urgent, v_send_after, v_status
  )
  on conflict (club_id, dedupe_key) do nothing
  returning id into v_id;

  if v_id is null then
    return null;
  end if;

  if v_status = 'waiting' then
    perform app.enqueue_job('send_notice', 'app', v_id, v_send_after);
  end if;
  perform app.signal_person(v_receiver);
  return v_id;
end;
$$;

-- Tells the person's open screens (the bell) to read again. No data in it.
create function app.signal_person(p_person_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'person:' || p_person_id::text, true);
end;
$$;

-- booking_received for a booking just placed (AC-1). The price is what the
-- booking was charged (the spot price when set, else the game price), and a
-- booking still owing after credit carries the pay version and, on a pay
-- first game, the time the spot frees.
create function app.notify_booking_received(
  p_actor       app.actor,
  p_booking_id  uuid,
  p_activity_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_game    public.games;
  v_spot    public.spots;
  v_field   text;
  v_charged integer;
  v_state   text;
begin
  select * into v_booking from public.bookings where id = p_booking_id;
  select * into v_game from public.games where id = v_booking.game_id;
  select * into v_spot from public.spots where id = v_booking.spot_id;
  select f.name into v_field from public.fields f where f.id = v_game.field_id;

  select c.amount_sen into v_charged
    from public.charges c
   where c.booking_id = v_booking.id
     and c.kind = 'booking'
     and c.reverses_charge_id is null
   order by c.created_at desc
   limit 1;

  select s.state into v_state from app.booking_pay_state(v_booking.id) s;

  return app.notify(
    p_actor, v_game.club_id, 'booking_received', v_booking.person_id,
    v_game.id, v_booking.id, null, p_activity_id,
    jsonb_build_object(
      'starts_at', v_game.starts_at,
      'field_name', v_field,
      'price_sen', coalesce(v_charged, v_spot.price_sen, v_game.price_sen),
      'slot_no', v_spot.slot_no,
      'slot_role', v_spot.role,
      'booked_by_admin', p_actor.person_id is distinct from v_booking.person_id,
      'payable', coalesce(v_state, 'free') not in ('free', 'paid', 'paid_credit'),
      'hold_until', v_booking.hold_until
    ),
    'booking_received:' || v_booking.id::text,
    false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The booking hooks: book_spot and admin_add_booking, from their latest
-- definitions (20261227150000_pay_timing_limits.sql and
-- 20261226130000_activity_record_bookings.sql), plus one notice each.
-- ---------------------------------------------------------------------------
create or replace function app.book_spot(
  p_actor      app.actor,
  p_request_id uuid,
  p_game_id    uuid,
  p_slot_no    integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_member   public.club_members;
  v_position text;
  v_spot     public.spots;
  v_placed   record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'book_spot');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  -- The real time now: a write that queued behind a burst is judged when it runs.
  v_now := clock_timestamp();
  v_member := app.require_player_write(p_actor, v_game, v_now);
  v_position := coalesce(v_member.favourite_position, 'any');
  -- After member_blocked (in require_player_write): money long overdue
  -- stops a new self booking (AC-38).
  if app.is_pay_blocked(v_game.club_id, app.payer_for(p_actor.person_id)) then
    raise exception using errcode = 'P0001', message = 'payment_overdue';
  end if;

  if exists (
    select 1 from public.bookings
     where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;

  if p_slot_no is not null then
    v_spot := app.open_spot(p_game_id, p_slot_no);
    if app.spot_held(v_spot.id) then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end if;
    if app.keeper_held(v_game, v_spot, v_position, v_now) then
      raise exception using errcode = 'P0001', message = 'keeper_spot_held';
    end if;
  else
    if not exists (
      select 1 from public.spots s
       where s.game_id = p_game_id and s.status = 'open' and not app.spot_held(s.id)
    ) then
      raise exception using errcode = 'P0001', message = 'game_full';
    end if;

    select s.* into v_spot
      from public.spots s
     where s.game_id = p_game_id
       and s.status = 'open'
       and not app.spot_held(s.id)
       and not app.keeper_held(v_game, s, v_position, v_now)
     order by (s.role = v_position) desc, s.slot_no
     limit 1;
    if not found then
      raise exception using errcode = 'P0001', message = 'keeper_spot_held';
    end if;
  end if;

  select * into v_placed from app.place_booking(p_actor, v_game, v_spot, p_actor.person_id);
  -- Pay first: a booking still unpaid after the charge and any credit gets
  -- a hold that never runs past kickoff (AC-31).
  if v_game.payment_timing = 'first'
     and v_placed.charge_id is not null
     and (select s.state from app.booking_pay_state(v_placed.booking_id) s) = 'unpaid' then
    perform app.start_hold(
      v_placed.booking_id,
      least(v_now + make_interval(mins => v_game.hold_minutes), v_game.starts_at)
    );
  end if;
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_placed', p_request_id, v_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', v_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen
    )) || jsonb_build_object('walk_up_created', false),
    null, array[p_actor.person_id]
  );

  -- Spec 0009 AC-1: after the activity row, in the same transaction.
  perform app.notify_booking_received(p_actor, v_placed.booking_id, v_activity);

  return app.save_request(
    p_request_id, p_actor, 'book_spot',
    jsonb_build_object(
      'booking_id', v_placed.booking_id, 'slot_no', v_spot.slot_no, 'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.admin_add_booking(
  p_actor         app.actor,
  p_request_id    uuid,
  p_game_id       uuid,
  p_slot_no       integer,
  p_person_id     uuid,
  p_walk_up_name  text,
  p_walk_up_phone text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_name     text := btrim(coalesce(p_walk_up_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_walk_up_phone, '')), '');
  v_person   uuid;
  v_existing boolean := false;
  v_created  boolean := false;
  v_member   public.club_members;
  v_full     text;
  v_spot     public.spots;
  v_placed   record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'admin_add_booking');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();

  -- Member checks: the actor's power, then the subject's member row.
  perform app.require_power(p_actor, v_game.club_id, 'bookings', p_person_id);

  if (p_person_id is null) = (p_walk_up_name is null) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if p_person_id is not null then
    v_person := app.resolve_person(p_person_id);
    select * into v_member
      from public.club_members
     where club_id = v_game.club_id and person_id = v_person;
    if v_member.id is null then
      raise exception using errcode = 'P0001', message = 'not_a_member';
    end if;
    perform app.require_active_row(v_member);
    v_existing := true;
  else
    if char_length(v_name) not between 1 and 40 then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    if v_phone is not null then
      if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
        raise exception using errcode = 'P0001', message = 'invalid_phone';
      end if;
      perform app.lock_phone(v_phone);
      select id into v_person from public.people where phone = v_phone;
      if v_person is not null then
        v_person := app.resolve_person(v_person);
        v_existing := true;
        select * into v_member
          from public.club_members
         where club_id = v_game.club_id and person_id = v_person;
        perform app.require_active_row(v_member);
      end if;
    end if;
  end if;

  perform app.require_admin_write(v_game, v_now);

  if v_existing and exists (
    select 1 from public.bookings
     where game_id = p_game_id and person_id = v_person and status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;

  v_spot := app.open_spot(p_game_id, p_slot_no);
  if app.spot_held(v_spot.id) then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;

  -- The writes. A known person with no member row in the club gets one.
  if v_person is null then
    insert into public.people (full_name, phone)
    values (v_name, v_phone)
    returning id into v_person;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (v_game.club_id, v_person, 'player', 'walk_up', v_name, 'active');
    v_created := true;
  elsif v_member.id is null then
    select full_name into v_full from public.people where id = v_person;
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (
      v_game.club_id, v_person, 'player', 'walk_up',
      left(btrim(coalesce(v_full, v_name)), 40), 'active'
    );
  end if;

  select * into v_placed from app.place_booking(p_actor, v_game, v_spot, v_person);
  perform app.signal_game(p_game_id);

  -- A walk up made here is part of this row, not a member_joined row.
  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_placed', p_request_id, v_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', v_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen
    )) || jsonb_build_object('walk_up_created', v_created),
    null, array[v_person]
  );

  -- Spec 0009 AC-1: after the activity row, in the same transaction.
  perform app.notify_booking_received(p_actor, v_placed.booking_id, v_activity);

  return app.save_request(
    p_request_id, p_actor, 'admin_add_booking',
    jsonb_build_object(
      'booking_id', v_placed.booking_id, 'person_id', v_person,
      'existing_person', v_existing, 'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Sending: the send_notice job's three system steps
-- ---------------------------------------------------------------------------
-- Locks the notice and returns what the send needs, or null when there is
-- nothing to send (not waiting any more, the receiver's phone is gone, the
-- switch went off, or the template is missing). A null ends the job as done.
create function app.prepare_notice(p_actor app.actor, p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice   public.notices;
  v_person   public.people;
  v_member   public.club_members;
  v_club     public.clubs;
  v_template text;
  v_locale   text;
  v_sid      text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  select * into v_notice from public.notices where id = p_notice_id for update;
  if v_notice.id is null or v_notice.whatsapp_status <> 'waiting' then
    return null;
  end if;

  -- The switch, read again: it may have gone off since the notice was made.
  select * into v_member
    from public.club_members
   where club_id = v_notice.club_id and person_id = v_notice.person_id;
  if (v_notice.kind = 'game_reminder' and v_member.remind_games is false)
     or (v_notice.kind = 'next_game_open' and v_member.notify_next_game is false) then
    update public.notices
       set whatsapp_status = 'opted_out', status_at = now()
     where id = v_notice.id;
    return null;
  end if;

  -- The receiver's phone, read again.
  select * into v_person from public.people where id = v_notice.person_id;
  if v_person.phone is null then
    update public.notices
       set whatsapp_status = 'no_recipient', status_at = now()
     where id = v_notice.id;
    perform app.signal_person(v_notice.person_id);
    return null;
  end if;

  v_template := case
    when v_notice.kind = 'booking_received'
         and coalesce((v_notice."values" ->> 'payable')::boolean, false)
      then 'booking_received_pay'
    else v_notice.kind
  end;

  select t.content_sid, t.locale into v_sid, v_locale
    from public.notice_templates t
   where t.kind = v_template
     and t.locale in (v_person.locale, 'en')
   order by (t.locale = v_person.locale) desc
   limit 1;

  if v_sid is null then
    update public.notices
       set whatsapp_status = 'failed', failure_reason = 'template_missing', status_at = now()
     where id = v_notice.id;
    perform app.signal_person(v_notice.person_id);
    return null;
  end if;

  select * into v_club from public.clubs where id = v_notice.club_id;

  return jsonb_build_object(
    'notice_id', v_notice.id,
    'kind', v_notice.kind,
    'template', v_template,
    'locale', v_locale,
    'phone', v_person.phone,
    'values', v_notice."values",
    'content_sid', v_sid,
    'club_time_zone', v_club.time_zone,
    'currency', v_club.currency,
    'game_id', v_notice.game_id,
    'booking_id', v_notice.booking_id,
    'proof_id', v_notice.proof_id
  );
end;
$$;

-- Twilio took the message. A status report that came first is kept: only a
-- waiting notice moves to sent, and an empty sid is filled.
create function app.notice_sent(p_actor app.actor, p_notice_id uuid, p_sid text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_sid is null or btrim(p_sid) = '' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  update public.notices
     set whatsapp_status = case when whatsapp_status = 'waiting' then 'sent' else whatsapp_status end,
         whatsapp_sid = coalesce(whatsapp_sid, p_sid),
         status_at = case when whatsapp_status = 'waiting' then now() else status_at end
   where id = p_notice_id;
end;
$$;

-- The send failed for good (a permanent error, or the last try).
create function app.notice_failed(p_actor app.actor, p_notice_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  update public.notices
     set whatsapp_status = 'failed',
         failure_reason = coalesce(p_reason, 'unknown'),
         status_at = now()
   where id = p_notice_id
     and whatsapp_status = 'waiting'
  returning person_id into v_person;

  if v_person is not null then
    perform app.signal_person(v_person);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. The player's notices: list, unread count, mark read (AC-16)
-- ---------------------------------------------------------------------------
create function app.list_my_notices(
  p_viewer_person_id uuid,
  p_club_id          uuid,
  p_after_created_at timestamptz,
  p_after_id         uuid,
  p_max_rows         integer
)
returns table (
  id              uuid,
  kind            text,
  "values"        jsonb,
  game_id         uuid,
  booking_id      uuid,
  proof_id        uuid,
  about_person_id uuid,
  whatsapp_status text,
  send_after      timestamptz,
  read_at         timestamptz,
  created_at      timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select n.id, n.kind, n."values", n.game_id, n.booking_id, n.proof_id, n.about_person_id,
         n.whatsapp_status, n.send_after, n.read_at, n.created_at
    from public.notices n
   where n.person_id = p_viewer_person_id
     and n.club_id = p_club_id
     and n.whatsapp_status not in ('not_needed', 'replaced')
     and (
       p_after_created_at is null
       or (n.created_at, n.id) < (p_after_created_at, coalesce(p_after_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
     )
   order by n.created_at desc, n.id desc
   limit greatest(1, least(coalesce(p_max_rows, 30), 100));
$$;

create function app.unread_notice_count(p_viewer_person_id uuid, p_club_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
    from public.notices n
   where n.person_id = p_viewer_person_id
     and n.club_id = p_club_id
     and n.read_at is null
     and n.whatsapp_status not in ('not_needed', 'replaced');
$$;

-- Marks as read exactly the notices the page loaded, and only the caller's
-- own. Safe to repeat. At most 30 ids, one page.
create function app.mark_notices_read(p_actor app.actor, p_notice_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_actor.kind is distinct from 'person' then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  if p_notice_ids is null or cardinality(p_notice_ids) > 30 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  update public.notices
     set read_at = now()
   where id = any(p_notice_ids)
     and person_id = p_actor.person_id
     and read_at is null;
  get diagnostics v_count = row_count;

  if v_count > 0 then
    perform app.signal_person(p_actor.person_id);
  end if;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. The bell's live signal: a person receives only their own topic (AC-26)
-- ---------------------------------------------------------------------------
create function app.auth_person_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.people p where p.auth_user_id = (select auth.uid());
$$;

create policy "a person receives their own notice signals"
  on realtime.messages
  for select
  to authenticated
  using (
    extension = 'broadcast'
    and realtime.topic() = 'person:' || (select app.auth_person_id())::text
  );

-- ---------------------------------------------------------------------------
-- 9. Wrappers
-- ---------------------------------------------------------------------------
-- Settings and read marks, safe to repeat: no request_id, not recorded.
create function api.mark_notices_read(notice_ids uuid[])
returns integer
language sql
security invoker
set search_path = ''
as $$
  select app.mark_notices_read(app.current_actor(), notice_ids);
$$;

create function api.system_list_my_notices(
  viewer_person_id uuid,
  club_id          uuid,
  after_created_at timestamptz default null,
  after_id         uuid default null,
  max_rows         integer default 30
)
returns table (
  id              uuid,
  kind            text,
  "values"        jsonb,
  game_id         uuid,
  booking_id      uuid,
  proof_id        uuid,
  about_person_id uuid,
  whatsapp_status text,
  send_after      timestamptz,
  read_at         timestamptz,
  created_at      timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.list_my_notices(viewer_person_id, club_id, after_created_at, after_id, max_rows);
$$;

create function api.system_unread_notice_count(viewer_person_id uuid, club_id uuid)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select app.unread_notice_count(viewer_person_id, club_id);
$$;

create function api.system_prepare_notice(notice_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.prepare_notice(app.system_actor(), notice_id);
$$;

create function api.system_notice_sent(notice_id uuid, sid text)
returns void
language sql
security invoker
set search_path = ''
as $$
  select app.notice_sent(app.system_actor(), notice_id, sid);
$$;

create function api.system_notice_failed(notice_id uuid, reason text)
returns void
language sql
security invoker
set search_path = ''
as $$
  select app.notice_failed(app.system_actor(), notice_id, reason);
$$;

-- ---------------------------------------------------------------------------
-- 10. Grants
-- ---------------------------------------------------------------------------
grant execute on function app.auth_person_id() to authenticated;
grant execute on function app.mark_notices_read(app.actor, uuid[]) to authenticated;
grant execute on function api.mark_notices_read(uuid[]) to authenticated;

grant execute on function app.list_my_notices(uuid, uuid, timestamptz, uuid, integer) to service_role;
grant execute on function app.unread_notice_count(uuid, uuid) to service_role;
grant execute on function app.prepare_notice(app.actor, uuid) to service_role;
grant execute on function app.notice_sent(app.actor, uuid, text) to service_role;
grant execute on function app.notice_failed(app.actor, uuid, text) to service_role;
grant execute on function api.system_list_my_notices(uuid, uuid, timestamptz, uuid, integer) to service_role;
grant execute on function api.system_unread_notice_count(uuid, uuid) to service_role;
grant execute on function api.system_prepare_notice(uuid) to service_role;
grant execute on function api.system_notice_sent(uuid, text) to service_role;
grant execute on function api.system_notice_failed(uuid, text) to service_role;
