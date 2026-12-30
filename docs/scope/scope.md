# Scope: 14 Jalur

A phone first web app for the 14 Jalur club in Petaling, Malaysia. Players book and pay for weekly social games on a visual pitch without texting the owner, and the owner runs his own team (friendlies, league, cup) with lineups, stats, tables and fees in the same place.

**Build approach:** Tracer Bullet (one thin real thread through every layer first, then thicken it one strand at a time).
**Workflow:** Beta (after `/develop`, run `/check verify`, then `/test`). The project default level of rigor. `/architect` is the recommended first stop for a feature with a real decision, but skippable when you already know the build. Any feature can carry its own tag (e.g. `· GA`) to do more or less.

_These are recommendations to keep your build orderly, not requirements. Skip anything that does not fit: if you already know how to build a feature, use `/develop` and skip `/architect`. You decide when a feature is `done`._

**Settled product choices:** one club now, with data shaped so more organizers can join later. Players have a phone number account. Payment is bank transfer or QR with a receipt upload that the owner approves (cash can be marked by hand), and it can happen before or after a game, with a paid and unpaid board per game day. Only the owner can move a player from social to the team (helpers only if the owner allows it). Team match costs are split by halves played. Players hear news through automatic chat app messages plus notices inside the app. English at launch, in a web app that opens from a link with nothing to install. Every screen must work well on phones, tablets and laptops (responsive layout), and this is checked on every feature.

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| 1 | Stack & architecture | Foundation | done |
| 2 | Coding standards & tooling | Foundation | done |
| 3 | Data model | Foundation | done |
| 4 | Design system & UI foundation | Foundation | done |
| 5 | Phone sign in & roles | Slice 1 | done |
| 6 | Game creation | Slice 1 | done |
| 7 | Pitch booking | Slice 1 | done |
| 26 | Activity record & undo | Slice 2 | done |
| 8 | Payment proof & approval | Slice 2 | in-progress |
| 9 | Notifications | Slice 3 | done |
| 10 | Waitlist & auto fill | Slice 4 | in-progress |
| 11 | Cancel rules, no shows & credits | Slice 4 | in-progress |
| 12 | Guests & plus ones | Slice 4 | in-progress |
| 13 | Admin home & player management | Slice 5 | planned |
| 30 | Money & activity reports | Slice 5 | planned |
| 14 | Weekly game templates & share image | Slice 5 | planned |
| 15 | Fair team split | Slice 5 | planned |
| 27 | Game day mode | Slice 5 | planned |
| 28 | Query this | Slice 5 | planned |
| 16 | Player card & profile | Slice 6 | planned |
| 29 | Managed players | Slice 6 | planned |
| 17 | Squad & fixtures | Slice 7 | planned |
| 18 | Availability & lineup | Slice 7 | planned |
| 19 | Match stats | Slice 8 | planned |
| 20 | Season totals & leaderboards | Slice 8 | planned |
| 21 | League table & cup bracket | Slice 9 | planned |
| 22 | Team fees & kitty | Slice 10 | planned |
| 23 | Public club page | Slice 11 | planned |
| 24 | Privacy, terms & consent | Slice 11 | planned |
| 25 | Launch readiness | Slice 11 | planned |

## Foundations

### 1. Stack & architecture
Decide the stack and scaffold a runnable project so every later slice builds on real structure. Must suit a phone first web app with live seat updates, file upload, outgoing chat messages and scheduled jobs.
**Done when:** the stack is recorded in a spec, text is kept ready for a second language, and the empty scaffold boots locally and passes build.
spec [0001](../specs/0001-stack-architecture/index.md) · code in `src/`, `supabase/`
- [x] Decide the stack (spec): `/architect stack & architecture`
- [x] Scaffold from the decision: `/develop stack & architecture`

### 2. Coding standards & tooling
Capture conventions, then install lint, format and commit checks from the real scaffolded project.
**Done when:** root `AGENTS.md` reflects the real stack, and lint, format and commit checks run clean.
code in `prettier.config.mjs`, `.prettierignore`, `.husky/`, `package.json`, `.github/workflows/checks.yml`
- [x] Capture conventions + tooling choices: `/audit`
- [x] Install the tooling: `/develop tooling`
- [x] Check it runs clean: `/test`

### 3. Data model
The core records both sides share: club, people and roles, fields, games, spots, bookings, payments, credits, squad, competitions, fixtures, match events and fees. Every record belongs to a club so more organizers can be added later.
**Done when:** one person record serves both social games and the team, a spot can never hold two players, every person has one running balance (what they owe and any credit) across games and team fees, and later slices (waitlist, credits, stats, halves played, fee splits, tables) fit without a breaking change. Also: every payment stores the amount really received and can cover several bookings or several people, nothing that touches money is ever erased (a change is recorded and reversed, never deleted), a person can exist with no phone of their own, two person records can be merged, a match event can belong to someone outside the squad, and social money and team money can be reported apart.
spec [0002](../specs/0002-data-model/index.md) · code in `supabase/migrations/`, `supabase/seed.sql`, `src/lib/club.ts`, `src/lib/errors.ts`
- [x] Design it (spec): `/architect data model`
- [x] Build it: `/develop data model`
  - [x] People and the pitch: club, people, members, fields, games, spots, bookings, and the app reads the club row (AC-1, AC-2, AC-3, AC-13, AC-14)
  - [x] Money thread: charges, payments, allocations and a balance read through `api` (AC-5, AC-6, AC-7, AC-12, AC-15)
  - [x] Money rows are final: the no change guards and the limit triggers (AC-4, AC-10)
  - [x] Corrections and reports: reversals, refunds, grants and money by pot (AC-8, AC-9, AC-11)
  - [x] Close the surface: error names, access checks, local seed and the later tables check (AC-16, AC-17, AC-18)
