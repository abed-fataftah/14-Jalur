# 0010. Waitlist and auto fill

**Date**: 2026-12-28
**Status**: In Progress

## Summary

When a game has no spot a player can take, they join a waitlist under the pitch. When a spot opens, it is held for the first person in the queue, who gets a WhatsApp message and can book by tapping "Yes, book me" right there, without opening the app. No answer within an hour passes the spot on, and close to kickoff (the last 6 hours) everyone waiting is told at once and the first tap wins. One database function decides who gets each freed spot, and it runs inside every change that frees one, so nobody can slip in between.

## Requirements

**User stories**:
- As a player, I want to join a waitlist when a game is full, so I still have a chance without texting the owner.
- As a waiting player, I want to say yes or no inside WhatsApp, so I don't have to open the app.
- As the owner, I want a dropout replaced without doing anything, so games don't run short.
- As the owner, I want to see, reorder, add to and remove from the queue, and book someone straight in, so I stay in charge.

**Terms**: a *takeable* spot is open, has no active booking, has no live offer, and is not held for keepers from that player (`app.keeper_held`, spec 0006). The *rush window* is defined in AC-10. *Reachable* means the person has a phone, or has a responsible person with one (spec 0009 AC-15).

**Acceptance criteria**:

*Joining and leaving*
- **AC-1**: A signed in player with an `active` member row can join the waitlist of an open game before kickoff when there is no takeable spot for them. They go last. Refusals: `already_booked`, `already_waiting`, `payment_overdue` (blocked for an old unpaid game, spec 0008 AC-38), `spot_free` (they can simply book), `payer_not_a_member` (the game has a price and the person who pays for them is not in the club, as in booking), plus the member and game errors of spec 0006. A person can wait in several games, once per game. There is no length limit. Joining costs nothing.
- **AC-2**: A waiting player can leave at any time before kickoff. Leaving while holding an offer is the same as "No thanks" (AC-8): the offer and the place both end as `passed`, and the spot passes on at once.
- **AC-3**: A visitor who presses "Join the waitlist" goes to sign in with `wait=1` in the return address. Back on the page the join is sent once, then `wait` is removed from the address (same pattern as spec 0006 AC-10). A visitor sees the button, even on an empty queue, when the game is open, has not started, and has no takeable spot for a player with position `any`. If a spot is free by then, the page says so and does not join.

*Offers*
- **AC-4**: Whenever a spot becomes takeable (a player leaves, an admin removes or moves someone, a pay first hold expires, an undo ends a booking, the player limit goes up, or keeper spots open to everyone), it is offered in the same transaction, or within a minute for keeper opening, to the first waiting person in queue order who is eligible. *Eligible* means: member row `active`, not blocked for unpaid money, their payer is a club member (when the spot has a price), reachable, no live offer already, may take this spot (keeper hold), and has not let an offer lapse since this spot opened. People who are skipped keep their place. Several free spots go to several people at the same time.
- **AC-5**: A spot with a live offer is held. Any other player booking or moving onto it gets `spot_offered`. The pitch shows it as "Offered", with no name to players. It does not count as a spot left.
- **AC-6**: An offer lasts `clubs.offer_minutes` (60 by default) of time outside quiet hours. An offer made at 21:40 with quiet hours 22:00 to 08:00 ends at 08:40. A spot freed at 23:00 is held overnight, its message goes out at 08:00 and it ends at 09:00. Once the rush window starts the clock no longer pauses. An offer never ends after kickoff. Changing the setting changes only new offers.
- **AC-7**: An offer with no answer lapses within a minute of its end. The person goes to the back of the queue, and the spot goes to the next eligible person. When nobody is left to ask, the spot is a normal open spot that anyone can book, waiting people included, and nobody already asked is messaged about it again. A person who was skipped and never asked (blocked, or no phone) is offered it if they become eligible while it is still open.
- **AC-8**: "No, pass" (WhatsApp) or "No thanks" (app) takes the person off the waitlist and passes the spot on at once. They can join again.
- **AC-9**: When the offer's WhatsApp message fails for good, or the receiver no longer has a phone when it is sent, the offer ends as `undelivered` within a minute, the person keeps their place, is skipped for spots already open at that moment, and the spot passes on. The failure shows on the Messages screen (spec 0009). An offer that reaches its end while its message is still not sent (Twilio is down and the send is being tried again) ends the same way, never as `lapsed`. Its message then becomes `not_needed`, and the owner's queue shows "Message failed".
- **AC-29**: A live offer is checked again each time the queue is looked at, at least once a minute. When the person can no longer take that spot (the keeper settings or their position changed, their member row is not `active`, they became blocked for unpaid money, or their payer left the club), the offer is taken back as in AC-21 and they keep their place. Losing their phone after the message went out does not end the offer, since they can still answer in the app.

*Rush window*
- **AC-10**: The rush window starts `clubs.rush_hours` (6 by default) before kickoff. It also applies earlier when a new offer's message could not go out before that time because of quiet hours (a 09:00 game with a spot freed at 23:00 is treated as rush at 23:00). During it no new offers are made: a freed spot is open to anyone at once, and every waiting, reachable person who may take it gets one `waitlist_rush` message immediately, quiet hours or not. The first to book gets it. Offers that are already out when the window starts run their promised time first.
- **AC-11**: A person gets one rush message for as long as at least one takeable spot stays open to them. Once none is open, the next one that opens gives a new message. They never get a rush message for a spot whose offer they let lapse.

