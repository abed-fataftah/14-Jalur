# 14 Jalur research (Stage 2)

Read on 2026-12-21. 10 references. Most of these products sit behind a login, so facts come from their public pages, help centres and store listings. Nothing here was copied: no text, images or code. Inspiration only.

Evidence labels: **Verified** = stated on the product's own page or read from fetched source. **Inferred** = a reasonable conclusion. **Not verified** = could not be determined. **Not observed** = motion could not be seen (fetch returns text, not animation).

## Sites

| # | Product | What it is | Does well | Weakness for our case | How it is built | Motion | Link |
|---|---|---|---|---|---|---|---|
| 1 | Footy Addicts (UK) | Find and join casual football games | Game cards grouped by date with time, venue, organiser, "N spots open" or "Waiting list", price, format (5v5) and tags. Organiser shares a game link. Teams are picked on the pitch. Refunds become wallet credit. (Verified) | Only one filter (area). No pitch view. | Rails backend markers, Vite assets (Inferred from meta tags) | Not observed | https://footyaddicts.com/football-games |
| 2 | Plei (US) | Hosted pickup soccer | Reserve a spot in two taps, add friends as guests to a reservation (Verified, store listing) | App only, pay in app | Not verified | Not observed | https://apps.apple.com/us/app/id1225575821 |
| 3 | CeleBreak (Spain, Germany, UAE) | Hosted pickup football | One "Join game" button at the bottom of the screen, cancel from the game screen, check in on game day, refunds as game credits (Verified, help centre) | Must pay before the spot is held. Digital payment only | Not verified | Not observed | https://help.celebreak.com/en/article/rsulql/ |
| 4 | LetsFindGame (Malaysia) | Futsal and football games plus venue booking | Local product. Sells "no more WhatsApp back and forth". Player reliability scores (Verified) | Venue first, not club first | Not verified | Not observed | https://letsfindgame.com/partner/venue-owner |
| 5 | AFA (Malaysia) | Sports community and venue booking | Groups, reminders, in app wallet that tracks money owed between teammates (Verified, store listing and press) | iPhone app, wallet based | Not verified | Not observed | https://apps.apple.com/us/app/id1526420132 |
| 6 | Footsy (Malaysia) | Football app with hosted social games | "Book the number of slots you need" for social games (Verified, store listing) | Slots are a number, not a place on a pitch | Not verified | Not observed | https://apps.apple.com/my/app/footsy-app/id1440020673 |
| 7 | Spond | Team management | Availability, automatic chasing of people who did not answer, payment requests, a desktop admin view beside the phone app (Verified, own pages) | Looks like an office tool. No pitch, no cards | Marketing site on WordPress (Inferred) | Not observed | https://www.spond.com/group-admin-coaches/ |
| 8 | Heja | Team management | Schedule, availability answers, automatic reminders. Desktop access is a paid extra (Verified, store listing) | Chat first, plain lists | Not verified | Not observed | https://apps.apple.com/gb/app/id1157335714 |
| 9 | FUTBIN card creator and FUT.GG squad builder | Fan tools for football game cards and squads | A card with a fixed set of fields (name, position, club, nation, stats, photo), toggles to hide parts, live preview, download as PNG. Squad builder: pick a formation, add players to slots, share by link (Verified) | Built around a rating number, which 14 Jalur must not show (levels are admin only, scope feature 15) | FUT.GG uses a Vite build (Inferred from meta tag) | Not observed | https://www.futbin.com/27/fut-card-creator |
| 10 | Starting Lineup, My Lineup, Build Lineup | Lineup builder apps | Drag and drop players onto a pitch, 5 to 11 a side, kit colours, pitch patterns, save as an image (Verified, store listings) | Drawing tools only. No booking, no live updates | Not verified | Not observed | https://apps.apple.com/app/id6759169527 |

Replaced or thin: Spond's help article and buildlineup.com returned no usable body text. The Spond marketing page and store listings were used instead.

## What the best ones share

1. **Joining is one button.** 3 of 3 hosted pickup apps (Footy Addicts, Plei, CeleBreak) describe joining as a tap or two on a game page.
2. **A game card always answers five things.** When, where, format, price and how many spots are open. Verified on Footy Addicts. "Waiting list" replaces the spot count when full.
3. **Money is taken before the spot is held.** 4 of 6 booking products (Footy Addicts online option, Plei, CeleBreak, LetsFindGame). 14 Jalur books first and pays by receipt, so it must show "you owe" clearly without slowing the booking.
4. **Refunds come back as credit.** 2 of 6 (Footy Addicts, CeleBreak). Matches the data model already built.
5. **Team tools chase answers automatically.** 2 of 2 team apps (Spond, Heja).
6. **Drag onto a pitch is the standard for lineups.** All lineup builders checked use it, and several let the user pick kit colours.
7. **Nobody combines the two.** None of the 6 booking products describe picking your own position on a pitch. None of the lineup tools take bookings. This is 14 Jalur's open space.

Ideas only one product has:
- CeleBreak: self check in on game day, and a warning that signal can be weak at the field.
- FUTBIN: download your card as a picture to share.
- Footy Addicts: small tags on a game card (for example "90mins", "private").

## What this means for 14 Jalur

Adopt:
- The five fact game card, with "spots open" as the loudest number and "Waiting list" when full.
- One clear primary action on the game page. The pitch is the booking control, with a tap path beside drag.
- A share link per game as the front door. A visitor sees everything without signing in.
- Credit shown in plain words on the player's balance.
- A real desktop layout for the owner, not a stretched phone screen. Spond treats desktop as the admin's home, and the user asked for desktop and phone as equals.
- A player card with a fixed anatomy and a "save as picture" action later (feature 16).

Skip:
- A rating number on the card. Levels are seen only by admins. The card shows name, position, shirt style and, later, games played.
- Pay before booking as the default. It is a per game setting in the scope.
- Wallet top ups, chat and feeds. Out of scope.

Technical note for feature 7 (not decided here): dnd kit documents pointer, touch and keyboard sensors with screen reader announcements built in, which fits the "drag or tap, finger or mouse, keyboard and screen reader" rule. It is a candidate for the pitch.
