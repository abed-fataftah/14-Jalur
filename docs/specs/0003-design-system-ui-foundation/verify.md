# Verify: Design system and UI foundation · spec 0003 · updated 2026-12-23

_Steps derived from spec 0003 acceptance criteria and its Value sourcing table. `/check verify` runs these; `/test` locks the durable ones._

Local setup for these steps: `pnpm db:start`, `.env.local` with `UI_GALLERY=on`, then `pnpm dev --port 3100` (port 3000 is often taken on this machine) and `PORT=3100 pnpm e2e`.

## UI / manual

- [ ] Open `/` at 390, 820 and 1366 wide → dark page (`--j-night`), `html` has class `dark`, title in Big Shoulders (Display cut), body in Figtree → AC-2, AC-3
- [ ] DevTools Network on `/` → no request to `fonts.googleapis.com` or `fonts.gstatic.com` → AC-3
- [ ] `/` at 390 → top bar 52 high, bottom tabs 60 high with Games (current, yellow) and Me; at 820 → top bar 64 with both links, no bottom bar; a visitor sees Sign in in the top bar → AC-5
- [ ] Click Me, then Sign in → each lands on a holding page (one `h1`, one line, See all games button), not the not found screen → AC-9
- [ ] `/admin` and `/admin/games/new` at 1366 → Owner tag, View as player link to `/`, sidebar 220 wide with Games and New game, Owners only screen, Sign in link to `/sign-in` → AC-6, AC-7
- [ ] `/admin` at 390 and 320 → owner links in a second top bar row, View as player at its end, no bottom tabs, nothing scrolls sideways → AC-6, AC-15
- [ ] `/no-such-page` → status 404, "No game here", focus on the title, See all games → AC-7
- [ ] `/dev/ui/throw` → "That did not work"; press Try again → spinner in the button while it fetches again, the same screen comes back → AC-7
- [ ] Any page, DevTools Network set to Offline → banner "You are offline. We will try again when you are back." at the top; back online → it goes → AC-8
- [ ] `/dev/ui` → every base component, both card skins in three sizes and five states, the three pitches → AC-4, AC-10, AC-12, AC-14
- [ ] `/dev/ui` at 1366 → the 7 a side pitch is tilted, far cards smaller, near cards larger, the nearer card drawn on top; at 390 → the same pitch flat with compact cards → AC-12, AC-13
- [ ] `/dev/ui`, tilted pitch → tap "+ DEF" → yellow target; tap again → cleared. The Closed spot cannot be focused or pressed → AC-12
- [ ] Production deployment without `UI_GALLERY` → `/dev/ui` answers 404 → AC-14
- [ ] With the OS set to reduce motion → dialogs, the sheet and the menu open with no movement; nothing is left half shown → AC-16
- [ ] Keyboard only on `/`, `/admin`, `/dev/ui` → first Tab is the skip link; every control shows the yellow ring and is never under the top bar or tabs → AC-15

## Commands

- [ ] `pnpm vitest run tests/unit/tokens.test.ts` → every package token present with the same value, only the two font tokens differ → AC-1
- [ ] `pnpm vitest run tests/unit/pitch.test.ts` → presets and check values in both modes, fallbacks never throw, `projectSpot` 1 at centre, about 0.92 and 1.10 at the ends → AC-11, AC-13
- [ ] `pnpm vitest run tests/unit/gallery.test.ts` → the gallery is on only for exactly `on` → AC-14
- [ ] `pnpm vitest run tests/unit/raw-values.test.ts` → no raw hex and no raw millisecond value in `src/components` or `src/app` (outside `tokens.css`) → AC-4
- [ ] `pnpm vitest run tests/unit/dependencies.test.ts` → no motion, drag or theme switcher library → AC-18
- [ ] `pnpm lint` → the literal text rule (plus `aria-label`, `alt`, `title`, `placeholder`) reports nothing → AC-17
- [ ] `PORT=3100 pnpm e2e` → shell, gallery, support, pitch and sweep specs pass at phone, tablet and laptop, including the axe scans of `/`, `/me`, `/sign-in`, `/admin`, an unknown address and `/dev/ui` → AC-4 to AC-16
- [ ] `pnpm build`, then `pnpm start --port 3200` and `PORT=3200 E2E_PROD=1 pnpm exec playwright test e2e/bundle.spec.ts --project=laptop` → scripts on the first load of `/` under 220 KB (211.2 KB on 2026-12-23) → AC-18

## Value sourcing

