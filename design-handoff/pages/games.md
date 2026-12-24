# Games list (home)

Route: `/` (no language prefix)
Purpose: see the upcoming games and open one
Primary action: Open a game (the whole card is the link) | at 390: each card in the list | at 1440: the next game card, then each pitch card | event: `game_opened`
Secondary action: none
Flows: Flow A (book a spot): this page > game page
Source in scope: feature 6 Game creation ("players see a list of upcoming games with the format of each")
Boards: `boards/games-list/games-1440.dc.html`, `boards/games-list/games-390.dc.html`, options shown in `boards/games-list/coming-up-options.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (exact copy)

All strings drafted, English, in `messages/en.json`.

| Key | Copy | Label |
|---|---|---|
| `games.title` | Games | drafted |
| `games.intro` | Pick a game, then pick your spot on the pitch. | drafted |
| `games.next` | Next game | drafted |
| `games.open` | Open game | drafted |
| `games.comingUp` | Coming up | drafted |
| `games.weekOf` | Week of {day} {month} | drafted. The Monday of that week, club time zone |
| `games.spotsLeft` | {n} spots left | drafted |
| `games.spotLeft` | 1 spot left | drafted |
| `games.full` | Full | drafted |
| `games.cancelled` | Cancelled | drafted |
| `games.youreIn` | You're in | drafted |
| `games.perPlayer` | per player | drafted |
| `games.format` | {n} a side | drafted |
| `games.meta` | {time} · {format} · {price} | drafted format |
| `games.empty.title` | No games yet | drafted |
| `games.empty.body` | The next one shows here as soon as it opens. | drafted |
| `games.error.title` | We could not load the games | drafted |
| `games.error.retry` | Try again | drafted |

## Layout

1440: top bar `64`. Content column `--j-content-max` wide, centred, padding `--j-space-8`, gap `--j-space-6` between blocks. Blocks in order: title and intro; the next game card (full width, padding `28 32`, text on the left, a tilted mini pitch `190 x 250` on the right); the heading "Coming up"; weeks side by side in two columns, each week a label and a two column grid of pitch cards.
1280: same.
1024: weeks stack (one week per row), pitch cards three per row.
768: next game card keeps the mini pitch on the right. Pitch cards two per row.
390: top bar `52`. Title. Next game card with a flat mini pitch `112 x 150` on the right. Each week: a label, then one wide card per game (date block, text, flat mini pitch `86 x 112` on the right). Bottom tabs `60`.
320: the mini pitch on wide cards shrinks to `72 x 94`. Text wraps. No horizontal scroll.

Pitch card (laptop and tablet): mini pitch `170 x 220` on a `#0D1117` band with the date block over its top left corner; under it the game name (`--j-text-h3` size 26), the meta line, then the spots left text (number style, size 30) with the "You're in" chip beside it when booked.

## Components

| Element | Component | Variant | Props | Notes |
|---|---|---|---|---|
| Next game card | custom `NextGameCard` (an `a`) | booked, not booked, full | game, fill | one per page: the soonest game that is not cancelled |
| Pitch card | custom `GameCard` (an `a`) | tall (768 and up), wide (under 768); state open, full, cancelled, booked | game, fill | cancelled at 60% opacity with the word Cancelled |
| Mini pitch | custom `MiniPitch` | tilt on the next game card from 768, flat elsewhere | formation, taken slots, own slot | decoration, hidden from screen readers; the text carries the numbers |
| Date block | custom `DateBlock` | 52 wide | weekday, day, month | |
| Status chip | shadcn `Badge` | success, highlight | label | icon and word |

## Data

| Section | Shows | Source | Format |
|---|---|---|---|
| Next game | the soonest game with status open, or closed and not finished | `games`, `fields` through a query function with a caller | club time zone |
| Coming up | every later game, grouped by week, soonest first | same | week starts Monday |
| Mini pitch | which slots are taken, and the caller's own slot in white | `spots`, active `bookings` | no names |
| Spots left | open spots minus active bookings | same | whole number; "Full" at zero |
| Price | game price | `games.price_sen` | `formatMoney` |

Past games are not on this page. The list refreshes on focus. It does not need a live channel.

## States

| State | What is seen | Controls |
|---|---|---|
| Loading | Skeleton of the next game card and four pitch cards | none |
| Empty | Title, then a panel with "No games yet" and the body line | none for players. The owner sees a "New game" button here |
| Only one game | The next game card alone. No "Coming up" heading | open the game |
| Error | Panel with the error title and Try again | Try again reloads the list |
| Booked | "You're in" chip on that card and the white marker on its mini pitch | open the game |
| Full | "Full" in place of the count | open the game (to look) |
| Cancelled | Card at 60% opacity, "Cancelled" in `--j-danger` | open the game (shows the cancelled state) |
| Visitor | Same list. No "You're in" chips | open the game |

## Interactions

1. Tap or click a card anywhere: open `/g/[gameId]`.
2. Keyboard: Tab moves card to card in date order. Enter opens.
3. Hover (pointer only): the card border changes from `--j-hairline` to `--j-edge`. Touch has no hover; nothing is hidden behind it.

## Motion

One orchestrated moment: none. This page stays at the calm ceiling.

| Element | Trigger | Start state | End state | Duration | Easing | Delay / stagger | Scroll range | Library | Reduced motion | Touch | Keyboard | RTL |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Card border | hover or focus | `--j-hairline` | `--j-edge` | `--dur-fast-2` | `--ease-standard` | none | none | CSS | same | none (no hover) | focus ring appears at once | none |
| Skeleton | data pending | opacity 0.5 | opacity 1, looping, stops when data arrives | 1.2 s loop, at most 5 s | linear | none | none | CSS | static grey shapes | same | same | none |

## Media

LCP element: the page title text. Mini pitches are CSS. `logo-mark` eager in the top bar.

## Accessibility

- One `h1` "Games". `h2` "Coming up". Week labels are `h3`.
- Each card is one link whose name reads: "{game name}, {weekday} {date}, {time}, {format}, {price}, {spots left or Full or Cancelled}{, you're in}".
- Mini pitches and crest rows are `aria-hidden`.
- Cancelled is said in words, not only by fading.

## SEO (public page)

- Title: "Games · 14 Jalur". Description: "Upcoming social football games at 14 Jalur, Petaling. See open spots and book yours."
- This page becomes part of the public club page work in feature 23.

## Open items

- `[FIELD NAME]` placeholder; dates and prices on the boards are sample data.
- Week heading rule (Monday start) to confirm with the owner.
