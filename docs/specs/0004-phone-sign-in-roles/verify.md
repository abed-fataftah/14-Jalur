# Verify: phone sign in & roles · spec 0004 · updated 2026-12-24

_Steps derived from spec 0004 acceptance criteria and its Value sourcing table. `/check verify` runs these; `/test` locks the durable ones._

Local setup: `pnpm db:reset`, `pnpm dev`. Fixed test numbers `+60123456701` to `+60123456740` take the code `123456`. `01` is the seed owner and `02` the seed player, neither signed in yet. One code per number a minute, so give each step its own number.

## UI / manual

- [ ] Visitor opens `/sign-in?next=%2Fme&spot=3`, enters `123456711`, sends, enters `123456`, names the card "Ali" as Keeper → lands on `/me?spot=3`, card shows "Ali" and Keeper, one `people` row (full_name and display_name "Ali", phone `+60123456711`, auth_user_id set) and one `club_members` row (account, player, active) → AC-1
- [ ] Step 3 card preview updates live as you type the name and pick a position → AC-1
- [ ] Open `/me` in a second browser with the same cookies → no code asked. Sign out in one → the other still shows Me → AC-2
- [ ] A signed in person with a card opens `/sign-in?next=/me` → goes straight to `/me`, never step 3 → AC-2, AC-5
- [ ] Type `91234567` with country `+60` → "Enter a mobile number" in the browser, no request sent. Pick a country only after adding it (see Commands) → AC-3
- [ ] Ask for a code, press Change number, ask again for the same number at once → "Too many tries. Wait 0:5x" → AC-4
- [ ] Enter a wrong code → boxes turn red, the message names a wrong or expired code, boxes clear → AC-4
- [ ] With `SIGN_IN_CHANNEL=whatsapp`, step 2 says "Sent by WhatsApp" and shows "Send by SMS instead" → AC-4
- [ ] Verify a code, then close the tab before step 3. Open `/` → header shows "Finish sign up". Open `/me` → step 3 with no code step → AC-5
- [ ] At step 3 enter "  Zul   Hamid " → saved as "Zul Hamid". A second person enters "zúl hamid" → "That name is taken" and a "Use zúl hamid 2" button → AC-6
- [ ] Owner entered record (walk up "Faiz", phone `+60123456719`, no sign in): sign in with `123456719` → step 3 shows "Faiz" filled in. Keep it → same person row, kind account, full_name unchanged → AC-8
- [ ] A blocked owner entered record stays blocked after the takeover. A removed one gives "This account cannot be used" → AC-8
- [ ] Me, Change number: enter `123456702` → "That number is already on another player" before any code. Enter a free number, code `123456` → Me shows the new number, `people.phone` equals it → AC-9
- [ ] Owner on a player's page: Move to a new number, enter a free number, Continue → confirm line shows display name, old last 4 and the new number. Confirm → the player's next page load in their own browser reads as signed out → AC-10
- [ ] After the move, the player signs in with the new number → step 3 shows their name filled in, and they get their record back → AC-10, AC-8
- [ ] The owner's own player page shows no Move control → AC-10
- [ ] Owner: player page of an active account → switch to Helper, Save role → Role changes shows "Player to Helper". Tick Games, Save powers. Switch back to Player → powers are gone → AC-12, AC-13
- [ ] A guest's or walk up's page: the role choice is disabled → AC-12
- [ ] Visitor opens `/admin/players` → sent to `/sign-in?next=%2Fadmin%2Fplayers`. A player opens `/admin` → "Owners only" → AC-14
- [ ] A helper with only Games opens `/admin` → Owner pages. Opens `/admin/players` → "Owners only". Give them Players → the list opens, with no role controls and no Move control → AC-14
- [ ] Players list shows display names and `•••• 1234` only. Search "6702" finds the seed player; search "pla" finds them by name → AC-18
- [ ] Owner sees the full number on one player's page. A helper with Players sees only the last 4 → AC-18
- [ ] Owner on walk up "Faiz Walkup" page: Find "faiz", merge "Faiz Real" (an account with a sign in) → kept record becomes an account with Faiz Real's phone and sign in; Faiz Real's own browser now shows "Faiz Walkup" on Me → AC-16
- [ ] Merge a record that holds a booking in the same game as the kept one → "Both players are booked in the same game" → AC-16
- [ ] Owner presses Undo on the live merge → both records come back exactly as before, and the player's Me shows their old name again → AC-17
- [ ] Keyboard only at 390, 820 and 1366 wide: tab to the number, Enter sends, focus lands on "Enter the code", tab to the boxes, typing 6 digits moves on, focus lands on "Make your card" → AC-20
- [ ] Screen reader: a wrong code message is read out; the countdown is silent until "You can send again." → AC-20

## Commands