- [x] Verify it: `/check verify data model`
- [x] Test it: `/test data model`

### 4. Design system & UI foundation
The look and feel: colors, type, spacing, base components, plus the two signature pieces, the pitch and the player card, so every screen feels like one club.
**Done when:** `design.md` covers type, color, spacing and components, the pitch and card styles are defined, the layout rules for phone, tablet and laptop widths are set (responsive), and base components work by touch, mouse, keyboard and screen reader at all three sizes.
spec [0003](../specs/0003-design-system-ui-foundation/index.md) · code in `src/app/tokens.css`, `src/app/globals.css`, `src/components/`, `src/lib/pitch/`, `src/app/dev/ui/`
- [x] Design it (spec): `/architect design system & UI foundation`
- [x] Build it: `/develop design system & UI foundation`
  - [x] Thin thread: tokens, fonts, dark theme, one button and the player shell on the real home page, tested at three sizes (AC-1, AC-2, AC-3, AC-5)
  - [x] Base components and the gallery: fourteen restyled components and the `/dev/ui` route behind its flag (AC-4, AC-14)
  - [x] Shell complete: owner shell, support screens, holding pages and the offline banner (AC-6, AC-7, AC-8, AC-9)
  - [x] Player card and pitch: both skins, the position functions, both pitch modes, flat and tilted (AC-10, AC-11, AC-12, AC-13)
  - [x] Sweep: accessibility, reduced motion, text and size checks (AC-15, AC-16, AC-17, AC-18)
- [x] Verify it: `/check verify design system & UI foundation`
- [x] Test it: `/test design system & UI foundation`

## Slice 1: Core booking loop

The walking skeleton. The owner creates one game, a player signs in and drags their name onto the pitch, and the owner sees the list. Real sign in, real data, real screens, nothing else yet.

### 5. Phone sign in & roles · GA · done
Players sign up once with name and phone number, proven by a code. Roles separate the owner, helper admins, squad players and social players. Holds personal data, so it gets the full review chain.
**Done when:** a new player can sign up and return later still signed in, sign in can accept numbers from outside Malaysia if the owner wants those players, the owner role can reach admin screens and a player cannot, only the owner can change a person's role (a social player can never make themselves a squad player, and a helper gets only the day to day powers the owner allows), nobody can approve their own payment, a phone number maps to exactly one person, a signed in player can change their number by proving the new one (an admin can move the account when the old phone is lost, after checking who they are), someone who signs up with a number the owner already entered takes over that record, an admin can merge two player records so balances and history join, and each player has a display name no other club member uses (admin screens also show the last 4 digits of the phone number). Every new player gets a basic player card the moment they sign up (display name first, photo and favorite position when they add them), so there is a card to drag from the first booking.
spec [0004](../specs/0004-phone-sign-in-roles/index.md) · code in `src/features/sign-in/`, `src/features/players/`, `src/app/(player)/`, `src/app/admin/`, `supabase/migrations/`, `scripts/set-owner.ts` · live Twilio check owed on the test copy ([environments](../setup/environments.md) section 6)
- [x] Design it (spec): `/architect phone sign in & roles`
- [x] Build it: `/develop phone sign in & roles`
  - [x] Thin thread: phone, code and card, through Supabase Auth, the sign up action, the caller and the shell, at three sizes (AC-1, AC-2, AC-3, AC-5, AC-6, AC-7)
  - [x] Code limits and channels: Turnstile, the WhatsApp or SMS setting, every error state, the Twilio checks on the test copy (AC-4)
  - [x] Roles and powers: helper powers, role changes, the one permission check, the owner script, admin gating and the players screen (AC-11, AC-12, AC-13, AC-14, AC-15, AC-18)
  - [x] Takeover and numbers: claiming an owner entered record, changing your own number, the owner moving a lost phone (AC-8, AC-9, AC-10, AC-11)
  - [x] Merge, undo and close the surface: merge and undo with their screen, error names, advisors, types, environments checklist, accessibility sweep (AC-16, AC-17, AC-19, AC-20)
- [x] Verify it: `/check verify phone sign in & roles`
- [x] Test it: `/test phone sign in & roles`
- [x] Review it (fresh model): `/check review phone sign in & roles`
- [x] Document it: `/document phone sign in & roles`

