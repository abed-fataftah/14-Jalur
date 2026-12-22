# Game page (social game)

Route: `/g/[gameId]` (no language prefix; language comes from the `locale` cookie, spec 0001)
Purpose: see a social game and book, move or leave a spot on the pitch
Primary action: Book a spot | at 390: in the action bar under the pitch, above the bottom tabs | at 1440: left column, under the number tiles | event: `booking_started`, then `booking_saved`
Secondary action: Share this game (copies the game link). When booked: Leave game
Flows: Flow A (book a spot): Games list or shared link > this page > booked on this page. Flow B (sign in): this page > `/sign-in` > back to this page with the picked spot kept
Source in scope: feature 7 Pitch booking, feature 6 Game creation (format, formation, price, limit), feature 5 (basic player card, photo)
Boards: `boards/game-page/game-1440-booked.dc.html`, `boards/game-page/game-390-booked.dc.html`, `boards/motion-study/card-lands-study.html`
Approval: approved on stand-ins, 2026-12-22 (page and motion in one approval). Stand-ins: player photos, gold surface, batik art. The other states are specified below and drawn on `boards/game-page/game-states.dc.html` (not yet approved)

## Content (exact copy)

All strings are drafted, English, and live in `messages/en.json`. Keys are a proposal.

| Key | Copy | Label |
|---|---|---|
| `game.back` | All games | drafted |
| `game.title` | {game name}, for example "Saturday 7 a side" | data. Game naming rule belongs to feature 6 |
| `game.when` | {weekday short} {day} {month short} · {time} · {minutes} min | drafted format |
| `game.where` | {field name}, {area} | data. Board shows `[FIELD NAME]` |
| `game.spotsLeft` | {n} spots left | drafted |
| `game.spotsLeftOf` | spots left of {limit} | drafted |
| `game.full` | Full | drafted |
| `game.price` | {formatMoney(price_sen)} | data, through `formatMoney` only |
| `game.perPlayer` | per player | drafted |
| `game.formation` | Formation {formation} · positions matter | drafted |
| `game.formationAny` | Formation {formation} · any spot | drafted |
| `game.teamsOnTheDay` | Teams are picked on the day, so either half is fine. | drafted |
| `game.book` | Book a spot | drafted |
| `game.bookThis` | Book this spot | drafted |
| `game.share` | Share this game | drafted |
| `game.shareShort` | Share | drafted |
| `game.linkCopied` | Link copied | drafted |
| `game.youreIn` | You're in | drafted |
| `game.yourCard` | Your card | drafted |
| `game.move` | Move spot | drafted |
| `game.leave` | Leave game | drafted |
| `game.leaveShort` | Leave | drafted |
| `game.leaveConfirmTitle` | Leave this game? | drafted |
| `game.leaveConfirmBody` | Your spot opens for someone else. | drafted |
| `game.addPhoto` | Add your photo | drafted |
| `game.playing` | Playing {n} of {limit} | drafted |
| `game.you` | {name} (you) | drafted |
| `game.saving` | Saving your spot… | drafted |
| `game.spotTaken` | That spot just went. Pick another. | drafted |
| `game.notSaved` | Not saved. Check your signal, then tap Retry. | drafted |
| `game.retry` | Retry | drafted |
| `game.droppedOutside` | Dropped outside a spot. Your card went back. | drafted |
| `game.cancelled` | This game was cancelled. | drafted |
| `game.started` | This game has started. Booking is closed. | drafted |
| `game.live` | Live | drafted |
| `game.reconnecting` | Reconnecting… | drafted |
| `spot.open` | + {role short} | drafted. Role short: GK, DEF, MID, FWD |
| `spot.openLabel` | Open {role} spot. Book it | drafted (screen reader) |
| `spot.closed` | Closed | drafted |
| `role.keeper` / `role.defender` / `role.midfielder` / `role.forward` | Keeper / Defender / Midfielder / Forward | drafted |
| `card.games` | {n} games | drafted. Board shows `[GAMES] games` |

## Layout

