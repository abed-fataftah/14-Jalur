# 14 Jalur asset manifest

No AI-generated images are used in this slice. Prompt and Exclude are "none" for every row.

| ID | Page and purpose | Type | Reference | Size and aspect | Look | Format | Max weight | Loading | Fallback | Alt text (en) | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `logo-mark` | top bar on every page; share picture | image | the uploaded logo PNG (156 x 141) | vector, shown 40 x 36 (34 x 31 on phone) | white mark on black, radius 8 | SVG | 5 KB | eager | the PNG upload at 2x | "14 Jalur" | stand-in (PNG). Needs a vector file |
| `player-photo-full` | Me page, full card | photo from the player | none | 800 x 1000, 4:5 | face and shoulders, cropped in the app with the crest outline | WebP (AVIF if the pipeline allows) | 150 KB | eager for the caller's own card | figure stand-in on `--j-photo-panel` | "" (the card's text carries the name) | supplied by players at run time |
| `player-photo-thumb` | compact and medium cards on every pitch | photo, made from the full photo | none | 160 x 200, 4:5 | same crop | WebP | 15 KB | lazy, fixed width and height | figure stand-in | "" | made at upload |
| `batik-pattern` | kit card shoulders; small accent bands | tiling image or vector | kit maker's source art (not received); kit photos in the uploads | 512 x 512 tile | reds, yellow, orange, navy from the kit | SVG or WebP | 60 KB | lazy | the CSS stand-in from the boards (radial gradients) | "" (decoration) | stand-in. Needs source art |
| `tiger-stripe` | tone-on-tone texture on dark panels (optional) | vector tile | kit photos | 512 x 512 tile | very low contrast | SVG | 20 KB | lazy | none (plain panel) | "" | not made; optional |
| `gold-foil` | gold card surface | CSS gradient `--j-gold` | none | n/a | four-stop gold | CSS | 0 | n/a | n/a | n/a | final as CSS. Check per project on real phones |
| `turf` | pitch surface and floodlight | CSS gradients | none | n/a | striped turf, two corner lights | CSS | 0 | n/a | n/a | n/a | final as CSS |
| `kit-card-art` | kit skin body for the team lineup (later slice) | image or CSS | clean white-kit mockup (not received) | 340 x 488 at 2x | white kit, batik shoulders | SVG or WebP | 40 KB | lazy | white card with a batik band (as on the boards) | "" | stand-in. Later slice |

Rules: nothing here is mirrored for right to left (single language). Nothing plays by itself, so no pause controls. No video, sequence or 3D model.
