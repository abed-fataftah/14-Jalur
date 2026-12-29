# Verify: Cancel rules, no shows and credits · spec 0011 · updated 2026-12-29
_Steps derived from spec 0011 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones. Milestone 1 (late drops) is built; later milestones add their steps below._

## UI / manual

### Milestone 1: late drops, refills and cancel rules
- [ ] As a visitor, open a paid game more than 24 hours away → "Free to leave until {weekday} {day} {month}, {time}" shows by the main button, at kickoff minus 24 hours in club time → AC-2
- [ ] As a visitor, open a paid game less than 24 hours away → "Free to leave for 30 minutes after you book" → AC-2
- [ ] Open a free game (price 0) → no free leaving line before or after booking → AC-2
- [ ] Book a game more than 24 hours away → your booking shows "Free to leave until" the cutoff; Leave opens "Leave this game?" with "You can leave free until {time}" → AC-2, AC-3
- [ ] Leave in free time → the spot opens, the charge is gone, and nothing shows as owed → AC-3
- [ ] Book a game less than 24 hours away → the line shows a time 30 minutes from now; leave after it, then book again → the new booking has no free time left and its button reads "I can't come" → AC-2, AC-7
- [ ] After free time, the button reads "I can't come" (phone: "Can't come"); the dialog says what you owe under the club's rule (free if refilled: "You owe {amount} unless someone books after you."; full: "You still owe {amount}."; part: "You owe {amount}, {percent}% of your price.") → AC-4, AC-5
- [ ] Open the leave dialog just before free time ends, wait past it, then confirm → the dialog turns into the late one with what you owe; confirming then drops you late → AC-4
- [ ] After a late drop → the game page shows "You dropped out late" with what you owe and a Pay button; your money page shows the debt; paying by receipt and by cash both work → AC-9
- [ ] As the owner, open the game's Payments section → the player is under "Dropped late" with what they owe → AC-9
- [ ] Under "free if refilled", after a late drop let someone new book and keep the spot until their own free time ends → within a minute the late player owes nothing, and the board shows "Refilled by {name}, owes nothing" → AC-6
- [ ] A late dropper books the same game again (no pay first hold) → the late drop and its charge are gone; they owe only the new booking → AC-7
- [ ] As the owner, Remove a player whose free time is over, before kickoff → the dialog shows "They dropped late" (off); on: the player owes and is listed under "Dropped late"; off: removed free. For a player still in free time the switch does not show → AC-8
- [ ] As the owner, open `/admin/settings/payments` → a "Cancel rules" group takes 0 to 168 hours, the three late rules (percent 1 to 99 shown only for "part") and the hand over switch; a helper sees "Owners only" → AC-32
- [ ] Set the club's hours to 6, then make a new game → the form starts at 6 and shows "That is {weekday} {day} {month}, {time}"; change it to 12 for this game and save → the game page cutoff follows → AC-1
- [ ] Edit a weekly game's hours with "This and every later week" → the next week's game opens with the same hours → AC-1
- [ ] Shorten a booked game's hours → booked players get more free time; lengthen them → nobody loses free time → AC-1, AC-19
- [ ] Every screen above at 320, 390, 820 and 1366 px, by keyboard and screen reader → no sideways scroll, the switch and radios have labels, the automatic scan finds nothing → AC-33

## Commands
- [ ] `pnpm test` → all pass (the database suite needs the local database) → AC-1 to AC-9, AC-31, AC-32
- [ ] `pnpm db:advisors` → "No issues found" → AC-33
- [ ] `select count(*) from bookings where free_until is null or free_until = '-infinity'` on the local database → 0 → AC-31
- [ ] After going live, a booking made before this feature can leave free until kickoff, and a game cancelled before it has no live booking charge → AC-31

## Value sourcing
- [ ] `free_until` comes from the cutoff and the database clock: change the club time zone or the phone's clock → the time shown and the late decision do not move with the phone → AC-2, AC-4
- [ ] Late or not is decided by the database clock and free holds: on a pay first game, leave while the unpaid hold runs, after free time → free; send a receipt, withdraw it, then leave → late → AC-3
- [ ] What the late dialog says comes from `clubs.late_rule`, `late_part_percent` and the live charge: try a RM 15.50 game under "part" at 50 → RM 7.80 (nearest 10 sen) → AC-5
- [ ] The rule used later is the copy on the drop: drop under "full", then switch the club to "part" → the drop still owes the full price → AC-5
- [ ] Who is freed comes from `late_drop_at`, then the new bookings' `created_at`: two drops, one new booking → only the earlier drop is freed → AC-6
- [ ] Every date shown uses `clubs.time_zone` → AC-2

## Acceptance-criteria coverage
- AC-1: club hours, game form, series, edits · AC-2: free until lines · AC-3: free leave, free hold, late expiry · AC-4: "I can't come" and cutoff_passed · AC-5: the three rules · AC-6: refills · AC-7: coming back · AC-8: admin late switch · AC-9: paying a late debt · AC-31: going live · AC-32: settings group · AC-33: sizes and accessibility (partly; closed in milestone 5)
- Not built yet (later milestones): AC-10 to AC-30, and the WhatsApp wording of AC-2 (milestone 5).
