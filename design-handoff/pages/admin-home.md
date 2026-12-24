# Owner home

Route: `/admin` (owner and admins only; others see the "Owners only" screen)
Purpose: see every upcoming game and how full it is; start a new game
Primary action: New game | at 390: full width button under the title | at 1440: top right of the content | event: `game_create_started`
Secondary action: Copy link (per game)
Flows: Flow C (owner makes a game): this page > New game > owner game view > Copy link
Source in scope: feature 6 Game creation, feature 7 owner tools
Boards: `boards/owner/adminhome-1440.dc.html`, `boards/owner/adminhome-390.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (exact copy, drafted)

| Key | Copy |
|---|---|
| `admin.games.title` | Games |
| `admin.games.intro` | Make a game, share the link, watch it fill. |
| `admin.games.new` | New game |
| `admin.stat.next` | Next game |
| `admin.stat.left` | Spots left in the next game |
| `admin.stat.open` | Open games |
| `admin.col.date` / `game` / `booked` / `status` | Date, Game, Booked, Status |
| `admin.booked` | {n} of {limit} |
| `admin.status.open` / `full` / `cancelled` | Open, Full, Cancelled |
| `admin.copy` | Copy link |
| `admin.copied` | Link copied |
| `admin.open` | Open |
| `admin.past` | Show past games |
| `admin.empty.title` | No games yet |
| `admin.empty.body` | Make the first one. It takes a minute. |
| `admin.viewAsPlayer` | View as player |
| `admin.badge` | Owner |

## Layout

1024 and up: top bar `64` with the Owner badge; sidebar `220` (Games, New game; a note that more arrives with later features); content padding `32 40`. Three stat panels in a row, then a table: date block, game name and meta, fill bar with "n of limit", status chip, actions.
768 to 1023: no sidebar; the two links move into the top bar. Table keeps all columns.
Under 768: title, New game button, then one card per game (date block, name, meta, status chip, fill bar). The whole card opens the game. Copy link lives on the owner game view. No stat panels.

## Components

| Element | Component | Notes |
|---|---|---|
| Table | shadcn `Table` | row is not clickable as a whole on laptop; the two links are |
| Fill bar | shadcn `Progress` | `--j-highlight` fill; always paired with the "n of limit" text |
| Status chip | shadcn `Badge` | Open `--j-success` ●, Full `--j-highlight` ■, Cancelled `--j-danger` ✕: icon and word, never colour alone |
| Toast | shadcn `Sonner` | "Link copied" |

## Data

Upcoming `games` of the club, soonest first, with the count of active `bookings` and `player_limit`. Past games behind "Show past games". Next game stats come from the first open game.

## States

Loading: skeleton stats and five rows. Empty: the empty panel with the New game button. Error: shared error panel with Try again. Cancelled rows at 60% opacity, still openable.

## Interactions

1. New game: go to `/admin/games/new`.
2. Open: go to `/admin/games/[gameId]`.
3. Copy link: copy the public `/g/[gameId]` address; toast "Link copied"; on phones that support it, the share sheet opens from the owner game view instead.

## Motion

Calm ceiling. Row hover: background to `--j-surface-2`, `--dur-fast-2`, `--ease-standard`, CSS; no touch equivalent needed; focus ring for keyboard. Reduced motion: same.

## Accessibility

`h1` "Games". Table has real headers; the actions column has a hidden header "Actions". Each link names its game: "Copy link for Saturday 7 a side, 26 December".

## SEO

`noindex`.

## Media

LCP element: the page title text. `logo-mark` eager in the top bar. No other media.
