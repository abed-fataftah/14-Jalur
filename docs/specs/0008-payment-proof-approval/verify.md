# Verify: payment proof and approval · spec 0008 · updated 2026-12-27

_Steps derived from spec 0008 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones. All four children: 1 (receipts and approval), 2 (cash and handovers), 3 (pay timing and limits) and 4 (receipt reading and statement)._

Setup for the UI steps: local database up, `pnpm dev --port 3100`, sign in as the seed owner (`+60123456701`) and the seed player (`+60123456702`), code `123456`. Use a club with a payments helper and a second player for the permission steps. Money rows are add only, so use a fresh club (or `pnpm db:reset`) when a step needs exact counts.

## UI / manual

### Child 1: receipts and approval

- [ ] As the player, open a booked game and tap Pay → `/pay?booking=<id>` shows, top to bottom: amount owed for that booking, QR and Bank transfer tabs (QR first), the cover choice with "This booking" picked, the picture button, the amount field, "I've paid" → AC-1
- [ ] Switch to Bank transfer → bank name, account number with Copy (copies digits only), account holder, "Type {your name} as the reference"; send from this tab → the proof's `method` is `transfer` → AC-1
- [ ] Open `/pay` from the "You owe" banner → it starts on "My balance" and the amount is the whole balance → AC-1, AC-20
- [ ] Add a person by typing part of their name → they appear as a chip, the owed line and the amount grow by what they owe; remove them → the amount drops back; type your own amount, then change targets → the typed amount stays → AC-2
- [ ] Search shows display names only (no phone digits), never yourself, at most 10; with 10 targets the search is disabled → AC-2
- [ ] Pick a PNG or JPEG → a preview shows; pick a PDF or a file the browser can't decode → "We can't open this picture. Take a screenshot of the receipt and send that."; tap "I've paid" with no picture → "Add the receipt picture first." → AC-3
- [ ] Stop the network after the upload and tap "I've paid" → error with Retry, the picture and amount stay; restore and Retry → exactly one proof exists (one `payment_proofs` row for the request) → AC-4
- [ ] "Sent" shows only after the save; the booking then reads "Receipt sent" on the game page → AC-4, AC-8
- [ ] Cancel the booking (or have an admin remove it) between opening Pay and sending → "Your spot was freed. Your receipt is saved and will count toward your balance." and the proof's only target is `balance` → AC-5
- [ ] Send an 11th waiting receipt → refused "You already have 10 receipts waiting…" → AC-5
- [ ] As the owner on the game board, tap "Add receipt for {name}" → `/pay?person=…&booking=…` titled "Add a receipt for {name}", amounts are that player's; the sent proof has the player as sender and the owner as uploader → AC-6
- [ ] On `/me/money`, tap Withdraw on a waiting receipt → "Receipt withdrawn", the booking goes back to Unpaid, the queue no longer lists it; approving it from a stale screen → "Someone else already decided this receipt…" → AC-7
- [ ] Booking labels: Unpaid, Receipt sent, Rejected ({reason}), Paid, Paid (credit), Paid by {name}; a zero price booking shows no chip → AC-8
- [ ] `/admin/payments` as owner: waiting receipts from every game, oldest first, 20 a page with Previous/Next; each row has name · last 4 digits, method, amount, what it covers with what each owes now, sent time, thumbnail → AC-9
- [ ] Open a row → picture large with Zoom in/out and Open full size, the sender's last 5 receipts, Approve and Reject → AC-9
- [ ] Approve with the claimed amount prefilled (edit it to the amount received) → one payment with `proof_id`, toast like "RM 20.00 to Ali's game on …, and RM 5.00 credit for Ali" → AC-10
- [ ] Approve RM 10 on a RM 15 booking → RM 5 still owed, chip stays Unpaid with RM 5; approve RM 20 → RM 5 credit, and the sender's next open charge shows Paid (credit) → AC-11
- [ ] Ali sends RM 45 covering himself and two friends; approve → each friend's booking shows "Paid by Ali" and their money page lists "Ali paid RM 15.00 for your game on …" → AC-11, AC-19
- [ ] Reject with each reason → the player sees "Rejected ({reason})" on the booking and on the money page with Send again; Send again opens `/pay?cover=…` with the same targets → AC-12
- [ ] Reject with no reason picked → "Pick a reason to reject." → AC-12, AC-13
- [ ] As a helper without payments, open `/admin/payments` → "Owners only"; as the owner, your own receipt shows with "A helper with payment rights decides your own receipts" and Approve/Reject off → AC-13
- [ ] Two owner/helper tabs approve the same receipt → one succeeds, the other says "Someone else already decided this receipt…" → AC-13
- [ ] As a friend covered by Ali's receipt, try `api.proof_image` for it → `not_allowed`; the picture's storage path never appears in that friend's page HTML → AC-14
- [ ] Undo "Approved … from {name}'s receipt" in Activity with a reason → booking back to Receipt sent, receipt back in the queue; undo without a reason → "Write a reason"; undo again → "Someone already undid this change." → AC-15
- [ ] Undo a rejection (no reason needed) → receipt back in the queue → AC-16
- [ ] `/admin/games/<id>` → Payments section with Paid / Receipt sent / Unpaid / Rejected counts, Collected and Still owed, one row per active booking with state, owes, method, Open receipt and Add receipt; a helper with only cash or payments sees the game name, time and this board → AC-17
- [ ] `/admin/payments/owed` → every payer who owes, oldest open charge first, 30 a page, with last 4, owed, credit, "Owes since …", receipts waiting; tap a row → `/admin/players/<member id>/money` → AC-18
- [ ] `/me/money` → owed, credit, open charges each with Pay, receipts newest first with claimed and approved amounts, reject reason, Withdraw while waiting, Send again when rejected, and "Paid by others" lines → AC-19
- [ ] A player who owes sees "You owe {amount}" on the games list and the game page; a player who owes nothing sees no banner → AC-20
- [ ] `/admin/settings/payments` as owner: upload a QR, set up to 5 payee names, bank name, account number (6 to 20 digits, spaces allowed), holder; Save → "Payment settings saved"; replace the QR → the old object is gone from the `club-assets` bucket; Remove the QR → no QR; as a helper or player → "Owners only" → AC-21
- [ ] As the player, the QR tab shows the club QR; Save QR downloads `14-jalur-pay-qr.<ext>`; with no QR the tab says "The club hasn't added a QR yet" and Bank transfer opens first; with neither set, a receipt can still be sent → AC-22
- [ ] Each screen above at 390, 820 and 1366 wide, by keyboard only and with a screen reader: every control is reachable, focus is visible, chips carry a word and an icon → AC-1, AC-9, AC-17, AC-18, AC-19
- [ ] With the queue open in one tab, approve in another → the first tab updates within about 2 seconds (payments live signal) → umbrella "Live screens"

