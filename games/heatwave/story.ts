import { HW_UNIT_NANO, HW_UNIT_SCALE } from '../../src/shared/heatwaveCalibration';
import {
  HW_CLEAN_MULT, HW_CREWS, HW_LINES, HW_MODES, HW_OBJECTS, HW_PHONE, HW_SIREN, HW_STAR_MULT, HW_SYMBOLS,
  hwGambleOdds, hwLootUnits, hwRaidShare, type HwCrewMember, type HwHeist, type HwMode,
} from '../../src/shared/heatwaveMath';
import { readHeatwave, type HeatwaveResult } from '../../src/shared/heatwaveRound';

const ART = '/assets/heatwave/';

/** Picture of each reel symbol, in the order of HW_SYMBOLS. */
export const SYMBOL_ART: Record<(typeof HW_SYMBOLS)[number], string> = {
  glasses: ART + 'sym-glasses.webp', gold: ART + 'sym-gold.webp', watch: ART + 'sym-watch.webp', diamond: ART + 'sym-diamond.webp',
  car: ART + 'sym-car.webp', wild: ART + 'sym-mask.webp', phone: ART + 'sym-phone.webp', siren: ART + 'sym-siren.webp',
};
export const SYMBOL_NAMES: Record<(typeof HW_SYMBOLS)[number], string> = {
  glasses: 'Очки', gold: 'Золото', watch: 'Часы', diamond: 'Бриллиант', car: 'Кабриолет', wild: 'Маска', phone: 'Телефон с наводкой', siren: 'Сирена',
};
export const BAG_ART = ART + 'sym-bag.webp';
export const SAFE_ART = ART + 'sym-safe.webp';
export const SCENE_ART = { city: ART + 'city.webp', vault: ART + 'vault.webp', duo: ART + 'duo.webp' };
/** Poses of Cora and Dax. Same canvas as duo.webp, aligned on the torsos, so a cross-fade only moves heads and hands. */
export const DUO_POSES = {
  idle: ART + 'duo.webp', tip: ART + 'duo-tip.webp', win: ART + 'duo-win.webp', raid: ART + 'duo-raid.webp',
  wait: ART + 'duo-wait.webp', small: ART + 'duo-small.webp', miss: ART + 'duo-miss.webp', leave: ART + 'duo-leave.webp',
  bored: ART + 'duo-bored.webp',
} as const;
export type DuoPose = keyof typeof DUO_POSES;
/** duo.webp with only the eyes closed: shown for a moment over the normal pose, without a cross-fade. */
export const DUO_BLINK = ART + 'duo-blink.webp';
/** Symbols drawn on a warm backing (the three most valuable) and on a teal backing (mask, phone, siren). */
export const symbolTone = (id: number) => (id >= 2 && id <= 4 ? 'hi' : id >= 5 ? 'sp' : '');
export const symbolArt = (id: number) => SYMBOL_ART[HW_SYMBOLS[id]];
export const symbolName = (id: number) => SYMBOL_NAMES[HW_SYMBOLS[id]];

export const CREW_INFO: Record<HwCrewMember, { name: string; role: string; perk: string; art: string; ready: string; skill: string }> = {
  hacker: { name: 'Искра', role: 'Хакер', perk: 'Один лишний пересъём на каждом объекте', art: ART + 'crew-hacker.webp',
    ready: ART + 'crew-hacker-ready.webp', skill: ART + 'crew-hacker-skill.webp' },
  driver: { name: 'Шина', role: 'Водитель', perk: 'При облаве остаётся 3/4 добычи вместо половины', art: ART + 'crew-driver.webp',
    ready: ART + 'crew-driver-ready.webp', skill: ART + 'crew-driver-skill.webp' },
  safecracker: { name: 'Дед', role: 'Медвежатник', perk: 'Цель каждого объекта на один мешок меньше', art: ART + 'crew-safecracker.webp',
    ready: ART + 'crew-safecracker-ready.webp', skill: ART + 'crew-safecracker-skill.webp' },
  muscle: { name: 'Танк', role: 'Громила', perk: 'Один раз за дело гасит облаву', art: ART + 'crew-muscle.webp',
    ready: ART + 'crew-muscle-ready.webp', skill: ART + 'crew-muscle-skill.webp' },
};
export const CREW_ORDER: readonly HwCrewMember[] = ['hacker', 'driver', 'safecracker', 'muscle'];
/** Spread of the round for each crew in HW_CREWS order (docs/game-math/heatwave.md). The mean is the same for all. */
export const CREW_RISK = ['низкий', 'низкий', 'низкий', 'средний', 'средний', 'высокий'] as const;
export const crewIndex = (pair: readonly HwCrewMember[]) =>
  pair.length === 2 ? HW_CREWS.findIndex(crew => crew.includes(pair[0]) && crew.includes(pair[1])) : -1;