### 6. Game creation · done
The owner adds a game: field, date, time, format (for example 5 a side futsal, 9 a side or 11 a side), price and player limit. Replaces writing the details by hand in every post.
**Done when:** the owner can create, edit and cancel a game, each game has its own link that opens the game page, players see a list of upcoming games with the format of each and open the one they want, the pitch drawn for a game matches its format, and a game can carry an optional field cost (one box, no tracker). What happens to people already booked when a game is edited is covered in feature 11.
spec [0005](../specs/0005-game-creation/index.md) · weekly repeat moved here from feature 14 · code in `src/features/games/`
- [x] Design it (spec): `/architect game creation`
- [x] Build it: `/develop game creation`
  - [x] Thread: create a game and see it, migration, spot layout, new game form, games list, read only game page (AC-1, AC-2, AC-3, AC-4, AC-5, AC-11, AC-12, AC-13)
  - [x] Edit and cancel: stale save check, format lock, reshape with booking moves, owner game view, cancel states (AC-6, AC-7, AC-8, AC-14, AC-16)
  - [x] Weekly series: repeat switch, the tick opening next week's game, this game or every week, stop and restart (AC-9, AC-10)
  - [x] Close the surface: error names, events, advisors, types, admin Games link, accessibility and size sweep (AC-15, AC-16, AC-17)
- [x] Verify it: `/check verify game creation`
- [x] Test it: `/test game creation`

### 7. Pitch booking · done
The heart of the app. A player opens the game link, sees the field with open positions, and drags their player card onto a spot. Everyone sees the pitch fill up live, so nobody needs to ask "is there space?".
**Done when:** a signed in player can drag (or tap) their player card to a free position, move or leave it, two players can never take the same spot, other viewers see the change without a refresh, the pitch is easy to use by finger on a phone and by mouse on a laptop, and the owner sees the full list. Also: anyone can see the pitch, price, time, place and open spots without signing in (sign in is asked only on Book, and the player lands back on the same game), "You're in" shows only after the booking has really saved (a failed save says so and offers a retry), the owner can set each game to "positions matter" or "any spot" and can open keeper spots to anyone a set time before kickoff, the screen makes clear that teams are picked on the day, and an admin can add any player or a walk up (name only, phone optional) to any spot and can move or remove any booking, even after kickoff.
spec [0006](../specs/0006-pitch-booking/index.md) · code in `src/features/booking/`, `supabase/migrations/20261225120000_pitch_booking.sql`, `supabase/migrations/20261225140000_admin_bookings.sql`
- [x] Design it (spec): `/architect pitch booking`
- [x] Build it: `/develop pitch booking`
  - [x] Thread: tap a spot and book it, migration with the player functions, names on the pitch, saving and refusal states (AC-1, AC-2, AC-3, AC-7, AC-8, AC-9, AC-17)
  - [x] Drag, move, leave and live updates (AC-5, AC-6, AC-11, AC-18)
  - [x] Keeper hold and the sign in return (AC-4, AC-10)
  - [x] Owner tools: list, add a player or walk up, move and swap, remove (AC-12, AC-13, AC-14, AC-15)
  - [x] Close the surface: errors, events, advisors, types, permissions, accessibility sweep (AC-16, AC-18, AC-19)
- [x] Verify it: `/check verify pitch booking`
- [x] Test it: `/test pitch booking`

## Slice 2: Payments

### 26. Activity record & undo · done
Every change to money, a booking or a role is saved with who did it and when, so a mistake by the owner or a helper can be traced and reversed. It comes before payments because every admin screen from here on writes to it, and it also picks up the admin booking actions from Slice 1.
**Done when:** each change to money, a booking or a role shows in a record with who did it and when, an admin can reverse a change and the reversal is recorded too, nothing that touches money is ever deleted silently, and the owner can read the record per player and per game.
spec [0007](../specs/0007-activity-record-undo/index.md) · code in `src/features/activity/`, `supabase/migrations/20261226120000_activity_record.sql`, `supabase/migrations/20261226130000_activity_record_bookings.sql`, `supabase/migrations/20261226140000_activity_record_owner.sql`, `supabase/migrations/20261226150000_activity_record_money.sql`, `supabase/migrations/20261226160000_activity_backfill.sql`, `src/app/admin/activity/`, `tests/db/activity-record.test.ts`
- [x] Design it (spec): `/architect activity record & undo`
- [x] Build it: `/develop activity record & undo`
  - [x] Thread: remove a player, see it on the owner game page, undo it (tables, record helper, the first undo branch, the read, the Activity section) (AC-1, AC-2, AC-5, AC-6, AC-7, AC-10, AC-11)
  - [x] Every booking write recorded, all booking undos, quick undo toast (AC-1, AC-7, AC-12)
  - [x] Games, roles, powers, merges and sign ups recorded, role and power undo, the club feed and the player page section (AC-1, AC-3, AC-4, AC-5, AC-9, AC-12, AC-14)
  - [x] Money recorded with money undo, and the history backfill (AC-1, AC-8, AC-13)
  - [x] Close the surface: shapes, errors, events, the one row per write test, advisors, types, privacy and accessibility sweep (AC-15, AC-16)
- [x] Verify it: `/check verify activity record & undo`
- [x] Test it: `/test activity record & undo`

