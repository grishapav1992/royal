// The projection must rebuild the running payment program exactly and add only the reviewed Trybit change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { BASE_BUNDLE, BLOCK, SCOPE, bundle, caddy, hash, projectSources } from './prepare.mjs';

const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();

test('projection reproduces production and adds only Trybit', async () => {
  const { base, target, changed, bases } = projectSources(root, 'HEAD');
  assert.deepEqual(Object.keys(changed).sort(), [...SCOPE].sort());
  assert.equal(bases['server/payments/trybit.ts'], null);
  const old = await bundle(root, base), candidate = await bundle(root, target);
  assert.equal(hash(old.bytes), BASE_BUNDLE);
  assert.deepEqual(candidate.imports, old.imports);
  assert.match(candidate.bytes.toString(), /\/api\/trybit\/callback/);
});

test('Caddy receives exactly one callback route before the game fallback', () => {
  const live = execFileSync('git', ['show', 'HEAD:deployment/Caddyfile'], { cwd: root }).toString().replace(BLOCK, '');
  const result = caddy(live);
  assert.equal(result.split(BLOCK).length, 2);
  assert.equal(result.replace(BLOCK, ''), live);
  assert.throws(() => caddy(result), /Unexpected live Caddy/);
});