*Answering in WhatsApp*
- **AC-12**: Offer and rush messages carry two buttons, "Yes, book me" and "No, pass". A tap reaches `POST /api/twilio/inbound`. It counts only when Twilio's signature is valid and the sender's number belongs to the waiting person, or to their responsible person when they have no phone of their own.
- **AC-13**: "Yes" books the person on their offered spot. With no live offer (rush, or a late answer) it books the spot spec 0006 AC-3 would pick, if one is takeable. All booking rules apply, the block for unpaid money included. "No" does what AC-8 says, also after the offer has ended.
- **AC-14**: Every tap gets an answer in the same chat: booked (date, time, field, spot, price, pay link when money is owed, and the pay by time on a pay first game), passed, spot gone but still on the waitlist, already booked, no longer on the waitlist, must pay first (with the pay link), cannot book (blocked, or any other booking refusal, with "please ask the club"), or game cancelled or started. Every outcome is stored, refusals included. The booked answer replaces the `booking_received` WhatsApp message: the notice shows in the app and no second message is sent. The same tap delivered twice by Twilio books once and gives the same answer.
- **AC-15**: Only the button code is read. Message text is still never read or stored, and any message that is not a known button gets the spec 0009 auto reply. Button answers are not limited to one reply per 24 hours.

*Booking from the waitlist*
- **AC-16**: Any way a waiting person gets booked in that game (offer, rush, normal booking, an admin) ends their waiting place as `booked` in the same transaction. The booking is a normal one: charge at that moment, credit applied, and on a pay first game the normal hold starts (spec 0008 AC-31).

*Owner tools*
- **AC-17**: `/admin/games/[gameId]` shows the queue in order to the owner and helpers with `games` or `bookings`: name, last 4 phone digits, Walk-up tag, and a state: "Offered until {time}", "No phone, book by hand", "Owes {amount}, skipped", "Message failed", or "Did not answer". When several apply, the first in that order shows. The last two describe the newest offer, so they go when a new one is made. Those with `bookings` can change it.
- **AC-18**: They can move anyone up or down by drag and by Move up and Move down buttons. Live offers are not affected by a reorder.
- **AC-19**: They can add an existing player or a new walk up (same dialog and rules as spec 0006 AC-13) to the end of the queue, when that person has no takeable spot (`spot_free` otherwise). An unpaid block does not stop an admin adding them, but offers skip them.
- **AC-20**: They can remove anyone after a confirm. The person gets a `waitlist_removed` message.
- **AC-21**: "Book in now" puts a waiting person on any open spot. If the spot is offered to someone else, the admin is asked "This spot is offered to {name}. Use it anyway?". On yes the offer is taken back, that person keeps their place and gets `waitlist_withdrawn`, unless their offer can move to another free spot (`app.withdraw_offer`), when they hear nothing. The same question appears when an admin adds or moves any player onto an offered spot. If the offer changed since the admin saw it, the save is refused with `spot_offered`.

*News and other features*
- **AC-22**: Waiting people get `game_cancelled` when the game is cancelled, `game_changed` when its time, date, field or price changes (gathered as in spec 0009 AC-3), and `waitlist_not_filled` within a minute of kickoff if they are still waiting. Their place then ends as `closed`.
- **AC-23**: An undo (spec 0007) that needs a spot with a live offer wins: the offer is taken back as in AC-21, without a question. If the offer was already accepted, the undo is refused with `spot_taken` as today. When an offer is taken back before its message was sent, neither message goes out.
- **AC-24**: Every change by a person is one activity row. Only `waitlist_removed` can be undone: the person returns in front of whoever was next behind them, or at the same number when that person is no longer waiting. They get no new message, and a `waitlist_removed` message not sent yet becomes `not_needed`. It is refused with `already_waiting`, `already_booked`, `game_not_open` or `game_started`. An undo that books someone who is waiting in that game ends their place as `booked` (AC-16). Undoing a booking that came from the waitlist does not put the person back in the queue.
- **AC-25**: Only the owner can change `offer_minutes` (15 to 1440) and `rush_hours` (0 to 48), in a "Waitlist" group on `/admin/settings/payments`.
- **AC-26**: A merge moves the loser's waitlist rows to the kept person, and undoing the merge moves back exactly those rows. When both wait in the same game the better place stays. When the kept person is booked in that game, the waiting place ends as `closed`. Undoing the merge does not reopen a place the merge closed.

*Screens and access*
- **AC-27**: The game page has a waitlist panel in the reserved place under the pitch. Active members see names in order with "(you)" and their own number. Visitors and other signed in people see only the count. When the player may join, they can press "Join the waitlist" or drag their card onto the panel. A blocked player sees why they can't ("Pay {amount} to book again" with a Pay button, or "Ask the club"). With a live offer, a panel says "A spot is free for you", with the spot, the price, "until {time}" and the time left, "Take the spot" and "No thanks". The held spot glows, and dropping or tapping your card on it also takes it. The games list shows "On the waitlist" or "Spot offered to you" on the card.
- **AC-28**: Everything updates live (`game:<id>`), works by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes (WCAG AA), and takes all text from `messages/en.json`. A new offer and a change of your number are announced politely.

## Decision

**Chosen option**: Option 1: one fill function in Postgres, run under the game lock by every change that frees a spot, and by the minute tick.

