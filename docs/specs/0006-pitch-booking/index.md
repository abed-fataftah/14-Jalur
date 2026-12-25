# 0006. Pitch booking

**Date**: 2026-12-25
**Status**: In Progress

## Summary

Players book a game by dragging (or tapping) their card onto a free spot on the pitch, and can move or leave it until kickoff. Every booking writes what the player owes at once, and leaving or being removed reverses it, so balances are right before payments arrive. Everyone watching sees the pitch fill live, keeper spots are held for keepers until a time the owner sets, and admins can add any player or a walk up, move, swap or remove anyone, even after kickoff. All rules live in Postgres functions, so two players can never end up on one spot.

## Requirements

**User stories**:
- As a player, I want to drag my card onto a free spot and see "You're in", so that I never have to text the owner to ask if there is space.
- As a player, I want to move to another spot or leave the game before kickoff, so that my plans can change without a message thread.
- As a keeper, I want keeper spots held for me until close to the game, so that outfield players do not take them first.
- As a visitor with the link, I want to see the pitch, price, time, place and open spots without signing in, and sign in only when I book.
- As the owner or a helper with the `bookings` power, I want to add any player or a walk up, move, swap or remove anyone, also at the field after kickoff, and see the full list.

**Acceptance criteria**:
- **AC-1**: `/g/[gameId]` (spec 0005, AC-13) now shows who holds each taken spot to a signed in person whose member row in the game's club is `active`: the card shows `club_members.display_name` and the stand in figure (no photo column exists yet), and the caller's own card has the white edge. A visitor, and any signed in person without an `active` member row (blocked, merged, or not a member), still sees taken spots as blank taken cards with no name. Below the pitch, "Playing {n} of {limit}" lists the active bookings in slot order (name, role; the caller's row reads "{name} (you)"). A visitor sees the heading and count only, with "Sign in to see who is playing." Every game page shows "Teams are picked on the day, so either half is fine." and the formation line ("Formation {formation} · positions matter" or "· any spot"). Empty games show "Nobody yet. Be the first."
- **AC-2**: A signed in player whose member row in the game's club is `active` books an open game before its start by any of three paths: drag their card onto an open spot, tap an open spot then "Book this spot", or press "Book a spot" with no spot chosen (AC-3). The save writes one `bookings` row (`active`, `person_id` and `booked_by_person_id` both the player) and, when the price is above zero, one charge through `app.add_charge` (`pot = social`, `kind = booking`, `booking_id` set, amount = `spots.price_sen` when set, else `games.price_sen`, read at the moment of booking). A price of 0 writes no charge. "You're in", the gold sweep and the chip show only after the server returns saved.
- **AC-3**: "Book a spot" with no spot chosen books, decided in Postgres: the lowest numbered open spot whose role equals the player's `favourite_position` and that the player may take (AC-4), else the lowest numbered open spot the player may take. An empty `favourite_position` counts as `any`. With positions matter off every spot is `any`, so it is simply the lowest open slot. With no open spot at all it is refused with `game_full`. When the only open spots are held keeper spots it is refused with `keeper_spot_held`.
- **AC-4**: With `positions_matter` on, a spot with role `keeper` is held while `now() < starts_at − keepers_open_hours`: only a player whose `favourite_position` is `keeper` may book or move into it, anyone else gets `keeper_spot_held`. From that moment on it is open to everyone. `keepers_open_hours` is 0 to 72 (0 means never held), default 24, set on the new and edit game form ("Keeper spots open to everyone", in hours before kickoff, shown only while positions matter is on), saved on the weekly series too and copied to each game the tick opens. A held keeper spot is drawn locked with "Keepers until {weekday} {time}" (club time). Admins are never held.
- **AC-5**: A booked player moves their own booking before kickoff to another open spot, by drag, by "Move spot" then tap, or by keyboard. The same row keeps its id and its charge; only `spot_id` changes. AC-4 applies to the target, and the member check of AC-2 applies to the mover. A taken target gets `spot_taken` and the card returns. Moving to the spot you already hold succeeds and changes nothing (no signal).
- **AC-6**: A booked player leaves before kickoff after the confirm ("Leave this game?" / "Your spot opens for someone else."). The booking becomes `cancelled` with `ended_at` set, its booking charge (when there is one) is reversed through `app.reverse_charge` with reason `booking_left` (money already set against it becomes credit, spec 0002), and the spot opens. The player may book again later, which makes a new row and a new charge.
- **AC-7**: Two people booking or moving into one spot at the same moment: exactly one saves, the other gets `spot_taken`, sees "That spot just went. Pick another.", and the pitch refreshes. A person can never hold two active bookings in one game: a second book (another tab, a double tap with a new id) gets `already_booked`.
- **AC-8**: Every booking write carries a `request_id` made at the moment of the gesture (spec 0005, AC-4 pattern). Retry sends the same id. The same request sent twice returns the first stored result and writes one booking and one charge. A failed request is not stored, so retrying runs it again.
- **AC-9**: While a save runs, the card sits in the spot at 55% with "Saving your spot…" and no second booking can start. A failure that is not a named refusal shows the card at 80% with the danger edge, "Not saved. Check your signal, then tap Retry." and Retry. A drop outside any spot returns the card with "Dropped outside a spot. Your card went back." A full game shows "Full" on the tile and a disabled "Full" button. After the start, player book, move and leave are refused with `game_started` and the page shows "This game has started. Booking is closed."; a cancelled or closed game refuses them with `game_not_open`. On a cancelled game a player's booking still shows on the pitch and as "You're in", read only, with no Move or Leave (feature 11 settles it). A member whose status is `blocked` gets `member_blocked`. A slot that is not an open spot of the game (closed, or out of range) gets `spot_not_found`; a chosen slot on a full game gets `spot_taken` (`game_full` is only for AC-3). When several rules fail at once, the first in the fixed check order of Feature design ("Check order") is the one returned.
- **AC-10**: A visitor who presses "Book a spot", taps an open spot, or drags is sent to `/sign-in?next=/g/[gameId]&spot={slot_no}` (no `spot` for "Book a spot"). Back on the game page, signed in, the page sends the booking at once with a fresh `request_id` (the chosen slot, or the AC-3 pick with no `spot`), then removes `spot` from the address with `router.replace`, so a reload never books again. A `spot` that is not a whole number from 1 to the game's limit is ignored. If the caller already holds a booking in the game nothing is sent.
- **AC-11**: Every booking write sends the `game:<id>` signal in its transaction (`app.signal_game`). The player game page (visitors included) and the owner view listen, and refresh 1.5 seconds after a signal, on reconnect and on tab focus (spec 0001). The live dot shows "Live", or "Reconnecting…" in the warning colour while the channel is down. Other players' cards arrive and leave with the motion in `pages/game.md`.
- **AC-12**: `/admin/games/[gameId]` shows the owner and helpers holding `games` or `bookings`: "{n} of {limit} booked" and the full list of active bookings in slot order, each with display name, a Walk-up tag when `member_kind = walk_up`, the last 4 phone digits when the person has a phone, and the spot role. The booking tools (add, move, remove, drag on the pitch) show only to the owner and helpers with `bookings`; Edit and Cancel stay with `games` (spec 0005).
- **AC-13**: "Add a player" (or tapping an open spot on the owner pitch, which preselects it) opens a dialog with Spot (a select of open spots) and Player. Player is a search over the club's `active` members of kind `account`, `walk_up` or `managed`, by display name or last 4 digits, loaded once when the dialog opens. Or "New walk-up": Name (1 to 40 after trimming, required) and Phone (optional, parsed and checked against the club's allowed countries like sign in). When the phone typed already belongs to a person, the dialog shows "This number is {name}" and the save books that person (the typed name is then ignored). The save decides, not the lookup: the phone is matched on `people.phone` under the phone lock, a merged person is followed to the kept one (`app.resolve_person`), a matched person with no member row in the club gets one (`walk_up`, `player`, `active`, `display_name` = their `full_name`), and the success message reads `existing_person` from the save's result. A matched person whose member row is not `active` is refused (`member_blocked` for blocked, `not_a_member` otherwise). A new walk up makes one `people` row (`full_name` = name, `phone` when given) and one `club_members` row (`walk_up`, `player`, `active`, `display_name` = name, repeats allowed). The booking has `booked_by_person_id` = the admin and gets the AC-2 charge, which lands on the walk up's own balance. Allowed while the game is `open` and has not ended (start plus length), before and after kickoff; after the end it is refused with `game_ended` and the owner view is read only. A person already booked in the game gets `already_booked`; a blocked one `member_blocked`. When the charge's payer (`app.payer_for`, for example the account holder of a managed player) has no member row in the club, the whole save is refused with `payer_not_a_member` before anything is written; the same applies to AC-2.
- **AC-14**: An admin moves any booking on the owner view by drag, by Move in the list (a sheet of open spots), or by keyboard, before and after kickoff while the game is `open` and has not ended (`game_ended` after). Dropping on a taken spot asks "Swap {a} and {b}?" and on confirm both bookings trade spots in one save. The save names the booking the admin saw on the target; if the target is now held by anyone else, or the dragged booking is no longer active, it is refused (`spot_taken` or `booking_not_found`) and the pitch refreshes. A swap request whose target turned out empty is a plain move. Charges never change on a move or swap. AC-4 does not apply to admins.
- **AC-15**: An admin removes any booking after the confirm ("Remove {name}?"), before or after kickoff while the game is `open` and has not ended (`game_ended` after). A booking that already ended (the player left a moment before) gets `booking_not_found`, and nothing is reversed twice. The booking becomes `removed` with `ended_at` set, its charge is reversed with reason `booking_removed`, and the spot opens.
- **AC-16**: A visitor calling any booking write gets `not_signed_in`. The player writes (book, move, leave) act only on the caller's own person: they take no person id. Admin writes need the owner or an active helper with the `bookings` power (`app.require_power(actor, club, 'bookings', subject person)`), else `not_allowed`. Every wrapper checks `app.session_alive()` first. Names and the player list are returned only to callers with an `active` member row in the game's club; phone digits and Walk-up tags only to admins.
- **AC-17**: A booking made after a price edit is charged the new price, and charges made before stay as they were. No booking write raises `games.version`, so a booking never makes an open edit form stale (spec 0005 Follow-up).
- **AC-18**: The game page follows `design-handoff/pages/game.md` and the owner view `design-handoff/pages/owner-game.md` at phone, tablet and laptop sizes: the drag lifts after 6 px of movement, a drop lands on the open spot whose centre is within 46 px of the card centre, the page does not scroll while a card is held, and both no drag paths work (tap then Book, and Book a spot, WCAG 2.5.7). Keyboard: Space or Enter picks up your card, arrow keys step through the spots you may take in slot order, Space or Enter drops, Escape cancels. The polite live region announces saving, saved, spot taken, not saved, another player booked and formation changed. Reduced motion follows the motion table. Every target is 44 px or larger. Works by touch, mouse, keyboard and screen reader (WCAG AA).
- **AC-19**: Every new error name is in `src/lib/errors.ts` with its message in `messages/en.json`, `pnpm db:types` shows no diff, `pnpm db:advisors` reports nothing, and the new event names are sent after each success: `booking_started` (gesture begins), `booking_saved`, `booking_moved`, `booking_left`, `walkup_added`, `booking_admin_moved`, `booking_removed`.

