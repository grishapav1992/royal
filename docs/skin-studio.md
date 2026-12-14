# Paid character skins

Actual generated artwork receives [short visual descriptions for NPCs](skin-npc-context.md), independently of the player's original request.

The first-floor atelier is recessed in the back wall, left of the upstairs door, with an elderly gangster tailor, mirror and suit rail. The casino wall is now 275 world units tall. Its ceiling extends upwards without changing floor movement coordinates. The counter finishes at the wall base and adds no floor obstacle. Royal Fruits was moved down to clear the shop and its approach. Chandeliers were removed. Click the atelier to walk to it and open the order window; E also opens it when standing near the counter. The profile's `Образы` button provides quick access.

## Local preview

Run `npm run dev:atelier` and open `http://localhost:5187`. Every local account with a selected character receives a one-time $50 test credit, including accounts registered from the normal login screen. New accounts are checked every two seconds; repeated checks and restarts never reset or double-credit a spent balance. Credits use the ordinary shared game wallet and its ledger. The helper refuses any database except the isolated local atelier database on 127.0.0.1:55587. The optional test login is `tailor@atelier.local`, password `AtelierLocal2026!` for a new stand (an existing stand may still use `AtelierLocal2026`); after the verified real generation its balance is $40 and one chosen outfit is in the wardrobe. The launcher uses separate game and payment services at ports 2587 and 2588, with persistent data in ignored `.tmp/atelier-local/`. External deposits and withdrawals are disabled on this stand. Image generation uses the actual configured provider and its billing.

The server reads `CODEX_SALE_API_KEY` from the ignored `.env.local-atelier` or `.env`; no key is embedded in client code or logs. Stop the launcher with Ctrl+C. Restarting preserves the local account, balance, wardrobe and interrupted jobs. This launcher is a development tool and refuses production mode.

The profile's `Образы` button opens the atelier. New atelier orders cost $1 from the player's existing shared game balance and produce two complete original designs. Zhora in the toilet opens the same fitting and wardrobe service: his orders cost $5 and produce exactly one design. Both use one shared wardrobe and permit at most one unresolved order per account. The player previews four directions and standing, walking and sitting poses, then permanently selects one. Only the selected design enters the wardrobe and may be equipped. Other candidates are deleted. A new prompt is another paid generation. Existing free character selection remains available.

Every new order creates a complete new character from its text description alone. No current portrait, generated sheet or previous prompt is sent to the provider. The face, expression, hair, body and outfit are invented anew within this casino's South Park paper-cutout style. Even stale clients' optional reference field is discarded by the server. Image quality and consistency remain probabilistic.

## Configuration and theme

Server-only `CODEX_SALE_API_KEY` uses the existing codex.sale account. Compose and `.env.example` select `gpt-image-2.5-flare` through `CODEX_SALE_SKIN_MODEL`, chosen by the owner after a live three-model comparison on 24 October 2026. Direct Node startup without this variable retains the provider fallback `gpt-image-2`; set the variable explicitly to use Flare. Requests use `/v1/images/generations`, one transparent 1024 by 1536 PNG per design, high quality, with two concurrent JSON calls for an atelier order or one JSON call for a Zhora order. No provider credentials reach the browser.

The Flare rollout changes only the model passed to the currently installed provider through the game container environment. It preserves the installed host, provider endpoint, generation count, wallet rules, saved outfits and player data. Other atelier changes in main require their own application release. A single comparison sample took 38.5 seconds through codex.sale; this is an observed request duration, not a latency guarantee or a proof that every animation frame is correct.

The atelier uses the existing shared game wallet. It does not require or enable NOWPayments, deposits, withdrawals, a second balance or a payment microservice. Without image generation credentials it shows unavailable and creates no charge. Provider credentials are configured locally in the ignored `.env.local-atelier` file; they are not printed or committed.

