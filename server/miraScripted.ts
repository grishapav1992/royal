import type { MiraLanguage } from './miraLanguages';
import type { MiraEmotion } from './miraMemory';

/**
 * Mira at the bar without a paid model: prepared lines chosen by the words of the message.
 * The conversation with a model lives only inside «Бар Миры». The reply has the shape of a model
 * answer, so memory, drink offers, refusals and repeat pauses keep working the same way.
 */
export type MiraBarChatMode = 'scripted' | 'ai';
export const miraBarChatMode = (env: NodeJS.ProcessEnv = process.env): MiraBarChatMode => env.MIRA_BAR_CHAT?.trim() === 'ai' ? 'ai' : 'scripted';

export type ScriptedInput = {
  message: string; language: MiraLanguage; repetition: number; turn: number; lastReply: string;
  mayOffer: boolean; alcoholRefused: boolean; drinkRefused: boolean; intoxication: 0 | 1 | 2 | 3;
};
export type ScriptedReply = {
  reply: string; tone: 'neutral' | 'interest' | 'rude' | 'apology' | 'confiding'; emotion: MiraEmotion;
  choices: string[]; drinkOffer: string | null; endConversation: false;
};

type Words = Readonly<Record<MiraLanguage, readonly string[]>>;
type Intent = { lines: Words; choices: Words; tone: ScriptedReply['tone']; emotion: MiraEmotion };

const DRINK_WORDS: readonly [string, RegExp, boolean][] = [
  ['lemonade', /(лимонад|lemonade)/iu, false], ['coffee', /(кофе|coffee)/iu, false], ['berry', /(ягодн|berry)/iu, false],
  ['beer', /(пиво|пива|пивко|beer)/iu, true], ['wine', /(вино|вина|винц|wine)/iu, true],
  ['whisky', /(виски|whisk)/iu, true], ['cocktail', /(коктейл|cocktail)/iu, true],
];
const DRINK_NAMES: Readonly<Record<MiraLanguage, Readonly<Record<string, string>>>> = {
  ru: { lemonade: 'Лимонад', coffee: 'Кофе', berry: 'Ягодный микс', beer: 'Пиво', wine: 'Вино', whisky: 'Виски', cocktail: 'Коктейль «Рояль»' },
  en: { lemonade: 'Lemonade', coffee: 'Coffee', berry: 'Berry mix', beer: 'Beer', wine: 'Wine', whisky: 'Whisky', cocktail: 'The Royal cocktail' },
};
const ASKS_DRINK = /(налей|наливай|выпить|хочу\s+пить|посоветуй|что\s+пить|что\s+выпить|меню|напит|pour|a\s+drink|something\s+to\s+drink|recommend|menu)/iu;

