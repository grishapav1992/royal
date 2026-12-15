import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { cryptoConfig } from '../server/crypto/config';
import { CryptoStore } from '../server/crypto/store';
import type { CompletedPromoSpins } from '../server/crypto/promoWager';
import type { CryptoProvider } from '../server/crypto/nowpayments';
import { PROMO_SPIN_POLICY, validCryptoWallet } from '../src/shared/cryptoWallet';
import { paymentFinanceReport } from '../server/admin/paymentFinance';

const pack = (win = '75000000', count = 100): CompletedPromoSpins => ({
  packageId: randomUUID(), policy: PROMO_SPIN_POLICY, currency: 'USDT', source: 'freespin_instant', count, remaining:0,
  spins: Array.from({ length: count }, (_, i) => ({ id: randomUUID(), payoutUnits: i === 0 ? win : '0' })),
});
const bet = (stakeUnits = '10000000') => ({ id: randomUUID(), gameId: 'royal-roulette', stakeUnits, input: { bet: 'red' } });

async function fixture(t: import('node:test').TestContext) {
  const db = new PostgresDatabase(':memory:');
  t.after(() => db.close());
  const alice = randomUUID(), bob = randomUUID();
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  await db.prepare('INSERT INTO accounts VALUES (?),(?)').run(alice,bob);
  const control = { treasury: '10000', draw: 0, fail: false };
  const provider = {
    balance: async () => ({ usdttrc20: { amount: control.treasury } }),
    currencies: async () => [{ code: 'usdttrc20', name: 'USDT', network: 'trx', memo: false }],
    validateAddress: async () => {}, fee: async () => '0.1',
  } as unknown as CryptoProvider;
  const config = { ...cryptoConfig({}), enabled: true, withdrawals: true, games: true };
  const reopen = () => new CryptoStore(db, config, provider, undefined, Date.now, () => control.draw,
    async change => { if (control.fail && change.entryKey.startsWith('spinwin:')) throw Error('Simulated failure'); });
  const wallet = reopen();
  await wallet.ready;
  async function view(user = alice, store = wallet) {
    const snapshot = await store.snapshot(user);
    assert(snapshot.state === 'enabled' && validCryptoWallet(snapshot));
    return snapshot;
  }
  const deposit = (user = alice, amount = '100000000') => wallet.creditStarsDeposit(user,randomUUID(),amount,randomUUID(),100);
  return { db, alice, bob, control, config, wallet, reopen, view, deposit };
}

test('100 spins with 75 USDT won require 225 in new paid stakes, no deposit lock, one release after restart', async t => {
  const { db, alice, control, wallet, reopen, view, deposit } = await fixture(t);
  const result = pack();
  const receipts = await Promise.all([wallet.completePromoSpins(alice,result), wallet.completePromoSpins(alice,result)]);
  assert.deepEqual(receipts.map(r => r.replayed).sort(),[false,true]);
  const start = await view();
  const funded = await paymentFinanceReport(wallet,{});
  assert.equal(funded.balances.promoLocked,'75000000');
  assert.equal(funded.balances.house,'9925000000');
  assert.equal(start.balanceUnits,'0');
  assert.equal(start.reservedUnits,'0');
  assert.deepEqual(start.promoWager, { policy: PROMO_SPIN_POLICY, winUnits:'75000000', lockedUnits:'75000000',
    targetUnits:'225000000', wageredUnits:'0', queued:0 });
  assert(!validCryptoWallet({...start, promoWager:{...start.promoWager,targetUnits:'75000000'}}));
  await assert.rejects(wallet.play(alice,bet()),{status:409});
  await deposit();
  const quote = {id:randomUUID(), currency:'usdttrc20', amountUnits:'100000000', address:'T'+'a'.repeat(33), memo:''};
  assert.equal((await wallet.quote(alice,quote)).amountUnits,'100000000');
  await assert.rejects(wallet.quote(alice,{...quote,id:randomUUID(),amountUnits:'100000001'}),{status:409});
  assert.equal((await view()).promoWager?.wageredUnits,'0');
  for (let i=0;i<22;i++) {
    control.draw = i % 2;
    await wallet.play(alice,bet());
  }
  const partial = await view();
  assert.equal(partial.promoWager?.wageredUnits,'220000000');
  assert.equal(partial.balanceUnits,'100000000');
  const next = reopen();
  const last = bet('5000000');
  control.draw = 0;
  const attempts = await Promise.all([next.play(alice,last),wallet.play(alice,last)]);
  assert.deepEqual(attempts.map(r=>r.replayed).sort(),[false,true]);
  assert.equal((await view(alice,next)).balanceUnits,'170000000');
  assert.equal((await view()).promoWager,undefined);
  assert.equal((await next.completePromoSpins(alice,result)).replayed,true);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM crypto_ledger WHERE entry_key LIKE 'spinwin:%'").get())?.n,1);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM crypto_promo_turnover').get())?.n,23);
  const report = await paymentFinanceReport(next,{kind:'spinwin'});
  assert.equal(report.rows.length,1);
  assert.equal(report.rows[0].deltaUnits,'75000000');
  assert.equal(report.balances.promoLocked,undefined);
  assert.equal(report.totals.deposits,'0');
  assert.deepEqual(await next.audit(),{ok:true,mismatches:0});
});

