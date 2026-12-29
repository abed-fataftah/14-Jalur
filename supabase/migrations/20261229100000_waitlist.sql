-- Spec 0010, build step 1: the waitlist thread. A player joins the queue of a
-- full game, a freed spot is held for the first person who can take it, and
-- they take it as a normal booking or pass. app.fill_waitlist is the one place
-- that decides who gets a free spot. It runs under the game lock, at the end
-- of every change that frees one.

-- ---------------------------------------------------------------------------
-- 1. Settings and the moment a spot opened
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column offer_minutes integer not null default 60,
  add column rush_hours    integer not null default 6,
  add constraint clubs_offer_minutes_check check (offer_minutes between 15 and 1440),
  add constraint clubs_rush_hours_check check (rush_hours between 0 and 48);

-- When the spot last opened. Empty means it was never booked: read it as
-- coalesce(freed_at, created_at).
alter table public.spots add column freed_at timestamptz;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
-- One row per place in a queue, kept for good.
create table public.waitlist_entries (
  id                 uuid primary key default gen_random_uuid(),
  club_id            uuid not null references public.clubs (id) on delete restrict,
  game_id            uuid not null references public.games (id) on delete restrict,
  person_id          uuid not null references public.people (id) on delete restrict,
  -- Themselves, or the admin who added them.
  added_by_person_id uuid not null references public.people (id) on delete restrict,
  -- Queue order, gaps allowed, ties broken by created_at, id. Never shown.
  "position"         integer not null,
  status             text not null default 'waiting',
  booking_id         uuid references public.bookings (id) on delete restrict,
  -- The last offer that lapsed or was undelivered.
  last_lapsed_at     timestamptz,
  -- Set by a rush message, cleared once no takeable spot is open to them.
  rush_told_at       timestamptz,
  created_at         timestamptz not null default now(),
  ended_at           timestamptz,
  constraint waitlist_entries_status_check
    check (status in ('waiting', 'booked', 'left', 'passed', 'removed', 'closed')),
  constraint waitlist_entries_booking_check
    check ((status = 'booked') = (booking_id is not null)),
  constraint waitlist_entries_ended_at_check
    check ((status = 'waiting') = (ended_at is null))
);
alter table public.waitlist_entries enable row level security;
revoke all on public.waitlist_entries from anon, authenticated;

create unique index waitlist_entries_waiting_key
  on public.waitlist_entries (game_id, person_id) where status = 'waiting';
create index waitlist_entries_queue_idx
  on public.waitlist_entries (game_id, "position") where status = 'waiting';
create index waitlist_entries_club_idx on public.waitlist_entries (club_id);
create index waitlist_entries_game_idx on public.waitlist_entries (game_id);
create index waitlist_entries_person_idx on public.waitlist_entries (person_id);
create index waitlist_entries_added_by_idx on public.waitlist_entries (added_by_person_id);
create index waitlist_entries_booking_idx
  on public.waitlist_entries (booking_id) where booking_id is not null;

-- One row per offer, kept for good. A live row is the only test for "held".
create table public.waitlist_offers (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete restrict,
  game_id      uuid not null references public.games (id) on delete restrict,
  entry_id     uuid not null references public.waitlist_entries (id) on delete restrict,
  spot_id      uuid not null,
  status       text not null default 'live',
  expires_at   timestamptz not null,
  answered_via text,
  created_at   timestamptz not null default now(),
  ended_at     timestamptz,
  constraint waitlist_offers_spot_game_fkey
    foreign key (spot_id, game_id) references public.spots (id, game_id) on delete restrict,
  constraint waitlist_offers_status_check
    check (status in ('live', 'accepted', 'passed', 'lapsed', 'undelivered', 'withdrawn')),
  constraint waitlist_offers_answered_via_check
    check (answered_via in ('whatsapp', 'app')),
  constraint waitlist_offers_answered_check
    check ((answered_via is not null) = (status in ('accepted', 'passed'))),
  constraint waitlist_offers_ended_at_check
    check ((status = 'live') = (ended_at is null))
);
alter table public.waitlist_offers enable row level security;
revoke all on public.waitlist_offers from anon, authenticated;

create unique index waitlist_offers_live_spot_key
  on public.waitlist_offers (spot_id) where status = 'live';
create unique index waitlist_offers_live_entry_key
  on public.waitlist_offers (entry_id) where status = 'live';
create index waitlist_offers_live_game_idx
  on public.waitlist_offers (game_id) where status = 'live';
create index waitlist_offers_club_idx on public.waitlist_offers (club_id);
create index waitlist_offers_game_idx on public.waitlist_offers (game_id);
create index waitlist_offers_entry_idx on public.waitlist_offers (entry_id, created_at desc);
create index waitlist_offers_spot_game_idx on public.waitlist_offers (spot_id, game_id);

-- ---------------------------------------------------------------------------
-- 3. The lists that grow: notice kinds, templates, activity actions
-- ---------------------------------------------------------------------------
alter table public.notices drop constraint notices_kind_check;
alter table public.notices add constraint notices_kind_check check (kind in (
  'booking_received', 'booking_moved', 'booking_removed', 'game_changed',
  'game_cancelled', 'game_reminder', 'next_game_open', 'receipt_approved',
  'receipt_rejected', 'hold_expired', 'payment_overdue', 'block_warning',
  'unpaid_reminder', 'waitlist_offer', 'waitlist_rush', 'waitlist_withdrawn',
  'waitlist_removed', 'waitlist_not_filled'
));

alter table public.notice_templates drop constraint notice_templates_kind_check;
alter table public.notice_templates add constraint notice_templates_kind_check check (kind in (
  'booking_received', 'booking_received_pay', 'booking_moved', 'booking_removed',
  'game_changed', 'game_cancelled', 'game_reminder', 'next_game_open',
  'receipt_approved', 'receipt_rejected', 'hold_expired', 'payment_overdue',
  'block_warning', 'unpaid_reminder', 'waitlist_offer', 'waitlist_rush',
  'waitlist_withdrawn', 'waitlist_removed', 'waitlist_not_filled'
));

