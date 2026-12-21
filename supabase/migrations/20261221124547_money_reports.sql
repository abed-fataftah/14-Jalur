-- Money by pot (spec 0002, build step 5).
-- Social money and team money reported apart. It takes the charges of the
-- club that are not reversal rows and were made at or after from_time and
-- before to_time. Per pot:
--   charged_sen:        the sum of their amounts, leaving out reversed charges
--   settled_money_sen:  every allocation on them, made at any time, from a
--                       payment of real money
--   settled_grant_sen:  the same, from credit given by hand (method "grant")
--   open_sen:           what is still open on them
-- Credit not yet used belongs to no pot and is read from app.balance.
create function app.money_by_pot(p_club_id uuid, p_from_time timestamptz, p_to_time timestamptz)
returns table (
  pot               text,
  charged_sen       bigint,
  settled_money_sen bigint,
  settled_grant_sen bigint,
  open_sen          bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with picked as (
    select cs.charge_id, cs.pot, cs.amount_sen, cs.reversed, cs.open_sen
      from public.charge_states cs
      join public.charges c on c.id = cs.charge_id
     where cs.club_id = p_club_id
       and c.created_at >= p_from_time
       and c.created_at < p_to_time
  ),
  totals as (
    select pk.pot,
           sum(pk.amount_sen) filter (where not pk.reversed) as charged_sen,
           sum(pk.open_sen) as open_sen
      from picked pk
     group by pk.pot
  ),
  settled as (
    select pk.pot,
           sum(a.amount_sen) filter (where p.method <> 'grant') as money_sen,
           sum(a.amount_sen) filter (where p.method = 'grant') as grant_sen
      from picked pk
      join public.allocations a on a.charge_id = pk.charge_id
      join public.payments p on p.id = a.payment_id
     group by pk.pot
  )
  select pots.pot,
         coalesce(t.charged_sen, 0)::bigint,
         coalesce(s.money_sen, 0)::bigint,
         coalesce(s.grant_sen, 0)::bigint,
         coalesce(t.open_sen, 0)::bigint
    from (values ('social'), ('team')) as pots (pot)
    left join totals t on t.pot = pots.pot
    left join settled s on s.pot = pots.pot
   order by pots.pot;
$$;

create function api.system_money_by_pot(club_id uuid, from_time timestamptz, to_time timestamptz)
returns table (
  pot               text,
  charged_sen       bigint,
  settled_money_sen bigint,
  settled_grant_sen bigint,
  open_sen          bigint
)
language sql
security invoker
set search_path = ''
as $$
  select m.pot, m.charged_sen, m.settled_money_sen, m.settled_grant_sen, m.open_sen
    from app.money_by_pot(club_id, from_time, to_time) m;
$$;

-- The read wrapper runs as the caller, so the caller needs the inner read.
grant execute on function app.money_by_pot(uuid, timestamptz, timestamptz) to service_role;
grant execute on function api.system_money_by_pot(uuid, timestamptz, timestamptz) to service_role;
