import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ProgressionClient } from '../src/wallet/ProgressionClient';
import { DEFAULT_PROGRESSION_POLICY as policy } from '../src/shared/progression';

test('only the current account receives a snapshot and obsolete grants are refused', async t => {
  const accountId = randomUUID();
  const client = new ProgressionClient();
  const snapshot = {accountId, level:1, xp:'0', levels:policy.levels, policyVersion:policy.version, currency:'VIRTUAL_USD',
    locationId:'south-park', grants:[], skinGrants:[], enabled:false};
  const get = t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot));
  client.accountId = accountId;
  await client.refresh();
  assert.equal(client.snapshot?.accountId, accountId);
  assert.deepEqual(client.snapshot?.grants, []);
  assert.equal('spin' in client, false);
  get.mock.mockImplementation(async () => Response.json({...snapshot,grants:[{remaining:50}]}));
  await client.refresh();
  assert.ok(client.error);
  assert.deepEqual(client.snapshot?.grants, []);
  client.setAccount(null);
  assert.equal(client.snapshot, undefined);
});
