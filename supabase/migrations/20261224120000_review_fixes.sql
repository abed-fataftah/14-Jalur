-- Fixes from the review of spec 0004 (docs/reviews/2026-12-24-feat-phone-sign-in-roles.md).
-- 1. app.system_set_owner takes a club lock first, so two first runs for one
--    club wait in turn: the second sees the owner and moves the phone (AC-11),
--    instead of failing on the one owner index. It also refuses a blocked
--    member, who could not act as owner.
-- 2. app.undo_merge puts a value back only when it still holds what the merge
--    set, and never leaves a sign in on a person whose phone no longer matches
--    it. Either case gives merge_undo_blocked (AC-17).

create or replace function app.system_set_owner(
  p_actor        app.actor,
  p_request_id   uuid,
  p_club_id      uuid,
  p_phone        text,
  p_display_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_name   text;
  v_owner  public.club_members;
  v_person public.people;
  v_member public.club_members;
  v_old    text;
begin
  if p_actor.kind is distinct from 'system' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'system_set_owner');
  if v_result is not null then
    return v_result;
  end if;

  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  v_name := app.clean_display_name(p_display_name);
  if not exists (select 1 from public.clubs where id = p_club_id) then
    raise exception using errcode = 'P0001', message = 'club_not_found';
  end if;

  -- One run at a time per club, so two first runs cannot both make an owner.
  perform pg_advisory_xact_lock(hashtextextended('owner:' || p_club_id::text, 0));

  select * into v_owner
    from public.club_members
   where club_id = p_club_id and role = 'owner'
     for update;

  -- The club has an owner: the same phone changes nothing, a new phone
  -- moves the owner's account the way a lost phone is moved.
  if found then
    select * into v_person from public.people where id = v_owner.person_id;
    if v_person.phone = p_phone then
      return app.save_request(
        p_request_id, p_actor, 'system_set_owner',
        jsonb_build_object('status', 'no_change', 'person_id', v_person.id, 'member_id', v_owner.id)
      );
    end if;
    return app.save_request(
      p_request_id, p_actor, 'system_set_owner',
      jsonb_build_object('status', 'owner_moved', 'member_id', v_owner.id)
        || app.move_phone_core(p_actor, v_person.id, p_phone)
    );
  end if;

  -- No owner yet: the person with that phone, or a new pending record.
  perform app.lock_phone(p_phone);
  select * into v_person from public.people where phone = p_phone for update;

  if not found then
    perform app.require_free_display_name(p_club_id, v_name, null);
    insert into public.people (full_name, phone)
    values (v_name, p_phone)
    returning * into v_person;
  elsif v_person.merged_into_id is not null or v_person.removed_at is not null then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select * into v_member
    from public.club_members
   where club_id = p_club_id and person_id = v_person.id
     for update;

  if not found then
    perform app.require_free_display_name(p_club_id, v_name, null);
    insert into public.club_members (club_id, person_id, role, member_kind, display_name, status)
    values (p_club_id, v_person.id, 'player', 'account', v_name, 'active')
    returning * into v_member;
  -- A blocked member could not act as owner (app.require_owner needs active).
  elsif v_member.member_kind <> 'account' or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  v_old := v_member.role;
  update public.club_members set role = 'owner' where id = v_member.id;
  perform app.revoke_all_powers(p_actor, v_member.id);
  insert into public.role_changes
    (club_id, member_id, old_role, new_role, actor_kind, actor_person_id)
  values
    (p_club_id, v_member.id, v_old, 'owner', p_actor.kind, p_actor.person_id);

  return app.save_request(
    p_request_id, p_actor, 'system_set_owner',
    jsonb_build_object('status', 'owner_set', 'person_id', v_person.id, 'member_id', v_member.id)
  );
end;
$$;

create or replace function app.undo_merge(p_actor app.actor, p_request_id uuid, p_merge_id uuid)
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
  v_current text;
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
      -- A value changed again since the merge is not the merge's to put back.
      execute format(
        'select %I::text from public.%I where id = %L',
        v_entry ->> 'column', v_entry ->> 'table', v_entry ->> 'id'
      ) into v_current;
      if v_current is distinct from v_entry ->> 'to' then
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

  -- A sign in gained since the merge keeps the phone it was proven with.
  if exists (
    select 1 from public.people p
      join auth.users u on u.id = p.auth_user_id
     where p.id in (v_keep.id, v_lose.id)
       and p.phone is distinct from app.e164_from_auth(u.phone)
  ) then
    raise exception using errcode = 'P0001', message = 'merge_undo_blocked';
  end if;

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
