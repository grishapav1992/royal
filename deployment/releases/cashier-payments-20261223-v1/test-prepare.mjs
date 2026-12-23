// The projection must build the payment program of the cashier from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as trybit from '../trybit-payments-20261211-v1/prepare.mjs';
import { BASE_BUNDLE, bundle, caddy, checkLive, hash, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;

test('the program that runs now is the reviewed Trybit release, and its sources are the reviewed bases', async () => {
  const running = trybit.projectSources(root, projection.productionCommit);
  assert.equal(hash((await trybit.bundle(root, running.target)).bytes), BASE_BUNDLE);
  // Shared files were published again with the game server since; every other base is the text of the running program.
  const shared = ['server/admin/validation.ts', 'server/payments/protocol.ts', 'src/shared/cryptoWallet.ts'];
  for (const [name, base] of Object.entries(scope.bases)) {
    if (base === null) assert.ok(!running.target[name], name);
    else if (!shared.includes(name)) assert.equal(hash(running.target[name]), base, name);
  }
});

test('the new program holds the gateway and no Trybit, and needs no package the image does not have', async () => {
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  assert.ok(Object.keys(built.packages).length > 0);
  assert.doesNotMatch(text, /trybit/i);
  for (const word of ['CHAIN_GATEWAY_TEST_NETWORK_ENABLED', 'chain-gateway-casino-v20', 'chain_casino_withdrawals']) assert.ok(text.includes(word), word);
  // Work of others on main that nobody asked to publish stays out.
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
  assert.doesNotMatch(text, /club-fine/);
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])) };
  for (const [name, base] of Object.entries(scope.bases)) if (base === null) delete live[name]; else live[name] = base;
  checkLive(live, sources);
  assert.throws(() => checkLive({ ...live, 'server/payments/app.ts': 'f'.repeat(64) }, sources), /reviewed base: server\/payments\/app.ts/);
  assert.throws(() => checkLive({ ...live, 'server/chain-gateway/casino.ts': 'f'.repeat(64) }, sources), /reviewed base/);
  assert.throws(() => checkLive({ ...live, 'server/crypto/amounts.ts': 'f'.repeat(64) }, sources), /Unreviewed difference/);
});

test('Caddy loses exactly the Trybit route', () => {
  const plain = execFileSync('git', ['show', 'HEAD:deployment/Caddyfile'], { cwd: root }).toString().replace(trybit.BLOCK, '');
  assert.equal(caddy(trybit.caddy(plain)), plain);
  assert.throws(() => caddy(plain), /Unexpected live Caddy/);
});
