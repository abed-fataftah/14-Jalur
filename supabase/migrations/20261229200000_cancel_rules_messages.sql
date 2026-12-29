-- Cancel rules, no shows and credits (spec 0011), build step 7, part one:
-- the messages. Six new notice kinds (a refilled late drop, a no show mark,
-- a stopped game, a refund, a move to the waitlist, and the owner's in app
-- notice of a late drop), new versions of five messages that add the free
-- leaving time or the money involved, the waitlist offer's leaving
-- sentence, and an earlier game reminder for a short cutoff (AC-29).
--
-- Functions changed here start from their latest definition:
--   app.notify                               20261229100000_waitlist.sql
--   app.notify_booking_removed,
--   app.prepare_notice                       20261228140000_notice_booking_game.sql
--   app.drop_booking                         20261229150000_cancel_rules_leaving.sql
--   app.settle_late_drops                    20261229160000_cancel_rules_late_rules.sql
--   app.mark_no_show                         20261229180000_cancel_rules_after_kickoff.sql
--   app.stop_game                            20261229180000_cancel_rules_after_kickoff.sql
--   app.record_refund,
--   app.notify_game_changed                  20261229170000_cancel_rules_cancel_refund_edit.sql
--   app.notice_still_needed                  20261229190000_cancel_rules_hand_over.sql
--   app.notice_sweep                         20261228160000_notice_close.sql

-- ---------------------------------------------------------------------------
-- 1. The lists that grow
-- ---------------------------------------------------------------------------
alter table public.notices drop constraint notices_kind_check;
alter table public.notices add constraint notices_kind_check check (kind in (
  'booking_received', 'booking_moved', 'booking_removed', 'game_changed',
  'game_cancelled', 'game_reminder', 'next_game_open', 'receipt_approved',
  'receipt_rejected', 'hold_expired', 'payment_overdue', 'block_warning',
  'unpaid_reminder', 'waitlist_offer', 'waitlist_rush', 'waitlist_withdrawn',
  'waitlist_removed', 'waitlist_not_filled', 'handover_offered', 'handover_answered',
  'late_drop_refilled', 'no_show_marked', 'game_stopped', 'refund_sent',
  'moved_to_waitlist', 'late_drop'
));

-- late_drop is shown in the app only, so it has no template.
alter table public.notice_templates drop constraint notice_templates_kind_check;
alter table public.notice_templates add constraint notice_templates_kind_check check (kind in (
  'booking_received', 'booking_received_pay', 'booking_moved', 'booking_removed',
  'game_changed', 'game_cancelled', 'game_reminder', 'next_game_open',
  'receipt_approved', 'receipt_rejected', 'hold_expired', 'payment_overdue',
  'block_warning', 'unpaid_reminder', 'waitlist_offer', 'waitlist_rush',
  'waitlist_withdrawn', 'waitlist_removed', 'waitlist_not_filled',
  'handover_offered', 'handover_answered', 'late_drop_refilled', 'no_show_marked',
  'game_stopped', 'refund_sent', 'moved_to_waitlist',
  'booking_received_until', 'booking_received_pay_until', 'game_reminder_free',
  'game_changed_until', 'game_cancelled_credit', 'booking_removed_owes'
));