test('zero, incomplete, duplicate, non-cash and conflicting spin receipts cannot create extra money', async t => {
  const { alice, bob, control, config, wallet, view } = await fixture(t);
  const empty = pack('0',1);
  await wallet.completePromoSpins(alice,empty);
  assert.equal((await view()).promoWager,undefined);
  await assert.rejects(wallet.completePromoSpins(alice,{...pack(),packageId:empty.packageId}),{status:409});
  const result = pack('2500001',2);
  for (const edit of [{count:1},{remaining:1},{policy:'previous'},{currency:'VIRTUAL_USD'},{source:'level'},{source:'deposit_bonus'},
      {spins:[result.spins[0],result.spins[0]]},{count:1,spins:[{id:randomUUID(),payoutUnits:'1.2'}]}]) {
    await assert.rejects(wallet.completePromoSpins(alice,{...result,...edit} as CompletedPromoSpins),{status:400});
  }
  config.games=false;
  await assert.rejects(wallet.completePromoSpins(alice,result),{status:503});
  config.games=true;
  control.treasury='2';
  await assert.rejects(wallet.completePromoSpins(alice,result),{status:409});
  assert.equal((await view()).promoWager,undefined);
  control.treasury='100';
  await wallet.completePromoSpins(alice,result);
  await assert.rejects(wallet.completePromoSpins(bob,result),{status:409});
  await assert.rejects(wallet.completePromoSpins(alice,{...result,packageId:randomUUID()}),{status:409});
  const changed = result.spins.map((spin,i)=>({...spin,payoutUnits:i?'1':'2500000'}));
  await assert.rejects(wallet.completePromoSpins(alice,{...result,spins:changed}),{status:409});
  assert.equal((await view()).promoWager?.targetUnits,'7500003');
  assert.equal((await view(bob)).promoWager,undefined);
  assert((await wallet.audit()).ok);
});

test('only new settled cash stakes count, one package at a time with no spillover or cross-account credit', async t => {
  const { alice, bob, db, wallet, control, deposit, view } = await fixture(t);
  await deposit();
  await deposit(bob);
  const old = bet();
  await wallet.play(alice,old);
  const first = pack('2000000',1);
  const second = {...pack('1000001',2), source:'freespin_after_dep' as const};
  await wallet.completePromoSpins(alice,first);
  await wallet.completePromoSpins(alice,second);
  assert.equal((await view()).promoWager?.queued,1);
  assert.equal((await view()).promoWager?.lockedUnits,'3000001');
  await wallet.play(alice,old);
  await wallet.play(bob,bet());
  await assert.rejects(wallet.play(alice,{...bet(),gameId:'royal-coins',input:{}}),{status:410});
  await assert.rejects(wallet.play(alice,{...bet(),wageredUnits:'6000000'}),{status:400});
  // 180 available and 35 at risk fit, but the outstanding bonus must be covered as well.
  control.treasury = '216';
  await assert.rejects(wallet.play(alice,{...bet(),input:{bet:'number',number:1},stakeUnits:'1000000'}),{status:409});
  assert.equal((await view()).promoWager?.wageredUnits,'0');
  control.treasury = '10000';
  const round = bet();
  await wallet.play(alice,round);
  await wallet.play(alice,round);
  assert.equal((await view()).balanceUnits,'82000000');
  assert.equal((await view()).promoWager?.wageredUnits,'0');
  assert.equal((await view()).promoWager?.targetUnits,'3000003');
  assert.equal((await db.prepare('SELECT credited_units AS n FROM crypto_promo_turnover WHERE round_id=?').get(round.id))?.n,6000000);
  await wallet.play(alice,bet('2000000'));
  await wallet.play(alice,bet('1000000'));
  assert.equal((await view()).promoWager?.wageredUnits,'3000000');
  await wallet.play(alice,bet('1000000'));
  assert.equal((await view()).balanceUnits,'79000001');
  assert.equal((await view()).promoWager,undefined);
  assert((await wallet.audit()).ok);
});

test('a failed release rolls back the bet, progress and ledger together, then retry credits once', async t => {
  const { db, alice, wallet, deposit, view, control } = await fixture(t);
  await deposit();
  await wallet.completePromoSpins(alice,pack('1000000',1));
  const last = bet('5000000');
  control.fail=true;
  await assert.rejects(wallet.play(alice,last),/Simulated failure/);
  const snapshot = await view();
  assert.equal(snapshot.balanceUnits,'100000000');
  assert.equal(snapshot.rounds.length,0);
  assert.equal(snapshot.promoWager?.wageredUnits,'0');
  assert((await wallet.audit()).ok);
  control.fail=false;
  await wallet.play(alice,last);
  assert.equal((await view()).balanceUnits,'96000000');
  assert((await wallet.audit()).ok);
  await assert.rejects(db.exec('DELETE FROM crypto_promo_turnover'),/immutable promo receipt/);
  await db.exec('UPDATE crypto_promo_packages SET wagered_units=0');
  assert.equal((await wallet.audit()).ok,false);
});