The deployment's theme is fixed by `SKIN_THEME` in `src/shared/skinStudio.ts` and `SKIN_STYLE` in `server/skinImages.ts`. The client cannot choose a different theme. Saved jobs, assets and equipped appearances carry the theme identifier. When adding another casino, define its own theme profile, style/reference art, renderer contract and wardrobe scope. Do not relabel the existing theme or reuse its wardrobe for another style.

## Money and recovery

Purchases are recorded in `skin_purchases` in the game database. The server fixes each new offer in SKIN_OFFERS: atelier 100 cents ($1), Zhora 500 cents ($5). The accepted job stores offer_id, price_units and variant_count; the purchase stores amount_cents and offer_id. Clients cannot submit their own price or count. Existing rows are migrated with the historical 1,000-cent price ($10), and the legacy Nile bridge retains that contract. Reserve, capture and refund use the generation UUID and the same `account:<id>` transaction lock as games. A reservation debits the shared available balance once and writes an atelier entry in its ledger. Capture confirms that reservation without a second debit. A generation failure returns the purchase's original amount with a refund entry, even after switching shops or changing current offer prices. Replayed requests and concurrent calls never repeat a debit or refund.

The exact sum of pending skin-purchase amounts participates in the shared wallet's capacity calculation, preserving room for a refund while other games or deposits change the available balance. Insufficient funds prevent image requests. No production test credits are installed; the local funding helper refuses every database except its isolated localhost stand.

The game persists a job before making image calls. A worker reserves payment, requests the promised one or two sheets for new orders and validates dimensions, transparency and sixteen separate silhouettes. All candidates are stored before capture. A failed generation refunds the reservation and exposes no partial results. Jobs use a ten-minute database lease with fencing. A stale image request is refunded instead of generating or charging again. A ready job survives page closure until the player chooses. One unresolved generation per account and a ten-per-hour limit apply.

Candidates are private to the owner. The chosen immutable PNG is public for rendering to other players. The ordinary character update API rejects generated appearances; only ownership-checked studio endpoints equip them. Account events and room state distribute the selected appearance across lobby processes. Generated artwork is stored as PostgreSQL BYTEA, so it follows database backup and persistence, with no new Docker volume.

## Rendering

Worker updates are fenced by a unique lease token and expiry checked under the job's row lock. A late image response cannot restore a refunded job. Replaying a completed choice returns the saved result without re-equipping an old outfit. Each job stores its promised variant count. Existing jobs retain three candidates; new atelier jobs use two and new Zhora jobs use one. No existing wardrobe artwork is regenerated or overwritten. The open atelier refreshes the ordinary game wallet. Its generation label stays constant during background polling.

Each sheet has four direction rows (front, left, right, back) and four pose columns (standing, left step, right step, sitting). The renderer cycles whole standing, left-step and right-step figures from the requested direction. The complete drawn arms and legs move together, with no artificial cuts through the body or joints. The normalized cells share the same scale and foot baseline. Sitting uses the sitting column, with a cup overlay for drinking and body motion for reactions. Head, arm and expression animation is not independently rigged in this first version. Failed artwork downloads retain the base character and retry three times.

## Validation and release

Local full-flow verification on 22 October 2026 used three real generated sheets through the game UI. One design was selected and equipped; its appearance survived a page reload, both unselected assets returned 404, and the local available balance changed from 50,000,000 to 40,000,000 units with zero reserved. Evidence and screenshots are saved in ignored `artifacts/skin-studio/local-full/`. Regression tests additionally cover late workers, replayed choices, discarded legacy references, old three-candidate orders and delayed balance synchronization.

Tests cover shared-wallet reservation/capture/refund, refund capacity, concurrent purchases, concurrent choices, ownership, request replay, provider failure, crash recovery, HTTP authorization, candidate privacy, preview controls and mobile layout. The actual codex.sale edit endpoint returned one image in 51 seconds during the smoke check; its sheet passed normalization after silhouette-based alignment. This is a sample latency, not a service guarantee.

Run `npm run test:skins` for server regressions and `npm run test:skins:ui` for browser checks. Temporary PostgreSQL databases explicitly use UTF-8 on Windows so the existing emoji profile cases remain valid.

