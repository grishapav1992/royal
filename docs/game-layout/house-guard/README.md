# The painted house guard

`public/assets/security/house-guard-v2.webp` holds every pose of the club's house guard in cells of 288 by 336 pixels, eight to a row, in the order of `GUARD_CELLS` in `src/game/securityGuardArt.ts`. `houseGuardFrame` maps the 28 animation frames of `SecurityGuard` to these cells. The left profile is the right profile flipped by the game. Faces are not seen from behind, so the back view has no blink, glance, talk-open or look-down cells.

The radio backups that step out of the guard room have sheets of their own, described at the end.

How the cells were made (a6api `gpt-image-2.6-flare`, `/v1/images/edits`, quality high):

1. `render-guard.mjs` draws the old code-drawn guard large (front, right profile, back and a step) as the only reference.
2. Job `original` in `jobs.mjs` redrew the same man in the club's paper-cutout style as one 1024 by 1536 sheet: front, left, right and back rows of standing, two walking steps and sitting. The provider painted a dark background that matched his black clothes, so job `original-white` repainted that sheet on flat white.
3. `poses.mjs` lists every action pose as an edit of one cell of that sheet, enlarged 2.5 times on a white 1024 square (`src/cells/`): pointing, lifting, carrying while walking, the two throw steps, talking, shading the eyes, leaning in, blinking, glancing both ways, looking down and shaking a fist. Two edits give the back walking steps a single radio.
4. `process.py` clears the white background (flood fill from the border, then enclosed white areas outside the eyes), matches the feet line and hair line of the source cell, and tones the skin back to the old guard's brown.
5. `assemble.py` packs the cells into the sheet.

Requests went through the local gateway (`npm run a6api -- serve`), two at a time. The runner never repeats a generated request; an answer refused with `too_many_requests` goes back to the queue after a minute, at most four times per run. Raw answers are not kept in Git.

The scripts in this folder are the ones that made the sheet. They write `raw/`, `src/`, `cells/` and `out/` beside themselves; run them from a working copy of this folder under `artifacts/work/`, never in `docs/`.

## The guard room backups

The guard room door (`SECURITY_DOOR` in `src/shared/securityRoom.ts`, drawn by `src/game/securityDoorArt.ts`) stands on the first floor's back wall beside the elevator, in place of the second window. Players cannot go in. When the house guard radios for help, a backup steps out of it on the first floor (upstairs he comes up the stairs as before) and walks back into it after twenty seconds without work. The three backups take turns: a polyclinic guard, a film bodyguard and a concierge grandmother (`BACKUP_GUARDS`), each with an arrival line of their own.

Their sheets are `public/assets/security/<look>-v1.webp`, cells of 288 by 336 pixels in the order of `BACKUP_CELLS` in `src/game/securityGuardArt.ts`. They never chat at the bar or point, so those frames fall back to standing. `BACKUP_ART` gives each figure its own display scale.

How they were made: the standing and walking cells of each guard's draft sheet (the three draft jobs in `jobs.mjs`) were cut into `src/cells/<look>-<view>.png`, enlarged on white like the house guard's. Job `backups` (`backupPoses` in `poses.mjs`) edited those cells into the same action poses as the house guard and saved them as `raw/<look>/<view>-<pose>.png`. `process_backup.py <look>` clears the background, keeps the enclosed white areas the standing cell of that view has (eyes, lenses, a white shirt), stands each pose on the same feet line and writes the sheet. No skin toning is applied: each backup keeps the colours of his own draft.

Two fixes on the way: the bodyguard's white sheet came back at 2562 by 3840, so it is scaled to 1024 by 1536 before cutting; the grandmother's grey bun was lost when her grey painted background was cleared, so her back cells were repainted alone on white (`backWhite` and `backStand` in `poses.mjs`) and scaled to the height of her front cell.

`contact.py` lays processed cells out for review. `preview.html` with `preview.ts` plays every animation of the house guard sheet with the game's frame timing, and `door.html` with `door.ts` shows the door opening with the backups beside it (open both through the local stand's Vite server). `record.mjs` records a preview page into frames for a GIF.
