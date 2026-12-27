import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServices } from '../games/dead-or-gold/wallet-binding.ts';
import { money, nextStake, compact } from '../games/dead-or-gold/story.ts';
import { labels } from '../games/dead-or-gold/i18n.ts';
import { DEAD_OR_GOLD_GAME as gameId } from '../src/shared/deadOrGoldRound.ts';
import { deadOrGoldExpansionView } from '../src/shared/deadOrGoldTransport.ts';
import { expansionExactAward, makeRoundPrecision } from '../src/shared/roundPrecision.ts';
import { startDeadOrGold, moveDeadOrGold } from '../server/games/deadOrGold.ts';
import { sampler } from '../scripts/game-math/dead-or-gold-sim.mjs';

function receipt(result, id = randomUUID()) {
  const r = result.round;
  const session = { id, gameId, rulesVersion: 1, stakeUnits: r.stakeUnits, spentUnits: r.priceUnits,
    returnedUnits: result.baseCreditUnits, state: result.ended ? 'settled' : 'active', view: deadOrGoldExpansionView(result) };
  if (result.ended) {
    session.precision = makeRoundPrecision(expansionExactAward(session), result.baseCreditUnits, () => 0);
    session.returnedUnits = session.precision.creditedUnits;
  }
  return session;
}

function setup() {
  const wallet = Object.assign(new EventTarget(), {accountId:'A', wallet:{balance:10}, hasExternalBusy:() => false});
  const client = Object.assign(new EventTarget(), {accountId:'A', wallet:wallet.wallet, sessions:[], error:''});
  const host = {demoWallet:wallet, expansionClient:client, walletCoins:b=>b.toFixed(2)};
  const api = createServices(host);
  return {host,client,wallet,api};
}

test('wallet replay displays the credited cent, rejects corrupt receipts and incompatible rules', () => {
  const {client,api} = setup(), draw = sampler(17387);
  for (let i=0; i<200; i++) {
    const {result} = startDeadOrGold({deadOrGold:{mode:'normal'}}, '13', draw);
    if (!result.ended) continue;
    const valid = receipt(result);
    if (valid.returnedUnits === result.baseCreditUnits) continue;
    client.sessions = [valid];
    const {status,story} = api.read();
    assert.equal(status,'ready');
    assert.equal(story.credited, String(Number(story.baseCreditUnits)+1));
    assert.deepEqual(story.grid,result.grid);
    for (const change of [s=>s.returnedUnits = s.precision.baseUnits, s=>delete s.precision,
      s=>s.view.deadOrGold.bank++, s=>s.rulesVersion++, s=>s.spentUnits='1300']) {
      const bad = structuredClone(valid);
      change(bad);
      client.sessions = [bad];
      assert.equal(api.read().status,'unsupported');
    }
    return;
  }
  assert.fail('No fractional settlement tested');
});

test('one stake per gallery, purchase cost, manual maximum and host risk limit', async () => {
  const {host, api} = setup();
  assert.equal(api.defaultStake,'10');
  assert.deepEqual(api.presets(),['10','20','50','100','200','500','1000','2000','5000']);
  assert.equal(api.parse('0,13'),'13');
  assert.equal(api.parse('100.00'),'10000');
  for (const invalid of ['','0.09','10.001','1e2','100.01']) assert.equal(api.parse(invalid),undefined);
  assert.equal(money(api.price('normal','13')),'$0.13');
  assert.equal(compact(api.price('buy','13')),'$13');
  host.riskStakeMaximum = () => 37;
  assert.equal(api.parse('0.38'),undefined);
  assert.equal(nextStake('20',1,api.presets(),api.maximum()),'37');
  assert.equal(nextStake('37',-1,api.presets(),api.maximum()),'20');
  assert.equal(await api.start('buy','38'),null);
  for (const lang of ['ru','en']) assert.equal(labels(lang).symbols.length,15);
});

test('recovery reuses the pending operation and only the latest vault revision can fire', async () => {
  const {api,client,host} = setup();
  let starts=0, moves=0;
  let accepted, engine;
  client.act = async request => {
    const op = client.pending = {...request, id:randomUUID()};
    if (op.action === 'start') {
      starts++;
      assert.deepEqual(op.settings,{deadOrGold:{mode:'buy'}});
      const opened = startDeadOrGold(op.settings,op.stakeUnits,sampler(501));
      engine = opened.engine;
      accepted = receipt(opened.result,op.id);
      return;
    }
    moves++;
    await Promise.resolve();
    accepted = receipt(moveDeadOrGold(accepted.view.deadOrGold.round,engine,op.revision,op.move,op.picks),op.sessionId);
    client.sessions = [accepted];
    client.pending = undefined;
  };
  client.retry = async () => {
    assert.equal(client.pending.id,accepted.id);
    await Promise.resolve();
    client.sessions = [accepted];
    client.pending = undefined;
  };
  assert.equal(await api.start('buy','10'),null);
  assert.equal(api.read().status,'recover');
  const recovered = await createServices(host).retry();
  assert.equal(recovered.remaining,6);
  assert.equal(recovered.round.priceUnits,'1000');
  assert.equal(await api.start('normal','10'),null);
  const next = await api.shoot(recovered,8);
  assert.equal(next.revision,2);
  assert.equal(createServices(host).read().story.round.shots[0].index,8);
  assert.equal(await api.shoot(next,8),null);
  assert.equal(await api.shoot(recovered,2),null);
  assert.equal(await api.shoot(next,12),null);
  assert.deepEqual([starts,moves],[1,1]);
});

test('concurrent wallet activity and account changes do not authorize actions or stale celebrations', async () => {
  const {client,wallet,api} = setup();
  client.pending = {gameId:'other'};
  assert.equal(api.read().status,'blocked');
  client.pending = undefined;
  wallet.busy = true;
  assert.equal(await api.start('normal','10'),null);
  wallet.busy = false;
  client.act = async request => {
    const op = client.pending = {...request,id:randomUUID()};
    await Promise.resolve();
    wallet.accountId = 'B';
    wallet.dispatchEvent(new Event('change'));
    assert.equal(api.read().status,'signed-out');
    wallet.accountId = 'A';
    client.sessions = [receipt(startDeadOrGold(op.settings,op.stakeUnits,sampler(104)).result,op.id)];
    client.pending = undefined;
  };
  assert.equal(await api.start('normal','10'),null);
});