const DANGER = /(покончить\s+с\s+собой|суицид|убить\s+себя|не\s+хочу\s+жить|жить\s+не\s+хочу|kill\s+myself|suicid|end\s+my\s+life|want\s+to\s+die|don'?t\s+want\s+to\s+live)/iu;
const RUDE = /(дура|дурак|тупая|туп(ой|ица)|заткнись|отвали|отстань|сука|бесишь|идиот|stupid|shut\s+up|go\s+away|idiot|bitch|dumb|annoying)/iu;
const APOLOGY = /(извини|прости|сорри|виноват|sorry|apolog|forgive)/iu;
const SAD = /(грустн|плохо|одинок|устал|тоскл|депресс|тяжело|больно|проиграл|sad|lonely|tired|bad\s+day|depress|hurts|lost\s+(it\s+)?all)/iu;
const FLIRT = /(красив|мила|милая|нравишься|прекрасн|симпатичн|глаза|улыбк|свидани|поцел|обним|beautiful|pretty|lovely|cute|gorgeous|your\s+eyes|your\s+smile|date\s+me|kiss|like\s+you)/iu;
const GREETING = /^(привет|здравствуй|здорово|добрый|доброй|хай|хей|салют|hello|hi|hey|good\s+(evening|night|morning|afternoon))\b/iu;
const ABOUT = /(кто\s+ты|о\s+себе|расскажи\s+(о|про)\s+себ|как\s+тебя\s+зовут|сколько\s+тебе|чем\s+занимаешься|что\s+любишь|петь|сцен|who\s+are\s+you|about\s+you|your\s+name|how\s+old|what\s+do\s+you\s+like|sing)/iu;
const THANKS = /(спасибо|благодар|thank)/iu;
const HOW = /(как\s+(ты|дела|смена|вечер)|how\s+are\s+you|how'?s\s+(it|your))/iu;

const INTENTS = {
  danger: { tone: 'confiding', emotion: 'concern',
    lines: { ru: ['Слышу тебя. Если тебе сейчас опасно, позвони в местную экстренную службу или близкому человеку прямо сейчас.'],
      en: ['I hear you. If you are in danger right now, call your local emergency number or someone close to you right now.'] },
    choices: { ru: ['Мне просто нужно выговориться', 'Посиди со мной', 'Спасибо, что выслушала'], en: ['I just need to talk', 'Stay with me a bit', 'Thanks for listening'] } },
  rude: { tone: 'rude', emotion: 'neutral',
    lines: { ru: ['Ещё раз так скажешь, и разговор окончен.', 'Грубость у нас не наливают.', 'Начнём заново, когда вспомнишь, как разговаривать.'],
      en: ['Say that again and we are done talking.', 'Rudeness is not on the menu.', 'We can start over once you remember your manners.'] },
    choices: { ru: ['Извини, сорвался', 'Ладно, начнём заново', 'Налей лимонад'], en: ['Sorry, that was rude', 'Fine, let us start over', 'Lemonade, please'] } },
  apology: { tone: 'apology', emotion: 'smile',
    lines: { ru: ['Принято. Продолжим.', 'Ладно. Забыли.', 'Извинения засчитаны. Не злоупотребляй.'], en: ['Accepted. Go on.', 'Fine. Forgotten.', 'Apology noted. Do not make a habit of it.'] },
    choices: { ru: ['Как твоя смена?', 'Что посоветуешь выпить?', 'Расскажи о себе'], en: ['How is your shift?', 'What would you recommend?', 'Tell me about yourself'] } },
  sad: { tone: 'confiding', emotion: 'concern',
    lines: { ru: ['Бывает. Посиди, тут тихо.', 'Сочувствую. Говори, я слушаю.', 'Тяжёлый вечер? Можно просто посидеть у стойки.'],
      en: ['It happens. Sit, it is quiet here.', 'I am sorry. Go on, I am listening.', 'Rough night? You can just sit at the bar.'] },
    choices: { ru: ['Просто день тяжёлый', 'Налей что-нибудь без алкоголя', 'Спасибо, что слушаешь'], en: ['Just a hard day', 'Something without alcohol, please', 'Thanks for listening'] } },
  flirt: { tone: 'interest', emotion: 'tease',
    lines: { ru: ['Комплименты принимаю. Чаевые тоже словами.', 'Осторожнее, я ведь могу и поверить.', 'Неплохо. Для начала.'],
      en: ['Compliments accepted. Tips too, in words.', 'Careful, I might believe you.', 'Not bad. For a start.'] },
    choices: { ru: ['А ты всегда такая строгая?', 'Что ты любишь?', 'Налей мне коктейль «Рояль»'], en: ['Are you always this strict?', 'What do you like?', 'The Royal cocktail, please'] } },
  greeting: { tone: 'neutral', emotion: 'neutral',
    lines: { ru: ['Привет. Что будешь?', 'Добрый вечер. Садись.', 'Привет. Меню перед тобой.'], en: ['Hi. What will it be?', 'Good evening. Take a seat.', 'Hi. The menu is right there.'] },
    choices: { ru: ['Что посоветуешь?', 'Как твоя смена?', 'Расскажи о себе'], en: ['What do you recommend?', 'How is your shift?', 'Tell me about yourself'] } },
  about: { tone: 'neutral', emotion: 'smile',
    lines: { ru: ['Мира. Барменша. Люблю ночной джаз и кислый лимонад.', 'Когда-то хотела петь на сцене. Пока стою за стойкой.', 'Не люблю хвастунов. Остальное узнаешь, если будешь заходить.'],
      en: ['Mira. Bartender. I like late-night jazz and sour lemonade.', 'I once wanted to sing on stage. For now I am behind the bar.', 'I do not like show-offs. The rest you learn by coming back.'] },
    choices: { ru: ['А почему не поёшь?', 'Какой джаз любишь?', 'Налей лимонад'], en: ['Why not sing?', 'What jazz do you like?', 'Lemonade, please'] } },
  thanks: { tone: 'neutral', emotion: 'smile',
    lines: { ru: ['Пожалуйста.', 'Обращайся.', 'Не за что.'], en: ['You are welcome.', 'Any time.', 'No problem.'] },
    choices: { ru: ['Как твоя смена?', 'Что посоветуешь?', 'До встречи'], en: ['How is your shift?', 'What do you recommend?', 'See you'] } },
  how: { tone: 'neutral', emotion: 'neutral',
    lines: { ru: ['Пока тихо.', 'Стаканы не кончаются. Нормально.', 'Работаю. А ты отдыхаешь, вот и хорошо.'], en: ['Quiet so far.', 'The glasses never end. Fine.', 'Working. You are resting, that is good.'] },
    choices: { ru: ['Что посоветуешь?', 'Расскажи о себе', 'Налей кофе'], en: ['What do you recommend?', 'Tell me about yourself', 'Coffee, please'] } },
  repeat: { tone: 'neutral', emotion: 'tease',
    lines: { ru: ['Ты это уже говорил.', 'Слышала с первого раза.', 'Пластинку заело?'], en: ['You said that already.', 'I heard you the first time.', 'Is the record stuck?'] },
    choices: { ru: ['Ладно, другая тема', 'Что посоветуешь?', 'Расскажи о себе'], en: ['Fine, another topic', 'What do you recommend?', 'Tell me about yourself'] } },
  other: { tone: 'neutral', emotion: 'neutral',
    lines: { ru: ['Интересно. Продолжай.', 'Записала. Почти.', 'За стойкой я больше наливаю, чем разговариваю.', 'Хм. Спроси меня об этом после смены.'],
      en: ['Interesting. Go on.', 'Noted. Almost.', 'Behind the bar I pour more than I talk.', 'Hm. Ask me that after my shift.'] },
    choices: { ru: ['Что посоветуешь?', 'Расскажи о себе', 'Как твоя смена?'], en: ['What do you recommend?', 'Tell me about yourself', 'How is your shift?'] } },
} satisfies Record<string, Intent>;

const DRINK_LINES: Words = {
  ru: ['{drink}? Хороший выбор. Подтверди кнопкой.', '{drink}. Кнопка заказа под разговором.', 'Будет {drink}. Подтверди заказ.'],
  en: ['{drink}? Good choice. Confirm with the button.', '{drink}. The order button is below.', '{drink} it is. Confirm the order.'],
};
const ADVICE_LINES: Words = {
  ru: ['{drink}. Я сама его люблю.', 'Попробуй {drink}.', 'Сегодня советую {drink}.'],
  en: ['{drink}. My own favourite.', 'Try the {drink}.', 'Tonight I would say {drink}.'],
};
const ENOUGH_LINES: Words = {
  ru: ['Тебе на сегодня хватит. {drink}?', 'Давай без крепкого. {drink}?'],
  en: ['You have had enough for tonight. {drink}?', 'Nothing strong now. {drink}?'],
};
const NO_DRINK_LINES: Words = { ru: ['Как скажешь.', 'Хорошо, не настаиваю.'], en: ['As you wish.', 'Fine, I will not insist.'] };
const DRINK_CHOICES: Words = { ru: ['Спасибо', 'Как твоя смена?', 'Расскажи о себе'], en: ['Thanks', 'How is your shift?', 'Tell me about yourself'] };

const pick = (lines: readonly string[], turn: number, last: string) => {
  const first = lines[turn % lines.length];
  return first === last && lines.length > 1 ? lines[(turn + 1) % lines.length] : first;
};

export function scriptedMiraReply(input: ScriptedInput): ScriptedReply {
  const { message, language, turn, lastReply } = input;
  const say = (intent: Intent): ScriptedReply => ({ reply: pick(intent.lines[language], turn, lastReply), tone: intent.tone, emotion: intent.emotion,
    choices: [...intent.choices[language]], drinkOffer: null, endConversation: false });
  const offer = (lines: Words, id: string, emotion: MiraEmotion = 'smile'): ScriptedReply => ({
    reply: pick(lines[language], turn, lastReply).replace('{drink}', DRINK_NAMES[language][id]), tone: 'neutral', emotion,
    choices: [...DRINK_CHOICES[language]], drinkOffer: input.mayOffer ? id : null, endConversation: false });

  if (DANGER.test(message)) return say(INTENTS.danger);
  if (RUDE.test(message)) return say(INTENTS.rude);
  if (input.repetition > 1) return say(INTENTS.repeat);
  if (APOLOGY.test(message)) return say(INTENTS.apology);
  if (SAD.test(message)) return say(INTENTS.sad);
  const wanted = DRINK_WORDS.find(([, words]) => words.test(message));
  if (input.drinkRefused || (wanted && !ASKS_DRINK.test(message) && /(не\s+хочу|не\s+буду|не\s+надо|no\s+thanks|don'?t\s+want)/iu.test(message))) {
    return { ...say(INTENTS.how), reply: pick(NO_DRINK_LINES[language], turn, lastReply), choices: [...INTENTS.how.choices[language]] };
  }
  if (wanted) {
    const [id, , alcohol] = wanted;
    if (alcohol && (input.alcoholRefused || input.intoxication >= 3)) return offer(ENOUGH_LINES, 'lemonade', 'concern');
    return offer(DRINK_LINES, id);
  }
  if (ASKS_DRINK.test(message)) return offer(ADVICE_LINES, input.alcoholRefused || input.intoxication >= 2 ? 'lemonade' : turn % 2 ? 'cocktail' : 'lemonade');
  if (FLIRT.test(message)) return say(INTENTS.flirt);
  if (GREETING.test(message.trim())) return say(INTENTS.greeting);
  if (ABOUT.test(message)) return say(INTENTS.about);
  if (THANKS.test(message)) return say(INTENTS.thanks);
  if (HOW.test(message)) return say(INTENTS.how);
  return say(INTENTS.other);
}
