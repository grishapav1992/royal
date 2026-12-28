import { language, locale } from '../../src/i18n/index';
import { shortRulesHtml } from '../../src/ui/shortRules';

/** Wording ships with the package, so an older host never lacks a translation. */
export const text = (ru: string, en: string) => language === 'en' ? en : ru;
export const money = (units: string | number | bigint) => (Number(units) / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function rulesHtml() {
 return shortRulesHtml({ steps: [
  ['Сделай ставку и начни заезд. Множитель растёт с каждой секундой.', 'Place your bet and start the run. The multiplier grows every second.'],
  ['Нажми «Уйти от погони» до аварии, и выигрыш твой: ставка, умноженная на множитель.', 'Take the exit before the crash and the win is yours: your bet times the multiplier.'],
  ['Не успел до аварии: ставка сгорает.', 'Too late? The bet is lost.'],
 ], more: [
  ['Выход засчитывается, когда его принял сервер. Множитель может немного отличаться от числа на экране, а авария может успеть раньше.', 'The exit counts once the server accepts it. The multiplier can differ slightly from the one on screen, and the crash can still come first.'],
  ['На ×100 выигрыш забирается сам.', 'At ×100 the win is taken automatically.'],
  ['Момент аварии определён ещё на старте. По погоне и трюкам его не угадать.', 'The crash point is set at the start. The chase and stunts do not hint at it.'],
  ['Если связь пропала, авария не откладывается.', 'A lost connection does not postpone the crash.'],
  ['Средний возврат около 96%.', 'RTP is approximately 96%.'],
 ] });
}
