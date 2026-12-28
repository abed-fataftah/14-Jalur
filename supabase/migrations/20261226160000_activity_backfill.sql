-- Activity record and undo (spec 0007), build step 4: the history that can
-- be known, imported once (AC-13). Every imported row has imported = true,
-- an empty before (the state before was not kept), its real time in
-- created_at, and is never undoable. Actors with no trace are 'unknown'
-- ("Before records began").
--
-- Recording rolled out across build steps 1 to 4, so the cutoff is per
-- action: only source rows older than the first live (not imported) row of
-- that same action are imported, or every source row when that action has no
-- live row yet. The first live row's time is its request's start time (the
-- request_log row), not the row's own clock time, because the source rows a
-- write makes carry the transaction's start time. Each import also skips a
-- subject that already has a live row of that action, so nothing is counted
-- twice. Slice 1 booking moves and swaps left no trace and are not imported.

create temporary table backfill_cutoff on commit drop as
select a.action, min(coalesce(r.created_at, a.created_at)) as cutoff
  from public.activity a
  left join public.request_log r on r.request_id = a.request_id
 where not a.imported
 group by a.action;

create function pg_temp.cutoff(p_action text)
returns timestamptz
language sql
stable
as $$
  select coalesce(
    (select c.cutoff from backfill_cutoff c where c.action = p_action),
    'infinity'::timestamptz
  );
$$;

-- The rows to import, gathered first so their people can follow them.
create temporary table backfill (
  id              uuid primary key default gen_random_uuid(),
  club_id         uuid not null,
  action          text not null,
  actor_kind      text not null,
  actor_person_id uuid,
  game_id         uuid,
  booking_id      uuid,
  member_id       uuid,
  charge_id       uuid,
  payment_id      uuid,
  after           jsonb not null,
  reason          text,
  created_at      timestamptz not null,
  people          uuid[] not null default '{}'
) on commit drop;

-- ---------------------------------------------------------------------------
-- 1. Bookings placed and ended
-- ---------------------------------------------------------------------------
-- Placed: the actor is booked_by_person_id (unknown when empty), the slot is
-- the booking's spot, the amount its booking charge. A booking an undo made
-- is that undo's row, not a placement.
insert into backfill
  (club_id, action, actor_kind, actor_person_id, game_id, booking_id, charge_id, after,
   created_at, people)
select b.club_id, 'booking_placed',
       case when b.booked_by_person_id is null then 'unknown' else 'person' end,
       b.booked_by_person_id, b.game_id, b.id, c.id,
       jsonb_strip_nulls(jsonb_build_object(
         'slot_no', s.slot_no, 'charge_id', c.id, 'amount_sen', c.amount_sen
       )),
       b.created_at, array[b.person_id]
  from public.bookings b
  join public.spots s on s.id = b.spot_id
  left join lateral (
    select c.id, c.amount_sen
      from public.charges c
     where c.booking_id = b.id and c.kind = 'booking' and c.reverses_charge_id is null
     order by c.created_at, c.id
     limit 1
  ) c on true
 where b.created_at < pg_temp.cutoff('booking_placed')
   and not exists (
     select 1 from public.activity a
      where a.booking_id = b.id and a.action = 'booking_placed' and not a.imported
   )
   and not exists (
     select 1 from public.activity a
      where a.action = 'undo' and a.after ->> 'new_booking_id' = b.id::text
   );

-- Ended: the actor is the person whose leave_game or admin_remove_booking
-- request names the booking, else unknown. The reversed charge is the
-- booking charge's reversal, when it has one.
insert into backfill
  (club_id, action, actor_kind, actor_person_id, game_id, booking_id, charge_id, after,
   created_at, people)
select b.club_id, 'booking_ended',
       case when r.actor_kind is null then 'unknown' else r.actor_kind end,
       r.actor_person_id, b.game_id, b.id, c.id,
       jsonb_strip_nulls(jsonb_build_object(
         'status', b.status, 'reversed_charge_id', c.id, 'amount_sen', c.amount_sen
       )),
       b.ended_at, array[b.person_id]
  from public.bookings b
  left join lateral (
    select l.actor_kind, l.actor_person_id
      from public.request_log l
     where l.action in ('leave_game', 'admin_remove_booking')
       and l.result ->> 'booking_id' = b.id::text
     order by l.created_at
     limit 1
  ) r on true
  left join lateral (
    select c.id, c.amount_sen
      from public.charges c
     where c.booking_id = b.id and c.kind = 'booking' and c.reverses_charge_id is null
       and exists (select 1 from public.charges x where x.reverses_charge_id = c.id)
     order by c.created_at, c.id
     limit 1
  ) c on true
 where b.status <> 'active'
   and b.ended_at < pg_temp.cutoff('booking_ended')
   and not exists (
     select 1 from public.activity a
      where a.booking_id = b.id and a.action in ('booking_ended', 'undo') and not a.imported
   );

