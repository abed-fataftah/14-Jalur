# 14 Jalur motion plan (Stage 8)

Level: Polished, focused. Status: drafted 2026-12-22. Approved together with the representative page and its motion study (one approval).

## What is allowed

| Where | Allowed | Not allowed |
|---|---|---|
| The pitch and player cards | The signature interaction below, layout moves when the formation changes, a card arriving when someone else books | Anything that hides a name, a spot or the primary action |
| Every other screen (lists, forms, admin, sign in) | State transitions on controls, skeleton loading, open and close of sheets, menus and dialogs | Entrance animation on content, reveal on scroll, parallax, anything that plays by itself |
| Page changes | Instant. No page transition in this run | Cross document view transitions |

One orchestrated moment per screen. On the game page it is the card landing.

## Tokens

Durations and easings are IBM Carbon's published values. Names below are the ones in `tokens.css`. Page files use token names only.

| Token | Value | Use |
|---|---|---|
| `--dur-fast-1` | 70 ms | Colour and opacity on small controls |
| `--dur-fast-2` | 110 ms | Hover, press, card lift |
| `--dur-mod-1` | 150 ms | Tooltips, small fades, closing things |
| `--dur-mod-2` | 240 ms | Menus, sheets, dialogs, a card arriving |
| `--dur-slow-1` | 400 ms | Formation change, card return, card turn |
| `--dur-slow-2` | 700 ms | The light sweep on the gold |
| `--ease-standard` | `cubic-bezier(0.2, 0, 0.38, 0.9)` | Controls |
| `--ease-enter` | `cubic-bezier(0, 0, 0.38, 0.9)` | Things arriving |
| `--ease-exit` | `cubic-bezier(0.2, 0, 1, 0.9)` | Things leaving |
| `--ease-expr-standard` | `cubic-bezier(0.4, 0.14, 0.3, 1)` | Pitch and card moves |
| `--ease-expr-enter` | `cubic-bezier(0, 0, 0.3, 1)` | Cards arriving |
| `--ease-expr-exit` | `cubic-bezier(0.4, 0.14, 1, 1)` | Cards leaving |
| `--stagger-list` | 40 ms, capped at 400 ms in total | Cards moving on a formation change |
| Spring (card landing) | stiffness 300, damping 22, mass 1 | Adjusted from the default damping 30, to give one small overshoot. Recorded in decisions.md |
| Spring (layout) | stiffness 300, damping 30, mass 1 | Formation change, live moves |

## The signature interaction: a card lands on the pitch

| Step | Trigger | What changes | Tokens |
|---|---|---|---|
| 1 Lift | Pointer down and move 6 px, or Space on a focused card | Card scales to 1.08, rotates minus 4 degrees, shadow goes from card to lift. Open spots brighten | `--dur-fast-2`, `--ease-standard` |
| 2 Aim | Card is over an open spot | That spot turns yellow (drop target state). Only one target at a time | `--dur-fast-1` |
| 3 Drop | Release over an open spot, or Space | Card springs into the spot and straightens. It is now "saving": 55% opacity, no sweep yet | Spring (card landing) |
| 4 Saved | The server answers "saved" | Opacity to 100%. One band of light crosses the gold, left to right. The spots left number ticks down. The "You're in" chip appears | `--dur-slow-2` linear for the sweep, `--dur-mod-2` `--ease-enter` for the chip and number |
| 4b Spot taken | The server answers `spot_taken` | Card travels back to where it came from. A message says the spot just went. The pitch refreshes | `--dur-slow-1`, `--ease-expr-standard` |
| 4c Not saved | Network or server failure | Card stays in the spot at 80% opacity with a red edge and a Retry button. No sweep | `--dur-mod-1` |

Success motion plays only after the save returns (spec 0001: a screen shows success only after the result arrives).

## Other pitch motion

| Change | What moves | Tokens |
|---|---|---|
| Someone else books (live signal, after the 1.5 s wait) | Their card fades in and scales from 0.9 to 1 in its spot. The spots left number ticks. No sweep, no layout jump | `--dur-mod-2`, `--ease-expr-enter` |
| Someone else leaves | Their card fades out and the open spot fades in | `--dur-mod-1`, `--ease-expr-exit` |
| Formation changes | Every card glides to its new spot in one move | Spring (layout), `--stagger-list` |
| Open a card (tap or click) | The full card appears in the side panel (laptop) or a bottom sheet (phone). The card turns once to face you | `--dur-slow-1`, `--ease-expr-standard` |
| Laptop tilt | Static. The pitch does not move with the pointer or the scroll | none |

## State transitions (every screen)

| Change | Property | Duration | Easing |
|---|---|---|---|
| Hover, press | background, colour, border, scale 0.98 on press | `--dur-fast-2` | `--ease-standard` |
| Focus ring | box-shadow | instant | none |
| Menu, popover open / close | opacity, transform | `--dur-mod-2` / `--dur-mod-1` | `--ease-enter` / `--ease-exit` |
| Bottom sheet, dialog open / close | opacity, transform | `--dur-mod-2` / `--dur-mod-1` | `--ease-enter` / `--ease-exit` |
| Toast in / out | opacity, transform | `--dur-mod-2` / `--dur-mod-1` | `--ease-enter` / `--ease-exit` |
| Skeleton loading | opacity pulse, stops when data arrives | 1.2 s loop, stops within 5 s or shows an error | linear |

## Reduced motion, touch and keyboard

| Animation | Reduced motion | Touch | Keyboard |
|---|---|---|---|
| Lift and drag | No scale or rotation. The card follows the finger with the lift shadow only | Long press is not needed: drag starts after 6 px of movement. The page does not scroll while a card is held | Tab to your card, Space to pick up, arrow keys move between open spots, Space to drop, Escape to cancel. Screen reader announces each spot |
| Drop | Card appears in the spot at once | Same as pointer | Same |
| Saved sweep | No sweep. The chip and number change with a 150 ms fade | Same | Same |
| Card return | Card appears back in its place, message shown | Same | Focus returns to the card |
| Card arriving, leaving | 150 ms fade, no scale | n/a | n/a |
| Formation change | Cards jump to their new spots | n/a | n/a |
| Card turn | 150 ms cross fade | Tap to open | Enter to open, Escape to close |
| Hover on a spot or card | n/a | No hover on touch. Open spots are always marked with a dashed edge and a plus | Focus ring shows the same thing |

Dragging always has a no drag path (WCAG 2.5.7): tap an open spot then Book, or the Book a spot button.
Nothing flashes. Nothing plays by itself for more than 5 seconds.

## Library

- CSS for every state transition.
- Motion (`motion/react`) for the card spring, layout moves and arrivals. One motion library in the project. Set `MotionConfig reducedMotion="user"`.
- The drag library belongs to feature 7. dnd kit is the candidate from the research (pointer, touch and keyboard sensors, screen reader announcements).
- The gold sweep is one pseudo element moved with `transform`. No image, no canvas.

## Performance rules

- Animate `transform` and `opacity` only.
- One shadow animation at a time (the lifted card).
- The motion library loads only on screens with a pitch.
- The pitch is HTML and CSS. No canvas, no WebGL.

## Check in the build (not confirmed)

- Drag accuracy on the tilted laptop pitch. If drops miss, reduce the tilt or drop it.
- Motion layout animation working together with the chosen drag library.
- The current licence terms of Motion and of the drag library.
- Frame rate of 22 cards moving at once on the owner's slowest target phone.
