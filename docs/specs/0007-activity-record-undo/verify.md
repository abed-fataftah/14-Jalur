# Verify: activity record & undo · spec 0007 · updated 2026-12-26 (build step 5)
_Steps derived from spec 0007 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones. Build steps 1 and 2 so far; later steps add their own._

## UI / manual
- [x] Sign in as the owner, open `/admin/games/<an open game>`, press Remove on a booked player and confirm → an Activity section under the pitch shows "Removed {name} from spot {n}", "{owner} · {time}" in club time, and an Undo button → AC-1, AC-5
- [x] Press Undo on that row → "Undo this?" opens with the row's sentence and "Reason (optional)"; focus starts on "Keep it"; at 768 px and wider it is a dialog, below 768 px a bottom drawer → AC-12
- [x] Confirm Undo → toast "Undone"; the player is back on the same spot; a new top row reads "Undo of: Removed {name} from spot {n}"; the original row now reads "Undone by {owner} · {time}" and has no Undo button → AC-7, AC-11
- [x] Remove a player, have someone else take that spot, then Undo the removal → the confirm stays open and says "Spot {n} is taken now. Place them by hand from the pitch."; nothing changes on the pitch → AC-7, AC-10
- [x] Remove a player, book that same player onto another spot, then Undo → "{name} is already booked in this game." → AC-7, AC-10
- [x] Do the whole flow by keyboard only (Tab to Undo, Enter, Tab to the confirm's Undo, Enter) and with a screen reader: the Undo button is read as "Undo: {sentence}", the refusal is announced → AC-12, AC-16
- [x] Sign in as a helper with only the `games` power and open the same game → the Activity section shows no booking rows → AC-3, AC-5
- [x] With more than 30 recorded changes on one game, "Show more" appears, loads the next rows without repeats, and announces how many were shown → AC-4

## Commands (database, run against the local stack)
- [x] `app.admin_remove_booking` as the owner → exactly one `activity` row (`booking_ended`, area `bookings`, actor the owner, `before {slot_no}`, `after {status: removed, reversed_charge_id, amount_sen}`) and one `activity_people` row for the booked person; the result carries `activity_id` → AC-1
- [x] The same remove with the same `request_id` again → the stored result, still one row → AC-1
- [x] A remove that is refused (another club's game, a booking already ended) → no `activity` row → AC-1
- [x] `update`, `delete` and `truncate` on `activity` and `activity_people`, also from a `security definer` function → `activity_is_final` → AC-2
- [x] `app.undo_activity` on that row → a new booking on `before.slot_no`, `booked_by_person_id` = the undoing admin, a new booking charge of `after.amount_sen` (not today's price); one `undo` row with `undoes_activity_id`, the same people, the same area → AC-7, AC-11
- [x] Remove a booking that had no charge (price 0 then), raise the game price, undo → the new booking has no charge → AC-7 (Value sourcing: undo amount from `after.amount_sen`, 0 when `after.reversed_charge_id` is absent)
- [x] Undo the same row twice (two request ids) → the second gives `activity_already_undone`; two parallel transactions → one saves, the other `activity_already_undone` → AC-11
- [x] Undo an `undo` row → `activity_not_undoable` → AC-6, AC-11
- [x] A player calls `api.undo_activity` with a real activity id → `not_allowed`, before anything about the row is told; a visitor → `not_signed_in` → AC-10
- [x] A helper without `bookings` undoes a booking row → `not_allowed` → AC-7, AC-10
- [x] Undo after the game is cancelled → `game_not_open`; after start plus length → `game_ended` → AC-7, AC-10
- [x] `api.system_list_activity` for a player's person → no rows; for a `bookings` helper → booking rows with `can_undo` true; for a `games` only helper → no booking rows → AC-3, AC-6
- [x] `api.system_list_activity` returns at most `max_rows + 1` rows, newest first by `(created_at, id)`; paging with the last row's `(created_at, id)` repeats nothing → AC-4
- [x] A name shown in the read follows a rename of `club_members.display_name`, and a merged away person shows the kept person's name; `before`/`after` hold no names or phones → AC-15 (Value sourcing: names from `club_members.display_name` at read)
- [x] `pnpm db:advisors` → no issues; `pnpm db:types` → no diff → AC-16

## Acceptance-criteria coverage (build step 1)
- AC-1: remove records one row, repeat and refusal write none · AC-2: add only triggers · AC-3: who reads which rows (bookings area only so far) · AC-4: paging and Show more · AC-5: the game page section · AC-6: undoable rules for `booking_ended` · AC-7: the `booking_ended` undo and its conflicts · AC-10: refusal order and messages · AC-11: the undo row and the race · AC-12: the confirm (the quick undo toast comes in build step 2) · AC-15, AC-16: partly, closed in build step 5

## Build step 2: every booking write, the booking undos, the quick undo toast

### UI / manual
- [x] On the owner game view, remove a player → the toast "{name} removed" has an Undo action; press it → toast "Undone", the player is back on the same spot, and the record shows the undo → AC-12, AC-7
- [x] Move a player from the list to an open spot → the toast has Undo; press it → the player is back on the old spot → AC-12, AC-7
- [x] Drag a player onto a taken spot and confirm the swap → the toast has Undo; press it → both players are back where they were → AC-12, AC-7
- [x] Add a member and add a new walk up → each toast has Undo; press it → the booking ends, the walk up stays in the players list → AC-12, AC-7
- [x] Move a player, then move them again, then press Undo on the first move's toast (or record row) → "This has changed since, so it can not be undone. Fix it by hand." → AC-7, AC-10
- [x] Move a player from spot 4 to 7, let someone take spot 4, then undo → "Spot 4 is taken now. Place them by hand from the pitch." → AC-7, AC-10
- [x] Hover the toast → it stays while the pointer is on it → AC-12
- [x] The record reads: "Booked {name} on spot {n}", "Added {name} as a new walk up on spot {n}", "Moved {name} from spot {a} to spot {b}", "Swapped {name} on spot {a} with {other} on spot {b}", "{name} left spot {n}" → AC-4

### Commands (database)
- [x] `api.book_spot`, `api.move_my_booking`, `api.leave_game`, `api.admin_add_booking`, `api.admin_move_booking` (a move and a swap) each write exactly one `activity` row and return its `activity_id`; a swap links both people → AC-1
- [x] A move onto the spot already held → no row, `activity_id` null → AC-1
- [x] `admin_add_booking` with a new walk up → `after.walk_up_created` true; with a phone that belongs to someone, or a member → false → AC-1 (Value sourcing: walk_up_created only when a new people row was made)
- [x] Undo of `booking_placed` → the booking ends as `removed`, its charge is reversed with reason `undo` (money paid becomes credit); the walk up person and member row stay → AC-7
- [x] Undo of `booking_moved` when the booking moved again since → `undo_changed_since`; when the old spot is taken → `spot_taken`; when it was closed → `spot_not_found` → AC-7
- [x] Swap A and B, B leaves, undo the swap → `undo_changed_since`; without the leave → both back on their spots, still active, charges unchanged → AC-7
- [x] Admins may undo a player's own `book_spot`, `move_my_booking` and `leave_game` rows → AC-6
- [x] The spec 0006 database tests still pass (only the `activity_id` key changed in whole result comparisons) → AC-1

### Acceptance-criteria coverage (build step 2)
- AC-1: every booking write records one row · AC-6: player rows undoable by admins · AC-7: all four booking undos and their conflicts · AC-10: the changed since refusals · AC-12: the quick undo toast on add, move, swap and remove

## Build step 3: games, roles, powers, phones, merges and sign ups, role and power undo, the feed, the player page section

### UI / manual
- [x] As the owner, the owner nav shows Activity; `/admin/activity` lists every change newest first, 30 a page, with "Show more" only when there is more → AC-4
- [x] The area chips show every area to the owner; a helper with only `bookings` sees no area chips and only booking rows; a player opening `/admin/activity` sees "Owners only" → AC-3, AC-4
- [x] Pick Bookings → only booking rows; the address holds `?area=bookings` and a reload keeps it → AC-4
- [x] Type 3 letters of a member's name in "Who did it" → that member shows with their last 4 digits; pick them → only their changes; "System" → only system rows (a weekly game opened by the tick); the X clears it → AC-4
- [x] On a player page, make them a helper → toast "Role saved." with Undo; press it → "Undone", the page shows Player again, and the Activity section shows "Undo of: Made {name} a helper" and "Undone by {owner} · {time}" → AC-9, AC-12, AC-11
- [x] Tick powers and save → toast "Powers saved." with Undo; press it → the old powers are back → AC-9, AC-12
- [x] Save the same powers again → the toast has no Undo → AC-1, AC-12
- [x] Make a helper with Bookings and Cash a player, then press Undo on that row in the record → helper again with Bookings and Cash → AC-9
- [x] Make a player a helper, make them a player again, then press Undo on the first row → "This has changed since, so it can not be undone. Fix it by hand." → AC-9, AC-10
- [x] Change a helper's powers, demote them, then undo the powers change → the changed since refusal → AC-9
- [x] Merge two records on a player page → the kept player's Activity section shows "Merged two records of {name}" and both records' older rows; undo the merge → each page shows its own rows again → AC-5, AC-14
- [x] Sentences read right: "Created a game" / "Created a weekly game", "Changed the price and the player limit, moved 2 players and changed the weekly series", "Cancelled the game and stopped the weekly series", "Stopped the weekly series", "Opened the next weekly game", "Added a field", "Set {name}'s powers to Bookings and Cash", "Moved {name} to the number ending 1234", "{name} signed up and took over their record" → AC-4
- [x] Game, field, phone, merge and sign up rows never show Undo → AC-6
- [x] Feed, filters and the player section work by keyboard (Tab to the chips, arrow keys between them; the who search opens and picks with the keyboard) at phone, tablet and laptop sizes → AC-16 (sweep closes in build step 5)

### Commands (database)
- [x] `create_game`, `update_game`, `cancel_game`, `stop_series`, `add_field`, `set_role`, `set_helper_powers`, `move_phone`, `merge_people`, `undo_merge`, `complete_sign_up` and `system_set_owner` each write exactly one `activity` row and return `activity_id` → AC-1
- [x] No row and `activity_id` null for: `set_role` to the same role, `set_helper_powers` with the same set, `system_set_owner` with the same phone, `complete_sign_up` when the person and member already exist, `update_game` that changes nothing → AC-1
- [x] `update_game` → `before`/`after` hold only the changed columns; a smaller player limit that moves bookings → `after.moved` lists `{booking_id, person_id, from_slot, to_slot}` and links those people; `after.series` is `started`, `stopped` or `rewritten` only when the series really changed → AC-1 (Value sourcing: moved bookings from what `app.reshape_spots` returns)
- [x] `cancel_game` with stop series on a running series → `series_stopped` true; on a game with no series or a stopped one → false → AC-1 (Value sourcing: what the update actually stopped)
- [x] `app.open_series_games()` opening a game → one `game_opened` row, actor `system`, no `request_id` → AC-1
- [x] `role_changed` and `powers_changed` hold the live powers before and after, sorted, read under the member lock → AC-1 (Value sourcing: member row and live `helper_powers`)
- [x] `system_set_owner` → `owner_set` records `role_changed` with actor `system`; `owner_moved` records `phone_moved` with actor `system`; neither is undoable → AC-1, AC-6
- [x] `phone_moved` → `before.last4`/`after.last4` hold 4 digits (null when there was no old phone), never the full phone → AC-15 (Value sourcing: last 4 characters of `people.phone`)
- [x] `complete_sign_up` → actor is the person it made or claimed; `claimed` true when it took over a person or member row that already existed → AC-1 (Value sourcing: the person row it returns)
- [x] Undo of `role_changed`/`powers_changed` by a helper → `not_allowed`; on a member no longer active → `undo_changed_since`; `role_changes` and `helper_powers` gain rows for the undo (history kept) → AC-9
- [x] A merge leaves every `activity` and `activity_people` row unchanged; `app.list_activity` with `family_person_id` = the kept person returns both people's rows → AC-14, AC-5
- [x] `app.list_activity` with `actor_filter` = a person matches their whole merge family; `system` and `unknown` match only those kinds; `area` outside the viewer's areas returns nothing → AC-3, AC-4
- [x] The spec 0004 and 0005 database tests still pass (only `activity_id` added to whole result comparisons) → AC-1
- [x] `pnpm db:advisors` → no issues; `pnpm db:types` → no diff → AC-16

### Acceptance-criteria coverage (build step 3)
- AC-1: every games, owner and players write records one row, no change writes none · AC-3: the feed's area rule · AC-4: the feed, its filters and paging · AC-5: the player page section across the merge family · AC-9: role and power undo and their conflicts · AC-12: the quick undo on the player page · AC-14: merges never touch the record

## Build step 4: money recorded, money undo with a reason, the history backfill

### UI / manual
- [x] As the owner, open `/admin/activity` and pick the area Payments → imported money rows read as sentences in the club currency ("Charged {name} RM 10.00", "Recorded a bank transfer of RM 15.00 from {name}", "Reversed a charge of …"), each with the "Imported" badge and no Undo button → AC-4, AC-13
- [x] Pick the area Cash → only cash payments and their reversals show; a payments only helper does not see the Cash area at all → AC-3
- [x] Filter who did it to "Before records began" → only imported rows whose actor was not kept show, with that label → AC-4, AC-13
- [x] Open a player who had a booking removed before recording began → their Activity section shows "Removed {name} from the game" (no spot, the import did not keep it), not "A change that can not be shown" → AC-13, AC-15

### Commands (database, run against the local stack)
- [x] `api.system_add_charge` (adjustment) → one `charge_added` row, area `payments`, actor `system`, `after` holds amount, pot, kind, person and payer, the result holds `activity_id`; the same `request_id` again → the same result and still one row → AC-1
- [x] `api.system_add_charge` (booking charge) → the row also carries the booking and its game, so it shows on that game's Activity section for the owner and a payments helper, never for a bookings only helper → AC-1, AC-3, AC-5
- [x] `api.system_record_payment` with method `cash` → one `payment_recorded` row in area `cash`; `after.charge_ids` lists the charges this payment covered, oldest first; a refund (`out`) lists none → AC-1
- [x] `api.system_reverse_charge` and `api.system_reverse_payment` → one `charge_reversed` / `payment_reversed` row each, naming the reversal row, with `reverses_*_id`, the amount, `released_sen` and the reason; a refused reversal (`charge_already_reversed`) writes no row → AC-1
- [x] Every system money row → `app.activity_undoable` is false for the owner, and `app.undo_activity` on it gives `activity_not_undoable` → AC-6
- [x] App level (feature 8 adds the person path): a person actor's `charge_added` row, undone by a payments helper with no reason → `reason_required`; with "  wrong amount  " → the charge is reversed with reason "wrong amount", money set against it becomes the payer's credit, one `undo` row in area `payments` with the trimmed reason; undo again → `activity_already_undone` → AC-8, AC-10, AC-11
- [x] App level: the charge reversed by hand first, then undo of its `charge_added` → `undo_changed_since` (never `charge_already_reversed`), nothing written → AC-8, AC-10
- [x] App level: the helper undoing a charge on their own balance → `own_payment_not_allowed`; a player calling undo → `not_allowed` → AC-8, AC-10
- [x] App level: a person's `payment_recorded` that covered a charge, undone with a reason → the charge is open again for its full amount; with a live refund drawing on the payment → `payment_already_refunded` passes through → AC-8
- [x] App level: a cash `payment_recorded` row → a payments only helper gets `not_allowed` and sees no Undo; the owner may undo it → AC-8
- [x] Backfill, on a database with history from before recording: every imported row has `imported = true`, an empty `before` (except `powers_changed`, which keeps the one power before and after), its source time in `created_at`, and `request_id` empty → AC-13
- [x] Backfill actors: a placed booking with no `booked_by_person_id` → `unknown`; an ended booking → the person in the `leave_game` or `admin_remove_booking` request that names it, else `unknown`; a game with no `create_game` request → `game_opened` by `system`; a field → the `add_field` request, else `unknown`; a power grant or revoke with no person → `system`; an account member → themself; a walk up → whoever made their first booking, else `unknown`; the owner made by `system_set_owner` → `system` → AC-13
- [x] Backfill counts once: no booking, game, member, charge or payment has both an imported and a live row of the same action; booking charges and their reversals are never imported on their own; a role change made after booking recording began but before role recording began is imported once → AC-13
- [x] Every imported row parses through `toActivityChange(…, imported = true)` to a change, not `undefined` (the fallback) → AC-13, AC-15
- [x] The spec 0002 money tests still pass (only `activity_id` added to results) → AC-1
- [x] `pnpm db:advisors` → no issues; `pnpm db:types` → no diff → AC-16

### Acceptance-criteria coverage (build step 4)
- AC-1: the four system money writes record one row each with `activity_id` · AC-3 and AC-5: money rows reach only payments and cash holders · AC-6: system and imported money rows never undoable · AC-8: money undo with the reason, the power on whose money it is, already reversed as `undo_changed_since`, refunds passing through · AC-10: refusal order for money · AC-11: the money undo row · AC-13: the backfill, its actors, its per action cutoff, nothing twice · AC-15: imported partial shapes parse

## Build step 5: close the surface (shapes, errors, events, the one row per write guard, privacy, accessibility)

### UI / manual
- [x] As the owner at phone (390), tablet (820) and laptop (1366) sizes, open `/admin/activity`, a game's `/admin/games/[gameId]` and a player's `/admin/players/[memberId]` → the axe scan (wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa) finds nothing, every button, link and field is at least 44 by 44, and nothing scrolls sideways → AC-16
- [x] Tab to a row's Undo and press Enter → at 768 wide and up an alert dialog opens, below it a bottom drawer; focus starts on "Keep it"; the dialog passes axe; Escape closes it and focus returns to that row's Undo button, on the phone drawer too → AC-12, AC-16
- [x] Press "Show more" → the polite live region says "30 more changes shown" (or the count loaded) → AC-4, AC-16
- [x] On the owner game view, remove a player → the success toast's Undo is at least 44 px tall; Tab to it → it shows the yellow focus ring; Enter → "Undone" and the player is back → AC-12, AC-16
- [x] Open a row whose shape can't be parsed (insert one by hand with a missing key through a direct connection) → it reads "A change that can not be shown" and the list still renders → AC-15

### Commands (database, run against the local stack)
- [x] `pnpm exec vitest run tests/db/activity-record.test.ts` → passes: the api functions that take a `request_id` are exactly the 23 listed wrappers; each, called once, leaves exactly one `activity` row under its request id and returns that id (`undo_activity` as `undo_activity_id`); `app.open_series_games` writes one `game_opened` row by `system` per game it opens → AC-1
- [x] Add a throwaway `api` function that takes `request_id` and rerun that test → the first test fails, naming it → AC-1
- [x] The same test's privacy check → no `before`/`after` key holds name, phone, path, file or url; no value is a run of 5 or more digits; no linked person's name or full phone appears in the row, including the walk up add that sent a name and a phone → AC-15
- [x] `app.record_activity` with an unknown action, or a known action missing a required key → `invalid_input`, nothing written → AC-15
- [x] `update`, `delete` or `truncate` on `activity` or `activity_people` → `activity_is_final`, which the app shows as "The record can not be changed. Make a new change to fix it." → AC-2, AC-16
- [x] Grants: `api.undo_activity` runs for `authenticated` only, `api.system_list_activity` for `service_role` only, `app.record_activity` for neither; RLS is on for both tables and `anon`/`authenticated` hold no table rights; the `app` schema is not exposed in `supabase/config.jsonc` → AC-16
- [x] `undoActivity` with bad input, signed out, refused and saved → `activity_undo_refused` with `invalid_input`, `not_signed_in` or the error name, and `activity_undone` on a save → AC-16
- [x] Every error name in AC-16 is in `src/lib/errors.ts` with its own message key in `messages/en.json` → AC-16
- [x] `pnpm db:advisors` → no issues; `pnpm db:types` → no diff → AC-16

### Acceptance-criteria coverage (build step 5)
- AC-1: every write wrapper records exactly one row and returns its id, and a new wrapper can't skip the list · AC-2: add only, with its own message · AC-4 and AC-12: Show more announced, the confirm and the quick undo by keyboard · AC-15: shapes checked on write, the fallback row, no names or phones in the record · AC-16: error names and messages, both events on every try, grants, advisors, types, axe, 44 px targets and focus at three sizes