1440: top bar `64` high (`--j-surface-1`, hairline below). Three columns, full height below the top bar: left `360` (padding `--j-space-8`), centre flexible, right `380` (padding `--j-space-8`). Columns divided by `--j-hairline`. Centre holds the pitch: plane `480 x 740`, centred, with `perspective(1400px) rotateX(20deg)`. Cards sit in a flat layer above the plane at the projected position of each spot and scale with depth (0.92 at the far end to 1.10 at the near end). Card size on the pitch: `--j-card-medium`.
1280: left column `320`, right column `340`. Pitch unchanged.
1024: left column `280`, right column `300`. Pitch plane `420 x 650`, same tilt.
768: one column. Top bar with text links. Order: title block, number tiles in one row, action row, pitch (flat, no tilt, `min(100%, 480px)` wide, centred), player list. No bottom tabs.
390: top bar `52` high with back arrow, title, date line and the status chip. Pitch flat, `358` wide (`--j-gutter-phone` each side), height = the larger of `584` and `76` per row of spots. Action bar under the pitch: `--j-surface-2`, radius `--j-radius-md`, sticks to the bottom above the tabs when the page scrolls. Bottom tabs `60` high. Card size on the pitch: `--j-card-compact`. The player list is reached by scrolling below the action bar.
320: no page level horizontal scroll. Pitch `288` wide, compact card stays `52 x 70`, three across still fit (3 x 52 + gaps). Action bar buttons wrap under the spots left text.

Spot positions come from the formation and the slot number, as percentages of the pitch: keeper row at 7.5% from its goal line, outfield lines spread evenly up to 43%, the second half mirrored. Across a line: one player at 50%, two at 31% and 69%, three at 20%, 50%, 80%, four at 14%, 38%, 62%, 86%, five at 10%, 30%, 50%, 70%, 90%. Spots over two full sides go to a bench row under the pitch.

## Components

| Element | Component | Variant | Props | Notes |
|---|---|---|---|---|
| Top bar | custom `AppHeader` | laptop, phone | logo, nav, live dot, account button | shared shell |
| Bottom tabs | custom `TabBar` | 2 tabs player, 3 tabs admin | active tab | phone only |
| Number tile | custom `StatTile` | highlight, plain | value, label | value in `--j-text-number` |
| Status chip | shadcn `Badge` | success, warning, danger, neutral, highlight | icon, text | always icon + words |
| Buttons | shadcn `Button` | primary, secondary, quiet, danger | size 48 (44 in the phone action bar) | states in design.md |
| Pitch | custom `Pitch` | mode `two-sides` (this page), `one-team` (slice 7); tilt on from 1024 | formation, spots, bookings, onDrop, onPick | HTML and CSS only |
| Open spot | custom `Spot` (a `button`) | open, target, closed | role, slot | 44 or larger hit area even when drawn smaller |
| Player card | custom `PlayerCard` | skin `gold` (this page), `kit`; size compact, medium, full; state booked, yours, saving, failed, dragging | name, role, photo, games | crest shape `--j-crest` |
| Player list row | custom `PlayerRow` | default, you | thumb, name, role | 40 high |
| Leave confirm | shadcn `AlertDialog` (laptop), `Drawer` (phone) | danger | title, body, confirm, cancel | |
| Message | shadcn `Sonner` toast | default, danger | text | top centre on phone, bottom right on laptop |

## Data

| Section | Shows | Source | Format |
|---|---|---|---|
| Title block | game name, start, duration, field | `games`, `fields` through a query function with a caller | club time zone from `getClubSettings()` |
| Spots left | open spots count and limit | `spots` with status open minus active `bookings`; `games.player_limit` | whole number |
| Price | spot price, else game price | `spots.price_sen` else `games.price_sen` | `formatMoney(sen, currency)` |
| Formation | name and positions matter flag | proposed `games.formation` (to confirm in the feature 6 or 7 spec), `games.positions_matter` | text |
| Pitch | each spot, its role and who holds it | `spots`, active `bookings`, `club_members.display_name`, photo | visitors see what the owner allows (feature 23) |
| Your card | name, favourite position, photo, games played | person record; games count arrives with feature 16 | `[GAMES]` is a placeholder until then |
| Live dot | realtime channel state | Supabase Realtime `game:<id>` | green dot + "Live", or "Reconnecting…" |

