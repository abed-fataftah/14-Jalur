# 0002. Data model

**Date**: 2026-12-21
**Status**: In Progress

## Summary

This spec fixes the records the whole app shares: the club, people and their club membership, fields, games, spots, bookings and money. One person record serves both social games and the team, and money is kept as lists that are only ever added to (what is owed, what was received, and which money covers which debt), so a balance can always be worked out again from the rows. The shared core and the money tables are built now, together with the small set of money functions every later feature reuses. The team tables (squad, fixtures, stats, fees) are designed here as a target and created by their own slices, by adding tables and columns only.

## Requirements

**User stories**:
- As the owner, I want every player to be one record with one running balance, so that I never chase the same person in two lists.
- As the owner, I want money rows that can never be changed or erased, so that any mistake is traced and reversed, not hidden.
- As a player, I want my payment to cover my own games, my guests and a friend in one go, so that I send one transfer.
- As the builder, I want later slices to add tables and columns only, so that nothing built now has to be rewritten.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: A person is one row in `people` with no `club_id`. Phone and sign in link are both optional, and each maps to at most one person. A person has at most one `club_members` row per club.
- **AC-2**: A spot can never hold two active bookings. A second active booking for the same spot is refused by the database itself, also when two arrive at the same moment.
- **AC-3**: A person can never hold two active bookings in the same game, and a booking's spot always belongs to the booking's game.
- **AC-4**: Rows in `charges`, `payments`, `allocations` and `payment_draws` can be inserted but never updated, deleted or truncated, by any role, including inside a `security definer` function.
- **AC-5**: `app.balance(club, person)` returns what the payer still owes and their unused credit, worked out only from rows. It includes the money rows of every person merged into that person, and asking with a merged person's id gives the winner's answer.
- **AC-6**: A payment stores the amount really received and its method. It can be set against several charges, including charges that belong to another payer. Whatever is left stays as the sender's credit.
- **AC-7**: Credit is used automatically, oldest charge first: a new payment covers the sender's oldest open charges, and a new charge is covered at once by credit the payer already has. After any money step, a payer never has both an open charge of their own and unused credit.
- **AC-8**: A charge is reversed by a new row with the minus amount that points at it. Money that was set against it is released by minus allocation rows and becomes credit of whoever sent it. A charge can be reversed only once, and a reversal row cannot itself be reversed.
- **AC-9**: Money going back out is always tied to the payment it comes from. A refund draws on the payer's unused payments and can never be larger than their unused credit. A payment is reversed by a row with the opposite direction and the same amount that points at it, and money that was refunded or reversed can never be used to pay a charge.
- **AC-10**: The allocations on a charge can never add up to more than the charge, and the allocations plus draws on a payment can never add up to more than the payment, also when two money steps run at the same moment.
- **AC-11**: Every charge is marked `social` or `team`. `app.money_by_pot` reports charged, settled by real money, settled by granted credit and still open for each pot apart.
- **AC-12**: A charge stores the person it is about and the payer. The payer is copied from the person's responsible link when the charge is made, and changing that link later does not move old charges.
- **AC-13**: Display names are unique within a club, ignoring capitals, for members of kind `account` and `managed` that are active or blocked. Guests and walk ups may repeat a name.
- **AC-14**: The 14 Jalur club row exists after the migrations run, with id `00000000-0000-4000-8000-000000000014`, time zone `Asia/Kuala_Lumpur` and currency `MYR`. `getClubSettings()` reads the time zone and currency from that row.
- **AC-15**: Every write wrapper added here takes a `request_id`. A repeat with the same id returns the stored result and writes nothing, also when the two calls arrive at the same moment.
- **AC-16**: No browser role (`anon`, `authenticated`) can read any new table or view or run any new function. `pnpm db:advisors` reports no security finding at warn level or above, and `pnpm db:types` leaves no diff after the migrations.
- **AC-17**: The tables for later slices are written down in this spec, and each one lands by adding a table, adding a column that may be empty or has a default, or widening a named check list. No column created by this feature is renamed, retyped or dropped.
- **AC-18**: `pnpm db:reset` loads a small local seed (people, a field, a game with spots, bookings, a charge and a payment).

## Decision

**Chosen option**: Option 1: One person with club memberships, and money as charges, payments and allocations

People are global with one membership row per club, a spot is a row that one active booking may hold, and money is a set of add only tables (charges, payments, allocations, and draws for money going back out) from which every balance is summed, with the shared core and money built now and the team tables designed here for their own slices.

**Implementation skills**: `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`)

## Rationale

Reasoning, the options weighed and the smaller calls made while writing: see [rationale.md](rationale.md).

## Feature design

Everything here follows the architecture rules of [spec 0001](../0001-stack-architecture/index.md): tables in `public` with row level security on and no browser access, rule functions in `app`, thin wrappers in `api`, money in whole sen, every time a `timestamptz`.

### Rules for every table

- `id uuid primary key default gen_random_uuid()` and `created_at timestamptz not null default now()`.
- `club_id uuid not null references public.clubs (id)` on every table except `clubs`, `people` and `person_merges` (people are global).
- Lists of allowed values are `text` columns with a named check constraint (`<table>_<column>_check`), never a Postgres enum, so a later slice can widen the list by replacing the constraint.
- Every foreign key is `on delete restrict` unless a row below says otherwise, and every foreign key column gets an index.
- Row level security is enabled with no policy, and all access is revoked from `anon` and `authenticated`.
- A child row's `club_id` is copied from its parent by the function that writes it. It never comes from a caller.
- Who did it: money rows and `person_merges` carry `actor_kind text not null` and `actor_person_id uuid references public.people (id)`, with the same check as `request_log` (`(actor_kind = 'system') = (actor_person_id is null)`).

