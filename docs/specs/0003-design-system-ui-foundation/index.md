# 0003. Design system and UI foundation

**Date**: 2026-12-22
**Status**: In Progress

## Summary

The look of 14 Jalur was designed and approved outside the repo, and it arrived as a package in `design-handoff/`. This spec turns that package into working code: the design tokens (named values for colour, type, space and timing), the fonts, the restyled base components, the app shell (top bar, bottom tabs, owner sidebar), the support screens, and the two signature pieces, the player card and the pitch. Nothing here invents a look. Every value comes from the package, and the few places where the package was silent or disagreed with itself are settled below. No database change and no motion library are part of this feature.

## Requirements

**User stories**:
- As a player on a phone, tablet or laptop, I want every screen to look and behave like one club app, so that I always know where I am and what to tap.
- As a visitor who opens an old or wrong link, I want a plain message and one way forward, so that I am never stuck.
- As the owner, I want my admin pages to have their own clear frame, so that I can tell them apart from the player pages.
- As a person who uses a keyboard or a screen reader, I want every control to be reachable and named, so that I can use the app without a mouse or without sight.
- As the builder of features 5, 6 and 7, I want the card, the pitch and the base components ready and tested, so that each page only has to compose them and wire in data.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: `src/app/tokens.css` defines every custom property (CSS variable) that `design-handoff/tokens.css` defines under `:root`, with the same value. The only allowed differences are `--j-font-display` and `--j-font-body`, which point at the `next/font` variables. A unit test reads both files and fails on any other difference. The test compares only top level `:root` rules (both `:root` blocks of the package file merged), ignores anything nested inside an at rule such as `@media` or `@theme`, strips comments, and handles several declarations on one line.
- **AC-2**: The app has one theme, dark. The page background is `--j-night`, `color-scheme` is `dark`, the `html` element carries the class `dark`, and no rule depends on `prefers-color-scheme`.
- **AC-3**: Fonts load through `next/font` with `display: swap`: the display face `Big_Shoulders` as a variable font with its optical size axis (`weight: "variable"`, `axes: ["opsz"]`), used at weights 800 and 900 with the Display cut (`font-variation-settings: "opsz" 72` on the display face), and Figtree at 400, 500 and 600. The font variable classes sit on the `html` element. No request goes to `fonts.googleapis.com` or `fonts.gstatic.com` when a page runs. No element in the display face is italic.
- **AC-4**: The fourteen base components (Button, Input, Select, InputOTP, ToggleGroup, Switch, Badge, Progress, Dialog, Drawer, AlertDialog, Sonner, Table, DropdownMenu) exist in `src/components/ui/` and match the sizes and states in `design.md` section 7. A Playwright test on the gallery measures: Button 48 high, Input 48 high, code input box `50 x 56`, Switch `44 x 26`, Badge 24 high, Progress 8 high, Table row 64 high. A search of `src/components/` and `src/app/` (outside `tokens.css`) finds no raw hex colour and no raw millisecond value.
- **AC-5**: The player shell shows, under 768 wide, a top bar 52 high and a bottom tab bar 60 high with two tabs, Games and Me. From 768 it shows a top bar 64 high with the same two links and no bottom bar. The current page's link carries `aria-current="page"`. A visitor sees a Sign in link in the top bar.
- **AC-6**: The owner shell shows, from 1024 wide, a sidebar 220 wide with Games and New game. Under 1024 those two links sit in the top bar. Owner pages show an Owner tag and a View as player link to `/`, and never show the bottom tab bar.
- **AC-7**: The three support screens (not found, error, no access) show the exact title, body and buttons from `design-handoff/pages/support.md`. An unknown address answers with status 404. Each screen has one `h1`, moves focus to it, and is marked `noindex`. Try again calls `retry()` (which fetches again) and shows the button's loading state while it runs. Until feature 5 adds roles, every caller who opens `/admin` or any page under it sees the no access screen. On that screen a signed in person gets the link "Sign in with another number" and a visitor gets "Sign in", both to `/sign-in`.
- **AC-8**: When the browser reports that it is offline, a banner with the text "You are offline. We will try again when you are back." shows above the page, and it goes away when the browser is back. It is announced to screen readers.
- **AC-9**: `/me` and `/sign-in` each show a holding page inside the player shell: one `h1`, one line, one button back to `/`, marked `noindex`. Both tabs and the Sign in link land on a page that is not the not found screen.
- **AC-10**: `PlayerCard` renders both skins (`gold`, `kit`), all three sizes (compact `52 x 70`, medium `62 x 84`, full `170 x 244`) and all five states (`default`, `yours`, `lifted`, `pending`, `failed`) as drawn on `design-handoff/boards/foundation/foundation-1440.dc.html`. A card with no photo shows the figure stand in. No card shows a rating or level number. Its accessible name is "{name}, {position}", or "Your card, {position}" in the `yours` state, or "{name}" alone when no position is given. In the `pending` state the name ends with "Saving" and in the `failed` state with "Not saved", and the medium and full sizes also show that word as visible text, so no state is shown by fade or colour alone.
- **AC-11**: `spotPositions` returns, for every formation preset of every format (5, 6, 7, 8, 9 and 11 a side) in both modes, the positions given by the rules in *Pitch positions* below. Slots above what the pitch holds come back as bench places. An invalid formation falls back to the generated formation and never throws.
- **AC-12**: `Pitch` draws the turf, lines and floodlight in HTML and CSS only (no canvas, no WebGL), in both modes (`two-sides`, `one-team`), flat and tilted. Spots and cards are one ordered list of buttons in slot order inside a region labelled "Pitch". An open spot has the size of the card it would hold. It reads "+ GK", "+ DEF", "+ MID", "+ FWD" or "+ ANY", and shows only "+" when positions do not matter (screen reader name "Open spot. Book it"). A closed spot is not a button. Spots and positions are matched by `slotNo`, and the centre of a card or spot sits on its point. Where cards overlap (four line formations), the card with the larger `yPct` is drawn on top. Bench places show in a row under the pitch.
- **AC-13**: On the tilted pitch each card sits at the place and scale `projectSpot` returns (perspective 1400 px, angle 20 degrees, scale from about 0.92 at the far end to about 1.10 at the near end). Reading order and focus order are the same as on the flat pitch.
- **AC-14**: `/dev/ui` shows every base component, every `PlayerCard` variant and every `Pitch` mode with sample data when `UI_GALLERY` is `on`. When it is not `on`, `/dev/ui` answers with status 404. The flag is read at request time, never fixed at build time. The page is marked `noindex` and nothing links to it.
- **AC-15**: At phone, tablet and laptop sizes, an automatic scan (axe, for WCAG 2.2 AA) of `/`, `/me`, `/sign-in`, `/admin`, an unknown address and `/dev/ui` reports no violation. Every button, link, tab and spot has a hit area of at least 44 by 44. Every control can be reached and worked by keyboard, shows the `--j-focus` ring, and is never hidden under a sticky bar when focused. At 320 wide no page scrolls sideways.
- **AC-16**: With reduced motion asked for by the device, every duration token is `0ms`, no element is left hidden or stuck in a half finished transition, and no transition or animation runs longer than 150 ms.
- **AC-17**: No visible text is written inside a component. Every string comes from `messages/en.json`. An ESLint rule (`react/jsx-no-literals`, also covering `aria-label`, `alt` and `title`) is on for `src/components/` and `src/app/` and reports nothing. Gallery sample data (player names) lives in `src/app/dev/ui/sample-data.ts`, which the rule does not cover.
- **AC-18**: This feature adds no motion library and no drag library. The compressed JavaScript first loaded by `/` stays under 220 KB, measured by a Playwright test (laptop size, production build) that sums the compressed transfer size of every script response on the first load of `/`.