Fresh data is read with `router.refresh()` 1.5 seconds after a signal, and on reconnect and on tab focus (spec 0001).

## States

| State | What is seen | Controls |
|---|---|---|
| Loading | Skeleton: title bars, two tiles, the pitch with lines and grey spot shapes, list rows | none active |
| Visitor (not signed in) | Full page, no "Your card" panel. Right column starts with the player list | Book a spot and every open spot lead to sign in, then back here with the spot kept |
| Signed in, not booked | "Your card" panel shows the card with the text "Drag me to a spot" in place of Move and Leave. On phone the card sits in a dock row above the action bar | Book a spot takes the next free spot. Drag or tap a spot |
| Booked | Status chip "You're in". Your card on the pitch has the white edge | Move spot, Leave game, Share |
| Saving | Your card in the spot at 55% opacity. Message "Saving your spot…" | other controls stay usable; no second booking can start |
| Spot taken | Card returns. Toast "That spot just went. Pick another." The pitch refreshes | as before the try |
| Not saved | Card stays in the spot at 80% opacity with a `--j-danger` edge. Message and Retry button | Retry sends the same `request_id` |
| Full | Number tile shows "Full" in place of the count. No open spots | Book a spot is replaced by a disabled "Full" button. Waitlist arrives in slice 4 in the reserved place under the pitch |
| Cancelled | Danger chip "Cancelled" and the line "This game was cancelled." Pitch at 40% opacity | Share only |
| Started or finished | Neutral chip and "This game has started. Booking is closed." | Players cannot book, move or leave. Admin controls live on the owner game view |
| Any spot game | Role labels hidden on open spots (a plus only) and on cards | same |
| Connection lost | Live dot turns `--j-warning` with "Reconnecting…" | data refreshes on return |
| Empty (nobody booked) | All spots open. List says "Nobody yet. Be the first." | same as not booked |

## Interactions

1. Drag your card to an open spot: lift, aim, drop, save. Result per the motion table.
2. Tap or click an open spot: the spot becomes the target and the primary button reads "Book this spot". Press it to book. Tapping the same spot again clears the choice.
3. Book a spot (no spot chosen): books the first open spot in slot order.
4. Not signed in at step 1, 2 or 3: go to `/sign-in?next=/g/[gameId]`, keep the chosen slot in session storage, return and send the booking.
5. Tap or click any card: laptop, the right panel shows that player's full card; phone, a bottom sheet with the full card. Your own card also shows Move spot and Leave game.
6. Move spot: your card enters the picked up state; choose a spot by drag, tap or arrow keys.
7. Leave game: confirm dialog. On confirm the booking ends, your card goes to the dock, the spot opens.
8. Share: copies the page address and shows "Link copied". On phones that support it in the build, opens the share sheet instead (check per project).
9. Keyboard on your card: Space or Enter picks up, arrow keys move through open spots in slot order, Space or Enter drops, Escape cancels.
10. Every booking, move and leave carries a `request_id` made at the moment of the gesture. Success is shown only after the action returns.

## Motion

One orchestrated moment: your card lands on the pitch.

