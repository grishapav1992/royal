// «Чертог грома» qualification sampling for the shared stake policy (kind "thunder-hall").
// The full round has no closed form (tumbles refill the field), so the RTP is a
// statistical estimate: two independent streams per choice with the policy seeds,
// sequential looks of 1 000 000 and 25 000 000 paid rounds per stream with the
// two-look z of the other sampled slots. Each sample is one complete paid round with
// every tumble, free spin, retrigger and the cap, through the same pure rules the
// server replays. Its normalized reward is totalMilli / costMilli: the server pays
// price × totalMilli / costMilli cents, proportional to the charged price.
// The streams are written into the proof and bound to the hashes of these sources.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {cascadeRandom} from './rtp-temple-cascade-model.mjs';
import {TH_MODES, thPlayRound} from '../../src/shared/thunderHallMath.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const THUNDER_SAMPLE_SOURCES = ['src/shared/thunderHallMath.ts', 'scripts/game-math/thunder-hall-qualify.mjs', 'scripts/game-math/rtp-temple-cascade-model.mjs'];
const textHash = file => createHash('sha256').update(readFileSync(resolve(root, file)).toString('utf8').replace(/\r\n/g, '\n')).digest('hex');
export const thunderSourceHashes = () => Object.fromEntries(THUNDER_SAMPLE_SOURCES.map(file => [file, textHash(file)]));

export function thunderSampleRound(choice, random) {
  const round = thPlayRound(choice, random);
  return {reward: round.totalMilli / TH_MODES[choice].costMilli, round};
}

export function thunderStream(choice, seed, rounds) {
  const random = cascadeRandom(seed), start = Date.now();
  let reward = 0, squared = 0, freeSpins = 0, bonuses = 0, capped = 0;
  for (let i = 0; i < rounds; i++) {
    const {reward: x, round} = thunderSampleRound(choice, random);
    reward += x; squared += x * x;
    if (round.bonus) { bonuses++; freeSpins += round.bonus.played; }
    if (round.capped) capped++;
  }
  return {game: 'studio-thunder-hall', choice, seed, paidRounds: rounds, reward, rewardSquared: squared, freeSpins, bonuses, capped, durationMs: Date.now() - start};
}

// Workers answer only jobs tagged with this script: another qualification module may import it.
if (!isMainThread && workerData?.script === 'thunder-hall-qualify') {
  const {choice, seed, rounds} = workerData;
  parentPort.postMessage({...thunderStream(choice, seed, rounds), sourceHashes: thunderSourceHashes()});
}

function stream(job) {
  return new Promise((accept, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), {workerData: {...job, script: 'thunder-hall-qualify'}});
    worker.once('message', accept); worker.once('error', reject);
  });
}

/** Samples every choice look by look until the budget passes; returns the records for the proof. */
export async function sampleThunderPolicy(policy, statistics, progress = () => {}) {
  assert.equal(policy.kind, 'thunder-hall');
  const records = [];
  await Promise.all(policy.choices.map(async choice => {
    let record;
    for (let look = 0; look < policy.qualificationLooks.length; look++) {
      const streams = await Promise.all(policy.seeds.map(seed => stream({choice, seed, rounds: policy.qualificationLooks[look]})));
      const stats = statistics(streams, policy.confidenceZ);
      const passed = Math.abs(stats.rtp - policy.target) <= policy.tolerance && stats.halfWidth <= policy.maxHalfWidth95 && stats.interval95[1] <= policy.maxUpper95;
      record = {game: 'studio-thunder-hall', choice, look: look + 1, streams, statistics: stats, passed};
      progress({game: 'studio-thunder-hall', choice, look: look + 1, passed, ...stats});
      if (passed) break;
    }
    assert(record.passed, 'Qualification budget failed: studio-thunder-hall:' + choice);
    records.push(record);
  }));
  return policy.choices.map(choice => records.find(r => r.choice === choice));
}

/** Gate check of one recorded choice: seeds, looks, fresh source hashes, recomputed statistics, budget. */
export function checkThunderSample(policy, record, choice, statistics) {
  assert(record, 'Missing Thunder Hall sample: ' + choice);
  assert.equal(record.game, 'studio-thunder-hall'); assert.equal(record.choice, choice); assert([1, 2].includes(record.look));
  assert.equal(policy.confidenceZ, 2.241402727604947); assert.deepEqual(policy.qualificationLooks, [1000000, 25000000]);
  assert.deepEqual(record.streams.map(s => s.seed), policy.seeds); assert.equal(record.streams.length, 2);
  const hashes = thunderSourceHashes();
  for (const s of record.streams) {
    assert.equal(s.game, 'studio-thunder-hall'); assert.equal(s.choice, choice); assert.equal(s.paidRounds, policy.qualificationLooks[record.look - 1]);
    assert.deepEqual(s.sourceHashes, hashes, 'Sampled Thunder Hall source changed');
  }
  const stats = statistics(record.streams, policy.confidenceZ); assert.deepEqual(record.statistics, stats);
  assert(stats.paidRounds >= policy.minPaidRounds && stats.halfWidth > 0 && stats.halfWidth <= policy.maxHalfWidth95);
  assert(Math.abs(stats.rtp - policy.target) <= policy.tolerance && stats.interval95[1] <= policy.maxUpper95, 'Complete-round RTP budget failed: ' + choice);
  assert.equal(record.passed, true);
  return stats;
}

/** The sampler must reproduce the real server round: same draws, same normalized reward. */
export function thunderSamplerServerChecks(policy, runtimeRound) {
  let checks = 0;
  for (const choice of policy.choices) for (let i = 0; i < 128; i++) {
    const seed = (5912731 + i * 7919) >>> 0, sample = thunderSampleRound(choice, cascadeRandom(seed)), runtime = runtimeRound('studio-thunder-hall', choice, '100', seed);
    assert.equal(runtime.tape.length, runtime.view.round.draws.length);
    assert.equal(Number(runtime.exact.numerator) / Number(runtime.exact.denominator) / Number(runtime.view.priceUnits), sample.reward, 'Sampler must reproduce the real complete server round');
    assert.equal(runtime.spins, sample.round.spins.length);
    checks++;
  }
  return checks;
}
