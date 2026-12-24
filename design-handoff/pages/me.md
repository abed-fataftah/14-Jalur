# Me

Route: `/me` (signed in only; visitors are sent to `/sign-in?next=/me`)
Purpose: see my card and my games, change my details
Primary action: Add your photo (until a photo exists; then "Change photo" as a secondary button) | at 390: beside the card | at 1440: under the card | event: `photo_upload_started`
Secondary action: open one of my games
Source in scope: feature 5 player profile; photo upload moved into slice 1 by the user's direction ("players that can upload their photo")
Boards: `boards/me/me-1440.dc.html`, `boards/me/me-390.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (exact copy)

| Key | Copy |
|---|---|
| `me.title` | Me |
| `me.photo.add` | Add your photo |
| `me.photo.change` | Change photo |
| `me.photo.help` | A photo makes your card easy to spot on the pitch. |
| `me.games.title` | My games |
| `me.games.empty` | No games booked. |
| `me.games.find` | Find a game |
| `me.games.pastNote` | Past games show here after you have played. |
| `me.games.spot` | {role} spot |
| `me.details.title` | My details |
| `me.details.name` | Display name |
| `me.details.position` | Favourite position |
| `me.details.phone` | Phone number |
| `me.details.photo` | Photo |
| `me.details.none` | None yet |
| `me.change` | Change |
| `me.add` | Add |
| `me.signOut` | Sign out |
| `photo.crop.title` | Fit your photo |
| `photo.crop.body` | Move and zoom until your face is inside the shape. |
| `photo.crop.save` | Save photo |
| `photo.crop.cancel` | Cancel |
| `photo.tooBig` | That file is too big. Pick one under 10 MB. |
| `photo.wrongType` | Pick a JPG, PNG or HEIC photo. |
| `photo.failed` | We could not save the photo. Try again. |
| `photo.remove` | Remove photo |

The card line "[N] games" is the count of games played. The count rule is an open item.

## Layout

1440: top bar `64`. Content `--j-content-max`, padding `40 32`. Left column `300`: full gold card `260` wide, button, help line. Right column: title, My games, My details.
1024: same, card `220`.
768: card `170` beside the title block, lists below at full width.
390: card `150` on the left, title and button on the right; lists below; bottom tabs `60`.
320: card `130`.

Rows are `56` high, separated by `--j-hairline`.

## Components

| Element | Component | Notes |
|---|---|---|
| Card | `PlayerCard` gold, full | the same component as on the pitch |
| My games row | custom `MyGameRow` (an `a`) | date block, name, meta, spot role in `--j-highlight`, chevron |
| Detail row | custom `DetailRow` | label, value, action link with a 44 touch area |
| Edit name, position | shadcn `Dialog` at 768 and up, `Drawer` under 768 | one field, Save and Cancel |
| Change phone | goes through the sign in code steps for the new number | none |
| Photo picker | file input `accept="image/*"` (the phone offers camera or library) | none |
| Crop | custom `PhotoCrop` inside `Dialog` / `Drawer` | 4:5 frame with the crest outline drawn over it |

## Data

- `people` (display name, position, photo path) and `club_members` for the caller.
- My games: active `bookings` of the caller on games that have not finished, soonest first, with `spots.role`.
- Photo: cropped in the browser to 4:5, exported 800 x 1000 JPEG at most 150 KB plus a 160 x 200 thumbnail, stored in Supabase Storage. Phone number is shown masked.

## States

| State | What is seen |
|---|---|
| No photo | Figure stand-in on the navy panel; button "Add your photo"; Photo row "None yet · Add" |
| Has photo | Photo in the card; button "Change photo" (secondary); Photo row "Change" and "Remove photo" |
| Uploading | The card's photo area shows a progress ring; button locked. Success shown only after the server returns |
| Upload failed | Message under the button; the old photo stays |
| No games | "No games booked." and the button "Find a game" to `/` |
| Loading | Skeleton card and rows |
| Error | Shared error panel with Try again |

## Interactions

1. Add or change photo: pick a file > crop sheet > Save photo > the card updates after the server confirms.
2. Crop: drag to move, pinch or the slider to zoom. Keyboard: arrows move, plus and minus zoom. The slider is always present, so no gesture is required.
3. Change name or position: opens the one-field sheet; Save updates the card.
4. Sign out: signs out and goes to `/`.

## Motion

| Element | Trigger | Start | End | Duration | Easing | Library | Reduced motion | Touch | Keyboard |
|---|---|---|---|---|---|---|---|---|---|
| New photo in the card | server confirms | old photo | new photo, cross-fade | `--dur-mod-2` | `--ease-standard` | CSS | instant swap | same | same |
| Sheet or dialog | open, close | shadcn default | none | `--dur-mod-1` / `--dur-fast-2` | `--ease-enter` / `--ease-exit` | CSS | fade only | same | Escape closes |

## Accessibility

- `h1` "Me"; `h2` for the two sections.
- The card has a text alternative: "{name}, {position}, {n} games".
- Each action link names its row: "Change display name".
- Sign out is a button, not a link.

## SEO

`noindex`.

## Open items

- What "[N] games" counts and from when (owner).
- Photo rules and who can remove a photo (already listed).

## Media

LCP element: the page title text. `player-photo-full` for the caller's own card, eager, fixed `4:5` box. `logo-mark` eager.

Empty state: "No games booked." with the button "Find a game" (States table).
