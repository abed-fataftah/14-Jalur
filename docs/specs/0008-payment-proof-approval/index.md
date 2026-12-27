# 0008. Payment proof and approval

**Date**: 2026-12-27
**Status**: In Progress

## Summary

Players pay by QR or bank transfer, then send the receipt picture in the app with one "I've paid" step. The owner (or a helper he allows) approves it with the amount really received, rejects it with a reason from a short list, or marks cash by hand, and every booking shows a clear money state. Money still uses the add only tables from spec 0002, so an approval is a new `payments` row and nothing is ever edited or erased. The feature is split into four child specs built in order: receipts and approval first, then cash, then pay timing and booking blocks, and last the automatic receipt reading and bank statement matching, so the owner has a working flow before any of the clever checks exist.

## Structure

| Child spec | What it is | Decision it supports |
|---|---|---|
| [0001-proof-approval.md](0001-proof-approval.md) | Sending a receipt, the approval queue, approve and reject, the paid and unpaid board, the owed list, the player money page, the club QR and payment settings | How a receipt becomes money, and what every screen shows |
| [0002-cash-handovers.md](0002-cash-handovers.md) | Marking cash, cash held per helper, handing cash to the owner | How cash is recorded and traced to the person holding it |
| [0003-pay-timing-limits.md](0003-pay-timing-limits.md) | Pay first games with a hold timer, the due and block limits for social games, the admin exception | When an unpaid spot frees, and when a player may no longer book |
| [0004-receipt-reading-statement.md](0004-receipt-reading-statement.md) | Reading the receipt picture with the Claude API, the checks it raises, the one tap "matches" pile, reuse warnings, Maybank CSV statement matching | How the app does the checking so the owner does not open each receipt |

Build them in this order. Each child is complete enough to build from on its own, and each ends with the feature still working end to end.

## Requirements

The acceptance criteria live in the child specs and are numbered once across the whole umbrella, so `AC-12` means the same thing everywhere:

- AC-1 to AC-22: [0001-proof-approval.md](0001-proof-approval.md)
- AC-23 to AC-29: [0002-cash-handovers.md](0002-cash-handovers.md)
- AC-30 to AC-40: [0003-pay-timing-limits.md](0003-pay-timing-limits.md)
- AC-41 to AC-52: [0004-receipt-reading-statement.md](0004-receipt-reading-statement.md)

**User stories**:
- As a player, I want to pay by QR and send the receipt in two taps, so that I never have to send a screenshot by chat and wait.
- As a player, I want to pay for myself and a friend in one transfer, so that we do not each send small amounts.
- As the owner, I want receipts that clearly match to land in one pile I approve at once, so that I only look at the odd ones.
- As the owner, I want each game day to show who paid and who did not, so that I can chase the right people at the field.
- As the owner, I want to know how much cash each helper is holding, so that money taken at the field never goes missing.
- As the owner, I want an unpaid spot on a pay first game to free on its own, so that the spot goes to someone who will pay.

## Decision

**Chosen option**: Option 2: Receipts as their own records that become add only payments on approval, built as four children in Tracer Bullet order.

A receipt is a `payment_proofs` row with a small status, an approval writes one normal `in` payment through `app.record_payment` (linked by `payments.proof_id`), every booking's money state is worked out at read time from `charge_states` and the waiting receipts, and automatic reading is a background job that only ever adds checks, never approves.

