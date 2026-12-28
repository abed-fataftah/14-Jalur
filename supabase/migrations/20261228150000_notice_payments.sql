-- Spec 0009, build step 4: payment notices. An approved or rejected receipt
-- and a spot freed by the pay first timer each write their notices in their
-- own transaction. The hourly chase in the minute sweep tells payers with
-- overdue social money, with a warning on the last day before the block.
-- The owner (or a helper with payments) can remind a game's unpaid list once
-- a day, payment and chase notices are checked again just before sending,
-- and the owner sets the reminder, chase and quiet hour settings.
--
-- Functions changed here start from their latest definition:
--   app.approve_proof                         20261227160000_receipt_reading_statement.sql
--   app.reject_proof, app.expire_hold         20261227150000_pay_timing_limits.sql
--   app.record_activity                       20261228130000_notice_delivery.sql
--   app.notice_still_needed, app.notice_sweep 20261228140000_notice_booking_game.sql

-- ---------------------------------------------------------------------------
-- 1. Settings: how often the chase repeats (AC-10, AC-23)
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column chase_every_days integer not null default 2,
  add constraint clubs_chase_every_days_check check (chase_every_days between 1 and 7);

-- ---------------------------------------------------------------------------
-- 2. The activity record learns unpaid_reminded and notice_settings_changed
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
  'notice_retried', 'unpaid_reminded', 'notice_settings_changed'
));

-- From its latest definition (20261228130000_notice_delivery.sql), with two
-- new actions. Neither is undoable (app.activity_undoable lists the ones
-- that are). Unchanged otherwise.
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
    when 'unpaid_reminded' then
      v_area := 'payments';
      v_after_keys := array['count'];
    when 'notice_settings_changed' then
      v_area := 'owner';
      v_before_keys := array['game_reminder_hours', 'chase_every_days', 'quiet_start', 'quiet_end'];
      v_after_keys := array['game_reminder_hours', 'chase_every_days', 'quiet_start', 'quiet_end'];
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
-- 3. Receipt notices (AC-7, AC-8)
-- ---------------------------------------------------------------------------
-- What a payment covered, by game: each game's kickoff (null for money owed
-- with no game, "balance") and the amount set against it. Only one person's
-- part when a person is given, else all of it.
create function app.receipt_covered(p_allocated jsonb, p_person_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object('starts_at', c.starts_at, 'amount_sen', c.amount_sen)
           order by c.starts_at nulls last
         ), '[]'::jsonb)
    from (
      select (e ->> 'starts_at')::timestamptz as starts_at,
             sum((e ->> 'amount_sen')::bigint) as amount_sen
        from jsonb_array_elements(coalesce(p_allocated, '[]'::jsonb)) e
       where p_person_id is null
          or app.resolve_person((e ->> 'person_id')::uuid) = p_person_id
       group by 1
    ) c;
$$;

