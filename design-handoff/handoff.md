# 14 Jalur design handoff: start here

Written for Claude Code, working in the 14 Jalur repo. Every value needed to build the interface is in this folder. If a value seems missing, check `decisions.md` and the page file before choosing one; if it is still missing, ask, and add it to the open items.

## 1. Project summary

- **What:** a web app for one football club in Petaling, Malaysia. Players open a link, see a game as a pitch, and book a spot by picking it. The owner makes games and shares the link.
- **For whom:** players on phones and laptops (equal priority, from the brief) and the club owner.
- **Main tasks:** see upcoming games; book, move or cancel a spot; sign in with a phone number; owner creates a game, picks a formation, adds walk-ups, moves or removes players.
- **This package covers:** foundation and slice 1 (scope features 4, 5, 6, 7), plus the look of the team lineup screen for a later slice.
- **Tier:** Client. **Motion level:** Polished, focused on the pitch and cards; every other screen stays calm.

## 2. Stack and files

From spec 0001 (use these exact names): Next.js 16 App Router with React Server Components, TypeScript strict, Tailwind CSS, shadcn/ui, next-intl (all strings in `messages/en.json`, no language in URLs, `locale` cookie), Supabase (Postgres, Auth phone OTP through Twilio Verify, Realtime Broadcast channel `game:<id>`, Storage), Vercel, pnpm, Vitest, Playwright. Money goes through `formatMoney(sen, currency)`. Every write carries a `request_id`. Success is shown only after the server action returns.

| File | Where it goes |
|---|---|
| `design.md` | repo root |
| `tokens.css` | pasted into `app/globals.css` (after the Tailwind import) |
| `tokens.json` | `design/tokens.json` (reference copy, Design Tokens format) |
| `pages/*.md` | read one when building that page |
| `motion.md` | read before building the pitch and cards |
| `assets.md` | asset list with status |
| `ux.md`, `art-direction.md`, `research.md`, `decisions.md` | background and the approved record |
| `boards/` | the approved boards as HTML. `.dc.html` files are canvas artboards: read their markup for layout and values; they do not open stand-alone. `boards/motion-study/card-lands-study.html` and `boards/prototype/main-flow-390.html` open in a browser |
| `qa.md` | run after building |
| `assets/` | `logo-mark.png` (stand-in, copy to `public/`) and three kit photos for reference only |
| `project-docs/` | copies of the scope, specs 0001 and 0002 and environments; if they differ from the repo, the repo wins |
| `START-HERE.md` | how to use this folder and the prompt to start with |

Check per project: the installed Tailwind major version (the `@theme` block in `tokens.css` is v4 syntax) and the shadcn/ui variable names it generated.

## 3. Decisions (short form; the full record is `decisions.md`)

```
Tier: Client        Level: Polished (pitch and cards), calm elsewhere
From brief: white kit is the main kit; desktop and phone equal; gold photo cards for social games; kit cards for the team side; dark only; formations the owner can choose and change; vertical pitch
Brand brief: approved 2026-12-21
Tools for images: none needed; no AI images in this slice
Sitemap: approved (ux.md)
UI library: shadcn/ui on Tailwind CSS (from spec 0001)
Direction: A2 "Floodlit, gold cards", round 2
Foundation: approved      Theme: dark-only
Fonts: Big Shoulders Display (display, numbers, buttons, card names; no italic) + Figtree (body)
Motion: CSS for state changes; Motion (`motion/react`) for the card spring and layout moves; signature interaction "a card lands on the pitch"; spring stiffness 300, damping 22, mass 1 (damping adjusted from 30)
Pages: all approved on stand-ins (photos, gold surface, batik art)
Change requests: none
```

## 4. Sitemap and navigation

| Route | Page | Who | Page file |
|---|---|---|---|
| `/` | Games list | everyone | `pages/games.md` |
| `/g/[gameId]` | Game page (pitch) | everyone; booking needs sign in | `pages/game.md` |
| `/sign-in` | Sign in, three steps | visitors | `pages/sign-in.md` |
| `/me` | Me | signed in | `pages/me.md` |
| `/admin` | Owner home | owner, admins | `pages/admin-home.md` |
| `/admin/games/new`, `/admin/games/[gameId]/edit` | New game, Edit game | owner, admins | `pages/game-form.md` |
| `/admin/games/[gameId]` | Owner game view | owner, admins | `pages/owner-game.md` |
| not found, error, no access | Support screens | everyone | `pages/support.md` |
| later slice | Team lineup | to be set | `pages/team-lineup.md` |

Navigation: under 768 a bottom tab bar `60` high with two tabs, Games and Me. From 768 a top bar `64` high with the same two links. Owner pages from 1024 add a sidebar `220` wide (Games, New game); under 1024 those two links sit in the top bar. Owners reach `/admin` from the account menu; "View as player" returns to `/`.

## 5. Flows

**A. Book a spot (main flow).** `/` > tap a game > `/g/[gameId]` > tap an open spot (or drag your card, or press "Book a spot") > confirm > server saves > the card lands, "You're in." Failure: spot taken meanwhile > "That spot just went. Pick another." and the pitch refreshes; save failed > card returns, "That did not save. Try again." with Retry.
**B. Sign in and come back.** Visitor presses Book > `/sign-in?next=/g/[id]&spot=[n]` > phone > six digit code > first time only: make your card > back on the game with the spot booked. Failure: wrong or expired code, too many tries, name taken (messages in `pages/sign-in.md`); spot taken meanwhile > game page with the "just went" message.
**C. Owner makes a game.** `/admin` > New game > fill the form with the live pitch preview > Create game > `/admin/games/[id]` > Copy link > share. Failure: field errors under each field; save failed > message, nothing changed.