### Value sourcing (child 1)

- [ ] Pay screen amount = sum of `open_sen` of the targets' charges, each charge once: cover a booking AND its payer as a person → counted once, not twice
- [ ] QR picture comes from `clubs.payment_qr_path`: change it in settings → the pay screen shows the new one
- [ ] Bank details come from `clubs.bank_*`: clear them in settings → the transfer tab says the club hasn't added them
- [ ] Reference suggestion is the sender's club display name (for an admin attaching: the player's name, not the admin's)
- [ ] `method` follows the tab open at "I've paid": send once per tab → `qr` and `transfer`
- [ ] `fingerprint` and `path` come from the `pending_uploads` row: the browser never sends a path; a send with another person's pending upload id → `upload_not_found`
- [ ] Sender resolves through merges: merge the sender into another record, then approve → the payment's payer is the kept person
- [ ] Queue last 4 digits come from `people.phone`, cut in SQL (the full phone never reaches the page)
- [ ] Owed now per target is read at the moment of reading: approve another payment for the same booking, reload the queue → the row's "owes" drops
- [ ] Approve prefill is the claimed amount (child 4 will prefill the read amount)
- [ ] `received_at` of the approval payment equals the proof's `created_at` (until child 4 reads a date)
- [ ] Credit in the result is the payment's `unused_sen` after credit use: sender with an older open charge, approve over the amount → the result names no credit when it went to that charge
- [ ] Payer of the approval payment is `payment_proofs.person_id`, also when an admin uploaded it
- [ ] Board "paid by" is the payer of the newest live named allocation, shown only when it differs from the charge payer (after merges)
- [ ] Board method is the newest live allocation's payment method (credit used from a transfer shows Bank transfer)
- [ ] Owed list owed and credit match `app.balance`; oldest date is shown in the club time zone (check a charge made near midnight Kuala Lumpur time)
- [ ] Money page "Paid by others" lines are live allocations whose payment payer is outside the person's merge family
- [ ] Reject reason sentence comes from `messages/en.json` for each of the five codes

