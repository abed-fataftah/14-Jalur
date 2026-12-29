# Verify: Cancel rules, no shows and credits · spec 0011 · updated 2026-12-29
_Steps derived from spec 0011 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones. Milestones 1 (late drops) and 2 (cancelled games, refunds and edits) are built; later milestones add their steps below._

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

### Milestone 2: cancelled games, refunds and edits
- [ ] Book four players: one paid by transfer, one unpaid, one with a receipt waiting, one on a pay first hold; drop a fifth late. Cancel the game as the owner → every player's money page shows nothing owed for it, the paid player has the price as credit, the hold is gone, and the bookings still show on the owner page → AC-15
- [ ] After that cancel, approve the waiting receipt → its money lands as the sender's credit, not on the game → AC-15
- [ ] On the cancelled game's owner page, the Payments section says the game is cancelled and links each person to "{name}'s money"; Remind unpaid is gone → AC-15
- [ ] Ali pays for Abu's booking, then the game is cancelled → the credit is Ali's, not Abu's → AC-15
- [ ] Edit the price of a game with bookings → after Save a dialog asks "New bookings only" or "Everyone booked". New bookings only: nobody's charge changes. Everyone booked with a higher price: each booked player owes the difference; with a lower price: the difference becomes their credit, and money already paid stays on the charge → AC-18
- [ ] A player on a spot with its own price keeps that price when "Everyone booked" is picked → AC-18
- [ ] Remove the payer of a booked player from the club, then pick "Everyone booked" with a higher price → the save is refused and names the player → AC-18
- [ ] A helper with games but not payments picks "Everyone booked" → refused, nothing changes → AC-18
- [ ] Move the kickoff, or change the field → every booked player's free until time becomes at least 24 hours from now (or the new cutoff), never past the new kickoff. Change only the hours → free time only grows → AC-19
- [ ] Fill a game, then lower the player limit by two → after Save a dialog names the last two to book; confirm → they lose their spots, owe nothing for them, and sit at the top of the waitlist with the earlier booker first. After the cutoff the dialog adds "They may already be on their way." → AC-20
- [ ] Open that dialog, let another player leave or book in a second window, then confirm → "Who is booked changed" shows with the new names → AC-20
- [ ] Change only the price with "New bookings only" → booked players get no game changed message; people waiting do. The people moved to the waitlist get no game changed message → AC-21
- [ ] As the owner on a player's money page with credit, tap Refund → the amount starts at what they can get back; more than that is refused; pick Bank transfer or Cash, add a note, save → their credit drops by the amount → AC-22
- [ ] A player whose credit is partly a grant (credit given by hand) → Refund offers only the real money and says credit given by hand is not paid out → AC-22
- [ ] A helper with payments refunds by transfer; a helper with cash refunds by cash and can not hand back more than they hold; the owner can, and may name a helper who has cash → AC-22, AC-23
- [ ] On your own money page there is no Refund; the line "It pays for your next games. Want it back? Ask the club." shows under your credit when some of it is real money → AC-22, AC-24
- [ ] The Refund sheet, both edit dialogs and the cancelled Payments section at 320, 390, 820 and 1366 px, by keyboard and screen reader → focus starts on the safe choice, radios have labels, the scan finds nothing → AC-33

## Commands
- [ ] `pnpm test` → all pass (the database suite needs the local database) → AC-1 to AC-9, AC-31, AC-32
- [ ] `pnpm db:advisors` → "No issues found" → AC-33
- [ ] `select count(*) from bookings where free_until is null or free_until = '-infinity'` on the local database → 0 → AC-31
- [ ] After going live, a booking made before this feature can leave free until kickoff, and a game cancelled before it has no live booking charge → AC-31
- [ ] `select count(*) from bookings b join games g on g.id = b.game_id where g.status = 'cancelled' and app.live_charge_id(b.id) is not null` → 0 → AC-15

## Value sourcing
- [ ] `free_until` comes from the cutoff and the database clock: change the club time zone or the phone's clock → the time shown and the late decision do not move with the phone → AC-2, AC-4
- [ ] Late or not is decided by the database clock and free holds: on a pay first game, leave while the unpaid hold runs, after free time → free; send a receipt, withdraw it, then leave → late → AC-3
- [ ] What the late dialog says comes from `clubs.late_rule`, `late_part_percent` and the live charge: try a RM 15.50 game under "part" at 50 → RM 7.80 (nearest 10 sen) → AC-5
- [ ] The rule used later is the copy on the drop: drop under "full", then switch the club to "part" → the drop still owes the full price → AC-5
- [ ] Who is freed comes from `late_drop_at`, then the new bookings' `created_at`: two drops, one new booking → only the earlier drop is freed → AC-6
- [ ] Every date shown uses `clubs.time_zone` → AC-2
- [ ] What came back on a cancel is the money `set_booking_charges` released for that person as sender: a parent who paid for two children sees the total once on their own notice; each child's notice names no amount → AC-15
- [ ] The refund ceiling is real unused money only: 15 paid plus 5 granted → Refund starts at 15 and refuses 16 → AC-22
- [ ] Cash held comes from `app.cash_held`: a helper holding 10 can refund 10 in cash, not 11 → AC-23
- [ ] Who moves comes from active bookings by `created_at`, then `id`, last first → AC-20

## Acceptance-criteria coverage
- AC-1: club hours, game form, series, edits · AC-2: free until lines · AC-3: free leave, free hold, late expiry · AC-4: "I can't come" and cutoff_passed · AC-5: the three rules · AC-6: refills · AC-7: coming back · AC-8: admin late switch · AC-9: paying a late debt · AC-31: going live · AC-32: settings group · AC-33: sizes and accessibility (partly; closed in milestone 5)
- AC-15: settled cancel, late droppers, receipt after cancel · AC-18: price for everyone booked · AC-19: free until on changes · AC-20: fewer spots to the waitlist · AC-21: who hears of a price change · AC-22 to AC-24: refunds and credit wording
- Not built yet (later milestones): AC-10 to AC-14, AC-16, AC-17, AC-25 to AC-30; the WhatsApp wording of AC-2; the `refund_sent` and `moved_to_waitlist` messages, the `game_cancelled_credit` and `game_changed_until` templates (the values they need are already stored on the notices); ending waiting hand overs on a cancel (AC-15, with the hand over table in milestone 4).
