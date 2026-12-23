# 0004. Phone sign in and roles

**Date**: 2026-12-23
**Status**: In Progress

## Summary

Players sign in with their phone number and a one time code, and on their first visit they pick a display name and a favourite position, which makes their basic player card. After that they stay signed in on that phone until they sign out. The owner is the only one who can make someone a helper, and he gives each helper only the powers he chooses (bookings, games, payments, cash, players, team). Every power is checked inside the database, and nobody, not even the owner, can approve their own payment. This feature also handles taking over a record the owner already typed in, changing a phone number, moving an account after a lost phone, and merging two records of the same person (with undo).

## Requirements

**User stories**:
- As a new player, I want to sign up with my phone and a code in under a minute, so that I can book the spot I just picked.
- As a returning player, I want to stay signed in, so that I never wait for a code again on my own phone.
- As a player the owner already added by hand, I want my sign up to take over that record, so that my games and balance stay mine.
- As a player with a new number, I want to move my account to it myself, so that I keep my history.
- As the owner, I want to give each helper only the powers I trust them with, so that a helper at the field can take cash without approving receipts.
- As the owner, I want to merge two records of the same person and undo a wrong merge, so that balances and history join without losing anything.
- As the builder, I want one permission check that every later feature calls, so that roles are never checked in more than one way.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: A new player enters a mobile number, receives a code, enters it, then enters a display name and a favourite position (default `any`). This creates one `people` row (`full_name` and `display_name` both from the name, `phone` from the proven number, `auth_user_id` set) and one `club_members` row (`account`, `player`, `active`). Their basic player card (display name and position) shows at once on the step 3 preview and on Me. The player then lands on the `next` page, with the `spot` value kept for the game page.
- **AC-2**: A signed in player stays signed in across visits until they sign out (tokens last 1 hour and refresh silently). A signed in player who already has a member row never sees step 3. Sign out ends only that device's session.
- **AC-3**: A number is accepted only when it is a valid mobile number of a country in `clubs.allowed_phone_countries` (default `{MY}`). Any other number is refused in the browser and again on the server before any code is sent (`country_not_allowed` or `invalid_phone`).
- **AC-4**: Codes follow these limits: every code request carries a Turnstile token that Supabase checks. A new code can be asked for after 60 seconds. A code lasts as long as the Twilio Verify service sets (5 minutes where Verify allows it, else its 10 minute default, the ceiling in spec 0001) and allows Twilio's 5 tries. The project sends at most 60 codes an hour. The first channel is the one in `SIGN_IN_CHANNEL`. When it is `whatsapp`, "Send by SMS instead" asks for a new code by SMS. A wrong or expired code (one message, since Supabase cannot tell them apart with Twilio Verify), too many tries, a failed send and a failed bot check each show their own message.
- **AC-5**: A person who proved their phone but has no member row yet (unfinished) can browse like a visitor. The header shows "Finish sign up", and Book or Me take them straight to step 3 with no new code. Opening `/sign-in` while unfinished shows step 3. Opening it as a person goes straight to `next`.
- **AC-6**: A display name is tidied before it is saved (ends trimmed, runs of spaces made one). It holds 1 to 40 characters from letters, digits, spaces, dots, dashes and apostrophes, and it is unique among the club's `account` and `managed` members that are `active` or `blocked`, ignoring capitals and accents ("Zul" equals "zúl"). A taken name is refused with `display_name_taken` and one suggested free name (the name plus ` 2`, ` 3` and so on).
- **AC-7**: One phone maps to at most one person, and one sign in maps to at most one person. Two step 3 submissions for the same sign in, or for two sign ins racing for the same claimable record, make or claim exactly one person. Only a sign in with a confirmed phone can make or claim a person (`not_allowed` otherwise).
- **AC-8**: Signing up with a number that is on a `people` row with no sign in (not merged, not removed) takes over that row: its `auth_user_id` is set, its games and balance stay, its member kind becomes `account`, its responsible link is cleared, and its `full_name` is left as it was. Step 3 then shows its display name filled in, and the player may keep or change it. A `blocked` member row stays blocked. A `removed` member row is refused with `account_unavailable`. If the row has no member row in the club, one is created.
- **AC-9**: A signed in player can change their number by proving the new one with a code. The new number must pass AC-3 and must not be on any other `people` row (`phone_in_use`, with a message to ask an admin to merge). After the code is accepted, `people.phone` equals the sign in's phone, in the same transaction.
- **AC-10**: Only the owner can move another person's account to a new number. One action sets the new number on the person, unlinks the old sign in and deletes it, so every session on the lost phone ends at once: every `api` wrapper and `getCaller()` treat a token whose session no longer exists as signed out, even before the token runs out. The person then signs in with the new number and takes over their record through AC-8. The move screen shows the person's name and last 4 digits and asks to confirm. The move is refused when the new number is on another record (`phone_in_use`) or when the target is the owner.
- **AC-11**: `pnpm owner:set <E.164 phone> <display name>` (secret key only) prints the phone and name and asks to confirm, then makes the person with that phone the club's owner when the club has none, creating a pending record if they have not signed up. A record found by phone must be an `account` member (or have no member row), else it is refused. A helper made owner loses their live powers. When the club already has an owner, the same phone is a no change result, and a new phone moves the owner's account the AC-10 way. Each run sends a fresh `request_id`. No app action can give or take the owner role.
- **AC-12**: Only the owner can change a role, only between `player` and `helper`, and only for an `active` `account` member. Any other caller or target gets `not_allowed`. Every change writes one add only `role_changes` row. Making a helper a player revokes all their live powers in the same step. No action lets anyone set their own role or squad place.
- **AC-13**: The owner sets each helper's powers from the six: `bookings`, `games`, `payments`, `cash`, `players`, `team`. `app.require_power` lets the owner pass every power check, lets an `active` helper pass when they hold that power live, and refuses everyone else with `not_allowed`. A helper who is `blocked`, `merged` or `removed` holds no power, but their power rows stay, so unblocking restores them.
- **AC-14**: `/admin` opens for the owner and for active helpers with at least one live power. A player sees the "Owners only" screen, and a visitor or unfinished person is sent to sign in and back. `/admin/players` opens for the owner and for helpers with the `players` power.
- **AC-15**: A `payments` or `cash` power check must name the person the money belongs to (no subject gives `invalid_input`). It is refused with `own_payment_not_allowed` when that person, or their payer, resolves to the actor. This holds for the owner too.
- **AC-16**: The owner, or a helper with `players`, can merge two records of the club into the one they keep, for any kinds. The merged record's role must be `player`, and the kept record's `player` or `owner`. A helper can merge only records whose role is `player`, never a record that is themself or one they are responsible for, and never a merged record that holds unused credit (that merge is owner only). The merge is refused when both records have a sign in (`merge_two_accounts`), when both hold an active booking in the same game (`merge_booking_clash`, naming the game), or when both ids name the same person. On success the bookings and responsible links of the merged record, and earlier merges into it, point at the kept record. The kept record keeps its display name, and stays or becomes `blocked` if either record was blocked. The merged record's member row becomes `merged`. If the merged record held the sign in, the sign in and its phone move to the kept record, which becomes an `account`. Otherwise the merged record's phone moves to the kept record when the kept record has none, and is wiped when it has one. The merged record's sign in link is always cleared. The club's money lock is taken and the kept record's credit is applied, so its balance includes the merged record's money (spec 0002 AC-5). Every change is listed in `person_merges.moved`.
- **AC-17**: The owner can undo a merge. Undo puts back every row the merge moved, plus the merged record's phone, sign in link and member status, then applies credit for both records. It is refused with `merge_undo_blocked` when the kept record has since been merged into another, when a phone, sign in or display name to restore is now held by someone else, when a sign in to move back no longer exists or its phone has changed since the merge, or when restored bookings would clash in a game. Charges and payments made after the merge stay where they are.
- **AC-18**: Lists show a player's display name and the last 4 digits of their phone. The full number shows only to the owner on one player's page and to the player on their own Me page. Logs carry the last 4 digits only.
- **AC-19**: Every new write wrapper takes a `request_id`, and a repeat with the same id returns the stored result and writes nothing. No browser role can read the new tables or run anything but the granted wrappers. `pnpm db:advisors` reports nothing, and `pnpm db:types` leaves no diff.
- **AC-20**: Sign in, Me's number section and the admin players screens work by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes, as `design-handoff/pages/sign-in.md` sets out (focus moves to each step's heading, errors are tied to their field and announced, the countdown is announced only when it ends).

