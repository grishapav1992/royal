// The projection must build the payment program that ends itself when it hangs and starts again from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as running from '../cashier-resume-20261228-v1/prepare.mjs';
import { bundle, checkLive, hash } from '../cashier-payments-20261223-v1/prepare.mjs';
import { BASE_BUNDLE, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;

test('the program that runs now is the reviewed one, and its sources are the reviewed bases', async () => {
  const now = running.projectSources(root, projection.productionCommit);
  assert.equal(hash((await bundle(root, now.target)).bytes), BASE_BUNDLE);
  for (const [name, base] of Object.entries(scope.bases)) assert.equal(now.target[name] ? hash(now.target[name]) : null, base, name);
  // Texts of the game server that its release cash-wardrobe-20261228-v1 put on the server since; the cashier takes one number from this file.
  const moved = ['src/shared/cashBalance.ts'];
  for (const [name, bytes] of Object.entries(now.target)) if (!(name in scope.changed) && !moved.includes(name)) assert.ok(target[name]?.equals(bytes), 'an unnamed difference: ' + name);
  assert.equal(hash((await bundle(root, { ...now.target, [moved[0]]: target[moved[0]] })).bytes), BASE_BUNDLE, 'the running program is the same with it');
  assert.deepEqual(Object.keys(target).filter(name => !now.target[name] && !(name in scope.changed)), []);
});

test('the new program knows how to end itself, and nothing that is not released comes with it', async () => {
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  for (const word of ['chain-gateway-service-lives-v27', 'service-restarted', 'service-failing', 'it ends now and starts again', 'stands still', 'both providers now agree on', 'chain-gateway-payout-addresses-v26', '/healthz/loops', 'casino-outflow', '--check-settings']) assert.ok(text.includes(word), word);
  assert.deepEqual(Object.keys(scope.changed), ['server/chain-gateway/deposits.ts', 'server/chain-gateway/life-schema.ts', 'server/payments/index.ts', 'server/payments/pulse.ts', 'server/payments/repair.ts', 'server/payments/runtime.ts', 'src/shared/chainGatewayAdmin.ts']);
  assert.doesNotMatch(text, /trybit|TELEGRAM_STARS|api\.nowpayments\.io/i);
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])), ...scope.bases };
  for (const [name, base] of Object.entries(scope.bases)) if (base === null) delete live[name];
  checkLive(live, sources);
  for (const name of ['server/chain-gateway/deposits.ts', 'server/payments/pulse.ts', 'server/chain-gateway/keccak.ts'])
    assert.throws(() => checkLive({ ...live, [name]: 'f'.repeat(64) }, sources), new RegExp(name));
});
