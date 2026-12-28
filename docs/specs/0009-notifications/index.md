# 0009. Notifications

**Date**: 2026-12-27
**Status**: In Progress

## Summary

The app now tells players what the owner used to type by hand: booking received, moved or removed, game reminder, game changed or cancelled, next week's game is open, receipt approved or rejected, spot freed by the pay first timer, and payment chasing. Each event writes one notice row in the same database step as the event, shows in an in app list with a bell, and goes out as an approved WhatsApp template through Twilio, from a job, at least once. Time based notices (reminders, chasing) come from a sweep in the minute tick, quiet hours hold anything not urgent until morning, and the owner sees failed sends on one Messages screen with a Retry button. Build it after feature 8 is finished, and start the WhatsApp sender and template approval now, because that takes days.

## Requirements

**User stories**:
- As a player, I want a WhatsApp message with the game details when I book, so I have the details in my chat without asking the owner.
- As a player, I want to hear when an admin moves or removes me, when a game changes or is cancelled, and the day before I play, so I'm never caught out.
- As a player, I want to know when my receipt is approved or rejected and when I'm overdue, before I get blocked, so I can pay in time.
- As a player, I want to turn off game reminders and "next game open" messages, while still seeing everything in the app.
- As a host, I want my guest's news sent to me, since the guest has no phone in the app.
- As the owner, I want payment chasing to run by itself, plus one tap to remind a game's unpaid list, so I stop chasing by hand.
- As the owner, I want to see which messages failed and why, and send them again.