**Implementation skills**: `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design (shared contract across the children)

### Data model (the confirmed target)

Each child creates only its own part in its own migration. Every new table has `club_id` (required, references `clubs`), `id uuid` primary key, `created_at`, row level security on, and is revoked from `anon` and `authenticated`, like every table so far.

**Changed tables**

| Table | Change | Child |
|---|---|---|
| `clubs` | `payee_names text[]` not null default `'{}'` (names a receipt may show as the beneficiary) · `payment_qr_path text` optional (object in the `club-assets` bucket) · `bank_name text`, `bank_account_no text`, `bank_account_holder text`, all optional (shown on the transfer tab) | 1 |
| `clubs` | `pay_due_days integer` not null default 3, check 1 to 30 · `pay_block_days integer` not null default 10, check above `pay_due_days` and at most 60 | 3 |
| `payments` (add only) | `proof_id uuid` optional, references `payment_proofs`. Copied onto the reversal row of a payment that has one | 1 |
| `games` | `payment_timing text` not null default `'later'`, check `later` or `first` · `hold_minutes integer` optional, check in (30, 60, 120, 1440), required exactly when `payment_timing = 'first'` | 3 |
| `bookings` | status check adds `expired` · `hold_until timestamptz` optional, set only while the booking is `active` · `hold_restarted_by_withdraw boolean` not null default false (child 3, AC-35) | 3 |
| `club_members` | `block_exempt boolean` not null default false · `block_exempt_note text` optional, 1 to 200 characters, required exactly when `block_exempt` | 3 |

**New tables**

`payment_proofs` (child 1)

| Column | Type | Rule |
|---|---|---|
| `person_id` | `uuid` | required, references `people`. The sender: whose money it is, and the payer of the payment an approval makes. Resolved through merges when written |
| `uploaded_by_person_id` | `uuid` | required, references `people`. The sender, or the admin who attached it for them |
| `path` | `text` | required, unique. Object path in the `receipts` bucket |
| `fingerprint` | `text` | required, SHA-256 of the original picture as the browser reported it (64 hex characters). Advisory only, a client can set it |
| `stored_hash` | `text` | optional, SHA-256 of the stored object's bytes, written by the reading job (child 4). The reuse checks trust this one |
| `method` | `text` | required, `qr` or `transfer` (the tab used on the pay screen; an admin picks it when attaching) |
| `claimed_amount_sen` | `integer` | required, 1 to 999999 |
| `status` | `text` | `sent`, `approved`, `rejected` or `withdrawn`, default `sent` |
| `reject_reason` | `text` | `amount_mismatch`, `unreadable`, `wrong_account`, `already_used` or `no_money_arrived`. Set exactly when status is `rejected` |
| `decided_by_person_id` | `uuid` | references `people`. Set exactly when status is `approved` or `rejected` |
| `decided_at` | `timestamptz` | set exactly when `decided_by_person_id` is set |
| `version` | `integer` | not null default 1, raised on every status change. The queue sends it back so a stale screen gets `proof_changed` |

- A trigger allows only these moves: `sent` to `approved`, `rejected` or `withdrawn`; `approved` to `sent` and `rejected` to `sent` (undo only, through the undo path). `withdrawn` is final. Columns other than the status group and `version` never change.
- Indexes: `(club_id, status, created_at)`, `(person_id, created_at)`, `(fingerprint)`.

`payment_proof_targets` (child 1)

| Column | Type | Rule |
|---|---|---|
| `proof_id` | `uuid` | required, references `payment_proofs` |
| `position` | `integer` | required, 1 and up, unique per proof. The order the sender gave |
| `kind` | `text` | `booking`, `person` or `balance` |
| `booking_id` | `uuid` | references `bookings`. Set exactly when kind is `booking` |
| `person_id` | `uuid` | references `people`. Set exactly when kind is `person` |

- A proof has 1 to 10 targets. At most one `balance` target. Unique `(proof_id, booking_id)` and `(proof_id, person_id)` where set. Add only.

`receipt_readings` (child 4): `proof_id` primary key references `payment_proofs`; `status` `pending`, `read` or `failed`; `reference_id text`, `paid_at timestamptz`, `amount_sen integer`, `payee_name text`, all optional; `checks text[]` not null default `'{}'`; `model text`; `read_at timestamptz`. (Tries are counted by the `jobs` row, so the reading keeps no count of its own.) Index on `(club_id, reference_id)` where `reference_id` is set.

`bank_statements` (child 4): `bank text` check `maybank`; `path text` (object in the `statements` bucket); `period_from date`, `period_to date`; `line_count integer`; `uploaded_by_person_id`.

`bank_statement_lines` (child 4): `statement_id` references `bank_statements`; `posted_at timestamptz`; `amount_sen integer` above zero (money in only); `reference text` optional; `description text`; `line_no integer` (its position in the file); `line_key text` unique per club; `match_state text` `none`, `matched` or `ambiguous`, default `none`; `matched_proof_id uuid` optional, references `payment_proofs`, unique when set, set exactly when `match_state = 'matched'`. These two columns are the only ones that change after insert.

`cash_handovers` (child 2, add only): `from_person_id`, `to_person_id` (both reference `people`), `amount_sen integer` never zero, above zero except on a reversal row, `reverses_handover_id` optional and unique when set, `note text` optional, `actor_kind`, `actor_person_id`.

**Merges (spec 0004).** Every new column that points at `people` joins the repoint list in `app.merge_people` and `app.undo_merge`: `payment_proofs.person_id`, `uploaded_by_person_id`, `decided_by_person_id`; `payment_proof_targets.person_id`; `cash_handovers.from_person_id`, `to_person_id`, `actor_person_id`; `bank_statements.uploaded_by_person_id`. The add only `cash_handovers` rows follow the same merge exception spec 0004 already uses for money rows (repointed by the merge itself, never by app code). Every read in this feature (pay state, held cash, reuse checks, owed list) still compares people through `app.resolve_person`, so a row written between a merge and its undo is read correctly.

**"Live" in this feature** means a row that is not itself a reversal row and has no reversal row pointing at it. "The payment of a proof" means its live `in` payment: `payments.proof_id` is not unique, because an undo followed by a new approval leaves a reversed payment and a new one for the same proof.

### Booking money state (worked out, never stored)

One SQL function, `app.booking_pay_state(booking_id)`, used by every screen and by the hold and block rules, returns `state`, `owed_sen`, `paid_by_person_id` and `waiting_proof_id`. `paid_by_person_id` is the payer of the payment behind the newest live `named` allocation on the booking's charges, set only when that payer differs from the charge payer (after `app.resolve_person`). The states, first match wins:

1. `free`: the booking has no live charge (a zero price).
2. `paid`: every live charge of the booking has `open_sen = 0` and at least one allocation on them is `named`. `paid_credit`: the same, but every live allocation on them is `auto` (credit already held paid it, spec 0002).
3. `proof_sent`: some open amount, and a `sent` proof **reaches** the booking.
4. `rejected`: some open amount, and the most recent decided proof that reaches it is `rejected`.
5. `unpaid`: anything else.

A proof **reaches** a booking when one of its targets is that booking, or is a `person` target equal to the booking charge's payer, or is the `balance` target and the proof's sender is the booking charge's payer. All person checks follow merges (`app.resolve_person`).

### What an approval does with the money

`app.approve_proof` turns the targets into one ordered charge list, then calls `app.record_payment(direction 'in', method = proof.method, amount = the approved amount, payer = the sender, received_at, charge_ids = that list)`. `received_at` is the reading's `paid_at` when the reading is `read` and that time falls between 14 days before the proof's `created_at` and its `created_at`; otherwise the proof's `created_at`. A date read from a picture never moves a payment outside that window, because `received_at` orders credit use.

- a `booking` target adds that booking's live open charges;
- a `person` target adds the open `social` charges whose payer is in that person's family, oldest first (`created_at`, then `id`);
- the `balance` target adds the open `social` charges whose payer is in the sender's family, oldest first.

Team charges are never picked up by a `person` or `balance` target. Whether social money may pay team charges is the open club setting of spec 0002, and feature 22 decides it.

The internal `app.record_payment` and `app.reverse_charge` / `app.reverse_payment` write no activity row of their own (only the `api.system_*` wrappers of spec 0007 do), so each write in this feature records exactly one activity row: its own action.

`approve_proof` returns `allocated` (the payment's live allocations, `named` and `auto`, each with charge, person, booking and amount) and `credit_sen` (the payment's `unused_sen` from `payment_states` after `apply_credit` ran). The result sentence is built from those, so it never claims credit that `apply_credit` already used.

Charges are taken in target `position` order, each charge once. `record_payment` covers them in that order with `named` allocations and then runs `apply_credit`, so a short amount leaves the rest owed and an amount over becomes the sender's credit (AC-6 and AC-7 of spec 0002). Building the `balance` list explicitly, rather than leaving it to `apply_credit`, keeps those bookings showing `paid`, not `paid_credit`.

### Shared rules

- **Permissions** live only in Postgres. Viewing or attaching a receipt needs `app.require_power(actor, club, 'payments', sender)`. Deciding one needs that power over the sender **and** over every person a `person` target names, and is refused `own_payment_not_allowed` when the sender or any `person` target resolves to the caller. Cash needs `'cash'` on the payer. Nobody decides or records their own money (spec 0004). The owner's own receipts are decided by a helper holding `payments` over the owner; the owner sees them in "Needs a look" with Approve and Reject turned off and the line "A helper with payment rights decides your own receipts". Club payment settings, the statement and handovers are `app.require_owner`.
- **Retries**: every wrapper that takes a `request_id` checks for an earlier result of that `request_id` before any other check (after `not_signed_in`) and returns it unchanged, so a retry after a lost reply never fails on state the first call already changed (for example the deleted pending upload).
- **Lock order**, the same in every function of this feature, to avoid deadlocks: game, then booking (by id order when several), then proof, then the money lock of spec 0002. A function takes only the locks it needs, but never out of this order.
- **Activity** (spec 0007): every new `api` wrapper that takes a `request_id` calls `app.record_activity` once after its writes and joins `RECORDED_WRAPPERS`. New actions: `proof_sent`, `proof_withdrawn`, `proof_approved`, `proof_rejected`, `cash_recorded`, `cash_handed_over`, `booking_expired`, `block_exempt_changed`, `payment_settings_changed`, `statement_imported`. Undoable: `proof_approved`, `proof_rejected`, `cash_recorded`, `cash_handed_over`. Each new action gets its shape check in `app.record_activity`, its Zod schema and its sentence in `src/features/activity/`.
- **Live screens**: every write in this feature sends the club's existing live signal with the topic `payments` (one signal per Server Action call, so "Approve all" sends one, not one per receipt), and the queue, the board and the owed list fetch again on it (spec 0001 live signal rule).
- **Feature folder**: `src/features/payments/` (`actions.ts`, `queries.ts`, `schemas.ts`, `components/`), with pure helpers (state labels, target expansion preview, CSV parsing) in `src/features/payments/lib/` and tested as plain functions. File storage helpers go in `src/lib/storage/`.
- **Money** is whole sen and shown only through `formatMoney()`. Every string comes from `messages/en.json`.

### Shared security model

- Receipt pictures and statement files sit in private buckets and are shown only through 5 minute signed links made by the server after the database says the caller may see them (spec 0001).
- A receipt picture is seen by the owner, helpers holding `payments` over the sender, the sender, and the admin who attached it. A player covered by someone else's receipt sees only "Paid by {name}", never the picture.
- Receipt pictures leave the app for one outside service, the Claude API (child 4). The privacy notice (feature 24) must say so.
- Bank statement lines are owner only.

### Configuration required

- `ANTHROPIC_API_KEY`: server only, read in `src/lib/env.ts`, used only by the receipt reading job (child 4). Never sent to the browser, never logged.
- Storage buckets created by migration: `club-assets` (private, child 1) and `statements` (private, child 4). `receipts` already exists in the plan of spec 0001; this feature sets its file size limit to 3 MB and its allowed types to `image/jpeg` and `image/webp` (the shrunk copies), and `club-assets` to 3 MB with `image/png`, `image/jpeg` and `image/webp`. `statements` takes `text/csv` up to 2 MB.
- Per environment by hand (add to `docs/setup/environments.md`): the Anthropic key in Vercel for each environment, and a spend limit on the Anthropic account.

## Build plan

The four children in order. Each child's own `## Build plan` holds its tasks, each tagged with the ACs it satisfies.

