-- Roles and powers (spec 0004, build step 3).
-- The owner gives each helper only the powers he chooses. Every power is
-- checked inside the database by app.require_power, from the actor's member
-- row and live power rows, never from the session token. Nobody, the owner
-- included, passes a payments or cash check on their own money.

-- ---------------------------------------------------------------------------
-- 1. Helper powers
-- ---------------------------------------------------------------------------
create table public.helper_powers (
  id                   uuid primary key default gen_random_uuid(),
  club_id              uuid not null references public.clubs (id) on delete restrict,
  member_id            uuid not null references public.club_members (id) on delete restrict,
  power                text not null,
  -- Empty when the system granted it.
  granted_by_person_id uuid references public.people (id) on delete restrict,
  revoked_at           timestamptz,
  revoked_by_person_id uuid references public.people (id) on delete restrict,
  created_at           timestamptz not null default now(),
  constraint helper_powers_power_check
    check (power in ('bookings', 'games', 'payments', 'cash', 'players', 'team')),
  constraint helper_powers_revoked_check
    check (revoked_by_person_id is null or revoked_at is not null)
);
alter table public.helper_powers enable row level security;
revoke all on public.helper_powers from anon, authenticated;

-- One live row per helper per power.
create unique index helper_powers_live_key
  on public.helper_powers (member_id, power)
  where revoked_at is null;
create index helper_powers_member_idx on public.helper_powers (member_id);
create index helper_powers_club_idx on public.helper_powers (club_id);
create index helper_powers_granted_by_idx on public.helper_powers (granted_by_person_id);
create index helper_powers_revoked_by_idx on public.helper_powers (revoked_by_person_id);

-- A power row is never deleted: revoking sets revoked_at instead.
create trigger helper_powers_no_delete
  before delete on public.helper_powers
  for each row execute function app.reject_change();
create trigger helper_powers_no_truncate
  before truncate on public.helper_powers
  for each statement execute function app.reject_change();

-- ---------------------------------------------------------------------------
-- 2. Role changes (add only)
-- ---------------------------------------------------------------------------
create table public.role_changes (
  id              uuid primary key default gen_random_uuid(),
  club_id         uuid not null references public.clubs (id) on delete restrict,
  member_id       uuid not null references public.club_members (id) on delete restrict,
  old_role        text not null,
  new_role        text not null,
  actor_kind      text not null,
  actor_person_id uuid references public.people (id) on delete restrict,
  created_at      timestamptz not null default now(),
  constraint role_changes_old_role_check check (old_role in ('owner', 'helper', 'player')),
  constraint role_changes_new_role_check check (new_role in ('owner', 'helper', 'player')),
  constraint role_changes_differs_check check (old_role <> new_role),
  constraint role_changes_actor_kind_check check (actor_kind in ('person', 'system')),
  constraint role_changes_actor_check
    check ((actor_kind = 'system') = (actor_person_id is null))
);
alter table public.role_changes enable row level security;
revoke all on public.role_changes from anon, authenticated;

create index role_changes_member_idx on public.role_changes (member_id);
create index role_changes_club_idx on public.role_changes (club_id);
create index role_changes_actor_person_idx on public.role_changes (actor_person_id);

create trigger role_changes_no_change
  before update or delete on public.role_changes
  for each row execute function app.reject_change();
create trigger role_changes_no_truncate
  before truncate on public.role_changes
  for each statement execute function app.reject_change();

-- ---------------------------------------------------------------------------
-- 3. Who is acting
-- ---------------------------------------------------------------------------
-- The person actor behind the caller's session, for every wrapper granted to
-- authenticated. A gone session or a sign in with no person yet (unfinished)
-- gives not_signed_in.
create function app.current_actor()
returns app.actor
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  if auth.uid() is null or not app.session_alive() then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  select id into v_person from public.people where auth_user_id = auth.uid();
  if v_person is null then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  return row('person', v_person)::app.actor;
end;
$$;

-- The actor's member row in the club, or a row of nulls.
create function app.actor_member(p_actor app.actor, p_club_id uuid)
returns public.club_members
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
begin
  if p_actor.kind = 'person' then
    select * into v_member
      from public.club_members
     where club_id = p_club_id and person_id = p_actor.person_id;
  end if;
  return v_member;
end;
$$;

