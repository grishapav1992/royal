// Mira's prepared lines in «Бар Миры», in Russian and English. The slot says them on round events;
// the server accepts only these texts as her earlier words when the guest writes to her, so the
// conversation she answers includes what she has just said on her own.

export type MiraBarLinePair = readonly [ru: string, en: string];

export const MIRA_BAR_LINES = {
  greeting: [
    ['Привет. Садись, поболтаем, пока крутятся барабаны.', "Hi. Sit down, let's chat while the reels spin."],
    ['О, гость. Садись поближе, отсюда лучший вид на стойку.', 'Oh, a guest. Sit closer, this is the best view of the bar.'],
    ['Добрый вечер. Лимонад холодный, а я свободна для разговора.', 'Good evening. The lemonade is cold and I am free to talk.'],
    ['Заходи. Сегодня тихо, так что поболтать успеем.', "Come in. It's quiet tonight, so we'll have time to chat."],
  ],
  shake: [
    ['Встряхну как следует...', "I'll give it a proper shake..."],
    ['Сейчас смешаем.', "Let's mix it."],
    ['Секретный рецепт...', 'Secret recipe...'],
    ['Лёд, шейкер, немного магии.', 'Ice, shaker, a little magic.'],
    ['Смотри, как это делается.', 'Watch how it is done.'],
    ['Трясу как в лучшие годы.', 'Shaking it like in my best years.'],
  ],
  bonus: [
    ['Последний заказ! Бар закрыт, остаёмся после закрытия.', 'Last call! The bar is closed, we stay after hours.'],
    ['Три колокольчика. Бар закрыт, теперь только мы.', 'Three bells. The bar is closed, now it is just us.'],
    ['Приглушаю свет. Начинается «После закрытия».', 'Dimming the lights. After Hours begins.'],
    ['Двери на замок. Посидим после закрытия.', "Doors locked. Let's stay after hours."],
  ],
  order: [
    ['Готово, неси гостю.', 'Done, take it to the guest.'],
    ['Ещё один довольный гость.', 'One more happy guest.'],
    ['Вот это скорость.', "Now that's speed."],
    ['Заказ выполнен.', 'Order done.'],
    ['Следующий!', 'Next!'],
    ['Красиво легло в бокал.', 'That went into the glass nicely.'],
    ['Пусть пьют на здоровье.', 'Cheers to them.'],
  ],
  end: [
    ['Бар снова открыт. Спасибо за компанию.', 'The bar is open again. Thanks for the company.'],
    ['Всё, снова на работе. Было весело.', "That's it, back to work. That was fun."],
    ['Одеваюсь, открываю двери. Хорошо посидели.', 'Getting dressed, opening the doors. That was a nice evening.'],
    ['«После закрытия» окончено. Бар снова открыт.', 'After Hours is over. The bar is open again.'],
  ],
  big: [
    ['Ого! Даже я впечатлена.', "Wow! Even I'm impressed."],
    ['Такое стоит отметить. Лимонадом, конечно.', 'That deserves a toast. With lemonade, of course.'],
    ['Вот это да. Записываю в историю бара.', "Now that's something. It goes into the bar's history."],
    ['Даже шейкер притих от такого.', 'Even the shaker went quiet at that.'],
    ['Красиво. Такое не каждый вечер увидишь.', "Beautiful. You don't see that every night."],
  ],
  win: [
    ['Неплохо. Записываю на твой счёт.', "Not bad. I'll put it on your tab."],
    ['Смотри-ка, барабаны тебя любят.', 'Look at that, the reels like you.'],
    ['Вот это я понимаю.', "That's more like it."],
    ['Звенит приятно.', 'That rings nicely.'],
    ['Неплохой улов.', 'Nice catch.'],
    ['Мне нравится этот звук.', 'I like that sound.'],
  ],
  dry: [
    ['Бывает. Барабаны сегодня капризничают.', 'It happens. The reels are moody today.'],
    ['Не всё сразу. Хочешь, просто поболтаем?', 'Not everything at once. Want to just chat?'],
    ['Тихо что-то. Как у тебя вечер?', "It's quiet. How is your evening going?"],
    ['Барабаны молчат, а я нет. Расскажи что-нибудь.', "The reels are quiet, but I'm not. Tell me something."],
    ['Скучно? Я тут, если захочешь поговорить.', "Bored? I'm here if you want to talk."],
    ['Если надоело, можно просто посидеть у стойки.', "If you're tired of it, you can just sit at the bar."],
    ['Длинная пауза. Может, лимонаду?', 'A long pause. Lemonade, maybe?'],
  ],
  stage1: [
    ['Фартук мешает. Работаем красиво.', 'The apron is in the way. Working in style.'],
    ['Фартук на крючок.', 'Apron on the hook.'],
    ['Без фартука как-то свободнее.', 'Somehow freer without the apron.'],
  ],
  stage2: [
    ['Жарко тут у вас. Или это ты?', "It's hot in here. Or is it you?"],
    ['Платье сегодня не слушается.', 'This dress is not behaving tonight.'],
    ['Плечам тоже нужен отдых.', 'My shoulders need a rest too.'],
  ],
  stage3: [
    ['Коктейль готов. Дальше только смотреть.', 'The cocktail is ready. From here you only watch.'],
    ['Всё, дальше только смотреть. Руками не трогать.', 'That is it, from here you only look. No touching.'],
    ['Вот так я выгляжу после закрытия.', 'This is how I look after hours.'],
  ],
  // Canned answers when the server cannot answer for her.
  rude: [
    ['Ещё раз так скажешь, и лимонад закончится.', 'Say that again and the lemonade runs out.'],
    ['Грубость у нас не наливают.', "We don't serve rudeness here."],
  ],
  compliment: [
    ['Комплименты принимаю. Чаевые тоже словами.', 'Compliments accepted. Tips in words too.'],
    ['Осторожнее, я ведь могу и поверить.', 'Careful, I might believe you.'],
    ['Ну вот, теперь я краснею. Почти.', "There, now I'm blushing. Almost."],
  ],
  laugh: [
    ['Ладно, это было смешно. Не говори никому.', "Fine, that was funny. Don't tell anyone."],
    ['Ты сегодня в ударе.', "You're on fire today."],
  ],
  sad: [
    ['Бывает. Посиди, отдохни, барабаны никуда не денутся.', "It happens. Sit, rest, the reels aren't going anywhere."],
    ['Иногда лучше просто поговорить.', "Sometimes it's better to just talk."],
  ],
  wow: [
    ['Сама в шоке.', "I'm shocked myself."],
    ['Вот и я о том же.', "That's what I'm saying."],
  ],
  question: [
    ['Хороший вопрос. Дай подумать... Нет, это секрет.', "Good question. Let me think... No, it's a secret."],
    ['Узнаешь, если будешь заходить почаще. Поболтать, конечно.', "You'll find out if you drop by more often. To chat, of course."],
    ['Хм. Спроси меня об этом после смены.', 'Hm. Ask me after my shift.'],
  ],
  other: [
    ['Интересно. Продолжай.', 'Interesting. Go on.'],
    ['И это всё, что ты мне скажешь?', 'Is that all you have to tell me?'],
    ['Записала. Почти.', 'Noted. Almost.'],
  ],
} as const satisfies Record<string, readonly MiraBarLinePair[]>;

export type MiraBarLineKind = keyof typeof MIRA_BAR_LINES;

/** English for every prepared line, keyed by the Russian text. */
export const MIRA_BAR_LINES_EN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(MIRA_BAR_LINES).flatMap(pairs => pairs.map(([ru, en]) => [ru, en])));

const KNOWN: ReadonlySet<string> = new Set<string>(Object.values(MIRA_BAR_LINES).flatMap(pairs => pairs.flatMap(([ru, en]) => [ru, en])));

/** True for a prepared line in either language. */
export const isMiraBarLine = (text: string) => KNOWN.has(text);

/** At most this many of her own lines join the conversation before a guest message. */
export const MIRA_BAR_SAID_MAX = 6;

/** Reads the lines the slot says Mira spoke since the guest last wrote: prepared lines only, latest last. */
export function readMiraBarSaid(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const lines = value.filter((line): line is string => typeof line === 'string' && KNOWN.has(line));
  return lines.filter((line, i) => line !== lines[i - 1]).slice(-MIRA_BAR_SAID_MAX);
}
