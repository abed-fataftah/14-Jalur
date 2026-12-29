# Verify: notifications · spec 0009 · updated 2026-12-28
_Steps derived from spec 0009 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

Build step 1 (the thread: booking received end to end). Later steps add their own sections.

## UI / manual
- [x] Sign in as a player with no notices → the top bar shows a bell with no count; its screen reader name is "Notices" → AC-16
- [x] That player books a spot on a priced game → within a few seconds, without a refresh, the bell shows 1 and its name reads "Notices, 1 unread" → AC-1, AC-16
- [x] Open the bell → `/notices` lists "You are booked on spot N (Role) for {day date, time} at {field}. RM X to pay." with a New badge; the row links to `/pay?booking=<id>` → AC-1, AC-16
- [x] Book a free game (price 0) → the notice has no "to pay" part and links to the game page `/g/<id>` → AC-1
- [x] On a pay first game, book → the sentence ends "Pay by {time} or the spot is freed.", with the time equal to the booking's hold end in club time → AC-1
- [x] Owner adds a club player with a phone from the owner game page → that player gets "An admin booked you on …" → AC-1
- [x] While `/notices` is open, make a second notice for the same player → it stays unread (bell count 1 after the page refreshes), because only the loaded ids were marked read → AC-16
- [x] Moving your own booking to another spot, or leaving the game, adds no notice → AC-1
- [x] A visitor opening `/notices` is sent to sign in and comes back to `/notices` → AC-16
- [x] `/notices` at 390, 768 and 1440: one column on phone, list plus the "What you hear about" panel on laptop, no sideways scroll at 320; every row and the bell reachable by Tab with a visible focus ring → AC-27 (screens built so far)