Production release history is recorded in `deployment/SERVER.md`. A release updates the common host/backend while preserving the existing payment service and its configuration, compare against fresh production sources, preserve parallel work and production environment/volumes, and follow AGENTS.md and deployment/SERVER.md for main synchronization, backup, image tagging and deployment recording.

## Walking correction, 27 October 2026

The event is actual actor movement; facing comes from movement state and remains fixed within each direction's walking loop. Whole prepared poses provide the arm and leg movements. The six phases use standing, left step, left step, standing, right step and right step at the shared game rate of 12 frames per second. Stopping returns to the standing pose. The fitting room uses the same phases, renderer and cadence. The earlier lower-leg rotation introduced detached joints and froze the arms, and has been removed for both new and saved skins. No wardrobe image is regenerated. Sitting, drinking and game reactions retain their existing complete poses. Browser regressions check that hands move relative to the head, feet alternate, and the connected figure stays intact in every direction and phase. These are game-specific presentation choices, not perceptual thresholds.

## Walking alignment, 30 October 2026

Whole generated poses can have different head positions or a reversed profile even when they share a direction row. Loading a sheet now measures its walking cells against that row's standing head on a small RGBA thumbnail. Each complete pose receives one translation and uniform scale around the ground anchor. A reversed profile is mirrored as a complete figure when it matches the reference better. An unusable cell uses the complete standing figure. Arms, legs, clothing and their connections remain intact; bodies are never sliced into separately rotated pieces.

The shared renderer applies this once per loaded sheet in both the room and the fitting preview. Existing immutable PNGs, saved choices and payments are unchanged. Alignment does not make an image-generation request. Sitting and reactions retain their original poses. The bounded search and similarity cutoff are conservative engineering choices for the casino's paper-cutout style, not perceptual or scientific thresholds. Regressions use shifted, resized and mirrored complete figures and verify fixed head/ground anchors, moving connected limbs and monotonically leftward travel while holding Left in the real fitting component. Run `node --import tsx --test server-tests/skin-pose-alignment.test.ts` and the existing skin UI suite.

## Interactive fitting room, 25 October 2026

New orders offer two designs. Each candidate has a front thumbnail and a try-on button. The same atelier dialog contains a walkable fitting room using `drawGeneratedSkin` and `movementFacing`, exactly as the game renders generated artwork. Click or tap the floor, hold WASD or arrow keys while focused in the room, or hold the directional buttons. The sitting button checks the game's seated pose. Trying a candidate does not equip it, save it or send a movement request. Saving the selected candidate remains the explicit permanent choice. Already paid three-candidate orders retain every promised candidate.

The six game walking phases follow actual local movement, stopping returns to the standing cutout, and sitting is explicit. The second motion stage adds subtle resting breath with the feet anchored; the preview has no audio. Closing, changing account, losing focus or hiding the page clears input. The animation loop stops when the dialog closes. Resizing preserves the relative horizontal position. Wardrobe skins can also be tried without changing the equipped skin. When a different order becomes ready, the room automatically switches to its first new candidate; refreshes of that same order preserve the candidate being tried.

Browser coverage checks keyboard and floor movement, touch-sized directional controls, sitting, switching candidates, close/reopen, account changes, explicit selection and mobile overflow. The isolated local atelier initializes the wallet entry before importing the funding helper to avoid its pre-existing ESM import cycle; production wallet behavior is unchanged.

## Character motion, second stage, 27 October 2026

Live actors and the fitting room share a distance-driven gait. One cycle covers 77.5 world units, preserving the existing 12 phases per second at normal speed (155 units/s). Sprint and slower motion advance with actual rendered travel; turns preserve fractional progress. A stale moving flag holds the current pose briefly, then plants the feet after 150 ms without travel. Stopping plants them immediately, including during an idle animation delay. Jumps and long update gaps do not accumulate footfalls. These values are presentation choices for this game, not research thresholds.

