import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

// A kit that replaces the game server waits for open stakes on both balances (deployment/host-gate/quiesce.cjs).
// The kits up to 28.12.2026 were installed with an older check that does not see stakes of the money of the cashier; they stay as they were.
const GATE = 'deployment/host-gate/quiesce.cjs', PUBLISHED = new Set(['cash-club-20261228-v1', 'cash-wardrobe-20261228-v1', 'payout-percent-host-20261228-v1', 'promo-chests-20261228-v1']);
const releases = new URL('../deployment/releases/', import.meta.url);

test('a new kit that replaces the game server waits for games on the money of the cashier', () => {
  const wrong = readdirSync(releases).filter(name => {
    const kit = new URL(name + '/prepare.mjs', releases);
    if (!(Number(/-(\d{8})-/.exec(name)?.[1]) >= 20261228) || PUBLISHED.has(name) || !existsSync(kit)) return false;
    const source = readFileSync(kit, 'utf8');
    return source.includes('quiesce-base.cjs') && !source.includes(GATE);
  });
  assert.deepEqual(wrong, [], `Take ${GATE} as quiesce.cjs in these kits`);
});
