# 0003. Design system and UI foundation: rationale

The decision record for [index.md](index.md). A build does not need this file.

## Context

The scaffold has no look yet. `src/app/globals.css` holds the starter's light and dark colours and the Geist font, `src/components/ui/` is empty, and the only screens are a home text, a not found page and an error page. Scope feature 4 asks for the opposite: one `design.md` that covers type, colour, spacing and components, defined styles for the pitch and the player card, layout rules for phone, tablet and laptop, and base components that work by touch, mouse, keyboard and screen reader at all three sizes.

The design itself was done outside the repo and approved by the owner on 2026-12-22. It arrived as a package: tokens, a design guide, nine page files, a motion plan, approved boards as HTML, and a QA list. The package covers far more than feature 4 (it also draws the screens of features 5, 6 and 7), so the first question was where this feature stops. The engineer set it at the package's build order steps 1 to 3: tokens and fonts, the app shell and support screens, and the card and pitch.

Several forces shape how it should land in code:

- One person builds and runs the app. Anything with its own build or its own place to keep in step costs real time.
- Project rules already bind the work: no visible text in components, WCAG AA as the floor, three screen sizes checked on every feature, pure functions by default, and tests through Vitest and Playwright.
- The components have no real page until features 5 to 7, yet the scope row wants them proven accessible now.
- The package is not perfectly consistent. It disagrees with itself in a few places, leaves one geometry value out, and names a font that the installed framework offers under a different name.
- The CI browser tests run against a production build, so anything "development only" still has to be reachable there.
- Roles do not exist yet (feature 5), but the owner shell and the "Owners only" screen belong to this feature.

Not deciding would mean each of features 5, 6 and 7 restyles components and works through the conflicts for itself, and the three would drift apart.

## Options considered

### Option 1: Adopt the package as the source of truth and build the foundation once

Keep the package in the repo as the record, copy its tokens into one imported CSS file guarded by a test, restyle all base components once, and build the shell, card and pitch as shared components shown on a gallery route that the tests drive.

**Pros**:
- Every later feature composes tested parts, which fits "one club, one look".
- The scope row's accessibility checks can run now, on the gallery.
- Conflicts in the package are settled once, in one spec.
- No new runtime dependency.

**Cons**:
- Components are styled before a real page uses them, so some rework is likely.
- A gallery route and its flag must be kept and kept off in production.
- Two copies of the token values need a test to stay equal.

### Option 2: No foundation feature, build parts inside the first page that needs them

Paste the tokens into `globals.css` and stop. Button arrives with sign in, the table with owner home, the card and pitch with pitch booking.

**Pros**:
- Least work now, and nothing is built before it is used.
- Each part is shaped by a real page from the start.

**Cons**:
- The scope row cannot be met: there would be no proven base components and no defined card or pitch.
- Features 5, 6 and 7 each carry design work and each reads the package's conflicts again.
- The pitch, the riskiest piece, lands inside the already heavy booking feature.

### Option 3: A component workshop (Storybook) as the home of the design system

Same foundation as option 1, but shown and tested in Storybook instead of a route.

**Pros**:
- A well known tool for browsing component states.
- Stories double as documentation.

**Cons**:
- A second build and a second test target for one builder to keep running.
- Server Components and `next-intl` need extra setup there, while a route gets them for free.
- A new tool where the existing stack already does the job.

## Rationale

Option 1 fits the forces. The scope row asks for proven parts now, and only a place to render them makes that checkable, which rules out option 2. A route inside the app is that place at the lowest cost for one builder: it uses the real layout, the real fonts, the real messages and the Playwright setup that already runs at three sizes, so option 3's extra tool buys nothing here (basis: spec 0001, one app and one test language; AGENTS.md, reuse what the stack runs).

The single token file with an equality test answers the "paste it in" advice in the package while keeping a clean way to compare when the kit maker's real colour codes arrive (basis: single source of truth with a guard test). `next/font` replaces the package's Google Fonts import because the package's own performance rules ask for it and it removes a render blocking request (basis: `design-handoff/handoff.md` section 10).

Geometry lives in pure functions because that is the project's rule and because the booking feature will later hit test against the same numbers (basis: AGENTS.md, functions are pure by default). Rendering every pitch size on the server and letting CSS choose avoids measuring in the browser, which protects the layout shift budget (basis: `design-handoff/handoff.md` section 10, CLS 0.1).

The gallery uses an environment flag, not a "development only" check, because the CI browser tests run against the production build (basis: `playwright.config.ts`, `pnpm start` in CI). `/admin` denies everyone until roles exist, because a closed default cannot leak an admin screen if a later check is missed (basis: deny by default).

Where the package disagreed with itself, the later and more specific record wins: `handoff.md` and the approved boards over `ux.md` for navigation, the page file over the board for line spacing, and the motion study the owner actually approved for the waiting opacity. The engineer chose the first line at 18% and the two tab phone navigation directly. The engineer also confirmed 55% for the waiting opacity.

