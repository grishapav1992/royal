# Painted staff and street residents

`public/assets/floor-life/npc/<id>-v1.png` holds every pose of one character: the waiter, the cleaner, the janitor Semyon, the gardener, the hostess, the sommelier, the hall doorman, the two dancers, the street doorman Arkady, the taxi driver Gosha, the tourist Lyonya and the mascot. Cells are 192 by 192 pixels (the mascot: 192 by 256), eight to a row, in the order of `src/game/npcFrames.json`. As with the pianist, the middle 128 pixels of a cell have the geometry of a generated outfit cell, so a painted figure is as tall as the code-drawn one it replaces. Poses painted facing right are mirrored by the game for the left.

How the frames were made (a6api `gpt-image-2.6-flare`, `/v1/images/edits`, quality high, transparent background):

1. `render-ref.mjs` and `render-ref2.mjs` drew the old code-drawn figures large in four directions. `clean-ref.py` painted the hair that showed above or behind each hat in the hat's colour, so the generator would not copy a bare crown over the cap.
2. Job `<id>-base` in `jobs.mjs` redrew each figure in the pianist's paper-cutout style as one 1024 by 1536 sheet: front, left, right and back rows of standing, two walking steps and sitting. The mascot got a 1536 by 1024 sheet of eight poses.
3. `poses.mjs` and `poses2.mjs` list every other pose as an edit of one base cell, enlarged 2.5 times on a transparent 1024 square, or of an earlier pose (`pose:<id>`). This covers the work loops (tray, mop, shovel, watering can, cigarette, coffee, camera), the new actions and the walks carrying a tray, mop, can, shovel or camera.
4. `assemble.mjs` clears painted backgrounds, matches each pose's head width to its source cell within 25 percent, puts the feet on the source cell's feet line (380 of 384) and packs the sheets and `npcFrames.json`.

Requests went through the local gateway one at a time and were never retried automatically. The provider refused one wording of the waiter wiping a table; the table is now named in the prompt. Raw answers are not kept in Git. The scripts write `raw/` and `src/` beside themselves: run them from a working copy under `artifacts/work/`, never in `docs/`. The reference renders need the local preview server.

## In the game

`src/game/npcArt.ts` loads each sheet without holding the scene back; the code-drawn figure stays until it arrives. Clips change frames sharply, with no blending, on the floor clock, so every open floor shows the same beat.

- Waiter: walks with the tray, sets the drinks down and bows at a table, polishes a glass, yawns and wipes a table at the bar.
- Cleaner: walks with the mop, mops in two strokes, wrings the mop, wipes her brow, and scolds a player who walks over the wet floor.
- Hall doorman: opens the door for an arrival, bows to whoever leaves, watches the hall and yawns.
- Dancers: waltz in two frames, bow to each other at the start, he applauds and she curtsies at the end, every nine seconds she twirls and dips.
- Hostess: greets, writes in the book, answers the phone, points at the rules board.
- Sommelier: walks with the flutes, pours, swirls a glass, nods.
- Gardener: walks with the can, waters in two frames, wipes his brow, trims a plant, talks to the parrot.
- Semyon: shovels, throws snow, leans on the shovel, warms his hands.
- Arkady: greets, brushes snow off his coat, stamps his feet, rubs his hands.
- Gosha: coffee and cigarette in two frames, checks his watch, leans on the taxi, talks on the phone, stretches.
- Lyonya: frames a shot, the flash, looks at the picture and laughs, reads a map, takes a selfie.
- Referee of the second floor (`judge`, added with the limited tables): see `docs/game-layout/game-tables/README.md`.
- Mascot: waves, poses, dances, rests, gives a high five, bows.