### Data model sketch: tables created now

**`clubs`**

| Column | Type | Rule |
|---|---|---|
| `name` | `text` | required |
| `slug` | `text` | required, unique |
| `time_zone` | `text` | required, default `Asia/Kuala_Lumpur` |
| `currency` | `text` | required, default `MYR`, three capital letters |

The migration inserts one row: id `00000000-0000-4000-8000-000000000014`, name `14 Jalur`, slug `14-jalur`. Club settings are added later as typed columns on this table, each with a default and a check, by the feature that needs them.

**`people`** (global, no `club_id`)

| Column | Type | Rule |
|---|---|---|
| `full_name` | `text` | may be empty (null). 1 to 80 characters when set |
| `phone` | `text` | optional, E.164 form (`^\+[1-9][0-9]{7,14}$`), unique when set |
| `auth_user_id` | `uuid` | optional, references `auth.users (id)` `on delete set null`, unique when set |
| `responsible_person_id` | `uuid` | optional, references `people`. Whose balance this person's charges land on (a host or an account holder) |
| `merged_into_id` | `uuid` | optional, references `people`. Set on the loser of a merge |
| `locale` | `text` | required, default `en` |
| `removed_at` | `timestamptz` | optional. Set when the person asked to be deleted |

- Checks: `responsible_person_id <> id`, `merged_into_id <> id`, `(removed_at is null) = (full_name is not null)`. A merged or removed person has no `phone` and no `auth_user_id`.
- A trigger keeps the responsible link one level deep: a person who has a responsible person cannot be responsible for anyone, and the other way round. Error `invalid_input`.
- Merge links are always flat: `merged_into_id` points at a person who is not merged. (Feature 5 owns the merge action and must keep this true by repointing earlier losers.)
- `request_log.actor_person_id` and `pending_uploads.person_id` (both from spec 0001) get their foreign key to `people` in this feature.

**`club_members`**

| Column | Type | Rule |
|---|---|---|
| `person_id` | `uuid` | required, references `people` |
| `role` | `text` | `owner`, `helper` or `player`, default `player` |
| `member_kind` | `text` | `account`, `managed`, `guest` or `walk_up` |
| `display_name` | `text` | required, 1 to 40 characters |
| `status` | `text` | `active`, `blocked`, `merged` or `removed`, default `active` |

- Unique: `(club_id, person_id)`.
- Unique: `(club_id, lower(display_name))` where `member_kind in ('account', 'managed')` and `status in ('active', 'blocked')`.
- Unique: `(club_id)` where `role = 'owner'` (one owner per club).
- Meaning of the kinds: `account` is a player in their own right (they have, or may later get, their own sign in). `managed` is a saved profile under an account holder. `guest` was brought by a host. `walk_up` was added at the field by an admin with a name only. Managed players and guests have a `responsible_person_id`, the other two do not. The features that create them (5, 12, 29) keep this true.
- Everyone who plays in a club has a member row. `app.add_charge` and `app.record_payment` refuse a payer with no member row in that club (`not_a_member`).

**`person_merges`** (global, no `club_id`)

| Column | Type | Rule |
|---|---|---|
| `loser_person_id` | `uuid` | required, references `people` |
| `winner_person_id` | `uuid` | required, references `people`, differs from the loser |
| `moved` | `jsonb` | required, default `[]`. One entry per plain row that was repointed: table, row id, column |
| `actor_kind`, `actor_person_id` | | who merged |
| `undone_at` | `timestamptz` | optional |

Unique: `(loser_person_id)` where `undone_at is null`. The table is created now so the model is whole. The merge action that fills it belongs to feature 5.

**`fields`**

| Column | Type | Rule |
|---|---|---|
| `name` | `text` | required |
| `address` | `text` | optional |
| `map_url` | `text` | optional |
| `archived_at` | `timestamptz` | optional |

Unique: `(club_id, lower(name))` where `archived_at is null`.

**`games`**

| Column | Type | Rule |
|---|---|---|
| `field_id` | `uuid` | required, references `fields` |
| `starts_at` | `timestamptz` | required |
| `duration_minutes` | `integer` | required, default 90, 1 to 600 |
| `players_per_side` | `integer` | required, 3 to 11 |
| `price_sen` | `integer` | required, zero or more |
| `player_limit` | `integer` | required, above zero |
| `field_cost_sen` | `integer` | optional, zero or more |
| `positions_matter` | `boolean` | required, default `true` |
| `status` | `text` | `open`, `cancelled` or `closed`, default `open` |

Index: `(club_id, starts_at)`. The number of open spots of a game always equals `player_limit`. Feature 6 owns the function that creates and changes spots and keeps this true.

**`spots`**

| Column | Type | Rule |
|---|---|---|
| `game_id` | `uuid` | required, references `games` |
| `slot_no` | `integer` | required, 1 or more |
| `role` | `text` | `keeper`, `defender`, `midfielder`, `forward` or `any` |
| `price_sen` | `integer` | optional, zero or more. The spot's own price. Empty means the game's price |
| `status` | `text` | `open` or `closed`, default `open` |

