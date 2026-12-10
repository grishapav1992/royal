// Mira at the bar: portrait frames, canned lines for confirmed game events and canned chat
// replies. Lines never urge the player to bet; the outcome is decided by the server.
import type { Outfit } from './story';

export const FACES = ['base', 'blink', 'talkA', 'talkB', 'smile', 'smirk', 'wink', 'brow', 'laugh', 'freeLaugh', 'cold', 'eyeroll',
  'freeHips', 'think', 'freeThink', 'sympathy', 'freeSympathy', 'surprise', 'freeSurprise'] as const;
export type Face = typeof FACES[number];
/** Faces with a different body pose: these cross-fade instead of switching instantly. */
export const POSES: ReadonlySet<Face> = new Set<Face>(['cold', 'freeLaugh', 'freeHips', 'freeThink', 'freeSympathy', 'freeSurprise']);
/** Action frames painted in every outfit, two per action where the action has a second beat. */
export const ACTS = ['wipeA', 'wipeB', 'sipA', 'sipB', 'hairA', 'hairB', 'leanA', 'leanB', 'lookA', 'lookB',
  'shakeA', 'shakeB', 'pourA', 'pourB', 'bell', 'clapA', 'clapB', 'kiss'] as const;
/** Frames that exist in one outfit only: the outfit changes of the shift and the lingerie poses. */
const OWN = {
  dress: ['apronA'], noapron: ['apronB', 'lowerA'], lowered: ['lowerB'],
  lingerie: ['dropA', 'dropB', 'stretch', 'stocking', 'shoulder', 'wag', 'pinup', 'shy', 'cover'],
} as const satisfies Record<Outfit, readonly string[]>;
/** Anything the portrait can show: a face, an action or an outfit's own frame. */
export type Shot = Face | typeof ACTS[number] | typeof OWN[Outfit][number];
export const SHOTS_OF: Record<Outfit, readonly Shot[]> = {
  dress: [...FACES, ...ACTS, ...OWN.dress], noapron: [...FACES, ...ACTS, ...OWN.noapron],
  lowered: [...FACES, ...ACTS, ...OWN.lowered],
  // The provider refused the first leaning frame in lingerie, so there she props her cheek in one frame.
  lingerie: [...FACES, ...ACTS.filter(shot => shot !== 'leanA'), ...OWN.lingerie],
};
export const frameArt = (outfit: Outfit, shot: Shot) => `/assets/mira-bar/frames/${outfit}-${shot}.webp`;

/** A short action: frames shown one after another and switched sharply. A step may name its own outfit. */
export type Beat = Readonly<{ shot: Shot; ms: number; outfit?: Outfit }>;
export type Move = readonly Beat[];
const beats = (...steps: (readonly [Shot, number] | readonly [Shot, number, Outfit])[]): Move =>
  steps.map(([shot, ms, outfit]) => (outfit ? { shot, ms, outfit } : { shot, ms }));
const times = (n: number, move: Move): Move => Array.from({ length: n }, () => move).flat();

/** What Mira does by herself between spins. In lingerie she also has poses of her own. */
const IDLE_COMMON: readonly Move[] = [
  beats(['wipeA', 900], ['wipeB', 1100], ['wipeA', 700], ['wipeB', 900]),
  beats(['sipA', 1300], ['sipB', 1200]),
  beats(['hairA', 700], ['hairB', 1300]),
  beats(['lookA', 1100], ['lookB', 1300]),
];
const IDLE: readonly Move[] = [...IDLE_COMMON, beats(['leanA', 1500], ['leanB', 1000], ['leanA', 900])];
const IDLE_LINGERIE: readonly Move[] = [
  beats(['leanB', 2200]),
  beats(['stretch', 1900]), beats(['stocking', 2000]), beats(['shoulder', 1800]),
  beats(['wag', 1500]), beats(['pinup', 2000]), beats(['shy', 1600]),
];
export const idleMove = (outfit: Outfit): Move => pick(outfit === 'lingerie' ? [...IDLE_COMMON, ...IDLE_LINGERIE, ...IDLE_LINGERIE] : IDLE);

/** Actions for confirmed game events. */
export const EVENT_MOVES = {
  shake: times(3, beats(['shakeA', 200], ['shakeB', 200])),
  order: beats(['pourA', 900], ['pourB', 1200]),
  bonus: beats(['bell', 260], ['base', 140], ['bell', 260], ['base', 140], ['bell', 700]),
  big: beats(['clapA', 300], ['clapB', 600], ['clapA', 300], ['clapB', 900]),
  kiss: beats(['kiss', 1400]),
} as const;

/** The outfit change of each shift step: from the old outfit into the new one. */
export const STAGE_MOVES: readonly Move[] = [
  [],
  beats(['apronA', 1000, 'dress'], ['apronB', 1200, 'noapron']),
  beats(['lowerA', 1100, 'noapron'], ['lowerB', 1200, 'lowered']),
  beats(['dropA', 1100, 'lingerie'], ['dropB', 1000, 'lingerie'], ['shy', 900, 'lingerie']),
];
/** The closing scene of a shift that reached lingerie: without the bra, her chest hidden behind her arms. */
export const FAREWELL_MOVE: Move = beats(['shy', 700, 'lingerie'], ['cover', 2600, 'lingerie']);
export const moveLength = (move: Move) => move.reduce((sum, beat) => sum + beat.ms, 0);

export type Line = Readonly<{ text: string; face: Face }>;
const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];
const line = (texts: readonly string[], faces: readonly Face[]): Line => ({ text: pick(texts), face: pick(faces) });

export const GREETING: Line = { text: 'Привет. Садись, поболтаем, пока крутятся барабаны.', face: 'smile' };

/** Words for confirmed events of the round. */
export const EVENT_LINES = {
  shake: () => line(['Встряхну как следует...', 'Сейчас смешаем.', 'Секретный рецепт...'], ['smirk', 'wink']),
  bonus: () => line(['Последний заказ! Бар закрыт, остаёмся после закрытия.'], ['surprise', 'freeSurprise']),
  order: () => line(['Готово, неси гостю.', 'Ещё один довольный гость.', 'Вот это скорость.'], ['smile', 'laugh', 'freeLaugh']),
  end: () => line(['Бар снова открыт. Спасибо, что составил компанию.'], ['smile']),
  big: () => line(['Ого! Даже я впечатлена.', 'Такое стоит отметить. Лимонадом, конечно.'], ['laugh', 'freeLaugh', 'wink']),
  win: () => line(['Неплохо. Записываю на твой счёт.', 'Смотри-ка, барабаны тебя любят.', 'Вот это я понимаю.'], ['smile', 'smirk', 'wink']),
  dry: () => line(['Бывает. Барабаны сегодня капризничают.', 'Не всё сразу. Хочешь, просто поболтаем?'], ['sympathy', 'freeSympathy']),
} as const;

/** Shift steps 1..3: Mira changes her outfit and says one of these lines. */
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