**Acceptance criteria**:
- **AC-1**: When a player books (`api.book_spot`) or an admin adds a person (`api.admin_add_booking`), the booked person gets one `booking_received` notice with the game's date, time, field and price. When something is still owed on the booking (`payable`) it carries a pay link, and on a pay first booking also the time the spot frees (`hold_until`, spec 0008). A free game, or a booking already covered by credit, gets the version with no pay link. A player moving their own booking within the game (`api.move_my_booking`) or leaving it (`api.leave_game`) sends nothing.
- **AC-2**: `api.admin_move_booking` sends `booking_moved` to each person whose spot changed (a swap tells both). `api.admin_remove_booking` sends `booking_removed`. An admin undo (`api.undo_activity`) that ends, restores or moves a booking sends the notice the matching forward action would send (`booking_removed`, `booking_received`, `booking_moved`).
- **AC-3**: `api.update_game` that changes the date, start time, field or price sends `game_changed` to every person with an active booking. Edits made before the gathered notice is sent (10 minutes after the first edit, or later when quiet hours hold it) go out as one notice that shows the values before the first edit and after the last. When they end up equal again, the notice becomes `not_needed` at once. A person whose booking ended before the send gets nothing. Edits to any other column send nothing.
- **AC-4**: `api.cancel_game` sends `game_cancelled` to every person with an active booking at that moment. Every other notice for that game that is still `waiting` (except `hold_expired`) becomes `replaced` and is never sent.
- **AC-5**: `clubs.game_reminder_hours` before kickoff (24 by default), each person with an active booking in an open game gets one `game_reminder`. A booking made inside that window gets none. If kickoff moves, the new time gets its own reminder.
- **AC-6**: When a weekly game opens (`app.open_series_games`), each `account` or `managed` member with `club_members.status = 'active'` (blocked members are left out on purpose, since they cannot book) who had a booking that was `active`, or `cancelled` or `removed` at or after kickoff (`ended_at >= starts_at`), in a game of the same series that started in the last 56 days gets `next_game_open` with the date, time, field, price and the game link.
- **AC-7**: When a receipt is approved (`api.approve_proof`), the sender gets `receipt_approved` with the amount received and what it covered. Each other person whose booking or balance it covered gets `receipt_approved` naming who paid.
- **AC-8**: When a receipt is rejected (`api.reject_proof`), the sender gets `receipt_rejected` with the reason from the fixed list and a link to send a new one.
- **AC-9**: When the pay first timer frees a spot (the `expire_hold` job, spec 0008 child 3), the person gets `hold_expired`.
- **AC-10**: A payer with overdue social booking charges (spec 0008 AC-37: overdue once today is after the game's local date `g` plus `pay_due_days`) gets one `payment_overdue` notice on the first overdue day (`g + pay_due_days + 1`, `g` being their oldest overdue game) and then every `clubs.chase_every_days` days (2 by default) until nothing is overdue. It lists the total owed and each game's date and amount. Once `app.is_pay_blocked` is true it carries on and says the player is blocked. No chase goes out while a `sent` receipt reaches the overdue charges (the money is waiting for approval). Team fees never cause it. At most one of `payment_overdue` and `unpaid_reminder` goes to a person per local day of sending.
- **AC-11**: On the last day before the block (`g + pay_block_days`, since spec 0008 AC-38 blocks only after that day), the payer gets a `block_warning` with the date the block starts, sent whether or not it is a regular chase day. It has its own key, so an earlier chase that day never hides it, and it replaces any `payment_overdue` or `unpaid_reminder` still waiting for that person that day. A person with an admin exception (`club_members.block_exempt`, spec 0008) is never blocked, so they get `payment_overdue` on the regular chase days and no warning. No warning goes out while a `sent` receipt reaches the overdue charges.
- **AC-12**: The owner, or a helper with the `payments` power, can tap "Remind unpaid" on a game. Every person who still owes a social charge for that game gets `unpaid_reminder`, except anyone who already got a chase notice that local day. The button works once per game per local day. After that it shows how many were reminded and at what time ("held until 08:00" when quiet hours hold them), until the next day. The tap is recorded as `unpaid_reminded`. With nobody to remind it returns `nothing_to_remind` and writes nothing.
- **AC-13**: Just before sending, `payment_overdue`, `block_warning`, `unpaid_reminder` and `game_reminder` are checked again. If the reason has gone (the money is paid, a `sent` receipt now reaches it, the booking ended, the game was cancelled or has kicked off), the notice becomes `not_needed`, is not sent, and leaves the in app list. `game_changed` is checked for "booking still active and game not cancelled". Every other kind always sends.
- **AC-14**: A notice that is not urgent and is created during quiet hours (`clubs.quiet_start` to `clubs.quiet_end`, 22:00 to 08:00 club time by default, the window can cross midnight) waits to be sent until the next `quiet_end` (worked out by `app.next_send_time`). The window starts at `quiet_start` and ends just before `quiet_end`, so 08:00 exactly is not quiet. A change to the quiet hours leaves notices already held as they are. Urgent means `hold_expired`, plus `game_changed`, `game_cancelled`, `booking_moved` and `booking_removed` when kickoff is within 12 hours. These send at once. Sweeps create chase notices only outside quiet hours. The in app notice shows at once either way.
- **AC-15**: A notice for a person with no phone of their own goes to their `responsible_person_id`, with text naming them ("for Abu"), and shows in that person's in app list. There is no second hop: if the responsible person has no phone either, or there is none, it is stored as `no_recipient`. A walk up has no responsible person unless the admin set one, so a name only walk up gets `no_recipient`. A routed notice follows the receiver's switches. Members blocked for not paying still get notices, and only people who are removed or merged away get none. That status is not a failure and is not shown on the Messages screen.
- **AC-16**: The player shell shows a bell with the count of unread notices. It updates within a few seconds of a new notice, without a refresh. `/notices` lists your notices newest first, 30 per page, each one a sentence that links to its game or pay screen. Opening the page marks as read exactly the notices it loaded (by id), so a notice that arrives during the visit stays unread. Notices that are `not_needed` or `replaced` never show.
- **AC-17**: On `/notices` a player can switch off "Game reminders" (`game_reminder`) and "Next week's game is open" (`next_game_open`). Both are on by default. When switched off, that kind is stored as `opted_out`: it shows in the app and is not sent by WhatsApp. No other kind can be switched off.
- **AC-18**: Each send uses the approved template stored in `notice_templates` for its template name (the kind, or `booking_received_pay`) and the recipient's language, falling back to `en`. Every mode, `log` included, needs the template row, so tests catch a missing one. `NOTIFY_MODE=log` sends nothing and marks the notice `sent` with a fake id. `allowlist` really sends only to numbers in `NOTIFY_ALLOWLIST` and marks the others `sent` without sending. `live` sends to everyone. A kind with no template row fails at once with `template_missing`.
- **AC-19**: A temporary send error (Twilio down, rate limited, timeout) is tried again after 1, 5, 15 and 60 minutes, five tries in all, then the notice is `failed`. A permanent error (invalid number, not on WhatsApp, template not approved) fails at once. A notice still `waiting` an hour after its `send_after` with no open `send_notice` job (the job died) is marked `failed` with `unknown` by the sweep, so it shows on the Messages screen.
- **AC-20**: `POST /api/twilio/status?notice=<notice id>` checks Twilio's signature (over the full URL, query included) and finds the notice by that id, filling `whatsapp_sid` if it is still empty, so a report that arrives before the send result is saved is not lost. Twilio `queued`, `accepted`, `sending` and `sent` change nothing. `delivered` and `read` map straight across. `failed` and `undelivered` become `failed`, with the reason from `toNoticeFailure(ErrorCode)`. The order is `waiting` < `sent` < `delivered` < `read`. A status never moves backward, and `failed` is allowed from `waiting`, `sent` and `delivered`, never from `read`. A bad signature gets 403 and changes nothing. An unknown notice id is ignored with 200.
- **AC-21**: `/admin/messages` lists failed notices by default, with a switch to show all of them. Each row shows the recipient's display name and the last 4 digits of their phone, what the notice was about, when it was sent, its status and the failure reason in plain words. The owner and helpers with the `players` power can open it. The rows, and the count of failed notices in the owner shell nav, are filtered by the same power check for each receiver (`app.has_power(actor, club, 'players', receiver)`). Retry (owner, or `players` power over that receiver) locks the row, flips it from `failed` to `waiting` and enqueues one job, so a double tap sends once (the second gets `notice_not_failed`). It is recorded as `notice_retried`. Anyone else gets `not_allowed`.
- **AC-22**: A WhatsApp message sent to the club's number gets at most one automatic reply per number in 24 hours. The reply says the number only sends updates. A number that belongs to a club member also gets the owner's display name and phone number, while an unknown number gets a general "please contact your club" with no personal details. The club is the member's club, otherwise the only club (`DEFAULT_CLUB_ID`). The 24 hour check is one atomic upsert. No incoming message is stored. A bad signature gets 403.
- **AC-23**: Only the owner can change `game_reminder_hours` (1 to 72), `chase_every_days` (1 to 7), `quiet_start` and `quiet_end` (they must differ), on the owner settings screen that holds the pay limits. Each change is recorded as `notice_settings_changed`, and a helper gets `not_allowed`.
- **AC-24**: The same event never makes two notices. Each notice has a unique key, so a second insert, or a second sweep running at the same moment, adds nothing. The only way to get a message twice is spec 0001's case: the send worked but its result was not saved.
- **AC-25**: Notices and auto reply rows older than 90 days are removed by a daily job. A merge moves the loser's notices (as receiver and as the person a notice is about) to the kept person and stores the moved notice ids in the merge record, the way spec 0004 does for other tables. Undoing the merge moves back exactly those rows, and notices made for the kept person after the merge stay. Dedupe keys are not rewritten. A purged notice frees its key, which is safe because every kind's key is tied to a game, booking, receipt or date that does not come back after 90 days.
- **AC-26**: A player reads only notices they receive. Notice values never hold a phone number. The `person:<id>` live channel can be received only by that person. The Messages screen shows only the last 4 digits of a phone.
- **AC-27**: The bell, `/notices`, the switches, Remind unpaid, `/admin/messages` and the settings fields work by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes. All their text comes from `messages/en.json`.

## Decision

**Chosen option**: Option 1: a `notices` table written by the event's own database function, sent by a `send_notice` job, with time based notices from a sweep in the minute tick.

Every event inserts its notices (one per recipient) inside its own transaction through `app.notify`. A unique key stops repeats. Each notice that should go to WhatsApp gets a `send_notice` job due at its `send_after` time. The jobs route renders an approved Twilio Content template and sends it with the `twilio` package. Signed webhooks record delivery and answer replies.

**Implementation skills**: `twilio-whatsapp-send-message` (`twilio/ai`, `.claude/skills/twilio-whatsapp-send-message/`) · `twilio-whatsapp-manage-senders` (`twilio/ai`, `.claude/skills/twilio-whatsapp-manage-senders/`) · `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

**`notices`** (new; one row per recipient per event; not money, so rows can be removed)

| Column | Type | Rule |
|---|---|---|
| `id` | uuid PK | |
| `club_id` | uuid FK `clubs`, not null | |
| `person_id` | uuid FK `people`, not null | the receiver, after routing (AC-15) |
| `about_person_id` | uuid FK `people`, null | set only when the notice is about someone else (guest, walk up, managed player, a covered person) |
| `kind` | text, not null | check in the 13 kinds of *Notice kinds* |
| `game_id` | uuid FK `games`, null | |
| `booking_id` | uuid FK `bookings`, null | |
| `proof_id` | uuid FK `payment_proofs`, null | |
| `activity_id` | uuid FK `activity`, null | the event that caused it, when there is one (undo, game edit, remind unpaid) |
| `values` | jsonb, not null, default `{}` | snapshot of what the message says (see *Notice kinds*); never a phone number |
| `dedupe_key` | text, not null | unique with `club_id` (AC-24) |
| `urgent` | boolean, not null, default false | skips quiet hours (AC-14) |
| `send_after` | timestamptz, not null, default `now()` | quiet hours and the 10 minute `game_changed` gathering; "held" is shown when it is in the future |
| `whatsapp_status` | text, not null | `waiting`, `sent`, `delivered`, `read`, `failed`, `opted_out`, `no_recipient`, `not_needed`, `replaced` |
| `whatsapp_sid` | text, null | Twilio message id, unique where not null |
| `failure_reason` | text, null | a reason code (*Failure reasons*), set only when `failed` |
| `status_at` | timestamptz, not null, default `now()` | last status change |
| `read_at` | timestamptz, null | read in the app |
| `created_at` | timestamptz, not null, default `now()` | |

Indexes: new `games (status, starts_at)` for the reminder sweep; unique `(club_id, dedupe_key)`; `(person_id, created_at desc, id desc)` for the list and unread count; partial `(club_id, created_at desc) where whatsapp_status = 'failed'`; `(game_id, kind)`; unique `(whatsapp_sid) where whatsapp_sid is not null`. RLS on, all revoked from `anon` and `authenticated`.

**`notice_templates`** (new; filled by hand per environment, fake ids in `supabase/seed.sql`)
- `kind` text, `locale` text, `content_sid` text not null (Twilio Content id, `HX` followed by 32 hex characters), `updated_at`. PK `(kind, locale)`. Not per club: one Twilio account per environment. RLS on, all revoked.

**`whatsapp_auto_replies`** (new)
- `phone` text PK (E.164), `last_replied_at` timestamptz not null. RLS on, all revoked. Rows older than 90 days are removed.

**`clubs`** (new columns)
- `game_reminder_hours integer` not null default 24, check 1 to 72
- `chase_every_days integer` not null default 2, check 1 to 7
- `quiet_start time` not null default `'22:00'`, `quiet_end time` not null default `'08:00'`, check `quiet_start <> quiet_end`

**`club_members`** (new columns)
- `remind_games boolean` not null default true
- `notify_next_game boolean` not null default true

**`jobs`**: new kinds `send_notice` (runner `app`, `record_id` = notice id) and `purge_notices` (runner `database`, daily). No new columns.

**Relationships**: `people` 1:N `notices` twice (`person_id`, `about_person_id`); `games`, `bookings`, `payment_proofs`, `activity` 1:N `notices`; `clubs` 1:N `notices`. `notices.person_id` and `notices.about_person_id` join the repoint list in `app.merge_people` and `app.undo_merge` (spec 0004 rule); the moved notice ids are stored in the merge record so the undo moves back exactly those. `activity` rows never point at notices.

**Worked out, never stored**: unread count, "held until 08:00" (from `send_after`), the sentence (from `kind` and `values`, in the reader's messages), template variables (from `kind` and `values` at send time).

### Notice kinds

| Kind | Made by | Sent to | Urgent | Switch | Checked again at send | `values` |
|---|---|---|---|---|---|---|
| `booking_received` | `app.place_booking` callers: `book_spot`, `admin_add_booking`, booking restoring undo | the booked person | no | none | no | `starts_at`, `field_name`, `price_sen` (the amount `place_booking` charged: the spot price when set, else the game price), `slot_label`, `booked_by_admin`, `payable` (the booking's pay state after credit is not paid), `hold_until` (spec 0008, null unless pay first). Template `booking_received_pay` when `payable`, else `booking_received` |
| `booking_moved` | `admin_move_booking`, booking moving undo | each person whose spot changed | kickoff within 12 h | none | no | `starts_at`, `field_name`, `from_slot_label`, `to_slot_label` |
| `booking_removed` | `admin_remove_booking`, booking ending undo | the person removed | kickoff within 12 h | none | no | `starts_at`, `field_name` |
| `game_changed` | `update_game` | each active booking's person | kickoff within 12 h (the new or old kickoff, whichever is sooner), worked out again on every gathered edit | none | booking still active, game not cancelled | `before` and `after` of `starts_at`, `field_name`, `price_sen` (only the changed ones) |
| `game_cancelled` | `cancel_game` | each active booking's person | kickoff within 12 h | none | no | `starts_at`, `field_name` |
| `game_reminder` | sweep | each active booking's person | no | `remind_games` | booking still active, game open, not kicked off | `starts_at`, `field_name`, `slot_label` |
| `next_game_open` | `open_series_games` | AC-6 audience | no | `notify_next_game` | no | `starts_at`, `field_name`, `price_sen` |
| `receipt_approved` | `approve_proof` | the sender, and each other covered person | no | none | no | `amount_received_sen`, `covered` (list of game dates or "balance"), `paid_by_name` (for covered people) |
| `receipt_rejected` | `reject_proof` | the sender | no | none | no | `reason` (spec 0008 reason code), `amount_claimed_sen` |
| `hold_expired` | `expire_hold` job | the person whose hold ended | yes | none | no | `starts_at`, `field_name` |
| `payment_overdue` | sweep | the payer | no | none | still has overdue charges, and no `sent` receipt reaches them | `total_sen`, `games` (list of `starts_at`, `amount_sen`), `blocked` (from `app.is_pay_blocked`) |
| `block_warning` | sweep | the payer | no | none | still has overdue charges, not `block_exempt`, no `sent` receipt reaches them | `total_sen`, `games`, `block_on` (local date the block starts: `g + pay_block_days + 1`) |
| `unpaid_reminder` | `remind_unpaid` | each person owing for the game | no | none | still owes a social charge for that game, no `sent` receipt reaches it, game not cancelled | `starts_at`, `field_name`, `amount_sen` |

`about_person_id` and `values.about_name` (their display name) are set when routing sends the notice to someone else (AC-15), and for a covered person in `receipt_approved`.

**Dedupe keys**: `booking_received:<booking>` · `booking_moved:<activity>:<person>` · `booking_removed:<booking>` · `game_changed:<game>:<person>:<activity of the first edit>` · `game_cancelled:<game>:<person>` · `game_reminder:<game>:<person>:<starts_at as epoch>` · `next_game_open:<game>:<person>` · `receipt_approved:<proof>:<person>` · `receipt_rejected:<proof>` · `hold_expired:<booking>` · `chase:<person>:<local date of send_after>` (shared by `payment_overdue` and `unpaid_reminder`, which gives AC-10's "one chase per day"; the date is the day it will be sent, so a reminder held from 23:00 to 08:00 counts for the morning) · `block_warning:<person>:<local date of send_after>` (its own key, so a chase never hides it).

### State transitions

`notices.whatsapp_status`:
- Created as `waiting`, or as final `opted_out` (switch off), `no_recipient` (AC-15).
- `waiting` → `sent` (Twilio accepted) → `delivered` → `read` (status webhook, forward only).
- `waiting` → `failed` (permanent error, `template_missing`, the fifth try fails, or the sweep finds it stuck); `sent` or `delivered` → `failed` (status webhook). Never from `read`.
- `waiting` → `not_needed` (checked again at send, or `game_changed` values back to before); `waiting` → `replaced` (a cancel of the same game, or a `block_warning` for the same person and day).
- `failed` → `waiting` (Retry, AC-21).

### How notices are made

- **`app.notify(actor, club, kind, person, game, booking, proof, activity, values, dedupe_key, urgent)`** (`security definer`, called by `app` functions only, never by a wrapper directly): resolves the receiver (the person if they have a phone; else their `responsible_person_id` if that person has a phone, with `about_person_id` and `values.about_name` set; else the person with `no_recipient`, no second hop). Skips people who are removed or merged away, never those blocked for not paying. Applies the receiver's switch (`opted_out`). Works out `send_after` with `app.next_send_time(club, now(), urgent)`. Inserts `on conflict (club_id, dedupe_key) do nothing`. For a new `waiting` row it calls `app.enqueue_job('send_notice', 'app', notice_id, send_after)`, and for any new row it calls `realtime.send` on `person:<receiver>`. Returns the id, or null when the key already existed. It is called after the event's own writes and after `app.record_activity` (so the activity id is known for keys and the `activity_id` column), in the same transaction, so a failed write rolls back both and leaves no notice (spec 0001).
- **`app.next_send_time(club, t, urgent)`** (pure on its inputs, `stable`): returns `t` when urgent. Otherwise it converts `t` to club time and decides whether that is quiet: when `quiet_start < quiet_end`, quiet means `quiet_start <= time < quiet_end`, else (the window crosses midnight) `time >= quiet_start or time < quiet_end`. When quiet it returns the next `quiet_end` (that local date's `quiet_end` if still ahead, else the next day's), converted back to timestamptz, otherwise `t`. Tests: 23:00 gives 08:00 the next day, 02:00 gives 08:00 the same day, 08:00 exactly is not quiet, a window that does not cross midnight works.
- **Event hooks**: each function in *Notice kinds* calls `app.notify` once per recipient. Each one is replaced from its latest definition in `supabase/migrations/` (the 0007 rule: return type changes need `drop function`, then `create function`).
- **`game_changed` gathering**: `update_game`, for each active booking, looks for a `waiting` `game_changed` row for that game and person whose `send_after` is still in the future, and locks it `for update`. If there is one, it updates `values.after` (keeping `values.before`) and works out `urgent` and `send_after` again (urgent now means `now()`). If not, it inserts with `send_after = app.next_send_time(club, now() + 10 minutes, urgent)`. A person booked after the first edit gets their own row. As soon as every `after` equals its `before`, `update_game` sets the row to `not_needed`. `api.system_prepare_notice` locks the same row, so an edit and a send at the same moment run one after the other.
- **Cancel**: `cancel_game`, before sending `game_cancelled`, sets every `waiting` notice of that game except `hold_expired` to `replaced`.
- **`app.notice_sweep(p_now timestamptz default now())`**, called by `app.tick()` every minute inside its own `begin … exception` block (logged to `jobs`-style `last_error` through `raise warning`, so a sweep error never stops the other tick work). The `p_now` argument is for tests:
  - Game reminders: active bookings in open games where `starts_at - game_reminder_hours` is at or before `p_now`, `starts_at` is after `p_now`, and the booking was made before `starts_at - game_reminder_hours`, give a `game_reminder` (the dedupe key stops repeats). Uses a new index on `games (status, starts_at)`.
  - Chase: runs only in the first tick of each local hour, and only outside quiet hours. A new `app.overdue_payers(club, p_now)` returns, for each payer with overdue social booking charges (spec 0008 AC-37), their oldest overdue game's local date `g`, the total, the games list, `app.is_pay_blocked`, `block_exempt`, and whether a `sent` receipt reaches the overdue charges. Payers with a `sent` receipt are skipped. With today `t`: if `t = g + pay_block_days` and not `block_exempt`, a `block_warning` (which then sets any `waiting` `payment_overdue` or `unpaid_reminder` for that person with the same send date to `replaced`). Otherwise, with the first chase day `f = g + pay_due_days + 1`, if `t >= f` and `(t - f)` divides evenly by `chase_every_days`, a `payment_overdue` with `blocked = app.is_pay_blocked`.
  - Stuck notices: a `waiting` notice whose `send_after` is more than 1 hour past and which has no `send_notice` job in `due` or `running` becomes `failed` with `unknown`.
  - The daily purge: at or after 04:00 club time, the tick enqueues one `purge_notices` job when none was created on today's local date.
- **`app.remind_unpaid(actor, request_id, game)`**: request safe; `app.require_power(actor, club, 'payments', null)`; locks the game; refuses with `already_reminded_today` when any `unpaid_reminder` for this game was created on today's local date. Works out the list first: each person owing a social charge for that game, with no `sent` receipt reaching it, and no `chase:` or `block_warning:` row for the send date (`app.next_send_time(club, now(), false)`). With an empty list it returns `nothing_to_remind` and saves nothing. Otherwise it records `unpaid_reminded` (area `payments`, `game_id`, the listed `person_ids`, `after: {count}`), then calls `app.notify` for each, and returns `{count, activity_id, send_after}`.
- **`app.purge_notices()`** (the `purge_notices` job): deletes notices and `whatsapp_auto_replies` rows older than 90 days.
- **Job pace**: `app.finish_job` gives `send_notice` its own pace. A failed try sets `due_at` to now plus 1, 5, 15 or 60 minutes (by try count), and after five tries the job is `failed`. Other kinds keep today's pace.

### How notices are sent

The handler registered for `send_notice` in `src/app/api/jobs/run/route.ts`. The route claims 25 jobs per call and runs their sends with at most 5 at a time, so a burst (a cancel, or the 08:00 release of held notices) finishes well inside the 5 minute lease.

1. `api.system_prepare_notice(notice_id)` locks the row `for update` and returns nothing unless it is `waiting`, so a second runner for the same notice sends nothing (a `replaced` or `not_needed` row ends the job as `done`). It checks the kinds in the *Checked again* column again (`not_needed` when the reason has gone). It checks the switch again and the receiver's current phone (`no_recipient` if the phone is gone). It picks the template name (`booking_received_pay` or the kind) and looks it up for the receiver's locale, then `en`. It returns `{kind, template, locale, phone, values, content_sid, club_time_zone, currency}`. A missing template (in every mode, `log` included) marks the row `failed` with `template_missing`.
2. `templateVariables(kind, values, ctx)` (pure, `src/lib/notify/templates.ts`) gives the numbered Twilio variables. Text comes from next-intl's `createTranslator` for the receiver's locale (no cookie, spec 0001), money comes only from `formatMoney()`, times are shown in the club time zone, links are `NEXT_PUBLIC_SITE_URL` plus the route.
3. `sendWhatsApp(notice)` in `src/lib/notify/` follows `NOTIFY_MODE`. In `log` and `allowlist` (for numbers not on the list) it logs and returns a fake id `log_<uuid>`. Otherwise it calls `client.messages.create({ from: TWILIO_WHATSAPP_FROM, to: 'whatsapp:' + phone, contentSid, contentVariables, statusCallback: NEXT_PUBLIC_SITE_URL + '/api/twilio/status?notice=' + notice_id })` and returns `{ ok: true, sid }` or `{ ok: false, reason, permanent }` from `toNoticeFailure(error)`, a pure function with a unit test per Twilio code.
4. `api.system_notice_sent(notice_id, sid)` sets it to `sent`. If the error is permanent, or on the fifth try, `api.system_notice_failed(notice_id, reason)` runs and the job ends as `done`. If it is temporary, the handler throws so the job tries again.

**Failure reasons** (`failure_reason`, each with a plain sentence in `messages/en.json`), mapped from Twilio error codes by `toNoticeFailure` (permanent unless marked temporary). The builder confirms each code against the `twilio-whatsapp-send-message` skill and adds a unit test per code:

| Reason | Twilio codes (starting set) | Permanent |
|---|---|---|
| `invalid_number` | 21211, 21614 | yes |
| `not_on_whatsapp` | 63003, 63024 | yes |
| `blocked_by_user` | 63049 (marketing blocked), 63032 | yes |
| `template_rejected` | 63016 (outside the window with no approved template), 63027 | yes |
| `outside_allowed_countries` | 21408, 21612 | yes |
| `template_missing` | none, set by `system_prepare_notice` | yes |
| `twilio_unavailable` | 20429, 20500, 20503, network error, timeout | no (temporary) |
| `unknown` | anything else, and stuck notices | no on send (retried), yes from the sweep |

**Webhooks** (Node runtime, `force-dynamic`; signature checked with `twilio.validateRequest(TWILIO_AUTH_TOKEN, header, NEXT_PUBLIC_SITE_URL + path, params)`; 403 on a bad one):
- `POST /api/twilio/status?notice=<id>`: the `notice` query value, `MessageSid`, `MessageStatus` and `ErrorCode` go to `api.system_notice_status(notice_id, sid, status, reason)` (the route maps `ErrorCode` with `toNoticeFailure`). The function fills `whatsapp_sid` when empty, applies the mapping and the order of AC-20, and ignores unknown ids. Returns 200.
- `POST /api/twilio/inbound`: `api.system_auto_reply(phone)` runs `insert … on conflict (phone) do update set last_replied_at = now() where whatsapp_auto_replies.last_replied_at < now() - interval '24 hours' returning phone`, and a reply is due only when a row comes back. It returns `known` (the phone belongs to an active member), and for a known member the owner's display name and phone in that member's club (else the club of `DEFAULT_CLUB_ID`) and the member's locale (else `en`). An unknown number gets the general text with no owner details. The route answers with TwiML `<Response><Message>…</Message></Response>`, or an empty `<Response/>` when no reply is due. This is a free reply inside the customer's 24 hour window, so no template is needed.

### API surface

Feature folder `src/features/notices/` (`actions.ts`, `queries.ts`, `schemas.ts`, `components/`). The wrappers granted to `authenticated` are `security invoker`, check `app.session_alive()` first (`not_signed_in`), and build the person actor. The wrappers granted to `service_role` follow `api.system_list_players`.

| Action / route | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `markNoticesRead` | `api.mark_notices_read(notice_ids)` | `notice_ids` uuid[] (the rows the page loaded, at most 30) | count | signed in, own notices | `not_signed_in` |
| `saveNoticeSwitches` | `api.save_notice_switches(remind_games, notify_next_game)` | two booleans (req) | the saved values | signed in member | `not_signed_in`, `not_a_member` |
| `remindUnpaid` | `api.remind_unpaid(request_id, game_id)` | `game_id` (req) | `count`, `activity_id`, `send_after` | owner or `payments` power | `not_allowed`, `game_not_found`, `already_reminded_today`, `nothing_to_remind` |
| `retryNotice` | `api.retry_notice(request_id, notice_id)` | `notice_id` (req) | `activity_id` | owner or `players` power on the receiver | `not_allowed`, `notice_not_found`, `notice_not_failed` |
| `saveNoticeSettings` | `api.save_notice_settings(request_id, game_reminder_hours, chase_every_days, quiet_start, quiet_end)` | 4 values (req) | `activity_id` | owner | `not_allowed`, `invalid_input` |
| read: `listMyNotices(caller, cursor)` | `api.system_list_my_notices(viewer_person_id, club_id, after_created_at, after_id, max_rows default 30)` | cursor | rows + `nextCursor` | the viewer's own | none |
| read: `unreadNoticeCount(caller)` | `api.system_unread_notice_count(viewer_person_id, club_id)` | none | count | own | none |
| read: `listMessages(caller, filter, cursor)` | `api.system_list_messages(viewer_person_id, club_id, failed_only, after_created_at, after_id, max_rows default 30)` | filter, cursor | rows, failed count (both filtered by `app.has_power(actor, club, 'players', receiver)` per row) | owner or `players` power | `not_allowed` |
| read: `unpaidReminderState(caller, gameId)` | `api.system_unpaid_reminder_state(viewer_person_id, game_id)` | `game_id` | `reminded_today` count, `at`, `send_after` (for "held until 08:00"), `can_remind` | owner or `payments` power | `not_allowed` |
| send job | `api.system_prepare_notice`, `api.system_notice_sent`, `api.system_notice_failed` | `notice_id`, `sid`, `reason` | see *How notices are sent* | `service_role` | none |
| `POST /api/twilio/status?notice=<id>` | `api.system_notice_status(notice_id, sid, status, reason)` | query and form fields | 200 | Twilio signature | 403 |
| `POST /api/twilio/inbound` | `api.system_auto_reply(phone)` | form fields | TwiML | Twilio signature | 403 |

`mark_notices_read` and `save_notice_switches` take no `request_id`: they are settings and read marks that are safe to repeat, not recorded changes. The three wrappers that take a `request_id` call `app.record_activity` exactly once and join `RECORDED_WRAPPERS` in `tests/db/activity-record.test.ts`. The new actions `unpaid_reminded` (area `payments`), `notice_retried` (area `players`, `member_id` of the receiver, `after: {notice_id, kind}`) and `notice_settings_changed` (area `owner`, `before` and `after` of the 4 settings) get their shape checks in `app.record_activity`, their Zod schemas and sentences in `src/features/activity/`, and are not undoable (`app.activity_undoable` is false).

**Live bell**: a private Realtime channel `person:<person_id>`. A policy on `realtime.messages` lets `authenticated` receive only when the topic equals `'person:' ||` the caller's own person id (through `auth.uid()` to `people.auth_user_id`). Nobody but the database sends. The bell waits 1.5 seconds after a signal, then refreshes its count (spec 0001 pattern).

**Screens** (built to `design.md` and the existing shell patterns):
- `NoticeBell` in the player shell header: an icon button with the count (`aria-label` that includes the count, hidden at zero). It links to `/notices`.
- `/notices` (player route): `NoticeList` with `NoticeSentence` (one message key per kind, "for {name}" variant, held and failed shown quietly to the receiver as "Not sent by WhatsApp"), "Show more", and a "Notice settings" section with the two `Switch`es (saved on change, a toast on error).
- `/admin/messages`: `MessagesList` with a Failed or All `ToggleGroup`, rows with the reason sentence, a Retry button (`notices` failed only). A "Messages" link in the owner shell nav with the failed count.
- `/admin/games/[gameId]`: a "Remind unpaid" button beside the pay board (spec 0008), disabled with "Reminded {count} today at {time}" when used, or "Reminded {count}, held until {time}" when quiet hours hold them.
- **Retry** (`app.retry_notice`): locks the notice `for update`, requires `failed` (`notice_not_failed` otherwise), sets it to `waiting` with `failure_reason` cleared and `send_after = now()`, records `notice_retried`, then enqueues one `send_notice` job.
- Owner settings screen (spec 0008 pay limits): a "Notices" group with the 4 fields.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| any notice | receiver | `people.phone` of the subject person, else `people.responsible_person_id` when that person has a phone (AC-15), resolved in `app.notify`; phone read again at send |
| any notice | language | receiver's `people.locale` (spec 0001) |
| any notice | Twilio template | `notice_templates.content_sid` by template name (`booking_received_pay` when `values.payable`, else the kind) and `locale`, then `en` |
| any notice | quiet hours, "now" in club time | `clubs.quiet_start`, `clubs.quiet_end`, `clubs.time_zone`, database `now()` |
| any notice | urgent | kind rule in *Notice kinds*, kickoff from `games.starts_at` |
| any notice | links | `NEXT_PUBLIC_SITE_URL` plus the game route (spec 0005), the pay screen route (spec 0008), `/notices` |
| booking, game, reminder notices | date, time | `games.starts_at` shown in `clubs.time_zone` |
| same | field name | `fields.name` through `games.field_id` |
| same | price | the amount `place_booking` charged (the spot price when set, else `games.price_sen`), shown by `formatMoney` with `clubs.currency` |
| `booking_received` | payable, hold time | the booking's pay state after credit (spec 0008, not `paid`), `bookings.hold_until` (spec 0008) |
| same | spot label | the slot's label from `src/lib/pitch/` by `spots.slot` and the game format, stored in `values.slot_label` at insert |
| `booking_received` | booked by an admin | `place_booking` actor is not the booked person |
| `game_changed` | before and after | the old row and `update_game` inputs; `before` kept from the first edit's row |
| `next_game_open` | audience | `bookings` (`status = 'active'`, or `cancelled`/`removed` with `ended_at >= games.starts_at`) joined to `games.series_id` with `starts_at` in the last 56 days, `club_members.member_kind`, `status = 'active'`, `notify_next_game` |
| `receipt_approved` | amount, covered, payer name | `payments.amount_sen` and allocations written by `approve_proof` (spec 0008), `club_members.display_name` of the sender |
| `receipt_rejected` | reason | the reject reason code stored by `reject_proof` (spec 0008), shown through its existing message key |
| `payment_overdue`, `block_warning` | payers, oldest game date, total, games, blocked, receipt waiting | new `app.overdue_payers(club, p_now)` built on spec 0008's overdue rule (AC-37), `app.is_pay_blocked`, `club_members.block_exempt`, `sent` proofs through `payment_proof_targets` |
| `block_warning` | block start date | `g + clubs.pay_block_days + 1` (spec 0008 AC-38) |
| sweep | first chase day | `g + clubs.pay_due_days + 1`, then every `clubs.chase_every_days` |
| `unpaid_reminder` | who owes, amount | open social charges for that game (spec 0002 charges and allocations) |
| "for {name}" | display name | `club_members.display_name` of `about_person_id` |
| auto reply | known or not, club | an active `club_members` row for the `people.phone` matching `From`; else unknown, club of `DEFAULT_CLUB_ID` |
| auto reply | owner name, phone (known numbers only) | the `club_members` row with role `owner` in that club, its `display_name`, and that person's `people.phone` |
| merge undo | which notices go back | the moved notice ids stored in the merge record (spec 0004 pattern) |
| Messages row | last 4 digits | `right(people.phone, 4)` of the receiver |
| reminder button | reminded today | count of `unpaid_reminder` rows for the game with `created_at` on today's local date |
| bell | unread count | `notices` where `person_id` = viewer, `read_at` null, status not in (`not_needed`, `replaced`) |

### Key invariants

- A notice exists only for an event that committed (it is written in the event's transaction).
- `(club_id, dedupe_key)` is unique. The chase key allows one `payment_overdue` or `unpaid_reminder` per person per local send day, and `block_warning` has its own key.
- A notice is written after `app.record_activity` in the same transaction.
- Only one runner can send a given notice: `system_prepare_notice` and Retry both lock the row and require `waiting` or `failed`.
- `whatsapp_status` moves only along *State transitions*. The webhook never moves it backward.
- A `send_notice` job is enqueued only for a `waiting` row, and sending happens only from the jobs route through `src/lib/notify/`.
- `values` never contains a phone number or a receipt picture path.
- No notice job changes money or bookings (spec 0001).
- `opted_out` applies only to `game_reminder` and `next_game_open`.

### Security model

- Tables are reachable only through `app` functions and `api` wrappers. All of them are revoked from `anon` and `authenticated`.
- Player reads return only rows where `person_id` is the viewer. `values` already holds only what that receiver may see (game details, their own amounts, a display name).
- The Messages read and Retry: `app.require_power(actor, club, 'players', receiver)`, which the owner always passes. Remind unpaid: `payments`. Notice settings: `app.require_owner`.
- The webhooks are public URLs, protected by Twilio's signature (HMAC over the full URL and parameters with the auth token). Nothing else in the request is trusted, and the inbound route never puts the incoming text anywhere.
- `NOTIFY_MODE` defaults to `log` when unset, so a missing setting can never message real players.
- The auto reply gives the owner's name and number only to numbers that belong to an active member. Strangers get the general text.
- Both webhooks answer 403 when `TWILIO_AUTH_TOKEN` is not set.
- Personal data sent to Twilio and Meta: the phone number, display names, game details and amounts. The privacy notice (feature 24) must name them.

### Configuration required

- `NOTIFY_MODE`: `log` | `allowlist` | `live`, default `log`, checked in `src/lib/env.ts`.
- `NOTIFY_ALLOWLIST`: comma separated E.164 numbers, required when `NOTIFY_MODE=allowlist`.
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` (already in `src/lib/env.ts`): required when `NOTIFY_MODE` is not `log`.
- New dependency: `twilio` (server only, imported only in `src/lib/notify/` and the two webhook routes).
- By hand per environment (add to `docs/setup/environments.md`): the WhatsApp sender registered on the Twilio account, its incoming message webhook set to `/api/twilio/inbound`, each template created in Twilio Content and approved by Meta as `utility`, one `notice_templates` row per kind and locale.
- `docs/setup/whatsapp-templates.md` (new): each template's body text and numbered variables, matching `templateVariables`.

### Critical test scenarios

- Happy path: a player books, a `booking_received` row and a `send_notice` job appear in the same transaction, the job sends in `log` mode and the row is `sent`, and the bell shows 1 live. Verifies **AC-1**, **AC-16**, **AC-18**.
- Gathering: three game edits within 10 minutes give one notice per player with the first `before` and the last `after`. Editing back to the original makes it `not_needed` at once. A player who leaves before the send gets nothing. A cancel replaces it, along with a held `booking_received` for the same game. Verifies **AC-3**, **AC-4**.
- Quiet hours: `app.next_send_time` at 23:00, 02:00, 08:00 exactly, and with a window that does not cross midnight. Verifies **AC-14**.
- Activity order: `booking_moved` and `game_changed` keys carry the id of the activity row written in the same transaction. Verifies **AC-2**, **AC-24**.
- Sweep with a fixed `p_now` (defaults `pay_due_days` 3, `pay_block_days` 10, `chase_every_days` 2): reminder at 24 hours, none for a booking made inside the window, a fresh one after kickoff moves, chase on days 4, 6, 8, the warning on day 10 (also when an `unpaid_reminder` went out that morning, which it replaces if still waiting), `blocked` wording from day 12 (when `app.is_pay_blocked`), no chase while a `sent` receipt waits, none during quiet hours, two sweeps at the same moment make one row, a stuck `waiting` notice becomes `failed`. Verifies **AC-5**, **AC-10**, **AC-11**, **AC-14**, **AC-24**.
- Checked again: a held overdue notice becomes `not_needed` after payment and leaves the list. Verifies **AC-13**.
- Failure: a temporary error retries on the 1, 5, 15, 60 minute pace and ends `failed`, a permanent error fails at once, a missing template fails as `template_missing`, Retry sends it again and records `notice_retried`. Verifies **AC-19**, **AC-21**.
- Webhook: a signed status moves `sent` to `delivered`, a late `sent` after `read` is ignored, a `failed` that arrives before the send result was saved still marks the notice (found by `?notice=`), a bad signature gets 403. Inbound gets one reply per 24 hours, with owner details only for a known member. Verifies **AC-20**, **AC-22**.
- Routing: a managed player or guest with a responsible person sends to that person "for Abu" and follows that person's switches. A name only walk up (no responsible person set) is `no_recipient` and not on the Messages screen. A responsible person with no phone also gives `no_recipient`. Verifies **AC-15**.
- Auth: a player calling `remind_unpaid` or `list_messages` gets `not_allowed`, a helper without `payments` cannot remind, a helper cannot save notice settings, a second remind the same day gets `already_reminded_today`, another person cannot receive on `person:<id>`. Verifies **AC-12**, **AC-21**, **AC-23**, **AC-26**.
- Merge and undo merge move exactly the loser's notices both ways (a notice made for the kept person after the merge stays), the purge removes 91 day old rows only, and the tick enqueues one purge a day. Verifies **AC-25**.
- Playwright at three sizes: bell, `/notices`, switches, Remind unpaid, `/admin/messages`, settings, by keyboard and screen reader names. Verifies **AC-17**, **AC-27**.

## Build plan

Before step 1 (by hand, start now): register the WhatsApp sender on Twilio, create the 14 templates (13 kinds plus `booking_received_pay`) in Twilio Content and submit them as `utility`, and write `docs/setup/whatsapp-templates.md`. Feature 8 is finished before step 1 starts (engineer's choice).

1. **Thread: booking received, end to end.** Migration: `notices`, `notice_templates`, the `club_members` switches, the `clubs` quiet hour columns, `app.notify` (called after `app.record_activity`), `app.next_send_time`, the `send_notice` job kind, the `person:` Realtime policy, the `book_spot` and `admin_add_booking` hooks, a seed template row. `twilio` package, `NOTIFY_MODE` in `src/lib/env.ts`, `sendWhatsApp` and `templateVariables` for one kind, the jobs handler (25 per claim, 5 at a time), `NoticeBell`, `/notices` with mark read by id, at three sizes. Satisfies **AC-1**, **AC-14**, **AC-16**, **AC-18**, **AC-24**.
2. **Delivery and failure.** `toNoticeFailure`, the `send_notice` retry pace in `app.finish_job`, the status webhook with `?notice=` and the status mapping, the inbound auto reply and its table, `/admin/messages` with the per receiver power filter, Retry with its row lock and the nav count, the stuck notice check in the sweep, `notice_retried` recorded. Satisfies **AC-19**, **AC-20**, **AC-21**, **AC-22**.
3. **Booking and game notices.** Hooks in `admin_move_booking`, `admin_remove_booking`, booking undos, `update_game` with gathering, `cancel_game` replacing every waiting notice of the game, `open_series_games`. `app.notice_sweep` with game reminders in `app.tick`. The switches on `/notices`, no phone routing. Satisfies **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-6**, **AC-15**, **AC-17**.
4. **Payment notices.** Hooks in `approve_proof`, `reject_proof` and the `expire_hold` job. `app.overdue_payers`, the chase and block warning sweep (hourly, own `block_warning` key, skipped while a receipt waits), checking again at send, `remind_unpaid` with its button and state read, the notice settings with `notice_settings_changed`. The `clubs` reminder and chase columns. Satisfies **AC-7**, **AC-8**, **AC-9**, **AC-10**, **AC-11**, **AC-12**, **AC-13**, **AC-23**.
5. **Close the surface.** `purge_notices`, the merge repoint and undo, every kind's template variables and sentence, new error names in `src/lib/errors.ts` with messages, activity shapes and `RECORDED_WRAPPERS`, `pnpm db:advisors` clean, `pnpm db:types`, `docs/setup/environments.md`, privacy and accessibility sweep. Satisfies **AC-25**, **AC-26**, **AC-27**.

## Consequences

**Positive**:
- The owner stops typing confirmations, reminders and chase messages, and the chasing runs on its own with the block warning built in.
- A notice can never claim something that did not save, and one sweep with unique keys means edits and timing changes need no rescheduling.
- Later features add a notice by adding a kind, a template and one `app.notify` call.

**Negative / tradeoffs**:
- Every kind needs a template approved by Meta in each Twilio account, and changing the wording (for example adding the cancel cutoff in feature 11) means approving it again. The in app text and the template text are kept in step by hand, helped by `docs/setup/whatsapp-templates.md` and a unit test on variable counts.
- Each WhatsApp message outside a player's 24 hour window is charged by Meta as a utility message. `next_game_open` may be classed as marketing by Meta, which costs more and which players can mute.
- Hooks touch many existing functions (booking, game, payment), so each replaced function must start from its latest migration.
- At least once delivery: a rare message can arrive twice (spec 0001).
- Two public webhook routes to keep secure.
- Nothing is sent until the WhatsApp sender and templates are approved, which can take days.

**Neutral**:
- `log` mode is the default everywhere that is not set, so local work and tests never reach Twilio.
- The `jobs` table gets a second retry pace, for `send_notice` only.

## Follow-up

- [ ] Now: register the WhatsApp sender and submit the templates (spec 0001 Follow-up), and get Meta's Malaysia utility and marketing rates to check the monthly total.
- [ ] Feature 24: the sign up screen and privacy notice say the club sends booking and payment updates by WhatsApp (Meta expects opt in before business messages), and name Twilio and Meta as processors.
- [ ] Feature 11: add the cancel cutoff to `booking_received` (new template version), and decide the notices for late cancels and price change credit.
- [ ] Features 10, 12, 17, 18, 22, 28: each adds its kinds (waitlist offer, moved to waitlist, guest changes, lineup published, availability request, fee or fine charged, query answered) through `app.notify`.
- [ ] Feature 8 must ship the names this spec uses: `clubs.pay_due_days`, `clubs.pay_block_days`, `club_members.block_exempt`, `bookings.hold_until`, `app.overdue_charges`, `app.is_pay_blocked`, the `expire_hold` job (none are in a migration yet). If any name changes, update this spec before step 4.
- [ ] Spec 0007 Follow-up closed here: an admin undo that changes a player's booking sends the same notice as the forward action (AC-2).
- [ ] If `next_game_open` is classed as marketing, decide whether to keep it on WhatsApp or move it to in app only.