### 8. Payment proof & approval · in-progress
Players pay by transfer or QR and upload the receipt, before the game or after it. The owner approves with one tap when the amount matches, or marks cash by hand. Each game day has its own paid and unpaid board, and money still owed after a game stays on the player's balance until it is settled. Ends the chasing and the scrolling through chats for screenshots.
**Done when:** each booking shows a clear state (unpaid, proof sent, rejected, paid), a player can pay before or after the game, the owner can choose per game whether a spot needs payment up front (an unpaid spot then frees after a time limit) or can be paid later, each game day shows who paid and who did not, unpaid amounts from past games show as a balance on the player and in one owed list for the owner, and receipts are visible only to the owner, that player, and helpers the owner allows to handle payments. Amounts: every approval records the amount really received beside the expected amount, anything short stays owed, and anything over becomes credit. One receipt can go to "my balance" or cover several named bookings or people (oldest debt is paid first, and covered players see who paid). A rejected receipt carries a reason from a short fixed list, the player is told and can upload again. Sending a receipt stops the pay first timer, and only a rejection starts it again. Credit is used automatically, oldest charge first, and shows as "paid (credit)". The club's payment QR shows on the booking, so a player can scan it or save the picture and pay on the spot. Booking and paying take as few taps as possible: booking is one drag with no payment step in the way (unless the owner set that game to pay first), and the pay screen shows the amount owed, the QR with a save button, and one "I've paid" step where the player adds the receipt picture (always required, it replaces sending the receipt by chat). The app does the checking so the owner does not open each one: it reads the reference ID, date, time, amount and beneficiary name from the picture (the fields a Malaysian QR receipt carries), checks that the beneficiary is the club's account, and compares the amount with what the player owes, receipts that match land in one pile the owner approves in a single tap, and only the odd ones (wrong amount, unreadable, old date) need a look. A bank reference number used twice is flagged like a reused picture. A QR payment has no reference box, so nothing extra is asked of the player: the payment is tied to the person by who uploaded the receipt, and to the bank statement by the transaction number, amount and time printed on the receipt. Only a plain bank transfer, which does have a reference box, suggests the player's name to type there. The owner can upload his bank statement and the app marks which receipts really arrived and which have no money behind them. The payment step is built so that paying inside the app (on the deferred list) can replace it later if the owner wants. For social games payment is due within a set number of days after the game (3 to start), then reminders start, and after a longer limit (10 days to start) the player cannot book again until they pay, unless an admin gives that player an exception that lets them keep booking. The owner can change both numbers. Team fees have no pay limit and no block (feature 22). Every cash entry records who received it, and the owner sees cash held by each helper until it is handed over. The approval screen shows the player's last few receipts and warns when a picture was already used, and one queue lets the owner work through receipts from all games on a phone. An upload shows as sent only after it has saved.
spec [0008](../specs/0008-payment-proof-approval/index.md) · code in `src/features/payments/`
- [x] Design it (spec): `/architect payment proof & approval`
- [x] Build it: `/develop payment proof & approval`
  - [x] Receipts and approval: send a receipt, the queue, approve and reject, the board, the owed list, money pages, QR settings, undo (child 0001, AC-1 to AC-22)
  - [x] Cash and handovers: mark cash, cash held per helper, handover to the owner (child 0002, AC-23 to AC-29)
  - [x] Pay timing and limits: pay first holds, due and block limits, the admin exception (child 0003, AC-30 to AC-40)
  - [x] Receipt reading and statement: Claude reads receipts, checks and the matches pile, Approve all, Maybank statement matching (child 0004, AC-41 to AC-52)
- [ ] Verify it: `/check verify payment proof & approval`
- [ ] Test it: `/test payment proof & approval`

## Slice 3: Notifications

### 9. Notifications · done
The app tells players what the owner used to type by hand: booking received, payment approved, game reminder, game changed or cancelled, payment still missing. Sent to the chat app players already use, and shown inside the app.
**Done when:** each of those events sends one message to the right player without the owner doing anything, the same notice shows in the app, a failed send is visible to the owner, and a player can turn off reminders. Reminders for an unpaid social game start once the pay limit passes (3 days after the game to start) and repeat until it is paid, with a clear warning before the booking block (10 days to start). Team fees send no chasing reminders. The owner can remind everyone on a game's unpaid list with one tap. As later features land, the list grows to cover: receipt rejected, waitlist offer, moved to the waitlist or removed by an admin, team fee or fine charged, lineup published, "please answer your availability", and "next week's game is open" (players can opt in or out of that last one, and it is how a newcomer comes back). News about a guest's game goes to the host.
spec [0009](../specs/0009-notifications/index.md) · code in `src/features/notices/`, `src/lib/notify/`, `supabase/migrations/20261228120000_notices.sql` · start the WhatsApp sender and template approval now
- [x] Design it (spec): `/architect notifications`
- [x] Build it: `/develop notifications`
  - [x] Thread: booking received end to end, the notice row, the send job in log mode, the bell and the notices page (AC-1, AC-14, AC-16, AC-18, AC-24)
  - [x] Delivery and failure: retry pace, status and inbound webhooks, the owner Messages screen with Retry (AC-19, AC-20, AC-21, AC-22)
  - [x] Booking and game notices: admin moves and removes, game changed and cancelled, reminders, next game open, switches, routing (AC-2 to AC-6, AC-15, AC-17)
  - [x] Payment notices: approved, rejected, hold expired, the chase and block warning, remind unpaid, notice settings (AC-7 to AC-13, AC-23)
  - [x] Close the surface: purge, merge, errors, activity shapes, advisors, types, setup docs, privacy and accessibility (AC-25, AC-26, AC-27)
