# 0007. Activity record and undo: rationale

The decision record behind [index.md](index.md). `/develop` builds from index.md and can skip this file.

## Context

Slice 1 shipped with helpers who can add, move, swap and remove any booking, even after kickoff. Those booking changes are made in place: `bookings.status`, `ended_at` and `spot_id` are overwritten. Once an admin moves or removes someone, nothing says who did it or where the player was. Money is the opposite: every charge and payment is add only, carries its actor, and has a reversal function (spec 0002). Roles have their own add only `role_changes` table, powers keep history through `revoked_at`, and merges carry a full list of what they moved (spec 0004). `request_log` stores every write with its actor and action, but it exists to make retries safe. It has no club, no game, no subject person and no before and after.

So the history the owner needs is split across five places in five shapes, and for bookings it doesn't exist at all. Feature 8 (payments) is next, and every admin screen from there on makes changes a helper can get wrong: approving the wrong receipt, marking cash against the wrong player, removing the wrong person at the field. Without one record, each of those features would invent its own history and its own undo, and the owner would have nowhere to look when a player says "my spot disappeared".

The forces: one club, a handful of admins, a few thousand changes a month at most. Business rules live in Postgres functions and permissions are decided there (spec 0001). Money rows can never be changed or erased. Helpers get only the powers the owner ticks, and nobody handles their own money (spec 0004). Players' personal data falls under Malaysia's PDPA (feature 24). Specs 0004, 0005 and 0006 each left a follow up pointing here.

Not deciding now means feature 8 builds approvals with no undo and no trail, and the record gets retrofitted into a dozen functions later. That's harder than doing it once, now, while there are about twenty.

## Options considered

### Option 1: One add only record, written by each `app` write function (chosen)

A new `activity` table plus an `activity_people` link table. Each top level `app` write calls `app.record_activity` once, in its own transaction, with the intent of the change (`booking_swapped`, not three updates) and typed before and after. Undo is one function that runs the exact opposite step through the existing internal steps, after checking that the subject still looks as the change left it.

**Pros**:
- One row is one business change, in the words the owner thinks in. Swaps, reshapes and walk up adds read as one line.
- Undo has the intent it needs (which spot to go back to, which charge amount to restore) without guessing from raw row diffs.
- It fits the house rule that business logic lives in Postgres functions, and it is written in the same transaction, so a change can't exist without its row.

**Cons**:
- About twenty existing functions must be replaced to add the call, and a future function can forget it silently.
- Each action needs a shape, a schema and a sentence, kept in step by hand.

### Option 2: Generic row triggers on every table

An `after insert or update` trigger on `bookings`, `club_members`, `helper_powers`, `games` and the money tables writes the old and new row as jsonb.

**Pros**:
- Nothing can be forgotten. Every row change is caught, including ones made outside the `app` functions.
- No existing function needs to change.

**Cons**:
- A trigger sees row edits, not intent. A swap is three updates through a lifted state, a reshape is dozens, and the reader has to rebuild the meaning.
- The actor isn't available to a trigger without passing it through a session setting, which is easy to get wrong in `security definer` code.
- Undo from raw diffs would have to reverse each row edit, which skips the rules (spot checks, money limits) the forward functions apply.

### Option 3: Build the record from the tables that exist

No new table. A view joins `request_log`, `role_changes`, `helper_powers`, `person_merges` and the money tables, and bookings gain the missing columns (`ended_by_person_id`, a moves table).

**Pros**:
- No duplication of role, power and money history.
- The smallest migration.

**Cons**:
- Each source has a different shape, so the view grows a branch per table and gets slow and fragile.
- Bookings still need new history tables, so it isn't really smaller, and undo would need a different lookup per source.
- `request_log`'s stored results were never meant to be read as history, and changing their shape later would break the view.

## Rationale

Option 1 wins because the record has to serve undo, not just reading, and undo needs intent. The admin booking tools already have rules that are easy to break from the outside (the lift and reactivate swap, the payer check, the game lock before the money lock). Running undo through the same internal steps keeps every one of those rules in force, which a trigger based undo (Option 2) can't promise. Option 3 saves a table but spreads the history across five shapes, which is the problem the scope row asks to solve.

The cost of Option 1 is the wide replace of existing functions and the risk that a new one forgets to record. Both are handled the way the project already handles similar risks: the earlier features' database tests rerun unchanged at each build step, each new feature's tests check one row per request, and `/sync` writes the rule into AGENTS.md.

The smaller calls, each made in the design conversation:
- **Undo scope**: bookings, money, roles and powers, the changes with a clear opposite step. Game edits are recorded but undone by editing again, because undoing a reshape would mean rolling back bookings it moved. Runner up: bookings and money only.
- **Conflicts**: refuse with a named reason when the subject has changed since. It's predictable and never knocks out a later change. Runner up: only the latest change per item, which blocks valid undos.
- **No time limit**: money mistakes surface days later, at the balance check. The conflict rule, plus the admin booking window, already stops undos that no longer make sense. Runner up: bookings until kickoff.
- **Undo of a booking end makes a new booking row**, because spec 0006 settled that an ended booking never comes back. The new charge uses the amount that was reversed, not today's price, so undo restores what the player owed.
- **Who undoes**: whoever holds the power the original action needed. No new permission model. Runner up: owner only, which makes the owner the bottleneck at the field.
- **Reason**: required for money (the reversal functions already require one), optional otherwise.
- **No redo**: same rule as money reversals, a reversal is not reversed. It keeps the chain one step deep.
- **Merges don't repoint the record**: history should show the person as they were, and the per player read collects the merge family the way balances already do. Repointing would mean updating an add only table.
- **People link table** over an array column: real foreign keys and a plain index for the per player read. Runner up: `uuid[]` with a GIN index.
- **Typed jsonb before and after**: the common links are real columns with foreign keys, and the action specific part is checked on write and parsed with Zod on read. Runner up: a wide typed table with mostly empty columns.
- **Backfill without undo**: the old tables hold enough to show who did what in most cases, but not the before state undo would need.
- **Reads through one service role function** (the `api.system_list_players` pattern): the area rule is applied in Postgres, so a helper can't see rows outside their powers even if a screen forgets to filter.
- **Toast time**: the Toaster's existing 4 seconds, with pause on hover and focus, and no new token. The record is the path that is always there. Runner up: a longer token just for undo, which would change the approved design record.
- **Core steps pulled out for undo** (added after the cross check): the role, power, swap, place and end steps each become one function that the forward write and the undo share, so a rule never exists in two copies. Runner up: undo calls the full request safe functions, which can't work because they log their own request and would record twice.
- **Backfill by time cutoff** (added after the cross check): import only source rows older than the first recorded row. It's exact and needs no id matching for tables the record doesn't link to. Runner up: matching each source row by id, which has no key for role, power and merge rows.
- **Page size 30 with keyset paging**: big enough for one game's whole history on one page, and stable while new rows arrive. Runner up: offset paging, which repeats rows when new ones land.
