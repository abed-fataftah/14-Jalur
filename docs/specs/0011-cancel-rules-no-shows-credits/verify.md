# Verify: Cancel rules, no shows and credits · spec 0011 · updated 2026-12-29
_Steps derived from spec 0011 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones. Milestones 1 (late drops), 2 (cancelled games, refunds and edits), 3 (after kickoff), 4 (hand over) and 5 (messages, undo, reminder time) are built._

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

### Milestone 3: after kickoff (no shows, let off, stopped games, the record)
- [ ] As the owner, open a booked game before kickoff → each row has Move and Remove, no "No show". Call `api.mark_no_show` on it → refused with `game_not_started` → AC-10
- [ ] After kickoff, open the same game → Remove is gone, each row (except your own booking) has "No show", and "The game has started. Mark anyone who didn't come as a no show." shows under the count. Calling `api.admin_remove_booking` is refused with `game_started` → AC-10
- [ ] Tap "No show" for a paid player, keep "Still owes" on, confirm → the row shows a "No show" tag, the Payments section shows the tag too, and their charge is unchanged → AC-10, AC-11
- [ ] Tap "Clear no show" on that row → the tag goes, nothing about their money changes → AC-10, AC-11
- [ ] Mark another player with "Still owes" off → they owe nothing for the game, money they paid becomes their payer's credit, and the Payments row shows "Let off". Clear the mark → the charge comes back with the payment back on it → AC-11
- [ ] A helper with bookings but not payments marks a no show → the dialog has no "Still owes" switch; the mark owes the full charge → AC-11
- [ ] A helper with bookings marks their own booking → no button on their row; the API refuses with `own_mark_not_allowed` → AC-10
- [ ] Move a game's kickoff to 8 days ago → marking is refused with `mark_window_closed`, and no No show buttons show → AC-10
- [ ] In the Payments section, a no show or late dropper who still has a charge shows "Let off". Open it, save with an empty reason → "Write a short reason."; with a reason → they owe nothing, the row shows "Let off", and the activity record shows "{name} let off {amount}" with the reason → AC-12
- [ ] Mark a no show who still owes, let them off separately, then clear the mark → the charge does not come back → AC-11, AC-12
- [ ] A helper with payments tries to let off their own late drop → no Let off on their row; the API refuses with `own_payment_not_allowed` → AC-12
- [ ] As the owner, during a game, tap "Stop this game" → the box starts at the share of time played (for example halfway through a RM 15 game: RM 7.50), and the help says "From RM 0.00 to RM 15.00"; after the game's end time it starts empty → AC-16
- [ ] Save a stop price of RM 5 with one paid player, one unpaid player, one no show and one late dropper → each owes at most RM 5, the paid player keeps RM 5 on the charge with RM 10 as credit, a banner reads "Stopped early. Each player pays RM 5.00 at most." → AC-16
- [ ] Enter more than the game price → "Enter an amount from RM 0.00 to RM 15.00." and nothing saves → AC-16
- [ ] Tap "Change the stop price", save RM 10 → every charge is worked out again from RM 15: the paid player's credit pays the rise, nobody owes more than RM 10, and anyone let off stays let off → AC-17
- [ ] After a stop at RM 10, add a walk up → they owe RM 10, not RM 15 → AC-17
- [ ] Open Stop in two windows, save in one, then save in the other → the game changed message shows and the page reloads → AC-16
- [ ] A helper with games but not payments → no Stop button; the API refuses with `not_allowed` → AC-16
- [ ] Open `/admin/players/{memberId}` as the owner → a Record section lists No shows, Late drops, Late payments and Games played, each with "{n} in the last 6 months, {m} all time", the games behind each (refilled and let off drops tagged, unpaid late payments tagged "Not paid yet"), game names link to the game → AC-13
- [ ] A helper with bookings but not players opens the same page → only the player's name and the Record show → AC-13
- [ ] A late payment: a charge paid after the game's date plus the club's pay due days, or still open past it, counts; one paid in time does not; a cancelled game counts for nothing → AC-13
- [ ] As a player, open `/me` → "Record" shows your own No shows and Late drops with game dates, and "Nothing here stops you from booking." Late payments and Games played do not show there → AC-14
- [ ] As a player, call `api.player_record` for someone else → refused; nobody else's record shows anywhere a player can reach → AC-14
- [ ] With more than 30 games in a list → "Older games" and "Newer games" page through → AC-13
- [ ] Every new dialog, the stop banner and the Record at 320, 390, 820 and 1366 px, by keyboard and screen reader → buttons say whose row they act on, the switch and inputs have labels, errors are announced → AC-33