## Decision

**Chosen option**: Option 1: Booking functions in Postgres, signal then refresh.

Six `api` wrappers (three for the player, three for admins) call `app` functions that lock the game, apply the spot, keeper and member rules, write the booking and its charge or reversal, and send the `game:<id>` signal. Screens refresh from the server after the signal. One new column (`keepers_open_hours`) on `games` and `game_series`; a swap reuses the lift and reactivate step of `app.reshape_spots`, so the existing unique indexes stay as they are. Drag uses Motion (`motion` package) with a small pure drop rule.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vercel-composition-patterns` (`vercel-labs/agent-skills`, `.claude/skills/vercel-composition-patterns/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

**`games`** (add only)

| Column | Type | Rule |
|---|---|---|
| `keepers_open_hours` | `integer` | required, default 24, check 0 to 72 |

**`game_series`** (add only): `keepers_open_hours`, same rule. `app.series_from_game` and `app.open_series_games` copy it, and an edit with "This and every later week" writes it to the series like every other detail (spec 0005, AC-10). `api.create_game` and `api.update_game` gain a `keepers_open_hours` parameter (the old signatures are dropped and the wrappers made again, grants included), and `app.check_game_input` checks the range (`invalid_input`). The form keeps the value while positions matter is off; it is simply not used then.