-- ---------------------------------------------------------------------------
-- 1b. Ending offers to a newly booked friend (spec 0011, AC-27), from
-- 20261229190000_cancel_rules_hand_over.sql. It looks only when the game has
-- an offer waiting, and resolves only the offer's side: a booking made in the
-- same statement as its person must not need that person to be readable.
-- ---------------------------------------------------------------------------
create or replace function app.bookings_end_handovers_to()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.spot_handovers h
     where h.game_id = new.game_id and h.status = 'waiting'
  ) then
    return null;
  end if;
  perform app.end_handovers(array(
    select h.id from public.spot_handovers h
     where h.game_id = new.game_id
       and h.status = 'waiting'
       and (h.to_person_id = new.person_id
            or app.resolve_person(h.to_person_id) = new.person_id)
  ), clock_timestamp());
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The club's owner, for the in app notice (AC-30)
-- ---------------------------------------------------------------------------
create function app.club_owner(p_club_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.person_id
    from public.club_members m
   where m.club_id = p_club_id and m.role = 'owner' and m.status = 'active'
   order by m.created_at
   limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 3. The game reminder's time (AC-29)
-- ---------------------------------------------------------------------------
-- The usual time is kickoff minus the club's reminder hours. For a cutoff
-- of 1 to 48 hours, when 3 hours before the cutoff is earlier, the reminder
-- goes then, so a player can still leave free. If that moment falls in
-- quiet hours it goes 1 hour before those quiet hours begin.
create function app.reminder_due_at(p_game public.games)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club   public.clubs;
  v_normal timestamptz;
  v_early  timestamptz;
  v_local  timestamp;
  v_time   time;
  v_quiet  boolean;
  v_begins timestamp;
begin
  select * into v_club from public.clubs c where c.id = p_game.club_id;
  v_normal := p_game.starts_at - make_interval(hours => v_club.game_reminder_hours);
  if p_game.cancel_hours not between 1 and 48 then
    return v_normal;
  end if;
  v_early := p_game.starts_at - make_interval(hours => p_game.cancel_hours) - interval '3 hours';
  if v_early >= v_normal then
    return v_normal;
  end if;

  -- Quiet runs from quiet_start up to just before quiet_end and may cross
  -- midnight, as in app.next_send_time.
  v_local := v_early at time zone v_club.time_zone;
  v_time := v_local::time;
  v_quiet := case
    when v_club.quiet_start < v_club.quiet_end
      then v_time >= v_club.quiet_start and v_time < v_club.quiet_end
    else v_time >= v_club.quiet_start or v_time < v_club.quiet_end
  end;
  if not v_quiet then
    return v_early;
  end if;
  v_begins := v_local::date + v_club.quiet_start;
  if v_begins > v_local then
    v_begins := v_begins - interval '1 day';
  end if;
  return (v_begins - interval '1 hour') at time zone v_club.time_zone;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. A stop price, worked out for every booking (AC-16, AC-17, AC-28)
-- ---------------------------------------------------------------------------
-- The one place a stop price changes charges, for a stop, a stop saved
-- again, and the undo of a stop. A null price takes the stop away: everyone
-- owes what they owed before it. Each booking still in the game (active,
-- or a late drop nobody refilled) that has not been let off owes the lower
-- of the price and what it owed before the first stop. A booking a stop
-- brought to 0 has no live charge, and comes back from what it owed before
-- the stop too. The caller holds the game lock and has locked the bookings.
-- Returns {changes: [{booking_id, person_id, amount_sen}], released}.
create function app.apply_stop_price(
  p_actor     app.actor,
  p_game      public.games,
  p_price_sen integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_changes  jsonb;
  v_released jsonb;
begin
  if p_price_sen is not null then
    -- What each one owed before the first stop is kept, so a later price is
    -- worked out from it.
    update public.bookings b
       set owed_before_stop_sen = c.amount_sen
      from public.charges c
     where b.game_id = p_game.id
       and b.owed_before_stop_sen is null
       and b.let_off_sen is null
       and c.id = app.live_charge_id(b.id);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'booking_id', x.id, 'person_id', x.person_id, 'amount_sen', x.amount
         ) order by x.id), '[]'::jsonb)
    into v_changes
    from (
      select b.id, b.person_id,
             case when p_price_sen is null then b.owed_before_stop_sen
                  else least(p_price_sen, b.owed_before_stop_sen) end as amount,
             coalesce(c.amount_sen, 0) as live
        from public.bookings b
        left join public.charges c on c.id = app.live_charge_id(b.id)
       where b.game_id = p_game.id
         and b.let_off_sen is null
         and b.owed_before_stop_sen is not null
         and (b.status = 'active'
              or (b.late_drop_at is not null and b.refilled_by_booking_id is null))
    ) x
   where x.amount <> x.live;

  v_released := app.set_booking_charges(p_actor, v_changes, 'game_stopped');

  if p_price_sen is null then
    update public.bookings b
       set owed_before_stop_sen = null
     where b.game_id = p_game.id and b.owed_before_stop_sen is not null;
  end if;

  return jsonb_build_object('changes', v_changes, 'released', v_released);
end;
$$;