### Milestone 4: hand over a spot to a friend
- [ ] With "Let players hand their spot to a friend" off in the Cancel rules group, open your booked game → no "Give my spot to a friend". Call `api.offer_spot` → refused with `hand_over_off` → AC-25, AC-27
- [ ] Switch it on as the owner, open your booked game → "Give my spot to a friend" shows; tap it, type part of a member's name → matches show as "Offer to {name}"; pick one, confirm "Offer my spot" → "Your spot is offered to {name}" with "You keep the spot and the bill until they say yes." You still hold the spot and the charge → AC-25
- [ ] Offer again while one waits → the button is gone; `api.offer_spot` gives `already_offered`. Take the offer back → "Offer taken back. The spot is still yours." Make 5 offers in one game in total → the 6th is refused with `too_many_handovers` and the page says all 5 are used → AC-25
- [ ] Offer to someone already booked in the game → `already_booked` → AC-25
- [ ] As the friend, open the games list → "A friend offered you their spot for {weekday} {time}. See the game." links to the game; the notices list shows "{name} offers you their spot …"; the game page shows "{name} offers you their spot" with the spot, the price and "Free to leave until {time}." (or "It is too late to leave free.") → AC-26
- [ ] Tap "Take it" → the friend is on that spot for the price the first player was charged, with the first player's free until time; the first player's booking ends with its charge reversed (paid money becomes their payer's credit) and no late drop; the first player gets "{name} took your spot on {when}." → AC-26
- [ ] Tap "No thanks" instead → the offer ends, the first player gets "{name} said no to your spot on {when}.", and keeps the spot → AC-26
- [ ] As a friend whose old game is overdue (booking blocked), tap "Take it" → "You have a payment that is long overdue…" shows only to the friend; the first player sees nothing about it and the offer keeps waiting → AC-26
- [ ] On a pay first game where the first player still has a running hold, the friend takes it unpaid → the friend's hold ends no later than the first player's would have → AC-26
- [ ] The friend takes the spot after the free time, then leaves → the dialog reads "I can't come" and the friend owes (a hand over never adds free time); a handed over booking never refills someone else's late drop → AC-26, AC-3, AC-6
- [ ] A waiting offer ends by itself when: the first player leaves, the friend books the game another way, the owner cancels the game, or kickoff passes (within a minute) → the friend's panel disappears and "Take it" gives "This offer has ended." → AC-27
- [ ] Merge two people where one had an offer to the other → the offer ends; undo the merge → the offer rows point back → AC-27
- [ ] The panel, the sheet and the games list line at 320, 390, 820 and 1366 px, by keyboard and screen reader → the search field has a label, results are announced, errors use role alert, Take it and No thanks are reachable by Tab → AC-33

### Milestone 5: messages, undo, reminder time
- [ ] Drop out late → the owner's notices list shows "{name} dropped out late from the game on {when}. They owe …", and no WhatsApp is sent for it (the messages admin shows it as not sent) → AC-30
- [ ] A late drop refilled by someone new → the late dropper gets "Someone took a spot in your game on {when}, so you no longer owe {amount} for dropping out late." → AC-6
- [ ] Mark a no show → the player gets the no show notice with what is still owed; clear the mark before it is sent → it is not sent → AC-10
- [ ] Stop a game → each player whose charge changed gets "Your game on {when} stopped early. It now costs you {price}." plus what came back; save a new stop price before it sends → the old one is not sent → AC-16
- [ ] Record a refund → the player gets "The club sent you back {amount} by bank transfer." → AC-22
- [ ] Cut spots so two players move to the waitlist → each gets only "…you are at place {n} on the waitlist…", no game changed message → AC-20, AC-21
- [ ] In log mode (`NOTIFY_MODE=log`), book a paid game more than a day away → the logged template is `booking_received_until` (or `booking_received_pay_until`) with "Leave free until {time}."; book a free game → plain `booking_received`. Delete the `_until` row from `notice_templates` → the plain template is used instead → AC-2
- [ ] Cancel a game with a paid player → their message uses `game_cancelled_credit` with what came back; an admin late removal uses `booking_removed_owes` with what is owed → AC-15, AC-8
- [ ] Set a game's cutoff to 24 hours with the club reminder at 24 hours → the reminder goes 27 hours before kickoff, or 1 hour before quiet hours begin when that falls in them, and says "Leave free until {time}"; with a 72 hour cutoff the normal reminder time stays → AC-29
- [ ] A waitlist offer whose cutoff is more than 30 minutes after the offer ends says "You can leave free until {cutoff}."; otherwise "You can leave free for 30 minutes after you take it." → AC-2
- [ ] In the activity record, undo a player's late drop (spot still free) → they are booked again on that spot with the full charge and the money already paid on it, the late mark is gone; once refilled, let off or rebooked, the undo is refused with "changed since" → AC-28
- [ ] Undo a no show mark (in the 7 days) → the mark goes, a charge that mark let off comes back; undo a let off → the charge comes back (stop price at most); both refused once the game is not open → AC-28
- [ ] Stop at RM 5, then RM 0, undo the second → everyone owes RM 5 again; undo the first → everyone owes the full price and the game is no longer stopped. Undo after 7 days → not offered → AC-28, AC-17
- [ ] Undo a refund (a reason is required) → the money is the player's credit again → AC-28
- [ ] Undo "booked" on a booking marked as a no show → refused with "changed since". A cancelled game and an accepted hand over show no Undo → AC-28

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
- AC-10: No show from kickoff, Remove refused, the 7 days, own row · AC-11: Still owes, clearing a mark · AC-12: Let off with a reason · AC-13: the record on the player page · AC-14: the record on /me · AC-16: stopping and the suggested price · AC-17: saving again, walk ups after a stop
- Not built yet (later milestones): AC-25 to AC-30; the WhatsApp wording of AC-2; the `no_show_marked` and `game_stopped` messages (AC-16 tells players through them) and the undos of marks, let offs and stops (AC-28); the `refund_sent` and `moved_to_waitlist` messages, the `game_cancelled_credit` and `game_changed_until` templates (the values they need are already stored on the notices); ending waiting hand overs on a cancel (AC-15, with the hand over table in milestone 4).

## Commands (milestone 3)
- [ ] `pnpm test` → all pass, including `api.mark_no_show`, `api.clear_no_show`, `api.let_off` and `api.stop_game` in the recorded wrappers test → AC-10 to AC-17
- [ ] `pnpm db:advisors` → "No issues found"

## Value sourcing (milestone 3)
- [ ] A no show owes the live charge: on a RM 15 game a paid no show still shows paid; an unpaid one owes RM 15 → AC-11
- [ ] Clearing puts back only what that mark let off (`no_show_marked.after.let_off_sen`), never above the stop price: let off by the mark on a game stopped at RM 10, clear → RM 10 comes back and RM 15 is kept for the next price → AC-11, AC-17
- [ ] The suggested stop price is the game price times minutes since kickoff over the length, to the nearest 10 sen: 30 minutes into a 90 minute RM 15 game → RM 5.00 → AC-16
- [ ] Each new charge is the lower of the stop price and what was owed before the first stop: stop at RM 1, then RM 10 → every charge is RM 10 (never RM 1 plus anything) → AC-17
- [ ] The 6 months use the game's start: a game 7 months ago counts in "all time" only → AC-13
- [ ] A late payment uses the latest payment that covers the charge, against the game's local date plus the current pay due days: change `pay_due_days` → old payments may count differently, as the spec accepts → AC-13

## Commands (milestones 4 and 5)
- [ ] `pnpm test` → all pass, including `tests/db/activity-record.test.ts` with `offer_spot`, `withdraw_handover` and `answer_handover` → AC-25 to AC-28
- [ ] `pnpm db:advisors` → "No issues found" → AC-33

## Value sourcing (milestones 4 and 5)
- [ ] Hand over price: change the game price after the first player booked, then hand over → the friend pays what the first player was charged, not the new price → AC-26
- [ ] Hand over free time: the friend's "Free to leave until" equals the first player's, also when the friend accepts after the cutoff → AC-26
- [ ] Reminder time: change the club's quiet hours or time zone → the early reminder moves with club time, not the phone's → AC-29
