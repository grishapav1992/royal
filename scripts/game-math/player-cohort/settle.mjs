import assert from 'node:assert/strict';
import {startCaramel,moveCaramel} from '../../../server/games/caramelCarnival.ts';
import {startConvoy,moveConvoy} from '../../../server/games/lastConvoy.ts';
import {startNitro,moveNitro} from '../../../server/games/nitroRun.ts';
import {startAfter,moveAfter} from '../../../server/games/afterglow.ts';
import {startLuelonSlotGame,moveLuelonSlotGame} from '../../../server/games/luelonSlots.ts';
import {startDracona,moveDracona} from '../../../server/games/dracona.ts';
import {startNeopolis,moveNeopolis} from '../../../server/games/neopolis.ts';
import {startForestHeart,moveForestHeart} from '../../../server/games/forestHeart.ts';
import {forestHeartBestRotation} from '../../../src/shared/forestHeartMath.ts';
import {startTempleCascade,moveTempleCascade} from '../../../server/games/floodedTempleCascade.ts';
import {startCaribbean,moveCaribbean} from '../../../server/games/caribbeanTreasures.ts';
import {startFlagBattle} from '../../../server/games/flagBattle.ts';
import {flagPayout,flagViewMode} from '../../../src/shared/flagBattle.ts';
import {prepareGame} from '../../../server/games/core.ts';
import {startStarSpin,moveStarSpin} from '../../../src/shared/wildNudgeStakes.ts';
import {expansionExactAward,coreExactAward,makeRoundPrecision,validRoundPrecision} from '../../../src/shared/roundPrecision.ts';
import { startDragonPath, moveDragonPath } from '../../../server/games/dragonPath.ts';
import { DRAGON_PATH_CHOOSE_REWARD, DRAGON_PATH_FREE_SPIN, DRAGON_PATH_GAME } from '../../../src/shared/dragonPathProtocol.ts';
import { startHeatwave, moveHeatwave } from '../../../server/games/heatwave.ts';
import { HEATWAVE_GAME, HW_MOVE_CONTINUE, HW_MOVE_CREW, HW_MOVE_LEAVE } from '../../../src/shared/heatwaveRound.ts';
import { startMiraBar } from '../../../server/games/miraBar.ts';
import { MIRA_BAR_GAME } from '../../../src/shared/miraBarRound.ts';
import { startThunder } from '../../../server/games/thunderHall.ts';
import { THUNDER_GAME } from '../../../src/shared/thunderHallRound.ts';
import { createHash } from 'node:crypto';
import { CRASH_TICKETS, crashPointFromTicket, multiplierAtElapsed, secondsToReachMultiplier } from '../../../server/games/rush/crash.ts';
import { heatwaveChoice, settingsFor } from '../stake-runtime.mjs';
import { crash, flags, fullCost, plinko, roulette } from './catalogue.mjs';

// A deterministic stream per player, paid round and purpose. The policy never sees it.
// Each block supplies five independent 48-bit draws. Reject incomplete buckets.
export function entropy(seed, id, index, purpose) {
  const key = JSON.stringify([seed, id, index, purpose]);
  let block, offset = 30, counter = 0;
  return maximum => {
    assert(Number.isSafeInteger(maximum) && maximum >= 1 && maximum <= 2 ** 48);
    const bound = 2 ** 48 - (2 ** 48 % maximum);
    for (;;) {
      if (offset >= 30) {
        block = createHash('sha256').update(key).update(String(counter++)).digest();
        offset = 0;
      }
      const n = block.readUIntBE(offset, 6);
      offset += 6;
      if (n < bound) return n % maximum;
    }
  };
}

// Match demoExpansion's deadline, 100x automatic payout and floored hundredths.
// A bot requests exit in the first eligible millisecond, with no network lag.
export function exitMultiplier(exitX100, ticket) {
  assert(Number.isInteger(exitX100) && exitX100 > 100 && exitX100 <= 10000);
  const point = Math.min(100, crashPointFromTicket(ticket));
  const deadline = secondsToReachMultiplier(point) * 1000;
  let ms = Math.ceil(secondsToReachMultiplier(exitX100 / 100) * 1000);
  const hundredths = () => Math.floor(Math.min(100, multiplierAtElapsed(ms / 1000)) * 100);
  if (hundredths() < exitX100) ms++;
  if (ms >= deadline) return point === 100 ? 100 : 0;
  return hundredths() / 100;
}

function finish(result, advance) {
  let moves = 0;
  while (!result.ended) {
    assert(++moves <= 10000 && advance, 'Incomplete round');
    assert((result.actions ?? []).every(a => a.cost === 0), 'Unexpected additional debit');
    result = advance(result);
  }
  return result;
}

function forestMove(v, choice) {
  if (v.stage !== 'choice') return 'forest-spin';
  const rotation = choice === 'optimal' ? forestHeartBestRotation(v.base.bits).rotation
    : choice.startsWith('rotate-') ? Number(choice.slice(7)) : null;
  return rotation === null ? 'forest-pass' : 'forest-turn-' + rotation;
}