-- ---------------------------------------------------------------------------
-- 2. Games and fields
-- ---------------------------------------------------------------------------
-- A game a create_game request names was created by that person; any other
-- game was opened by the weekly tick (system).
insert into backfill
  (club_id, action, actor_kind, actor_person_id, game_id, after, created_at)
select g.club_id,
       case when r.actor_kind is null then 'game_opened' else 'game_created' end,
       coalesce(r.actor_kind, 'system'), r.actor_person_id, g.id,
       case
         when r.actor_kind is null
           then jsonb_strip_nulls(jsonb_build_object('series_id', g.series_id, 'starts_at', g.starts_at))
         else jsonb_build_object('weekly', r.result ->> 'series_id' is not null)
       end,
       g.created_at
  from public.games g
  left join lateral (
    select l.actor_kind, l.actor_person_id, l.result
      from public.request_log l
     where l.action = 'create_game' and l.result ->> 'game_id' = g.id::text
     order by l.created_at
     limit 1
  ) r on true
 where g.created_at < pg_temp.cutoff(
         case when r.actor_kind is null then 'game_opened' else 'game_created' end
       )
   and not exists (
     select 1 from public.activity a
      where a.game_id = g.id and a.action in ('game_created', 'game_opened') and not a.imported
   );

-- fields has no actor column: the add_field request that names it, else unknown.
insert into backfill (club_id, action, actor_kind, actor_person_id, after, created_at)
select f.club_id, 'field_added',
       coalesce(r.actor_kind, 'unknown'), r.actor_person_id,
       jsonb_build_object('field_id', f.id), f.created_at
  from public.fields f
  left join lateral (
    select l.actor_kind, l.actor_person_id
      from public.request_log l
     where l.action = 'add_field' and l.result ->> 'field_id' = f.id::text
     order by l.created_at
     limit 1
  ) r on true
 where f.created_at < pg_temp.cutoff('field_added')
   and not exists (
     select 1 from public.activity a
      where a.action = 'field_added' and not a.imported and a.after ->> 'field_id' = f.id::text
   );

-- ---------------------------------------------------------------------------
-- 3. Roles and powers
-- ---------------------------------------------------------------------------
-- role_changes keeps its actor. The powers at the time were not kept.
insert into backfill
  (club_id, action, actor_kind, actor_person_id, member_id, after, created_at, people)
select rc.club_id, 'role_changed', rc.actor_kind, rc.actor_person_id, rc.member_id,
       jsonb_build_object('role', rc.new_role), rc.created_at, array[m.person_id]
  from public.role_changes rc
  join public.club_members m on m.id = rc.member_id
 where rc.created_at < pg_temp.cutoff('role_changed');

-- One powers_changed row per grant and one per revoke. An empty granter or
-- revoker means the system did it.
insert into backfill
  (club_id, action, actor_kind, actor_person_id, member_id, after, created_at, people)
select h.club_id, 'powers_changed',
       case when h.granted_by_person_id is null then 'system' else 'person' end,
       h.granted_by_person_id, h.member_id,
       jsonb_build_object('before_powers', '[]'::jsonb, 'powers', jsonb_build_array(h.power)),
       h.created_at, array[m.person_id]
  from public.helper_powers h
  join public.club_members m on m.id = h.member_id
 where h.created_at < pg_temp.cutoff('powers_changed');

insert into backfill
  (club_id, action, actor_kind, actor_person_id, member_id, after, created_at, people)
select h.club_id, 'powers_changed',
       case when h.revoked_by_person_id is null then 'system' else 'person' end,
       h.revoked_by_person_id, h.member_id,
       jsonb_build_object('before_powers', jsonb_build_array(h.power), 'powers', '[]'::jsonb),
       h.revoked_at, array[m.person_id]
  from public.helper_powers h
  join public.club_members m on m.id = h.member_id
 where h.revoked_at is not null
   and h.revoked_at < pg_temp.cutoff('powers_changed');

