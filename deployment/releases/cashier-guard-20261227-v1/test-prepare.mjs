// The projection must build the payment program that watches the casino wallet from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as running from '../cashier-networks-20261226-v1/prepare.mjs';
import { bundle, checkLive, hash } from '../cashier-payments-20261223-v1/prepare.mjs';
import { BASE_BUNDLE, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;
/** The game server published this text on the disk after the program that runs now was built. */
const FOLLOWS = ['server/admin/validation.ts'];

test('the program that runs now is the reviewed one, and its sources are the reviewed bases', async () => {
  const now = running.projectSources(root, projection.productionCommit);
  assert.equal(hash((await bundle(root, now.target)).bytes), BASE_BUNDLE);
  for (const [name, base] of Object.entries(scope.bases)) assert.equal(now.target[name] ? hash(now.target[name]) : null, base, name);
  for (const [name, bytes] of Object.entries(now.target)) if (!(name in scope.changed) && !FOLLOWS.includes(name)) assert.ok(target[name]?.equals(bytes), 'an unnamed difference: ' + name);
  assert.deepEqual(Object.keys(target).filter(name => !now.target[name] && !(name in scope.changed)), []);
});

test('the new program watches the casino wallet, and nothing that is not released comes with it', async () => {
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  for (const word of ['chain-gateway-wallet-watch-v24', 'chain-gateway-small-checks-v25', 'chain-gateway-payout-addresses-v26', '/healthz/loops', 'casino-outflow', '--check-settings', 'chain-gateway-tron-v23']) assert.ok(text.includes(word), word);
  assert.doesNotMatch(text, /trybit|TELEGRAM_STARS|api\.nowpayments\.io/i);
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])), ...scope.bases };
  for (const [name, base] of Object.entries(scope.bases)) if (base === null) delete live[name];
  checkLive(live, sources);
  for (const name of ['server/chain-gateway/payouts.ts', 'server/payments/pulse.ts', 'server/chain-gateway/keccak.ts'])
    assert.throws(() => checkLive({ ...live, [name]: 'f'.repeat(64) }, sources), new RegExp(name));
});
