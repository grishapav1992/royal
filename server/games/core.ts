import {precisionBaseRound} from '../../src/shared/roundPrecision';
import { randomInt as cryptoRandomInt } from 'node:crypto';
import {
  COINS_MAX_MULTIPLIER, FRUITS_MAX_MULTIPLIER, isValidCoinsOutcome, isValidFruitsOutcome,
  type GameId, type GameInput, type GameRound,
} from '../../src/shared/gameCore';
import { WHEEL_MULTIPLIER_CENTS, WHEEL_RISKS, wheelMultiplier, type WheelRisk } from '../../src/shared/themedGames';
import { rouletteEngine } from './roulette';
import { diceReceipt, plinkoEngine, limboReceipt, kenoReceipt } from './originals';
import { exactPayoutUnits } from '../../src/shared/originalGames';
import { inputRecord, type GameEngine, type PreparedEngine, type RandomInt } from './types';

export type PreparedGame = {
  readonly gameId: GameId;
  readonly rulesVersion: 1;
  readonly input: GameInput;
  readonly maxMultiplier: number;
  play(stakeUnits: bigint, randomInt?: RandomInt): GameRound;
};

const GAME_REGISTRY = new Map<string, GameEngine>([
  ['royal-roulette', rouletteEngine],
  ['royal-plinko', plinkoEngine],
]);

// A retry needs the same request key as the original operation. Only the two
// live engines above may supply a draw. Historical rules have no RNG input.
type Receipt = Omit<PreparedEngine, 'draw'>;
function historicalReceipt(gameId: string, value: unknown): Receipt {
  switch (gameId) {
    case 'royal-dice': return diceReceipt.prepare(value);
    case 'royal-limbo': return limboReceipt.prepare(value);
    case 'royal-keno': return kenoReceipt.prepare(value);
    case 'royal-coins':
    case 'royal-fruits': {
      if (Reflect.ownKeys(inputRecord(value)).length) throw new Error('Invalid slot input.');
      const coins = gameId === 'royal-coins';
      const valid = coins ? isValidCoinsOutcome : isValidFruitsOutcome;
      return {
        input: Object.freeze({}),
        maxMultiplier: coins ? COINS_MAX_MULTIPLIER : FRUITS_MAX_MULTIPLIER,
        verifyOutcome(value, multiplier) {
          const outcome = inputRecord(value);
          return Reflect.ownKeys(outcome).length === 1 && Object.hasOwn(outcome, 'symbols')
            && valid(outcome.symbols, multiplier);
        },
      };
    }
    case 'royal-wheel': {
      const row = inputRecord(value);
      if (Object.keys(row).join(',') !== 'risk' || Reflect.ownKeys(row).length !== 1
        || !(WHEEL_RISKS as readonly unknown[]).includes(row.risk)) throw new Error('Invalid wheel risk.');
      const risk = row.risk as WheelRisk;
      return {
        input: Object.freeze({risk}),
        maxMultiplier: Math.ceil(Math.max(...WHEEL_MULTIPLIER_CENTS[risk]) / 100),
        verifyOutcome(value, multiplier) {
          const outcome = inputRecord(value);
          return Object.keys(outcome).join(',') === 'segment' && Reflect.ownKeys(outcome).length === 1
            && typeof outcome.segment === 'number' && multiplier === wheelMultiplier(risk, outcome.segment);
        },
      };
    }
    default: throw new Error('Unknown game.');
  }
}

function rules(gameId: unknown, rulesVersion: unknown, input: unknown) {
  if (typeof gameId !== 'string' || rulesVersion !== 1) throw new Error('Unknown game or rules version.');
  const engine = GAME_REGISTRY.get(gameId);
  if (!engine) return { gameId: gameId as GameId, receipt: historicalReceipt(gameId, input) };
  const prepared = engine.prepare(input);
  if (!Number.isSafeInteger(prepared.maxMultiplier) || prepared.maxMultiplier < 0
    || prepared.maxMultiplier > engine.maxMultiplier) throw new Error('Invalid prepared game payout limit.');
  return {gameId: engine.gameId, engine, prepared};
}

export function prepareGame(gameId: unknown, rulesVersion: unknown, input: unknown): PreparedGame {
  const resolved = rules(gameId, rulesVersion, input);
  if (resolved.receipt) {
    return Object.freeze({
      gameId: resolved.gameId, rulesVersion: 1 as const,
      input: resolved.receipt.input, maxMultiplier: resolved.receipt.maxMultiplier,
      play(): never { throw new Error('Retired game. Only saved results can be verified.'); },
    });
  }
  const {engine, prepared} = resolved;
  return Object.freeze({
    gameId: engine.gameId,
    rulesVersion: engine.rulesVersion,
    input: prepared.input,
    maxMultiplier: prepared.maxMultiplier,
    play(stakeUnits: bigint, randomInt: RandomInt = cryptoRandomInt): GameRound {
      if (typeof stakeUnits !== 'bigint' || stakeUnits <= 0n) throw new RangeError('The stake must be positive integer units.');
      const checkedRandomInt: RandomInt = max => {
        const value = randomInt(max);
        if (!Number.isSafeInteger(value) || value < 0 || value >= max) throw new RangeError('Invalid random game outcome.');
        return value;
      };
      const result = prepared.draw(checkedRandomInt);
      if (result.gameId !== engine.gameId || !Number.isFinite(result.multiplier)
        || result.multiplier < 0 || result.multiplier > prepared.maxMultiplier) throw new Error('Invalid game engine result.');
      return {
        ...result,
        rulesVersion: engine.rulesVersion,
        stakeUnits: stakeUnits.toString(),
        payoutUnits: exactPayoutUnits(stakeUnits, result.multiplier).toString(),
      };
    },
  });
}

/** Checks fixed rules and exact accounting. This does not prove a draw was random. */
export function verifyGameRound(value: unknown): value is GameRound {
  try {
    const normalized=precisionBaseRound(value);if(!normalized)return false;
    const round = inputRecord(normalized);
    if (Object.keys(round).sort().join(',') !== 'gameId,input,multiplier,outcome,payoutUnits,rulesVersion,stakeUnits'
      || Reflect.ownKeys(round).length !== 7
      || typeof round.stakeUnits !== 'string' || !/^[1-9][0-9]*$/.test(round.stakeUnits)
      || typeof round.payoutUnits !== 'string' || !/^(0|[1-9][0-9]*)$/.test(round.payoutUnits)
      || typeof round.multiplier !== 'number' || !Number.isFinite(round.multiplier) || round.multiplier < 0) return false;
    const resolved = rules(round.gameId, round.rulesVersion, round.input);
    const prepared = resolved.receipt ?? resolved.prepared;
    if (!prepared.verifyOutcome(round.outcome, round.multiplier)) return false;
    return BigInt(round.payoutUnits) === exactPayoutUnits(BigInt(round.stakeUnits), round.multiplier);
  } catch {
    return false;
  }
}