-- ---------------------------------------------------------------------------
-- 4. Merges
-- ---------------------------------------------------------------------------
-- person_merges has no club: a merge belongs to its actor's club, as
-- merge_people decides it (app.actor_club).
insert into backfill (club_id, action, actor_kind, actor_person_id, after, created_at, people)
select app.actor_club(row(pm.actor_kind, pm.actor_person_id)::app.actor), 'people_merged',
       pm.actor_kind, pm.actor_person_id,
       jsonb_build_object(
         'merge_id', pm.id,
         'keep_person_id', pm.winner_person_id,
         'merged_person_id', pm.loser_person_id
       ),
       pm.created_at, array[pm.winner_person_id, pm.loser_person_id]
  from public.person_merges pm
 where pm.created_at < pg_temp.cutoff('people_merged')
   and app.actor_club(row(pm.actor_kind, pm.actor_person_id)::app.actor) is not null
   and not exists (
     select 1 from public.activity a
      where a.action = 'people_merged' and not a.imported and a.after ->> 'merge_id' = pm.id::text
   );

-- The table keeps no undoer: the undo_merge request that names it, else unknown.
insert into backfill (club_id, action, actor_kind, actor_person_id, after, created_at, people)
select app.actor_club(row(pm.actor_kind, pm.actor_person_id)::app.actor), 'merge_undone',
       coalesce(r.actor_kind, 'unknown'), r.actor_person_id,
       jsonb_build_object('merge_id', pm.id),
       pm.undone_at, array[pm.winner_person_id, pm.loser_person_id]
  from public.person_merges pm
  left join lateral (
    select l.actor_kind, l.actor_person_id
      from public.request_log l
     where l.action = 'undo_merge' and l.result ->> 'merge_id' = pm.id::text
     order by l.created_at
     limit 1
  ) r on true
 where pm.undone_at is not null
   and pm.undone_at < pg_temp.cutoff('merge_undone')
   and app.actor_club(row(pm.actor_kind, pm.actor_person_id)::app.actor) is not null
   and not exists (
     select 1 from public.activity a
      where a.action = 'merge_undone' and not a.imported and a.after ->> 'merge_id' = pm.id::text
   );

-- ---------------------------------------------------------------------------
-- 5. Money that is not a booking charge
-- ---------------------------------------------------------------------------
-- Booking charges and their reversals belong to the booking rows above. A
-- reversal an undo made is that undo's row.
insert into backfill
  (club_id, action, actor_kind, actor_person_id, charge_id, after, reason, created_at, people)
select c.club_id,
       case when c.reverses_charge_id is null then 'charge_added' else 'charge_reversed' end,
       c.actor_kind, c.actor_person_id, c.id,
       case
         when c.reverses_charge_id is null then jsonb_build_object(
           'amount_sen', c.amount_sen, 'pot', c.pot, 'kind', c.kind,
           'person_id', c.person_id, 'payer_person_id', c.payer_person_id
         )
         else jsonb_build_object(
           'reverses_charge_id', c.reverses_charge_id, 'amount_sen', -c.amount_sen,
           'person_id', c.person_id
         )
       end,
       case when c.reverses_charge_id is not null then c.reason end,
       c.created_at, array[c.person_id, c.payer_person_id]
  from public.charges c
 where c.kind <> 'booking'
   and c.created_at < pg_temp.cutoff(
         case when c.reverses_charge_id is null then 'charge_added' else 'charge_reversed' end
       )
   and not exists (
     select 1 from public.activity a
      where a.charge_id = c.id and a.action in ('charge_added', 'charge_reversed') and not a.imported
   )
   and not exists (
     select 1 from public.activity a
      where a.action = 'undo' and a.after ->> 'reversal_id' = c.id::text
   );

insert into backfill
  (club_id, action, actor_kind, actor_person_id, payment_id, after, reason, created_at, people)
