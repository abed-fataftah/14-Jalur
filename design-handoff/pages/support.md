# Support screens

Routes: `not-found.tsx` (any unknown address or game id), `error.tsx` (unexpected failure), no-access view (signed in, not an owner, on `/admin/*`)
Purpose: say what happened in plain words and give one way forward
Boards: `boards/support/support.dc.html`
Approval: approved on stand-ins by the user ("approve all"), 2026-12-22

| Screen | Title | Body | Primary | Secondary | Event |
|---|---|---|---|---|---|
| Not found | No game here | This link is old or the game was removed. | See all games (to `/`) | none | `not_found_seen` |
| Error | That did not work | Nothing was booked or changed. Try again in a moment. | Try again (calls `reset()`) | See all games | `error_seen` |
| No access | Owners only | This page is for the people who run the club. | See all games | Sign in with another number | `no_access_seen` |

All copy drafted, in `messages/en.json` under `support.*`.

Layout: the normal top bar, then content left aligned and vertically centred: the empty spot outline `64 x 86` (dashed, with "?"), `h1`, body, button `48` high, optional text link. Under 768 full width with padding `24 20`; from 768 in a `440` panel centred on the page. Offline: a banner "You are offline. We will try again when you are back." above any page (shared pattern).

The error body is only true if no write was confirmed; server actions must report success only after the write, as spec 0001 already requires.

Motion: none. Accessibility: one `h1`; focus moves to it; the outline is decorative (`aria-hidden`). SEO: `noindex`; not found returns status 404.

## Layout by width

390: full width, padding `24 20`, content vertically centred between the top bar and the bottom tabs. 320: same; the title wraps to two lines. 768 and up: a `440` panel centred on the page.

## States

These screens are themselves the not-found, error and no-access states. Empty state: does not apply. The error screen's Try again shows a spinner in the button while it retries; if it fails again the same screen stays.

## Media

LCP element: the title text. `logo-mark` eager.
