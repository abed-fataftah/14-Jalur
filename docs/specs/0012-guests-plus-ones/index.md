# 0012. Guests and plus ones

**Date**: 2026-12-30
**Status**: Proposed

## Summary

A booked or waiting player (the *host*) can bring friends who have no account, up to a number the owner sets (2 to start). Each guest is a saved name under the host that takes a real spot or waits in the queue behind the host, while every charge for them goes to the host. A guest's late drop or no show is marked on the guest and paid by the host, and when a guest later signs up, the host proposes "this is Zul" and the new player confirms, which moves Zul's past games onto their account. Almost everything reuses what exists: guests are ordinary `people` rows with a responsible person, so booking, waitlist, money and messages already know how to treat them.

## Requirements

**User stories**:
- As a host, I want to add "me plus two" in one step, so my friends get spots without texting the owner.
- As a host, I want to pick last week's guests again from a list, so I type their names once.
- As a host, I want to answer for my guest's waitlist offer, since my friend has no account.
- As a host, I want to be asked whether my guests leave with me, so a friend who still wants to play keeps their spot.
- As the owner, I want guests' money to stay with the host and their attendance marked on their own, so I know who owes and who turned up.
- As a former guest who signed up, I want my old games on my card, and only after I say they were mine.

**Terms**:
- *Host*: the guest's responsible person (`people.responsible_person_id`). Only a person with an `active` member row of kind `account` and no responsible person of their own can be a host (the one level rule of spec 0002 already stops managed players and guests).
- *Guest booking*: a booking with `host_person_id` set (AC-4). It stays a guest booking in the records for good, also after a link.
- *Live guest*: a person whose member kind is still `guest` and whose responsible person is the host. Only a live guest's booking or place is the host's to move, remove, tick or count; a linked person's upcoming booking is their own.
- *Guest limit*: `games.guests_per_host` of the game.
- *Guests of a host in a game*: the active bookings of the host's live guests, plus the waiting places of the host's live guests.
- *Takeable*, *free time*, *late drop*, *live charge*: as in specs 0010 and 0011.

**Acceptance criteria**:

*Setting*
- **AC-1**: `clubs.guests_per_host` (2 by default, 0 to 5) fills new games. Only the owner changes it, in a "Guests" group on `/admin/settings/payments`. The game form shows "Guests per player" and changes it for one game, or for the weekly series under the existing "This and every later week" choice. 0 turns guests off for that game. Changing the club number changes no existing game or series. Lowering a game's number keeps guests already added and refuses only new ones.

*Adding guests*
- **AC-2**: A host who holds an active booking or a waiting place in an open game before kickoff sees "Bring a guest" when the game's limit is above 0. The dialog lists their saved guests that are not hidden and not already in this game, to tick, and fields for new names (1 to 40 characters after trimming), up to the number they have left. A typed name equal, ignoring capitals, to one of their own guests (hidden ones included) uses that guest and unhides them, so the list never doubles (when several match, the oldest). The same name twice in one save is `invalid_input`. Refusals: `not_allowed` (the caller is not an `account` member with no responsible person), `guests_off` (limit 0), `guest_limit` (guests of the host in this game plus the new ones above the limit), `not_booked` (the host is neither booked nor waiting), `payment_overdue` (the host is blocked for unpaid money, spec 0008 AC-38), `member_blocked`, `game_started`, `game_not_open`, `guest_not_found` (a ticked person who is not this host's guest, or is merged), `already_booked` or `already_waiting` (a ticked guest already in the game).
- **AC-3**: One save adds them all. When the host is booked, each guest in the order chosen takes a takeable spot while one is left (the spec 0006 AC-3 pick with position `any`, so never a held keeper spot or an offered spot), and the rest join the end of the waitlist in that order. When the host is only waiting, every guest joins the waitlist. Before saving, the dialog says who gets a spot and who waits ("Zul gets a spot. Amir joins the waitlist."). The save carries the number of guests the dialog expected to wait; when the real split differs at save time it is refused with `guest_spots_changed` and the dialog shows the new split.
- **AC-4**: Each guest booking is a normal booking: `person_id` = the guest, `booked_by_person_id` and `host_person_id` = the host, a charge at the spot's price whose payer is the host (`app.payer_for`), its own `free_until` from `app.free_until_for` for the guest (spec 0011 AC-2), and on a pay first game its own hold (spec 0008 AC-31). Paying works as today: one receipt or one cash entry can cover the host and the guests.
- **AC-5**: A new guest is one `people` row (`full_name` = the name, `responsible_person_id` = the host, no phone, no sign in) and one `club_members` row (`guest`, `player`, `active`, `display_name` = the name; repeats allowed, spec 0002 AC-13).
- **AC-6**: The host can also place one guest on a chosen spot: tapping an open spot shows "Book this spot" (for themself, when not booked) and "Book for a guest" (their saved guests that fit, their guests waiting in this game, and "New guest"). That is the same save with one guest and a `slot_no`, under the spot rules of spec 0006 (`spot_taken`, `spot_not_found`, `spot_offered`, `keeper_spot_held` with position `any`). A waiting guest booked this way has their place ended as `booked` (spec 0010 AC-16), so a guest can be booked in the app in the rush window or after offers ran out. A `slot_no` while the host holds no booking is refused with `not_booked`.
- **AC-7**: Before kickoff the host can move a booked guest to another open spot by drag, by "Move spot" then tap, or by keyboard (spec 0006 AC-5 rules, with position `any`), and remove a guest's booking. Removing in the guest's free time is free; after it, it is the guest's late drop under spec 0011 (the dialog says what the host will owe, and `cutoff_passed` opens the late dialog when free time ended while it was open). The host can take a guest off the waitlist at any time before kickoff. Only the host and admins act on a guest. A host blocked for unpaid money (or a blocked member) can still remove guests; moving follows the same member check as moving their own booking.

