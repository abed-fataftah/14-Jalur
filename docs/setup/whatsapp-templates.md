# WhatsApp templates (specs 0009 and 0010)

Each notice goes out as an approved WhatsApp template from Twilio Content. Create each template below in the Twilio Content Template Builder with exactly this body, submit it to Meta as `utility`, then store its `HX` id in `notice_templates` (see `environments.md`, section 7a).

The numbered variables are filled by `templateVariables()` in `src/lib/notify/templates.ts`, with text from `messages/en.json` (`notify`), money from `formatMoney()` and times in the club's time zone. `TEMPLATE_VARIABLE_COUNTS` in that file must match the number of variables here. A change to a body means a new template version and a new approval.

Language: `en` for every template in this slice.

## booking_received

Sent when a player books, or an admin adds them, and nothing is owed (a free game, or covered by credit).

> Booking received for {{1}}. {{2}} at {{3}}, {{4}}. Price {{5}}. Game details: {{6}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for (a routed notice) | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | the spot | spot 2 (Defender) |
| 5 | price charged | RM 15.00 |
| 6 | link to the game page | https://…/g/<game> |

## booking_received_pay

Sent instead of `booking_received` when money is still owed on the booking.

> Booking received for {{1}}. {{2}} at {{3}}, {{4}}. {{5}} to pay. {{6}} Pay here: {{7}}

| Variable | Value | Example |
|---|---|---|
| 1 to 5 | as in `booking_received` | |
| 6 | when to pay: `Pay by {time} or the spot is freed.` on a pay first game, else `Pay before or after the game, whichever suits you.` | Pay by 9:30 PM or the spot is freed. |
| 7 | link to the pay screen for the booking | https://…/pay?booking=<booking> |

## booking_moved

Sent when an admin moves a booking to another spot, or an undo moves it back. A swap sends one to each player.

> Spot changed for {{1}}. {{2}} at {{3}}: moved from {{4}} to {{5}} by an admin. Game details: {{6}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | the spot before | spot 3 |
| 5 | the spot now | spot 5 (Defender) |
| 6 | link to the game page | https://…/g/<game> |

## booking_removed

Sent when an admin removes a booking, or an undo ends one.

> Booking removed for {{1}}. An admin removed the booking for {{2}} at {{3}}. Game details: {{4}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | link to the game page | https://…/g/<game> |

## game_changed

Sent to every player booked on a game whose kickoff, field or price changed. Edits within 10 minutes go out as one message.

> Game changed for {{1}}. The game on {{2}} now has {{3}}. Game details: {{4}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff before the change, club time | Wed 30 Dec, 9:00 PM |
| 3 | each change, joined by commas: `kickoff {after} (was {before})`, `field {after} (was {before})`, `price {after} (was {before})` | kickoff Wed 30 Dec, 10:00 PM (was Wed 30 Dec, 9:00 PM), price RM 20.00 (was RM 15.00) |
| 4 | link to the game page | https://…/g/<game> |

## game_cancelled

Sent to every player booked on a game that is cancelled.

> Game cancelled for {{1}}. The game on {{2}} at {{3}} will not go ahead. Game details: {{4}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | link to the game page | https://…/g/<game> |

## game_reminder

Sent `game_reminder_hours` (24 by default) before kickoff to each booked player, unless they switched game reminders off.

> Game reminder for {{1}}. {{2}} at {{3}}, {{4}}. Game details: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | the spot | spot 2 (Defender) |
| 5 | link to the game page | https://…/g/<game> |

## next_game_open

Sent when a weekly game opens, to members who played that series in the last 56 days, unless they switched it off. Meta may class this one as `marketing` (spec 0009, Follow-up).

> Next week's game is open for {{1}}. {{2}} at {{3}}. Price {{4}}. Book here: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 6 Jan, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | price | RM 15.00 |
| 5 | link to the game page | https://…/g/<game> |

## receipt_approved

Sent when a receipt is approved: to the person who sent it, and to each other person it paid for.

> Payment approved for {{1}}: {{2}} received from {{3}}, covering {{4}}. Details: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the amount received (for a person paid for: their part) | RM 15.00 |
| 3 | `you`, or the name of the person who paid | Ali |
| 4 | what it covered, joined by commas: `the game on {day} ({amount})`, `money owed ({amount})`, `{amount} kept as credit` | the game on Wed 30 Dec (RM 15.00) |
| 5 | link to the money page | https://…/me/money |

## receipt_rejected

Sent to the person who sent a receipt that was rejected.

> Receipt not accepted for {{1}}. The receipt for {{2}} was rejected: {{3}}. Please send a new one here: {{4}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the amount the receipt claimed | RM 15.00 |
| 3 | the reason, from `payments.reason` | Can't read the picture |
| 4 | link to the pay screen, for the receipt's first booking when it has one | https://…/pay?booking=<booking> |

## hold_expired

Sent at once (never held by quiet hours) when the pay first timer frees a spot.

> Spot freed for {{1}}. The time to pay for {{2}} at {{3}} ran out, so the spot was freed. Game details: {{4}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | link to the game page | https://…/g/<game> |

## payment_overdue

Sent on the first overdue day, then every `chase_every_days` days (2 by default) until nothing social is overdue. Never while a receipt is waiting.

> Payment overdue for {{1}}: {{2}} for {{3}}. {{4}} Pay here: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the total overdue | RM 30.00 |
| 3 | each game, joined by commas: `{day} ({amount})` | Wed 23 Dec (RM 15.00), Wed 30 Dec (RM 15.00) |
| 4 | `Booking is blocked until it is paid.` once blocked, else `Please pay soon so you can keep booking.` | Please pay soon so you can keep booking. |
| 5 | link to the money page | https://…/me/money |

## block_warning

Sent on the last day before the booking block, whether or not it is a regular chase day. Never to a player with a booking exception.

> Last day to pay for {{1}}: {{2}} for {{3}}. From {{4}}, booking is blocked until it is paid. Pay here: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the total overdue | RM 15.00 |
| 3 | each game, as in `payment_overdue` | Wed 30 Dec (RM 15.00) |
| 4 | the day the block starts | Mon 11 Jan |
| 5 | link to the money page | https://…/me/money |

## unpaid_reminder

Sent when the owner, or a helper with payments, taps Remind unpaid on a game.

> Payment reminder for {{1}}: {{2}} is still owed for the game on {{3}} at {{4}}. Pay here: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | what is still owed for the game | RM 15.00 |
| 3 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 4 | field name | Seed Field |
| 5 | link to the pay screen for the payer's booking | https://…/pay?booking=<booking> |

## waitlist_offer

Sent when a spot is held for a waiting player (spec 0010). Held by quiet hours until the moment the offer's clock starts. Content type `twilio/quick-reply` with two buttons.

> A spot is free for {{1}}: {{2}} at {{3}}, {{4}}, {{5}}. It is held until {{6}}. {{7}} Tap a button to answer.

Buttons: `Yes, book me` with the id `waitlist:yes:{{8}}`, and `No, pass` with the id `waitlist:no:{{8}}`

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | the held spot | spot 2 (Defender) |
| 5 | price | RM 15.00 |
| 6 | when the offer ends, club time | Tue 29 Dec, 8:40 PM |
| 7 | the leaving rule, one full sentence (spec 0011): `You can leave free until {cutoff}.` when the cutoff is more than 30 minutes after the offer ends, else `You can leave free for 30 minutes after you take it.` | You can leave free until Tue 29 Dec, 9:00 PM. |
| 8 | the waiting place's id, only in the button ids | 6b0c2f0e-… |

## waitlist_rush

Sent to everyone waiting at once when a spot opens close to kickoff, quiet hours or not (spec 0010). Content type `twilio/quick-reply` with two buttons.

> A spot is free for {{1}}: {{2}} at {{3}}, {{4}}. Everyone waiting got this message, and the first to book gets it. Tap a button to answer.

Buttons: `Yes, book me` with the id `waitlist:yes:{{5}}`, and `No, pass` with the id `waitlist:no:{{5}}`

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | price of the spot they would get | RM 15.00 |
| 5 | the waiting place's id, only in the button ids | 6b0c2f0e-… |

## waitlist_withdrawn

Sent when an offer that already went out is taken back, because an admin or an undo used the spot.

> Waitlist update for {{1}}: the spot offered on {{2}} at {{3}} is not free any more. The place on the waitlist stays. See the game at {{4}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | link to the game page | https://…/g/<game> |

## waitlist_removed

Sent when an admin takes someone off the waitlist.

> Waitlist update for {{1}}: an admin removed the place on the waitlist on {{2}} at {{3}}. See the game at {{4}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 to 4 | as in `waitlist_withdrawn` | |

## waitlist_not_filled

Sent at kickoff to everyone still waiting.

> Waitlist update for {{1}}: no spot opened on {{2}} at {{3}}. See the game at {{4}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 to 4 | as in `waitlist_withdrawn` | |

## handover_offered

Sent to the friend a player offers their spot to (spec 0011). Urgent when kickoff is within 12 hours.

> Spot offer for {{1}}: {{2}} offers their spot on {{3}} at {{4}}, for {{5}}. {{6}} Answer in the app at {{7}} before kickoff.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the name of the player offering | Ali |
| 3 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 4 | field name | Seed Field |
| 5 | price, what the first player was charged | RM 15.00 |
| 6 | the leaving rule, one full sentence: `Leave free until {time}.`, `It is too late to leave free.`, or for a free spot `Leaving costs nothing.` | Leave free until Tue 29 Dec, 9:00 PM. |
| 7 | link to the game page | https://…/g/<game> |

## handover_answered

Sent to the player who offered their spot, when the friend says yes or no (spec 0011). Urgent when kickoff is within 12 hours.

> Spot offer update for {{1}}: {{2}} {{3}} the spot on {{4}}. See the game at {{5}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the friend's name | Ali |
| 3 | the answer: `took`, or `said no to` | took |
| 4 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 5 | link to the game page | https://…/g/<game> |

## late_drop_refilled

Sent to a late dropper when someone new takes a spot and they owe nothing any more (spec 0011, AC-6).

> Good news for {{1}}: someone took a spot in the game on {{2}} at {{3}}, so the {{4}} for dropping out late is not owed any more. See the money page at {{5}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | what is no longer owed | RM 15.00 |
| 5 | link to the money page | https://…/me/money |

## no_show_marked

Sent when an admin marks a player as a no show (spec 0011, AC-10). Not sent if the mark is taken off first.

> No show for {{1}}: the game on {{2}} at {{3}} was marked as missed. {{4}} See the game at {{5}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | what is owed, one full sentence: `{amount} is still owed for it.` or `Nothing is owed for it.` | RM 15.00 is still owed for it. |
| 5 | link to the game page | https://…/g/<game> |

## game_stopped

Sent to each person whose charge a stopped game changed (spec 0011, AC-16). Not sent if the stop price changed again first.

> Game stopped early for {{1}}: the game on {{2}} at {{3}} now costs {{4}}. {{5}} See the money page at {{6}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name | Seed Field |
| 4 | the new amount for this person | RM 7.50 |
| 5 | what came back, one full sentence: `{amount} is back on your balance.` or `Nothing else changes.` | RM 7.50 is back on your balance. |
| 6 | link to the money page | https://…/me/money |

## refund_sent

Sent when an admin records money sent back (spec 0011, AC-22). Not sent if the refund is undone first.

> Refund for {{1}}: the club sent back {{2}} by {{3}}. See the money page at {{4}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | the amount | RM 20.00 |
| 3 | how: `bank transfer` or `cash` | bank transfer |
| 4 | link to the money page | https://…/me/money |

## moved_to_waitlist

Sent when fewer spots move a booking to the top of the waitlist (spec 0011, AC-20). Urgent when kickoff is within 12 hours.

> Game update for {{1}}: the game on {{2}} at {{3}} now has fewer spots, so the booking moved to place {{4}} on the waitlist. Nothing is owed for it. See the game at {{5}} any time.

| Variable | Value | Example |
|---|---|---|
| 1 | `you`, or the name of the person it is for | you |
| 2 | kickoff after the change, club time | Wed 30 Dec, 9:00 PM |
| 3 | field name after the change | Seed Field |
| 4 | place on the waitlist | 1 |
| 5 | link to the game page | https://…/g/<game> |

## booking_received_until

`booking_received` while the free leaving time is still ahead and the booking has a price (spec 0011). This and the five versions below are each sent instead of the plain message only when their line applies, and only once their template is approved; until then the plain message goes.

> Booking received for {{1}}. {{2}} at {{3}}, {{4}}. Price {{5}}. {{6}} Game details: {{7}}

| Variable | Value | Example |
|---|---|---|
| 1 to 5 | as in `booking_received` | |
| 6 | the free leaving time, one full sentence | Leave free until Tue 29 Dec, 9:00 PM. |
| 7 | link to the game page | https://…/g/<game> |

## booking_received_pay_until

`booking_received_pay` with the free leaving time.

> Booking received for {{1}}. {{2}} at {{3}}, {{4}}. {{5}} to pay. {{6}} {{7}} Pay here: {{8}}

| Variable | Value | Example |
|---|---|---|
| 1 to 6 | as in `booking_received_pay` | |
| 7 | the free leaving time, one full sentence | Leave free until Tue 29 Dec, 9:00 PM. |
| 8 | link to the pay screen for this booking | https://…/pay?booking=<booking> |

## game_reminder_free

`game_reminder` while the person can still leave free (AC-29).

> Game reminder for {{1}}. {{2}} at {{3}}, {{4}}. {{5}} Game details: {{6}}

| Variable | Value | Example |
|---|---|---|
| 1 to 4 | as in `game_reminder` | |
| 5 | the free leaving time, one full sentence | Leave free until Tue 29 Dec, 9:00 PM. |
| 6 | link to the game page | https://…/g/<game> |

## game_changed_until

`game_changed` when the change moved the free leaving time (AC-19).

> Game changed for {{1}}. The game on {{2}} now has {{3}}. {{4}} Game details: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 to 3 | as in `game_changed` | |
| 4 | the free leaving time, one full sentence | Leave free until Tue 29 Dec, 9:00 PM. |
| 5 | link to the game page | https://…/g/<game> |

## game_cancelled_credit

`game_cancelled` when the receiver's own payment came back (AC-15).

> Game cancelled for {{1}}. The game on {{2}} at {{3}} will not go ahead. {{4}} is back on your balance. Game details: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 to 3 | as in `game_cancelled` | |
| 4 | what came back | RM 15.00 |
| 5 | link to the game page | https://…/g/<game> |

## booking_removed_owes

`booking_removed` when an admin marked the removal as a late drop (AC-8).

> Booking removed for {{1}}. An admin removed the booking for {{2}} at {{3}} after the free leaving time, so {{4}} is still owed. Game details: {{5}}

| Variable | Value | Example |
|---|---|---|
| 1 to 3 | as in `booking_removed` | |
| 4 | what is owed | RM 15.00 |
| 5 | link to the game page | https://…/g/<game> |