### Child 2: cash and handovers

Setup: in a fresh club, the owner, helper H with only `cash`, helper P with only `payments`, helper HP with both, and players A and B each booked on one game at RM 15.

- [ ] As H, open the game's board → A's unpaid row has "Paid cash for A"; tap it → a sheet titled "Cash from A" with the amount prefilled to 15.00 and no "Who has the cash" choice → AC-23, AC-25
- [ ] Save → toast "RM 15.00 in cash from A saved, held by H"; the row shows Paid and "Cash with H"; A's pitch card shows Paid → AC-23
- [ ] Change the amount to 0 or 10000.00 → "Enter an amount above 0, up to 9,999.99." and nothing is saved → AC-23, AC-26
- [ ] As the owner, open the board → B's row has "Paid cash"; the sheet shows "Who has the cash" with "Me (owner)" picked and H and HP listed (not P); pick H and save 20.00 → B is Paid, held by H, and B has RM 5.00 credit → AC-23, AC-25
- [ ] As the owner, open `/admin/players/<A's member id>/money` with an open charge → "Paid cash" beside "Add receipt for A"; record 15.00 → the oldest open social charge is paid first, the owner holds it → AC-24
- [ ] As A, send a receipt; as HP open it in the queue → "Paid cash instead" shows; tap it, save → toast, the receipt leaves the queue and shows Withdrawn on A's money page, the booking is Paid → AC-24
- [ ] As H (cash, no payments) and as P (payments, no cash), open the same kind of receipt → no "Paid cash instead" → AC-24
- [ ] As the owner, open `/admin/payments/cash` (the Cash tab) → the owner first (badge Owner, no handover button), then H with "Holds RM 35.00" and "Received from H"; "See H's entries" lists the cash newest first → AC-27
- [ ] As H, Payments in the menu goes straight to `/admin/payments/cash` with only the Cash tab and only H's own amount and entries; `/admin/payments/cash?person=<owner id>` shows Owners only → AC-27
- [ ] As the owner, "Received from H": the amount is prefilled to all H holds; try one sen more → "Enter an amount above 0, up to RM 35.00."; record 35.00 with note "Sunday" → H holds RM 0.00 and the entry "Handed to owner" shows → AC-28
- [ ] On `/admin/activity`, undo H's cash entry for A → refused "This cash was already handed to the owner. Undo the handover first, then try again." → AC-29
- [ ] Undo the handover (a reason is required) → H holds RM 35.00 again and the entry shows Undone; now undo A's cash entry with a reason → A's row is Unpaid again and H holds RM 20.00 → AC-29
- [ ] Undo the "Paid cash instead" entry → the booking is Unpaid again and the receipt stays Withdrawn → AC-29
- [ ] Activity sentences read "Recorded RM 15.00 in cash from A, held by H", "… instead of their receipt …" and "Recorded RM 35.00 in cash handed over by H"; a helper with only `cash` sees the cash rows → AC-23, AC-28

### Child 3: pay timing and limits

