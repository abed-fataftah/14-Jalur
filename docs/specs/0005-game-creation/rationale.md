# 0005. Game creation and weekly games: rationale

## Context

Today the owner types the details of every game by hand into a chat post: the field, the time, the format, the price and how many can play. Most games repeat: an 11 vs 11 every Monday, a 9 vs 9 and a 5 vs 5 futsal at other places. He wants to set a game once and have it come back every week, and still be able to make a one off game, change one, or cancel when it rains.

The data model (spec 0002) already has `fields`, `games` and `spots`, and gives this feature the job of the function that creates and changes spots so that open spots always equal the player limit. It leaves out three things the approved design (`design-handoff/pages/game-form.md`, `games.md`, `game.md`, `decisions.md`) needs: a game name, the formation, and how a formation and a player limit turn into spot roles and bench spots. There is also no way to add a field, no rule for who may write games beyond the `games` power named in spec 0004, and no rule for what a cancel does before feature 11 (credits) exists.

Forces: business rules live in Postgres (spec 0001), so the spot layout and the booking safe reshape must hold there and not only in the screen. Money must never be rewritten silently (spec 0002), and feature 11 owns what an edit or a cancel means for people who paid. The pitch code (`src/lib/pitch/`) already draws slots in a fixed order, so the stored layout must match it. One person builds and runs the app, so every new moving part has to earn its place. The minute tick (`app.tick`, spec 0001) already exists for pure data work.

If this stays undecided, feature 6 would invent the name rule, the formation storage and the spot layout partway through the build, and feature 7 (booking) would build on top of guesses.

## Options considered

### Option 1: Single games only, weekly repeat stays in feature 14

Feature 6 makes, edits and cancels single games. The owner fills the form again each week until feature 14 adds templates.

**Pros**:
- The smallest build. No series table, no tick step.
- Feature 14 can design templates, the share image and price options together.

**Cons**:
- The owner retypes the same game every week for several slices, which is the exact chore the app is meant to remove.
- Feature 14 still needs a decision of its own, so the repeat could be a long way off.

### Option 2: Games with a weekly series, rules in Postgres

Add `games.name`, `formation`, `series_id` and `version`, a `game_series` table, one spot function, and a tick step that opens each series' next game when the latest one ends. Feature 14 keeps the share image, link preview and keeper price.

**Pros**:
- Matches how the club runs: set the Monday game once, it opens every week by itself.
- One function owns spots, so the limit rule and the "nobody loses their place" rule each live once, inside the database.
- Uses the minute tick that already exists. No new service.

**Cons**:
- More to build now: a table, a tick step, and "this game or every week" choices on edit and cancel.
- Moves part of feature 14 into feature 6, so the scope needs a pass.

### Option 3: Create the next N weeks at once

No series. The form can make the same game for the next 1 to 8 weeks in one save.

**Pros**:
- No series table, no tick step, simple to reason about.
- The owner sees every future week at once.

**Cons**:
- He has to remember to top it up, and the list fills with weeks ahead.
- Changing the time for all of them means editing each one. There is nothing that ties them together.

## Rationale

Option 2 is chosen because the repeat is the main job the owner hires this feature for, and the platform already has what it needs: the minute tick for pure data work, and Postgres functions for the rules. A series row plus one tick step is a small, boring addition. Option 3 looks simpler but moves the work to the owner (topping up, editing many rows), and Option 1 keeps the chore for months.

"Open the next game when the last one ends" keeps exactly one upcoming game per series. That keeps the list short and stops anyone booking weeks ahead, and the unique `(series_id, starts_at)` index makes the tick safe to run twice. Skipping past weeks after an outage keeps games in the past from ever being made.

The formation is stored as a required column with a shape check in Postgres, rather than optional, so there is one answer to "which formation is this game" and the spot layout can be checked against it. Spot roles are written by one SQL function that copies the slot order the pitch code already draws. "Positions matter" off writes `any` on every spot, so feature 7 reads one field (the role) to know who may take a spot. The reshape rule ("same role first, lowest slot on the same side, else the lowest free slot") is a simpler stand in for decisions.md's "closest spot". It needs no screen geometry in SQL, it gives the same answer every time, and nobody is ever dropped.

Who may write: the owner and helpers with `games`, because spec 0004 already made that power and already lets those helpers into `/admin`. Cancel only flips the status, so feature 11 can credit paid players from a complete record, and edits stop at kickoff, which keeps part charges and game closing in features 11 and 13. A stale save check (an integer `version`, not `updated_at`, whose microseconds a JavaScript date would lose on the round trip) stops the owner and a helper quietly undoing each other's change to a price or a time.

Fields are added in a small dialog inside the game form, so the owner can add a new venue without leaving the form, and a full fields list waits for feature 13 where it belongs with the other admin lists.

The list and game pages are public, read by server query functions with the caller, because a link pasted in a group chat must open for someone who is not signed in yet (feature 7 depends on this). They show no names, so nothing private leaks.

The auto name "Monday 11 vs 11" uses the words the club already uses, and a typed name (on the game, carried by its series) always wins.