| Element | Trigger | Start state | End state | Duration | Easing | Delay / stagger | Scroll range | Library | Reduced motion | Touch | Keyboard | RTL |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Your card (lift) | pointer moves 6 px while down, or Space | scale 1, rotate 0, `--j-shadow-card` | scale 1.08, rotate -4deg, `--j-shadow-lift` | `--dur-fast-2` | `--ease-standard` | none | none | CSS | shadow change only, no scale or rotation | same as pointer; page does not scroll while held | Space or Enter | none (not relevant, left to right only) |
| Open spot (target) | card centre within 46 px | open spot style | drop target style | `--dur-fast-1` | `--ease-standard` | none | none | CSS | same | same | arrow keys move the target | none |
| Your card (drop) | release over a target | pointer position | spot centre, scale 1, rotate 0 | spring: stiffness 300, damping 22, mass 1 | spring | none | none | Motion | appears in the spot | same | Space or Enter | none |
| Your card (saving) | drop finished | opacity 1 | opacity 0.55 | `--dur-mod-1` | `--ease-standard` | none | none | CSS | same | same | same | none |
| Gold sweep | action returns saved | band off the left edge of the card | band off the right edge | `--dur-slow-2` | linear | none | none | CSS pseudo element | no sweep | same | same | none |
| Spots left number | count changes | old number | new number, from 8 px above, opacity 0.2 to 1 | `--dur-mod-2` | `--ease-enter` | none | none | CSS | opacity fade, `--dur-mod-1` | same | same | none |
| Status chip | saved | hidden | visible | `--dur-mod-2` | `--ease-enter` | none | none | CSS | opacity fade, `--dur-mod-1` | same | same | none |
| Your card (return) | `spot_taken`, drop outside, Escape | current position | origin | `--dur-slow-1` | `--ease-expr-standard` | none | none | Motion | appears at origin | same | focus returns to the card | none |
| Other player's card (arrive) | fresh data after a live signal | opacity 0, scale 0.9 | opacity 1, scale 1 | `--dur-mod-2` | `--ease-expr-enter` | none | none | Motion | opacity fade, `--dur-mod-1` | none | none | none |
| Other player's card (leave) | fresh data after a live signal | opacity 1 | opacity 0 | `--dur-mod-1` | `--ease-expr-exit` | none | none | Motion | opacity fade, `--dur-mod-1` | none | none | none |
| All cards (formation change) | formation differs in fresh data | old spot | new spot | spring: stiffness 300, damping 30, mass 1 | spring | `--stagger-list`, total capped (see `tokens.css`) | none | Motion `layout` | cards appear at new spots | none | none | none |
| Full card (open) | tap or click a card | hidden | visible, one turn about the vertical axis | `--dur-slow-1` | `--ease-expr-standard` | none | none | Motion | opacity fade, `--dur-mod-1` | tap | Enter, Escape closes | none |

## Media

LCP element: the page title text on first load (no image is required to paint the page). The pitch is CSS.
- `player-photo-thumb`: on pitch cards, lazy, fixed size `44 x 33` (compact) or `54 x 40` (medium), figure stand-in until loaded.
- `player-photo-full`: on the full card, lazy on phone (sheet), eager for your own card on laptop.
- `logo-mark`: top bar, eager, `40 x 36`.

## Accessibility

- One `h1`: the game name. `h2`: "Playing {n} of {limit}".
- Landmarks: `header`, `nav` (labelled "Main"), `main`, pitch region labelled "Pitch", `aside` for the card and list.
- The pitch is a list of buttons in slot order: open spots ("Open Defender spot. Book it") and cards ("Aiman, Keeper"; yours: "Your card, Forward").
- A polite live region announces: saving, saved, spot taken, not saved, another player booked, formation changed.
- Dragging has two no drag paths: tap a spot then Book, and the Book a spot button (WCAG 2.5.7).
- Focus ring: `--j-focus`, visible on turf (3.59:1) and on panels (12.38:1).
- Targets: every spot, card and button is 44 or larger on its hit area.
- The tilt is decoration. Reading order and focus order ignore it.
- Colour is never the only signal: yours = white edge + "(you)" in the list; failed = edge + words + Retry.

## SEO (public page)

- Title: "{game name} · {weekday} {time} · 14 Jalur". Description: "{n} spots left. {price} per player at {field name}."
- H1: the game name. Share image belongs to feature 14.
- Player names shown to visitors follow the owner's choice (feature 23). Photos are not indexed until the owner decides.

## Open items

- `[FIELD NAME]`, `[GAMES]`: placeholders.
- `games.formation` column and the bench rule need confirming in the feature 6 or 7 spec.
- Check per project: drag accuracy on the tilted pitch; white labels on turf under the floodlight overlay; card names at 13 to 14 px in Big Shoulders Display on a real phone; share sheet support.
- Who sees photos and full names when not signed in.
