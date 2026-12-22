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
- Phone sign in with fixed test numbers (`+60123456701` and `+60123456702`, code `123456`). They never call Twilio.
- Its own ports (API `54421`, database `54422`, Studio `54423`), so it can run beside another local Supabase project.

Steps:

1. Start Docker Desktop.
2. `pnpm install`
3. `pnpm db:start` (the first run downloads images and applies the migrations).
4. Copy `.env.example` to `.env.local`. Run `pnpm db:status` and paste the publishable key and the secret key. `DEFAULT_CLUB_ID` is already filled in: the migrations create that club row.
5. `pnpm dev`, then open `http://localhost:3000`.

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

### 6. Phone sign in (feature 5 completes this)
Dashboard, Authentication, Sign In / Providers, Phone.
- [ ] Provider: Twilio Verify, with the Account SID, Auth Token and Verify Service SID.
- [ ] In the Twilio Verify service: WhatsApp channel on, SMS fallback on.
- [ ] Abuse limits (required before the test copy is shared): Verify limited to Malaysia plus the countries the owner allows, Twilio fraud guard on, Supabase rate limits on, code life 10 minutes or less.

### 7. Live signals
The first migration adds the Realtime rule (a policy on `realtime.messages`) that lets anyone listen on `game:<id>` topics and lets nobody but the database send.
- [ ] Dashboard, Realtime, Settings: "Allow public access" is off, so only private channels work.

### 8. Vercel project settings
- [ ] `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`
- [ ] `NEXT_PUBLIC_SITE_URL`
- [ ] `JOBS_SECRET` (equal to the Vault `jobs_secret`)
- [ ] `DEFAULT_CLUB_ID`: `00000000-0000-4000-8000-000000000014` (the club row the migrations create). Required: the app does not start without it.
- [ ] `UI_GALLERY`: leave it unset on the production deployment, so `/dev/ui` answers 404. Set it to `on` only on a preview you want the component gallery on. Locally `.env.local` has it `on`.
- [ ] Functions region: Singapore (`sin1`).
- [ ] Later: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` (feature 9).

## Notes

- Ordinary preview links (one per branch) use the test copy database for screens. Jobs never call a preview link.
- At launch the Vercel production settings switch to the live project, and the test copy moves to a fixed branch address (feature 25).
