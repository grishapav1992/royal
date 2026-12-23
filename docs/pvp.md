# PvP and the shared Nile wallet

The only player-facing currency is test USDT on TRON Nile. Native slots, persistent casino sessions and PvP use the existing Nile play journal. No demo balance is imported or converted into USDT. Separate demo wallet controls, provider demos and the three client-only practice card tables are hidden. Historical definitions and data remain intact. Mainnet and withdrawal behavior is unchanged and is not enabled by this release.

## Limited tables on the second floor (prepared on 23 December 2026, not published yet)

These rules replace the statements about chess, pool and hockey below. Tsu-e-fa and the card games keep the rules of the next section. The backend has to be published before the client.

- The second floor of one room has six chess tables, three pool tables and two hockey tables: `src/shared/gameTables.ts` is the only list, for the server, the hall, the menus and the map. One pair takes one table. There is no private table any more, so a seventh chess pair has to wait.
- A personal invitation takes a table when it is accepted (`table` in the match, frozen in the same transaction). Two pairs that accept in the same moment can never get the same table. When all are taken, the acceptance is refused with `Все столы заняты` and costs nothing; the game is also disabled in the player menu.
- Both characters then walk to their own seats by themselves, also from another floor. The game opens and both stakes are taken in one transaction only when both sit there. They have three minutes. A late, cancelled or failed meeting frees the table at no cost. Standing up before the start withdraws the readiness.
- Without an opponent a player sits down at a free table and waits: `invite` with `targetId: null` and `table`. Anybody may sit opposite. Standing up, leaving the floor or ten minutes withdraw the offer. No stake is held meanwhile.
- `Ещё раз` keeps the table and the sides (`flip`). A pair that only sits after a game gives the table back after a minute. A table where somebody still sits is not offered to others.
- During a match a player who reloads the page or moves is put back on the own seat. Seats of the tables cannot be taken with the ordinary `sit` command.
- The snapshot has `tables`: the taken tables of this room with the short names, the stake and, for twelve seconds, the winner. It never contains account identifiers.
- The action `create` is refused for these three games, because it knows no table. A match accepted before the update has no `table` and is still played to the end under its old rules. A browser tab opened before the update cannot walk to a table: its match expires after three minutes without a charge.
- The referee (`src/game/Referee.ts`) only decorates. Every browser draws them separately from the same table list, so two players can see them at slightly different places. They whistle when a match starts, watch a game, look at the stopwatch when a player's time runs out (`table-late`), point at the winner and stop whoever comes too close to a running game. They never change a result or money. With reduced motion they stand at the tables without walking.

Checks: `server-tests/limited-tables.test.ts`, `server-tests/pvp-fairness.test.ts`, `tests/tsu-e-fa.spec.ts`. Art: `docs/game-layout/game-tables/README.md`.

## Current invitations from the hall (23 December 2026)

These rules replace the older statements below where they differ. Published on 23 December 2026 as `player-menu-20261223-v1`; see `deployment/SERVER.md`.

