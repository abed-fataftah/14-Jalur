# New game and Edit game

Routes: `/admin/games/new`, `/admin/games/[gameId]/edit` (same form)
Purpose: make a game in about a minute, and see the pitch the players will see
Primary action: Create game (edit: Save changes) | at 390: fixed bar at the bottom | at 1440: under the form | event: `game_created`, `game_updated`
Secondary action: Cancel (back to where the owner came from)
Flows: Flow C
Source in scope: feature 6 Game creation (name, date, time, length, field, players per side, player limit, price, positions matter); formation is the user's request ("tactical formations like FIFA, can choose and change")
Boards: `boards/owner/creategame-1440.dc.html`, `boards/owner/creategame-390.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (exact copy, drafted)

| Key | Copy |
|---|---|
| `gameForm.new` | New game |
| `gameForm.edit` | Edit game |
| `gameForm.name` | Game name |
| `gameForm.date` / `start` / `length` | Date, Start, Length |
| `gameForm.field` | Field |
| `gameForm.perSide` | Players per side |
| `gameForm.formation` | Formation |
| `gameForm.formation.help` | You can change this later. Nobody loses their place. |
| `gameForm.spots` | Spots |
| `gameForm.spots.help` | {n} a side makes {2n}. Add more for a bench. |
| `gameForm.price` | Price per player |
| `gameForm.positions` | Positions matter |
| `gameForm.positions.help` | On: players pick keeper, defender, midfielder or forward. Off: every spot is "any". |
| `gameForm.preview` | Preview · {n} a side · {formation} · {spots} spots |
| `gameForm.preview.help` | The pitch updates as you change the format or the formation. |
| `gameForm.create` | Create game |
| `gameForm.save` | Save changes |
| `gameForm.cancel` | Cancel |
| `gameForm.err.required` | Fill this in. |
| `gameForm.err.past` | Pick a time in the future. |
| `gameForm.err.spotsLow` | {n} players are already booked. Spots can not go below {n}. |
| `gameForm.err.save` | We could not save the game. Nothing was changed. Try again. |

## Layout

1024 and up: form column up to `560`, preview column with a flat pitch `400 x 620` that stays in view while the form scrolls (`position: sticky; top: 96`).
768 to 1023: form `1fr`, preview `320 x 500`.
Under 768: one column. The preview pitch `300 x 440` sits right under the formation chips, because that is the control that changes it. Create button in a fixed bottom bar `72` high; the page has bottom padding so nothing hides behind it.
The pitch in owner screens is flat (no tilt) so spots are easy to hit.

## Components

| Element | Component | Notes |
|---|---|---|
| Text, number | shadcn `Input` | price typed in ringgit, stored in sen |
| Date | shadcn `Calendar` in `Popover` (laptop) / native date input (phone) | none |
| Start, Length, Field | shadcn `Select` | length options 60, 90, 120 min |
| Players per side | shadcn `ToggleGroup` single | 5, 6, 7, 8, 9, 11; chips 44 high |
| Formation | shadcn `ToggleGroup` single | presets for the chosen format (see `decisions.md`); the first preset is the default |
| Positions matter | shadcn `Switch` | default on |
| Preview | `Pitch` mode `two-sides`, flat, all spots open | not interactive; `aria-hidden` with a text summary beside it |

## Data

Writes `games` (`players_per_side`, `player_limit`, `price_sen`, `positions_matter`, `formation`, status open) and one `spots` row per place with `slot_no` and `role` from the formation. `games.formation` is the optional column proposed in `decisions.md` (to confirm in the feature 6 or 7 spec). Each submit carries a `request_id`.

Defaults for a new game: 7 a side, first preset, spots = 2 x players per side, positions matter on. Price and field have no default: `[OWNER SETS]`.

## States

| State | What is seen |
|---|---|
| Changing players per side | formation chips change to that format's presets, the first is selected, spots resets to 2n, preview redraws |
| Spots above 2n | extra places show as a bench row under the preview |
| Positions matter off | preview labels all read "+ ANY" |
| Saving | button shows a spinner; fields locked. Success only after the server returns, then go to the owner game view |
| Field errors | message under the field, focus moves to the first one |
| Save failed | message above the buttons |
| Edit, with bookings | changing format is locked with the note "Players are booked. Cancel the game to change the format."; formation can change; spots can not go under the booked count |
| Leaving with changes | confirm dialog "Leave without saving?" |

## Motion

| Element | Trigger | Start | End | Duration | Easing | Library | Reduced motion | Touch | Keyboard |
|---|---|---|---|---|---|---|---|---|---|
| Preview spots | formation or format change | old positions | new positions (layout move) | spring, stiffness 300, damping 30 | spring | Motion | instant | same | same |

## Accessibility

Every control has a visible label. Chip groups are radio groups with a tick on the chosen chip. The preview has the text "14 spots: 2 keepers, 4 defenders, 6 midfielders, 2 forwards" for screen readers. Errors use `aria-describedby`.

## SEO

`noindex`.

## Open items

Formation presets per format, bench rule, and the `games.formation` column (already listed). Length options and the list of fields come from the owner.

## Media

LCP element: the page title text. The preview pitch is CSS. No other media.

Empty state: does not apply (a form). Error state: field errors and the save-failed message in the States table.