*On the pitch*
- **AC-8**: To a signed in person with an `active` member row, a guest's card and list row show the guest's display name and a small "{host}'s guest" line. Visitors see a blank taken card, as for anyone. The host sees their own guests' cards as movable.

*Waitlist*
- **AC-9**: A guest's waiting place is eligible for an offer or a rush message (spec 0010 AC-4, AC-10) only while the host holds an active booking in that game. Until then it is skipped and keeps its place. When the host leaves the waitlist, says no to an offer, is removed from the waitlist, or their booking ends while they are not waiting, every waiting place of their guests in that game ends as `left` in the same transaction, with no message (the host's own dialog or message already says it). A live offer for a guest whose host no longer holds an active booking (for example the host was moved to the waitlist by a spot cut) is withdrawn and the guest keeps their place while the host still waits. When spots are cut (spec 0011 AC-20) and a guest whose host is not booked or waiting would move to the waitlist, the guest's booking ends as removed with the `booking_removed` message to the host instead, and no waiting place is made. An admin override (AC-21) is the one way a guest is seated without their host booked.
- **AC-10**: An offer for a guest goes to the host, worded "A spot is free for {guest}" (the existing `waitlist_offer` template, routed by spec 0009 AC-15), with the same Yes and No buttons; spec 0010 already accepts a tap from the responsible person. In the app the host sees one offer panel per offer ("A spot is free for Zul", "Take the spot", "No thanks"). Yes books the guest with the host as actor and payer. No ends the guest's place as `passed`. A Yes when the host is no longer booked gets `cannot_book`. "Take the spot" in the app checks, in this order: the entry is a waiting place of the caller's live guest (`guest_not_found`), the game is open and not started (`game_not_open`, `game_started`), the host is booked (`cannot_book`), the host is not blocked for unpaid money (`payment_overdue`), the entry has a live offer (`spot_offered` when it ended), and the guest may take that spot.

*Host leaving and hand over*
- **AC-11**: When a host with guests leaves a game they booked (free or late), the dialog lists each booked guest with a tick, all ticked, and says the guests' waiting places end. Ticked guests' bookings end in the same save, each free or late by its own free time, and the dialog shows what the host will owe for each late one. Unticked guests stay booked and the host still pays for them. While not booked or waiting, the host can not add guests but can still move and remove the ones who stayed.
- **AC-12**: Only the host's own booking can be handed over (spec 0011 AC-25). A guest can not be chosen as the friend (`not_a_member`; the member search lists `account` members only). When a host hands their spot over, their booked guests stay and the host still pays for them; their waiting guests end by AC-9.
- **AC-13**: An admin removing a host removes only the host. The confirm names the guests who stay booked, and the host's waiting guests end by AC-9.

*Late drops, no shows and records*
- **AC-14**: Spec 0011's late rules apply to each guest booking on its own, and what is owed lands on the host. A guest booking counts as a refill for an earlier late drop like any booking (spec 0011 AC-6), and "coming back" (spec 0011 AC-7) is judged per guest. Admins mark no shows, let off and take marks off guest bookings as for anyone, with the `payments` check made over the host (the payer), so a host never lets off their own guest.
- **AC-15**: A guest's no show or late drop is marked on the guest's booking. The owner's player page for the guest shows the guest's own counts (spec 0011 AC-13). The host's player page adds a "Their guests" group with the no shows and late drops of bookings whose `host_person_id` is the host, apart from the host's own counts, which never include them. The host's `/me` shows the same group as "Your guests". Who else may see it follows spec 0011 AC-14.

*Messages*
- **AC-16**: Each guest save sends one `guests_added` message to the host naming who got a spot and who waits, with the total price of the guests who got spots and the earliest free until time; each part is one sentence variable with a fallback ("Nobody waits.", "No spot yet, they wait behind you.", no free time line on a free game), so no variable is ever empty. Each guest booking still gets its `booking_received` notice in the app only (no WhatsApp), and it never reads "booked by the club" when the booker is the guest's payer. For `game_reminder`, `game_changed` and `game_cancelled`, a notice about a guest is kept in the app only (no WhatsApp) when the host, at that moment, holds their own active booking in that game (for change and cancel, a booking or a waiting place); otherwise it goes to the host "for {guest}". Offers, admin removals and moves, no show, refill and hold messages about a guest go to the host "for {guest}" as spec 0009 routes them today.

*My guests and linking*
- **AC-17**: `/me` has a "My guests" section listing the host's guests (hidden ones under "Hidden") with games played. The host can rename a guest (1 to 40 characters; a name another of their guests already uses, ignoring capitals, is `invalid_input`), hide them (they leave the Bring a guest list and keep all their games) and unhide them.
- **AC-18**: On a guest, "Has an account now" lets the host search the club's `active` and `blocked` members of kind `account` by name (not themself; any role, helpers and the owner included). Saving makes one waiting link request (`link_waiting` when one already waits for that guest). It is refused with `link_declined` when that member already said No for that guest, and with `merge_booking_clash` (naming the game) when the guest and the member both hold an active booking in an upcoming game that is not cancelled. The member gets `guest_link_asked` (WhatsApp and in the app) and a panel on `/me`: "{host} says you played as {guest} in {n} games. Is that you?" with "Yes, that was me" and "No". The host sees "Waiting for {name}" and can take the request back.
- **AC-19**: "Yes" merges the guest into the member's record in one transaction, through the merge of spec 0004 with the answering member as actor: the guest's bookings, waiting places and marks move to the member, every charge keeps its payer (the host keeps old debts and credit, spec 0002 AC-12), and the request becomes `accepted` with the merge stored on it. New money on a moved upcoming booking (a later price change, a new charge) is the member's, since `app.payer_for` now gives the member. A helper's record can be the kept one on this path. It is refused with `merge_booking_clash` when both hold an active booking in the same upcoming game that is not cancelled (bookings in cancelled or finished games are ignored by this check), and the panel names that game. "No" makes it `declined`, and the host gets `guest_link_answered` in the app only. A waiting request ends as `ended` when the guest or the member is merged, removed, or the member stops being of kind `account`, by any other path.
- **AC-20**: The owner can undo an accepted link with the existing undo merge (spec 0004), which puts the guest back under the host; the request stays `accepted` as history. The owner's own merge still works on guests as before.

