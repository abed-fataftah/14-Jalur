# 0011. Cancel rules, no shows and credits: rationale

The decision record behind [index.md](index.md). `/develop` builds from the index and can skip this file.

## Context

> ⚠️ Premise note: this is a wide topic (late drops, no shows, refunds, cancelled and stopped games, edits, hand overs). It stays one spec because all of it is one question, "what does this booking owe now?", and answering that in several places is how balances drift apart. The build plan splits it into eight steps, each of which can ship on its own.

Until now leaving is free until kickoff, cancelling a game changes no money, a price edit ignores people already booked, and removing a no show wipes their charge. Earlier specs left all of this for this feature on purpose. The cost shows up every week: players drop an hour before the game for free, and after a rain off the owner has to fix balances by hand.

The forces that shape it:

- **Money is add only** (spec 0002). A charge can only be reversed and written again, and reversing it releases the money to whoever paid, who is often not the player.
- **Fairness has to be easy to explain.** The rules reach players as one line in a chat message. If a player can't predict the charge, the owner gets the argument.
- **Players find the gaps.** Any free window or refill rule can be used by two friends together.
- **The waitlist already owns freed spots** (spec 0010), inside the same transaction. Late drops must feed it, not compete with it.
- **Helpers hold separate powers** (spec 0004). Marking who came and forgiving money are different jobs.
- **One owner, no operations team.** Anything decided by time has to repair itself.

The feature handles payment records and data about people's conduct, which fall under Malaysia's PDPA (its personal data law). Card rules do not apply, since no card data is handled.

## Options considered

### Option 1: Keep the booking's own charge, settle from state

A late drop ends the booking but leaves its charge live. A sweep pairs later bookings with late droppers and reverses the charge when one matches. One function changes any booking's charge and carries the paid money over.

**Pros**:
- Receipts, cash, overdue, blocking and reports work with no new kind of charge.
- What someone paid stays on the debt, so nothing flips from paid to unpaid.
- The sweep works from the current state, so a missed run repairs itself a minute later.

**Cons**:
- "Ended but still owes" is a new state that every payment screen must accept.
- Freeing a dropper waits for the sweep and the new player's free time.

### Option 2: Reverse the booking charge and add a separate late fee

Leaving always reverses the charge. A late drop then adds a charge of a new kind, `late_fee`.

**Pros**:
- Reports can show late fees apart from game income.
- An ended booking never has a live booking charge.

**Cons**:
- The money already paid is released and has to be put back, which goes wrong when someone else paid.
- Overdue, blocking, receipts and the board all read `booking` charges and would each need to learn a second kind.

### Option 3: Settle everything once, when the game ends

Nothing changes at the drop. A step after the game works out who owes what.

**Pros**:
- One calculation with every fact known, and no matching while bookings move.

**Cons**:
- A late dropper doesn't know what they owe for days, and credit from a refilled spot arrives late.
- Pay first games need the money before kickoff.
- It depends on someone closing the game, which is feature 13.

## Rationale

Option 1 fits what is already built. The charge made at booking is the right amount for the right person with the right money on it, so the cheapest correct thing is to leave it alone and remove it when the club is made whole. Option 2 is the runner up. Its clearer reports are worth little here, since the late mark on the booking already gives feature 30 the same split. Option 3 pushes the answer too far from the moment the player decides.

The smaller calls, and why:

- **`free_until` is stored, not worked out.** It is a promise to one player. Storing it means a later edit to the cutoff can't quietly break the promise, and every screen and message shows the same time.
- **The 30 free minutes, and refills that wait for them.** People tap by mistake, so a late booking needs a way back. Counting the refill only after that window means two friends can't use it to both leave free. Freeing the dropper at once was the runner up and is friendlier, but the gap is too easy to find.
- **`counts_as_refill` was added while writing**, after the data model was confirmed. Without it, a hand over or an undo would look like a new player and free someone wrongly.
- **Paid money is carried to the new charge** (`app.set_booking_charges`). The alternative, a plain reversal and a new charge, turns "Paid by Ali" into Abu owing again.
- **A price edit no longer messages people it doesn't affect.** Today `game_changed` announces a new price to everyone booked, even though they keep the old one.
- **A stopped game stays `open`.** A fourth status would touch every check that asks for an open game, for no gain on screen.
- **"Let off" for late droppers was added while writing.** The owner can let off a no show, so without it a late dropper with a real emergency could never be let off.
- **`let_off_sen` was added after the cross check.** Without it, someone let off looks the same as someone in a game stopped at RM 0, and a later stop price would charge them again.
- **Only a free hold lets you leave late at no cost.** Never paying costs nothing on a pay first game, so telling the club early must not cost more. But a receipt restarts the timer and a hand over starts a new one, so those holds would be a way out after free time.
- **A returning late dropper keeps the old debt until the new booking is secure.** It is the same test a refill by anyone else has to pass.
- **5 hand over offers per player per game.** Each offer sends a paid message to someone else, so it needs a ceiling.
- **The reminder moves before the cutoff.** Both default to 24 hours, so every reminder would arrive as free leaving ends. A cutoff above 48 hours keeps the normal reminder, because a reminder many days ahead is no longer one.
- **Undoing a stop** was chosen by the engineer beyond the suggestion. It restores the previous stop price, so undoing the second of two saves returns to the first.
