/**
 * LAST EXIT with 100 simulated players through the real server store and shared wallet.
 * Run: node --import tsx scripts/database-test.ts --import tsx --test scripts/last-exit-players.ts
 * Starts carry stakePolicyVersion 1 like the real client, so settlement uses the shared unbiased cent receipt.
 * The clock is simulated: a cashout request arrives 80 ms after the target is shown and the
 * production 200 ms cashout delay still applies. Crash points use the production crypto roll.
 */
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {writeFileSync, mkdirSync} from 'node:fs';
import {PostgresDatabase} from '../server/database';
import {DemoWalletStore} from '../server/demoWallet';
import {DemoExpansionStore} from '../server/demoExpansion';
import {demoBalanceUnits} from '../server/demoWalletAmounts';
import {LastExitCashoutDelay} from '../server/lastExitCashoutDelay';
import {secondsToReachMultiplier, CRASH_RTP_PERCENT} from '../server/games/rush/crash';
import {cardEngine} from '../server/games/cardEngine';

const PLAYERS = Number(process.env.LAST_EXIT_PLAYERS || 100);
const ROUNDS = Number(process.env.LAST_EXIT_ROUNDS || 200);
const LATENCY_MS = 80;
const START_DOLLARS = 100;
const TARGETS = [1.1, 1.2, 1.3, 1.5, 1.75, 2, 2.5, 3, 5, 10, 20, 50, 100];
const STAKES = [10, 20, 50, 100];
const OUT = process.env.LAST_EXIT_OUT || 'artifacts/work/last-exit-players/result.json';

type Player = {id: string; stake: number; strategy: string; target: (round: number) => number;
  rounds: number; wagered: number; returned: number; wins: number; maxBalance: number; minBalance: number; busted: boolean; best: number};

test('100 LAST EXIT players through the real store', {timeout: 3_600_000}, async () => {
  const db = new PostgresDatabase(':memory:');
  await db.exec('CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY)');
  let clock = 1_000_000;
  const wallet = new DemoWalletStore(db, () => 0);
  const delay = new LastExitCashoutDelay(async ms => { clock += ms; });
  const store = new DemoExpansionStore(db, async id => ({balance: await demoBalanceUnits(db, id) / 100, entries: []}), wallet.ready,
    async () => {}, () => 0, () => clock, cardEngine, undefined, delay);
  const players: Player[] = [];
  try {
    for (let i = 0; i < PLAYERS; i++) {
      const id = 'p' + String(i + 1).padStart(3, '0');
      await db.prepare('INSERT INTO accounts(id) VALUES(?)').run(id);
      await wallet.operate(id, {id: randomUUID(), kind: 'deposit', amount: START_DOLLARS});
      const random = i % 7 === 6;
      const fixed = TARGETS[i % TARGETS.length];
      players.push({id, stake: STAKES[Math.floor(i / TARGETS.length) % STAKES.length], strategy: random ? 'random 1.2x to 10x' : 'exit at ' + fixed + 'x',
        target: random ? () => 1.2 + Math.random() * 8.8 : () => fixed,
        rounds: 0, wagered: 0, returned: 0, wins: 0, maxBalance: START_DOLLARS * 100, minBalance: START_DOLLARS * 100, busted: false, best: 0});
    }
    for (let round = 0; round < ROUNDS; round++) {
      for (const p of players) {
        if (p.busted) continue;
        const balance = await demoBalanceUnits(db, p.id);
        if (balance < p.stake) { p.busted = true; continue; }
        const begun = await store.operate(p.id, {id: randomUUID(), gameId: 'github-crash', action: 'start', stakeUnits: String(p.stake), settings: {}, stakePolicyVersion: 1});
        const target = Math.min(100, p.target(round));
        clock += 2000 + Math.ceil(secondsToReachMultiplier(target) * 1000) + LATENCY_MS;
        const done = await store.operate(p.id, {id: randomUUID(), gameId: 'github-crash', action: 'move', sessionId: begun.session.id, move: 'cashout'});
        const paid = Number(done.session.returnedUnits);
        p.rounds++; p.wagered += p.stake; p.returned += paid; if (paid > 0) p.wins++;
        p.best = Math.max(p.best, paid / p.stake);
        const after = await demoBalanceUnits(db, p.id);
        p.maxBalance = Math.max(p.maxBalance, after); p.minBalance = Math.min(p.minBalance, after);
        clock += 500;
      }
    }
    const rows = [];
    for (const p of players) {
      const final = await demoBalanceUnits(db, p.id);
      rows.push({id: p.id, strategy: p.strategy, stakeCents: p.stake, rounds: p.rounds, wins: p.wins, wageredCents: p.wagered, returnedCents: p.returned,
        netCents: final - START_DOLLARS * 100, finalCents: final, rtp: p.wagered ? p.returned / p.wagered : 0, bestMultiplier: p.best,
        maxBalanceCents: p.maxBalance, minBalanceCents: p.minBalance, busted: p.busted});
    }
    const ledger = await db.prepare("SELECT entry_type, count(*) AS n, sum(amount_units) AS units FROM demo_ledger WHERE source='github-crash' GROUP BY entry_type").all().catch(() => []);
    const total = rows.reduce((a, r) => ({wagered: a.wagered + r.wageredCents, returned: a.returned + r.returnedCents, rounds: a.rounds + r.rounds}), {wagered: 0, returned: 0, rounds: 0});
    const summary = {players: PLAYERS, roundsPerPlayer: ROUNDS, startDollars: START_DOLLARS, latencyMs: LATENCY_MS, configuredRtpPercent: CRASH_RTP_PERCENT,
      rounds: total.rounds, wageredCents: total.wagered, returnedCents: total.returned, observedRtp: total.returned / total.wagered,
      winners: rows.filter(r => r.netCents > 0).length, losers: rows.filter(r => r.netCents < 0).length, busted: rows.filter(r => r.busted).length, ledger};
    mkdirSync(OUT.replace(/\/[^/]+$/, ''), {recursive: true});
    writeFileSync(OUT, JSON.stringify({summary, rows}, null, 2) + '\n');
    console.log(JSON.stringify(summary));
  } finally { await db.close(); }
});
