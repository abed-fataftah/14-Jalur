# 14 Jalur design decisions

Updated: 2026-12-21. Source of truth for the design run. Maps to scope feature 4 (Design system & UI foundation) and prepares slice 1 screens.

## Stage status

| Stage | Status |
|---|---|
| 0 to 11 | approved (pages approved on stand-ins) |
| 12 Prototype | built 2026-12-22: `boards/prototype/main-flow-390.html`; not yet run with test users |
| 13 Handoff | package written 2026-12-22 |

## Settings

- Tier: Client (2 direction rounds, 2 edit rounds per page).
- Motion level: Polished, focused. The pitch and the player card carry the signature motion. All other screens (lists, forms, admin, money) stay at the Standard calm ceiling. Chosen by the designer after the user said "amazing, wow, nice and easy to use". User may revise at Stage 8.

## From the project files (not asked again)

- Product: phone first web app for the 14 Jalur football club, Petaling, Malaysia.
- Users: players (book and pay), owner and helpers (run games, money, team), visitors (see the pitch without signing in).
- Stack: Next.js 16 App Router, Tailwind CSS, shadcn/ui, next-intl. No visible text inside components; all strings in `messages/en.json`.
- Languages: English now, Malay later. Both left to right.
- Devices: phone first, must work at phone, tablet and laptop widths. Touch, mouse, keyboard and screen reader.
- Signature pieces: the pitch and the player card.
- Constraints: weak signal at the field (game day mode), success shown only after a save returns, live seat updates by refresh after a signal (1.5 s wait), money shown only through `formatMoney`.

## Discovery answers

| Fact | Answer |
|---|---|
| Screens in this run | Foundation + slice 1: design system, pitch, player card, games list, game page, sign in, create game, owner list |
| Existing branding | A logo or crest, and club colours or a jersey. Files not yet received |
| Feeling | Football game style (collectible player cards, squad screen) + match night energy (dark, bold, floodlit) |
| References liked or disliked | None. The user has not seen similar apps. Research supplies them |
| Main result | Games fill without texting the owner |
| How it is counted | Bookings per game, and time for a game to fill |
| Content | Designer drafts all screen text in English for the user to edit. Players add their own photos. No field photos in slice 1 |
| Paid resources | Open. The user wants to see free and paid options side by side, and accepts a higher cost |
| Competitors | Not named by the user. Found in Stage 2 |
| Theme | Leaning dark (match night). Decided at Stage 7 |

## Brand assets received (2026-12-21), "from brief"

Files: logo mark, team photo at a night game, black kit mockup, red kit mockup. The user states the white kit (seen in the team photo) is the main kit. No clean file of the white kit yet.

Device priority, from the user: desktop and phone are equal. Every screen is designed and shown at both widths (tablet checked too, per scope). This replaces "phone first" as a design priority; the code can still be written mobile first.

Read-back (waiting for the user to confirm):
- Logo: a white, sharp, angular monogram inside a downward triangle with one round dot, on black. One colour, no gradients.
- Kits: batik flower pattern on shoulders and sleeves (red, orange, yellow, navy, white), a tone on tone tiger stripe on the body, navy collar and cuffs, thin vertical pinstripes, Malaysian flag stripes on the cuffs.
- Wordmark: "14" in red, "JALUR" in navy, bold, wide, slanted forward, white outline on the red kit.
- Photo: floodlit artificial pitch at night, strong white lights with glow, dark sky, bright green turf.
- Common thread: black base, Malaysian flag colours as accents, batik as the one decorative pattern, night football under lights.

Colours sampled by code from the JPEG mockups (approximate, compressed images; exact values still need the source file or codes from the kit maker):