-- game_stopped to each person whose charge a stop changed (AC-16): their
-- new amount, and what came back to them as sender.
create function app.notify_game_stopped(
  p_actor       app.actor,
  p_game        public.games,
  p_activity_id uuid,
  p_result      jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_change record;
  v_values jsonb := app.notice_game_values(p_game);
begin
  for v_change in
    select (x.e ->> 'booking_id')::uuid as booking_id,
           (x.e ->> 'person_id')::uuid as person_id,
           (x.e ->> 'amount_sen')::integer as amount_sen
      from jsonb_array_elements(coalesce(p_result -> 'changes', '[]'::jsonb)) x (e)
  loop
    perform app.notify(
      p_actor, p_game.club_id, 'game_stopped', v_change.person_id, p_game.id,
      v_change.booking_id, null, p_activity_id,
      v_values || jsonb_build_object(
        'price_sen', v_change.amount_sen,
        'stop_price_sen', p_game.stopped_price_sen,
        'credit_sen', app.released_for(
          p_result -> 'released', app.resolve_person(v_change.person_id)
        )
      ),
      'game_stopped:' || p_activity_id::text || ':' || v_change.person_id::text,
      false
    );
  end loop;
end;
$$;

-- Who may stop a game (AC-16): the owner, or a helper with games and
-- payments. A helper also needs payments over each person it changes.
create function app.require_stop_power(p_actor app.actor, p_club_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_power(p_actor, p_club_id, 'games', null);
  if not app.is_active_owner(p_actor, p_club_id) and not exists (
    select 1
      from public.club_members m
      join public.helper_powers h on h.member_id = m.id
     where m.club_id = p_club_id
       and m.person_id = p_actor.person_id
       and m.status = 'active'
       and h.power = 'payments'
       and h.revoked_at is null
  ) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
end;
$$;

-- During the 7 days the owner, or a helper with games and payments over
-- everyone whose charge changes, sets one price from 0 to the game price.
-- Each charge becomes the lower of that price and what was owed before the
-- first stop. Someone let off stays let off. Raises games.version. Each
-- person whose charge changed gets game_stopped.
create or replace function app.stop_game(
  p_actor            app.actor,
  p_request_id       uuid,
  p_game_id          uuid,
  p_expected_version integer,
  p_price_sen        integer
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
  v_stop     jsonb;
  v_people   uuid[];
  v_person   uuid;
  v_count    integer;
  v_before   integer;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'stop_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  v_now := clock_timestamp();
  perform app.require_stop_power(p_actor, v_game.club_id);
  if p_expected_version is null or p_expected_version <> v_game.version then
    raise exception using errcode = 'P0001', message = 'game_changed';
  end if;
  perform app.require_mark_window(v_game, v_now);
  if p_price_sen is null or p_price_sen < 0 or p_price_sen > v_game.price_sen then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  -- Every booking of the game, locked in id order before the money.
  perform 1 from public.bookings b
   where b.game_id = p_game_id
   order by b.id
     for update;

  -- The helper's power over each person whose charge would change, checked
  -- inside the same transaction as the change.
  v_stop := app.apply_stop_price(p_actor, v_game, p_price_sen);
  select coalesce(array_agg(distinct (x.e ->> 'person_id')::uuid), '{}'::uuid[]),
         count(*)
    into v_people, v_count
    from jsonb_array_elements(v_stop -> 'changes') x (e);
  if not app.is_active_owner(p_actor, v_game.club_id) then
    foreach v_person in array v_people loop
      perform app.require_power(p_actor, v_game.club_id, 'payments', v_person);
    end loop;
  end if;

  v_before := v_game.stopped_price_sen;
  update public.games
     set stopped_at = coalesce(stopped_at, v_now),
         stopped_price_sen = p_price_sen,
         version = version + 1
   where id = p_game_id
  returning * into v_game;

  perform app.signal_game(p_game_id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'game_stopped', p_request_id, v_game.id, null, null, null, null,
    jsonb_strip_nulls(jsonb_build_object('stopped_price_sen', v_before)),
    jsonb_build_object('stopped_price_sen', p_price_sen, 'changed_count', v_count),
    null, v_people
  );
  perform app.notify_game_stopped(p_actor, v_game, v_activity, v_stop);

  return app.save_request(
    p_request_id, p_actor, 'stop_game',
    jsonb_build_object(
      'changed_count', v_count, 'version', v_game.version, 'activity_id', v_activity
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. moved_to_waitlist (AC-20, AC-21)
-- ---------------------------------------------------------------------------
-- Each person a cut of spots moved to the waitlist, with their place and
-- the game's new details. Urgent when kickoff is within 12 hours.
create function app.notify_moved_to_waitlist(
  p_actor       app.actor,
  p_game        public.games,
  p_activity_id uuid,
  p_moved       uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry record;
begin
  for v_entry in
    select q.entry_id, q.person_id, q.rank
      from app.waitlist_ranks(p_game.id) q
     where q.person_id = any (coalesce(p_moved, '{}'::uuid[]))
     order by q.rank
  loop
    perform app.notify(
      p_actor, p_game.club_id, 'moved_to_waitlist', v_entry.person_id, p_game.id, null,
      null, p_activity_id,
      app.notice_game_values(p_game)
        || jsonb_build_object('rank', v_entry.rank, 'entry_id', v_entry.entry_id),
      'moved_to_waitlist:' || p_activity_id::text || ':' || v_entry.person_id::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. app.notify can keep a notice in the app only (AC-30)
-- ---------------------------------------------------------------------------
drop function app.notify(app.actor, uuid, text, uuid, uuid, uuid, uuid, uuid, jsonb, text, boolean, timestamptz, boolean);
create function app.notify(p_actor app.actor, p_club_id uuid, p_kind text, p_person_id uuid, p_game_id uuid, p_booking_id uuid, p_proof_id uuid, p_activity_id uuid, p_values jsonb, p_dedupe_key text, p_urgent boolean, p_send_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_answered boolean DEFAULT false, p_in_app_only boolean DEFAULT false)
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

  -- Shown in the app only (spec 0011 AC-30): kept, never sent.
  if coalesce(p_in_app_only, false) and v_status = 'waiting' then
    v_status := 'opted_out';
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

-- ---------------------------------------------------------------------------
-- 7. The notices of each event
-- ---------------------------------------------------------------------------
create or replace function app.notify_booking_removed(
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
begin
  select * into v_booking from public.bookings where id = p_booking_id;
  select * into v_game from public.games where id = v_booking.game_id;

  return app.notify(
    p_actor, v_game.club_id, 'booking_removed', v_booking.person_id,
    v_game.id, v_booking.id, null, p_activity_id,
    app.notice_game_values(v_game)
      -- A late removal (spec 0011 AC-8) says what is owed.
      || case when v_booking.late_drop_at is not null then jsonb_build_object(
           'owes_sen', coalesce((
             select c.amount_sen from public.charges c
              where c.id = app.live_charge_id(v_booking.id)
           ), 0)
         ) else '{}'::jsonb end,
    'booking_removed:' || v_booking.id::text,
    app.kickoff_soon(v_game.starts_at)
  );
end;
$$;

create or replace function app.drop_booking(
  p_actor   app.actor,
  p_game    public.games,
  p_booking public.bookings,
  p_status  text,
  p_reason  text,
  p_late    boolean,
  p_now     timestamptz,
  out reversed_charge_id uuid,
  out amount_sen integer,
  out owes_sen integer,
  out late_rule text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_end     record;
  v_club    public.clubs;
  v_live    public.charges;
  v_part    integer;
begin
  if not p_late then
    select * into v_end from app.end_booking(p_actor, p_booking, p_status, p_reason, p_now);
    reversed_charge_id := v_end.reversed_charge_id;
    amount_sen := v_end.amount_sen;
    return;
  end if;

  select * into v_club from public.clubs c where c.id = p_game.club_id;
  perform app.end_booking(p_actor, p_booking, p_status, p_reason, p_now, true);
  late_rule := v_club.late_rule;
  update public.bookings b
     set late_drop_at = p_now, late_rule = v_club.late_rule
   where b.id = p_booking.id;

  select * into v_live from public.charges c where c.id = app.live_charge_id(p_booking.id);
  owes_sen := coalesce(v_live.amount_sen, 0);
  if v_live.id is not null and v_club.late_rule = 'part' then
    v_part := app.late_part_sen(v_live.amount_sen, v_club.late_part_percent);
    if v_part <> v_live.amount_sen then
      perform app.set_booking_charge(p_actor, p_booking.id, v_part, 'late_drop');
    end if;
    owes_sen := v_part;
  end if;

  -- Spec 0011 AC-30: the owner hears of it in the app, never on WhatsApp.
  if app.club_owner(p_game.club_id) is distinct from app.resolve_person(p_booking.person_id) then
    perform app.notify(
      p_actor, p_game.club_id, 'late_drop', app.club_owner(p_game.club_id), p_game.id,
      p_booking.id, null, null,
      app.notice_game_values(p_game) || jsonb_build_object(
        'person_name', app.activity_name(p_game.club_id, p_booking.person_id),
        'rule', late_rule,
        'owes_sen', owes_sen
      ),
      'late_drop:' || p_booking.id::text,
      false, null, false, true
    );
  end if;
end;
$$;

create or replace function app.settle_late_drops(p_game public.games, p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count    integer;
  v_drop     public.bookings;
  v_by       public.bookings;
  v_charge   public.charges;
  v_activity uuid;
begin
  v_count := app.settle_come_back(p_game, null, p_now);

  for v_drop in
    select d.*
      from public.bookings d
     where d.game_id = p_game.id
       and d.late_drop_at is not null
       and d.late_rule = 'free_if_refilled'
       and d.refilled_by_booking_id is null
       and app.live_charge_id(d.id) is not null
     order by d.late_drop_at, d.id
       for update
  loop
    select nb.* into v_by
      from public.bookings nb
     where nb.game_id = p_game.id
       and nb.status = 'active'
       and nb.counts_as_refill
       and nb.created_at > v_drop.late_drop_at
       and nb.free_until <= p_now
       and not app.has_running_hold(nb.id)
       and app.resolve_person(nb.person_id) <> app.resolve_person(v_drop.person_id)
       and not exists (
         select 1 from public.bookings used where used.refilled_by_booking_id = nb.id
       )
       -- Its person was not booked in the game when the drop happened.
       and not exists (
         select 1 from public.bookings ob
          where ob.game_id = p_game.id
            and app.resolve_person(ob.person_id) = app.resolve_person(nb.person_id)
            and ob.created_at <= v_drop.late_drop_at
            and (ob.ended_at is null or ob.ended_at > v_drop.late_drop_at)
       )
     order by nb.created_at, nb.id
     limit 1
       for update;
    exit when v_by.id is null;

    select * into v_charge from public.charges c where c.id = app.live_charge_id(v_drop.id);
    update public.bookings set refilled_by_booking_id = v_by.id where id = v_drop.id;
    perform app.reverse_charge(app.system_actor(), v_charge.id, 'late_drop_refilled');
    v_activity := app.record_activity(
      app.system_actor(), p_game.club_id, 'late_drop_refilled', null, p_game.id, v_drop.id,
      null, v_charge.id, null,
      '{}'::jsonb,
      jsonb_build_object('by_booking_id', v_by.id, 'amount_sen', v_charge.amount_sen),
      null, array[v_drop.person_id]
    );
    perform app.notify(
      app.system_actor(), p_game.club_id, 'late_drop_refilled', v_drop.person_id, p_game.id,
      v_drop.id, null, v_activity,
      app.notice_game_values(p_game) || jsonb_build_object('amount_sen', v_charge.amount_sen),
      'late_drop_refilled:' || v_drop.id::text,
      false
    );
    v_count := v_count + 1;
    v_by := null;
  end loop;

  if v_count > 0 then
    perform app.signal_game(p_game.id);
    perform app.signal_payments(p_game.club_id);
  end if;
  return v_count;
end;
$$;

create or replace function app.mark_no_show(
  p_actor      app.actor,
  p_request_id uuid,
  p_booking_id uuid,
  p_still_owes boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_seen     public.bookings;
  v_booking  public.bookings;
  v_game     public.games;
  v_now      timestamptz;
  v_live     public.charges;
  v_let_off  integer;
  v_owes     integer := 0;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'mark_no_show');
  if v_result is not null then
    return v_result;
  end if;
  if p_still_owes is null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  v_seen := app.find_admin_booking(p_booking_id);
  v_game := app.lock_game(v_seen.game_id);
  v_now := clock_timestamp();
  select * into v_booking from public.bookings where id = p_booking_id for update;

  perform app.require_power(p_actor, v_game.club_id, 'bookings', v_booking.person_id);
  if app.resolve_person(v_booking.person_id) = p_actor.person_id then
    raise exception using errcode = 'P0001', message = 'own_mark_not_allowed';
  end if;
  perform app.require_mark_window(v_game, v_now);
  if v_booking.status <> 'active' or v_booking.game_id <> v_game.id then
    raise exception using errcode = 'P0001', message = 'booking_not_found';
  end if;
  if v_booking.no_show_at is not null then
    return app.save_request(
      p_request_id, p_actor, 'mark_no_show',
      jsonb_build_object('booking_id', v_booking.id, 'activity_id', null)
    );
  end if;

  select * into v_live from public.charges c where c.id = app.live_charge_id(v_booking.id);
  if not p_still_owes and v_live.id is not null then
    perform app.require_power(p_actor, v_game.club_id, 'payments', v_booking.person_id);
    -- What they would owe without the let off, before any stop price.
    v_let_off := coalesce(v_booking.owed_before_stop_sen, v_live.amount_sen);
    update public.bookings
       set let_off_sen = v_let_off, owed_before_stop_sen = null
     where id = v_booking.id;
    perform app.set_booking_charge(p_actor, v_booking.id, 0, 'no_show_let_off');
  else
    v_owes := coalesce(v_live.amount_sen, 0);
  end if;

  update public.bookings
     set no_show_at = v_now, no_show_by_person_id = p_actor.person_id
   where id = v_booking.id;
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'no_show_marked', p_request_id, v_game.id, v_booking.id,
    null, v_live.id, null,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object('owes_sen', v_owes, 'let_off_sen', v_let_off)),
    null, array[v_booking.person_id]
  );
  perform app.notify(
    p_actor, v_game.club_id, 'no_show_marked', v_booking.person_id, v_game.id,
    v_booking.id, null, v_activity,
    app.notice_game_values(v_game) || jsonb_build_object('owes_sen', v_owes),
    'no_show_marked:' || v_activity::text,
    false
  );

  return app.save_request(
    p_request_id, p_actor, 'mark_no_show',
    jsonb_build_object('booking_id', v_booking.id, 'activity_id', v_activity)
  );
end;
$$;

create or replace function app.record_refund(
  p_actor             app.actor,
  p_request_id        uuid,
  p_payer_person_id   uuid,
  p_method            text,
  p_amount_sen        integer,
  p_paid_by_person_id uuid,
  p_note              text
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
  v_payer    uuid;
  v_paid_by  uuid;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_payment  uuid;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'record_refund');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if p_payer_person_id is null
     or not exists (select 1 from public.people where id = p_payer_person_id)
     or p_method is null or p_method not in ('transfer', 'cash')
     or (p_method = 'transfer' and p_paid_by_person_id is not null)
     or char_length(coalesce(v_note, '')) > 200 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_payer := app.resolve_person(p_payer_person_id);

  if p_method = 'transfer' then
    perform app.require_power(p_actor, v_club, 'payments', v_payer);
  else
    if not app.is_cash_holder(v_club, p_actor.person_id) then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
    perform app.require_power(p_actor, v_club, 'cash', v_payer);
  end if;

  if p_amount_sen is null or p_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  if p_method = 'cash' then
    v_paid_by := app.resolve_person(coalesce(p_paid_by_person_id, p_actor.person_id));
    if v_paid_by <> p_actor.person_id then
      v_member := app.actor_member(p_actor, v_club);
      if v_member.role <> 'owner' or not app.is_cash_holder(v_club, v_paid_by) then
        raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
      end if;
    end if;
    if v_paid_by = v_payer then
      raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
    end if;
  end if;

  perform app.lock_club_money(v_club);

  if p_amount_sen > app.refundable_sen(v_club, v_payer) then
    raise exception using errcode = 'P0001', message = 'not_enough_credit';
  end if;
  -- A helper hands back only cash they hold. The owner's held amount may go
  -- below zero.
  if p_method = 'cash'
     and not exists (
       select 1 from public.club_members m
        where m.club_id = v_club and m.person_id = v_paid_by and m.role = 'owner'
     )
     and p_amount_sen > app.cash_held(v_club, v_paid_by) then
    raise exception using errcode = 'P0001', message = 'more_than_held';
  end if;

  v_payment := app.record_payment(
    p_actor, v_club, v_payer, 'out', p_method, p_amount_sen,
    v_paid_by, now(), v_note, null, null
  );

  v_activity := app.record_activity(
    p_actor, v_club, 'payment_recorded', p_request_id, null, null, null, null, v_payment,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'direction', 'out',
      'method', p_method,
      'amount_sen', p_amount_sen,
      'charge_ids', '[]'::jsonb,
      'payer_person_id', v_payer,
      'paid_by_person_id', v_paid_by
    )),
    v_note,
    array[v_payer, v_paid_by]
  );

  perform app.signal_payment(v_payment);
  perform app.notify(
    p_actor, v_club, 'refund_sent', v_payer, null, null, null, v_activity,
    jsonb_build_object('amount_sen', p_amount_sen, 'method', p_method, 'payment_id', v_payment),
    'refund_sent:' || v_payment::text,
    false
  );

  return app.save_request(
    p_request_id, p_actor, 'record_refund',
    jsonb_build_object(
      'payment_id', v_payment,
      'credit_sen', (select b.credit_sen from app.balance(v_club, v_payer) b),
      'refundable_sen', app.refundable_sen(v_club, v_payer),
      'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.notify_game_changed(
  p_actor       app.actor,
  p_old         games,
  p_new         games,
  p_activity_id uuid,
  p_repriced    boolean default false,
  p_moved       uuid[] default '{}'::uuid[],
  p_free_before jsonb default '{}'::jsonb
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old_vals jsonb;
  v_new_vals jsonb;
  v_who      record;
  v_row      public.notices;
  v_orig     jsonb;
  v_before   jsonb;
  v_after    jsonb;
  v_urgent   boolean;
  v_send     timestamptz;
  v_vals     jsonb;
  v_was      jsonb;
  v_free     timestamptz;
begin
  -- The people this save moved to the waitlist hear only that, with the
  -- new details (AC-21).
  if cardinality(coalesce(p_moved, '{}'::uuid[])) > 0 then
    perform app.notify_moved_to_waitlist(p_actor, p_new, p_activity_id, p_moved);
  end if;

  if (p_old.starts_at, p_old.field_id, p_old.price_sen)
     is not distinct from (p_new.starts_at, p_new.field_id, p_new.price_sen) then
    return;
  end if;

  v_old_vals := app.notice_game_values(p_old) || jsonb_build_object('price_sen', p_old.price_sen);
  v_new_vals := app.notice_game_values(p_new) || jsonb_build_object('price_sen', p_new.price_sen);

  -- Everyone booked, then everyone waiting (spec 0010 AC-22).
  for v_who in
    select b.person_id, b.id as booking_id, 0 as part, b.created_at, b.id,
           s.price_sen as spot_price_sen, b.free_until
      from public.bookings b
      join public.spots s on s.id = b.spot_id
     where b.game_id = p_new.id and b.status = 'active'
    union all
    select e.person_id, null::uuid, 1, e.created_at, e.id, null::integer, null::timestamptz
      from public.waitlist_entries e
     where e.game_id = p_new.id and e.status = 'waiting'
       and not (e.person_id = any (coalesce(p_moved, '{}'::uuid[])))
     order by part, created_at, id
  loop
    -- The notice still gathering for this booking or waiting place, if any. Locked, so a
    -- send at the same moment runs before or after this, never between.
    select * into v_row
      from public.notices n
     where n.game_id = p_new.id
       and n.booking_id is not distinct from v_who.booking_id
       and (
         v_who.booking_id is not null
         or coalesce(n.about_person_id, n.person_id) = v_who.person_id
       )
       and n.kind = 'game_changed'
       and n.whatsapp_status = 'waiting'
       and n.send_after > now()
     order by n.created_at desc
     limit 1
       for update;

    -- The values before the first edit: what the gathering row kept, and
    -- for anything it did not change, the game as it was before this edit.
    v_orig := v_old_vals || coalesce(v_row."values" -> 'before', '{}'::jsonb);
    v_vals := v_new_vals;

    -- A booked player hears of a price change only when it reached them,
    -- unless an earlier edit still gathering already did.
    if v_who.booking_id is not null
       and not (coalesce(p_repriced, false) and v_who.spot_price_sen is null)
       and not coalesce(v_row."values" -> 'before' ? 'price_sen', false) then
      v_vals := v_vals - 'price_sen';
    end if;

    -- The new free until time, when this save moved it.
    v_free := null;
    v_was := coalesce(p_free_before, '{}'::jsonb) -> (v_who.booking_id::text);
    if v_who.booking_id is not null and v_was is not null
       and (v_was #>> '{}')::timestamptz is distinct from v_who.free_until then
      v_free := v_who.free_until;
    end if;

    select jsonb_object_agg(k, v_orig -> k), jsonb_object_agg(k, v_vals -> k)
      into v_before, v_after
      from jsonb_object_keys(v_vals) as k
     where case
             -- Times compare as times, whatever zone wrote the text.
             when k = 'starts_at'
               then (v_orig ->> k)::timestamptz is distinct from (v_vals ->> k)::timestamptz
             else v_orig -> k is distinct from v_vals -> k
           end;

    v_urgent := app.kickoff_soon(least((v_orig ->> 'starts_at')::timestamptz, p_new.starts_at));

    if v_row.id is not null then
      if v_before is null then
        -- Edited back to how it was: nothing to tell.
        update public.notices
           set whatsapp_status = 'not_needed', status_at = now()
         where id = v_row.id;
      else
        v_send := case when v_urgent then now() else v_row.send_after end;
        update public.notices
           set "values" = (v_row."values" - 'before' - 'after' - 'starts_at')
                          || jsonb_build_object(
                               'starts_at', p_new.starts_at, 'before', v_before, 'after', v_after
                             )
                          || case when v_free is not null
                                  then jsonb_build_object('free_until', v_free)
                                  else '{}'::jsonb end,
               urgent = v_urgent,
               send_after = v_send
         where id = v_row.id;
        update public.jobs
           set due_at = v_send
         where record_id = v_row.id
           and kind = 'send_notice'
           and status = 'due';
      end if;
      perform app.signal_person(v_row.person_id);
    elsif v_before is not null then
      perform app.notify(
        p_actor, p_new.club_id, 'game_changed', v_who.person_id,
        p_new.id, v_who.booking_id, null, p_activity_id,
        jsonb_build_object('starts_at', p_new.starts_at, 'before', v_before, 'after', v_after)
          || case when v_free is not null
                  then jsonb_build_object('free_until', v_free)
                  else '{}'::jsonb end,
        'game_changed:' || p_new.id::text || ':' || v_who.person_id::text
          || ':' || p_activity_id::text,
        v_urgent,
        case when v_urgent then now() else now() + interval '10 minutes' end
      );
    end if;
  end loop;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. Sending: still needed, and which version of a message
-- ---------------------------------------------------------------------------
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
  -- Spec 0011: a mark still set, the stop price still the current one, a
  -- refund not reversed, a moved player still waiting.
  if p_notice.kind = 'no_show_marked' then
    return exists (
      select 1 from public.bookings b
       where b.id = p_notice.booking_id and b.no_show_at is not null
    );
  end if;
  if p_notice.kind = 'game_stopped' then
    return exists (
      select 1 from public.games g
       where g.id = p_notice.game_id
         and g.stopped_price_sen is not distinct from (p_notice."values" ->> 'stop_price_sen')::integer
    );
  end if;
  if p_notice.kind = 'refund_sent' then
    return not exists (
      select 1 from public.payments r
       where r.reverses_payment_id = app.try_uuid(p_notice."values" ->> 'payment_id')
    );
  end if;
  if p_notice.kind = 'moved_to_waitlist' then
    return exists (
      select 1 from public.waitlist_entries e
       where e.id = app.try_uuid(p_notice."values" ->> 'entry_id') and e.status = 'waiting'
    );
  end if;

  -- Spec 0011: an offer is worth telling only while it still waits.
  if p_notice.kind = 'handover_offered' then
    return exists (
      select 1 from public.spot_handovers h
       where h.id = app.try_uuid(p_notice."values" ->> 'handover_id')
         and h.status = 'waiting'
    );
  end if;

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
  if p_notice.kind = 'game_changed' and p_notice.booking_id is null then
    -- Sent to someone who was waiting: still waiting, or booked since.
    return coalesce(v_game.status <> 'cancelled', false)
       and (
         exists (
           select 1 from public.waitlist_entries e
            where e.game_id = v_game.id and e.person_id = v_payer and e.status = 'waiting'
         )
         or exists (
           select 1 from public.bookings b
            where b.game_id = v_game.id and b.person_id = v_payer and b.status = 'active'
         )
       );
  end if;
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

create or replace function app.prepare_notice(p_actor app.actor, p_notice_id uuid)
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
  v_values   jsonb;
  v_base     text;
  v_until    boolean := false;
  v_booking  public.bookings;
  v_charged  integer;
  v_game     public.games;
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

  -- The reason, read again (AC-13): gone means not needed, not sent.
  if not app.notice_still_needed(v_notice) then
    update public.notices
       set whatsapp_status = 'not_needed', status_at = now()
     where id = v_notice.id;
    perform app.signal_person(v_notice.person_id);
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

  v_base := case
    when v_notice.kind = 'booking_received'
         and coalesce((v_notice."values" ->> 'payable')::boolean, false)
      then 'booking_received_pay'
    else v_notice.kind
  end;

  -- Spec 0011: what the versions need, read at send time. "Leave free until"
  -- is used only while that time is still ahead and the booking has a price.
  v_values := v_notice."values";
  if v_notice.kind in ('booking_received', 'game_reminder', 'game_changed')
     and v_notice.booking_id is not null then
    select * into v_booking from public.bookings b where b.id = v_notice.booking_id;
    v_charged := coalesce((
      select c.amount_sen from public.charges c where c.id = app.live_charge_id(v_booking.id)
    ), 0);
    if v_booking.status = 'active' and v_booking.free_until > now() and v_charged > 0
       and (v_notice.kind <> 'game_changed' or v_values ? 'free_until') then
      v_values := v_values || jsonb_build_object('free_until', v_booking.free_until);
      v_until := true;
    end if;
  end if;
  if v_notice.kind = 'waitlist_offer' then
    select * into v_game from public.games g where g.id = v_notice.game_id;
    v_values := v_values || jsonb_build_object(
      'cutoff', v_game.starts_at - make_interval(hours => v_game.cancel_hours)
    );
  end if;

  v_template := case
    when v_notice.kind = 'booking_received' and v_until then v_base || '_until'
    when v_notice.kind = 'game_reminder' and v_until then 'game_reminder_free'
    when v_notice.kind = 'game_changed' and v_until then 'game_changed_until'
    when v_notice.kind = 'game_cancelled'
         and coalesce((v_values ->> 'credit_sen')::integer, 0) > 0 then 'game_cancelled_credit'
    when v_notice.kind = 'booking_removed'
         and coalesce((v_values ->> 'owes_sen')::integer, 0) > 0 then 'booking_removed_owes'
    else v_base
  end;

  -- The receiver's language first. In it, the version when approved, else
  -- the plain message: until a version is approved, the old template goes.
  select t.content_sid, t.locale, t.kind into v_sid, v_locale, v_template
    from public.notice_templates t
   where t.kind in (v_template, v_base)
     and t.locale in (v_person.locale, 'en')
   order by (t.locale = v_person.locale) desc, (t.kind = v_template) desc
   limit 1;
  v_template := coalesce(v_template, v_base);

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
    'values', v_values,
    'content_sid', v_sid,
    'club_time_zone', v_club.time_zone,
    'currency', v_club.currency,
    'game_id', v_notice.game_id,
    'booking_id', v_notice.booking_id,
    'proof_id', v_notice.proof_id
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. The reminder goes at its own time (AC-29)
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
       -- The longest reminder window (spec 0011 AC-29: a 48 hour cutoff
       -- less 3 hours, or 72 reminder hours), so the games index does the work.
       and g.starts_at <= p_now + interval '96 hours'
       and app.reminder_due_at(g) <= p_now
       and b.created_at < app.reminder_due_at(g)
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
-- 10. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
revoke execute on function app.notify(app.actor, uuid, text, uuid, uuid, uuid, uuid, uuid, jsonb, text, boolean, timestamptz, boolean, boolean) from public, anon, authenticated;
revoke execute on function app.club_owner(uuid) from public, anon, authenticated;
revoke execute on function app.reminder_due_at(public.games) from public, anon, authenticated;
revoke execute on function app.apply_stop_price(app.actor, public.games, integer) from public, anon, authenticated;
revoke execute on function app.notify_game_stopped(app.actor, public.games, uuid, jsonb) from public, anon, authenticated;
revoke execute on function app.require_stop_power(app.actor, uuid) from public, anon, authenticated;
revoke execute on function app.notify_moved_to_waitlist(app.actor, public.games, uuid, uuid[]) from public, anon, authenticated;