**`bookings`**: no change. The unique indexes `bookings_active_spot_key` (one active booking per spot) and the one per person per game stay exactly as they are; a swap uses the same lift and reactivate step `app.reshape_spots` already uses (below).

**`charges`**: no change. One `booking` charge per booking with a price above zero; leave and remove add the reversal row through `app.reverse_charge`.

**`people`, `club_members`**: no change. A new walk up is one `people` row and one `club_members` row (`member_kind = walk_up`). No new column points at `people`, so the repoint list in `app.merge_people` and `app.undo_merge` does not change (bookings are already in it).

**Relationships**: unchanged. `games` 1:N `spots` 1:N `bookings` (at most one active), `people` 1:N `bookings`, `bookings` 1:N `charges`.

### State transitions

- **Booking**: `active` to `cancelled` (the player left, AC-6) or to `removed` (an admin, AC-15). A move or swap changes `spot_id` on the active row. Inside one swap transaction the two rows are briefly lifted to `removed` and set back to `active` on their new spots, as `app.reshape_spots` does; this never shows outside the transaction and touches no charge. An ended booking never becomes active again; booking again makes a new row (spec 0002).
- **Booking charge**: written with the booking, reversed when it ends. Never touched by a move.
- **Keeper spot hold** (derived, not stored): held while `positions_matter` and `now() < starts_at − keepers_open_hours`, then open.