| Role candidate | Sampled | Where from |
|---|---|---|
| Ink black | #0E0F0F | black kit body, logo background |
| Kit white | #FEFEFE | logo mark, main kit body |
| Jalur red | #B11B20 | red kit body, "14" in the wordmark |
| Deep red | #7F181B | red kit tiger stripe |
| Jalur navy | #181647 | wordmark "JALUR", collar and cuffs |
| Batik yellow | #F4C942 | batik flowers, flag moon and star |
| Batik orange | #D25B4D | batik flowers |
| Turf green | #658637 | pitch in the team photo |
| Night sky | #464D5C | sky in the team photo |

Not computed yet: contrast pairs (done at Stage 7 on final values).

## Brand brief (approved 2026-12-21)

1. Audience: social and squad footballers in Petaling who book weekly games on their phones, and the owner who runs it all.
2. Promise: see the pitch, pick your spot, you're in. No texting.
3. Voice: direct, sporty, friendly.
4. Not: a banking app, a booking form, or a childish cartoon.

## Open items

- A clean mockup of the white main kit (only seen in the team photo). The white card is marked "re-check" until it arrives.
- Exact colour codes or source file from the kit maker. Current values are sampled from JPEGs.
- A vector or large version of the logo mark (the upload is 180 px wide).
- The player card must not show a rating number: levels are admin only (scope feature 15).
- Full list of open items: `handoff.md` section 13.

## Assumptions

- None yet.

## Change requests

- None.

## Design directions, round 1 (2026-12-22)

Canvas: https://claude.ai/artifact/P5LqEwsQv3Le4HPnLaipuT. Source copies in `boards/round-1/`.

| | Name | Idea | Fonts shown (free) | Paid option named, not shown |
|---|---|---|---|---|
| A | Floodlit | Near-black app, realistic turf under floodlights, white kit cards with a batik band, red action | Barlow Condensed, Barlow | Druk Condensed |
| B | Squad card | Deep navy, pitch as a tactics board, cut-corner trading cards, yellow action | Kanit italic, Manrope | Monument Extended |
| C | Kit white | Light theme from the main kit, flat green pitch, round badges, batik header band, red action | Archivo Expanded, DM Sans | GT America Extended |

Designer's recommendation: A.

Default-look check: A is a near-black background with strong accents. Kept, from brief (logo on black, black kit, "match night energy"). No cream and serif, no italic accent word, no fade-up on every section. Role tags (GK, DEF, MID, FWD) are short capitals by football convention.

Stand-ins on all boards: batik and tiger stripe drawn in CSS, not the real kit art. Sample data: player names, date, price (RM 15.00 is the test value from spec 0002). `[FIELD NAME]` is a placeholder.

Paid resources: paid fonts cannot be loaded into the boards without a licence, so they are named only. Prices not checked.

Checked once by looking at the rendered boards: fixed two forward spots that overlapped a midfielder, and trimmed empty space. Not re-rendered after the fix.

## Design directions, round 2 (2026-12-22)

User feedback on round 1: A is better than B. Wants "real cards, gold cards like FIFA lineups", with players uploading their own photo.

Board A2 (Floodlit, gold cards), copy in `boards/round-2/`:
- A's night pitch and layout, unchanged.
- An original gold card for every player: crest shape taken from the club logo's downward triangle, photo, name, position, games played. Not a copy of any game's card design.
- No rating number on the card (skill levels are admin only, scope feature 15). Games played takes the "stat" place.
- Two card sizes: a compact card on the pitch (photo + name, position on laptop), and the full card on the Me page and when a card is opened.
- "Your" card carries a white edge.
- Option shown for the owner: earned tiers (bronze, silver, gold by games played). Threshold is `[OWNER SETS]`.
- Motion idea: a band of light sweeps across the gold when a card lands; the card turns to show its back when opened.

Scope effect to confirm: photo upload sits in feature 5 (basic card: "photo and favorite position when they add them") and feature 16. Making the photo a core part of the pitch means the photo upload must work in slice 1. Players without a photo need a good default (figure stand-in).

