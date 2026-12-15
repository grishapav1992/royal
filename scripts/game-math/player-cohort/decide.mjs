import assert from 'node:assert/strict';
import { GAME_STAKE_CENTS, gameStakeMaximum } from '../../../src/shared/gameStakes.ts';
import { flagCountries, validFlagSettings } from '../../../src/shared/flagBattle.ts';
import { crash, flagModes, flags, fullCost, games, genre, minimum, modes, plinko, risks, roulette, rouletteBets } from './catalogue.mjs';
import { stream } from './players.mjs';

// The runner supplies only public observations, after the entire paid round settles.
// No game RNG, wallet, deposits, rewards or accounting here.
export function initialState(player) {
  return { balanceCents: player.depositCents, paidRounds: 0, lastGame: null, visitLength: 0, streaks: {} };
}

export function nextStreak(previous, fullCostCents, totalReturnCents) {
  assert(Number.isSafeInteger(previous) && Number.isSafeInteger(fullCostCents) && fullCostCents >= minimum);
  assert(Number.isSafeInteger(totalReturnCents) && totalReturnCents >= 0);
  const sign = Math.sign(totalReturnCents - fullCostCents);
  return sign && Math.sign(previous) === sign ? previous + sign : sign;
}

// Count only completed paid rounds. Settlement and per-game streaks belong to the caller.
export function nextVisit(state, game) {
  assert(Object.hasOwn(games, game));
  return { paidRounds: state.paidRounds + 1, lastGame: game,
    visitLength: state.lastGame === game ? state.visitLength + 1 : 1 };
}

function chooseGame(player, state) {
  const { favorite, pool, minStay, maxStay, switchPct } = player.rotation;
  const { paidRounds, lastGame, visitLength } = state;
  if (!paidRounds) return favorite;
  assert(pool.includes(lastGame) && Number.isSafeInteger(visitLength) && visitLength > 0 && visitLength <= paidRounds);
  if (visitLength < minStay) return lastGame;
  const random = stream([player.key, 'rotation', paidRounds]);
  const streak = state.streaks[lastGame] ?? 0;
  // A losing run prompts most players to move, while a recovery player tends to stay.
  const reaction = streak <= -2 ? (player.style === 'recovery' ? -8 : 18) : streak >= 2 ? -6 : 0;
  const leave = Math.max(2, switchPct + (lastGame === favorite ? 0 : 14) + reaction);
  if (visitLength < maxStay && !random.chance(leave)) return lastGame;
  if (lastGame !== favorite && random.chance(55)) return favorite;
  return random.pick(pool.filter(id => id !== lastGame));
}

function tableChoice(player, game, stakeCents, random) {
  if (game === flags) {
    const { mode, country, explorePct } = player.flags;
    const selected = random.chance(explorePct) ? random.pick(flagModes) : mode;
    const countries = flagCountries(selected);
    const pick = selected === mode && !random.chance(explorePct) ? country : random.pick(countries).id;
    const settings = { flags: { mode: selected, country: pick } };
    assert(validFlagSettings(settings));
    return { kind: 'flags', choice: selected, stakeCents, settings };
  }
  const { bet, number, explorePct } = player.roulette;
  const selected = random.chance(explorePct) ? random.pick(rouletteBets) : bet;
  const input = selected === 'number'
    ? { bet: selected, number: random.chance(explorePct) ? random.int(0, 36) : number }
    : { bet: selected };
  return { kind: 'roulette', choice: selected, stakeCents, input };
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

function planSlot(player, game, stake, budget, balance, random) {
  const roll = random.int(1, 100);
  const { buyPct, boostPct, maxExtraCostPct } = player.slots;
  const buy = modes[game].buy.length ? buyPct : 0;
  const kind = roll <= buy ? 'buy' : roll <= buy + boostPct ? 'boost' : 'ordinary';
  if (kind !== 'ordinary' && modes[game][kind].length) {
    const choice = slotChoice(player, game, kind, random);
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
  return { kind: 'ordinary', choice: slotChoice(player, game, 'ordinary', random), stakeCents: stake };
}

export function decide(player, state = initialState(player)) {
  const { balanceCents, paidRounds, lastGame, streaks } = state;
  assert(Number.isSafeInteger(balanceCents) && balanceCents >= 0);
  assert(Number.isSafeInteger(paidRounds) && paidRounds >= 0);
  assert(paidRounds === 0 || Object.hasOwn(games, lastGame));
  if (state.pendingRound) return { action: 'finish-round', additionalCostCents: 0 };
  if (paidRounds >= player.roundLimit) return { action: 'stop', reason: 'round-limit' };
  if (balanceCents - player.depositCents >= player.targetProfitCents)
    return { action: 'stop', reason: 'profit-target' };
  const budget = balanceCents - (player.depositCents - player.maxLossCents);
  if (budget < minimum) return { action: 'stop', reason: balanceCents < minimum ? 'balance' : 'loss-limit' };

  const random = stream([player.key, 'plan', paidRounds]);
  const game = chooseGame(player, state);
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
  } else if (game === roulette || game === flags) {
    intent = tableChoice(player, game, stake, random);
  } else {
    intent = planSlot(player, game, stake, budget, balanceCents, random);
  }
  const costCents = fullCost(game, intent.choice, intent.stakeCents);
  assert(Number.isSafeInteger(costCents) && costCents >= minimum && costCents <= budget);
  return { action: 'plan', game, ...intent, costCents };
}

// A preview advances visit counters only. No outcomes, game draws or balance changes.
export const previewSteps = 60;
export function preview(player) {
  let state = initialState(player);
  return Array.from({ length: previewSteps }, () => {
    const plan = decide(player, state);
    assert.equal(plan.action, 'plan');
    state = { ...state, ...nextVisit(state, plan.game) };
    return plan;
  });
}
