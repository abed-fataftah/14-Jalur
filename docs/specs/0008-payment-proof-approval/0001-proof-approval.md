# 0008.1 Receipts and approval

Child of [0008. Payment proof and approval](index.md). The shared data model, the booking money state, the approval money rule and the shared security rules live in the umbrella `index.md`; this spec does not repeat them.

## Summary

A player opens one pay screen, sees what they owe and the club QR, pays in their banking app, then sends the receipt picture with the amount (already filled in) and what it covers: a booking, their whole balance, or named friends. The owner or a payments helper approves it from one queue that holds receipts from every game, with the amount really received, or rejects it with a reason the player sees. Each game shows a paid and unpaid board, the owner has one owed list, and each player has a money page. A wrong approval or rejection is undone from the activity record.

## Requirements

**Acceptance criteria**:

- **AC-1**: `/pay` is one screen for a signed in active member. Opened from a booking's Pay button it arrives as `/pay?booking=<id>` with that booking as the only target; opened from the "You owe" banner or the money page it starts on "My balance". It shows, from top: the amount owed for the chosen targets, two tabs (QR first, then Bank transfer), the cover choice, the picture picker, the amount field, and one "I've paid" button. The QR tab shows the club QR picture with a "Save QR" button. The transfer tab shows bank name, account number with a Copy button, account holder, and "Type {display name} as the reference". The tab open when sending sets the proof's `method` (`qr` or `transfer`).
- **AC-2**: The cover choice offers "This booking" (only when opened from one), "My balance", and "Add a person", which searches active club members by display name and adds them as `person` targets (up to 10 targets in all). The amount field starts at the sum of what the chosen targets owe now and updates when targets change, until the player edits it; after an edit it stays as typed. It accepts RM 0.01 to RM 9,999.99.
- **AC-3**: The picture is required. The browser works out the SHA-256 of the original, then shrinks it (longest side about 1600 pixels, JPEG or WebP). JPEG, PNG, WebP, and HEIC where the browser can decode it are accepted; anything the browser cannot decode shows "We can't open this picture. Take a screenshot of the receipt and send that." PDFs are not accepted.
- **AC-4**: Sending runs the two step upload of spec 0001: `startUpload` saves a `pending_uploads` row (purpose `receipt`, path `<club id>/<person id>/<uuid>.<ext>`) and returns a signed upload link; the browser uploads; `sendProof` calls `api.send_proof` with the pending upload id. The screen shows "Sent" only after `send_proof` succeeds. A failed upload or save keeps everything on screen with a Retry button, and a retry with the same `request_id` never makes a second proof.
- **AC-5**: `api.send_proof` first returns the earlier result when its `request_id` was already used (umbrella *Retries*). Otherwise it refuses, in this order: `not_signed_in`, `not_a_member` (caller has no active member row), `upload_not_found` (no pending row of the caller's, expired, wrong purpose, or no object at the path in `storage.objects`), `not_allowed` (attaching for someone else without `payments` power over them), `invalid_amount`, `invalid_targets` (0 or more than 10, two `balance` targets, a duplicate, a booking not in the club, a person who is not a club member), `too_many_waiting` (the sender already has 10 `sent` proofs). A booking target whose booking is no longer `active` (expired, cancelled or removed meanwhile) is **dropped**, not refused; if that leaves no target, a `balance` target is added so the money still lands on the sender's balance. On success it writes the proof (status `sent`) and its targets, deletes the pending row, and returns `proof_id`, `dropped_booking_ids` and `activity_id`. When something was dropped the screen says "Your spot was freed. Your receipt is saved and will count toward your balance."
- **AC-6**: An admin with `payments` over a player can attach a receipt for them from the player's money view or the game board ("Add receipt for {name}"). The same pay screen opens as `/pay?person=<id>` (plus `&booking=<id>` from the board) with the player as sender, and every amount, target and "My balance" on it is that player's; `uploaded_by_person_id` is the admin. The admin still cannot approve it if it is their own money.
- **AC-7**: The sender, or the admin who attached it, can withdraw a `sent` proof from the money page ("Withdraw"). It becomes `withdrawn`, its targets no longer count as reached, and anything else gets `proof_changed`.
- **AC-8**: Every booking shows its money state from `app.booking_pay_state` with these labels: Unpaid, Receipt sent, Rejected ({reason}), Paid, Paid (credit), Paid by {name}, and nothing for `free`. The player sees it on their own booking on the pitch and on the money page; admins see it on the board.
- **AC-9**: `/admin/payments` (owner, or a helper with `payments`) opens on the Receipts tab: every `sent` proof of the club from every game, oldest first, 20 per page. Each row shows sender display name and last 4 phone digits, method, claimed amount, what it covers (each target with what it owes now), sent time, and a thumbnail. Opening a row shows the picture large (pinch or click to zoom), the sender's last 5 proofs with status and amount, and the Approve and Reject buttons.
- **AC-10**: Approve shows the amount received, prefilled with the reading's amount when one exists (child 4) and otherwise the claimed amount, editable from RM 0.01 to RM 9,999.99. One tap on "Approve" calls `api.approve_proof(request_id, proof_id, version, amount_sen)`, which writes one `in` payment as the umbrella's approval rule says, with `proof_id` set, and sets the proof `approved`. The result says what happened, for example "RM 20.00 to Ali's game, RM 5.00 credit for Ali".
- **AC-11**: An approved amount below what the targets owe leaves the rest owed on the same charges; an amount above becomes the sender's credit and is used at once on the sender's own oldest open charges (spec 0002). A player whose charge was paid from someone else's receipt sees "Paid by {sender}".
- **AC-12**: Reject asks for one reason from the fixed list (Amount doesn't match, Can't read the picture, Not paid to the club account, Receipt already used, No money arrived) and calls `api.reject_proof(request_id, proof_id, version, reason)`. The proof becomes `rejected` with no money row. The player sees the reason on the booking state and on the money page, next to a "Send again" button that opens `/pay` with the same targets.
- **AC-13**: Deciding first returns the earlier result for a used `request_id`, then refuses, in this order: `not_signed_in`, `proof_not_found` (unknown or in another club), `not_allowed` (no `payments` power over the sender, or over a person a `person` target names), `own_payment_not_allowed` (the sender, or a `person` target, resolves to the caller), `proof_changed` (status is not `sent`, or `version` differs), `invalid_amount`, `invalid_reason`. Two admins deciding the same proof at the same moment: one saves, the other gets `proof_changed` (locks in the umbrella's order: the bookings the proof reaches, then the proof row `for update`, then the money lock). The owner's own receipts show in "Needs a look" with Approve and Reject turned off (umbrella *Permissions*).
- **AC-14**: A receipt picture is shown only through a 5 minute signed link made after `api.proof_image(proof_id)` agrees the caller may see it: the owner, a helper with `payments` over the sender, the sender, or the uploader. Anyone else gets `not_allowed`, and the picture never appears in a page's HTML for them.
- **AC-15**: Undo of `proof_approved` (owner or `payments` helper over the sender, never their own, reason required as for money undo in spec 0007) reverses the payment through `app.reverse_payment` (money released, the bookings reopen, released credit follows spec 0002) and sets the proof back to `sent` with `version` raised, so it is in the queue again. It refuses with `undo_changed_since` when the proof is no longer `approved` or the payment already has a live reversal, and with `payment_already_refunded` passing through unchanged.
- **AC-16**: Undo of `proof_rejected` sets the proof back to `sent` with `version` raised, and refuses with `undo_changed_since` when it is no longer `rejected`. A reason is optional, deliberately: undoing a rejection moves no money, unlike undoing an approval (AC-15), which follows spec 0007's money undo and needs one.
- **AC-17**: Each game page `/admin/games/[gameId]` has a Payments section: one row per `active` (and, for past games, `expired`) booking with player, state, amount owed now, paid by, method of the latest payment, and quick actions (open the receipt, add receipt for them). Above it: counts of Paid (which includes Paid (credit) and Paid by someone else), Receipt sent, Unpaid and Rejected, and totals collected and still owed. It shows for every game, past ones included, and a helper sees it with `payments` or `cash`.
- **AC-18**: `/admin/payments/owed` lists every payer with something owed: display name, last 4 phone digits, owed, credit, the date of their oldest open charge, and how many receipts are waiting. Oldest open charge first, 30 per page. Tapping a row opens that person's money view.
- **AC-19**: `/me/money` shows the player's own owed and credit (`app.balance`), their open charges with a Pay button each, their receipts newest first (status, claimed and approved amount, reject reason, Withdraw while `sent`, Send again when `rejected`), and payments other people made for them ("Ali paid RM 15.00 for your game on 12 Jan"). An admin with `payments` over the player sees the same page for them at `/admin/players/[personId]/money`, plus "Add receipt for {name}".
- **AC-20**: A player who owes anything sees a "You owe {amount}" banner on the games list and the pitch, which opens `/pay` on "My balance".
- **AC-21**: `/admin/settings/payments` (owner only) edits: the club QR picture (upload through the same two step flow, purpose `club_qr`, into the `club-assets` bucket; or remove it), payee names (0 to 5, each 1 to 80 characters after trimming), bank name, account number (digits and spaces, 6 to 20 digits) and account holder (1 to 80). `api.save_payment_settings` replaces every setting on each save (the form always sends all fields): an empty `qr_pending_upload_id` with `remove_qr` false keeps the current QR; empty bank fields clear them, and each bank field is checked only when present; payee names may be saved empty, which turns the payee check off (child 4 shows `payee_unchecked`). A helper or player gets `not_allowed`.
- **AC-22**: The club QR is shown only to signed in active members, through a 5 minute signed link. "Save QR" downloads it as `14-jalur-pay-qr.<ext>`. With no QR set, the QR tab says "The club hasn't added a QR yet" and the transfer tab opens first; with neither set, the pay screen still accepts a receipt.

## Decision

Build the receipt and approval thread on the existing money functions: a proof row with a small status, an approval that writes one `in` payment through `app.record_payment`, states worked out by `app.booking_pay_state`, and one pay screen for every way in. Short inline rationale: the money rules (short, over, credit, paying for others) already exist and are tested in spec 0002, so this child adds no new money arithmetic. The runner up was writing allocations directly in `approve_proof`, which would duplicate the hardest code in the project.

## Feature design

### State transitions

`payment_proofs.status`: `sent` to `approved` (approve), `sent` to `rejected` (reject), `sent` to `withdrawn` (withdraw), `approved` to `sent` (undo approve), `rejected` to `sent` (undo reject). `withdrawn` is final.

### API surface

Server Actions in `src/features/payments/actions.ts`; each checks input with Zod and calls one `api` wrapper. Every wrapper checks `app.session_alive()` first.

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `startUpload` | `api.start_upload(purpose, fingerprint, ext)` | `purpose` `receipt` or `club_qr` (child 4 adds `statement`), `fingerprint` hex, `ext` `jpg` or `webp` | `pending_upload_id`, `path`, plus the signed upload link the action makes with the storage service client | signed in active member; `club_qr` owner only | `not_a_member`, `not_allowed`, `invalid_input` |
| `sendProof` | `api.send_proof(request_id, pending_upload_id, sender_person_id, method, claimed_amount_sen, targets)` | `targets` jsonb array of `{kind, booking_id?, person_id?}` in order; `sender_person_id` empty means the caller | `proof_id`, `activity_id` | member for self; `payments` over the sender otherwise | AC-5 list |
| `withdrawProof` | `api.withdraw_proof(request_id, proof_id, version)` | all required | `proof_id`, `activity_id` | sender or uploader | `proof_not_found`, `not_allowed`, `proof_changed` |
| `approveProof` | `api.approve_proof(request_id, proof_id, version, amount_sen)` | all required | `payment_id`, `allocated` (list of `{charge_id, person_id, booking_id, amount_sen}`), `credit_sen`, `activity_id` | `payments` over the sender | AC-13 list |
| `rejectProof` | `api.reject_proof(request_id, proof_id, version, reason)` | `reason` from the fixed list | `proof_id`, `activity_id` | same | AC-13 list |
| `savePaymentSettings` | `api.save_payment_settings(request_id, payee_names, bank_name, bank_account_no, bank_account_holder, qr_pending_upload_id, remove_qr)` | `qr_pending_upload_id` optional | `activity_id` | owner | `not_allowed`, `upload_not_found`, `invalid_input` |
| `undoActivity` | existing `api.undo_activity` (spec 0007), extended for `proof_approved` and `proof_rejected` | as spec 0007 | as spec 0007 | AC-15, AC-16 | `undo_changed_since`, `own_payment_not_allowed`, `reason_required` |

Read functions in `src/features/payments/queries.ts`, each taking the caller from `getCaller()` first and calling one `api` read wrapper:

| Query | Wrapper | Returns | Auth |
|---|---|---|---|
| `getPayScreen(caller, bookingId?, personId?)` | `api.pay_screen(booking_id, person_id)` | targets owed now, club bank fields, whether a QR exists, the sender's display name | active member for themselves; `person_id` (an admin paying for a player) needs `payments` over that person, else `not_allowed`; a `booking_id` must be one whose charge payer is the sender, else it opens on "My balance" |
| `getClubQrUrl(caller)` | `api.club_qr_path()` | signed link | active member |
| `getProofQueue(caller, page)` | `api.proof_queue(page)` | AC-9 rows and a total | owner or `payments` helper; a helper sees only senders their power covers |
| `getProofDetail(caller, proofId)` | `api.proof_detail(proof_id)` | the proof, targets with owed now, last 5 proofs of the sender | same |
| `getProofImageUrl(caller, proofId)` | `api.proof_image(proof_id)` | signed link | AC-14 |
| `getGameBoard(caller, gameId)` | `api.game_pay_board(game_id)` | AC-17 rows and totals | owner, or helper with `payments` or `cash` |
| `getOwedList(caller, page)` | `api.owed_list(page)` | AC-18 rows | owner or `payments` helper |
| `getMoney(caller, personId?)` | `api.person_money(person_id)` | AC-19 content | the person themselves, or `payments` over them |
| `searchMembers(caller, text)` | `api.search_members_for_pay(text)` | up to 10 `{person_id, display_name}` | active member |

### Value sourcing

| Action | Value | Source |
|---|---|---|
| `/pay` | amount owed for the targets | sum of `open_sen` from `charge_states`, expanded by the umbrella's target rules, worked out in `api.pay_screen` |
| `/pay` | QR picture | `clubs.payment_qr_path`, signed link |
| `/pay` | bank details | `clubs.bank_name`, `bank_account_no`, `bank_account_holder` |
| `/pay` | reference suggestion | the caller's `club_members.display_name` |
| `sendProof` | `method` | the tab open when the player taps "I've paid" |
| `sendProof` | `fingerprint`, `path` | the `pending_uploads` row (the browser sends the fingerprint once, to `startUpload`; `send_proof` never takes either from the browser) |
| `sendProof` | sender | `sender_person_id` input when an admin attaches, else the caller; resolved through merges |
| Queue | last 4 phone digits | `people.phone` cut to the last 4 in SQL |
| Queue | owed now per target | `charge_states.open_sen` at read time |
| Approve | prefilled amount | `receipt_readings.amount_sen` when `status = 'read'` (child 4), else `claimed_amount_sen` |
| Approve | `received_at` | `receipt_readings.paid_at` when read and inside the umbrella's 14 day window, else `payment_proofs.created_at` |
| Approve | credit in the result | `payment_states.unused_sen` of the new payment after `apply_credit` |
| Pay screen as admin | sender | the `person` query input, checked by `api.pay_screen` |
| Approve | payer of the payment | `payment_proofs.person_id` |
| Approve | result sentence | the `allocated` rows and `credit_sen` returned by the wrapper |
| Board | state, owed, paid by | `app.booking_pay_state` (paid by = payer of the newest live named allocation, umbrella) |
| Board | method of the latest payment | the newest live allocation's payment `method` |
| Owed list | owed, credit | `app.balance` |
| Owed list | oldest open charge date | min `charges.created_at` over open charges, shown in the club time zone (`clubs.time_zone`) |
| Money page | "Paid by" lines | live allocations whose payment payer differs from the charge payer |
| Reject | reason sentence | `reject_reason` code mapped to `messages/en.json` |

### Key invariants

- A proof has exactly one live approval payment at a time: `approve_proof` refuses unless the status is `sent`, and undo reverses the payment before returning the proof to `sent`.
- An approval never writes allocations itself; all money goes through `app.record_payment`.
- A pending upload is used once: `send_proof` deletes it in the same transaction.
- Nobody approves, rejects or undoes a decision on their own money.
- `payment_proofs.path` is unique, so one stored picture backs one proof.

### Security model

As in the umbrella. In addition: `api.search_members_for_pay` returns display names only, never phone numbers, and only to active members. A helper's queue, board and owed list are filtered by `app.has_power` on each sender, so a helper never sees a receipt they could not decide.

### Critical test scenarios

- Happy path: a player books, opens Pay, sends a receipt for RM 15, the owner approves RM 15, the booking shows Paid and the queue is empty, verifies **AC-1**, **AC-4**, **AC-10**, **AC-8**.
- Short and over: approve RM 10 on a RM 15 booking leaves RM 5 owed; approve RM 20 leaves RM 5 credit that pays the sender's next booking as Paid (credit), verifies **AC-11**.
- Paying for others: Ali sends RM 45 covering himself and two named friends; each friend's booking shows "Paid by Ali", verifies **AC-2**, **AC-11**, **AC-19**.
- Race: two admins approve the same proof together; one payment is written, the other gets `proof_changed`, verifies **AC-13**.
- Retry: the same `request_id` sent twice makes one proof, verifies **AC-4**.
- Undo: undo an approval, the booking is Unpaid again and the proof is back in the queue; approve again works, verifies **AC-15**.
- Auth: a helper without `payments`, and the sender approving their own proof, are refused; a covered friend cannot open the picture, verifies **AC-13**, **AC-14**.
- Settings: a helper cannot open payment settings; a player sees the QR and can save it, verifies **AC-21**, **AC-22**.
- Screens at phone, tablet and laptop sizes, by keyboard and screen reader: pay screen, queue, board, owed list, money page, verifies **AC-1**, **AC-9**, **AC-17**, **AC-18**, **AC-19**.

## Build plan

1. Migration: `payment_proofs`, `payment_proof_targets`, `payments.proof_id`, the `clubs` payment columns, the `club-assets` bucket, `app.booking_pay_state`, and the upload helper `api.start_upload`. Run `pnpm db:types` and `pnpm db:advisors`, satisfies **AC-4**, **AC-8**.
2. Thin thread: `api.send_proof` for one `booking` target, `api.approve_proof`, a bare `/pay?booking=` screen with picture and amount, a bare queue row with Approve, and the Paid state on the pitch, all recording activity, satisfies **AC-3**, **AC-4**, **AC-5**, **AC-8**, **AC-10**.
3. Thicken the money: `person` and `balance` targets, the cover choice and member search, short and over results, "Paid by", satisfies **AC-2**, **AC-11**.
4. Reject, withdraw and the decision refusals, including the race, satisfies **AC-7**, **AC-12**, **AC-13**.
5. The full queue and detail view, the picture signed link and its permission, satisfies **AC-9**, **AC-14**.
6. Admin attach for a player, satisfies **AC-6**.
7. Undo for `proof_approved` and `proof_rejected` in `api.undo_activity`, with activity sentences, satisfies **AC-15**, **AC-16**.
8. The game board section, the owed list, the money pages and the owe banner, with the `payments` live signal, satisfies **AC-17**, **AC-18**, **AC-19**, **AC-20**.
9. Payment settings, the QR and transfer tabs, Save QR, satisfies **AC-1**, **AC-21**, **AC-22**.
