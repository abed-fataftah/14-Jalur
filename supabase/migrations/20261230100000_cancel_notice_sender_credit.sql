-- Spec 0011 AC-15: a parent who paid for two children sees what came back,
-- once, on their own notice. notify_game_cancelled looked up the released
-- money only for people holding a booking, so a sender with no booking of
-- their own (the parent, or Ali paying for Abu) was told nothing of it: each
-- child's notice reaches the parent with no amount. Now every such sender
-- gets their own game_cancelled notice with the total, before the waiting
-- notices, whose dedupe key it shares. The rest is unchanged, copied from
-- 20261229170000_cancel_rules_cancel_refund_edit.sql. Same signature, so the
-- grants stay.

-- Everyone booked, every late dropper whose charge the cancel reversed,
-- every sender whose money came back, and everyone who was waiting. A person
-- whose own payment came back hears how much (p_released, from
-- set_booking_charges); someone else's payment is not mentioned.
create or replace function app.notify_game_cancelled(
  p_actor       app.actor,
  p_game        public.games,
  p_activity_id uuid,
  p_waiting     uuid[] default '{}'::uuid[],
  p_released    jsonb default '[]'::jsonb,
  p_reversed    uuid[] default '{}'::uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person  uuid;
  v_booking public.bookings;
  v_values  jsonb := app.notice_game_values(p_game);
  v_credit  bigint;
begin
  for v_person in
    with replaced as (
      update public.notices n
         set whatsapp_status = 'replaced', status_at = now()
       where n.game_id = p_game.id
         and n.whatsapp_status = 'waiting'
         and n.kind <> 'hold_expired'
      returning n.person_id
    )
    select distinct r.person_id from replaced r
  loop
    perform app.signal_person(v_person);
  end loop;

  for v_booking in
    select * from public.bookings b
     where b.game_id = p_game.id
       and (b.status = 'active' or b.id = any (coalesce(p_reversed, '{}'::uuid[])))
     order by b.created_at, b.id
  loop
    v_credit := app.released_for(p_released, app.resolve_person(v_booking.person_id));
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_booking.person_id,
      p_game.id, v_booking.id, null, p_activity_id,
      v_values || case when v_credit > 0
                       then jsonb_build_object('credit_sen', v_credit)
                       else '{}'::jsonb end,
      'game_cancelled:' || p_game.id::text || ':' || v_booking.person_id::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;

  -- A sender with no booking told above (a parent who paid for children)
  -- hears the total on their own notice.
  for v_person in
    select distinct (x.e ->> 'sender_person_id')::uuid
      from jsonb_array_elements(coalesce(p_released, '[]'::jsonb)) x (e)
     where x.e ->> 'sender_person_id' is not null
       and not exists (
         select 1 from public.bookings b
          where b.game_id = p_game.id
            and (b.status = 'active' or b.id = any (coalesce(p_reversed, '{}'::uuid[])))
            and app.resolve_person(b.person_id) = (x.e ->> 'sender_person_id')::uuid
       )
     order by 1
  loop
    v_credit := app.released_for(p_released, v_person);
    continue when v_credit <= 0;
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_person,
      p_game.id, null, null, p_activity_id,
      v_values || jsonb_build_object('credit_sen', v_credit),
      'game_cancelled:' || p_game.id::text || ':' || v_person::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;

  -- Everyone who was waiting (spec 0010 AC-22).
  foreach v_person in array p_waiting loop
    perform app.notify(
      p_actor, p_game.club_id, 'game_cancelled', v_person,
      p_game.id, null, null, p_activity_id,
      v_values,
      'game_cancelled:' || p_game.id::text || ':' || v_person::text,
      app.kickoff_soon(p_game.starts_at)
    );
  end loop;
end;
$$;