Unique: `(game_id, slot_no)`, and `(id, game_id)` (needed by the booking link below). No side is stored, because teams are picked on the day. Where a slot is drawn belongs to feature 7. A spot is closed, never deleted, when the limit drops.

**`bookings`**

| Column | Type | Rule |
|---|---|---|
| `game_id` | `uuid` | required |
| `spot_id` | `uuid` | required. `(spot_id, game_id)` references `spots (id, game_id)` |
| `person_id` | `uuid` | required, references `people`. Who plays |
| `booked_by_person_id` | `uuid` | optional, references `people`. Empty when the system did it |
| `status` | `text` | `active`, `cancelled` or `removed`, default `active` |
| `ended_at` | `timestamptz` | set exactly when status is not `active` |

- Unique: `(spot_id)` where `status = 'active'`. This is the rule behind AC-2.
- Unique: `(game_id, person_id)` where `status = 'active'`.
- Index: `(person_id)`.

**`charges`** (add only)

| Column | Type | Rule |
|---|---|---|
| `person_id` | `uuid` | required, references `people`. Who the charge is about |
| `payer_person_id` | `uuid` | required, references `people`. Whose balance it lands on |
| `pot` | `text` | `social` or `team` |
| `kind` | `text` | `booking` or `adjustment` (later slices add `match_fee`, `flat_fee`, `fine`) |
| `amount_sen` | `integer` | required, never zero. Above zero, except on a reversal row |
| `reverses_charge_id` | `uuid` | optional, references `charges`, unique when set |
| `booking_id` | `uuid` | optional, references `bookings`. Required when kind is `booking` |
| `reason` | `text` | optional. Required for an adjustment and for a reversal |
| `actor_kind`, `actor_person_id` | | who did it |

- A reversal row copies `club_id`, `person_id`, `payer_person_id`, `pot`, `kind` and `booking_id` from its original and has exactly the minus amount. A trigger on insert checks this, checks the original is not itself a reversal, and checks the original has no money still set against it.
- A zero price makes no charge row.
- Indexes: `(club_id, payer_person_id, created_at)`, `(booking_id)`, `(person_id)`.

**`payments`** (add only)

| Column | Type | Rule |
|---|---|---|
| `payer_person_id` | `uuid` | required, references `people`. Who sent the money, or who received a refund |
| `direction` | `text` | `in` or `out` |
| `method` | `text` | `transfer`, `qr`, `cash` or `grant` |
| `amount_sen` | `integer` | required, above zero. The amount really received or paid out |
| `received_at` | `timestamptz` | required, default `now()`. When the money really moved |
| `received_by_person_id` | `uuid` | optional, references `people`. Required when method is `cash` (for a cash refund, who handed it over) |
| `reverses_payment_id` | `uuid` | optional, references `payments`, unique when set |
| `note` | `text` | optional. Required when method is `grant` and on a reversal |
| `actor_kind`, `actor_person_id` | | who did it |

- `grant` is credit the owner gives by hand with no money received (a goodwill credit, or later the credit for a cost a player paid for the team). Check: `method <> 'grant' or direction = 'in' or reverses_payment_id is not null`, so a grant goes out only as the reversal of a grant. Reports of money received leave grants out.
- A reversal row has the opposite direction, the same amount, method and payer as its original. A reversal row cannot be reversed. A trigger on insert checks this.
- A reversal row is never a source of credit and is never allocated. Reports of money in and out leave out a payment together with its reversal.
- Index: `(club_id, payer_person_id, received_at)`.

**`allocations`** (add only): which payment covers which charge

| Column | Type | Rule |
|---|---|---|
| `payment_id` | `uuid` | required, references `payments` |
| `charge_id` | `uuid` | required, references `charges` |
| `amount_sen` | `integer` | required, never zero. Above zero, except on a release row |
| `source` | `text` | `named` (the sender asked for this charge) or `auto` (credit used oldest first) |
| `reverses_allocation_id` | `uuid` | optional, references `allocations`, unique when set |
| `actor_kind`, `actor_person_id` | | who did it |

- A release row has the same payment, charge and source as its original and exactly the minus amount. A release is always whole. A smaller cover is a release followed by a new allocation.
- Indexes: `(charge_id)`, `(payment_id)`.

**`payment_draws`** (add only): which payment money going back out comes from

| Column | Type | Rule |
|---|---|---|
| `out_payment_id` | `uuid` | required, references `payments`. A refund, or the reversal of an `in` payment |
| `source_payment_id` | `uuid` | required, references `payments`. The `in` payment the money is taken from |
| `amount_sen` | `integer` | required, never zero. Above zero, except on a release row |
| `reverses_draw_id` | `uuid` | optional, references `payment_draws`, unique when set |
| `actor_kind`, `actor_person_id` | | who did it |

- A release row has the same two payments as its original and exactly the minus amount, and is always whole.
- Indexes: `(out_payment_id)`, `(source_payment_id)`.
- The **unused** part of an `in` payment is its amount, minus the allocations from it, minus the draws on it. This one number is what stops refunded money from being spent again.

**Two read views** in `public`, both `with (security_invoker = true)` and revoked from the browser roles:
- `charge_states`: per charge that is not a reversal row: `charge_id`, `club_id`, `person_id`, `payer_person_id`, `pot`, `kind`, `booking_id`, `amount_sen`, `reversed boolean`, `allocated_sen`, `open_sen` (zero when reversed, else amount minus allocated).
- `payment_states`: per payment that is not a reversal row: `payment_id`, `club_id`, `payer_person_id`, `direction`, `method`, `amount_sen`, `reversed boolean`, `allocated_sen`, `drawn_sen`, `unused_sen` (amount minus allocated minus drawn for direction `in`, zero for `out`).

