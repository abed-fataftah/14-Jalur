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
