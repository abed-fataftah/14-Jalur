# Verify: notifications · spec 0009 · updated 2026-12-28
_Steps derived from spec 0009 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

Build step 1 (the thread: booking received end to end). Later steps add their own sections.

## UI / manual
- [ ] Sign in as a player with no notices → the top bar shows a bell with no count; its screen reader name is "Notices" → AC-16
- [ ] That player books a spot on a priced game → within a few seconds, without a refresh, the bell shows 1 and its name reads "Notices, 1 unread" → AC-1, AC-16
- [ ] Open the bell → `/notices` lists "You are booked on spot N (Role) for {day date, time} at {field}. RM X to pay." with a New badge; the row links to `/pay?booking=<id>` → AC-1, AC-16
- [ ] Book a free game (price 0) → the notice has no "to pay" part and links to the game page `/g/<id>` → AC-1
- [ ] On a pay first game, book → the sentence ends "Pay by {time} or the spot is freed.", with the time equal to the booking's hold end in club time → AC-1
- [ ] Owner adds a club player with a phone from the owner game page → that player gets "An admin booked you on …" → AC-1
- [ ] While `/notices` is open, make a second notice for the same player → it stays unread (bell count 1 after the page refreshes), because only the loaded ids were marked read → AC-16
- [ ] Moving your own booking to another spot, or leaving the game, adds no notice → AC-1
- [ ] A visitor opening `/notices` is sent to sign in and comes back to `/notices` → AC-16
- [ ] `/notices` at 390, 768 and 1440: one column on phone, list plus the "What you hear about" panel on laptop, no sideways scroll at 320; every row and the bell reachable by Tab with a visible focus ring → AC-27 (screens built so far)