Later features read "is this booking paid" from `charge_states`, never from a stored flag. A booking is paid when every charge for it that is not reversed has `open_sen = 0`. A booking with no such charge (a zero price) has nothing to pay.

### How a balance is worked out

- The **family** of a person is that person plus everyone whose `merged_into_id` points at them. `app.resolve_person(id)` returns the winner for a merged id, and the id itself otherwise.
- **Owed** = the sum of `open_sen` over the charges whose payer is in the family.
- **Credit** = the sum of `unused_sen` over the `in` payments whose payer is in the family.
- Both sums are per club. A person with no rows gets zero for both. No member row is needed to ask.
- New charges and payments never name a merged person: `app.add_charge` and `app.record_payment` resolve every person id first. The one exception is a reversal row, which keeps the ids of its original. The family sums take care of it.
- The payer of a new charge is `app.payer_for(person)`: the resolved person's `responsible_person_id` when set, else the resolved person, then resolved once more.

### Data model sketch: tables for later slices

These are the target. The slice named creates each one, and its own spec may refine the columns, inside the rule in AC-17. A column added later to an add only table stays empty on the old rows for good, so anything a money row must know from day one is already in the tables above.

| Table | Slice | Columns that matter | Points at |
|---|---|---|---|
| `helper_powers` | 1 (feature 5) | one row per helper per power, the power list is feature 5's | `club_members` |
| `payment_proofs` | 2 | `person_id`, `path`, `fingerprint`, `claimed_amount_sen`, `status` (`sent`, `rejected`, `approved`), `reject_reason`, who decided and when | `people`. Adds an optional `proof_id` to `payments` |
| `payment_proof_targets` | 2 | what the sender asked the receipt to cover | `payment_proofs`, then a `charges` row or a `people` row |
| `cash_handovers` | 2 | `from_person_id`, `to_person_id`, `amount_sen`, add only | `people` |
| activity record | 2 (feature 26) | its own spec. Money rows already carry the actor | |
| `waitlist_entries` | 4 | `game_id`, `person_id`, `position`, `party_size`, `offer_status`, `offer_expires_at` | `games`, `people` |
| attendance | 5 (feature 27) | optional columns on `bookings`: turned up, no show mark, the device time | |
| level | 5 (feature 15) | an optional column on `club_members` | |
| `squad_members` | 7 | `person_id`, `shirt_number`, `position`, `joined_at`, `left_at`. One open stay per person | `people` |
| `teams` | 7 | `name`, `is_own` | `clubs` |
| `seasons` | 7 | `name`, `starts_on`, `ends_on` | `clubs` |
| `competitions` | 9 | `name`, `kind` (`league`, `cup`), plus a `competition_teams` list with a points adjustment and a note | `seasons`, `teams` |
| `fixtures` | 7 | `kind` (`friendly`, `league`, `cup`), `home_team_id`, `away_team_id`, optional `competition_id` and `round`, `starts_at`, `status` (`scheduled`, `played`, `postponed`, `abandoned`, `walkover`), goals and penalties per side, `periods`, optional `cost_sen` | `teams`, `competitions`, `fields` |
| `fixture_participants` | 7 and 8 | one row per person per fixture: `capacity` (`squad`, `trialist`, `guest`), `answer`, `lineup_slot`, `turned_up`, `periods_played` | `fixtures`, `people` |
| `match_events` | 8 | `kind` (goal, assist, card, clean sheet, man of the match, own goal by opponent), optional `person_id`, optional `period` | `fixtures`, `people` |
| `fee_splits` and `fee_split_shares` | 10 | `fixture_id`, `version`, `total_cost_sen`, `basis`, published time, then one share per person. Adds an optional `fee_split_id` and `fixture_id` to `charges` | `fixtures`, `people` |
| `expenses` | 10 | add only money out: `pot`, `kind` (including a move between pots), `amount_sen`, optional game or fixture, optional `paid_by_person_id` with the `grant` payment it created, optional row it reverses | `games`, `fixtures`, `people`, `payments` |

How the scope's later needs fit the built core:
- A guest, managed player, walk up or trialist is a `people` row, so a booking, a charge or a match event points at them like at anyone else.
- A rain off or a free cancel is a reversal of the booking's charge. Money already paid is released and becomes credit with no extra step.
- A price change or a part charge is a reversal plus a new charge, or an `adjustment` charge for extra owed.
- Forgiving a debt is a reversal of that charge. Credit by hand is a `grant` payment.
- "Paid (credit)" in feature 8 is an allocation whose `source` is `auto`.
- A split done again (slice 10) is a new `fee_splits` version, with one extra charge or one reversal per player for the difference.
- Whether social credit may pay team charges becomes a club setting. `app.apply_credit` gets the rule then. The tables do not change.
- Writing off leftover credit when a person is removed (feature 24) widens the `payments` method list by one value. A move between pots is an `expenses` row kind (slice 10).

### State transitions

