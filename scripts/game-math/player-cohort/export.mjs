import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createCohort } from './players.mjs';
import { crash, plinko } from './catalogue.mjs';
import { decide, desiredStake, initialState } from './decide.mjs';

const directory = resolve(process.argv[2] ?? 'artifacts');
const cohort = createCohort();
const json = JSON.stringify(cohort) + '\n';
const digest = createHash('sha256').update(json).digest('hex');
const preview = cohort.players.map(p => {
  const stakes = ['studio-mira-bar', crash, plinko].map(game => [0, 3, -3].map(n => desiredStake(p, game, n)));
  const visits = p.route.map((game, i) => {
    const plan = decide(p, { ...initialState(p), paidRounds: i, lastGame: p.route[i - 1] ?? null });
    const choice = game === crash ? (plan.exitX100 / 100).toFixed(2) + '×' : plan.choice;
    return [game, choice, plan.costCents];
  });
  return { id: p.id, style: p.style, start: p.depositCents, loss: p.maxLossCents, goal: p.targetProfitCents,
    rounds: p.roundLimit, buy: p.slots.buyPct, boost: p.slots.boostPct, favorite: p.slots.favorite,
    exit: p.crash.targetX100, risk: p.plinko.risk, visits, stakes };
});
const data = { styles: cohort.styles, games: cohort.games, players: preview };
const template = readFileSync(new URL('roster.html', import.meta.url), 'utf8');
const html = template.replace('/*DATA*/', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
mkdirSync(directory, { recursive: true });
writeFileSync(resolve(directory, 'royal-players-v1.json'), json);
writeFileSync(resolve(directory, 'royal-players-v1.html'), html);
console.log({ directory, players: cohort.players.length, sha256: digest });