-- receipt_approved (AC-7): the sender gets the amount received and what it
-- covered. Each other person it covered gets their own part, naming who
-- paid. A covered person whose notice would only reach the sender anyway
-- (no phone, the sender is responsible for them) gets none: the sender's own
-- notice already says it. Not tied to a game, so a cancel never replaces it.
create function app.notify_receipt_approved(
  p_actor       app.actor,
  p_proof_id    uuid,
  p_payment_id  uuid,
  p_activity_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proof     public.payment_proofs;
  v_sender    uuid;
  v_name      text;
  v_allocated jsonb := app.payment_allocated(p_payment_id);
  v_amount    integer;
  v_credit    bigint;
  v_person    uuid;
begin
  select * into v_proof from public.payment_proofs where id = p_proof_id;
  v_sender := app.resolve_person(v_proof.person_id);
  v_name := app.activity_name(v_proof.club_id, v_sender);
  select p.amount_sen into v_amount from public.payments p where p.id = p_payment_id;
  select ps.unused_sen into v_credit from public.payment_states ps where ps.payment_id = p_payment_id;

  perform app.notify(
    p_actor, v_proof.club_id, 'receipt_approved', v_sender,
    null, null, v_proof.id, p_activity_id,
    jsonb_build_object(
      'amount_received_sen', v_amount,
      'credit_sen', coalesce(v_credit, 0),
      'covered', app.receipt_covered(v_allocated, null)
    ),
    'receipt_approved:' || v_proof.id::text || ':' || v_sender::text,
    false
  );

  for v_person in
    select distinct app.resolve_person((e ->> 'person_id')::uuid)
      from jsonb_array_elements(v_allocated) e
     order by 1
  loop
    continue when v_person = v_sender;
    continue when exists (
      select 1 from public.people p
       where p.id = v_person
         and p.phone is null
         and app.resolve_person(p.responsible_person_id) = v_sender
    );

    perform app.notify(
      p_actor, v_proof.club_id, 'receipt_approved', v_person,
      null, null, v_proof.id, p_activity_id,
      jsonb_build_object(
        'amount_received_sen', (
          select coalesce(sum((e ->> 'amount_sen')::bigint), 0)
            from jsonb_array_elements(v_allocated) e
           where app.resolve_person((e ->> 'person_id')::uuid) = v_person
        ),
        'credit_sen', 0,
        'covered', app.receipt_covered(v_allocated, v_person),
        'paid_by_name', v_name
      ),
      'receipt_approved:' || v_proof.id::text || ':' || v_person::text,
      false
    );
  end loop;
end;
$$;

-- approve_proof, from its latest definition
-- (20261227160000_receipt_reading_statement.sql), plus its notices.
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

  -- Spec 0009 AC-7: after the activity row.
  perform app.notify_receipt_approved(p_actor, v_proof.id, v_payment, v_activity);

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

-- reject_proof, from its latest definition
-- (20261227150000_pay_timing_limits.sql), plus its notice (AC-8): the sender
-- gets the reason and a link to send a new receipt, for the receipt's first
-- booking when it has one.
create or replace function app.reject_proof(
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
  perform app.lock_hold_bookings(p_proof_id);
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

  -- A rejection always starts the pay first timer again (AC-35).
  perform app.restart_proof_holds(v_proof.id, 'reject');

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

  -- Spec 0009 AC-8: after the activity row. Not tied to a game, so a
  -- cancel never replaces it.
  perform app.notify(
    p_actor, v_club, 'receipt_rejected', app.resolve_person(v_proof.person_id),
    null, v_first.id, v_proof.id, v_activity,
    jsonb_build_object('reason', p_reason, 'amount_claimed_sen', v_proof.claimed_amount_sen),
    'receipt_rejected:' || v_proof.id::text,
    false
  );

  perform app.signal_proof(v_proof.id);

  return app.save_request(
    p_request_id, p_actor, 'reject_proof',
    jsonb_build_object('proof_id', v_proof.id, 'activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. The pay first timer freed a spot (AC-9)
-- ---------------------------------------------------------------------------
-- expire_hold, from its latest definition
-- (20261227150000_pay_timing_limits.sql), plus its notice: hold_expired is
-- urgent, so it skips quiet hours, and a cancel never replaces it.
create or replace function app.expire_hold(p_actor app.actor, p_booking_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking  public.bookings;
  v_game     public.games;
  v_state    text;
  v_slot     integer;
  v_end      record;
  v_activity uuid;
begin
  select * into v_booking from public.bookings b where b.id = p_booking_id;
  if v_booking.id is null or v_booking.status <> 'active' or v_booking.hold_until is null then
    return;
  end if;

  v_game := app.lock_game(v_booking.game_id);
  select * into v_booking from public.bookings b where b.id = p_booking_id for update;
  if v_booking.status <> 'active' or v_booking.hold_until is null then
    return;
  end if;

  select s.state into v_state from app.booking_pay_state(p_booking_id) s;
  if v_state not in ('unpaid', 'rejected') or v_game.status <> 'open' then
    update public.bookings set hold_until = null where id = p_booking_id;
    perform app.signal_game(v_game.id);
    return;
  end if;
  if v_booking.hold_until > now() then
    return;
  end if;

  select s.slot_no into v_slot from public.spots s where s.id = v_booking.spot_id;
  select * into v_end
    from app.end_booking(p_actor, v_booking, 'expired', 'hold_expired', clock_timestamp());
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_expired', null, v_game.id, v_booking.id,
    null, v_end.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'expired',
      'reversed_charge_id', v_end.reversed_charge_id,
      'amount_sen', v_end.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  -- Spec 0009 AC-9: after the activity row.
  perform app.notify(
    p_actor, v_game.club_id, 'hold_expired', v_booking.person_id,
    v_game.id, v_booking.id, null, v_activity,
    app.notice_game_values(v_game),
    'hold_expired:' || v_booking.id::text,
    true
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Who is overdue (AC-10, AC-11)
-- ---------------------------------------------------------------------------
-- Every payer in the club with overdue social booking charges at p_now (spec
-- 0008 AC-37: today, in club time, is after the game's local date plus the
-- due days), one row each: the oldest overdue game's local date, the total,
-- each game's kickoff and amount, whether the block applies (a charge past
-- the block days with no sent receipt reaching it, and no exception: the
-- same rule as app.is_pay_blocked, read at p_now), the exception, and
-- whether a sent receipt reaches any of the overdue charges. Team charges
-- and charges with no game never count. p_now is for tests.
create function app.overdue_payers(p_club_id uuid, p_now timestamptz)
returns table (
  payer_person_id uuid,
  oldest_date     date,
  total_sen       bigint,
  games           jsonb,
  blocked         boolean,
  block_exempt    boolean,
  proof_waiting   boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with club as (
    select c.id, c.pay_due_days, c.pay_block_days, c.time_zone,
           (p_now at time zone c.time_zone)::date as today
      from public.clubs c
     where c.id = p_club_id
  ),
  overdue as (
    select app.resolve_person(cs.payer_person_id) as payer,
           g.id as game_id,
           g.starts_at,
           (g.starts_at at time zone club.time_zone)::date as game_date,
           cs.open_sen,
           exists (
             select 1 from app.booking_pay_state(cs.booking_id) s where s.state = 'proof_sent'
           ) as waiting
      from club
      join public.charge_states cs on cs.club_id = club.id
      join public.bookings b on b.id = cs.booking_id
      join public.games g on g.id = b.game_id
     where cs.pot = 'social'
       and cs.kind = 'booking'
       and cs.open_sen > 0
       and club.today > (g.starts_at at time zone club.time_zone)::date + club.pay_due_days
  ),
  per_game as (
    select o.payer, o.game_id, o.starts_at, o.game_date,
           sum(o.open_sen)::bigint as open_sen,
           bool_or(o.waiting) as waiting
      from overdue o
     group by o.payer, o.game_id, o.starts_at, o.game_date
  )
  select pg.payer,
         min(pg.game_date),
         sum(pg.open_sen)::bigint,
         jsonb_agg(
           jsonb_build_object('starts_at', pg.starts_at, 'amount_sen', pg.open_sen)
           order by pg.starts_at, pg.game_id
         ),
         not coalesce(m.block_exempt, false)
           and bool_or(club.today > pg.game_date + club.pay_block_days and not pg.waiting),
         coalesce(m.block_exempt, false),
         bool_or(pg.waiting)
    from per_game pg
    cross join club
    left join public.club_members m on m.club_id = club.id and m.person_id = pg.payer
   group by pg.payer, m.block_exempt;
$$;

-- ---------------------------------------------------------------------------
-- 6. Checked again just before sending (AC-13)
-- ---------------------------------------------------------------------------
-- From 20261228140000_notice_booking_game.sql, with the payment kinds. The
-- payer is the person the notice is about: the receiver, or for a routed
-- notice the person it names. payment_overdue and block_warning: they still
-- have overdue charges and no sent receipt reaches them (block_warning:
-- and no exception). unpaid_reminder: they still owe a social charge for
-- that game that no sent receipt reaches, and the game is not cancelled.
create or replace function app.notice_still_needed(p_notice public.notices)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_game    public.games;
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
$$;

-- ---------------------------------------------------------------------------
-- 7. The minute sweep makes the chase (AC-10, AC-11, AC-14)
-- ---------------------------------------------------------------------------
-- From 20261228140000_notice_booking_game.sql, with the chase between the
-- game reminders and the stuck notice check. The chase runs in the first
-- tick of each local hour, and only outside quiet hours. A payer with a sent
-- receipt waiting is skipped. With today t and the oldest overdue game's
-- local date g: on t = g + pay_block_days (and no exception) a block_warning,
-- which replaces any chase still waiting for that person that day;
-- otherwise, from the first chase day f = g + pay_due_days + 1, every
-- chase_every_days days a payment_overdue. The keys name the payer and the
-- day, so the hourly runs and two sweeps at once add nothing. p_now is for
-- tests.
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
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Remind unpaid (AC-12)
-- ---------------------------------------------------------------------------
-- The owner, or a helper with a live payments power, may use the button.
-- Whose money each reminder is about is checked per payer below.
create function app.may_remind_unpaid(p_actor app.actor, p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select m.status = 'active' and (
             m.role = 'owner'
             or (m.role = 'helper' and exists (
                   select 1 from public.helper_powers h
                    where h.member_id = m.id and h.power = 'payments' and h.revoked_at is null
                 ))
           )
      from public.club_members m
     where p_actor.kind = 'person'
       and m.club_id = p_club_id
       and m.person_id = p_actor.person_id
  ), false);
$$;

-- Each payer who still owes a social charge for the game that no sent
-- receipt reaches, with what they owe for it and their own booking there
-- (else their first one), for the pay link.
create function app.unpaid_payers(p_game_id uuid)
returns table (payer_person_id uuid, amount_sen bigint, booking_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with owed as (
    select app.resolve_person(cs.payer_person_id) as payer,
           cs.open_sen, b.id as booking_id, b.person_id, b.created_at
      from public.games g
      join public.bookings b on b.game_id = g.id
      join public.charge_states cs on cs.booking_id = b.id and cs.club_id = g.club_id
     where g.id = p_game_id
       and cs.pot = 'social'
       and cs.kind = 'booking'
       and cs.open_sen > 0
       and not exists (
         select 1 from app.booking_pay_state(b.id) s where s.state = 'proof_sent'
       )
  )
  select o.payer,
         sum(o.open_sen)::bigint,
         (array_agg(
            o.booking_id
            order by (app.resolve_person(o.person_id) = o.payer) desc, o.created_at, o.booking_id
          ))[1]
    from owed o
   group by o.payer;
$$;

-- Sends unpaid_reminder to everyone who still owes for the game, once per
-- game per local day. Left out: anyone who already has a chase notice (or a
-- block warning) for the day it will be sent, anyone removed, and the
-- actor's own money (nobody handles their own). With nobody left it refuses
-- with nothing_to_remind and saves nothing. Recorded as unpaid_reminded,
-- then one notice each under the payer's chase key.
create function app.remind_unpaid(p_actor app.actor, p_request_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_tz       text;
  v_game     public.games;
  v_date     date;
  v_send     timestamptz;
  v_list     record;
  v_people   uuid[];
  v_count    integer;
  v_activity uuid;
  v_values   jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'remind_unpaid');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null or not app.may_remind_unpaid(p_actor, v_club) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_game_id is null
     or not exists (select 1 from public.games g where g.id = p_game_id and g.club_id = v_club) then
    raise exception using errcode = 'P0001', message = 'game_not_found';
  end if;
  v_game := app.lock_game(p_game_id);

  select c.time_zone into v_tz from public.clubs c where c.id = v_club;
  if exists (
    select 1 from public.notices n
     where n.game_id = v_game.id
       and n.kind = 'unpaid_reminder'
       and (n.created_at at time zone v_tz)::date = (now() at time zone v_tz)::date
  ) then
    raise exception using errcode = 'P0001', message = 'already_reminded_today';
  end if;

  v_send := app.next_send_time(v_club, now(), false);
  v_date := (v_send at time zone v_tz)::date;

  select coalesce(array_agg(u.payer_person_id order by u.payer_person_id), '{}')
    into v_people
    from app.unpaid_payers(v_game.id) u
    join public.people p on p.id = u.payer_person_id
    left join public.club_members m on m.club_id = v_club and m.person_id = u.payer_person_id
   where v_game.status <> 'cancelled'
     and p.removed_at is null
     and (m.id is null or m.status not in ('removed', 'merged'))
     and app.has_power(p_actor, v_club, 'payments', u.payer_person_id)
     and not exists (
       select 1 from public.notices n
        where n.club_id = v_club
          and n.dedupe_key in (
            'chase:' || u.payer_person_id::text || ':' || v_date::text,
            'block_warning:' || u.payer_person_id::text || ':' || v_date::text
          )
     );
  v_count := cardinality(v_people);
  if v_count = 0 then
    raise exception using errcode = 'P0001', message = 'nothing_to_remind';
  end if;

  v_activity := app.record_activity(
    p_actor, v_club, 'unpaid_reminded', p_request_id, v_game.id, null, null, null, null,
    '{}'::jsonb,
    jsonb_build_object('count', v_count),
    null, v_people
  );

  v_values := app.notice_game_values(v_game);
  for v_list in
    select u.* from app.unpaid_payers(v_game.id) u
     where u.payer_person_id = any (v_people)
     order by u.payer_person_id
  loop
    perform app.notify(
      p_actor, v_club, 'unpaid_reminder', v_list.payer_person_id,
      v_game.id, v_list.booking_id, null, v_activity,
      v_values || jsonb_build_object('amount_sen', v_list.amount_sen),
      'chase:' || v_list.payer_person_id::text || ':' || v_date::text,
      false
    );
  end loop;

  return app.save_request(
    p_request_id, p_actor, 'remind_unpaid',
    jsonb_build_object('count', v_count, 'activity_id', v_activity, 'send_after', v_send)
  );
end;
$$;

-- The Remind unpaid button's state for one game (AC-12): how many were
-- reminded today and when, when their WhatsApp copies go (held by quiet
-- hours when it is later than now), and whether the button can be used.
-- Null for anyone who may not use it, or a game not in the club.
create function app.unpaid_reminder_state(p_viewer_person_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app.actor := row('person', p_viewer_person_id)::app.actor;
  v_club  uuid := app.actor_club(v_actor);
  v_game  public.games;
  v_tz    text;
  v_count integer;
  v_at    timestamptz;
  v_send  timestamptz;
begin
  select * into v_game from public.games g where g.id = p_game_id and g.club_id = v_club;
  if v_game.id is null or not app.may_remind_unpaid(v_actor, v_club) then
    return null;
  end if;
  select c.time_zone into v_tz from public.clubs c where c.id = v_club;

  select count(*)::integer, min(n.created_at), max(n.send_after)
    into v_count, v_at, v_send
    from public.notices n
   where n.game_id = v_game.id
     and n.kind = 'unpaid_reminder'
     and (n.created_at at time zone v_tz)::date = (now() at time zone v_tz)::date;

  return jsonb_build_object(
    'reminded_today', v_count,
    'at', v_at,
    'send_after', v_send,
    'can_remind', v_count = 0 and v_game.status <> 'cancelled'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Notice settings (AC-23), owner only
-- ---------------------------------------------------------------------------
-- The reminder hours (1 to 72), the chase repeat (1 to 7 days) and the
-- quiet hours (start and end must differ). Notices already held keep their
-- send time. Recorded as notice_settings_changed with before and after.
create function app.save_notice_settings(
  p_actor               app.actor,
  p_request_id          uuid,
  p_game_reminder_hours integer,
  p_chase_every_days    integer,
  p_quiet_start         time,
  p_quiet_end           time
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_club     uuid;
  v_old      public.clubs;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'save_notice_settings');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  if p_game_reminder_hours is null or p_game_reminder_hours not between 1 and 72
     or p_chase_every_days is null or p_chase_every_days not between 1 and 7
     or p_quiet_start is null or p_quiet_end is null
     or p_quiet_start = p_quiet_end then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_old from public.clubs where id = v_club for no key update;

  update public.clubs
     set game_reminder_hours = p_game_reminder_hours,
         chase_every_days = p_chase_every_days,
         quiet_start = p_quiet_start,
         quiet_end = p_quiet_end
   where id = v_club;

  v_activity := app.record_activity(
    p_actor, v_club, 'notice_settings_changed', p_request_id, null, null, null, null, null,
    jsonb_build_object(
      'game_reminder_hours', v_old.game_reminder_hours,
      'chase_every_days', v_old.chase_every_days,
      'quiet_start', to_char(v_old.quiet_start, 'HH24:MI'),
      'quiet_end', to_char(v_old.quiet_end, 'HH24:MI')
    ),
    jsonb_build_object(
      'game_reminder_hours', p_game_reminder_hours,
      'chase_every_days', p_chase_every_days,
      'quiet_start', to_char(p_quiet_start, 'HH24:MI'),
      'quiet_end', to_char(p_quiet_end, 'HH24:MI')
    ),
    null, '{}'::uuid[]
  );

  return app.save_request(
    p_request_id, p_actor, 'save_notice_settings',
    jsonb_build_object('activity_id', v_activity)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Wrappers
-- ---------------------------------------------------------------------------
create function api.remind_unpaid(request_id uuid, game_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.remind_unpaid(app.current_actor(), request_id, game_id);
$$;

create function api.save_notice_settings(
  request_id          uuid,
  game_reminder_hours integer,
  chase_every_days    integer,
  quiet_start         time,
  quiet_end           time
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.save_notice_settings(
    app.current_actor(), request_id, game_reminder_hours, chase_every_days, quiet_start, quiet_end
  );
$$;

create function api.system_unpaid_reminder_state(viewer_person_id uuid, game_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.unpaid_reminder_state(viewer_person_id, game_id);
$$;

-- ---------------------------------------------------------------------------
-- 11. Grants
-- ---------------------------------------------------------------------------
revoke execute on function app.receipt_covered(jsonb, uuid) from public, anon, authenticated;
revoke execute on function app.notify_receipt_approved(app.actor, uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function app.overdue_payers(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function app.may_remind_unpaid(app.actor, uuid) from public, anon, authenticated;
revoke execute on function app.unpaid_payers(uuid) from public, anon, authenticated;
revoke execute on function app.unpaid_reminder_state(uuid, uuid) from public, anon, authenticated;

grant execute on function app.remind_unpaid(app.actor, uuid, uuid) to authenticated;
grant execute on function api.remind_unpaid(uuid, uuid) to authenticated;
grant execute on function app.save_notice_settings(app.actor, uuid, integer, integer, time, time) to authenticated;
grant execute on function api.save_notice_settings(uuid, integer, integer, time, time) to authenticated;

grant execute on function app.unpaid_reminder_state(uuid, uuid) to service_role;
grant execute on function api.system_unpaid_reminder_state(uuid, uuid) to service_role;