### API surface

**Server Actions** (new feature folder `src/features/booking/`: `actions.ts`, `queries.ts`, `schemas.ts`, `components/`). Each checks input with Zod and calls one `api` wrapper with the gesture's `request_id`.

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `bookSpot` | `api.book_spot(request_id, game_id, slot_no)` | `slot_no` optional (empty = AC-3 pick) | `booking_id`, `slot_no` | signed in, active member | `not_signed_in`, `not_a_member`, `member_blocked`, `game_not_found`, `game_not_open`, `game_started`, `spot_not_found`, `spot_taken`, `keeper_spot_held`, `already_booked`, `game_full`, `payer_not_a_member` |
| `moveSpot` | `api.move_my_booking(request_id, game_id, slot_no)` | all required | `booking_id`, `slot_no` | same | the book errors, plus `not_booked` |
| `leaveGame` | `api.leave_game(request_id, game_id)` | | `booking_id` | same | `not_booked`, `game_started`, `game_not_open`, `game_not_found` |
| `addPlayer` | `api.admin_add_booking(request_id, game_id, slot_no, person_id, walk_up_name, walk_up_phone)` | `slot_no` req; exactly one of `person_id` or `walk_up_name`; `walk_up_phone` opt (E.164) | `booking_id`, `person_id`, `existing_person` | owner, or helper with `bookings` | `not_allowed`, `game_not_open`, `game_ended`, `spot_not_found`, `spot_taken`, `already_booked`, `member_blocked`, `not_a_member`, `payer_not_a_member`, `invalid_phone`, `country_not_allowed`, `invalid_input` |
| `moveBooking` | `api.admin_move_booking(request_id, booking_id, slot_no, expected_holder_booking_id)` | `expected_holder_booking_id` optional: the booking the admin saw on the target (set after the swap confirm), empty for a move to an open spot | `booking_id`, `swapped_booking_id` (empty when none) | same | `not_allowed`, `booking_not_found`, `game_not_open`, `game_ended`, `spot_not_found`, `spot_taken` (target held by anyone other than the expected holder) |
| `removeBooking` | `api.admin_remove_booking(request_id, booking_id)` | | `booking_id` | same | `not_allowed`, `booking_not_found`, `game_not_open`, `game_ended` |
| `lookUpPhone` | none (read): calls `findMemberByPhone` | `phone` | `{ personId, displayName }` or empty | owner, or helper with `bookings` | `invalid_phone`, `country_not_allowed` |

Every wrapper is `security invoker`, granted to `authenticated` only, raises `not_signed_in` when `app.session_alive()` is false, builds the person actor and calls its `app` function.