- [x] Verify it: `/check verify notifications`
- [x] Test it: `/test notifications`

## Slice 4: Game rules

### 10. Waitlist & auto fill · in-progress
When a game is full, players join a queue. When a spot opens, the next person gets an offer with a time limit. Stops games running short after late dropouts.
**Done when:** a player can join and leave the queue, a freed spot is offered in queue order, an ignored offer passes to the next person, and the owner can see and reorder the queue. The waitlist sits on the same pitch screen, so a player drags (or taps) their card onto an empty position or onto the waitlist. Also: the offer timer pauses during quiet hours the owner sets, inside the last hours before kickoff (the owner sets how many) a freed spot goes to the whole waitlist at once and the first to tap gets it, an offer accepted after the cancel cutoff says plainly that the late rules apply, raising the player limit sends offers automatically, and there is one clear rule for a waiting player who has guests.
spec [0010](../specs/0010-waitlist-auto-fill/index.md) · code in src/features/waitlist/, src/lib/notify/waitlist-reply.ts, supabase/migrations/20261229100000_waitlist.sql
- [x] Design it (spec): `/architect waitlist & auto fill`
- [x] Build it: `/develop waitlist & auto fill`
  - [x] Join, get an offer and take it in the app, end to end (AC-1, AC-2, AC-5, AC-6, AC-8, AC-16)
  - [x] Every way a spot opens, passing on, the rush window and the news messages (AC-4, AC-7, AC-9 to AC-11, AC-22, AC-23, AC-29)
  - [x] Yes and No buttons in WhatsApp (AC-12 to AC-15)
  - [x] Owner queue tools and settings (AC-17 to AC-21, AC-24, AC-25)
  - [x] Close the surface: drag and keyboard, sign in return, merge, accessibility (AC-3, AC-26 to AC-28)
- [x] Verify it: `/check verify waitlist & auto fill`
- [ ] Test it: `/test waitlist & auto fill`

