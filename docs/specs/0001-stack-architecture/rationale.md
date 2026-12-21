# 0001. Stack and architecture: rationale

This file is the decision record (the why). The build spec is [index.md](index.md). A build does not need to load this file.

## Context

14 Jalur is a new, phone first web app for one football club in Petaling, Malaysia. Players open a link, see a pitch, book a spot and pay by bank transfer with a receipt picture. The owner runs games, money and a team from the same app. There is no code yet, so every later feature builds on what is chosen here.

The forces that shape the choice:

- **One builder, working with an AI coding agent, at home in TypeScript and React.** Every extra service is one more thing a single person must run and debug.
- **A running cost near zero.** Free plans where possible. Pay only for what cannot be free (sign in codes and chat messages).
- **Strict money and booking rules.** A spot can never hold two players. Nothing that touches money is ever erased. One running balance per person. Splits must add up to the exact total. These rules must hold no matter which screen or job makes a change.
- **Live seat updates** that anyone can watch, including visitors who are not signed in.
- **Phone number accounts** proven by a one time code, for Malaysian numbers and maybe foreign ones.
- **Private files.** Receipt pictures may be seen only by the owner, that player and allowed helpers.
- **Outgoing WhatsApp messages and timed work** (pay first timers, waitlist offers, reminders, cleanup of old receipts).
- **Public pages** that load fast on a phone, show a clean link preview in chat apps, and can be found by search engines.
- **English now, a second language later**, with text kept ready from day one.
- **Weak signal at the field** on one screen (game day mode).
- **Personal data** (names, phone numbers, photos, receipts) under Malaysian personal data law (PDPA). The full treatment belongs to feature 24, but the stack must make private by default easy.
- **Small scale.** One club and a few hundred players, with the data shaped so more organizers can join later.

Without this decision, each slice would pick its own tools, and the money rules would end up enforced in different places by different code.

> ⚠️ Premise note: three facts behind this stack could not be confirmed on the day of the decision, and each one can change the monthly cost. (1) The free Vercel plan is probably limited to non commercial use, so a club that collects game fees should plan for the paid plan (about 20 USD a month) at launch. (2) The price of a code or notice sent to a Malaysian number through Twilio was not found. (3) It is not confirmed that Supabase Cron is included in the free plan, or that its activity keeps a free project from pausing. None of these changes the shape of the stack, and each has a named fallback in the build spec. They are tracked as Follow-up items so that "near zero" is checked with real numbers before launch.

## Options considered

All four are full stacks, compared as a whole.

### Option 1: Next.js 16 on Vercel, with Supabase as the data platform

One Next.js app holds the screens and the server logic. Supabase supplies a Postgres database, phone sign in, realtime signals, private file storage and scheduled jobs. Rules live in Postgres functions and constraints. (basis: monolith first for a small team; a relational database as the default store)

**Pros**:
- A real relational database with constraints and transactions, which is the natural home for the money rules.
- Sign in, live updates, files and jobs come from one platform, so there are two accounts to run (Vercel and Supabase), not five.
- The most mature React framework with the widest AI agent support, server rendered public pages and built in link preview images.
- Free plan fits the scale: 500 MB database, 1 GB of files, 200 live connections at once.

**Cons**:
- A free Supabase project pauses after one week with no activity.
- Rules written in Postgres functions are harder to read and debug than TypeScript, and need their own tests.
- The free Vercel plan may not allow a club that takes money (not confirmed).
- Two vendors to depend on, and Supabase is hard to leave once auth, storage and realtime are in use.

### Option 2: TanStack Start on Cloudflare Workers, with Convex

A newer React framework on Cloudflare's free plan, with Convex as the backend (a hosted document store with live queries and scheduled functions built in).

**Pros**:
- Live updates and scheduled jobs need almost no code, and all logic is TypeScript.
- No pause on the free plan, and Cloudflare's free plan has no question about commercial use on its pricing page.
- Every write is a transaction, so the double booking rule is still safe.

**Cons**:
- A document store, not a relational one. Balances, reports and "social money apart from team money" become hand written code with no database constraints behind them.
- No built in phone sign in, so a separate auth tool is needed.
- TanStack Start became stable only in October 2026, so there are fewer examples and less agent familiarity.
- Cloudflare's free plan allows 10 ms of processing per request, which is tight for server rendered pages.

