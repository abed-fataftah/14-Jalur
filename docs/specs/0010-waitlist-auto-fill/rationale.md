# 0010. Waitlist and auto fill: rationale

The decision record behind [index.md](index.md). `/develop` builds from the index and can skip this file.

## Context

Social games run short when someone drops out late and nobody hears about it. Today a full game shows a disabled "Full" button, and the owner fills gaps by messaging people himself. Spec 0006 reserved a place under the pitch for a waitlist.

The forces that shape it:

- **A freed spot is a race.** Leaving, removal, an expired pay hold, an undo and a higher player limit all free spots, from different functions. Everyone sees the pitch live, so any gap between "freed" and "offered" lets a newcomer jump the queue.
- **Players live in WhatsApp.** The engineer wants a waiting player to book without opening the app. The club's number can already receive signed messages from Twilio, though only to send an automatic reply.
- **Time matters more as kickoff gets closer.** Queue order is fair days ahead and useless an hour before.
- **Existing rules must keep holding.** Keeper spots, the block for unpaid money, pay first holds, quiet hours, undo and the activity record are all built and tested.
- **One small club.** Queues are short, there is one owner, and there is no room for another moving part to run.

The feature touches personal data (names, phone numbers sent to Twilio and Meta), which falls under Malaysia's PDPA (its personal data law). Feature 24 owns the notice text. The activity record covers who changed what.

## Options considered

### Option 1: One fill function in Postgres, run by every change and by the tick

A single function, under the game lock, compares free spots with the queue and creates whatever is due. Every function that frees a spot calls it before it commits, and the minute tick calls it for things caused only by time.

**Pros**:
- No gap: the spot is freed and held in one transaction.
- It works from the current state, so a missed call or an error is repaired by the next tick.
- Time based cases (lapse, rush start, keeper opening) need no scheduled jobs to keep in step with edits.

**Cons**:
- Every booking function has to be recreated to call it.
- The tick does a little work every minute for each game with a queue and a free spot.

### Option 2: Event jobs

Each freed spot adds a job that makes the offer, and each offer adds a job for its end, like `expire_hold`.

**Pros**:
- Booking functions change less. Each only adds a job.
- Uses the existing queue.

**Cons**:
- Up to a minute between freed and offered, when anyone can take the spot, unless a second kind of hold is added.
- Jobs must be moved or dropped on every edit, cancel, undo and settings change.

### Option 3: No holds, message everyone always

Every freed spot is open to all, and all waiting people are messaged. The first tap wins, as in the rush window.

**Pros**:
- By far the least to build, and it fills fastest.

**Cons**:
- Queue order means nothing, which the scope requires.
- Every dropout messages the whole queue, which costs money and trains people to ignore the messages.

## Rationale

Option 1 is the only one that closes the race with no second kind of hold, because freeing and offering commit together. Working from the current state also suits a club with nobody on call: if something goes wrong, the next minute puts it right. Option 2 is the runner up and would be fine for the end of an offer alone, but the tick must look at each queue anyway for the rush window and keeper opening, so jobs would be a second mechanism for the same thing. Option 3 survives as the rush window, where speed beats order.

Calls made here beyond the interview, each with its runner up:

- **Taking an offer is a normal booking**, not its own function. All spot, money and member rules stay in one path. Runner up: an `accept_offer` wrapper, which would copy the checks in `book_spot`.
- **An offer holds one exact spot**, not "a spot somewhere". The keeper rule is then settled when the offer is made, and the pitch can show it. Runner up: holding a count, which breaks when a booked player moves and only a keeper spot is left.
- **`spots.freed_at` answers "was this person already asked?"** with one comparison. Runner up: a table of openings, which is more exact and more to maintain.
- **Button codes carry the waiting place, not the offer.** A late yes then still books when a spot is free, which is what the player wants. Runner up: the offer id, which would turn a late yes into a dead end.
- **The sender's number is the proof of identity**, the same proof as sign in by phone code. The button code alone gives nothing.
- **Failed messages are found by the fill function**, not by a hook in the notice functions, to keep one lock order.
- **The booked answer is tracked as a normal notice** through Twilio's status callback, so "said yes, heard nothing" is visible to the owner.
- **`waitlist_not_filled` goes out at once even in quiet hours.** For a 22:00 game the news is useless the next morning.
- **An offer moves to another free spot when its own is taken**, so nobody hears "no longer free" and "a spot is free" in the same moment. Runner up: withdraw and offer again, two messages for no change.
- **WhatsApp refusals are stored results, not errors**, because errors are never saved and a repeated tap could then get a different answer.
- **System offers stay out of the activity record.** They would drown the owner's feed, and the offers table keeps the history.
- **The sweep skips a busy game** instead of waiting, because the tick is one transaction that may hold the money lock. Runner up: a separate cron job that commits after each game, which is one more moving part for the same result.
- **An unsent message is never "no answer".** Sends are tried again for about 81 minutes, longer than a 60 minute offer, so without this rule people lose their place over a message they never got.
- **A live offer is checked again on every run**, since game settings, positions and debts can change while it is out. Runner up: checking only when the person answers, which holds a spot for someone who can only be refused.
- **An offer moves only when its spot was taken from under it.** Every other withdrawal ends it, so a removed person never keeps a live offer.

The last four came from an independent cross check of the spec on 2026-12-28, checked against the migrations. The deadlock was found by reading the code, not reproduced.

Decided in the interview: offer and tap to accept, 1 hour, 6 hour rush window open to anyone, ignored goes to the back, "no" leaves the queue, a spot nobody takes opens to all, the clock stops in quiet hours, rush messages go out at night, blocked players cannot join, one person per place, first keeper for a held keeper spot, normal pay first hold, undo beats an offer, admins may override after a question, no phone means booked by hand, settings per club, history kept.

## Evidence: Twilio button facts

Read on 2026-12-28 from Twilio's Content and webhook docs. Stated there: quick reply templates can be sent outside the 24 hour window; up to ten buttons, titles up to 20 characters; variables are allowed in a button's `id` (up to 200 characters) but not in titles outside a session; a tap posts `ButtonPayload`, `ButtonText`, `From` and `Body`; a body may not start or end with a variable. Not stated on those pages, so listed in Follow-up as things to confirm: that a tap opens the 24 hour window for a free form reply.
