# 0002. Data model: rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

> ⚠️ Premise note: this spec designs tables for slices 7 to 10 (squad, fixtures, stats, fees) before the owner has answered the questions those slices depend on. Exact columns written this early tend to be wrong in small ways. The right framing is: the shared core and the money tables are a promise, and the team tables are a target that proves the core can carry them. Each later slice may refine its own tables in its own spec.

Every feature in the scope reads or writes the same few records: who a person is, which game and spot they hold, and what they owe. If these are shaped wrongly, every later slice pays for it, and the money shape is the most expensive to change once real payments exist.

The forces that shaped the choice:
- **One builder, one club, near zero cost.** The model must be simple enough for one person to hold in their head and debug alone.
- **Money must never be erased.** Spec 0001 already binds every money table to reject update and delete. A change is a new row.
- **One running balance per person**, across social games and team fees, while the owner must still be able to report social money and team money apart.
- **Real payments are messy.** A transfer can be short or over, can cover several games, guests or a friend, and can arrive before or after the game. A game can be rained off after people paid.
- **People without accounts.** Guests, walk ups, managed players and trialists play, owe money and appear in stats, with no phone of their own. Some later sign up and take over their record. Two records for one human must be mergeable.
- **More organizers later.** Every club record carries `club_id`, and one phone number must still map to one person when a second club joins.
- **Tracer Bullet.** The build should stand up a thin real thread first, so the model has to be buildable in parts.

Without this decision, slice 1 would invent a booking table and slice 2 a payment table on their own, and the two would not meet in one balance.

## Options considered

### Option 1: One person with club memberships, and money as charges, payments and allocations

People are global. A membership row per club holds role, kind and display name. A charge is something owed, a payment is money really received, and an allocation says which payment covers which charge. All three are add only. A balance is summed from them. The core and money are built now, team tables are designed for later.

**Pros**:
- Short pay, over pay, one receipt for several bookings or people, and oldest debt first all fall out of the allocation row.
- A reversal releases money back to credit with no special case, which covers rain offs, free cancels and forgiven debts.
- Nothing stored can drift, because nothing derived is stored.

**Cons**:
- "Paid or not" is a sum, not a column, so reads go through a view.
- Three tables, locks and release rows are more to build and test than one ledger.

### Option 2: One signed ledger per person

A single add only table of plus and minus entries per person. The balance is the sum.

**Pros**:
- The least code. One table, one sum, easy to explain.
- The balance rule is met on day one.

**Cons**:
- Which booking is paid must be replayed oldest first at read time, for every list. It cannot express "this receipt covered my friend's game", because nothing links a payment to a charge.
- A reversed charge gives no way to say whose money is freed.

### Option 3: Double entry journal

Every movement is two matching lines between accounts: a player, cash held by a helper, the social pot, the team kitty.

**Pros**:
- The most exact books. Cash held by helpers, the kitty and moves between pots are all just accounts.
- A well known practice with strong checks (every entry adds up to zero).

**Cons**:
- A large jump in concepts and code for one builder and one club. Per booking paid state still needs something like allocations on top.
- The owner thinks in "who owes me" and "who paid", not in accounts.

### Option 4: One person row per club, minimal tables now

The person row carries `club_id`. Only slice 1 tables are created, and money waits for slice 2.

**Pros**:
- The smallest first build, and the simplest queries while there is one club.

**Cons**:
- The same human in two clubs becomes two rows with one phone, which breaks the one phone one person rule on the day a second organizer joins.
- The balance rule in this feature's done line would be proven only on paper, and slice 1's booking table would be designed without knowing how a charge hangs on it.

## Rationale

Option 1 is chosen because the hard part of this app is real payments, and the allocation row is the smallest thing that handles them honestly. The scope asks for a payment that stores the amount really received, covers several bookings or people, pays the oldest debt first, and turns anything over into credit. Each of those is one sentence in Option 1 and a workaround in Option 2. Option 3 would also work, but it asks one builder to run a bookkeeping engine to get a paid board, and it would still need allocations for the per booking state.

Keeping people global costs one extra table today and removes the worst later migration: a phone that must map to one person cannot live on a per club row. Storing guests and walk ups as people is what makes take over, merge, attendance and trialist stats all the same mechanism.

Building the money tables now, before the receipt flow exists, is a deliberate order. Spec 0001 forbids changing money rows, so their shape is the one thing that cannot be patched later. Under Tracer Bullet they also give the thread a real end: a balance read.

## Smaller calls made while writing

Each is a call the design talk left to the writer. The pick, why, and the runner up:

- **Credit by hand is a `grant` payment, not a minus charge.** A lone minus charge cannot be allocated to anything, so a booking would show unpaid while the player owes nothing. Runner up: minus adjustment charges with a second kind of allocation source. This changes one detail of an answer given in the design talk and is flagged in the spec's Consequences.
- **Payments can be reversed.** An approval made by mistake must be undoable under the "recorded and reversed" rule. Runner up: only refunds, which would count a mistake as money handed out.
- **Reversals and releases are always whole.** A part change is a reversal plus a new row. Runner up: part reversals, which make every sum harder to check.
- **One money lock per club, on the club row.** The design talk picked a lock per payer. The cross check showed that a payer lock goes wrong after a merge (the loser and the winner are different rows) and when a step discovers more people to lock after it has started. One lock per club removes both problems and all lock ordering. Money steps then run one at a time, which one club will never notice. Runner up: the payer lock with a retry error.
- **Money going out is tied to a payment through `payment_draws`.** Added after the cross check found that a refund left the old payment looking unused, so it could pay a later charge a second time. Runner up: capping each allocation at the family's credit inside the functions, which no trigger could back up.
- **Allocations carry a `source` (`named` or `auto`).** Feature 8 must show "paid (credit)", and a column added later to an add only table can never be filled in for old rows. Runner up: working it out from timing, which is a guess.
- **The triggers on allocations and draws lock the charge and payment rows themselves.** So the backstop is safe on its own, even if a function forgets the money lock. Runner up: a check with no lock, which two rows written at once could both pass.
- **A lock on the request id before the repeat check.** Two calls with one id at the same instant would otherwise both run and the second would fail. Runner up: catching the duplicate key error and reading the stored result.
- **No stored balance and no stored paid flag.** Views work them out. Runner up: a cached total, which can be added later as a speed up without touching the tables.
- **Sen as `integer` per row, `bigint` in sums.** Matches the generated TypeScript number type with room to spare. Runner up: `bigint` everywhere.
- **Lists of values are text with a named check, not Postgres enums.** The foundation already does this, and a named check is easy to widen. Runner up: enums, which are awkward to change inside a migration.
- **No proof that a child's `club_id` matches its parent.** Functions copy it. Runner up: two column foreign keys on every table, deferred to the many organizers feature as a follow up. The one two column key kept is booking to spot, because a booking in the wrong game is a real bug today.
- **One owner per club, held by a unique index.** The scope speaks of "the owner". Dropping the index later is harmless. Runner up: no limit.
- **`player_limit` is stored on the game beside the spot rows.** It is the owner's input, and spots are made from it by one function. Runner up: counting open spots, which loses what the owner asked for when spots are closed.
- **A spot role of `any`** for games where positions do not matter. Runner up: an empty role.
- **No `updated_at` columns.** The activity record (feature 26) is the history. Runner up: a column and trigger on every plain table.
- **`person_merges` is created now, the merge action is not.** The balance already reads through the merge link, so the record belongs with it. Runner up: leaving both to feature 5.
- **A `seasons` table** in the later target, so totals and league tables can filter by season. Runner up: a season label typed on each competition.
