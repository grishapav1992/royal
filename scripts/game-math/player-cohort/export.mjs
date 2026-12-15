import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createCohort } from './players.mjs';
import { crash, flags, genre, plinko, roulette } from './catalogue.mjs';
import { desiredStake, preview, previewSteps } from './decide.mjs';
import { DRAGON_PATH_REWARD_LABELS } from '../../../src/shared/dragonPathProtocol.ts';
import { HW_CREWS } from '../../../src/shared/heatwaveMath.ts';
import { FLAG_COUNTRIES, flagModeInfo } from '../../../src/shared/flagBattle.ts';

const directory = resolve(process.argv[2] ?? 'artifacts');
const cohort = createCohort();
const json = JSON.stringify(cohort) + '\n';
const digest = createHash('sha256').update(json).digest('hex');
const gameIds = Object.keys(cohort.games);
const labels = {
  red: 'Красное', black: 'Чёрное', even: 'Чёт', odd: 'Нечёт',
  easy: 'Низкий риск', medium: 'Средний риск', hard: 'Высокий риск', normal: 'Обычный спин',
  hot: 'Горячий район', bank: 'Сразу в банк', heist: 'Купить наводку',
  hacker: 'Хакер', driver: 'Водитель', safecracker: 'Взломщик', muscle: 'Силач',
  leave: 'Уйти', continue: 'Продолжить', raid: 'Рейд', flagship: 'Штурм флагмана',
  festival: 'Фестиваль', buy: 'Купить вращения', double: 'Двойной шанс',
  granite: 'Гранит', impulse: 'Импульс', prism: 'Призма', optimal: 'Лучший поворот', pass: 'Пропустить ход',
  'cosmic-chaos': 'Звёздный хаос', 'ufo-invasion': 'Вторжение', 'deep-echo': 'Дальнее эхо',
  booster: 'Booster', hyper: 'Hyper', spotlight: 'Spotlight', 'super-encore': 'Super Encore',
};
function describe(d) {
  if (d.game === crash) return 'Выход при ' + (d.exitX100 / 100).toFixed(2).replace('.', ',') + '×';
  if (d.game === plinko) return labels[d.risk];
  if (d.game === flags) {
    const { mode, country } = d.settings.flags;
    return flagModeInfo(mode).ru + ' · ' + FLAG_COUNTRIES.find(c => c.id === country).ru;
  }
  if (d.game === roulette) return d.choice === 'number' ? 'Число ' + d.input.number : labels[d.choice];
  if (d.game === 'studio-caribbean-treasures') {
    const [, lines, mode, tactic] = d.choice.split('-');
    return [labels[mode], 'Линии ' + lines, labels[tactic]].join(' · ');
  }
  if (d.game === 'studio-heatwave') {
    const [mode, crew, decision] = d.choice.split(':');
    return [labels[mode], HW_CREWS[crew].map(key => labels[key]).join(' + '), labels[decision]].join(' · ');
  }
  if (d.game === 'panda-dragon-preview') return 'При бонусе · ' + DRAGON_PATH_REWARD_LABELS[d.choice];
  if (d.choice.startsWith('rotate-')) return 'Поворот №' + (Number(d.choice.slice(7)) + 1);
  return labels[d.choice] ?? d.choice;
}

const players = cohort.players.map(p => {
  const stakes = Object.fromEntries(p.rotation.pool.map(game => [genre(game),
    [0, 3, -3].map(n => desiredStake(p, game, n))]));
  const visits = preview(p).map(d => [gameIds.indexOf(d.game), describe(d), d.costCents]);
  return { id: p.id, style: p.style, start: p.depositCents, loss: p.maxLossCents, goal: p.targetProfitCents,
    rounds: p.roundLimit, buy: p.slots.buyPct, boost: p.slots.boostPct, rotation: p.rotation, visits, stakes };
});
const data = { styles: cohort.styles, games: cohort.games, genres: gameIds.map(genre), players, previewSteps };
const template = readFileSync(new URL('roster.html', import.meta.url), 'utf8');
const html = template.replace('/*DATA*/', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
mkdirSync(directory, { recursive: true });
writeFileSync(resolve(directory, 'royal-players-v2.json'), json);
writeFileSync(resolve(directory, 'royal-players-v2.html'), html);
console.log({ directory, players: cohort.players.length, sha256: digest });