## Commands
- [ ] In one transaction, `app.book_spot` as a player → exactly one `booking_received` row with `activity_id` equal to the new `booking_placed` activity row, `whatsapp_status = 'waiting'`, and one `send_notice` job (runner `app`) whose `due_at` equals the notice's `send_after` → AC-1, AC-24
- [ ] Roll the same booking back → no notice and no job remain → AC-24 (written in the event's transaction)
- [ ] Call `app.notify_booking_received` again for the same booking → returns null and adds no row (`booking_received:<booking>` key) → AC-24
- [ ] `app.next_send_time(club, t, false)` with the default 22:00 to 08:00 window: 23:00 → 08:00 next day; 02:00 → 08:00 same day; 08:00 exactly → unchanged; 21:59 → unchanged; urgent at 23:00 → unchanged; with the window set to 13:00 to 15:00, 14:00 → 15:00 and 16:00 unchanged → AC-14
- [ ] Book at 23:00 club time (or set quiet hours around now) → the notice row shows at once (bell counts it) but its job is due at the next 08:00, and `/notices` shows "WhatsApp at 8:00 AM" → AC-14
- [ ] Owner adds a name only walk up (no phone, no responsible person) → its notice is `no_recipient` and no `send_notice` job is made → AC-15 (routing base used by AC-1)
- [ ] Book a player who has no phone but a responsible person with one → the notice's `person_id` is the responsible person, `about_person_id` the player, `values.about_name` the player's display name, and `/notices` of the responsible person shows "{name} is booked on …" with a "For {name}" badge → AC-15
- [ ] `app.prepare_notice` on a payable `booking_received` → template `booking_received_pay`; on a free one → `booking_received`; delete that template's row → the notice becomes `failed` with `template_missing` and nothing is returned → AC-18
- [ ] With `NOTIFY_MODE` unset, POST `/api/jobs/run` with the jobs secret → the notice becomes `sent` with `whatsapp_sid` starting `log_`, and the log line shows only the last 4 digits → AC-18
- [ ] `NOTIFY_MODE=allowlist` with a number not on `NOTIFY_ALLOWLIST` → `sent` with a `log_` id and no Twilio call; `NOTIFY_MODE=allowlist` without a list, or `live` without Twilio settings → the app refuses to start with a clear message → AC-18
- [ ] As another signed in person, subscribe to `person:<someone else's id>` → no signal arrives; as the person themself → a signal arrives on each new notice → AC-26
- [ ] `api.mark_notices_read` with another person's notice id → count 0, that notice stays unread; more than 30 ids → `invalid_input` → AC-16, AC-26
- [ ] `pnpm db:advisors` → "No issues found"

## Value sourcing
- [ ] Date and time come from `games.starts_at` in `clubs.time_zone`: set the club zone to another zone in a test club → the sentence and template variable 2 move with it
- [ ] Field name comes from `fields.name` through `games.field_id`: rename the field after the booking → the stored notice keeps the name it was made with (snapshot)
- [ ] Price is the amount charged: a spot with its own price → the notice shows the spot price, not the game price; a game with no charge → 0 and no pay part
- [ ] Payable is the booking's pay state after credit: a player with enough credit books → `payable` false, `booking_received` template, game link
- [ ] Hold time is `bookings.hold_until`: on a pay first game the "Pay by" time equals the hold end; on a pay later game there is none
- [ ] Spot comes from `spots.slot_no` and `spots.role`: an "any" spot reads "spot N" without a role
- [ ] Booked by an admin: owner adds the player → "An admin booked you"; the player books themself → "You are booked"
- [ ] Language: the receiver's `people.locale` picks the template row, falling back to `en`
- [ ] Links use `NEXT_PUBLIC_SITE_URL`: template variable 6 (or 7) starts with it
- [ ] Bell unread count: only the viewer's notices with `read_at` null and status not `not_needed` or `replaced`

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
- [ ] Make a notice fail (for example delete the `booking_received` template row, then book) → `/admin/messages` opens on Failed and lists it with the receiver's name, "ending 1234" (last 4 digits only), "Booking received", a red Failed badge, the time, and "This kind of message has no approved WhatsApp template set up yet." → AC-21, AC-26
- [ ] The owner nav shows "Messages" with the failed count; a screen reader reads "Messages, 1 failed"; with no failed notices there is no count → AC-21
- [ ] Switch to All → the address gets `?show=all` and the list shows sent, delivered and waiting notices too, but never `no_recipient`, `not_needed` or `replaced` ones; a held notice reads "Held until 8:00 AM" → AC-21, AC-15
- [ ] Put the template back, press Retry → a "Sent again" toast, the row turns to Waiting, the nav count drops by one, and within a minute (log mode) the notice is `sent` → AC-21
- [ ] Double tap Retry, or Retry the same row from two tabs → one send; the second tap gets "That message is already on its way again." → AC-21
- [ ] As a helper with the `players` power → the screen opens and Retry works; as a helper without it, or a player → "Owners only" and no Messages count → AC-21
- [ ] The activity feed shows "Sent a failed WhatsApp message to {name} again" under Players, with no Undo → AC-21
- [ ] `/admin/messages` at 320, 390, 820 and 1366 → no sideways scroll on the page (the phone nav row scrolls inside itself), axe finds no WCAG AA violations, Retry and the Failed/All chips work by Tab and Enter → AC-27 (this screen)

## Commands
- [ ] A `send_notice` job that fails with a temporary error → `due_at` moves 1, 5, 15, then 60 minutes after each try; after the fifth try the notice is `failed` (`twilio_unavailable`) and the job is `done` → AC-19
- [ ] A permanent error (Twilio 63003, 21211, 63016) → the notice is `failed` at once with `not_on_whatsapp`, `invalid_number`, `template_rejected` → AC-19
- [ ] A `waiting` notice more than an hour past `send_after` with no `due` or `running` `send_notice` job → the next tick (`app.notice_sweep`) marks it `failed` with `unknown`; one with an open job, or under an hour late, is left alone → AC-19
- [ ] POST `/api/twilio/status?notice=<id>` signed with `TWILIO_AUTH_TOKEN` over `NEXT_PUBLIC_SITE_URL` + path + query: `delivered` moves `sent` → `delivered`; then `sent` changes nothing; `read` moves to `read`; then `failed` or `delivered` changes nothing → AC-20
- [ ] A status report for a `waiting` notice with no sid yet → the sid is filled and the status moves; the later `system_notice_sent` keeps it → AC-20
- [ ] `undelivered` with `ErrorCode=63024` → `failed` with `not_on_whatsapp`; with no ErrorCode → `failed` with `unknown` → AC-20
- [ ] A bad or missing signature, or `TWILIO_AUTH_TOKEN` unset → 403 and nothing changes; an unknown notice id with a good signature → 200, nothing changes → AC-20
- [ ] POST `/api/twilio/inbound` signed, `From=whatsapp:<unknown number>` → TwiML with the general "please contact your club" text, no names or numbers; the same number again within 24 hours → empty `<Response/>`; a bad signature → 403 → AC-22
- [ ] The same from an active member's phone → the reply names the club owner's display name and phone; no table holds the incoming text → AC-22
- [ ] Two inbound posts from one number at the same moment → exactly one reply (one atomic upsert on `whatsapp_auto_replies`) → AC-22
- [ ] `api.retry_notice` on a notice that is not failed → `notice_not_failed`; an id from another club → `notice_not_found`; repeating the same `request_id` → the same `activity_id` → AC-21
- [ ] `pnpm vitest run tests/db/activity-record.test.ts` → `retry_notice` records exactly one `notice_retried` row → AC-21
- [ ] `pnpm db:advisors` → "No issues found"

## Value sourcing
- [ ] Messages row last 4 digits come from `right(people.phone, 4)` of the receiver: change the receiver's phone → the row shows the new ending; a routed notice shows the responsible person's digits and "for {name}"
- [ ] The per receiver filter is `app.has_power(actor, club, 'players', receiver)`: revoke the helper's `players` power → their list and count go to empty and 0 on the next load
- [ ] Auto reply club and owner: an active member's club (else `DEFAULT_CLUB_ID`), and that club's active owner's `display_name` and `people.phone`: rename the owner → the next reply (after 24 hours, or with the row removed) uses the new name
- [ ] Failure reason comes from `toNoticeFailure(ErrorCode)`: each code in the spec table maps to its reason, anything else to `unknown`

## Acceptance-criteria coverage (step 2)
- AC-19: retry pace, permanent errors, stuck sweep
- AC-20: status order, early report, error mapping, signature, unknown id
- AC-21: list, filter, nav count, per receiver power, Retry with lock, activity record
- AC-22: one reply per 24 hours, known and unknown text, signature
- Still to build: AC-2 to AC-13, AC-15 (full routing), AC-17, AC-23, AC-25 (build steps 3 to 5)
