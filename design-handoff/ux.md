# 14 Jalur structure and UX (Stage 3)

Scope of this run: foundation + slice 1 (features 4, 5, 6, 7). Desktop and phone are equals. Status: waiting for approval.

## 1. Navigation model

### Routes in this run

| Route | Screen | Who | Notes |
|---|---|---|---|
| `/` | Games (upcoming list) | everyone, no sign in | The home page until the public club page (feature 23) |
| `/g/[gameId]` | Game page with the pitch | everyone, no sign in to look | The share link. Booking control lives here |
| `/sign-in` | Phone, then code, then name (first time only) | visitors | Always returns to the page that sent the person, with their picked spot kept |
| `/me` | My card and my bookings | signed in player | Basic card in slice 1. Grows in feature 16 |
| `/admin` | Owner home: games with fill counts | owner, helpers | Grows in feature 13 |
| `/admin/games/new` | Create game | owner | |
| `/admin/games/[gameId]` | Owner game view: pitch with admin powers + full list | owner, helpers | Add walk up, move, remove, share link, edit, cancel |
| `/admin/games/[gameId]/edit` | Edit game | owner | Same form as create |
| not found, error, no access | Support screens | everyone | "No access" for a player who opens an admin link |

No language in the link (spec 0001). Links never change when Malay is added.

### App shell

| Width | Player and visitor | Owner and helper |
|---|---|---|
| Phone (under 768) | Top bar: logo, sign in or avatar. Bottom tab bar: Games, Me | Bottom tab bar adds a third tab: Admin |
| Tablet (768 to 1023) | Top bar with the same links as text. No bottom bar | Top bar adds Admin |
| Laptop (1024 and up) | Top bar: logo, Games, Me, avatar menu | Inside `/admin`: a left sidebar (Games, and later Players, Money, Reports). Top bar stays |

Reserved places for later slices, so the shell does not change: Pay (slice 2) lives on the game page and on Me. Notices (slice 3) is a bell in the top bar. Team (slice 7) is a tab beside Games.

### Game page layout

| Width | Layout |
|---|---|
| Phone | Game facts on top, the pitch fills the width, the player list below. A sticky bar at the bottom holds the primary action |
| Laptop | Two columns. Left: the pitch, large. Right: game facts, the primary action, then the player list. Nothing important is below the fold |

## 2. Task to path

| Scope task | Path | Taps or clicks |
|---|---|---|
| See a game from a shared link | Link opens the game page | 0 |
| See upcoming games | Home | 0 |
| Book a spot (signed in) | Game page > drag card to a spot. Or tap a spot > Book | 1 drag, or 2 taps |
| Book the next free spot ("any spot" games) | Game page > Book a spot | 1 |
| Book as a new player | Game page > tap a spot > Book > phone > code > name > back on the game, booked | 2 taps + sign in |
| Move to another spot | Game page > drag card. Or tap my card > Move > tap a spot | 1 drag, or 3 taps |
| Leave a game | Game page > tap my card > Leave > confirm | 3 |
| See my bookings | Me | 1 |
| Owner creates a game | Admin > New game > fill > Create | 2 + form |
| Owner shares a game | Admin > game > Copy link | 2 |
| Owner sees the full list | Admin > game | 1 |
| Owner adds a walk up | Admin > game > tap an empty spot > Add player > name > Add | 3 + name |
| Owner moves or removes a booking | Admin > game > tap a card > Move or Remove | 3 |
| Owner edits or cancels a game | Admin > game > Edit (or Cancel game > confirm) | 3 |

No task is without a path. Every page is reached in 3 taps or fewer.

## 3. Flows

### Flow A: book a spot (the main flow)

1. Entry: a shared link, or a game card on Home.
2. Game page loads for anyone. Pitch, price, time, place and open spots are visible without sign in.
3. The person drags their card to a free spot, or taps a free spot and then Book, or taps "Book a spot" (next free spot).
4. Decision: signed in?
   - No: go to sign in (Flow B). The picked spot is kept. After sign in the person lands back on the same game and the booking is sent.
   - Yes: the booking is sent. The card sits in the spot in a "saving" state.
