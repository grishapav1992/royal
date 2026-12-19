import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { RISK_DEFAULT_BANK_UNITS, brakeLevel, maxStakeUnits, moscowDayStart, riskState } from '../src/shared/riskLimits';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { ROYAL_STAKE_LIMIT_HEADER } from '../src/shared/gameStakes';
import { THUNDER_CLIENT_HEADER, THUNDER_GAME } from '../src/shared/thunderHallRound';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installRiskLimits, AdmittedStakes } = await import('../server/risk/routes');
const { installDemoWallet } = await import('../server/demoWalletRoutes');
const { RiskStore } = await import('../server/risk/store');
const { recordDemoUnits, demoBalanceUnits } = await import('../server/demoWalletAmounts');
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

test('risk HTTP: the real wallet refuses stakes above the game limit without a debit, replays and the cabinet work', { timeout: 90000 }, async () => {
  const password = 'Risk-http-test-42!';
  const owner = await accounts.login('risk-owner-' + randomUUID() + '@example.test', password);
  const player = await accounts.login('risk-player-' + randomUUID() + '@example.test', password);
  await accounts.wallet.operate(player.account.id, { id: randomUUID(), kind: 'deposit', amount: 50 });
  let clock = Date.now();
  const db = accounts.progression.db;
  const risk = new RiskStore(db, Promise.all([accounts.ready, accounts.progression.ready]), () => clock);
  const app = express(), reached: unknown[] = [];
  installRiskLimits(app, { env: { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id }, risk });
  installDemoWallet(app);
  // Контур тестового USDT подключается к отдельному процессу; здесь его заменяет ответ «принято».
  app.post('/api/game-wallet/expansion', (req, res) => { reached.push(req.body); res.json({ ok: true }); });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, origin = `http://localhost:${address.port}`;
  const playerHeaders = { Cookie: 'royal_session=' + player.token, 'Content-Type': 'application/json', Origin: origin, [WALLET_ACCOUNT_HEADER]: player.account.id,
    [THUNDER_CLIENT_HEADER]: '1', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
  const ownerHeaders = { Cookie: 'royal_session=' + owner.token, 'Content-Type': 'application/json', Origin: origin, 'x-royal-admin-account': owner.account.id };
  const thunder = (stakeUnits: number, id = randomUUID()) => JSON.stringify({ id, gameId: THUNDER_GAME, action: 'start', stakeUnits: String(stakeUnits), stakePolicyVersion: 1, settings: { thunderHall: { mode: 'normal' } } });
  const post = (path: string, body: string, headers: Record<string, string> = playerHeaders) => fetch(base + path, { method: 'POST', headers, body });
  const balance = () => demoBalanceUnits(db, player.account.id);
  const update = (body: unknown) => post('/api/admin/risk', JSON.stringify(body), ownerHeaders);
  // Раунды ниже настоящие, их выигрыш случаен и меняет дневной итог, а с ним и предел выплаты.
  // Запись в журнале приводит итог казино к заданному числу, баланс игрока она не меняет.
  const setTodayNet = async (net: number) => {
    const win = await risk.todayNet(moscowDayStart(clock)) - net;
    if (win) await recordDemoUnits(db, player.account.id, randomUUID(), win > 0 ? 'win' : 'bet', win, Math.max(0, win), THUNDER_GAME);
    assert.equal(await risk.todayNet(moscowDayStart(clock)), net);
  };
  try {
    // «Чертог грома»: множитель 5231, предел $2 000, наибольшая ставка $0,38.
    const before = await balance();
    let res = await post('/api/demo-wallet/expansion', thunder(1000));
    assert.equal(res.status, 409);
    const refusal = await res.json();
    assert.equal(refusal.maxStakeUnits, 38);
    assert.match(refusal.error, /^Эта ставка сейчас недоступна\. Максимальная ставка в этой игре \$0,38\.$/);
    assert.doesNotMatch(refusal.error, /резерв|казино|денег/i);
    assert.equal(await balance(), before, 'a refused stake is never debited');
    // Без входа в аккаунт отказ даёт сам кошелёк, проверка лимита ничего не читает из базы.
    res = await post('/api/demo-wallet/expansion', thunder(1000), { 'Content-Type': 'application/json', Origin: origin });
    assert.equal(res.status, 401);
    res = await post('/api/demo-wallet/expansion', thunder(38));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).session.spentUnits, '38');
    await setTodayNet(0);
    assert.equal((await post('/api/game-wallet/expansion', thunder(39))).status, 409, 'test USDT follows the same limit');
    assert.equal(reached.length, 0);
    // Игры получают наибольшую ставку без сведений о банке.
    let limits = await (await fetch(base + '/api/risk/limits')).json();
    assert.equal(limits.games[THUNDER_GAME], 38);
    assert.equal(limits.games['studio-dracona'], 10, 'the smallest stake stays available');
    assert.equal(Object.keys(limits).join(','), 'games');

    // Кабинет: только владелец, изменение с паролем.
    assert.equal((await fetch(base + '/api/admin/risk', { headers: { ...playerHeaders, 'x-royal-admin-account': player.account.id } })).status, 403);
    let view = await (await fetch(base + '/api/admin/risk', { headers: ownerHeaders })).json();
    assert.equal(view.state.payoutCapUnits, 200_000);
    assert.equal(view.games.find((g: { gameId: string }) => g.gameId === 'studio-dracona').overCap, true);
    assert.equal((await update({ bankUnits: 5, shareBps: 2000, reason: 'Ошибка', password })).status, 400);
    res = await update({ bankUnits: 5_000_000, shareBps: 2000, reason: 'Пополнили банк', password });
    assert.equal(res.status, 200);
    view = await res.json();
    assert.equal(view.state.payoutCapUnits, 1_000_000);
    assert.equal(view.events[0].kind, 'settings');

    // Ставки, принятые при большом банке, повторяются и после его снижения.
    const demoBody = thunder(191), usdtBody = thunder(191);
    res = await post('/api/demo-wallet/expansion', demoBody);
    assert.equal(res.status, 200);
    const accepted = await res.json(), afterAccepted = await balance();
    await setTodayNet(0);
    assert.equal((await post('/api/game-wallet/expansion', usdtBody)).status, 200);
    assert.equal((await update({ bankUnits: 1_000_000, shareBps: 2000, reason: 'Вернули банк', password })).status, 200);
    res = await post('/api/demo-wallet/expansion', demoBody);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).session.id, accepted.session.id);
    assert.equal(await balance(), afterAccepted, 'the replay is not debited again');
    assert.equal((await post('/api/game-wallet/expansion', usdtBody)).status, 200, 'a test USDT replay reaches its wallet');
    assert.equal(reached.length, 2);
    assert.equal((await post('/api/demo-wallet/expansion', thunder(191))).status, 409, 'a new stake follows the lower limit');

    // Тормоз: казино проиграло за день $3 500 при банке $10 000 (больше 30%).
    await setTodayNet(-350_000);
    clock += 5_000;
    view = await (await fetch(base + '/api/admin/risk', { headers: ownerHeaders })).json();
    assert.equal(view.state.brakeLevel, 1);
    assert.equal(view.events[0].kind, 'brake');
    limits = await (await fetch(base + '/api/risk/limits')).json();
    assert.ok(limits.games[THUNDER_GAME] < 38);
    // Перезапуск сервера: новый экземпляр не записывает тот же тормоз второй раз.
    const restarted = new RiskStore(db, risk.ready, () => clock);
    await Promise.all([restarted.state(true), restarted.state(true), risk.state(true)]);
    assert.equal((await restarted.events(50)).filter(e => e.kind === 'brake').length, 1);
    // Следующие сутки по Москве начинаются без тормоза.
    clock = moscowDayStart(clock) + 86_400_000 + 60_000;
    view = await (await fetch(base + '/api/admin/risk', { headers: ownerHeaders })).json();
    assert.equal(view.state.brakeLevel, 0);

    // Пароль владельца нельзя перебирать: после десяти попыток в минуту отказ.
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await update({ bankUnits: 1_000_000, shareBps: 2000, reason: 'Перебор', password: 'wrong-' + i })).status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
    assert.equal(statuses[10], 429);
  } finally { server.close(); }
});

test('admitted stakes are bounded and expire', () => {
  let now = 0;
  const admitted = new AdmittedStakes(2, 1000, () => now);
  admitted.add('a'); admitted.add('b'); admitted.add('c');
  assert.equal(admitted.has('a'), false, 'the oldest entry leaves first');
  assert.equal(admitted.has('c'), true);
  now = 1000;
  assert.equal(admitted.has('c'), false);
});
