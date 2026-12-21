# Verify: Stack & architecture · spec 0001 · updated 2026-12-21
_Steps derived from spec 0001 (the scope's "Done when" and the "Where each value comes from" table; this decision spec has no numbered acceptance criteria). `/check verify` runs these; `/test` locks the durable ones._

Before you start: Docker Desktop running, `pnpm install`, `pnpm db:start`, `.env.local` filled from `pnpm db:status`. If another app uses port 3000, stop it first (the database calls the app on port 3000).

## UI / manual
- [ ] `pnpm dev`, open `http://localhost:3000` → the home page shows "14 Jalur", with no sideways scroll at phone, tablet and laptop widths → Done when: scaffold boots
- [ ] Open `/no-such-page` → the not found page shows, status 404 → error screens
- [ ] View the page source → `<html lang="en">`. Set a cookie `locale=xx` (a language with no message file) and reload → still English → language source: `locale` cookie, fallback `en`
- [ ] Search `src/` for visible English text inside components → none, every string comes from `messages/en.json` → Done when: text ready for a second language
- [ ] Remove `JOBS_SECRET` from `.env.local` and run `pnpm dev` → the app stops at start with a message naming `JOBS_SECRET`. Put it back → env check
- [ ] Insert an app job (`pnpm exec supabase db query "insert into public.jobs (kind, runner) values ('probe','app')"`), wait up to 70 seconds with `pnpm dev` running → the row shows `tries` 1 and `last_error` `unknown_job_kind`. Delete the row after → the minute tick reaches the app (`app_base_url` and `jobs_secret` from Vault)
- [ ] With two visitor browser clients subscribed to a private `game:<id>` topic, send a broadcast from one → the other receives nothing. Then run `select realtime.send(jsonb_build_object('game_id','<id>'), 'changed', 'game:<id>', true)` → both receive it → only the database may send live signals
- [ ] Subscribe a visitor client to a private topic that does not start with `game:` → refused → live signal rule

## Commands
- [ ] `pnpm lint` → no findings
- [ ] `pnpm typecheck` → no errors
- [ ] `pnpm build` → passes, and the route list shows `/`, `/api/jobs/run` and the proxy → Done when: passes build
- [ ] `pnpm test` → 8 tests pass (money format, a visitor and a signed in test phone cannot read a table or run a system action, one job goes to one claimer only, a failed try becomes due again) → actor source, safe claiming
- [ ] `pnpm e2e` → 6 tests pass (2 screens at phone, tablet and laptop sizes)
- [ ] `pnpm db:advisors` → no security findings at warn level or above (three info notes, "RLS enabled, no policy", are intended: no browser role may read any table)
- [ ] `pnpm db:reset` then `pnpm db:types` → `git diff src/lib/database.types.ts` is empty → generated types match the schema
- [ ] `curl -X POST http://localhost:3000/api/jobs/run` → 401. With `-H "Authorization: Bearer wrong"` → 401. With the real `JOBS_SECRET` → 200 and a JSON count → the secret on the jobs call
- [ ] `pnpm exec supabase db query "select grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon','authenticated')"` → no rows → browser roles have no table access
- [ ] `pnpm exec supabase db query "select jobname, schedule, active from cron.job"` → `app-tick`, `* * * * *`, active → the minute tick
- [ ] `grep -rn "cacheComponents" next.config.ts` → only the comment, the setting is off → no shared caching of personal data

## Not checkable until a later feature
- The club's time zone and currency come from the club record: `src/lib/club.ts` returns the spec's fixed values until feature 3 creates the club table.
- The acting person and their role: feature 5 adds the person tables and the first `api.<action>` wrapper for a signed in person.
- `request_id` repeat safety: `app.find_request` and `app.save_request` exist, the first write wrapper (feature 5 or 6) exercises them.
- File paths made by the server: `public.pending_uploads` exists, feature 8 builds the upload actions.
- Vercel, the cloud Supabase projects and the GitHub Actions run: nothing is deployed or pushed yet.
