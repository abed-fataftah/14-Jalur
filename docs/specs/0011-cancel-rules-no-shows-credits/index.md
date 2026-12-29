# 0011. Cancel rules, no shows and credits

**Date**: 2026-12-29
**Status**: In Progress

## Summary

Every booking now carries an exact time until which the player can leave free (24 hours before kickoff to start with). After it they can still tap "I can't come", and they owe the price unless someone else takes a spot. The owner can mark no shows, cancel or stop a game with the money settled by itself, change the price for people already booked, and record a refund. Players can hand their spot to a friend once the owner switches that on. Money stays add only (nothing is edited or erased): every change is a reversal plus, when something is still owed, a new charge that keeps the money already paid on it.

## Requirements

**User stories**:
- As a player, I want to see the exact time I can leave free until, so a late charge never surprises me.
- As a player who can't come, I want to say so late and stop owing when someone takes a spot, so telling the club early pays off.
- As a player, I want to give my spot to a friend, so the game stays full and I don't pay for nothing.
- As the owner, I want a cancelled or stopped game to settle everyone's money at once, so I don't fix balances one by one.
- As the owner, I want to see who misses games, drops late or pays late, so I decide with facts.
- As the owner, I want to record money I sent back, so balances stay true.

**Terms**:
- *Free time*: until `bookings.free_until`. A leave at or after that moment is a *late drop*.
- *Cutoff*: `games.starts_at - games.cancel_hours`.
- *Live charge*: a `booking` charge that is not a reversal and has not been reversed. A booking has at most one.
- *The 7 days*: from `starts_at` until `starts_at` plus 7 days.
- *Running hold*: `hold_until` is set and the booking's money state is `unpaid` or `rejected` (spec 0008). A paid booking has none, even before the job clears `hold_until`.
- *Free hold*: a running hold whose time is not up yet, on a booking that was not handed over and that no receipt has reached since it was made, whatever became of the receipt.
- *Refundable*: a payer's unused money that did not come from a `grant` (credit given by hand).

**Acceptance criteria**:

*Leaving*
- **AC-1**: `clubs.cancel_hours` (24 by default) fills the cutoff on a new game. The game form changes it for one game, or for the weekly series under the existing "This and every later week" choice. 0 to 168 whole hours, and 0 means free until kickoff. Changing the club number changes no existing game or series.
- **AC-2**: A new booking gets `free_until` = the later of the cutoff and 30 minutes from now, never past kickoff. The 30 minutes are given only when that person has no earlier booking in this game that ended as `cancelled` or `expired` after the cutoff, so nobody can leave and rebook for a new free half hour. The exact time shows before booking, on the booking, in the leave dialog and in the `booking_received` message. When it has already passed, and on a free game, the line is left out.
- **AC-3**: Leaving in free time works as today: the booking ends, its charge is reversed, the spot goes to the waitlist. So does leaving during a free hold, at any time before kickoff, and that is not a late drop. When a hold that is not a free hold runs out after free time, the expiry is a late drop: a receipt sent and withdrawn, or a spot passed to a friend, is no way out.
- **AC-4**: After free time the button reads "I can't come". The dialog says what the player will owe under the club's rule. Confirming ends the booking, records the late drop with a copy of the rule, and frees the spot for the waitlist in the same transaction. If free time ended while the dialog was open, the save is refused with `cutoff_passed` and the late dialog opens. From kickoff a player can not leave (`game_started`, as today).
- **AC-5**: The owner picks one club wide late rule. `free_if_refilled` (the start value): the full charge stays until the drop is refilled (AC-6). `full`: the charge stays. `part`: the charge becomes `late_part_percent` (1 to 99, 50 to start) of what they were charged, rounded to the nearest 10 sen, at least 10 sen and never more than the old charge. A change applies only to later drops. A free game records the drop and charges nothing.
- **AC-6**: Under `free_if_refilled`, each new booking in the game made after a drop frees one late dropper, the earliest drop first. It counts once the new booking is active, its own free time has ended and it has no running hold, so a friend who books and leaves free frees nobody. Any new booking counts, whichever spot it takes, whoever made it, and also when other spots were empty. It never counts when its person was already booked in the game at the moment of the drop, when it brought back a late dropper (AC-7), when it was handed over, or when an undo put it back. The charge is reversed within a minute, and the player gets `late_drop_refilled`. If the new player leaves later, nobody is charged again.
- **AC-7**: A late dropper who gets booked in the same game again before being refilled, by any path (accepting a friend's spot included), has the late drop and its charge removed and pays only for the new booking. This happens at once when the new booking has no running hold, else within a minute of it being paid or its receipt being sent. Until then both debts show, and if the new booking expires the old one stays. The new booking gets no 30 minutes.
- **AC-8**: Before kickoff, an admin's Remove dialog shows "They dropped late" (off by default) when the player's free time is over. Off removes them free, as today. On works exactly like the player's own late drop, and the booking ends as `cancelled`. The player gets `booking_removed` either way, and it says what they owe when they owe.
- **AC-9**: A late dropper's debt can be seen and paid like any other: it shows on their money page and on the game's Payments section under "Dropped late", and it can be paid by receipt or cash. It becomes overdue and blocks booking by the existing rules (spec 0008 AC-37, AC-38). Every place that today requires an `active` booking to pay accepts any booking with an open live charge.

*No shows*
- **AC-10**: From kickoff, Remove on the owner's player list becomes "No show", and removing is refused with `game_started`. During the 7 days, the owner or a helper with `bookings` can mark an active booking of an open game as a no show, or take the mark off. Nobody marks or clears their own (`own_mark_not_allowed`). Outside the 7 days it is `mark_window_closed` (`game_not_started` before kickoff).
- **AC-11**: A no show owes the full charge that was made at booking. The dialog has "Still owes" (on). Switching it off also lets them off (AC-12), and needs the `payments` power over that person. Taking the mark off puts back a charge that was let off by that mark, never one let off separately.
- **AC-12**: "Let off" on a late dropper or a no show who still owes reverses the charge, for the owner or a helper with `payments` over them, never for themself, with a reason of 1 to 200 characters. The amount is kept in `bookings.let_off_sen`, and no later price, stop or undo charges them again unless the let off itself is undone. It works while the game is open, with no closing date.
- **AC-13**: `/admin/players/[memberId]` shows, for the owner and helpers with `bookings`: no shows, late drops (refilled ones included and marked), late payments and games played, for the last 6 months with the all time number beside each, and the games behind each count. A late payment is a booking charge fully covered after its game's local date plus `pay_due_days`, or still open after that date. Cancelled games count for nothing.
- **AC-14**: A player sees their own no shows and late drops with the game dates on `/me`. Nobody else but the people in AC-13 sees them. No count blocks or limits anything by itself.

*Cancelled and stopped games*
- **AC-15**: Cancelling a game reverses the live charge of every booking in it, late droppers included, in the same transaction. Money already paid becomes credit of whoever paid it. Running holds are cleared and waiting hand overs end. The bookings stay `active` as a record, so the page still shows who was booked. A receipt still waiting becomes credit when it is approved. Late droppers who had a live charge get `game_cancelled` too, and it says how much came back.
- **AC-16**: During the 7 days, the owner, or a helper with both `games` and `payments`, can stop a game that started, with one price from 0 to the game price. The box starts at the share of time played, rounded to the nearest 10 sen, and starts empty after the game's end time. Every live charge in the game above that price drops to it (no shows and late droppers included), and nobody ever owes more than before. The rest becomes credit. Each person whose charge changed gets `game_stopped` with the new amount.
- **AC-17**: Saving another price within the 7 days works every charge out again from what was owed before the first stop, and tells the players whose amount changed. A walk up added after the stop pays the lower of the normal price and the stop price. Someone let off stays let off.

*Editing a game with bookings*
- **AC-18**: When the price changes and people are booked, the save asks "New bookings only" (picked) or "Everyone booked". The second needs the owner, or a helper with `games` and `payments`. It sets the live charge of every active booking on a spot with no price of its own to the new price: a rise is extra owed, a drop becomes credit. That includes a booking with no charge because the game was free, and a handed over spot. If someone's payer is no longer in the club, the whole save is refused with `payer_not_a_member` and names them. Late droppers keep their charge. It starts no pay first hold.
- **AC-19**: When the date, start time or field changes, or a price rise is applied to everyone booked, each active booking's `free_until` becomes the latest of: its old value, 24 hours from now, and the new cutoff, never past the new kickoff. Changing only the cutoff can make `free_until` later, never earlier.
- **AC-20**: Setting the player limit below the booked count is allowed after a confirm that names who loses their spot: the last to book, by `created_at` then `id`. Their bookings end, their charges are reversed, and they go to the top of the waitlist, earliest booker first, with a `moved_to_waitlist` message. After the cutoff the dialog adds "They may already be on their way." If the people to move changed since the dialog opened, the save is refused with `booked_changed` and the dialog shows the new names.
- **AC-21**: `game_changed` tells booked players about a price change only when it applies to them, and carries the new free until time when that moved. People moved to the waitlist by the same save get only `moved_to_waitlist`, which carries the new details.

*Refunds*
- **AC-22**: On a player's money page an admin can record a refund by transfer (`payments` power) or cash (`cash` power), never their own (`own_payment_not_allowed`). The amount starts at everything refundable and can not go above it (`not_enough_credit`). Credit from a `grant` is never paid out. A note of up to 200 characters is optional. The player gets `refund_sent`.
- **AC-23**: A cash refund names who handed it over, by the rules of spec 0008 AC-25, and lowers the cash they hold. A helper can not hand back more than they hold (`more_than_held`). The owner can, and his held amount may go below zero.
- **AC-24**: Credit never expires. The player's money page shows it, with "It pays for your next games. Want it back? Ask the club." when some of it is refundable.

*Handing over a spot*
- **AC-25**: `clubs.hand_over_on` is off at first. When on, a booked player can offer their spot to one active member they pick by name, until kickoff, before or after the cutoff, also while people wait. One waiting offer per booking (`already_offered`), at most 5 offers per player per game (`too_many_handovers`). The player keeps the spot and the bill until the friend accepts, and can take the offer back.
- **AC-26**: The friend gets `handover_offered` and answers in the app. Accepting runs the usual checks (`already_booked`, `payment_overdue`, `member_blocked`, `payer_not_a_member`), then in one transaction ends the first booking with its charge reversed and no late drop, and books the friend on that spot for the amount the first player was charged. The friend takes over the first player's `free_until`, so a hand over never adds free time. On a pay first game a friend who has not paid gets a hold, never longer than what was left of the first player's own running hold. Leaving, or letting it run out, after free time is the friend's late drop (AC-3). The end of a waitlist place works as for any booking. The first player gets `handover_answered` for a yes and for a no. A refusal is shown only to the friend, never to the first player.
- **AC-27**: A waiting offer ends by itself when the first booking ends, the friend gets booked in that game, the game is cancelled, or it starts. While the switch is off, offering and accepting are refused with `hand_over_off`.

*Across the feature*
- **AC-28**: Every person's action is one activity row. Undo is possible for: a no show mark, a let off, a stop, a refund (reason required) and a late drop. Undoing a late drop is the undo of leaving (spec 0007 AC-7): it needs the spot free, brings back the full charge with the money already on it, and removes the late mark. It is refused with `undo_changed_since` once the drop was refilled, let off or removed by coming back. On a stopped game the charge comes back at the stop price at most. Undoing a let off needs the game to be `open`. Undoing `booking_placed` is refused with `undo_changed_since` while the booking is marked as a no show. No show and stop undos work only in the 7 days. Cancelling a game and an accepted hand over can not be undone.
- **AC-29**: The game reminder goes out 3 hours before the cutoff when that is earlier than its normal time, for a cutoff of 1 to 48 hours. If that moment falls in quiet hours it goes out 1 hour before those quiet hours begin. When the person still has free time left, it says "Leave free until {time}". A longer cutoff keeps the normal reminder.
- **AC-30**: When a player drops late, the owner gets a `late_drop` notice in the app only, never on WhatsApp.
- **AC-31**: Going live keeps old promises: every existing booking gets `free_until` = its game's kickoff. Live charges of games already cancelled are reversed once, with no messages.
- **AC-32**: Only the owner changes the "Cancel rules" group on `/admin/settings/payments` (cutoff, late rule, percent, hand over switch).
- **AC-33**: Every new screen, dialog and state updates live, works by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes (WCAG AA), and takes its text from `messages/en.json`.

## Decision

**Chosen option**: Option 1: keep the booking's own charge as the late charge, and settle from state.

A late drop ends the booking and leaves its charge live. One function changes what a booking owes, and a minute sweep matches new bookings to late droppers. No new kind of charge or balance is added.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `twilio-whatsapp-send-message` (`twilio/ai`, `.claude/skills/twilio-whatsapp-send-message/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

| Table | Column | Type and rule |
|---|---|---|
| `clubs` | `cancel_hours` | integer, not null, default 24, 0 to 168 |
| | `late_rule` | text, not null, default `free_if_refilled`, check `full`, `part`, `free_if_refilled` |
| | `late_part_percent` | integer, not null, default 50, 1 to 99 |
| | `hand_over_on` | boolean, not null, default false |
| `games`, `game_series` | `cancel_hours` | integer, not null, default 24, 0 to 168. Joins `app.game_columns()` |
| `games` | `stopped_at` | timestamptz, null |
| | `stopped_price_sen` | integer, null, zero or more. Set exactly when `stopped_at` is |
| `bookings` | `free_until` | timestamptz, not null (filled first, AC-31) |
| | `late_drop_at` | timestamptz, null. Only on a `cancelled` or `expired` booking |
| | `late_rule` | text, null, same check as the club. Set exactly when `late_drop_at` is |
| | `refilled_by_booking_id` | uuid, null, FK `bookings`, unique. Only with `late_drop_at` |
| | `counts_as_refill` | boolean, not null, default true. False for a handed over booking, one put back by an undo, and one that brought back a late dropper |
| | `let_off_sen` | integer, null, above zero. What they would owe if they had not been let off, before any stop price. Only while the booking has no live charge |
| | `no_show_at` | timestamptz, null. Only on an `active` booking |
| | `no_show_by_person_id` | uuid, null, FK `people`. Set exactly when `no_show_at` is |
| | `owed_before_stop_sen` | integer, null, above zero. Set by the first stop, cleared when the stop is undone |

**`spot_handovers`** (new, one row per offer, kept for good): `id`, `club_id`, `game_id`, `booking_id` (FK, the first player's booking), `from_person_id`, `to_person_id` (FK `people`, must differ), `new_booking_id` (FK `bookings`, set exactly when `accepted`), `status` (`waiting`, `accepted`, `declined`, `withdrawn`, `ended`, default `waiting`), `created_at`, `ended_at` (set exactly when not `waiting`). Unique `(booking_id) where status = 'waiting'`. Index on each foreign key and `(to_person_id) where status = 'waiting'`. RLS on, all revoked from `anon` and `authenticated`.

Also: partial index `bookings (game_id, late_drop_at) where late_drop_at is not null and refilled_by_booking_id is null`, and `bookings (person_id) where no_show_at is not null or late_drop_at is not null`.

**Relationships**: `bookings` 1:N `spot_handovers`; `people` 1:N `spot_handovers` twice; `bookings` 1:0..1 `bookings` (refilled by).

**Merges**: `bookings.no_show_by_person_id`, `spot_handovers.from_person_id` and `to_person_id` join the repoint list in `app.merge_people` and `app.undo_merge`. A waiting offer that would then be to oneself, or to someone already booked in the game, is ended first.

### State transitions

- **Booking**: `active` to `cancelled` (left, handed over, or marked by an admin as dropped late), `removed` (taken off free by an admin, or spots cut) or `expired` (hold ran out). The late drop is a mark on the ended booking, not a status.
- **Late drop**: owing, then refilled, let off, paid, or removed when they come back. Worked out from the marks and the charge.
- **Game**: a stopped game stays `open` until feature 13 closes it. `stopped_at` is the only test for "stopped".
- **Hand over**: `waiting` to `accepted`, `declined`, `withdrawn` (taken back) or `ended` (AC-27). All final.

### The functions that matter

**`app.set_booking_charges(actor, changes, reason)`** is the only way this feature changes what bookings owe. `changes` is a list of `booking_id`, `amount_sen` and an optional `to_booking_id`. `app.set_booking_charge(...)` is the same for one booking. The caller has already locked the booking rows in id order. Then, under the money lock:
1. For each booking with a live charge whose amount or booking changes: release every live allocation and insert the reversal row, as `app.reverse_charge` does, but run no credit yet. Same amount and same booking: do nothing.
2. For each `amount_sen > 0`, insert a new `booking` charge for the same person, payer and pot, on `to_booking_id` when given. A booking that never had a charge takes them from `app.payer_for`, with the member check of `app.add_charge`.
3. Put money back on the new charge, in its old order, each with its old payment and `source`, up to the new amount: the money released in step 1, or, when the booking had no live charge, the money released by its newest reversal, as far as it is still unused.
4. After every booking is done, run `app.apply_credit` once for each payer and each sender touched.

It returns, per sender and booking, the money released and not put back, measured before step 4. The messages use that number, so nothing is counted twice.

Step 3 is what keeps "Paid by Ali" true. A plain reversal would hand the money to Ali as credit and leave Abu owing again.

**`app.free_until_for(game, person, now)`**: AC-2. The earlier booking it looks for has status `cancelled` or `expired`, the same game and person (after `app.resolve_person`), and `ended_at` after the cutoff. Called by `app.place_booking`, which gains `p_free_until` and `p_counts_as_refill` (optional) for hand overs and undo. An undo that puts a booking back copies the old booking's `free_until`.

**`app.drop_booking(actor, game, booking, status, late, now)`**: the shared end of a booking for `leave_game`, `admin_remove_booking` and the `expire_hold` job. Not late: `app.end_booking` as today. Late: `app.end_booking` with a new `p_keep_charge`, set `late_drop_at` and `late_rule`, and for `part` call `set_booking_charge` with reason `late_drop`. A leave is late when `now >= free_until` and `app.has_free_hold(booking, now)` is false. That function reads `hold_until`, `app.booking_pay_state`, `spot_handovers.new_booking_id`, and any `payment_proofs` row that reaches the booking (spec 0008) and was created after it.

**`app.settle_late_drops(game, now)`**, caller holds the game lock. People are compared through `app.resolve_person`, so a merge counts as one person. First, each unmatched late drop whose person now has an active booking with no running hold is removed (AC-7): marks cleared, charge reversed with reason `came_back`, and the new booking set to `counts_as_refill = false`. A late dropper whose new booking still has a running hold is skipped. Then late drops of the game under `free_if_refilled`, with a live charge and no refill, oldest `late_drop_at` first, are paired with bookings that are `active`, `counts_as_refill`, `created_at > late_drop_at`, `free_until <= now`, without a running hold, not already used, and whose person had no active booking in the game at `late_drop_at`, oldest first. Each pair sets `refilled_by_booking_id`, reverses the charge (`late_drop_refilled`), records one activity row with the system actor, and sends the notice.

**`app.late_drop_sweep(now)`**, called by `app.tick()` after `app.waitlist_sweep`, in its own `begin … exception` block, one block per game, with `app.try_lock_game` so it never waits (spec 0010). It settles open games with an unmatched drop until 1 hour after their end, and ends waiting hand overs of games that started.

**Rounding to 10 sen**: `round(x / 10.0) * 10`, in SQL for the late part and in the form for the suggested stop price.

### Changes to existing functions

Each is recreated from its latest definition in `supabase/migrations/` (spec 0007 rule).

- **`app.leave_game`**: gains `p_accept_late boolean`. Late and not accepted raises `cutoff_passed`.
- **`app.admin_remove_booking`**: gains `p_dropped_late boolean default false` (`invalid_input` when the player still has free time or a free hold), and refuses `game_started` from kickoff.
- **`app.book_spot`, `app.answer_waitlist`, `app.admin_add_booking`, `app.answer_handover`** (every new booking): run the first part of `settle_late_drops` for that person after the hold is set (AC-7). `admin_add_booking` uses the lower price on a stopped game and sets `owed_before_stop_sen` to the normal one.
- **`app.cancel_game`**: settles the money (AC-15) after `app.close_waitlist`, with one `set_booking_charges` call. `app.notify_game_cancelled` also covers late droppers whose charge it reversed.
- **`app.create_game`, `app.update_game`, `app.series_from_game`, `app.open_series_games`**: carry `cancel_hours`. `update_game` also gains `p_reprice_booked boolean` and `p_move_booking_ids uuid[]`. Order inside it: checks, update the row, move the last bookers out, `reshape_spots`, reprice, `free_until`, activity, notices, `refresh_offers`, `fill_waitlist`. With more people booked than spots and no list it still raises `spots_below_booked`, which makes the form open the dialog. A list that is not exactly the last bookers raises `booked_changed`.
- **Moved to the waitlist**: ended as `removed`, reason `spots_cut`. Each gets a `waitlist_entries` row with `added_by_person_id` = the admin and a `position` below the current lowest, keeping booking order. The join refusals of spec 0010 AC-1 do not apply.
- **`app.undo_activity`**: the undos of AC-28. A late drop undo places the new booking with amount 0, then moves the old charge to it with `set_booking_charge`. The amount is `before.amount_sen`, or the stop price when lower, and then `owed_before_stop_sen` on the new booking is `before.amount_sen`. The undo of a free leave or removal has the same limit.
- **`expire_hold`**: ends the booking through `drop_booking`, late when AC-3 says so.
- **`app.record_payment`**, direction `out`: checks and draws only on unused payments whose method is not `grant`. This narrows spec 0002 AC-9.
- **`app.send_proof`, `app.record_cash`** and the pay screen: a booking target is kept when the booking is `active` or has a live charge with something open. The game board lists those bookings too.
- **`app.notify`**: gains `p_in_app_only boolean default false`, which stores the notice as `opted_out` (its existing meaning: in the app, not sent). Used by `late_drop`.
- **`app.notice_sweep`**: takes the reminder time from `app.reminder_due_at(game)` (AC-29), and looks 96 hours ahead instead of 72. A booking made after that time still gets no reminder.
- **`app.notice_still_needed`**: gains the checks in *Notices*.

### API surface

New folder `src/features/cancellations/` (`actions.ts`, `queries.ts`, `schemas.ts`, `components/`). Refunds go in `src/features/payments/`. Every wrapper checks `app.session_alive()` first and takes a `request_id`.

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `leaveGame` (changed) | `api.leave_game` | `game_id`, `accept_late` | `booking_id`, `late`, `owes_sen`, `activity_id` | own booking | `cutoff_passed`, `not_booked`, `game_started` |
| `removeBooking` (changed) | `api.admin_remove_booking` | `booking_id`, `dropped_late` | `owes_sen`, `activity_id` | `bookings` | `game_started`, `booking_not_found` |
| `updateGame` (changed) | `api.update_game` | adds `cancel_hours`, `reprice_booked`, `move_booking_ids` | `version`, `activity_id` | `games`, plus `payments` to reprice | `not_allowed`, `spots_below_booked`, `booked_changed` |
| `markNoShow` | `api.mark_no_show` | `booking_id`, `still_owes` | `activity_id` | `bookings`, plus `payments` when not owing | `not_allowed`, `own_mark_not_allowed`, `game_not_started`, `mark_window_closed`, `booking_not_found` |
| `clearNoShow` | `api.clear_no_show` | `booking_id` | `activity_id` | `bookings`, plus `payments` when a charge comes back | as above |
| `letOff` | `api.let_off` | `booking_id`, `reason` | `activity_id` | `payments` over them | `own_payment_not_allowed`, `reason_required`, `nothing_owed`, `game_not_open` |
| `stopGame` | `api.stop_game` | `game_id`, `version`, `price_sen` | `changed_count`, `version`, `activity_id` | owner, or `games` and `payments` | `not_allowed`, `game_changed`, `game_not_started`, `game_not_open`, `mark_window_closed`, `invalid_amount` |
| `recordRefund` | `api.record_refund` | `payer_person_id`, `method` (`transfer`, `cash`), `amount_sen`, `paid_by_person_id` (cash), `note` | `payment_id`, `credit_sen`, `activity_id` | `payments` or `cash` by method | `own_payment_not_allowed`, `invalid_amount`, `not_enough_credit`, `more_than_held`, `received_by_not_allowed` |
| `offerSpot` | `api.offer_spot` | `game_id`, `to_person_id` | `handover_id`, `activity_id` | own booking | `hand_over_off`, `not_booked`, `already_offered`, `too_many_handovers`, `already_booked`, `not_a_member`, `game_started` |
| `withdrawHandover` | `api.withdraw_handover` | `handover_id` | `activity_id` | the first player | `handover_ended` |
| `answerHandover` | `api.answer_handover` | `handover_id`, `accept` | `booking_id`, `activity_id` | the friend | `hand_over_off`, `handover_ended`, and the booking errors of AC-26 |
| `saveCancelSettings` | `api.save_cancel_settings` | the four club settings | `activity_id` | owner | `not_allowed`, `invalid_input` |

`handover_ended` also answers an offer that is not yours, so ids can't be probed. `stop_game` raises `games.version`.

**Reads**: `getGame` adds `cancelHours`, `freeUntilIfBooked`, `stoppedPriceSen`, and for the caller `myBooking.freeUntil`, `leaveIsLate`, `lateOwesSen`, `lateRule`, `handOver` (offers sent or received) and `canHandOver`. `getOwnerGame` adds per booking `freeUntil`, `noShow` (with who marked it) and `canLetOff`, a `droppedLate` list (name, time, owes, refilled by), and `canStop`, `canMark`. `getGameForEdit` adds the active bookings in booking order with names. `getMoney` adds `refundableSen`. `listUpcomingGames` adds `handOverOffered`. New: `getPlayerRecord(caller, memberId)` and `getMyRecord(caller)`, both on `app.player_record(club, person)`, with 30 games per list page.

**Activity**:

| Action | Area | `before` to `after` | Undo |
|---|---|---|---|
| `booking_ended`, `booking_expired` (wider; an expiry has no undo) | bookings | `{slot_no, amount_sen?}` to `{status, late?, late_rule?, owes_sen?, reversed_charge_id?, amount_sen?}` | yes |
| `late_drop_refilled` (system) | bookings | `{}` to `{by_booking_id, amount_sen}` | no |
| `no_show_marked` | bookings | `{}` to `{owes_sen, let_off_sen?}` | yes |
| `no_show_cleared` | bookings | `{}` to `{restored_sen?}` | no |
| `charge_let_off` | payments | `{amount_sen}` to `{}` | yes |
| `game_stopped` | games | `{stopped_price_sen?}` to `{stopped_price_sen, changed_count}` | yes |
| `payment_recorded` (refund) | payments or cash | spec 0007 shape, direction `out` | yes |
| `handover_offered`, `handover_withdrawn`, `handover_declined`, `handover_accepted` | bookings | `{}` to `{handover_id}`, plus `new_booking_id` and `amount_sen` when accepted | no |
| `cancel_settings_changed` | owner | the four settings, both sides | no |

`game_updated` gains `after.repriced` (a count) and `after.to_waitlist` (booking and person ids). `game_cancelled` gains `after.reversed_count`. The changed and new wrappers are all in `RECORDED_WRAPPERS`. Undoing a stop sets the price back to `before.stopped_price_sen`, or to no stop when that is empty.

### Notices

| Kind | Sent to | Urgent | Checked again at send | `values` (all have `starts_at`, `field_name`, except `refund_sent`) |
|---|---|---|---|---|
| `late_drop_refilled` | the late dropper | no | no | `amount_sen` |
| `no_show_marked` | the no show | no | mark still set | `owes_sen` |
| `game_stopped` | each person whose charge changed | no | price still the current one | `price_sen`, `credit_sen` |
| `refund_sent` | the payer | no | payment not reversed | `amount_sen`, `method` |
| `moved_to_waitlist` | the people moved | kickoff within 12 h | still waiting | `rank` |
| `handover_offered` | the friend | kickoff within 12 h | offer still waiting | `from_name`, `price_sen`, `free_until` (one variable holding a sentence: "Leave free until {time}." or "It is too late to leave free.") |
| `handover_answered` | the first player | kickoff within 12 h | no | `to_name`, `accepted` |
| `late_drop` | the owner, in the app only | no | | `person_name`, `rule` |

Dedupe keys are the kind, the row that caused it (booking, activity, payment or hand over id) and the person it is about, so one stop tells every player. None can be switched off.

**New versions of existing messages.** Each is an extra template, and the current one stays for when the line does not apply: `booking_received_until`, `booking_received_pay_until`, `game_reminder_free` and `game_changed_until` add "Leave free until {time}" (used only when `free_until` is still ahead at send time and the booking has a price), `game_cancelled_credit` adds what came back, and `booking_removed_owes` adds what is owed. The waitlist offer's leaving sentence (spec 0010) becomes "You can leave free until {cutoff}." when the cutoff is more than 30 minutes after the offer ends, else "You can leave free for 30 minutes after you take it." No body starts or ends with a variable.

### Screens

- **Game page**: "Free to leave until {time}" by the main button before booking and on your booking. "Leave game" becomes "I can't come" when free time ends. The dialog has one line per rule, for example "You owe RM 15 unless someone books after you." When the switch is on: "Give my spot to a friend" with the member search of the pay screen. The friend sees a panel "{name} offers you their spot" with price, free until, "Take it" and "No thanks".
- **Owner game page**: before kickoff, the Remove dialog with its late switch. From kickoff: "No show" per row with "Still owes", and "Stop this game". A "Dropped late" group shows each person as Owes, Refilled, Let off or Paid.
- **Game form**: "Free to leave until" in hours, with the exact time worked out beside it. The price and fewer spots dialogs of AC-18 and AC-20 come after Save.
- **Money page** (admin view): "Refund" beside "Paid cash". A cancelled game's Payments section links each person to theirs.
- **Player page and `/me`**: the record of AC-13 and AC-14.
- Events: `late_drop`, `no_show_marked`, `game_stopped`, `refund_recorded`, `handover_offered`, `handover_answered`, names only.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| book, preview | `free_until` | `app.free_until_for` (cutoff, database clock, the person's earlier bookings in the game). A visitor sees the cutoff, or "30 minutes after you book" when it has passed |
| leave | late or not | `free_until`, `app.has_free_hold`, the database `clock_timestamp()`, never the phone's clock |
| late dialog | what they will owe | `clubs.late_rule`, `late_part_percent`, and the live charge's amount |
| late drop | the rule later used | `bookings.late_rule`, copied at the drop |
| refill | who is freed, by whom | `late_drop_at`, then `created_at` of the new bookings |
| no show | what they owe | the live charge |
| clear a no show | amount put back | `bookings.let_off_sen`, only when that mark set it (`no_show_marked.after.let_off_sen`), and never above `stopped_price_sen` |
| undo a let off | amount put back | `bookings.let_off_sen`, never above `stopped_price_sen`. Putting a charge back clears `let_off_sen` and, on a stopped game, moves it to `owed_before_stop_sen` |
| stop | suggested price | `games.price_sen` × minutes since `starts_at` ÷ `duration_minutes` |
| stop | each new charge | the lower of the stop price and `coalesce(owed_before_stop_sen, live charge amount)`. Bookings with `let_off_sen` are skipped |
| cancel, stop messages | what came back | the number `set_booking_charges` returns for the receiver as sender, worded as "back on your balance", since it may pay an older debt at once. Someone else's payment is not mentioned |
| refund | highest amount | `unused_sen` of the payer's family's live `in` payments, method not `grant` |
| cash refund | cash held | `app.cash_held(club, person)` |
| hand over | the friend's price | the first booking's live charge amount, or 0 |
| hand over | the friend's `free_until` | the first booking's `free_until` |
| cut spots | who moves | active bookings by `created_at`, `id`, last first |
| record | 6 months | `starts_at` after now minus 6 months, in `clubs.time_zone` |
| record | games played | active bookings with no no show mark, in games not cancelled whose end has passed |
| record | late payment | the latest `received_at` among the live allocations covering the charge, against the game's local date plus the current `pay_due_days` |
| reminder | send time | `game_reminder_hours`, `games.cancel_hours`, quiet hours of the club |
| every date shown | time zone | `clubs.time_zone` |

### Key invariants

- A booking has at most one live charge, and only `app.set_booking_charges`, `app.reverse_charge` and `app.place_booking` change it.
- `free_until` never passes `starts_at`, and no edit makes it earlier except a kickoff that moved earlier.
- One new booking frees at most one late dropper (unique index), and never the same person.
- Changing a charge never moves paid money to another person while the booking still owes.
- A cancelled game has no live booking charge.
- A stopped game never raises what anyone owes.
- A refund never pays out a grant, and never exceeds unused money.
- Someone let off is never charged again by a price, a stop or another undo.
- Lock order: series, game, booking (id order), hand over and waitlist rows, proof, money, then notices and jobs. Cancel, stop, reprice, let off, no show and the sweep lock every booking they touch before the first money step.

### Security model

- Players act only on their own booking and offers. The person is always the session's, never an input.
- Every power check runs in Postgres (`app.require_owner`, `app.require_power`, both powers where two are named). Nobody marks, lets off or refunds themself.
- No shows and late drops are personal data about conduct. Only the person, the owner and helpers with `bookings` read them. They never appear on the pitch, in the player list for others, or in a link.
- A friend's money trouble is never shown to the player who offered the spot (AC-26).
- Every money change has an activity row. This falls under Malaysia's PDPA (its personal data law), and feature 24 adds the record to the privacy notice.

### Configuration required

- No new environment variables.
- By hand per environment: the thirteen new templates (seven new kinds, six new versions) in Twilio Content, approved by Meta, then added to `notice_templates`, `docs/setup/whatsapp-templates.md` and `src/lib/notify/templates.ts`. Fake ids go in `supabase/seed.sql`. Until a new version is approved, the message keeps using its old template.

### Critical test scenarios

- Free leave at the last second, late one second after, and a dialog open across the moment gives `cutoff_passed`, verifies **AC-3**, **AC-4**
- Late booking: 30 free minutes, leave, book again, no second 30 minutes, verifies **AC-2**, **AC-7**
- Refill: two drops, one new booking: only the first is freed, and only after the new player's free time. A friend who books and leaves within 30 minutes frees nobody. A hold that expires frees nobody. An undo and a hand over free nobody, verifies **AC-6**
- Dodges, each ending with someone owing: a receipt sent and withdrawn before leaving; an admin late mark followed by a rebooking; a rebooking whose hold runs out; a late hand over to a friend who leaves or never pays; a booked player who leaves free and rebooks after someone else's late drop, verifies **AC-3**, **AC-6**, **AC-7**, **AC-26**
- Rules: `full`, `part` with an odd price, and a rule changed after the drop, verifies **AC-5**
- Carry over: Ali paid for Abu; a price cut, a stop and a late part each leave Abu paid by Ali, with the difference as Ali's credit, verifies **AC-5**, **AC-16**, **AC-18**
- Paying for an ended booking by receipt and by cash, and its overdue block, verifies **AC-9**
- One stop messages every player whose charge changed, and a parent who paid for two children sees each amount once, verifies **AC-15**, **AC-16**
- Cancel with paid, unpaid, waiting receipt, running hold, late dropper and a paid friend: no live charge is left and a later approval becomes credit, verifies **AC-15**
- Stop at RM 1 by mistake, save RM 10, then undo: every charge returns to its first amount with Ali's payment back on Abu's charge, and let off people stay let off. Undoing a late drop on a stopped game gives the stop price, verifies **AC-17**, **AC-28**
- Cut spots while someone books: `booked_changed`; then the right people top the queue in booking order, verifies **AC-20**
- Move kickoff earlier and later, and shorten and lengthen the cutoff, with bookings, verifies **AC-19**
- Refund above real money with a grant present, above cash held as helper and as owner, and the same request twice, verifies **AC-22**, **AC-23**
- Hand over: accept past the cutoff, accept while blocked, two accepts at once, and accept while the first player leaves at the same moment, verifies **AC-26**, **AC-27**
- Auth: a `bookings` helper can not let off or stop; a `games` helper can not reprice; nobody marks themself; a player reads no one else's record, verifies **AC-10**, **AC-11**, **AC-12**, **AC-14**, **AC-16**, **AC-18**
- Going live: an old booking is still free to leave until kickoff, and an old cancelled game's charges are gone, verifies **AC-31**

## Build plan

Tracer Bullet: one thin thread first (a late drop that owes money, seen and paid), then one strand at a time. Each numbered step ends with a working app and has its own migration where it touches the schema.

1. **Thread.** Migration: the `clubs`, `games`, `game_series` and leave columns, going live fills, `free_until_for`, `has_free_hold`, `set_booking_charges`, `drop_booking`, `leave_game` with rule `full`. The free until line, the "I can't come" dialog, and paying for an ended booking by receipt and cash. Satisfies **AC-2**, **AC-3**, **AC-4**, **AC-9**, **AC-31**
2. **Late rules.** `part` and `free_if_refilled`, `settle_late_drops`, `late_drop_sweep`, coming back, the admin's late switch, the "Dropped late" group, the cutoff on the game form and series, the settings group. Satisfies **AC-1**, **AC-5**, **AC-6**, **AC-7**, **AC-8**, **AC-32**
3. **Cancelled games and refunds.** Money settled in `cancel_game`, `record_refund`, the grant rule in `record_payment`, the Refund button, credit wording. Satisfies **AC-15**, **AC-22**, **AC-23**, **AC-24**
4. **Edits.** Price for everyone booked, `free_until` on changes, cutting spots to the waitlist, both dialogs, the `game_changed` price rule. Satisfies **AC-18**, **AC-19**, **AC-20**, **AC-21**
5. **After kickoff.** No show marks, let off, stopping a game and saving it again, the player record on the owner and player pages. Satisfies **AC-10**, **AC-11**, **AC-12**, **AC-13**, **AC-14**, **AC-16**, **AC-17**
6. **Hand over.** The table, the three wrappers, both panels, the ends of an offer, merges. Satisfies **AC-25**, **AC-26**, **AC-27**
7. **Messages and undo.** All new kinds, changed templates, the reminder time, the owner's in app notice, the undos, the template document. Satisfies **AC-28**, **AC-29**, **AC-30**
8. **Close the surface.** Error names, texts, events, grants and revokes, `pnpm db:advisors` clean, `pnpm db:types`, accessibility at three sizes. Satisfies **AC-33**

## Consequences

**Positive**:
- Rain offs settle in one tap, which closes a gap open since spec 0005.
- A late charge is the booking's own charge, so receipts, cash, overdue rules, blocking and reports need no second path.
- Players always know the exact time, and an edit can't take away time they were promised.

**Negative / tradeoffs**:
- A late dropper hears they are free up to 30 minutes after someone books. That is the price of closing the friend trick.
- On a pay first game a player who books and never sends a receipt can still let the timer run out at no cost, as in spec 0008.
- A player whose receipt was rejected late owes if they then leave or run out of time. The owner can let them off.
- A late dropper who rebooks a pay first game sees two debts until the new one is paid or its receipt is sent.
- Someone who paid for a friend is not messaged when that money comes back as credit. Their money page shows it.
- A late dropper still owes if the game later moves to another day. The owner can let them off.
- Changing `pay_due_days` changes how old payments count as late, since nothing is stored.
- Thirteen new templates per environment wait for Meta's approval, and the late rule should not go live before `booking_received_until` shows the free until time.
- `update_game` grows again. It is now the most involved function in the app.
- Money changes here need an audit trail with no exceptions, so every path writes an activity row.

**Neutral**:
- This changes earlier specs: 0002 AC-9 (grants are never refunded), 0005 AC-6 and AC-8 (spots may go below the booked count, and a cancel settles money), 0006 AC-6 and AC-15 (late leaving, no removal after kickoff), 0008 AC-5, AC-17 and AC-26 (ended bookings can be paid), 0008 AC-34 (an expiry can keep its charge), 0009 AC-3 and AC-5 (price news, reminder time).
- After kickoff, a walk up added by mistake is taken off with Undo, not Remove.

## Follow-up

- [ ] Finish feature 10 first (its tests are still being written). This feature changes the same functions.
- [ ] Submit the new templates to Meta early.
- [ ] Owner check: 24 hours, "free if refilled", 50 percent, and the 30 minutes.
- [ ] Feature 12: what a late rule, no show and hand over mean for a guest.
- [ ] Feature 13: "adjust balance" covers what falls outside the 7 days. Closing a game must respect `stopped_at`.
- [ ] Feature 16: whether other players may see any part of the record. Today nobody can.
- [ ] Feature 27: attendance ticks replace marking by hand and write the same no show columns.
- [ ] Feature 28: a player questions a no show or a late charge.
- [ ] Feature 30: refunds count as money out.
- [ ] `/sync`: add `src/features/cancellations/` and the `app.set_booking_charges` rule to AGENTS.md.