*Owner view*
- **AC-21**: On `/admin/games/[gameId]` a guest's booking and waiting row show "Guest of {host}". Move, swap, remove, no show, let off and the queue tools work on guests as on anyone. An admin can pick a saved guest in the existing Add a player, Add to waitlist and Book in now dialogs as an override: no host booking needed, no limit, `host_person_id` set, the host still pays. A guest place whose host is not booked shows "Waiting for host" in the queue states (after "Offered until"). A new "Guest of…" option in Add a player waits for feature 27.

*Across the feature*
- **AC-22**: Every write is one activity row. Adding guests and the link answers can not be undone (the host removes a guest instead; the owner undoes a link by undo merge). Removing a guest's booking is a `booking_ended` row, undoable as any leave (spec 0011 AC-28). A host's leave that ends guests is the one exception to one row per save: it writes one `booking_ended` row for the host and one per ticked guest, each undoable on its own, and returns the host's `activity_id`.
- **AC-23**: A merge of a host moves their guests with them (spec 0004 already repoints `responsible_person_id`). `bookings.host_person_id` and the three person columns of `guest_links` join the repoint list in `app.merge_people` and `app.undo_merge`.
- **AC-24**: Every new screen, dialog and state updates live (`game:<id>`), works by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes (WCAG AA), and takes its text from `messages/en.json`.

## Decision

**Chosen option**: Option 1: guests are their own people, booked and queued by the host through the existing paths.

A guest is a saved `people` row under the host. One `app.add_guests` function books what fits and queues the rest, every other rule (spots, money, late rules, waitlist, messages) runs on the guest's own booking or place, and linking is the spec 0004 merge, started by the host and confirmed by the new player.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `twilio-whatsapp-send-message` (`twilio/ai`, `.claude/skills/twilio-whatsapp-send-message/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vercel-composition-patterns` (`vercel-labs/agent-skills`, `.claude/skills/vercel-composition-patterns/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

| Table | Column | Type and rule |
|---|---|---|
| `clubs` | `guests_per_host` | integer, not null, default 2, 0 to 5 |
| `games`, `game_series` | `guests_per_host` | integer, not null, default 2, 0 to 5. Joins `app.game_columns()`, copied by `app.series_from_game` and `app.open_series_games`, set from the club on a new game |
| `club_members` | `hidden_at` | timestamptz, null. Only on kind `guest` (check) |
| `bookings` | `host_person_id` | uuid, null, FK `people`. Set by `app.place_booking` (every booking path) to the guest's responsible person when the booked person has one and their member kind is `guest`. An undo that puts a booking back copies it from the old booking, as it copies `free_until`. Never changed afterwards except by merge repointing, and a merge that would leave it equal to `person_id` clears it (recorded in `moved`, so undo puts it back). Partial index `(game_id, host_person_id) where host_person_id is not null and status = 'active'` and `(host_person_id) where host_person_id is not null` |

**`guest_links`** (new, one row per request, kept for good)

| Column | Type | Rule |
|---|---|---|
| `id` | uuid PK | |
| `club_id` | uuid FK, not null | |
| `guest_person_id` | uuid FK `people`, not null | the guest |
| `host_person_id` | uuid FK `people`, not null | who asked |
| `account_person_id` | uuid FK `people`, not null | who is asked; differs from the guest and the host |
| `status` | text, not null, default `waiting` | `waiting`, `accepted`, `declined`, `withdrawn`, `ended` |
| `merge_id` | uuid FK `person_merges`, null | set exactly when `accepted` |
| `created_at`, `ended_at` | timestamptz | `ended_at` set exactly when not `waiting` |

Unique `(guest_person_id) where status = 'waiting'`. Index `(account_person_id) where status = 'waiting'`, and one on each foreign key. RLS on, all revoked from `anon` and `authenticated`.

**Unchanged and reused**: a guest's `people` row (responsible person = host, no phone) and `club_members` row (kind `guest`) as spec 0002 defines; `waitlist_entries` (a guest's place has `person_id` = guest, `added_by_person_id` = host); `charges` (payer through `app.payer_for`).

