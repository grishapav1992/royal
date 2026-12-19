import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { apiUrl, cashGamesShown, showCashGames } from '../../src/network/apiBase';
import { MONEY_CHANGED } from '../../src/shared/cashBalance';
import { validCryptoWallet, type CryptoWallet } from '../../src/shared/cryptoWallet';
import { followGameMoney, TURN_MS, watchGames } from '../../src/wallet/GameMoney';
import { refreshRiskLimits, riskStakeMaximum } from '../../src/wallet/RiskLimitsClient';
import { THUNDER_GAME } from '../../src/shared/thunderHallRound';
import { demoWallet, WalletClient } from '../../src/wallet/WalletClient';
import { expansionClient } from '../../src/wallet/ExpansionClient';

// The page follows the balance the server keeps for the player's games: the real wallet client, a fake server and browser storage.

const storage = () => { const items = new Map<string, string>(); return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); } }; };
const entry = (id: number, amount: number) => ({ id, kind: 'deposit', amount, balance: amount, createdAt: 1, source: 'test', gameName: '' });
/** The server's side: cash decides which address it answers. The test balance has newer entries than the cash one. */
const server = { cash: false, seen: [] as string[], sent: [] as string[], late: undefined as Promise<void> | undefined };
const balances = { play: { balance: 5000, entries: [entry(900, 5000)] }, cash: { balance: 25, entries: [entry(3, 25)] } };
const answers = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
/** Answers, a turn of the page if one follows, and the answers after it. */
const settle = async () => { await answers(); await new Promise(resolve => setTimeout(resolve, TURN_MS + 10)); await answers(); };
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  const url = String(input); server.seen.push(url);
  if (init?.method === 'POST') { server.sent.push(url); throw new Error('the answer is lost'); }
  const late = server.late; server.late = undefined;
  if (url.startsWith('/api/risk/')) return Response.json({ games: { 'thunder-hall': url.endsWith('/cash-limits') ? 20 : 38 } });
  const asked = url.startsWith('/api/cash-wallet'), answer = asked === server.cash ? Response.json(asked ? balances.cash : balances.play) : Response.json({ error: MONEY_CHANGED }, { status: 409 });
  await late;
  return answer;
}) as typeof fetch;

class Cashier extends EventTarget { wallet?: CryptoWallet; asked = 0; async refresh() { this.asked++; } games(units?: string) { this.wallet = { state: 'enabled', gamesUnits: units } as CryptoWallet; this.dispatchEvent(new Event('change')); } }
class Game extends EventTarget { error = ''; fail(error: string) { this.error = error; this.dispatchEvent(new Event('change')); } }
function page() {
  const wallet = new WalletClient(), game = new Game(), cashier = new Cashier(), told: string[] = [];
  const show = followGameMoney(wallet, cashier, () => told.push('cash'));
  watchGames(wallet, [game]);
  return { wallet, game, cashier, told, show };
}
beforeEach(() => {
  Object.assign(server, { cash: false, seen: [], sent: [], late: undefined }); showCashGames(false);
  Object.assign(globalThis, { sessionStorage: storage() });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
});

test('the same request has one address for each balance; other addresses stay', () => {
  const paths = ['/api/demo-wallet', '/api/demo-wallet/expansion', '/api/demo-wallet?x=1', '/api/risk/limits', '/api/demo-wallets', '/api/crypto-wallet', '/api/risk/limits-x'];
  assert.deepEqual(paths.map(apiUrl), paths);
  showCashGames(true);
  assert.deepEqual(paths.map(apiUrl), ['/api/cash-wallet', '/api/cash-wallet/expansion', '/api/cash-wallet?x=1', '/api/risk/cash-limits', '/api/demo-wallets', '/api/crypto-wallet', '/api/risk/limits-x']);
});

test('a credited deposit turns an open page to the cash balance, although the test balance has newer entries; the next visit starts with it', async () => {
  const p = page(); p.show('a'); await settle();
  assert.equal(p.wallet.wallet?.balance, 5000); assert.deepEqual(server.seen, ['/api/demo-wallet']);
  p.cashier.games(undefined); await settle();
  assert.equal(server.seen.length, 1, 'nothing in the games yet');
  server.cash = true; p.cashier.games('25000000'); await settle();
  assert.equal(p.wallet.wallet?.balance, 25); assert.equal(cashGamesShown(), true); assert.equal(p.wallet.error, ''); assert.deepEqual(p.told, ['cash']);
  assert.equal(p.cashier.asked, 1, 'the cashier shows the same sum');
  assert.deepEqual(server.seen, ['/api/demo-wallet', '/api/demo-wallet', '/api/cash-wallet']);
  p.cashier.games('25000000'); await settle();
  assert.equal(server.seen.length, 3, 'the same amount asks for nothing');
  balances.cash = { balance: 15, entries: [entry(4, -10)] }; p.cashier.games('15000000'); await settle();
  assert.equal(p.wallet.wallet?.balance, 15, 'a payout took 10 out of the games');
  balances.cash = { balance: 25, entries: [entry(3, 25)] };
  const next = page(); server.seen = []; showCashGames(false); next.show('a'); await settle();
  assert.deepEqual(server.seen, ['/api/cash-wallet']); assert.deepEqual(next.told, [], 'the player is told once');
});

