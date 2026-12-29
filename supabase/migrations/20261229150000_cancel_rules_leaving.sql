-- Cancel rules, no shows and credits (spec 0011), build step 1: the thread.
-- Every booking carries the exact time until which its player can leave
-- free. A leave after that time is a late drop: the booking ends, but its
-- charge stays (or shrinks under the "part" rule), and the debt can be paid
-- like any other. Money stays add only: a changed charge is a reversal plus
-- a new charge that keeps the money already paid on it.
--
-- Functions changed here start from their latest definition:
--   app.end_booking, app.leave_game          20261229100000_waitlist.sql
--   app.place_booking                        20261226120000_activity_record.sql
--   app.expire_hold                          20261229110000_waitlist_every_spot.sql
--   app.send_proof, app.pay_screen,
--   app.game_pay_board                       20261227150000_pay_timing_limits.sql
--   app.record_cash                          20261227140000_cash_handovers.sql
--   app.my_booking_pay_state                 20261227130000_payment_proofs_screens.sql

-- ---------------------------------------------------------------------------
-- 1. Columns (data model sketch)
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column cancel_hours      integer not null default 24,
  add column late_rule         text    not null default 'free_if_refilled',
  add column late_part_percent integer not null default 50,
  add column hand_over_on      boolean not null default false,
  add constraint clubs_cancel_hours_check check (cancel_hours between 0 and 168),
  add constraint clubs_late_rule_check
    check (late_rule in ('full', 'part', 'free_if_refilled')),
  add constraint clubs_late_part_percent_check check (late_part_percent between 1 and 99);

alter table public.games
  add column cancel_hours integer not null default 24,
  add constraint games_cancel_hours_check check (cancel_hours between 0 and 168);

alter table public.game_series
  add column cancel_hours integer not null default 24,
  add constraint game_series_cancel_hours_check check (cancel_hours between 0 and 168);

alter table public.bookings
  add column free_until             timestamptz,
  add column late_drop_at           timestamptz,
  add column late_rule              text,
  add column refilled_by_booking_id uuid references public.bookings (id) on delete restrict,
  add column counts_as_refill       boolean not null default true,
  add constraint bookings_late_drop_at_check
    check (late_drop_at is null or status in ('cancelled', 'expired')),
  add constraint bookings_late_rule_check check (
    (late_rule is null) = (late_drop_at is null)
    and (late_rule is null or late_rule in ('full', 'part', 'free_if_refilled'))
  ),
  add constraint bookings_refilled_check
    check (refilled_by_booking_id is null or late_drop_at is not null),
  add constraint bookings_refilled_by_key unique (refilled_by_booking_id);

-- AC-31: going live keeps old promises. Every booking made before this
-- feature may leave free until its game's kickoff.
update public.bookings b
   set free_until = g.starts_at
  from public.games g
 where g.id = b.game_id;
-- '-infinity' means "not given": the bookings_fill_free_until trigger
-- replaces it, so it is never stored.
alter table public.bookings
  alter column free_until set not null,
  alter column free_until set default '-infinity';

create index bookings_unrefilled_drop_idx
  on public.bookings (game_id, late_drop_at)
  where late_drop_at is not null and refilled_by_booking_id is null;
create index bookings_record_idx
  on public.bookings (person_id)
  where late_drop_at is not null;

-- ---------------------------------------------------------------------------
-- 2. Small questions about a booking's money and time
-- ---------------------------------------------------------------------------

