import { language, locale } from '../../src/i18n/index';
import { shortRulesHtml } from '../../src/ui/shortRules';

/** Wording ships with the package, so an older host never lacks a translation. */
export const text = (ru: string, en: string) => language === 'en' ? en : ru;
export const money = (units: string | number | bigint) => (Number(units) / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function rulesHtml() {
 return shortRulesHtml({ steps: [
  ['Сделай ставку и начни заезд. Множитель растёт с каждой секундой.', 'Place your bet and start the run. The multiplier grows every second.'],
  ['Нажми «Уйти от погони» до аварии: ставка умножится на этот множитель.', 'Take the exit before the crash: your bet is multiplied by that number.'],
  ['Не успел до аварии: ставка сгорает.', 'Too late? The bet is lost.'],
 ], more: [
  ['На ×100 выигрыш забирается сам.', 'At ×100 the win is taken automatically.'],
  ['Момент аварии определён ещё на старте. По погоне и трюкам его не угадать.', 'The crash point is set at the start. The chase and stunts do not hint at it.'],
  ['Если связь пропала, авария не откладывается.', 'A lost connection does not postpone the crash.'],
  ['Средний возврат около 96%.', 'Average return is approximately 96%.'],
 ] });
}