- A press on a player, on their button in the chat roster or E beside them opens a small menu above the character (`src/ui/PlayerMenu.ts`). The hall stays live: the player can walk, and a press elsewhere or Escape closes the menu. Two presses send an offer: a game, then a stake of 0.10, 1 or 5 USDT. `Другая` opens the nine qualified Tsu-e-fa stakes, or free input for the other games.
- `invite` works for Tsu-e-fa, chess, pool, hockey and the three card games. The server stores `offeredStake: true` and freezes the amount. The two players have to be on one floor when the offer is sent; distance does not matter, and a seated player can be invited.
- The recipient gets a card at the bottom of the hall and a sign above the sender (`src/ui/PlayerInvites.ts`, `src/game/MatchBadges.ts`). The sender sees `Ждём ответа` above the recipient and can withdraw.
- After acceptance the game opens for both where they stand. Hockey, pool and chess always get a private table, so the hall table stays free. Both stakes are taken in one transaction when both clients are ready. Decline, withdrawal, expiry and a failed preparation cost nothing.
- The balance is checked when an offer is sent and when it is accepted. Accepting an offer withdraws the player's own unanswered one. Two identical offers towards each other become one match.
- After a refusal the sender cannot invite the same player for three minutes (`PVP_DECLINE_PAUSE_MS`). A match between the two ends the pause. The other direction is not limited.
- The result shows `Ещё раз за ...`, which sends the same offer again.
- A press on a game table opens `src/ui/TableMenu.ts`: first the players who wait there, with their level and `Сыграть за ...`, then the stake buttons for an own offer. An offer at a table is the same `invite` with `targetId: null`. Everyone on the floor sees a sign above the table (`src/game/TableSigns.ts`).
- The author may walk around the floor. The offer waits up to ten minutes (`PVP_TABLE_WAIT_MS`) and is withdrawn with the reason `left` when the author leaves the floor or starts another game. It takes no stake. Whoever accepts starts the match at once, with the same atomic funding as a personal invitation.
- Two equal offers at one table, or an invitation to a waiting player with the same terms, become one match. A new offer replaces the player's own offer at another table. Several players can wait at one table.
- An invitation received while another window is open is shown on top of that window. It is not shown over a running game.
- The action `create`, which reserves the author's stake at once and brings both to the table, stays on the server for browser tabs opened before the update. The new client no longer sends it.
- Stakes of hockey, pool, chess and the card games start at 0.10 USDT instead of 1 USDT, up to 500 USDT in steps of 0.10. The commission stays 5%. All 5000 stakes and eight outcomes are qualified for each of the six games.

Checks: `server-tests/player-menu-invites.test.ts`, `server-tests/player-duel-invites.test.ts`, `tests/tsu-e-fa.spec.ts`.

## Tsu-e-fa rules 4

The player menu now says `Предложить игру`. It opens a compact offer with the selected opponent fixed, the game selector and the qualified common stake buttons, initially 0.10 USDT for Tsu-e-fa. Nothing is sent until `Отправить предложение`. New Tsu-e-fa invitations carry an optional validated `stakeUnits`; the server stores `offeredStake: true` and freezes that amount. The sender sees a waiting card, while the recipient sees the exact stake, winner credit and commission before accepting. Sending and accepting are the two player consents. After acceptance both clients prepare the existing module and automatically acknowledge readiness for these fixed terms. The existing atomic two-hold transaction funds the match only when both packages are ready. No extra terms or readiness screen is shown. Decline, withdrawal and expiry before funding cost nothing. A failed preparation can be retried explicitly. Historical invitations without a priced offer retain their negotiated terms screen and confirmations. This update preserves game availability, match rules, stakes, payouts and commission. Published on 5 November 2026 as [pvp-invites-20261105-v3](../deployment/releases/pvp-invites-20261105-v3/verification.json).

Local verification on 4 November 2026: six two-account browser scenarios passed against the built host with connected chat, including fixed-recipient composition, another game's invitation, 390x844 and 1280x720 layouts, decline/withdrawal, automatic preparation, exact settlement, reload, offline recovery and unchanged sound behavior. The 22 existing targeted server checks and the added priced-offer restart/insufficient-funds/retry check passed. Rules-4 wallet qualification now exercises all 108 outcome/stake combinations through the priced offer; historical rules 1, 2 and 3 were qualified again. Other PvP and combat receipts were regenerated because they bind the changed common protocol source. No catalogue or availability settings were changed. The local seed process closes its account store before starting the real server so its background sweep cannot compete with server initialization.

Offer composition, waiting and pre-game status now use a centered native modal, at most 520px wide with viewport margins and a dimmed hall behind it. The connected chat stays in the hall during setup. Only the actual game uses the full game-and-chat shell; changing `data-game-chat-suspended` moves the same chat between those states. Native dialog focus and Escape behavior remain in place. Three built-host browser scenarios verified desktop/mobile modal bounds, fixed recipients, another game's invitation, cancellation, automatic transition to the game with chat, exact settlement, reload and close/reopen recovery.

The following negotiated flow remains supported for historical invitations without `offeredStake`:

Nearby players use right-click, tap or E to open the player-actions menu. A personal invitation opens the side-view hand game for both only after acceptance. Shared terms are then negotiated inside the game. The initial/common minimum is 0.10 USDT per player, both confirm the same terms revision, and funding happens atomically after the second confirmation. New matches have no free mode and run to two wins, ending at 2:0 or 2:1; ties repeat. Already accepted rules-3 matches keep their three-win target. Signs are selected secretly before the synchronized chant, then revealed on the final server beat. Changing terms clears readiness; refusing before start costs nothing. A dropped connection pauses selection/countdown while preserving accepted signs and remaining time, with 60 seconds total reconnect allowance per player. Late return forfeits; both absent or a lost server lease refunds. New and accepted historical rounds are version-pinned. See [the complete scenario and exception table](../games/tsu-e-fa/README.md). This implementation is not a production publication.

## Existing table and historical player flow

The header's `Поединки` button supports a personal invitation to an available player in the same room or an open table. Air hockey, pool, chess, podkidnoy Durak, perevodnoy Durak, Crazy Eights and Tsu-e-fa support exactly two players. Poker is excluded.

Accepted historical Tsu-e-fa rules 2 offered direct invitations between nearby players on the same floor. Right-click, left-click or tap the avatar, or select the player's button in the chat roster. A player can walk closer from that menu. The invitation chooses free play or a shared-wallet stake and a target of 3, 5 or 7 wins. The recipient sees the exact terms and can accept or decline. Both packages load before play starts, in place, without a reserved physical table. Separate pairs can play concurrently. Free matches create no financial hold, journal entry, payout or commission, including with a zero balance. Paid matches reserve one stake per player for the whole match and pay the decisive pot less 5%. Terms cannot change after the invitation. Accepted rules-1 invitations and matches retain their original two-win rules and physical-table flow.

Choices are final, server-private and revealed together. A tie starts another round without another stake. Each round gives both players 60 seconds; one submitted choice wins on timeout, and no choices ends in a draw, refunding paid stakes. The independent client and matching common host/backend have to be released together. See [module rules](../games/tsu-e-fa/README.md). This feature is not deployed.

For paid games, the creator's stake is reserved immediately and acceptance reserves the second stake. Table games also reserve their physical table: both avatars walk through the existing floor navigation and stairs to different walkable seats, then confirm readiness after their package loads. Tsu-e-fa rules 2 prepares both clients in place and has no physical-table reservation; its free mode reserves no money. There is no teleport. Closing a game preserves the match; `Мой поединок` reopens it. A new match requires a new invitation and agreed terms.

Stakes range from 0.10 to 500 USDT in increments of 0.10. The casino receives 5% of the entire pot. Two stakes of 50 produce a pot of 100, a winner credit of 95 and a house credit of 5. Accounting uses integer micro-USDT, including fractional fees. Draws, cancellation before play, expired invitations and lost game-server state refund every reserved stake without commission.

Invitations expire after 120 seconds, arrival after 180 seconds, and disconnected players have 60 seconds to reconnect. Card turns and idle pool turns have a 60-second limit. Chess retains its existing 15-minute server clocks. A game-room lease lost for more than 15 seconds cancels a playing match with a refund; physics state is not reconstructed after a server restart.

## Fair play rules since 22 December 2026

These rules replace the older statements above where they differ. They are implemented on the server and covered by `server-tests/pvp-fairness.test.ts`.

- Every player has 60 seconds of absence for the whole match, in every game. Repeated drops share this minute.
- While a player is away the match is paused: card turns, the pool shot clock, the chess clocks and the table physics all wait. Surrender stays available.
- When both are away, the player whose time runs out first loses if the other one left at least 15 seconds later. Closer drops count as one shared outage and refund both stakes.
- Several pairs can play the same game in one room. The first pair uses the hall table and is visible to everyone. Later pairs of hockey, pool and chess get a private table that only they see. Cards never needed a shared table.
- Entering another room returns the stake of an open or not yet started challenge at once. A match in progress keeps its 60 second return limit.
- The room synchronization takes the common database lock only while the room has a match. Players receive a new snapshot when something visible or their balance changes, after someone joins or reconnects, and at least every 30 seconds.

## Server ownership and persistence