Open items added:
- Client rounds: this was round 2 of 2. A further direction round is a change request.
- Who may see player photos when not signed in (feature 23 says the owner chooses what visitors see about players).
- Photo rules: size, crop, and what is not allowed. Photo moderation by the owner.

Checked by looking at the rendered board once; after that the photo area was changed from batik to navy so the gold reads stronger, and empty space trimmed. Not re-rendered after that change.

## Card skins (user decision, 2026-12-22)

- Social games: gold cards, for everyone. The earned tiers option (bronze, silver, gold) is not taken.
- Team side: the player's photo on a kit card (the main white kit).
- Reading to confirm: the skin follows the screen. A squad player has a gold card in a social game and a kit card in a team lineup.
- The team screens are outside this run (slice 7). The kit skin is designed now as a variant of the card component so slice 7 does not need a new design.

## Theme (user decision, 2026-12-22)

Dark only. One theme to design, build and test. No light mode and no theme switch in this run.

## Formations (user request, 2026-12-22)

The user wants tactical formations "like FIFA", that can be chosen and changed.

Designer's rules, shown to the user as assumptions to correct:
- A formation is a named preset per game format, for example 2-3-1 for 7 a side. Standard football formations, no game's own data.
- Social games: the owner picks the formation when creating the game, with a live pitch preview, and can change it later. One formation, mirrored on both halves, because teams are picked on the day.
- Team lineups (slice 7): the owner picks and changes the formation freely while building the lineup.
- Players do not change the formation. They pick a spot inside it.
- "Any spot" games still draw a formation so the pitch looks right, but role labels are hidden.
- Player limit above two full sides: the extra spots sit on a bench row beside the pitch.
- Changing a formation when players have booked: nobody loses their place. Each card moves to the closest spot with the same role, else the closest free spot. Open question for the owner: are the moved players told (needs slice 3).

Starting presets (football convention, adjust with the owner):
| Format | Presets |
|---|---|
| 5 a side | 1-2-1, 2-2, 2-1-1 |
| 6 a side | 2-2-1, 3-2, 2-1-2 |
| 7 a side | 2-3-1, 3-2-1, 3-1-2 |
| 8 a side | 3-3-1, 2-4-1, 3-2-2 |
| 9 a side | 3-3-2, 3-4-1, 4-3-1 |
| 11 a side | 4-4-2, 4-3-3, 4-2-3-1, 3-5-2 |

Scope effect:
- Feature 6 (game creation): a formation picker in the create and edit form.
- Feature 7 (pitch booking): the pitch draws spots from the formation.
- Feature 18 (lineup): reuses the same picker.
- Data (spec 0002, AC-17, add only): an optional `formation` text column on `games`, and spot positions worked out from the formation and `slot_no`. `spots.role` already exists. No rename or drop needed. To be confirmed in the feature 6 or 7 spec, not decided here.

Motion: when the formation changes, every card glides to its new spot in one move (about 400 ms). Reduced motion: cards jump with no glide.

## Pitch orientation (user decision, 2026-12-22)

- Social games: vertical pitch on phone and laptop, both sides on one pitch, slight tilt on laptop. Approved by the user.
- Laptop tilt is a visual layer only. Drag accuracy on the tilted pitch is "check in the build"; the tilt can be reduced to flat without changing layout.
- Cards on the laptop pitch are a middle size (about 62 x 84) so two sides fit without scrolling, including five row formations.
- Laptop layout becomes three columns: game facts and action on the left, the pitch in the middle, the selected player's full card and the player list on the right.

Proposed for team fixtures (slice 7), waiting for the user's answer:
- One pitch component with two modes: "two sides" for social games, "one team" for league, cup and friendly fixtures.
- One team mode: the full vertical pitch holds only 14 Jalur's lineup, keeper at the bottom, attack at the top, larger kit cards, a bench row under the pitch, the opponent shown as a name in the header only.
- Formation chips above the pitch. Changing formation glides the cards.
- Squad list beside the pitch with each player's availability answer. Drag from the list to a spot, drag one card onto another to swap.

