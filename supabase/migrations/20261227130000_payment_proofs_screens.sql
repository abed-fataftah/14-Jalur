-- Payment proof and approval (spec 0008), child 1, build step 8: what the
-- screens show next to a state. A booking state now carries the reason of
-- the rejection behind it (AC-8, "Rejected ({reason})"), and the board and
-- the owed list carry the member id the admin money page is addressed by.
-- The three state reads change their return type, so they are dropped and
-- made again (callers that are plpgsql or jsonb builders keep working).

drop function api.my_booking_pay_state(uuid);
drop function app.my_booking_pay_state(app.actor, uuid);
drop function app.booking_pay_state(uuid);
drop function app.booking_pay_states(uuid[]);

create function app.booking_pay_states(p_booking_ids uuid[])
returns table (
  booking_id        uuid,
  state             text,
  owed_sen          bigint,
  paid_by_person_id uuid,
  waiting_proof_id  uuid,
  reject_reason     text
)
language sql
stable
security definer
set search_path = ''
as $$
  with b as (
    select bk.id, bk.club_id from public.bookings bk where bk.id = any(p_booking_ids)
  ),
  ch as (
    select cs.booking_id, cs.charge_id, cs.open_sen, cs.payer_person_id
      from public.charge_states cs
     where cs.booking_id = any(p_booking_ids)
       and not cs.reversed
  ),
  agg as (
    select ch.booking_id,
           sum(ch.open_sen)::bigint as open_sen,
           app.resolve_person((array_agg(ch.payer_person_id))[1]) as payer
      from ch
     group by ch.booking_id
  ),
  alloc as (
    select ch.booking_id, a.source, a.created_at, a.id, p.payer_person_id as sender
      from ch
      join public.allocations a on a.charge_id = ch.charge_id
      join public.payments p on p.id = a.payment_id
     where a.reverses_allocation_id is null
       and not exists (
         select 1 from public.allocations r where r.reverses_allocation_id = a.id
       )
  ),
  reach as (
    select agg.booking_id, pp.id as proof_id, pp.status, pp.decided_at, pp.created_at,
           pp.reject_reason
      from agg
      join b on b.id = agg.booking_id
      join public.payment_proofs pp on pp.club_id = b.club_id
     where pp.status in ('sent', 'approved', 'rejected')
       and exists (
         select 1 from public.payment_proof_targets t
          where t.proof_id = pp.id
            and (
              (t.kind = 'booking' and t.booking_id = agg.booking_id)
              or (t.kind = 'person'
                  and t.person_id in (select app.family_of(agg.payer)))
              or (t.kind = 'balance'
                  and pp.person_id in (select app.family_of(agg.payer)))
            )
       )
  )
  select b.id,
         case
           when agg.booking_id is null then 'free'
           when agg.open_sen = 0
                and exists (select 1 from alloc a where a.booking_id = b.id and a.source = 'named')
             then 'paid'
           when agg.open_sen = 0
                and exists (select 1 from alloc a where a.booking_id = b.id)
             then 'paid_credit'
           when agg.open_sen = 0 then 'paid'
           when exists (select 1 from reach r where r.booking_id = b.id and r.status = 'sent')
             then 'proof_sent'
           when (select r.status from reach r
                  where r.booking_id = b.id and r.status in ('approved', 'rejected')
                  order by r.decided_at desc, r.proof_id
                  limit 1) = 'rejected'
             then 'rejected'
           else 'unpaid'
         end,
         coalesce(agg.open_sen, 0)::bigint,
         (select case when app.resolve_person(a.sender) <> agg.payer
                      then app.resolve_person(a.sender) end
            from alloc a
           where a.booking_id = b.id and a.source = 'named'
           order by a.created_at desc, a.id desc
           limit 1),
         (select r.proof_id from reach r
           where r.booking_id = b.id and r.status = 'sent'
           order by r.created_at, r.proof_id
           limit 1),
         (select r.reject_reason from reach r
           where r.booking_id = b.id and r.status in ('approved', 'rejected')
           order by r.decided_at desc, r.proof_id
           limit 1)
    from b
    left join agg on agg.booking_id = b.id;
$$;