`server/pvp/store.ts` persists match state, private card hands, revisions and operation UUIDs in the same PostgreSQL schema as the Nile journal. Game commands and money settlement commit in one transaction. The trusted room bridge supplies authenticated account identities, presence and proximity. A client cannot select a winner, another account or a payout. Public card snapshots contain only the owner's hand, the visible table, opponent card counts and legal moves.

`server/finance/pvp-money.ts` records balanced hold, refund and settlement events. Each match has separate escrow entries. The immutable journal auditor replays them, validates bound owners and rejects duplicate or inconsistent settlement. Retries use the original request UUID, so an uncertain response cannot create a second stake.

`/api/game-wallet` authenticates the session and account header, checks origin and forwards existing native-game commands through the private Nile play socket. `NileGameRuntime` runs existing server engines inside the financial transaction. Their old cents tables are a projection of the current Nile balance, not an independent source of money. Changes and payout coverage are posted to the journal atomically; insufficient house coverage rejects before RNG. Micro-unit dust survives cents-based native rounds. Old cosmetic progress imports once without its demo balance. `/api/demo-wallet` returns 410.

The financial service now bundles both current and legacy Go card rule engines for native casino sessions. Publish the compatible common host and Nile financial service together. Independently installed old game packages must also be checked against this release because their UI can retain old wallet labels. Follow `AGENTS.md` and `deployment/SERVER.md` before publication. This local implementation has not been deployed.

## Independent card modules and rules

`games/durak`, `games/transfer-durak` and `games/crazy-eights` each have an entry, package metadata and TypeScript configuration. They use host API 1 and the shared module loader, chat, authentication and wallet.

Durak uses 36 cards, six-card hands, bottom trump, legal throw-ins and a maximum of six attacking cards bounded by the defender's hand. Transfer requires matching ranks, no defended cards and enough cards in the next defender's hand. No trump-six exchange is offered. Crazy Eights uses 52 cards, seven-card hands, wild eights with explicit suit choice, one draw per turn and a pass only when no legal play remains. The stock is reshuffled from the discard except its top card. A blocked game is a draw.

Rule references: [Podkidnoy Durak](https://www.pagat.com/beating/podkidnoy_durak.html), [Perevodnoy Durak](https://www.pagat.com/beating/perevodnoy_durak.html), [Crazy Eights](https://www.pagat.com/eights/crazy8s.html). The exact table variant is displayed inside each module.

## Local verification

Build with `npm run build`. Start an isolated synthetic stand with `node --import tsx scripts/pvp-local.ts` and open `http://127.0.0.1:5191`. It creates disposable PostgreSQL, account and token fixtures. The two accounts are `pvp-local-a@example.test` and `pvp-local-b@example.test`, password `Test-password-42!`. Use `127.0.0.1` and `localhost` in separate browser tabs to isolate their cookies. Stop by typing `stop` in its terminal. No production RPC, funds or user data are used.

Targeted checks:

```text
npm run check:finance
node --import tsx scripts/database-test.ts --import tsx --test server-tests/pvp-cards.test.ts server-tests/pvp-seats.test.ts server-tests/nile-play.test.ts server-tests/finance/nile-pvp.test.ts server-tests/finance/pvp-store.test.ts server-tests/finance/nile-native-games.test.ts
node --import tsx --test server-tests/chess.test.ts server-tests/hockey.test.ts server-tests/independent-modules.test.ts server-tests/game-module-assets.test.ts
```

The 25 targeted money, privacy, card conservation, concurrency, recovery and seat checks passed, as did 13 existing chess and hockey checks. A broad finance run passed its 151 assertions but reported a Windows temporary-directory cleanup lock for the deposits file; its isolated rerun passed all 15 checks. Actual two-account host checks covered personal and public invitations, natural walking across floors, separate readiness, hidden hands, taking/drawing/suit changes, reload recovery, close/reopen, surrender and exact 95/5 settlement. A real Royal Fruits spin reduced the synthetic wallet from 200 to 190 USDT, and the PvP panel immediately displayed the same 190. Tower session recovery and idempotent cashout also passed. Desktop 1280x720 and phone 390x844 were checked with connected chat. Local screenshots are under ignored `artifacts/pvp/`.
