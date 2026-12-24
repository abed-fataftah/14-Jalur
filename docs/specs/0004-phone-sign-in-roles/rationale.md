# 0004. Phone sign in and roles: rationale

The decision record behind [index.md](index.md). `/develop` builds from the index and can skip this file.

## Context

14 Jalur's players book from a link someone pasted in a group chat, usually on a phone at night or at the field. Sign in has to be over in under a minute, with nothing to remember, or a player goes back to texting the owner. Spec 0001 already settled the mechanism (Supabase Auth with a one time code sent through Twilio Verify, WhatsApp first, SMS as backup), and spec 0002 settled the records (global `people`, one `club_members` row per club with a role of `owner`, `helper` or `player`). What was left open is everything between them: when a sign in becomes a person, how a returning player is recognised, how the owner's hand typed records meet a real sign up, and how power is shared.

Power is the load bearing part. The owner cannot run every game day alone, so helpers take bookings, collect cash and approve receipts. But each of those touches money, and the scope is firm that a social player can never promote themselves, a helper gets only what the owner allows, and nobody approves their own payment. Every later feature (games, bookings, payments, squad, stats) needs to ask the same question ("may this person do this here?"), and if each answers it its own way, one of them will answer it wrong. The answer has to live in one place that every writer passes through, and the architecture rules already say that place is the database.

Identity also has to survive real life. Players change numbers, lose phones, share a phone with a brother, or turn up as a walk up the owner typed in before they ever signed up. The data model allows a person with no phone and promises that two records can be merged with balances joined, but it handed the merge itself (and its undo) to this feature. A wrong merge or a careless phone move is an account takeover, so these paths need the same care as the money rules.

Finally, sign in is the one door that costs money every time it opens: each code is a paid message. Spec 0001 requires abuse limits before the test copy is shared. The app holds names and phone numbers, which puts it under Malaysian personal data law (consent and removal belong to feature 24, but who can see a full number is decided here). This is a GA tier feature, so every one of these paths gets the full review chain.

## Options considered

### Option 1: Person made by an `api` action at step 3, roles on `club_members`, power rows checked by one database function

Supabase Auth proves the phone. After the code, the screen asks for a display name and position, and one `api.complete_sign_up` action either claims the record that holds that phone or creates a new person and member. Roles stay where spec 0002 put them, each helper's powers are rows in `helper_powers`, and `app.require_power` is the single permission check, read fresh from the tables on every action.

**Pros**:
- Fits spec 0001's rule that a role is read inside the `app` function and never from the token, so a revoke or a block works on the very next action.
- Every person row has a real display name from the start, which the `full_name` rule and the unique name index need.
- The takeover of an owner entered record happens in the same action as sign up, with the phone read from `auth.users`, never from the browser.

**Cons**:
- An "unfinished" state exists (a proven phone with no person yet), which every screen and the booking flow must handle.
- `getCaller()` reads the database on each request that needs it.

### Option 2: Make the person automatically when the sign in is created (a trigger on `auth.users` insert)

A database trigger creates the person and member the moment Supabase makes the sign in, so there is never an unfinished state, and step 3 only edits the name.

**Pros**:
- No unfinished state: every signed in caller is a person.
- Simple to reason about in the read path.

**Cons**:
- The display name is unknown at that moment, so the trigger must invent a placeholder that has to be unique and must satisfy `full_name`. A half finished sign up leaves a real member with a fake name on the owner's list.
- Every abandoned attempt (someone who got a code and left) becomes a player record.
- The takeover decision would run inside a trigger on Supabase's own table, where an error breaks sign in itself.

### Option 3: Roles and powers in the session token (Supabase custom access token hook)

A hook adds the role and powers to the token when it is issued, and functions and screens read them from the claims.

**Pros**:
- No database read to learn the role on each request.
- A common pattern in Supabase guides.

**Cons**:
- Breaks spec 0001's rule (a role is never read from the token).
- A revoked power or a block stays in effect until the token refreshes, up to an hour, which is too long for cash and receipts.
- One more moving part (the hook) on the sign in path.

### Option 4: Roles only, no per helper powers

`helper` is one role with a fixed set of rights, and the owner either trusts someone fully or not at all.

**Pros**:
- Smallest build, no powers table, no power screen.

