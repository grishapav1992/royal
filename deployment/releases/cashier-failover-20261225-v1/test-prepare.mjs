// The projection must build the payment program with the spare nodes from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as running from '../old-payments-20261224-v1/prepare.mjs';
import { bundle, checkLive, hash } from '../cashier-payments-20261223-v1/prepare.mjs';
import { BASE_BUNDLE, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;

test('the program that runs now is the reviewed one, and its sources are the reviewed bases', async () => {
  const now = running.projectSources(root, projection.productionCommit);
  assert.equal(hash((await bundle(root, now.target)).bytes), BASE_BUNDLE);
  for (const [name, base] of Object.entries(scope.bases)) assert.equal(now.target[name] ? hash(now.target[name]) : null, base, name);
  for (const [name, bytes] of Object.entries(now.target)) if (!(name in scope.changed)) assert.ok(target[name]?.equals(bytes), 'an unnamed difference: ' + name);
  assert.deepEqual(Object.keys(target).filter(name => !now.target[name] && !(name in scope.changed)), []);
});

test('the new program holds the spare nodes, the slow payout and the sender of a deposit, and nothing else new', async () => {
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  for (const word of ['_PRIMARY_SPARE', '_SECONDARY_SPARE', 'provider-spare', 'payout-slow', 'chain-gateway-deposit-sender-v21', 'chain-gateway-usage-again-v22']) assert.ok(text.includes(word), word);
  assert.doesNotMatch(text, /trybit|TELEGRAM_STARS|api\.nowpayments\.io/i);
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])), ...scope.bases };
  for (const [name, base] of Object.entries(scope.bases)) if (base === null) delete live[name];
  checkLive(live, sources);
  for (const name of ['server/chain-gateway/payouts.ts', 'server/chain-gateway/providers.ts', 'server/chain-gateway/casino.ts'])
    assert.throws(() => checkLive({ ...live, [name]: 'f'.repeat(64) }, sources), new RegExp(name));
});