- [ ] Tokens: change a colour in `src/app/tokens.css` only → the token test fails; change it in both files → it passes (source: `design-handoff/tokens.css`)
- [ ] Fonts: `--j-font-display` computes with the `next/font` face first (source: `next/font/google` in `src/app/fonts.ts`)
- [ ] Shell viewer: as a visitor the top bar shows Sign in; with a signed in session it shows the round account button, whose menu holds Me (source: `toViewer(await getCaller())`)
- [ ] Current link: `/me` marks Me, `/admin/games/new` marks New game only, `/admin` marks Games only (source: `usePathname()` exact match)
- [ ] Shell words, support copy, holding copy: edit a value in `messages/en.json` → the screen changes (source: `shell.*`, `support.*`, `holding.*`)
- [ ] Logo: `public/logo-mark.png`, 40 by 36 from 768, 34 by 31 under it, alt "14 Jalur" (source: `app.name`)
- [ ] Retry: Try again triggers a fresh request for the page (source: `retry()` from Next.js)
- [ ] No access link: visitor sees "Sign in", a signed in person sees "Sign in with another number", both to `/sign-in` (source: `viewer.kind`)
- [ ] Card: name, role, photo, state come from props; with no games count the full card shows "[N] games" (source: props, `card.gamesUnknown`)
- [ ] Role words: `role.*` and `role.short.*` drive the card and spot text
- [ ] Pitch places: change the gallery formation or `playersPerSide` → spots move to the new lines; a bad formation falls back to the first preset (source: `resolveLines`, `spotPositions`)
- [ ] Target: `selectedSlotNo` drives the yellow target spot
- [ ] Gallery flag: unset `UI_GALLERY` and restart → `/dev/ui` is 404 without a rebuild (source: `UI_GALLERY` through `src/lib/env.ts`, read per request)
- [ ] Events: the support screens write one `not_found_seen`, `error_seen` or `no_access_seen` line to the console (source: `trackEvent`, fixed by the screen kind)

## Build notes (decided during the build)

- **Accessible names lead with the shown text (engineer's choice, 2026-12-23).** The names in AC-10 and AC-12 failed WCAG 2.5.3 (label in name), which AC-15's axe scan checks. Names now start with exactly what is shown, then the full word: cards "Hafiz GK, Keeper", "Amir MID Saving, Midfielder", "Your card, Irfan MID, Midfielder", full card "Danial Forward [N] games"; spots "+ DEF, open Defender spot. Book it", "+ ANY, open spot. Book it"; a lone "+" keeps "Open spot. Book it". `/architect` should fold this into the spec's AC-10 and AC-12.
- Owner top bar under 768 has a second row for the owner links (the spec puts them in the top bar under 1024; one row does not fit at 320). For a visitor, View as player sits in the top bar from 768 (no account menu to hold it).
- The code input keeps 50 by 56 boxes while there is room and shares the width evenly below 340 px, so 320 wide never scrolls sideways.
- A medium card shows its state word ("Saving", "Not saved") as a small label just under the card; it does not fit inside the crest.
- The account menu loads in its own chunk (`next/dynamic`) only for signed in players; without that, the first load of `/` was 254.8 KB.
- shadcn's current registry imports `cn` from the `cn` package (by the shadcn maintainer), so `src/lib/utils.ts`, `clsx` and `tailwind-merge` are not used.
- `src/app/tokens.css` is excluded from Prettier so it stays written exactly like the package file.

## Check per project (spec build plan task 6)

- Label contrast on turf under the floodlight: the axe colour contrast check passes on the gallery at three sizes; the floodlight corners are gradients, which axe may skip. **Still to check by eye** on the top corner spots.
- Card names at 13 and 14 px in the Display cut: rendered and readable in the gallery screenshots. **Still to check on a real phone.**
- The CSS gold on a real phone: **not checked** (no phone in this build).

## Acceptance criteria coverage

- AC-1 tokens test · AC-2 and AC-3 shell spec, first UI steps · AC-4 gallery spec sizes, raw values test · AC-5 shell spec · AC-6 and AC-7 support spec · AC-8 support spec offline test · AC-9 support spec holding pages · AC-10 pitch spec card tests · AC-11 pitch unit tests · AC-12 pitch spec · AC-13 pitch unit and spec · AC-14 gallery spec and unit test · AC-15 axe scans in every spec, sweep spec · AC-16 sweep spec reduced motion · AC-17 `pnpm lint` · AC-18 dependencies test and bundle spec
