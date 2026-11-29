import {language, t, tr as hostTr} from '../../src/i18n/index';

// Premiere labels travel with the package. The installed host dictionary can predate them.
const english: Record<string, string> = {
  'Собственная версия Royal: новые изображения и звуковые эффекты, собственные вероятности событий. Частоты исходного демо не опубликованы. Оценка возврата на длинной дистанции: около 96% во всех пяти режимах. Отдельная серия может закончиться без выплаты.': 'Royal created the artwork, sound effects and event probabilities. The original demo does not publish its frequencies. Estimated long-term return is around 96% in all five modes. An individual series may end without a payout.',
  'ПРЕМЬЕРА · 14 ЛИНИЙ · ДО 10 000×': 'PREMIERE · 14 LINES · UP TO 10,000×',
  'ПОКУПКА БОНУСА': 'BONUS BUY',
  'Покупка бонуса и труппа': 'Bonus buy and cast',
  'КУПИТЬ': 'BUY',
  'ставки': 'stake',
  'Звёзды выходят в бонусе и держат свой барабан как WILD': 'Stars appear in the bonus and hold their reel as WILD',
  'На счёте не хватает USDT (Nile) для ставки.': 'Not enough USDT (Nile) in the account for this stake.',
  'Для игры нужен общий баланс USDT.': 'Playing requires the shared USDT balance.',
  'Недостаточно USDT (Nile) для выбранной ставки.': 'Not enough USDT (Nile) for the selected stake.',
  'HYPER · ШАНС БОНУСА ×20': 'HYPER · BONUS CHANCE ×20',
  'BOOSTER · ШАНС БОНУСА ×3': 'BOOSTER · BONUS CHANCE ×3',
  'БЫСТРО': 'FAST',
  'ОБЫЧНО': 'NORMAL',
  'Быстрая анимация включена': 'Fast animation on',
  'Быстрая анимация выключена': 'Fast animation off',
  'Усиление шанса бонуса': 'Bonus chance boost',
};
const own = (source: string) => {
  const key = source.trim();
  return Object.hasOwn(english, key) ? source.replace(key, english[key]) : undefined;
};

export const velvetText = (source: string) => language === 'en' ? own(source) ?? t(source) : t(source);

/** Markup literals are translated label by label, exactly as the host does. Values stay untouched. */
export function velvetMarkup(parts: TemplateStringsArray, ...values: unknown[]): string {
  if (language !== 'en' || !parts.some(part => /[<>]/.test(part))) return hostTr(parts, ...values);
  const local = parts.map(part => part.replace(/[^<>"'\n]+/g, label => own(label) ?? label));
  return hostTr(Object.assign(local, {raw: parts.raw}) as unknown as TemplateStringsArray, ...values);
}
