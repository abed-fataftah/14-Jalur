-- Spec 0011 AC-16: a parent who paid for two children sees what came back
-- for each of them once. notify_game_stopped looked up the released money
-- only for the person whose charge changed, so a child's notice, which
-- reaches the parent, said "Nothing else changes." while the parent's money
-- came back. Now each notice carries what came back on its own booking to
-- whoever reads it: the person when they have a phone, else their
-- responsible person (the routing of app.notify). Someone who paid for
-- another adult (Ali for Abu) is still not told: no notice reaches them.
-- The rest is unchanged, copied from 20261229200000_cancel_rules_messages.sql.
-- Same signature, so the grants stay.

-- game_stopped to each person whose charge a stop changed (AC-16): their
-- new amount, and what came back on that booking to the notice's reader.
create or replace function app.notify_game_stopped(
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
  v_reader uuid;
begin
  for v_change in
    select (x.e ->> 'booking_id')::uuid as booking_id,
           (x.e ->> 'person_id')::uuid as person_id,
           (x.e ->> 'amount_sen')::integer as amount_sen
      from jsonb_array_elements(coalesce(p_result -> 'changes', '[]'::jsonb)) x (e)
  loop
    select app.resolve_person(case when p.phone is not null then p.id
                                   else p.responsible_person_id end)
      into v_reader
      from public.people p
     where p.id = v_change.person_id;

    perform app.notify(
      p_actor, p_game.club_id, 'game_stopped', v_change.person_id, p_game.id,
      v_change.booking_id, null, p_activity_id,
      v_values || jsonb_build_object(
        'price_sen', v_change.amount_sen,
        'stop_price_sen', p_game.stopped_price_sen,
        'credit_sen', coalesce((
          select sum((r.e ->> 'released_sen')::bigint)
            from jsonb_array_elements(coalesce(p_result -> 'released', '[]'::jsonb)) r (e)
           where (r.e ->> 'booking_id')::uuid = v_change.booking_id
             and app.resolve_person((r.e ->> 'sender_person_id')::uuid) = v_reader
        ), 0)
      ),
      'game_stopped:' || p_activity_id::text || ':' || v_change.person_id::text,
      false
    );
  end loop;
end;
$$;
