# Sign in

Route: `/sign-in?next=<path>&spot=<slot_no>` (no language prefix)
Purpose: prove the phone number, and on the first visit make the player card
Primary action: step 1 Send code | step 2 Verify | step 3 Create my card | same place at every width: full width button under the fields | events: `otp_requested`, `otp_verified`, `card_created`
Secondary action: step 2 "Send by SMS instead" (text link)
Flows: Flow A (book a spot): game page > Book > this page > back to the game with the spot booked
Source in scope: feature 4 Accounts and sign in (phone number + one-time code, WhatsApp first, SMS fallback through Twilio Verify), feature 5 player profile
Boards: `boards/sign-in/sign-in-steps.dc.html` (three phone steps and the laptop panel)
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

## Content (exact copy)

All strings drafted, English, in `messages/en.json`.

| Key | Copy |
|---|---|
| `signIn.title` | Sign in to book |
| `signIn.titlePlain` | Sign in (used when there is no `next` game) |
| `signIn.body` | Your spot is waiting. We send a code to your WhatsApp. |
| `signIn.phone.label` | Phone number |
| `signIn.send` | Send code |
| `signIn.legal` | By continuing you agree to the Terms and the Privacy notice. |
| `signIn.code.title` | Enter the code |
| `signIn.code.sent` | Sent by WhatsApp to {phone}. |
| `signIn.code.sentSms` | Sent by SMS to {phone}. |
| `signIn.code.change` | Change number |
| `signIn.code.verify` | Verify |
| `signIn.code.wait` | Send again in {time} |
| `signIn.code.resend` | Send again |
| `signIn.code.sms` | Send by SMS instead |
| `signIn.code.wrong` | That code is not right. Try again. |
| `signIn.code.expired` | That code has expired. Send a new one. |
| `signIn.phone.invalid` | Enter a mobile number, like 12 345 6789. |
| `signIn.tooMany` | Too many tries. Wait {time}, then try again. |
| `signIn.sendFailed` | We could not send the code. Try again. |
| `card.title` | Make your card |
| `card.body` | This is what the others see on the pitch. |
| `card.name.label` | Display name |
| `card.name.help` | No one else in the club can have the same name. |
| `card.name.taken` | That name is taken. Try another. |
| `card.position.label` | Favourite position |
| `card.position.*` | Keeper, Defender, Midfielder, Forward, Any |
| `card.photo.add` | Add a photo |
| `card.create` | Create my card |
| `card.photo.later` | You can add or change your photo later. |

## Layout

390 and up to 767: full page. Top bar `52` with a back arrow (44 target) and the name of the game the player came from. Body padding `24 20`, gap `--j-space-4`. Order: title, body line, field, button, small print.
768 and up: the same content in a panel `440` wide, `--j-surface-1`, radius `--j-radius-lg`, padding `32`, centred over the pitch at 22% opacity. No top bar inside the panel; a close (X) button top right returns to `next`.
320: country button `84` wide, code boxes `42 x 52` with gap `6`.

Step 3: the compact gold card `110` wide on the left updates live from the fields. Position chips wrap.

## Components

| Element | Component | Variant | Notes |
|---|---|---|---|
| Phone field | shadcn `Input` + country `Select` | default +60 Malaysia | `inputmode="tel"`, `autocomplete="tel-national"`; stored as E.164 |
| Code | shadcn `InputOTP` | 6 slots | `autocomplete="one-time-code"`, numeric; paste fills all six |
| Buttons | shadcn `Button` | primary, secondary | 48 high |
| Position | shadcn `ToggleGroup` type single | chips 40 high, 44 touch area | default Any |
| Card preview | `PlayerCard` gold | compact | from the foundation |

## Data

- Step 1 calls a server action that asks Supabase Auth for a phone OTP (WhatsApp channel first).
- Step 2 verifies. If `people` has no row for this user in the club, show step 3; else go to `next`.
- Step 3 creates the `people` and `club_members` rows with the display name and position. Display name must be unique in the club without regard to case.
- When `spot` is present and still open after sign in, the booking is made at once and the game page shows the "You're in" state. If it was taken meanwhile, the game page opens with "That spot just went. Pick another."

## States

| State | What is seen | Controls |
|---|---|---|
| Sending | Button shows a spinner and "Send code" stays; field locked | none |
| Code wait | "Send again in 0:42" counts down from 60 s, then becomes the link "Send again" | SMS link stays available |
| Wrong code | Boxes get a `--j-danger` border, message under them, boxes cleared, focus on box 1 | type again |
| Expired | Message and a "Send again" button | none |
| Too many tries | Message with the wait time; Verify disabled | none |
| Send failed | Message above the button | Send code works again |
| Name taken | Message under the name field | none |
| Offline | Banner "You are offline" (shared pattern) | buttons disabled |

## Interactions

1. Send code: validate the number in the browser, then the server. Move to step 2 with focus on box 1.
2. Typing the sixth digit submits. Verify button stays for people who paste or use a keyboard.
3. Change number returns to step 1 with the number kept.
4. Back arrow or X: return to `next` with nothing booked.

## Motion

Calm ceiling. Step change: content cross-fades, `--dur-mod-1`, `--ease-standard`, CSS. Reduced motion: instant swap. Wrong code: no shake; border colour change only, `--dur-fast-2`. Touch, keyboard and RTL: same.

## Accessibility

- One `h1` per step; focus moves to it on step change and it is announced.
- Errors are tied to their field with `aria-describedby` and announced in a polite live region.
- The countdown is not announced each second; only "You can send again" when it ends.
- Position chips are a radio group; the selected chip shows a tick, not colour alone.

## SEO

`noindex`.

## Open items

- Text of the Terms and the Privacy notice (owner).
- Countries offered besides Malaysia (owner).

## Media

LCP element: the step title text. No images except `logo-mark` and the card preview (CSS, plus `player-photo-thumb` after a photo is added).

Empty state: does not apply (a form). Error states are in the States table.
