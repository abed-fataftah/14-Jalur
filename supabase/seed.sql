-- Local seed (spec 0002, AC-18). Loaded by `pnpm db:reset` after the
-- migrations. Local data only: never run a reset against a cloud project.
-- Money rows are made by calling the app helpers with a system actor, never
-- by direct inserts, so credit is applied the normal way.

-- The two phones are the fixed local test numbers from supabase/config.jsonc.
insert into public.people (id, full_name, phone) values
  ('00000000-0000-4000-8000-0000000000a1', 'Seed Owner', '+60123456701'),
  ('00000000-0000-4000-8000-0000000000a2', 'Seed Player', '+60123456702');

-- A guest brought by the player: no phone, and the player pays for them.
insert into public.people (id, full_name, responsible_person_id) values
  ('00000000-0000-4000-8000-0000000000a3', 'Seed Guest', '00000000-0000-4000-8000-0000000000a2');

insert into public.club_members (club_id, person_id, role, member_kind, display_name) values
  ('00000000-0000-4000-8000-000000000014', '00000000-0000-4000-8000-0000000000a1', 'owner', 'account', 'Owner'),
  ('00000000-0000-4000-8000-000000000014', '00000000-0000-4000-8000-0000000000a2', 'player', 'account', 'Player'),
  ('00000000-0000-4000-8000-000000000014', '00000000-0000-4000-8000-0000000000a3', 'player', 'guest', 'Guest');

insert into public.fields (id, club_id, name, address) values
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-000000000014',
   'Seed Field', 'Petaling');

-- One game a week from now at 21:00 club time: 7 a side, 2-3-1, 14 players, RM 15.
-- The spot roles below are the layout app.spot_roles gives for 2-3-1.
insert into public.games
  (id, club_id, field_id, starts_at, players_per_side, formation, price_sen, player_limit)
values
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000014',
   '00000000-0000-4000-8000-0000000000f1',
   (date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') + interval '7 days 21 hours')
     at time zone 'Asia/Kuala_Lumpur',
   7, '2-3-1', 1500, 14);

insert into public.spots (club_id, game_id, slot_no, role)
select '00000000-0000-4000-8000-000000000014',
       '00000000-0000-4000-8000-0000000000b1',
       n,
       case (n - 1) % 7
         when 0 then 'keeper'
         when 1 then 'defender'
         when 2 then 'defender'
         when 6 then 'forward'
         else 'midfielder'
       end
  from generate_series(1, 14) as n;

-- The owner, the player and the player's guest each hold a spot.
insert into public.bookings (id, club_id, game_id, spot_id, person_id, booked_by_person_id)
select b.id, s.club_id, s.game_id, s.id, b.person_id, b.booked_by
  from (values
    ('00000000-0000-4000-8000-0000000000c1'::uuid, 1, '00000000-0000-4000-8000-0000000000a1'::uuid, '00000000-0000-4000-8000-0000000000a1'::uuid),
    ('00000000-0000-4000-8000-0000000000c2'::uuid, 4, '00000000-0000-4000-8000-0000000000a2'::uuid, '00000000-0000-4000-8000-0000000000a2'::uuid),
    ('00000000-0000-4000-8000-0000000000c3'::uuid, 5, '00000000-0000-4000-8000-0000000000a3'::uuid, '00000000-0000-4000-8000-0000000000a2'::uuid)
  ) as b (id, slot_no, person_id, booked_by)
  join public.spots s
    on s.game_id = '00000000-0000-4000-8000-0000000000b1' and s.slot_no = b.slot_no;

-- One charge per booking. The guest's charge lands on the player. Then the
-- player sends RM 20 by transfer: it covers one of the player's two charges
-- in full and part of the other, so the seed shows a paid, a part paid and
-- an unpaid booking.
do $$
declare
  v_club uuid := '00000000-0000-4000-8000-000000000014';
  v_booking record;
begin
  for v_booking in
    select id, person_id from public.bookings where game_id = '00000000-0000-4000-8000-0000000000b1' order by id
  loop
    perform app.add_charge(
      app.system_actor(), v_club, v_booking.person_id, 'social', 'booking', 1500, v_booking.id
    );
  end loop;

  perform app.record_payment(
    app.system_actor(), v_club, '00000000-0000-4000-8000-0000000000a2', 'in', 'transfer', 2000
  );
end;
$$;

-- Notice templates (spec 0009): fake Twilio Content ids so every send path,
-- log mode included, finds its template. Real ids are set by hand per
-- environment (docs/setup/environments.md).
insert into public.notice_templates (kind, locale, content_sid)
select t.kind, 'en', 'HX' || md5('seed-template-' || t.kind)
  from unnest(array[
    'booking_received', 'booking_received_pay', 'booking_moved', 'booking_removed',
    'game_changed', 'game_cancelled', 'game_reminder', 'next_game_open',
    'receipt_approved', 'receipt_rejected', 'hold_expired', 'payment_overdue',
    'block_warning', 'unpaid_reminder', 'waitlist_offer', 'waitlist_rush',
    'waitlist_withdrawn', 'waitlist_removed', 'waitlist_not_filled',
    'handover_offered', 'handover_answered', 'late_drop_refilled', 'no_show_marked',
    'game_stopped', 'refund_sent', 'moved_to_waitlist', 'booking_received_until',
    'booking_received_pay_until', 'game_reminder_free', 'game_changed_until',
    'game_cancelled_credit', 'booking_removed_owes'
  ]) as t(kind)
on conflict (kind, locale) do nothing;