### Option 3: Next.js with Neon Postgres, Drizzle, and separate tools for the rest

Postgres on Neon with the Drizzle ORM (a typed query layer), plus a separate auth library (such as Better Auth with its phone number plugin), a separate realtime service and separate file storage.

**Pros**:
- The same relational strengths as Option 1, with rules written in TypeScript transactions that are easy to read and test.
- Each piece can be swapped on its own, so there is less dependence on one vendor.

**Cons**:
- Four or five services to wire, secure and keep working, for one builder.
- Realtime and private file storage each need their own vendor and their own access rules.
- More code before the first booking works. Neon's free plan numbers were not checked.

### Option 4: A browser only React app on Firebase

A single page app that talks straight to Firebase (Firestore, Firebase Auth with phone sign in, Cloud Storage).

**Pros**:
- Very mature phone sign in and live updates.
- Simple static hosting, and good behaviour on weak signal out of the box.

**Cons**:
- A document store, with the same reporting and constraint problems as Option 2.
- Server functions and phone codes both need the paid plan.
- No server rendering, so link previews and search for public pages are harder.
- Rules written as Firestore security rules are a poor fit for money logic.

## Rationale

The money and booking rules are the part of this product that cannot be wrong, and they are relational by nature: one person, many bookings, payments that cover several bookings, balances that must always add up. That rules out the two document stores (Options 2 and 4) as the primary store, however pleasant their live updates are. (basis: relational database for relational data; ACID transactions for money operations)

Between the two Postgres options, the deciding force is one builder at near zero cost. Option 1 gives sign in, live signals, private files and scheduled jobs from one platform, already wired to the same database and the same user identity. Option 3 gives nicer TypeScript rules, but at the price of several more services to run. Putting the rules in Postgres functions also answers a real risk: the same rule must hold when a player books, when an admin moves someone, and when a timer frees a spot, and a function in the database is the one place all three must pass through. The cost is that these functions need careful tests, which is why the test setup runs them against a local database. (basis: enforce invariants at the lowest shared layer; boring, proven technology)

Next.js was chosen over the other frameworks because it is the most proven choice the builder already knows, it has the best AI agent support, and it covers the public page and share image needs with built in parts. Vercel is the natural host for it. The Supabase pause risk is small for an app used every week and is tracked. The open cost questions are named in the premise note and each has a fallback: the paid Vercel plan or a move to Cloudflare, a send hook with a cheaper sender in place of Twilio Verify, and a scheduled ping or the paid Supabase plan.

The engineer chose every recommended option, so there is no conflict between preference and recommendation to record.

### Smaller calls made while writing

These were not asked one by one. Each is a pick, a reason and the runner up.

- **Region: Singapore for both Supabase and Vercel functions.** Closest to Malaysia and keeps the app server next to the database. Runner up: Supabase default region, which would add delay to every request.
- **Server reads use a server only admin client, writes use the player's own session.** With row rules locked, reads must come from trusted server code, while writes carry the player's identity into the database function so the function itself can check who is acting. Runner up: read rules for the server under the player's session, which the engineer declined as "read rules for the browser".
- **Live signal sent from the database, not from the app server.** The signal is then sent by the same transaction that saved the change, whoever made it (a player, an admin or a job). Runner up: the Server Action sends the signal after the write, which misses changes made by jobs.
- **One jobs table as the queue, with the database doing pure data work itself and calling one app route only when a message must leave.** Keeps timers exact and free, with no extra service. Runner up: a hosted job service, which the engineer declined. (basis: a database backed queue first)
- **Node version: the current long term support release at scaffold time, pinned in the repo.** Avoids writing a version number here that goes stale. Runner up: a fixed number in this spec.
- **Test sign in codes from the local Supabase settings.** Local work and tests never call Twilio or cost money. Runner up: a Twilio test account.
- **Cloud projects: one test copy first, the live project at launch.** The tracer thread deploys to the test copy, and real club data only ever lives in the live project. Runner up: one cloud project for both, which mixes test bookings with real money records.

## Cross check (21 December 2026)

A second model read the draft and found no simpler stack that fits, but it found 16 gaps a builder would have had to guess at and 5 soundness points. The engineer chose to apply every recommended fix. What changed in the build spec:

- **Access:** three schemas (`public` tables, hidden `app` rule functions, exposed `api` wrappers), default grants removed in the first migration. This follows the installed Supabase skill, which says privileged functions must not sit in an exposed schema. (basis: the `supabase` skill, security checklist)
- **Identity:** an explicit actor passed by wrappers, so timers and system work have a named identity.
- **Repeats:** a `request_id` on every write, and a lease on every job, so retries and overlapping ticks are harmless.
- **Jobs:** the database's app address and secrets live in Supabase Vault per environment, and the route runs any job that touches the outside.
- **Files:** server made paths and a pending upload row, plus a fingerprint of the original picture.
- **Live signals:** private channels and a short wait before each refresh.
- **Offline:** replay through a stable route, with a claimed device time used for attendance only.
- **Smaller sources named:** the default club, the language on the person record, the session helper, the error convention, the money helper, the no caching rule, the test method, and the trigger that protects money rows.

One reviewer doubt was settled by an installed skill: Twilio Verify does support an automatic fallback from WhatsApp to SMS. Whether Supabase's provider passes it through is still to be confirmed in feature 5. (basis: the `twilio-verify-send-otp` skill)

## Landscape check (21 December 2026)

One web pass, five searches and eight pages. Facts marked "not confirmed" came from memory or search snippets and were not read on an official page that day.

| Topic | Finding | Confirmed |
|---|---|---|
| Supabase free plan | 500 MB database, 1 GB files, 50,000 monthly users, 200 live connections, 2 million live messages a month, 2 active projects, pauses after 1 week idle. Paid plan from 25 USD a month | Yes |
| Supabase Cron on the free plan | Not stated on the pricing page | No |
| Supabase phone sign in | Providers: Twilio, Twilio Verify, MessageBird, Vonage, TextLocal, plus a send hook. WhatsApp codes only through Twilio and Twilio Verify. One code per 60 seconds by default, valid for 1 hour | Yes |
| Convex free plan | 0.5 GB database, 1 GB files, scheduled functions included, no pause mentioned. A document store | Yes |
| Firebase free plan | No server functions and no phone codes on the free plan | Yes |
| Neon free plan | Not checked | No |
| Next.js | Version 16 is the stable major | Snippets only |
| TanStack Start | Version 1.0 stable since 13 October 2026 | Snippets only |
| React Router | Version 8 is the current major | Snippets only |
| Vercel free plan | 1 million function calls, 100 GB transfer, functions up to 300 seconds, 100 scheduled jobs per project | Yes |
| Vercel free plan and commercial use | Wording not found on the pages read | No |
| Vercel scheduled job frequency on the free plan | Not found | No |
| Cloudflare Workers free plan | 100,000 requests a day, 10 ms of processing per request | Yes |
| WhatsApp pricing | Charged per delivered message by category (marketing, utility, authentication, service). Rates for Malaysia are in MYR, values not shown on the page | Model yes, rates no |
| SMS price to Malaysia | Not found | No |

## References

**Project sources** (verifiable, in this repo):
- `docs/scope/scope.md`: feature 1 (what the stack must suit), the settled product choices, and the "Done when" lines of features 3, 5, 7, 8, 9, 10 and 27 that set the rules above.

- `.claude/skills/supabase/`: the security checklist (privileged functions outside exposed schemas, verified sessions, publishable and secret keys).
- `.claude/skills/twilio-verify-send-otp/`: the WhatsApp with SMS fallback setting.

**Practices & standards**:
- Idempotency keys for operations that touch money or bookings.
- At least once delivery with a lease for queued jobs.
- Monolith first for a small team.
- A relational database as the default primary store, with ACID transactions for money operations.
- Enforce invariants at the lowest shared layer (database constraints and functions).
- A database backed queue first, a dedicated queue only when throughput demands it.
- Object storage for files, never the database, with short lived signed links for private files.
- Deny by default access (row level security on, no grants unless written).
- Boring, proven technology over new technology.
- Store money as whole minor units and time as UTC with a named time zone.

**Links** (read on 21 December 2026):
- Supabase pricing: https://supabase.com/pricing
- Supabase phone login guide: https://supabase.com/docs/guides/auth/phone-login
- Convex pricing: https://www.convex.dev/pricing
- Firebase pricing: https://firebase.google.com/pricing
- Vercel limits: https://vercel.com/docs/limits
- Vercel Hobby plan: https://vercel.com/docs/plans/hobby
- Cloudflare Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- WhatsApp Business Platform pricing: https://developers.facebook.com/docs/whatsapp/pricing