alter table public.activity drop constraint activity_action_check;
alter table public.activity add constraint activity_action_check check (action in (
  'booking_placed', 'booking_moved', 'booking_swapped', 'booking_ended',
  'game_created', 'game_updated', 'game_cancelled', 'series_stopped', 'game_opened',
  'field_added', 'charge_added', 'charge_reversed', 'payment_recorded',
  'payment_reversed', 'role_changed', 'powers_changed', 'phone_moved', 'people_merged',
  'merge_undone', 'member_joined', 'undo', 'proof_sent', 'proof_withdrawn',
  'proof_approved', 'proof_rejected', 'payment_settings_changed', 'cash_recorded',
  'cash_handed_over', 'booking_expired', 'block_exempt_changed', 'statement_imported',
  'notice_retried', 'unpaid_reminded', 'notice_settings_changed', 'waitlist_joined',
  'waitlist_left', 'waitlist_moved', 'waitlist_removed', 'waitlist_settings_changed'
));

create or replace function app.record_activity(p_actor app.actor, p_club_id uuid, p_action text, p_request_id uuid, p_game_id uuid, p_booking_id uuid, p_member_id uuid, p_charge_id uuid, p_payment_id uuid, p_before jsonb, p_after jsonb, p_reason text, p_person_ids uuid[], p_undoes_activity_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    when 'unpaid_reminded' then
      v_area := 'payments';
      v_after_keys := array['count'];
    when 'notice_settings_changed' then
      v_area := 'owner';
      v_before_keys := array['game_reminder_hours', 'chase_every_days', 'quiet_start', 'quiet_end'];
      v_after_keys := array['game_reminder_hours', 'chase_every_days', 'quiet_start', 'quiet_end'];
    when 'waitlist_joined' then
      v_area := 'bookings';
      v_after_keys := array['entry_id'];
    when 'waitlist_left' then
      v_area := 'bookings';
      v_before_keys := array['entry_id'];
      v_after_keys := array['status'];
    when 'waitlist_moved' then
      v_area := 'bookings';
      v_before_keys := array['entry_id', 'rank'];
      v_after_keys := array['rank'];
    when 'waitlist_removed' then
      v_area := 'bookings';
      v_before_keys := array['entry_id', 'rank'];
      v_after_keys := array['status'];
    when 'waitlist_settings_changed' then
      v_area := 'owner';
      v_before_keys := array['offer_minutes', 'rush_hours'];
      v_after_keys := array['offer_minutes', 'rush_hours'];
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
$function$;

-- ---------------------------------------------------------------------------
-- 4. app.notify can write a notice that was already answered in the chat
-- ---------------------------------------------------------------------------
drop function app.notify(app.actor, uuid, text, uuid, uuid, uuid, uuid, uuid, jsonb, text, boolean, timestamptz);
create or replace function app.notify(p_actor app.actor, p_club_id uuid, p_kind text, p_person_id uuid, p_game_id uuid, p_booking_id uuid, p_proof_id uuid, p_activity_id uuid, p_values jsonb, p_dedupe_key text, p_urgent boolean, p_send_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_answered boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- Answered in the same chat already (spec 0010 AC-14): kept as sent, no job.
  if p_answered and v_status = 'waiting' then
    v_status := 'sent';
  end if;

  v_send_after := app.next_send_time(
    p_club_id, coalesce(p_send_at, now()), p_urgent or p_answered
  );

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
$function$;

drop function app.notify_booking_received(app.actor, uuid, uuid);
create or replace function app.notify_booking_received(p_actor app.actor, p_booking_id uuid, p_activity_id uuid, p_answered boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    false, null, p_answered
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 5. Small questions about spots and people
-- ---------------------------------------------------------------------------
create function app.spot_opened_at(p_spot public.spots)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_spot.freed_at, p_spot.created_at);
$$;

-- True when a spot is held by a live offer for someone other than p_person_id.
create function app.offered_to_other(p_spot_id uuid, p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.waitlist_offers o
      join public.waitlist_entries e on e.id = o.entry_id
     where o.spot_id = p_spot_id
       and o.status = 'live'
       and e.person_id is distinct from p_person_id
  );
$$;

-- The spot spec 0006 AC-3 would pick for someone with this position, among the
-- takeable ones: open, no booking, no live offer, not held for keepers.
-- p_after keeps only spots that opened after that moment.
create function app.takeable_spot(
  p_game public.games, p_position text, p_now timestamptz, p_after timestamptz default null
)
returns public.spots
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_spot public.spots;
begin
  select s.* into v_spot
    from public.spots s
   where s.game_id = p_game.id
     and s.status = 'open'
     and not app.spot_held(s.id)
     and not exists (
       select 1 from public.waitlist_offers o where o.spot_id = s.id and o.status = 'live'
     )
     and not app.keeper_held(p_game, s, p_position, p_now)
     and (p_after is null or app.spot_opened_at(s) > p_after)
   order by (s.role = coalesce(p_position, 'any')) desc, s.slot_no
   limit 1;
  return v_spot;
end;
$$;

-- Has a phone, or a responsible person with one (spec 0009 AC-15).
create function app.is_reachable(p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.people p
      left join public.people r
        on p.responsible_person_id is not null
       -- app.resolve_person refuses an empty id.
       and r.id = app.resolve_person(coalesce(p.responsible_person_id, p.id))
       and r.removed_at is null
     where p.id = p_person_id
       and p.merged_into_id is null
       and p.removed_at is null
       and (p.phone is not null or r.phone is not null)
  );
$$;

create function app.payer_in_club(p_club_id uuid, p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.club_members m
     where m.club_id = p_club_id and m.person_id = app.payer_for(p_person_id)
  );
$$;

-- May this person take this spot now, whoever holds it: an active member, not
-- blocked for unpaid money, a payer in the club when it has a price, and not
-- held for keepers from them (AC-4, AC-29).
create function app.may_take_spot(
  p_game public.games, p_spot public.spots, p_person_id uuid, p_now timestamptz
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
begin
  select * into v_member
    from public.club_members m
   where m.club_id = p_game.club_id and m.person_id = p_person_id;
  return v_member.id is not null
     and v_member.status = 'active'
     and not app.keeper_held(p_game, p_spot, v_member.favourite_position, p_now)
     and (
       coalesce(p_spot.price_sen, p_game.price_sen) = 0
       or app.payer_in_club(p_game.club_id, p_person_id)
     )
     and not app.is_pay_blocked(p_game.club_id, app.payer_for(p_person_id));
end;
$$;

-- The rush window (AC-10): a message that waits for the end of quiet hours
-- would already be inside it.
create function app.waitlist_rush(p_game public.games, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.next_send_time(p_game.club_id, p_now, false)
         >= p_game.starts_at - make_interval(hours => c.rush_hours)
    from public.clubs c
   where c.id = p_game.club_id;
$$;

-- When an offer made at p_from ends (AC-6): p_minutes of time outside quiet
-- hours, with no pause once the rush window starts, and never past kickoff.
create function app.offer_expiry(
  p_club_id uuid, p_from timestamptz, p_minutes integer,
  p_rush_start timestamptz, p_starts_at timestamptz
)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_zone  text;
  v_quiet time;
  v_t     timestamptz := p_from;
  v_left  interval := make_interval(mins => p_minutes);
  v_wake  timestamptz;
  v_local timestamp;
  v_stop  timestamp;
  v_end   timestamptz;
begin
  select c.time_zone, c.quiet_start into v_zone, v_quiet
    from public.clubs c where c.id = p_club_id;

  while v_t < p_rush_start and v_t < p_starts_at loop
    v_wake := app.next_send_time(p_club_id, v_t, false);
    if v_wake > v_t then
      -- Quiet now: the clock waits.
      v_t := least(v_wake, p_rush_start);
      continue;
    end if;
    -- Awake: run to the next quiet start, or to the rush window.
    v_local := v_t at time zone v_zone;
    v_stop := v_local::date + v_quiet;
    if v_stop <= v_local then
      v_stop := v_stop + interval '1 day';
    end if;
    v_end := least(v_stop at time zone v_zone, p_rush_start);
    if v_t + v_left <= v_end then
      return least(v_t + v_left, p_starts_at);
    end if;
    v_left := v_left - (v_end - v_t);
    v_t := v_end;
  end loop;

  return least(v_t + v_left, p_starts_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Ending offers and places
-- ---------------------------------------------------------------------------
-- True while the offer's message has not started sending. Locks the job row,
-- so the sender either took it already or skips it until we commit.
create function app.offer_unsent(p_offer_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice uuid;
begin
  select n.id into v_notice
    from public.waitlist_offers o
    join public.notices n
      on n.club_id = o.club_id and n.dedupe_key = 'waitlist_offer:' || o.id::text
   where o.id = p_offer_id and n.whatsapp_status = 'waiting';
  if v_notice is null then
    return false;
  end if;
  perform 1
    from public.jobs j
   where j.record_id = v_notice
     and j.kind = 'send_notice'
     and j.status = 'due'
     and j.tries = 0
     for update;
  return found;
end;
$$;

-- Takes a live offer back. When it may move, the person keeps it on another
-- free spot at the same price and hears nothing. Otherwise it ends, and they
-- are told unless the first message never went out (or p_tell is false).
create function app.withdraw_offer(
  p_offer_id uuid, p_tell boolean, p_may_move boolean,
  p_now timestamptz default clock_timestamp()
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer    public.waitlist_offers;
  v_entry    public.waitlist_entries;
  v_game     public.games;
  v_spot     public.spots;
  v_new      public.spots;
  v_position text;
begin
  select * into v_offer from public.waitlist_offers where id = p_offer_id for update;
  if v_offer.id is null or v_offer.status <> 'live' then
    return;
  end if;
  select * into v_entry from public.waitlist_entries where id = v_offer.entry_id;
  select * into v_game from public.games where id = v_offer.game_id;

  if p_may_move
     and v_entry.status = 'waiting'
     and v_game.status = 'open'
     and not app.waitlist_rush(v_game, p_now)
     and app.is_reachable(v_entry.person_id) then
    select * into v_spot from public.spots where id = v_offer.spot_id;
    select m.favourite_position into v_position
      from public.club_members m
     where m.club_id = v_game.club_id and m.person_id = v_entry.person_id;
    select s.* into v_new
      from public.spots s
     where s.game_id = v_game.id
       and s.id <> v_spot.id
       and s.status = 'open'
       and not app.spot_held(s.id)
       and not exists (
         select 1 from public.waitlist_offers o where o.spot_id = s.id and o.status = 'live'
       )
       and coalesce(s.price_sen, v_game.price_sen) = coalesce(v_spot.price_sen, v_game.price_sen)
       and (v_entry.last_lapsed_at is null or app.spot_opened_at(s) > v_entry.last_lapsed_at)
       and app.may_take_spot(v_game, s, v_entry.person_id, p_now)
     order by (s.role = coalesce(v_position, 'any')) desc, s.slot_no
     limit 1;
    if v_new.id is not null then
      update public.waitlist_offers set spot_id = v_new.id where id = v_offer.id;
      update public.notices
         set "values" = "values" || jsonb_build_object(
               'slot_no', v_new.slot_no, 'slot_role', v_new.role
             )
       where club_id = v_offer.club_id
         and dedupe_key = 'waitlist_offer:' || v_offer.id::text
         and whatsapp_status = 'waiting';
      return;
    end if;
  end if;

  update public.waitlist_offers
     set status = 'withdrawn', ended_at = p_now
   where id = v_offer.id;

  if app.offer_unsent(v_offer.id) then
    update public.notices
       set whatsapp_status = 'not_needed', status_at = now()
     where club_id = v_offer.club_id
       and dedupe_key = 'waitlist_offer:' || v_offer.id::text
       and whatsapp_status = 'waiting';
  elsif p_tell then
    perform app.notify(
      app.system_actor(), v_offer.club_id, 'waitlist_withdrawn', v_entry.person_id,
      v_game.id, null, null, null,
      app.notice_game_values(v_game),
      'waitlist_withdrawn:' || v_offer.id::text,
      app.kickoff_soon(v_game.starts_at)
    );
  end if;
end;
$$;

-- Ends a waiting place as left or passed, with its live offer as passed.
create function app.pass_waiting(p_entry_id uuid, p_status text, p_via text, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.waitlist_offers
     set status = 'passed', answered_via = p_via, ended_at = p_now
   where entry_id = p_entry_id and status = 'live';
  update public.waitlist_entries
     set status = p_status, ended_at = p_now
   where id = p_entry_id and status = 'waiting';
end;
$$;

-- The person got booked, any way at all (AC-16): their place ends as booked,
-- an offer on that spot as accepted and one on another spot as withdrawn.
-- Every caller of app.place_booking runs this. True when they were waiting.
create function app.end_waiting_as_booked(
  p_game_id uuid, p_person_id uuid, p_booking_id uuid, p_spot_id uuid, p_via text,
  p_now timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry public.waitlist_entries;
  v_offer public.waitlist_offers;
begin
  select * into v_entry
    from public.waitlist_entries
   where game_id = p_game_id and person_id = p_person_id and status = 'waiting'
     for update;
  if v_entry.id is null then
    return false;
  end if;

  select * into v_offer
    from public.waitlist_offers where entry_id = v_entry.id and status = 'live';
  if v_offer.spot_id = p_spot_id then
    update public.waitlist_offers
       set status = 'accepted', answered_via = p_via, ended_at = p_now
     where id = v_offer.id;
  elsif v_offer.id is not null then
    perform app.withdraw_offer(v_offer.id, false, false, p_now);
  end if;

  update public.waitlist_entries
     set status = 'booked', booking_id = p_booking_id, ended_at = p_now
   where id = v_entry.id;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. The fill function
-- ---------------------------------------------------------------------------
-- The caller holds the game lock. Safe to run at any time, and does nothing
-- when nothing is due.
create function app.fill_waitlist(p_game_id uuid, p_now timestamptz default clock_timestamp())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_game      public.games;
  v_club      public.clubs;
  v_offer     public.waitlist_offers;
  v_entry     public.waitlist_entries;
  v_spot      public.spots;
  v_member    public.club_members;
  v_message   text;
  v_undelivered boolean;
  v_offer_id  uuid;
  v_expires   timestamptz;
  v_changed   boolean := false;
begin
  -- 1. Anything to look at?
  select * into v_game from public.games where id = p_game_id;
  if v_game.id is null or v_game.status <> 'open' or v_game.starts_at <= p_now then
    return;
  end if;
  if not exists (
       select 1 from public.waitlist_entries where game_id = p_game_id and status = 'waiting'
     )
     and not exists (
       select 1 from public.waitlist_offers where game_id = p_game_id and status = 'live'
     ) then
    return;
  end if;
  select * into v_club from public.clubs where id = v_game.club_id;

  -- 2. End the offers that no longer stand.
  for v_offer in
    select * from public.waitlist_offers
     where game_id = p_game_id and status = 'live'
     order by created_at, id
  loop
    select * into v_entry from public.waitlist_entries where id = v_offer.entry_id;
    select * into v_spot from public.spots where id = v_offer.spot_id;
    select n.whatsapp_status into v_message
      from public.notices n
     where n.club_id = v_offer.club_id
       and n.dedupe_key = 'waitlist_offer:' || v_offer.id::text;

    if v_entry.status <> 'waiting' then
      -- A backstop: whatever ends a place ends its offer.
      perform app.pass_waiting(v_entry.id, 'passed', 'app', p_now);
      v_changed := true;
    elsif v_spot.status <> 'open' or app.spot_held(v_spot.id) then
      perform app.withdraw_offer(v_offer.id, true, true, p_now);
      v_changed := true;
    elsif v_message in ('failed', 'no_recipient') or v_offer.expires_at <= p_now then
      v_undelivered := coalesce(v_message in ('failed', 'no_recipient', 'waiting'), false);
      update public.waitlist_offers
         set status = case when v_undelivered then 'undelivered' else 'lapsed' end,
             ended_at = p_now
       where id = v_offer.id;
      update public.waitlist_entries e
         set last_lapsed_at = p_now,
             -- No answer goes to the back. No message keeps the place.
             "position" = case
               when v_undelivered then e."position"
               else (select max(x."position") + 1 from public.waitlist_entries x
                      where x.game_id = p_game_id)
             end
       where e.id = v_entry.id;
      update public.notices
         set whatsapp_status = 'not_needed', status_at = now()
       where club_id = v_offer.club_id
         and dedupe_key = 'waitlist_offer:' || v_offer.id::text
         and whatsapp_status = 'waiting';
      v_changed := true;
    elsif not app.may_take_spot(v_game, v_spot, v_entry.person_id, p_now) then
      perform app.withdraw_offer(v_offer.id, true, true, p_now);
      v_changed := true;
    end if;
  end loop;

  if not app.waitlist_rush(v_game, p_now) then
    -- 3. Offers: each free spot to the first person who can take it, spots
    -- held for keepers first, since fewer people can take those.
    for v_spot in
      select s.*
        from public.spots s
       where s.game_id = p_game_id
         and s.status = 'open'
         and not app.spot_held(s.id)
         and not exists (
           select 1 from public.waitlist_offers o where o.spot_id = s.id and o.status = 'live'
         )
       order by app.keeper_held(v_game, s, 'any', p_now) desc, s.slot_no
    loop
      select e.* into v_entry
        from public.waitlist_entries e
       where e.game_id = p_game_id
         and e.status = 'waiting'
         and (e.last_lapsed_at is null or e.last_lapsed_at < app.spot_opened_at(v_spot))
         and not exists (
           select 1 from public.waitlist_offers o where o.entry_id = e.id and o.status = 'live'
         )
         and app.is_reachable(e.person_id)
         and app.may_take_spot(v_game, v_spot, e.person_id, p_now)
       order by e."position", e.created_at, e.id
       limit 1;
      if v_entry.id is null then
        continue;
      end if;

      v_expires := app.offer_expiry(
        v_game.club_id, p_now, v_club.offer_minutes,
        v_game.starts_at - make_interval(hours => v_club.rush_hours), v_game.starts_at
      );
      insert into public.waitlist_offers (club_id, game_id, entry_id, spot_id, expires_at, created_at)
      values (v_game.club_id, p_game_id, v_entry.id, v_spot.id, v_expires, p_now)
      returning id into v_offer_id;
      perform app.notify(
        app.system_actor(), v_game.club_id, 'waitlist_offer', v_entry.person_id,
        p_game_id, null, null, null,
        app.notice_game_values(v_game) || jsonb_build_object(
          'price_sen', coalesce(v_spot.price_sen, v_game.price_sen),
          'slot_no', v_spot.slot_no,
          'slot_role', v_spot.role,
          'expires_at', v_expires,
          'entry_id', v_entry.id
        ),
        'waitlist_offer:' || v_offer_id::text,
        false, p_now
      );
      v_changed := true;
    end loop;
  end if;

  -- 4. Nothing open to them any more: the next spot tells them again.
  for v_entry in
    select * from public.waitlist_entries
     where game_id = p_game_id and status = 'waiting' and rush_told_at is not null
  loop
    select * into v_member
      from public.club_members
     where club_id = v_game.club_id and person_id = v_entry.person_id;
    if (app.takeable_spot(v_game, v_member.favourite_position, p_now)).id is null then
      update public.waitlist_entries set rush_told_at = null where id = v_entry.id;
    end if;
  end loop;

  -- 5. Rush (AC-10, AC-11): tell everyone who may take a spot, once.
  if app.waitlist_rush(v_game, p_now) then
    for v_entry in
      select e.*
        from public.waitlist_entries e
       where e.game_id = p_game_id
         and e.status = 'waiting'
         and e.rush_told_at is null
         and not exists (
           select 1 from public.waitlist_offers o where o.entry_id = e.id and o.status = 'live'
         )
       order by e."position", e.created_at, e.id
    loop
      select * into v_member
        from public.club_members
       where club_id = v_game.club_id and person_id = v_entry.person_id;
      -- Only a spot that opened after the offer they let lapse is news.
      if (app.takeable_spot(
            v_game, v_member.favourite_position, p_now, v_entry.last_lapsed_at
          )).id is null then
        continue;
      end if;
      v_spot := app.takeable_spot(v_game, v_member.favourite_position, p_now);
      if not app.is_reachable(v_entry.person_id)
         or not app.may_take_spot(v_game, v_spot, v_entry.person_id, p_now) then
        continue;
      end if;
      update public.waitlist_entries set rush_told_at = p_now where id = v_entry.id;
      perform app.notify(
        app.system_actor(), v_game.club_id, 'waitlist_rush', v_entry.person_id,
        p_game_id, null, null, null,
        app.notice_game_values(v_game) || jsonb_build_object(
          'price_sen', coalesce(v_spot.price_sen, v_game.price_sen),
          'entry_id', v_entry.id
        ),
        'waitlist_rush:' || v_entry.id::text || ':' || extract(epoch from p_now)::text,
        true, p_now
      );
      v_changed := true;
    end loop;
  end if;

  if v_changed then
    perform app.signal_game(p_game_id);
  end if;
end;
$$;

-- An offer or rush message is checked again right before it is sent.
create or replace function app.notice_still_needed(p_notice notices)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_booking public.bookings;
  v_game    public.games;
  v_entry   public.waitlist_entries;
  v_payer   uuid := app.resolve_person(coalesce(p_notice.about_person_id, p_notice.person_id));
begin
  if p_notice.kind in ('payment_overdue', 'block_warning') then
    if not exists (select 1 from app.overdue_charges(p_notice.club_id, v_payer))
       or exists (
         select 1 from app.overdue_charges(p_notice.club_id, v_payer) o where o.proof_waiting
       ) then
      return false;
    end if;
    if p_notice.kind = 'block_warning' then
      return not coalesce((
        select m.block_exempt from public.club_members m
         where m.club_id = p_notice.club_id and m.person_id = v_payer
      ), false);
    end if;
    return true;
  end if;

  if p_notice.kind = 'unpaid_reminder' then
    select * into v_game from public.games where id = p_notice.game_id;
    if v_game.id is null or v_game.status = 'cancelled' then
      return false;
    end if;
    return exists (
      select 1
        from public.charge_states cs
        join public.bookings b on b.id = cs.booking_id
       where b.game_id = v_game.id
         and cs.club_id = p_notice.club_id
         and cs.pot = 'social'
         and cs.kind = 'booking'
         and cs.open_sen > 0
         and cs.payer_person_id in (select app.family_of(v_payer))
         and not exists (
           select 1 from app.booking_pay_state(b.id) s where s.state = 'proof_sent'
         )
    );
  end if;

  if p_notice.kind = 'waitlist_offer' then
    return exists (
      select 1 from public.waitlist_offers o
       where o.id = app.try_uuid(split_part(p_notice.dedupe_key, ':', 2))
         and o.status = 'live'
    );
  end if;

  if p_notice.kind = 'waitlist_rush' then
    select * into v_entry
      from public.waitlist_entries e
     where e.id = app.try_uuid(p_notice."values" ->> 'entry_id');
    select * into v_game from public.games where id = p_notice.game_id;
    return coalesce(v_entry.status = 'waiting', false)
       and v_game.status = 'open'
       and v_game.starts_at > now()
       and (app.takeable_spot(
             v_game,
             (select m.favourite_position from public.club_members m
               where m.club_id = v_game.club_id and m.person_id = v_entry.person_id),
             now()
           )).id is not null;
  end if;

  if p_notice.kind not in ('game_reminder', 'game_changed') then
    return true;
  end if;

  select * into v_booking from public.bookings where id = p_notice.booking_id;
  select * into v_game from public.games where id = p_notice.game_id;
  if v_booking.id is null or v_booking.status <> 'active' or v_game.id is null then
    return false;
  end if;

  if p_notice.kind = 'game_changed' then
    return v_game.status <> 'cancelled';
  end if;

  return v_game.status = 'open'
     and v_game.starts_at > now()
     and (p_notice."values" ->> 'starts_at')::timestamptz = v_game.starts_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. Booking, moving and leaving
-- ---------------------------------------------------------------------------
create or replace function app.end_booking(p_actor app.actor, p_booking bookings, p_status text, p_reason text, p_now timestamp with time zone, OUT reversed_charge_id uuid, OUT amount_sen integer)
 RETURNS record
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.bookings b
     set status = p_status, ended_at = p_now, hold_until = null
   where b.id = p_booking.id;
  -- The spot opened now (spec 0010).
  update public.spots s set freed_at = p_now where s.id = p_booking.spot_id;

  select c.id, c.amount_sen into reversed_charge_id, amount_sen
    from public.charges c
   where c.booking_id = p_booking.id
     and c.kind = 'booking'
     and c.reverses_charge_id is null
     and not exists (select 1 from public.charges r where r.reverses_charge_id = c.id)
   order by c.created_at, c.id
   limit 1;

  if reversed_charge_id is not null then
    perform app.reverse_charge(p_actor, reversed_charge_id, p_reason);
  end if;
end;
$function$;

-- A move leaves one spot and fills another, so the number of free spots did
-- not change: the spot left behind counts as open since the target did, and
-- nobody is asked again. A target held for keepers is different, since
-- everyone may take the spot left behind. Call it before the target's own
-- freed_at changes.
create function app.pass_on_opening(
  p_game public.games, p_from_spot_id uuid, p_to public.spots, p_now timestamptz
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.spots
     set freed_at = case
       when app.keeper_held(p_game, p_to, 'any', p_now) then p_now
       else app.spot_opened_at(p_to)
     end
   where id = p_from_spot_id;
$$;

-- The booking itself, shared by the pitch and the WhatsApp answer. The caller
-- holds the game lock and has checked the person and the spot, and fills the
-- waitlist afterwards.
create function app.book_person(
  p_actor app.actor, p_game public.games, p_spot public.spots, p_person_id uuid,
  p_request_id uuid, p_via text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now      timestamptz := clock_timestamp();
  v_placed   record;
  v_waited   boolean;
  v_activity uuid;
  v_notice   uuid;
begin
  select * into v_placed from app.place_booking(p_actor, p_game, p_spot, p_person_id);
  -- Pay first: a booking still unpaid after the charge and any credit gets
  -- a hold that never runs past kickoff (spec 0008, AC-31).
  if p_game.payment_timing = 'first'
     and v_placed.charge_id is not null
     and (select s.state from app.booking_pay_state(v_placed.booking_id) s) = 'unpaid' then
    perform app.start_hold(
      v_placed.booking_id,
      least(v_now + make_interval(mins => p_game.hold_minutes), p_game.starts_at)
    );
  end if;
  v_waited := app.end_waiting_as_booked(
    p_game.id, p_person_id, v_placed.booking_id, p_spot.id, p_via, v_now
  );
  perform app.signal_game(p_game.id);

  v_activity := app.record_activity(
    p_actor, p_game.club_id, 'booking_placed', p_request_id, p_game.id, v_placed.booking_id,
    null, v_placed.charge_id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'slot_no', p_spot.slot_no,
      'charge_id', v_placed.charge_id,
      'amount_sen', v_placed.amount_sen,
      'from_waitlist', case when v_waited then true end
    )) || jsonb_build_object('walk_up_created', false),
    null, array[p_person_id]
  );

  -- Spec 0009 AC-1: after the activity row, in the same transaction.
  v_notice := app.notify_booking_received(
    p_actor, v_placed.booking_id, v_activity, p_via = 'whatsapp'
  );

  return jsonb_build_object(
    'booking_id', v_placed.booking_id, 'slot_no', p_spot.slot_no,
    'activity_id', v_activity, 'notice_id', v_notice
  );
end;
$$;

create or replace function app.book_spot(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_slot_no integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_member   public.club_members;
  v_position text;
  v_spot     public.spots;
  v_booked   jsonb;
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
    if app.offered_to_other(v_spot.id, p_actor.person_id) then
      raise exception using errcode = 'P0001', message = 'spot_offered';
    end if;
    if app.keeper_held(v_game, v_spot, v_position, v_now) then
      raise exception using errcode = 'P0001', message = 'keeper_spot_held';
    end if;
  else
    if not exists (
      select 1 from public.spots s
       where s.game_id = p_game_id
         and s.status = 'open'
         and not app.spot_held(s.id)
         and not app.offered_to_other(s.id, p_actor.person_id)
    ) then
      raise exception using errcode = 'P0001', message = 'game_full';
    end if;

    -- The spot offered to them comes first (spec 0010).
    select s.* into v_spot
      from public.waitlist_offers o
      join public.waitlist_entries e on e.id = o.entry_id
      join public.spots s on s.id = o.spot_id
     where o.game_id = p_game_id
       and o.status = 'live'
       and e.person_id = p_actor.person_id
       and s.status = 'open'
       and not app.spot_held(s.id)
       and not app.keeper_held(v_game, s, v_position, v_now);
    if v_spot.id is null then
      v_spot := app.takeable_spot(v_game, v_position, v_now);
    end if;
    if v_spot.id is null then
      raise exception using errcode = 'P0001', message = 'keeper_spot_held';
    end if;
  end if;

  v_booked := app.book_person(p_actor, v_game, v_spot, p_actor.person_id, p_request_id, 'app');
  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'book_spot', v_booked - 'notice_id'
  );
end;
$function$;

create or replace function app.leave_game(p_actor app.actor, p_request_id uuid, p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_booking  public.bookings;
  v_slot     integer;
  v_end      record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'leave_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  perform app.require_player_write(p_actor, v_game, v_now);

  select * into v_booking
    from public.bookings
   where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
     for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_booked';
  end if;

  select slot_no into v_slot from public.spots where id = v_booking.spot_id;
  select * into v_end
    from app.end_booking(p_actor, v_booking, 'cancelled', 'booking_left', v_now);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_ended', p_request_id, v_game.id, v_booking.id,
    null, v_end.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'cancelled',
      'reversed_charge_id', v_end.reversed_charge_id,
      'amount_sen', v_end.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'leave_game',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$function$;

create or replace function app.move_my_booking(p_actor app.actor, p_request_id uuid, p_game_id uuid, p_slot_no integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_member   public.club_members;
  v_booking  public.bookings;
  v_spot     public.spots;
  v_from     integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'move_my_booking');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  v_member := app.require_player_write(p_actor, v_game, v_now);

  select * into v_booking
    from public.bookings
   where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
     for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_booked';
  end if;

  v_spot := app.open_spot(p_game_id, p_slot_no);
  if v_spot.id = v_booking.spot_id then
    -- Already there: success with no write, no signal and no record.
    return app.save_request(
      p_request_id, p_actor, 'move_my_booking',
      jsonb_build_object(
        'booking_id', v_booking.id, 'slot_no', v_spot.slot_no, 'activity_id', null
      )
    );
  end if;
  if app.spot_held(v_spot.id) then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end if;
  if app.offered_to_other(v_spot.id, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'spot_offered';
  end if;
  if app.keeper_held(v_game, v_spot, v_member.favourite_position, v_now) then
    raise exception using errcode = 'P0001', message = 'keeper_spot_held';
  end if;

  select slot_no into v_from from public.spots where id = v_booking.spot_id;
  begin
    update public.bookings set spot_id = v_spot.id where id = v_booking.id;
  exception when unique_violation then
    raise exception using errcode = 'P0001', message = 'spot_taken';
  end;
  perform app.pass_on_opening(v_game, v_booking.spot_id, v_spot, v_now);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_moved', p_request_id, v_game.id, v_booking.id,
    null, null, null,
    jsonb_build_object('slot_no', v_from),
    jsonb_build_object('slot_no', v_spot.slot_no),
    null, array[v_booking.person_id]
  );

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'move_my_booking',
    jsonb_build_object(
      'booking_id', v_booking.id, 'slot_no', v_spot.slot_no, 'activity_id', v_activity
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 9. Joining and leaving the queue
-- ---------------------------------------------------------------------------
-- Puts a person last. The caller holds the game lock and has checked them.
create function app.add_waiting(
  p_actor app.actor, p_game public.games, p_person_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry uuid;
begin
  insert into public.waitlist_entries
    (club_id, game_id, person_id, added_by_person_id, "position", created_at)
  values (
    p_game.club_id, p_game.id, p_person_id, p_actor.person_id,
    (select coalesce(max(e."position"), 0) + 1
       from public.waitlist_entries e where e.game_id = p_game.id),
    clock_timestamp()
  )
  returning id into v_entry;
  return v_entry;
exception when unique_violation then
  raise exception using errcode = 'P0001', message = 'already_waiting';
end;
$$;

create function app.join_waitlist(p_actor app.actor, p_request_id uuid, p_game_id uuid)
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
  v_entry    uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'join_waitlist');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  v_member := app.require_player_write(p_actor, v_game, v_now);

  if exists (
    select 1 from public.bookings
     where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'already_booked';
  end if;
  if exists (
    select 1 from public.waitlist_entries
     where game_id = p_game_id and person_id = p_actor.person_id and status = 'waiting'
  ) then
    raise exception using errcode = 'P0001', message = 'already_waiting';
  end if;
  if app.is_pay_blocked(v_game.club_id, app.payer_for(p_actor.person_id)) then
    raise exception using errcode = 'P0001', message = 'payment_overdue';
  end if;
  if (app.takeable_spot(v_game, v_member.favourite_position, v_now)).id is not null then
    raise exception using errcode = 'P0001', message = 'spot_free';
  end if;
  if v_game.price_sen > 0 and not app.payer_in_club(v_game.club_id, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'payer_not_a_member';
  end if;

  v_entry := app.add_waiting(p_actor, v_game, p_actor.person_id);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'waitlist_joined', p_request_id, v_game.id, null, null, null, null,
    '{}'::jsonb, jsonb_build_object('entry_id', v_entry), null, array[p_actor.person_id]
  );

  return app.save_request(
    p_request_id, p_actor, 'join_waitlist',
    jsonb_build_object('entry_id', v_entry, 'activity_id', v_activity)
  );
end;
$$;

-- Leave, or "No thanks" to an offer (AC-2, AC-8).
create function app.leave_waitlist(p_actor app.actor, p_request_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_game     public.games;
  v_now      timestamptz;
  v_entry    public.waitlist_entries;
  v_status   text;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'leave_waitlist');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  select * into v_entry
    from public.waitlist_entries
   where game_id = p_game_id and person_id = p_actor.person_id and status = 'waiting'
     for update;
  if v_entry.id is null then
    raise exception using errcode = 'P0001', message = 'not_waiting';
  end if;
  if v_game.starts_at <= v_now then
    raise exception using errcode = 'P0001', message = 'game_started';
  end if;

  v_status := case
    when exists (
      select 1 from public.waitlist_offers where entry_id = v_entry.id and status = 'live'
    ) then 'passed'
    else 'left'
  end;
  perform app.pass_waiting(v_entry.id, v_status, 'app', v_now);
  perform app.signal_game(p_game_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'waitlist_left', p_request_id, v_game.id, null, null, null, null,
    jsonb_build_object('entry_id', v_entry.id), jsonb_build_object('status', v_status),
    null, array[v_entry.person_id]
  );
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'leave_waitlist', jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. What the game page reads
-- ---------------------------------------------------------------------------
-- The queue as this viewer may see it. Names go only to active members, and
-- who holds an offer to nobody but the holder. A null viewer is a visitor.
create function app.waitlist_view(p_viewer_person_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_game    public.games;
  v_member  public.club_members;
  v_active  boolean;
  v_free    boolean;
  v_can     boolean := false;
  v_reason  text;
  v_owed    bigint;
  v_entry   public.waitlist_entries;
  v_offer   jsonb;
  v_entries jsonb := '[]'::jsonb;
begin
  select * into v_game from public.games where id = p_game_id;
  if v_game.id is null then
    return null;
  end if;
  select * into v_member
    from public.club_members
   where club_id = v_game.club_id and person_id = p_viewer_person_id;
  v_active := coalesce(v_member.status = 'active', false);
  select * into v_entry
    from public.waitlist_entries
   where game_id = p_game_id and person_id = p_viewer_person_id and status = 'waiting';
  v_free := (app.takeable_spot(
    v_game, coalesce(v_member.favourite_position, 'any'), now()
  )).id is not null;

  if v_game.status = 'open' and v_game.starts_at > now()
     and v_entry.id is null
     and not exists (
       select 1 from public.bookings b
        where b.game_id = p_game_id and b.person_id = p_viewer_person_id and b.status = 'active'
     ) then
    v_reason := case
      when v_member.status = 'blocked' then 'member_blocked'
      when v_active and app.is_pay_blocked(v_game.club_id, app.payer_for(p_viewer_person_id))
        then 'payment_overdue'
      when v_free then 'spot_free'
      when v_active and v_game.price_sen > 0
           and not app.payer_in_club(v_game.club_id, p_viewer_person_id)
        then 'payer_not_a_member'
    end;
    v_can := v_reason is null;
    if v_reason = 'payment_overdue' then
      v_owed := (select b.owed_sen
                   from app.balance(v_game.club_id, app.payer_for(p_viewer_person_id)) b);
    end if;
  end if;

  select jsonb_build_object(
           'slot_no', s.slot_no,
           'price_sen', coalesce(s.price_sen, v_game.price_sen),
           'expires_at', o.expires_at,
           'seconds_left', greatest(0, ceil(extract(epoch from o.expires_at - now())))::integer
         )
    into v_offer
    from public.waitlist_offers o
    join public.spots s on s.id = o.spot_id
   where o.entry_id = v_entry.id and o.status = 'live';

  if v_active then
    select coalesce(jsonb_agg(jsonb_build_object(
             'rank', q.rank, 'name', q.name, 'is_you', q.person_id = p_viewer_person_id
           ) order by q.rank), '[]'::jsonb)
      into v_entries
      from app.waitlist_ranks(p_game_id) q;
  end if;

  return jsonb_build_object(
    'count', (select count(*) from public.waitlist_entries e
               where e.game_id = p_game_id and e.status = 'waiting'),
    'entries', v_entries,
    'my_rank', (select q.rank from app.waitlist_ranks(p_game_id) q
                 where q.entry_id = v_entry.id),
    'can_join', v_can,
    'cannot_join_reason', v_reason,
    'owed_sen', v_owed,
    'offer', v_offer,
    'offered_slots', (
      select coalesce(jsonb_agg(s.slot_no order by s.slot_no), '[]'::jsonb)
        from public.waitlist_offers o
        join public.spots s on s.id = o.spot_id
       where o.game_id = p_game_id and o.status = 'live'
    )
  );
end;
$$;

-- The waiting places in queue order, with the number people see.
create function app.waitlist_ranks(p_game_id uuid)
returns table (entry_id uuid, person_id uuid, name text, rank integer)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.person_id, m.display_name,
         (row_number() over (order by e."position", e.created_at, e.id))::integer
    from public.waitlist_entries e
    left join public.club_members m on m.club_id = e.club_id and m.person_id = e.person_id
   where e.game_id = p_game_id and e.status = 'waiting';
$$;

-- ---------------------------------------------------------------------------
-- 11. The doors
-- ---------------------------------------------------------------------------
create function api.join_waitlist(request_id uuid, game_id uuid)
returns jsonb
language sql
set search_path = ''
as $$
  select app.join_waitlist(app.current_actor(), request_id, game_id);
$$;

create function api.leave_waitlist(request_id uuid, game_id uuid)
returns jsonb
language sql
set search_path = ''
as $$
  select app.leave_waitlist(app.current_actor(), request_id, game_id);
$$;

create function api.system_waitlist_view(viewer_person_id uuid, game_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select app.waitlist_view(viewer_person_id, game_id);
$$;

grant execute on function app.join_waitlist(app.actor, uuid, uuid) to authenticated;
grant execute on function api.join_waitlist(uuid, uuid) to authenticated;
grant execute on function app.leave_waitlist(app.actor, uuid, uuid) to authenticated;
grant execute on function api.leave_waitlist(uuid, uuid) to authenticated;
grant execute on function app.waitlist_view(uuid, uuid) to service_role;
grant execute on function api.system_waitlist_view(uuid, uuid) to service_role;
