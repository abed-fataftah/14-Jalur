# 14 Jalur design

Source of values: `tokens.css` (names below are its variables). Dark only.

## 1. Principles

1. The pitch is the interface. A game is shown as a pitch with cards, and booking is choosing a spot on it.
2. Gold is for player cards only. Red is for the one main action on a screen. Yellow marks "yours", counts and focus.
3. Everything outside the pitch is calm: near-black panels, hairlines, no decoration that competes with the cards.
4. Phone and laptop are equal. Every screen is designed at 390 and 1440.
5. Nothing needs dragging, colour vision or motion to be used.
6. Real content only. Missing facts stay as visible `[PLACEHOLDERS]`.

Never: a rating number on a card (levels are admin only); gold on buttons or text; batik as a large background; italic on Big Shoulders Display (it has none; no faux italic); text on a player photo; success shown before the server confirms; a copy of any game publisher's card design.

## 2. Art direction

Scene: a night pitch under two corner floodlights, striped turf, cards standing on it. Turf: `repeating-linear-gradient(0deg, var(--j-turf-1) 0 36px, var(--j-turf-2) 36px 72px)`. Floodlight: two radial gradients from the top corners, white at 30% opacity fading to transparent at 50%. Lines: `--j-pitch-line`, 2 px. Card shape: `--j-crest` (from the logo's downward triangle). Gold skin: `--j-gold` with `--j-on-gold` text. Kit skin: `--j-kit-white` body, batik shoulders (`batik-pattern`), `--j-kit-ink` text. The skin follows the screen (gold in social games, kit on the team side), not the person. Photos: 4:5, face and shoulders, on `--j-photo-panel` when missing, with the figure stand-in in `--j-photo-figure`. Reference boards: `boards/round-2/direction-a2-floodlit-gold-cards.dc.html`, `boards/foundation/foundation-1440.dc.html`. Detail: `art-direction.md`.

## 3. Colour roles

| Token | Value | Use | Contrast |
|---|---|---|---|
| `--j-night` | #0A0C10 | page | |
| `--j-surface-1` | #10141B | panels, bars | |
| `--j-surface-2` | #171C26 | inputs, tiles, hovered rows | |
| `--j-hairline` | #262C3A | dividers (decoration) | 1.40:1 on page |
| `--j-edge` | #6B7588 | control borders | 3.98:1 on surface-1 |
| `--j-text` | #F3F5F8 | text | 17.92:1 on page |
| `--j-text-muted` | #9AA3B2 | secondary text | 6.71:1 worst case (surface-2) |
| `--j-action` / hover / pressed | #D0232B / #DC2F37 / #B11B20 | primary button | white text 5.31 / 4.66 / 6.89:1 |
| `--j-highlight` | #F4C942 | counts, "yours", focus ring, selected chip | 12.38:1 on page |
| `--j-on-highlight` | #1A1405 | text on yellow | 11.59:1 |
| `--j-success` / `--j-warning` / `--j-danger` | #4ADE80 / #F5A524 / #FF7A80 | status, with icon and word | 10.59 / 9.04 / 7.34:1 on surface-1 |
| `--j-gold-1..4`, `--j-on-gold` | see tokens | gold card | 5.73:1 worst case |
| `--j-kit-white`, `--j-kit-ink` | #FEFEFE, #0E0F0F | kit card | 19.03:1 |
| `--j-turf-1`, `--j-turf-2`, `--j-pitch-line` | #2B6631, #33743A, #D8E6D9 | pitch | white text 5.68:1 worst case |

The full table of 35 computed pairs is at the end of `tokens.css`.

## 4. Typography (English, left to right)

| Token | Value | Used for |
|---|---|---|
| `--j-text-display` | 900 56px/1 Big Shoulders Display | page titles on laptop |
| `--j-text-h1` | 800 40px/1.05 | page titles on phone (set weight 900 for the title itself) |
| `--j-text-h2` | 800 28px/1.1 | section headings |
| `--j-text-h3` | 800 22px/1.15 | card and row titles |
| `--j-text-number` | 900 40px/1 | spots left, counts |
| `--j-text-card-name` | 800 14px/1.05 (13px on the compact card) | names on pitch cards |
| `--j-text-body` | 400 16px/1.5 Figtree | body |
| `--j-text-label` | 600 14px/1.3 | form labels, chips |
| `--j-text-small` | 400 14px/1.45 | meta lines |
| `--j-text-caption` | 500 12px/1.35 | captions; smallest text except the 11px role tag on the compact card |

Buttons: Big Shoulders Display 800, 20px, letter-spacing 0.3px. No uppercase transforms except the three-letter spot labels and date blocks. Emphasis is weight, never italic. Numbers that change use `font-variant-numeric: tabular-nums`.

## 5. Spacing and layout

Scale: `--j-space-1` to `--j-space-16` (4 px base). Content width `--j-content-max` (1280). Page padding: `--j-gutter-phone` (16) under 768, `--j-gutter-laptop` (32) from 768.

| Width | Layout |
|---|---|
| 320 | reflow check: one column, no page-level horizontal scroll |
| 390 | one column; bottom tabs `60`; top bar `52` |
| 768 | top bar `64` replaces the tabs; two-column grids start |
| 1024 | game page becomes three columns (info, pitch, players); owner sidebar `220` |
| 1280 | content reaches full width |
| 1440 | same as 1280, centred |

## 6. Shape

Radii: `--j-radius-sm` 8 (inputs, open spots), `--j-radius-md` 12 (buttons, tiles), `--j-radius-lg` 16 (panels, sheets), `--j-radius-full` (chips). Borders: 1px `--j-hairline` on panels, 1px `--j-edge` on controls, 2px dashed white on open spots. Shadows: `--j-shadow-card` under cards on the pitch, `--j-shadow-lift` on the lifted card, `--j-shadow-pitch` under the tilted pitch; panels use hairlines, not shadows. Focus: `--j-focus` (2px page-colour gap, then 2px yellow ring) on every focusable element.

## 7. Components

| Component | Base | Sizes | States and transition |
|---|---|---|---|
| Button primary | shadcn `Button` | 48 high (44 in dense rows), radius md | default `--j-action`; hover `--j-action-hover`; pressed `--j-action-pressed`; disabled 50% opacity; loading: spinner replaces nothing, label stays. Colour change `--dur-fast-2` `--ease-standard` |
| Button secondary | shadcn `Button` outline | same | `--j-surface-2` with `--j-edge` border; hover border `--j-text-muted` |
| Text link | `a` | 44 touch height | underlined; hover `--j-highlight` |
| Input, Select | shadcn `Input`, `Select` | 48 high, radius sm | border `--j-edge`; focus `--j-focus`; error border `--j-danger` with message under the field |
| Code input | shadcn `InputOTP` | six boxes 50 x 56 | active box yellow ring |
| Chips (choice) | shadcn `ToggleGroup` | 44 high (40 with 44 touch area in sign in) | selected: `--j-highlight` fill, `--j-on-highlight` text, tick |
| Switch | shadcn `Switch` | 44 x 26 | on: `--j-highlight` |
| Status chip | shadcn `Badge` | 24 high | Open ● success; Full ■ highlight; Cancelled ✕ danger; "You're in" ✓ success |
| Progress | shadcn `Progress` | 8 high | `--j-highlight` on `--j-hairline`, always with "n of limit" text |
| Dialog, Drawer, AlertDialog | shadcn | panel radius lg | open `--dur-mod-1` `--ease-enter`; close `--dur-fast-2` `--ease-exit` |
| Toast | shadcn `Sonner` | | 4 s, top centre on phone, bottom right from 768 |
| Table | shadcn `Table` | rows 64 | hover row `--j-surface-2` |
| `PlayerCard` | custom | compact, medium, full | default; yours (white rim); lifted (`--j-shadow-lift`, scale 1.08); pending (55% opacity, plus the word "Saving"); failed (80% opacity, `--j-danger` rim, plus "Not saved"); missing photo (figure stand-in) |
| Open spot | custom `button` | card size | dashed outline, `--j-spot-chip` fill, "+ GK / DEF / MID / FWD" (or "+ ANY"); hover and focus: solid outline |
| `Pitch`, `MiniPitch`, `DateBlock`, `PhotoCrop` | custom | see page files | |

## 8. Patterns

- **Forms:** label above the field, help text under it in `--j-text-small` muted, error under the field in `--j-danger` with `aria-describedby`; validate on submit, then on change; focus goes to the first error.
- **Voice:** short, plain, second person. "You're in." "That spot just went. Pick another." "3 spots left".
- **Lists:** soonest first; cards on phone, table for owner lists from 768.
- **Empty pages:** one line of what is missing and one button for the next step.
- **Errors:** say what happened and that nothing was changed; one retry.
- **Destructive actions:** kept away from primary buttons; `AlertDialog` whose focus starts on the safe choice.
- **Realtime:** when another person books, their card arrives on the pitch and the count updates; nothing moves under a finger that is dragging.

## 9. Motion

Level Polished on the pitch; calm ceiling elsewhere (colour and opacity changes only, no entrance animation, no page transitions). CSS for state changes; Motion (`motion/react`) for the card spring, layout moves and arrivals. Tokens: `--dur-fast-1` 70ms, `--dur-fast-2` 110ms, `--dur-mod-1` 150ms, `--dur-mod-2` 240ms, `--dur-slow-1` 400ms, `--dur-slow-2` 700ms; `--ease-standard`, `--ease-enter`, `--ease-exit`, `--ease-expr-standard`, `--ease-expr-enter`, `--ease-expr-exit`; `--stagger-list` 40ms capped at 400ms. Springs: card landing stiffness 300, damping 22, mass 1; layout stiffness 300, damping 30, mass 1. Reduced motion: cards appear in place; state changes are instant or an opacity change of at most 150ms. Full rules and the per-animation table: `motion.md` and each page file.

## 10. Accessibility

WCAG 2.2 AA is the floor.
- 1.4.3 and 1.4.11: all pairs computed (see `tokens.css`); control borders use `--j-edge`.
- 1.4.10: reflow at 320 with no page-level horizontal scroll.
- 1.4.13: nothing is shown only on hover.
- 2.2.2: nothing plays by itself for more than 5 s (the skeleton loop stops at 5 s).
- 2.3.1: no flashing.
- 2.4.11: sticky bars never cover the focused element (`scroll-margin` equal to the bar height).
- 2.5.7: every drag has a tap path and a keyboard path (tap a spot, the Book button, Move in the list; Space, arrows, Space, Escape).
- 2.5.8: targets 24 px minimum.
House rules above AA: targets 44 px; a reduced-motion alternative for every animation; status never by colour alone; the pitch always has a list equivalent.

## 11. Languages

English only in this slice, left to right. Strings live in `messages/en.json` so other languages can be added; no right-to-left work is specified.

## 12. Do and do not

1. Do build the pitch in HTML and CSS; do not use canvas or WebGL.
2. Do use `PlayerCard` everywhere a player appears on a pitch; do not make a second card component.
3. Do show "n spots left" as text; do not rely on the mini pitch to carry numbers.
4. Do keep one red button per screen; do not colour secondary actions red (danger actions use `--j-danger` text).
5. Do keep gold on cards; do not use it for buttons, text or borders.
6. Do show the card in its new spot only after the server confirms (55% opacity while waiting); do not show "You're in" early.
7. Do give every drag a tap and keyboard path; do not hide any action behind hover.
8. Do use the token names; do not write raw colours or millisecond values in components.
9. Do keep placeholders visible until real content arrives; do not invent field names, prices or counts.
10. Do use weight for emphasis; do not italicise Big Shoulders Display.