5. Decision: did it save?
   - Saved: "You're in" shows. Only now. Other viewers see the spot fill within about 2 seconds.
   - Spot taken (someone was faster): the card returns, a message says the spot just went, the pitch refreshes.
   - Save failed (signal, server): the card stays in a "not saved" state with a Retry button that sends the same request again.
6. End state: the player's card is on the pitch, the page shows the price owed, and Me lists the booking.

Failure exits: game full (no free spot, the action is replaced by "Full"; the waitlist arrives in slice 4), game cancelled, game already started (players can no longer book; admins still can), blocked player (slice 5).

### Flow B: sign in and come back

1. Phone number (Malaysia first, country picker if the owner allows others).
2. Code sent by WhatsApp, SMS as backup. Six boxes, auto submit, "send again" after a countdown, "send by SMS instead".
3. First time only: display name (must be free in the club). A basic player card is made.
4. Return to the page that asked, with the pending action completed.

Failure exits: wrong code, expired code, too many tries, name taken, number already belongs to a record the owner entered (the person takes over that record, feature 5).

### Flow C: owner creates and shares a game

1. Admin > New game.
2. Form: field, date, time, format (players per side), player limit, price, optional field cost, positions matter or any spot.
3. A live preview of the pitch updates as format and limit change.
4. Create. The owner lands on the owner game view with a "Copy link" action in focus.
5. End state: the game is on Home and its link is ready to paste in chat.

Failure exits: missing or invalid field (shown beside the field), save failed (retry keeps the form).

## 4. Voice and copy

Voice: direct, sporty, friendly.

| Say this | Not this |
|---|---|
| You're in. | Your booking has been successfully confirmed. |
| That spot just went. Pick another. | Error: spot_taken |
| 3 spots left | Availability: 3 of 14 |

Rules:
- Buttons say the result: "Book this spot", "Leave game", "Create game", "Copy link".
- Errors say what happened and what to do next.
- Empty states say what will appear: "No games yet. The next one shows here as soon as it opens."
- Money always through `formatMoney` (RM 15.00). Times in the club's time zone, with the day name.
- Every string is **drafted** by the designer for the user to edit, and lives in `messages/en.json`. No text inside components (spec 0001).

## 5. One primary action per screen

| Screen | Primary action | Secondary | Phone position | Laptop position | Event name |
|---|---|---|---|---|---|
| Games | Open a game (the whole card) | none | in the list | in the grid | `game_opened` |
| Game page, visitor or not booked | Book a spot | Share | sticky bottom bar | right column, top | `booking_started`, `booking_saved` |
| Game page, booked | none (the card on the pitch is the control) | Leave game | bottom sheet on card tap | popover on card click | `booking_moved`, `booking_left` |
| Sign in | Send code, then Verify | Send by SMS instead | under the field | under the field | `sign_in_code_sent`, `sign_in_done` |
| Me | Open my next game | Edit name | top card | top card | `my_game_opened` |
| Admin home | New game | none | floating button, bottom right | top right of the list | `admin_new_game_clicked` |
| Create or edit game | Create game (or Save changes) | Cancel | sticky bottom bar | bottom of the form | `game_created`, `game_edited` |
| Owner game view | Copy link | Edit, Cancel game | top of the page | top right | `game_link_copied`, `admin_booking_added`, `admin_booking_moved`, `admin_booking_removed` |

Event names are a proposal. The analytics tool belongs to feature 25.

## 6. States every screen needs

- First run: no games yet (player), no games created (owner).
- Loading: skeleton of the pitch and list.
- Live update: a spot fills or empties while you look. Small highlight, no layout jump.
- Saving, saved, save failed with retry (success only after the server answers).
- Spot taken by someone else.
- Game full, game cancelled, game started, game finished.
- Connection lost: a quiet banner, data refreshes on return.
- No access: a player opening an admin link.
- Positions matter versus any spot.

First session goal: a player books a spot. The owner creates a game and copies its link.

## 7. Open points for later features

- The waitlist target on the pitch (slice 4) needs a reserved place beside the pitch. It is drawn as part of the layout now, empty and hidden in slice 1.
- The pay state on a booking (slice 2) needs a reserved place on the card and in the list row.
- Keeper spots opening to anyone before kickoff (feature 7) is a state of a spot, covered when the pitch page is designed.
