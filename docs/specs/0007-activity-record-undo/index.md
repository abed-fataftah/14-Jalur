# 0007. Activity record and undo

**Date**: 2026-12-25
**Status**: In Progress

## Summary

Every change in the app (a booking, money, a role, a game, a new member) writes one row to a new add only `activity` table in the same transaction, saying who did it, when, and what it looked like before and after. The owner reads the record per game, per player, and in one club feed. Helpers see only the areas their powers cover. An admin can undo a booking, money, role or power change from the record (or from a short toast right after making it): the undo runs the exact opposite step, is refused with a plain reason when things have changed since, and is recorded too. Nothing is ever edited or deleted. Mistakes are fixed by new rows, the same way money already works.

## Requirements

**User stories**:
- As the owner, I want every change to bookings, money, roles and games recorded with who did it and when, so that I can trace any mistake by me or a helper.
- As the owner or a helper, I want to undo a wrong change in one step, so that fixing a slip at the field takes seconds, not a message thread.
- As the owner, I want to read the record for one game, for one player, and for the whole club, so that I can answer "what happened to my spot?" or "what did this helper do today?".
- As a helper, I want to see the record only for the areas I work in, so that money and roles I don't handle stay private.

**Acceptance criteria**:
- **AC-1**: Every write listed in *Recorded actions* writes exactly one `activity` row in its own transaction, plus one `activity_people` row per person the change is about. The row holds the club, action, area, actor, `request_id`, the linked ids, `before` and `after`. A write that fails or is refused leaves no row. A repeated request (same `request_id`) returns the stored result and writes no second row. A write that changes nothing (moving to the spot you already hold) writes no row.
- **AC-2**: `activity` and `activity_people` are add only. A trigger (`app.reject_activity_change`, raising `activity_is_final`) refuses `update`, `delete` and `truncate` on both, for every role the app uses, including `security definer` functions. Nothing in the record is ever erased.
- **AC-3**: Who reads which rows. The owner reads every row of the club. An active helper reads the rows whose `area` matches a power they hold live (`bookings`, `games`, `payments`, `cash`, `players`). No area maps to the `team` power yet (features 17 to 22 add team actions). The area is the only row rule: a helper reads the whole of each area they hold, their own money rows included, and can never undo their own money (AC-8). Rows with area `owner` are read by the owner only. Players and visitors read nothing (the admin gate turns them away, and the read function returns no rows).
- **AC-4**: `/admin/activity` shows the club feed, newest first, 30 rows per page with "Show more" (keyset paging on `(created_at, id)`, where `created_at` is `clock_timestamp()` at the moment of recording, so rows don't repeat while new ones arrive). The read fetches one row more than the page and drops it, so "Show more" shows only when that extra row exists. Filters: area (only the areas the caller may read), and who did it (a member picked through the existing player search, `listPlayers`, matched across their merge family, plus the fixed choices "System" and "Before records began"). Each row shows: the time in club time (the clock time only for a row from today, else the date and the time, through the next-intl formatter with `getClubSettings().timeZone`), who did it (display name, "System", or "Before records began" for an imported row with no known actor), one plain sentence built from the action and `before`/`after` (for example "Moved Ali from spot 4 to spot 7"), a link to the game when there is one, and its state: "Undone by {name} · {time}", "Undo of: {sentence}" (built from the original row's action and shapes), or an "Imported" badge. An Undo button shows when the row is undoable for this caller (AC-6).
- **AC-5**: `/admin/games/[gameId]` gets an Activity section: the same rows filtered to that game, for the callers who may open that page (owner, helpers with `games` or `bookings`), with the AC-3 row rule still applied (a `bookings` helper sees no money rows). `/admin/players/[memberId]` gets an Activity section: every row linked through `activity_people` to any person in that member's merge family (`app.family_of`), with the AC-3 row rule applied. Both use the same paging as AC-4.
- **AC-6**: A row is undoable when all of these hold: its action is `booking_placed`, `booking_moved`, `booking_swapped`, `booking_ended`, `charge_added`, `payment_recorded`, `role_changed` or `powers_changed`. Its actor kind is `person`. It is not imported. It is not itself an `undo` row. No row undoes it yet. The caller holds the power the original action needs (AC-7, AC-8, AC-9, tested without raising by `app.has_power`). For a booking row, the game is still `open` and not over (start plus length), so the button never shows on a game that ended. Admins may undo a player's own booking actions. System rows, imported rows, game changes, phone moves, merges and new members are shown but never undoable. Merges keep their own undo (spec 0004).
- **AC-7**: Booking undo needs `app.require_power(actor, club, 'bookings', the booking's person)` and the admin write window (`app.require_admin_write`: `game_not_open` when the game is not open, `game_ended` after start plus length). Each one runs only when the booking still looks exactly as the change left it, else `undo_changed_since`. Every person check follows merges first (`app.resolve_person`), as `admin_add_booking` does:
  - `booking_placed`: the booking is still active on `after.slot_no`. The booking becomes `removed`, and its charge is reversed with reason `undo` (money already paid becomes credit, spec 0002). A walk up the add created stays as a person and member (they may have a phone, and history points at them).
  - `booking_moved`: the booking is still active on `after.slot_no`, and `before.slot_no` is an open spot with no active booking (`spot_taken`, `spot_not_found`). It moves back.
  - `booking_swapped`: both bookings are still active on their `after` slots. They trade back in one save, with the lift and reactivate step of spec 0006.
  - `booking_ended`: the person holds no active booking in the game (`already_booked`), `before.slot_no` is open and free (`spot_taken`, `spot_not_found`), their member row is `active` (`member_blocked`, `not_a_member`), and, when a charge is due, the payer check passes (`payer_not_a_member`). A **new** booking row is written on that spot (an ended booking never becomes active again, spec 0006), with `booked_by_person_id` = the undoing admin. The booking is placed through `app.place_booking` with an explicit amount, never `null` (which would bill today's price): `after.amount_sen` when the end reversed a charge, so a new `booking` charge of that same amount is added through `app.add_charge`, and `0` when `after.reversed_charge_id` is absent, so no charge is written and the payer check is skipped. Its payer is whoever `app.payer_for` names now. If the credit the end released has been spent or refunded since, the undo still runs and the player simply owes again; `apply_credit` covers it from any credit they still have.
- **AC-8**: Money undo needs a reason of 1 to 200 characters after trimming (`reason_required`), and `app.require_power` with `payments` (or `cash` when the payment's method is `cash`) on the person whose money it is, so nobody undoes their own money (`own_payment_not_allowed`). `charge_added` runs `app.reverse_charge` with the reason; money set against it is released and becomes the sender's credit. `payment_recorded` runs `app.reverse_payment` with the reason (`payment_already_refunded` when a live refund draws on it); the charges it covered open again and other credit of that payer then covers them (spec 0002). Under the money lock and before calling either function, the undo checks for a live reversal row of that charge or payment and refuses with `undo_changed_since`, so `charge_already_reversed` and `payment_already_reversed` never reach the caller. Any other error those functions raise (`charge_not_found`, `payment_not_found`, `payment_already_refunded`) passes through unchanged.
- **AC-9**: Role and power undo is owner only (`app.require_owner`). The member must still be `active` (else `undo_changed_since`). `role_changed` sets the role back to `before.role` only when the member's role is still `after.role`, and when `before.powers` is not empty (a helper demoted to player lost them, `app.revoke_all_powers`) it grants those powers again. `powers_changed` sets the helper's live powers back to the `before.powers` set only when the member is still a `helper` and the live set still equals `after.powers`. Otherwise both give `undo_changed_since`. `role_changed` compares only the role, by design: undoing a player to helper change after a later `powers_changed` demotes the member and revokes those later powers too, and an undo of that `powers_changed` row then gives `undo_changed_since`. Both run the core role and power steps (*API surface*), so `role_changes` and `helper_powers` keep their history.
- **AC-10**: Undo refusals are named and fixed in this check order: `not_signed_in` (in the wrapper), request lookup, `not_allowed` (the caller is not the owner or an active helper of the club, so a player can't probe activity ids), `activity_not_found` (unknown, or in another club), `activity_not_undoable`, `activity_already_undone`, the power check (`not_allowed`, `own_payment_not_allowed`), `reason_required`, the subject locks, `game_not_open` then `game_ended` (booking undos), then the conflict checks of AC-7 to AC-9 in the order written there (for money, the already reversed check of AC-8), then the writes, where an error raised by the reused `app` functions passes through unchanged. The confirm dialog and the toast show each refusal as a plain sentence from `messages/en.json` (for example "Spot 7 is taken now. Place them by hand from the pitch."). Nothing is written on a refusal.
- **AC-11**: A successful undo writes one more `activity` row: action `undo`, the original's `area`, `undoes_activity_id` = the original, its own `before`/`after` (with any new booking or charge id), the reason, and the original's people. The original then shows "Undone by {name} · {time}". An `undo` row can never be undone (no redo: make the change again instead). Two admins undoing the same row at the same moment: one saves, the other gets `activity_already_undone` (an advisory lock on the activity id, with the unique index on `undoes_activity_id` as the backstop).
- **AC-12**: Undo from the record opens a confirm ("Undo this?" with the row's sentence), an `AlertDialog` from 768 px wide and a `Drawer` below, with a reason field that is required for money and optional otherwise. Quick undo: after an admin add, move, swap or remove on the owner game view, and after a role or power change on the player page, the success toast (its existing success message) carries an "Undo" action. The write's result now includes `activity_id` (read as `undefined` in TypeScript when the write changed nothing, and then no Undo is offered). Pressing Undo sends `undoActivity` at once (no confirm, no reason, since these are never money) with a fresh `request_id`, then a toast says "Undone" or the refusal sentence. The toast uses the Toaster default time and pauses on hover. The record stays the path that is always there, so nothing depends on catching the toast.
- **AC-13**: A migration imports the history that can be known, as rows with `imported = true`, empty `before`, and their real time in `created_at`. The cutoff is per action family, because recording rolls out across build steps 1 to 4: for each imported action, only source rows created before the first non imported row of that same action (or before the migration runs, when that action has none yet) are imported. So a role change made after step 1 but before step 3 is still imported, and nothing is counted twice. What it imports:
  - Bookings placed (`created_at`, actor `booked_by_person_id`, or `unknown` when it is empty, `after.slot_no` from the booking's current spot, `after.amount_sen` from its booking charge) and ended (`ended_at`, actor from the `request_log` row of `leave_game` or `admin_remove_booking` whose stored result names that booking, else `unknown`).
  - Games created (actor from the `request_log` `create_game` row whose result names the game). Games with no such row were opened by the tick and import as `game_opened`, actor `system`.
  - Fields added (`fields` has no actor column: actor from the `request_log` `add_field` row whose stored result names the field, else `unknown`).
  - `role_changes`, with their actor columns.
  - `helper_powers`: one `powers_changed` row per grant (at the row's `created_at`, `before {powers: []}`, `after {powers: [that power]}`) and one per revoke (at `revoked_at`, `before {powers: [that power]}`, `after {powers: []}`). An empty `granted_by_person_id` or `revoked_by_person_id` means actor `system`, not `unknown`.
  - `person_merges` as `people_merged` with their actor columns. A merge with `undone_at` set also imports a `merge_undone` row at `undone_at`, actor from the `request_log` `undo_merge` row whose stored result names the merge, else `unknown` (the table keeps no undoer).
  - Charges and payments that aren't booking charges (`kind <> 'booking'`), with their actor columns; reversal rows import as `charge_reversed` and `payment_reversed`. Booking charges and their reversals belong to the booking rows and are not imported separately.
  - Club members joined: the actor is the person themself for kind `account`; for kinds `managed`, `guest` and `walk_up`, the `booked_by_person_id` of their first booking, else `unknown`; the club owner, made by `system_set_owner`, gets actor `system`.

  Slice 1 booking moves left no trace and are not imported. Each action's Zod schema accepts the partial shape on an imported row (including the one power `powers_changed` rows above). Imported rows are never undoable.
- **AC-14**: A merge never repoints `activity` or `activity_people`. The rows keep the person as they were, and the per player read (AC-5) collects the whole merge family. `app.merge_people` and `app.undo_merge` keep their repoint lists unchanged and each writes its own row (`people_merged`, `merge_undone`). This is a named exception to the AGENTS.md repoint rule, for history tables only.
- **AC-15**: `before` and `after` hold ids, slot numbers, roles, power names, amounts, statuses and at most the last 4 digits of a phone. They never hold a name, a full phone or a file path. Names are read at display time from `club_members.display_name`. Each action's shape is checked on write (`app.record_activity` refuses an unknown action or a shape missing its required keys with `invalid_input`) and parsed with one Zod schema per action on read. A row whose shape fails to parse shows "A change that can't be shown" rather than breaking the list.
- **AC-16**: Every new error name (`activity_not_found`, `activity_not_undoable`, `activity_already_undone`, `undo_changed_since`, `activity_is_final`) is in `src/lib/errors.ts` with its message in `messages/en.json`. `pnpm db:types` shows no diff, `pnpm db:advisors` reports nothing, and the events `activity_undone` and `activity_undo_refused` (with the error name) are sent after each try. The three screens and both dialogs work by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes (WCAG AA). New rows are announced through the polite live region when "Show more" loads them, and every target is 44 px or larger.

## Decision

**Chosen option**: Option 1: one add only `activity` table, written by each `app` write function, with undo as the exact opposite step.

Each top level `app` write function calls `app.record_activity(...)` once, in the same transaction, before `app.save_request`. One `api.undo_activity` wrapper reads the row, checks the power the original needed, checks that the subject still looks as the change left it, runs the opposite step through the existing `app` functions, and records an `undo` row. Reads go through one `api.system_list_activity` function that applies the caller's powers inside Postgres.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

**`activity`** (new, add only)

| Column | Type | Rule |
|---|---|---|
| `id` | `uuid` | primary key, default `gen_random_uuid()` |
| `club_id` | `uuid` | required, references `clubs` |
| `action` | `text` | required, check in the action list below |
| `area` | `text` | required, check in `bookings`, `games`, `payments`, `cash`, `players`, `owner`. Set by `app.record_activity` from the action (and for `payment_*` from the method: `cash` gives `cash`). An `undo` row copies its original's area |
| `actor_kind` | `text` | required, check in `person`, `system`, `unknown`. `unknown` only when `imported` |
| `actor_person_id` | `uuid` | references `people`. Set exactly when `actor_kind = 'person'` (check) |
| `request_id` | `uuid` | optional. Unique when set (one row per request) |
| `game_id` | `uuid` | optional, references `games` |
| `booking_id` | `uuid` | optional, references `bookings`. For a swap, the dragged booking (the other is in `after`) |
| `member_id` | `uuid` | optional, references `club_members`. Set for `role_changed`, `powers_changed`, `member_joined`, and for `phone_moved` (the moved person's member row in the club) |
| `charge_id` | `uuid` | optional, references `charges` |
| `payment_id` | `uuid` | optional, references `payments` |
| `before` | `jsonb` | required, default `'{}'` |
| `after` | `jsonb` | required, default `'{}'` |
| `reason` | `text` | optional, 1 to 200 characters when set |
| `undoes_activity_id` | `uuid` | optional, references `activity`. Unique when set. Set exactly when `action = 'undo'` (check) |
| `imported` | `boolean` | required, default `false`. Check: `not imported or undoes_activity_id is null` |
| `created_at` | `timestamptz` | required, set by `app.record_activity` to `clock_timestamp()` (the moment of recording, not the transaction start, so a write that waited on a lock still sorts by when it happened); imported rows carry their source time |

Every foreign key is `on delete restrict`: people, games and bookings are never hard deleted (feature 24 removes personal data by clearing fields, not rows).

Indexes: `(club_id, created_at desc, id desc)` for the feed, `(game_id, created_at desc, id desc)`, `(club_id, area, created_at desc, id desc)`, `(actor_person_id)`, `(booking_id)`, `(member_id)`, `(charge_id)`, `(payment_id)`, unique `(request_id) where request_id is not null`, unique `(undoes_activity_id) where undoes_activity_id is not null`. Triggers: a new `app.reject_activity_change()` (raises `activity_is_final`; the existing `app.reject_change()` raises the money message) before update or delete (each row) and before truncate (statement). RLS on, all revoked from `anon` and `authenticated`.

**`activity_people`** (new, add only)

| Column | Type | Rule |
|---|---|---|
| `activity_id` | `uuid` | required, references `activity` |
| `person_id` | `uuid` | required, references `people` |

Primary key `(activity_id, person_id)`. Index `(person_id, activity_id)`. Same triggers, RLS and revokes. Not in the `app.merge_people` repoint list (AC-14).

**Relationships**: `activity` 1:N `activity_people`. `activity` 1:0..1 `activity` through `undoes_activity_id`. `activity` N:1 `clubs`, `games`, `bookings`, `club_members`, `charges`, `payments`, `people` (actor). No existing table changes. `role_changes`, `helper_powers` and `person_merges` stay as they are and keep being written: they back their own features, the record is the history.

**Worked out, never stored**: *undone* (an `undo` row points at it), *undoable* (AC-6), the sentence (from the action and the shapes, in the browser's messages).

### Recorded actions

| Action | Area | Written by | Undoable | `before` → `after` (the keys each Zod schema requires) |
|---|---|---|---|---|
| `booking_placed` | bookings | `book_spot`, `admin_add_booking` | yes | `{}` → `{slot_no, charge_id?, amount_sen?, walk_up_created}` |
| `booking_moved` | bookings | `move_my_booking`, `admin_move_booking` (target free) | yes | `{slot_no}` → `{slot_no}` |
| `booking_swapped` | bookings | `admin_move_booking` (swap) | yes | `{slot_no, other_booking_id, other_person_id, other_slot_no}` → `{slot_no, other_slot_no}` (the dragged booking's person is the row's `booking_id` person) |
| `booking_ended` | bookings | `leave_game`, `admin_remove_booking` | yes | `{slot_no}` → `{status, reversed_charge_id?, amount_sen?}` |
| `game_created` | games | `create_game` | no | `{}` → `{starts_at, field_id, players_per_side, price_sen, player_limit, weekly}` |
| `game_updated` | games | `update_game` | no | changed game columns only, both sides; `after.moved` `[{booking_id, person_id, from_slot, to_slot}]` from the reshape (a reshape never ends a booking); `after.series` `started`, `stopped`, `rewritten` or absent, for what the edit did to the weekly series |
| `game_cancelled` | games | `cancel_game` | no | `{status}` → `{status, series_stopped}` (`series_stopped` is what happened: true only when the series was still running and the update stopped it, not the request flag) |
| `series_stopped` | games | `stop_series` | no | `{}` → `{series_id}` |
| `game_opened` | games | `open_series_games` (system, one row per game) | no | `{}` → `{series_id, starts_at}` |
| `field_added` | games | `add_field` | no | `{}` → `{field_id}` |
| `charge_added` | payments | `system_add_charge` (and later person money writes) | yes | `{}` → `{amount_sen, pot, kind, person_id, payer_person_id}` |
| `charge_reversed` | payments | `system_reverse_charge` | no | `{}` → `{reverses_charge_id, amount_sen, released_sen}` |
| `payment_recorded` | payments or cash | `system_record_payment` | yes | `{}` → `{direction, method, amount_sen, charge_ids}` |
| `payment_reversed` | payments or cash | `system_reverse_payment` | no | `{}` → `{reverses_payment_id, amount_sen}` |
| `role_changed` | owner | `set_role`, `system_set_owner` (its `owner_set` path) | yes (person actor) | `{role, powers}` → `{role, powers}` (live powers before and after, sorted; a demotion to player empties them) |
| `powers_changed` | owner | `set_helper_powers` | yes | `{powers}` → `{powers}` (sorted arrays) |
| `phone_moved` | owner | `move_phone`, `system_set_owner` (its `owner_moved` path, actor system) | no | `{last4}` → `{last4}` |
| `people_merged` | owner | `merge_people` | no | `{}` → `{merge_id, keep_person_id, merged_person_id}` |
| `merge_undone` | owner | `undo_merge` | no | `{}` → `{merge_id}` |
| `member_joined` | players | `complete_sign_up` (it takes `p_auth_user_id`, not an actor: the person actor is built from the person row it returns; this includes a takeover of an owner entered record) | no | `{}` → `{member_kind, claimed}` (`claimed` is true when sign up took over a person or member row that already existed) |
| `undo` | the original's | `undo_activity` | never | the state undone from → the state now, plus `new_booking_id?`, `new_charge_id?`, `reversal_id?` |

A walk up created by `admin_add_booking` is part of its `booking_placed` row, not a separate `member_joined`. `walk_up_created` is true only when the add inserted a new `people` row; a member row added for a person who already existed counts as false. `system_set_owner` with result `no_change`, `set_role` with `changed: false`, and `complete_sign_up` on its branch where the person and member row already exist and nothing is written, record nothing. `open_series_games` records inside its per series block: if recording fails there, that series is skipped with the existing warning log and the next tick tries again (accepted). Money moved inside a booking write (the charge on booking, the reversal on leave) is part of the booking row, not a separate money row. `apply_credit` allocations are a consequence, not a change, and are not recorded. Feature 16 adds profile edits (area `players`).

**The `game_updated` sentence.** One message key per changed column (`price_sen` "the price", `starts_at` "the start time", `field_id` "the field", `players_per_side` "the team size", `player_limit` "the player limit", and so on), joined by next-intl's list format into one sentence ("Changed the price and the start time"). Then ", moved {count} players" when `after.moved` is not empty, and one suffix per `after.series` value ("and started a weekly series", "and stopped the weekly series", "and changed the weekly series"). This lives in `ActivitySentence`, the one place sentences are built.

### State transitions

- **Activity row**: live, then undone (an `undo` row points at it). Undone is final. An `undo` row has no states.
- **Booking under undo**: as spec 0006. Undoing `booking_ended` makes a new active row; the ended row stays ended.

### API surface

**Server Actions** (new feature folder `src/features/activity/`: `actions.ts`, `queries.ts`, `schemas.ts`, `components/`).

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `undoActivity` | `api.undo_activity(request_id, activity_id, reason)` | `activity_id` req, `reason` opt (required for money) | `undo_activity_id`, `activity_id` | the power the original needs (AC-6 to AC-9) | `not_signed_in`, `activity_not_found`, `activity_not_undoable`, `activity_already_undone`, `not_allowed`, `own_payment_not_allowed`, `reason_required`, `undo_changed_since`, `spot_taken`, `spot_not_found`, `already_booked`, `member_blocked`, `not_a_member`, `payer_not_a_member`, `game_not_open`, `game_ended`, `payment_already_refunded`, `charge_not_found`, `payment_not_found` |

`api.undo_activity` is `security invoker`, granted to `authenticated` only, raises `not_signed_in` when `app.session_alive()` is false, builds the person actor and calls `app.undo_activity(actor, request_id, activity_id, reason)` (`security definer`, request safe through `app.find_request` and `app.save_request`).

**Existing write results**: every wrapper in *Recorded actions* adds `activity_id` to its stored result (empty when the write changed nothing). The booking, role and power Server Actions pass it on so the toast can offer Undo.

**`app` functions**:
- **How existing functions are replaced.** Each replaced function starts from its latest definition in `supabase/migrations/`, not its first. For example, `app.undo_merge` and `app.system_set_owner` were last redefined in `20261224120000_review_fixes.sql`, and `create_game`, `update_game` and `open_series_games` in `20261225120000_pitch_booking.sql`. `app.place_booking` (today `returns uuid`), `app.end_booking` and `app.reshape_spots` (today `returns void`) change their return type, so each needs `drop function` and then `create function`, not `create or replace`. Every caller is recreated in the same migration.
- `app.record_activity(actor, club_id, action, request_id, game_id, booking_id, member_id, charge_id, payment_id, before, after, reason, person_ids uuid[], undoes_activity_id default null)`: checks the action and its required keys (`invalid_input`), sets `area`, inserts the row and its `activity_people` rows (`person_ids` without duplicates or nulls), returns the id. Called once by each top level write, after its own writes and before `app.save_request`, never by inner helpers (`add_charge`, `reverse_charge`, `end_booking`, `reshape_spots`).
- **Core steps pulled out of existing functions** (no request handling, no recording, called by both the forward function and the undo, which keeps one copy of each rule):
  - `app.set_role_core(actor, member, new_role)` and `app.set_helper_powers_core(actor, member, powers)` from `app.set_role` and `app.set_helper_powers`, which become thin request safe shells around them.
  - `app.swap_bookings(a, b)`: the lift and reactivate step now inline in `app.admin_move_booking`.
  - `app.place_booking` gains an optional amount (`null` means the game or spot price, as today; `0` means no charge, so no charge is written and the payer check is skipped; any other value is charged as given) and returns the booking id plus the charge id and amount it wrote. It already writes `booked_by_person_id` from its actor, so the undo, which passes the undoing admin as actor, needs no extra parameter.
  - `app.end_booking` returns the reversed charge id and amount (empty when there was none).
  - `app.reshape_spots` returns its moves as `[{booking_id, person_id, from_slot, to_slot}]`.
- `app.has_power(actor, club, power, subject)`: the boolean twin of `app.require_power` (same rules, never raises), for `can_undo`.
- `app.undo_activity(actor, request_id, activity_id, reason)`: `pg_advisory_xact_lock` on the request id, `app.find_request`, the owner or active helper gate (`not_allowed`), read the row (`activity_not_found` when missing or not in `app.actor_club(actor)`), `activity_not_undoable`, `activity_already_undone`, `pg_advisory_xact_lock(hashtextextended(activity_id::text, 7))` then check undone again, then the power check, the reason check, the subject locks in the existing order (`app.lock_game` before booking rows before the money lock; the member row `for update` for role and powers), the admin write window for booking undos, the conflict checks (for money, a live reversal row of the charge or payment gives `undo_changed_since`, checked under the money lock before calling `reverse_charge` or `reverse_payment`), the opposite step through the core steps (`end_booking`, `swap_bookings`, `place_booking` with the stored amount or `0`, the move update, `reverse_charge`, `reverse_payment`, `set_role_core`, `set_helper_powers_core`), `app.signal_game` for booking undos, `app.record_activity(... 'undo' ...)`, then `app.save_request`. A clash on the unique `undoes_activity_id` index (`23505`) maps to `activity_already_undone`.
- `app.activity_undoable(row, actor)`: the AC-6 test (through `app.has_power`, plus the game window for booking rows), used by the read for `can_undo` and by `undo_activity`. Other conflicts are not checked on read; they are checked on the tap.
- The power each action needs, in one place (`app.activity_power(row)`): `booking_*` → `bookings` on the booking's person; `charge_added` → `payments` on the charge's person; `payment_recorded` → `payments`, or `cash` when the method is `cash`, on the payer; `role_changed`, `powers_changed` → owner.

**Read** (follows `api.system_list_players`):
- `api.system_list_activity(viewer_person_id, club_id, game_id, family_person_id, area, actor_filter, after_created_at, after_id, max_rows default 30)`, `security invoker`, granted to `service_role` only, a thin shell over `app.list_activity` (`security definer`, owned like the other `app` functions), the same pattern as `api.system_list_players`, so the table revokes don't block it. `viewer_person_id` comes only from `getCaller()` on the server. It returns up to `max_rows + 1` rows; the extra row only tells the caller that there is another page. Works out the viewer's readable areas from their member row and live powers (owner: all; helper: their powers; anyone else: none), then returns, newest first: `id`, `created_at`, `action`, `area`, `actor_kind`, actor display name, `game_id` with the game's `starts_at` and field name, the people (`person_id`, display name, last 4 phone digits, shown to every viewer the read admits, which is the owner and active helpers only), `before`, `after`, `reason`, `undoes_activity_id` with the original row's `action`, `before`, `after` and people (for "Undo of: {sentence}"), the undo row's id, actor name and time when undone, `imported`, `can_undo`. `family_person_id` filters to rows linked to any person in `app.family_of(app.resolve_person(id))`. `actor_filter` is a person id (matched on `app.family_of(app.resolve_person(id))`, since actors are never repointed), `system`, or `unknown`. A person with no member row in the club shows their `people.full_name`, and a person merged away shows the kept person's display name.
- `listActivity(caller, filter)` in `src/features/activity/queries.ts`: calls it with the caller's person, parses each row with the per action Zod schema (a failed parse becomes the "can't be shown" row), drops the extra row, and returns `{ rows, nextCursor }`, where `nextCursor` is the last kept row's `(created_at, id)` when the extra row came back, else `undefined`.

**Screens** (built to `design.md` and the existing admin patterns, no new design):
- `ActivityList` (`src/features/activity/components/`): the rows, the state badges, the Undo button, "Show more". Used by all three screens.
- `ActivitySentence`: the action and shapes to one next-intl sentence with names; one message key per action and per booking end status.
- `UndoConfirm`: `AlertDialog` from 768 px, `Drawer` below, with the reason `Input` (required for `charge_added` and `payment_recorded`).
- `/admin/activity`: the feed with the area `ToggleGroup` and the who `Combobox` (members from `listPlayers` search, plus "System" and "Before records began"). The admin gate admits the owner and any active helper; the read decides the rows. An "Activity" link in the owner shell nav.
- `/admin/games/[gameId]` and `/admin/players/[memberId]`: an Activity section under the existing content.
- The quick undo toast: the write's existing `toast.success(message)` gains `{ action: { label: Undo } }`, from the owner game view and the player page. Its text stays the existing success message, with no row sentence (no names, no extra read).

### Value sourcing

| Action | Value produced / displayed | Source |
|---|---|---|
| every recorded write | actor | the `p_actor` the wrapper built (`app.current_actor()`), or the system actor |
| every recorded write | `club_id`, `game_id`, `booking_id`, `charge_id`, `payment_id`, `member_id` | the rows the write locked or wrote |
| every recorded write | `area` | fixed per action in `app.record_activity`; `payment_*` from `payments.method` |
| every recorded write | the people | the booking's person (both on a swap), the member's person, the charge's person and payer, the payment's payer, the merge's two people, the reshape's moved and ended bookings' people |
| `booking_*` | slots | `spots.slot_no` of the booking's spot before and after, read under the game lock |
| `booking_placed`, `booking_ended` | `amount_sen`, charge ids | the charge `add_charge` wrote, or the one `end_booking` reversed |
| `role_changed`, `powers_changed` | old and new role and powers | the member row and live `helper_powers` rows before and after, under the member lock |
| `phone_moved` | last 4 digits | the last 4 characters of the old and new `people.phone` |
| undo of `booking_ended` | the charge amount | the ended row's `after.amount_sen` (what was owed), not today's price; `0` (no charge) when `after.reversed_charge_id` is absent |
| undo of `booking_ended` | `booked_by_person_id` | the undoing actor, which `app.place_booking` already writes from its actor |
| undo (money) | "already reversed" | a live reversal row of the charge or payment, read under the money lock |
| undo | reversal reason for a booking undo | the fixed code `undo` |
| undo (money) | reversal reason | the `reason` input, trimmed |
| undo | conflict test | the subject's current row against the original's `after` |
| read | readable areas | the viewer's `club_members.role` and live `helper_powers`, in Postgres |
| read | names | `club_members.display_name` of the actor and each person in the club; "System" and "Before records began" from messages |
| read | time shown | `created_at` in `getClubSettings().timeZone`, through the next-intl formatter: the time only for today, else date and time |
| read | "Show more" shown | the read returned `max_rows + 1` rows |
| feed filter | the who choices | `listPlayers` search, plus "System" and "Before records began" from messages |
| `game_updated` | the sentence | one message key per changed column, joined by the next-intl list format, plus the moved and series suffixes |
| `game_cancelled` | `series_stopped` | whether the cancel's series update actually stopped a running series |
| `member_joined` | actor | the person row `complete_sign_up` returns |
| read | game link text | the game's `starts_at` and field name |
| read | "Undone by {name} · {time}" | the `undo` row pointing at it |
| read | `can_undo` | `app.activity_undoable(row, viewer actor)` |
| per player read | which rows | `activity_people.person_id` in `app.family_of(app.resolve_person(member's person))` |
| paging | the cursor | the last row's `(created_at, id)` |
| quick undo toast | `activity_id` | the write's stored result |
| quick undo toast | the toast text | the existing success message of that write |
| "Undo of: {sentence}" | the original change | the original row's `action`, `before`, `after` and people, returned with the undo row |
| swap sentence | who held which slot | the booking's person on `slot_no`, `before.other_person_id` on `other_slot_no` |
| `role_changed` | powers before and after | live `helper_powers` rows before and after `set_role_core` |
| undo of `role_changed` | powers to give back | `before.powers` |
| `game_updated` | moved bookings | the moves `app.reshape_spots` returns |
| `booking_placed`, `booking_ended` | charge id and amount | the return of `app.place_booking` and `app.end_booking` |
| `can_undo` | power held | `app.has_power` |
| backfill | which source rows | per action: those created before the first non imported row of that same action, or before the migration ran |
| backfill | game created or opened by the tick | a `request_log` `create_game` row naming the game, or none |
| every undo | `request_id` | `crypto.randomUUID()` at the tap; Retry reuses it |
| backfill | actor of an ended booking, a game create, a field add or a merge undo | the `request_log` row whose stored result names the row, else `unknown` |
| backfill | actor of a power grant or revoke | `granted_by_person_id` or `revoked_by_person_id`, `system` when empty |
| backfill | actor of a placed booking | `booked_by_person_id`, `unknown` when empty |

### Key invariants

- One `activity` row per successful recorded request, written in the same transaction as the change. No change without its row, no row without its change.
- `activity` and `activity_people` are never updated or deleted.
- A row is undone at most once; an `undo` row is never undone.
- Undo never forces: it runs only when the subject still matches the original's `after`, and it goes through the same internal steps and locks as the forward action, so every existing rule (one active booking per spot and per person, money limits, nobody handles their own money) still holds.
- Undo of a booking end makes a new booking row; ended bookings never come back to life.
- `before` and `after` never hold names, full phones or file paths.
- Permissions for reads and undo are decided inside Postgres, from the member row and live powers, never from the session token.
- Merges never touch the record.

### Security model

- Writes: the record is written only by `app` functions. The one new write wrapper, `api.undo_activity`, is granted to `authenticated`, checks `app.session_alive()` first, and checks the original action's power through `app.require_power` or `app.require_owner`. Undo inherits the own money rule (`own_payment_not_allowed`).
- Reads: only through `api.system_list_activity` (service role, called from the server after `getCaller()`), which filters by area from the viewer's role and live powers. Players and visitors get no rows. Nothing is granted to `anon` or `authenticated` on the tables.
- Personal data: display names (resolved at read) and last 4 phone digits, shown only to the owner and active helpers, since nobody else gets rows. The read redacts nothing inside a row: the area rule decides which rows a viewer gets, so money rows (`payments`, `cash`) reach only those power holders, and a `bookings` helper sees the amount on booking rows, which is the game price already visible to them.
- Compliance: the record is personal data under Malaysia's PDPA (feature 24). It holds ids, not names, so a deleted account later shows as "former player" without editing history.

### Configuration required

None new. No new environment variables or credentials.

### Critical test scenarios

- Happy path: an admin removes Ali from spot 4: one `booking_ended` row with Ali linked and the charge reversal id; the toast offers Undo; pressing it books Ali on spot 4 again with a new booking and a new charge of the same amount; the first row shows "Undone by…", verifies **AC-1**, **AC-7**, **AC-11**, **AC-12**
- Conflict: Ali is removed, Sam books spot 4, the admin undoes: `spot_taken`, nothing written, the dialog names the reason. Ali left, then booked spot 9, undo of the leave: `already_booked`. A moved booking moved again by the player, undo of the first move: `undo_changed_since`, verifies **AC-7**, **AC-10**
- Free rebook: a booking with no charge (price 0 then) is removed, the price is raised, the removal is undone: the new booking has no charge, verifies **AC-7**
- Money already reversed: a charge reversed by hand, then undo of its `charge_added`: `undo_changed_since`, not `charge_already_reversed`, verifies **AC-8**, **AC-10**
- Swap undo: swap A and B, undo: both are back; swap, then B leaves, undo: `undo_changed_since`, verifies **AC-7**
- Race: two admins undo the same row in parallel transactions: one saves, the other gets `activity_already_undone`; the same `request_id` twice returns the first result and writes one undo row, verifies **AC-1**, **AC-11**
- Money: a person actor adds a charge (app level), a `payments` helper undoes it without a reason (`reason_required`), with one (reversed, credit released); the helper undoing a charge on their own balance gets `own_payment_not_allowed`; undoing a payment with a live refund gives `payment_already_refunded`, verifies **AC-8**
- Roles: player to helper, undo: back to player; player to helper to player, undo of the first: `undo_changed_since`; a helper with `bookings` and `cash` demoted to player, undo: helper again with both powers; powers changed, then the helper demoted, undo of the powers change: `undo_changed_since`; a helper trying any of it gets `not_allowed`, verifies **AC-9**
- Probe: a player calls `api.undo_activity` with a real activity id: `not_allowed`, before any state is revealed, verifies **AC-10**
- Readers: a `bookings` helper's feed holds booking rows and no money, owner or games rows; a `payments` helper sees `payment_recorded` rows but not cash ones; a player calling the read gets no rows; a visitor on `api.undo_activity` gets `not_signed_in`, verifies **AC-3**, **AC-5**
- Undoable: a system `game_opened` row, an imported row, an `undo` row and a `game_updated` row show no Undo, and `api.undo_activity` on each gives `activity_not_undoable`, verifies **AC-6**
- Add only: `update`, `delete` and `truncate` on both tables raise, also from a `security definer` function, verifies **AC-2**
- Merge: two people with history merge; the record rows are unchanged; the kept person's page shows both histories; undo the merge, both pages still show their own rows, verifies **AC-14**
- Backfill: on a database seeded with Slice 1 data, the migration imports bookings, games (tick games as `game_opened`), roles, powers, merges and non booking money with the right actors or `unknown`, no booking charge twice, all `imported`, none undoable, and every imported row renders a sentence (not the fallback). A role change made after the booking removal starts recording, but before the backfill runs, is imported once; the booking removal recorded live is not imported again, verifies **AC-13**
- Paging: 75 rows, three pages of 30, 30 and 15 with no repeats while a new row arrives between pages, and no "Show more" after the third; exactly 60 rows give two pages and no "Show more" on the second, verifies **AC-4**
- Shapes: `app.record_activity` with a missing required key gives `invalid_input`; a row with a bad shape renders the fallback sentence, verifies **AC-15**
- Browser, three sizes: open the feed, filter to bookings, undo a removal from the confirm by keyboard; quick undo from the toast on the owner game view; the axe check passes, verifies **AC-4**, **AC-12**, **AC-16**

## Build plan

Tracer Bullet: first one thin real thread through every layer, an admin removes a player, the row shows on the owner game page, and Undo puts the player back. Then each strand thickens: every booking write and the toast, the other areas and the three screens, money and the backfill, then the surface close.

1. **Thread: remove, see it, undo it.** Migration `activity_record`: both tables with their checks, indexes, `app.reject_activity_change` triggers and revokes; `app.record_activity` (with the shape checks for the booking actions); `app.has_power`, `app.activity_undoable`, `app.activity_power`; `app.end_booking` returning the reversed charge; `app.place_booking` with the optional amount (`0` means no charge) and its new return (both dropped and created again, since the return type changes, with every caller recreated from its latest definition); `app.admin_remove_booking` replaced to record `booking_ended`; `app.undo_activity` with the `booking_ended` branch only, and `api.undo_activity`; `api.system_list_activity` with `game_id` only and the AC-3 area rule. Run `pnpm db:types`. `listActivity`, `undoActivity` and its Zod schema, `ActivityList`, `ActivitySentence` for `booking_ended` and `undo`, `UndoConfirm`, and the Activity section on `/admin/games/[gameId]`, satisfies **AC-1**, **AC-2**, **AC-5**, **AC-6**, **AC-7**, **AC-10**, **AC-11**
2. **Thicken: every booking write and the quick undo.** Pull the swap out into `app.swap_bookings`. Replace `book_spot`, `move_my_booking`, `leave_game`, `admin_add_booking`, `admin_move_booking` to record their actions and return `activity_id`; the three other booking undo branches; the toast with Undo on the owner game view; sentences for every booking action. Rerun the spec 0006 database tests; the only expected change is the `activity_id` key in results compared whole (`toEqual` in `tests/db/booking.test.ts`), which is updated, satisfies **AC-1**, **AC-7**, **AC-12**
3. **Thicken: games, owner and players, and the screens.** Pull out `app.set_role_core` and `app.set_helper_powers_core`, and make `app.reshape_spots` return its moves. Replace `create_game`, `update_game` (with the reshape's moved and ended bookings), `cancel_game`, `stop_series`, `open_series_games`, `add_field`, `set_role`, `system_set_owner`, `set_helper_powers`, `move_phone`, `merge_people`, `undo_merge`, `complete_sign_up`; the role and power undo branches; the toast on the player page; the full read filters (`family_person_id`, `area`, `actor_filter`, paging); `/admin/activity` with filters and the nav link; the Activity section on `/admin/players/[memberId]`. Rerun the spec 0004 and 0005 tests, updating only whole result comparisons for the new `activity_id` key, satisfies **AC-1**, **AC-3**, **AC-4**, **AC-5**, **AC-9**, **AC-12**, **AC-14**
4. **Thicken: money and the history.** Replace `system_add_charge`, `system_record_payment`, `system_reverse_charge`, `system_reverse_payment` to record; the money undo branches with the reason; the money sentences. The backfill as its own migration `activity_backfill` (it runs once on every environment, after the earlier steps, and imports per action only source rows older than the first live row of that same action, per AC-13, so writes made between build steps are still imported once), with the Zod schemas accepting imported partial shapes, satisfies **AC-1**, **AC-8**, **AC-13**
5. **Close the surface.** The shape checks and Zod schemas for every action and the fallback row; the error names and messages; the events; grants and revokes checked; `pnpm db:advisors` clean; `pnpm db:types` with no diff; a privacy check that no `before`/`after` holds a name or a full phone; a database test that calls every write wrapper in *Recorded actions* once and checks it wrote exactly one activity row (the guard against a future function forgetting to record), and that fails when `pg_proc` lists an `api` write wrapper missing from its list (so a new wrapper can't skip it silently); the accessibility and size sweep of the three screens, the dialog and the toast, satisfies **AC-15**, **AC-16**

## Consequences

**Positive**:
- Any slip by the owner or a helper is visible and one tap from being fixed, so helpers can be given powers with less worry.
- Feature 8 and every later admin screen get history and undo by calling `app.record_activity` and adding one undo branch, instead of building their own.
- Undo reuses the forward steps and their locks, so it can't break the one spot, money or own money rules.
- History holds ids, not names, so renames and a later account deletion show correctly without editing the past.

**Negative / tradeoffs**:
- About twenty existing `app` functions are replaced to add one call each, and five core steps are pulled out of them (role, powers, swap, place, end) plus a return from `reshape_spots`. That's a wide change across finished features, so the spec 0004, 0005 and 0006 database tests must pass at each step, changed only where they compare whole results.
- Forgetting `app.record_activity` in a new write function is silent in the database. The "one row per wrapper" test in build step 5 is the guard, and AGENTS.md should name the rule.
- Undoing a booking end can leave the player owing again when the credit it released was spent meanwhile. That's the honest result, and the balance shows it.
- A series whose recording fails in the tick skips that tick, as any other error there does today.
- Booking undo works only while the game is open and not over (the admin write window of spec 0006). After the game ends, a wrong removal is fixed by money steps (feature 11 and 13), not by undo.
- Money undo has no person path to test through a wrapper until feature 8: today only system wrappers write money, and system rows are not undoable. Its branches are tested at the `app` level now.
- Every new action needs a shape, a Zod schema and a sentence in `messages/en.json`, which is three places to keep in step.
- The record grows forever. At club size (a few thousand rows a month) that is small, and the indexes keep reads fast. There's no archiving.
- Imported history is partial: Slice 1 moves and swaps left no trace, and some actors show as "Before records began".
- The quick undo toast stays 4 seconds (the Toaster default). That's short at the field, but the record is always there.

- Keyset paging on `clock_timestamp()` never repeats a row, but a row stamped just before a page loads and committed just after can be missed by "Show more". Reloading the page shows it. That's acceptable at club size.
- Undoing `booking_placed` or `booking_ended` checks that the member is `active` without locking the member row, the same as `admin_add_booking` today. A block landing at the same moment (feature 13) could slip past once.

**Neutral**:
- `role_changes`, `helper_powers` and `person_merges` keep being written beside the record, so roles are stored twice (once as state, once as history).
- Merges never repoint the record, which is an exception to the AGENTS.md rule, limited to history tables.
- The "can I undo this" button reflects powers and state at read time. Conflicts show only on the tap.

## Follow-up

- [ ] Feature 8: record receipt uploads, approvals, rejections and cash entries; an approval undo is a `reverse_payment` branch; the quick undo toast on money opens `UndoConfirm` for the reason; add wrapper level database tests for money undo.
- [ ] Feature 9: decide whether a player is told when an admin undoes a change to their booking (same notice as a move or remove).
- [ ] Feature 11: record no show marks, late rules and game cancel credits, and decide which are undoable.
- [ ] Feature 13: record balance adjustments and blocks; a balance adjustment undo is the `charge_added` or `payment_recorded` branch.
- [ ] Feature 16: record profile edits (area `players`); show a player their own history from this record.
- [ ] Feature 24: confirm the record's retention under the privacy notice; names resolve to "former player" after deletion.
- [ ] Feature 28: a query can point at an activity row.
- [ ] `/sync`: add to AGENTS.md `## Rules`: every top level `app` write calls `app.record_activity` once, and history tables (`activity`, `activity_people`) are exempt from the merge repoint list.
