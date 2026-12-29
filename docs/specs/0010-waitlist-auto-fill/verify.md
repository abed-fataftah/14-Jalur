# Verify: waitlist & auto fill · spec 0010 · updated 2026-12-29
_Steps derived from spec 0010 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

## UI / manual
- [x] As an active player, open a full game and press "Join the waitlist" → the panel under the pitch shows your name with "(you)" and "You're number 1"; a second player who joins is number 2 → AC-1, AC-27
- [x] Press "Leave the waitlist" → your name goes and the join button is back → AC-2
- [x] As a visitor on a full game with an empty queue, press "Join the waitlist" → sign in opens with `wait=1` in the return address; after signing in you are on the waitlist once and `wait` is gone from the address → AC-3
- [x] Same, but free a spot before you finish signing in → the page says "A spot is free now. Pick it on the pitch.", you are not on the waitlist, and `wait` is gone → AC-3
- [x] Free a spot while a waiting player has the page open → without a refresh the panel says "A spot is free for you" with the spot, price, "until {time}" and the time left, and the held spot glows → AC-4, AC-27, AC-28
- [x] Look at the same game as another player → the spot reads "Offered" with no name, it is not counted as a spot left, and booking it is refused → AC-5
- [x] Press "Take the spot" → you are booked with a normal booking and your waiting place is gone → AC-16
- [x] With another offer, tap the glowing spot, then with another drop your card on it → each books you → AC-27
- [x] Press "No thanks" → you are off the waitlist, the next person has the offer at once, and you can join again → AC-8
- [x] Drag your card onto the panel on phone, tablet and laptop (on the laptop, hold it at the bottom edge until the page scrolls) → you join → AC-27, AC-28
- [x] Join, leave, take and pass with the keyboard only → every control has a visible focus ring, and a new offer or a new number is announced politely → AC-28
- [x] As a player blocked for an old unpaid game, open a full game → "Pay {amount} to book again" with a Pay button, no join button; a blocked member sees "Ask the club" → AC-27
- [x] As a visitor or a signed in non member → only the count shows, no names → AC-27
- [x] Open the games list while waiting, then with an offer → the card says "On the waitlist", then "Spot offered to you" → AC-27
- [x] As the owner, open `/admin/games/<id>` with a queue → names in order, last 4 phone digits, Walk-up tag, and the right state for each; a helper with only `games` sees the list but no controls → AC-17
- [x] Reorder by drag, and by Move up and Move down → the order holds after a refresh and a live offer does not change → AC-18
- [x] Add an existing player and a new walk up to the waitlist → each goes last; on a game with a free spot it is refused → AC-19
- [x] Remove someone and confirm, then press Undo in the toast → they get the removed message (or it becomes `not_needed`), then return to their old place → AC-20, AC-24
- [x] "Book in now" on a spot offered to someone else → "This spot is offered to {name}. Use it anyway?"; yes books the person, and the other keeps their place → AC-21
- [x] Add or move any player onto an offered spot from the owner pitch → the same question → AC-21
- [x] As the owner, open `/admin/settings/payments` → a "Waitlist" group takes 15 to 1440 minutes and 0 to 48 hours and refuses anything else; a helper can't change it → AC-25
- [x] Every screen above at 320, 390, 820 and 1366 px → no sideways scroll, and the automatic accessibility scan finds nothing → AC-28