## Commands
- [x] In one transaction, `app.book_spot` as a player → exactly one `booking_received` row with `activity_id` equal to the new `booking_placed` activity row, `whatsapp_status = 'waiting'`, and one `send_notice` job (runner `app`) whose `due_at` equals the notice's `send_after` → AC-1, AC-24
- [x] Roll the same booking back → no notice and no job remain → AC-24 (written in the event's transaction)
- [x] Call `app.notify_booking_received` again for the same booking → returns null and adds no row (`booking_received:<booking>` key) → AC-24
- [x] `app.next_send_time(club, t, false)` with the default 22:00 to 08:00 window: 23:00 → 08:00 next day; 02:00 → 08:00 same day; 08:00 exactly → unchanged; 21:59 → unchanged; urgent at 23:00 → unchanged; with the window set to 13:00 to 15:00, 14:00 → 15:00 and 16:00 unchanged → AC-14
- [x] Book at 23:00 club time (or set quiet hours around now) → the notice row shows at once (bell counts it) but its job is due at the next 08:00, and `/notices` shows "WhatsApp at 8:00 AM" → AC-14
- [x] Owner adds a name only walk up (no phone, no responsible person) → its notice is `no_recipient` and no `send_notice` job is made → AC-15 (routing base used by AC-1)
- [x] Book a player who has no phone but a responsible person with one → the notice's `person_id` is the responsible person, `about_person_id` the player, `values.about_name` the player's display name, and `/notices` of the responsible person shows "{name} is booked on …" with a "For {name}" badge → AC-15
- [x] `app.prepare_notice` on a payable `booking_received` → template `booking_received_pay`; on a free one → `booking_received`; delete that template's row → the notice becomes `failed` with `template_missing` and nothing is returned → AC-18
- [x] With `NOTIFY_MODE` unset, POST `/api/jobs/run` with the jobs secret → the notice becomes `sent` with `whatsapp_sid` starting `log_`, and the log line shows only the last 4 digits → AC-18
- [x] `NOTIFY_MODE=allowlist` with a number not on `NOTIFY_ALLOWLIST` → `sent` with a `log_` id and no Twilio call; `NOTIFY_MODE=allowlist` without a list, or `live` without Twilio settings → the app refuses to start with a clear message → AC-18
- [x] As another signed in person, subscribe to `person:<someone else's id>` → no signal arrives; as the person themself → a signal arrives on each new notice → AC-26
- [x] `api.mark_notices_read` with another person's notice id → count 0, that notice stays unread; more than 30 ids → `invalid_input` → AC-16, AC-26
- [x] `pnpm db:advisors` → "No issues found"

## Value sourcing
- [x] Date and time come from `games.starts_at` in `clubs.time_zone`: set the club zone to another zone in a test club → the sentence and template variable 2 move with it
- [x] Field name comes from `fields.name` through `games.field_id`: rename the field after the booking → the stored notice keeps the name it was made with (snapshot)
- [x] Price is the amount charged: a spot with its own price → the notice shows the spot price, not the game price; a game with no charge → 0 and no pay part
- [x] Payable is the booking's pay state after credit: a player with enough credit books → `payable` false, `booking_received` template, game link
- [x] Hold time is `bookings.hold_until`: on a pay first game the "Pay by" time equals the hold end; on a pay later game there is none
- [x] Spot comes from `spots.slot_no` and `spots.role`: an "any" spot reads "spot N" without a role
- [x] Booked by an admin: owner adds the player → "An admin booked you"; the player books themself → "You are booked"
- [x] Language: the receiver's `people.locale` picks the template row, falling back to `en`
- [x] Links use `NEXT_PUBLIC_SITE_URL`: template variable 6 (or 7) starts with it
- [x] Bell unread count: only the viewer's notices with `read_at` null and status not `not_needed` or `replaced`

## Acceptance-criteria coverage
- AC-1: booking, free game, pay first, admin add, own move and leave steps (step 3 adds the undo cases)
- AC-14: `next_send_time` cases and the 23:00 booking
- AC-15: walk up and responsible person steps (full routing rules land in build step 3)
- AC-16: bell, live count, `/notices`, mark read by id, visitor redirect
- AC-18: template choice, missing template, log and allowlist modes, settings check
- AC-24: one row per key, rollback leaves nothing
- AC-26: person channel and mark read of another person's notice
- AC-27: screens built so far (completed in build step 5)
- Not yet built: AC-2 to AC-13, AC-17, AC-19 to AC-23, AC-25 (build steps 2 to 5)

---

Build step 2 (delivery and failure).

## UI / manual
- [x] Make a notice fail (for example delete the `booking_received` template row, then book) → `/admin/messages` opens on Failed and lists it with the receiver's name, "ending 1234" (last 4 digits only), "Booking received", a red Failed badge, the time, and "This kind of message has no approved WhatsApp template set up yet." → AC-21, AC-26
- [x] The owner nav shows "Messages" with the failed count; a screen reader reads "Messages, 1 failed"; with no failed notices there is no count → AC-21
- [x] Switch to All → the address gets `?show=all` and the list shows sent, delivered and waiting notices too, but never `no_recipient`, `not_needed` or `replaced` ones; a held notice reads "Held until 8:00 AM" → AC-21, AC-15
- [x] Put the template back, press Retry → a "Sent again" toast, the row turns to Waiting, the nav count drops by one, and within a minute (log mode) the notice is `sent` → AC-21
- [x] Double tap Retry, or Retry the same row from two tabs → one send; the second tap gets "That message is already on its way again." → AC-21
- [x] As a helper with the `players` power → the screen opens and Retry works; as a helper without it, or a player → "Owners only" and no Messages count → AC-21
- [x] The activity feed shows "Sent a failed WhatsApp message to {name} again" under Players, with no Undo → AC-21
- [x] `/admin/messages` at 320, 390, 820 and 1366 → no sideways scroll on the page (the phone nav row scrolls inside itself), axe finds no WCAG AA violations, Retry and the Failed/All chips work by Tab and Enter → AC-27 (this screen)

## Commands
- [x] A `send_notice` job that fails with a temporary error → `due_at` moves 1, 5, 15, then 60 minutes after each try; after the fifth try the notice is `failed` (`twilio_unavailable`) and the job is `done` → AC-19
- [x] A permanent error (Twilio 63003, 21211, 63016) → the notice is `failed` at once with `not_on_whatsapp`, `invalid_number`, `template_rejected` → AC-19
- [x] A `waiting` notice more than an hour past `send_after` with no `due` or `running` `send_notice` job → the next tick (`app.notice_sweep`) marks it `failed` with `unknown`; one with an open job, or under an hour late, is left alone → AC-19
- [x] POST `/api/twilio/status?notice=<id>` signed with `TWILIO_AUTH_TOKEN` over `NEXT_PUBLIC_SITE_URL` + path + query: `delivered` moves `sent` → `delivered`; then `sent` changes nothing; `read` moves to `read`; then `failed` or `delivered` changes nothing → AC-20
- [x] A status report for a `waiting` notice with no sid yet → the sid is filled and the status moves; the later `system_notice_sent` keeps it → AC-20
- [x] `undelivered` with `ErrorCode=63024` → `failed` with `not_on_whatsapp`; with no ErrorCode → `failed` with `unknown` → AC-20
- [x] A bad or missing signature, or `TWILIO_AUTH_TOKEN` unset → 403 and nothing changes; an unknown notice id with a good signature → 200, nothing changes → AC-20
- [x] POST `/api/twilio/inbound` signed, `From=whatsapp:<unknown number>` → TwiML with the general "please contact your club" text, no names or numbers; the same number again within 24 hours → empty `<Response/>`; a bad signature → 403 → AC-22
- [x] The same from an active member's phone → the reply names the club owner's display name and phone; no table holds the incoming text → AC-22
- [x] Two inbound posts from one number at the same moment → exactly one reply (one atomic upsert on `whatsapp_auto_replies`) → AC-22
- [x] `api.retry_notice` on a notice that is not failed → `notice_not_failed`; an id from another club → `notice_not_found`; repeating the same `request_id` → the same `activity_id` → AC-21
- [x] `pnpm vitest run tests/db/activity-record.test.ts` → `retry_notice` records exactly one `notice_retried` row → AC-21
- [x] `pnpm db:advisors` → "No issues found"

## Value sourcing
- [x] Messages row last 4 digits come from `right(people.phone, 4)` of the receiver: change the receiver's phone → the row shows the new ending; a routed notice shows the responsible person's digits and "for {name}"
- [x] The per receiver filter is `app.has_power(actor, club, 'players', receiver)`: revoke the helper's `players` power → their list and count go to empty and 0 on the next load
- [x] Auto reply club and owner: an active member's club (else `DEFAULT_CLUB_ID`), and that club's active owner's `display_name` and `people.phone`: rename the owner → the next reply (after 24 hours, or with the row removed) uses the new name
- [x] Failure reason comes from `toNoticeFailure(ErrorCode)`: each code in the spec table maps to its reason, anything else to `unknown`

## Acceptance-criteria coverage (step 2)
- AC-19: retry pace, permanent errors, stuck sweep
- AC-20: status order, early report, error mapping, signature, unknown id
- AC-21: list, filter, nav count, per receiver power, Retry with lock, activity record
- AC-22: one reply per 24 hours, known and unknown text, signature
- Still to build: AC-2 to AC-13, AC-15 (full routing), AC-17, AC-23, AC-25 (build steps 3 to 5)

---

Build step 3 (booking and game notices).

## UI / manual
- [x] Owner moves a booked player to an empty spot on `/admin/games/<id>` → that player's `/notices` shows "An admin moved you from spot A to spot B (Role) for {day date, time} at {field}." once; the row links to `/g/<id>` → AC-2
- [x] Owner drops a player onto a spot another player holds (swap) → both players get a `booking_moved` notice naming their own old and new spot → AC-2
- [x] Owner removes a booking → the player sees "An admin removed your booking for …"; owner undoes that removal from the activity list → the player gets "An admin booked you on …" for the restored booking → AC-2
- [x] Owner undoes an admin move → the player gets a second `booking_moved` back to the first spot (its own key, the undo row's id) → AC-2
- [x] Player moving their own spot, or leaving the game → no new notice → AC-1
- [x] Owner changes a game's kickoff, then within 10 minutes its price → each booked player has one "Your game on {old kickoff} has changed: kickoff … (was …), price … (was …)." notice, held "WhatsApp at {time}" about 10 minutes after the first edit → AC-3
- [x] Owner edits kickoff and price back to the original before the 10 minutes pass → the notice leaves the list (`not_needed`), nothing is sent → AC-3
- [x] Owner edits only the game name or player limit → no notice → AC-3
- [x] Owner cancels a game → each booked player sees "Your game on … at … is cancelled."; every notice of that game still `waiting` (a gathering `game_changed`, a held `booking_received`) becomes `replaced` and leaves the list, a `hold_expired` stays → AC-4
- [x] `/notices` shows "Notice settings" with "Game reminders" and "Next week's game is open", both on for a new member → AC-17
- [x] Tab to "Game reminders", press Space → it turns off, a screen reader hears "Notice settings saved.", a reload keeps it off; a failed save puts the switch back and shows a toast → AC-17, AC-27
- [x] The switches section at 390, 768 and 1280 wide: labels and help text readable, each switch named by its label and described by its help text → AC-27

## Commands
- [x] Game 20 hours out, a booking made 2 days ago: `select app.notice_sweep(now())` twice → exactly one `game_reminder` for that booking, key `game_reminder:<game>:<person>:<kickoff epoch>` → AC-5, AC-24
- [x] Same game, a booking made 1 hour ago → no `game_reminder` → AC-5
- [x] Move that game's kickoff 1 hour later, sweep again inside the new window → a second reminder with the new epoch; the first, if still `waiting`, becomes `not_needed` when its job runs → AC-5, AC-13
- [x] A held `game_reminder` whose booking ended, or whose game was cancelled or has kicked off → `not_needed` at send, not sent; a `game_changed` whose booking ended → `not_needed` → AC-3, AC-13
- [x] A weekly series whose last game (inside 56 days) had an active account member, a managed member with a responsible person, a guest, a blocked member, and a booking cancelled before kickoff: `app.open_series_games()` opens the next game → only the account and managed members get `next_game_open` (the managed one routed "for {name}"); running it again adds nothing → AC-6, AC-15, AC-24
- [x] A managed player with no phone whose responsible person has one, moved by an admin → the notice sits on the responsible person with `about_person_id` and "For {name}"; a name only walk up with no responsible person → `no_recipient`, not on `/admin/messages` → AC-15
- [x] With "Game reminders" off for the responsible person, sweep a reminder for their managed player → stored `opted_out`, shown in their app list, no `send_notice` job → AC-15, AC-17
- [x] `api.save_notice_switches(null, true)` → `invalid_input`; called by a signed out visitor → `not_signed_in` → AC-17
- [x] `pnpm db:advisors` → "No issues found"

## Value sourcing
- [x] Urgent comes from kickoff in `games.starts_at`: move a booking on a game 6 hours out → `booking_moved` has `urgent = true` and `send_after` = now even at 23:00 club time; on a game 3 days out at 23:00 → held to 08:00 → AC-14
- [x] `game_changed` urgency uses the sooner of the old and new kickoff: move a game from 2 days out to 8 hours out → urgent, its job's `due_at` follows the new `send_after` → AC-3, AC-14
- [x] The gather start uses database `now()` plus 10 minutes, then quiet hours: an edit at 21:55 club time is held to 08:00, one at 14:00 goes about 14:10 → AC-3, AC-14
- [x] Reminder window comes from `clubs.game_reminder_hours`: set it to 2 → a booking on a game 20 hours out gets no reminder until 2 hours before kickoff → AC-5
- [x] Before and after come from the old row and the edit: edit kickoff (first edit) then field (second edit) → `before` holds the original kickoff and field, `after` the new ones; a kickoff written by a session in another time zone still compares equal → AC-3
- [x] Spot labels come from `spots.slot_no` and `spots.role`: move from an "any" spot to a defender spot → "from spot 3 to spot 5 (Defender)" → AC-2
- [x] `next_game_open` price comes from the new game's `games.price_sen` (the series price), shown by `formatMoney` with `clubs.currency` → AC-6

## Acceptance-criteria coverage (step 3)
- AC-2: admin move, swap, remove, and each booking undo
- AC-3: gathering, back to before, other columns, ended booking at send
- AC-4: cancel replaces waiting notices except `hold_expired`
- AC-5: reminder window, inside window, moved kickoff, repeat sweeps
- AC-6: audience by kind, status, 56 days and ended at kickoff
- AC-13: `game_reminder` and `game_changed` checked again at send (payment kinds in step 4)
- AC-15: routing and switches of the receiver
- AC-17: both switches, saved on change, in app still shown
- Still to build: AC-7 to AC-12, AC-13 (payment kinds), AC-23, AC-25 (build steps 4 and 5)

---

Build step 4 (payment notices).

## UI / manual
- [x] A player sends a receipt for an unpaid booking; the owner approves it at the claimed amount on `/admin/payments` → the player's `/notices` shows "Your receipt was approved: RM X received, covering the game on {day} (RM X)." and links to `/me/money` → AC-7
- [x] The owner approves a receipt for more than is owed → the sentence ends with "RM Y kept as credit" → AC-7
- [x] A player pays for another member who has their own phone (a person target) → that member gets "{payer} paid RM X for you, covering …"; a managed player with no phone whose responsible person is the sender gets no second notice → AC-7, AC-15
- [x] The owner rejects a receipt with "Can't read the picture" → the sender gets "Your receipt for RM X was rejected: Can't read the picture. Please send a new one." linking to `/pay?booking=<first booking>` → AC-8
- [x] On a pay first game, let the hold run out → after the next tick the player gets "The time to pay for {day date, time} at {field} ran out, so your spot was freed.", sent at once even at 23:00 club time → AC-9, AC-14
- [x] On `/admin/games/<id>` the owner sees "Remind unpaid" beside the Payments title with its help line; tap it → a toast "Reminded N players." (or "… The messages go at 8:00 AM." during quiet hours), the button turns off and reads "Reminded N players today at {time}" or "held until {time}", "You can remind this game again tomorrow." → AC-12, AC-14
- [x] The owner's own unpaid booking on that game is left out of the count (nobody handles their own money) → AC-12
- [x] A helper with payments sees and can use the button; a helper with only cash, or a player, does not see it → AC-12
- [x] On a game where everyone has paid or has a receipt waiting, tap Remind unpaid → "Nobody on this game needs a reminder now…" and no activity row → AC-12
- [x] `/admin/settings/payments` shows a "Notices" form below the payment settings with reminder hours 24, repeat 2 days, quiet 22:00 to 08:00; set both quiet times to 22:00 and save → the error line, nothing saved; set valid values and save → "Notice settings saved." and a "Changed the notice settings" row in the activity feed → AC-23
- [x] A helper opening `/admin/settings/payments` sees "Owners only" → AC-23
- [x] Remind unpaid and the Notices form at 390, 768 and 1440: reachable by Tab, the button's state line is read with it (`aria-describedby`), labels on every field, no sideways scroll → AC-27 (screens built so far)

## Commands
- [x] With defaults (`pay_due_days` 3, `pay_block_days` 10, `chase_every_days` 2) and one unpaid social booking on game date g, run `app.notice_sweep(p_now)` at 10:00 club time on g+3 to g+12, twice each → `payment_overdue` on g+4, g+6, g+8 and g+12, `block_warning` on g+10 with `block_on` = g+11, and nothing more on the repeat runs → AC-10, AC-11, AC-24
- [x] The g+12 `payment_overdue` has `blocked = true`, the earlier ones `false` → AC-10
- [x] The same sweep at 10:30 or at 23:00 club time adds nothing (first tick of the hour only, never in quiet hours) → AC-10, AC-14
- [x] Give the payer `block_exempt` → on g+10 they get `payment_overdue` (a chase day), no `block_warning` → AC-11
- [x] Send an `unpaid_reminder` that is still waiting on the morning of g+10, then sweep → the `block_warning` is made and the waiting reminder becomes `replaced` → AC-11
- [x] While a `sent` receipt reaches the overdue charge, the sweep adds no chase and no warning → AC-10, AC-11
- [x] A team fee charge that is overdue never causes a chase → AC-10
- [x] `app.notice_still_needed` on a waiting `payment_overdue`: true while overdue; false after a receipt is sent; true again after it is rejected; false after a receipt is approved → AC-13
- [x] `api.system_prepare_notice` on a waiting `unpaid_reminder` after the payer paid, or after the game is cancelled → the row becomes `not_needed`, nothing is sent and it leaves `/notices` → AC-13
- [x] `api.remind_unpaid` twice the same day → the second gets `already_reminded_today`; as a player → `not_allowed`; a payer who already had `payment_overdue` that day is not in the count → AC-12
- [x] `api.save_notice_settings` with hours 0, days 8, or equal quiet times → `invalid_input`; as a helper → `not_allowed`; a held notice keeps its `send_after` after the quiet hours change → AC-14, AC-23
- [x] `pnpm vitest run tests/db/activity-record.test.ts` → `remind_unpaid` and `save_notice_settings` each write exactly one activity row (`unpaid_reminded`, `notice_settings_changed`) → AC-12, AC-23
- [x] `pnpm db:advisors` → "No issues found"

## Value sourcing
- [x] `receipt_approved` amount and covered come from the payment and its allocations: approve RM 20.00 against RM 15.00 owed → `amount_received_sen` 2000, `covered` one game with 1500, `credit_sen` 500 → AC-7
- [x] The payer name for a covered person is the sender's `club_members.display_name`: rename the sender, approve again → the new name shows → AC-7
- [x] `receipt_rejected` reason is the stored reject reason, shown through `payments.reason` → AC-8
- [x] Overdue payers, total and games come from `app.overdue_payers` on open social booking charges, the oldest game's local date from `games.starts_at` in `clubs.time_zone`: a game at 23:30 club time on day d counts as day d, not d+1 in UTC → AC-10
- [x] The first chase day is g + `clubs.pay_due_days` + 1 and repeats every `clubs.chase_every_days`: set due days 5 and repeat 3 → chases on g+6, g+9, g+12 → AC-10
- [x] `block_on` is g + `clubs.pay_block_days` + 1: set block days 14 → the warning on g+14 says the block starts g+15 → AC-11
- [x] Who owes for Remind unpaid and how much come from open social charges of that game: a host with a guest on the game gets one reminder for both amounts, linked to the host's own booking → AC-12
- [x] "Reminded today" counts `unpaid_reminder` rows for the game created on today's club date: just after midnight club time the button is usable again → AC-12

## Acceptance-criteria coverage (step 4)
- AC-7: sender and each covered person, credit, no double notice through routing
- AC-8: reason and pay link
- AC-9: hold expired, urgent
- AC-10: chase days, repeat, blocked wording, receipt waiting, team fees, one chase a day
- AC-11: warning day, own key, replaces a waiting chase, exception
- AC-12: once a day, state line, held, own money, nothing to remind, powers
- AC-13: payment kinds checked again at send
- AC-23: the four settings, owner only, recorded
- Still to build: AC-25, AC-26, AC-27 sweep (build step 5)

---

Build step 5 (close the surface).

## UI / manual
- [x] Signed in as player A, `/notices` shows only notices whose receiver is A (a routed "for {name}" notice included), never player B's → AC-26
- [x] Player A subscribes to the private channel `person:<B's id>` in the browser console → no message arrives when B gets a notice, while A's own bell still updates → AC-26
- [x] `/admin/messages` rows show the display name and only the last 4 digits of the phone, in the page and in the network response → AC-26
- [x] Merge a walk up who had a notice into a player on `/admin/players` → that notice now shows in the kept player's `/notices` and the bell count updates without a refresh; undo the merge → it goes back → AC-25
- [x] At 390, 768 and 1440 wide: the bell, `/notices` with its two switches and Show more, Remind unpaid, `/admin/messages` with Failed or All and Retry, and the Notices settings form all work by Tab, Enter and Space, show a visible focus ring, have no sideways scroll, and read with a name (the bell with its count, Retry with the person's name, each switch with its help line) → AC-27
- [ ] No English text on those screens is missing from `messages/en.json` (switch the locale file key for one line and see it change) → AC-27

## Commands
- [x] `app.notice_sweep(p_now)` at 03:59 club time enqueues no `purge_notices` job; at 04:00 it enqueues one per club with `payload.local_date` = today; a second sweep the same day adds none; the next day adds one more → AC-25
- [x] Run the `purge_notices` job → notices created 91 days ago and auto reply rows last used 91 days ago are gone, ones from 89 days ago stay, and another club's old notices stay until its own job runs → AC-25
- [x] `api.merge_people` where the merged person is the receiver of one notice and `about_person_id` of another → both point at the kept person, their `dedupe_key` is unchanged, and `person_merges.moved` holds one `notices` entry per moved column → AC-25
- [x] Make a new notice for the kept person, purge one of the moved notices, then `api.undo_merge` → the remaining moved notices point back at the merged person, the new notice stays with the kept person, and the purged one does not block the undo → AC-25
- [x] `select count(*) from public.notices where values::text ~ '\+?\d{9,}'` → 0 (no phone number in any notice values) → AC-26
- [x] As player A, `api.mark_notices_read` with one of B's notice ids → returns 0 and B's notice stays unread → AC-26
- [x] `pnpm db:advisors` → "No issues found"; `pnpm db:types` leaves `src/lib/database.types.ts` unchanged

## Value sourcing
- [x] Which notices an undo moves back comes from the moved notice ids stored in `person_merges.moved`, not a fresh lookup: a notice made for the kept person after the merge never moves to the merged person → AC-25
- [x] The Messages row's last 4 digits come from `right(people.phone, 4)` of the receiver: change the receiver's phone and the row shows the new last 4 → AC-26
- [x] The purge day follows `clubs.time_zone`: with the club at UTC+8, a sweep at 20:00 UTC (04:00 the next club day) enqueues the next day's job → AC-25

## Acceptance-criteria coverage (step 5)
- AC-25: daily purge timing and its 90 day edge, merge repoint of both columns, undo moves back exactly those, purged rows skipped, keys kept
- AC-26: own notices only, own channel only, no phone in values, last 4 digits only
- AC-27: keyboard, focus, names and three sizes for every notice screen, all text from `messages/en.json`
- All 27 acceptance criteria now have verify steps across build steps 1 to 5
