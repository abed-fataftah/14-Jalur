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

## The other templates

`booking_moved`, `booking_removed`, `game_changed`, `game_cancelled`, `game_reminder`, `next_game_open`, `receipt_approved`, `receipt_rejected`, `hold_expired`, `payment_overdue`, `block_warning` and `unpaid_reminder` get their bodies here as build steps 3 to 5 of spec 0009 land.