- [ ] `pnpm test` → all pass → AC-19
- [ ] `pnpm db:advisors` → "No issues found" → AC-19
- [ ] `pnpm db:types && git diff --exit-code src/lib/database.types.ts` → no diff → AC-19
- [ ] `PORT=3100 pnpm e2e` (dev server on 3100) → all pass at phone, tablet and laptop sizes → AC-20
- [ ] Two `api.complete_sign_up` calls at once for one sign in, different request ids → one person, one member row → AC-7
- [ ] A sign in with no confirmed phone calling `api.complete_sign_up` → `not_allowed` → AC-7
- [ ] `api.set_role` twice with one request id → one `role_changes` row, the same result twice → AC-19
- [ ] As `authenticated`, `select * from helper_powers` and `from role_changes` → permission denied → AC-19
- [ ] SQL as the seed player made a helper with `cash`: `app.require_power(<helper>, club, 'cash', <their guest>)` → `own_payment_not_allowed`; `'payments'` with no subject → `invalid_input`; owner with their own id → `own_payment_not_allowed` → AC-15, AC-13
- [ ] Block that helper: `require_power(..., 'cash', <someone else>)` → `not_allowed`. Unblock → passes again → AC-13
- [ ] `printf 'yes\n' | pnpm owner:set +60123456701 Owner` → "No change". On a club with no owner, a new phone → pending owner record, whose sign up claims it and opens `/admin`. A guest's phone → refused → AC-11
- [ ] Logs from a sign in (`sign_in.code_sent`, `code_verified`, `card_created`) carry only `****1234` → AC-18

## Value sourcing

- [ ] E.164 number: `+60` and `12 345 6711` give `+60123456711`; a number typed with `+65` while the list is `{MY}` → `country_not_allowed`
- [ ] Allowed countries: `update clubs set allowed_phone_countries = '{MY,SG}'` → Singapore appears in the country list and `+65 8123 4567` gets past the check; back to `{MY}` and it is refused again
- [ ] Channel: `SIGN_IN_CHANNEL=sms` gives "Sent by SMS"; Send by SMS instead always sends `sms`
- [ ] Turnstile: a code request without a token is refused by Supabase (`captcha_failed`); the page waits for the token before sending
- [ ] Too many tries wait: shows the seconds from Supabase's message ("after 57 seconds" → 0:57)
- [ ] `ready` or `needs_card`: a person with a card goes to next; an unfinished sign in goes to step 3
- [ ] `locale` cookie: after verifying, a person with `people.locale = 'en'` has the `locale` cookie set to `en`
- [ ] Countdown: "Send again in 1:00" right after sending, the link appears at 0
- [ ] `people.phone` and `auth_user_id`: come from `auth.users` of the session, never from the form
- [ ] `full_name`: the cleaned name for a new person; a claimed person keeps theirs
- [ ] Club: the member row is in `00000000-0000-4000-8000-000000000014`
- [ ] Kind, role and status: new rows are account, player, active; a claimed blocked row stays blocked
- [ ] Favourite position: the picked chip is saved; untouched it saves `any`
- [ ] Suggested name: a clash offers the name plus " 2", or " 3" when " 2" is also taken
- [ ] Prefilled name at step 3: the claimable record's display name, in the same visit and after a reload
- [ ] `next`: `//evil.example`, `/\evil.example`, `%2F%2Fevil.example` and a value with a control character all land on `/`; `/g/abc?x=1` is kept
- [ ] `spot`: `spot=3` is passed on as `?spot=3`; `spot=abc` is dropped
- [ ] Live session: sign out in one browser, reuse its saved token in an `api` call → `not_signed_in`
- [ ] Me phone: the caller's own full number
- [ ] Merge: kept display name stays; kept row becomes blocked when the merged one was blocked
- [ ] Role and powers: change a helper's power in SQL and reload → `/admin` gating follows at once, with no new sign in
- [ ] `require_power`'s subject: the payer of the subject counts as the subject (a guest's payer is refused on the guest's money)
- [ ] Who did it: `role_changes.actor_person_id`, `helper_powers.granted_by_person_id` and `person_merges.actor_person_id` are the owner's person id
- [ ] Move phone: the new number is checked against the allowed countries in the action
- [ ] Phone change: after Change number, `people.phone` equals `auth.users.phone` with a `+`
- [ ] Owner script club: it acts on `DEFAULT_CLUB_ID` from the env file
- [ ] Lists: last 4 digits only; the player page full number only for the owner
- [ ] Shell: "Finish sign up" only for an unfinished sign in
- [ ] `canAdmin`: owner yes; helper with a live power yes; helper with none, a blocked helper and a player no
- [ ] Events: the browser console logs `otp_requested`, `otp_verified` and `card_created` once each through a sign up

## Acceptance-criteria coverage

- AC-1: UI 1, 2 · AC-2: UI 3, 4 · AC-3: UI 5, Value sourcing 1, 2 · AC-4: UI 6, 7, 8 · AC-5: UI 4, 9 · AC-6: UI 10 · AC-7: Commands 5, 6 · AC-8: UI 11, 12, 15 · AC-9: UI 13 · AC-10: UI 14, 15, 16 · AC-11: Commands 11 · AC-12: UI 17, 18 · AC-13: UI 17, Commands 9, 10 · AC-14: UI 19, 20 · AC-15: Commands 9 · AC-16: UI 23, 24 · AC-17: UI 25 · AC-18: UI 21, 22, Commands 12 · AC-19: Commands 1 to 4, 7, 8 · AC-20: UI 26, 27, Commands 4