export const OBJECT_NAMES = ['Ювелирный', 'Яхта-казино', 'Банк'] as const;
export const objectTarget = (h: HwHeist) => HW_OBJECTS[h.object].target - (HW_CREWS[h.crew].includes('safecracker') ? 1 : 0);
export const has = (h: HwHeist, member: HwCrewMember) => HW_CREWS[h.crew].includes(member);
/** The moment a crew member's perk is visibly at work, read from the shown heist state only (no timers, same after reopening). */
export function perkActive(h: HwHeist, member: HwCrewMember) {
  if (!has(h, member)) return false;
  if (member === 'hacker') return h.spareUsed;
  if (member === 'muscle') return h.tankUsed;
  if (member === 'driver') return h.phase === 'complete' && h.outcome === 'raid';
  return h.phase === 'running' && h.grid.filter(Boolean).length >= objectTarget(h);
}

export const MODE_INFO: Record<HwMode, { title: string; note: string }> = {
  normal: { title: 'Обычный спин', note: 'Три телефона с наводкой запускают ограбление' },
  hot: { title: 'Горячий район', note: 'Наводки вдвое чаще, спин в 1,5 раза дороже' },
  heist: { title: 'Купить наводку', note: 'Сразу на дело: ювелирный, яхта, банк' },
  bank: { title: 'Сразу в банк', note: 'Только банк: 6 мешков и 3 звезды розыска' },
};

/** Cells of the 5×3 grid (row-major) that belong to winning lines. */
export function winningCells(result: HeatwaveResult): Set<number> {
  const cells = new Set<number>();
  for (const win of result.base?.wins ?? []) for (let col = 0; col < win.count; col++) cells.add(HW_LINES[win.line][col] * 5 + col);
  return cells;
}
export const phoneCells = (grid: readonly number[]) => grid.flatMap((s, i) => (s === HW_PHONE ? [i] : []));
export const sirenCells = (grid: readonly number[]) => grid.flatMap((s, i) => (s === HW_SIREN ? [i] : []));

/**
 * Display value in cents of one loot unit at multiplier ×1. Display only: the server pays one exact amount
 * through the shared precision receipt, and the final total always comes from the settled session.
 */
export function unitCents(result: HeatwaveResult): number {
  const { round, entry } = result;
  if (!entry || round.crew === null) return 0;
  const unit = HW_UNIT_NANO[HW_MODES[round.mode].group]?.[entry]?.[round.crew] ?? 0;
  return Number(round.priceUnits) * 100 * unit / (HW_MODES[round.mode].costHundredths * HW_UNIT_SCALE);
}
export const lineCents = (result: HeatwaveResult) =>
  Number(result.round.priceUnits) * (result.base?.lineHundredths ?? 0) / HW_MODES[result.round.mode].costHundredths;

/** Current multiplier of a running heist or the final factor of a finished one. */
export function heistFactor(h: HwHeist): number {
  if (h.phase === 'running') return HW_STAR_MULT[h.stars];
  return h.factorNumerator / h.factorDenominator;
}
export const heistCents = (result: HeatwaveResult, h: HwHeist) => hwLootUnits(h) * unitCents(result) * heistFactor(h);

/** Exact credit if the player leaves now: leaving uses no randomness, so the confirmed record decides it. */
export function leaveCredit(result: HeatwaveResult): string | null {
  if (result.phase !== 'decision') return null;
  try { return readHeatwave({ ...result.round, decisions: [...result.round.decisions, 'leave'] }).baseCreditUnits; } catch { return null; }
}

/** What "Ещё заход" offers from the current decision. */
export function continueOffer(h: HwHeist) {
  const odds = hwGambleOdds(h), [a, b] = hwRaidShare(h);
  const next = h.stars < 4 ? HW_STAR_MULT[h.stars + 1] : HW_CLEAN_MULT;
  return { odds, next, clean: h.stars >= 4, share: [a, b] as const, now: HW_STAR_MULT[h.stars] };
}

export type Tier = 'none' | 'partial' | 'win' | 'big' | 'huge';
/** Result relative to the complete paid round: a return below the price is never presented as a win. */
export function tierOf(spentUnits: string, returnedUnits: string): Tier {
  const spent = Number(spentUnits), back = Number(returnedUnits);
  if (back <= 0) return 'none';
  if (back < spent) return 'partial';
  if (back >= spent * 50) return 'huge';
  if (back >= spent * 10) return 'big';
  return 'win';
}

export const NEWS = [
  'У ювелирного на Оушен-драйв второй час стоит розовый кабриолет. Полиция «не видит причин для беспокойства».',
  'Полиция Порт-Корала усилила патрули у марины. Яхтсмены недовольны.',
  'В казино на яхте «Коралл» сегодня закрытая вечеринка. Охрана в гавайских рубашках.',
  'Банк на Бэй-стрит меняет замки хранилища. Подрядчик пока неизвестен.',
  'Жара в Порт-Корале бьёт рекорды. Мэр советует не выходить без солнечных очков.',
  'Свидетели видели у пристани фургон без номеров. Владелец уверяет, что везёт мороженое.',
] as const;

/** Front page of «Новости Порт-Корала» for a finished heist: the headline names the last object or the outcome. */
export function headlineOf(h: HwHeist): string {
  if (h.outcome === 'clean') return 'Чистый уход: банда растворилась в закате';
  if (h.outcome === 'raid') return 'Облава в Порт-Корале: банда ушла не со всем';
  return ['Ювелирный на Оушен-драйв ограблен средь бела дня', 'Казино на яхте «Коралл» осталось без кассы', 'Банк на Бэй-стрит обчищен средь бела дня'][h.object] ?? '';
}
