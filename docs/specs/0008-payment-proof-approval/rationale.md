# 0008. Payment proof and approval: rationale

The decision record behind [index.md](index.md). `/develop` builds from `index.md` and the child specs; this file explains why.

## Context

Today the owner of 14 Jalur collects game money by chat: players send a transfer or scan the club's DuitNow QR, then send a screenshot, and the owner scrolls through chats to work out who paid, who paid short, and who paid for a friend. Cash taken by helpers at the field is remembered rather than recorded. The scope (feature 8) asks the app to end that: a clear money state on every booking, a receipt sent inside the app, one place to approve, a paid and unpaid board per game, a running balance for anyone who still owes, and automatic checks so the owner only looks at the odd receipts.

The money foundation already exists (spec 0002): add only `charges`, `payments`, `allocations` and `payment_draws`, a balance summed from rows, credit used oldest first, and reversals instead of edits. Every write records itself (spec 0007), and permissions are helper powers checked in Postgres (spec 0004), including the rule that nobody approves their own payment. Storage for receipts was planned in spec 0001 as a private bucket with a two step upload and short lived links.

The forces: money must never be wrong or silently changed; the owner works mostly from a phone at the field; players will not tolerate extra steps when booking; a receipt can cover several people and amounts rarely match exactly; the club is small (tens of players per game, a few games a week), so cost and simplicity matter more than throughput. Receipt pictures and bank statements are personal financial data under Malaysia's personal data law, which feature 24 will cover with a privacy notice.

Not deciding leaves the most painful part of running the club (chasing money) exactly as it is, and every later money feature (cancel credits, team fees, reports) would have no receipt flow to reuse.

## Options considered

### Option 1: A paid flag and a receipt column on each booking

Each booking gets a payment status column and an optional receipt path. Approving sets the flag and writes a payment for the booking's price.

**Pros**:
- Smallest build; each screen reads one column.
- Easy to explain.

**Cons**:
- Breaks the rule from spec 0002 that payment state is worked out from money rows, so the flag and the money can disagree after an undo or a credit.
- Cannot express one receipt covering several people or the whole balance, which the scope requires.
- Short and over amounts need special cases on top of the flag.

### Option 2: Receipts as their own records that become add only payments on approval (chosen)

A `payment_proofs` row holds the picture, the claimed amount, what it should cover and a small status. Approval writes one normal `in` payment through `app.record_payment`, so allocation, credit and multi person payment all reuse spec 0002. States are worked out at read time. Reading and statement matching are added last as checks that never decide anything.

**Pros**:
- No new money arithmetic; the hardest rules are already built and tested.
- Covers several bookings, several people or the whole balance with one receipt.
- Undo is a reversal of the payment, exactly like other money undo.
- The owner gets a working flow before the outside reading service exists.

**Cons**:
- `payment_proofs` has a changing status, so its history depends on the activity record rather than on add only rows.
- Working out states at read time needs careful set based SQL for lists.

### Option 3: Write the payment when the receipt is sent, reverse it on rejection

Sending a receipt immediately records the claimed amount as a payment, and a rejection reverses it.

**Pros**:
- The player sees "paid" at once; no waiting state.
- No separate proof status to manage.

**Cons**:
- Money appears in the books before anyone checked it, and every rejection writes two more rows.
- Credit from an unchecked claim would be used on other charges straight away, so a fake receipt could pay for later games until someone noticed.
- Breaks the scope's rule that the owner approves the amount really received.

## Rationale

Option 2 is the only one that meets the scope's money rules (amount really received, short stays owed, over becomes credit, one receipt for several people, nothing erased) without writing new allocation code. Spec 0002 deliberately built `record_payment` with named charges and automatic credit so that this feature could stay thin; using it means the risky part of this feature is screens and states, not arithmetic. Option 1 is faster to build but cannot express a payment for a friend and reintroduces a stored flag the data model exists to avoid. Option 3 trusts the player's claim before the owner sees it, which is the opposite of what the owner asked for.

Splitting into four children follows the Tracer Bullet approach of this project: child 1 alone already replaces chat screenshots end to end, and each later child thickens one strand (cash, timing, automatic checks) without reopening the first. The automatic reading comes last because it is the only part that depends on an outside service and the only part whose quality needs real receipts to tune.

For the reader, the engineer chose the Claude API with Claude Haiku 5.5 over an OCR service with hand written parsing and over reading in the browser. Malaysian receipts come from many banks and wallet apps with different layouts, and a strict output schema copes with them without per layout code. The cost per receipt is a fraction of a sen at this club's volume. The reader is kept advisory: it fills fields, the database compares them, and only a person approves, so a misread or a picture with misleading text can at worst move a receipt to "Needs a look".

Smaller calls made while writing, each with the runner up: a booking's money state is computed by one SQL function rather than a view per screen (runner up: a view, harder to reuse in the hold and block rules); the bulk approve loops over the single approve so each receipt keeps its own activity row and undo (runner up: one bulk wrapper, which would break the one activity row per write rule and lose per receipt undo); a withdrawn receipt restarts a pay first hold once per booking (runner ups: never, which punishes a player who sent the wrong picture, or always, which the cross check showed lets a player hold a spot forever by sending and withdrawing); a hold never runs past kickoff (runner up: run the full length, which could free a player already on the pitch); stored checks are the ones fixed at reading time and the ones that can change later (amount owed now, reuse, statement) are worked out live (runner up: store all and refresh them, which goes stale).
