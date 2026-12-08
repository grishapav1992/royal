// Mira at the bar: portrait frames, canned lines for confirmed game events and canned chat
// replies. Lines never urge the player to bet; the outcome is decided by the server.
import type { Outfit } from './story';

export const FACES = ['base', 'blink', 'talkA', 'talkB', 'smile', 'smirk', 'wink', 'brow', 'laugh', 'freeLaugh', 'cold', 'eyeroll',
  'freeHips', 'think', 'freeThink', 'sympathy', 'freeSympathy', 'surprise', 'freeSurprise'] as const;
export type Face = typeof FACES[number];
/** Faces with a different body pose: these cross-fade instead of switching instantly. */
export const POSES: ReadonlySet<Face> = new Set<Face>(['cold', 'freeLaugh', 'freeHips', 'freeThink', 'freeSympathy', 'freeSurprise']);
export const frameArt = (outfit: Outfit, face: Face) => `/assets/mira-bar/frames/${outfit}-${face}.webp`;

export type Line = Readonly<{ text: string; face: Face }>;
const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];
const line = (texts: readonly string[], faces: readonly Face[]): Line => ({ text: pick(texts), face: pick(faces) });

export const GREETING: Line = { text: 'Привет. Садись, поболтаем, пока крутятся барабаны.', face: 'smile' };

/** Words for confirmed events of the round. */
export const EVENT_LINES = {
  shake: () => line(['Встряхну как следует...', 'Сейчас смешаем.', 'Секретный рецепт...'], ['smirk', 'wink']),
  bonus: () => line(['Последний заказ! Моя смена, гости ждут.'], ['surprise', 'freeSurprise']),
  order: () => line(['Готово, неси гостю.', 'Ещё один довольный гость.', 'Вот это скорость.'], ['smile', 'laugh', 'freeLaugh']),
  end: () => line(['Смена окончена. Спасибо, что составил компанию.'], ['smile']),
  big: () => line(['Ого! Даже я впечатлена.', 'Такое стоит отметить. Лимонадом, конечно.'], ['laugh', 'freeLaugh', 'wink']),
  win: () => line(['Неплохо. Записываю на твой счёт.', 'Смотри-ка, барабаны тебя любят.', 'Вот это я понимаю.'], ['smile', 'smirk', 'wink']),
  dry: () => line(['Бывает. Барабаны сегодня капризничают.', 'Не всё сразу. Хочешь, просто поболтаем?'], ['sympathy', 'freeSympathy']),
} as const;

/** Shift steps 1..3. With 18+ confirmed Mira changes her outfit, otherwise only the multiplier is announced. */
export const STAGE_LINES: readonly string[] = ['', 'Фартук мешает. Работаем красиво.', 'Жарко тут у вас. Или это ты?', 'Коктейль готов. Дальше только смотреть.'];

// Canned chat: the first rule whose words match the message chooses the reply and the reaction.
const CHAT: readonly { words: RegExp; faces: readonly Face[]; lines: readonly string[] }[] = [
  { words: /(дур|отстан|заткн|туп|бесиш|stupid|shut up|go away|idiot|annoying|leave me)/i, faces: ['cold'], lines: ['Ещё раз так скажешь, и лимонад закончится.', 'Грубость у нас не наливают.'] },
  { words: /(красив|мила|милая|нравишь|прекрас|симпат|глаза|улыбк|beautiful|pretty|lovely|cute|gorgeous|smile|eyes|like you)/i, faces: ['wink', 'smile', 'smirk'], lines: ['Комплименты принимаю. Чаевые тоже словами.', 'Осторожнее, я ведь могу и поверить.', 'Ну вот, теперь я краснею. Почти.'] },
  { words: /(ха|шутк|смешн|лол|ахах|lol|haha|funny|joke)/i, faces: ['laugh', 'freeLaugh'], lines: ['Ладно, это было смешно. Не говори никому.', 'Ты сегодня в ударе.'] },
  { words: /(проиграл|грустн|плохо|устал|не везёт|не везет|lost|sad|tired|unlucky|bad day)/i, faces: ['sympathy', 'freeSympathy'], lines: ['Бывает. Посиди, отдохни, барабаны никуда не денутся.', 'Иногда лучше просто поговорить.'] },
  { words: /(ого|вау|правда|серьёзно|серьезно|wow|really|seriously|no way)/i, faces: ['surprise', 'freeSurprise'], lines: ['Сама в шоке.', 'Вот и я о том же.'] },
  { words: /\?/, faces: ['think', 'freeThink', 'brow'], lines: ['Хороший вопрос. Дай подумать... Нет, это секрет.', 'Узнаешь, если будешь заходить почаще. Поболтать, конечно.', 'Хм. Спроси меня об этом после смены.'] },
];
const CHAT_OTHER = { faces: ['smirk', 'brow', 'eyeroll', 'freeHips'] as const, lines: ['Интересно. Продолжай.', 'И это всё, что ты хотел сказать?', 'Записала. Почти.'] };

export function chatReply(message: string): Line {
  const rule = CHAT.find(r => r.words.test(message)) ?? CHAT_OTHER;
  return line(rule.lines, rule.faces);
}

/** Quick messages under the chat field. They are shown and sent in the player's language, and the reply rules know both. */
export const QUICK_MESSAGES: readonly string[] = ['Ты сегодня красивая', 'Расскажи о себе?', 'Ха, смешно', 'Опять проиграл', 'Отстань'];