-- Passes for an active owner of the club and for the system.
create function app.require_owner(p_actor app.actor, p_club_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
begin
  if p_actor.kind = 'system' then
    return;
  end if;
  v_member := app.actor_member(p_actor, p_club_id);
  if v_member.id is null or v_member.role <> 'owner' or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
end;
$$;

-- The one permission check every feature calls. A payments or cash check
-- must name whose money it is, and refuses the actor's own money, also for
-- the owner.
create function app.require_power(
  p_actor             app.actor,
  p_club_id           uuid,
  p_power             text,
  p_subject_person_id uuid default null
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member public.club_members;
begin
  -- 1. The system passes.
  if p_actor.kind = 'system' then
    return;
  end if;

  if p_power is null
     or p_power not in ('bookings', 'games', 'payments', 'cash', 'players', 'team') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  -- 2. Only an active member of the club.
  v_member := app.actor_member(p_actor, p_club_id);
  if v_member.id is null or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  -- 3. Nobody handles their own money.
  if p_power in ('payments', 'cash') then
    if p_subject_person_id is null then
      raise exception using errcode = 'P0001', message = 'invalid_input';
    end if;
    if app.resolve_person(p_subject_person_id) = p_actor.person_id
       or app.resolve_person(app.payer_for(p_subject_person_id)) = p_actor.person_id then
      raise exception using errcode = 'P0001', message = 'own_payment_not_allowed';
    end if;
  end if;

  -- 4. The owner passes.
  if v_member.role = 'owner' then
    return;
  end if;

  -- 5. A helper passes with that power live.
  if v_member.role = 'helper'
     and exists (
       select 1 from public.helper_powers
        where member_id = v_member.id and power = p_power and revoked_at is null
     ) then
    return;
  end if;

  -- 6. Everyone else.
  raise exception using errcode = 'P0001', message = 'not_allowed';
end;
$$;

-- Revokes every live power of a member. Returns how many were revoked.
create function app.revoke_all_powers(p_actor app.actor, p_member_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.helper_powers
     set revoked_at = now(),
         revoked_by_person_id = p_actor.person_id
   where member_id = p_member_id
     and revoked_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Roles
-- ---------------------------------------------------------------------------
create function app.set_role(
  p_actor      app.actor,
  p_request_id uuid,
  p_member_id  uuid,
  p_role       text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_member public.club_members;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'set_role');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_member from public.club_members where id = p_member_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'member_not_found';
  end if;

  perform app.require_owner(p_actor, v_member.club_id);

  if v_member.role = 'owner' then
    raise exception using errcode = 'P0001', message = 'owner_role_fixed';
  end if;
  if v_member.member_kind <> 'account' or v_member.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  if p_role is null or p_role not in ('player', 'helper') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  if v_member.role = p_role then
    return app.save_request(
      p_request_id, p_actor, 'set_role',
      jsonb_build_object('member_id', v_member.id, 'role', p_role, 'changed', false)
    );
  end if;

  update public.club_members set role = p_role where id = v_member.id;
  insert into public.role_changes
    (club_id, member_id, old_role, new_role, actor_kind, actor_person_id)
  values
    (v_member.club_id, v_member.id, v_member.role, p_role, p_actor.kind, p_actor.person_id);

  if p_role = 'player' then
    perform app.revoke_all_powers(p_actor, v_member.id);
  end if;

  return app.save_request(
    p_request_id, p_actor, 'set_role',
    jsonb_build_object('member_id', v_member.id, 'role', p_role, 'changed', true)
  );
end;
$$;

create function app.set_helper_powers(
  p_actor      app.actor,
  p_request_id uuid,
  p_member_id  uuid,
  p_powers     text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_member public.club_members;
  v_wanted text[];
  v_live   text[];
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'set_helper_powers');
  if v_result is not null then
    return v_result;
  end if;

  select * into v_member from public.club_members where id = p_member_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'member_not_found';
  end if;

  perform app.require_owner(p_actor, v_member.club_id);

  if v_member.role <> 'helper' then
    raise exception using errcode = 'P0001', message = 'not_a_helper';
  end if;
  if p_powers is null
     or exists (
       select 1 from unnest(p_powers) as p (power)
        where p.power is null
           or p.power not in ('bookings', 'games', 'payments', 'cash', 'players', 'team')
     ) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  select coalesce(array_agg(distinct p.power order by p.power), '{}')
    into v_wanted
    from unnest(p_powers) as p (power);

  update public.helper_powers
     set revoked_at = now(),
         revoked_by_person_id = p_actor.person_id
   where member_id = v_member.id
     and revoked_at is null
     and power <> all (v_wanted);

  insert into public.helper_powers (club_id, member_id, power, granted_by_person_id)
  select v_member.club_id, v_member.id, w.power, p_actor.person_id
    from unnest(v_wanted) as w (power)
   where not exists (
     select 1 from public.helper_powers h
      where h.member_id = v_member.id and h.power = w.power and h.revoked_at is null
   );

  select coalesce(array_agg(power order by power), '{}')
    into v_live
    from public.helper_powers
   where member_id = v_member.id and revoked_at is null;

  return app.save_request(
    p_request_id, p_actor, 'set_helper_powers',
    jsonb_build_object('member_id', v_member.id, 'powers', to_jsonb(v_live))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Moving a person's phone (inner helper, no grant)
-- ---------------------------------------------------------------------------
-- Sets a new phone on the person and deletes their old sign in, so every
-- session on the lost phone ends at once. The person then signs in with the
-- new number and takes over their record (spec 0004, AC-8).
create function app.move_phone_core(p_actor app.actor, p_person_id uuid, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person   public.people;
  v_old_auth uuid;
  v_old_last text;
begin
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  -- The lock order: phone locks in text order, then the person row.
  select phone into v_old_last from public.people where id = p_person_id;
  if v_old_last is not null and v_old_last < p_phone then
    perform app.lock_phone(v_old_last);
    perform app.lock_phone(p_phone);
  elsif v_old_last is not null and v_old_last > p_phone then
    perform app.lock_phone(p_phone);
    perform app.lock_phone(v_old_last);
  else
    perform app.lock_phone(p_phone);
  end if;

  select * into v_person from public.people where id = p_person_id for update;
  if not found or v_person.merged_into_id is not null or v_person.removed_at is not null then
    raise exception using errcode = 'P0001', message = 'person_not_found';
  end if;

  if exists (select 1 from public.people where phone = p_phone and id <> v_person.id) then
    raise exception using errcode = 'P0001', message = 'phone_in_use';
  end if;

  v_old_auth := v_person.auth_user_id;
  update public.people
     set auth_user_id = null,
         phone = p_phone
   where id = v_person.id;

  if v_old_auth is not null then
    -- Its sessions and refresh tokens go with it.
    delete from auth.users where id = v_old_auth;
  end if;

  return jsonb_build_object(
    'person_id', v_person.id,
    'old_last4', case when v_person.phone is null then null else right(v_person.phone, 4) end,
    'new_last4', right(p_phone, 4)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The owner, set only by the secret key script
-- ---------------------------------------------------------------------------
create function app.system_set_owner(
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
  elsif v_member.member_kind <> 'account' or v_member.status not in ('active', 'blocked') then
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

-- ---------------------------------------------------------------------------
-- 7. Reads for the players screens (server only, secret key)
-- ---------------------------------------------------------------------------
-- 50 a page, ordered by the name key then the member id (the cursor). A
-- search of 1 to 4 digits matches the end of the phone, anything else the
-- name. Only the last 4 digits ever leave this function.
create function app.list_players(
  p_club_id          uuid,
  p_search           text,
  p_after_key        text,
  p_after_member_id  uuid,
  p_except_member_id uuid,
  p_limit            integer
)
returns table (
  member_id    uuid,
  person_id    uuid,
  display_name text,
  name_key     text,
  last4        text,
  member_kind  text,
  role         text,
  status       text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits boolean := v_search ~ '^[0-9]{1,4}$';
  v_like   text;
begin
  if v_search is not null and not v_digits then
    v_like := '%' || replace(replace(replace(app.name_key(v_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
  select m.id,
         m.person_id,
         m.display_name,
         app.name_key(m.display_name),
         right(p.phone, 4),
         m.member_kind,
         m.role,
         m.status
    from public.club_members m
    join public.people p on p.id = m.person_id
   where m.club_id = p_club_id
     and m.status <> 'merged'
     and m.id is distinct from p_except_member_id
     and (
       v_search is null
       or (v_digits and right(p.phone, char_length(v_search)) = v_search)
       or (not v_digits and app.name_key(m.display_name) like v_like)
     )
     and (
       p_after_key is null
       or (app.name_key(m.display_name), m.id) > (p_after_key, p_after_member_id)
     )
   order by app.name_key(m.display_name), m.id
   limit least(greatest(coalesce(p_limit, 50), 1), 100);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Wrappers
-- ---------------------------------------------------------------------------
create function api.set_role(request_id uuid, member_id uuid, role text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.set_role(app.current_actor(), request_id, member_id, role);
$$;

create function api.set_helper_powers(request_id uuid, member_id uuid, powers text[])
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.set_helper_powers(app.current_actor(), request_id, member_id, powers);
$$;

create function api.system_set_owner(
  request_id   uuid,
  club_id      uuid,
  phone        text,
  display_name text
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.system_set_owner(app.system_actor(), request_id, club_id, phone, display_name);
$$;

create function api.system_list_players(
  club_id          uuid,
  search           text default null,
  after_key        text default null,
  after_member_id  uuid default null,
  except_member_id uuid default null,
  max_rows         integer default 50
)
returns table (
  member_id    uuid,
  person_id    uuid,
  display_name text,
  name_key     text,
  last4        text,
  member_kind  text,
  role         text,
  status       text
)
language sql
security invoker
set search_path = ''
as $$
  select * from app.list_players(
    club_id, search, after_key, after_member_id, except_member_id, max_rows
  );
$$;

-- ---------------------------------------------------------------------------
-- 9. Grants
-- ---------------------------------------------------------------------------
grant execute on function app.current_actor() to authenticated;
grant execute on function app.set_role(app.actor, uuid, uuid, text) to authenticated;
grant execute on function app.set_helper_powers(app.actor, uuid, uuid, text[]) to authenticated;
grant execute on function api.set_role(uuid, uuid, text) to authenticated;
grant execute on function api.set_helper_powers(uuid, uuid, text[]) to authenticated;

grant execute on function app.system_set_owner(app.actor, uuid, uuid, text, text) to service_role;
grant execute on function api.system_set_owner(uuid, uuid, text, text) to service_role;
grant execute on function app.list_players(uuid, text, text, uuid, uuid, integer) to service_role;
grant execute on function api.system_list_players(uuid, text, text, uuid, uuid, integer) to service_role;
