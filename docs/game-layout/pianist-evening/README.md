# The painted pianist of the first floor

`public/assets/floor-life/pianist-v1.png` holds every pose of the pianist in cells of 192 by 192 pixels, eight to a row, in the order of `PIANIST_FRAMES` in `src/game/pianistArt.ts`. The middle 128 pixels of a cell have the geometry of a generated outfit cell, so the floor draws him at the size of every other figure; the extra width keeps outstretched arms whole.

How the frames were made (a6api `gpt-image-2.6-flare`, `/v1/images/edits`, quality high, transparent background):

1. `render.mjs` draws the old code-drawn pianist large in four directions and at the piano. These renders were the only reference.
2. Job `base` in `jobs.mjs` redrew him in the club's paper-cutout style as one 1024 by 1536 sheet: front, left, right and back rows of standing, two walking steps and sitting. The same sheet layout as a generated player outfit.
3. `poses.mjs` lists every other pose as an edit of one cell of that sheet, enlarged 2.5 times on a transparent 1024 square: playing and drunk playing from behind, falling asleep on the keys, a bow, standing sad, stretching, hiccups, drunk swaying, waking with a headache, an apology, smoking, a drink at the bar, being sick, a drunk stagger and walking with a cigarette. `sleep-2` is an edit of `sleep-1`.
4. `process.mjs` resizes each answer to 1024, clears painted backgrounds, matches the head width of the source cell within 25 percent and places the feet on the source cell's feet line.
5. `assemble.mjs` packs the cells into the sheet. Poses painted facing right are mirrored by the game for the left.

Requests were sent through the local gateway (`npm run a6api -- serve`), four at a time and never retried automatically. Raw answers are not kept in Git.

The scripts in this folder are the ones that made the sheet. They write `raw/`, `src/` and `cells/` beside themselves; run them from a working copy of this folder under `artifacts/work/`, never in `docs/`. `render.mjs` needs the local preview server on port 5679.

The provider refused every wording of the sick pose that showed vomit. `sick-2` is drawn open-mouthed and bent over; `FloorLife.drawNight` draws the stream from his mouth while that frame shows, and the puddle where it lands.