- [ ] As the owner, `/admin/games/new` → Payment shows "Pay later" picked; pick "Pay first" → "Time to pay" appears with 30 minutes, 1 hour (picked), 2 hours, 24 hours; save → the game saves → AC-30
- [ ] Edit that game, switch to "Pay later" and save while a player holds a running hold → their countdown is gone after the page reads again; the activity sentence names "when players pay" → AC-30
- [ ] As a player with no credit, drag onto an open spot of a pay first game → no payment step in the way; "Your payment" shows "Pay within 1 hour or this spot frees" with Pay → AC-31, AC-32
- [ ] Same game, a player with enough credit books → no countdown (paid (credit)); an admin adds a player through Add a player → no countdown for that booking → AC-31
- [ ] Move your own booking to another spot → the countdown keeps its end time → AC-31
- [ ] Change the phone's clock by an hour and reload → the time left is the same (it comes from the server) → AC-32
- [ ] With a screen reader on, wait two minutes → the countdown is read at most once a minute → AC-32
- [ ] The owner's board for that game shows "Hold ends {time}" in club time on the unpaid row → AC-32
- [ ] Tap Pay, send a receipt → the countdown is gone on the pitch and the pay screen; the board row shows Proof sent and no hold time → AC-33
- [ ] Reject that receipt → the player's countdown starts again at the full hour (or ends at kickoff when the game is sooner) → AC-35
- [ ] Withdraw a receipt once → the countdown restarts; send and withdraw again → the spot frees at the next minute → AC-35
- [ ] Book a pay first game and send nothing; after the hold ends (set a 30 minute hold, or move `hold_until` back in SQL) the spot is open again within a minute, the booking's charge is reversed, and `/admin/activity` shows "Spot {n} freed: {name} did not pay in time" → AC-34
- [ ] Open `/pay?booking={that booking}` → "Your spot was freed …" shows → AC-34
- [ ] As the owner, `/admin/settings/payments` → "Payment due after (days)" 3 and "Booking blocked after (days)" 10; try 0, 31, or a block day not above the due day → the days error shows and nothing saves; save 4 and 12 → saved → AC-36
- [ ] A player owing for a social game more than 3 days ago (club time) → the owe banner adds "Payment for {weekday} {day} {month} is overdue" → AC-37
- [ ] Past 10 days, that player opens an open game → "Pay {amount} to book again" with Pay, the amount is all they owe; a drag is refused "You have a payment that is long overdue …"; moving a booking they already hold still works → AC-38
- [ ] Send a receipt for that old game → the block lifts (they can book) → AC-38
- [ ] As the owner, Add a player on another game and pick that player → "Owes {amount}, overdue since {date}"; save → the booking goes through → AC-39
- [ ] `/admin/payments/owed` → the player's row shows Blocked and an Exception switch; turn it on → a note is required; save "Pays end of month" → the row reads "Exception: Pays end of month" and the player can book; turn it off → Blocked again → AC-40
- [ ] As a helper without `payments`, the switch is not offered and the action is refused; the owner's own row has no switch → AC-40

### Child 4: receipt reading and statement

Readings need no real API call: save one with `select app.save_reading(app.system_actor(), <proof>, <fields>, 'claude-haiku-5-5')` in `psql`, or set `ANTHROPIC_API_KEY` in `.env.local` to try the real reader once.

- [ ] As the player, send a receipt → as the owner, Receipts shows it under "Needs a look" with "Reading…"; save a clean reading (amount equal to what it covers, payee equal to a club payee name, paid today, a reference) → without reloading, it moves to "Matches" (payments live signal) → AC-41, AC-47
- [ ] "Approve all 1 · RM 15.00" above Matches → the confirm says "1 receipt for RM 15.00 in all, each at the amount read. 0 of 1 confirmed by your bank statement."; confirm → toast "Approved 1 receipt for RM 15.00.", the booking shows paid, the activity feed has one "proof_approved" row with its own Undo → AC-48
- [ ] Open a Matches receipt → "What the app read" shows amount, paid time (club time), reference and paid to; a "Not checked against the bank" badge shows → AC-43, AC-47
- [ ] Save a reading whose amount differs from the typed amount → "Needs a look" with "The receipt shows RM 10.00, they typed RM 15.00" and, against RM 15.00 owed, "RM 10.00 is less than the RM 15.00 owed now" → AC-45, AC-46
- [ ] Read amount above what the targets owe → "… so RM 5.00 would become credit" → AC-46
- [ ] Payee "SOMEONE ELSE" → "Paid to SOMEONE ELSE, which is not one of the club's account names"; payee cut short to 8 or more letters of the club name ("14 JALUR F" for "14 JALUR FC") → no warning; clear the club payee names in Settings → "Add the club's account name in Settings…" → AC-45
- [ ] Paid date the day before the earliest charge it pays was made (club local date) → "The receipt date … is too early"; paid a minute after booking on the same day → no warning; paid 15 days before it was sent → flagged → AC-45
- [ ] A failed reading or one missing amount, date or reference → "The app could not read everything on this receipt", stays in "Needs a look", Approve and Reject still work exactly as before → AC-44, AC-47
- [ ] Player B sends the same picture as an approved receipt of player A → "Picture already used on {date} by A" with "Open that receipt", which opens A's receipt in the sheet → AC-46
- [ ] Player sends, gets rejected, then "Send again" with the same picture → no picture warning; the same picture by another person → flagged; two readings with the same reference → "Reference already used …" → AC-46
- [ ] The owner's own clean receipt is never in Matches (it shows in "Needs a look" with the helper line) → AC-47
- [ ] During "Approve all", have a helper decide one of the receipts first (or change its version) → it is listed under "Left out" by name with "Someone else already decided …"; the rest are approved; press Approve all again with the same screen (lost reply) → nothing approved twice → AC-48
- [ ] As a helper, the tab bar has no Statement tab and `/admin/payments/statement` shows "Owners only" → AC-52
- [ ] As the owner, Statement tab: pick a file that is not a Maybank export → "This doesn't look like a Maybank statement export." and nothing is uploaded; a file over 2 MB → "This file is over 2 MB…" → AC-49
- [ ] Import a Maybank CSV with a money in line equal to a read receipt (same amount, paid same day or one day either side) → toast with new, already imported and matched counts; the receipt shows "Bank confirmed" in Receipts and under "Receipts with money found" → AC-49, AC-50, AC-47, AC-51
- [ ] Import the same file again → "No new lines, N already imported" and nothing new is stored → AC-49
- [ ] A read receipt paid inside the imported period with no line → "No money found" on the Statement tab and the "No money found for it in your bank statement" warning in Receipts; when approved, the row links to the sender's page where the approval can be undone → AC-51, AC-46
- [ ] Two read receipts with the same amount and day and no reference to tell them apart → the line stays under "Money with no receipt" with "Several receipts fit this payment" → AC-50, AC-51
- [ ] Reject (or withdraw) a bank confirmed receipt → its line goes back to "Money with no receipt" at once → AC-50