-- The live charge of a booking: a booking charge that is not a reversal and
-- has not been reversed. A booking has at most one.
create function app.live_charge_id(p_booking_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id
    from public.charges c
   where c.booking_id = p_booking_id
     and c.kind = 'booking'
     and c.reverses_charge_id is null
     and not exists (select 1 from public.charges r where r.reverses_charge_id = c.id)
   order by c.created_at, c.id
   limit 1;
$$;

-- A booking money can still be sent for: active, or ended with something
-- still open on its live charge, as after a late drop (AC-9).
create function app.booking_payable(p_booking_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.bookings b where b.id = p_booking_id and b.status = 'active'
  ) or exists (
    select 1 from public.charge_states cs
     where cs.charge_id = app.live_charge_id(p_booking_id)
       and cs.open_sen > 0
  );
$$;

-- The moment free leaving ends for someone who books now (AC-2): the later
-- of the cutoff and 30 minutes from now, never past kickoff. The 30 minutes
-- are not given to someone who already left this game late (a booking that
-- ended as cancelled or expired after the cutoff), so nobody can leave and
-- rebook for a new free half hour.
create function app.free_until_for(p_game_id uuid, p_person_id uuid, p_now timestamptz)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_game   public.games;
  v_cutoff timestamptz;
  v_person uuid;
begin
  select * into v_game from public.games g where g.id = p_game_id;
  if v_game.id is null then
    raise exception using errcode = 'P0001', message = 'game_not_found';
  end if;
  v_cutoff := v_game.starts_at - make_interval(hours => v_game.cancel_hours);
  if v_cutoff >= p_now then
    return v_cutoff;
  end if;
  v_person := app.resolve_person(p_person_id);
  if exists (
    select 1 from public.bookings b
     where b.game_id = p_game_id
       and b.status in ('cancelled', 'expired')
       and b.ended_at > v_cutoff
       and app.resolve_person(b.person_id) = v_person
  ) then
    return v_cutoff;
  end if;
  return least(v_game.starts_at, p_now + interval '30 minutes');
end;
$$;

-- Fills free_until on a booking that did not name one (AC-2): empty, or
-- the column's '-infinity' default. place_booking names it for a hand over
-- or an undo; every other insert gets the rule.
create function app.fill_free_until()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.free_until is null or new.free_until = '-infinity'::timestamptz then
    new.free_until := app.free_until_for(new.game_id, new.person_id, clock_timestamp());
  end if;
  return new;
end;
$$;

create trigger bookings_fill_free_until
  before insert on public.bookings
  for each row execute function app.fill_free_until();

-- No receipt has reached the booking since it was made, whatever became of
-- the receipt. A hold like that may run out at no cost (AC-3).
create function app.hold_is_free(p_booking public.bookings)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with payer as (
    select app.resolve_person(coalesce(
      (select c.payer_person_id from public.charges c where c.id = app.live_charge_id(p_booking.id)),
      app.payer_for(p_booking.person_id)
    )) as id
  )
  select not exists (
    select 1
      from public.payment_proofs pp
      cross join payer
     where pp.club_id = p_booking.club_id
       and pp.created_at > p_booking.created_at
       and exists (
         select 1 from public.payment_proof_targets t
          where t.proof_id = pp.id
            and (
              (t.kind = 'booking' and t.booking_id = p_booking.id)
              or (t.kind = 'person' and t.person_id in (select app.family_of(payer.id)))
              or (t.kind = 'balance' and pp.person_id in (select app.family_of(payer.id)))
            )
       )
  );
$$;

-- A free hold (AC-3): a running hold whose time is not up yet, on a booking
-- no receipt has reached since it was made. Leaving during it is free at
-- any time before kickoff.
create function app.has_free_hold(p_booking public.bookings, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_booking.status = 'active'
     and p_booking.hold_until is not null
     and p_booking.hold_until > p_now
     and (select s.state from app.booking_pay_state(p_booking.id) s) in ('unpaid', 'rejected')
     and app.hold_is_free(p_booking);
$$;

-- A leave or a removal at this moment is a late drop (AC-3, AC-4).
create function app.leave_is_late(p_booking public.bookings, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_now >= p_booking.free_until and not app.has_free_hold(p_booking, p_now);
$$;

-- What a late drop under the "part" rule owes (AC-5): the percent of what
-- was charged, to the nearest 10 sen, at least 10 sen, never more than the
-- old charge.
create function app.late_part_sen(p_amount_sen integer, p_percent integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select least(
    p_amount_sen,
    greatest(10, (round(p_amount_sen * p_percent / 100.0 / 10.0) * 10)::integer)
  );
$$;

-- What the player would owe if they dropped now, under the club's rule.
create function app.late_owes_sen(p_booking_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
             when cl.late_rule = 'part' then app.late_part_sen(c.amount_sen, cl.late_part_percent)
             else c.amount_sen
           end
      from public.charges c
      join public.clubs cl on cl.id = c.club_id
     where c.id = app.live_charge_id(p_booking_id)
  ), 0);
$$;

-- ---------------------------------------------------------------------------
-- 3. The one way this feature changes what bookings owe
-- ---------------------------------------------------------------------------
-- p_changes is a list of {booking_id, amount_sen, to_booking_id?}. The
-- caller has locked the booking rows in id order. For each booking whose
-- live charge changes (amount or booking): its money is released and the
-- charge reversed; then, when the new amount is above 0, a new charge is
-- made for the same person, payer and pot, and the released money goes back
-- on it, each piece with its own payment and source, up to the new amount.
-- A booking with no live charge takes back the money its newest reversal
-- released, as far as it is still unused. Credit is applied once at the end.
-- Returns, per booking and sender, the money released and not put back,
-- measured before credit is applied: [{booking_id, sender_person_id, released_sen}].
create function app.set_booking_charges(p_actor app.actor, p_changes jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_change   record;
  v_booking  public.bookings;
  v_target   uuid;
  v_live     public.charges;
  v_old      public.charges;
  v_alloc    record;
  v_pieces   jsonb;
  v_piece    record;
  v_person   uuid;
  v_payer    uuid;
  v_pot      text;
  v_new      uuid;
  v_left     bigint;
  v_take     bigint;
  v_unused   bigint;
  v_club     uuid;
  v_touched  uuid[] := '{}';
  v_released jsonb := '[]'::jsonb;
  v_each     uuid;
begin
  if p_reason is null or btrim(p_reason) = '' then
    raise exception using errcode = 'P0001', message = 'reason_required';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  for v_change in
    select app.try_uuid(x.e ->> 'booking_id') as booking_id,
           (x.e ->> 'amount_sen')::integer as amount_sen,
           app.try_uuid(x.e ->> 'to_booking_id') as to_booking_id
      from jsonb_array_elements(p_changes) with ordinality as x (e, n)
     order by x.n
  loop
    select * into v_booking from public.bookings b where b.id = v_change.booking_id;
    if v_booking.id is null or v_change.amount_sen is null or v_change.amount_sen < 0 then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    v_club := v_booking.club_id;
    perform app.lock_club_money(v_club);
    v_target := coalesce(v_change.to_booking_id, v_booking.id);
    if v_target <> v_booking.id and not exists (
      select 1 from public.bookings b where b.id = v_target and b.club_id = v_club
    ) then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;

    v_live := null;
    select * into v_live from public.charges c where c.id = app.live_charge_id(v_booking.id);

    -- Nothing changes: same amount on the same booking, or nothing owed
    -- before or after.
    continue when (v_live.id is not null and v_live.amount_sen = v_change.amount_sen
                   and v_target = v_booking.id)
               or (v_live.id is null and v_change.amount_sen = 0);

    v_pieces := '[]'::jsonb;
    if v_live.id is not null then
      -- Step 1: release every live allocation and reverse the charge.
      for v_alloc in
        select a.id, a.payment_id, a.amount_sen, a.source, p.payer_person_id as sender
          from public.allocations a
          join public.payments p on p.id = a.payment_id
         where a.charge_id = v_live.id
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
          (v_club, v_alloc.payment_id, v_live.id, -v_alloc.amount_sen, v_alloc.source,
           v_alloc.id, p_actor.kind, p_actor.person_id);
        v_pieces := v_pieces || jsonb_build_array(jsonb_build_object(
          'payment_id', v_alloc.payment_id, 'amount_sen', v_alloc.amount_sen,
          'source', v_alloc.source, 'sender', app.resolve_person(v_alloc.sender),
          'fresh', true
        ));
      end loop;
      insert into public.charges
        (club_id, person_id, payer_person_id, pot, kind, amount_sen, reverses_charge_id,
         booking_id, reason, actor_kind, actor_person_id)
      values
        (v_club, v_live.person_id, v_live.payer_person_id, v_live.pot, v_live.kind,
         -v_live.amount_sen, v_live.id, v_live.booking_id, p_reason,
         p_actor.kind, p_actor.person_id);
      v_person := app.resolve_person(v_live.person_id);
      v_payer := app.resolve_person(v_live.payer_person_id);
      v_pot := v_live.pot;
    else
      -- No live charge: the newest reversed charge of the booking names the
      -- payer and pot, and its released money may come back.
      v_old := null;
      select c.* into v_old
        from public.charges c
        join public.charges r on r.reverses_charge_id = c.id
       where c.booking_id = v_booking.id
         and c.kind = 'booking'
         and c.reverses_charge_id is null
       order by r.created_at desc, r.id desc
       limit 1;
      if v_old.id is not null then
        for v_alloc in
          select a.payment_id, a.amount_sen, a.source, p.payer_person_id as sender
            from public.allocations a
            join public.payments p on p.id = a.payment_id
           where a.charge_id = v_old.id
             and a.reverses_allocation_id is null
             and exists (
               select 1 from public.allocations r where r.reverses_allocation_id = a.id
             )
           order by a.created_at, a.id
        loop
          v_pieces := v_pieces || jsonb_build_array(jsonb_build_object(
            'payment_id', v_alloc.payment_id, 'amount_sen', v_alloc.amount_sen,
            'source', v_alloc.source, 'sender', app.resolve_person(v_alloc.sender),
            'fresh', false
          ));
        end loop;
        v_person := app.resolve_person(v_old.person_id);
        v_payer := app.resolve_person(v_old.payer_person_id);
        v_pot := v_old.pot;
      else
        v_person := app.resolve_person(v_booking.person_id);
        v_payer := app.payer_for(v_person);
        v_pot := 'social';
      end if;
    end if;

    -- New money owed lands on a payer who must still be in the club.
    if v_change.amount_sen > coalesce(v_live.amount_sen, 0) and not exists (
      select 1 from public.club_members m where m.club_id = v_club and m.person_id = v_payer
    ) then
      raise exception using errcode = 'P0001', message = 'payer_not_a_member';
    end if;

    v_touched := v_touched || v_payer;
    v_new := null;
    v_left := 0;
    if v_change.amount_sen > 0 then
      -- Step 2: the new charge. Step 3: the money goes back on it in order.
      insert into public.charges
        (club_id, person_id, payer_person_id, pot, kind, amount_sen, booking_id,
         actor_kind, actor_person_id)
      values
        (v_club, v_person, v_payer, v_pot, 'booking', v_change.amount_sen, v_target,
         p_actor.kind, p_actor.person_id)
      returning id into v_new;
      v_left := v_change.amount_sen;
    end if;

    for v_piece in
      select (x.e ->> 'payment_id')::uuid as payment_id,
             (x.e ->> 'amount_sen')::bigint as amount_sen,
             x.e ->> 'source' as source,
             (x.e ->> 'sender')::uuid as sender,
             (x.e ->> 'fresh')::boolean as fresh
        from jsonb_array_elements(v_pieces) with ordinality as x (e, n)
       order by x.n
    loop
      v_touched := v_touched || v_piece.sender;
      v_take := 0;
      if v_left > 0 then
        select ps.unused_sen into v_unused
          from public.payment_states ps
         where ps.payment_id = v_piece.payment_id and not ps.reversed;
        v_take := least(v_left, v_piece.amount_sen, coalesce(v_unused, 0));
        if v_take > 0 then
          insert into public.allocations
            (club_id, payment_id, charge_id, amount_sen, source, actor_kind, actor_person_id)
          values
            (v_club, v_piece.payment_id, v_new, v_take, v_piece.source,
             p_actor.kind, p_actor.person_id);
          v_left := v_left - v_take;
        end if;
      end if;
      if v_piece.fresh and v_piece.amount_sen > v_take then
        v_released := v_released || jsonb_build_array(jsonb_build_object(
          'booking_id', v_booking.id,
          'sender_person_id', v_piece.sender,
          'released_sen', v_piece.amount_sen - v_take
        ));
      end if;
    end loop;
  end loop;

  -- Step 4: credit, once for each payer and sender touched.
  if v_club is not null then
    for v_each in select distinct t from unnest(v_touched) t
    loop
      perform app.apply_credit(p_actor, v_club, v_each);
    end loop;
  end if;

  -- One line per booking and sender.
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'booking_id', r.booking_id, 'sender_person_id', r.sender,
             'released_sen', r.released_sen
           ) order by r.booking_id, r.sender)
      from (
        select (x.e ->> 'booking_id')::uuid as booking_id,
               (x.e ->> 'sender_person_id')::uuid as sender,
               sum((x.e ->> 'released_sen')::bigint) as released_sen
          from jsonb_array_elements(v_released) x (e)
         group by 1, 2
      ) r
  ), '[]'::jsonb);
