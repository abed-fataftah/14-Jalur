# 0008.3 Pay timing and limits

Child of [0008. Payment proof and approval](index.md). Builds on child 1 (receipts and `app.booking_pay_state`).

## Summary

The owner can make a game "pay first": a player who books it has a set time (30 minutes to 24 hours, 1 hour by default) to pay or send a receipt, or the spot frees on its own. Sending a receipt stops the timer, and only a rejection (or the player withdrawing it) starts it again. For social games, money still owed is due a few days after the game (3 to start) and, after a longer limit (10 days to start), the player can no longer book until they pay, unless an admin gives them an exception. Admins can always book a player in.

## Requirements

**Acceptance criteria**:

- **AC-30**: The game form (spec 0005) gains a Payment choice: "Pay later" (default) or "Pay first" with a hold of 30 minutes, 1 hour, 2 hours or 24 hours (default 1 hour). `api.create_game` and `api.update_game` take `payment_timing` and `hold_minutes` (`invalid_input` when they do not fit the umbrella's checks). It can change while people are booked: a change applies only to new bookings, and switching to "Pay later" clears `hold_until` on every booking of the game.
- **AC-31**: When a player books themselves (`api.book_spot`) on a pay first game and, after the charge and any credit (spec 0006), the booking's state is `unpaid` (so never on a free game, and never when credit or a waiting receipt already covers it), the booking gets `hold_until = least(now() + hold_minutes, games.starts_at)` and one `expire_hold` job due at that time (runner `database`, record id the booking). Bookings an admin makes never get a hold. Moving your own booking keeps its hold.
- **AC-32**: While a hold runs, the player's own card and the pay screen show "Pay within {time left} or this spot frees" with a Pay button, counting down each minute (live text, announced politely to screen readers once a minute at most). The count starts from `seconds_left` worked out by the server (`hold_until` minus the database `now()`) on every fetch, never from the phone's clock, and the screen fetches again when it reaches zero. The board shows "Hold ends {club time}".
- **AC-33**: `api.send_proof` clears `hold_until` on every `active` booking the new proof reaches, in the same transaction.
- **AC-34**: The `expire_hold` job takes the game lock and then the booking lock (umbrella lock order) and checks: the booking is `active`, `hold_until` is set and has passed, and its state is `unpaid` or `rejected`. If so it sets the status `expired` with `ended_at`, reverses its charge with reason `hold_expired` (money already set against it becomes credit, spec 0002), and records `booking_expired` with the system actor. The spot is open again at once. If any check fails it does nothing except clear a `hold_until` that is no longer needed. Holds end within one minute of `hold_until` (the minute tick). A receipt that saves first wins; one that saves after expiry still saves, with the expired booking dropped from its targets (child 1, AC-5), so it becomes the sender's credit when approved, and the pay screen tells them "Your spot was freed". The charge reversal uses the internal `app.reverse_charge`, so `booking_expired` is the only activity row.
- **AC-35**: When a proof is rejected or withdrawn, every `active` booking it reaches that sits on a pay first game, was booked by its own player (`bookings.booked_by_person_id` resolves to the same person as `bookings.person_id`, spec 0006), is still `unpaid` or `rejected`, has no other `sent` proof reaching it, and whose game has not started, gets a fresh `hold_until = least(now() + hold_minutes, starts_at)` and a new job. A rejection always restarts it. A withdrawal restarts it only once per booking: the first sets `bookings.hold_restarted_by_withdraw`, and a later withdrawal on that booking instead sets `hold_until = now()`, so the next tick frees the spot unless it is paid. This stops "send, withdraw, send" from holding a spot forever. A withdrawal by "Paid cash instead" (child 2) never restarts a hold. Undo of a rejection clears that hold again. Undo of an approval returns the proof to `sent`, so no hold starts.
- **AC-36**: `/admin/settings/payments` gains "Payment due after" (1 to 30 days, default 3) and "Booking blocked after" (above the due days, up to 60, default 10), saved by `api.save_payment_settings` (owner only).
- **AC-37**: A charge is **overdue** when it is `social`, kind `booking`, still open, and today in the club time zone is after its game's local date plus `pay_due_days`. `app.overdue_charges(club, person)` returns each with the game date and days overdue; the player sees "Payment for {date} is overdue" on the owe banner, and feature 9 reads the same function for reminders. Team charges and charges with no game are never overdue.
- **AC-38**: A payer is **blocked** when they have a charge that is overdue by the block rule (today is after the game's local date plus `pay_block_days`), no `sent` proof reaches its booking, and their member row has `block_exempt` off. A blocked player's new booking through `api.book_spot` is refused with `payment_overdue`, after the existing `member_blocked` check. Moving a booking they already hold (`api.move_my_booking`) still works. Before they drag, the pitch shows "Pay {amount} to book again" with a Pay button, where the amount is everything they owe.
- **AC-39**: Admin bookings ignore the block. The admin add dialog shows "Owes {amount}, overdue since {date}" for a blocked player, and the booking goes through.
- **AC-40**: `api.set_block_exempt(request_id, person_id, on, note)` (owner, or a helper with `payments` over that person; never on oneself, `own_payment_not_allowed`) turns the exception on with a note of 1 to 200 characters (`reason_required` when missing) or off. The owed list shows a Blocked badge, or "Exception: {note}" when on, with a switch for admins who hold the power.

## Decision

Keep the hold deadline on the booking (`hold_until`) and free it with the existing jobs queue; work out overdue and blocked from `charge_states` and the game date at read time, checked inside `app.place_booking` for self bookings. Short inline rationale: the countdown needs a column the pitch can read, while the job only acts after checking the state again, so a stale job can never free a paid spot. The runner up, only a job row, ties the screen to the job queue's internals.

Two calls made in this spec beyond what was asked: a withdrawn receipt restarts the timer once per booking, and a second withdrawal frees the spot at the next tick (otherwise sending and withdrawing would hold a spot for free, and never restarting would punish a player who simply picked the wrong picture), and a hold never runs past kickoff (a player standing on the pitch is not freed).

## Feature design

### State transitions

`bookings.status` adds `active` to `expired` (system only, by the job). An expired booking is never undone; the player books again.

`hold_until`: set at self booking on a pay first game (AC-31); cleared by a reaching proof (AC-33), by payment (the job clears it), by switching the game to pay later (AC-30), and by the booking ending; set again by a rejection or withdraw (AC-35).

### API surface

| Action | Wrapper | Change |
|---|---|---|
| `createGame`, `updateGame` | `api.create_game`, `api.update_game` (spec 0005) | take `payment_timing`, `hold_minutes` |
| `bookSpot` | `api.book_spot` (spec 0006) | sets the hold (AC-31), refuses `payment_overdue` (AC-38) |
| `sendProof`, `rejectProof`, `withdrawProof`, `undoActivity` | child 1 wrappers | clear or restart holds (AC-33, AC-35) |
| `savePaymentSettings` | `api.save_payment_settings` | takes `pay_due_days`, `pay_block_days` |
| `setBlockExempt` | `api.set_block_exempt(request_id, person_id, on, note)` | new; returns `activity_id`; errors `not_allowed`, `own_payment_not_allowed`, `reason_required`, `not_a_member` |
| job | `app.run_database_job` kind `expire_hold` | new kind |
| read | `api.my_pay_status()` | the caller's holds, overdue charges and whether they are blocked, for the pitch and the banner |

### Value sourcing

| Action | Value | Source |
|---|---|---|
| Hold | length | `games.hold_minutes` at booking time |
| Hold | end | `least(now() + hold_minutes, games.starts_at)` |
| Countdown | time left | `seconds_left` from the server (`hold_until` minus the database `now()`), refreshed on every fetch |
| Overdue | game local date | `games.starts_at` in `clubs.time_zone` |
| Overdue | today | `now()` in `clubs.time_zone` |
| Overdue, block | day limits | `clubs.pay_due_days`, `clubs.pay_block_days` |
| Block | exception | `club_members.block_exempt` of the payer |
| Block message | amount | `app.balance(club, payer).owed_sen` |

### Key invariants

- A booking with a live `sent` proof reaching it is never expired.
- `hold_until` is set only on `active` bookings and never later than the game's start.
- An expired booking's charge is always reversed in the same transaction, so an expired spot never leaves money owed.
- The block never stops an admin, and never touches team charges.

### Security model

Only the system expires bookings. Exceptions need the `payments` power over the person and a note. Payment day limits are owner only.

### Critical test scenarios

- Happy path: book a pay first game, see the countdown, send a receipt, the countdown is gone and the job does nothing, verifies **AC-31**, **AC-32**, **AC-33**, **AC-34**.
- Expiry: with no receipt the booking becomes expired within a minute of the hold, the charge is reversed, the spot is free, verifies **AC-34**.
- Restart: a rejected receipt starts a fresh full hold, capped at kickoff, verifies **AC-35**.
- Race: a receipt and the expiry at the same moment; whichever commits first wins and the other is consistent, verifies **AC-34**.
- Block: a player with a game 11 days unpaid cannot book themselves; sending a receipt lifts it; an exception lifts it; an admin can still book them, verifies **AC-37**, **AC-38**, **AC-39**, **AC-40**.
- Days: a game on 1 Jan with 3 due days is overdue from 5 Jan and blocks from 12 Jan in the club time zone, verifies **AC-37**, **AC-38**.
- Auth: a helper without `payments` cannot set an exception; nobody sets their own, verifies **AC-40**.

## Build plan

1. Migration: the `games`, `bookings`, `club_members` and `clubs` columns, the `expired` status, `app.overdue_charges`, `app.is_pay_blocked`, the `expire_hold` job kind, satisfies **AC-30**, **AC-34**, **AC-37**, **AC-38**.
2. Pay first thread: the game form choice, the hold at self booking, the countdown, the expiry job, satisfies **AC-30**, **AC-31**, **AC-32**, **AC-34**.
3. Holds and receipts: clear on send, restart on reject and withdraw, undo effects, satisfies **AC-33**, **AC-35**.
4. Due and block: settings, the overdue banner, the block in `api.book_spot`, the admin warning, satisfies **AC-36**, **AC-37**, **AC-38**, **AC-39**.
5. The exception switch on the owed list, satisfies **AC-40**.