// Mirrors server/demoExpansion.ts. Games with multi-round progress keep a separate
// state for each bot, even when the bot visits other games in between.
function expansion(plan, progress, draw) {
  const { game, choice } = plan;
  const stake = String(plan.stakeCents);
  function award(view, base, multiplier) {
    const returnedUnits = String(base);
    const exact = expansionExactAward({ gameId: game, stakeUnits: stake, returnedUnits, view, multiplier });
    return { exact, base: returnedUnits };
  }
  if (game === crash) {
    const multiplier = exitMultiplier(plan.exitX100, draw(CRASH_TICKETS));
    return award({}, BigInt(stake) * BigInt(Math.round(multiplier * 100)) / 100n, multiplier);
  }
  if (game === flags) {
    const f = startFlagBattle(plan.settings, stake, draw);
    assert.equal(f.mode, choice);
    return award({ flags: f }, f.order.at(-1) === f.country ? flagPayout(stake, flagViewMode(f)) : '0');
  }
  const settings = settingsFor(game, choice);
  function transcript(key, result) {
    assert(result.ended);
    assert.equal(result.round.priceUnits ?? stake, String(plan.costCents));
    return award({ [key]: { round: result.round } }, result.baseCreditUnits);
  }
  if (game === THUNDER_GAME) return transcript('thunderHall', startThunder(settings, stake, draw));
  if (game === MIRA_BAR_GAME) return transcript('miraBar', startMiraBar(settings, stake, draw));
  if (game === HEATWAVE_GAME) {
    const { crew, strategy } = heatwaveChoice(choice);
    const r = finish(startHeatwave(settings, stake, draw), v => v.phase === 'crew'
      ? moveHeatwave(v.round, v.revision, HW_MOVE_CREW, [crew], draw)
      : moveHeatwave(v.round, v.revision, strategy === 'leave' ? HW_MOVE_LEAVE : HW_MOVE_CONTINUE, undefined, draw));
    return transcript('heatwave', r);
  }
  if (game === DRAGON_PATH_GAME) {
    const r = finish(startDragonPath(stake, draw), v => v.round.phase === 'free-spin'
      ? moveDragonPath(v.round, v.round.revision, DRAGON_PATH_FREE_SPIN, undefined, draw)
      : moveDragonPath(v.round, v.round.revision, DRAGON_PATH_CHOOSE_REWARD, [Number(choice)], draw));
    return transcript('dragonPath', r);
  }
  function slot(key, start, move) {
    const r = finish(start, item => {
      const v = item.luelon ?? item.view;
      return move(v, stake, v.revision, draw);
    });
    const v = r.luelon ?? r.view;
    if (key === 'neopolis') progress.team = { stakeUnits: stake, view: v };
    if (key === 'afterglow') progress.album = v.albumTotal;
    if (key === 'caribbean') assert.equal(v.costUnits, String(plan.costCents));
    return award({ [key]: v }, r.creditUnits ?? r.credit ?? v.totalPayoutUnits);
  }
  switch (game) {
    case 'studio-caramel-carnival': return slot('caramel', startCaramel(settings, stake, draw), moveCaramel);
    case 'studio-last-convoy': return slot('convoy', startConvoy(settings, stake, draw), moveConvoy);
    case 'studio-meme-overload':
    case 'studio-nitro-run': return slot('nitro', startNitro(settings, stake, draw), moveNitro);
    case 'studio-afterglow': return slot('afterglow', startAfter(settings, stake, progress.album ?? 0, draw), moveAfter);
    case 'studio-dracona': return slot('dracona', startDracona(settings, stake, draw), moveDracona);
    case 'studio-neopolis':
      if (progress.team && !progress.team.view.team.complete)
        settings.neopolis.hero = progress.team.view.team.starter;
      return slot('neopolis', startNeopolis(settings, stake, progress.team, draw), moveNeopolis);
    case 'studio-cosmic-escape':
    case 'studio-velvet-reign':
      return slot('luelon', startLuelonSlotGame(game, settings, stake, draw),
        v => moveLuelonSlotGame(v, stake, v.revision, 'luelon-spin', undefined, draw));
    case 'studio-wild-nudge':
      return slot('wildNudge', startStarSpin(settings, stake, draw),
        v => moveStarSpin(v, stake, v.revision, 'wild-nudge-spin', draw));
    case 'studio-forest-heart':
      return slot('forestHeart', startForestHeart(settings, stake, draw),
        v => moveForestHeart(v, stake, v.revision, forestMove(v, choice), draw));
    case 'studio-flooded-temple':
      return slot('templeCascade', startTempleCascade(settings, stake, draw),
        v => moveTempleCascade(v, stake, v.revision, 'temple-cascade', draw));
    case 'studio-caribbean-treasures':
      return slot('caribbean', startCaribbean(settings.caribbean, stake, draw),
        v => moveCaribbean(v, v.revision, v.phase === 'choice'
          ? (choice.endsWith('-raid') ? 'choose-raid' : 'choose-flagship') : 'spin', draw));
    default: throw Error('Unsupported game ' + game);
  }
}

export function settle(plan, progress, draw, rounding) {
  assert.equal(plan.costCents, fullCost(plan.game, plan.choice, plan.stakeCents));
  let exact, base;
  if (plan.game === roulette || plan.game === plinko) {
    const input = plan.game === roulette ? plan.input : { rows: plan.rows, risk: plan.risk };
    const round = prepareGame(plan.game, 1, input).play(BigInt(plan.stakeCents), draw);
    exact = coreExactAward(round);
    base = round.payoutUnits;
  } else {
    ({ exact, base } = expansion(plan, progress, draw));
  }
  const receipt = makeRoundPrecision(exact, base, rounding);
  assert(validRoundPrecision(receipt, exact, receipt.creditedUnits));
  const payout = Number(receipt.creditedUnits);
  assert(Number.isSafeInteger(payout) && payout >= 0);
  return payout;
}