## Team lineup board (2026-12-22)

The user answered "ok done" to the team fixture proposal. Read as: the one team pitch design is agreed, and one team lineup board is added as an extra after the main social game page. Outside the agreed screens, so logged here as an accepted extra.

## Foundation (approved 2026-12-22)

- Values: `tokens.css`. Board copy: `boards/foundation/foundation-1440.dc.html`. Contrast script: `contrast-check.py` (35 pairs, all pass their target).
- Fonts: Barlow Condensed (headings, numbers) and Barlow (reading). Free, Google Fonts. No paid font chosen.
- Action colour: #D0232B, the kit red lifted for dark screens. Pressed state is the sampled kit red #B11B20.
- Highlight: batik yellow #F4C942 for spots left, focus ring and "yours".
- Gold is for player cards only.
- shadcn/ui variables are mapped in tokens.css, so its components take the theme without per component styling.
- Marked "re-check in the build": white labels on the turf under the floodlight overlay (an opaque chip sits behind open spot labels to protect them); real gold and real batik art when they replace the CSS stand-ins; text over player photos (the card adds a dark fade under the name).
- Looked at the rendered sheet once. Only change after that: trimmed empty space at the bottom.

## Motion plan (2026-12-22)

- Level: Polished, focused on the pitch and cards. Calm ceiling on every other screen. No page transitions, no reveal on scroll.
- Tokens: IBM Carbon values, in tokens.css.
- Adjusted value: card landing spring damping 22 (default 30), for one small overshoot.
- Signature interaction: a card lands on the pitch (lift, aim, drop, saved sweep).
- Library: CSS plus Motion (`motion/react`). Drag library left to feature 7, dnd kit is the candidate.
- Phone pitch rule: height is the larger of 584 px and 76 px per row, and the page scrolls. The sticky action bar stays in view.

## Game page boards and font feedback (2026-12-22)

- User on the laptop and phone game page boards: "they are good". No layout edits asked.
- User: "maybe the fonts can be a bit better". Font is re-opened. This changes an approved foundation value before page 2, so no pages need redoing beyond the two game page boards and the foundation sheet.
- Font options board shown (all free, Google Fonts): 1 Barlow Condensed + Barlow (current), 2 Chakra Petch + Manrope, 3 Teko + DM Sans, 4 Big Shoulders Display + Figtree. Designer's pick: 2.
- Not checked by rendering: the preview tool used for checking only has local copies of a few fonts, so options 2 to 4 could not be seen there. They load from Google Fonts in a normal browser.

## Fonts changed (user decision, 2026-12-22)

- User picked option 4: Big Shoulders Display (headings, numbers, buttons, card names) + Figtree (reading text). Both free, Google Fonts. Replaces Barlow Condensed + Barlow.
- Big Shoulders Display has no italic. The display style is now upright 900, not italic. No faux italic anywhere.
- Weights: display and numbers 900, headings and buttons 800, card names 800.
- Applied to tokens.css, the foundation sheet and both game page boards. The round 1 and round 2 direction boards keep their old fonts as a record.
- Not checked by rendering: the preview tool cannot load these two fonts, so sizes and line breaks were not seen by the designer. Marked "re-check": card names at 13 to 14 px in a heavy narrow font, on a real phone.
- Contrast is unchanged (colours did not change).

## Motion study (2026-12-22)

- User accepted the game page boards with the new fonts ("ok - i accept them"). Combined approval of page + motion still to be asked after the study.
- Study: https://claude.ai/artifact/VRqgMrRZGrCPMRdJ9H7aoR. Copy in `boards/motion-study/card-lands-study.html`.
- Covers: lift, aim, spring landing (stiffness 300, damping 22), saving, saved sweep, number tick, spot taken (card returns), not saved (Retry), someone else books, formation change glide, leave, reduced motion toggle, tap path, keyboard path.
- Hand written for the study. It does not use the Motion library planned for the build. Flat phone pitch only, no laptop tilt.
- Checked by the designer in a headless browser: the page draws; the tap path, the saving state, the saved state, "someone else books" and the "spot taken" case ran. Not checked: dragging with a real pointer or finger, the keyboard path, the Retry path, real fonts (the check could not load Google Fonts).
- Still to draw as static boards: the other game page states (visitor, full, cancelled, loading). Planned with the remaining pages.