**Cons**:
- Fails the scope: "a helper gets only the day to day powers the owner allows".
- The owner cannot let someone take cash at the field without also letting them approve receipts.

## Rationale

Option 1 wins because the forces that matter most here are correctness and trust, not speed of reading. Permission mistakes are money mistakes in this app, and spec 0001 already chose to put every rule where all writers pass. A power read fresh from the tables inside the same transaction as the action cannot be stale, cannot be edited by the player, and is checked the same way whether a screen, a script or a future timer makes the call. The cost, one small read per request in `getCaller()`, is invisible at club size.

Making the person at step 3 rather than by trigger keeps the records honest. The scope wants every player to have a unique display name and a card from the first booking, and the owner's player list should hold people, not abandoned attempts. The unfinished state is the price, and the conversation settled it as "browse freely, step 3 on Book", which costs the booking flow one check.

The identity paths were chosen to reuse one door. A walk up the owner typed in, a guest who later signs up, a player whose phone was lost, and the owner's own new phone all end in the same claim: a proven code for exactly the number on the record. That gives one path to protect and test instead of four. Merges never touch money (the family sums in spec 0002 already join balances), which is what made a full undo safe to offer.

### The owner's answers recorded here

- **Foreign numbers**: allowed, from a list the owner keeps (`clubs.allowed_phone_countries`), Malaysia only to start.
- **Helper powers**: per helper, six powers: `bookings`, `games`, `payments`, `cash`, `players`, `team`. Changing roles, moving an account to a new number, undoing a merge and adjusting a balance (feature 13) stay with the owner.
- **Own payment**: nobody approves their own, the owner included.
- **Takeover**: immediate, with step 3 prefilled.

### Smaller calls made while writing

- **Sign in wrapper with no actor**: `api.complete_sign_up` passes `auth.uid()` instead of building a person actor, because the person does not exist yet. The runner up was a special actor kind `new`, which would widen the actor type for one function.
- **Club at sign up**: `app.default_club_id()`, since a new sign up has no record and no membership (spec 0001's club order). Runner up: a `club_id` argument, which would take the club from the browser.
- **Phone form**: `people.phone` keeps the `+`, and one helper converts to and from Supabase's form without it. Runner up: storing without the `+`, which would change spec 0002's check.
- **Name comparison**: `unaccent` in the `extensions` schema behind an immutable wrapper, so the unique index can use it. Runner up: lower case only (spec 0002), which lets "Zul" and "Zúl" both exist.
- **Name suggestion**: next initial if a second word was typed, else a number. Runner up: random digits, which read badly on a pitch.
- **Turnstile in the browser**: a small component of our own that loads Cloudflare's script, no package. Runner up: `@marsidev/react-turnstile`, a thin package that would also do.
- **Lost phone mechanics**: unlink and delete the old sign in in SQL, then reuse the claim. Runner up: change the phone through Supabase's admin API, which keeps the sign in id but is two steps that can fail apart and leaves old sessions alive. The build confirms the SQL delete works; the admin API delete is the fallback.
- **Own number sync**: a trigger on `auth.users` so the two phones can never differ. Runner up: a copy step after verify, which can leave them apart if it fails.
- **Merge locks**: both people rows locked in id order, so two merges of one pair cannot deadlock or cross.
- **Players list pages**: 50 per page by display name, as every list must page.
- **Audit before feature 26**: `role_changes` is its own add only table. Power changes keep history with `revoked_at`, merges in `person_merges`, phone moves in `request_log`'s stored result. Runner up: wait for feature 26, which would leave the first role changes untraced.
- **Sign in top bar**: a plain title until feature 6 gives games a name to show there.
- **Cross check (another model, 2026-12-23)**: found 17 gaps, all applied on the engineer's pick. The load bearing ones: a live session check in every wrapper and in `getCaller()` (deleting a sign in does not end its 1 hour token by itself), helper merges kept away from their own records and from records holding credit (otherwise merge would move money around the own payment rule), only a confirmed phone can make a person, one lock order for sign up, merge and phone moves, and Twilio Verify's country permissions named as the real guard for the country list. Wrong and expired codes became one message, because Supabase cannot tell them apart with Twilio Verify.
- **Agent Skills and MCP discovery** for the two new tools (`libphonenumber-js`, Turnstile) was not offered again, because `AGENTS.md` records the decline of further discovery (2026-12-21).
