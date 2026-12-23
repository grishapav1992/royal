# Game tables and the referee of the second floor

`public/assets/hall-tables/*-v1.webp` holds the painted chess table, chair, billiard table, air hockey table and the oval table for Tsu-e-fa. `public/assets/floor-life/npc/judge-v1.png` holds the referee: standing, two walking steps and sitting in four directions, and the poses whistle, winner, watch, clock and stop. Its cells are described in `src/game/npcFrames.json`.

Where the tables stand, their seats and their solid parts are in `src/shared/gameTables.ts`. `src/game/gameTableArt.ts` draws them; a plain table stays on screen until the pictures arrive. The rules of the limited tables are in `docs/pvp.md`.

How the art was made (a6api `gpt-image-2.6-flare`, `/v1/images/edits`, quality high, transparent background):

1. `refs.mjs` cuts the old tables and two members of the staff from a picture of the hall as references for size and style.
2. `jobs.mjs` has the requests for the tables and the base sheet of the referee. `poses.mjs` edits one cell of that sheet for every other pose.
3. `assemble.mjs <repository root>` trims the tables, puts the feet of the referee on one line and packs both into `public/assets` and `npcFrames.json`.

Requests go through the local gateway and are never retried automatically. The scripts write `raw/` and `src/` beside themselves; run them from a working copy under `artifacts/work/`. The raw answers are not kept in Git.
