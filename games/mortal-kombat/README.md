# Mortal Kombat in Royal

The independent client package uses selected mk.js fighter frames (Sub-Zero and Kano) and arena 0 from https://github.com/mgechev/mk.js, pinned to revision 174149629e9b66f79995eaa204faf15695af43c1. Asset paths and SHA-256 hashes are in asset-provenance.json. The upstream README declares the software MIT licensed. The repository does not separately document the origin or licensing of Mortal Kombat character artwork. Confirm the necessary rights before commercial publication.

The shared Royal backend owns simulation, identity, account locks, escrow and settlement. The old mk.js peer-authoritative network controller is replaced by server simulation. There is no separate wallet or game microservice.

## Rules

- The cabinet is on floor 2, next to air hockey. Two distinct authenticated accounts approach the same cabinet in the same lobby.
- Equal stakes: 1, 2, 5, 10, 50 or 100 free virtual USDT from the existing shared games wallet. The cabinet uses the common demoWallet host singleton and opens the standard free top-up dialog. No blockchain transfer is required.
- Both confirm the same stake and current match. Changing the stake clears readiness.
- Both stakes reserve in one common virtual-wallet transaction after both confirmations. The available amounts decrease and reserved USDT increases; other games cannot spend the bank. A three-second countdown follows.
- One 90-second fight, 100 health each. Movement, jumping, punch, kick and block. The server alone decides collisions, damage and the result.
- A clean hit stuns a little shorter than the striker's recovery (punch 0.34 s against 0.42 s, kick 0.62 s against 0.65 s) and pushes the target back, kicks further. A target who blocks or steps away in that gap breaks the chain, so a first hit never guarantees a knockdown. Hits within one second form a combo; the third hit adds 4 damage and knocks the target down for 1.1 s, followed by 0.5 s of protection while rising. A block takes 2 damage, a short push and resets the combo. When both fighters strike in the same instant and one blow knocks the other down, the floored fighter's blow is lost; two finishing blows in the same instant remain a draw. These are design parameters; payouts depend only on the server's winner.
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
| Movement and attack | Accepted authoritative fighter state | mk.js frame sequence; movement and readable health bars | Held buttons release on blur, close and hidden tab. No attack controls in chat input. |
| Hit or block | Increased server hitSeq with the server's hit record (side, punch or kick, blocked, combo, knockdown) | Damage on the health bar; hit stop of 65, 95 or 150 ms, a decaying shake, a flash on the struck fighter and a rising damage number or BLOCK; shared host cues: hit for punches and kicks, an added thud for kicks and knockdowns, block for blocks; 2-HIT COMBO and KNOCKDOWN callouts; no new audio context | No replay on reconnect or initial snapshot; muted preferences respected. Check hit readability and sound alignment on speakers and headphones. |
| Fight begins | Both USDT reservations committed | Countdown 3, 2, 1, then a short FIGHT! callout | Closing in funding refunds; normal close after start surrenders. |
| Victory | Durable settlement confirmed | Winner name, exact payout and fee. No celebratory sound on a pending payment. | Reopen shows the saved state; no repeated reward effects or financial operations. |
| Draw or cancellation | Confirmed refund | Explicit refund message; no winner celebration | Verify exact ledger reconciliation and idempotency. |

Knockout shows KNOCKOUT with a stronger shake and cue; falls play once and stay down, a knockdown plays the fall back as the fighter rises. On phones a d-pad takes one finger for stepping, jumping and jumping forward; punch, kick and block are separate large buttons. Ctrl, Cmd and Alt shortcuts stay with the browser. Reduced motion freezes decorative sprite cycling, the shake and rising numbers. All actions and results remain readable without sound. RU and EN labels are provided. Sound quality on physical speakers, wired headphones and Bluetooth requires listening verification; automated tests do not establish pleasantness.
