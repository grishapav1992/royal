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
  return { db, alice, bob, control, config, provider, wallet, reopen, view, deposit };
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
  assert.equal(report.totals.spinWins,'75000000');
  assert.equal(report.players[0].spinWins,'75000000');
  assert.equal(report.days[0].spinWins,'75000000');
  assert.equal(report.totals.ggr,'0');
  const end = await view();
  assert.deepEqual(end.promoCredits,[{packageId:result.packageId,amountUnits:'75000000',createdAt:report.rows[0].createdAt}]);
  assert(!validCryptoWallet({...end,promoCredits:[{...end.promoCredits![0],amountUnits:'0'}]}));
  assert.equal((await paymentFinanceReport(next,{from:report.rows[0].createdAt!+1})).totals.spinWins,'0');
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
  assert.equal((await wallet.completePromoSpins(alice,result)).replayed,false);
  assert.equal((await view()).promoWager?.winUnits,'2500001');
  control.treasury='100';
  assert.equal((await wallet.completePromoSpins(alice,result)).replayed,true);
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

test('completed spins survive a reserve outage, preserve order and count the first funded stake once', async t => {
  const {alice,control,provider,wallet,reopen,view,deposit} = await fixture(t);
  await deposit();
  const first = pack(), second = pack('1000000',1), stake = bet('5000000');
  const balance = provider.balance;
  provider.balance = async () => { throw new Error('provider offline'); };
  await wallet.completePromoSpins(alice,first);
  await assert.rejects(wallet.play(alice,stake),/provider offline/);
  const next = reopen();
  provider.balance = balance;
  control.treasury = '170';
  await next.completePromoSpins(alice,second);
  await assert.rejects(next.play(alice,stake),/Недостаточно резерва/);
  const before = await view();
  assert.equal(before.promoWager?.lockedUnits,'76000000');
  assert.equal(before.promoWager?.queued,1);
  assert.equal(before.balanceUnits,'100000000');
  assert.equal(before.rounds.length,0);
  assert.equal((await paymentFinanceReport(next,{})).balances.house,'-6000000');
  control.treasury = '1000';
  await next.play(alice,stake);
  assert.equal((await wallet.completePromoSpins(alice,first)).replayed,true);
  assert.equal((await wallet.play(alice,stake)).replayed,true);
  const after = await view();
  assert.equal(after.promoWager?.wageredUnits,'5000000');
  assert.equal(after.promoWager?.targetUnits,'225000000');
  assert.equal(after.balanceUnits,'95000000');
  assert((await next.audit()).ok);
});

test('the bonus does not block the minimum cash stake at the combined wallet limit', async t => {
  const {alice,control,wallet,view,deposit} = await fixture(t);
  control.treasury = '3000000';
  await deposit(alice,'1000000');
  await wallet.completePromoSpins(alice,pack('999999000000'));
  await wallet.completePromoSpins(alice,pack('2000000'));
  assert.equal((await view()).promoWager?.lockedUnits,'1000001000000');
  await wallet.play(alice,bet('1000000'));
  assert.equal((await view()).promoWager?.wageredUnits,'1000000');
  assert((await wallet.audit()).ok);
});

test('earned credit waits for actual wallet space, survives restart and pays once after withdrawal', async t => {
  const {alice,control,wallet,view,deposit,provider,reopen} = await fixture(t);
  control.treasury = '2000000';
  await deposit(alice,'999995000000');
  const result = pack('1000000',1), round = bet('5000000');
  await wallet.completePromoSpins(alice,result);
  control.draw = 1;
  await wallet.play(alice,round);
  const next = reopen();
  const earned = await view(alice,next);
  assert.equal(earned.balanceUnits,'1000000000000');
  assert.equal(earned.promoPendingUnits,'1000000');
  assert.equal(earned.promoWager,undefined);
  assert.equal(earned.promoCredits,undefined);
  assert.equal((await paymentFinanceReport(next,{})).balances.promoLocked,'1000000');
  assert((await next.audit()).ok);
  let payout: Record<string,unknown> = {};
  provider.createPayout = async (id,currency,address,memo,amount) => {
    payout = { id:'42',batch_withdrawal_id:'43',unique_external_id:id,currency,address,extra_id:memo,amount,status:'processing' };
    return {id:'43',withdrawals:[payout]};
  };
  provider.payout = async () => payout;
  const quote = await next.quote(alice,{id:randomUUID(),currency:'usdttrc20',amountUnits:'10000000',address:'T'+'a'.repeat(33),memo:''});
  const withdrawal = {id:randomUUID(),quoteId:quote.id};
  await next.withdraw(alice,withdrawal);
  assert.equal((await view()).reservedUnits,'10000000');
  assert.equal((await view()).promoPendingUnits,'1000000');
  payout.status='finished';
  await next.refresh(alice,withdrawal.id);
  await next.refresh(alice,withdrawal.id);
  await next.play(alice,round);
  const end=await view();
  assert.equal(end.balanceUnits,'999991000000');
  assert.equal(end.promoPendingUnits,undefined);
  assert.equal(end.promoCredits?.length,1);
  assert.equal(end.promoCredits?.[0].packageId,result.packageId);
  assert.equal((await paymentFinanceReport(next,{})).balances.promoLocked,undefined);
  assert((await next.audit()).ok);
});

test('independent audit detects turnover without its matching wallet posting', async t => {
  const {db,alice,deposit,wallet}=await fixture(t);
  await deposit();
  const p=pack();
  await wallet.completePromoSpins(alice,p);
  const {round}=await wallet.play(alice,bet('5000000'));
  assert((await wallet.audit()).ok);
  // Simulate inconsistent stored data, without altering the immutable payment journal.
  const missing={...round,id:randomUUID(),createdAt:Date.now()};
  await db.transaction(async()=>{
    await db.prepare('INSERT INTO crypto_rounds(id,account_id,request_key,result,created_at) VALUES(?,?,?,?,?)')
      .run(missing.id,alice,JSON.stringify([alice,missing.gameId,missing.stakeUnits,missing.input]),JSON.stringify(missing),missing.createdAt);
    await db.prepare('INSERT INTO crypto_promo_turnover(round_id,package_id,credited_units) VALUES(?,?,?)')
      .run(missing.id,p.packageId,missing.stakeUnits);
    await db.prepare('UPDATE crypto_promo_packages SET wagered_units=wagered_units+? WHERE id=?').run(missing.stakeUnits,p.packageId);
  });
  assert.deepEqual(await wallet.audit(),{ok:false,mismatches:1});
});

test('audit rejects an earlier cash round even with a matching ledger posting', async t => {
  const {db,alice,deposit,wallet}=await fixture(t);
  await deposit();
  const old = bet('5000000'), fresh = bet('5000000');
  await wallet.play(alice,old);
  const p = pack();
  await wallet.completePromoSpins(alice,p);
  await wallet.play(alice,fresh);
  assert((await wallet.audit()).ok);
  // A real posting alone is insufficient if it preceded the promotion.
  await db.transaction(async()=>{
    await db.prepare('INSERT INTO crypto_promo_turnover(round_id,package_id,credited_units) VALUES(?,?,?)')
      .run(old.id,p.packageId,old.stakeUnits);
    await db.prepare('UPDATE crypto_promo_packages SET wagered_units=wagered_units+? WHERE id=?').run(old.stakeUnits,p.packageId);
  });
  assert.deepEqual(await wallet.audit(),{ok:false,mismatches:1});
});
