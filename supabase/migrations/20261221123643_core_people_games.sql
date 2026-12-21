-- Core people and games (spec 0002, build step 1).
-- The club, people and their club membership, fields, games, spots and
-- bookings. Every table has row level security on with no rule, and no
-- browser role can touch it. Lists of allowed values are text columns with
-- a named check, so a later slice can widen a list by replacing the check.

-- ---------------------------------------------------------------------------
-- 1. Clubs
-- ---------------------------------------------------------------------------
create table public.clubs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  slug       text not null,
  time_zone  text not null default 'Asia/Kuala_Lumpur',
  currency   text not null default 'MYR',
  created_at timestamptz not null default now(),
  constraint clubs_slug_key unique (slug),
  constraint clubs_currency_check check (currency ~ '^[A-Z]{3}$')
);
alter table public.clubs enable row level security;
revoke all on public.clubs from anon, authenticated;

-- The one club. The app finds it through the DEFAULT_CLUB_ID setting.
insert into public.clubs (id, name, slug)
values ('00000000-0000-4000-8000-000000000014', '14 Jalur', '14-jalur');

-- ---------------------------------------------------------------------------
-- 2. People (global: a person belongs to no club)
-- ---------------------------------------------------------------------------
create table public.people (
  id                    uuid primary key default gen_random_uuid(),
  full_name             text,
  phone                 text,
  auth_user_id          uuid references auth.users (id) on delete set null,
  -- Whose balance this person's charges land on (a host or an account holder).
  responsible_person_id uuid references public.people (id) on delete restrict,
  -- Set on the loser of a merge. Always points at a person who is not merged.
  merged_into_id        uuid references public.people (id) on delete restrict,
  locale                text not null default 'en',
  -- Set when the person asked to be deleted.
  removed_at            timestamptz,
  created_at            timestamptz not null default now(),
  constraint people_phone_key unique (phone),
  constraint people_auth_user_id_key unique (auth_user_id),
  constraint people_full_name_check check (char_length(full_name) between 1 and 80),
  constraint people_phone_check check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  constraint people_responsible_person_id_check check (responsible_person_id <> id),
  constraint people_merged_into_id_check check (merged_into_id <> id),
  constraint people_removed_at_check check ((removed_at is null) = (full_name is not null)),
  -- A merged or removed person has no phone and no sign in.
  constraint people_gone_check check (
    (merged_into_id is null and removed_at is null)
    or (phone is null and auth_user_id is null)
  )
);
alter table public.people enable row level security;
revoke all on public.people from anon, authenticated;

create index people_responsible_person_idx on public.people (responsible_person_id);
create index people_merged_into_idx on public.people (merged_into_id);

-- Keeps the responsible link one level deep: a person who has a responsible
-- person cannot be responsible for anyone, and the other way round.
create function app.check_responsible_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.responsible_person_id is null then
    return new;
  end if;

  if exists (
       select 1 from public.people
        where id = new.responsible_person_id
          and responsible_person_id is not null
     )
     or exists (
       select 1 from public.people where responsible_person_id = new.id
     ) then
    raise exception using errcode = 'P0001', message = 'invalid_input';
  end if;

  return new;
end;
$$;

create trigger people_responsible_link
  before insert or update of responsible_person_id on public.people
  for each row execute function app.check_responsible_link();

-- The two links the foundation tables were waiting for.
alter table public.request_log
  add constraint request_log_actor_person_id_fkey
  foreign key (actor_person_id) references public.people (id) on delete restrict;
create index request_log_actor_person_idx on public.request_log (actor_person_id);

alter table public.pending_uploads
  add constraint pending_uploads_person_id_fkey
  foreign key (person_id) references public.people (id) on delete restrict;

-- ---------------------------------------------------------------------------
-- 3. Club members: one row per person per club
-- ---------------------------------------------------------------------------
-- account: a player in their own right. managed: a saved profile under an
-- account holder. guest: brought by a host. walk_up: added at the field by
-- an admin with a name only.
create table public.club_members (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete restrict,
  person_id    uuid not null references public.people (id) on delete restrict,
  role         text not null default 'player',
  member_kind  text not null,
  display_name text not null,
  status       text not null default 'active',
  created_at   timestamptz not null default now(),
  constraint club_members_club_person_key unique (club_id, person_id),
  constraint club_members_role_check check (role in ('owner', 'helper', 'player')),
  constraint club_members_member_kind_check
    check (member_kind in ('account', 'managed', 'guest', 'walk_up')),
  constraint club_members_display_name_check
    check (char_length(display_name) between 1 and 40),
  constraint club_members_status_check
    check (status in ('active', 'blocked', 'merged', 'removed'))
);
alter table public.club_members enable row level security;
revoke all on public.club_members from anon, authenticated;

create index club_members_person_idx on public.club_members (person_id);

-- Names are unique within a club, ignoring capitals, for real members.
-- Guests and walk ups may repeat a name.
create unique index club_members_display_name_key
  on public.club_members (club_id, lower(display_name))
  where member_kind in ('account', 'managed') and status in ('active', 'blocked');