**Merges**: `bookings.host_person_id`, `guest_links.host_person_id` and `guest_links.account_person_id` join the repoint list in `app.merge_people` and `app.undo_merge`, and `guest_links` joins the table list `app.undo_merge` may touch. `guest_links.guest_person_id` is history and is never repointed (a link's own merge would otherwise make it equal the account).

**Relationships**: host `people` 1:N guest `people` (existing); `people` 1:N `bookings` as host; `people` 1:N `guest_links` three ways; `guest_links` 0..1 `person_merges`.

### State transitions

- **Guest booking**: the same as any booking (spec 0006, 0011). Ending it through the host or an admin follows `app.drop_booking`.
- **Guest waiting place**: the same as any place (spec 0010), plus `waiting` to `left` when the host's last hold on the game goes (AC-9).
- **Guest record**: visible, or hidden (`hidden_at`). Hiding is undone by unhiding or by typing the name again. A linked guest becomes `merged` (spec 0004) and leaves the list.
- **Link request**: `waiting` to `accepted`, `declined`, `withdrawn` (host took it back) or `ended` (AC-19). All final.

### The functions that matter

Each existing function is recreated from its latest definition in `supabase/migrations/` (spec 0007 rule).

**`app.add_guests(actor, request_id, game_id, guests jsonb, slot_no, expect_waiting)`**. `guests` is a list of `{person_id}` or `{name}`. Order:
1. Request lookup, `app.lock_game`, `app.require_bookable_member(actor)`, the actor's member kind is `account` and they have no responsible person (`not_allowed`), `game_not_open`, `game_started`, `app.is_pay_blocked(club, actor)` gives `payment_overdue`. Then a transaction advisory lock on the host (`pg_advisory_xact_lock` on a key from the host's id), so two saves in different games can't both make the same new name.
2. The host must hold an active booking or a waiting place in the game (`not_booked`); a `slot_no` needs an active booking (`not_booked`). Limit: `guests_off` when 0, else `guest_limit` when the guests of the host in this game plus the list are above it.
3. Resolve each item: a `person_id` must resolve (`app.resolve_person`) to a person whose `responsible_person_id` is the actor with a `guest` member row in the club that is `active` (`guest_not_found`); a name is trimmed (1 to 40, `invalid_input`) and matched, ignoring capitals, against the actor's guests (hidden ones too), else a new `people` and `club_members` row is made. Matched hidden guests get `hidden_at = null`. Each must hold no active booking (`already_booked`). A waiting place in the game is refused with `already_waiting`, except with a `slot_no`, which books the waiting guest and ends the place as `booked`. Two items naming the same guest are `invalid_input`.
4. Split: host booked, a `slot_no` given (one guest only, `invalid_input` otherwise): the spot checks of spec 0006 with position `any`. Host booked, no slot: each guest in order takes the spec 0006 AC-3 pick with position `any` among takeable spots, until none is left. Host only waiting: nobody gets a spot. When the number left to wait differs from `expect_waiting`, raise `guest_spots_changed` with the real split in the detail.
5. Write: each booking through `app.book_person` with the actor as booker (through `app.place_booking` it sets `host_person_id`, the charge, `free_until`, the hold, and ends a waiting place as booked), with `p_record false` (no activity row of its own) and `p_received_in_app_only true`. Each waiting guest gets a `waitlist_entries` row at the end, `added_by_person_id` = actor, in order.
6. `app.record_activity` (`guests_added`), `app.notify` one `guests_added` to the actor, `app.fill_waitlist`, `app.save_request`.

**`app.guest_waiting_eligible(entry)`** (`stable`): true when the entry's person has no responsible person, or is not of kind `guest`, or the responsible person holds an active booking in the entry's game. `app.fill_waitlist` (the offer and rush steps, and step 2, where a live offer that fails it is withdrawn with `tell` true and `may_move` false while the place stays), `app.answer_waitlist` (Yes gives `cannot_book` when false) and `app.withdraw_offer`'s move step add it to *eligible*.

**Ending guests' places** is a new first step of `app.fill_waitlist`, before its "nothing waiting" early return: for each waiting place of a live guest whose host holds neither an active booking nor a waiting place in the game, end it as `left` (its live offer `withdrawn` with `tell` and `may_move` false). Every function that can end a host's booking or place already calls the fill under the game lock, so no caller changes, and later callers (feature 13) are covered too.

**Spots cut** (`app.update_game`, spec 0011 AC-20): a booking to move whose person is a live guest whose host is not among the remaining active bookings and has no waiting place ends as `removed` with `booking_removed` to the host, and gets no waiting place.

**`app.restart_proof_holds`** (spec 0008 AC-35): also restarts a booking whose `booked_by_person_id` resolves to its `host_person_id`. Recreated with its callers.

**`app.notify_booking_received`**: "booked by the club" only when the actor is neither the person nor `app.payer_for(person)`.

**`app.leave_game`** gains `p_guest_booking_ids uuid[]` (default empty): each must be an active booking in the game of a live guest of the actor (`guest_not_found`). It records one `booking_ended` row for the host and one per guest (the AC-22 exception). The host's booking and each listed guest booking end through `app.drop_booking`, late or not by each one's own `free_until`. `cutoff_passed` is raised when any of them would be late and `p_accept_late` is false. Returns `owes_sen` as the total and a per guest list.