### 11. Cancel rules, no shows & credits · in-progress
A cancel cutoff per game, a record of no shows and late payers, and credit carried to a later game when the owner allows it (also when rain or the field cancels the game).
**Done when:** a player can cancel before the cutoff and the spot reopens, the owner can mark no shows after a game, an owner cancelled game credits every paid player, and a credit can pay for a later booking. Also: the cutoff shows as an exact time on the booking and in the confirmation, after the cutoff a player can still tap "I can't come" so the spot goes to the waitlist (what they owe follows the owner's late rule), an admin can record a refund by transfer or cash that clears the credit, the owner can close a game stopped partway with a part charge and credit the rest, on a cancelled game a waiting receipt becomes credit once approved and unpaid pay later bookings are wiped, players can see their own no show marks, and a player can hand their spot to a friend if the owner allows it. Editing a game that has bookings follows set rules: fewer spots moves the last people to book to the top of the waitlist, a new time or place lets anyone drop out free, and a price change becomes extra owed or credit as the owner chooses.
spec [0011](../specs/0011-cancel-rules-no-shows-credits/index.md) · code in src/features/cancellations
- [x] Design it (spec): `/architect cancel rules, no shows & credits`
- [x] Build it: `/develop cancel rules, no shows & credits`
  - [x] Late drops: free until time, "I can't come", late rules, refills, settings (AC-1 to AC-9, AC-31, AC-32)
  - [x] Cancelled games, refunds and edits: money settled, price, time and spot changes (AC-15, AC-18 to AC-24)
  - [x] After kickoff: no shows, let off, stopped games, player record (AC-10 to AC-14, AC-16, AC-17)
  - [x] Hand over a spot to a friend (AC-25 to AC-27)
  - [x] Messages, undo, reminder time, accessibility and checks (AC-28 to AC-30, AC-33)
- [ ] Verify it: `/check verify cancel rules, no shows & credits`
- [ ] Test it: `/test cancel rules, no shows & credits`

### 12. Guests & plus ones · in-progress
A player can bring a friend who has no account yet, the common "me plus two" message. The player who adds them is responsible for their payment.
**Done when:** a player can add and remove named guests up to a limit the owner sets, each guest takes a real spot on the pitch, guest payment shows under the host player, a host who cancels is asked whether to remove their guests too, and a guest's attendance is marked apart from the host's while the money stays with the host. Later, when a guest signs up, the host can link that guest's past games to the new account.
spec [0012](../specs/0012-guests-plus-ones/index.md) · code in `src/features/guests/` · submit the two new WhatsApp templates early
- [x] Design it (spec): `/architect guests & plus ones`
- [ ] Build it: `/develop guests & plus ones`
  - [ ] Bring guests: one save books who fits, saved guests, placing, moving and removing, My guests, the limit setting (AC-1 to AC-8, AC-17)
  - [ ] Guests on the waitlist: host first, offers answered by the host in the app and WhatsApp (AC-9, AC-10)
  - [ ] Host leaving, hand over, late drops, no shows and the owner view (AC-11 to AC-14, AC-21)
  - [ ] Messages, records and linking a guest to their new account (AC-15, AC-16, AC-18 to AC-20, AC-23)
  - [ ] Close the surface: errors, activity, advisors, accessibility at three sizes (AC-22, AC-24)
- [ ] Verify it: `/check verify guests & plus ones`
- [ ] Test it: `/test guests & plus ones`

## Slice 5: Running the week

### 13. Admin home & player management · needs a decision
The owner's control room: this week's games, how full each one is, who still owes money, money collected against field cost, and the player list (add, edit, block, make someone a helper admin).
**Done when:** the owner sees every open game with fill and unpaid counts on one screen, can add or edit a player by hand, can block a player from booking, can give or remove helper admin rights, and the panel is comfortable on a phone at the field and on a laptop at home. Also: an owner only "adjust balance" (amount plus a short reason the player can see) covers forgiving debt and giving credit by hand, blocking asks whether to remove the player from upcoming games, a blocked player can still sign in, see what they owe and pay, new sign ups are marked "new" on the player list, and a "close this game" step lists what is still open (receipts waiting, players not ticked, unpaid guests, cash still with helpers) and ends with one summary line: collected, credit used, still owed, against field cost.
- [ ] Design it (spec): `/architect admin home & player management`

### 30. Money & activity reports · needs a decision
The owner's money picture over time: what he paid for fields, what he collected from players, and what is left, plus who plays the most. Builds on the field cost box on each game and on the payment records.
**Done when:** the owner sees, for last week, last month, last year and any dates he picks, the field costs paid, the money collected from players and the difference (what he made), each game shows its own collected amount against its field cost, the totals count only money really received (credit given by hand is shown apart), social money and team money are shown apart, and a list ranks players by how many social games they booked in the chosen period.
- [ ] Design it (spec): `/architect money & activity reports`

### 14. Weekly game templates & share image · needs a decision
The owner sets a repeating game once and opens each week with one tap. The app makes a share image and link for social media, so the weekly post takes seconds. Price options (for example keeper plays free) live here too.
**Done when:** a template opens a new game with the saved details, the link shows a clean preview when pasted in chat or social apps, and a share image with date, field and price can be saved (it never shows a spot count that can go out of date, the link shows live spots). A template also carries the optional field cost, and a keeper discount belongs to the keeper spot, with the owner able to remove it at the field.
- [ ] Design it (spec): `/architect weekly game templates & share image`

### 15. Fair team split · needs a decision
The app suggests balanced sides from positions and a skill level the owner sets, so sorting bibs is not done by gut at the field.
**Done when:** the owner can set a level per player, get a suggested split for a full game, swap players by hand, and publish the teams to the players. Levels are seen only by admins and never show on published teams, guests get a default level, and the owner can split again from the players ticked as here on game day.
- [ ] Design it (spec): `/architect fair team split`

### 27. Game day mode · needs a decision
The owner's screen at the field: who has turned up, who has not, who walked up, and who paid cash, all on a phone with weak signal. Replaces marking no shows from memory after the game.
**Done when:** the owner or a helper can tap "here" on each booked player and guest, add a walk up or a host's friend in one step, mark cash on the same row, anyone not ticked by a set time becomes a no show for the owner to confirm, and taps made with no signal save once signal returns while the screen shows anything still waiting to save.
- [ ] Design it (spec): `/architect game day mode`

### 28. Query this
One button for a player to question a charge, a no show mark ("I was there") or, once match stats exist, a halves count. It lands in the owner's queue so arguments leave the chat.
**Done when:** a player can raise a query on any charge or no show mark of their own (and on a halves count within a few days of the match being saved), the owner sees all open queries in one list, can fix or decline each with a short answer, and the player is told the result.
- [ ] Build it: `/develop query this`

## Slice 6: Player cards

### 16. Player card & profile · needs a decision
The basic card every player gets at sign up (feature 5) grows into the full one: photo, favorite position, games played, reliability, and (for squad players) goals and assists. The card is what you see on the pitch and what players like to share.
**Done when:** each player has a card with photo and position that updates from real activity, a player can edit their own profile, the profile shows how many games they played and how much they paid, split by social, league and cup (the money part is seen only by that player and the admins), the card shows wherever the player appears on a pitch, phone numbers are never shown to other players (admins only), and the owner decides who can see reliability.
- [ ] Design it (spec): `/architect player card & profile`

### 29. Managed players · needs a decision · GA
An account holder keeps "my players": saved profiles with no phone of their own, for a brother on a shared phone, a child, or an uncle with no smartphone. May hold details of players under 18, so it gets the full review chain. Needs the owner's answer on players under 18 first.
**Done when:** an account holder can add, edit and remove their own managed players, can book and pay for them, each managed player has their own name, card and history, what they owe lands on the holder's balance, and a managed player who later gets their own phone can take over their profile.
- [ ] Design it (spec): `/architect managed players`

## Slice 7: Team core loop

### 17. Squad & fixtures
The owner keeps the team squad (shirt number, position) and adds fixtures marked as friendly, league or cup, with opponent, field, date and result.
**Done when:** the owner (and a helper only if the owner allows it) can move a social player into the squad and back out, keeping the same account, card and history, can create and edit fixtures of all three kinds, record a final score, and squad players see the fixture list in a team tab of their own while they keep booking social games like anyone else. Also: a fixture can be marked postponed, abandoned or walkover, a cup result can record "won on penalties" with the score, a player who leaves the squad comes off future lineups and availability lists while what they owe stays on their balance (and they are told), and someone outside the squad can be added to one match as a trialist or guest without joining the squad.
- [ ] Build it: `/develop squad & fixtures`

### 18. Availability & lineup
Squad players answer in, out or maybe for each fixture. The owner builds the lineup and bench on the same drag pitch used for social games.
**Done when:** each squad player can set their answer per fixture, the owner sees the counts, can drag players into a formation (with a small warning for anyone who did not answer "in"), can set a player's answer for them, and can publish the lineup to the squad. A player who said "in" and did not turn up can get a team no show mark.
- [ ] Build it: `/develop availability & lineup`

## Slice 8: Stats

### 19. Match stats · needs a decision
Record what happened in each fixture: goals, assists, cards, clean sheets, man of the match, and how many halves each player played (the number the fee split is built on).
**Done when:** the owner or a helper can enter and correct events for a fixture on a phone in a few taps, halves played are recorded for every player who took part and can be part halves (for example one and a half), goals always match the recorded score, and each event links to a squad player or to a trialist or guest added for that match. Also: one written rule says what counts as a half and the squad can read it, the owner sets the number of periods per fixture (so extra time, quarters or a single period work), "own goal (opponent)" can be picked as the scorer of one of our goals, and each player sees their halves as soon as the match is saved.
- [ ] Design it (spec): `/architect match stats`

### 20. Season totals & leaderboards
Match stats roll up per season and per competition: top scorers, most assists, appearances. Totals feed each player's card.
**Done when:** totals update as soon as a match is saved or corrected, can be filtered by season and by friendly, league or cup, and show on player cards.
- [ ] Build it: `/develop season totals & leaderboards`

## Slice 9: Competitions

### 21. League table & cup bracket · needs a decision
For each league or cup the team plays in, the owner enters results (his own and others) and the app keeps the table and the cup rounds.
**Done when:** a league table sorts by points, goal difference and goals scored from entered results, a cup shows rounds and who went through (including ties won on penalties), both can be viewed by the squad, and the owner can adjust a team's points by hand with a note so the table matches the official one.
- [ ] Design it (spec): `/architect league table & cup bracket`

## Slice 10: Team money

### 22. Team fees & kitty · needs a decision
Split each match cost across the players by how many halves each one played, so who played more pays more. Example: a 400 match with 20 halves played in total costs 20 per half, so two halves is 40, one and a half is 30 and one half is 20. Also tracks other fees and fines, team spending (field, referee, kit), and each player's running balance, using the same proof and approve flow as social games.
**Done when:** the owner enters a match cost and the app splits it by halves played so the shares add up to the exact total, the owner can adjust a share by hand before publishing, a corrected halves count updates the split, each player sees what they owe per match and their balance, the owner can also charge a flat fee or fine to one or all players, payments (before or after the match) follow the proof and approve flow, and the owner sees money in, money out and what is left. Team fees have no pay limit and never block a booking: unpaid matches simply add up to one total the player sees and pays when they want. Also: when a cost or a halves count changes after the split is published, the split is worked out again, each player's difference goes on their balance as extra owed or credit, and each player gets one message with the old and new amounts. When a cost exists but nobody played (postponed, abandoned, walkover), the owner picks how to split it: among those who turned up, among those who said "in", or charged to the kitty. An admin can record a cost "paid by a player for the team", which counts as kitty spending and as credit for that player. The owner's reports keep social money and team money apart and show any move between them.
- [ ] Design it (spec): `/architect team fees & kitty`

## Slice 11: Launch

### 23. Public club page
A simple public home for the club: who 14 Jalur is, upcoming open games, and how to join, so a social media visitor lands somewhere that makes sense and search engines can find it.
**Done when:** the page loads fast on a phone, lists open games with links, has proper titles and link previews, needs no sign in to read, and shows visitors who are not signed in only what the owner chooses about players (first name and initial, or just a count).
- [ ] Build it: `/develop public club page`

### 24. Privacy, terms & consent · needs a decision
The app stores names, phone numbers, photos and payment receipts, so it needs clear terms, a privacy notice that fits Malaysian personal data law, and consent at sign up.
**Done when:** terms and privacy pages are live, sign up records consent, a player can ask to delete their account (any debt or credit is settled or written off by the owner first, and match stats stay under "former player"), and receipt pictures are removed after a set time while the payment record (amount, date, who approved it) is kept.
- [ ] Design it (spec): `/architect privacy, terms & consent`

### 25. Launch readiness · needs a decision
What makes the app safe to depend on every week: error reports, data backups, and simple usage numbers (bookings per game, time to full, unpaid rate).
**Done when:** errors reach the builder without a player reporting them, data can be restored from a backup, and the owner can see the basic usage numbers.
- [ ] Design it (spec): `/architect launch readiness`

## Owner questions
Only the club owner can answer these. Each one is settled when its feature reaches `/architect`. Where it fits, the answer becomes a setting the owner can change, not a fixed rule.
- Answered: for social games, payment is due within 3 days, then reminders start, and booking is blocked after 10 days until the player pays (an admin can give an exception). Team fees are open, with no limit and no block. (8, 9, 22)
- Answered: every payment carries a receipt picture, and the app checks it (reads it, flags reuse, matches it to the bank statement). Paying inside the app stays deferred until the owner asks for it. (8)
- If someone overpays, does the extra become credit or is it refunded? (8)
- Answered: helpers get only the powers the owner ticks for each one, from six: bookings, games, payments, cash, players, team. Roles, phone moves, merge undo and balance changes stay with the owner, and nobody (the owner included) approves their own payment. (5, 8, 13)
- Answered: foreign numbers can sign up from a country list the owner keeps, Malaysia only to start. (5)
- Are players under 18 allowed, and can a parent book for them? (29, 24)
- For waitlist offers, how long is each offer and what are the quiet hours? (10)
- Can guests join the waitlist, and what is the guest limit? If "me plus two" is waiting and one spot opens, is it offered to the host alone or held until enough spots open? (10, 12)
- If someone drops out after the cutoff, do they pay in full, in part, or nothing when the spot is filled? (11)
- Does a no show in a pay later game owe the full price? (11)
- For a rain off, credit or refund? Does credit expire? (11)
- If a game is stopped partway through, how much is charged? (11)
- Can players hand their spot to a friend? (11)
- Do keepers play free, in social games and in team matches? Who counts as a keeper? (14, 22)
- Who can see reliability scores, and who can see player names on public links? (16, 23)
- Halves: part halves count (answered, for example one and a half). Still open: what is the smallest step, a half of a half or finer? Does extra time count? Do injured players, unused subs and trialists pay? (19, 22)
- If a team match is abandoned or the opponent does not show, who pays the costs already spent? (22)
- Is the social money and the team kitty one pot or two? Can social credit pay team fees? (22)
- Do regulars or squad players get priority or early access to social games? (Deferred: priority spots)

## Deferred
Out of scope for the current build pass, kept so the plan stays honest.
- **Priority spots for regulars**: early access or standing spots for regulars or squad players, nobody pays ahead. Only if the owner wants it · needs a decision
- **Automatic online payment**: pay inside the app and confirm without the owner. Feature 8 uses the club QR with checked receipts for now, and this replaces it if the owner asks · needs a decision · GA
- **Malay language**: second language on top of the ready text setup
- **Many organizers**: sign up, separate club spaces and billing for other clubs · needs a decision · GA
- **Store apps**: installed apps for iPhone and Android · needs a decision
- **Prepaid packs & memberships**: buy several games up front at a better price · needs a decision
- **Player ratings**: players rate each other after a game to feed the fair split · needs a decision
- **Photos & highlights**: match photos and clips on fixtures and cards · needs a decision
- **Opponent finder**: find other teams for friendlies · needs a decision
- **Field booking tracker**: the owner's own record of field rentals, deposits and vendor contacts · needs a decision

## Legend

**The decision box.** Every feature carries exactly one, the box whose label ends with `(spec)`. Its wording varies (`Design it (spec)` normally, `Decide the stack (spec)` on Stack & architecture), so skills locate it by that `(spec)` suffix, never by an exact label. Every other box is an execution box and `/architect` never ticks one.

**Feature lifecycle**: the scope updates as a feature moves; each row is what it shows and who sets it:

| State | Set by | The feature shows |
|---|---|---|
| `planned` · needs a decision | `/scope` | one box: `Design it (spec): /architect <feature>` |
| `in-progress` (designed) | **`/architect` at spec capture** | `Design it` ticked; spec linked; `Build it: /develop <feature>` + **2 to 5 milestones**; the tier's closing boxes (`Verify it` Alpha+, `Test it` Beta+, `Review it` + `Document it` GA); any surfaced later work enrolled |
| `in-progress` (building) | `/develop` | milestone boxes tick one by one; code pointer filled |
| `in-progress` (verified) | `/check verify` | `Build it` + milestones ticked; `Verify it` ticked |
| `done` | **you, when you decide it is** (any skill sets it when you say so); `/sync` reconciles | boxes you ran ticked, skipped ones marked skipped; the tier's last stage (`Prototype` → after `/develop`; `Alpha` → after `/check verify`; `Beta`/`GA` → after `/test`) is the suggested point to call it done; `/sync` captures conventions |

- **Next step** = the first unticked box (always a command or a tracked milestone).
- **needs a decision** = run `/architect` first; otherwise straight to `/develop` (or `/audit` for standards & tooling). The tag drops once the spec is captured.
- **Atomic build tasks live in the spec's `## Build plan`, not here**: the scope carries only the milestone rollup.
- **Status** `planned` → `in-progress` → `done`, plus `existing` (built before this workflow) and `dropped` (removed from scope, kept for history).
- **Approach tag** beside a heading (e.g. `· Facade`) overrides the project default for that feature; no tag = inherits it.
- **Workflow tier tag** beside a heading (e.g. `· GA`, `· Prototype`) sets that one feature's rigor above or below the project default; no tag inherits the default. It decides the feature's check boxes and each skill's next suggestion.
- **Workflow** (header line) is the project default, what runs after `/develop`: **Prototype** = nothing (trust develop's own build time self check); **Alpha** = `/check verify`; **Beta** = `/check verify` then `/test`; **GA** = adds a fresh model `/check review` then `/document`. A feature built on an unratified decision (an `Assumed` spec) stays flagged, but that never blocks `done`.
- **Pointer line** (`spec <n> · code in <path>`): the spec link added by `/architect`, the code path by `/develop`.