- **Booking**: `active` to `cancelled` (the player left) or to `removed` (an admin took them off). Moving changes `spot_id` on the active row. Booking again makes a new row. An ended booking never becomes active again.
- **Game**: `open` to `cancelled` or to `closed`. Neither goes back.
- **Spot**: `open` to `closed` and back, only through feature 6's function.
- **Club member**: `active` and `blocked` go both ways. `merged` and `removed` are set by features 5 and 24.
- **Charge**: open (some amount not covered), paid (`open_sen = 0`), reversed. Worked out, never stored.
- **Payment**: live or reversed. Worked out, never stored.

### API surface

No screen calls these yet. The inner helpers are building blocks that later `app` functions call after doing their own permission checks. The system actions are the request safe doors for server work and for tests.

**Inner helpers** (`app`, `security definer`, `set search_path = ''`, no grant to any role unless said). They trust their caller for permission and record the actor they are given. The five that change nothing (`resolve_person`, `payer_for`, `lock_club_money`, `balance`, `money_by_pot`) take no actor, which is the one exception to spec 0001's "actor first" rule.

| Function | Key inputs | Returns | Key errors |
|---|---|---|---|
| `app.resolve_person(person_id)` | | the winner's id, or the same id | `person_not_found` |
| `app.payer_for(person_id)` | | the payer's id | `person_not_found` |
| `app.lock_club_money(club_id)` | | nothing. Locks the club row with `for no key update` until the transaction ends | `club_not_found` |
| `app.add_charge(actor, club_id, person_id, pot, kind, amount_sen, booking_id?, reason?)` | amount above zero | `charge_id` | `invalid_amount`, `reason_required`, `not_a_member`, `invalid_input` |
| `app.record_payment(actor, club_id, payer_person_id, direction, method, amount_sen, received_by_person_id?, received_at?, note?, charge_ids[]?)` | amount above zero | `payment_id` | `invalid_amount`, `reason_required`, `not_enough_credit`, `charge_not_found`, `not_a_member`, `invalid_input` |
| `app.apply_credit(actor, club_id, payer_person_id)` | | the sen newly allocated | |
| `app.reverse_charge(actor, charge_id, reason)` | | the reversal row's id | `charge_not_found`, `charge_already_reversed`, `reason_required` |
| `app.reverse_payment(actor, payment_id, reason)` | | the reversal row's id | `payment_not_found`, `payment_already_reversed`, `payment_already_refunded`, `reason_required` |
| `app.balance(club_id, person_id)` | | `owed_sen bigint`, `credit_sen bigint` | `person_not_found` |
| `app.money_by_pot(club_id, from_time, to_time)` | | per pot: `charged_sen`, `settled_money_sen`, `settled_grant_sen`, `open_sen` | |

**One lock for all money.** Every helper that writes money starts with `app.lock_club_money(club_id)`, so the money steps of one club run one at a time. The lock is held to the end of the transaction. Nothing else takes this lock, so bookings and reads are not slowed.

What each money helper does, step by step, after taking the lock:
- **`add_charge`**: resolve the person and work out the payer. Check the payer has a member row in the club. When `booking_id` is given, the booking must be in the same club and its person must resolve to the same person, else `invalid_input`. Insert the row. Run `apply_credit` for the payer.
- **`record_payment`, direction `in`**: resolve the payer and check the member row. Insert the payment. For each named charge, in the order given, insert an allocation with source `named` for the smaller of its open amount and what is left of the payment (a charge that is already paid is skipped). A named charge must be in the same club, not a reversal row and not reversed, else `charge_not_found`. Then run `apply_credit` for the sender. Method `grant` needs a note.
- **`record_payment`, direction `out`** (a refund): `charge_ids` must be empty and the method must not be `grant`, else `invalid_input`. Check `amount_sen` is not above the payer's credit, else `not_enough_credit`. Insert the payment. Insert draws on the family's `in` payments that have unused money, oldest first (`received_at`, then `id`), until the draws add up to exactly `amount_sen`.
- **`apply_credit`**: walk the family's open charges oldest first (`created_at`, then `id`) and the family's `in` payments with unused money oldest first (`received_at`, then `id`), inserting allocations with source `auto` until one side runs out. Reversal rows are never a source.
- **`reverse_charge`**: insert a release row for each live allocation on the charge, then insert the reversal charge. Then run `apply_credit` for the charge's payer and for each sender whose money was released.
- **`reverse_payment` of an `in` payment**: if any draw on it is live, stop with `payment_already_refunded` (reverse the refund first). Insert a release row for each of its live allocations. Insert the `out` reversal row, then one draw on the original for its whole amount, so nothing of it is left unused. Then run `apply_credit` for the sender and for the payer of every charge that was reopened.
- **`reverse_payment` of an `out` payment** (a refund recorded by mistake): insert a release row for each of its live draws, insert the `in` reversal row, then run `apply_credit` for the payer.

**System actions** (`app`, `security definer`, execute granted to `service_role` only). Each refuses any actor whose kind is not `system` (`not_allowed`). It then takes `pg_advisory_xact_lock(hashtextextended(request_id::text, 0))`, so two calls with one id run one after the other, calls `app.find_request`, runs the helper, and stores the result with `app.save_request` in the same transaction.

| Action | Stored and returned result (JSON) |
|---|---|
| `app.system_add_charge(actor, request_id, ...)` | `charge_id`, `open_sen` (what is still open on this charge after credit was used) |
| `app.system_record_payment(actor, request_id, ...)` | `payment_id`, `allocated_sen`, `unused_sen` (both for this payment only) |
| `app.system_reverse_charge(actor, request_id, charge_id, reason)` | `reversal_charge_id`, `released_sen` |
| `app.system_reverse_payment(actor, request_id, payment_id, reason)` | `reversal_payment_id`, `released_sen` |