## Commands
- [x] `api.join_waitlist` when booked, when waiting, when blocked, with a free spot, and when the payer is not a member of a priced game → `already_booked`, `already_waiting`, `payment_overdue`, `spot_free`, `payer_not_a_member` → AC-1
- [x] `api.leave_waitlist` while holding an offer → the offer and the place are both `passed` and the next person has an offer → AC-2, AC-8
- [x] Free a spot each way: player leaves, admin removes, admin moves, a hold expires, an undo ends a booking, the limit goes up, keeper spots open → one offer each, to the first eligible person; two free spots go to two people → AC-4
- [x] Book or move onto an offered spot as someone else → `spot_offered` → AC-5
- [x] `app.offer_expiry` with 60 minutes and quiet hours 22:00 to 08:00: from 21:40 → 08:40; from 23:00 → 09:00; never after kickoff; change the setting → a live offer keeps its end → AC-6
- [x] Set a live offer's `expires_at` in the past and run `app.waitlist_sweep()` → `lapsed`, the person is last, the next person has the offer; with nobody left the spot is open and nobody is asked again → AC-7
- [x] Hold a lock on one game and run the sweep → it does not wait, handles the other games, and handles the locked one on the next run → AC-7
- [x] Fail an offer's message for good, and separately let one end with its message still `waiting` → `undelivered`, place kept, spot passed on, the late message `not_needed`, the owner sees "Message failed" → AC-9
- [x] Block a person, change their position or make their member row inactive during an offer, then sweep → `withdrawn`, place kept; remove only their phone → the offer stays → AC-29
- [x] Free a spot inside the rush window → no offer, one `waitlist_rush` message to each reachable waiting person, also in quiet hours; a 09:00 game with a spot freed at 23:00 does the same → AC-10
- [x] Free a second spot while the first is open → no second rush message; once all are taken and one opens → a new message; a person who let that spot lapse gets none → AC-11
- [x] POST a signed `ButtonPayload` of `waitlist:yes:<entry id>` to `/api/twilio/inbound` → booked, with date, field, spot, price and pay link in the reply; the same `MessageSid` again → the same reply and one booking; a bad signature → 403 and no booking; another person's number → no booking → AC-12, AC-13, AC-14
- [x] Tap yes with no live offer, once with a takeable spot and once without → booked, then "spot gone" and still waiting; also blocked, not waiting, already booked, cancelled and started → the right answer each time, and each stored → AC-13, AC-14
- [x] After a booked answer → the notice shows in the app and no second WhatsApp message is sent → AC-14
- [x] POST plain text or an unknown payload → the usual auto reply, at most one in 24 hours; button answers are not limited; no text or phone is logged → AC-15
- [x] Book a waiting person by offer, rush, normal booking and admin → the entry is `booked` each time, and a pay first game starts the hold → AC-16
- [x] Override with an old `expected_offer_id` → `spot_offered` → AC-21
- [x] Cancel a game, change its time, and let one start, each with people waiting → `game_cancelled`, `game_changed`, `waitlist_not_filled`, and the places end as `closed` after a cancel or a start → AC-22
- [x] Undo a removal of a booking whose spot is now offered → the undo wins and the offer is `withdrawn`; when the offer was accepted → `spot_taken` → AC-23
- [x] Undo a `waitlist_removed` after they rejoined, were booked, or the game was cancelled or started → `already_waiting`, `already_booked`, `game_not_open`, `game_started` → AC-24
- [x] Merge two people who both wait in one game, then undo → the better place stays, then exactly those rows go back; merge into a person booked in that game → `closed`, and stays closed after undo → AC-26
- [ ] `pnpm test`, then `pnpm e2e`, then `pnpm db:advisors` → all pass and the advisors report nothing → AC-28

## Value sourcing
- [x] Join and leave: send another person's id → it is ignored, the session's person is used → AC-1
- [x] `canJoin`: a free spot held for keepers does not count for a player who is not a keeper; for a visitor it is judged with position `any` → AC-1, AC-3
- [x] Queue order: equal `position` values fall back to `created_at`, then `id`; the number shown is the row number over waiting rows → AC-4, AC-27
- [x] Blocked and payer: both are read for the person who pays (`app.payer_for`), not for the player they cover → AC-4
- [x] Reachable: no phone but a responsible person with one → still offered, and the message goes to that person → AC-4, AC-12
- [x] Message not sent: read from `notices.whatsapp_status` of the offer's own notice → AC-9
- [x] Rush start: change `clubs.rush_hours` → the window moves for the next freed spot → AC-10
- [x] Quiet hours and time zone: change the club's hours → a new offer's end and its message time both follow → AC-6
- [x] Already asked: `last_lapsed_at` and `rush_told_at` are compared with `spots.freed_at`, so freeing the spot again asks again → AC-7, AC-11
- [x] Offer end: the panel, the message and the owner's list all show the stored `expires_at` in club time; the time left uses the database clock, so a wrong device clock changes nothing → AC-6, AC-17, AC-27
- [x] Price: a spot with its own price shows that price in the panel, offer and rush message, not the game's → AC-10, AC-27
- [x] Leaving rule: the offer message uses the fixed message key until feature 11 → AC-12
- [x] Charge and hold: the same amount and hold time as a normal booking of that spot → AC-16
- [x] WhatsApp request id: the same `MessageSid` gives the same UUID version 5 → AC-14
- [x] WhatsApp reply: details, pay link (`/pay?booking=<id>`) and pay by time match the `booking_received` notice; `payment_overdue` links to `/me/money`; the language is the answering person's, else `en` → AC-14
- [x] Amount owed: the player's page and the owner's "Owes {amount}" both equal `app.balance` of the payer → AC-17, AC-27
- [x] Owner states: "Did not answer" and "Message failed" follow the newest offer only and go when a new one is made → AC-17
- [x] Override: `expected_offer_id` is the offer drawn on the spot when the admin confirmed → AC-21
- [x] Undo of a removal: in front of `next_entry_id` if still waiting, else at the old rank, else last → AC-24

## Acceptance-criteria coverage
- Joining and leaving: AC-1, AC-2, AC-3
- Offers: AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-29
- Rush window: AC-10, AC-11
- WhatsApp answers: AC-12, AC-13, AC-14, AC-15
- Booking from the waitlist: AC-16
- Owner tools: AC-17, AC-18, AC-19, AC-20, AC-21, AC-25
- News, undo and merge: AC-22, AC-23, AC-24, AC-26
- Screens and access: AC-27, AC-28
