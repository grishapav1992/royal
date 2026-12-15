import assert from 'node:assert/strict';
import { GAME_STAKE_CENTS, gameStakeMaximum } from '../../../src/shared/gameStakes.ts';
import { crash, fullCost, games, genre, minimum, modes, plinko, risks, slots } from './catalogue.mjs';
import { stream } from './players.mjs';

// The runner supplies only public observations, after the entire paid round settles.
// No game RNG, wallet, deposits, rewards or accounting here.
export function initialState(player) {
  return { balanceCents: player.depositCents, paidRounds: 0, lastGame: null, streaks: {} };
}

export function nextStreak(previous, fullCostCents, totalReturnCents) {
  assert(Number.isSafeInteger(previous) && Number.isSafeInteger(fullCostCents) && fullCostCents >= minimum);
  assert(Number.isSafeInteger(totalReturnCents) && totalReturnCents >= 0);
  const sign = Math.sign(totalReturnCents - fullCostCents);
  return sign && Math.sign(previous) === sign ? previous + sign : sign;
}

function chooseGame(player, state, random) {
  if (state.paidRounds < player.route.length) return player.route[state.paidRounds];
  if (!random.chance(player.switchPct)) return state.lastGame;
  const { slots: weight, crash: crashWeight, plinko: plinkoWeight } = player.weights;
  const draw = random.int(1, weight + crashWeight + plinkoWeight);
  if (draw > weight) return draw <= weight + crashWeight ? crash : plinko;
  return random.chance(45) ? player.slots.favorite : random.pick(Object.keys(slots));
}

function roundDown(cents, input) {
  if (input === 'manual') return cents;
  return GAME_STAKE_CENTS.findLast(value => value <= cents);
}

// Responses are relative to the original base, capped at three successive results.
// A new game starts with its own stake and has no inherited win/loss streak.
export function desiredStake(player, game, streak) {
  assert(Object.hasOwn(games, game) && Number.isSafeInteger(streak));
  const { baseBps, winPct, lossPct, input } = player.stakes[genre(game)];
  const change = Math.min(3, Math.abs(streak)) * (streak > 0 ? winPct : lossPct);
  const base = Math.max(minimum, Math.round(player.depositCents * baseBps / 10000));
  const cents = Math.min(gameStakeMaximum(game), Math.max(minimum, Math.round(base * (100 + change) / 100)));
  return roundDown(cents, input);
}

function slotChoice(player, game, kind, random) {
  const values = modes[game][kind];
  const favorite = player.slots.preferred[game]?.[kind];
  return favorite && random.chance(70) ? favorite : random.pick(values);
}

function planSlot(player, game, stake, budget, balance, random, testVisit) {
  const roll = random.int(1, 100);
  const { buyPct, boostPct, maxExtraCostPct } = player.slots;
  const buy = modes[game].buy.length ? buyPct : 0;
  const target = testVisit?.game === game ? testVisit.choice : null;
  const kind = target ? Object.keys(modes[game]).find(k => modes[game][k].includes(target))
    : roll <= buy ? 'buy' : roll <= buy + boostPct ? 'boost' : 'ordinary';
  if (kind !== 'ordinary' && modes[game][kind].length) {
    const choice = target ?? slotChoice(player, game, kind, random);
    const cap = Math.min(budget, Math.floor(balance * maxExtraCostPct / 100));
    // Keep the intended mode only if a legal denomination fits its entire price.
    if (fullCost(game, choice, minimum) <= cap) {
      let lo = minimum, hi = stake;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fullCost(game, choice, mid) <= cap) lo = mid;
        else hi = mid - 1;
      }
      return { kind, choice, stakeCents: roundDown(lo, player.stakes.slots.input) };
    }
  }
  return { kind: 'ordinary', choice: kind === 'ordinary' && target ? target : slotChoice(player, game, 'ordinary', random), stakeCents: stake };
}

export function decide(player, state = initialState(player)) {
  const { balanceCents, paidRounds, lastGame, streaks } = state;
  assert(Number.isSafeInteger(balanceCents) && balanceCents >= 0);
  assert(Number.isSafeInteger(paidRounds) && paidRounds >= 0);
  assert(paidRounds === 0 || Object.hasOwn(games, lastGame));
  if (state.pendingRound) return { action: 'finish-round', additionalCostCents: 0 };
  if (paidRounds >= player.roundLimit) return { action: 'stop', reason: 'round-limit' };
  const remaining = player.route.length - paidRounds;
  if (remaining <= 0 && balanceCents - player.depositCents >= player.targetProfitCents)
    return { action: 'stop', reason: 'profit-target' };
  const reserve = Math.max(0, remaining - 1) * minimum;
  const budget = balanceCents - (player.depositCents - player.maxLossCents) - reserve;
  if (budget < minimum) return { action: 'stop', reason: balanceCents < minimum ? 'balance' : 'loss-limit' };

  const random = stream([player.key, 'plan', paidRounds]);
  const game = chooseGame(player, state, random);
  const streak = streaks[game] ?? 0;
  const stake = roundDown(Math.min(budget, desiredStake(player, game, streak)), player.stakes[genre(game)].input);
  let intent;
  if (game === crash) {
    // A personal exit threshold, not a difficulty setting or a guaranteed payout.
    const { targetX100, variationPct } = player.crash;
    const variation = random.int(-variationPct, variationPct);
    const exitX100 = Math.max(101, Math.min(10000, Math.round(targetX100 * (100 + variation) / 100)));
    intent = { kind: 'cashout-target', choice: 'all-server-cashout-times', stakeCents: stake, exitX100 };
  } else if (game === plinko) {
    const { rows, risk, explorePct } = player.plinko;
    const selected = random.chance(explorePct) ? random.pick(risks.filter(r => r !== risk)) : risk;
    intent = { kind: 'drop', choice: rows + ':' + selected, stakeCents: stake, rows, risk: selected };
  } else {
    intent = planSlot(player, game, stake, budget, balanceCents, random, remaining > 0 ? player.slots.testVisit : null);
  }
  const costCents = fullCost(game, intent.choice, intent.stakeCents);
  assert(Number.isSafeInteger(costCents) && costCents >= minimum && costCents <= budget);
  return { action: 'plan', game, ...intent, costCents };
}
