import type Phaser from 'phaser';

/** Everything the first-floor staff and guests say; each line is translated through `t`. */
export const FLOOR_LINES = {
  pushed: ['Эй! Я же играл!', 'Ну вот, опять без работы…', 'Эх… А я так хорошо начал.', 'Аккуратнее, это мой рояль…'],
  taken: ['Играй, маэстро. Я подожду.', 'Ну вот, опять без работы…'],
  sad: ['Эх…', 'Двадцать лет за этим роялем…', 'Хоть бы монетку бросили…', 'Это была моя лучшая пьеса…', 'Мимо нот… но с душой.'],
  back: ['Наконец-то! Продолжим.'],
  thanks: ['Спасибо, добрый человек!', 'О, благодарю! Это греет душу.', 'Вот это щедрость! Спасибо.'],
  wet: ['Осторожно, тут мокро!', 'Я же только помыла!', 'Ну куда по мокрому…'],
  welcomeDay: ['Добрый день! Добро пожаловать в «Рояль».', 'Проходите, у нас тепло и музыка.', 'На улице свежо, проходите скорее.'],
  welcomeEvening: ['Добрый вечер! Добро пожаловать в «Рояль».', 'Проходите, вечер только начинается.', 'На улице свежо, проходите скорее.'],
  farewell: ['Удачи! Заходите ещё.', 'Всего доброго, ждём снова.'],
  wish: ['Хочу сорвать джекпот!', 'Пусть сегодня повезёт…', 'На удачу!', 'Загадаю… нет, не скажу.'],
  tea: ['Можно мне чаю?', 'Будьте добры, чашку чая.'],
  coming: ['Сию минуту!'],
  served: ['Ваш коктейль, прошу.', 'За счёт заведения!'],
  stretch: ['Спина затекла…', 'Пять минут, и продолжим.'],
  leaveStreet: ['Пойду подышу.', 'Перекур, господа.'],
  doormanSmoke: ['Опять курить, маэстро?', 'Не простудитесь, маэстро.'],
  backStreet: ['Кха… свежий воздух.', 'Вот теперь можно и Шопена.'],
  leaveToilet: ['Я на минутку.', 'Отойду ненадолго.'],
  backToilet: ['Так-то лучше.'],
  backSmoke: ['Кха-кха… никто не видел.', 'Только никому ни слова.'],
  barOrder: ['Коньяк, пожалуйста.', 'Ещё одну, для вдохновения.', 'Двойной, и за рояль.'],
  barOrderDrunk: ['Ещё… ик… одну.', 'Налей… для Шопена.', 'Я трезв как… как стёклышко.'],
  hiccup: ['Ик!', 'Ик… пардон.'],
  drunkPlaying: ['Это… джаз!', 'Так и было задумано.', 'Шопен бы понял…'],
  wake: ['А?.. Где я?', 'Кто играет?'],
  sorry: ['Простите, господа…', 'Больше ни капли.', 'Мне нужен воздух…'],
} as const;
export const pick = <T>(lines: readonly T[]) => lines[Math.floor(Math.random() * lines.length)]!;

export type GlassKind = 'cocktail' | 'wine' | 'flute' | 'tea';
/** A small glass or a teacup standing on a table top; `y` is where its foot rests. */
export function drawGlass(g: Phaser.GameObjects.Graphics, x: number, y: number, kind: GlassKind, alpha = 1) {
  if (kind === 'tea') {
    g.fillStyle(0xf3ece0, alpha).fillEllipse(x, y, 14, 4);
    g.fillStyle(0xf8f4ec, alpha).fillRect(x - 4.5, y - 7, 9, 6).fillEllipse(x, y - 1, 9, 3);
    g.fillStyle(0x8a5a32, alpha).fillEllipse(x, y - 7, 9, 2.6);
    g.lineStyle(1.4, 0xf8f4ec, alpha).strokeCircle(x + 6, y - 4.5, 2.2);
    return;
  }
  const liquid = kind === 'cocktail' ? 0xe0644f : kind === 'wine' ? 0x8a1f37 : 0xf1d98a;
  g.fillStyle(0xdfeff4, .55 * alpha).fillEllipse(x, y, 7, 2.2);
  g.fillStyle(0xdfeff4, .8 * alpha).fillRect(x - .6, y - 7, 1.2, 7);
  if (kind === 'flute') { g.fillStyle(liquid, .9 * alpha).fillRect(x - 2, y - 17, 4, 10); g.fillStyle(0xffffff, .5 * alpha).fillRect(x - 2, y - 19, 4, 2); return; }
  if (kind === 'cocktail') g.fillStyle(liquid, .9 * alpha).fillTriangle(x - 5.5, y - 14, x + 5.5, y - 14, x, y - 7).fillStyle(0x6fbf5a, alpha).fillCircle(x + 4, y - 15, 1.6);
  else g.fillStyle(liquid, .9 * alpha).fillEllipse(x, y - 10.5, 8, 7);
}

/** The yellow folding "wet floor" sign the cleaner puts beside her bucket. */
export function drawWetSign(g: Phaser.GameObjects.Graphics, x: number, y: number) {
  g.fillStyle(0x171624, .25).fillEllipse(x, y + 1, 24, 6);
  g.fillStyle(0xd9a925).fillTriangle(x - 10, y, x - 3, y - 30, x - 1, y);
  g.fillStyle(0xf2c534).fillTriangle(x - 4, y, x + 1, y - 31, x + 10, y);
  g.lineStyle(1, 0x5a4510, .9).strokeTriangle(x - 4, y, x + 1, y - 31, x + 10, y);
  // A slipping figure on the front panel.
  g.fillStyle(0x2c2420).fillCircle(x + 2, y - 19, 1.6);
  g.lineStyle(1.2, 0x2c2420).lineBetween(x + 2, y - 17, x + 1, y - 11).lineBetween(x + 1, y - 11, x + 5, y - 7).lineBetween(x + 1, y - 11, x - 2, y - 6).lineBetween(x + 1, y - 15, x + 5, y - 16);
}

/** An open newspaper held in front of a seated guest; `turn` folds a page over now and then. */
export function drawNewspaper(g: Phaser.GameObjects.Graphics, x: number, y: number, turn: number) {
  g.fillStyle(0xe9e2cf).fillRect(x - 15, y - 11, 30, 21);
  g.fillStyle(0xd3cab3).fillRect(x - .5, y - 11, 1, 21);
  g.fillStyle(0x4a4440).fillRect(x - 13, y - 9, 11, 2).fillRect(x + 2, y - 9, 11, 2);
  g.fillStyle(0x8f877a);
  for (let row = 0; row < 4; row++) g.fillRect(x - 13, y - 5 + row * 3.4, 11, 1).fillRect(x + 2, y - 5 + row * 3.4, 11, 1);
  g.fillStyle(0xa8a08e).fillRect(x + 3, y + 5, 6, 4);
  if (turn > 0 && turn < 1) { const w = Math.cos(turn * Math.PI) * 14; g.fillStyle(0xf3eddc).fillRect(x + Math.min(0, w), y - 12, Math.abs(w), 22); }
}

/** A coin in flight or lying in the hat. */
export function drawCoin(g: Phaser.GameObjects.Graphics, x: number, y: number, size = 1) {
  g.fillStyle(0xb08a2e).fillEllipse(x, y + .4, 5.4 * size, 4.4 * size);
  g.fillStyle(0xf0cc63).fillEllipse(x, y, 5 * size, 4 * size);
  g.fillStyle(0xfff0b0).fillCircle(x - .8 * size, y - .6 * size, .9 * size);
}
