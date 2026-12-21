# Verify: Data model · spec 0002 · updated 2026-12-21
_Steps derived from spec 0002 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

Setup for every step: Docker Desktop running, `pnpm db:reset` done, `.env.local` holds `DEFAULT_CLUB_ID=00000000-0000-4000-8000-000000000014`. "As the server" means the secret key client calling the `api` schema (`systemClient()` in `tests/db/clients.ts`). Money rows can never be deleted, so run `pnpm db:reset` again when you are done.

## UI / manual
- [x] Run `pnpm dev`, open the home page → it renders with the club name and no error (the time zone and currency now come from the club row) → AC-14
- [x] Stop the database (`pnpm db:stop`), load the home page → the error screen shows and the server log has `club.settings_unavailable` (once per render attempt: Next.js renders the error page in a second render, which reads the club again), with no fallback value used → AC-14
- [x] Remove `DEFAULT_CLUB_ID` from `.env.local`, start the app → it stops at start with a clear settings message → AC-14

## Commands
- [x] `pnpm db:reset` → all five new migrations apply and the seed loads: 3 people, 1 field, 1 game with 14 spots, 3 bookings, 3 charges, 1 payment → AC-18
- [x] `select id, time_zone, currency from public.clubs` → one row, id `00000000-0000-4000-8000-000000000014`, `Asia/Kuala_Lumpur`, `MYR` → AC-14
- [x] `pnpm db:advisors` → `No issues found` → AC-16
- [x] `pnpm db:types`, then `git diff --exit-code src/lib/database.types.ts` → no diff → AC-16
- [x] `pnpm build` with the database stopped → the build passes (every route is dynamic, none reads the club at build time) → AC-14
- [x] Insert two people with the same phone, then two with the same `auth_user_id` → both second inserts refused. Insert a person with neither → saved. `people` has no `club_id` column → AC-1
- [x] Insert a second `club_members` row for the same person and club → refused → AC-1
- [x] Give a person a responsible person who already has one, and give a responsible person their own responsible person → both refused with `invalid_input` → AC-1
- [x] From two connections at the same moment, insert an active booking for the same spot → exactly one is saved, the other fails on `bookings_active_spot_key` → AC-2
- [x] Insert a second active booking for the same person in the same game → refused. Insert a booking whose spot belongs to another game → refused by the foreign key → AC-3
- [x] As the server, run update, delete and truncate on `charges`, `payments`, `allocations` and `payment_draws` (with rows present) → every one fails with `money_rows_are_final` → AC-4
- [x] As the server: `system_add_charge` 1500 sen social, then `system_record_payment` 1500 sen transfer for the same person → `system_balance` reads owed 0 and credit 0, and `charge_states.open_sen` is 0 → AC-5, AC-6
- [x] Set `merged_into_id` on a person with an open charge → the winner's balance includes it, asking with the loser's id gives the same answer, and a new charge named for the loser is stored with the winner as person and payer → AC-5
- [x] One 5000 sen payment with `charge_ids` naming a friend's 1500 sen charge, while the sender has own open charges → the friend's charge is covered by a `named` allocation, the sender's oldest charges by `auto` allocations, and the rest is the sender's credit. The payment row stores 5000 and its method → AC-6, AC-7
- [x] A payer with 2000 sen credit gets a new 1500 sen charge → the result shows `open_sen` 0 and credit drops to 500 → AC-7
- [x] After every money step above, for each payer touched → never both owed above zero and credit above zero → AC-7
- [x] `system_reverse_charge` on a paid charge → a new row with the minus amount pointing at it, `released_sen` equals what was paid, and the sender's credit grows by that much. A second reversal → `charge_already_reversed`. Reversing the reversal row → `charge_not_found` → AC-8
- [x] A 5000 sen payment with no charges, a 5000 sen refund (`direction` `out`), then a new 1500 sen charge → the charge stays open, credit 0, owed 1500. A refund above credit → `not_enough_credit` → AC-9
- [x] Reverse an `in` payment that was partly refunded → `payment_already_refunded`. Reverse the refund first, then the payment → both work, the charges it covered reopen, and other credit of that payer covers them → AC-9, AC-7
- [x] A refund with method `grant`, or with `charge_ids` → `invalid_input`. A `grant` payment with no note → `reason_required` → AC-9
- [x] Record two payments for the same payer at the same moment against one open charge → the allocations on the charge add up to exactly the charge, the rest is credit → AC-10
- [x] Insert an allocation larger than the charge, one larger than the payment's unused money, and a draw larger than the source's unused money, directly → each fails with `over_allocated` → AC-10
- [x] A social charge settled by a transfer and a team adjustment settled by a grant → `system_money_by_pot` shows each in its own pot and its own settled column. A reversed charge is left out of `charged_sen` → AC-11
- [x] `system_money_by_pot` with `from_time` just after a charge's `created_at` → the charge is left out. With `from_time` exactly equal → it is in. With `to_time` exactly equal → it is left out → AC-11
- [x] Add a charge for a person who has a responsible person → `payer_person_id` is the responsible person and the charge shows on that payer's balance. Clear the link → the old charge does not move, and a new charge lands on the person → AC-12
- [x] Two `account` members named `Ali` and `ali` in one club → the second is refused. Two guests named `Ali` → both saved → AC-13
- [x] Send the same `request_id` twice to `api.system_record_payment`, one after the other and both at the same moment → one payment row, the same JSON result both times → AC-15
- [x] Reuse a `request_id` for a different action → `request_id_reused` → AC-15
- [x] As a visitor and as a signed in test phone: select from each new table (`clubs`, `people`, `club_members`, `person_merges`, `fields`, `games`, `spots`, `bookings`, `charges`, `payments`, `allocations`, `payment_draws`) and each view (`charge_states`, `payment_states`), and call each of the six `api.system_` wrappers → every one is refused → AC-16
- [x] As the server, call `app.add_charge` directly → permission denied (the inner helpers have no grant) → AC-16
- [x] Read the "tables for later slices" list in the spec against the built schema → each lands by a new table, an optional column or a wider named check, with no rename, retype or drop → AC-17

