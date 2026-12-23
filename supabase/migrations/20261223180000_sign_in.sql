-- Sign in (spec 0004, build step 1).
-- Phone sign in through Supabase Auth, then one api action that makes or
-- claims the person and their club member row. Display names are compared by
-- one key that ignores capitals, accents and extra spaces. Every wrapper
-- granted to authenticated checks that the token's session still exists.

-- ---------------------------------------------------------------------------
-- 1. New columns
-- ---------------------------------------------------------------------------
alter table public.clubs
  add column allowed_phone_countries text[] not null default '{MY}',
  add constraint clubs_allowed_phone_countries_check check (
    cardinality(allowed_phone_countries) > 0
    and 'MY' = any (allowed_phone_countries)
    and array_to_string(allowed_phone_countries, ',') ~ '^[A-Z]{2}(,[A-Z]{2})*$'
  );

alter table public.club_members
  add column favourite_position text,
  add constraint club_members_favourite_position_check check (
    favourite_position in ('keeper', 'defender', 'midfielder', 'forward', 'any')
  );

-- ---------------------------------------------------------------------------
-- 2. Display names
-- ---------------------------------------------------------------------------
create extension if not exists unaccent with schema extensions;

-- The key two display names are compared by: ends trimmed, runs of spaces
-- made one, accents removed, lower case. The dictionary is named so the
-- function does not depend on the search path and can be immutable.
create function app.name_key(p_name text)
returns text
language sql
immutable
parallel safe
security definer
set search_path = ''
as $$
  select lower(
    extensions.unaccent(
      'extensions.unaccent'::regdictionary,
      btrim(regexp_replace(p_name, '\s+', ' ', 'g'))
    )
  );
$$;

-- Tidies a display name and checks it: 1 to 40 characters from letters,
-- digits, spaces, dots, dashes and apostrophes. Every function that writes a
-- display name calls this.
create function app.clean_display_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if char_length(v_name) not between 1 and 40
     or v_name !~ '^[[:alpha:][:digit:] .''-]+$' then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;
  return v_name;
end;
$$;

-- The unique name rule of spec 0002, now by name_key.
drop index public.club_members_display_name_key;
create unique index club_members_display_name_key
  on public.club_members (club_id, app.name_key(display_name))
  where member_kind in ('account', 'managed') and status in ('active', 'blocked');

-- True when another real member of the club already uses this name.
create function app.display_name_taken(p_club_id uuid, p_name text, p_except_member_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.club_members m
     where m.club_id = p_club_id
       and app.name_key(m.display_name) = app.name_key(p_name)
       and m.member_kind in ('account', 'managed')
       and m.status in ('active', 'blocked')
       and m.id is distinct from p_except_member_id
  );
$$;

