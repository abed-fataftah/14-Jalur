# Team lineup (accepted extra, built in a later slice)

Route: proposed `/fixtures/[fixtureId]/lineup` (to be set in the fixtures feature spec)
Purpose: show the club's one team for a league or club game, on a vertical pitch, with kit cards
Primary action: owner: pick the formation and place players | players: view only
Source: the user's request ("for the team, show the picture but with the kit card"; one-team vertical lineup accepted with "ok done"). Not part of slice 1. This file fixes the look so the later slice does not have to guess.
Boards: `boards/team-lineup/team-lineup-1440.dc.html`, `boards/team-lineup/team-lineup-390.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (drafted)

`lineup.title` Lineup · `lineup.formation` Formation · `lineup.squad` Squad · `lineup.bench` Bench · availability: `lineup.starting` Starting, `lineup.onBench` Bench, `lineup.noAnswer` No answer, `lineup.out` Can not play. Opponent, date and field are placeholders: `[OPPONENT]`, `[DATE]`, `[FIELD NAME]`.

## Layout

1024 and up: left column with a short batik band, title, meta, formation chips (4-4-2, 4-3-3, 4-2-3-1, 3-5-2 for 11 a side), squad list in two columns. Right: flat pitch `440 x 680`, mode `one-team` (keeper at the bottom, attack at the top, one penalty box and the halfway arc), bench row under it.
Under 768: title, chips (wrap), pitch `358 x 600`, bench row, squad list.

## Components

`Pitch` mode `one-team`; `PlayerCard` kit skin (white kit card with batik shoulders, photo, name in `--j-kit-ink`), medium on laptop, compact on phone. Availability chips use icon and word: ✓ Starting, ▲ Bench, ? No answer, ✕ Can not play.

## Data

Needs a fixtures table and an availability answer per player; neither exists in spec 0002. To be designed in that feature's spec. Card skin follows the screen (kit here, gold in social games), not the person.

## States, interactions, motion

Owner: drag a squad row or bench card onto a spot, or use "Place" in the row (same non-drag rule as elsewhere). Formation change moves cards with the layout spring. Players: read only. Full state tables belong to the later slice.

## Open items

Real batik art; fixtures data model; who may see the lineup before match day.

## Media

LCP element: the page title text. `player-photo-thumb` on cards, lazy. `batik-pattern` and `kit-card-art` (stand-ins).

Empty state (no lineup set): the pitch with open outlines and the line "The lineup is not set yet." Error state: the shared error panel with Try again. Both are drafted here and confirmed in the later slice.