## Value sourcing
One step per row of the spec's value sourcing table. Each one changes the input and checks the stored value follows its named source.

- [x] Actor: every row written through an `api.system_` wrapper → `actor_kind` is `system` and `actor_person_id` is empty. Call `app.system_add_charge` with a person actor → `not_allowed` → AC-15
- [x] `club_id` of a child row: after a payment that allocates → the allocation's `club_id` equals the charge's and the payment's. A direct allocation insert with another club's id → `over_allocated` → AC-10
- [x] `id` and `created_at`: no wrapper takes either one, and both are filled by the database → AC-4
- [x] `payer_person_id` of a charge: person with no responsible link → themselves. With a link → the responsible person. Merged person → the winner → AC-12, AC-5
- [x] `amount_sen` of a charge: stored exactly as given. Zero or below → `invalid_amount` → AC-6
- [x] `pot`: stored exactly as given (`social`, `team`). Any other value → `invalid_input` → AC-11
- [x] `amount_sen` of a payment: stored exactly as given, also when it is more than what is owed → AC-6
- [x] `received_at`: given → stored as given. Left out → the database clock → AC-6
- [x] `received_by_person_id`: method `cash` without it → `invalid_input`. With it → stored → AC-6
- [x] Which charges a payment covers: `charge_ids` in the order given first (swap the order of two named charges with a payment too small for both, and the first named one is covered), then the sender's own open charges by `created_at`, then `id` → AC-7
- [x] Which payments a refund draws on: with two unused `in` payments with different `received_at` → the draws take from the older one first and add up to exactly the refund → AC-9
- [x] `source` of an allocation: `named` for a charge from `charge_ids`, `auto` for credit use, and a release row copies its original → AC-6, AC-8
- [x] Reversal rows: every column equals the original but the amount sign (charge), the direction (payment) and the reason or note → AC-8, AC-9
- [x] `owed_sen` and `credit_sen`: equal the sums of `charge_states.open_sen` and `payment_states.unused_sen` over the family, per club → AC-5
- [x] The family: a person merged into the winner is counted, a person who only has the winner as responsible person is not → AC-5
- [x] `money_by_pot` sums: match the rule under "`money_by_pot`, exactly" in the spec (allocations made after `to_time` on a charge inside the window still count as settled) → AC-11
- [x] `getClubSettings()`: change `clubs.time_zone` locally, reload the home page → the app uses the new zone. Reset afterwards → AC-14
- [x] The request safe result: the JSON returned on a repeat equals `request_log.result` for that id → AC-15

## Acceptance-criteria coverage
- AC-1 people and member rules · AC-2 two bookings at the same moment · AC-3 person twice and wrong game · AC-4 update, delete and truncate refused · AC-5 balance and merge steps · AC-6 payment amount, method and named charges · AC-7 credit use steps · AC-8 charge reversal · AC-9 refund and payment reversal steps · AC-10 same moment payments and direct oversized inserts · AC-11 report steps · AC-12 responsible link step · AC-13 names step · AC-14 club row, home page and settings steps · AC-15 repeat steps · AC-16 advisors, types and access steps · AC-17 later tables read · AC-18 seed step
