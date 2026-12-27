// Repeatable development cross-check. The evaluator below uses only the
// generated symbols and revealed prizes. Reserve new seeds for qualification.
import { dgStart, dgShoot, dgReturnTenths } from '../../src/shared/deadOrGoldMath.ts';

export const seeds = { normal: 0x4a771eb3, buy: 0xd630b2c7 };

// Mulberry32 for simulation only. Reject the incomplete final interval.
export function sampler(seed) {
  let state = seed >>> 0;
  return maximum => {
    const limit = 2 ** 32 - (2 ** 32 % maximum);
    let value;
    do {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), state | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      value = (t ^ (t >>> 14)) >>> 0;
    } while (value >= limit);
    return value % maximum;
  };
}

const tenths = [0, 0, 0, 0, 1, 3, 4, 20, 5, 0, 0, 0, 2, 10, 1];
function evaluate(grid) {
  const match = row => row[0] === row[5];
  const explodes = row => row && match(row) && row.includes(9);
  let cash = 0, safes = 0;
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i];
    if (row.includes(11)) safes++;
    if (match(row) || explodes(grid[i - 1]) || explodes(grid[i + 1])) {
      let amount = 0;
      for (const id of row) amount += tenths[id];
      cash += row.includes(10) ? amount * 2 : amount;
    }
  }
  return { cash, bonus: safes === 3 };
}

export function simulate(mode, rounds, seed) {
  if (!Number.isSafeInteger(rounds) || rounds < 2) throw Error('Expected at least two rounds');
  const draw = sampler(seed);
  const price = mode === 'normal' ? 10 : 1000;
  let sum = 0, sumSquares = 0, triggers = 0, hits = 0, profit = 0, caps = 0;
  for (let i = 0; i < rounds; i++) {
    const { grid, score, vault } = dgStart(mode, draw);
    const check = grid ? evaluate(grid) : { cash: 0, bonus: true };
    if (check.bonus !== !!vault || check.cash !== (score?.baseTenths ?? 0)) throw Error('Gallery mismatch');
    let state = vault;
    if (vault) {
      triggers++;
      let shots = 6, cash = 1, opened = 0;
      // Vary the physical opening order, including choices based on past prizes.
      for (let j = 0; shots > 0; j++) {
        let index = i % 3 === 0 ? j : i % 3 === 1 ? 11 - j : cash % 12;
        while (opened & (1 << index)) index = (index + 1) % 12;
        opened |= 1 << index;
        const prize = vault.deck[index];
        if (prize === 'cartridge') cash += 2;
        else {
          shots--;
          cash = prize === 'double' ? cash * 2 : cash + prize;
        }
        state = dgShoot(state, index);
        if (state.bank !== cash || state.remaining !== shots || state.opened !== opened) throw Error('Vault mismatch');
      }
      check.cash += cash * 10;
    }
    const paid = dgReturnTenths(score, state);
    if (paid !== Math.min(check.cash, 100000)) throw Error('Round mismatch');
    hits += Number(paid > 0);
    profit += Number(paid > price);
    caps += Number(paid === 100000);
    sum += paid;
    sumSquares += paid * paid;
  }
  const rtp = sum / rounds / price;
  const sd = Math.sqrt((sumSquares - sum * sum / rounds) / (rounds - 1)) / price;
  const half = 1.96 * sd / Math.sqrt(rounds);
  return { mode, rounds, seed: '0x' + seed.toString(16), triggers, hits, profit, caps,
    rtp, standardDeviation: sd, approximate95: [rtp - half, rtp + half] };
}

if (import.meta.main) {
  console.log(JSON.stringify(simulate('normal', 5_000_000, seeds.normal)));
  console.log(JSON.stringify(simulate('buy', 2_000_000, seeds.buy)));
}