-- One owner per club.
create unique index club_members_owner_key
  on public.club_members (club_id)
  where role = 'owner';

-- ---------------------------------------------------------------------------
-- 4. Fields
-- ---------------------------------------------------------------------------
create table public.fields (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs (id) on delete restrict,
  name        text not null,
  address     text,
  map_url     text,
  archived_at timestamptz,
  created_at  timestamptz not null default now()
);
alter table public.fields enable row level security;
revoke all on public.fields from anon, authenticated;

create index fields_club_idx on public.fields (club_id);
create unique index fields_name_key
  on public.fields (club_id, lower(name))
  where archived_at is null;

-- ---------------------------------------------------------------------------
-- 5. Games
-- ---------------------------------------------------------------------------
-- The number of open spots of a game always equals player_limit. Feature 6
-- owns the function that creates and changes spots and keeps this true.
create table public.games (
  id               uuid primary key default gen_random_uuid(),
  club_id          uuid not null references public.clubs (id) on delete restrict,
  field_id         uuid not null references public.fields (id) on delete restrict,
  starts_at        timestamptz not null,
  duration_minutes integer not null default 90,
  players_per_side integer not null,
  price_sen        integer not null,
  player_limit     integer not null,
  field_cost_sen   integer,
  positions_matter boolean not null default true,
  status           text not null default 'open',
  created_at       timestamptz not null default now(),
  constraint games_duration_minutes_check check (duration_minutes between 1 and 600),
  constraint games_players_per_side_check check (players_per_side between 3 and 11),
  constraint games_price_sen_check check (price_sen >= 0),
  constraint games_player_limit_check check (player_limit > 0),
  constraint games_field_cost_sen_check check (field_cost_sen >= 0),
  constraint games_status_check check (status in ('open', 'cancelled', 'closed'))
);
alter table public.games enable row level security;
revoke all on public.games from anon, authenticated;

create index games_club_starts_idx on public.games (club_id, starts_at);
create index games_field_idx on public.games (field_id);

-- ---------------------------------------------------------------------------
-- 6. Spots
-- ---------------------------------------------------------------------------
-- No side is stored, because teams are picked on the day. A spot is closed,
-- never deleted, when the limit drops.
create table public.spots (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete restrict,
  game_id    uuid not null references public.games (id) on delete restrict,
  slot_no    integer not null,
  role       text not null,
  -- The spot's own price. Empty means the game's price.
  price_sen  integer,
  status     text not null default 'open',
  created_at timestamptz not null default now(),
  constraint spots_game_slot_key unique (game_id, slot_no),
  -- Needed so a booking can prove its spot belongs to its game.
  constraint spots_id_game_key unique (id, game_id),
  constraint spots_slot_no_check check (slot_no >= 1),
  constraint spots_role_check
    check (role in ('keeper', 'defender', 'midfielder', 'forward', 'any')),
  constraint spots_price_sen_check check (price_sen >= 0),
  constraint spots_status_check check (status in ('open', 'closed'))
);
alter table public.spots enable row level security;
revoke all on public.spots from anon, authenticated;

create index spots_club_idx on public.spots (club_id);

-- ---------------------------------------------------------------------------
-- 7. Bookings
-- ---------------------------------------------------------------------------
create table public.bookings (
  id                  uuid primary key default gen_random_uuid(),
  club_id             uuid not null references public.clubs (id) on delete restrict,
  game_id             uuid not null,
  spot_id             uuid not null,
  -- Who plays.
  person_id           uuid not null references public.people (id) on delete restrict,
  -- Empty when the system did it.
  booked_by_person_id uuid references public.people (id) on delete restrict,
  status              text not null default 'active',
  ended_at            timestamptz,
  created_at          timestamptz not null default now(),
  -- A booking's spot always belongs to the booking's game.
  constraint bookings_spot_game_fkey
    foreign key (spot_id, game_id) references public.spots (id, game_id) on delete restrict,
  constraint bookings_status_check check (status in ('active', 'cancelled', 'removed')),
  constraint bookings_ended_at_check check ((status = 'active') = (ended_at is null))
);
alter table public.bookings enable row level security;
revoke all on public.bookings from anon, authenticated;

-- A spot can never hold two active bookings. The database itself refuses the
-- second one, also when two arrive at the same moment.
create unique index bookings_active_spot_key
  on public.bookings (spot_id)
  where status = 'active';

-- A person can never hold two active bookings in the same game.
create unique index bookings_active_game_person_key
  on public.bookings (game_id, person_id)
  where status = 'active';

create index bookings_club_idx on public.bookings (club_id);
create index bookings_spot_game_idx on public.bookings (spot_id, game_id);
create index bookings_game_idx on public.bookings (game_id);
create index bookings_person_idx on public.bookings (person_id);
create index bookings_booked_by_person_idx on public.bookings (booked_by_person_id);