**Wrappers** (`api`, `security invoker`, execute granted to `service_role` only). Each builds the actor with `app.system_actor()` and passes its arguments through. Argument names have no prefix, as in the foundation.

| Wrapper | Calls |
|---|---|
| `api.system_add_charge(request_id, club_id, person_id, pot, kind, amount_sen, booking_id, reason)` | `app.system_add_charge` |
| `api.system_record_payment(request_id, club_id, payer_person_id, direction, method, amount_sen, received_by_person_id, received_at, note, charge_ids)` | `app.system_record_payment` |
| `api.system_reverse_charge(request_id, charge_id, reason)` | `app.system_reverse_charge` |
| `api.system_reverse_payment(request_id, payment_id, reason)` | `app.system_reverse_payment` |
| `api.system_balance(club_id, person_id)` | `app.balance` |
| `api.system_money_by_pot(club_id, from_time, to_time)` | `app.money_by_pot` |

`app.balance` and `app.money_by_pot` are also granted to `service_role`, since the two read wrappers run as the caller.

**`money_by_pot`, exactly**: it takes the charges of the club that are not reversal rows and whose `created_at` is at or after `from_time` and before `to_time`. Per pot, `charged_sen` is the sum of their amounts, leaving out reversed charges. The two settled sums count every allocation on those charges, made at any time, split by whether the payment's method is `grant`. `open_sen` is the sum of their `open_sen`. Credit not yet used belongs to no pot and is read from `app.balance`.

**App code**:
- `getClubSettings()` in `src/lib/club.ts` reads `time_zone` and `currency` from the club row whose id is `DEFAULT_CLUB_ID`, through the secret key client. It is wrapped in React `cache()` so one request reads it once. This is not a shared cache: the values are the same for every visitor.
- If the row is missing or the read fails, it throws (this is an unexpected failure, not a typed result) after logging `club.settings_unavailable`. There is no fallback value. `pnpm build` must not need the database: a route that would read the club at build time is made dynamic, following the Next.js docs in `node_modules/next/dist/docs/`.
- `src/lib/errors.ts` gains the new error names, all mapped to `errors.general` for now. A feature that shows one on a screen gives it its own message then.

### Value sourcing

| Action | Value produced / displayed | Source |
|---|---|---|
| Any write here | who did it (`actor_kind`, `actor_person_id`) | the actor argument, built by the `api` wrapper (spec 0001) |
| Any write here | `club_id` of a child row | copied from the parent row. For a charge or payment with no parent, the `club_id` argument, which the caller takes from the record acted on (spec 0001, "The club") |
| Any write here | `id`, `created_at` | column defaults (`gen_random_uuid()`, the database clock) |
| `add_charge` | `payer_person_id` | `app.payer_for(person_id)`: `people.responsible_person_id`, else the person, after `app.resolve_person` |
| `add_charge` | `amount_sen` for a booking | the caller (feature 7): `spots.price_sen` when set, else `games.price_sen` |
| `add_charge` | `pot` | the caller: `social` for a booking, `team` for team fees (slice 10) |
| `record_payment` | `amount_sen` | the caller: the amount the approver confirms was really received (feature 8) |
| `record_payment` | `received_at` | the argument when given, else the database clock |
| `record_payment` | `received_by_person_id` | the argument. Required for cash, where it is the admin who took or handed over the money |
| `record_payment` | which charges are covered | `charge_ids` in the order given, then the sender's open charges by `created_at`, `id` |
| `record_payment`, a refund | which payments it draws on | the family's `in` payments with `unused_sen` above zero, by `received_at`, `id` |
| An allocation | `source` | `named` when the charge came from `charge_ids`, `auto` when `apply_credit` made it. A release copies its original |
| `reverse_charge`, `reverse_payment` | every column of the reversal row but the amount sign, direction and reason | copied from the original row |
| `balance` | `owed_sen` | sum of `charge_states.open_sen` for payers in the family |
| `balance` | `credit_sen` | sum of `payment_states.unused_sen` for `in` payments of payers in the family |
| `balance` | the family | `people.merged_into_id` |
| `money_by_pot` | all four sums | as written under "`money_by_pot`, exactly" |
| `getClubSettings()` | time zone, currency | `clubs.time_zone`, `clubs.currency` for `DEFAULT_CLUB_ID` |
| The request safe result | the stored JSON | `public.request_log.result` for that `request_id` |

### Key invariants

Held by constraints and triggers, so a bug in a function cannot break them:
- One active booking per spot. One active booking per person per game. A booking's spot is in the booking's game.
- One phone per person. One sign in per person. One member row per person per club. One owner per club.
- Money rows are final: one trigger function, `app.reject_change()`, runs before update and before delete on each row, and before truncate on the statement, for `charges`, `payments`, `allocations` and `payment_draws`. It raises `money_rows_are_final`.
- A charge is reversed at most once, a payment is reversed at most once, an allocation or a draw is released at most once (unique indexes on the four `reverses_` columns).
- A trigger on `allocations` insert locks the charge row and the payment row (`for no key update`, which is a lock and not an update), then refuses the insert with `over_allocated` unless all of these hold: the same club on all three rows, the payment is direction `in` and not a reversal row, the charge is not a reversal row and not reversed, the allocations on the charge add up to between zero and its amount, and the allocations plus draws on the payment add up to between zero and its amount. A release row must also match its original (same payment, charge and source, exact minus amount, the original not itself a release).
- A trigger on `payment_draws` insert locks both payment rows the same way, then refuses with `over_allocated` unless: the same club, the source is direction `in` and not a reversal row, the out payment is direction `out`, the allocations plus draws on the source add up to between zero and its amount, and the draws for the out payment add up to between zero and its amount. A release row must match its original.
- A trigger on `charges` insert checks a reversal row against its original (see `charges`).
- A trigger on `payments` insert checks a reversal row against its original (see `payments`).

