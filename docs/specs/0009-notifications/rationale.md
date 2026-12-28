# 0009. Notifications: rationale

## Context

> ⚠️ Premise note: two things sit outside this spec, and both can block it. (1) The payment notices hook into feature 8's functions (`approve_proof`, `reject_proof`, `expire_hold`, `app.overdue_charges`), and feature 8 is only partly built. The engineer chose to finish feature 8 first, so this spec builds against 0008 as designed. (2) Meta expects players to agree before a business sends them WhatsApp messages, and consent at sign up is feature 24, planned near launch. Each of these needs its own fix: the sign up screen should say that updates come by WhatsApp before live sending is turned on (Follow-up).

Today the owner types every confirmation, reminder and payment chase by hand in WhatsApp. Players already live in WhatsApp, and many will not reopen a web app on their own. The product only replaces the owner's chat work if the app reaches players where they already are, and does it on time without the owner pressing anything.

The forces:
- **Never claim what did not happen.** A message saying "you're in" or "approved" for a change that rolled back is worse than no message. Spec 0001 already settled that a notice is written in the same transaction as its event and sent later by a job, at least once.
- **Time based messages depend on data that changes.** A reminder hangs on a kickoff time the owner can edit. A chase depends on a balance that a receipt can clear at any minute. Anything scheduled ahead goes stale.
- **WhatsApp rules.** Messages a business starts need a template approved by Meta, each is charged by category, and the wording cannot change without approval again. Numbers that are not on WhatsApp fail after Twilio has already accepted the message, so failures arrive late.
- **Small club, one builder.** About 30 players a week and a few hundred messages a week. No dedicated operations work, and the system must stay readable on a weekday evening.
- **Privacy.** Phone numbers and money amounts leave the app for Twilio and Meta. Notices are personal and must be readable only by their receiver.

## Options considered

### Option 1: notices table plus send jobs plus a minute sweep (chosen)

Each event writes notice rows through one `app.notify` function, each row gets a `send_notice` job in the existing `jobs` queue, and a sweep in the existing minute tick makes the time based notices with unique keys.

**Pros**:
- Reuses everything spec 0001 built (jobs, tick, the notify module). No new service.
- One row is both the in app notice and the send record, so the list, the bell and the Messages screen read one table.
- The sweep reads the current data each minute, so edits, cancels and payments need no rescheduling.

**Cons**:
- Many existing database functions get a hook, which widens the change.
- Template wording lives in Twilio, and the in app wording lives in `messages/en.json`. They are kept in step by hand.

### Option 2: jobs only, no notices table

Each event enqueues a job whose payload holds the message, and the in app list reads the jobs.

**Pros**:
- One table fewer.

**Cons**:
- Jobs are a work queue with leases and tries, not a user facing record. Read state, routing, opt outs and delivery status would all be packed into a generic payload, and the purge of old jobs would remove notices.
- A cancel replacing a pending change, and a check just before sending, become payload surgery.

### Option 3: a hosted notification service

A third party notification platform holds templates, preferences, an in app inbox component and delivery, fed by events from the app.

**Pros**:
- An inbox widget, preference screens and retries come ready made.

**Cons**:
- A second source of truth for who was told what, outside Postgres, where spec 0001 keeps the rules.
- Events would leave the transaction, losing "never send for a change that did not save" unless an outbox is built anyway.
- Another bill, another account, and a widget to restyle to `design.md`, for a club of about 30 players.

### Smaller calls made with the engineer

- **Reminder timing**: 24 hours before kickoff, owner setting (runner up: morning of the game).
- **Chase**: every 2 days from the due day, one message per person listing every overdue game, block warning the day before (runner up: daily).
- **Opt out**: only game reminders and "next game open". Money and booking changes always send (runner up: a switch per kind).
- **Quiet hours**: 22:00 to 08:00, with urgent kinds exempt (runner up: none).
- **Failure**: an owner list with Retry, no SMS fallback (runner up: SMS fallback, more cost and a second wording per kind).
- **Delivery reports**: a signed status webhook, because most WhatsApp failures arrive after Twilio accepts the message.
- **Twilio access**: the official `twilio` package, for sending and for `validateRequest` (runner up: plain fetch with a hand written signature check).
- **Environments**: `NOTIFY_MODE` set to `log`, `allowlist` or `live` (runner up: the Twilio sandbox, whose joins expire every 3 days).
- **Templates**: a `notice_templates` table per environment (runner up: one env var per template, about 15 per environment).

## Rationale

Option 1 is the one that keeps the forces in Context with the fewest new parts. Writing the notice in the event's transaction is the only way to honor "never claim what did not happen" without building an outbox, and the `jobs` queue and tick already exist for exactly this. The sweep with unique keys answers the "data changes" force directly. A reminder or chase is worked out from the current kickoff and balance each minute, and the check just before sending covers the gap between making a notice and sending it (held overnight, or waiting for retries).

Keeping the notice as its own row, not a job payload, matters because the same row serves three readers: the player's list, the bell, and the owner's Messages screen. It also carries a lifecycle that a work queue should not (read, replaced, not needed, delivered). A hosted service would duplicate this outside Postgres, against spec 0001's rule that the rules live in the database, for a scale that does not need it.

Choices the engineer left to the design:
- **Urgent beyond what was asked.** The engineer chose that changes and cancels within 12 hours of kickoff, and freed spots, skip quiet hours. The same reasoning ("waiting makes them useless") applies to an admin moving or removing someone within 12 hours of kickoff, so those two kinds follow the same rule.
- **"Held" is worked out, not stored.** The confirmed model listed `held` as a status. It is replaced by a `send_after` time on the row, because the job is due at that time anyway, and storing both would let them disagree. The statuses `not_needed` and `replaced` were added for the check just before sending and for a cancel replacing a change, both confirmed in the edge case round.
- **One chase key per person per day** (`chase:<person>:<date>`), shared by overdue, block warning and remind unpaid. That gives "skip anyone already chased today" for free, instead of a separate check that two runs could both pass.
- **No `request_id` on mark read and the switches.** They are safe to repeat and are not changes the activity record tracks (money, bookings, roles). Remind unpaid, Retry and the settings are admin actions and are recorded.
- **A second retry pace only for `send_notice`.** Today's one minute pace would use up five tries during a short Twilio outage. Other job kinds do pure database work and keep their pace.

### Cross check (another model, 2026-12-27)

It found 18 gaps, and all were applied on the engineer's pick. The ones that carry the most weight:
- Notices are written after `app.record_activity`, because the keys need the activity id.
- The chase day counting now matches spec 0008's "after the day" rules. The first chase is the day after the due day, and the warning is on the last day before the block.
- No chase or warning goes out while a receipt waits for approval.
- `block_warning` has its own key, so a chase never hides it.
- Delivery reports are found by notice id.
- A sweep catches notices left stuck by a dead job.
- A cancel replaces every waiting notice of the game.
- `booking_received` carries the pay first deadline, and a free booking gets a version without a pay link.
- Retry and send lock the row.
- The auto reply keeps the owner's number away from strangers.
