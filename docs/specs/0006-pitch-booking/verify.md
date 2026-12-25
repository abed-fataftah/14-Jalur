# Verify: Pitch booking · spec 0006 · updated 2026-12-25
_Steps derived from spec 0006 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

## UI / manual
- [x] As a visitor, open `/g/<id>` → pitch, price, time, place and open spots show; taken spots are blank; list shows "Playing {n} of {limit}" and "Sign in to see who is playing." → AC-1
- [x] As an active member, open the same game → names on taken cards, your card has the white edge, your row reads "{name} (you)"; teams line and formation line show; an empty game says "Nobody yet. Be the first." → AC-1
- [x] Tap an open spot → it becomes the target and the button reads "Book this spot"; press it → card at 55% with "Saving your spot…", then "You're in", the gold sweep and the chip → AC-2, AC-9
- [x] Press "Book a spot" with no spot chosen → lands on the lowest open spot of your favourite position, else the lowest open spot → AC-3
- [x] With positions matter on and kickoff further than the keeper hours away, keeper spots are drawn locked and the "Keeper spots are for keepers until {weekday} {time}" line shows; as a non keeper, booking one is refused → AC-4
- [x] Drag your card from the dock (phone) or the panel (laptop) onto an open spot → books; drag it on the pitch to another spot → moves, same booking; drop outside → "Dropped outside a spot. Your card went back." → AC-5, AC-18
- [x] Move spot, then tap an open spot → moved; moving onto your own spot changes nothing → AC-5
- [x] Leave game → confirm "Leave this game?" (dialog from 768, drawer below) → spot opens, card back in the dock → AC-6
- [x] Two browsers book the same spot at once → one saves, the other sees "That spot just went. Pick another." and the pitch refreshes → AC-7
- [x] Turn off the network, book → card at 80% with the danger edge, "Not saved…" and Retry; turn it on, Retry → one booking only → AC-8, AC-9
- [x] A full game shows "Full" on the tile and a disabled "Full" button; a started game says "This game has started. Booking is closed."; a cancelled game with your booking shows "You're in" read only → AC-9
- [x] As a visitor tap slot 5 → `/sign-in?next=/g/<id>&spot=5`; sign in → booked on 5 and `spot` is gone from the address; reload books nothing → AC-10
- [x] Keep a second (visitor) window open; book or leave in the first → the second updates within about 2 seconds without a reload, live dot shows "Live" (and "Reconnecting…" while offline) → AC-11
- [x] As the owner open `/admin/games/<id>` → "{n} of {limit} booked", list in slot order with Walk-up tag, last 4 digits and role; a helper with only `bookings` sees the tools but not Edit or Cancel → AC-12
- [x] Add a player: pick from the search (name or last 4 digits); add a new walk-up with no phone; add a walk-up typed with an existing player's phone → "This number is {name}" and that person is booked → AC-13
- [x] Drag a card onto a taken card → "Swap {a} and {b}?" → both trade spots; Move in the list opens the open spots sheet → AC-14
- [x] Remove a player → confirm "Remove {name}?" → spot opens; works after kickoff, refused after the end → AC-15
- [x] Keyboard: focus your card, Space picks up, arrows step through takeable spots (announced), Space drops, Escape cancels; every target ≥ 44 px; axe clean at 390, 820 and 1366 → AC-18

## Commands
- [x] `pnpm test` → all pass, including the spec 0005 game tests with `keepers_open_hours` → AC-17, AC-19
- [x] `pnpm db:types` then `git diff src/lib/database.types.ts` → no diff → AC-19
- [x] `pnpm db:advisors` → no issues → AC-19
- [x] Call `api.book_spot` / `move_my_booking` / `leave_game` / `admin_*` as a visitor → `not_signed_in`; the admin wrappers as a player → `not_allowed` → AC-16

## Value sources (one step each)
- [x] Charge amount: set `spots.price_sen` on one spot → booking there charges the spot price, elsewhere the game price; edit the game price → later bookings charge the new price, earlier ones unchanged; `games.version` unchanged by bookings → AC-2, AC-17
- [x] Charge payer: admin adds a managed player whose account holder has no member row → `payer_not_a_member`, nothing written → AC-13
- [x] Reversal reason: leave writes `booking_left`, remove writes `booking_removed`; money already allocated becomes credit → AC-6, AC-15
- [x] Keeper hold time: set `keepers_open_hours` to 0 → no spots held; to 72 → held until 72 hours before; check the shown time is in club time (Asia/Kuala_Lumpur), not the browser's → AC-4
- [x] Started and ended: move `starts_at` to 1 minute ago → player writes `game_started`, admin writes still work; past start plus length → `game_ended` → AC-9, AC-13
- [x] Names: a blocked member and a visitor see blank cards; an active member sees `club_members.display_name` → AC-1, AC-16
- [x] Walk-up name and phone: name is trimmed and stored as both `full_name` and `display_name`; phone is E.164 and checked against `clubs.allowed_phone_countries` → AC-13
- [x] Request id: send the same `request_id` twice → one booking, one charge; Retry after a failure runs again → AC-8
- [x] `spot` after sign in: `?spot=0`, `?spot=abc` and a slot above the limit are ignored → AC-10

## Acceptance-criteria coverage
- AC-1 … UI 1–2, value Names · AC-2 … UI 3, value Charge · AC-3 … UI 4 · AC-4 … UI 5, value Keeper · AC-5 … UI 6–7 · AC-6 … UI 8, value Reversal · AC-7 … UI 9 · AC-8 … UI 10, value Request id · AC-9 … UI 3, 10, 11, value Started · AC-10 … UI 12, value spot · AC-11 … UI 13 · AC-12 … UI 14 · AC-13 … UI 15, values Payer, Walk-up · AC-14 … UI 16 · AC-15 … UI 17 · AC-16 … Commands 4, value Names · AC-17 … value Charge · AC-18 … UI 6, 18 · AC-19 … Commands 1–3