1. Child 1, receipts and approval: the thinnest thread first (one booking, one receipt, approve, paid), then reject, withdraw, targets, the queue, the board, the owed list, the money page, settings and undo. Satisfies **AC-1** to **AC-22**.
2. Child 2, cash and handovers. Satisfies **AC-23** to **AC-29**.
3. Child 3, pay first holds, the due and block limits and the exception. Satisfies **AC-30** to **AC-40**.
4. Child 4, receipt reading, the matches pile, reuse checks and the Maybank statement. Satisfies **AC-41** to **AC-52**.

## Consequences

**Positive**:
- Approval reuses the proven money functions of spec 0002, so short, over, credit and multi person payments need no new money logic.
- The owner gets a working receipts flow after child 1, before any outside service is involved.
- Nothing about money is ever stored as a flag, so a state can never go stale.

**Negative / tradeoffs**:
- `app.booking_pay_state` is computed per booking on every board and pitch read. At this club's size (tens of bookings per game) that is cheap, but it must stay set based in list queries, not called once per row from the app.
- `payment_proofs` is the first money adjacent table with a changing status. Its history relies on the activity record and its trigger, not on add only rows.
- Receipt pictures go to an outside service, which needs a line in the privacy notice and an Anthropic account to run and pay for.

**Neutral**:
- `bookings` gains its fourth status, `expired`, so every reader of booking status must handle it.
- The game form (spec 0005) gains the payment timing fields, and `app.place_booking` (spec 0006) gains the hold and block checks.

## Follow-up

- [ ] Feature 9 (notifications) sends: receipt approved, receipt rejected with its reason, spot freed by the timer, payment due and the warning before the block. This feature writes the state those notices read, and sends none itself.
- [ ] Feature 24: the privacy notice names the Claude API as the service that reads receipt pictures, and receipt pictures are removed after a set time while the proof and payment rows stay.
- [ ] Feature 11: on a cancelled game, a waiting receipt that is approved becomes credit with no extra step (it reaches no open charge), and the cancel flow must clear `hold_until`.
- [ ] Before child 4 step 5: get one real Maybank CSV export from the owner (with private lines blanked) and fix the column mapping of `parseMaybankCsv` to it. The spec names the shape, not the columns.
- [ ] `/sync`: add `src/features/payments/` and the `ANTHROPIC_API_KEY` setting to AGENTS.md, and the `claude-api` skill note (discovery was declined on 2026-12-21, so no skill was searched for).