`app.fill_waitlist(game)` looks at the free spots and the queue and makes whatever offers or rush messages are due. Accepting is a normal booking of the held spot, so there is no separate accept path. WhatsApp answers come through the existing signed inbound webhook.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `twilio-whatsapp-send-message` (`twilio/ai`, `.claude/skills/twilio-whatsapp-send-message/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

**`waitlist_entries`** (new, one row per place in a queue, kept for good)

| Column | Type | Rule |
|---|---|---|
| `id` | uuid PK | |
| `club_id`, `game_id` | uuid FK, not null | |
| `person_id` | uuid FK `people`, not null | who is waiting |
| `added_by_person_id` | uuid FK `people`, not null | themselves, or the admin |
| `position` | integer, not null | queue order, gaps allowed, ties broken by `created_at`, `id`. The number shown is the row's rank, never this value |
| `status` | text, not null, default `waiting` | `waiting`, `booked`, `left`, `passed`, `removed`, `closed` |
| `booking_id` | uuid FK `bookings`, null | set exactly when `booked` |
| `last_lapsed_at` | timestamptz, null | the last offer that lapsed or was undelivered |
| `rush_told_at` | timestamptz, null | set by a rush message, cleared once no takeable spot is open to them |
| `created_at`, `ended_at` | timestamptz | `ended_at` set exactly when not `waiting` |

Unique `(game_id, person_id) where status = 'waiting'`. Index `(game_id, position) where status = 'waiting'`, and one on each foreign key.

**`waitlist_offers`** (new, one row per offer, kept for good)

| Column | Type | Rule |
|---|---|---|
| `id` | uuid PK | |
| `club_id`, `game_id` | uuid FK, not null | |
| `entry_id` | uuid FK `waitlist_entries`, not null | |
| `spot_id` | uuid, not null | FK `(spot_id, game_id)` to `spots (id, game_id)` |
| `status` | text, not null, default `live` | `live`, `accepted`, `passed`, `lapsed`, `undelivered`, `withdrawn` |
| `expires_at` | timestamptz, not null | |
| `answered_via` | text, null | `whatsapp` or `app`, set when `accepted` or `passed` |
| `created_at`, `ended_at` | timestamptz | `ended_at` set exactly when not `live` |

Unique `(spot_id) where status = 'live'` and `(entry_id) where status = 'live'`. Index `(game_id) where status = 'live'`, and one on each foreign key.

**`spots`**: `freed_at timestamptz null`, when the spot last opened. Empty means it was never booked. Compared as `coalesce(freed_at, created_at)`.
**`clubs`**: `offer_minutes integer not null default 60` (15 to 1440), `rush_hours integer not null default 6` (0 to 48).

Both new tables: RLS on, all revoked from `anon` and `authenticated`. `waitlist_entries.person_id` and `added_by_person_id` join the repoint list in `app.merge_people` and `app.undo_merge`. This replaces the `waitlist_entries` sketch in spec 0002: `party_size` is dropped, since each place is one person (a host's guests wait as their own places behind the host, feature 12).

**Relationships**: `games` 1:N `waitlist_entries` 1:N `waitlist_offers`; `people` 1:N `waitlist_entries` (twice); `spots` 1:N `waitlist_offers`; `bookings` 1:0..1 `waitlist_entries`.

### State transitions

- **Entry**: `waiting` to `booked` (AC-16), `left` (AC-2), `passed` (AC-8), `removed` (AC-20) or `closed` (cancel, kickoff, merge). Only the undo of a removal goes back, `removed` to `waiting`.
- **Offer**: `live` to `accepted`, `passed`, `lapsed`, `undelivered`, or `withdrawn` (admin override, undo, spot closed or filled by a game edit, cancel, kickoff, removal, the person booked another spot, merge). Final once ended.

`status = 'live'` is the only test for "held". An offer past `expires_at` still holds the spot, and can still be accepted, until the tick ends it (normally within a minute).

### The fill function

**`app.fill_waitlist(p_game_id, p_now default clock_timestamp())`**. The caller holds the game lock. It is safe to run at any time and does nothing when nothing is due.

1. Return when the game is not `open`, has started, or has neither a waiting entry nor a live offer.
2. First end as `passed` any live offer whose entry is no longer waiting (a backstop, since every function that ends an entry ends its offer). Then end offers that no longer stand, in this order: the spot is closed or booked gives `withdrawn`; the offer's notice is `failed` or `no_recipient` gives `undelivered`; `expires_at <= p_now` gives `undelivered` when the notice is still `waiting`, else `lapsed`; the person can no longer take the spot (AC-29) gives `withdrawn`. For `undelivered` and `lapsed` set `last_lapsed_at = p_now`. For `lapsed` also set `position` to the highest in the game plus 1. `withdrawn` here is `app.withdraw_offer` with `tell` and `may_move` both true (see Notices).
3. Work out the mode: *rush* when `app.next_send_time(club, p_now, false) >= starts_at - rush_hours`.
4. **Not rush**: go through the open spots with no active booking and no live offer, spots currently held for keepers first (`app.keeper_held` with position `any`), then by `slot_no`. For each, take the first eligible entry (AC-4; "since this spot opened" is `last_lapsed_at is null or last_lapsed_at < coalesce(freed_at, created_at)`). Insert the offer with `expires_at = app.offer_expiry(...)` and send `waitlist_offer`. No eligible entry leaves the spot open to all.
5. **Every mode**: clear `rush_told_at` on each waiting entry that has no takeable spot now.
6. **Rush**: for each waiting entry with `rush_told_at` empty, member row `active`, reachable, not blocked for unpaid money, a payer who is a club member (when the spot has a price) and no live offer: when there is a takeable spot that opened after `last_lapsed_at` (any takeable spot when that is empty), send `waitlist_rush` and set `rush_told_at = p_now`.
7. `app.signal_game` when anything changed.

**`app.offer_expiry(club, from, minutes, rush_start, starts_at)`** (`stable`): counts `minutes` forward from `from`, skipping quiet hours only for time before `rush_start`, and returns no later than `starts_at`.

**Who calls it**, last before `app.save_request`, after `app.record_activity` and the function's own notices: `book_spot`, `move_my_booking`, `leave_game`, `admin_add_booking`, `admin_move_booking`, `admin_remove_booking`, `expire_hold`, `undo_activity` (booking and waitlist rows), `update_game`, `leave_waitlist`, `admin_remove_waiting`, `answer_waitlist`, `merge_people`, `undo_merge`, `app.waitlist_sweep`. Each existing function is recreated from its latest definition in `supabase/migrations/` (spec 0007 rule).

**`spots.freed_at`** is set to the current time by `app.end_booking` and by `app.reshape_spots` (new and reopened spots). On a move, the spot left behind takes `coalesce(freed_at, created_at)` of the target spot, since the number of free spots did not change and nobody should be asked again. When the target was held for keepers (`app.keeper_held` with position `any`), the spot left behind gets the current time instead.

**`app.waitlist_sweep(p_now default now())`**, called by `app.tick()` after `app.notice_sweep`, in its own `begin … exception` block, one block per game so an error in one game never stops the others. It never waits for a game: `app.try_lock_game(game)` (new) takes the same rows in the same order as `app.lock_game`, with `for update skip locked`, and returns nothing when one is busy. That game is then left for the next minute, so a busy game can be a minute later than the times promised above. This matters because the whole tick is one transaction: an `expire_hold` job earlier in it may still hold the club's money lock, and a player booking the next game holds that game and waits for the money. Conditions are read again once the lock is held:
- Open, unstarted games with someone waiting and either an open spot with no booking or a live offer: `app.try_lock_game`, then `fill_waitlist`. This covers lapses, undelivered offers, keeper opening and the start of the rush window.
- Games that started or are no longer open with someone still `waiting`: `app.try_lock_game`, withdraw live offers silently, end entries as `closed`, and send `waitlist_not_filled` when the game is `open`.

### Changes to existing functions

- **`app.book_person(actor, game, spot, person, request_id, via)`** (new, taken out of `app.book_spot`): place the booking, start the pay first hold, end the person's waiting entry as `booked` with their live offer `accepted` (same spot) or `withdrawn` (another spot), signal, record `booking_placed`, make the `booking_received` notice. `book_spot` and `answer_waitlist` both use it. `booked_by_person_id` is the actor.
- **`app.book_spot`**: a slot with another person's live offer raises `spot_offered`. With no slot, the caller's own offered spot comes first, and spots offered to others are left out (`game_full` when nothing else is open). Taking an offer in the app is `bookSpot` with the offered slot.
- **`app.move_my_booking`**: an offered target raises `spot_offered`.
- **`app.admin_add_booking`, `app.admin_move_booking`**: gain `expected_offer_id` (optional). When the target spot has a live offer for someone else, it must equal that offer's id (`spot_offered` otherwise), and the offer is withdrawn. Adding a person who is waiting ends their entry as `booked`. "Book in now" is `admin_add_booking` with their `person_id`.
- **`app.end_waiting_as_booked(game, person, booking, spot)`** (new): the entry and offer part of `book_person`. Every caller of `app.place_booking` runs it, `admin_add_booking` and `undo_activity` included.
- **`app.undo_activity`**: withdraws a live offer on the spot it needs (AC-23), runs `end_waiting_as_booked` when it books someone, and handles `waitlist_removed`.
- **`app.merge_people`, `app.undo_merge`**: before their other locks, lock every open game where either person has a waiting entry, in id order. Close the worse place and withdraw its offer first, then repoint, then fill each game. The moved entry ids are stored in the merge record.
- **`app.update_game`**: `fill_waitlist` step 2 withdraws (or moves) offers on spots that closed or were filled by the reshape, and offers the new settings no longer allow (AC-29). When the start moves, offers whose message has not started sending are withdrawn silently, never moved, and the fill runs again with the new times. Every other live offer gets `expires_at = least(expires_at, new starts_at)`. For each live offer whose notice is still `waiting`, `starts_at`, `field_name`, `price_sen` and `expires_at` in the notice `values` are then rewritten, so a message held overnight never shows old details.
- **`app.cancel_game`**: withdraws live offers silently, ends entries as `closed`, sends them `game_cancelled`.
- **`app.notify_game_changed`**: also covers waiting entries (`booking_id` empty). Gathering for them matches on the game and `coalesce(about_person_id, person_id)`, so a parent's own notice never mixes with one about their child. `app.notice_still_needed` for `game_changed` accepts an active booking or a waiting entry, and gains the `waitlist_offer` and `waitlist_rush` checks below.
- **Check order** (spec 0006): `spot_offered` comes right after `spot_taken`.
- **Finding or making a walk up** is taken out of `admin_add_booking` as `app.find_or_add_player`, shared with `admin_add_waiting`.

### API surface

New folder `src/features/waitlist/` (`actions.ts`, `queries.ts`, `schemas.ts`, `components/`). Wrappers for `authenticated` are `security invoker`, check `app.session_alive()` first, and are request safe.

| Action / route | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `joinWaitlist` | `api.join_waitlist(request_id, game_id)` | `game_id` (req) | `entry_id`, `activity_id` | signed in active member | `already_booked`, `already_waiting`, `payment_overdue`, `spot_free`, `payer_not_a_member`, `member_blocked`, `game_not_open`, `game_started` |
| `leaveWaitlist` (also "No thanks") | `api.leave_waitlist(request_id, game_id)` | `game_id` (req) | `activity_id` | own place | `not_waiting`, `game_started` |
| `addWaiting` | `api.admin_add_waiting(request_id, game_id, person_id, walk_up_name, walk_up_phone)` | one of `person_id` or `walk_up_name` | `entry_id`, `person_id`, `existing_person`, `activity_id` | `bookings` power | `not_allowed`, `spot_free`, `already_waiting`, `already_booked`, and the player errors of spec 0006 AC-13 |
| `moveWaiting` | `api.admin_move_waiting(request_id, entry_id, before_entry_id)` | `before_entry_id` empty means last | `activity_id` | `bookings` power | `not_allowed`, `not_waiting`, `game_started` |
| `removeWaiting` | `api.admin_remove_waiting(request_id, entry_id)` | `entry_id` (req) | `activity_id` | `bookings` power | `not_allowed`, `not_waiting`, `game_started` |
| `saveWaitlistSettings` | `api.save_waitlist_settings(request_id, offer_minutes, rush_hours)` | both (req) | `activity_id` | owner | `not_allowed`, `invalid_input` |
| `POST /api/twilio/inbound` | `api.system_answer_waitlist(request_id, phone, answer, entry_id)` | `answer` `yes` or `no` | always `result`, `locale`, `game_id`, `booking_id`, `notice_id`, `values` (the last three only for `booked`) | Twilio signature, then number match; `service_role` only | none raised: `result` is `booked`, `passed`, `already_booked`, `not_waiting`, `spot_gone`, `payment_overdue`, `cannot_book`, `game_cancelled` or `game_started` |

`moveWaiting` gives every waiting row a new `position` from 1 up. An unknown `before_entry_id`, or one no longer waiting, gives `not_waiting`, and the list refreshes.

**Reads**: `getGame(caller, gameId)` adds `waitlist: { count, entries (rank, name, isYou; active members only), myRank, canJoin, cannotJoinReason (`payment_overdue`, `member_blocked`, `payer_not_a_member`, `spot_free` or undefined), offer: { slotNo, priceSen, expiresAt, secondsLeft } | undefined }`, and `offered: "you" | "other" | undefined` per spot. `getOwnerGame` adds the queue rows of AC-17 with `entryId`, `personId`, and each offered spot's `offerId` and name. `listUpcomingGames` adds `waiting: "waiting" | "offered" | undefined`. For a visitor `canJoin` follows AC-3, and the button leads to sign in. Everywhere, `spotsLeft` leaves out spots with a live offer.

**Activity** (area `bookings`, unless noted):

| Action | `before` to `after` | Undoable |
|---|---|---|
| `waitlist_joined` | `{}` to `{entry_id}` (the actor shows whether an admin added them) | no |
| `waitlist_left` | `{entry_id}` to `{status}` (`left` or `passed`) | no |
| `waitlist_moved` | `{entry_id, rank}` to `{rank}` | no |
| `waitlist_removed` | `{entry_id, rank, next_entry_id?}` to `{status}` | yes |
| `waitlist_settings_changed` (area `owner`) | both settings to both settings | no |

`booking_placed` gains an optional `after.from_waitlist: true`. Offers made and lapsed by the system are not activity rows: `waitlist_offers` is their history. All the wrappers above join `RECORDED_WRAPPERS`.

### Notices

New kinds through `app.notify` (spec 0009). None can be switched off.

| Kind | Sent to | Urgent | Checked again at send | `values` (all have `starts_at`, `field_name`) | Dedupe key |
|---|---|---|---|---|---|
| `waitlist_offer` | the offered person | no | offer still `live` | `price_sen`, `slot_no`, `slot_role`, `expires_at`, `entry_id` | `waitlist_offer:<offer>` |
| `waitlist_rush` | AC-10 | yes | still waiting, game open and not started, a takeable spot exists | `price_sen` (of the spot this person would get), `entry_id` | `waitlist_rush:<entry>:<rush_told_at epoch>` |
| `waitlist_withdrawn` | the person whose offer was taken back | kickoff within 12 h | no | | `waitlist_withdrawn:<offer>` |
| `waitlist_removed` | the person removed | kickoff within 12 h | no | | `waitlist_removed:<activity>` |
| `waitlist_not_filled` | everyone still waiting at kickoff | yes | no | | `waitlist_not_filled:<entry>` |

- **`app.withdraw_offer(offer, tell boolean, may_move boolean)`**: ends the offer as `withdrawn`, or moves it.
  - **Move**: tried first, only when `may_move` is true. Outside the rush window, when the person is still eligible (apart from having a live offer) for another open spot with no booking and no live offer, at the same price, that they have not let lapse, the same offer row gets the new `spot_id` and keeps its `expires_at`. No message is sent, since the buttons carry the waiting place and the booked answer names the real spot. If its notice is still `waiting`, `slot_no` and `slot_role` in its `values` are rewritten. `may_move` is true only for an admin override, an undo that needs the spot, and fill step 2 (spot closed or filled, or AC-29). It is false for a cancel, kickoff, merge, admin removal, a changed start, and when the person booked another spot.
  - **End**: if its `waitlist_offer` notice is still `waiting` and its `send_notice` job is `due` with no tries, that becomes `not_needed` and nothing else is sent. Otherwise (sending has started or finished), when `tell`, it sends `waitlist_withdrawn`. `tell` is false for a cancel, kickoff, merge, admin removal, a changed start, and when the person booked another spot.
- **Offer notice link**: the fill function finds an offer's notice by its dedupe key. There is no hook in the notice functions, which lock the notice first and would otherwise risk a deadlock (two changes waiting on each other) with the game lock.
- A held `waitlist_offer` uses `send_after = app.next_send_time(...)`, the same moment the offer's clock starts. Retry on an ended offer becomes `not_needed`.
- **Templates**: `waitlist_offer` and `waitlist_rush` are Twilio Content type `twilio/quick-reply` with two buttons (titles up to 20 characters, no variables in titles). The button ids are `waitlist:yes:{{n}}` and `waitlist:no:{{n}}`, where `n` is the `entry_id` variable. The other three are plain text. The offer body has one variable for the leaving rule, filled today with "You can leave free until kickoff.", so feature 11 can change that sentence without a new approval. No body starts or ends with a variable, since WhatsApp rejects those.

### Answering in WhatsApp

`/api/twilio/inbound`, after the signature check:
1. Parse `ButtonPayload` with Zod: `waitlist:(yes|no):<uuid>`. No match: the spec 0009 auto reply, as today.
2. `request_id` is a UUID version 5 (always the same for the same input) made from `MessageSid`, so a repeated delivery returns the stored result.
3. `app.answer_waitlist` finds the person by `people.phone = From` (not merged, not removed), reads the entry, takes the game lock, reads it again. The person must be the entry's person, or their responsible person when the entry's person has no phone, else `not_waiting`. Then, in this order: the game is cancelled or closed (`game_cancelled`), the game has started (`game_started`), the entry is `booked` or the person holds an active booking (`already_booked`), any other ended entry (`not_waiting`).
4. **Yes**: the unpaid check (`payment_overdue`) and the member check (`cannot_book`) run on the entry's person. Then the offered spot (unless `app.keeper_held` now holds it from the entry's person, since `book_person` does not check that), else the spec 0006 AC-3 pick among takeable spots, else `spot_gone`. Then `app.book_person` with the answering person as actor, in its own `begin … exception` block, so any other named refusal becomes `cannot_book` with nothing written.
5. **No**: as `leave_waitlist`, always with entry status `passed`.
   Every result, refusals included, is returned as data and stored with `app.save_request`, so a repeated tap reads the same answer. When the number matches nobody, the stored actor is the system. Refusals write no activity row.
6. The route answers with one TwiML `<Message>` from `messages/en.json` (`notify.waitlistReply`), one text per `result`, in the answering person's `locale` (else `en`), with a link to the game built from `game_id`. For `booked`, the `booking_received` notice is written as `sent` with no job (`app.notify` gains `p_answered boolean default false`), and the TwiML message carries `statusCallback` to `/api/twilio/status?notice=<id>`, so a failed answer shows on the Messages screen and can be sent again. A failed database call answers "Something went wrong, please use the app" with the site address, and logs the error code.

`via = 'whatsapp'` sets `answered_via`. The route logs the result name and entry id only, never the phone.

### Screens

- **`WaitlistPanel`** on `/g/[gameId]`, in the reserved place under the pitch: count, list, "You're number {rank}", Join or Leave. It is hidden when nobody waits and the player cannot join. It is a drop target for your card (`findTarget` in `DraggableCard` gains a `waitlist` target, by the panel's rectangle) and a stop in the keyboard steps after the last spot. "Full" becomes "Join the waitlist" as the main button.
- **`OfferPanel`** above the pitch actions. It counts down from `secondsLeft` given by the server, never the phone's clock, and refreshes at zero. A `spot_offered` or `spot_taken` answer to "Take the spot" reads "This offer has ended."
- **`Spot`** gains two states, `offered` (quiet, "Offered") and `offered-you` (glowing). Built from the existing tokens.
- **`WaitlistManager`** on `/admin/games/[gameId]`: the AC-17 rows, drag to reorder with Motion, Move up and Move down, Book in now (the existing open spots sheet, offered spots marked), Remove, Add to waitlist (the existing Add a player dialog with a waitlist mode).
- Events: `waitlist_joined`, `waitlist_left`, `waitlist_offer_taken`, `waitlist_answered` (with the result).

### Value sourcing

| Action | Value | Source |
|---|---|---|
| join, leave | the person | the session's person, never an input |
| join | `canJoin`, `spot_free` | open spots without an active booking or live offer, `app.keeper_held` with `club_members.favourite_position` |
| fill | queue order | `position`, `created_at`, `id` |
| fill | blocked for unpaid | `app.is_pay_blocked(club, app.payer_for(person))` |
| join (visitor) | `canJoin` | `games.status`, `starts_at`, and the takeable check with position `any` |
| fill | payer in the club | a `club_members` row for `app.payer_for(person)`, as `app.place_booking` checks |
| fill | message still not sent | `notices.whatsapp_status = 'waiting'` on the offer's notice |
| fill | reachable | `people.phone`, else the phone of `responsible_person_id` |
| fill | rush start | `games.starts_at - clubs.rush_hours` |
| fill | quiet hours | `clubs.quiet_start`, `quiet_end`, `time_zone` through `app.next_send_time` |
| fill | already asked | `last_lapsed_at`, `rush_told_at` against `spots.freed_at` |
| offer | end time | `app.offer_expiry` with `clubs.offer_minutes`, stored in `expires_at` |
| offer, rush messages, `OfferPanel` | price | `spots.price_sen` else `games.price_sen`, of the offered spot, or for rush the spot spec 0006 AC-3 would pick for that person |
| offer message | "until {time}" | `expires_at` in `clubs.time_zone` |
| offer message | leaving rule | a fixed message key until feature 11 |
| booking from an offer | charge, hold | `app.place_booking` and `app.start_hold`, as in `book_spot` |
| WhatsApp answer | who, which entry | Twilio `From`, the `entry_id` in `ButtonPayload` |
| WhatsApp answer | `request_id` | UUID version 5 of `MessageSid` |
| WhatsApp answer | booking details, pay link, pay by time | the `booking_received` notice `values` and `booking_id` |
| WhatsApp answer | language | `people.locale` of the answering person, else `en` |
| WhatsApp answer | links | `NEXT_PUBLIC_SITE_URL` with the game page of `game_id`; for `booked` with money owed `/pay?booking=<booking_id>`; for `payment_overdue` `/me/money` |
| game page | `cannotJoinReason`, amount owed | `app.is_pay_blocked`, `club_members.status`, the takeable check; the amount from `app.balance` |
| game page | rank | row number over waiting rows in queue order |
| game page | time left | `expires_at` minus the database `now()` |
| owner list | "Owes {amount}" | `app.balance(club, payer).owed_sen` when `app.is_pay_blocked` |
| owner list | "Did not answer", "Message failed" | the entry's newest offer: `lapsed`, `undelivered` |
| owner list | offered until, to whom | the live offer's `expires_at`, `club_members.display_name` |
| admin override | `expected_offer_id` | the offer id drawn on the spot when the admin confirmed |
| undo of a removal | old place | in front of `before.next_entry_id` if still waiting, else at `before.rank`, else last; positions are then renumbered from 1 |

### Key invariants

- A spot never has both an active booking and a live offer once a transaction commits.
- One live offer per spot and per entry, one waiting entry per person per game (unique indexes).
- An active booking and a waiting entry for the same person in the same game never both exist.
- Offers are created only by `app.fill_waitlist`, under the game lock.
- No money moves for waiting or for an offer. A charge exists only with a booking.
- Lock order stays: (merge only: all its games first, in id order) series, game, booking and waitlist rows, money, then new notices and jobs. The tick may already hold the money lock when the sweep starts, so the sweep never waits for a game (`app.try_lock_game`).
- `position` is never shown.

### Security model

- Players act only on their own place. Queue changes need the `bookings` power over the person, settings need the owner, all checked in Postgres.
- Names go only to `active` members of the club. Phone digits, states and who holds an offer go only to admins. Visitors get a count.
- The inbound webhook trusts nothing before Twilio's signature check. After it, a tap can act only for the number it came from, so a copied button code is useless from another phone. Anyone holding the player's phone can answer for them, the same as sign in by phone code.
- `api.system_answer_waitlist` is granted to `service_role` only.
- This narrows the spec 0009 AC-22 rule "the incoming message is never read": the button code is read, the text is not.

### Configuration required

- No new environment variables.
- By hand per environment: five templates created in Twilio Content, approved by Meta, and added to `notice_templates` and `docs/setup/whatsapp-templates.md`. Fake ids go in `supabase/seed.sql`. Until a template exists its notices fail as `template_missing`, so every offer ends as `undelivered` and the spot opens to everyone.

### Critical test scenarios

- Happy path: full game, Ali and Sam wait, a player leaves: one live offer to Ali in the same transaction, the spot refuses others with `spot_offered`, Ali takes it, one booking and one charge, the entry is `booked`, verifies **AC-1**, **AC-4**, **AC-5**, **AC-16**
- Passing on: Ali lapses and goes last, Sam gets it, Sam lapses, the spot is open to all and nobody is asked again; a second spot freed later asks both again, verifies **AC-7**
- Clock: `app.offer_expiry` for 21:40, 23:00, 08:00 exactly, a window that starts mid offer, one that starts during quiet hours, and a cap at kickoff, verifies **AC-6**, **AC-10**
- Eligibility: a held keeper spot skips outfield players and goes to the first keeper; blocked, unreachable and already offered people are skipped and keep their place; the spot is offered to everyone when keeper hours open, verifies **AC-4**
- Move: with a passed over open spot, a booked player moves onto it: the spot they left makes no new messages, verifies **AC-7**
- Rush: a spot freed 3 hours before kickoff messages everyone at once; two taps at the same moment give one booking and one `spot_gone`; a second freed spot while the first is open sends nothing; spot A offered before the window lapses after spot B was told and taken, and everyone but the person who ignored A is told about A; a 23:00 dropout before a 09:00 game counts as rush, verifies **AC-10**, **AC-11**, **AC-13**
- Webhook: a signed yes books; the same `MessageSid` twice books once, and a stored `spot_gone` stays `spot_gone` after a spot opens; a tap after a cancel answers `game_cancelled`; another phone with the same code gets `not_waiting` and changes nothing; a bad signature gets 403; plain text still gets the auto reply; a booked answer writes one `sent` notice and no job, verifies **AC-12**, **AC-14**, **AC-15**
- Undelivered: a failed offer notice, or a phone removed before sending, passes the spot on at the next tick, and the person keeps their place; an offer that ends while its message is still being tried again is `undelivered`, not `lapsed`, verifies **AC-9**
- Checked again: an outfield player holds an offer on the keeper spot and the admin turns on positions, then a WhatsApp yes before the next tick does not take that spot; the offer moves when another spot is free and is withdrawn when none is; a person who becomes blocked loses the offer and keeps their place, verifies **AC-29**
- Locks: while another transaction holds game B, the sweep handles game A, skips B without waiting, and handles B on the next run, verifies **AC-7**
- Undo and override: an undo takes the spot back from a live offer; before the message went out nobody hears anything; after acceptance it is `spot_taken`; an undo that books a waiting person ends their place; an override moves the offer to another free spot with no message; an undone removal lands in front of the same neighbour after a reorder; an admin with an old `expected_offer_id` gets `spot_offered`, verifies **AC-21**, **AC-23**
- Game edits: raising the limit by 2 makes 2 offers; lowering it withdraws or moves an offer on a closed spot; an offer held until 08:00 is made again when kickoff moves to 07:00; a new field or price at night shows in the 08:00 offer message; removing someone with an offer ends it even when another spot is free; a cancel closes the queue and tells everyone once, verifies **AC-4**, **AC-20**, **AC-22**
- Auth: a player calling an admin wrapper, a helper without `bookings`, and a helper saving the settings all get `not_allowed`; a visitor's page data holds no names, and on a full game with an empty queue they still get the Join button, verifies **AC-3**, **AC-17**, **AC-25**, **AC-27**
- Merge and undo merge, with both people waiting in one game, with one booked, and while a fill runs, verifies **AC-26**
- Playwright at three sizes: join by button, drag and keyboard, take an offer, say no, reorder by buttons, verifies **AC-18**, **AC-27**, **AC-28**

## Build plan

Tracer Bullet: first one thin real thread, join, a spot frees, take the offer in the app. Then thicken. Spec 0009 is finished and merged first.

1. [x] **Thread: join, offer, take it in the app.** Migration: both tables, `spots.freed_at`, the `clubs` columns, `app.offer_expiry`, `app.fill_waitlist` (offers, no rush yet), `app.withdraw_offer`, `app.book_person`, the join and leave wrappers, the hooks in `book_spot`, `leave_game` and `move_my_booking`, the `waitlist_offer` notice (in app and in log mode) with a seed template. `getGame` additions, `WaitlistPanel` with Join and Leave, `OfferPanel`, the offered spot states. Satisfies **AC-1**, **AC-2**, **AC-5**, **AC-6**, **AC-8**, **AC-16**
2. [x] **Every way a spot opens, and passing on.** `app.try_lock_game` and `app.waitlist_sweep` in the tick, lapse and undelivered, the hooks in `admin_remove_booking`, `admin_move_booking`, `admin_add_booking`, `expire_hold`, `update_game`, `undo_activity`, `cancel_game`, the rush window, waiting people in `game_changed` and `game_cancelled`, `waitlist_withdrawn` and `waitlist_not_filled`. Satisfies **AC-4**, **AC-7**, **AC-9**, **AC-10**, **AC-11**, **AC-22**, **AC-23**, **AC-29**
3. [x] **Yes and No in WhatsApp.** The button templates, `app.answer_waitlist` and its wrapper, the inbound route, the replies, `p_answered` in `app.notify`. Satisfies **AC-12**, **AC-13**, **AC-14**, **AC-15**
4. [x] **Owner tools.** `app.find_or_add_player`, the three admin wrappers, `expected_offer_id` and its confirm, `WaitlistManager`, `waitlist_removed` with its undo, the settings group. Satisfies **AC-17**, **AC-18**, **AC-19**, **AC-20**, **AC-21**, **AC-24**, **AC-25**
5. [x] **Close the surface.** Drag and keyboard onto the panel, the sign in return, the games list chips, the merge repoint, error names (`spot_offered`, `spot_free`, `already_waiting`, `not_waiting`, `spot_gone`) with messages, activity shapes and sentences, `RECORDED_WRAPPERS`, `pnpm db:types`, `pnpm db:advisors` clean, `docs/setup/whatsapp-templates.md`, the accessibility and size sweep. Satisfies **AC-3**, **AC-26**, **AC-27**, **AC-28**

## Consequences

**Positive**:
- A dropout is replaced without the owner, often without anyone opening the app.
- One function decides every freed spot, so a later feature that frees one (late cancels, guests) only calls it.
- The button webhook can carry later yes or no questions, such as team availability (feature 18).

**Negative / tradeoffs**:
- Most booking functions are recreated once more, so each must start from its latest migration, and the booking tests must all pass again.
- A quiet queue is slow: five people who ignore offers hold a spot for five hours. The rush window is the safety net.
- A held spot can look empty but not be bookable, which newcomers may find odd. "Offered" explains it.
- Rush messages can wake people at night, by choice.
- Each offer and rush message costs a WhatsApp message, and a long queue in the rush window sends many at once.
- The tick locks each game with a queue and a free spot once a minute. That is a few milliseconds at club size. A game that is busy at that moment waits one more minute.
- A yes can succeed while the answer fails to arrive. The booking still shows in the app and the failure shows on the Messages screen.

**Neutral**:
- With no phone, a walk up on the waitlist never moves by itself. The owner books them by hand.
- A managed player's booking accepted by the responsible person counts as booked by that person, so a rejected receipt does not restart its hold (spec 0008 AC-35).
- The auto reply in spec 0009 stays the answer to any typed message, a typed "yes" included.

## Follow-up

- [ ] Now: create the five templates and submit them to Meta. Check whether Meta classes them as utility.
- [ ] Check the spec 0009 templates before they are submitted: several bodies in `docs/setup/whatsapp-templates.md` end with a variable, which Twilio's docs say WhatsApp rejects.
- [ ] Confirm on a real phone that a tap on a template button accepts a free form reply and that the TwiML `statusCallback` reports back. Both are assumed here.
- [ ] Feature 11: put the late rule in the offer's leaving sentence once a cancel cutoff exists, call `app.fill_waitlist` from "I can't come", and move the last people to book to the top of the queue when spots are cut (`position` below the current lowest).
- [ ] Feature 12: guests wait as their own places behind the host. Decide how a host answers for a guest's place.
- [ ] Feature 13: blocking or removing a member should end their waiting places.
- [ ] Owner check: 1 hour, 6 hours, and rush messages at night.