**Guest writes by the host** (`app.move_guest`, `app.remove_guest`): read the booking or place, `app.lock_game`, read again `for update`; it must belong to a guest whose responsible person is the actor (`guest_not_found`, also for an ended one, so ids can't be probed). Move runs the `app.move_my_booking` body for that booking, with position `any`. Remove of a booking runs `app.drop_booking` with `p_accept_late`; remove of a place ends it as `left`. Both refuse `game_started` from kickoff.

**`app.book_person`** gains `p_record boolean default true` (false skips its own `booking_placed` row) and `p_received_in_app_only boolean default false`. **`app.place_booking`** sets `host_person_id` and gains `p_host_person_id` for undo.

**`app.take_guest_offer(actor, request_id, entry_id)`**: lock the game, then the checks of AC-10 in that order, then `app.book_person` on the offered spot with `p_record false`, one `booking_placed` row with `after.from_waitlist`, the fill.

**`app.offer_spot`**: refuses a friend whose member kind is not `account` with `not_a_member`.

**`app.link_guest_answer(actor, request_id, link_id, accept)`**: read the link without a lock; it must be `waiting` and the actor its `account_person_id` (`link_ended` otherwise). Yes: take the locks in the merge's order (every open game where either person has a waiting place, in id order, then the phone and people locks), then lock the link `for update` and read it again (`link_ended` when it changed). Run `app.merge_core(actor, club, loser = guest, winner = account, p_allow_helper_winner true)`: the repoint and identity steps of `app.merge_people` (spec 0004 steps 4 onward) plus the step 2 refusals, except that a helper may be the kept record and the booking clash ignores cancelled and finished games. `merge_core` records no activity, saves no request and fills no queue; it returns `merge_id` and the games to fill. The caller sets `accepted` and `merge_id`, records one `guest_link_answered` row, fills each game, then saves the request. No: `declined`, notify the host in the app only. `app.merge_people` becomes its permission checks (step 3 included) plus `merge_core` plus its own record, fill and save, with no change in behaviour. Every merge and removal ends waiting link requests that name the loser or the removed person as `ended`.

**`app.ask_guest_link`**: refuses `link_declined` when a `declined` row exists for the same guest and member (after `app.resolve_person`), and runs the booking clash check of `merge_core` up front.

**`app.notice_sweep`** (reminders) and **`app.notify_game_changed`, `app.notify_game_cancelled`**: a notice whose `about_person_id` is a live guest is written with `p_in_app_only true` (spec 0011) when the host holds their own active booking in that game at that moment (for change and cancel, an active booking or a waiting place). Decided from state, never from other notice rows.

**`app.player_record`** gains, for a host, `guests: {no_shows, late_drops}` over bookings with `host_person_id` = the person, with the same periods and lists as spec 0011 AC-13.

### API surface

New folder `src/features/guests/` (`actions.ts`, `queries.ts`, `schemas.ts`, `components/`). Every wrapper is `security invoker`, granted to `authenticated`, checks `app.session_alive()` first, takes a `request_id`, records one activity row and joins `RECORDED_WRAPPERS`.

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `addGuests` | `api.add_guests` | `game_id` (req), `guests` (1 to 5 of `{person_id}` or `{name}`), `slot_no` (opt, one guest only), `expect_waiting` (req) | `booked` (person, slot), `waiting` (person, rank), `activity_id` | the host | `not_allowed`, `guests_off`, `guest_limit`, `not_booked`, `guest_spots_changed`, `guest_not_found`, `already_booked`, `already_waiting`, `payment_overdue`, `member_blocked`, `game_started`, `game_not_open`, `spot_taken`, `spot_offered`, `spot_not_found`, `keeper_spot_held`, `invalid_input` |
| `moveGuest` | `api.move_guest` | `booking_id`, `slot_no` | `slot_no`, `activity_id` | the host | `guest_not_found`, `game_started`, `spot_taken`, `spot_offered`, `spot_not_found`, `keeper_spot_held` |
| `removeGuest` | `api.remove_guest` | `booking_id` or `entry_id` (one), `accept_late` | `late`, `owes_sen`, `activity_id` | the host | `guest_not_found`, `cutoff_passed`, `game_started` |
| `leaveGame` (changed) | `api.leave_game` | adds `guest_booking_ids` | adds `guests` (booking, late, owes) | own booking | adds `guest_not_found` |
| `takeGuestOffer` | `api.take_guest_offer` (runs `app.book_person` on the offered spot, host as actor) | `entry_id` | `booking_id`, `activity_id` | the host | in AC-10 order: `guest_not_found`, `game_not_open`, `game_started`, `cannot_book`, `payment_overdue`, `spot_offered`, `keeper_spot_held` |
| `renameGuest` | `api.rename_guest` | `person_id`, `name` | `activity_id` | the host | `guest_not_found`, `invalid_input` |
| `hideGuest` | `api.set_guest_hidden` | `person_id`, `hidden` | `activity_id` | the host | `guest_not_found` |
| `askGuestLink` | `api.ask_guest_link` | `guest_person_id`, `account_person_id` | `link_id`, `activity_id` | the host | `guest_not_found`, `link_waiting`, `link_declined`, `merge_booking_clash`, `not_a_member`, `invalid_input` (themself) |
| `withdrawGuestLink` | `api.withdraw_guest_link` | `link_id` | `activity_id` | the host | `link_ended` |
| `answerGuestLink` | `api.answer_guest_link` | `link_id`, `accept` | `merge_id` (yes), `activity_id` | the asked member | `link_ended`, `merge_booking_clash` |
| `saveGuestSettings` | `api.save_guest_settings` | `guests_per_host` | `activity_id` | owner | `not_allowed`, `invalid_input` |
| `createGame`, `updateGame` (changed) | `api.create_game`, `api.update_game` | add `guests_per_host` | | `games` | `invalid_input` (range) |

"No thanks" on a guest's offer is `removeGuest` with the `entry_id`, which ends the place as `passed` when an offer is live. `link_ended` also answers a link that is not yours.

**Reads**:
- `getGame` adds per taken spot `player.hostName` (guests only, active members only) and `player.isMyGuest`; for the caller `myGuests` (booked: booking id, name, slot, `freeUntil`, `leaveIsLate`, `lateOwesSen`; waiting: entry id, name, rank, offer), `guestLimit`, `guestsLeft`, `canBringGuests`, and `savedGuests` (not hidden, not in this game: person id, name).
- `getOwnerGame` adds `hostName` on booking and queue rows.
- New: `getMyGuests(caller)`: the caller's guests with games played (active bookings in games not cancelled whose end has passed), hidden flag, and the waiting link request with the member's name. `getGuestLinkRequests(caller)`: requests waiting for the caller, with the host's name, the guest's name and the game count. `searchLinkableMembers(caller, query)`: `active` and `blocked` members of kind `account`, not the caller, display name only.
- `getPlayerRecord`, `getMyRecord` add the `guests` group.

**Activity** (area `bookings` unless noted):

| Action | `before` to `after` | Undoable |
|---|---|---|
| `guests_added` | `{}` to `{booking_ids, entry_ids, new_person_ids}` | no |
| `booking_moved` (existing shape, guest booking) | as spec 0007 | as today |
| `booking_ended` (guest removal; host leave gains `after.guests`) | spec 0011 shape | yes, host only for a leave |
| `waitlist_left` (guest place removed by host) | spec 0010 shape | no |
| `guest_renamed` (area `players`) | `{name}` to `{name}` | no |
| `guest_hidden` (area `players`) | `{hidden}` to `{hidden}` | no |
| `guest_link_asked`, `guest_link_withdrawn`, `guest_link_answered` (area `players`) | `{}` to `{link_id}`, plus `accepted` and `merge_id` when answered | no |
| `guest_settings_changed` (area `owner`) | `{guests_per_host}` both sides | no |

### Notices

| Kind | Sent to | Urgent | Checked again at send | `values` |
|---|---|---|---|---|
| `guests_added` | the host | kickoff within 12 h | at least one of those guests still booked or waiting | `starts_at`, `field_name`, `booked_names`, `waiting_names`, `price_sen` (total of the new charges), `free_until` (sentence, as `handover_offered`) |
| `guest_link_asked` | the asked member | no | request still `waiting` | `host_name`, `guest_name`, `games_count` |
| `guest_link_answered` | the host, in the app only | no | | `account_name`, `accepted` |

None can be switched off. Dedupe keys: `guests_added:<activity>`, `guest_link_asked:<link>`, `guest_link_answered:<link>`. The two WhatsApp kinds need templates (body never starts or ends with a variable). Guest offers, rush, removal, move, no show, refill and hold messages use the existing templates, which already open with "for {{1}}".

### Screens

- **Game page**: "Bring a guest" by the main button when `canBringGuests` (`Dialog` from 768, `Drawer` below): saved guest ticks, new name fields, the split line, Save. Tapping an open spot adds "Book for a guest". Guest cards show "{host}'s guest"; the host's own guests are draggable and keyboard movable, with Move spot and Remove on their full card. One `OfferPanel` per live offer the host answers for. The leave dialog lists guests with ticks and per guest late lines.
- **`/me`**: "My guests" (rename, hide, unhide, "Has an account now" with the member search, the waiting request with Take back), the link request panel for the asked member, and "Your guests" in the record.
- **Owner game page**: "Guest of {host}" on rows and in the queue, the host's Remove confirm naming guests who stay.
- **Owner player page**: "Their guests" in the record.
- **Game form**: "Guests per player" (0 to 5, help "0 turns guests off for this game."). **Settings**: the "Guests" group, owner only.
- Events: `guests_added`, `guest_moved`, `guest_removed`, `guest_link_asked`, `guest_link_answered`.

### Value sourcing

| Action | Value | Source |
|---|---|---|
| add, move, remove, link ask | the host | the session's person, never an input |
| add | guest limit | `games.guests_per_host` under the game lock |
| add | guests already in the game | active bookings and waiting places of the host's live guests (member kind `guest`, `responsible_person_id` = host); admin overrides count too |
| add | which guests get spots | takeable spots of spec 0010, spec 0006 AC-3 pick with position `any`, in the order of `guests` |
| add | split shown before saving | `getGame` takeable count and `myGuests`, checked by `expect_waiting` |
| add | reuse of a typed name | `lower(display_name)` of the host's guest member rows |
| guest booking | price, payer | `spots.price_sen` else `games.price_sen`; `app.payer_for(guest)` = the host |
| guest booking | `free_until` | `app.free_until_for(game, guest, now)` |
| guest booking | `host_person_id` | the guest's `responsible_person_id`, read by `app.place_booking`; on undo, the old booking's value |
| waitlist | guest eligible | `app.guest_waiting_eligible`: the host's active booking in the game |
| guest offer | who answers | `responsible_person_id` of the entry's person (spec 0010 inbound rule) |
| leave dialog | each guest late, owes | each guest booking's `free_until`, `app.has_free_hold`, the live charge and `clubs.late_rule` |
| pitch | "{host}'s guest" | `club_members.display_name` of the booking's `host_person_id`, while the booked person's kind is `guest` |
| records | "Their guests" | bookings with `host_person_id` = the person, spec 0011 counting rules |
| My guests | games played | active bookings of the guest in games not cancelled whose end has passed |
| link ask | who can be picked | `club_members` kind `account`, status `active` or `blocked`, not the host |
| link panel | games count | the guest's bookings counted as above |
| link yes | what moves, money | `app.merge_core`; charges keep `payer_person_id` |
| `guests_added` message | names, total, free until | the save's guest names, the sum of the new charges, the earliest new `free_until` |
| quiet guest notices | host is there too | the host's own active booking (or waiting place, for change and cancel) in that game at that moment |
| `guests_added` message | fallback sentences | fixed message keys in `messages/en.json` and the template, chosen by whether the lists and `free_until` are empty |
| link answer | games to fill, merge id | returned by `app.merge_core` |
| settings, form | default | `clubs.guests_per_host`; edit loads `games.guests_per_host` |

### Key invariants

- A guest has exactly one host (their responsible person) and no phone or sign in while they are a guest.
- The guests of a host in a game never exceed the game's limit at the moment of adding.
- A guest's waiting place is never offered while the host holds no active booking in that game, and it does not outlive the host's last booking or place in that game.
- Every charge for a guest booking has the host as payer, and linking never moves a charge to another payer.
- `host_person_id` is written once at insert and changes only by merge repointing.
- One waiting link request per guest; a link only merges with the asked member's own Yes; a declined pair is never asked again.
- Only a live guest's booking or place can be moved, removed or ticked by the host.
- Each write records one activity row, except a host's leave with guests (one row per booking ended).
- Lock order stays as spec 0011: series, game, booking and waitlist rows, link row, people rows (merge), money, then notices and jobs.

### Security model

- Hosts act only on their own guests, checked in Postgres by `responsible_person_id` = the session's person; the guest id is never trusted alone, and every miss answers `guest_not_found`, so ids can't be probed.
- A link merges only when the asked member confirms; the host can't pull history onto an account, and a member can't claim a guest without the host asking. The owner can undo it.
- Guests' names show only to active members; visitors get blank cards. No phone is ever stored for a guest.
- A guest's conduct marks are personal data about the guest, readable by the host (they answer for them), the owner and helpers with `bookings` (spec 0011). This falls under Malaysia's PDPA; feature 24 adds guest data and the link step to the privacy notice.
- The host never gets a `payments` power over their own guest (spec 0004 subject rule already refuses it).

### Configuration required

- No new environment variables.
- By hand per environment: the `guests_added` and `guest_link_asked` templates in Twilio Content, approved by Meta, added to `notice_templates`, `docs/setup/whatsapp-templates.md` and `src/lib/notify/templates.ts`, fake ids in `supabase/seed.sql`. Until approved they fail as `template_missing` and show in the app only.

### Critical test scenarios

- Happy path: Sam is booked, brings Zul (new) and Amir (saved) with 3 spots free: two bookings with `host_person_id` Sam, two charges payable by Sam, one `guests_added` message and no `booking_received` per guest; the pitch shows "Sam's guest", verifies **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-8**, **AC-16**
- Split and race: one spot free, two guests: Zul booked, Amir waits; the same save after another player takes the spot gets `guest_spots_changed`, verifies **AC-3**
- Limits: limit 2 with one guest booked and one waiting refuses a third (`guest_limit`); limit 0 gives `guests_off`; lowering the limit keeps both, verifies **AC-1**, **AC-2**
- Typed name "zul" reuses hidden Zul and unhides him; another host's Zul is never reused; a ticked guest of another host gets `guest_not_found`, verifies **AC-2**, **AC-17**
- Waitlist: Sam waits with Zul; one spot opens: Sam is offered it, Zul is skipped and keeps his place; Sam takes it; the next spot is offered "for Zul" to Sam's phone and a WhatsApp Yes from Sam books Zul. Sam says No to his own offer: Zul's place ends `left`, verifies **AC-9**, **AC-10**
- Host leaves late with two guests, one unticked: the host and the ticked guest each late drop by their own free time and Sam owes both; the unticked guest stays and Sam still owes for them; Sam's waiting guest ends, verifies **AC-11**, **AC-14**
- Hand over: Sam hands his spot to Ali; Zul stays booked on Sam's bill; choosing a guest as the friend gives `not_a_member`, verifies **AC-12**
- No show of Zul: Zul's booking marked, Sam owes; Sam's record shows it under "Their guests", not in his own count; Sam can't let Zul off (`own_payment_not_allowed`), verifies **AC-14**, **AC-15**
- Link: Zul signs up as a new player; Sam asks; Zul says Yes: Zul's past and upcoming bookings move to the account, all charges still payable by Sam, Sam's "Their guests" still counts them; the owner undoes the merge and Zul is Sam's guest again. With both booked in one upcoming game the Yes gets `merge_booking_clash`, verifies **AC-18**, **AC-19**, **AC-20**, **AC-15**
- Auth: another player calling `move_guest` on Sam's guest gets `guest_not_found`; a member answering a link not sent to them gets `link_ended`; a helper saving guest settings gets `not_allowed`; a visitor's page data holds no guest names, verifies **AC-7**, **AC-8**, **AC-1**, **AC-19**
- Merge: two hosts merged: guests follow, `host_person_id` repointed, undo puts them back. The owner merges Zul into Sam: `host_person_id` is cleared on Zul's old bookings and Sam's own count is unchanged; undo restores it, verifies **AC-23**, **AC-15**
- Linked friend: after Zul is linked, his upcoming booking is not in Sam's leave ticks, `move_guest` refuses it, and a price rise on it is owed by Zul, verifies **AC-7**, **AC-11**, **AC-19**
- Host loses the spot: spots cut moves Sam to the waitlist while Zul holds an offer: the offer is withdrawn and Zul keeps his place; Sam away and Zul cut gives a removal, no place, verifies **AC-9**
- Rush in the app: in the rush window Sam books his waiting guest by tapping an open spot, verifies **AC-6**
- Holds: a rejected receipt restarts the hold on Sam's guest's booking on a pay first game, verifies **AC-4**
- Links: a helper accepts a link; asking again after a No gives `link_declined`; a clash in a cancelled game does not block, verifies **AC-18**, **AC-19**
- Activity: one guest save writes one activity row; a host's late leave with two guests writes three rows and each guest's late drop undoes alone, verifies **AC-22**
- Playwright at three sizes: Bring a guest, place by tap, drag a guest card, keyboard move, the leave dialog ticks, a guest offer panel, the link panel, verifies **AC-6**, **AC-7**, **AC-24**

## Build plan

Tracer Bullet: one thin real thread first (a booked host adds one new guest who lands on the pitch with the host paying), then one strand at a time. Each step ends with a working app and has its own migration where it touches the schema. Feature 11 is finished first, since this changes the same functions.

1. **Thread: bring one guest.** Migration: `guests_per_host` on `clubs`, `games`, `game_series` (with `app.game_columns`, create and update, series copy), `bookings.host_person_id` with its indexes and the merge repoint, `app.add_guests` with new names and the auto pick only (no waiting yet), `book_person` with `p_notify_received`. `pnpm db:types`. `getGame` guest fields, the Bring a guest dialog with one name, the guest card with "{host}'s guest", paying for host and guest in one receipt. Satisfies **AC-2**, **AC-4**, **AC-5**, **AC-8**
2. **Saved guests and placing.** `club_members.hidden_at`, reuse by name, ticking saved guests, several at once with the split line and `expect_waiting`, "Book for a guest" on a tapped spot, `move_guest` and `remove_guest` (free and late), drag and keyboard on guest cards, `/me` My guests with rename and hide, the game form field and the settings group. Satisfies **AC-1**, **AC-3**, **AC-6**, **AC-7**, **AC-17**
3. **Guests on the waitlist.** Waiting guests in `add_guests`, booking a waiting guest by `slot_no`, `app.guest_waiting_eligible` in the fill (offers, rush, the step 2 recheck) and the WhatsApp answer, the new first fill step that ends guests' places, guest offer panels and `take_guest_offer`, No thanks, the spots cut rule for guests. Satisfies **AC-9**, **AC-10**
4. **Host leaving, hand over, owner view.** `leave_game` with guest ticks, per guest late amounts and one activity row per booking, the leave dialog, `offer_spot` refusing guests, `restart_proof_holds` for guest bookings, the owner's "Guest of" tags, "Waiting for host", the admin override in the existing dialogs and the Remove confirm, no show and let off on guests over the host. Satisfies **AC-11**, **AC-12**, **AC-13**, **AC-14**, **AC-21**
5. **Messages and records.** `guests_added` with its template and fallback sentences, `booking_received` in the app only for guests and the booked by wording, quiet guest copies of reminders, changes and cancels, "Their guests" in `app.player_record` on the owner page and `/me`. Satisfies **AC-15**, **AC-16**
6. **Linking.** `guest_links` with RLS, the merge repoint (host and account columns only) and the `undo_merge` table list, clearing `host_person_id` that equals the person, `app.merge_core` taken out of `app.merge_people` (no record, save or fill inside), the link lock order, the declined pair and clash checks at ask time, the four link wrappers, ending requests on merge and removal, `guest_link_asked` and `guest_link_answered`, the host and member panels on `/me`. Satisfies **AC-18**, **AC-19**, **AC-20**, **AC-23**
7. **Close the surface.** Error names (`guests_off`, `guest_limit`, `guest_not_found`, `guest_spots_changed`, `link_waiting`, `link_ended`, `link_declined`) with messages, activity shapes and sentences, `RECORDED_WRAPPERS`, grants and revokes, `pnpm db:advisors` clean, `pnpm db:types`, `docs/setup/whatsapp-templates.md`, the accessibility and size sweep. Satisfies **AC-22**, **AC-24**

## Consequences

**Positive**:
- "Me plus two" becomes one tap, and the owner no longer types friends' names or chases who pays for whom.
- No new kind of booking, charge or queue place: every rule already written (spots, money, late rules, refills, offers, messages) works on guests unchanged.
- A guest who joins later keeps their history, and only with their own Yes.

**Negative / tradeoffs**:
- A host who leaves but keeps guests pays for people they won't be with at the field. The dialog ticks every guest to go by default to make that a choice, not an accident.
- Guests of a waiting host can sit in the queue for a long time while spots go to people behind them; that is the price of never holding spots open for a group.
- The host gets one WhatsApp message per guest offer, and guest offers cost a message each.
- A host typing a friend under two spellings makes two guests. Rename, hide and the owner's merge fix it.
- Many booking and waitlist functions are recreated again, so their tests must all pass again.
- `bookings.host_person_id` is a stored copy of who brought the guest. It is kept on purpose, because linking clears the guest's responsible link and the records must still count the guest under the host.
- Two more templates wait for Meta's approval per environment.

**Neutral**:
- This narrows spec 0004 AC-16 for one path: a link merge is allowed without the `players` power because both people agreed, and the owner can undo it.
- This changes spec 0010 (guest places are eligible only behind a booked host), spec 0011 AC-25 (a guest can't receive a hand over) and spec 0009 AC-15 (some guest notices are in the app only).
- A guest with no phone was always unreachable on their own; routing to the host is what spec 0009 already does.

## Follow-up

- [ ] Finish feature 11 first (verify notes are still open on this branch). This feature recreates the same functions.
- [ ] Submit the `guests_added` and `guest_link_asked` templates to Meta early.
- [ ] Owner check: 2 guests per player to start, and 0 to 5 as the range.
- [ ] Feature 13: blocking a host should ask about their guests' upcoming bookings like their own.
- [ ] Feature 15: guests get a default level for the team split.
- [ ] Feature 24: add guest data and the link step to the privacy notice.
- [ ] Feature 27: add a host's friend at the field ("Guest of…" in the Add a player dialog) and tick guests "here".
- [ ] Scope: the open owner question "Can guests join the waitlist, and what is the guest limit?" is answered by this spec.
- [ ] `/sync`: add `src/features/guests/` and the guest rules (host first on the waitlist, `host_person_id`) to AGENTS.md.
