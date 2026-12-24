# Owner game view

Route: `/admin/games/[gameId]`
Purpose: run one game: see who is in, add a walk-up, move or remove a player, change the formation, share, edit, cancel
Primary action: Add a player | at 390: first button under the fill panel | at 1440: first button top right | event: `walkup_added`
Secondary actions: Copy link, Edit game; Cancel this game (danger, at the bottom of the list on laptop, in the "more" menu on phone)
Flows: Flow C
Source in scope: feature 7 owner tools (add walk-up, move, remove, cancel), feature 6
Boards: `boards/owner/ownergame-1440.dc.html`, `boards/owner/ownergame-390.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (exact copy, drafted)

| Key | Copy |
|---|---|
| `ownerGame.add` | Add a player |
| `ownerGame.copy` | Copy link |
| `ownerGame.edit` | Edit game |
| `ownerGame.booked` | {n} of {limit} booked |
| `ownerGame.formation` | Formation |
| `ownerGame.players` | Players |
| `ownerGame.walkup` | Walk-up |
| `ownerGame.move` | Move |
| `ownerGame.remove` | Remove |
| `ownerGame.help` | Drag a card to another spot, or press Move in the list. Tap an open spot to add a player there. |
| `ownerGame.cancel` | Cancel this game |
| `ownerGame.add.title` | Add a player |
| `ownerGame.add.name` | Name |
| `ownerGame.add.spot` | Spot |
| `ownerGame.add.save` | Add to the game |
| `ownerGame.move.title` | Move {name} |
| `ownerGame.move.body` | Pick an open spot. |
| `ownerGame.remove.title` | Remove {name}? |
| `ownerGame.remove.body` | Their spot opens for someone else. |
| `ownerGame.remove.confirm` | Remove |
| `ownerGame.cancel.title` | Cancel this game? |
| `ownerGame.cancel.body` | {n} players are booked. They will see the game as cancelled. This can not be undone. |
| `ownerGame.cancel.confirm` | Cancel the game |
| `ownerGame.keep` | Keep it |
| `ownerGame.formation.changed` | Formation changed. Everyone kept a place. |
| `ownerGame.empty` | Nobody yet. Copy the link and send it to the group. |

## Layout

1024 and up: title row with the three buttons. Left: formation chips, flat pitch `420 x 650` with medium cards, help line. Right: fill panel, player list (rows `52`), Cancel this game.
768 to 1023: pitch `360 x 560` left, list right.
Under 768: title, fill panel, button row (Add a player, Copy link, more), formation chips (scroll sideways if they do not fit), flat pitch `358` wide, player list.

## Components

| Element | Component | Notes |
|---|---|---|
| Pitch | `Pitch` mode `two-sides`, flat, owner mode | cards draggable; open spots are buttons |
| Player row | custom `OwnerPlayerRow` | name, Walk-up tag when the booking has no account, role, Move, Remove (44 targets) |
| Add, Move | shadcn `Dialog` (768 and up) / `Drawer` | Spot is a `Select` of open spots, pre-filled when opened from a spot |
| Remove, Cancel | shadcn `AlertDialog` | danger button on the right, "Keep it" on the left, focus starts on "Keep it" |
| More menu (phone) | shadcn `DropdownMenu` | Edit game, Cancel this game |

## Data

`games`, `spots`, active `bookings` with `people`. Walk-up: a booking the owner makes with a name and no account. Listens on Realtime `game:<id>` like the player page. Every write carries a `request_id`; the screen changes only after the server returns.

## States

Empty: pitch with all spots open and the empty line in the list. Full: Add a player disabled with "Full"; the fill panel shows the Full chip. Cancelled: banner "This game is cancelled", pitch at 60%, all actions gone except "View as player". Past: read only. Saving a move: the card sits in the new spot at 70% opacity until the server answers; on failure it springs back with "That did not save. Try again." Loading and error: shared patterns.

## Interactions

1. Drag a card to an open spot: move (same motion as the player page, see `motion.md`). Dropping on a taken spot swaps the two after a confirm "Swap {a} and {b}?".
2. Without dragging: Move in the list opens the sheet with a list of open spots. Keyboard: focus a card, Space to pick up, arrows to choose a spot, Space to drop, Escape to cancel.
3. Tap an open spot: Add a player with that spot chosen.
4. Formation chip: changes the formation at once; cards move to their new places; toast "Formation changed. Everyone kept a place." Rule for who goes where is in `decisions.md`.
5. Remove: confirm, then the card leaves and the spot opens.
6. Copy link: copies `/g/[gameId]`; on phones with a share sheet, opens it.

## Motion

Uses the card rows already in `motion.md` (pick up, land, layout move on formation change, leave). Nothing new. Reduced motion, touch and keyboard as written there.

## Accessibility

`h1` is the game name. Move and Remove links carry the player's name. The pitch has a list equivalent (the Players list), so nothing needs the pitch to be seen. Danger is shown by the word and the dialog, not only the red.

## SEO

`noindex`.

## Open items

Whether moved players get a message; whether a removed player gets a message (owner). Swap on drop is a designer proposal to confirm.

## Media

LCP element: the game name (`h1`). `player-photo-thumb` on each card, lazy, fixed box. `logo-mark` eager.
