# 14 Jalur

A phone first web app for the 14 Jalur club: players book and pay for weekly games on a visual pitch, and the owner runs the team in the same place. What gets built and in what order: [docs/scope/scope.md](docs/scope/scope.md).

## Stack

- **Language / Runtime**: TypeScript in strict mode, Node 26 (pinned in `.nvmrc` and `package.json`)
- **Framework**: Next.js 16 (App Router, React Server Components), React 19, one full stack app hosted on Vercel
- **Data platform**: Supabase (Postgres, Auth by phone code, Realtime, Storage, Cron). Business rules live in Postgres functions and constraints. Plain SQL migrations in `supabase/migrations/`, no ORM
- **Key dependencies**: `@supabase/ssr`, `next-intl`, Zod, Tailwind CSS 4 with shadcn/ui, Twilio (Verify codes and WhatsApp notices)
- **Tests**: Vitest (unit and database function tests), Playwright (phone, tablet and laptop sizes)
- **Package manager**: pnpm 10

Source of truth: [docs/specs/0001-stack-architecture/index.md](docs/specs/0001-stack-architecture/index.md). Its `## Architecture rules` bind every build. Read it before any feature work.

## Build approach

Tracer Bullet (one thin real thread through every layer first, then thicken it one strand at a time).

## Commands

```bash
pnpm install        # Install
pnpm db:start       # Local Supabase in Docker, applies the migrations (db:stop, db:reset, db:status)
pnpm dev            # Dev server at http://localhost:3000 (keep port 3000, the database calls it)
pnpm build          # Build
pnpm lint           # ESLint
pnpm typecheck      # Types
pnpm format         # Prettier write (format:check is the CI check)
pnpm test           # Vitest: unit and database tests (needs the local database)
pnpm e2e            # Playwright at three screen sizes
pnpm db:types       # Regenerate src/lib/database.types.ts, run after every migration
pnpm db:advisors    # Database security check, must report nothing
pnpm owner:set <E.164 phone> "<name>"  # Make that person the club owner (the only way to set the owner role)
```

Local sign in needs `supabase/.env` with the Turnstile test secret before the first `pnpm db:start`, see [supabase/README.md](supabase/README.md). Test numbers `+60123456701` to `+60123456740` take the code `123456`.

Database tests leave clubs and sign ins behind. When browser tests time out or lists miss the seed people, run `pnpm db:reset` (it erases all local data) before suspecting the code. Run `pnpm test` and `pnpm e2e` one after the other, never together: they share one database.

## Specs

Stored in `docs/specs/`. Format: `docs/specs/NNNN-title/index.md` (with `rationale.md` and `verify.md` beside it). Settings made by hand per environment: [docs/setup/environments.md](docs/setup/environments.md).

## Rules

Architecture style: Functional.

