-- Spec 0010, build step 3: yes and no in WhatsApp. The inbound webhook, after
-- Twilio's signature check, passes on the sender's number, the button they
-- tapped and the waiting place it names. Every outcome is returned as data and
-- stored, refusals included, so a tap delivered twice reads the same answer.

create function app.answer_waitlist(
  p_actor app.actor, p_request_id uuid, p_phone text, p_answer text, p_entry_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result   jsonb;
  v_person   public.people;
  v_waiter   public.people;
  v_entry    public.waitlist_entries;
  v_game     public.games;
  v_club     public.clubs;
  v_member   public.club_members;
  v_spot     public.spots;
  v_now      timestamptz;
  v_who      app.actor;
  v_answer   text;
  v_booked   jsonb;
  v_values   jsonb;
  v_mine     boolean := false;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_request_id is null or p_answer is null or p_answer not in ('yes', 'no') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  -- Read by the message alone: the number may belong to someone else by the
  -- time Twilio delivers the same tap again.
  select r.result into v_result
    from public.request_log r
   where r.request_id = p_request_id and r.action = 'answer_waitlist';
  if v_result is not null then
    return v_result;
  end if;

  select * into v_person
    from public.people p
   where p.phone = p_phone and p.merged_into_id is null and p.removed_at is null;
  v_who := case
    when v_person.id is null then app.system_actor()
    else row('person', v_person.id)::app.actor
  end;

  select * into v_entry from public.waitlist_entries where id = p_entry_id;
  if v_person.id is not null and v_entry.id is not null then
    v_game := app.lock_game(v_entry.game_id);
    v_now := clock_timestamp();
    select * into v_entry from public.waitlist_entries where id = p_entry_id for update;
    -- Theirs, or of someone with no phone they answer for (AC-12).
    select * into v_waiter from public.people where id = v_entry.person_id;
    v_mine := v_waiter.id = v_person.id
      or (
        v_waiter.phone is null
        and v_waiter.responsible_person_id is not null
        and app.resolve_person(v_waiter.responsible_person_id) = v_person.id
      );
  end if;

  if not v_mine then
    v_game := null;
    v_answer := 'not_waiting';
  elsif v_game.status <> 'open' then
    v_answer := 'game_cancelled';
  elsif v_game.starts_at <= v_now then
    v_answer := 'game_started';
  elsif v_entry.status = 'booked' or exists (
    select 1 from public.bookings b
     where b.game_id = v_game.id and b.person_id = v_entry.person_id and b.status = 'active'
  ) then
    v_answer := 'already_booked';
  elsif v_entry.status <> 'waiting' then
    v_answer := 'not_waiting';
  elsif p_answer = 'no' then
    perform app.pass_waiting(v_entry.id, 'passed', 'whatsapp', v_now);
    perform app.signal_game(v_game.id);
    perform app.record_activity(
      v_who, v_game.club_id, 'waitlist_left', p_request_id, v_game.id, null, null, null, null,
      jsonb_build_object('entry_id', v_entry.id), jsonb_build_object('status', 'passed'),
      null, array[v_entry.person_id]
    );
    perform app.fill_waitlist(v_game.id);
    v_answer := 'passed';
  else
    select * into v_member
      from public.club_members m
     where m.club_id = v_game.club_id and m.person_id = v_entry.person_id;
    if app.is_pay_blocked(v_game.club_id, app.payer_for(v_entry.person_id)) then
      v_answer := 'payment_overdue';
    elsif v_member.id is null or v_member.status <> 'active' then
      v_answer := 'cannot_book';
    else
      -- The spot held for them, unless keepers hold it from them by now, else
      -- the spot spec 0006 AC-3 would pick.
      select s.* into v_spot
        from public.waitlist_offers o
        join public.spots s on s.id = o.spot_id
       where o.entry_id = v_entry.id
         and o.status = 'live'
         and s.status = 'open'
         and not app.spot_held(s.id)
         and not app.keeper_held(v_game, s, v_member.favourite_position, v_now);
      if v_spot.id is null then
        v_spot := app.takeable_spot(v_game, v_member.favourite_position, v_now);
      end if;
      if v_spot.id is null then
        v_answer := 'spot_gone';
      else
        begin
          v_booked := app.book_person(
            v_who, v_game, v_spot, v_entry.person_id, p_request_id, 'whatsapp'
          );
          v_answer := 'booked';
        exception when sqlstate 'P0001' then
          v_booked := null;
          v_answer := 'cannot_book';
        end;
        if v_booked is not null then
          perform app.fill_waitlist(v_game.id);
        end if;
      end if;
    end if;
  end if;

  select n."values" into v_values
    from public.notices n where n.id = app.try_uuid(v_booked ->> 'notice_id');
  select * into v_club from public.clubs where id = v_game.club_id;

  return app.save_request(
    p_request_id, v_who, 'answer_waitlist',
    jsonb_build_object(
      'result', v_answer,
      'locale', coalesce(v_person.locale, 'en'),
      'game_id', v_game.id,
      'booking_id', v_booked -> 'booking_id',
      'notice_id', v_booked -> 'notice_id',
      'values', v_values,
      'club_time_zone', v_club.time_zone,
      'currency', v_club.currency
    )
  );
end;
$$;

create function api.system_answer_waitlist(
  request_id uuid, phone text, answer text, entry_id uuid
)
returns jsonb
language sql
set search_path = ''
as $$
  select app.answer_waitlist(app.system_actor(), request_id, phone, answer, entry_id);
$$;

grant execute on function app.answer_waitlist(app.actor, uuid, text, text, uuid) to service_role;
grant execute on function api.system_answer_waitlist(uuid, text, text, uuid) to service_role;
