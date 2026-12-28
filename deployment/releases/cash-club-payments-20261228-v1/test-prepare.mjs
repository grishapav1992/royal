// The projection must build the payment program that tells the games what may still disappear from reviewed sources only, over the program that runs now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import * as running from '../cashier-self-repair-20261228-v1/prepare.mjs';
import { bundle, checkLive, hash } from '../cashier-payments-20261223-v1/prepare.mjs';
import { BASE_BUNDLE, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const sources = projectSources(root, 'HEAD'), { projection, scope, target } = sources;

test('the program that runs now is the reviewed one, and its sources are the reviewed bases', async () => {
  const now = running.projectSources(root, projection.productionCommit);
  assert.equal(hash((await bundle(root, now.target)).bytes), BASE_BUNDLE);
  for (const [name, base] of Object.entries(scope.bases)) assert.equal(now.target[name] ? hash(now.target[name]) : null, base, name);
  for (const [name, bytes] of Object.entries(now.target)) if (!(name in scope.changed)) assert.ok(target[name]?.equals(bytes), 'an unnamed difference: ' + name);
  assert.deepEqual(Object.keys(target), Object.keys(now.target));
});

test('the new program answers the one new question, and nothing that is not released comes with it', async () => {
  const now = running.projectSources(root, projection.productionCommit), before = (await bundle(root, now.target)).bytes.toString();
  const built = await bundle(root, target), text = built.bytes.toString();
  assert.deepEqual(built.imports.filter(name => !name.startsWith('node:')), ['express', 'pg']);
  assert.deepEqual(Object.keys(scope.changed), ['server/payments/app.ts']);
  const lines = value => new Set(value.split('\n').map(line => line.trim()));
  const old = lines(before), fresh = lines(text);
  assert.deepEqual([...old].filter(line => !fresh.has(line)), []);
  assert.deepEqual([...fresh].filter(line => !old.has(line)), ['handle("get", "chain/unsettled", async (id2) => {', 'return { units: String(await chain2.provisionalUnits(id2)) };']);
  assert.ok(text.includes('chain/unsettled') && !before.includes('chain/unsettled'));
  for (const word of ['chain-gateway-service-lives-v27', '/healthz/loops', '--check-settings']) assert.ok(text.includes(word), word);
  assert.doesNotMatch(text, /trybit|TELEGRAM_STARS|api\.nowpayments\.io/i);
  assert.ok(!Object.keys(target).some(name => /cors|promo|clubEn|atelierEn/.test(name)));
});

test('a live source that nobody reviewed stops the release', () => {
  const live = { ...Object.fromEntries(Object.entries(projection.files).map(([name, row]) => [name, row.sha256])), ...scope.bases };
  checkLive(live, sources);
  for (const name of ['server/payments/app.ts', 'server/payments/pulse.ts', 'server/chain-gateway/keccak.ts'])
    assert.throws(() => checkLive({ ...live, [name]: 'f'.repeat(64) }, sources), new RegExp(name));
});
