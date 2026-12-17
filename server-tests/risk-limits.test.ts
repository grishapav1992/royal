import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { RISK_DEFAULT_BANK_UNITS, brakeLevel, maxStakeUnits, moscowDayStart, riskState } from '../src/shared/riskLimits';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installRiskLimits } = await import('../server/risk/routes');
const { RiskStore } = await import('../server/risk/store');
const { recordDemoUnits } = await import('../server/demoWalletAmounts');
test.after(async () => { await accounts.close(); });

test('risk math: cap is 20% of the bank and the brake halves it after a 30% daily loss', () => {
  const base = { bankUnits: RISK_DEFAULT_BANK_UNITS, shareBps: 2000, updatedAt: 0, updatedBy: null, reason: '' };
  assert.equal(riskState(base, 0, 0).payoutCapUnits, 200_000);
  assert.equal(maxStakeUnits(200_000, 5231), 38);
  assert.equal(maxStakeUnits(200_000, 100_000), 10, 'the smallest stake stays available');
  assert.equal(brakeLevel(1_000_000, -299_999), 0);
  assert.equal(brakeLevel(1_000_000, -300_000), 1);
  assert.equal(brakeLevel(1_000_000, -500_000), 2);
  // Проигрыш $3 000: банк $7 000, 20% = $1 400, тормоз ×0,5 = $700.
  assert.equal(riskState(base, -300_000, 0).payoutCapUnits, 70_000);
  assert.equal(riskState(base, 250_000, 0).payoutCapUnits, 200_000, 'a winning day does not raise the cap');
  assert.equal(moscowDayStart(Date.UTC(2026, 11, 17, 20, 59)), Date.UTC(2026, 11, 16, 21, 0));
  assert.equal(moscowDayStart(Date.UTC(2026, 11, 17, 21, 0)), Date.UTC(2026, 11, 17, 21, 0));
});

test('risk HTTP: stakes above the game limit are refused neutrally, the owner changes the bank', { timeout: 60000 }, async () => {
  const password = 'Risk-http-test-42!';
  const owner = await accounts.login('risk-owner-' + randomUUID() + '@example.test', password);
  const player = await accounts.login('risk-player-' + randomUUID() + '@example.test', password);
  let clock = Date.now();
  const risk = new RiskStore(accounts.progression.db, Promise.all([accounts.ready, accounts.progression.ready]), () => clock);
  const app = express(), reached: unknown[] = [];
  installRiskLimits(app, { env: { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id }, risk });
  app.post(['/api/demo-wallet/expansion', '/api/game-wallet/expansion'], (req, res) => { reached.push(req.body); res.json({ ok: true }); });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, origin = `http://localhost:${address.port}`;
  const playerHeaders = { Cookie: 'royal_session=' + player.token, 'Content-Type': 'application/json', Origin: origin, [WALLET_ACCOUNT_HEADER]: player.account.id };
  const ownerHeaders = { Cookie: 'royal_session=' + owner.token, 'Content-Type': 'application/json', Origin: origin, 'x-royal-admin-account': owner.account.id };
  const start = (gameId: string, stakeUnits: number, path = '/api/demo-wallet/expansion') =>
    fetch(base + path, { method: 'POST', headers: playerHeaders, body: JSON.stringify({ id: randomUUID(), action: 'start', gameId, stakeUnits: String(stakeUnits) }) });
  try {
    // «Чертог грома»: множитель 5231, предел $2 000, наибольшая ставка $0,38.
    let res = await start('studio-thunder-hall', 1000);
    assert.equal(res.status, 409);
    const refusal = await res.json();
    assert.equal(refusal.maxStakeUnits, 38);
    assert.match(refusal.error, /^Эта ставка сейчас недоступна\. Максимальная ставка в этой игре \$0,38\.$/);
    assert.doesNotMatch(refusal.error, /резерв|казино|денег/i);
    assert.equal(reached.length, 0, 'a refused stake never reaches the wallet');
    assert.equal((await start('studio-thunder-hall', 38)).status, 200);
    assert.equal((await start('studio-thunder-hall', 39, '/api/game-wallet/expansion')).status, 409, 'test USDT follows the same limit');
    // «Драконы»: даже $0,10 даёт больше предела. Игру не закрываем, минимальная ставка проходит.
    assert.equal((await start('studio-dracona', 10)).status, 200);
    assert.equal((await start('studio-dracona', 20)).status, 409);

    // Кабинет: только владелец, изменение с паролем.
    assert.equal((await fetch(base + '/api/admin/risk', { headers: { ...playerHeaders, 'x-royal-admin-account': player.account.id } })).status, 403);
    let view = await (await fetch(base + '/api/admin/risk', { headers: ownerHeaders })).json();
    assert.equal(view.state.payoutCapUnits, 200_000);
    const dracona = view.games.find((g: { gameId: string }) => g.gameId === 'studio-dracona');
    assert.equal(dracona.overCap, true);
    assert.equal(view.games.find((g: { gameId: string }) => g.gameId === 'studio-thunder-hall').maxStakeUnits, 38);
    const update = (body: unknown) => fetch(base + '/api/admin/risk', { method: 'POST', headers: ownerHeaders, body: JSON.stringify(body) });
    assert.equal((await update({ bankUnits: 5_000_000, shareBps: 2000, reason: 'Пополнили банк', password: 'wrong-password' })).status, 401);
    assert.equal((await update({ bankUnits: 5, shareBps: 2000, reason: 'Ошибка', password })).status, 400);
    res = await update({ bankUnits: 5_000_000, shareBps: 2000, reason: 'Пополнили банк', password });
    assert.equal(res.status, 200);
    view = await res.json();
    assert.equal(view.state.payoutCapUnits, 1_000_000);
    assert.equal(view.events[0].kind, 'settings');
    assert.equal((await start('studio-thunder-hall', 191)).status, 200, 'the limit follows the new bank at once');

    // Тормоз: казино проиграло за день $15 000 при банке $50 000 (30%).
    await recordDemoUnits(accounts.progression.db, player.account.id, randomUUID(), 'win', 1_500_000, 1_500_000, 'studio-thunder-hall');
    clock += 20_000;
    view = await (await fetch(base + '/api/admin/risk', { headers: ownerHeaders })).json();
    assert.equal(view.state.brakeLevel, 1);
    assert.equal(view.state.payoutCapUnits, 350_000);
    assert.equal(view.events[0].kind, 'brake');
    assert.equal((await start('studio-thunder-hall', 191)).status, 409);
    // Следующие сутки по Москве начинаются без тормоза.
    clock = moscowDayStart(clock) + 86_400_000 + 60_000;
    view = await (await fetch(base + '/api/admin/risk', { headers: ownerHeaders })).json();
    assert.equal(view.state.brakeLevel, 0);
  } finally { server.close(); }
});