test('a stake refused right after the deposit turns the page too, once', async () => {
  const p = page(); p.show('a'); await settle();
  server.cash = true; server.seen = [];
  p.game.fail('Недостаточно'); p.game.fail(MONEY_CHANGED); p.game.fail(MONEY_CHANGED); await settle();
  assert.equal(p.wallet.wallet?.balance, 25);
  assert.deepEqual(server.seen, ['/api/demo-wallet', '/api/cash-wallet']);
});

test('while it turns the page has no account, long enough for a game that draws later to see it: a series of spins ends there', async () => {
  const p = page(); p.show('a'); await settle();
  server.cash = true; p.cashier.games('25000000'); await answers();
  assert.equal(p.wallet.accountId, null); assert.equal(p.wallet.wallet, undefined); assert.deepEqual(p.told, []);
  // Signing out meanwhile ends the turn: the account does not come back by itself.
  p.show(null); await settle();
  assert.equal(p.wallet.accountId, null); assert.equal(cashGamesShown(), false); assert.deepEqual(p.told, []);
  p.show('a'); await settle();
  assert.equal(p.wallet.accountId, 'a'); assert.equal(p.wallet.wallet?.balance, 25);
});

test('a stake without an answer stays with the balance it was sent to, also when another tab turned first', async () => {
  const show = followGameMoney(demoWallet, new Cashier(), () => {}), stored = () => JSON.parse(sessionStorage.getItem('royal-expansion:a') ?? 'null')?.id;
  const stake = () => expansionClient.act({ gameId: THUNDER_GAME, action: 'start', stakeUnits: '10', settings: { thunderHall: { mode: 'normal' } } } as never).catch(() => {});
  show('a'); await settle();
  await stake(); await answers();
  const id = expansionClient.pending?.id;
  assert.ok(id); assert.equal(stored(), id); assert.deepEqual(server.sent, ['/api/demo-wallet/expansion']);
  server.cash = true; await demoWallet.refresh(); await settle();
  assert.equal(demoWallet.wallet?.balance, 25); assert.equal(expansionClient.pending, undefined, 'nothing to send again on the money of the cashier'); assert.equal(stored(), undefined);
  await stake(); await answers();
  const paid = expansionClient.pending?.id;
  assert.ok(paid && paid !== id); assert.deepEqual(server.sent, ['/api/demo-wallet/expansion', '/api/cash-wallet/expansion']);
  // The same balance on the next load: its own operation is still there.
  show(null); await settle(); show('a'); await settle();
  assert.equal(expansionClient.pending?.id, paid);
  // Back on the test balance, for a tab that did not turn itself: only the shared memory says which balance is shown.
  localStorage.removeItem('royal-cash-games:a'); server.cash = false;
  show(null); await settle(); show('a'); await settle();
  assert.equal(expansionClient.pending?.id, id);
  localStorage.setItem('royal-cash-games:a', '1'); server.cash = true;
  show(null); await settle(); show('a'); await settle();
  assert.equal(expansionClient.pending?.id, paid);
  show(null);
});

test('another account, a wrong memory and a late answer never leave the page on the other balance', async () => {
  const p = page(); server.cash = true; p.show('a'); await settle();
  assert.equal(cashGamesShown(), true); assert.deepEqual(p.told, [], 'nothing was shown before, so nothing changed for the player');
  server.cash = false; p.show('b'); await settle();
  assert.equal(cashGamesShown(), false); assert.equal(p.wallet.wallet?.balance, 5000);
  // The server no longer keeps cash for this account: the page turns back and forgets.
  p.show('a'); await settle();
  assert.equal(cashGamesShown(), false); assert.equal(p.wallet.wallet?.balance, 5000);
  assert.equal(localStorage.getItem('royal-cash-games:a'), null);
  p.show(null); await settle();
  assert.equal(p.wallet.accountId, null);
  // The refusal of an older request arrives after the page has turned.
  p.show('a'); await settle(); server.cash = true;
  let release = () => {}; server.late = new Promise<void>(resolve => { release = resolve; });
  const old = p.wallet.refresh(); void p.wallet.refresh(); await settle();
  assert.equal(cashGamesShown(), true);
  release(); await old; await settle();
  assert.equal(cashGamesShown(), true); assert.equal(p.wallet.wallet?.balance, 25);
});

test('without browser storage the page still follows', async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
  const p = page(); server.cash = true; p.show('a'); await settle();
  assert.equal(p.wallet.wallet?.balance, 25);
});

test('the largest stakes follow the balance', async () => {
  await refreshRiskLimits(true); assert.equal(riskStakeMaximum('thunder-hall'), 38);
  showCashGames(true);
  assert.equal(riskStakeMaximum('thunder-hall'), undefined, 'the limits of the other balance do not apply'); await settle();
  assert.equal(riskStakeMaximum('thunder-hall'), 20);
});

test('the cashier answer names the part in the games in ledger units', () => {
  const row = { state: 'enabled', provider: 'nowpayments', asset: 'USDT', scale: 6, balanceUnits: '1', reservedUnits: '0', withdrawalsEnabled: false, gamesEnabled: false, ready: false,
    maxStakeUnits: { 'royal-coins': '0', 'royal-roulette': '0' }, operations: [], rounds: [] };
  assert.equal(validCryptoWallet(row), true); assert.equal(validCryptoWallet({ ...row, gamesUnits: '10000' }), true); assert.equal(validCryptoWallet({ ...row, gamesUnits: 10000 }), false);
});
