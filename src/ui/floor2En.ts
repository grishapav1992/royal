import { language, t as hostText, tr as hostTemplate } from '../i18n/index';

/** English text of the floor 2 table games. The host dictionary is reached through the host bridge and is not
 * bundled into the packages, so these strings live here and the host and server sources stay as published. */
const floor2English: Record<string, string> = {
  "Выбери фигуру и подсвеченное поле или перетащи фигуру. Закрытие окна освобождает место и завершает партию. В реванше цвета меняются.": "Choose a piece and a highlighted square, or drag the piece. Closing the window frees your seat and ends the game. Colours swap for a rematch.",
  "Балкон · Этаж 2": "Balcony · Floor 2",
  "до 7 голов": "first to 7",
  "Ты · правые ворота": "You · right goal",
  "Ты · левые ворота": "You · left goal",
  "ГОЛ!": "GOAL!",
  "{0} забивает · {1} : {2}": "{0} scores · {1} : {2}",
  "Победа!": "Victory!",
  "Матч окончен": "Match over",
  "Победил {0} · {1} : {2}": "{0} won · {1} : {2}",
  "Ты · снизу": "You · bottom",
  "Сверху": "Top",
  "Твои ворота снизу": "Your goal is at the bottom",
  "Партия до 8": "Race to the 8",
  "Взятые": "Taken",
  "Партия сдана": "Game resigned",
  "Сдаться?": "Resign?",
  "Да, сдаюсь": "Yes, I resign",
  "Превратить пешку": "Promote the pawn",
  "меньше 10 секунд": "under 10 seconds",
  "идёт": "running",
  "ждёт": "waiting",
  "белые": "white",
  "чёрные": "black",
  "ТВОЙ ХОД": "YOUR MOVE",
  "ХОДИТ": "TO MOVE",
  "Партия начнётся, когда сядет второй игрок.": "The game starts when a second player sits down.",
  "Пешка дошла до последней горизонтали. Выбери фигуру: ферзь, ладья, слон или конь.": "The pawn reached the last rank. Choose a queen, rook, bishop or knight.",
  "Выбрано: {0} {1}. Нажми на подсвеченное поле или перетащи фигуру.": "Selected: {0} {1}. Click a highlighted square or drag the piece.",
  "Выбери фигуру и подсвеченное поле или перетащи фигуру.": "Choose a piece and a highlighted square, or drag the piece.",
  "Соперник думает, его часы идут.": "Your opponent is thinking; their clock is running.",
  "Ты наблюдаешь за партией.": "You are watching the game.",
  "Последний ход: {0} {1} на {2}": "Last move: {0} {1} to {2}",
  "Партия закончится сразу, победителем станет {0}.": "The game ends at once and {0} wins.",
  "соперник": "your opponent",
  "Победитель: {0}": "Winner: {0}",
  "Взятые фигуры:": "Taken pieces:",
  "Взятых фигур нет": "No pieces taken",
  "перевес +{0}": "ahead by {0}",
  "Отменить ход": "Cancel the move",
  "Решающий шар": "Deciding ball",
  "осталась восьмёрка": "the 8 is left",
  "сплошные": "solids",
  "полосатые": "stripes",
  "осталось {0}": "{0} left",
  "Соперник": "Opponent",
  "Полка пуста: стол открыт": "Shelf empty: open table",
  "Забито {0} из 7": "{0} of 7 pocketed",
  "· Восьмёрка: {0}": "· 8-ball: {0}",
  "· Восьмёрка: нажми на лузу, в которую забьёшь": "· 8-ball: tap the pocket you will call",
  "Выбери лузу для восьмёрки: нажми на неё на столе или выбери в списке. Восьмёрка в другую лузу проигрывает партию.": "Call a pocket for the 8: tap it on the table or pick it in the list. The 8 in any other pocket loses the game.",
  "Наведи на шар, нажми и потяни кий назад. Отпусти, чтобы ударить. С клавиатуры: стрелки и пробел, или сила и «Ударить».": "Aim at a ball, press and pull the cue back. Release to strike. Keyboard: arrows and Space, or set the power and press Shoot.",
};
const own = (key: string) => Object.hasOwn(floor2English, key);
const swap = (part: string) => { const key = part.trim(); return key && own(key) ? part.replace(key, floor2English[key]) : part; };

/** Same contract as the host t(): fixed source text only, never player names or chat messages. */
export function t(source: string): string {
  if (language !== 'en') return hostText(source);
  if (!/[<>]/.test(source)) return own(source.trim()) ? swap(source) : hostText(source);
  // The host translates the markup segments it knows and leaves the rest; floor 2 segments are filled in after it.
  return hostText(source).replace(/[^<>"'\n]+/g, swap);
}

export function tr(parts: TemplateStringsArray, ...values: unknown[]): string {
  if (language === 'en' && !parts.some(part => /[<>]/.test(part))) {
    const key = parts.map((part, i) => part + (i < values.length ? `{${i}}` : '')).join('').trim();
    if (own(key)) return floor2English[key].replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
  }
  return hostTemplate(parts, ...values);
}