**`app` rule functions** (`security definer`, actor first, request safe through `app.find_request` and `app.save_request`):
- **Lock order** (every booking write, and the same as spec 0005): `app.lock_game(game_id)` (series row, then game row `for update`), then booking rows, then `app.lock_club_money` inside `add_charge` or `reverse_charge`. Nothing takes the money lock before a game lock.
- **The clock**: after `app.lock_game` returns, each function reads `clock_timestamp()` once (the real time now, not the transaction start, so a write that queued behind a burst is judged at the moment it runs) and uses that value for the started, ended and keeper hold checks.
- **Check order** (the first failing check is returned; tests and copy rely on it): request lookup, `not_signed_in` (wrapper), game lock (`game_not_found`), member checks (player writes: the actor; admin writes: `require_power` then the subject's member row), `game_not_open`, `game_started` (player writes) or `game_ended` (admin writes, start plus length passed), `already_booked` or `not_booked` or `booking_not_found`, `spot_not_found`, `spot_taken`, `keeper_spot_held` (player writes), `payer_not_a_member`, then the writes.
- **Player checks** (`app.require_bookable_member(actor, club)`, used by book, move and leave): the actor's member row in the game's club: `active` passes, `blocked` raises `member_blocked`, missing or any other status raises `not_a_member`.
- **Spot checks**: the slot must be an `open` spot of the game (`spot_not_found`), with no active booking (`spot_taken`), and for player writes not held (`app.keeper_held(game, spot, favourite_position, now)`, an empty position counts as `any`, `keeper_spot_held`). A clash on `bookings_active_spot_key` (`23505`) maps to `spot_taken`, and on the per person index to `already_booked`, as the backstop.
- **Payer check**: before inserting, when the price is above zero, `app.payer_for(person)` must have a member row in the club, else `payer_not_a_member`, so `app.add_charge` never fails after the booking row is written.
- **Finding the charge to reverse**: the row in `charges` with `booking_id` = the booking, `kind = 'booking'`, `reverses_charge_id is null`, and no row whose `reverses_charge_id` points at it. None found (free game, or already reversed by a later correction) means nothing to reverse, not an error. `app.reverse_charge` runs with the acting person (the player, or the admin who removed) as the actor, so the money rows record who did it.
- `app.book_spot`: the checks above, picks the slot (AC-3) when none is given, inserts the booking, adds the charge (AC-2), signals.
- `app.move_my_booking`: finds the caller's active booking (`not_booked`); the target equal to its own spot returns success with no write and no signal; else checks the target, updates `spot_id`, signals.
- `app.leave_game`: finds it (`not_booked`), sets `cancelled` and `ended_at`, reverses its booking charge with reason `booking_left`, signals.
- `app.admin_add_booking`: `require_power(actor, club, 'bookings', person)`. With `person_id`: that person (followed through `app.resolve_person`) must have an `active` member row (`member_blocked` / `not_a_member`). With a walk up name: the trimmed name 1 to 40 (`invalid_input`); with a phone, `app.lock_phone(phone)`, then a person holding `people.phone` is followed through `app.resolve_person` and booked (`existing_person = true`, typed name ignored, a `walk_up` member row created when they have none in the club, refused when their row is not `active`), else the walk up person and member row are created. Then the spot checks without the keeper hold, the payer check, insert, charge, signal.
- **Admin writes by `booking_id`**: read the booking's `game_id` without a lock, `app.lock_game(game_id)`, then read the booking again `for update`; when it is no longer `active` (or its game changed) raise `booking_not_found`. A repeated call with the same `request_id` returns the stored first result.
- `app.admin_move_booking`: `require_power(..., 'bookings', its person)`. Target free: a plain move (whatever `expected_holder_booking_id` says). Target held by a booking equal to `expected_holder_booking_id`: swap, by setting both rows to `removed`, then each back to `active` on the other's spot with `ended_at = null`, in that order in one transaction (the `app.reshape_spots` step). Target held by anyone else: `spot_taken`. Signals.
- `app.admin_remove_booking`: sets `removed` and `ended_at`, reverses the charge with reason `booking_removed`, signals.

**Query functions** (`src/features/booking/queries.ts` and the existing `src/features/games/queries.ts`, server only client, caller first, no shared cache):
- `getGame(caller, gameId)` (extended): adds per taken spot `player: { name, isYou }` for callers with an `active` member row in the club only, `myBooking: { slotNo } | undefined`, `viewer: { displayName, favouritePosition } | undefined`, `keepersOpenAt` (`starts_at − keepers_open_hours`, empty when positions matter is off or the hours are 0), and the active bookings in slot order for the list.
- `getOwnerGame(caller, gameId)`: for the owner and helpers with `games` or `bookings`: the game, every active booking (`booking_id`, slot, role, display name, `member_kind`, last 4 phone digits), and the caller's `canBook` (`bookings` power) and `canEdit` (`games`). `undefined` for anyone else.
- `listBookablePlayers(caller)`: for `bookings` holders: the club's `active` members of kind `account`, `walk_up` or `managed`: `person_id`, display name, last 4 digits, kind. No row cap (one club).
- `findMemberByPhone(caller, phone)`: for `bookings` holders: the person on that phone and their display name in the club, or `undefined`.

**Pure helpers** (`src/lib/pitch/`, unit tested):
- `dropTarget(cardCentre, spotCentres, radius = 46)`: the open spot whose screen centre is nearest the card centre within the radius, else `undefined`. Spot centres are read from the rendered spot buttons, so it works on the tilted pitch.
- `keyboardSteps(spots, fromSlot, direction, mayTake)`: the next spot the player may take in slot order, wrapping.
- `keeperHeld(now, keepersOpenAt, role)`: the TS twin used only for drawing; Postgres decides.

**Screens**:
- `/g/[gameId]`: the read only page becomes the booking page of `pages/game.md`: your card in the dock or the right panel, drag, tap then Book, Book a spot, Move spot, Leave game with its `AlertDialog` (laptop) or `Drawer` (phone), the player list, Share, the live dot, every state in its States table, the held keeper style, and the sign in hand off and return (AC-10). Tapping any card opens the full card (laptop panel, phone sheet).
- `/admin/games/[gameId]`: the owner view of `pages/owner-game.md` grows the fill panel with the booked count, the player list (`OwnerPlayerRow`), Add a player (`Dialog` from 768, `Drawer` below, with the shadcn Combobox), Move sheet, Remove and Swap `AlertDialog`s, the draggable flat pitch, and the live listen. Edit and Cancel are shown by the `games` power only.
- Game form (`design-handoff/pages/game-form.md`): one number field "Keeper spots open to everyone" with help "Hours before kickoff. 0 means anyone can take them at once.", after positions matter, hidden while positions matter is off.
- The admin gate (`src/lib/auth/admin-gate.ts`) admits `/admin/games/[gameId]` for `games` or `bookings`; new and edit stay with `games`.
- Dependencies: add `motion` (drag, springs, layout moves) and the shadcn Combobox.

### Value sourcing

| Action | Value produced / displayed | Source |
|---|---|---|
| book, move, leave | the player | the caller's person from the actor (`app.current_actor()`), never an input |
| book, admin add | charge amount | `spots.price_sen` when set, else `games.price_sen`, read under the game lock |
| book, admin add | charge payer | `app.payer_for(person)` inside `app.add_charge` (spec 0002) |
| book, admin add | `pot`, `kind` | fixed `social`, `booking` (spec 0002 value table) |
| leave, remove | reversal reason | fixed codes `booking_left`, `booking_removed` |
| book (no slot) | chosen slot | AC-3 rule over open spots, `club_members.favourite_position` and the keeper hold |
| book, move | keeper hold | `games.positions_matter`, `games.starts_at`, `games.keepers_open_hours`, `spots.role`, database `now()` |
| every write | `club_id` | the game's club |
| every write | game started | `games.starts_at` against the database `now()` |
| admin add | walk up `full_name`, `display_name` | input `walk_up_name`, trimmed |
| admin add | walk up `phone`, existing person | input `walk_up_phone`, E.164 from the dialog (`libphonenumber-js`, `clubs.allowed_phone_countries`), matched on `people.phone` |
| admin add | "This number is {name}" | `findMemberByPhone` |
| game page | names on cards and list | `club_members.display_name` of each booking's person in the club, to callers with an `active` member row only |
| game page | read only booking on a cancelled game | `games.status = 'cancelled'` and `myBooking` |
| every write | started, ended, keeper hold time | `clock_timestamp()` read once after the game lock, against `starts_at`, `duration_minutes`, `keepers_open_hours` |
| book, admin add | payer is a member | `app.payer_for(person)` against `club_members` |
| admin move | expected holder | input `expected_holder_booking_id`, from the booking drawn on the target when the swap was confirmed |
| owner view | read only after the end | `starts_at + duration_minutes` against now |
| game page | "(you)", white edge, `myBooking` | an active booking whose `person_id` is the caller's person |
| game page | your card in the dock | `viewer` from the caller's member row |
| game page | "Keepers until {weekday} {time}" | `keepersOpenAt` shown in `getClubSettings().timeZone` |
| game page | "Playing {n} of {limit}", spots left, Full | count of active bookings, `games.player_limit`, open spots minus active bookings |
| game page | `spot` after sign in | the `spot` query parameter (spec 0004) |
| owner view | Walk-up tag, last 4 digits | `club_members.member_kind`, the last 4 characters of `people.phone` |
| owner view | which tools show | `canBook`, `canEdit` from `getOwnerGame` |
| add dialog | player list | `listBookablePlayers` |
| every write | `request_id` | `crypto.randomUUID()` at the gesture; Retry reuses it |
| live refresh | when to read again | the `game:<id>` signal, reconnect, tab focus |
| game form | `keepers_open_hours` default | 24 in the form and the column default; edit loads `games.keepers_open_hours` |

### Key invariants

- At most one active booking per spot and per person per game (the existing unique indexes, unchanged); a booking's spot is in its game.
- A booking's charge exists exactly when the price at booking was above zero; it is reversed exactly when the booking ends. Moves and swaps never touch money.
- No booking write changes `games.version`, `spots` or the game row's other columns.
- Every booking write takes the game lock before the money lock.
- Player writes act only on the caller's own person and only before `starts_at`. Admin writes work on an open game until its end (start plus length), before or after kickoff.
- A booking row is never written unless its charge can be written too (payer check first), so a booking never exists without the charge its price calls for.
- Booking functions never close or reshape spots; only `app.reshape_spots` (spec 0005) does.

### Security model

- Writes: only through the six `api` wrappers, granted to `authenticated`, each checking `app.session_alive()`. Player functions take no person id. Admin functions call `app.require_power(actor, club, 'bookings', person)`; the owner passes, an active helper with `bookings` passes, anyone else gets `not_allowed` (spec 0004).
- Reads: the game page stays public, but names go only to callers with an `active` member row in the club; visitors (and blocked or merged people) get blank taken cards until feature 23 adds the owner's choice. Phone digits, Walk-up tags and the bookable player list go only to `bookings` or `games` holders. The browser never reads a table; nothing is granted to `anon`.
- The live signal carries no data (spec 0001).
- Personal data shown: display names to signed in members, last 4 phone digits to admins (spec 0004). No receipts or money amounts beyond the price.
- Abuse: a player can book and leave repeatedly; each write is one locked transaction and one signal, cheap at club size. No extra rate limit now (Consequences).

### Configuration required

None new. No new environment variables or credentials.

### Critical test scenarios

- Happy path: a signed in player taps an open defender spot, presses "Book this spot", sees "You're in"; one booking and one charge at the game price exist; a second browser on the page sees the card within a few seconds, verifies **AC-1**, **AC-2**, **AC-11**
- Quick book: a keeper and an "any" player press "Book a spot" 30 hours before kickoff: the keeper lands on slot 1, the other on the first open outfield spot; with only keeper spots left the outfield player gets `keeper_spot_held`; 23 hours before kickoff they get the keeper spot, verifies **AC-3**, **AC-4**
- Concurrency: two players book the same slot in parallel transactions: one saves, the other gets `spot_taken`; one player books two slots in parallel: one saves, the other `already_booked`. A booking that waits on the game lock past `starts_at` gets `game_started`, verifies **AC-7**, **AC-9**
- Admin races: an admin confirms a swap with A, A leaves and C books that spot before the save: `spot_taken`, nobody moves. An admin removes a booking the player just left: `booking_not_found`, one reversal only. Formation change (`app.reshape_spots`) after a swap still keeps everyone placed, verifies **AC-14**, **AC-15**
- Payer: a managed player whose account holder has no member row is booked by an admin: `payer_not_a_member`, no booking and no charge written, verifies **AC-13**
- Idempotency: the same `request_id` sent twice makes one booking and one charge; a failed request retried runs again, verifies **AC-8**
- Leave a paid booking: allocate a payment to the charge, leave: the charge is reversed and the money shows as credit, verifies **AC-6**
- Price change: book at RM 10, edit the price to RM 12, a second player books: charges are 1000 and 1200 sen; `games.version` unchanged by both bookings, verifies **AC-2**, **AC-17**
- Sign in return: a visitor taps slot 5, signs in with a test number, lands back and is booked on slot 5 with `spot` gone from the address; reload books nothing, verifies **AC-10**
- Admin: a `bookings` helper adds a new walk up with no phone after kickoff, adds a walk up typed with an existing player's phone (that player is booked, no new person), swaps two players on a full game, removes one (charge reversed), verifies **AC-13**, **AC-14**, **AC-15**
- Refusals: book after start (`game_started`), on a cancelled game (`game_not_open`), as a blocked member (`member_blocked`), on a closed slot (`spot_not_found`), verifies **AC-9**
- Auth/permission: a visitor gets `not_signed_in` on all six wrappers; a player and a helper without `bookings` get `not_allowed` on the three admin wrappers; a visitor's page data holds no names, verifies **AC-1**, **AC-16**
- Merge: two people with bookings in different games merge: both bookings point at the kept person; undo puts them back (spec 0004 path, unchanged), verifies **AC-16**
- Browser, three sizes: drag your card onto a spot (lift after 6 px, drop within 46 px), drop outside returns it, keyboard pick up, arrows and drop, the axe check passes, verifies **AC-18**

## Build plan

Tracer Bullet: first one thin real thread, a player taps a spot and is booked with their name on the pitch, through the migration, one function, one wrapper, one action and the page. Then each strand thickens: drag, move, leave and live; the keeper hold and the sign in return; the owner tools; the surface close.

1. **Thread: tap a spot and book it.** Migration `pitch_booking`: `keepers_open_hours` on `games` and `game_series` (with the new create and update wrapper signatures, `check_game_input`, `series_from_game`, `open_series_games`; update the game actions, the spec 0005 database tests that call the old signatures, and the generated types to match), `app.require_bookable_member`, `app.keeper_held`, `app.book_spot`, `app.move_my_booking`, `app.leave_game` and their wrappers. Run `pnpm db:types`. Extend `getGame` (names for persons, `myBooking`, `viewer`, `keepersOpenAt`, the list). `bookSpot` with its Zod schema. On `/g/[gameId]`: tap a spot, "Book this spot", "Book a spot", the saving, saved, not saved with Retry, spot taken and full states, "You're in", names on cards, blank cards for visitors, the player list and the teams line, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-7**, **AC-8**, **AC-9**, **AC-17**
2. **Thicken: drag, move, leave, live.** Add `motion`. `dropTarget`, `keyboardSteps` with unit tests. Drag your card (lift, aim, drop, return), keyboard pick up and drop, `moveSpot` and `leaveGame`, the leave confirm, the full card panel and sheet, the live listen with the 1.5 second refresh, reconnect and focus reads, the live dot, the arrive and leave motions and the live region, satisfies **AC-5**, **AC-6**, **AC-11**, **AC-18**
3. **Thicken: keeper hold and the sign in return.** The keeper field on the game form (create, edit, series) and the edit load; the held keeper spot drawing and "Keepers until" line; visitors sent to sign in with `spot`, the automatic booking on return and the address clean up, satisfies **AC-4**, **AC-10**
4. **Thicken: owner tools.** Migration `admin_bookings`: `app.admin_add_booking`, `app.admin_move_booking` (with the lift and reactivate swap and the expected holder check), `app.admin_remove_booking` and their wrappers. `getOwnerGame`, `listBookablePlayers`, `findMemberByPhone`, `addPlayer`, `lookUpPhone`, `moveBooking`, `removeBooking`. The admin gate for `bookings`. On `/admin/games/[gameId]`: the list, Add a player with the Combobox and New walk-up, tap an open spot to add, drag and Move sheet, the swap confirm, Remove, the live listen, Edit and Cancel by `games` only, satisfies **AC-12**, **AC-13**, **AC-14**, **AC-15**
5. **Close the surface.** New error names in `src/lib/errors.ts` and `messages/en.json` (`spot_taken`, `spot_not_found`, `keeper_spot_held`, `already_booked`, `game_full`, `not_booked`, `booking_not_found`, `member_blocked`, `payer_not_a_member`, `game_ended`), the new event names, grants and revokes checked, `pnpm db:advisors` clean, `pnpm db:types` with no diff, the permission checks on every wrapper, and an accessibility and size sweep of both screens, satisfies **AC-16**, **AC-18**, **AC-19**

## Consequences

**Positive**:
- The weekly "is there space?" thread ends: the pitch is the answer, live, for anyone with the link.
- Balances are right from the first booking, so feature 8 adds paying without going back over old bookings.
- One locked function per write keeps every rule (one spot, one booking, keeper hold, money) in one place, which the database tests can hit directly.

**Negative / tradeoffs**:
- Bookings in one game run one at a time (the game lock). Each is milliseconds, so a burst of 20 players still finishes in well under a second, but it is a queue.
- The keeper hold trusts the player's own favourite position. A player can set Keeper on Me to take a held spot. Admins can move them.
- Leaving is free until kickoff until feature 11 adds the cutoff and late rules. A player can drop an hour before the game at no cost.
- Removing a player always reverses the charge, including a no show removed after the game. Feature 11 owns keeping a charge for late drops and no shows.
- A walk up typed twice with no phone and the same name makes two people. The search lists past walk ups to avoid it, and merge (spec 0004) fixes it.
- Visitors see no names until feature 23, so a shared link shows filled spots without who is in them.
- No rate limit on book and leave. A player toggling could send many signals; at club size it is noise, not load.
- Every viewer refreshes after every booking. A link shared widely can pass the 200 live connections of the free plan (spec 0001); extra viewers refresh on focus and on their own actions.
- Booked players are not told when an admin moves or removes them until feature 9; the change is not in an activity record until feature 26.

**Neutral**:
- A swap briefly lifts two bookings to `removed` inside its transaction, the same step `app.reshape_spots` uses, so the database rules stay unchanged.
- A booking on a cancelled game stays active and can not be left or removed until feature 11 settles cancelled games.
- A merge racing a booking write sees the person before the merge; the per person index still stops a double booking, and spec 0004 already refuses a merge of two people booked in the same game. Accepted.
- `api.create_game` and `api.update_game` change signature; the game form actions pass the new field.
- `motion` becomes a dependency; the motion table in `pages/game.md` was already written for it.

## Follow-up

- [ ] Feature 8: read "is this booking paid" from `charge_states`; the pay first timer frees an unpaid spot by the same remove path with a system actor.
- [ ] Feature 9: tell a player when an admin moves, swaps or removes them, and confirm "booking received".
- [ ] Feature 10: the waitlist sits in the reserved place under the pitch; a freed spot from leave or remove offers it.
- [ ] Feature 11: cutoff and late leave rules replace "free until kickoff"; a removal that keeps its charge for no shows.
- [ ] Feature 23: the owner's choice of what visitors see (names, photos) replaces the blank cards.
- [ ] Feature 26: record every booking write, with who did it, in the activity record.
- [ ] Owner check: the 24 hour keeper default, the 0 to 72 range, and that Keeper as a favourite position is the rule for who counts as a keeper (scope owner question, features 14 and 22).
