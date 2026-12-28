// The projection must build the payment program that counts the share of all players from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as running from '../cash-club-payments-20261228-v1/prepare.mjs';
import { bundle, checkLive, hash } from '../cashier-payments-20261223-v1/prepare.mjs';
import { BASE_BUNDLE, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;

test('the program that runs now is the reviewed one, and its sources are the reviewed bases', async () => {
  const now = running.projectSources(root, projection.productionCommit);
  assert.equal(hash((await bundle(root, now.target)).bytes), BASE_BUNDLE);
  for (const [name, base] of Object.entries(scope.bases)) assert.equal(now.target[name] ? hash(now.target[name]) : null, base, name);
  // The releases of the game server right before this one put these on the server; the cashier takes one number from cashBalance.ts.
  const moved = ['src/shared/cashBalance.ts', 'src/shared/chainGatewayAdmin.ts', 'src/shared/chainLimits.ts'];
  for (const [name, bytes] of Object.entries(now.target)) if (!(name in scope.changed) && !moved.includes(name)) assert.ok(target[name]?.equals(bytes), 'an unnamed difference: ' + name);
  assert.equal(hash((await bundle(root, { ...now.target, [moved[0]]: target[moved[0]] })).bytes), BASE_BUNDLE, 'the running program is the same with it');
  assert.deepEqual(Object.keys(target).filter(name => !now.target[name] && !(name in scope.changed)), []);
});

test('the new program counts the share, and nothing that is not released comes with it', async () => {
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  for (const word of ['chain-gateway-limits-share-v28', 'casino-share', 'chain-gateway-service-lives-v27', 'service-restarted', '/healthz/loops', 'casino-outflow', '--check-settings']) assert.ok(text.includes(word), word);
  assert.deepEqual(Object.keys(scope.changed), ['server/chain-gateway/config.ts', 'server/chain-gateway/deposits.ts', 'server/chain-gateway/limits-schema.ts', 'server/chain-gateway/limits.ts', 'server/chain-gateway/payouts.ts', 'server/chain-gateway/safe.ts', 'server/chain-gateway/tron-code.ts', 'server/chain-gateway/vault.ts']);
  // What cash-club-payments-20261228-v1 put on the server stays.
  assert.ok(text.includes('chain/unsettled'));
  assert.doesNotMatch(text, /trybit|TELEGRAM_STARS|api\.nowpayments\.io/i);
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])), ...scope.bases };
  for (const [name, base] of Object.entries(scope.bases)) if (base === null) delete live[name];
  checkLive(live, sources);
  for (const name of ['server/chain-gateway/deposits.ts', 'src/shared/chainLimits.ts', 'server/chain-gateway/keccak.ts'])
    assert.throws(() => checkLive({ ...live, [name]: 'f'.repeat(64) }, sources), new RegExp(name));
});
