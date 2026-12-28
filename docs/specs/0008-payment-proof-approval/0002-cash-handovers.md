# 0008.2 Cash and handovers

Child of [0008. Payment proof and approval](index.md). Builds on child 1 (the board, the money view and the queue it adds buttons to).

## Summary

An admin who takes cash at the field marks it with one tap on the game board, on a player's money view, or in the receipts queue. The person who marks it is recorded as holding that cash. The owner sees how much cash each helper is holding and records it when a helper hands it over, so cash can always be traced to whoever has it.

## Requirements

**Acceptance criteria**:

- **AC-23**: On the game board, an unpaid, rejected or receipt sent row has "Paid cash". It opens a small dialog with the amount prefilled to what the booking owes now (editable, RM 0.01 to RM 9,999.99) and calls `api.record_cash(request_id, payer_person_id, amount_sen, booking_id, received_by_person_id, proof_id)` with the booking. That writes one `in` payment, method `cash`, payer = the booking charge's payer, covering the booking's open charges first and then the payer's credit rule (spec 0002). The row then shows "Paid, cash with {name}".
- **AC-24**: On a player's money view, "Paid cash" records cash toward their balance: the charge list is the payer's open charges oldest first, exactly like a `balance` target in the umbrella's approval rule. In the receipts queue, "Paid cash instead" on a `sent` proof records cash for the proof's sender with the proof's targets expanded the same way, and sets that proof to `withdrawn` in the same transaction. This button needs both `cash` and `payments` over the sender (only someone who may see the receipt may close it), else `not_allowed`. It is the one way besides AC-7 that a proof becomes `withdrawn`. The withdrawal is part of the single `cash_recorded` activity row (its payload carries `withdrawn_proof_id`), and it does not restart a pay first hold: the money that arrived covers the booking.
- **AC-25**: `received_by_person_id` is the caller unless the owner picks someone else, who must be the owner or an active helper holding `cash`, else `received_by_not_allowed`. A helper can only name themselves.
- **AC-26**: `api.record_cash` returns the earlier result for a used `request_id`, then refuses, in this order: `not_signed_in`, `not_allowed` (no `cash` power over the payer, or no `payments` power when a `proof_id` is given), `own_payment_not_allowed`, `invalid_amount`, `booking_not_found` (not in the club, or not `active` or `expired`), `received_by_not_allowed`, `proof_changed` (a `proof_id` that is not `sent`). It returns `payment_id`, `allocated`, `credit_sen` and `activity_id`.
- **AC-27**: `/admin/payments/cash` shows, for the owner, every person holding cash: held amount = their live cash `in` payments as `received_by_person_id`, minus live cash refunds they handed over (`out` payments with method `cash` and them as `received_by_person_id`), minus live handovers from them ("live" as the umbrella defines it: not a reversal row and not reversed). Each person opens to their cash entries newest first. A helper with `cash` sees only their own held amount and entries. The owner's own row shows what he holds but has no handover button.
- **AC-28**: The owner taps "Received from {helper}", amount prefilled to all they hold, and `api.record_handover(request_id, from_person_id, amount_sen, note)` writes a `cash_handovers` row to the owner. It refuses `not_allowed` (caller is not the owner), `invalid_amount`, `more_than_held` (above what that helper holds), `invalid_input` (from the owner himself).
- **AC-29**: Undo of `cash_recorded` follows spec 0007's money undo with the `cash` power and reverses the payment; it refuses `cash_already_handed_over` when the receiver's held amount is less than that payment (hand the money back first by undoing the handover). The withdrawn proof, if any, stays withdrawn. Undo of `cash_handed_over` (owner only, reason required) writes a reversal row, and refuses `undo_changed_since` when the handover already has one.

## Decision

Cash is a normal `in` payment with method `cash` and `received_by_person_id` (spec 0002 already requires it), and handovers are a small add only table. Held cash is worked out from those rows, never stored. Short inline rationale: nothing new is needed on the money side, and a stored "cash held" number would drift the first time an undo ran. The runner up, a helper marks a handover and the owner confirms, adds an in transit state for no gain when the owner is the one receiving the money.

## Feature design

### API surface

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `recordCash` | `api.record_cash(request_id, payer_person_id, amount_sen, booking_id, received_by_person_id, proof_id)` | `booking_id`, `received_by_person_id`, `proof_id` optional | `payment_id`, `allocated`, `credit_sen`, `activity_id` | `cash` over the payer | AC-26 list |
| `recordHandover` | `api.record_handover(request_id, from_person_id, amount_sen, note)` | `note` optional, up to 200 | `handover_id`, `activity_id` | owner | AC-28 list |
| `getCashHeld(caller, personId?)` | `api.cash_held(person_id)` | rows of `{person_id, display_name, held_sen}` and entries | | owner for all; a `cash` helper for themselves | `not_allowed` |

### Value sourcing

| Action | Value | Source |
|---|---|---|
| Paid cash dialog | prefilled amount | `app.booking_pay_state(...).owed_sen`, or `app.balance` owed on the money view |
| `recordCash` | payer | the booking charge's `payer_person_id`, or the money view's person, or the proof's sender |
| `recordCash` | received by | input when the owner picks, else the caller |
| Cash page | held | worked out by `app.cash_held(club, person)` from `payments` and `cash_handovers` as AC-27 says |
| Handover | to | always the club owner (the caller) |

### Key invariants

- A helper's held cash is never below zero: a handover cannot exceed it, and an undo of cash already handed over is refused.
- Cash is never recorded on the caller's own money.
- `cash_handovers` rows are never updated or deleted; a mistake is a reversal row with the minus amount, checked by a trigger like spec 0002's reversals.

### Security model

Only the owner sees everyone's cash and records handovers. A helper sees only their own held cash. The `cash` power check names the payer, so a helper limited to some people cannot mark cash for others.

### Critical test scenarios

- Happy path: a helper marks RM 15 cash on a booking, it shows Paid, the owner's cash page shows the helper holding RM 15, the owner records the handover and the helper holds RM 0, verifies **AC-23**, **AC-27**, **AC-28**.
- Queue path: "Paid cash instead" on a waiting receipt pays the targets and the receipt is withdrawn, verifies **AC-24**.
- Failure: a handover of more than held is refused; undo of cash already handed over is refused until the handover is undone, verifies **AC-28**, **AC-29**.
- Auth: a helper without `cash` cannot mark cash; a helper cannot record a handover; nobody marks cash on their own money, verifies **AC-25**, **AC-26**, **AC-28**.

## Build plan

1. Migration: `cash_handovers` with its reversal trigger, `app.cash_held`, `api.record_cash`, `api.record_handover`, `api.cash_held`, the two activity actions and their undo, satisfies **AC-23**, **AC-26**, **AC-28**, **AC-29**.
2. "Paid cash" on the board, then on the money view and in the queue, satisfies **AC-23**, **AC-24**, **AC-25**.
3. The cash page with handovers, satisfies **AC-27**, **AC-28**.