end;
$$;

-- The same for one booking.
create function app.set_booking_charge(
  p_actor         app.actor,
  p_booking_id    uuid,
  p_amount_sen    integer,
  p_reason        text,
  p_to_booking_id uuid default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select app.set_booking_charges(
    p_actor,
    jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'booking_id', p_booking_id, 'amount_sen', p_amount_sen, 'to_booking_id', p_to_booking_id
    ))),
    p_reason
  );
$$;

-- What came back to one person, from set_booking_charges' answer.
create function app.released_for(p_released jsonb, p_person_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select coalesce(sum((x.e ->> 'released_sen')::bigint), 0)::bigint
    from jsonb_array_elements(coalesce(p_released, '[]'::jsonb)) x (e)
   where (x.e ->> 'sender_person_id')::uuid = p_person_id;
$$;

-- ---------------------------------------------------------------------------
-- 4. Going live, part two (AC-31): games cancelled before this feature keep
-- no live charge. Reversed once, with no messages.
-- ---------------------------------------------------------------------------
do $$
declare
  v_charge uuid;
begin
  for v_charge in
    select c.id
      from public.charges c
      join public.bookings b on b.id = c.booking_id
      join public.games g on g.id = b.game_id
     where g.status = 'cancelled'
       and c.kind = 'booking'
       and c.reverses_charge_id is null
       and not exists (select 1 from public.charges r where r.reverses_charge_id = c.id)
     order by c.created_at, c.id
  loop
    perform app.reverse_charge(app.system_actor(), v_charge, 'game_cancelled');
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Ending a booking, late or not
-- ---------------------------------------------------------------------------
drop function app.end_booking(app.actor, public.bookings, text, text, timestamptz);

-- Ends a booking and frees its spot. Its live charge is reversed, unless
-- p_keep_charge is set (a late drop keeps it, AC-4).
create function app.end_booking(
  p_actor       app.actor,
  p_booking     public.bookings,
  p_status      text,
  p_reason      text,
  p_now         timestamptz,
  p_keep_charge boolean default false,
  out reversed_charge_id uuid,
  out amount_sen integer
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bookings b
     set status = p_status, ended_at = p_now, hold_until = null
   where b.id = p_booking.id;
  -- The spot opened now (spec 0010).
  update public.spots s set freed_at = p_now where s.id = p_booking.spot_id;

  if p_keep_charge then
    return;
  end if;

  reversed_charge_id := app.live_charge_id(p_booking.id);
  if reversed_charge_id is not null then
    select c.amount_sen into amount_sen from public.charges c where c.id = reversed_charge_id;
    perform app.reverse_charge(p_actor, reversed_charge_id, p_reason);
  end if;
end;
$$;

-- The shared end of a booking for a leave, an admin removal and a hold that
-- ran out. Not late: as before, the charge is reversed. Late: the charge
-- stays, the drop is marked with a copy of the club's rule, and under
-- "part" the charge shrinks (AC-4, AC-5). The caller holds the game lock
-- and the booking lock, and fills the waitlist afterwards.
create function app.drop_booking(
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
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. place_booking can be told the free time (a hand over, an undo)
-- ---------------------------------------------------------------------------
drop function app.place_booking(app.actor, public.games, public.spots, uuid, integer);

create function app.place_booking(
  p_actor            app.actor,
  p_game             public.games,
  p_spot             public.spots,
  p_person_id        uuid,
  p_amount_sen       integer default null,
  p_free_until       timestamptz default null,
  p_counts_as_refill boolean default true,
  out booking_id     uuid,
  out charge_id      uuid,
  out amount_sen     integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_price      integer := coalesce(p_amount_sen, p_spot.price_sen, p_game.price_sen);
  v_constraint text;
begin
  if v_price < 0 then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if v_price > 0 and not exists (
    select 1 from public.club_members m
     where m.club_id = p_game.club_id and m.person_id = app.payer_for(p_person_id)
  ) then
    raise exception using errcode = 'P0001', message = 'payer_not_a_member';
  end if;

  begin
    -- An empty free_until is filled by the bookings_fill_free_until trigger
    -- (AC-2). A hand over or an undo names it, never past kickoff.
    insert into public.bookings
      (club_id, game_id, spot_id, person_id, booked_by_person_id, free_until, counts_as_refill)
    values
      (p_game.club_id, p_game.id, p_spot.id, p_person_id, p_actor.person_id,
       case when p_free_until is not null then least(p_free_until, p_game.starts_at) end,
       coalesce(p_counts_as_refill, true))
    returning id into booking_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'bookings_active_spot_key' then
      raise exception using errcode = 'P0001', message = 'spot_taken';
    end if;
    raise exception using errcode = 'P0001', message = 'already_booked';
  end;

  if v_price > 0 then
    charge_id := app.add_charge(
      p_actor, p_game.club_id, p_person_id, 'social', 'booking', v_price, booking_id
    );
    amount_sen := v_price;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Leaving (AC-3, AC-4)
-- ---------------------------------------------------------------------------
drop function api.leave_game(uuid, uuid);
drop function app.leave_game(app.actor, uuid, uuid);

-- The caller leaves a game before kickoff. In free time (or during a free
-- hold) the charge is reversed as before. After it, the leave is a late
-- drop and needs p_accept_late, which the "I can't come" dialog sends; a
-- late leave without it is refused with cutoff_passed, so a dialog left
-- open across the moment opens the late dialog. Late or not, the spot goes
-- to the waitlist in this transaction.
create function app.leave_game(
  p_actor       app.actor,
  p_request_id  uuid,
  p_game_id     uuid,
  p_accept_late boolean default false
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
  v_booking  public.bookings;
  v_slot     integer;
  v_late     boolean;
  v_drop     record;
  v_activity uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'leave_game');
  if v_result is not null then
    return v_result;
  end if;

  v_game := app.lock_game(p_game_id);
  -- The database clock decides, never the phone's (value sourcing).
  v_now := clock_timestamp();
  perform app.require_player_write(p_actor, v_game, v_now);

  select * into v_booking
    from public.bookings
   where game_id = p_game_id and person_id = p_actor.person_id and status = 'active'
     for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_booked';
  end if;

  v_late := app.leave_is_late(v_booking, v_now);
  if v_late and not coalesce(p_accept_late, false) then
    raise exception using errcode = 'P0001', message = 'cutoff_passed';
  end if;

  select slot_no into v_slot from public.spots where id = v_booking.spot_id;
  select * into v_drop
    from app.drop_booking(
      p_actor, v_game, v_booking, 'cancelled', 'booking_left', v_late, v_now
    );
  perform app.signal_game(p_game_id);
  if v_late then
    perform app.signal_payments(v_game.club_id);
  end if;

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_ended', p_request_id, v_game.id, v_booking.id,
    null, v_drop.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'cancelled',
      'late', case when v_late then true end,
      'late_rule', v_drop.late_rule,
      'owes_sen', case when v_late then v_drop.owes_sen end,
      'reversed_charge_id', v_drop.reversed_charge_id,
      'amount_sen', v_drop.amount_sen
    )),
    null, array[v_booking.person_id]
  );

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(p_game_id);

  return app.save_request(
    p_request_id, p_actor, 'leave_game',
    jsonb_strip_nulls(jsonb_build_object(
      'booking_id', v_booking.id,
      'late', v_late,
      'owes_sen', case when v_late then v_drop.owes_sen else 0 end,
      'activity_id', v_activity
    ))
  );
end;
$$;

create function api.leave_game(request_id uuid, game_id uuid, accept_late boolean default false)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.leave_game(app.current_actor(), request_id, game_id, accept_late);
$$;

-- ---------------------------------------------------------------------------
-- 8. A hold that runs out after free time is a late drop (AC-3)
-- ---------------------------------------------------------------------------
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
  v_now      timestamptz;
  v_late     boolean;
  v_drop     record;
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

  v_now := clock_timestamp();
  -- A free hold may run out at no cost. One a receipt reached (sent and
  -- withdrawn, or rejected) is no way out once free time is over.
  v_late := v_now >= v_booking.free_until and not app.hold_is_free(v_booking);

  select s.slot_no into v_slot from public.spots s where s.id = v_booking.spot_id;
  select * into v_drop
    from app.drop_booking(
      p_actor, v_game, v_booking, 'expired', 'hold_expired', v_late, v_now
    );
  perform app.signal_game(v_game.id);
  perform app.signal_payments(v_game.club_id);

  v_activity := app.record_activity(
    p_actor, v_game.club_id, 'booking_expired', null, v_game.id, v_booking.id,
    null, v_drop.reversed_charge_id, null,
    jsonb_build_object('slot_no', v_slot),
    jsonb_strip_nulls(jsonb_build_object(
      'status', 'expired',
      'late', case when v_late then true end,
      'late_rule', v_drop.late_rule,
      'owes_sen', case when v_late then v_drop.owes_sen end,
      'reversed_charge_id', v_drop.reversed_charge_id,
      'amount_sen', v_drop.amount_sen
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

  -- Spec 0010: whatever this freed goes to the waitlist, in this transaction.
  perform app.fill_waitlist(v_game.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. The caller's money on a game: an active booking, else a late drop
-- that still has a live charge (AC-9)
-- ---------------------------------------------------------------------------
drop function api.my_booking_pay_state(uuid);
drop function app.my_booking_pay_state(app.actor, uuid);

create function app.my_booking_pay_state(p_actor app.actor, p_game_id uuid)
returns table (
  booking_id    uuid,
  state         text,
  owed_sen      bigint,
  paid_by_name  text,
  reject_reason text,
  dropped_late  boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, s.state, s.owed_sen,
         case when s.paid_by_person_id is not null
              then app.activity_name(b.club_id, s.paid_by_person_id) end,
         s.reject_reason,
         b.status <> 'active'
    from public.bookings b
    cross join lateral app.booking_pay_states(array[b.id]) s
   where b.game_id = p_game_id
     and b.person_id = p_actor.person_id
     and (b.status = 'active'
          or (b.late_drop_at is not null and app.live_charge_id(b.id) is not null))
   order by (b.status = 'active') desc, b.created_at desc, b.id
   limit 1;
$$;

create function api.my_booking_pay_state(game_id uuid)
returns table (
  booking_id uuid, state text, owed_sen bigint, paid_by_name text, reject_reason text,
  dropped_late boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.my_booking_pay_state(app.current_actor(), game_id);
$$;

-- ---------------------------------------------------------------------------
-- 10. What the game page shows about leaving (AC-2, AC-4)
-- ---------------------------------------------------------------------------
-- For anyone: the cutoff, and the free until time they would get if they
-- booked now. For a booked viewer: their booking's free until time, whether
-- leaving now is late, and what they would then owe under the club's rule.
create function app.leave_terms(p_viewer_person_id uuid, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_game    public.games;
  v_club    public.clubs;
  v_now     timestamptz := clock_timestamp();
  v_cutoff  timestamptz;
  v_booking public.bookings;
  v_mine    jsonb;
begin
  select * into v_game from public.games g where g.id = p_game_id;
  if v_game.id is null then
    return null;
  end if;
  select * into v_club from public.clubs c where c.id = v_game.club_id;
  v_cutoff := v_game.starts_at - make_interval(hours => v_game.cancel_hours);

  if p_viewer_person_id is not null then
    select * into v_booking
      from public.bookings b
     where b.game_id = p_game_id and b.person_id = p_viewer_person_id and b.status = 'active';
    if v_booking.id is not null then
      v_mine := jsonb_build_object(
        'booking_id', v_booking.id,
        'free_until', v_booking.free_until,
        'late', app.leave_is_late(v_booking, v_now),
        'charged_sen', coalesce(
          (select c.amount_sen from public.charges c where c.id = app.live_charge_id(v_booking.id)),
          0
        ),
        'late_owes_sen', app.late_owes_sen(v_booking.id)
      );
    end if;
  end if;

  return jsonb_build_object(
    'cancel_hours', v_game.cancel_hours,
    'cutoff', v_cutoff,
    'free_until_if_booked', case
      when p_viewer_person_id is null then
        case when v_cutoff >= v_now then v_cutoff end
      else app.free_until_for(p_game_id, p_viewer_person_id, v_now)
    end,
    'late_rule', v_club.late_rule,
    'late_part_percent', v_club.late_part_percent,
    'mine', v_mine
  );
end;
$$;

create function api.system_leave_terms(viewer_person_id uuid, game_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select app.leave_terms(viewer_person_id, game_id);
$$;

-- ---------------------------------------------------------------------------
-- 11. Paying for an ended booking (AC-9): four functions take any booking
-- with an open live charge where they took only an active one.
-- ---------------------------------------------------------------------------

create or replace function app.send_proof(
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
  -- The bookings the targets name, locked in id order before anything reads
  -- their status, so a hold expiring at the same moment either ends first
  -- (and the booking is dropped) or sees this receipt (AC-34).
  perform 1
     from public.bookings b
    where b.club_id = v_club
      and b.id in (
        select app.try_uuid(x.e ->> 'booking_id')
          from jsonb_array_elements(p_targets) as x (e)
         where jsonb_typeof(x.e) = 'object'
      )
    order by b.id
      for update;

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
      -- A booking no longer active is dropped, not refused (AC-5), unless
      -- it still has money open on it, as after a late drop (spec 0011, AC-9).
      if not app.booking_payable(v_booking.id) then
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

  -- A receipt stops the pay first timer of every booking it reaches (AC-33).
  perform app.clear_proof_holds(v_proof);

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

create or replace function app.record_cash(
  p_actor                 app.actor,
  p_request_id            uuid,
  p_payer_person_id       uuid,
  p_amount_sen            integer,
  p_booking_id            uuid,
  p_received_by_person_id uuid,
  p_proof_id              uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result      jsonb;
  v_club        uuid;
  v_member      public.club_members;
  v_payer       uuid;
  v_booking     public.bookings;
  v_proof       public.payment_proofs;
  v_booking_payer uuid;
  v_received_by uuid;
  v_charges     uuid[];
  v_payment     uuid;
  v_allocated   jsonb;
  v_credit      bigint;
  v_covered     uuid[];
  v_people      uuid[];
  v_activity    uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'record_cash');
  if v_result is not null then
    return v_result;
  end if;

  v_club := app.actor_club(p_actor);
  if p_payer_person_id is null
     or not exists (select 1 from public.people where id = p_payer_person_id) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_payer := app.resolve_person(p_payer_person_id);

  -- not_allowed: only the owner or a helper with cash live, with cash over
  -- the payer; with a proof also payments over the sender and every person
  -- it names (only someone who may see the receipt may close it). Nobody
  -- marks cash on their own money.
  if not app.is_cash_holder(v_club, p_actor.person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_proof_id is not null then
    select * into v_proof
      from public.payment_proofs pp
     where pp.id = p_proof_id and pp.club_id = v_club;
    if v_proof.id is null then
      raise exception using errcode = 'P0001', message = 'proof_not_found';
    end if;
    if app.resolve_person(v_proof.person_id) <> v_payer then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    perform app.require_proof_decider(p_actor, v_club, v_proof);
  end if;
  perform app.require_power(p_actor, v_club, 'cash', v_payer);

  if p_amount_sen is null or p_amount_sen not between 1 and 999999 then
    raise exception using errcode = 'P0001', message = 'invalid_amount';
  end if;

  if p_booking_id is not null then
    if p_proof_id is not null then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    -- The lock order: the booking, then the money.
    select * into v_booking
      from public.bookings b
     where b.id = p_booking_id and b.club_id = v_club
       for update;
    -- An ended booking with money still open can be paid (spec 0011, AC-9).
    if v_booking.id is null
       or not (v_booking.status = 'expired' or app.booking_payable(v_booking.id)) then
      raise exception using errcode = 'P0001', message = 'booking_not_found';
    end if;
    select c.payer_person_id into v_booking_payer
      from public.charges c
     where c.booking_id = v_booking.id
       and c.reverses_charge_id is null
       and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)
     order by c.created_at desc, c.id desc
     limit 1;
    if app.resolve_person(coalesce(v_booking_payer, app.payer_for(v_booking.person_id))) <> v_payer then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
  end if;

  -- The receiver: the caller, or for the owner the owner or an active
  -- helper with cash. A helper names only themselves. Never the payer.
  v_received_by := app.resolve_person(coalesce(p_received_by_person_id, p_actor.person_id));
  if v_received_by <> p_actor.person_id then
    v_member := app.actor_member(p_actor, v_club);
    if v_member.role <> 'owner' or not app.is_cash_holder(v_club, v_received_by) then
      raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
    end if;
  end if;
  if v_received_by = v_payer then
    raise exception using errcode = 'P0001', message = 'received_by_not_allowed';
  end if;

  if p_proof_id is not null then
    -- The lock order: the bookings the proof names, then the proof.
    perform 1
       from public.bookings b
      where b.id in (
        select t.booking_id from public.payment_proof_targets t
         where t.proof_id = v_proof.id and t.kind = 'booking'
      )
      order by b.id
        for update;
    select * into v_proof from public.payment_proofs pp where pp.id = v_proof.id for update;
    if v_proof.status <> 'sent' then
      raise exception using errcode = 'P0001', message = 'proof_changed';
    end if;
  end if;

  perform app.lock_club_money(v_club);

  if p_proof_id is not null then
    select coalesce(array_agg(l.charge_id order by l.ord), '{}') into v_charges
      from app.targets_charge_list(v_club, v_payer, app.proof_targets_json(v_proof.id)) l;
  elsif p_booking_id is not null then
    select coalesce(array_agg(tc.charge_id order by tc.created_at, tc.charge_id), '{}')
      into v_charges
      from app.target_charges(v_club, v_payer, 'booking', v_booking.id, null) tc;
  else
    select coalesce(array_agg(tc.charge_id order by tc.created_at, tc.charge_id), '{}')
      into v_charges
      from app.target_charges(v_club, v_payer, 'balance', null, null) tc;
  end if;

  v_payment := app.record_payment(
    p_actor, v_club, v_payer, 'in', 'cash', p_amount_sen,
    v_received_by, now(), null, v_charges, null
  );

  v_allocated := app.payment_allocated(v_payment);
  select ps.unused_sen into v_credit from public.payment_states ps where ps.payment_id = v_payment;

  -- "Paid cash instead": the receipt closes in the same step (AC-24).
  if p_proof_id is not null then
    update public.payment_proofs
       set status = 'withdrawn', version = version + 1
     where id = v_proof.id;
  end if;

  select coalesce(array_agg(distinct (e ->> 'charge_id')::uuid), '{}'),
         coalesce(array_agg(distinct (e ->> 'person_id')::uuid), '{}')
    into v_covered, v_people
    from jsonb_array_elements(v_allocated) e;

  v_activity := app.record_activity(
    p_actor, v_club, 'cash_recorded', p_request_id, v_booking.game_id, v_booking.id, null, null,
    v_payment,
    '{}'::jsonb,
    jsonb_strip_nulls(jsonb_build_object(
      'amount_sen', p_amount_sen,
      'credit_sen', coalesce(v_credit, 0),
      'charge_ids', to_jsonb(v_covered),
      'payer_person_id', v_payer,
      'received_by_person_id', v_received_by,
      'withdrawn_proof_id', v_proof.id
    )),
    null,
    array[v_payer, v_received_by] || v_people
  );

  perform app.signal_payment(v_payment);
  if v_proof.id is not null then
    perform app.signal_proof(v_proof.id);
  end if;

  return app.save_request(
    p_request_id, p_actor, 'record_cash',
    jsonb_build_object(
      'payment_id', v_payment,
      'allocated', v_allocated,
      'credit_sen', coalesce(v_credit, 0),
      'payer_name', app.activity_name(v_club, v_payer),
      'received_by_name', app.activity_name(v_club, v_received_by),
      'activity_id', v_activity
    )
  );
end;
$$;

create or replace function app.pay_screen(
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
  v_freed   boolean := false;
  v_hold    jsonb;
begin
  v_sender := app.money_subject(p_actor, v_club, p_person_id);

  if p_booking_id is not null and exists (
    select 1
      from public.charge_states cs
      join public.bookings b on b.id = cs.booking_id
     where cs.booking_id = p_booking_id
       and b.club_id = v_club
       and app.booking_payable(b.id)
       and not cs.reversed
       and cs.payer_person_id in (select app.family_of(v_sender))
  ) then
    v_booking := p_booking_id;
  elsif p_booking_id is not null and exists (
    select 1
      from public.bookings b
     where b.id = p_booking_id
       and b.club_id = v_club
       and b.status = 'expired'
       and b.late_drop_at is null
       and app.payer_for(b.person_id) in (select app.family_of(v_sender))
  ) then
    -- "Your spot was freed" (AC-34): the timer ended before the receipt.
    v_freed := true;
  end if;

  if v_booking is not null then
    select jsonb_build_object(
             'hold_until', b.hold_until,
             'seconds_left', greatest(0, ceil(extract(epoch from b.hold_until - now())))::integer
           )
      into v_hold
      from public.bookings b
      cross join lateral app.booking_pay_state(b.id) s
     where b.id = v_booking
       and b.hold_until is not null
       and s.state in ('unpaid', 'rejected');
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
    'has_qr', v_club_row.payment_qr_path is not null,
    'booking_freed', v_freed,
    'hold', v_hold
  );
end;
$$;

create or replace function app.game_pay_board(p_actor app.actor, p_game_id uuid)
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
    select b.id from public.bookings b
     where b.game_id = v_game.id
       and (b.status = 'active' or (b.late_drop_at is not null and app.live_charge_id(b.id) is not null))
  );

  return (
    with s as (
      select * from app.booking_pay_states(v_ids)
    ),
    rows as (
      select b.id as booking_id, b.person_id, sp.slot_no, s.state, s.owed_sen,
             b.late_drop_at,
             case when s.state in ('unpaid', 'rejected') then b.hold_until end as hold_until,
             s.paid_by_person_id, s.waiting_proof_id, s.reject_reason,
             lp.method,
             lp.received_by_person_id,
             coalesce(
               (select c.payer_person_id
                  from public.charges c
                 where c.booking_id = b.id
                   and c.reverses_charge_id is null
                   and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)
                 order by c.created_at desc, c.id desc
                 limit 1),
               app.payer_for(b.person_id)
             ) as payer_person_id,
             (select coalesce(sum(a.amount_sen), 0)
                from public.charges c
                join public.allocations a on a.charge_id = c.id
               where c.booking_id = b.id
                 and c.reverses_charge_id is null
                 and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)) as collected_sen
        from s
        join public.bookings b on b.id = s.booking_id
        join public.spots sp on sp.id = b.spot_id
        left join lateral (
          select p.method, p.received_by_person_id
            from public.charges c
            join public.allocations a on a.charge_id = c.id
            join public.payments p on p.id = a.payment_id
           where c.booking_id = b.id
             and a.reverses_allocation_id is null
             and not exists (
               select 1 from public.allocations r where r.reverses_allocation_id = a.id
             )
           order by a.created_at desc, a.id desc
           limit 1
        ) lp on true
    )
    select jsonb_build_object(
      'rows', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                 'booking_id', r.booking_id,
                 'person_id', r.person_id,
                 'display_name', app.activity_name(v_club, r.person_id),
                 'slot_no', r.slot_no,
                 'dropped_late_at', r.late_drop_at,
                 'hold_until', r.hold_until,
                 'state', r.state,
                 'reject_reason', r.reject_reason,
                 'member_id', (select m.id from public.club_members m
                                where m.club_id = v_club and m.person_id = r.person_id),
                 'owed_sen', r.owed_sen,
                 'paid_by_name', case when r.paid_by_person_id is not null
                                      then app.activity_name(v_club, r.paid_by_person_id) end,
                 'method', r.method,
                 'payer_person_id', app.resolve_person(r.payer_person_id),
                 'cash_with_name', case when r.method = 'cash' and r.state in ('paid', 'paid_credit')
                                        then app.activity_name(v_club, r.received_by_person_id) end,
                 'can_record_cash', app.has_power(p_actor, v_club, 'cash', r.payer_person_id),
                 'waiting_proof_id', case when app.has_power(p_actor, v_club, 'payments', r.person_id)
                                          then r.waiting_proof_id end,
                 'can_add_receipt', app.has_power(p_actor, v_club, 'payments', r.person_id)
               )) order by r.late_drop_at nulls first, r.slot_no)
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


-- ---------------------------------------------------------------------------
-- 12. Grants. The helpers have none.
-- ---------------------------------------------------------------------------
grant execute on function app.leave_game(app.actor, uuid, uuid, boolean) to authenticated;
grant execute on function api.leave_game(uuid, uuid, boolean) to authenticated;
grant execute on function app.my_booking_pay_state(app.actor, uuid) to authenticated;
grant execute on function api.my_booking_pay_state(uuid) to authenticated;
grant execute on function app.leave_terms(uuid, uuid) to service_role;
grant execute on function api.system_leave_terms(uuid, uuid) to service_role;
