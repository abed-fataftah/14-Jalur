-- Merges (spec 0004, build step 5).
-- Two records of the same person join into the one kept. Every changed value
-- is listed in person_merges.moved ({table, id, column, from, to}), so the
-- owner can undo it. Money rows are never touched: the family sums of spec
-- 0002 join them, and credit is applied after.

-- Adds one change to the list. Pure.
create function app.moved_entry(
  p_table  text,
  p_id     uuid,
  p_column text,
  p_from   text,
  p_to     text
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'table', p_table, 'id', p_id, 'column', p_column, 'from', p_from, 'to', p_to
  );
$$;

-- Takes the phone locks of the lock order, in text order.
create function app.lock_phones(p_phones text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phone text;
begin
  for v_phone in
    select distinct p from unnest(p_phones) as p where p is not null order by p
  loop
    perform app.lock_phone(v_phone);
  end loop;
end;
$$;

-- The club an actor acts for: the owner's club, else their first membership.
create function app.actor_club(p_actor app.actor)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_actor.kind = 'system' then app.default_club_id()
    else (
      select club_id from public.club_members
       where person_id = p_actor.person_id
       order by (role = 'owner') desc, created_at
       limit 1
    )
  end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Merge
-- ---------------------------------------------------------------------------
create function app.merge_people(
  p_actor           app.actor,
  p_request_id      uuid,
  p_keep_person_id  uuid,
  p_merge_person_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result  jsonb;
  v_club    uuid := app.actor_club(p_actor);
  v_actor_m public.club_members;
  v_keep    public.people;
  v_lose    public.people;
  v_keep_m  public.club_members;
  v_lose_m  public.club_members;
  v_moved   jsonb := '[]'::jsonb;
  v_row     record;
  v_game    uuid;
  v_merge   uuid;
  v_club_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'merge_people');
  if v_result is not null then
    return v_result;
  end if;

  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_power(p_actor, v_club, 'players');

  if p_keep_person_id is null or p_merge_person_id is null
     or p_keep_person_id = p_merge_person_id then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;

  -- 1. The lock order: both phones, then both people in id order.
  perform app.lock_phones(array(
    select phone from public.people where id in (p_keep_person_id, p_merge_person_id)
  ));
  perform 1 from public.people
   where id in (p_keep_person_id, p_merge_person_id)
   order by id
     for update;

  select * into v_keep from public.people where id = p_keep_person_id;
  select * into v_lose from public.people where id = p_merge_person_id;
  if v_keep.id is null or v_lose.id is null then
    raise exception using errcode = 'P0001', message = 'person_not_found';
  end if;

  -- 2. What can be merged at all.
  if v_keep.merged_into_id is not null or v_keep.removed_at is not null
     or v_lose.merged_into_id is not null or v_lose.removed_at is not null then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;
  select * into v_keep_m from public.club_members
   where club_id = v_club and person_id = v_keep.id for update;
  select * into v_lose_m from public.club_members
   where club_id = v_club and person_id = v_lose.id for update;
  if v_keep_m.id is null or v_lose_m.id is null then
    raise exception using errcode = 'P0001', message = 'not_a_member';
  end if;
  if v_lose_m.role <> 'player' or v_keep_m.role = 'helper'
     or v_lose_m.status not in ('active', 'blocked')
     or v_keep_m.status not in ('active', 'blocked') then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;
  -- The one level rule for responsible links.
  if v_keep.responsible_person_id is not null
     and exists (select 1 from public.people where responsible_person_id = v_lose.id) then
    raise exception using errcode = 'P0001', message = 'merge_not_allowed';
  end if;

  -- 3. A helper merges players' records only, never their own or their
  -- guests', and never one holding credit.
  v_actor_m := app.actor_member(p_actor, v_club);
  if v_actor_m.role = 'helper' then
    if v_keep_m.role <> 'player'
       or v_lose_m.role <> 'player'
       or v_keep.id = p_actor.person_id
       or v_lose.id = p_actor.person_id
       or (v_keep.responsible_person_id is not null
           and app.resolve_person(v_keep.responsible_person_id) = p_actor.person_id)
       or (v_lose.responsible_person_id is not null
           and app.resolve_person(v_lose.responsible_person_id) = p_actor.person_id)
       or (select b.credit_sen from app.balance(v_club, v_lose.id) b) > 0 then
      raise exception using errcode = 'P0001', message = 'not_allowed';
    end if;
  end if;

  -- 4. Two sign ins cannot become one.
  if v_keep.auth_user_id is not null and v_lose.auth_user_id is not null then
    raise exception using errcode = 'P0001', message = 'merge_two_accounts';
  end if;

  -- 5. One person cannot hold two spots in one game.
  select a.game_id into v_game
    from public.bookings a
    join public.bookings b on b.game_id = a.game_id
   where a.person_id = v_lose.id and a.status = 'active'
     and b.person_id = v_keep.id and b.status = 'active'
   limit 1;
  if v_game is not null then
    raise exception using errcode = 'P0001', message = 'merge_booking_clash', detail = v_game::text;
  end if;

  -- 6. Repoint what points at the merged record.
  for v_row in select id from public.bookings where person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bookings', v_row.id, 'person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bookings set person_id = v_keep.id where person_id = v_lose.id;

  for v_row in select id from public.bookings where booked_by_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('bookings', v_row.id, 'booked_by_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.bookings set booked_by_person_id = v_keep.id where booked_by_person_id = v_lose.id;

  for v_row in select id from public.people where responsible_person_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('people', v_row.id, 'responsible_person_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.people set responsible_person_id = v_keep.id where responsible_person_id = v_lose.id;

  for v_row in select id from public.people where merged_into_id = v_lose.id order by id loop
    v_moved := v_moved || app.moved_entry('people', v_row.id, 'merged_into_id', v_lose.id::text, v_keep.id::text);
  end loop;
  update public.people set merged_into_id = v_keep.id where merged_into_id = v_lose.id;

  -- 7. Identity, in separate steps so the unique rules hold at every step:
  -- first empty the merged record, then fill the kept one.
  v_moved := v_moved
    || app.moved_entry('people', v_lose.id, 'phone', v_lose.phone, null)
    || app.moved_entry('people', v_lose.id, 'auth_user_id', v_lose.auth_user_id::text, null);
  update public.people set phone = null, auth_user_id = null where id = v_lose.id;

  if v_lose.auth_user_id is not null then
    v_moved := v_moved
      || app.moved_entry('people', v_keep.id, 'phone', v_keep.phone, v_lose.phone)
      || app.moved_entry('people', v_keep.id, 'auth_user_id', null, v_lose.auth_user_id::text);
    update public.people
       set phone = v_lose.phone, auth_user_id = v_lose.auth_user_id
     where id = v_keep.id;

    if v_keep_m.member_kind <> 'account' then
      v_moved := v_moved || app.moved_entry('club_members', v_keep_m.id, 'member_kind', v_keep_m.member_kind, 'account');
      update public.club_members set member_kind = 'account' where id = v_keep_m.id;
    end if;
    if v_keep.responsible_person_id is not null then
      v_moved := v_moved || app.moved_entry('people', v_keep.id, 'responsible_person_id', v_keep.responsible_person_id::text, null);
      update public.people set responsible_person_id = null where id = v_keep.id;
    end if;
  elsif v_keep.phone is null and v_lose.phone is not null then
    v_moved := v_moved || app.moved_entry('people', v_keep.id, 'phone', null, v_lose.phone);
    update public.people set phone = v_lose.phone where id = v_keep.id;
  end if;

  -- 8. A block on either record stays on the kept one.
  if v_lose_m.status = 'blocked' and v_keep_m.status <> 'blocked' then
    v_moved := v_moved || app.moved_entry('club_members', v_keep_m.id, 'status', v_keep_m.status, 'blocked');
    update public.club_members set status = 'blocked' where id = v_keep_m.id;
  end if;

  -- 9. The merged record now points at the kept one.
  v_moved := v_moved
    || app.moved_entry('people', v_lose.id, 'merged_into_id', null, v_keep.id::text)
    || app.moved_entry('club_members', v_lose_m.id, 'status', v_lose_m.status, 'merged');
  update public.people set merged_into_id = v_keep.id where id = v_lose.id;
  update public.club_members set status = 'merged' where id = v_lose_m.id;

  -- 10. The record of it.
  insert into public.person_merges
    (loser_person_id, winner_person_id, moved, actor_kind, actor_person_id)
  values
    (v_lose.id, v_keep.id, v_moved, p_actor.kind, p_actor.person_id)
  returning id into v_merge;

  -- 11. The kept record's balance now includes the merged one's money.
  for v_club_id in
    select distinct club_id from public.club_members
     where person_id in (v_keep.id, v_lose.id)
  loop
    perform app.lock_club_money(v_club_id);
    perform app.apply_credit(p_actor, v_club_id, v_keep.id);
  end loop;

  return app.save_request(
    p_request_id, p_actor, 'merge_people',
    jsonb_build_object('merge_id', v_merge)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Undo (owner only)
-- ---------------------------------------------------------------------------
create function app.undo_merge(p_actor app.actor, p_request_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result  jsonb;
  v_club    uuid := app.actor_club(p_actor);
  v_merge   public.person_merges;
  v_keep    public.people;
  v_lose    public.people;
  v_entry   jsonb;
  v_auth    text;
  v_phone   text;
  v_club_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'undo_merge');
  if v_result is not null then
    return v_result;
  end if;

  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  select * into v_merge from public.person_merges where id = p_merge_id for update;
  if not found or v_merge.undone_at is not null then
    raise exception using errcode = 'P0001', message = 'merge_not_found';
  end if;

  -- The lock order: every phone the undo touches, then both people.
  perform app.lock_phones(array(
    select e ->> 'from' from jsonb_array_elements(v_merge.moved) e where e ->> 'column' = 'phone'
    union
    select e ->> 'to' from jsonb_array_elements(v_merge.moved) e where e ->> 'column' = 'phone'
  ));
  perform 1 from public.people
   where id in (v_merge.winner_person_id, v_merge.loser_person_id)
   order by id
     for update;
  select * into v_keep from public.people where id = v_merge.winner_person_id;
  select * into v_lose from public.people where id = v_merge.loser_person_id;

  if v_keep.merged_into_id is not null then
    raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
  end if;

  -- A sign in to move back must still exist with the phone it had.
  v_auth := (
    select e ->> 'from' from jsonb_array_elements(v_merge.moved) e
     where e ->> 'table' = 'people' and (e ->> 'id')::uuid = v_lose.id
       and e ->> 'column' = 'auth_user_id'
  );
  if v_auth is not null then
    v_phone := (
      select e ->> 'from' from jsonb_array_elements(v_merge.moved) e
       where e ->> 'table' = 'people' and (e ->> 'id')::uuid = v_lose.id
         and e ->> 'column' = 'phone'
    );
    if not exists (
      select 1 from auth.users u
       where u.id = v_auth::uuid
         and app.e164_from_auth(u.phone) is not distinct from v_phone
    ) or v_keep.auth_user_id is distinct from v_auth::uuid then
      raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
    end if;
  end if;

  -- Put every value back, newest first. A unique rule broken on the way
  -- (phone, sign in, display name, one booking per game) blocks the undo.
  begin
    for v_entry in
      select e from jsonb_array_elements(v_merge.moved) with ordinality as x (e, n)
       order by n desc
    loop
      if v_entry ->> 'table' not in ('bookings', 'people', 'club_members') then
        raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
      end if;
      execute format(
        'update public.%I set %I = %L where id = %L',
        v_entry ->> 'table', v_entry ->> 'column', v_entry ->> 'from', v_entry ->> 'id'
      );
    end loop;
  exception
    when unique_violation or check_violation then
      raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
  end;

  update public.person_merges set undone_at = now() where id = v_merge.id;

  for v_club_id in
    select distinct club_id from public.club_members
     where person_id in (v_keep.id, v_lose.id)
  loop
    perform app.lock_club_money(v_club_id);
    perform app.apply_credit(p_actor, v_club_id, v_keep.id);
    perform app.apply_credit(p_actor, v_club_id, v_lose.id);
  end loop;

  return app.save_request(
    p_request_id, p_actor, 'undo_merge',
    jsonb_build_object('merge_id', v_merge.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Wrappers and grants
-- ---------------------------------------------------------------------------
create function api.merge_people(request_id uuid, keep_person_id uuid, merge_person_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.merge_people(app.current_actor(), request_id, keep_person_id, merge_person_id);
$$;

create function api.undo_merge(request_id uuid, merge_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.undo_merge(app.current_actor(), request_id, merge_id);
$$;

grant execute on function app.merge_people(app.actor, uuid, uuid, uuid) to authenticated;
grant execute on function app.undo_merge(app.actor, uuid, uuid) to authenticated;
grant execute on function api.merge_people(uuid, uuid, uuid) to authenticated;
grant execute on function api.undo_merge(uuid, uuid) to authenticated;