| Event | Visual and sound | Interruption and verification |
| --- | --- | --- |
| Actual travel crosses each half-cycle | Whole walking pose reaches planted phase 3 or 0. Existing step sound and fading footprint fire once at that same update. The existing distance attenuation and sound mix remain. | No travel produces no sound or footprint. Stops reset the gait; turns retain it. Reduced motion suppresses footprints. Compare normal, sprint, different frame rates, stalls and resumed movement. |
| Standing or sitting without another action | A small whole-figure breath (0.8% vertical, 0.3% horizontal, 4.2 s cycle) fades in over 0.5 s. Feet stay anchored, including in the fitting room. Individual actors have different phases. | Walking, drinking and game reactions reset the decoration. Reduced motion uses exact base scale. Closing the fitting room stops its loop; changing skins resets its motion state. |

The preview uses the live scene's reduced-motion choice and the same reference speed. It has no sound. The existing complete-pose artwork renderer is unchanged. Tests verify logical sound-to-pose alignment, not physical device latency or subjective listening quality. Phone speakers, headphones and Bluetooth have not been separately measured for this update. The full host with chat must also be checked on desktop and mobile before release.


## Local dual-offer update, 5 November 2026

This is a cosmetic service, with no wager, random monetary award or change to game availability. Level reward generation rights remain an atelier offer with two candidates and do not pay for Zhora orders. A ready single-candidate job is already selected for saving; the user can try it on before saving. Current shop headings and prices stay separate from the immutable terms of an unresolved older order. One persisted pending UUID per account recovers the original offer even after moving to the other seller.

The local preview uses the existing configured image provider. Automated checks substitute image responses and never spend the provider balance. Common-wallet source changes require fresh qualifications and compatibility evidence; the historical ten-dollar holds and already accepted game rounds are covered by docs/game-math/skin-offers-20261105/accepted-rounds.test.ts. This update has not been deployed to production.

## Atelier window redesign, 28 November 2026

