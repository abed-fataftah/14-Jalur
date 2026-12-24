-- Phone numbers (spec 0004, build step 4).
-- A player changes their own number by proving the new one: Supabase Auth
-- updates auth.users.phone, and a trigger copies it to the person in the
-- same transaction. The owner moves a lost phone with app.move_phone.

-- ---------------------------------------------------------------------------
-- 1. Keep people.phone equal to the sign in's phone
-- ---------------------------------------------------------------------------
-- Supabase may write the phone column without changing it, so the function
-- compares old and new. A clash on the unique phone raises, which fails the
-- auth update itself.
create function app.sync_person_phone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.phone is distinct from old.phone then
    update public.people
       set phone = app.e164_from_auth(new.phone)
     where auth_user_id = new.id;
  end if;
  return new;
end;
$$;

create trigger sync_person_phone
  after update of phone on auth.users
  for each row execute function app.sync_person_phone();

-- ---------------------------------------------------------------------------
-- 2. The owner moves a person's account to a new number
-- ---------------------------------------------------------------------------
create function app.move_phone(
  p_actor      app.actor,
  p_request_id uuid,
  p_person_id  uuid,
  p_phone      text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_club   uuid;
  v_target public.club_members;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := app.find_request(p_request_id, p_actor, 'move_phone');
  if v_result is not null then
    return v_result;
  end if;

  -- The club the owner runs, and the target's row in it.
  select club_id into v_club
    from public.club_members
   where person_id = p_actor.person_id and role = 'owner';
  if v_club is null then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;
  perform app.require_owner(p_actor, v_club);

  select * into v_target
    from public.club_members
   where club_id = v_club and person_id = p_person_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'person_not_found';
  end if;
  -- The owner's own phone moves only through the secret key script.
  if v_target.role = 'owner' then
    raise exception using errcode = 'P0001', message = 'not_allowed';
  end if;

  return app.save_request(
    p_request_id, p_actor, 'move_phone',
    app.move_phone_core(p_actor, p_person_id, p_phone)
  );
end;
$$;

create function api.move_phone(request_id uuid, person_id uuid, phone text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app.move_phone(app.current_actor(), request_id, person_id, phone);
$$;

-- True when no person holds this phone. The server asks it before sending a
-- code for a number change.
create function app.phone_free(p_phone text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.people where phone = p_phone);
$$;

create function api.system_phone_free(phone text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select app.phone_free(phone);
$$;

grant execute on function app.move_phone(app.actor, uuid, uuid, text) to authenticated;
grant execute on function api.move_phone(uuid, uuid, text) to authenticated;
grant execute on function app.phone_free(text) to service_role;
grant execute on function api.system_phone_free(text) to service_role;
