// Exact model for rules v1. No PRNG, sampling or calls to the game evaluator.
import assert from 'node:assert/strict';
import {
  DG_MATCH_RADICES, DG_MATCH_TICKETS, DG_MATCH_WEIGHTS, DG_SAFE_WEIGHTS,
  DG_LOOT, DG_RARE, DG_BUY_COST, DG_SHOTS, DG_MAX_WIN,
} from '../../src/shared/deadOrGoldMath.ts';

const gcd = (a, b) => b === 0n ? a : gcd(b, a % b);
const sum = list => list.reduce((a, b) => a + b, 0);
function ratio(n, d) {
  const g = gcd(n, d);
  return { exact: String(n / g) + '/' + String(d / g), value: Number(n) / Number(d) };
}

// Count each ordered sample of 8 distinct positions. Pad short histories with
// all unused suffixes, so stopping at shot 6 or 7 doesn't lower their mass.
const paths = 12 * 11 * 10 * 9 * 8 * 7 * 6 * 5;
function vaultDistribution(special) {
  const values = [1, 2, 3, 5, 10, 15, special, 'double', 'cartridge'];
  const copies = [1, 1, 1, 1, 1, 1, 1, 3, 2];
  const hist = new Map();
  function visit(depth, shots, bank, weight) {
    if (!shots) {
      for (let j = depth; j < 8; j++) weight *= 12 - j;
      hist.set(bank, (hist.get(bank) ?? 0) + weight);
      return;
    }
    for (let j = 0; j < values.length; j++) {
      if (!copies[j]) continue;
      const prize = values[j], n = copies[j]--;
      if (prize === 'cartridge') visit(depth + 1, shots, bank + 2, weight * n);
      else visit(depth + 1, shots - 1, prize === 'double' ? 2 * bank : bank + prize, weight * n);
      copies[j]++;
    }
  }
  visit(0, DG_SHOTS, 1, 1);
  assert.equal(sum([...hist.values()]), paths);
  return hist;
}

function vaultModel() {
  const hist = new Map(), conditional = [];
  let total = 0n, sumPaid = 0n, capped = 0n, above = 0n, even = 0n, maxBelow = 0;
  for (const [special, weight] of DG_RARE) {
    let payoutSum = 0n;
    for (const [bank, count] of vaultDistribution(special)) {
      const paid = Math.min(bank, DG_MAX_WIN), mass = BigInt(count) * BigInt(weight);
      hist.set(paid, (hist.get(paid) ?? 0n) + mass);
      payoutSum += BigInt(paid) * BigInt(count);
      if (paid === DG_MAX_WIN) capped += mass;
      else maxBelow = Math.max(maxBelow, paid);
      if (paid > DG_BUY_COST) above += mass;
      if (paid === DG_BUY_COST) even += mass;
      total += mass;
    }
    conditional.push({ special, payoutSum: String(payoutSum) });
    sumPaid += payoutSum * BigInt(weight);
  }
  assert.equal(total, BigInt(paths) * 106821000n);
  let cumulative = 0n;
  const keys = [...hist.keys()].sort((a, b) => a - b);
  const median = keys.find(v => (cumulative += hist.get(v)) * 2n >= total);
  return { total, sumPaid, capped, maxBelow, summary: {
    paths, conditional, mean: ratio(sumPaid, total), min: keys[0], median, maxBelow,
    profit: ratio(above, total), breakEven: ratio(even, total), cap: ratio(capped, total),
  } };
}

const subsets = Array.from({ length: 16 }, (_, bits) =>
  [0, 1, 2, 3].filter(i => bits & (1 << i)));
const choose = k => subsets.filter(rows => rows.length === k);

// Condition on at least one match. Each matched set and safe set of a
// given size has equal weight by symmetry. 12 is divisible by C(4,k).
function galleryModel() {
  assert.equal(sum(DG_SAFE_WEIGHTS), 1000);
  assert.equal(sum(DG_MATCH_WEIGHTS), 100);
  assert.equal(sum(DG_LOOT.map(x => x[2])), 100);
  const loot = BigInt(sum(DG_LOOT.map(([, value, w]) => value * w)));
  let base = 0n, triggeredBase = 0n;
  for (const [group, matches] of [1, 2, 4].entries()) {
    const sets = choose(matches);
    for (const direct of sets) {
      for (const dynamite of subsets) {
        const mass = DG_MATCH_WEIGHTS[group] * (12 / sets.length) * 9 ** (4 - dynamite.length);
        const reached = [0, 1, 2, 3].filter(i => direct.includes(i) ||
          direct.some(j => Math.abs(i - j) === 1 && dynamite.includes(j)));
        for (const [count, safeWeight] of DG_SAFE_WEIGHTS.entries()) {
          const positions = choose(count);
          for (const safes of positions) {
            let weightedSlots = 0;
            for (const row of reached) {
              const free = 4 - Number(dynamite.includes(row)) - Number(safes.includes(row));
              // Seven unboosted outcomes and one doubled outcome with a bullet.
              weightedSlots += 7 * free + 2 * (free - 1);
            }
            const value = BigInt(mass * safeWeight * (12 / positions.length) * weightedSlots);
            base += value;
            if (count === 3) triggeredBase += value;
          }
        }
      }
    }
  }
  const space = DG_MATCH_RADICES.reduce((p, x) => p * BigInt(x), 1n);
  const tickets = BigInt(DG_MATCH_TICKETS);
  // 1000 in the last factor converts weighted loot in tenths into stakes.
  const denominator = space * (100n * 12n) * 10000n * (1000n * 12n) * 8n * 1000n;
  return { base: base * loot * tickets, triggered: triggeredBase * loot * tickets, denominator, space, tickets };
}

export function exactModel() {
  const v = vaultModel(), g = galleryModel();
  const maxGallery = 4 * 3 * 2 * Math.max(...DG_LOOT.map(x => x[1])) / 10;
  // Either the vault reaches the cap on its own or no gallery can bring
  // the round to the cap. A capped vault displaces the entire gallery.
  assert.ok(v.maxBelow + maxGallery < DG_MAX_WIN);
  const gallery = g.base * v.total - g.triggered * v.capped;
  const denominator = g.denominator * v.total;
  const trigger = BigInt(DG_SAFE_WEIGHTS[3]);
  return {
    bonus: v.summary, buyRtp: ratio(v.sumPaid, v.total * BigInt(DG_BUY_COST)),
    normal: {
      maxGallery, match: ratio(g.tickets, g.space),
      hit: ratio(g.tickets * 1000n + (g.space - g.tickets) * trigger, g.space * 1000n),
      trigger: ratio(trigger, 1000n), cap: ratio(trigger * v.capped, 1000n * v.total),
      rawGallery: ratio(g.base, g.denominator),
      overlap: ratio(g.triggered * v.capped, denominator),
      gallery: ratio(gallery, denominator), bonus: ratio(trigger * v.sumPaid, 1000n * v.total),
      rtp: ratio(gallery * 1000n + g.denominator * trigger * v.sumPaid, denominator * 1000n),
    },
  };
}

if (import.meta.main) console.log(JSON.stringify(exactModel(), null, 2));