-- The first free name of the name plus " 2", " 3" and so on, cut short when
-- needed to fit 40 characters.
create function app.suggest_display_name(p_club_id uuid, p_name text, p_except_member_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_n         integer := 2;
  v_suffix    text;
  v_candidate text;
begin
  loop
    v_suffix := ' ' || v_n;
    v_candidate := rtrim(left(p_name, 40 - char_length(v_suffix))) || v_suffix;
    exit when not app.display_name_taken(p_club_id, v_candidate, p_except_member_id);
    v_n := v_n + 1;
  end loop;
  return v_candidate;
end;
$$;

-- Refuses a taken name with display_name_taken and a free suggestion in the
-- error's detail.
create function app.require_free_display_name(p_club_id uuid, p_name text, p_except_member_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if app.display_name_taken(p_club_id, p_name, p_except_member_id) then
    raise exception using
      errcode = 'P0001',
      message = 'display_name_taken',
      detail = app.suggest_display_name(p_club_id, p_name, p_except_member_id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Small helpers
-- ---------------------------------------------------------------------------
-- Supabase Auth stores a phone without the "+". people.phone keeps it.
create function app.e164_from_auth(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when nullif(btrim(p_phone), '') is null then null
    else '+' || ltrim(btrim(p_phone), '+')
  end;
$$;

-- The fixed seeded club. Used only where spec 0001's club order reaches the
-- setting (there is no record or membership yet, as at sign up).
create function app.default_club_id()
returns uuid
language sql
immutable
set search_path = ''
as $$
  select '00000000-0000-4000-8000-000000000014'::uuid;
$$;

-- The first lock of the lock order shared by sign up, merges and phone
-- moves: one lock per phone number, taken in text order by the caller.
create function app.lock_phone(p_phone text)
returns void
language sql
security definer
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('phone:' || p_phone, 0));
$$;

-- ---------------------------------------------------------------------------
-- 4. Live sessions
-- ---------------------------------------------------------------------------
-- A token lives for an hour, but its session row goes the moment the person
-- signs out or their sign in is deleted. Checking the row makes both take
-- effect at once.
create function app.session_exists(p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_session_id is not null
     and exists (select 1 from auth.sessions s where s.id = p_session_id);
$$;

-- True when the caller's token names a session that still exists. Every
-- api wrapper granted to authenticated raises not_signed_in when it is false.
create function app.session_alive()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_raw text := auth.jwt() ->> 'session_id';
begin
  if v_raw is null or v_raw !~ '^[0-9a-fA-F-]{36}$' then
    return false;
  end if;
  return app.session_exists(v_raw::uuid);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Sign up: make or claim the person behind a proven phone
-- ---------------------------------------------------------------------------
create function app.complete_sign_up(
  p_auth_user_id       uuid,
  p_request_id         uuid,
  p_display_name       text,
  p_favourite_position text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_logged   public.request_log;
  v_club     uuid := app.default_club_id();
  v_name     text;
  v_position text := coalesce(p_favourite_position, 'any');
  v_auth     record;
  v_phone    text;
  v_person   public.people;
  v_member   public.club_members;
  v_claimed  boolean := false;
begin
  if p_request_id is null then
    raise exception using errcode = 'P0001', message = 'request_id_missing';
  end if;
  if p_auth_user_id is null then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;

  -- 1. A repeat returns the stored result. There is no person actor before
  -- the first call, so the stored actor is the person it made or claimed.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_logged from public.request_log where request_id = p_request_id;
  if found then
    if v_logged.action <> 'complete_sign_up'
       or not exists (
         select 1 from public.people
          where id = v_logged.actor_person_id and auth_user_id = p_auth_user_id
       ) then
      raise exception using errcode = 'P0001', message = 'request_id_reused';
    end if;
    return v_logged.result;
  end if;

  v_name := app.clean_display_name(p_display_name);
  if v_position not in ('keeper', 'defender', 'midfielder', 'forward', 'any') then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  -- 2. The sign in, read from Auth, never from the browser. Only a confirmed
  -- phone can make or claim a person.
  select u.phone, u.phone_confirmed_at into v_auth
    from auth.users u
   where u.id = p_auth_user_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  v_phone := app.e164_from_auth(v_auth.phone);
  if v_phone is null or v_auth.phone_confirmed_at is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  -- 3. The lock order: the phone first, then the person row.
  perform app.lock_phone(v_phone);

  select * into v_person
    from public.people
   where auth_user_id = p_auth_user_id
     for update;

  if found then
    -- 5. A person already has this sign in (another tab got there first).
    select * into v_member
      from public.club_members
     where club_id = v_club and person_id = v_person.id;
    if not found then
      perform app.require_free_display_name(v_club, v_name, null);
      insert into public.club_members
        (club_id, person_id, role, member_kind, display_name, status, favourite_position)
      values
        (v_club, v_person.id, 'player', 'account', v_name, 'active', v_position)
      returning * into v_member;
    end if;
  else
    -- 6. A record with this phone and no sign in: take it over.
    select * into v_person
      from public.people
     where phone = v_phone
       and auth_user_id is null
       and merged_into_id is null
       and removed_at is null
       for update;

    if found then
      v_claimed := true;
      select * into v_member
        from public.club_members
       where club_id = v_club and person_id = v_person.id
         for update;

      if found and v_member.status = 'removed' then
        raise exception using errcode = 'P0001', message = 'account_unavailable';
      end if;

      update public.people
         set auth_user_id = p_auth_user_id,
             responsible_person_id = null
       where id = v_person.id
      returning * into v_person;

      if v_member.id is not null then
        perform app.require_free_display_name(v_club, v_name, v_member.id);
        update public.club_members
           set member_kind = 'account',
               display_name = v_name,
               favourite_position = v_position
         where id = v_member.id
        returning * into v_member;
      else
        perform app.require_free_display_name(v_club, v_name, null);
        insert into public.club_members
          (club_id, person_id, role, member_kind, display_name, status, favourite_position)
        values
          (v_club, v_person.id, 'player', 'account', v_name, 'active', v_position)
        returning * into v_member;
      end if;
    else
      -- 7. A new person. Another record holding this phone (with a sign in
      -- of its own, or merged away) means the phone cannot be used here.
      if exists (select 1 from public.people where phone = v_phone) then
        raise exception using errcode = 'P0001', message = 'account_unavailable';
      end if;

      perform app.require_free_display_name(v_club, v_name, null);
      insert into public.people (full_name, phone, auth_user_id)
      values (v_name, v_phone, p_auth_user_id)
      returning * into v_person;

      insert into public.club_members
        (club_id, person_id, role, member_kind, display_name, status, favourite_position)
      values
        (v_club, v_person.id, 'player', 'account', v_name, 'active', v_position)
      returning * into v_member;
    end if;
  end if;

  return app.save_request(
    p_request_id,
    row('person', v_person.id)::app.actor,
    'complete_sign_up',
    jsonb_build_object(
      'status', 'ready',
      'person_id', v_person.id,
      'member_id', v_member.id,
      'claimed', v_claimed
    )
  );
exception
  -- Two sign ups racing past the name check meet the unique index here.
  when unique_violation then
    if sqlerrm like '%club_members_display_name_key%' then
      raise exception using
        errcode = 'P0001',
        message = 'display_name_taken',
        detail = app.suggest_display_name(v_club, v_name, v_member.id);
    end if;
    raise;
end;
$$;

-- The one wrapper that builds no person actor: the person may not exist yet.
create function api.complete_sign_up(
  request_id         uuid,
  display_name       text,
  favourite_position text default 'any'
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.session_alive() then
    raise exception using errcode = 'P0001', message = 'not_signed_in';
  end if;
  return app.complete_sign_up(auth.uid(), request_id, display_name, favourite_position);
end;
$$;

-- The same live session check for the server, which reads with the secret key.
create function api.system_session_alive(session_id uuid)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select app.session_exists(session_id);
$$;

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
-- The name key sits in an index on club_members, so whoever writes that table
-- must be able to run it.
grant execute on function app.name_key(text) to authenticated, service_role;

grant execute on function app.session_alive() to authenticated;
grant execute on function app.complete_sign_up(uuid, uuid, text, text) to authenticated;
grant execute on function api.complete_sign_up(uuid, text, text) to authenticated;

grant execute on function app.session_exists(uuid) to service_role;
grant execute on function api.system_session_alive(uuid) to service_role;
