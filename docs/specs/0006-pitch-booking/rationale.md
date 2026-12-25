# 0006. Pitch booking: rationale

## Context

Players book weekly social games by messaging the owner, who keeps the list by hand. Feature 7 replaces that with the pitch: the game link shows the field with open positions, and a player puts their card on one. It is the heart of the app, so it must be quick by finger on a weak phone signal, impossible to double book, and honest about what saved.

The structure underneath already exists. Spec 0002 made `spots` and `bookings` with a database rule of one active booking per spot and per person per game, and planned that a booking writes a charge through `app.add_charge`. Spec 0005 made games, their spot layout, the read only game page, `app.lock_game`, and the `game:<id>` live signal. Spec 0004 made sign in, the `bookings` helper power, the `walk_up` member kind and each player's favourite position. The approved designs (`pages/game.md`, `pages/owner-game.md`) fix the screens, the drag motion and the keyboard model.

The forces: the club is small (one club, tens of players per game), but bookings for a popular game arrive in a burst when the link is posted, so concurrency is the real risk, not volume. Money is involved from day one, and money rows are never erased. Rules must live in Postgres (spec 0001), and a visitor must see the pitch without signing in, while names stay private until the owner decides what visitors see (feature 23). The scope also asks for a keeper hold, admin powers after kickoff, and walk ups with no phone.

Choices settled with the engineer in the design conversation: charge at booking; positions are a guide, with keeper spots held for players whose favourite position is Keeper until a per game number of hours before kickoff (default 24); visitors see blank taken cards; players can book, move and leave until kickoff; admin removal always reverses the charge; quick book prefers the player's own position; admins can swap after a confirm; Add a player searches existing members and past walk ups or makes a new walk up; a walk up phone that already belongs to someone books that person; the page books at once after sign in; Motion handles drag; the Combobox loads the player list once.

## Options considered

### Option 1: Booking functions in Postgres, signal then refresh (chosen)

Each write is one `api` wrapper calling a `security definer` `app` function that locks the game, checks every rule, writes the booking and its charge or reversal, and sends the data free signal. Screens show success only after the server returns, then refresh from the server.

**Pros**:
- Every rule is in one place and holds for any caller, so the database tests prove it.
- Reuses the patterns of specs 0002, 0004 and 0005 (request ids, lock order, signal and refresh).
- Privacy stays in the read path: the signal carries nothing.

**Cons**:
- Each booking is a round trip before "You're in", slower to feel than an optimistic screen.
- Every viewer reads the page again after every booking.

### Option 2: Optimistic screen with streamed row changes

The client shows "You're in" at once and Realtime Postgres Changes streams booking rows to every viewer, so no refresh is needed.

**Pros**:
- Feels instant, and viewers get the change without a server read.

**Cons**:
- Streaming rows sends names and person ids to visitors, against the privacy rule; filtering per viewer means row level security on bookings for `anon`, which the project rejected (spec 0001).
- Optimistic success breaks the scope rule that "You're in" shows only after a real save.

### Option 3: Bookings now, money later

Write bookings only and leave charges to feature 8.

**Pros**:
- Smallest build now; feature 7 touches no money table.

**Cons**:
- Feature 8 must backfill charges for every booking made in between, at a price that may have changed since.
- Balances are wrong until then, and leave or remove would have nothing to reverse.

## Rationale

Option 1 is the only one that keeps the two scope promises that matter most: nobody can take a taken spot, and "You're in" means it really saved. The burst when a link is posted is handled by the game lock plus the constraint as a backstop, and the round trip cost is small next to a WhatsApp thread. Option 2 trades both promises and the privacy rule for speed the club does not need. Option 3 defers a known job into a harder one.

Smaller calls made inside the option:
- **Swap by lift and reactivate** (both rows briefly `removed`, then `active` on the new spots, one transaction), the step `app.reshape_spots` already uses: works on a full game with no spare spot and leaves the indexes and their tests untouched. Runner up: a deferrable exclusion constraint, which works but changes the error code, the constraint name and raises its clash at commit, outside the function's error mapping. The cross check raised this.
- **Swap names the booking the admin saw** (`expected_holder_booking_id`), not a plain yes or no, so a spot that changed hands between the confirm and the save is refused rather than swapped with the wrong person.
- **`clock_timestamp()` after the lock** for every time rule: `now()` is the transaction start, so a booking queued behind a burst could otherwise save after kickoff.
- **Keeper hold derived at write time** from the game and `now()`, not a stored flag a job flips: nothing to keep in sync, and no scheduled job. Runner up: a tick that opens keeper spots.
- **Quick book picks in Postgres**, not the client: the pick must see the same state the insert does. Runner up: client picks, server checks.
- **Motion for drag** with a pure drop rule: the design already needs Motion for springs and layout moves, its drag handles touch and mouse, and the handoff's 46 px rule and keyboard model are custom with any library. Runner up: `@dnd-kit/react` plus Motion.
- **Player list loaded once in the Add dialog**: a club's members fit in one small list, and filtering locally works on weak signal at the field. Runner up: server search per keystroke.
- **Admin booking tools gated by `bookings`, edit and cancel by `games`**: matches the six powers of spec 0004, so the owner can give a helper the list without the game settings.
