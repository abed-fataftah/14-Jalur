# 14 Jalur

A phone first web app for the 14 Jalur club. Players book and pay for weekly games on a visual pitch, and the owner runs the team in the same place.

- What gets built, and in what order: [docs/scope/scope.md](docs/scope/scope.md)
- The stack and the architecture rules: [docs/specs/0001-stack-architecture/index.md](docs/specs/0001-stack-architecture/index.md)
- Setting up each environment: [docs/setup/environments.md](docs/setup/environments.md)

## Run it locally

You need Node 26 (pnpm fetches it for you), pnpm 10 and Docker Desktop.

```
pnpm install
pnpm db:start          # local Supabase, applies the migrations
cp .env.example .env.local   # then paste the two keys from: pnpm db:status
pnpm dev               # http://localhost:3000
```

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the app locally. |
| `pnpm build` | Builds the app for production. |
| `pnpm lint` | Checks the code with ESLint. |
| `pnpm typecheck` | Checks the types. |
| `pnpm test` | Unit tests and database function tests (needs the local database). |
| `pnpm e2e` | Browser tests at phone, tablet and laptop sizes. |
| `pnpm db:start` / `pnpm db:stop` | Starts or stops the local database. |
| `pnpm db:reset` | Rebuilds the local database from the migrations. |
| `pnpm db:types` | Regenerates `src/lib/database.types.ts`. Run it after every migration. |
| `pnpm db:advisors` | The database security check. It must report nothing. |