Held by the functions:
- Every money step holds the club's money lock, so sums read inside a step cannot change under it.
- A refund is drawn in full: its draws add up to exactly its amount. So is the reversal of an `in` payment.
- New charges and payments never name a merged person (reversal rows excepted).
- After a step, no payer it touched has both an open charge and unused credit.

### Security model

- No browser role can reach any of this. The tables and views have row level security on with no policy, and nothing here is granted to `anon` or `authenticated`.
- Only `service_role` (the server's secret key) can run the six wrappers. The system actions also check that the actor kind is `system`.
- The inner helpers that write have no grant at all. A later `app` function that calls one (book a spot, approve a receipt) must check the acting person's permission first. The role it checks is `club_members.role` for the actor's person in the club of the record acted on.
- Personal data held here: names and phone numbers. Phones are never logged in full (spec 0001). The consent, retention and removal rules are feature 24's, and this model gives it what it needs (`removed_at`, with name, phone and sign in wiped while money and history rows stay).
- The actor columns on money rows are the minimum audit trail. The full activity record is feature 26.

### Configuration required

- `DEFAULT_CLUB_ID`: now required in every environment, value `00000000-0000-4000-8000-000000000014`. Update `src/lib/env.ts`, `.env.example` and `docs/setup/environments.md`.
- The Supabase local config turns the seed file on. The seed creates its money rows by calling the `app` helpers with a system actor, never by direct inserts, so credit is applied the normal way. Note in `docs/setup/environments.md` that a reset of a linked cloud project would also run the seed, and must never be run against the live project.

### Critical test scenarios

- Happy path: the system adds a 1500 sen social charge, then records a 1500 sen transfer. Balance reads owed 0 and credit 0, and `charge_states.open_sen` is 0, verifies **AC-5**, **AC-6**
- Happy path: one 5000 sen payment naming a friend's 1500 sen charge covers it (source `named`), then the sender's own oldest charges (source `auto`), and the rest stays as the sender's credit, verifies **AC-6**, **AC-7**
- Happy path: a payer with 2000 sen credit gets a new 1500 sen charge and it is paid at once, verifies **AC-7**
- Failure case: two inserts of an active booking for the same spot at the same moment. Exactly one is saved, verifies **AC-2**
- Failure case: a second active booking for the same person in the same game, and a booking whose spot is from another game, are both refused, verifies **AC-3**
- Failure case: update, delete and truncate on each of the four money tables are refused for the secret key role, verifies **AC-4**
- Failure case: reversing a paid charge releases the money to the sender's credit. A second reversal gives `charge_already_reversed`, verifies **AC-8**
- Failure case (the refund must not be spent twice): a 5000 sen payment with no charges, a 5000 sen refund, then a new 1500 sen charge. The charge stays open, credit is 0 and owed is 1500. A refund above credit gives `not_enough_credit`, verifies **AC-9**
- Failure case: reversing an `in` payment reopens the charges it covered, and other credit of that payer then covers them. Reversing a payment that was partly refunded gives `payment_already_refunded`. Reversing the refund first, then the payment, works, verifies **AC-9**, **AC-7**
- Failure case: two payments for the same payer recorded at the same moment never allocate more than the charge. A direct insert of an oversized allocation or draw gives `over_allocated`, verifies **AC-10**
- Report: a social charge settled by a transfer and a team adjustment settled by a grant show in their own pot and their own settled column. A charge made before `from_time` is left out, one made exactly at `from_time` is in, verifies **AC-11**
- Guest: a charge for a person with a responsible person lands on that payer. Clearing the link afterwards does not move it, verifies **AC-12**
- Merge: setting `merged_into_id` on a person with an open charge makes the winner's balance include it, and a new charge named for the loser is stored for the winner, verifies **AC-5**
- People: two people with the same phone, and two with the same sign in, are refused. A person with neither is saved, verifies **AC-1**
- Names: two `account` members named `Ali` and `ali` are refused, two guests named `Ali` are saved, verifies **AC-13**
- Club: after a reset the club row exists and `getClubSettings()` returns its values, verifies **AC-14**
- Repeat: the same `request_id` sent twice to `api.system_record_payment`, one after the other and both at once, makes one payment row and returns the same result, verifies **AC-15**
- Auth/permission: a visitor and a signed in test phone cannot select from any new table or view and cannot run any new wrapper, verifies **AC-16**

## Build plan

Tracer Bullet: first one thin real thread from a club to a balance, through the tables, a function, a wrapper and the app's club read. Then each strand is thickened.

1. **Thread, part one (people and the pitch).** Migration `core_people_games`: `clubs` with the seeded row, `people`, `club_members`, `fields`, `games`, `spots`, `bookings`, with every constraint, index and unique rule above, row level security on, and the two foreign keys owed to the foundation tables. Run `pnpm db:types`. Point `getClubSettings()` at the club row and make `DEFAULT_CLUB_ID` required, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-13**, **AC-14**
2. **Thread, part two (money, happy path only).** Migration `core_money`: `charges`, `payments`, `allocations`, `payment_draws`, `person_merges`, the two views, then `resolve_person`, `payer_for`, `lock_club_money`, `add_charge`, `record_payment` (direction `in`), `apply_credit`, `balance`, with the system actions (including the request id lock) and wrappers for add charge, record payment and balance. The thread now runs: seeded club, a person, a charge, a payment, a balance read through `api`, satisfies **AC-5**, **AC-6**, **AC-7**, **AC-12**, **AC-15**
3. **Thicken: money rows are final.** `app.reject_change()` on the four money tables, the unique indexes on the `reverses_` columns, and the four insert triggers (allocation limits, draw limits, charge reversal shape, payment reversal shape), satisfies **AC-4**, **AC-10**
4. **Thicken: corrections.** `reverse_charge`, `reverse_payment`, refunds (direction `out`, with draws) and the `grant` method, with their system actions and wrappers, satisfies **AC-8**, **AC-9**
5. **Thicken: reports.** `money_by_pot` and its wrapper, satisfies **AC-11**
6. **Close the surface.** New names in `src/lib/errors.ts`, grants and revokes checked, `pnpm db:advisors` clean, `pnpm db:types` with no diff, `docs/setup/environments.md` updated, satisfies **AC-16**
7. **Local seed.** `supabase/seed.sql` and the local config switch, satisfies **AC-18**
8. **Target check.** Read the later slices table against the built schema and confirm each lands by adding only, satisfies **AC-17**

## Consequences

**Positive**:
- A balance can never drift, because it is not stored. It is the sum of rows nobody can change.
- A rain off, a free cancel and a forgiven debt are all the same step (reverse the charge), and money already paid becomes credit by itself.
- One receipt can cover a player, their guests and a friend, because an allocation is its own row.
- Refunded or reversed money cannot be spent again, because every sen going out is tied to the payment it came from and a trigger counts it.
- A second club later needs new rows only: the people stay global and every other table already carries `club_id`.
- Later money features (receipts, cash, fees, spending) attach to the money tables without changing them.

**Negative / tradeoffs**:
- "Is this booking paid" is a sum over allocations, not a column. Every list that shows paid and unpaid reads `charge_states`. At club size this is instant. A much larger club would need a stored summary, added as a speed up.
- The money functions are the hardest code in the app so far: release rows, reversal rows and draws. They need careful tests before any screen leans on them.
- All money steps of one club run one at a time. Each takes a few milliseconds, so this is invisible for one club, and it would need a finer lock only at a scale this app does not plan for.
- Money rows cannot be fixed by hand, not even by the builder in the SQL editor. A wrong row is corrected only by a reversal, which is the point but will feel slow during building.
- Every money read for a person must go through the family (the merge link). A query that sums `charges` by `payer_person_id` alone is wrong after the first merge. Use `app.balance` and the views.
- A child row's `club_id` is trusted to match its parent because functions copy it. No constraint proves it. This is fine with one club and must be looked at again when a second organizer joins.
- The team tables are designed before the owner answered the questions for slices 7 to 10. Their columns will move. Only the built core is promised.
- `DEFAULT_CLUB_ID` becomes required, so every environment needs it set before the next deploy.

**Neutral**:
- Three changes from what was picked in the design talk, each explained in [rationale.md](rationale.md): credit given by hand is a `grant` row in `payments` (not a minus `adjustment` charge), the lock is one per club (not one per payer), and a fourth money table, `payment_draws`, was added after the cross check found that a refund could be spent twice.
- Payment reversal was added beyond the list agreed in the design talk, so that an approval made by mistake can be undone like any other money step.
- Money amounts are `integer` sen per row (up to about 21 million ringgit) and `bigint` in sums.
- The merge action, helper powers, receipts, the waitlist and the activity record are not built here. Their specs own them.

## Follow-up

- [ ] Feature 5 (sign in and roles): owns the merge action and its undo. It must keep merge links flat, refuse or settle a merge where both people hold an active booking in one game, set the loser's member row to `merged`, wipe the loser's phone and sign in link, and then take the club's money lock and run `app.apply_credit` for the winner in each club, so the winner's credit covers the loser's open charges.
- [ ] Feature 5: adds `helper_powers` and the first permission check against `club_members.role`.
- [ ] Feature 6 (game creation): owns the function that creates spots from `players_per_side` and `player_limit` and keeps the open spot count equal to the limit.
- [ ] Feature 8 (payments): adds `payment_proofs`, `payments.proof_id` and `cash_handovers`, and decides the debt limit setting on `clubs`.
- [ ] Feature 22 (team fees): the owner's answer on one pot or two becomes a club setting that `app.apply_credit` obeys. A move between pots is recorded as an `expenses` row.
- [ ] Feature 24 (privacy): decides what a removed member's display name shows, uses `removed_at` with the wipe rules here, and adds a write off method to `payments` if leftover credit is to be cleared.
- [ ] Many organizers (deferred): add a proof that a child's `club_id` matches its parent (a two column foreign key) before a second club's data arrives.
- [ ] Set `DEFAULT_CLUB_ID` in `.env.local`, in Vercel and in the checks workflow when this is built.
