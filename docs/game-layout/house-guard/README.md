# The painted house guard

`public/assets/security/house-guard-v2.webp` holds every pose of the club's house guard in cells of 288 by 336 pixels, eight to a row, in the order of `GUARD_CELLS` in `src/game/securityGuardArt.ts`. `houseGuardFrame` maps the 28 animation frames of `SecurityGuard` to these cells. The left profile is the right profile flipped by the game. Faces are not seen from behind, so the back view has no blink, glance, talk-open or look-down cells.

The radio backup still uses the code-drawn figure of `SecurityGuard.ts`.

How the cells were made (a6api `gpt-image-2.6-flare`, `/v1/images/edits`, quality high):

1. `render-guard.mjs` draws the old code-drawn guard large (front, right profile, back and a step) as the only reference.
2. Job `original` in `jobs.mjs` redrew the same man in the club's paper-cutout style as one 1024 by 1536 sheet: front, left, right and back rows of standing, two walking steps and sitting. The provider painted a dark background that matched his black clothes, so job `original-white` repainted that sheet on flat white.
3. `poses.mjs` lists every action pose as an edit of one cell of that sheet, enlarged 2.5 times on a white 1024 square (`src/cells/`): pointing, lifting, carrying while walking, the two throw steps, talking, shading the eyes, leaning in, blinking, glancing both ways, looking down and shaking a fist. Two edits give the back walking steps a single radio.
4. `process.py` clears the white background (flood fill from the border, then enclosed white areas outside the eyes), matches the feet line and hair line of the source cell, and tones the skin back to the old guard's brown.
5. `assemble.py` packs the cells into the sheet.

Requests went through the local gateway (`npm run a6api -- serve`), two at a time. The runner never repeats a generated request; an answer refused with `too_many_requests` goes back to the queue after a minute, at most four times per run. Raw answers are not kept in Git.

The scripts in this folder are the ones that made the sheet. They write `raw/`, `src/`, `cells/` and `out/` beside themselves; run them from a working copy of this folder under `artifacts/work/`, never in `docs/`.

`jobs.mjs` also holds the first sheets of three more guards (a polyclinic guard, a film bodyguard and a concierge grandmother) for the guard room; they are drafts and not in the game. `contact.py` lays processed cells out for review. `preview.html` with `preview.ts` plays every animation of the sheet with the game's frame timing (open it through the local stand's Vite server), and `record.mjs` records that page into frames for a GIF.