- Functions are pure by default. Side effects (database, network, cookies) stay at the edges: Server Actions, query functions, route handlers and `src/lib/`.
- Data is immutable. Use `const` and `readonly`, never mutate in place. Module level variables are constants only.
- Plain functions and composition, no classes where a function works.
- Expected failures are returned as typed results (saved, or a named error from `src/lib/errors.ts`), not thrown. Exceptions are for the unexpected.
- Prefer explicit `undefined` with union types over `null` in app code. No `any`, and types are exhaustive.
- Folder by feature: `src/features/<feature>/` holds `actions.ts`, `queries.ts`, `schemas.ts` and `components/`. Shared helpers go in `src/lib/`.
- Writes go Server Action, then Zod check, then one `api` wrapper function. Reads go through query functions that take a caller from `getCaller()` as the first argument. The browser never reads a table.
- Permissions are checked only inside Postgres: each `app` rule function calls `app.require_owner` or `app.require_power(actor, club, power, subject)` (a `payments` or `cash` check must name whose money it is). Roles never come from the session token. Every `api` wrapper granted to `authenticated` first checks `app.session_alive()`. A new column that points at `people` must join the repoint list in `app.merge_people` and `app.undo_merge` (spec 0004).
- Every write records itself (spec 0007): each `api` function that takes a `request_id` calls `app.record_activity` exactly once, after its own writes, returns `activity_id`, and joins `RECORDED_WRAPPERS` in `tests/db/activity-record.test.ts` (that test fails on a wrapper missing from the list). A new action needs its shape check in `app.record_activity` and its Zod schema and sentence in `src/features/activity/`. `activity` and `activity_people` are add only (`activity_is_final`) and are never repointed by a merge, so test data with activity rows is cancelled, never deleted.
- Notices (spec 0009): `app.notify` is the only way to make one, called inside the event's transaction after `app.record_activity`. Only the `send_notice` job sends, through `src/lib/notify/`; features never call Twilio. A new kind joins `notices_kind_check` and `NOTICE_KINDS`, and needs its template in `docs/setup/whatsapp-templates.md` and `src/lib/notify/templates.ts` plus its words in `messages/en.json`. `NOTIFY_MODE` defaults to `log`, which sends nothing.
- Receipt reading (spec 0008): only `src/lib/receipts/` calls Claude, from a job. Without `ANTHROPIC_API_KEY` readings fail as unreadable and the owner checks by eye. Tests never call the API.
- No visible text inside a component: every string comes from `messages/en.json` through next-intl. Money is whole sen, shown only by `formatMoney()`.
- Named exports only. Default exports only where Next.js or a tool requires one (page, layout, route and config files).
- Every exported function in `src/lib/` and in a feature's `actions.ts` and `queries.ts` carries a short doc comment.
- Design system: build all UI to `design.md` (art direction and the maximalist product bar); token values live in CSS (`src/app/tokens.css`, kept equal to `design-handoff/tokens.css` by a unit test). `design-handoff/` is the approved design record: read it, never import from it.
- Shared UI lives in `src/components/`: `ui/` holds the restyled shadcn components, `shell/` the player and owner shells and support screens, `pitch/` the player card and pitch (position logic in `src/lib/pitch/`). No raw hex colour or millisecond value outside `tokens.css`. The `/dev/ui` gallery serves only when `UI_GALLERY` is `on`.
- Animation uses Motion (`motion`, spec 0006) for drag, springs and layout moves. Its timings and easings are read from the CSS tokens through `src/lib/motion-tokens.ts`, never numbers in a component, so reduced motion (all durations 0) carries through.
- Live signals (Supabase Realtime broadcast, no data in the signal) read the page again through `useLiveRefresh()` from `src/lib/use-live-refresh.ts`, never a bare `router.refresh()`: it runs one refresh at a time, because React paints nothing while a newer refresh is pending, so a stream of them freezes the screen and queues saves behind it. `e2e/live-refresh.spec.ts` guards it.
- Accessibility baseline is WCAG AA: every screen works by touch, mouse, keyboard and screen reader at phone, tablet and laptop sizes.
- Commit messages follow Conventional Commits (`feat:`, `fix:`, `chore:` and so on).
- Testing gate: each feature ships with Vitest unit tests, database function tests that go through the `api` wrappers, and Playwright tests at all three sizes. Tests are written after the build with `/test`.

## Tooling

Installed by `/develop tooling`:

- Lint and format: ESLint with `eslint-config-next`, and Prettier with the Tailwind class sorting plugin (`prettier.config.mjs`).
- Before each commit (Husky hook, `.husky/pre-commit`): lint-staged lints and formats the staged files, then typecheck.
- CI: `.github/workflows/checks.yml` runs lint, format check, database checks, types, tests, build and browser tests.

## Git

- integration: on
- branch prefix: feat/
- commit: per-milestone

## Agent skills

- [supabase](.claude/skills/supabase/): `supabase/agent-skills`, any Supabase work (Auth, Realtime, Storage, Cron, clients, CLI)
- [supabase-postgres-best-practices](.claude/skills/supabase-postgres-best-practices/): `supabase/agent-skills`, load before writing any migration, function, index or RLS rule
- [shadcn](.claude/skills/shadcn/): `shadcn-ui/ui`, adding, styling and composing shadcn/ui components
- [vercel-react-best-practices](.claude/skills/vercel-react-best-practices/): `vercel-labs/agent-skills`, React and Next.js performance rules
- [vercel-composition-patterns](.claude/skills/vercel-composition-patterns/): `vercel-labs/agent-skills`, component API and composition patterns
- [twilio-verify-send-otp](.claude/skills/twilio-verify-send-otp/): `twilio/ai`, one time codes with Twilio Verify
- [twilio-whatsapp-send-message](.claude/skills/twilio-whatsapp-send-message/): `twilio/ai`, WhatsApp notices, templates and the 24 hour window
- [twilio-whatsapp-manage-senders](.claude/skills/twilio-whatsapp-manage-senders/): `twilio/ai`, registering and managing WhatsApp senders
- [vitest](.claude/skills/vitest/): `antfu/skills`, writing and configuring Vitest tests
- [pnpm](.claude/skills/pnpm/): `antfu/skills`, pnpm commands and config
- [playwright-cli](.claude/skills/playwright-cli/): `microsoft/playwright-cli`, driving a browser and writing Playwright tests

Declined: further skill and MCP discovery (asked 2026-12-21, the stack is covered)
MCP servers: Supabase (recommended), Playwright (recommended), shadcn/ui (recommended). Connect commands are in spec 0001 under Follow-up.

## Context files

<!-- Nested AGENTS.md files are listed here as they are created -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
