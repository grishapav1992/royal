import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { prepareGame, verifyGameRound } from '../server/games/core';
import { DemoWalletStore, WalletError } from '../server/demoWallet';
import { getPlinkoMultipliers, getPlinkoRtp, ORIGINAL_DEFAULT_INPUTS } from '../src/shared/originalGames';
import { getBasePlinkoMultipliers } from '../server/games/vfair/plinko/plinko-multipliers';

async function database() {
  const db = new PostgresDatabase(':memory:');
  (await db.exec(" CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('alice');"));
  return db;
}
const choose = (n: number, k: number): number => {
  if (k < 0 || k > n) return 0;
  let c = 1;
  for (let i = 1; i <= k; i++) c = c * (n - i + 1) / i;
  return Math.round(c);
};

test('Plinko exposes and actually uses all 36 upstream tables and binomial bucket probabilities', () => {
  for (let rows = 8; rows <= 16; rows++) for (const risk of ['easy', 'medium', 'hard', 'expert'] as const) {
    const table = getPlinkoMultipliers(rows, risk);
    assert.deepEqual(table, getBasePlinkoMultipliers(rows, risk));
    let expected = 0;
    for (let bucket = 0; bucket <= rows; bucket++) {
      expected += choose(rows, bucket) / 2 ** rows * table[bucket];
      let index = 0;
      const path = Array.from({ length: rows }, (_, i) => i < bucket ? 1 : 0);
      const round = prepareGame('royal-plinko', 1, { rows, risk }).play(1000n, max => { assert.equal(max, 2); return path[index++]; });
      assert.equal(round.gameId, 'royal-plinko');
      if (round.gameId !== 'royal-plinko') throw new Error();
      assert.equal(index, rows);
      assert.equal(round.outcome.bucket, bucket);
      assert.deepEqual(round.outcome.path, path);
      assert.equal(round.multiplier, table[bucket]);
      assert.equal(round.payoutUnits, String(Math.round(table[bucket] * 100) * 10));
      assert.equal(verifyGameRound(round), true);
    }
    assert.ok(Math.abs(expected - getPlinkoRtp(rows, risk)) < 1e-12);
  }
  const game = prepareGame('royal-plinko', 1, { rows: 8, risk: 'medium' });
  let sum = 0n;
  for (let mask = 0; mask < 256; mask++) {
    let bit = 0;
    const round = game.play(1000n, () => mask >>> bit++ & 1);
    sum += BigInt(round.payoutUnits);
  }
  assert.equal(Number(sum) / 256000, getPlinkoRtp(8, 'medium'));
});

test('Originals reject forged inputs and altered outcome or payout without accepting Mines as instant', () => {
  const invalid = [
    ['royal-dice', { gameMode: 'rollUnder', sliderValue: 0 }], ['royal-dice', { gameMode: 'rollUnder', sliderValue: NaN }],
    ['royal-dice', { gameMode: 'rollUnder', sliderValue: 50.001 }], ['royal-dice', { gameMode: 'other', sliderValue: 50 }],
    ['royal-plinko', { rows: 7, risk: 'easy' }], ['royal-plinko', { rows: 17, risk: 'easy' }], ['royal-plinko', { rows: 8, risk: '__proto__' }],
    ['royal-limbo', { targetMultiplier: 1 }], ['royal-limbo', { targetMultiplier: Infinity }], ['royal-limbo', { targetMultiplier: 2.001 }],
    ['royal-keno', { picks: [1, 1], risk: 'classic' }], ['royal-keno', { picks: [0], risk: 'classic' }], ['royal-keno', { picks: [41], risk: 'classic' }],
    ['royal-keno', { picks: [], risk: 'classic' }], ['royal-mines', {}],
  ] as const;
  for (const [id, input] of invalid) assert.throws(() => prepareGame(id, 1, input));
  for (const [id, input] of Object.entries(ORIGINAL_DEFAULT_INPUTS)) {
    assert.throws(() => prepareGame(id, 1, { ...input, multiplier: 10000 }));
    const game = prepareGame(id, 1, input);
    for (const random of [-1, NaN, 0.5, Infinity]) assert.throws(() => game.play(1000n, () => random));
    if (id !== 'royal-plinko') {
      assert.throws(() => game.play(1000n, () => assert.fail('Unexpected draw')), /Retired game/);
      continue;
    }
    const round = game.play(1000n, () => 0);
    assert.equal(verifyGameRound(round), true);
    assert.equal(verifyGameRound({ ...round, multiplier: round.multiplier + 0.01 }), false);
    assert.equal(verifyGameRound({ ...round, payoutUnits: String(BigInt(round.payoutUnits) + 1n) }), false);
    assert.equal(verifyGameRound({ ...round, outcome: { ...round.outcome, extra: 1 } }), false);
  }
});

test('Plinko wallet commits exact payouts and replays after reopen without fresh randomness', async () => {
  const db = (await database()); let draws = 0;
  try {
    let wallet = new DemoWalletStore(db, () => { draws++; return 0; });
    (await wallet.operate('alice', { id: randomUUID(), kind: 'deposit', amount: 1000 }));
    const request = { id: randomUUID(), kind: 'play', amount: 10, gameId: 'royal-plinko', rulesVersion: 1, input: { rows: 8, risk: 'medium' } };
    const result = (await wallet.operate('alice', request));
    const expected = getPlinkoMultipliers(8, 'medium')[0] * 10;
    assert.equal(result.gameRound!.payoutUnits, String(Math.round(expected*100)));
    assert.equal(result.wallet.balance, 990 + expected);
    wallet = new DemoWalletStore(db, () => { throw new Error('Must replay'); });
    const replay = (await wallet.operate('alice', request));
    assert.deepEqual(replay.gameRound, result.gameRound);
    assert.equal(replay.wallet.balance, 990 + expected);
    assert.equal(draws, 8);
    (await assert.rejects(async () => (await wallet.operate('alice', { ...request, input: { ...request.input, risk: 'hard' } })), error => error instanceof WalletError && error.status === 409));
    (await db.exec("CREATE OR REPLACE FUNCTION fail_original_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.kind='play' THEN RAISE EXCEPTION 'interrupted'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_original BEFORE INSERT ON demo_operations FOR EACH ROW EXECUTE FUNCTION fail_original_fn();"));
    wallet = new DemoWalletStore(db, () => 0);
    const before = (await wallet.snapshot('alice'));
    (await assert.rejects(async () => (await wallet.operate('alice', { ...request, id: randomUUID() })), /interrupted/));
    assert.deepEqual((await wallet.snapshot('alice')), before);
  } finally { (await db.close()); }
});