Step detail and the task-to-path table are in `ux.md`. A clickable model of flows A and B is `boards/prototype/main-flow-390.html` (sample data; the code check and saving are simulated; it has not been run with test users).

## 6. Page index

- `pages/games.md`: list of upcoming games as pitch cards grouped by week.
- `pages/game.md`: the pitch, the cards, booking, all game states.
- `pages/sign-in.md`: phone, code, make your card.
- `pages/me.md`: my card, photo upload and crop, my games, my details.
- `pages/admin-home.md`: owner's list of games with fill bars.
- `pages/game-form.md`: new and edit game with the formation picker.
- `pages/owner-game.md`: add walk-up, move, remove, change formation, share, cancel.
- `pages/support.md`: not found, error, owners only, offline banner.
- `pages/team-lineup.md`: one-team lineup with kit cards (later slice).

## 7. Shared components and patterns

| Component | Variants | Defined in |
|---|---|---|
| `Pitch` | mode `two-sides` or `one-team`; tilted (player game page from 1024) or flat (phone, all owner screens, previews) | `pages/game.md`, `decisions.md` (formation positions) |
| `PlayerCard` | skin `gold` or `kit`; size compact `52 x 70`, medium `62 x 84`, full `170 x 244`; states default, yours (white rim), lifted, pending (70% opacity), open spot (dashed outline with "+ GK / DEF / MID / FWD") | `design.md` section 7 |
| `MiniPitch` | flat or tilted; markers only, no names | `pages/games.md` |
| `DateBlock` | `52` wide | `pages/games.md` |
| App shell | player, owner | section 4 above |
| Sheets and dialogs | shadcn `Dialog` from 768, `Drawer` under 768; `AlertDialog` for destructive confirms | page files |
| Status chip | icon and word, never colour alone | `design.md` section 7 |
| Messages | toast (shadcn `Sonner`) for confirmations; inline text for errors | `design.md` section 8 |

## 8. Motion summary

Level Polished on the pitch only. Technique: HTML and CSS pitch, `transform` and `opacity` only. Libraries: CSS, plus one motion library, Motion (package `motion`, import from `motion/react`), loaded only on screens with a pitch. Drag library is chosen in feature 7 (dnd kit is the candidate). Signature interaction: a card lands on the pitch (`motion.md`, study in `boards/motion-study/`). Reduced motion: every animation has a stated alternative; set `MotionConfig reducedMotion="user"`; the safety net block is in `tokens.css`. No page transitions. No entrance animation on lists or forms.

## 9. Assets

See `assets.md`. Final today: nothing. CSS only (no file needed): turf, gold surface, floodlight. Stand-in until supplied: batik pattern, vector logo, kit card art. Player photos come from the players.

## 10. Performance budget

The first row is the published Core Web Vitals "good" threshold at the 75th percentile. The other rows are starting values for this project.

| Item | Budget |
|---|---|
| LCP / INP / CLS | 2.5 s / 200 ms / 0.1 |
| Initial JavaScript, compressed | 220 KB (the motion library is not in the initial bundle of pages without a pitch) |
| LCP element | text on every page in this slice (page title or game name); no hero image |
| Player photo, full | 150 KB, 800 x 1000 |
| Player photo, thumb | 15 KB, 160 x 200 |
| Initial page weight | 1.5 MB |
| Video | none |

Rules: player photos have fixed width and height (no layout shift) and are lazy-loaded except the caller's own card; the pitch is HTML and CSS (no canvas, no WebGL); fonts load with `display: swap` through `next/font` (Big Shoulders Display weights 800 and 900, Figtree 400, 500, 600).

## 11. Build order

1. Tokens and fonts (`tokens.css`, `next/font`), shadcn/ui theme check.
2. App shell (player, then owner) and the support screens.
3. `PlayerCard` (both skins, three sizes, all states) and `Pitch` (formation positions, two modes, flat and tilted). Unit test the position function against the table in `decisions.md`.
4. Games list (`MiniPitch`, `DateBlock`).
5. Game page, read only, with every state; then booking by tap and by the button; then Realtime refresh.
6. Sign in (three steps) and the return to the game.
7. Me page and photo upload with crop.
8. Owner home, game form with live preview, owner game view.
9. Motion: card landing, layout moves, drag (feature 7), reduced motion.
10. `qa.md`.

## 12. Check per project (test in the build; none of these is confirmed)

- Drag accuracy on the tilted pitch (pointer position against the projected spot).
- White spot labels on turf under the floodlight overlay keep 4.5:1.
- Card names at 13 px and 14 px in Big Shoulders Display on a real phone.
- CSS gold looks rich on real phones; add a texture only if it looks flat.
- Motion and the drag library work together (no double transforms).
- Share sheet support on the target phones; fall back to copy.
- Licences of Motion, dnd kit, the two fonts and the icon set.
- Tailwind major version and `@theme` syntax.
- Text never sits on a player photo.

## 13. Open items and unverified points

To supply (owner or user): batik source art from the kit maker; vector logo; clean white-kit mockup; exact kit colour codes (current values are sampled from JPEGs); field name (`[FIELD NAME]`); prices (`[OWNER SETS]`); what "[N] games" counts; Terms and Privacy text; countries for the phone field; who sees names and photos when not signed in (scope feature 23); whether moved or removed players get a message; photo rules and who may remove a photo; week start for the list headings.

To confirm in the feature 6 or 7 spec: optional column `games.formation`; formation presets per format; bench rule for spots above two full sides; swap on drop.

Unverified: the boards were checked by the designer with a stand-in font (the real Big Shoulders Display was not available in the preview tool); the motion study and the prototype were run in a headless preview by clicking, not by real dragging or by test users; no screen was tested on a real phone.

## 14. After building

Run `qa.md` and report the result table.
