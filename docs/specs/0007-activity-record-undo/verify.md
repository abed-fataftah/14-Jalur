# Verify: activity record & undo · spec 0007 · updated 2026-12-26
_Steps derived from spec 0007 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones. Build step 1 (the thread) so far; later steps add their own._

## UI / manual
- [ ] Sign in as the owner, open `/admin/games/<an open game>`, press Remove on a booked player and confirm → an Activity section under the pitch shows "Removed {name} from spot {n}", "{owner} · {time}" in club time, and an Undo button → AC-1, AC-5
- [ ] Press Undo on that row → "Undo this?" opens with the row's sentence and "Reason (optional)"; focus starts on "Keep it"; at 768 px and wider it is a dialog, below 768 px a bottom drawer → AC-12
- [ ] Confirm Undo → toast "Undone"; the player is back on the same spot; a new top row reads "Undo of: Removed {name} from spot {n}"; the original row now reads "Undone by {owner} · {time}" and has no Undo button → AC-7, AC-11
- [ ] Remove a player, have someone else take that spot, then Undo the removal → the confirm stays open and says "Spot {n} is taken now. Place them by hand from the pitch."; nothing changes on the pitch → AC-7, AC-10
- [ ] Remove a player, book that same player onto another spot, then Undo → "{name} is already booked in this game." → AC-7, AC-10
- [ ] Do the whole flow by keyboard only (Tab to Undo, Enter, Tab to the confirm's Undo, Enter) and with a screen reader: the Undo button is read as "Undo: {sentence}", the refusal is announced → AC-12, AC-16
- [ ] Sign in as a helper with only the `games` power and open the same game → the Activity section shows no booking rows → AC-3, AC-5
- [ ] With more than 30 recorded changes on one game, "Show more" appears, loads the next rows without repeats, and announces how many were shown → AC-4

## Commands (database, run against the local stack)
- [ ] `app.admin_remove_booking` as the owner → exactly one `activity` row (`booking_ended`, area `bookings`, actor the owner, `before {slot_no}`, `after {status: removed, reversed_charge_id, amount_sen}`) and one `activity_people` row for the booked person; the result carries `activity_id` → AC-1
- [ ] The same remove with the same `request_id` again → the stored result, still one row → AC-1
- [ ] A remove that is refused (another club's game, a booking already ended) → no `activity` row → AC-1
- [ ] `update`, `delete` and `truncate` on `activity` and `activity_people`, also from a `security definer` function → `activity_is_final` → AC-2
- [ ] `app.undo_activity` on that row → a new booking on `before.slot_no`, `booked_by_person_id` = the undoing admin, a new booking charge of `after.amount_sen` (not today's price); one `undo` row with `undoes_activity_id`, the same people, the same area → AC-7, AC-11
- [ ] Remove a booking that had no charge (price 0 then), raise the game price, undo → the new booking has no charge → AC-7 (Value sourcing: undo amount from `after.amount_sen`, 0 when `after.reversed_charge_id` is absent)
- [ ] Undo the same row twice (two request ids) → the second gives `activity_already_undone`; two parallel transactions → one saves, the other `activity_already_undone` → AC-11
- [ ] Undo an `undo` row → `activity_not_undoable` → AC-6, AC-11
- [ ] A player calls `api.undo_activity` with a real activity id → `not_allowed`, before anything about the row is told; a visitor → `not_signed_in` → AC-10
- [ ] A helper without `bookings` undoes a booking row → `not_allowed` → AC-7, AC-10
- [ ] Undo after the game is cancelled → `game_not_open`; after start plus length → `game_ended` → AC-7, AC-10
- [ ] `api.system_list_activity` for a player's person → no rows; for a `bookings` helper → booking rows with `can_undo` true; for a `games` only helper → no booking rows → AC-3, AC-6
- [ ] `api.system_list_activity` returns at most `max_rows + 1` rows, newest first by `(created_at, id)`; paging with the last row's `(created_at, id)` repeats nothing → AC-4
- [ ] A name shown in the read follows a rename of `club_members.display_name`, and a merged away person shows the kept person's name; `before`/`after` hold no names or phones → AC-15 (Value sourcing: names from `club_members.display_name` at read)
- [ ] `pnpm db:advisors` → no issues; `pnpm db:types` → no diff → AC-16

## Acceptance-criteria coverage (build step 1)
- AC-1: remove records one row, repeat and refusal write none · AC-2: add only triggers · AC-3: who reads which rows (bookings area only so far) · AC-4: paging and Show more · AC-5: the game page section · AC-6: undoable rules for `booking_ended` · AC-7: the `booking_ended` undo and its conflicts · AC-10: refusal order and messages · AC-11: the undo row and the race · AC-12: the confirm (the quick undo toast comes in build step 2) · AC-15, AC-16: partly, closed in build step 5
