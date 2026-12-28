# Audit brief: payout and deposit contracts

A request for a quote. It is written for an outside auditor, so it is in English; everything an auditor needs is named here. Numbers of lines are without comments and blank lines.

## What the system does

An online casino takes stablecoin deposits and pays winnings. Every player has a deposit address of their own. A server key collects the deposits into one casino wallet. A second server key pays players from it, only within limits that the contract holds. The owner controls the wallet with a key on a phone.

**Example.** A player sends 100 USDT to their address. The server calls `sweep`, the coins move to the casino wallet. The player withdraws 50 USDT: the server calls `pay`, the contract checks the limits of the day and transfers 50 USDT to the player.

## Scope

Solidity 0.8.39, optimizer on, 200 runs, `evmVersion` cancun. No proxies, no upgrades, no libraries besides the code below.

| Contract | Lines | Networks | Role |
|---|---|---|---|
| `RoyalSafePayoutModule.sol` | 198 | Base (USDC), Ethereum, BNB Chain, Arbitrum, Polygon, Optimism, Avalanche (USDT) | a module of Safe 1.5.0: payouts within limits, pause, delayed change of limits |
| `RoyalDepositFactory.sol`, `RoyalDepositForwarder.sol` | 115 | the same | deposit addresses (CREATE2 clones, EIP-1167) and sweeps into the Safe |
| `RoyalTronVault.sol` | 275 | TRON (USDT) | the casino wallet itself: owners' signed orders, payouts within limits |
| `RoyalTronDepositFactory.sol`, `RoyalTronDepositForwarder.sol` | 121 | TRON | the same deposit addresses with TRON's CREATE2 prefix and numbered sweeps |

About 710 lines in six files under `contracts/crypto-gateway`. Out of scope: Safe 1.5.0 itself, the coins, the server.

The TRON part and the part for the other networks can be quoted separately.

## Who may do what

| Party | May | May not |
|---|---|---|
| Owners (the Safe's threshold; in the vault, `threshold` of its owners) | withdraw money, change the payer, owners and sweeper, pause at once; change limits and lift a pause after a delay | skip the delay |
| Payer (server key) | `pay` within the limits, pause, in the vault also `skip` a number | withdraw, lift a pause, change anything |
| Sweeper (server key) | move deposits to the casino wallet | send them anywhere else |
| Anyone | carry an owners' signed order to the TRON network | change it |

## What must hold

1. A stolen payer key takes at most the limit of 24 hours and never the reserve. In the vault this holds with a full ledger of 200 payments, too.
2. One payment id, and on TRON one number, never pays twice, whatever is repeated or arrives late.
3. A payout either moves exactly its amount from the wallet to the recipient or changes no balance. USDT on TRON returns `false` from a successful `transfer`, classic USDT on Ethereum returns nothing, and both can start to keep a fee.
4. Money on a deposit address can only reach the casino wallet, for any salt, before and after the clone is deployed.
5. An owners' order works once, only on its chain and contract, only until its deadline, and only as it was shown on the phone.
6. Limits rise and a pause ends only after the delay; `pause` by the owners cancels what was scheduled.
7. No sequence of calls by the payer, the sweeper or a stranger locks the money or takes the wallet from its owners.

## Where a second look is most welcome

- The shares of a day (`capacity`): they are taken of the balance together with what was paid in the last 24 hours, so a share of one half is one half however the payouts are split. Money the owners add or withdraw within the day changes the base.
- The rolling window of 24 hours: `window` and `record` in the module, `tally` and the ring of 200 entries in the vault. The vault keeps 64-bit tags of players and payment ids in place of whole hashes.
- Signature checks of the vault (`check`, `digest`): order of signers, malleability, EIP-712 with the chain number in `salt`, amounts in dollars and cents, the recipient as a TRON address in text.
- `order` with any target and data, including the vault itself and the factory; reentrancy through the coin.
- Differences between the TVM and the EVM: `CREATE2` with the prefix 0x41, energy and `fee_limit`, `chainid`, precompiles, calls to accounts that do not exist.
- The path by which a refused transfer uses up a number (`Refused`) and a wrong one reverts.

## Known and accepted

- The owner of one phone key is a single point of trust while the threshold is 1.
- The issuer of a coin can freeze any address, the casino wallet included.
- With 200 payouts within 24 hours the vault pays no more until the oldest is a day old.
- Limits of several networks add up; no contract sees another network.
- An owners' withdrawal order whose transaction failed can still be carried to the network until its deadline, to the same recipient.

## What the auditor gets

- The source, `artifacts.json` with the exact bytecode and ABI, and a command that rebuilds and compares it: `node scripts/crypto-gateway/compile-contracts.mjs`.
- Tests on local chains with the real code of the coins and of Safe: `server-tests/chain-gateway/{contracts,safe-module,safe-mainnet,usdt-networks,tron-contracts,tron,payout-tron,sweep-tron}.test.ts`.
- The design and its reasons (in Russian): [crypto-gateway.md](crypto-gateway.md).

None of the contracts holds real money yet, and none is deployed on a main network. Findings are fixed before deployment, so please include one round of confirmation of the fixes in the quote.

## Questions for the quote

1. Price and time for the whole scope, and for the TRON part alone.
2. Experience with TRON: which TVM projects have you audited?
3. Is the confirmation of fixes included, and may the report be published?
4. When could you start?
