# 14 Jalur art direction (Stage 6, Polished)

Direction: A2, Floodlit with gold cards. Status: drafted 2026-12-22, waiting for the user's read.

## The picture in five lines

1. Setting: an artificial turf pitch at night, seen from straight above.
2. Light: two floodlights from the top corners, cool white, soft falloff. Corners away from the lights stay dark.
3. Surface: mown turf stripes, white lines. No reflection.
4. Camera: top down for the pitch. Cards face the viewer flat, with a soft shadow below them.
5. Subject: player cards. On the pitch they are the brightest things on screen.

## Two card skins, one card component

| Skin | Where | Look |
|---|---|---|
| Gold | Social games (the game page pitch, Me, share picture) | Gold crest, photo, name, position, games played |
| Kit | The team side (squad list, lineups, fixtures, slice 7) | The main white kit as the card: batik shoulders, white body, photo, name, position, and later shirt number |

Both skins use the same crest shape, the same photo crop and the same sizes, so a player's photo is uploaded once. Kit skin variants for the red and black kits come later.

Designer's reading of the user's choice, to confirm: the skin follows the screen, not the person. A squad player shows a gold card in a social game and a kit card in a team lineup.

## Player photo direction

- Crop: portrait, 4:5. Head and shoulders. Eyes about one third from the top.
- Framing help: the upload screen shows the crest outline over the picture so the player can move and zoom before saving.
- Tone: any real photo. No filter is forced. The card adds a dark fade at the bottom of the photo so the name plate always reads.
- Background: kept as taken in slice 1. Background removal is an optional later upgrade, not required for the design to work.
- No photo yet: a plain figure on the navy panel, with the player's initial. A card must never look broken without a photo.
- Not allowed: pictures of other people, logos of other clubs, text overlays. The owner can remove a photo.

## Specs

| ID | Purpose | Type | Aspect | Stored size | Weight cap | Notes |
|---|---|---|---|---|---|---|
| `player-photo-full` | Full card, Me page | Photo, WebP (AVIF if the pipeline allows) | 4:5 | 800 x 1000 | 150 KB | Shrunk in the browser before upload, as spec 0001 does for receipts |
| `player-photo-thumb` | Compact card on the pitch | Photo | 4:5 | 160 x 200 | 15 KB | Made from the full photo |
| `batik-pattern` | Kit skin shoulders, page accents | Vector or tiling image | tile | 512 x 512 tile | 60 KB | Needs the source art from the kit maker. Until then a redrawn stand-in |
| `tiger-stripe` | Subtle texture on dark panels | Vector | tile | 512 x 512 tile | 20 KB | Tone on tone, very low contrast |
| `gold-foil` | Gold skin surface | CSS gradient first | n/a | n/a | 0 | An image is only added if CSS gold looks flat on real phones |
| `turf` | Pitch surface | CSS stripes plus one light overlay | n/a | n/a | 0 | No photo needed |
| `logo-mark` | Top bar, share picture | SVG | 1:1 | vector | 5 KB | Needs a vector file. The upload is a 156 px PNG |

Starting defaults for weight, adjusted in the build.

## Alt text

- Player photo: "Photo of {display name}". A card with no photo has no image alt, the name is read as text.
- Logo: "14 Jalur".
- Batik, tiger stripe, gold and turf are decoration and are hidden from screen readers.

## Do and do not

- Do keep gold for player cards only. No gold buttons, no gold headings. That keeps the cards special.
- Do use batik in small bands. Never behind body text.
- Do not show a rating number on any card.
- Do not copy the card design of any football video game. The crest shape, layout and gold are 14 Jalur's own.

## AI images

Not needed for this direction. Every surface is CSS, vector or a player's own photo. If the user later wants an illustrated hero for the public club page (feature 23), prompts are written then.

## Open items

- Batik source art from the kit maker.
- Vector logo.
- Who may see player photos without signing in (owner decides, feature 23).
- Photo upload moves into slice 1 scope (was a light extra in feature 5 and the full feature in 16). To confirm with the user.
