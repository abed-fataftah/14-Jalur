# 14 Jalur: everything Claude Code needs, in one folder

## How to use this folder

1. Put this whole folder in the repo as `design-handoff/`.
2. Copy `design.md` to the repo root.
3. Paste `tokens.css` into `app/globals.css`, after the Tailwind import.
4. Copy `assets/logo-mark.png` to `public/logo-mark.png` (stand-in until a vector logo arrives).
5. Give Claude Code the prompt below.

## Prompt to paste into Claude Code

```
Read design-handoff/handoff.md first, then design-handoff/design.md and design-handoff/motion.md.
Build the app in the order given in handoff.md section 11 ("Build order").
Before building each page, read its file in design-handoff/pages/ and the matching board in design-handoff/boards/.
Use the token names from tokens.css. Do not invent colours, sizes, timings or text.
Keep every [PLACEHOLDER] visible. If a value is missing, stop and ask.
The stack and data model are in design-handoff/project-docs/ (same files as the repo specs; if they differ, the repo wins).
When the build is done, run design-handoff/qa.md and report the result table.
```

## What is in here

| Item | What it is |
|---|---|
| `handoff.md` | The main document: routes, flows, build order, open items |
| `design.md` | The design rules |
| `tokens.css`, `tokens.json` | Every colour, font, size and timing |
| `pages/` | One file per screen (nine files): exact text, layout, states, motion |
| `motion.md` | How the pitch and cards move |
| `assets.md` | The list of images and their status |
| `assets/` | The logo (stand-in PNG) and three kit photos for reference only (do not ship the photos) |
| `boards/` | The approved designs as HTML. Files ending `.dc.html` are read as markup for layout and values; `boards/motion-study/card-lands-study.html` and `boards/prototype/main-flow-390.html` open in a browser |
| `project-docs/` | Copies of the scope, spec 0001 (stack), spec 0002 (data model) and environments |
| `qa.md` | The checks to run after building |
| `decisions.md`, `ux.md`, `art-direction.md`, `research.md` | The approved record and background |
| `contrast-check.py` | The script that computed the contrast table |

## Not in here (still to supply)

Batik pattern art, a vector logo, a clean white-kit picture, exact kit colour codes, the field name, prices, Terms and Privacy text. The full list is in `handoff.md` section 13. The build can start without them.
