# Environments: settings made by hand

Migration files never hold secrets, and some Supabase settings cannot live in a migration. This is the checklist of what you set by hand in each environment. Tick a line when it is done for that environment.

| Environment | Database | App | `app_base_url` |
|---|---|---|---|
| Local | Supabase CLI in Docker Desktop | `pnpm dev` | `http://host.docker.internal:3000` |
| Test copy | First free Supabase cloud project (no real club data) | Vercel production deployment, until launch | The Vercel production address |
| Live | Second free Supabase cloud project, created at launch | Vercel production deployment, from launch | The public site address |

## Local

Nothing to click. `supabase/config.jsonc` holds every local setting:

- The exposed schemas (`public` and `api`).
- The two Vault secrets (`app_base_url`, `jobs_secret`).
- Phone sign in with fixed test numbers (`+60123456701` to `+60123456740`, code `123456`). They never call Twilio. `01` and `02` belong to the seed owner and player, so signing in with them takes over those records.
- The sign in limits of spec 0004: one code per number every 60 seconds, 60 codes an hour, Turnstile on every code request, email sign in off.
- Its own ports (API `54421`, database `54422`, Studio `54423`), so it can run beside another local Supabase project.

Steps:

1. Start Docker Desktop.
2. `pnpm install`
3. `pnpm db:start` (the first run downloads images and applies the migrations).
4. Create `supabase/.env` with `SUPABASE_AUTH_CAPTCHA_SECRET=1x0000000000000000000000000000000AA` (Cloudflare's always pass test secret; see `supabase/README.md`). Do this before step 3, or run `pnpm db:stop` and `pnpm db:start` after.
5. Copy `.env.example` to `.env.local`. Run `pnpm db:status` and paste the publishable key and the secret key. `DEFAULT_CLUB_ID` is already filled in: the migrations create that club row.
6. `pnpm dev`, then open `http://localhost:3000`.
7. The seed already has an owner on `+60123456701`. To make someone else the owner on an empty club, run `pnpm owner:set <E.164 phone> "<display name>"`.

The database calls the app at port 3000 (the local `app_base_url`). If another app already uses port 3000, `pnpm dev` moves to 3001 and the minute tick reaches the wrong app. Stop the other app first, or run the browser tests with `PORT=3001 pnpm e2e`.

Useful commands: `pnpm db:reset` (rebuild the local database from the migrations, then load the small local seed in `supabase/seed.sql`: three people, a field, a game with spots, bookings, charges and a payment), `pnpm db:types` (regenerate `src/lib/database.types.ts` after a migration), `pnpm db:advisors` (the security check, which must report nothing).

## Each cloud project (test copy, then live)

Never run `supabase db reset` against a cloud project. A reset of a linked project wipes it and would also load the local seed. The seed is for the local database only. Cloud projects get the migrations through `supabase db push` (step 3), which does not run the seed.

### 1. Create the project
- [ ] Region: Singapore (`ap-southeast-1`).
- [ ] Link the repo to it: `pnpm exec supabase link --project-ref <ref>`.

### 2. Data API: exposed schemas
Dashboard, Project Settings, Data API.
- [ ] Exposed schemas: `public` and `api` (plus `graphql_public` if Supabase lists it by default). Never `app`.
- [ ] Extra search path: `extensions` only.

`public` is exposed so the server's secret key can read tables. Browsers still cannot: the roles `anon` and `authenticated` have no table access and row level security is on for every table.

### 3. Apply the migrations
By hand, after they pass locally. No automatic step runs against cloud data.
- [ ] `pnpm exec supabase db push`
- [ ] `pnpm exec supabase db advisors --remote --type security` reports no security findings.

### 4. Vault secrets
Dashboard, Database, Vault (or `select vault.create_secret('<value>', '<name>');` in the SQL editor).
- [ ] `app_base_url`: the address the database calls. See the table above. No slash at the end.
- [ ] `jobs_secret`: a long random value. It must equal `JOBS_SECRET` in the Vercel project.
- [ ] Later (feature 25, when the test copy moves to a branch address): `vercel_bypass_secret`.

### 5. The minute tick
The first migration turns on `pg_cron` and `pg_net` and schedules `app-tick` every minute.
- [ ] Dashboard, Integrations, Cron shows the job `app-tick` with schedule `* * * * *`.
- [ ] After a minute, `select status, return_message from cron.job_run_details order by start_time desc limit 5;` shows `succeeded`.

### 6. Phone sign in (spec 0004)
Dashboard, Authentication, Sign In / Providers.
- [ ] Phone provider: Twilio Verify, with the Account SID, Auth Token and Verify Service SID. Phone confirmations on.
- [ ] Email provider off, anonymous sign in off: the only way in is a phone.
- [ ] Rate limits: SMS sent 60 an hour. Phone, minimum time between codes: 60 seconds.
- [ ] Sessions: no time box and no inactivity timeout (players stay signed in). JWT expiry 3600 seconds, refresh token rotation on.
- [ ] Attack Protection: captcha on, provider Turnstile, with this environment's Turnstile secret key.

Twilio console, the Verify service:
- [ ] Code length 6. Code life 5 minutes (10 if Verify cannot go lower).
- [ ] Fraud Guard on.
- [ ] Geo permissions: exactly the countries in `clubs.allowed_phone_countries` (Malaysia only until the owner adds more). Adding a country is two steps: the club setting and this list.
- [ ] WhatsApp channel on with the approved sender, and SMS on. Set `SIGN_IN_CHANNEL` to `whatsapp` only after a WhatsApp code has arrived in this environment.
- [ ] Check once on the test copy: a WhatsApp code arrives, "Send by SMS instead" sends an SMS, and a code older than 5 minutes is refused.

Cloudflare, Turnstile:
- [ ] One widget for this environment, with the site address as its allowed host. Its site key goes in Vercel, its secret key in Supabase (above).

The owner (once per project, after the migrations):
- [ ] `node --env-file=<this project's env file> scripts/set-owner.ts <owner phone> "<display name>"`. It prints what it will do and asks to confirm. Run it again with a new phone to move the owner's account after a lost phone.

### 7. Live signals
The first migration adds the Realtime rule (a policy on `realtime.messages`) that lets anyone listen on `game:<id>` topics and lets nobody but the database send.
- [ ] Dashboard, Realtime, Settings: "Allow public access" is off, so only private channels work.
- The notices migration (spec 0009) adds the rule that lets a signed in person receive only their own `person:<id>` topic, which drives the bell. Nothing to click.

### 7a. WhatsApp notices (spec 0009)
Start this early: Meta approval can take days. The waitlist templates (spec 0010) are in the same document: `waitlist_offer` and `waitlist_rush` are quick reply templates with two buttons.
- [ ] Twilio console: register the WhatsApp sender for the club number (see the `twilio-whatsapp-manage-senders` skill).
- [ ] Twilio Content Template Builder: create each template in `docs/setup/whatsapp-templates.md` with its exact body, and submit it to Meta in the `utility` category.
- [ ] Once approved, add one `notice_templates` row per template and language in this project: `insert into public.notice_templates (kind, locale, content_sid) values (<template name>, en, <HX id>) on conflict (kind, locale) do update set content_sid = excluded.content_sid, updated_at = now();`. A missing row makes that notice fail as "template missing", in every mode.
- Notices and automatic reply records older than 90 days are removed each day after 04:00 club time by the minute tick (a `purge_notices` job). Nothing to set, as long as the tick runs (section 5).

### 8. Vercel project settings
- [ ] `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`
- [ ] `NEXT_PUBLIC_SITE_URL`
- [ ] `JOBS_SECRET` (equal to the Vault `jobs_secret`)
- [ ] `DEFAULT_CLUB_ID`: `00000000-0000-4000-8000-000000000014` (the club row the migrations create). Required: the app does not start without it.
- [ ] `SIGN_IN_CHANNEL`: `sms` until WhatsApp codes are confirmed in this environment, then `whatsapp`.
- [ ] `NEXT_PUBLIC_TURNSTILE_SITE_KEY`: this environment's Turnstile site key.
- [ ] `UI_GALLERY`: leave it unset on the production deployment, so `/dev/ui` answers 404. Set it to `on` only on a preview you want the component gallery on. Locally `.env.local` has it `on`.
- [ ] Functions region: Singapore (`sin1`).
- [ ] `NOTIFY_MODE` (spec 0009): `log` sends nothing and marks notices sent (the default when unset), `allowlist` sends only to `NOTIFY_ALLOWLIST`, `live` sends to everyone. Use `allowlist` on the test copy, `live` only on production once the templates are approved.
- [ ] `NOTIFY_ALLOWLIST`: comma separated E.164 numbers that really get messages when `NOTIFY_MODE` is `allowlist` (your own phones).
- [ ] `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` (the registered WhatsApp sender, for example `whatsapp:+60...`). Needed unless `NOTIFY_MODE` is `log`; the app refuses to start without them. `TWILIO_AUTH_TOKEN` also signs the two webhooks: without it both answer 403.
- [ ] Twilio console, the WhatsApp sender: set "Webhook URL for incoming messages" to `NEXT_PUBLIC_SITE_URL` + `/api/twilio/inbound` (HTTP POST). It sends the one automatic reply a day (spec 0009, AC-22) and answers the waitlist buttons (spec 0010). Delivery reports need no setting: each message names its own `/api/twilio/status?notice=<id>` address. Both are checked against the exact `NEXT_PUBLIC_SITE_URL`, so it must be the public address Twilio calls, with no trailing path.
- [ ] `ANTHROPIC_API_KEY`: a key from this environment's own Anthropic workspace (Claude Console, API keys). Server only, it reads receipt pictures (spec 0008, child 4). Without it the app still runs and every reading ends as unreadable.
- [ ] Claude Console, Limits: set a monthly spend limit on the workspace that key belongs to. Reading one receipt with Claude Haiku 5.5 costs well under one sen, so a small limit is plenty.

## Notes

- Ordinary preview links (one per branch) use the test copy database for screens. Jobs never call a preview link.
- At launch the Vercel production settings switch to the live project, and the test copy moves to a fixed branch address (feature 25).