## Commands

- [ ] `pnpm db:advisors` → "No issues found" → AC-14
- [ ] `pnpm exec vitest run tests/db/activity-record.test.ts` → `send_proof`, `withdraw_proof`, `approve_proof`, `reject_proof`, `save_payment_settings` each write exactly one activity row with no names or full phones → AC-4, AC-7, AC-10, AC-12, AC-21
- [ ] `pnpm exec vitest run tests/db/activity-record.test.ts` → `record_cash` and `record_handover` each write exactly one activity row → AC-23, AC-28
- [ ] Database test (child 2): the AC-26 refusals in order (`not_allowed` for a player and for a helper without `cash`, `own_payment_not_allowed`, `invalid_amount`, `booking_not_found`, `received_by_not_allowed`, `proof_changed`); a used `request_id` returns the first result → AC-25, AC-26
- [ ] Database test (child 2): `record_handover` refuses `not_allowed` (a helper), `more_than_held`, `invalid_input` (from the owner); held never goes below zero; undo of a handover twice → `activity_already_undone` → AC-28, AC-29
- [ ] Database test (value sourcing): held = live cash in as receiver − live cash refunds − live handovers, through a merge (cash received by a merged person counts for the winner, and again for each after the merge is undone); payer = the booking charge's payer for a guest booked by a host; receiver defaults to the caller → AC-27, AC-25
- [ ] Database test: undo of an older `payment_recorded` cash payment is also refused `cash_already_handed_over` once handed over → AC-29
- [ ] Database test (child 3): `api.book_spot` on a pay first game sets `hold_until = least(now() + hold_minutes, starts_at)` and one `expire_hold` job; none on a pay later or free game, when credit covers it, or for `admin_add_booking` → AC-31
- [ ] Database test (child 3): `expire_hold` after the hold ends sets `expired`, reverses the charge with reason `hold_expired` (paid money becomes credit), records one `booking_expired` row with the system actor; a job whose booking is paid or has a sent proof only clears `hold_until`; a job for a restarted hold that has not ended does nothing → AC-34
- [ ] Database test (child 3, race): a receipt and the expiry at the same moment; whichever commits first wins: either the proof is sent and the booking stays, or the booking is expired and dropped from the proof's targets → AC-34
- [ ] Database test (child 3): rejection restarts a hold capped at kickoff; only a self booking (`booked_by_person_id` resolves to the player) restarts; a second withdrawal sets `hold_until = now()`; "Paid cash instead" never restarts; undo of a rejection clears the hold → AC-35
- [ ] Database test (value sourcing, days): a game on 1 Jan in Asia/Kuala_Lumpur with 3 due days is overdue from 5 Jan and blocks from 12 Jan; a game at 23:30 local is counted on its local date, not its UTC date; team charges and charges with no game never show → AC-37, AC-38
- [ ] Database test (value sourcing, block): `club_members.block_exempt` lifts the block; the block message amount equals `app.balance(club, payer).owed_sen` for a child booked under a parent → AC-38, AC-40
- [ ] Database test (child 3): `set_block_exempt` refuses `not_allowed` (helper without `payments`), `own_payment_not_allowed`, `reason_required` (on with no note), `not_a_member`; records one `block_exempt_changed` row → AC-40
- [ ] `pnpm exec vitest run tests/db/activity-record.test.ts` → `set_block_exempt` writes exactly one activity row → AC-40
- [ ] `pnpm exec vitest run tests/db/activity-record.test.ts` → `import_statement` writes exactly one `statement_imported` activity row → AC-49
- [ ] Database test (child 4): `api.send_proof` creates one `receipt_readings` row `pending` and one `read_receipt` job (runner `app`, record id the proof); a job out of tries leaves the reading `failed` with `unreadable` → AC-41, AC-44
- [ ] Database test (child 4): `api.system_save_reading` is refused for `authenticated`; it saves `stored_hash` once, never changes the proof status or any money row, saves on a proof already decided, and a second save returns `saved: false` → AC-43, AC-52
- [ ] Database test (value sourcing, approval time): a reading paid 2 days before sending gives the payment `received_at` = paid time; paid 15 days before, or after sending, gives the proof's `created_at` → umbrella
- [ ] Database test (value sourcing, club day): with `clubs.time_zone` Asia/Kuala_Lumpur, a reading paid 23:30 local on the 1st matches a line posted 00:30 local on the 2nd (one day apart) but not one on the 3rd (two days), even though in UTC both times fall on other dates; `old_date` also compares local dates, not UTC → AC-45, AC-50
- [ ] Database test (child 4): `import_statement` refuses `not_allowed` (helper, player), `upload_not_found` (wrong purpose or missing object), `invalid_input` (0 or 5001 lines, a bad line); two identical lines without a balance stay two lines; a line already stored is skipped → AC-49
- [ ] Database test (child 4): `statement_view` refuses `not_allowed` for a helper; a helper with `payments` still sees `no_money_found` in `proof_queue` → AC-51, AC-52
- [ ] Unit: `parseAmountSen`, `parsePaidAt`, `app.payee_matches` cases, `parseMaybankCsv` (signed amount column and split debit and credit columns, header search, refusals), `batchRequestId` (UUID v5 test vector) → AC-43, AC-45, AC-48, AC-49
- [ ] Unit (reader double): `runReadReceipt` with `askReader` replaced: a refusal or `is_receipt` false saves `failed` with no retry; an `APIError` throws its class name only; no key throws `anthropic_key_missing` and logs `receipts.read.no_api_key`; a PNG or a 3 MB file saves `failed` without calling the reader; logs never hold a path, link, key or reply → AC-42, AC-44, AC-52
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm build` → clean

## Acceptance-criteria coverage

- AC-1 pay screen order and tabs · AC-2 cover choice and amount · AC-3 picture rules · AC-4 two step upload and retry · AC-5 send refusals and dropped bookings · AC-6 admin attach · AC-7 withdraw · AC-8 state labels · AC-9 queue and detail · AC-10 approve · AC-11 short, over, paid by · AC-12 reject and send again · AC-13 decision refusals and race · AC-14 picture permission · AC-15 undo approve · AC-16 undo reject · AC-17 game board · AC-18 owed list · AC-19 money pages · AC-20 owe banner · AC-21 settings · AC-22 club QR
- AC-23 paid cash on the board · AC-24 cash on the money view and paid cash instead · AC-25 who received it · AC-26 refusals and retry · AC-27 cash page and held amounts · AC-28 handover · AC-29 undo of cash and handovers
- AC-30 payment choice and pay later switch · AC-31 hold at self booking · AC-32 countdown and board time · AC-33 receipt clears the hold · AC-34 expiry, race and "spot was freed" · AC-35 restart on reject and withdraw · AC-36 day limits · AC-37 overdue banner · AC-38 block and pay to book again · AC-39 admin add warning · AC-40 exception switch
- AC-41 proof gets a pending reading and a job · AC-42 the reader call, hash and size checks · AC-43 parsing and saving, match after reading · AC-44 refusal, retry, missing key · AC-45 stored checks · AC-46 live checks and reuse exclusions · AC-47 the two piles and bank marks · AC-48 Approve all, skips and retry · AC-49 CSV import and line keys · AC-50 one to one matching and unmatching · AC-51 Statement tab lists · AC-52 logs and owner only statements
