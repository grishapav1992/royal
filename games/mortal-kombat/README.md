# Night Fight (Ночной бой) in Royal

The game identity stays `mortal-kombat` for the server, wallet records and accepted fights; players see the name Night Fight. Both fighters, the arena (the club rooftop at night) and the floor cabinet are original and drawn in code: `arena.ts` paints each fighter from joint poses for every server action and interpolates between them, and the phone view uses a camera that follows the fighters. No mk.js frames, Mortal Kombat characters or arenas are loaded any more. The old mk.js files under `public/assets/mortal-kombat/` and their `asset-provenance.json` are no longer referenced by the module and wait for an explicit decision to delete them.

The shared Royal backend owns simulation, identity, account locks, escrow and settlement. The old mk.js peer-authoritative network controller is replaced by server simulation. There is no separate wallet or game microservice.

## Rules

- The cabinet is on floor 2, next to air hockey. Two distinct authenticated accounts approach the same cabinet in the same lobby.
- Equal stakes: 1, 2, 5, 10, 50 or 100 free virtual USDT from the existing shared games wallet. The cabinet uses the common demoWallet host singleton and opens the standard free top-up dialog. No blockchain transfer is required.
- Both confirm the same stake and current match. Changing the stake clears readiness.
- Both stakes reserve in one common virtual-wallet transaction after both confirmations. The available amounts decrease and reserved USDT increases; other games cannot spend the bank. A three-second countdown follows.
- One 90-second fight, 100 health each. Movement, jumping, punch, kick and block. The server alone decides collisions, damage and the result.
- Winner receives 95% of the entire pot, including the winner's original stake. The casino fee is 5% of the pot. Two stakes of 100 pay 190, with 10 recorded as commission.
- Equal health at timeout or simultaneous knockout refunds both stakes without commission.
- Closing the game after funding is a surrender. Closing while funding cancels with a refund. An interrupted connection has 20 seconds to reconnect. If both disconnect, both stakes return.
- Escrow and settlement survive response loss and repeated calls. Unknown funding responses keep the same match and block new charges; after 20 seconds the server cancels funding. A durable cancellation tombstone blocks delayed funding requests. The common account-store sweeper refunds orphan escrow after its 150-second deadline, including after game-server restarts. Holds, refunds, payouts and commission remain in the existing common virtual ledger.
- Reopening finished combat never repeats a debit or payout. A new fight creates a new server match identity and requires both readiness confirmations again.

## Feedback specification

Exact PvP qualification covers every stake and decisive/refunded outcome through the common journal replay, with 95% aggregate return on decisive fights and 100% on refunds. This is not a probability estimate for an individual player. See [qualification](../../docs/game-math/qualification.md) and the generated evidence for rules 2. The build gate checks the source hashes; CI reruns the exhaustive qualification.

Timings are game design parameters, not research thresholds. All health and monetary feedback follows server state.

| Event | Condition and significance | Visual and sound | Interruption and verification |
| --- | --- | --- | --- |
| Movement and attack | Accepted authoritative fighter state | Joint poses interpolated per action, a short visual spread when the fighters stand closer than their drawn bodies; wide health bars in the player cards | Held buttons release on blur, close and hidden tab. No attack controls in chat input. |
| Hit or block | Increased server hitSeq | Spark on the target, floating damage number, white trail on the health bar, short card flash and a slight shake on a clean hit; blue spark and quieter host hit cue on a block; no new audio context | No replay on reconnect or initial snapshot; muted preferences respected. Check hit readability and sound alignment on speakers and headphones. |
| Fight begins | Both USDT reservations committed | Countdown 3, 2, 1, followed by combat | Closing in funding refunds; normal close after start surrenders. |
| Victory | Durable settlement confirmed | Winner name, exact payout and fee. No celebratory sound on a pending payment. | Reopen shows the saved state; no repeated reward effects or financial operations. |
| Draw or cancellation | Confirmed refund | Explicit refund message; no winner celebration | Verify exact ledger reconciliation and idempotency. |

Reduced motion stops the shake, flames, breathing, embers and number drift; poses still change so every action stays readable. All actions and results remain readable without sound. RU and EN labels are provided. Sound quality on physical speakers, wired headphones and Bluetooth requires listening verification; automated tests do not establish pleasantness.
