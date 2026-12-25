# Verify: Game creation and weekly games · spec 0005 · updated 2026-12-24
_Steps derived from spec 0005 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

Start from a fresh local database (`pnpm db:reset`) and the dev server. The owner is `+60123456701`, the seed player `+60123456702`, code `123456`. "Club time" is Asia/Kuala_Lumpur.

## UI / manual
- [x] Sign in as the owner, open `/admin` → a Games link is there and opens `/` → AC-14
- [x] Open `/admin/games/new` → Seed Field is already picked (the only field), 90 min, 7 per side, 2-3-1, 14 spots, positions matter on, repeat off; date, start and price are empty → AC-1
- [x] Press Create game with nothing filled → "Fill this in." under Date, Start and Price, and focus moves to Date → AC-3, AC-16
- [x] Pick 11 per side → formation chips change to 4-4-2, 4-3-3, 4-2-3-1, 3-5-2 with 4-4-2 picked, spots reset to 22, the preview redraws → AC-16
- [x] Set spots to 24 → two "+ ANY" spots show in a Bench row under the preview; set 34 → "Pick from 22 to 33 spots." under Spots → AC-2, AC-3, AC-16
- [x] Switch positions matter off → every preview spot reads "+" with no role → AC-2, AC-16
- [x] Type price `RM15`, then `15.555`, then `10000` → each shows the amount message under Price; `12.5` is accepted → AC-3
- [x] Add a field from the form: name "Seed field" (any case) → "A field with this name already exists."; a map link `http://x` → the https message; a new name with an `https://` link → the field is added and selected → AC-5
- [x] Create a game 3 days ahead at 9:00 PM, 11 per side, 24 spots, RM 15, name empty, repeat on → the screen opens `/admin/games/<id>` only after the server answers, with "Repeats every week" → AC-1, AC-9
- [x] Sign out, open `/` → the new game is listed with "{weekday} 11 vs 11", "9:00 PM · 11 vs 11 · MYR 15.00" and "24 spots left"; the seed game shows under Coming up in a "Week of {Monday}" group → AC-11, AC-12
- [x] Open the card → `/g/<id>` shows the name, date, start, 90 min, field, price, "24 spots left of 24", a tilted pitch from 1024 wide with 22 spots and a 2 spot bench; the tab title is "{name} · {weekday} 9:00 PM · 14 Jalur" → AC-12, AC-13
- [x] Open `/g/00000000-0000-4000-8000-0000000000b1` → three spots show "Taken" with no names; open `/g/not-an-id` and `/g/<random uuid>` → the not found screen → AC-13
- [x] As the seed player, the seed game card shows "You're in" and the white dot on its mini pitch; `/admin/games/new` shows "Owners only" → AC-11, AC-15
- [x] As the owner, edit the seed game (3 bookings) → players per side is locked with "Players are booked. Cancel the game to change the format."; change 2-3-1 to 3-2-1 and save → nobody is dropped (still 3 taken spots) → AC-6, AC-7
- [x] Edit the new weekly game: change price to 20 and save → "Change the weekly game too?" asks "Only this game" or "This and every later week"; pick the second → AC-10
- [x] Open the same edit form in two tabs, save in one, then save in the other → "Someone else changed this game. Reload to see it." with Reload; Reload shows the saved values → AC-6
- [x] Change a field and press Cancel → "Leave without saving?" with focus on "Keep editing" → AC-16
- [x] On the owner view press Copy link → "Link copied" and the clipboard holds the full `/g/<id>` address → AC-14
- [x] Cancel the weekly game → the confirm names how many are booked and offers "Cancel only this week" and "Cancel and stop the weekly game"; pick the first → banner "This game is cancelled", "View as player", and "Stop the weekly game" → AC-8, AC-10, AC-14
- [x] On `/` the cancelled game is faded with "Cancelled" and its price, no spots left → AC-11
- [x] Repeat every screen above at 390, 820 and 1366 wide and at 320 wide → no sideways scroll; every control works by keyboard alone → AC-16

## Commands
- [x] `pnpm db:advisors` → "No issues found" → AC-17
- [x] `pnpm db:types` → `git diff src/lib/database.types.ts` is empty → AC-17
- [x] `pnpm test` → `tests/db/game-spot-roles.test.ts` passes: `app.spot_roles` equals `spotRoles` for every preset, spot count and positions setting → AC-2
- [x] In psql as postgres, call `app.create_game` for the seed player's actor → `not_allowed`; for the owner with `local_start` `'21:10'`, length `100`, price `1000000` or date `'2027-02-30'` → `invalid_input`; with formation `'4-4-2'` on 7 per side → `invalid_formation`; with 13 spots on 7 per side → `invalid_spot_count`; with a past date → `start_in_past` → AC-3, AC-15
- [x] Call the same `app.create_game` twice with one `request_id` → the same result and one game → AC-4
- [x] Call `app.cancel_game` on a game twice → the second is `game_not_open`; its bookings and charges are unchanged → AC-8

## Value sourcing
- [x] `starts_at`: create a game at 06:00 club time → `starts_at` is 22:00 UTC the day before (UTC+8, no daylight saving) → starts_at row
- [x] `start_in_past`, `game_started`: a start 1 minute ago is refused; an edit of a game whose start passed is refused with `game_started` and the owner view hides Edit and Cancel → database now() rows
- [x] Spot roles and slots: 7 per side, 2-3-1, 16 spots → slots 1 and 8 keeper, 2 to 3 and 9 to 10 defender, 4 to 6 and 11 to 13 midfielder, 7 and 14 forward, 15 and 16 any → spot_roles row
- [x] `club_id`: a field of another club gives `field_not_found` on create → club_id row
- [x] Series `weekday` and `start_time`: a weekly game on a Sunday at 21:00 club time stores weekday 7 and 21:00 → series row
- [x] Price and field cost: `ringgitToSen` turns `12.5` into 1250 and `0` into 0; an empty field cost is stored empty, not 0 → money rows
- [x] Tick: move a series game 3 weeks into the past, run `select app.open_series_games()` twice → exactly one new game, at the next series weekday and start after now, with the series' details and its open spots → tick rows
- [x] Game name and dates: a game with no typed name starting 23:30 club time on a Sunday is named "Sunday …" and shows 11:30 PM, even with the browser set to another zone → name and date rows
- [x] Spots left and "You're in": one active booking makes "13 spots left" on a 14 spot game, and "You're in" only for the booked person → spots left and You're in rows
- [x] What is listed: an open game stays on `/` with "On now" from its start until start plus length; a cancelled one drops off at its start → listing and On now rows
- [x] Owner view: the booked count and the cancel dialog's number equal the active bookings; Copy link uses `NEXT_PUBLIC_SITE_URL` → owner view rows
- [x] Form: the edit form loads `version`, the booked count floor and the running series switch from `getGameForEdit` → form rows

## Acceptance-criteria coverage
- AC-1: new game form steps · AC-2: preview and bench steps, parity test, spot roles row · AC-3: empty submit, money, psql refusals · AC-4: repeated request id · AC-5: Add a field · AC-6: format lock, stale save · AC-7: formation change with bookings · AC-8: cancel steps, cancel twice · AC-9: create weekly, tick row · AC-10: apply to every later week, cancel choices · AC-11: list steps · AC-12: auto name · AC-13: game page, taken spots, not found · AC-14: owner view, Copy link, Games link · AC-15: player refusals · AC-16: form behaviour, leave confirm, sizes and keyboard · AC-17: advisors, types