The approved mockup is the design canvas "Ателье: редизайн" (https://claude.ai/artifact/KfMfjXXcZyfuSLCLWsFTZF). The visual style is unchanged: the cream window, burgundy actions, teal selection, the booth's burgundy and gold sign and the existing tailor artwork. Prices, offers, variant counts, the shared wallet, refunds, reward generations, saved outfits and the server API are unchanged.

New outfits are ordered only at a seller's counter: the tailor on the first floor (`open('atelier')`, reached through the hall) and Zhora in the toilet (`open('janitor')`). The profile button is now `Гардероб` (`open('wardrobe')`). It tries on and equips saved outfits and never shows the order form; the submit handler also refuses orders outside a shop view. A paid order that is drawing or ready still appears there as the `Заказ у портного` tab, so a ready order can be taken without walking back. The level reward button is `Идти к ателье`. Both it and the wardrobe button call `ClubHost.goToAtelier()` after their dialog's close handler has unlocked the world. On the first floor the player walks to the counter and the atelier opens on arrival. In other halls `RoomScene.guideToAtelier()` marks the next doorway toward the first floor on the hall map (`hallLinkToward`), and the player walks on alone; reaching the counter clears the mark. In casino mode the wardrobe offers `Перейти в клуб`. There is no server check of the player's position: an old page or a direct request can still order at the same price.

Layout: the booth sign is the header. On desktop the fitting room is on the left and the order and wardrobe tabs are on the right. On phones the fitting room comes first and the take or equip button stays at the bottom. The fitting room draws the empty booth, the tailor from `tailor-poses-v1.png` behind a cropped counter, and a parquet floor in front of it; Zhora's corner uses plain tiles. The player walks on that floor only and never behind the counter. The tailor works while an order is drawing and greets when it becomes ready; reduced motion keeps him still. Candidates and saved outfits hang on a rail as cards; a tap tries one on. A single `Забрать «…»` button keeps the selected candidate, and a single `Надеть «…»` button equips the selected saved outfit. Card names come from the artwork description, with `Вариант N` and `Образ N` as the fallback. While the tailor draws, three steps show accepted, drawing and fitting.

A negative frame interval no longer moves the fitting-room figure backwards. Checks: `npm run test:skins:ui` (21 tests, including the wardrobe-only and ready-order-from-wardrobe cases) and the level reward case of `playwright.progression.config.ts` on the real local stand. Not deployed to production.

## Front and back walking, 30 November 2026

A generated sheet drew its front and back steps with crossed legs and the toes turned apart, so walking toward or away from the viewer looked broken. Image generation often gets these two rows wrong, while the profile steps are usually correct; the sheet check counts figures and transparency, not leg poses. Walking in the front and back rows now draws the complete standing figure, raised by up to 0.9 native pixels mid-step and rocked by up to 0.045 radians around its planted feet in the existing six-phase cycle. Profile rows keep their drawn steps and pose alignment. Sitting, drinking and reactions are unchanged. This applies to every saved outfit without regenerating artwork.

The sprite sheet prompt now also asks for front and back walking legs side by side that never cross, with both feet pointing the same way as the body, and for profile feet pointing in the facing direction. This affects new orders only and lowers, but does not remove, the chance of a poor sheet. The rocking amplitude is a presentation choice for this paper-cutout style, not a perceptual threshold. Browser regressions check that profile hands and feet still alternate, front and back feet stay planted, the standing figure rocks and every frame stays connected.

## Animation contract and procedural steps, 10 December 2026

With the 30 November change, front and back walking showed a standing figure that barely moved, and players reported that walking up and down had no animation. `src/shared/skinFormat.ts` now defines one contract for every generated outfit:

- Sheets: the body sheet (1024×1536, rows front, left, right, back; columns stand, step A, step B, sit) is always required. A mount sheet (1536×1024, the same rows; columns idle, move A, move B) is reserved for the ride, drive and hover outfits of the next stage. An outfit without a manifest is `format 1, walk`, which covers every outfit saved so far.
- Animations: idle, walk, sit, drink, sitdrink, game, win, lose and slide. Nothing else is drawn for any outfit. Emotes stay sprite transforms. `SKIN_ANIMATION_SOURCE` records which sheet each one uses on foot and mounted. Seats, drinks, cabinets and slides always use the body sheet.
- Rule: a walking frame is never a still copy of the standing figure. `bodyClip` picks the pose and motion for each atlas frame.

Front and back rows, and profile rows whose drawn step failed alignment, use procedural steps. When the sheet loads, `measureStandingLegs` (`src/game/skinStepMotion.ts`) measures the standing pose of each row at half resolution. It takes the leg area from the hips to the feet (8 to 30% of the figure height), the leg width from the feet, and the transparent gap between the legs. While walking:

- Parted legs lift in turn from the hips, by up to 1.7 native pixels. The body leans 0.03 radians over the planted foot.
- A skirt or robe has no gap, so its hem swings 1.2 native pixels to alternate sides while the figure rises by up to 0.6 pixels.
- If a figure cannot be measured, it still rises and rocks as before.

The pieces overlap by 0.6 native pixels at the hips, so no seam shows. Hands beside the legs stay outside the moving area. Profile rows with a usable drawn step are unchanged. This applies to every saved outfit without regenerating artwork, and it uses no generation requests.

The amplitudes are presentation choices for this paper-cutout style, not perceptual thresholds.

## Quality check and free redraw, 10 December 2026

The server used to reject only malformed sheets, and the payment was captured before the player saw the variants. Two protections now apply to every order: atelier, Zhora and free level generations.

**Quality check before charging.** `skinQualityIssue` in `server/skinImages.ts` runs on the normalized sheet, at the shared scale, before the payment is captured. A sheet is rejected when:

- a standing figure is under 250 of 352 pixels tall, usually because one wide pose (big ears, wings) shrank the whole sheet;
- standing heights differ by more than 15% between directions;
- a walking pose is outside 88 to 112% of the standing height in its row.

A rejected variant raises `SkinQualityError`. The order is refunded through the existing all-or-nothing path, with the message «Портной забраковал вариант: персонаж вышел не по меркам.».

The limits were calibrated on the 32 outfits saved in production on 10 December 2026, read with the owner's permission and deleted after measurement:

- standing heights ranged from 198 to 348;
- the direction spread reached 1.117, from a snorkel shown above one view;
- steps ranged from 0.956 to 1.051 of the standing height.

The first estimate (282 pixels, 10% spread, seated pose below 95% of standing) would have refunded 18 of the 32. The seated rule alone would have refunded 14: seated poses of this big-headed style are only 3 to 5% lower than standing, so seated height is not checked. With the current limits only one saved outfit fails, a character with very large ears drawn at 198 pixels.

On the same sheets, `measureStandingLegs` found parted legs in 36 of the 64 front and back views. The other 28 have touching trouser legs, a skirt, a kart or a ball, and swing their lower edge instead. No view was left without motion.

**One free redraw.** While an order is ready and nothing has been taken, the player can ask the tailor to redraw it once (`POST /api/skin-studio/regenerate {jobId}`). The job keeps the `ready` state in the database. Its `redo_state` moves from `pending` to `running` to `done`, and `redo_attempts` counts tries. Snapshots report the order as `regenerating` and hide its variants.

A redraw never calls the payment service. New variants replace the earlier ones in one transaction, only when all of them pass. A failed or rejected redraw keeps the earlier variants and can be retried, up to three attempts. An interrupted redraw is not repeated automatically: the earlier variants stay and the player decides. Taking a variant is refused while a redraw runs. Each redraw spends one generation request per variant from the provider balance.

## Travel options by level, 10 December 2026

- A free level-reward order in the atelier offers one travel option next to the brief: on foot, riding (from level 10), on wheels (from level 20) or flying (from level 30). Options accumulate. Paid orders and Zhora's shop always walk; the server refuses any other option without `rewardGrantId` (400) and below its level (403). Thresholds live in `LOCOMOTION_UNLOCK_LEVEL` in `src/shared/skinFormat.ts`; the level is read from `progression_players`.
- An outfit has exactly one option, chosen at order time. Level rewards, free spins, prices and speed are unchanged.
- Migration `skin-studio-locomotion-v1` adds `skin_jobs.locomotion` (default `walk`) and `generated_skins.mount_image`. A replayed operation with a different option is a 409.
- A ride, drive or hover variant is ready only when both sheets pass: the body sheet and a second request at 1536 by 1024 (4 directions by waiting and two moving poses). `normalizeMountSheet` merges loose parts such as wheels, puts every group on one line at one shared scale (512 by 512 cells, up to 496 points tall against the body's 352, so the rider keeps about the walking size) and rejects moving poses that differ from the waiting pose. A failed sheet returns the free generation as before; there are no partial results. Only the text endpoint is used; a reference image through `images/edits` needs a paid trial first.
- `/api/skin-studio/assets/<id>/manifest` and `/mount` follow the body sheet's access and cache rules. Old outfits answer `{ format: 1, locomotion: 'walk' }` and have no mount sheet.
- The client loads the manifest after the body sheet and builds a second atlas `<key>^mount` with 64 by 64 cells, named like the body frames (walk 0 to 5, idle 6 to 9), so the hall swaps the atlas only. The character rides while walking or waiting and gets off for seats, drinks, games and slides with a short dust puff. Other players see it from the same `skinId`; the appearance format is unchanged.
- Server tests: `server-tests/skin-locomotion.test.ts`; UI tests: `tests/skin-locomotion.spec.ts`. RTP proofs of royal-coins and royal-fruits were requalified because `server/skinStudio.ts` and `server/progression/skinGenerations.ts` are proof sources.

## Drawn steps in every direction and the gait from the brief, 10 December 2026

- Front and back walking now use the sheet's own walking poses, like the profiles, so the arms swing and the gait is the generator's. `frontStepsUsable` in `src/game/skinStepMotion.ts` compares the lowest tenth of each step with the standing feet; a row whose step feet reach beyond the standing feet by more than a fifth of their width (spread or thrown aside) falls back to the procedural steps of 10 December. Crossed shins whose feet land where the standing feet are are not detected.
- The body brief asks for the character's own way of moving from the player's text (a soldier marches with high knees and stiff swinging arms, a thief sneaks), arms swinging opposite to the legs in every row and, facing or away, a clear knee lift with the legs under the hips.
- A paid trial sheet for "Индийский солдат марширует" on 10 December drew a real march: knee to the belt and swinging arms facing and away, long strides in profile; both rows pass the feet check. A first rule based on the feet width wrongly rejected the back row, where a high knee leaves one planted foot.
- On the 32 outfits chosen in production on 10 December (read with the owner's consent, sheets deleted after measuring), drawn front steps are used for 32 and back steps for 31; the one fallback is a figure walking on its hands, whose back and profile steps fail alignment. One outfit (a Spider-Man parody) still turns its feet outward on front steps: foot direction is not measurable from the feet band, its feet reach only 0.08 of their width past the standing feet while correct marching and striding steps reach up to 0.16.

## Gait from the brief, 10 December 2026

- Each variant gets one gait from `SKIN_GAITS` (normal, march, sneak, waddle, bounce, shuffle, dance, float), stored in `generated_skins.gait` (migration `skin-studio-gait-v1`, empty for older outfits, which walk normally).
- A manner the player names in the brief wins: `briefGait` in `server/skinDescriptions.ts` reads fixed word stems only (marches, sneaks, waddles, skips, shuffles, dances, floats). Otherwise the existing caption request picks the gait from the drawing; the brief still never reaches the caption model, so captions shown to club characters describe only what is drawn. No extra provider request is made.
- `GAIT_MOTION` in `src/shared/skinFormat.ts` sets bob, sway, crouch, the waiting motion, a hover height and the cadence (steps per distance). The speed across the hall is the same for everyone. Sips and seated poses ignore the gait so the drawn arm meets the cup.
- The manifest carries the gait; while a chosen outfit's caption is still pending it is cached for 60 seconds instead of a year. The client reads the manifest beside the body sheet (at most 4 seconds), so frames are painted with the gait. Wardrobe and atelier cards show "Походка: …" for any gait except normal; the fitting room exposes it as `data-gait`.

## Alternating front and back steps, 14 December 2026

The fitting room starts the character halfway between the counter and the lower limit on opening or changing outfits. Starting eight pixels from the edge previously stopped a normal downward walk before its first lifted foot.

The renderer checks each front and back pair once at load time, after the same scale, shift and mirror correction used by the game. It estimates the planted foot from the centre of the opaque pixels in the lowest 3% of the figure. The two steps must support opposite sides of the standing feet. For wide poses it also checks for flat feet sliding together and a silhouette that narrows over the centre like crossed shins. A single planted boot beneath a high knee can still pass. These are silhouette heuristics. They cannot infer every leg pose hidden under clothing or props.

If both steps are individually sound but lift the same foot, the renderer looks for a symmetric join across the second pose's waist or torso. It reflects the artwork below that line to keep the original raised foot, sole and bent knee. The face stays in place. The join is rejected for visibly mismatched shoes, a poor match along the seam or a second contact still on the same side.

If a pair cannot be recovered, that direction uses the standing figure. Each visible foot rolls from the cap to a rounded sole and back, using the boot's own colour. The heel and toe exchange ends between front and back views. The sole covers the shin less as the foot lands. A central notch between touching soles can separate the boots. Very wide or widely separated contacts and strongly mismatched widths skip the sole overlay. A continuous hem still swings as one piece. Other valid rows keep their drawn movement. The checks run on existing sheets without ordering more artwork or changing the stored appearance.

Run `node --import tsx --test server-tests/skin-step-motion.test.ts server-tests/skin-pose-alignment.test.ts server-tests/character-animation.test.ts` and the skin UI suite. The browser checks both feet across the six walking frames, the original sole and face markers, the exposed sole during landing and the first movement of a fresh outfit at desktop and mobile widths.