## Decision

**Chosen option**: Option 1: Supabase phone sign in, a person made by an `api` action at step 3, and per helper power rows checked by one database function

Supabase Auth proves the phone (spec 0001). The person and member rows are made or claimed by one `api.complete_sign_up` action after the code. Roles stay on `club_members`, each helper's powers are rows in `helper_powers`, and every later feature asks `app.require_power` for permission, inside the database, never from the session token.

**Implementation skills**: `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `twilio-verify-send-otp` (`twilio/ai`, `.claude/skills/twilio-verify-send-otp/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`)

## Rationale

Reasoning, the options weighed and the smaller calls made while writing: see [rationale.md](rationale.md).

## Feature design

Everything here follows the architecture rules of [spec 0001](../0001-stack-architecture/index.md) and the table rules of [spec 0002](../0002-data-model/index.md): tables in `public` with row level security on and no browser access, rule functions in `app` (`security definer`, `set search_path = ''`), thin wrappers in `api` (`security invoker`), every write safe to repeat by `request_id`, named errors through `src/lib/errors.ts`.

### Data model sketch

**`clubs`** (one new column)

| Column | Type | Rule |
|---|---|---|
| `allowed_phone_countries` | `text[]` | required, default `{MY}`. Two capital letter country codes. Check: never empty and always holds `MY` |

**`club_members`** (one new column and one rebuilt index)

| Column | Type | Rule |
|---|---|---|
| `favourite_position` | `text` | optional. `keeper`, `defender`, `midfielder`, `forward` or `any` (check `club_members_favourite_position_check`) |

- The unique display name index from spec 0002 is dropped and made again on `(club_id, app.name_key(display_name))` with the same `where` (kinds `account` and `managed`, status `active` or `blocked`).
- `app.name_key(text)` is an `immutable` SQL function: trim, make runs of spaces one, remove accents with the `unaccent` extension (installed in the `extensions` schema and called with its dictionary named, so the function can be immutable), then lower case.
- `app.clean_display_name(text)` tidies (trim, one space) and checks the 1 to 40 length and the allowed characters (`^[[:alpha:][:digit:] .''-]+$`), raising `invalid_input`. Every function that writes a display name calls it. The table gets no new check, so names typed by admins in later features follow the same function.

**`helper_powers`** (new)

| Column | Type | Rule |
|---|---|---|
| `id`, `club_id`, `created_at` | | as every table (spec 0002) |
| `member_id` | `uuid` | required, references `club_members` |
| `power` | `text` | `bookings`, `games`, `payments`, `cash`, `players` or `team` (check `helper_powers_power_check`) |
| `granted_by_person_id` | `uuid` | optional, references `people`. Empty when the system granted it |
| `revoked_at` | `timestamptz` | optional |
| `revoked_by_person_id` | `uuid` | optional, references `people` |

- Unique: `(member_id, power)` where `revoked_at is null`. A power is live when `revoked_at` is null.
- Check: `revoked_by_person_id` is set only when `revoked_at` is set.
- A row is never deleted. Revoking sets `revoked_at` and `revoked_by_person_id` (the one update the functions make).
- Indexes: `(member_id)`, `(club_id)`, and the two person columns.

**`role_changes`** (new, add only)

| Column | Type | Rule |
|---|---|---|
| `id`, `club_id`, `created_at` | | as every table |
| `member_id` | `uuid` | required, references `club_members` |
| `old_role` | `text` | required, `owner`, `helper` or `player`. For a member made at the same moment as the change, `player` |
| `new_role` | `text` | required, same list, differs from `old_role` |
| `actor_kind`, `actor_person_id` | | who did it, same check as `request_log` |

- `app.reject_change()` (spec 0002) runs before update, delete and truncate, so a row is final.
- Indexes: `(member_id)`, `(club_id)`, `(actor_person_id)`.

**`person_merges`** (used, columns unchanged)

- `moved` holds one entry per changed value: `{"table", "id", "column", "from", "to"}`. It lists every repointed row and every changed column on the two people and the merged record's member row (`phone`, `auth_user_id`, `member_kind`, `responsible_person_id`, `status`), so undo can put each one back.

**`people`** (used, no change)

- `phone` stays the E.164 form with a `+`. Supabase Auth stores the phone without the `+`, so every comparison and every copy between `auth.users.phone` and `people.phone` adds or removes it in one helper, `app.e164_from_auth(text)`.

### State transitions

- **Sign in state of a visitor**: visitor, then code sent, then signed in. Signed in with a member row is a `person`. Signed in with no member row yet is `unfinished`. `unfinished` becomes `person` at step 3. Sign out returns to visitor.
- **Role** (on `club_members`): `player` to `helper` and back, by the owner only. `owner` is set only by `pnpm owner:set` and never changes in the app.
- **Helper power**: live, then revoked. A revoked row never becomes live again. Granting again adds a new row.
- **Member status**: `active` and `blocked` both ways (feature 13). `active` or `blocked` to `merged` by a merge, and back to the earlier status by undo.
- **Merge**: live (`undone_at` empty), then undone. An undone merge cannot be undone again or redone. Merging again makes a new row.

### API surface

**Server Actions, sign in** (`src/features/sign-in/actions.ts`). They call Supabase Auth through the session client (`src/lib/supabase/server.ts`), so the session cookies are set by `@supabase/ssr`.

| Action | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|
| `sendCode` | `country` (2 letters, req), `nationalNumber` (req), `channel` (`whatsapp` or `sms`, opt, default `SIGN_IN_CHANNEL`), `captchaToken` (req) | `sent`, the channel used, the masked number | visitor | `invalid_phone`, `country_not_allowed`, `too_many_tries` (with the wait in seconds), `captcha_failed`, `send_failed` |
| `verifyCode` | `phone` (E.164, req), `code` (6 digits, req) | `ready` (go to `next`) or `needs_card` | visitor with a sent code | `code_invalid` (wrong or expired), `too_many_tries` |
| `createCard` | `requestId` (req), `displayName` (req), `favouritePosition` (req) | `ready` | unfinished | `display_name_taken` (with a suggestion), `invalid_input` |
| `signOut` | none | redirect to `/` | person or unfinished | none |
| `startPhoneChange` | `country`, `nationalNumber` (req) | `sent` | person | `invalid_phone`, `country_not_allowed`, `phone_in_use`, `too_many_tries`, `send_failed` |
| `confirmPhoneChange` | `phone` (E.164), `code` (req) | `changed` | person | `code_invalid`, `phone_change_failed` |

- Numbers are parsed with `libphonenumber-js` and accepted when their type is `MOBILE` or `FIXED_LINE_OR_MOBILE` (some countries cannot tell the two apart).
- `signOut` calls `supabase.auth.signOut({ scope: 'local' })`. The default scope ends every device, which AC-2 forbids.
- `/sign-in` reads the caller first: a `person` is sent to `next`, an `unfinished` caller sees step 3.
- `sendCode` calls `supabase.auth.signInWithOtp({ phone, options: { channel, captchaToken } })`. `verifyCode` calls `supabase.auth.verifyOtp({ phone, token, type: 'sms' })`, then reads the caller to choose `ready` or `needs_card`, and sets the `locale` cookie from `people.locale` when a person exists (spec 0001).
- `startPhoneChange` first asks `isPhoneFree`, then calls `supabase.auth.updateUser({ phone })`. `confirmPhoneChange` calls `verifyOtp` with `type: 'phone_change'`. The database trigger below then copies the phone. A trigger refusal comes back from Supabase as a general error, shown as `phone_change_failed`. Supabase's own "phone already registered" error (a sign in with no person holds that number) is shown as `phone_in_use`.
- Supabase and Twilio Verify error codes are mapped to these names in one pure function, `toSignInError()`, in `src/features/sign-in/errors.ts`, with a unit test per code: the rate limit codes, the invalid or expired code, Twilio's too many attempts, the captcha failure, the phone already registered, and anything else as `send_failed`.
- When the project's hourly code limit is hit, the action logs `sign_in.hourly_limit_hit`, so a lock out shows up in the logs.

**Server Actions, players** (`src/features/players/actions.ts`). Each checks input with Zod and calls one `api` wrapper.

| Action | Wrapper | Key inputs | Key outputs | Auth (checked in `app`) | Key errors |
|---|---|---|---|---|---|
| `setRole` | `api.set_role(request_id, member_id, role)` | `role` is `player` or `helper` | `member_id`, `role` | owner | `not_allowed`, `member_not_found`, `owner_role_fixed` |
| `setHelperPowers` | `api.set_helper_powers(request_id, member_id, powers text[])` | the full wanted list | the live list | owner | `not_allowed`, `not_a_helper`, `invalid_input` |
| `movePhone` | `api.move_phone(request_id, person_id, phone)` | `phone` E.164, country checked in the action | `person_id`, last 4 of the new phone | owner | `not_allowed`, `phone_in_use`, `person_not_found` |
| `mergePeople` | `api.merge_people(request_id, keep_person_id, merge_person_id)` | | `merge_id` | owner, or helper with `players` | `not_allowed`, `merge_two_accounts`, `merge_booking_clash`, `merge_not_allowed`, `not_a_member` |
| `undoMerge` | `api.undo_merge(request_id, merge_id)` | | `merge_id` | owner | `not_allowed`, `merge_not_found`, `merge_undo_blocked` |

**Live session check (every wrapper)**: `app.session_alive()` returns true when `auth.jwt() ->> 'session_id'` names a row in `auth.sessions`. Every `api` wrapper granted to `authenticated` (the new ones here and every later one) raises `not_signed_in` when it is false, and `getCaller()` makes the same check through the server only client before returning a `person` or `unfinished` caller. So a deleted sign in or a signed out session stops working at once, not when its 1 hour token runs out.

**Sign up wrapper**: `api.complete_sign_up(request_id, display_name, favourite_position)`, granted to `authenticated`. This is the one wrapper that builds no person actor, because the person does not exist yet. It raises `not_signed_in` when `auth.uid()` is empty or the session is gone, then calls `app.complete_sign_up(auth.uid(), request_id, display_name, favourite_position)`. The `request_log` row stores the resulting person as its actor.

**`app.complete_sign_up`**, step by step:
1. Take `pg_advisory_xact_lock` on the request id, then `app.find_request`. A repeat returns the stored result.
2. Read the sign in from `auth.users` (never from the browser). If the row is gone, raise `not_signed_in`. If `phone` is empty or `phone_confirmed_at` is empty, raise `not_allowed` (an email or other sign in can never make a person). Turn the phone into E.164.
3. **Lock order** (the same in sign up, merge and phone moves, so they cannot deadlock or cross): first `pg_advisory_xact_lock` on each phone involved (in text order), then the `people` rows `for update` in id order. Here: the phone lock, then the person found by sign in or by phone, `for update`.
4. The club is `DEFAULT_CLUB_ID`, from `app.default_club_id()`, a plain SQL function returning the fixed seeded id `00000000-0000-4000-8000-000000000014`. There is no record or membership yet, so the spec 0001 club order lands here.
5. If a person already has this `auth_user_id`: if it has a member row in the club, return `ready` (a repeat from another tab). Else create the member row.
6. Else, if a person has this phone, no `auth_user_id`, no `merged_into_id` and no `removed_at`, claim it. If its member row in the club is `removed`, raise `account_unavailable`. Otherwise set `auth_user_id`, clear `responsible_person_id`, and leave `full_name` as it is. If it has a member row in the club, set `member_kind = 'account'`, the display name and the position, keeping its status (`active` or `blocked`) and role. If not, create one (`account`, `player`, `active`).
7. Else create the person (`full_name` from the cleaned display name, the phone, `auth_user_id`, `locale` default) and the member row (`account`, `player`, `active`, display name, position).
8. Clean the display name with `app.clean_display_name`. A clash on the name index raises `display_name_taken` with the suggestion in the error's `detail`. The suggestion comes from `app.suggest_display_name(club_id, name, except_member_id)`: the name plus ` 2`, ` 3` and so on (the name cut short when needed to fit 40 characters), the first one whose `app.name_key` is free. `src/lib/errors.ts` gains an optional `detail` on its typed error result so the action can pass it to the screen.
9. Save the result with `app.save_request`.

**Other `app` functions** (each a `security definer` rule function behind its wrapper, actor first, request safe as in spec 0002):

| Function | What it does |
|---|---|
| `app.default_club_id()` | Returns the fixed seeded club id (plain SQL, no setting). Used only where spec 0001's club order reaches the setting |
| `app.session_alive()` | True when the token's `session_id` is a row in `auth.sessions`. Granted to `authenticated` so wrappers can call it |
| `app.actor_member(actor, club_id)` | Returns the actor's member row in the club (`role`, `status`), or nothing |
| `app.require_owner(actor, club_id)` | Passes when the actor's member row is `owner` and `active`, else `not_allowed`. A system actor passes |
| `app.require_power(actor, club_id, power, subject_person_id default null)` | See *Key invariants*. The first permission check every later feature calls |
| `app.set_role(actor, request_id, member_id, role)` | `require_owner`. The target must not be the owner (`owner_role_fixed`), must be an `account` member with status `active` (else `not_allowed`), and `role` must be `player` or `helper`. Same role is a no change result. Writes `role_changes`. To `player`: revoke every live power |
| `app.set_helper_powers(actor, request_id, member_id, powers)` | `require_owner`. Target must be a `helper` (`not_a_helper`). Revoke live rows not in the list, add rows for powers not live |
| `app.move_phone_core(actor, person_id, phone)` | Inner helper, no grant. Take the phone lock, then the person `for update` (the lock order above). Refuse if another person has it (`phone_in_use`). Remember the old `auth_user_id`, set `auth_user_id = null` and `phone` on the person, then `delete from auth.users` for the old id (its sessions and refresh tokens go with it) |
| `app.move_phone(actor, request_id, person_id, phone)` | `require_owner`. Refuse when the target is the owner (`not_allowed`). Calls `move_phone_core` |
| `app.merge_people(actor, request_id, keep_person_id, merge_person_id)` | See *Merge, exactly* |
| `app.undo_merge(actor, request_id, merge_id)` | See *Merge, exactly* |
| `app.system_set_owner(actor, request_id, club_id, phone, display_name)` | System actor only. `phone` must be E.164 (`invalid_input`). No owner in the club: find the person by phone. None: create the person and an `account` member. Found and merged or removed: `invalid_input`. Found with a member row that is not `account`: `invalid_input`. Found with no member row in the club: create one. Then set `role = 'owner'`, revoke any live powers, write `role_changes`. An owner already: the same phone is a no change result, a new phone calls `move_phone_core` for the owner |
| `app.sync_person_phone()` | Trigger function: `after update of phone on auth.users`. When the phone changed, set `people.phone` (in E.164) where `auth_user_id` is that user. A clash on the unique phone raises, which fails the auth update itself |

Wrappers `api.set_role`, `api.set_helper_powers`, `api.move_phone`, `api.merge_people`, `api.undo_merge` and `api.complete_sign_up` are granted to `authenticated`. `api.system_set_owner(request_id, club_id, phone, display_name)` is granted to `service_role` only.

**Merge, exactly.** After `require_power(actor, club_id, 'players')`, where `club_id` is the actor's member club (the record acted on is a member of it):
1. Take the request lock, then the lock order above: the phone locks of both people (where set), then both `people` rows `for update` in id order (so two merges of the same pair cannot cross, and a sign up claiming either phone waits).
2. Refuse `merge_not_allowed` when: the two ids are the same, either person is merged or removed, either lacks a member row in the club (`not_a_member` for that one), the merged record's member role is not `player`, the kept record's role is `helper` (a helper's record is kept only by first making them a player), or the kept record has a responsible person while the merged record is responsible for someone (the one level rule).
3. When the actor is a helper, also refuse `not_allowed` when either member role is not `player`, when either person resolves to the actor, when either person's `responsible_person_id` resolves to the actor, or when the merged record's family has unused credit in the club (`app.balance(...).credit_sen > 0`). Those merges are owner only, so a helper can never steer credit to themself or a friend.
4. Refuse `merge_two_accounts` when both have an `auth_user_id`.
5. Refuse `merge_booking_clash` when both hold an active booking in the same game. The error detail names the game id.
6. Repoint, recording each change in `moved`: `bookings.person_id` and `bookings.booked_by_person_id` from the merged record to the kept one (all rows, not only active), `people.responsible_person_id` of everyone it points at, and `people.merged_into_id` of earlier losers (so links stay flat).
7. Move or wipe the merged record's identity, in separate statements so the unique rules hold at every step: first copy its `phone` and `auth_user_id` into `moved` and set both to null on the merged record. Then, if it held the sign in, set that `auth_user_id` and phone on the kept record (the kept record's old phone, if any, goes into `moved`), set the kept member row to `account` and clear the kept record's `responsible_person_id`. Else, if the kept record has no phone, give it the merged record's old phone.
8. If the merged record's member row is `blocked`, set the kept member row to `blocked` (recorded in `moved`). The kept record keeps its display name.
9. Set the merged record's `merged_into_id` to the kept record and its member row's status to `merged`. This comes after step 7, because spec 0002's check needs a merged person to hold no phone and no sign in.
10. Insert the `person_merges` row with the actor. Money rows are never touched: the family sums of spec 0002 join them.
11. For each club where either person has a member row, `app.lock_club_money(club_id)` then `app.apply_credit` for the kept record.

Undo, after `require_owner`: lock the merge row, then the phone locks and both people in the lock order above. Refuse `merge_not_found` for an unknown or already undone merge. Refuse `merge_undo_blocked` when the kept record has `merged_into_id` set, when putting back any value would break a unique rule (phone, sign in, display name, one active booking per person per game), or when a sign in to move back no longer exists in `auth.users` or its phone no longer equals the phone stored in `moved`. Then apply `moved` in reverse order (nulling before setting, as in step 7), set `undone_at`, and lock money and apply credit for both people in each club. Allocations made at merge time stay (money rows are final), so a charge of the merged record that the kept record's credit paid stays paid by that money.

**Query functions** (Server Components, server only client, caller first):

| Function | File | Returns | Who |
|---|---|---|---|
| `getCaller()` | `src/lib/auth/caller.ts` | `visitor`, `unfinished` (sign in id, and the verified `phone` claim with a `+` added to make it E.164) or `person` (sign in id, person id, member id, club id, display name, own full phone, role, status, live powers). A token whose session is gone gives `visitor` | everyone. Wrapped in React `cache()` per request |
| `getSignInSettings(caller)` | `src/features/sign-in/queries.ts` | allowed countries, first channel | everyone |
| `getClaimableRecord(caller)` | same | the display name of the record their phone would claim, or nothing | unfinished only |
| `isPhoneFree(caller, phone)` | same | yes or no: no `people` row holds the phone | person only |
| `listPlayers(caller, { search, cursor, purpose })` | `src/features/players/queries.ts` | 50 per page ordered by `app.name_key(display_name)` then member id (the cursor is that pair): member id, person id, display name, last 4 digits, kind, role, status. `purpose: 'list'` shows every kind and every status but `merged`. `purpose: 'merge'` also leaves out the record being merged into | owner, helper with `players` |
| `getPlayer(caller, memberId)` | same | the list fields plus live powers, role changes, live merges into this person, and the full phone for the owner only | owner, helper with `players` |

Every query function here reads through the server only secret key client (`src/lib/supabase/admin.ts`), after deciding from the caller what it may return. None takes an actor, since none writes.

`toViewer(caller)` in `src/lib/auth/viewer.ts` gains the `unfinished` kind (the shell shows "Finish sign up") and sets `canAdmin` to true for the owner and for an active helper with at least one live power. The admin layout uses the caller to send a visitor or unfinished person to `/sign-in?next=/admin` and to show a player the "Owners only" support screen.

**Screens**:
- `/sign-in?next=<path>&spot=<slot_no>`: the three steps of `design-handoff/pages/sign-in.md`. The top bar shows `signIn.titlePlain` until feature 6 gives games a name to show. The Turnstile widget sits in step 1 in its managed mode, and a fresh token is fetched for every code request (send, send again, send by SMS).
- `/me`: a "Phone number" row (own number in full) with "Change number" (the sign in code steps for the new number, no step 3), and "Sign out".
- `/admin/players`: search box (name or last 4 digits), paged list.
- `/admin/players/[memberId]`: role switch and power ticks (owner), "Move to a new number" (owner, a confirm step showing the person's display name, the old last 4 digits and the new number), "Merge into this player" with a search for the other record (owner or helper with `players`), the live merges into this player with "Undo" (owner).

### Value sourcing

| Action | Value produced / displayed | Source |
|---|---|---|
| `sendCode` | the E.164 number | `libphonenumber-js` from `country` and `nationalNumber` (input), `mobile` metadata |
| `sendCode` | whether the country is allowed | `clubs.allowed_phone_countries` of `DEFAULT_CLUB_ID`, through `getSignInSettings` |
| `sendCode` | the channel | the `channel` input, else `SIGN_IN_CHANNEL` |
| `sendCode` | the bot check token | the Turnstile widget in the browser, checked by Supabase Auth |
| `sendCode` | the wait for "too many tries" | the seconds in Supabase's rate limit error when it carries them, else 60 |
| `verifyCode` | `ready` or `needs_card` | `getCaller()` after the session is set: `person` or `unfinished` |
| `verifyCode` | the `locale` cookie | `people.locale` (spec 0001) |
| step 2 | the "Send again" countdown | 60 seconds from when the browser got `sent` (matches `max_frequency`) |
| `complete_sign_up` | `people.phone` | `auth.users.phone` of `auth.uid()`, made E.164 by `app.e164_from_auth` |
| `complete_sign_up` | `people.auth_user_id` | `auth.uid()` |
| `complete_sign_up` | `people.full_name` | the cleaned display name, for a new person only. A claimed person keeps theirs |
| `complete_sign_up` | whether the phone is proven | `auth.users.phone_confirmed_at` is set |
| `complete_sign_up` | the club | `app.default_club_id()` |
| `complete_sign_up` | `member_kind`, `role`, `status` | fixed: `account`, `player` (kept as is on a claimed member row), `active` (kept as is on a claimed row) |
| `complete_sign_up` | `favourite_position` | input, default `any` in the form |
| `complete_sign_up` | the suggested name | `app.suggest_display_name`, carried in the error's `detail` |
| step 3 | the prefilled display name | `getClaimableRecord`: the claimable person's member row in the club |
| step 3 | the card preview | the form fields, live |
| return after sign in | where to go | `next`, decoded once, accepted only when it starts with one `/`, does not start with `//` or `/\`, and holds no control characters, else `/` (one pure function, `safeNext()`, unit tested) |
| every wrapper, `getCaller` | whether the session is live | `auth.jwt() ->> 'session_id'` (or the verified claims' `session_id`) found in `auth.sessions` |
| Me | own full phone | `getCaller()` person `phone` |
| merge | the kept display name and status | the kept member row, `blocked` when either row was blocked |
| return after sign in | the picked spot | `spot`, passed on untouched in the `next` address (feature 7 reads it) |
| `getCaller` | role, status, powers | `club_members` and live `helper_powers` rows of the person in the club (spec 0001 club order: the person's membership, then `DEFAULT_CLUB_ID`) |
| `require_power` | the actor's role and powers | the same rows, read inside the function from the actor's person id, never from the token |
| `require_power` | whose money it is | the `subject_person_id` argument, given by the feature that calls it (feature 8 passes the payer of the receipt) |
| `set_role`, `set_helper_powers`, merge, undo | who did it | the actor built by the wrapper from `auth.uid()` |
| `move_phone` | the new phone | input, country checked in the action with `libphonenumber-js` and `allowed_phone_countries` |
| `confirmPhoneChange` | `people.phone` | `auth.users.phone`, copied by the `app.sync_person_phone` trigger |
| `system_set_owner` | the club | the `club_id` argument, which `scripts/set-owner.ts` reads from `DEFAULT_CLUB_ID` |
| lists | last 4 digits | `right(people.phone, 4)`, made in the query, never the full number |
| player page | the full phone | `people.phone`, returned only when the caller's role is `owner` |
| shell | "Finish sign up" | `getCaller()` kind `unfinished` |
| admin gating | `canAdmin` | owner, or active helper with a live power |
| logs | the phone | last 4 digits only (spec 0001) |
| events | `otp_requested`, `otp_verified`, `card_created` | `src/lib/track.ts`, fired by the three steps |

### Key invariants

Held by constraints and triggers:
- One phone per person, one sign in per person, one member row per person per club, one owner per club (spec 0002).
- Display names unique per club by `app.name_key` among `account` and `managed` members that are `active` or `blocked`.
- One live row per helper per power. A `role_changes` row is final.
- `people.phone` always equals the sign in's phone for a person with a sign in, through the `auth.users` trigger.
- `clubs.allowed_phone_countries` is never empty and always holds `MY`.

Held by the functions:
- **`app.require_power(actor, club_id, power, subject_person_id)`**, in this order:
  1. A `system` actor passes.
  2. Find the actor's member row in the club. None, or a status other than `active`, gives `not_allowed`.
  3. If `power` is `payments` or `cash`: an empty `subject_person_id` raises `invalid_input` (so a caller cannot skip the rule by leaving it out). Then when `app.resolve_person(subject)` or `app.resolve_person(app.payer_for(subject))` equals the actor's person, raise `own_payment_not_allowed`. This step runs for the owner too.
  4. Role `owner` passes.
  5. Role `helper` passes when a live `helper_powers` row for this member and power exists.
  6. Anything else gives `not_allowed`.
- Only the owner changes roles and powers. Nobody changes the owner role inside the app.
- A helper going back to player has no live powers afterwards.
- A merged record never holds a phone or a sign in, and merge links stay flat.
- No function takes a role, a power, a phone to sign up with, or a club from the browser.

### Security model

- **Personal data**: names and phone numbers (Malaysian personal data law, feature 24 handles consent and removal). Lists show only the last 4 digits. The full number goes only to the owner (one player page) and to the player themself. Phones are never logged in full, codes and tokens never.
- **Who can do what**:

| Action | Owner | Helper | Player | Unfinished | Visitor |
|---|---|---|---|---|---|
| Ask for a code, sign in | yes | yes | yes | yes | yes |
| Make their own card | | | | yes | |
| Change their own number | yes, via the script if the phone is lost | yes | yes | | |
| Open `/admin` | yes | with any power | | | |
| Open `/admin/players` | yes | with `players` | | | |
| Change a role, set powers | yes | | | | |
| Move someone's number | yes (not his own) | | | | |
| Merge | yes | with `players`: players' records only, never their own or their guests', never a record holding credit | | | |
| Undo a merge | yes | | | | |
| Approve or record their own money | never | never | | | |

- **Role source**: always `club_members` read inside the `app` function from the actor's person id. The session token's editable data is never read for a role (spec 0001). A revoked power or a block takes effect on the next action, with no token to wait out.
- **Abuse limits** (required before the test copy is shared, spec 0001): Turnstile on every code request, Supabase `sms_sent` limit 60 an hour, 60 seconds between codes per number, code life 5 minutes, Twilio Verify Fraud Guard on, Twilio Verify country permissions equal to `allowed_phone_countries`.
- **Where the country list is really enforced**: a signed in person holds the public key and could call Supabase Auth directly (`signInWithOtp`, `updateUser`), skipping the Server Action. The action's check gives the friendly error; Twilio Verify's country permissions are the real guard. Keeping the two in step is a launch checklist item in `docs/setup/environments.md`, and adding a country is two steps: the club setting and Twilio.
- **Hourly code limit**: one project wide limit means a bot that gets past Turnstile, or a very busy night, can make later players wait. Accepted at club size. The `sign_in.hourly_limit_hit` log line makes it visible.
- **Ended sessions**: `app.session_alive()` in every wrapper and in `getCaller()` makes sign out, a phone move and a deleted sign in take effect at once, not after the token's hour.
- **Open redirect**: `next` is accepted only as a path on this site (`safeNext()`).
- **Account takeover paths**: a claim needs a proven code for that exact number. A phone move needs the owner. The owner's own phone needs the secret key.
- **Audit**: role changes in `role_changes`, power grants and revokes in `helper_powers` with who and when, merges in `person_merges`, and every write (including phone moves, with the old and new last 4 digits in the stored result) in `request_log` with its actor. Feature 26 builds the readable record over these.

### Configuration required

- `SIGN_IN_CHANNEL`: `whatsapp` or `sms`, required, checked in `src/lib/env.ts`. `sms` until WhatsApp codes are confirmed to work in that environment.
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`: the Turnstile site key for the widget. Local and CI use Cloudflare's always pass test key.
- Supabase Auth, local (`supabase/config.jsonc`): `auth.sms.max_frequency` `60s`, `auth.rate_limit.sms_sent` `60`, `auth.captcha` on with provider `turnstile` and its secret from `env(SUPABASE_AUTH_CAPTCHA_SECRET)` (Cloudflare's always pass test secret locally), `jwt_expiry` `3600`, refresh token rotation on, email sign up off (`auth.email.enable_signup` false) and anonymous sign in off, so the only way in is a phone, more fixed test numbers for the takeover, merge and phone change tests.
- Supabase Auth, each cloud project (by hand, added to `docs/setup/environments.md`): the same limits, Turnstile with that environment's secret, the phone provider Twilio Verify, no session time box.
- Twilio Verify service (by hand): code length 6, code life 5 minutes (10 minutes if Verify cannot go lower, the ceiling in spec 0001), Fraud Guard on, country permissions matching `allowed_phone_countries`, WhatsApp channel with the approved sender, and SMS.
- Cloudflare Turnstile: one widget per environment, with the site address as its allowed host.
- `pnpm owner:set`: `node --env-file=.env.local scripts/set-owner.ts`, takes an E.164 phone and a display name, prints both and asks to confirm, sends a fresh `request_id`, needs `SUPABASE_SECRET_KEY` and `DEFAULT_CLUB_ID`. To aim at a cloud project, run it with that project's env file.
- New dependency: `libphonenumber-js`. New shadcn part: `input-otp` (through `pnpm dlx shadcn@latest add input-otp`), restyled to the tokens.

### Critical test scenarios

- Happy path: a fixed test number asks for a code, verifies, makes a card named "Ali" as a keeper, lands on `next` with `spot` kept, and Me shows the card. One person and one member row exist, verifies **AC-1**
- Happy path: after sign in, a new browser context with the same cookies opens `/me` without a code. Sign out on one context leaves the other signed in, verifies **AC-2**
- Failure case: a Singapore number while the list is `{MY}` is refused before Supabase is called. After adding `SG`, it gets a code, verifies **AC-3**
- Failure case: each Supabase and Twilio error code (rate limit, invalid or expired code, too many attempts, captcha, phone already registered) maps to its named error in `toSignInError()`. Asking again inside 60 seconds is refused, verifies **AC-4**
- Redirects: `safeNext()` turns `//evil.example`, `/\evil.example`, `%2F%2Fevil.example` and a value with a control character into `/`, and keeps `/g/abc?x=1`. A signed in person opening `/sign-in` lands on `next`, verifies **AC-1**, **AC-5**
- Unfinished: verify, close, open the game page: it browses. Book or Me goes to step 3 with no code step, verifies **AC-5**
- Names: "  Zul   Hamid " is saved as "Zul Hamid". "zúl hamid" is then refused with a suggestion that is free. A guest named "Zul Hamid" is allowed, verifies **AC-6**
- Concurrency: two `complete_sign_up` calls at the same moment with different request ids for one sign in make one person. Two sign ins cannot both claim one record. A sign in with no confirmed phone calling `api.complete_sign_up` gets `not_allowed`, verifies **AC-7**
- Takeover: the owner's record "Faiz" with a phone and a charge. Signing up with that phone shows "Faiz" filled in, keeps the charge on the same person, sets `account`, keeps `full_name`. A blocked record stays blocked after the claim, and a removed member row gives `account_unavailable`, verifies **AC-8**
- Phone change: changing to a free number updates `people.phone` in the same step. Changing to a number on another record is refused with `phone_in_use` before a code is sent, verifies **AC-9**
- Lost phone: the owner moves a player's number. The old session's very next `api` call gets `not_signed_in` and its next page load reads as a visitor, while its token has not yet run out. The new number signs in and claims the same person. A helper calling `api.move_phone` gets `not_allowed`, verifies **AC-10**
- Owner script: on an empty club it makes a pending owner record, the owner's sign up claims it, and `/admin` opens. Running it again with the same number changes nothing, with a new number moves the owner's account. Pointing it at a guest's phone is refused, verifies **AC-11**
- Auth/permission: a player calling `api.set_role` on their own member row gets `not_allowed`. A helper too. The owner makes a helper a player and their live powers are revoked, with one `role_changes` row, verifies **AC-12**
- Powers: a helper with `cash` passes `require_power(..., 'cash')` and fails `'payments'`. Blocked, they fail both. Unblocked, they pass `cash` again, verifies **AC-13**
- Gating: `/admin` for a visitor redirects to sign in, for a player shows "Owners only", for a helper with `games` opens, and `/admin/players` for that helper shows "Owners only", verifies **AC-14**
- Own money: `require_power(owner, club, 'payments', owner)` gives `own_payment_not_allowed`, and so does a subject whose payer is the actor (their guest). A `payments` check with no subject gives `invalid_input`, verifies **AC-15**
- Merge: a walk up with a booking and a charge merged into an account. The booking points at the account, the account's balance includes the charge and its credit covers it, the walk up member is `merged`. Two accounts give `merge_two_accounts`, a shared game gives `merge_booking_clash`, a helper merging a helper gets `not_allowed`, and so does a helper merging a walk up that holds credit, or merging into their own record. A blocked walk up merged into an active account leaves the account blocked. A walk up's phone moves to a kept account that has none, verifies **AC-16**
- Merge with the sign in on the merged side: the kept record receives the sign in and phone, and the player signs in into the kept record, verifies **AC-16**
- Undo: undo restores every moved value and the loser's member row. Undo after the kept record was merged again gives `merge_undo_blocked`, and so does undo after the moved sign in was deleted by a phone move, verifies **AC-17**
- Privacy: a helper's `getPlayer` result has no full phone, the owner's has it, and a log line from `sendCode` holds only the last 4 digits, verifies **AC-18**
- Repeat: each new wrapper called twice with one `request_id` writes once and returns the same result. `anon` and `authenticated` cannot select from `helper_powers` or `role_changes`, verifies **AC-19**
- Sizes: Playwright walks the three sign in steps, the number change and the players screens at phone, tablet and laptop sizes with keyboard only and with an accessibility scan, verifies **AC-20**

## Build plan

Tracer Bullet: first one thin real thread from a phone number to a card on Me, through Supabase Auth, the sign up function, the caller and the shell. Then each strand is thickened: limits, roles and powers, numbers, merges.

1. **Thread: sign in to a card.** Migration `sign_in`: `clubs.allowed_phone_countries`, `club_members.favourite_position`, the `unaccent` extension, `app.name_key`, `app.clean_display_name`, `app.suggest_display_name`, the rebuilt name index, `app.e164_from_auth`, `app.default_club_id`, `app.session_alive`, `app.complete_sign_up` (new person path only, with the confirmed phone check and the lock order) and `api.complete_sign_up`. Run `pnpm db:types`. Local auth config (frequency, hourly limit, Turnstile test keys, email and anonymous sign up off, more test numbers). `safeNext()` and the session check in `getCaller()`. Add `libphonenumber-js` and `input-otp`. `sendCode`, `verifyCode`, `createCard`, `signOut`, `getSignInSettings`, `getCaller` with `unfinished` and `person`, `toViewer`, the `locale` cookie, the `next` and `spot` return, the three step `/sign-in` screen and the card on Me, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-5**, **AC-6**, **AC-7**
2. **Thicken: code limits and channels.** `SIGN_IN_CHANNEL` in `src/lib/env.ts`, "Send by SMS instead", `toSignInError()` and every error state of the design, the real Turnstile widget flow. On the test copy: confirm the WhatsApp channel and the SMS fallback through Supabase's Twilio Verify provider and the 5 minute code life, and set the Twilio limits (spec 0001 Follow-up), satisfies **AC-4**
3. **Thicken: roles and powers.** Migration `roles_powers`: `helper_powers`, `role_changes` with `app.reject_change()`, `app.actor_member`, `app.require_owner`, `app.require_power`, `set_role`, `set_helper_powers`, `system_set_owner` with their wrappers, and `scripts/set-owner.ts` with the `owner:set` script. `getCaller` gains role and powers, the admin layout gating, `/admin/players` and the player page with role and power controls and the last 4 digits rule, satisfies **AC-11**, **AC-12**, **AC-13**, **AC-14**, **AC-15**, **AC-18**
4. **Thicken: takeover and numbers.** The claim path in `app.complete_sign_up` and `getClaimableRecord` with step 3 filled in. The `auth.users` phone trigger, `isPhoneFree`, `startPhoneChange`, `confirmPhoneChange` and Me's number row. `app.move_phone_core`, `app.move_phone` with its wrapper and the "Move to a new number" control, and the owner phone path in `system_set_owner`. Confirm on the local stack that the function can delete from `auth.users`. If it cannot, the action deletes the old sign in through the Supabase admin API right after the database step, satisfies **AC-8**, **AC-9**, **AC-10**, **AC-11**
5. **Thicken: merge and undo.** `app.merge_people` and `app.undo_merge` with their wrappers, the merge search and confirm on the player page, the live merges list with Undo, satisfies **AC-16**, **AC-17**
6. **Close the surface.** New names in `src/lib/errors.ts` with their messages in `messages/en.json`, grants and revokes checked, `pnpm db:advisors` clean, `pnpm db:types` with no diff, `docs/setup/environments.md` (Turnstile, captcha secret, limits, Twilio Verify settings, the owner script), and an accessibility and size sweep of every new screen, satisfies **AC-19**, **AC-20**

## Consequences

**Positive**:
- One permission check, in the database, for every later feature. A revoked power or a block works on the very next action.
- No stray person rows: someone who stops at the code leaves only a sign in, and a person always has a real display name.
- A lost phone, an owner entered record and a guest who signs up all end in the same takeover step, so there is one path to test.
- Merges can be undone, and money is never touched by a merge: the family sums of spec 0002 do the joining.
- The trail for access changes exists from day one (`role_changes`, `helper_powers`, `person_merges`, `request_log`).

**Negative / tradeoffs**:
- `getCaller()` now reads the database on every request that needs it (one small join, cached per request). Reading roles from the token would avoid it but goes against spec 0001.
- Three settings must agree by hand: `allowed_phone_countries`, Twilio Verify's country permissions, and (if used) the WhatsApp sender's reach. A country added to the club but not to Twilio fails to send.
- A trigger on `auth.users` and a delete from `auth.users` lean on Supabase's own schema, which Supabase may change. Both are small and tested, and the build checks the delete works.
- Strict "nobody approves their own payment" means the owner's own receipts need a helper with the `payments` power. With no such helper, the owner's own bookings stay unpaid on the board.
- An undo cannot pull back allocations made at merge time, so a debt of the merged record paid by the kept record's credit stays paid after undo.
- Merging people is global (people have no club), so with a second club later, one club's admin could merge records another club also uses. Fine for one club, and listed for the many organizers work.
- Turnstile is a third outside service in the sign in path. If Cloudflare is down, new codes cannot be asked for. Players already signed in are not affected.

**Neutral**:
- "Squad player" is not a role. It comes from slice 7's squad table, and the six powers can grow (slice 7 or 8 may split `team`) by widening a check list.
- The sign in top bar shows a plain title until feature 6 gives games a name to show there.
- Spec 0002's `person_merges.moved` entries gain `from` and `to` values, a refinement inside its JSON column.
- Each later feature that adds a column pointing at `people` must add it to the merge's repoint list and the undo.

## Follow-up

- [ ] Before step 2: get the real Twilio Verify prices for WhatsApp and SMS codes to Malaysian numbers and check the monthly total (spec 0001 Follow-up).
- [ ] Before the test copy is shared: the abuse limits in *Security model* set in Supabase, Twilio and Cloudflare, and recorded in `docs/setup/environments.md`.
- [ ] Feature 8 calls `require_power(..., 'payments' or 'cash', <the payer>)` on every approve, reject and cash entry, so the own money rule holds.
- [ ] Features 6, 7, 13, 17 and 19 call `require_power` with `games`, `bookings`, `players` and `team`, and feature 7 treats an `unfinished` caller on Book as "go to step 3".
- [ ] Feature 7 reads `spot` from the `next` address after sign in.
- [ ] Feature 13 adds blocking and the "new" mark to `/admin/players` and gives admin written display names the same `app.clean_display_name`.
- [ ] Feature 16 adds the photo and the profile edit (including changing the display name later).
- [ ] Feature 24 records consent at step 3 (the legal line is shown now, the record is not kept yet) and decides what removal does to a sign in.
- [ ] Feature 26 reads `role_changes`, `helper_powers`, `person_merges` and `request_log` into the activity record.
- [ ] Many organizers (deferred): limit merges and phone moves to people who belong only to the acting club, and turn `app.default_club_id()` into a per club sign up choice.
- [ ] Owner question settled here, to mark in the scope: foreign numbers (an owner set list, Malaysia by default) and helper powers (six powers per helper).