The motion library is left out on purpose. Build order step 9 is motion, the package wants it loaded only on screens with a pitch, and its partner (the drag library) is chosen in feature 7. Adding it now would spend bundle budget on states that are static in this feature.

One addition goes beyond the package's list of thirteen components: `DropdownMenu`. The package says owners reach `/admin` from the account menu, and no listed component can be that menu.

## Decisions settled in the design conversation

| Question | Answer | Who |
|---|---|---|
| Where the package lives | `design-handoff/` at the repo root, `design.md` copied to the root, `project-docs/` left out | engineer |
| How much this spec covers | Package build order steps 1 to 3 | engineer |
| Owner navigation on a phone | Two tabs, admin from the account menu | engineer |
| How many base components now | All listed, restyled once | engineer |
| How parts are seen and tested | A gallery route, off in production | engineer |
| Links to pages not built yet | Short holding pages | engineer |
| First outfield line | 18% to 43%, even steps | engineer |
| Where tokens live | `src/app/tokens.css`, imported | engineer |
| Automatic accessibility scan | Yes, `@axe-core/playwright` | engineer |
| Gallery switch | `UI_GALLERY` flag, because CI tests a production build. Runner up: a `NODE_ENV` check, which would hide the gallery from CI | recommended here |
| One team positions | Keeper 90%, lines from 72% to 14%, read from the lineup board's 4-3-3 | recommended here |
| Unknown or bad formation | Fall back to the first preset, then to generated lines. Runner up: return an error and draw nothing, which would break a game page over one bad value | recommended here |
| Photos | `next/image` with a fixed box. Runner up: a plain `img`, which trips the project's lint rule | recommended here |
| Component home | `src/components/` for shared parts. Runner up: `src/features/pitch/`, which would make a shared part look feature owned | recommended here |
| Motion library | Not in this feature | recommended here |
| Events | A `trackEvent` stub that logs, until feature 25 picks a tool | recommended here |

## Cross check

A read only pass by a second model checked the draft. It confirmed the position and tilt maths and the route layout, and found 18 gaps. The engineer chose to apply every recommended fix. The ones that changed the design: the token file is imported right after Tailwind and shadcn's own colour blocks are deleted (CSS does not allow a late import), the display font loads as a variable font with its optical size axis, Try again uses `retry()`, the gallery flag is read at request time through a pure `isGalleryOn`, the toast no longer uses `next-themes`, pending and failed cards carry a word, the card prop is named `spotRole`, and the small overlap of cards on four line formations is accepted with the nearer card on top.

## Evidence: what the package and the repo showed

- Tailwind is 4.3.3, so the `@theme inline` block in the package is valid as written.
- `components.json` uses the shadcn style `base-nova` with CSS variables, and no component is installed.
- `next/font/google` in the installed Next.js exports `Big_Shoulders`, `Big_Shoulders_Inline`, `Big_Shoulders_Stencil` and `Figtree`. It does not export `Big_Shoulders_Display`.
- `Caller` is `visitor` or `person` with only an auth user id. The person record and role arrive with feature 5.
- The motion study computes positions as: keeper 7.5, lines 18, 30.5, 43, the far half mirrored, with `x` of 50, then 31 and 69, then 20, 50, 80, then 14, 38, 62, 86.
- The laptop game board computes the tilt as `s = d / (d - Y sin t)` with `d` 1400 and `t` 20 degrees, on a `480 x 740` plane inside a `600 x 790` stage.
- The lineup board places a 4-3-3 at keeper 90%, lines 72%, 43%, 14%.
- The owner phone board shows no bottom tabs and an "Owner" tag in the top bar.
- The designer notes that the boards were checked with a stand in font, and that no screen was tested on a real phone.

## References

**Project sources** (verifiable, in this repo):
- `design-handoff/handoff.md`: scope of the package, navigation, build order, performance budget, open items
- `design.md`: colour roles, type, spacing, components, patterns, accessibility rules
- `design-handoff/tokens.css`: every token value and the contrast table
- `design-handoff/motion.md`: what may move and the reduced motion rules
- `design-handoff/pages/game.md`, `pages/support.md`, `pages/team-lineup.md`: layout, copy and position rules
- `design-handoff/boards/`: the approved boards, the motion study and the prototype
- `design-handoff/decisions.md`: the approval record and the formation presets
- `AGENTS.md`: functional style, folder layout, messages rule, accessibility baseline, testing gate
- Spec 0001: one Next.js app, Tailwind with shadcn/ui, next-intl, Vitest and Playwright
- Spec 0002: `spots.role` values and `slot_no`
- `playwright.config.ts`: three sizes, production build in CI
- `docs/scope/scope.md`: feature 4 and its "done when" line

**Practices & standards**:
- WCAG 2.2 level AA (contrast, reflow, target size, focus not obscured, dragging alternatives)
- Design tokens as a single source of truth, guarded by a test
- Deny by default for access checks
- Pure functions for geometry, side effects at the edges
- Render on the server and choose with CSS to avoid layout shift
