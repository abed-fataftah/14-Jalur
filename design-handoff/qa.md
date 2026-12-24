# QA after build: 14 Jalur (foundation and slice 1)

Run every check. Use the browser automation in this repo (Playwright, per spec 0001: it can set viewport size, reduced motion and mobile emulation). If a check can not be automated, list it for the user to run by hand. Never write "passed" for a check that was not run.

Removed from the template: right to left (single language), shop checks, scroll maps (no scroll-linked motion).

## 0. Setup
- Test the production build, not the dev server, with seeded sample games: one open with free spots, one full, one cancelled, one past, one with no bookings.
- Pages: `/`, `/g/[gameId]`, `/sign-in`, `/me`, `/admin`, `/admin/games/new`, `/admin/games/[gameId]`, `/admin/games/[gameId]/edit`, an unknown address, `/admin` as a non-owner.
- Widths: 390x844, 768x1024, 1440x900. Reflow check at 320.
- Language: en.
- Approved boards: `design-handoff/boards/`.

## 1. Screenshots
For each page at each width: top of page after animations settle, and each reachable state:
- Games list: loaded, empty, one game only, error, booked, visitor.
- Game page: visitor, signed in not booked, booked ("You're in"), saving, spot taken, save failed, full, cancelled, past, positions off, bench row.
- Sign in: phone, code, wrong code, expired, too many tries, make your card, name taken.
- Me: no photo, has photo, uploading, upload failed, no games.
- Owner home: loaded, empty. Game form: new, edit with bookings, field errors, spots above two sides. Owner game view: empty, part full, full, cancelled, add sheet, move sheet, remove confirm, cancel confirm.
- Support: not found, error, no access, offline banner.
Save as `qa/<page>-<width>-<state>.png`.

## 2. Compare with the boards
Place each screenshot beside its board. List differences in layout, spacing, type, colour and card scale. Mark each: pass, fail, or open item. Every page is "approved on stand-ins": compare layout only for photos, gold surface and batik, and list the art still missing.

## 3. Reduced motion
Repeat section 1 with reduced motion emulated. Pass when:
- All content is visible. No element is left at opacity 0.
- Cards appear in place: no spring, no fly-in, no gold sweep.
- State changes are instant or an opacity change of 150 ms or less.
- The skeleton does not pulse.

## 4. Touch
With mobile emulation at 390:
- A spot can be booked by tap alone (tap spot > confirm) and by the "Book a spot" button.
- A booked player can move by tapping another open spot, and cancel by tapping their own card.
- Owner: Move and Remove work from the list without dragging.
- Hover effects (card border on the games list, row background on the owner table) hide nothing; all actions are visible without hover.
- Targets are 44 px. Measure: tabs, spot buttons, list links, chips, the back arrow, dialog buttons.

## 5. Keyboard
- Tab through each page. Focus is visible (`--j-focus`) and in visual order.
- Focus is never hidden under the top bar, bottom tabs or the fixed action bar.
- Pitch: focus a card or spot; Space picks up; arrows choose a spot; Space drops; Escape cancels. Each step is announced.
- Escape closes sheets and dialogs; focus returns to the control that opened them.
- `AlertDialog` focus starts on the safe choice.

## 6. Motion against the spec
For each row in `motion.md` and each page's Motion table: the trigger fires, the end state matches, and duration and easing use the named tokens. Search animation code for raw millisecond values: expected 0. Spring values: card landing 300 / 22 / 1, layout 300 / 30 / 1.
- Nothing plays by itself for more than 5 s.
- Nothing flashes.
- Only `transform` and `opacity` are animated, except: colour and border-colour on buttons, inputs and rows; box-shadow on the one lifted card.
- No entrance animation on lists, forms or pages. No page transition.

## 7. Right to left
Removed: single language.

## 8. Performance
Run a mobile Lighthouse audit on `/`, `/g/[gameId]`, `/sign-in`, `/admin/games/[gameId]`. Record LCP, CLS, total blocking time, JavaScript size and total bytes.

| Item | Budget |
|---|---|
| LCP / INP / CLS | 2.5 s / 200 ms / 0.1 |
| Initial JavaScript, compressed | 220 KB |
| Player photo full / thumb | 150 KB / 15 KB |
| Initial page weight | 1.5 MB |

- The LCP element is text on every page and is not delayed by fonts (`display: swap`).
- The motion library is absent from the bundles of `/sign-in`, `/me` and `/admin`.
- No layout shift when photos load or when another player's card arrives.
- At 320 wide there is no page-level horizontal scroll.

## 9. Content and SEO
- No placeholder in [BRACKETS] remains, except the listed open items (`[FIELD NAME]`, `[OWNER SETS]`, `[N] games`).
- One `h1` per page, as text. All copy comes from `messages/en.json`; search components for hard-coded strings: expected 0.
- Card text alternatives read "{name}, {position}". Decorative images have empty alt.
- `/sign-in`, `/me`, `/admin/*` are `noindex`. An unknown address returns 404.
- No rating or level number appears on any card.

## 10. Check per project
Test and record each:
- Drag accuracy on the tilted pitch at 1024, 1280, 1440.
- White spot labels on turf under the floodlight overlay: measure contrast at the lightest corner (target 4.5:1).
- Card names at 13 px and 14 px on a real phone.
- CSS gold on real phones.
- Motion and the drag library together.
- Share sheet on iOS Safari and Android Chrome; copy fallback.
- Licences: Motion, dnd kit, Big Shoulders Display, Figtree, icons.
- Tailwind version against the `@theme` block.
- Two browsers on one game: a booking in one appears in the other; a spot taken in one shows "That spot just went. Pick another." in the other.
- Run the five tasks in `boards/prototype/main-flow-390.html` on the real build with one person who has not seen the app. Pass rule: each task is finished without help.

## 11. Report
A table: page x check x result (pass / fail / not run), then the list of fails with a screenshot file name each. Fix the fails and run again.