## Decision

**Chosen option**: Option 1: Adopt the package as the source of truth and build the foundation once

`design-handoff/` is the single design source, its tokens live in one imported file, the base components are restyled once to match it, and the shell, card and pitch are built as shared components shown and tested on a gallery route.

**Implementation skills**: `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`) · `vercel-composition-patterns` (`vercel-labs/agent-skills`, `.claude/skills/vercel-composition-patterns/`) · `vitest` (`antfu/skills`, `.claude/skills/vitest/`) · `playwright-cli` (`microsoft/playwright-cli`, `.claude/skills/playwright-cli/`) · `pnpm` (`antfu/skills`, `.claude/skills/pnpm/`)

## Rationale

Reasoning, the options weighed and the sources: see [rationale.md](rationale.md).

## Feature design

### Design source and reading order

The design source is the package at `design-handoff/` (chosen by the engineer). Read before building: `design-handoff/handoff.md`, `design.md` (repo root, the live copy), `design-handoff/motion.md`, then for each piece its page file and board:

| Piece | Page file | Board |
|---|---|---|
| Tokens, base components, card | `design.md` | `design-handoff/boards/foundation/foundation-1440.dc.html` |
| Player shell | `design-handoff/handoff.md` section 4 | `boards/games-list/games-390.dc.html`, `boards/games-list/games-1440.dc.html` |
| Owner shell | `design-handoff/handoff.md` section 4 | `boards/owner/adminhome-390.dc.html`, `boards/owner/adminhome-1440.dc.html` |
| Support screens | `pages/support.md` | `boards/support/support.dc.html` |
| Pitch, two sides | `pages/game.md` (Layout, Components, Accessibility) | `boards/game-page/game-390-booked.dc.html`, `boards/game-page/game-1440-booked.dc.html` |
| Pitch, one team, kit card | `pages/team-lineup.md` | `boards/team-lineup/team-lineup-390.dc.html`, `boards/team-lineup/team-lineup-1440.dc.html` |

Files ending `.dc.html` are read as markup for layout and values. They do not open alone in a browser.

**Where sources disagree, this order wins**: this spec, then `design-handoff/handoff.md`, then the page file, then the board, then `ux.md`. Settled here:

| Point | Sources | Settled as |
|---|---|---|
| Owner on a phone | `handoff.md` and owner boards say two tabs and the account menu. `ux.md` and `pages/game.md` mention a third Admin tab | Two tabs. Owners reach `/admin` from the account menu (engineer's choice) |
| First outfield line | `pages/game.md` gives no start. Motion study uses 18. Laptop board uses 16, 28, 40 | 18% to 43%, even steps (engineer's choice) |
| Spread across a line | `pages/game.md` gives 31 and 69, and 20, 50, 80. Laptop board uses 33 and 67, and 25, 50, 75 | The page file values |
| Waiting card opacity | `design.md` and `handoff.md` say 70%. `motion.md`, `pages/game.md` and the motion study say 55% | 55% for `pending`, 80% for `failed` (engineer's choice) |
| Open spot label when positions do not matter | `design.md` says "+ ANY". `pages/game.md` says a plus only | "+" only when the game is any spot. "+ ANY" when positions matter and the spot's own role is `any` |
| Font loading | `tokens.css` has a Google Fonts `@import`. `handoff.md` says `next/font` | `next/font`. The `@import` line is not copied |

### Data model sketch

No database change. No table, column, function or migration. The types below live in code only.

```ts
// src/lib/pitch/types.ts
export type SpotRole = "keeper" | "defender" | "midfielder" | "forward" | "any"; // same words as spots.role in spec 0002
export type LineRole = Exclude<SpotRole, "any">;
export type PitchMode = "two-sides" | "one-team";
export type SpotPosition =
  | { readonly slotNo: number; readonly place: "pitch"; readonly xPct: number; readonly yPct: number; readonly lineRole: LineRole }
  | { readonly slotNo: number; readonly place: "bench"; readonly benchIndex: number };

export type CardSkin = "gold" | "kit";
export type CardSize = "compact" | "medium" | "full";
export type CardState = "default" | "yours" | "lifted" | "pending" | "failed";

export type PitchPlayer = { readonly name: string; readonly photoUrl: string | undefined; readonly state: CardState };
export type PitchSpot = {
  readonly slotNo: number;
  readonly role: SpotRole;
  readonly status: "open" | "closed";
  readonly player: PitchPlayer | undefined;
};

// src/lib/auth/viewer.ts
export type Viewer =
  | { readonly kind: "visitor" }
  | { readonly kind: "player"; readonly displayName: string | undefined; readonly canAdmin: boolean };
```

### State transitions

None. `CardState` is a prop set by the page. The moves between states (lift, drop, saved, failed) belong to feature 7.

### File layout

| Path | Holds |
|---|---|
| `src/app/tokens.css` | The `:root` tokens, the shadcn variable mapping, the `@theme inline` block and both reduced motion blocks, copied from `design-handoff/tokens.css` without the Google Fonts `@import` and without the closing comment table |
| `src/app/globals.css` | `@import "tailwindcss";` then `@import "./tokens.css";` (CSS only allows imports before other rules), then shadcn's `@theme inline` colour mapping only, then base rules (body colour, font, focus ring, `scroll-margin`). shadcn's generated `:root` and `.dark` colour blocks and its radius lines are deleted, because `tokens.css` already maps them. The starter's Geist font lines and its `prefers-color-scheme` block are removed |
| `src/app/layout.tsx` | Fonts (variable classes on `html`), `class="dark"`, the offline banner, the toast host |
| `src/app/error.tsx`, `src/app/global-error.tsx` | Root error screen: `SupportScreen kind="error"` with no shell, for a failure inside a layout (a folder's own error screen does not catch its layout). `global-error.tsx` moves to the `support.error.*` keys and the dark theme |
| `src/app/(player)/layout.tsx` | `PlayerShell` with the viewer from `getCaller()` |
| `src/app/(player)/page.tsx`, `me/page.tsx`, `sign-in/page.tsx`, `error.tsx` | The current home page moved in, the two holding pages, the error screen |
| `src/app/admin/layout.tsx`, `admin/[[...rest]]/page.tsx`, `admin/error.tsx` | `OwnerShell` and the no access gate for every path under `/admin` |
| `src/app/not-found.tsx` | `PlayerShell` plus the not found screen |
| `src/app/dev/ui/page.tsx` | The gallery |
| `src/components/ui/` | The fourteen shadcn components |
| `src/components/shell/` | `AppHeader`, `TabBar`, `OwnerSidebar`, `PlayerShell`, `OwnerShell`, `AccountMenu`, `OfflineBanner`, `SkipLink`, `SupportScreen`, `HoldingPage` |
| `src/components/pitch/` | `Pitch`, `Spot`, `PlayerCard`, `BenchRow` |
| `src/components/` (top level) | `StatusChip`, `TextLink`, `ResponsiveSheet`, `Toaster` |
| `src/lib/pitch/` | `types.ts`, `formations.ts`, `positions.ts`, `project.ts` |
| `src/lib/auth/viewer.ts` | `Viewer` and `toViewer` |
| `src/lib/track.ts` | `trackEvent` |
| `src/lib/use-media-query.ts` | `useMediaQuery(query)`, the one hook for width checks in client components. It answers with the laptop layout until the browser has measured |
| `src/lib/gallery.ts` | `isGalleryOn(env)`, a pure function that is true only when `UI_GALLERY` is `on` |
| `src/app/dev/ui/sample-data.ts` | Sample names and spots for the gallery |
| `public/logo-mark.png` | Copy of `design-handoff/assets/logo-mark.png` (stand in until a vector file arrives) |
| `public/dev/sample-player.svg` | A drawn stand in used only by the gallery for the "has photo" state. Not a real person |

Shared components sit in `src/components/` because several features use them. `src/features/` stays for feature specific code (basis: AGENTS.md, folder by feature with shared helpers outside it).

### API surface

This feature has no endpoint and no Server Action. Its surface is functions, components and routes.

**Functions** (pure, each with a doc comment):

| Function | Inputs | Output | Notes |
|---|---|---|---|
| `FORMATION_PRESETS` in `formations.ts` | none | `Readonly<Record<5 \| 6 \| 7 \| 8 \| 9 \| 11, readonly string[]>>` | The table in `design-handoff/decisions.md` under "Starting presets", in that order |
| `parseFormation(formation, playersPerSide)` | `string`, `number` | `{ ok: true; lines: readonly number[] } \| { ok: false; error: "invalid_formation" }` | Valid when it matches `^[1-5](-[1-5]){1,3}$` and the lines add up to `playersPerSide - 1` |
| `generatedLines(playersPerSide)` | `number` (2 or more) | `readonly number[]` | The fallback. Outfield count `n = playersPerSide - 1`. Lines: 1 when `n` is 1, 2 when `n` is 2 to 4, 3 when `n` is 5 to 10, 4 above that. Players are shared out evenly and any extra goes to the lines nearest the keeper first. A line never exceeds 5 (callers pass at most 11 a side) |
| `resolveLines(formation, playersPerSide)` | `string \| undefined`, `number` | `readonly number[]` | `parseFormation` when it succeeds, else the first preset for that format, else `generatedLines` |
| `spotPositions(mode, lines, slotCount)` | `PitchMode`, `readonly number[]`, `number` | `readonly SpotPosition[]`, one per slot from 1 to `slotCount` | Rules below |
| `projectSpot(position, plane, tilt?)` | `{ xPct, yPct }`, `{ width, height }` in px, `{ perspectivePx, angleDeg }` default `1400`, `20` | `{ xPx, yPx, scale }` measured from the plane's centre | Formula below |
| `isGalleryOn(env)` | `{ UI_GALLERY: string \| undefined }` | `boolean` | True only for `on`. The gallery page calls `await connection()`, then this, then `notFound()` when false |
| `useMediaQuery(query)` | `string` | `boolean` | Client hook. Used by `Toaster` and `ResponsiveSheet` with `(min-width: 768px)` |
| `toViewer(caller)` | `Caller` | `Viewer` | Pure, with no `server-only` import. `visitor` gives `{ kind: "visitor" }`. `person` gives `{ kind: "player", displayName: undefined, canAdmin: false }` until feature 5 adds the person record |
| `trackEvent(name)` | `"not_found_seen" \| "error_seen" \| "no_access_seen"` | `void` | Writes one structured line with `console.info`. Works on server and browser. Feature 25 replaces the inside |

`invalid_formation` is added to `ERROR_MESSAGE_KEYS` in `src/lib/errors.ts`, mapped to `errors.invalid_input`, so feature 6 can return it from its action.

**Pitch positions** (`spotPositions`). `n = 1 + sum(lines)` is the players per side. `L` is the number of lines. All values are percentages of the pitch, `x` from the left edge, `y` from the top edge.

- Across a line (`x`): one player `50`. Two `31, 69`. Three `20, 50, 80`. Four `14, 38, 62, 86`. Five `10, 30, 50, 70, 90`. Left to right.
- Line role: first line `defender`, last line `forward`, any line between `midfielder`. With one line, `midfielder`.
- Mode `two-sides`: the keeper is at `x 50, y 7.5`. Line `i` (counting from 0) is at `y = 18 + i * 25 / (L - 1)`. With one line, `y = 30.5`. Slots `1` to `n` fill the top half in this order: keeper, then each line from the keeper outward, left to right. Slots `n + 1` to `2n` are the same players mirrored to the bottom half (`y` becomes `100 - y`, `x` unchanged), in the same order. Slots above `2n` are bench places with `benchIndex` counting from 0.
- Mode `one-team`: the keeper is at `x 50, y 90`. Line `i` is at `y = 72 - i * 58 / (L - 1)`. With one line, `y = 43`. Slots `1` to `n` are the keeper, then each line from the keeper outward, left to right. Slots above `n` are bench places.
- Check values for the tests: `two-sides`, `2-3-1`, by slot: slot 1 `y 7.5`, slots 2 and 3 `y 18`, slots 4 to 6 `y 30.5`, slot 7 `y 43`, slot 8 `y 92.5`, slots 9 and 10 `y 82`, slots 11 to 13 `y 69.5`, slot 14 `y 57`. `4-2-3-1` gives lines at `18, 26.33, 34.67, 43`. `2-2` gives `18, 43`. `one-team`, `4-3-3` gives `90, 72, 43, 14`.

**Tilt** (`projectSpot`), with `W`, `H` the plane size, `d` the perspective and `t` the angle in radians:

```
X = (xPct / 100 - 0.5) * W        Y = (yPct / 100 - 0.5) * H
z = Y * sin(t)                    s = d / (d - z)
xPx = X * s                       yPx = Y * cos(t) * s                 scale = s
```

**Components**:

| Component | Key props | Behaviour |
|---|---|---|
| `PlayerCard` | `skin`, `size`, `state`, `name`, `spotRole: SpotRole \| undefined`, `photoUrl: string \| undefined`, `gamesPlayed: number \| undefined`, `onSelect: (() => void) \| undefined` | Crest shape from `--j-crest`. A `button` when `onSelect` is given, otherwise a plain element with the same accessible name. `spotRole` undefined hides the position (any spot games). The prop is named `spotRole`, never `role`, so it cannot clash with the accessibility attribute. Compact shows photo and name (13 px name, 11 px role tag). Medium adds the position. Full adds the games line. Photo uses `next/image` with a fixed box (compact `44 x 33`, medium `54 x 40`, full `146 x 104`), lazy unless `size` is `full`, empty alt. States: `yours` white rim 3 px, `lifted` scale 1.08 with `--j-shadow-lift`, `pending` 55% opacity, `failed` 80% opacity with a `--j-danger` rim |
| `Spot` | `slotNo`, `spotRole`, `size: "compact" \| "medium"`, `positionsMatter`, `status`, `selected`, `onPick` | Open: a `button` the size of the card (`52 x 70` or `62 x 84`), dashed 2 px white outline, `--j-spot-chip` fill, radius `--j-radius-sm`, hit area 44 or more, solid outline on hover and focus, yellow target style when `selected`. Closed: not a button, shows "Closed" |
| `Pitch` | `mode`, `tilted: boolean`, `skin`, `formation: string \| undefined`, `playersPerSide`, `positionsMatter`, `spots: readonly PitchSpot[]`, `selectedSlotNo: number \| undefined`, `onPickSpot`, `onPickCard` (both may be undefined) | Calls `resolveLines` then `spotPositions(mode, lines, spots.length)`. Renders a `section` labelled "Pitch" holding one `ol` of spots and cards in slot order, and a `BenchRow` labelled "Bench" when there are bench places. With no handlers it is a still picture (used by previews), and in `one-team` mode this feature never passes handlers, so its open spots are not buttons. Spots are sorted and matched by `slotNo`. Each card or spot is centred on its point, with `z-index` rising with `yPct`. Turf stripes (36 px), the two floodlight gradients, the pitch lines and the batik stand in are not tokens: their CSS comes from the `.turf`, `.flood`, `.ln` and `.batik` rules in `boards/foundation/foundation-1440.dc.html` and `boards/game-page/game-1440-booked.dc.html`, written with token names for the colours. No drag in this feature |
| `StatusChip` | `kind: "open" \| "full" \| "cancelled" \| "in"` | shadcn `Badge`, 24 high, always icon plus word: Open (success), Full (highlight), Cancelled (danger), You're in (success). Icons from lucide |
| `ResponsiveSheet` | `open`, `onOpenChange`, `title`, `children` | shadcn `Dialog` from 768, `Drawer` under 768, chosen with `useMediaQuery`. Panel radius `--j-radius-lg` |
| `Toaster` | none | shadcn `Sonner` without `next-themes`, always `theme="dark"`, 4 s. Position from `useMediaQuery`: top centre under 768, bottom right from 768 |
| `AppHeader` | `viewer`, `look: "player" \| "owner"`, `children` (optional) | Logo, the wordmark from `shell.wordmark`, nav links, `AccountMenu`. When `children` is given it replaces the middle of the bar, so the game page can later show its own phone top bar without changing the shell |
| `PlayerShell` | `viewer`, `children` | `SkipLink`, `AppHeader`, `main`, `TabBar` under 768. Links: Games to `/`, Me to `/me`. A link is current when the path matches it exactly |
| `OwnerShell` | `viewer`, `children` | `SkipLink`, `AppHeader` in its owner look, `OwnerSidebar` from 1024, `main`. Links: Games to `/admin`, New game to `/admin/games/new`. A link is current only on an exact path match, so the two are never both current. View as player sits in the top bar from 1024 and inside the account menu under 1024 |
| `AccountMenu` | `viewer` | Visitor: a Sign in link to `/sign-in`. Player: a button with the first letter of `displayName` (the figure icon when undefined) that opens a `DropdownMenu`. The menu shows "Owner pages" (to `/admin`) only when `canAdmin` is true, and "View as player" (to `/`) on owner pages under 1024 |
| `SupportScreen` | `kind: "notFound" \| "error" \| "noAccess"`, `viewer` (for the no access link), `onRetry: (() => void) \| undefined` | Layout from `pages/support.md`: dashed outline `64 x 86` with "?", `h1`, body, button 48 high, optional text link. Full width with padding `24 20` under 768, a `440` panel from 768. Calls `trackEvent` once when shown |
| `HoldingPage` | `titleKey`, `bodyKey` | The empty page pattern from `design.md` section 8: one line and one button to `/` |
| `OfflineBanner` | none | Client component. Listens to the browser's `online` and `offline` events. Renders in a `role="status"` region |

**Pitch size by width** (from `pages/game.md` and `pages/team-lineup.md`). The server renders positions for every size as CSS custom properties and media queries choose, so nothing is measured in the browser and nothing shifts after load.

| Mode | Width | Plane | Cards |
|---|---|---|---|
| `two-sides`, flat | under 1024, and any width when `tilted` is false | `min(100%, 480px)` wide. Height is the larger of `584` and `76` times the number of rows (`2 * (1 + L)`) | compact under 1024, medium from 1024 |
| `two-sides`, tilted | 1024 to 1279 | `420 x 650`, `perspective(1400px) rotateX(20deg)`, `--j-shadow-pitch` | medium, placed with `projectSpot` |
| `two-sides`, tilted | 1280 and up | `480 x 740`, same tilt, inside a `600 x 790` stage | medium, placed with `projectSpot` |
| `one-team` | under 768 | `358 x 600`, never wider than the page minus the gutters | compact |
| `one-team` | 768 and up | `440 x 680` | medium |

**Routes**:

| Route | Shows | Auth | Key responses |
|---|---|---|---|
| `/` | Existing home text inside `PlayerShell` | public | 200 |
| `/me` | `HoldingPage` | public for now. Feature 5 adds sign in | 200, `noindex` |
| `/sign-in` | `HoldingPage` | public | 200, `noindex` |
| `/admin` and anything under it | `OwnerShell` with `SupportScreen kind="noAccess"` | denied to everyone until feature 5 | 200 with the no access screen, `noindex` |
| any unknown address | `PlayerShell` with `SupportScreen kind="notFound"` | public | 404, `noindex` |
| `/dev/ui` | The gallery | only when `UI_GALLERY` is `on` | 200, or 404 when off. `noindex`. Read at request time |

### Value sourcing

| Action | Value produced / displayed | Source |
|---|---|---|
| Every colour, size, radius, shadow, layer, duration, easing | token value | `design-handoff/tokens.css`, copied into `src/app/tokens.css` |
| Fonts | display face, body face | `next/font/google`: `Big_Shoulders` (variable, with the `opsz` axis) and `Figtree` (400, 500, 600), exposed on `html` as `--font-display-face` and `--font-body-face`, which `--j-font-display` and `--j-font-body` read first |
| Shell | who is looking | `toViewer(await getCaller())` in the layout |
| Shell | which link is current | `usePathname()` compared with the link's path |
| Shell | nav labels, Owner tag, skip link, offline text | `messages/en.json` under `shell.*` (table below) |
| Shell | logo | `public/logo-mark.png`, shown `40 x 36` from 768 and `34 x 31` under it, radius 8, loaded eagerly, alt from `app.name` |
| Support screens | title, body, buttons | `messages/en.json` under `support.*`, copy from `pages/support.md` |
| Support screens | retry | `retry()` passed by Next.js to `error.tsx` (it fetches again, where `reset()` only draws again) |
| Support screens | no access link text and address | `viewer.kind`: visitor gives `support.noAccess.signIn`, player gives `support.noAccess.otherNumber`, both to `/sign-in` |
| Holding pages | title, body, button | `messages/en.json` under `holding.*` (drafted here) |
| `PlayerCard` | name, role, photo, games count, state | props. In this feature only the gallery's sample data feeds them. Real data comes with features 5, 7 and 16 |
| `PlayerCard` | games line when `gamesPlayed` is undefined | `card.gamesUnknown`, which reads "[N] games" (a listed placeholder that stays visible until feature 16) |
| `PlayerCard`, `Spot` | role words and short role tags | `messages/en.json` under `role.*` and `role.short.*` |
| `Pitch` | where each slot sits | `spotPositions`, from `formation`, `playersPerSide` and the number of spots |
| `Pitch` | formation when none is stored | `resolveLines`: the first preset for the format, else `generatedLines` |
| `Pitch` | which spot is the target | `selectedSlotNo` prop |
| Gallery | on or off | `UI_GALLERY`, read through `src/lib/env.ts` |
| `trackEvent` | event name | fixed by the `SupportScreen` kind |

**Messages added** (drafted strings are marked, and the engineer can edit them):

| Key | Text | From |
|---|---|---|
| `shell.wordmark` | 14 JALUR | boards. Written in capitals in the message itself, so no uppercase transform is used |
| `shell.nav.label` | Main | `pages/game.md` |
| `shell.nav.games` / `shell.nav.me` | Games / Me | `handoff.md` |
| `shell.nav.signIn` | Sign in | boards |
| `shell.owner.tag` / `shell.owner.viewAsPlayer` / `shell.owner.newGame` | Owner / View as player / New game | owner boards |
| `shell.owner.later` | Players, payments and the club page are added with later features. | owner board (sidebar note) |
| `shell.account.label` / `shell.account.ownerPages` | Account / Owner pages | drafted |
| `shell.skip` | Skip to content | drafted |
| `shell.offline` | You are offline. We will try again when you are back. | `pages/support.md` |
| `support.notFound.*` | No game here / This link is old or the game was removed. / See all games | `pages/support.md` |
| `support.error.*` | That did not work / Nothing was booked or changed. Try again in a moment. / Try again / See all games | `pages/support.md` |
| `support.noAccess.*` | Owners only / This page is for the people who run the club. / See all games / Sign in with another number (`otherNumber`) / Sign in (`signIn`, drafted, for visitors) | `pages/support.md` |
| `holding.me.title` / `holding.me.body` | Me / Your card and your games will show here soon. | drafted |
| `holding.signIn.title` / `holding.signIn.body` | Sign in / Sign in opens here soon. | drafted |
| `holding.back` | See all games | `pages/support.md` |
| `pitch.label` / `pitch.bench` | Pitch / Bench | `pages/game.md`, `pages/team-lineup.md` |
| `spot.open` / `spot.openAny` / `spot.openLabel` / `spot.openLabelAny` / `spot.closed` | + {roleShort} / + / Open {role} spot. Book it / Open spot. Book it / Closed | `pages/game.md`, `openLabelAny` drafted |
| `role.keeper` / `role.defender` / `role.midfielder` / `role.forward` / `role.any` | Keeper / Defender / Midfielder / Forward / Any | `pages/game.md`, `role.any` drafted |
| `role.short.keeper` / `.defender` / `.midfielder` / `.forward` / `.any` | GK / DEF / MID / FWD / ANY | `design.md` |
| `card.label` / `card.labelYours` / `card.labelNoRole` | {name}, {position} / Your card, {position} / {name} | `pages/game.md`, `labelNoRole` drafted |
| `card.pending` / `card.failed` | Saving / Not saved | foundation board captions |
| `card.games` / `card.gamesUnknown` | {n} games / [N] games | `pages/game.md` |
| `status.open` / `status.full` / `status.cancelled` / `status.in` | Open / Full / Cancelled / You're in | `design.md` |

The old `notFound.*` and `errorScreen.*` keys are removed, and the existing Playwright test is updated to the new keys.

### Key invariants

- A component never holds a raw colour, a raw millisecond value or a visible string. It uses token names and message keys.
- Gold is used on player cards only. One red (primary) button per screen.
- The display face is never italic, and there is no uppercase transform except the short role tags.
- Text never sits on a player photo.
- The pitch is HTML and CSS. Only `transform` and `opacity` change in any transition, except colour and border colour on controls.
- Status is never shown by colour alone. This includes the `pending` and `failed` card states, which carry a word.
- `--j-*` tokens are the source. The shadcn variables only point at them. shadcn's own `:root`, `.dark` and radius values are deleted from `globals.css`, so the token values are the only ones.
- `design-handoff/` is a record. Code never imports from it. The unit test in AC-1 is the only thing that reads it.
- The position functions are pure and never throw. A bad formation falls back.

### Security model

- No personal data is read or written by this feature.
- `/admin` and everything under it denies every caller until feature 5 adds roles. Denying by default means a missed check later cannot open an admin page.
- `/dev/ui` is off unless `UI_GALLERY` is `on`. It is never set on the production deployment. The gallery holds only sample data.
- `photoUrl` is only ever passed from the server. No component builds an image address from user text.

### Configuration required

- `UI_GALLERY`: set to `on` to serve `/dev/ui`. Added to `src/lib/env.ts` as an optional server value, to `.env.example` and local `.env.local` as `on`, to the build step and the browser test step in `.github/workflows/checks.yml` as `on`, and listed in `docs/setup/environments.md` as unset for production.

### Tooling changes

- New dev dependency: `@axe-core/playwright` (the automatic accessibility scan, chosen by the engineer).
- shadcn components are added with the shadcn CLI under the existing `base-nova` style in `components.json`. Any package the CLI brings in for Drawer, Sonner or InputOTP is accepted.
- `design-handoff/` is added to `.prettierignore` and to the ESLint global ignores.
- `next-themes` is not used. If the shadcn CLI adds it with Sonner, remove it.
- ESLint: turn on `react/jsx-no-literals` for `src/components/` and `src/app/`.
- Not installed here: `motion` and any drag library. They arrive with feature 7.

### Critical test scenarios

- Happy path: a visitor opens `/` at phone, tablet and laptop sizes, sees the shell with Games marked current, and reaches `/me` and `/sign-in` from the shell, verifies **AC-5**, **AC-9**
- Happy path: the token test finds every `:root` property of the package file in `src/app/tokens.css` with the same value, verifies **AC-1**
- Happy path: `spotPositions` matches the check values for every preset in both modes, and 16 slots on a 7 a side game give 14 pitch places and 2 bench places, verifies **AC-11**
- Happy path: `projectSpot` at the centre gives scale 1 and no offset, and at the near and far ends of a `480 x 740` plane gives scales near 1.10 and 0.92, verifies **AC-13**
- Happy path: the gallery shows every card skin, size and state and both pitch modes, and the axe scan is clean at three sizes, verifies **AC-10**, **AC-12**, **AC-14**, **AC-15**
- Failure case: an unknown address answers 404 with the "No game here" screen and focus on its `h1`, verifies **AC-7**
- Failure case: a page that throws shows "That did not work", and Try again calls `retry()` with the button in its loading state, verifies **AC-7**
- Failure case: `resolveLines("9-9", 7)` and `resolveLines(undefined, 10)` both return lines that add up to the outfield count, verifies **AC-11**
- Failure case: with the browser set offline the banner shows, and it goes when the browser is back, verifies **AC-8**
- Failure case: with reduced motion on, every duration token computes to `0ms` and all gallery content is visible, verifies **AC-16**
- Auth/permission: any caller, signed in or not, who opens `/admin` or `/admin/games/new` gets the "Owners only" screen, verifies **AC-7**
- Auth/permission: `isGalleryOn` is false for undefined, empty and `off`, and true only for `on` (a unit test, because the browser tests run with the flag on), verifies **AC-14**
- Failure case: a `pending` card's name ends with "Saving" and a `failed` card's with "Not saved", verifies **AC-10**
- Failure case: on a `4-2-3-1` pitch the nearer card is drawn over the farther one, and spots given out of order still land on their own `slotNo`, verifies **AC-12**
- Sizes: the gallery size test passes for the seven measured components, verifies **AC-4**
- Keyboard: Tab reaches the skip link first, every tab, link and spot shows the yellow ring, and a focused spot is never under the top bar or the bottom tabs, verifies **AC-15**
- Reflow: at 320 wide no page scrolls sideways and the compact card stays `52 x 70`, verifies **AC-15**
- Search checks: no hex colour and no millisecond value in `src/components/` or `src/app/`, and the literal text lint rule reports nothing, verifies **AC-4**, **AC-17**
- Bundle: `package.json` has no `motion` and no drag library, and the script size test on `/` stays under 220 KB compressed, verifies **AC-18**

## Build plan

Ordered as a tracer bullet: the first step runs one thin real thread through tokens, fonts, one component, the shell, a real page and the tests at three sizes. Each later step thickens one strand. No step touches the database.

1. **Thin thread.** Add `design-handoff/` to the lint and format ignores. Create `src/app/tokens.css`, import it right after Tailwind in `globals.css`, and remove the starter's Geist and light theme lines. Load the two fonts with `next/font` and set `class="dark"`. Turn on the literal text lint rule. Add shadcn `Button` only. Build `PlayerShell` (top bar, bottom tabs, skip link) with `toViewer`, move the home page into `(player)`, and copy the logo. Add the token unit test, and one Playwright test with the axe scan on `/` at three sizes, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-5**
2. **Base components and the gallery.** Add the other thirteen shadcn components and restyle all fourteen to `design.md` section 7. Build `useMediaQuery`, `StatusChip`, `TextLink`, `ResponsiveSheet` and `Toaster`. Add `UI_GALLERY`, `isGalleryOn` and the `/dev/ui` route showing each of them, with the size test, satisfies **AC-4**, **AC-14**
3. **Shell complete.** Build `OwnerShell`, `OwnerSidebar` and `AccountMenu`. Build `SupportScreen` and wire `not-found.tsx`, the root `error.tsx`, `global-error.tsx`, `(player)/error.tsx`, `admin/error.tsx` and the `/admin` no access gate. Add the two holding pages, `OfflineBanner`, `trackEvent` and the `support.*`, `shell.*` and `holding.*` messages, satisfies **AC-6**, **AC-7**, **AC-8**, **AC-9**
4. **Player card.** Build `PlayerCard` in both skins, three sizes and five states, with the figure stand in and the gallery sample, and add it to the gallery, satisfies **AC-10**
5. **Pitch.** Write `formations.ts`, `positions.ts` and `project.ts` with their unit tests. Build `Spot`, `BenchRow` and `Pitch` in both modes, flat and tilted, and add them to the gallery, satisfies **AC-11**, **AC-12**, **AC-13**
6. **Sweep.** Run the axe scan on every route in AC-15 at three sizes, the keyboard, hit area, 320 reflow and reduced motion checks, the two search checks, the lint rule, and the script size test. Record the "check per project" results that this feature can already answer (label contrast on turf under the floodlight, card names at 13 and 14 px, the gold on a real phone) in the feature's verify notes, satisfies **AC-15**, **AC-16**, **AC-17**, **AC-18**

## Consequences

**Positive**:
- Features 5, 6 and 7 compose ready parts and read their own page file. They do not restyle or guess.
- One file holds the tokens, and one test proves it matches the approved package, so a quiet drift in colour or timing cannot happen.
- The pitch geometry is plain tested functions, so the booking feature can trust where a slot sits.
- Admin pages are closed by default before roles exist.

**Negative / tradeoffs**:
- Two copies of the token values exist (the package and `src/app/tokens.css`). The test keeps them equal, which means a real colour change must be made in both.
- Two copies of `design.md` exist (repo root and the package). The root copy is the live one.
- The gallery is a route to maintain, with a flag that must stay off in production.
- Fourteen components are restyled before any real page uses most of them, so some styling may need a second pass when a real page shows a case the gallery missed.
- The holding pages and the "deny everyone" admin gate are throwaway work that features 5 and 6 replace.
- The package is about 1.3 MB in git, mostly three reference photos that must never be served.

**Neutral**:
- The existing `notFound.*` and `errorScreen.*` messages and their test change, and `global-error.tsx` moves to the new keys.
- Cards overlap a little on four line formations (for example 4-2-3-1). This is accepted, with the nearer card on top, so the approved pitch sizes stay as drawn.
- The home page moves into the `(player)` route group. Its address stays `/`.
- `tokens.css` sets `--breakpoint-md`, `--breakpoint-lg` and `--breakpoint-xl` to Tailwind's own defaults, so the usual `md:`, `lg:` and `xl:` prefixes mean 768, 1024 and 1280.

## Follow-up

- [ ] The waiting card opacity is 55% (confirmed by the engineer). The root `design.md` still says 70% in section 7 and in "Do and do not" point 6. Correct those two lines during the build.
- [ ] Check the display font. `next/font/google` in the installed Next.js offers `Big_Shoulders` (one variable font with an optical size axis), not `Big_Shoulders_Display`. Confirm on a real phone that the Display cut reads like the approved boards, and that card names at 13 and 14 px are clear. If small names read better with the text cut, report it.
- [ ] Check that each of the fourteen components exists for the `base-nova` style. If one is missing, stop and ask before swapping it.
- [ ] Review the drafted strings: `shell.account.*`, `shell.skip`, `holding.*`, `role.any`, `support.noAccess.signIn`, `spot.openLabelAny`, `card.labelNoRole`.
- [ ] Feature 7: if the overlap on four line formations makes spots hard to hit by finger, revisit the pitch height rule there.
- [ ] `ux.md` and `pages/game.md` still mention a third Admin tab. They are out of date on that point.
- [ ] Feature 5 (sign in and roles): fill `displayName` and `canAdmin` in `toViewer`, replace the `/sign-in` and `/me` holding pages, and replace the "deny everyone" gate under `/admin` with the real role check.
- [ ] Feature 6 (game creation): confirm the optional `games.formation` column, the presets per format and the bench rule, and use `resolveLines` and `lineRole` when it creates spots.
- [ ] Feature 7 (pitch booking): add `motion`, pick the drag library, test drag accuracy on the tilted pitch, and add the card states' moves.
- [ ] Owner to supply: vector logo, batik source art, a clean white kit picture and exact kit colour codes. When colour codes arrive, change both token files together.
- [ ] `AGENTS.md` should mention `design.md`, `design-handoff/` and `src/components/` once this is built (for `/sync`).