## Pages approved (2026-12-22)

- Game page, other states (visitor, not booked, not saved, full, cancelled, loading): approved on stand-ins. Board `boards/game-page/game-states.dc.html`. Specified in `pages/game.md`.
- Games list (home), laptop and phone: approved on stand-ins, with one change asked: a better structure for the "Coming up" section. Edit round 1 of 2 for this page.
- Options shown for "Coming up" (`boards/games-list/coming-up-options.dc.html`): 1 fixture list grouped by week, 2 pitch cards, 3 match tickets. Designer's pick: 2 on laptop and tablet, with the week headings from 1. Waiting for the user's choice. The page file `pages/games.md` is written after that choice.

## Games list structure (user decision, 2026-12-22)

- "Coming up" uses option 2, pitch cards. Week headings from option 1 were added by the designer as recommended; the user chose "2 - pitch cards" without commenting on the headings, so they are easy to remove if not wanted.
- Laptop: weeks side by side, two pitch cards per week. Phone: one wide card per game with a small pitch on the right.
- Page file: `pages/games.md`.

- Games list with pitch cards and week headings: approved on stand-ins by the user ("accept"), 2026-12-22.

## Sign in and Me (shown 2026-12-22, waiting for approval)

- Sign in is asked only when a visitor presses Book. Three steps: phone, six digit code, make your card (first time only). Laptop: centred panel over the dimmed pitch.
- Designer choices to confirm: a favourite position is asked at step 3 (default Any) and shows on the card; the photo is optional at step 3; phone tabs are Games and Me.
- Me: card, My games, My details, Sign out. Photo crop uses a 4:5 frame with the crest outline.

## Remaining pages built in one pass (user instruction, 2026-12-22)

The user said: "start doing all the pages on your own, build the whole thing, I'll look at them all." Per-page approval stops are skipped at the user's request. All of these are **waiting for the user's review**, not approved: sign in, Me, owner home, new/edit game, owner game view, team lineup, support screens.

Designer choices made without asking (change on review if wanted):
- Owner screens use a flat pitch (no tilt) so spots are easy to hit when dragging.
- Owner home on laptop is a table with three stat panels; on phone it is cards and Copy link lives on the game view.
- Dropping a card on a taken spot offers a swap.
- Cancel this game sits at the bottom of the list (laptop) or in the more menu (phone), with a confirm that focuses "Keep it".
- Sidebar shows only Games and New game; later features add their own links.
- Team lineup uses 11 a side with 4-3-3 as the sample and four availability labels.
- Open spot labels: GK, DEF, MID, FWD.
- Canvas: a third page "Owner, team and support" holds these boards.

Stage status: Stage 11 boards complete, review pending. Stage 12 (clickable flow) and Stage 13 (handoff package) not started.

## All pages approved (2026-12-22)

The user said "approve all". Approved on stand-ins: sign in, Me, owner home, new/edit game, owner game view, team lineup, support screens. The designer choices listed above stand. Stage 11 approved. Stage 12 and 13 in progress.

## Prototype (2026-12-22)

Phone-size clickable model of flows A and B: https://claude.ai/artifact/HQwMJxFQjB93X14w4Pxyo1, copy in `boards/prototype/main-flow-390.html`. Five tasks and the pass rule are on its page. Checked by the designer: script runs; list > game > spot sheet > sign in opened by clicking in a preview. Not run by test users.

## Check per project

See `handoff.md` section 12.
