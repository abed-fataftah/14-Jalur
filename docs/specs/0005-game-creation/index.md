# 0005. Game creation and weekly games

**Date**: 2026-12-24
**Status**: In Progress

## Summary

The owner (or a helper he gave the `games` power) makes a game in about a minute: field, date, start, length, format, formation, spots, price, an optional field cost and an optional name. He can switch on "Repeat every week", and then the app opens next week's game by itself as soon as this week's one ends. Anyone with the link sees the upcoming games and each game's page with its pitch drawn to the format, signed in or not. Booking a spot is not here: that is feature 7, which builds on the pages this feature makes.

## Requirements

**User stories**:
- As the owner, I want to set up the Monday 11 vs 11 once and have it open every week, so that I stop typing the same post each week.
- As the owner, I want to make a one off game, change it, or cancel it when it rains, so that the app always shows the truth.
- As a helper with the games power, I want to make and change games for the owner, so that he does not have to.
- As a player or a visitor, I want to see the upcoming games with their format, time, place and price, and open one, so that I can pick the one I want.

**Acceptance criteria**:
- **AC-1**: The owner, or an active helper holding the `games` power, creates a game from `/admin/games/new` with: field, date, start (06:00 to 23:45 in 15 minute steps, club time), length (60, 90 or 120 minutes, default 90), players per side (5, 6, 7, 8, 9 or 11, default 7), formation (one of that format's presets, default the first), spots (default 2n), price per player (typed in ringgit, stored in sen, 0 is a free game), optional field cost (left empty it is stored empty, not 0), positions matter (default on) and an optional name (empty after trimming is stored empty). Price and field cost are at most RM 9,999.99. When the club has exactly one active field it is selected at the start. Date, start and price have no default. It saves one `games` row with status `open` and exactly `player_limit` open spots, and the screen then opens `/admin/games/[gameId]`.
- **AC-2**: Spots are laid out the same way the pitch code draws them (`src/lib/pitch/positions.ts`). Slots 1 to n are one side: slot 1 the keeper, then each line of the formation from the keeper outward, left to right. Slots n+1 to 2n are the same side mirrored. Slots above 2n are the bench. A line's role is `defender` for the first line, `forward` for the last, `midfielder` between, and `midfielder` when there is only one line. Bench spots are `any`. With positions matter off, every spot is `any`.
- **AC-3**: A save is refused, with nothing written, when: the start is not in the future (`start_in_past`), the formation does not fit the format (`invalid_formation`), spots are outside 2n to 3n (`invalid_spot_count`), the field is unknown, archived or in another club (`field_not_found`), the date or start is not a real date and time, the start is outside 06:00 to 23:45 or not on a 15 minute step, the length is not 60, 90 or 120, the format is not 5, 6, 7, 8, 9 or 11, a price or field cost is below zero or above RM 9,999.99, or the name is over 60 characters (`invalid_input`). Postgres checks every one of these itself, so a direct wrapper call is held to the same rules as the form. Zod catches the same cheap ones in the form first. The form shows each error under its field (by the map in Feature design, "Error to field") and moves focus to the first one. The club time zone is taken to have no daylight saving change (Asia/Kuala_Lumpur), so every local date and start names exactly one moment.
- **AC-4**: Every write carries a `request_id`. The form makes one id when it opens (and a new one only after a save succeeds), so a retry after a timeout reuses it. The same request sent twice returns the first stored result and makes one game, one field, one change or one cancel. A call that failed is not stored, so trying it again runs it again.
- **AC-5**: From the Field select, "Add a field" opens a dialog for a name (required, up to 60), an optional address and an optional map link (an `https` address). Saving creates the field and selects it in the form. A name already used by an active field of the club, ignoring case, is refused with `field_name_taken`.
- **AC-6**: Before kickoff, the owner or a `games` helper can edit every detail of an open game. A save sends the `version` the form loaded, and is refused with `game_changed` when someone saved in between. Edit and Cancel are hidden on the owner view once the start has passed. With active bookings: the format (players per side) is locked (`format_locked`, and the form shows "Players are booked. Cancel the game to change the format."), the formation can change and nobody loses their place, spots can not go below the booked count (`spots_below_booked`), and a price change leaves every existing charge as it was (this feature writes no charge, so the "later bookings pay the new price" half is checked in feature 7).
- **AC-7**: Every reshape moves people by one rule in Postgres, and nobody is ever dropped. Sides: slots 1 to n are side one, n+1 to 2n side two, above 2n the bench. Bookings are handled oldest first (`bookings.created_at`, then `id`), and each move goes only into a spot that is free at that moment, before any spot closes.
  - **Formation change**: a booking on the pitch whose slot keeps its role stays. Otherwise it moves to the free pitch spot with its old role and the lowest slot on its own side, else to the lowest numbered free pitch spot, else to the lowest free bench spot. Bench bookings stay where they are.
  - **Positions matter on or off**: every booking stays on its slot. Only the roles are written again.
  - **Fewer spots**: free spots above the new limit close, highest slot first. A booking on a closing spot moves to the lowest free bench spot that stays, else the lowest free pitch spot. The save is refused with `spots_below_booked` only when the active bookings outnumber the new limit.
  - **More spots**: closed spots reopen first, lowest slot first, then new ones are added.
  - **Both at once** (a formation and a spot count change in one save): the formation moves run first, then the spot count.
  - Open spots always equal `player_limit`.
- **AC-8**: The owner or a `games` helper cancels an open game before kickoff, after a confirm that names how many players are booked. The game becomes `cancelled`. Its bookings and charges do not change (feature 11 settles them). A cancelled game can not be edited, reopened or cancelled again (`game_not_open`). Edit and cancel after the start time are refused with `game_started`.
- **AC-9**: With "Repeat every week" on, saving a game also saves a weekly series: name, weekday and start time (club time, from the game's own date and start), length, field, format, formation, spots, price, field cost and positions matter. Once the series' latest game ends (start plus length, cancelled games included), the minute tick opens the next one at the first series weekday and start time after that end, copying the series' details and making its spots. It never opens a game whose start has passed: after an outage it skips to the next future week. A series never has two games at the same start, and it never has more than one game that has not ended yet.
- **AC-10**: Editing a game in a series asks "Only this game" or "This and every later week". The second also writes the new details to the series (the weekday follows the new date), so every game it opens later uses them. Cancelling a game in a series asks "Cancel only this week" (the series goes on) or "Cancel and stop the weekly game". The "Repeat every week" switch on the edit form stops a series (the current game stays) or starts a new series from a game whose series is missing or stopped (the game then points at the new series). The "Only this game / This and every later week" choice shows only when a detail other than the switch changed. "Only this game" never touches the series. With the switch turned off, stopping wins over `apply_to = series`. The owner view of a cancelled game whose series is running shows "Stop the weekly game" (`api.stop_series`), so a series can be stopped without waiting for the next game.
- **AC-11**: Anyone, signed in or not, sees `/`: the next game card (the soonest open game that has not ended), then "Coming up" with every other listed game, grouped by week (weeks start Monday, club time). The next game is not repeated under Coming up. An open game is listed until its start plus length, and from its start to its end it shows "On now" in place of the spots left. A cancelled one is listed (faded, the word Cancelled, its price, no spots left and no "You're in") until its start. Each card shows the name, the date and time in club time, the format as "{n} vs {n}", the price per player, and the spots left ("Full" at zero). A signed in player with an active booking sees "You're in". With no games it shows the empty state, and admins with the `games` power see "New game" there and above the list.
- **AC-12**: A game's name is the one the owner typed. With none, it is "{weekday} {n} vs {n}" in club time, for example "Monday 11 vs 11". The same name shows on the list, the game page, the owner view and the browser title.
- **AC-13**: Anyone, signed in or not, opens `/g/[gameId]` and sees the name, date, start, length, field (with its address and map link when set), price, spots left and a read only pitch drawn from the game's formation and spots, with the bench row for spots above 2n and the role labels hidden when positions matter is off. Taken spots show as taken with no names. A cancelled game shows "This game was cancelled." A game that does not exist, or a `gameId` that is not a valid id (checked with Zod before any read), shows the not found screen. A game that has started, ended or is `closed` shows the same page, read only. Admins with the `games` power see "Manage game".
- **AC-14**: `/admin/games/[gameId]` shows the owner or a `games` helper the game details, the flat pitch, the booked count, Copy link (the full `/g/[gameId]` address), Edit game and Cancel this game. A cancelled game shows the banner "This game is cancelled" with "View as player", plus "Stop the weekly game" when its series is running. A game whose start has passed is read only, with Edit and Cancel hidden. A signed out visitor on any admin game page goes to sign in and comes back (the existing admin gate). `/admin` gets a Games link that opens the games list.
- **AC-15**: A visitor calling a game or field write gets `not_signed_in`. A player, or a helper without `games`, gets `not_allowed`, and the admin game pages show the existing "Owners only" screen to them. Every wrapper checks `app.session_alive()` first.
- **AC-16**: The new and edit form follows `design-handoff/pages/game-form.md` at phone, tablet and laptop sizes: the preview pitch redraws as the format, formation, spots and positions matter change, changing the format resets the formation and spots, spots above 2n show as a bench row, the save shows success only after the server returns, a failed save says "We could not save the game. Nothing was changed. Try again.", and leaving with changes asks "Leave without saving?". Every screen in this feature works by touch, mouse, keyboard and screen reader (WCAG AA).
- **AC-17**: Every new error name is in `src/lib/errors.ts` with its message in `messages/en.json`, `pnpm db:types` shows no diff, `pnpm db:advisors` reports nothing, and the migration brings every existing game (the seed's included) into the new rules before the new checks are added: its player limit clamped into 2n to 3n, its formation filled, and its spots run through the reshape.

## Decision

**Chosen option**: Option 2: Games with a weekly series, rules in Postgres.

Add `games.name`, `games.formation`, `games.series_id` and `games.version`, a new `game_series` table, and one Postgres function that lays out and reshapes spots. Writes go through `api` wrappers with the `games` power, the minute tick opens each series' next game, and players see read only list and game pages.

**Implementation skills**: `supabase-postgres-best-practices` (`supabase/agent-skills`, `.claude/skills/supabase-postgres-best-practices/`) · `supabase` (`supabase/agent-skills`, `.claude/skills/supabase/`) · `shadcn` (`shadcn-ui/ui`, `.claude/skills/shadcn/`) · `vercel-react-best-practices` (`vercel-labs/agent-skills`, `.claude/skills/vercel-react-best-practices/`)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

### Data model sketch

**`game_series`** (new)

| Column | Type | Rule |
|---|---|---|
| `id` | `uuid` | primary key |
| `club_id` | `uuid` | required, references `clubs` |
| `name` | `text` | optional, 1 to 60 characters after trimming |
| `field_id` | `uuid` | required, references `fields` |
| `weekday` | `smallint` | required, 1 (Monday) to 7 (Sunday), club time |
| `start_time` | `time` | required, club time, minutes a multiple of 15 |
| `duration_minutes` | `integer` | required, 60, 90 or 120 |
| `players_per_side` | `integer` | required, 3 to 11 |
| `formation` | `text` | required, `app.formation_valid(formation, players_per_side)` |
| `player_limit` | `integer` | required, between `2 * players_per_side` and `3 * players_per_side` |
| `price_sen` | `integer` | required, zero or more |
| `field_cost_sen` | `integer` | optional, zero or more |
| `positions_matter` | `boolean` | required |
| `stopped_at` | `timestamptz` | optional. Set means it no longer repeats |
| `created_at` | `timestamptz` | default `now()` |

Index: `(club_id)`, and `(club_id) where stopped_at is null` for the tick. Row level security on, all access revoked from `anon` and `authenticated` (spec 0001).

**`games`** (add only)

| Column | Type | Rule |
|---|---|---|
| `name` | `text` | optional, 1 to 60 characters after trimming |
| `formation` | `text` | required, `app.formation_valid(formation, players_per_side)`. The migration fills existing rows with `app.default_formation(players_per_side)` before setting it required |
| `series_id` | `uuid` | optional, references `game_series` |
| `version` | `integer` | required, default 1. Raised by one only by `app.update_game` and `app.cancel_game`. Feature 7's bookings never touch it, so a booking never makes an edit stale |

New checks: `player_limit between 2 * players_per_side and 3 * players_per_side`. The migration first fixes existing rows: `formation = app.default_formation(players_per_side)`, `player_limit` clamped into the range, then `app.reshape_spots` for each game, and only then adds the checks and sets `formation` required. New unique index: `(series_id, starts_at) where series_id is not null`. New index: `(series_id)`.

**`spots`, `fields`**: no change. `fields` gains rows only through `app.add_field`.

**Relationships**: `fields` 1:N `games`, `fields` 1:N `game_series`, `game_series` 1:N `games`, `games` 1:N `spots`, `clubs` 1:N `game_series`. No new column points at `people`, so the repoint list in `app.merge_people` and `app.undo_merge` does not change.

**Pure helpers in Postgres** (`immutable`, no grant):
- `app.formation_valid(formation text, players_per_side int) → boolean`: the same rule as `parseFormation` in `src/lib/pitch/formations.ts`. Two to four lines of one to five players, adding up to `players_per_side − 1`.
- `app.default_formation(players_per_side int) → text`: the first preset of `FORMATION_PRESETS` for 5, 6, 7, 8, 9 and 11, else the lines of `generatedLines`, joined by `-`.
- `app.spot_roles(players_per_side int, formation text, player_limit int, positions_matter bool) → table (slot_no int, role text)`: the layout of AC-2.

### State transitions

- **Game**: `open` to `cancelled` (this feature, before kickoff) or to `closed` (feature 13). Neither goes back (spec 0002).
- **Spot**: `open` to `closed` and back, only through `app.reshape_spots`.
- **Series**: running (`stopped_at` empty) to stopped. A stopped series never runs again. Turning repeat back on makes a new series.

### API surface

**Server Actions** (`src/features/games/actions.ts`). Each checks input with Zod (`src/features/games/schemas.ts`) and calls one `api` wrapper with the form's `request_id` (made when the form opens, replaced only after a success, AC-4). The action passes the date and start as club local text. Postgres turns them into `starts_at` with the club row's `time_zone`.

| Action | Wrapper | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `createGame` | `api.create_game(request_id, field_id, local_date, local_start, duration_minutes, players_per_side, formation, player_limit, price_sen, field_cost_sen, positions_matter, name, repeat_weekly)` | all required except `field_cost_sen`, `name` | `game_id`, `series_id` | owner, or helper with `games` | `not_allowed`, `field_not_found`, `start_in_past`, `invalid_formation`, `invalid_spot_count`, `invalid_input` |
| `updateGame` | `api.update_game(request_id, game_id, expected_version, …the create fields…, apply_to, repeat_weekly)` | `apply_to` is `this` or `series` (only `this` when the game has no running series) | `game_id`, `version` | owner, or helper with `games` | the create errors, plus `game_not_found`, `game_changed`, `game_started`, `game_not_open`, `format_locked`, `spots_below_booked` |
| `cancelGame` | `api.cancel_game(request_id, game_id, stop_series)` | `stop_series` boolean | `game_id` | owner, or helper with `games` | `not_allowed`, `game_not_found`, `game_started`, `game_not_open` |
| `stopSeries` | `api.stop_series(request_id, game_id)` | `game_id` of any game in the series | `series_id` | owner, or helper with `games` | `not_allowed`, `game_not_found`, `series_not_running` |
| `addField` | `api.add_field(request_id, name, address, map_url)` | `name` req, `address` and `map_url` opt | `field_id`, `name` | owner, or helper with `games` | `not_allowed`, `field_name_taken`, `invalid_input` |

Every wrapper is `security invoker`, granted to `authenticated` only, raises `not_signed_in` when `app.session_alive()` is false, builds the person actor, and calls its `app` function.

**`app` rule functions** (`security definer`, actor first, request safe through `app.find_request` and `app.save_request` as in spec 0002):
- `app.add_field`: club = the actor's member club. `require_power(actor, club, 'games', null)`. Trims the name, inserts, maps the unique index clash to `field_name_taken`.
- `app.create_game`: club = the field's club (a field outside the actor's club, or archived, is `field_not_found`). `require_power(actor, club, 'games', null)`. Builds `starts_at` from `local_date + local_start` at the club's `time_zone`, refuses `start_in_past`, validates the formation and the spot range, inserts the game, calls `app.reshape_spots`, and with `repeat_weekly` inserts the series (weekday and start time from the local date and start) and sets `games.series_id`.
- **Lock order** (the same in update, cancel, stop and the tick, so they can never block each other): first the series row `for update` when the game has one, then the game row `for update`, then its spots and bookings.
- **Input checks in Postgres** (`app.check_game_input`, shared by create and update): `local_date` and `local_start` parse, the start is 06:00 to 23:45 on a 15 minute step, the length is 60, 90 or 120, the format is 5, 6, 7, 8, 9 or 11, prices are 0 to 999999 sen, the trimmed name is 1 to 60 or empty (stored empty), the formation is valid and the spots are in range. Each failure raises the AC-3 error.
- `app.update_game`: takes the locks. Refuses in this order: `game_not_found`, `not_allowed`, `game_not_open`, `game_started` (the stored start has passed), `game_changed` (`version` differs), then the input checks on the new values, `format_locked` (players per side changed with an active booking). Writes the game, calls `app.reshape_spots`, raises `version` by one. With `apply_to = series`, writes the same values to the running series. `repeat_weekly` off with a running series sets `stopped_at`. On with none makes a new series from the saved game. Sends the `game:<id>` signal.
- `app.cancel_game`: takes the locks, refuses `game_not_found`, `not_allowed`, `game_not_open`, `game_started`. Sets `status = 'cancelled'` and raises `version`. With `stop_series` and a running series, sets `stopped_at`. Sends the `game:<id>` signal.
- `app.stop_series`: takes the locks, refuses `game_not_found`, `not_allowed`, `series_not_running`. Sets `stopped_at`. Works on any game of the series, cancelled ones included.
- `app.reshape_spots(game_id)` (no grant, called only by the functions above and the tick): takes the old roles and the new `app.spot_roles`, then: refuses `spots_below_booked` when the active bookings outnumber the new limit, runs the AC-7 moves (formation moves first, then moves off closing spots, each into a spot free at that moment so the one active booking per spot index never clashes), writes each slot 1 to `player_limit` as `open` with its new role (inserting missing slots), and closes every slot above it. A booked spot is never closed. With only positions matter changed, it skips the moves.
- `app.open_series_games()` (no grant): called by `app.tick` every minute with a system actor. For each running series, takes the series row `for update skip locked` and checks `stopped_at` again under the lock. When it has no game whose start plus length is still ahead, finds the latest game, works out the first series weekday and start time in club time after that game's end and after `now()`, and inserts the game from the series values with `on conflict (series_id, starts_at) do nothing returning id`. Only when a row came back does it call `app.reshape_spots`. Each series runs in its own sub block: a failure raises a Postgres `warning` with the series id and the error (seen in the database logs, as the tick's jobs step does) and the others still open. The failed series stays running and is tried again next minute. `app.tick` is replaced to call it after the database jobs step.

**Live signal**: update and cancel send one Broadcast on the private topic `game:<id>` with no data (spec 0001), so feature 7's open pages refresh. Nothing listens yet in this feature.

**Query functions** (`src/features/games/queries.ts`, Server Components, server only client, caller first, no shared cache):
- `listUpcomingGames(caller)`: club from `DEFAULT_CLUB_ID`. Games with `status = 'open'` and start plus length after now, or `status = 'cancelled'` and start after now, soonest first, with field name, open spot count, active booking count, and for a person caller whether they hold an active booking on their own `person_id` (bookings for guests are feature 12). No row cap: one club with one upcoming game per series keeps the list small. Returns plain data, names built by `gameName()`.
- `getGame(caller, gameId)`: the game, its field, its open spots (slot, role) and which are taken, `undefined` when not found.
- `getGameForEdit(caller, gameId)`: for admins: everything `getGame` returns plus `version`, `field_cost_sen`, the series (and whether it is running), and the active booking count. `undefined` for anyone without `games`.
- `listFields(caller)`: the club's active fields by name, for admins.

**Pure helpers** (`src/lib/`):
- `gameName({ name, startsAt, playersPerSide }, timeZone, t)`: the typed name, else `games.autoName` "{weekday} {n} vs {n}" with the weekday in club time (AC-12).
- `weekStart(startsAt, timeZone)`: the Monday of the week in club time, for the "Week of" labels.
- `spotRoles(playersPerSide, formation, playerLimit, positionsMatter)` in `src/lib/pitch/`: the TS twin of `app.spot_roles`, used by the form preview. A unit test checks the two agree for every preset and spot count.

**Screens**:
- `/` (games list): `design-handoff/pages/games.md`. The format text is "{n} vs {n}" (`games.format`), not "{n} a side", to match how the club talks and the auto name.
- `/g/[gameId]` (game page, read only): `design-handoff/pages/game.md`, title block, tiles, the flat or tilted pitch per its sizes, the bench row, with the Book action, the player list and live updates left to feature 7. Title meta per its SEO section.
- `/admin/games/new` and `/admin/games/[gameId]/edit`: `design-handoff/pages/game-form.md`, plus the name field (top, help "Leave empty to use Monday 11 vs 11"), the field cost box (after price, help "What you pay for the field. Only admins see it."), the "Repeat every week" switch (after positions matter), the "Add a field" dialog, and on save of a series game the "Only this game / This and every later week" choice in an `AlertDialog`.
- `/admin/games/[gameId]` (owner view, slim): `design-handoff/pages/owner-game.md` title row, the flat pitch, the fill panel with the booked count, Copy link, Edit game, Cancel this game with its dialog and, for a series game, the two cancel choices. The players list tools (add walk up, move, remove) and the live listen are feature 7.
- `/admin`: a Games link to `/`.
- The admin gate (`src/lib/auth/admin-gate.ts`) admits the game pages for the owner and helpers with `games`.

### Error to field

| Error | Shown under |
|---|---|
| `start_in_past`, `game_started` | Date and Start |
| `field_not_found` | Field |
| `invalid_formation` | Formation |
| `invalid_spot_count`, `spots_below_booked` | Spots |
| `format_locked` | Players per side |
| `field_name_taken` | the Add a field dialog's Name |
| `invalid_input` | the field Zod names. From the server (a direct call slipped past Zod), the save failed message |
| `game_changed` | above the buttons: "Someone else changed this game. Reload to see it." with a Reload button |
| `game_not_open`, `not_allowed`, anything else | above the buttons, the save failed message |

### New copy

Strings not in the handoff are drafted by `/develop` in the handoff's voice, in `messages/en.json`, and listed as drafted for the owner to edit: `games.autoName`, `games.format` ("{n} vs {n}"), `games.onNow`, `gameForm.name` and its help, `gameForm.fieldCost` and its help, `gameForm.repeat` and its help, `gameForm.addField` with the dialog's title, labels and buttons, `gameForm.applyTo` title, body and the two choices, `gameForm.err.changed`, `gameForm.err.startStep`, `gameForm.err.maxMoney`, `ownerGame.copied`, `ownerGame.cancel.thisWeek`, `ownerGame.cancel.stopSeries`, `ownerGame.stopSeries` with its confirm, `ownerGame.manage`, `admin.home.games`, and one `errors.*` message per new error name.

### Value sourcing

| Action | Value produced / displayed | Source |
|---|---|---|
| create, update | `starts_at` | input `local_date` and `local_start`, read at `clubs.time_zone` inside Postgres |
| create, update | `start_in_past`, `game_started` | `starts_at` against the database `now()` |
| create, update | spot roles and slots | `app.spot_roles(players_per_side, formation, player_limit, positions_matter)` |
| create, update | `club_id` | the field's club (create), the game's club (update, cancel), the actor's member club (add field) |
| create, update | series `weekday`, `start_time` | the game's `local_date` and `local_start` in club time |
| create | `price_sen`, `field_cost_sen` | ringgit typed in the form, turned into whole sen in the action by a new pure `ringgitToSen` in `src/lib/money.ts` (exact decimal parsing, no floating point: accepts `10`, `10.5` and `10.50`, refuses commas, `RM`, more than 2 decimals and anything above 9999.99, with `invalid_input`) |
| tick | next game `starts_at` | series `weekday` and `start_time` at `clubs.time_zone`, the first after the latest game's `starts_at + duration_minutes` and after `now()` |
| tick | next game details | the series row |
| list, game page | game name | `games.name`, else weekday of `starts_at` in `getClubSettings().timeZone` plus `players_per_side` (`gameName`) |
| list, game page | date, time, week label | `starts_at` in `getClubSettings().timeZone` |
| list, game page | spots left, Full | count of `spots` with `status = 'open'` minus active `bookings` of the game |
| list | "You're in" | an active booking whose `person_id` is the caller's person |
| list, game page | price | `games.price_sen` through `formatMoney()` |
| list | what is listed | `status`, `starts_at`, `duration_minutes` against now (AC-11) |
| game page | pitch layout | `games.formation`, `players_per_side`, `player_limit` through `resolveLines` and `spotPositions` (two sides). Roles from `spots.role` |
| game page | taken spots | active `bookings.spot_id` |
| game page | field details | `fields.name`, `address`, `map_url` |
| owner view | booked count, cancel dialog `{n}` | count of active bookings |
| owner view | Copy link | `NEXT_PUBLIC_SITE_URL` plus `/g/[gameId]` |
| form | formation chips | `FORMATION_PRESETS[players_per_side]` |
| form | spots default, `{2n}` help, bench row | `2 * players_per_side`, spots above it |
| form | `format_locked` note, spots floor | active booking count from `getGameForEdit` |
| form | `expected_version` | `games.version` from `getGameForEdit` |
| form | `request_id` | `crypto.randomUUID()` when the form mounts, again after a success |
| form | field preselected | `listFields` returning exactly one field |
| list | "On now" | `starts_at` at or before now, start plus length after now |
| owner view | "Stop the weekly game" shown | game `cancelled` and its series running |
| form | Field list | `listFields` |
| form | "Repeat every week" shown on | the game's series is running |
| form | admin buttons on list and game page | `caller` role and powers from `getCaller()` |

### Key invariants

- Open spots of a game always equal `player_limit` (spec 0002). Only `app.reshape_spots` writes spots.
- `player_limit` is between `2 * players_per_side` and `3 * players_per_side`, on `games` and `game_series` (check constraints).
- `formation` always fits `players_per_side` (check constraints through `app.formation_valid`).
- A booked spot is never closed, and a booking never loses its place through an edit.
- A series has at most one game per start (unique index) and at most one game that has not ended (the tick's rule, under a lock per series).
- `app.spot_roles` and `spotRoles` agree (unit test), and both agree with `spotPositions` on which slots are on the pitch and which on the bench.
- Cancelling changes `games.status` only. No booking, charge or payment row is touched.
- A cancelled or closed game is never changed by this feature again.

### Security model

- Writes: only through the five `api` wrappers, granted to `authenticated`, each checking `app.session_alive()`. The `app` function calls `app.require_power(actor, club, 'games', null)`. The owner passes, an active helper passes while the power is live, everyone else gets `not_allowed` (spec 0004).
- Reads: the list and game page are public by design (feature 7 needs it). The query functions read through the server only client and return no names, phones or money other than the price. `field_cost_sen` is returned only by `getGameForEdit` to callers holding `games`.
- The browser never reads a table, and nothing is granted to `anon`. The tick functions have no grant.
- No regulated data here. Field cost is the club's own money and is admin only.
- Map links: only `https` addresses are accepted (Zod and a check in `app.add_field`), opened with `rel="noopener noreferrer"`.

### Configuration required

None new. `NEXT_PUBLIC_SITE_URL` (already set) builds the Copy link address.

### Critical test scenarios

- Happy path: a `games` helper creates a 7 vs 7, 2-3-1, 16 spots game, sees 14 pitch spots with the AC-2 roles and 2 `any` bench spots, opens `/g/[gameId]` signed out and sees "16 spots left", verifies **AC-1**, **AC-2**, **AC-13**
- Weekly: a series game ends, the next tick opens exactly one game a week later at the series time. Run the tick twice: still one. Stop the clock for three weeks: only the next future week opens, verifies **AC-9**
- Series edit: change price with "This and every later week", then let the tick open the next game: it has the new price. "Only this game" leaves the series alone, verifies **AC-10**
- Lock order: an edit with "This and every later week" and a tick run at the same moment both finish, no deadlock, and a series stopped while the tick waits opens nothing, verifies **AC-9**, **AC-10**
- Concurrency: two saves with the same `expected_version`: one saves, the other gets `game_changed`. Two creates with one `request_id`: one game, verifies **AC-4**, **AC-6**
- Reshape: bookings on slots 3 and 6 of a 2-3-1, switch to 3-2-1: the bookings follow AC-7 and nobody is dropped. Slots 3 and 4 trading roles, both booked: both end on a spot with their old role. Lower 21 to 15 spots with two bench bookings on 20 and 21: both move to 15 and 16. Lower 16 to 14 with bench bookings on 15 and 16 and free pitch spots: both move onto the pitch. Positions matter off then on with bookings: nobody moves, verifies **AC-7**
- Refusals: start in the past, 4-4-2 on 7 a side, 13 spots on 7 a side, a direct wrapper call with a 100 minute length or a 21:10 start, RM 10,000 price, format change with a booking, edit after kickoff, cancel twice, verifies **AC-3**, **AC-6**, **AC-8**
- Cancel: cancelling a game with a booking and a charge leaves both rows exactly as they were, verifies **AC-8**
- Auth/permission: a visitor gets `not_signed_in`, a player and a helper without `games` get `not_allowed` on all five wrappers, and the admin game pages show "Owners only", verifies **AC-15**
- Parity: `app.spot_roles` equals `spotRoles` for every preset and every spot count from 2n to 3n, positions matter on and off, verifies **AC-2**

## Build plan

Tracer Bullet: first one thin real thread from the form to a game on the list and its page, through the migration, the spot function, one wrapper, one action and three screens. Then each strand is thickened: edit, cancel, the weekly series, and the surface close.

1. **Thread: create a game and see it.** Migration `game_creation` with the whole target: `game_series`, the four `games` columns, the backfill of `formation`, the new checks and indexes, `app.formation_valid`, `app.default_formation`, `app.spot_roles`, `app.check_game_input`, `app.reshape_spots`, `app.add_field`, `app.create_game` with their wrappers (series insert included, used in task 4), and the fix up of existing games before the checks. Run `pnpm db:types`. Seed gets a formation. `ringgitToSen`. `spotRoles` with its parity test, `gameName`, `weekStart`. `createGame` and `addField` actions with Zod schemas. `listUpcomingGames`, `getGame`, `listFields`. The new game form (all fields, preview, Add a field dialog) at `/admin/games/new`, the games list at `/`, the read only game page at `/g/[gameId]`, the admin gate for game pages, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-11**, **AC-12**, **AC-13**
2. **Thicken: edit.** `app.update_game` and its wrapper (stale check, format lock, reshape with booking moves, series write), `getGameForEdit`, `updateGame`, the edit form with the locked format note, the spots floor and the leave confirm, the owner view `/admin/games/[gameId]` with Copy link and Edit, the `game:<id>` signal on update, satisfies **AC-6**, **AC-7**, **AC-14**, **AC-16**
3. **Thicken: cancel.** `app.cancel_game` and its wrapper, `cancelGame`, the cancel dialog with the booked count, the cancelled states on the list, the game page and the owner view, satisfies **AC-8**, **AC-14**
4. **Thicken: weekly series.** The "Repeat every week" switch on create and edit, `app.open_series_games`, `app.tick` replaced to call it, the lock order in every function, the "Only this game / This and every later week" choice on save, the two cancel choices for a series game, `app.stop_series` with its wrapper and `stopSeries`, stopping and starting a series, satisfies **AC-9**, **AC-10**
5. **Close the surface.** New error names in `src/lib/errors.ts` and `messages/en.json`, the new `trackEvent` names, name only with no data as today (`game_created`, `game_updated`, `game_cancelled`, `field_added` after each action succeeds, and `game_opened` when a list card is tapped, per `games.md`), grants and revokes checked, `pnpm db:advisors` clean, `pnpm db:types` with no diff, the Games link on `/admin`, and an accessibility and size sweep of every new screen, satisfies **AC-15**, **AC-16**, **AC-17**

## Consequences

**Positive**:
- The weekly game takes no work from the owner after the first setup, which is how the club actually runs.
- One function owns spots, so the "open spots equal the limit" rule and the "nobody loses their place" rule each live in one place.
- Feature 7 starts from real game pages, a real spot layout and a live signal already sent.

**Negative / tradeoffs**:
- Feature 14 loses its main job. The weekly repeat now lives here, and feature 14 keeps the share image, link preview and keeper price. Its scope text needs a pass.
- The spot layout rule lives twice (SQL for the data, TS for the preview). A parity test holds them together, but a new formation rule must change both.
- "Lowest slot of the same role on the same side" is a simpler stand in for decisions.md's "closest spot". On a big formation change a player can land further away than a person would put them.
- A one off moved game (for example this week on Sunday instead of Monday) can make the tick open the regular Monday game the next day. The owner can cancel it. This is rare enough not to model a "skipped week".
- A price change does not touch existing charges until feature 11 adds the owe or credit choice. Before then, players who booked early pay the old price.
- Known gap: nothing stops two games at the same field and time (two creates, or two series). The owner sees both on the list and cancels one.
- Known gap: an "Only this game" move forward past the next series slot can leave two upcoming games in one week. Cancel is the fix.
- A cancelled week hides next week's game until the cancelled game's end time, because the tick waits for the latest game to end. Expected, but worth saying to the owner.
- People moved by a formation change are not told, and the move is not recorded, until features 9 and 26.

**Neutral**:
- `games.formation` is now required, not optional as decisions.md suggested. `resolveLines` keeps its fallback for safety.
- The handoff copy "{n} a side" changes to "{n} vs {n}" on the list and the game page.
- A new `app.tick` version replaces the foundation one. It must keep every step it had.

## Follow-up

- [ ] `/scope`: feature 14's text still claims the weekly repeat. Trim it to the share image, link preview and keeper price, and point it at this spec.
- [ ] Feature 7: check that a booking made after a price change is charged the new price (AC-6's second half), and that bookings never raise `games.version`.
- [ ] Feature 7: draw booked players' cards (names) on `/g/[gameId]`, add Book, the player list and the live listen. The sign in top bar can now show the game's name (spec 0004 Follow-up).
- [ ] Feature 9: tell booked players when a game is changed, moved by a formation change or cancelled (decisions.md open question). Tell regulars when the next weekly game opens.
- [ ] Feature 11: what a price, time, field or spot change means for people already booked, and credits on cancel. Both are left untouched here on purpose.
- [ ] Feature 13: a fields list (rename, archive) and an admin games list with past games.
- [ ] Feature 26: record game creates, edits and cancels in the activity record.
- [ ] Owner check: confirm the start time window (06:00 to 23:45), the length options (60, 90, 120) and the week starting Monday.