create function app.booking_pay_state(p_booking_id uuid)
returns table (
  state             text,
  owed_sen          bigint,
  paid_by_person_id uuid,
  waiting_proof_id  uuid,
  reject_reason     text
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.state, s.owed_sen, s.paid_by_person_id, s.waiting_proof_id, s.reject_reason
    from app.booking_pay_states(array[p_booking_id]) s;
$$;


create function app.my_booking_pay_state(p_actor app.actor, p_game_id uuid)
returns table (
  booking_id   uuid,
  state        text,
  owed_sen     bigint,
  paid_by_name text,
  reject_reason text
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, s.state, s.owed_sen,
         case when s.paid_by_person_id is not null
              then app.activity_name(b.club_id, s.paid_by_person_id) end,
         s.reject_reason
    from public.bookings b
    cross join lateral app.booking_pay_states(array[b.id]) s
   where b.game_id = p_game_id
     and b.status = 'active'
     and b.person_id = p_actor.person_id;
$$;


create function api.my_booking_pay_state(game_id uuid)
returns table (
  booking_id uuid, state text, owed_sen bigint, paid_by_name text, reject_reason text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from app.my_booking_pay_state(app.current_actor(), game_id);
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
    select b.id from public.bookings b where b.game_id = v_game.id and b.status = 'active'
  );

  return (
    with s as (
      select * from app.booking_pay_states(v_ids)
    ),
    rows as (
      select b.id as booking_id, b.person_id, sp.slot_no, s.state, s.owed_sen,
             s.paid_by_person_id, s.waiting_proof_id, s.reject_reason,
             (select p.method
                from public.charges c
                join public.allocations a on a.charge_id = c.id
                join public.payments p on p.id = a.payment_id
               where c.booking_id = b.id
                 and a.reverses_allocation_id is null
                 and not exists (
                   select 1 from public.allocations r where r.reverses_allocation_id = a.id
                 )
               order by a.created_at desc, a.id desc
               limit 1) as method,
             (select coalesce(sum(a.amount_sen), 0)
                from public.charges c
                join public.allocations a on a.charge_id = c.id
               where c.booking_id = b.id
                 and c.reverses_charge_id is null
                 and not exists (select 1 from public.charges rc where rc.reverses_charge_id = c.id)) as collected_sen
        from s
        join public.bookings b on b.id = s.booking_id
        join public.spots sp on sp.id = b.spot_id
    )
    select jsonb_build_object(
      'rows', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                 'booking_id', r.booking_id,
                 'person_id', r.person_id,
                 'display_name', app.activity_name(v_club, r.person_id),
                 'slot_no', r.slot_no,
                 'state', r.state,
                 'reject_reason', r.reject_reason,
                 'member_id', (select m.id from public.club_members m
                                where m.club_id = v_club and m.person_id = r.person_id),
                 'owed_sen', r.owed_sen,
                 'paid_by_name', case when r.paid_by_person_id is not null
                                      then app.activity_name(v_club, r.paid_by_person_id) end,
                 'method', r.method,
                 'waiting_proof_id', case when app.has_power(p_actor, v_club, 'payments', r.person_id)
                                          then r.waiting_proof_id end,
                 'can_add_receipt', app.has_power(p_actor, v_club, 'payments', r.person_id)
               )) order by r.slot_no)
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


create or replace function app.owed_list(p_actor app.actor, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club uuid := app.actor_club(p_actor);
  v_page integer := greatest(coalesce(p_page, 0), 0);
begin
  if not app.is_payments_admin(p_actor, v_club) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return (
    with open as (
      select coalesce(p.merged_into_id, p.id) as payer, cs.open_sen, c.created_at
        from public.charge_states cs
        join public.charges c on c.id = cs.charge_id
        join public.people p on p.id = cs.payer_person_id
       where cs.club_id = v_club and cs.open_sen > 0
    ),
    payers as (
      select o.payer, sum(o.open_sen)::bigint as owed_sen, min(o.created_at) as oldest_at
        from open o
       group by o.payer
    ),
    visible as (
      select * from payers p where app.has_power(p_actor, v_club, 'payments', p.payer)
    )
    select jsonb_build_object(
      'total', (select count(*) from visible),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'person_id', v.payer,
                 'member_id', (select m.id from public.club_members m
                                where m.club_id = v_club and m.person_id = v.payer),
                 'display_name', app.activity_name(v_club, v.payer),
                 'last4', app.last4(v.payer),
                 'owed_sen', v.owed_sen,
                 'credit_sen', (select b.credit_sen from app.balance(v_club, v.payer) b),
                 'oldest_at', v.oldest_at,
                 'waiting', (select count(*) from public.payment_proofs pp
                              where pp.club_id = v_club and pp.status = 'sent'
                                and pp.person_id in (select app.family_of(v.payer)))
               ) order by v.oldest_at, v.payer)
          from (select * from visible order by oldest_at, payer offset v_page * 30 limit 30) v
      ), '[]'::jsonb)
    )
  );
end;
$$;


grant execute on function app.my_booking_pay_state(app.actor, uuid) to authenticated;
grant execute on function api.my_booking_pay_state(uuid) to authenticated;
