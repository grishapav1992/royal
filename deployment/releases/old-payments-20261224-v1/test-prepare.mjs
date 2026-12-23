// The projection must build the payment program without the removed providers from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as cashier from '../cashier-payments-20261223-v1/prepare.mjs';
import { BASE_BUNDLE, BLOCK, caddy, checkLive, projectSources } from './prepare.mjs';

const { bundle, hash } = cashier;
const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;

test('the program that runs now is the reviewed release of the cashier, and its sources are the reviewed bases', async () => {
  const running = cashier.projectSources(root, projection.productionCommit);
  assert.equal(hash((await bundle(root, running.target)).bytes), BASE_BUNDLE);
  for (const [name, base] of Object.entries(scope.bases)) assert.equal(hash(running.target[name]), base, name);
  // The rules of the games are still read by the game server; the client text of the old exchange rates stays beside the old client sources.
  const game = JSON.parse(execFileSync('git', ['show', 'HEAD:deployment/releases/old-payments-host-20261224-v1/backend-projection.json'], { cwd: root, maxBuffer: 1024 ** 3 })).files;
  const gone = Object.keys(running.target).filter(name => !target[name] && !game[name] && name !== 'src/shared/cryptoDisplay.ts');
  assert.deepEqual(gone.filter(name => !scope.removed[name]), [], 'a source nobody uses any more stays on the server');
});

test('the new program keeps the gateway and knows no removed provider', async () => {
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  assert.doesNotMatch(text, /trybit|TELEGRAM_STARS|TELEGRAM_WEBHOOK|NOWPAYMENTS_(?!SANDBOX)|api\.nowpayments\.io|sendInvoice/i);
  for (const word of ['CHAIN_GATEWAY_TEST_NETWORK_ENABLED', 'chain-gateway-casino-v20', 'chain_casino_withdrawals', 'payment-wallet-holds-v1']) assert.ok(text.includes(word), word);
  // Work of others on main that nobody asked to publish stays out.
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])), ...scope.bases, ...scope.removed };
  checkLive(live, sources);
  for (const [name, reason] of [['server/payments/app.ts', /reviewed base: server\/payments\/app.ts/], ['server/payments/telegram-stars.ts', /reviewed base/], ['server/chain-gateway/casino.ts', /Unreviewed difference/]])
    assert.throws(() => checkLive({ ...live, [name]: 'f'.repeat(64) }, sources), reason);
});

test('Caddy loses exactly the two public routes of the payment service', () => {
  const now = execFileSync('git', ['show', 'HEAD:deployment/Caddyfile'], { cwd: root }).toString(), rest = '    handle {\n        reverse_proxy game:2567';
  assert.equal(now.split(rest).length, 2);
  assert.equal(caddy(now.replace(rest, () => BLOCK + rest)), now);
  assert.throws(() => caddy(now), /Unexpected live Caddy/);
  assert.throws(() => caddy(now.replace(rest, () => BLOCK + '    handle /other {\n        reverse_proxy payments:2570\n    }\n' + rest)), /is left/);
});
