# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## Local sign in settings

Local Auth asks for a Turnstile token on every code request (spec 0004). Before the first `pnpm db:start`, create `supabase/.env` with Cloudflare's always pass test secret:

```bash
SUPABASE_AUTH_CAPTCHA_SECRET=1x0000000000000000000000000000000AA
```

The file is ignored by git. CI sets the same value in `.github/workflows/checks.yml`. The fixed test numbers `+60123456701` to `+60123456740` take the code `123456` and never call Twilio. Supabase allows one code per number every 60 seconds, so give each test its own number.