select p.club_id,
       case when p.reverses_payment_id is null then 'payment_recorded' else 'payment_reversed' end,
       p.actor_kind, p.actor_person_id, p.id,
       case
         when p.reverses_payment_id is null then jsonb_build_object(
           'direction', p.direction, 'method', p.method, 'amount_sen', p.amount_sen
         )
         else jsonb_build_object('reverses_payment_id', p.reverses_payment_id, 'amount_sen', p.amount_sen)
       end,
       case when p.reverses_payment_id is not null then p.note end,
       p.created_at, array[p.payer_person_id]
  from public.payments p
 where p.created_at < pg_temp.cutoff(
         case when p.reverses_payment_id is null then 'payment_recorded' else 'payment_reversed' end
       )
   and not exists (
     select 1 from public.activity a
      where a.payment_id = p.id and a.action in ('payment_recorded', 'payment_reversed') and not a.imported
   )
   and not exists (
     select 1 from public.activity a
      where a.action = 'undo' and a.after ->> 'reversal_id' = p.id::text
   );

-- ---------------------------------------------------------------------------
-- 6. Club members joined
-- ---------------------------------------------------------------------------
-- The actor: the club owner made by system_set_owner (a system role change
-- to owner in the member row's own transaction) is the system; an account
-- joined by itself; a managed, guest or walk up member was added by whoever
-- made their first booking, else unknown. A walk up an admin add made while
-- recording is part of that booking's row.
insert into backfill (club_id, action, actor_kind, actor_person_id, member_id, after, created_at, people)
select m.club_id, 'member_joined',
       case
         when owner_set.found then 'system'
         when m.member_kind = 'account' then 'person'
         when first_booking.booked_by_person_id is not null then 'person'
         else 'unknown'
       end,
       case
         when owner_set.found then null
         when m.member_kind = 'account' then m.person_id
         else first_booking.booked_by_person_id
       end,
       m.id, jsonb_build_object('member_kind', m.member_kind), m.created_at, array[m.person_id]
  from public.club_members m
  cross join lateral (
    select exists (
      select 1 from public.role_changes rc
       where rc.member_id = m.id and rc.new_role = 'owner' and rc.actor_kind = 'system'
         and rc.created_at = m.created_at
    ) as found
  ) owner_set
  left join lateral (
    select b.booked_by_person_id
      from public.bookings b
     where b.club_id = m.club_id and b.person_id = m.person_id
     order by b.created_at, b.id
     limit 1
  ) first_booking on true
 where m.created_at < pg_temp.cutoff('member_joined')
   and not exists (
     select 1 from public.activity a
      where a.member_id = m.id and a.action = 'member_joined' and not a.imported
   )
   and not exists (
     select 1 from public.activity a
       join public.bookings b on b.id = a.booking_id
      where a.action = 'booking_placed' and not a.imported
        and (a.after ->> 'walk_up_created')::boolean
        and b.club_id = m.club_id and b.person_id = m.person_id
   );

-- ---------------------------------------------------------------------------
-- 7. Write them, with their people
-- ---------------------------------------------------------------------------
-- powers_changed keeps its two sides: the gathered before_powers becomes
-- the row's before. Every other row has an empty before.
insert into public.activity
  (id, club_id, action, area, actor_kind, actor_person_id, request_id, game_id, booking_id,
   member_id, charge_id, payment_id, before, after, reason, imported, created_at)
select b.id, b.club_id, b.action,
       case
         when b.action like 'booking\_%' then 'bookings'
         when b.action in ('game_created', 'game_opened', 'field_added') then 'games'
         when b.action like 'charge\_%' then 'payments'
         when b.action like 'payment\_%' then
           case when p.method = 'cash' then 'cash' else 'payments' end
         when b.action = 'member_joined' then 'players'
         else 'owner'
       end,
       b.actor_kind, b.actor_person_id, null, b.game_id, b.booking_id, b.member_id,
       b.charge_id, b.payment_id,
       case
         when b.action = 'powers_changed'
           then jsonb_build_object('powers', b.after -> 'before_powers')
         else '{}'::jsonb
       end,
       case
         when b.action = 'powers_changed' then b.after - 'before_powers'
         else b.after
       end,
       nullif(left(btrim(coalesce(b.reason, '')), 200), ''),
       true, b.created_at
  from backfill b
  left join public.payments p on p.id = b.payment_id;

insert into public.activity_people (activity_id, person_id)
select distinct b.id, person
  from backfill b
 cross join lateral unnest(b.people) as person
 where person is not null;

drop table backfill;
drop table backfill_cutoff;
drop function pg_temp.cutoff(text);
