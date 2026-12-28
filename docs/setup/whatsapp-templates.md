# WhatsApp templates (spec 0009)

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

## The other templates

`receipt_approved`, `receipt_rejected`, `hold_expired`, `payment_overdue`, `block_warning` and `unpaid_reminder` get their bodies here as build steps 4 and 5 of spec 0009 land.
