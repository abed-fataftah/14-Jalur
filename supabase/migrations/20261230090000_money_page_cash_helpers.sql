-- Spec 0011 AC-22, AC-23: a helper with only the cash power refunds cash on a
-- player's money page, so that page's read must let them in. Until now
-- person_money took its subject from app.money_subject, which asks for the
-- payments power. money_subject also guards the pay screen and payment
-- writes, so it stays as it is: the money page read gets its own check that
-- takes payments or cash. The rest of person_money is unchanged, copied from
-- 20261229170000_cancel_rules_cancel_refund_edit.sql.

-- Whose money the money page shows: the caller when no person is named or it
-- is the caller, else a member the caller holds payments or cash over.
create function app.money_view_subject(p_actor app.actor, p_club_id uuid, p_person_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  if p_person_id is null or p_person_id = p_actor.person_id then
    return p_actor.person_id;
  end if;
  if not exists (select 1 from public.people where id = p_person_id) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  v_person := app.resolve_person(p_person_id);
  if v_person = p_actor.person_id then
    return v_person;
  end if;
  if not exists (
       select 1 from public.club_members m where m.club_id = p_club_id and m.person_id = v_person
     )
     or not (app.has_power(p_actor, p_club_id, 'payments', v_person)
             or app.has_power(p_actor, p_club_id, 'cash', v_person)) then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  return v_person;
end;
$$;

create or replace function app.person_money(p_actor app.actor, p_person_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_club    uuid := app.require_active_club(p_actor);
  v_person  uuid;
  v_balance record;
begin
  v_person := app.money_view_subject(p_actor, v_club, p_person_id);
  select * into v_balance from app.balance(v_club, v_person);

  return jsonb_build_object(
    'person_id', v_person,
    'display_name', app.activity_name(v_club, v_person),
    'is_self', v_person = p_actor.person_id,
    'can_record_cash', v_person <> p_actor.person_id
                       and app.has_power(p_actor, v_club, 'cash', v_person),
    'owed_sen', v_balance.owed_sen,
    'credit_sen', v_balance.credit_sen,
    -- Spec 0011 AC-22, AC-24: what can be paid back, and who may do it.
    'refundable_sen', app.refundable_sen(v_club, v_person),
    'can_refund_transfer', v_person <> p_actor.person_id
                           and app.has_power(p_actor, v_club, 'payments', v_person),
    'can_refund_cash', v_person <> p_actor.person_id
                       and app.is_cash_holder(v_club, p_actor.person_id)
                       and app.has_power(p_actor, v_club, 'cash', v_person),
    'open_charges', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'charge_id', cs.charge_id,
               'booking_id', cs.booking_id,
               'kind', cs.kind,
               'pot', cs.pot,
               'amount_sen', cs.amount_sen,
               'open_sen', cs.open_sen,
               'created_at', c.created_at,
               'starts_at', g.starts_at,
               'field_name', f.name,
               'booking_active', b.status = 'active',
               'for_name', case when app.resolve_person(cs.person_id) <> v_person
                                then app.activity_name(v_club, cs.person_id) end
             )) order by c.created_at, c.id)
        from public.charge_states cs
        join public.charges c on c.id = cs.charge_id
        left join public.bookings b on b.id = cs.booking_id
        left join public.games g on g.id = b.game_id
        left join public.fields f on f.id = g.field_id
       where cs.club_id = v_club
         and cs.open_sen > 0
         and cs.payer_person_id in (select app.family_of(v_person))
    ), '[]'::jsonb),
    'proofs', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'proof_id', pp.id,
               'version', pp.version,
               'status', pp.status,
               'method', pp.method,
               'claimed_amount_sen', pp.claimed_amount_sen,
               'approved_amount_sen', app.proof_payment_amount(pp.id),
               'reject_reason', pp.reject_reason,
               'created_at', pp.created_at,
               'can_withdraw', pp.status = 'sent' and (
                 app.resolve_person(pp.person_id) = p_actor.person_id
                 or app.resolve_person(pp.uploaded_by_person_id) = p_actor.person_id
               ),
               'targets', app.targets_view(v_club, pp.person_id, app.proof_targets_json(pp.id))
             )) order by pp.created_at desc, pp.id desc)
        from (
          select * from public.payment_proofs x
           where x.club_id = v_club
             and x.person_id in (select app.family_of(v_person))
           order by x.created_at desc, x.id desc
           limit 30
        ) pp
    ), '[]'::jsonb),
    'paid_for_me', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'payer_name', app.activity_name(v_club, p.payer_person_id),
               'amount_sen', a.amount_sen,
               'starts_at', g.starts_at,
               'at', a.created_at
             )) order by a.created_at desc, a.id desc)
        from (
          select a.*
            from public.allocations a
            join public.charges c on c.id = a.charge_id
            join public.payments p on p.id = a.payment_id
           where a.club_id = v_club
             and c.payer_person_id in (select app.family_of(v_person))
             and p.payer_person_id not in (select app.family_of(v_person))
             and a.reverses_allocation_id is null
             and not exists (select 1 from public.allocations r where r.reverses_allocation_id = a.id)
           order by a.created_at desc, a.id desc
           limit 30
        ) a
        join public.payments p on p.id = a.payment_id
        join public.charges c on c.id = a.charge_id
        left join public.bookings b on b.id = c.booking_id
        left join public.games g on g.id = b.game_id
    ), '[]'::jsonb)
  );
end;
$$;
