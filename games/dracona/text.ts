import { language, t } from '../../src/i18n/index';

// Labels travel with the package. The installed host dictionary can predate them.
const english: Record<string, string> = {
  'Дракона: Наследие Малфоев': 'Dracona: The Malfoy Legacy',
  'Дракона': 'Dracona',
  'НАСЛЕДИЕ МАЛФОЕВ': 'THE MALFOY LEGACY',
  'Изумрудное зелье': 'Emerald potion', 'Фамильное кольцо': 'Family ring', 'Книга заклинаний': 'Spell book',
  'Серебряный ключ': 'Silver key', 'Изумруд': 'Emerald', 'Серебряное перо': 'Silver feather',
  'Исчезающий шкаф': 'Vanishing cabinet', 'Фамильный герб': 'Family crest',
  'Зелье': 'Potion', 'Кольцо': 'Ring', 'Книга': 'Book', 'Ключ': 'Key', 'Перо': 'Feather', 'Перенос': 'Transfer', 'Герб': 'Crest',
  'руна': 'rune',
  'Героиня с волшебной палочкой': 'The heroine with a magic wand',
  'Включить звук': 'Turn sound on', 'Выключить звук': 'Turn sound off', 'Правила игры': 'Game rules', 'Закрыть': 'Close',
  'Игровое поле': 'Playing field', 'Поле: пять столбцов и четыре строки': 'Field: five columns and four rows',
  'По ту сторону': 'The other side', 'Символы для обмена через шкаф': 'Symbols exchanged through the cabinet',
  'Гербы на поле: {0} из 3': 'Crests on the field: {0} of 3',
  'Переносы: {0} из 3': 'Transfers: {0} of 3',
  'Память поместья': 'Memory of the manor',
  'Открываем поместье': 'Opening the manor', 'Поместье не открылось': 'The manor did not open',
  'Загрузка игры': 'Game loading', 'Картинки: {0} из {1}': 'Pictures: {0} of {1}', 'Повторить загрузку': 'Retry loading',
  'Проверь соединение и повтори загрузку. Монеты не списываются.': 'Check your connection and retry. No coins are charged.',
  'Принятый ход сохранён. Повтори загрузку, чтобы его завершить.': 'Your accepted round is saved. Retry loading to finish it.',
  '3 герба дают 8 бесплатных вращений': '3 crests award 8 free spins',
  'Бесплатные вращения': 'Free spins', '{0} из {1}': '{0} of {1}', 'Накоплено': 'Collected',
  'Управление игрой': 'Game controls', 'Баланс': 'Balance', 'Ставка': 'Stake', 'Ставка бонуса': 'Bonus stake',
  'Ставка за вращение': 'Stake per spin', 'Уменьшить ставку': 'Decrease stake', 'Увеличить ставку': 'Increase stake',
  'Скорость': 'Speed', 'Скорость вращений': 'Spin speed', 'Обычная': 'Normal', 'Быстрая': 'Fast', 'Турбо': 'Turbo',
  'ВРАЩАТЬ': 'SPIN', 'МАГИЯ': 'MAGIC', 'БЕСПЛАТНО': 'FREE', 'ПРОВЕРИТЬ': 'CHECK',
  'за {0} {1}': 'for {0} {1}', 'без новой ставки': 'no new stake', 'раунд без новой ставки': 'round without a new stake', 'подожди результат': 'wait for the result',
  'Автоигра': 'Autoplay', 'Выбрать': 'Choose', 'Стоп': 'Stop', 'Стоп…': 'Stopping…', 'Осталось {0}': '{0} left', 'Стоп · {0}': 'Stop · {0}',
  'Завершаем': 'Finishing', 'Открыть автоигру': 'Open autoplay', 'Остановить автоигру, осталось {0}': 'Stop autoplay, {0} left',
  'Каждое вращение стоит {0} {1}': 'Each spin costs {0} {1}', 'Платных вращений': 'Paid spins',
  'Бесплатные вращения не расходуют серию. Остановить её можно в любой момент.': 'Free spins do not use up the series. You can stop it at any time.',
  'Отмена': 'Cancel', 'Старт': 'Start',
  'Собери 5 одинаковых рядом': 'Match 5 of a kind side by side', 'Группы исчезают, сверху падают новые': 'Groups vanish, new ones fall',
  'Подтверждаем ход': 'Confirming the round', 'Двери шкафа откроются с результатом': 'The cabinet doors open with the result',
  'Бесплатное вращение, ставка не списывается': 'Free spin, no stake is debited',
  'Промежуточная сумма раунда': 'Running total of the round', 'Сумма добавится к накопленному в бонусе': 'Added to the bonus total',
  'Перенос {0} из 3: блок меняется местами с резервом': 'Transfer {0} of 3: the block swaps with the reserve',
  'Герб найден: {0} из 3': 'Crests found: {0} of 3', 'Три герба': 'Three crests', 'Бесплатных вращений: {0}': 'Free spins: {0}',
  'Выигрыш раунда': 'Round win', 'Начислено на баланс': 'Credited to the balance', 'Выплата раунда': 'Round payout', 'Меньше ставки раунда': 'Less than the round stake',
  'Магия затихла': 'The magic fades', 'Сделай новый взмах': 'Cast again',
  'Вращение принесло': 'This spin paid', 'Обмен завершён': 'The exchange is over', 'Выплата всей серии после бонуса': 'The whole series pays after the bonus',
  'Бонус открыт': 'The bonus is open', 'Перенос будет в каждом вращении': 'Every spin has a transfer', 'Бонус завершён': 'The bonus is over',
  'Бонус сохранен': 'The bonus is saved', 'Осталось вращений: {0}': 'Spins left: {0}',
  'Последний результат': 'The last result', 'Восстановлен сохранённый раунд': 'The saved round is restored',
  'Вход не выполнен': 'You are not signed in', 'Войди в аккаунт Royal для игры на {0}': 'Sign in to Royal to play with {0}',
  'Раунд не завершён': 'The round is not finished', 'Проверь сохраненный ход. Повторного списания не будет.': 'Check the saved round. There is no second debit.',
  'Сначала проверь незавершенный ход в другой игре.': 'First check the unfinished round in the other game.',
  'Не хватает средств': 'Not enough funds', 'Недостаточно {0}': 'Not enough {0}',
  'Ход не подтверждён': 'The round is not confirmed', 'Результат не подтвержден. Проверь сохраненный ход.': 'The result is not confirmed. Check the saved round.',
  'Не удалось подтвердить ход. Проверь сохраненную операцию.': 'The round could not be confirmed. Check the saved operation.',
  'ПРОДОЛЖИТЬ': 'CONTINUE', 'Поместье пробуждается': 'The manor awakens', 'бесплатных вращений': 'free spins',
  'Шкаф открывается на каждом вращении. Переносы оставляют серебряные руны от ×2 до ×5. Зачарованный резерв иногда приносит четыре одинаковых символа.': 'The cabinet opens on every spin. Transfers leave silver runes from ×2 to ×5. An enchanted reserve sometimes brings four matching symbols.',
  'Магия сохранена': 'The magic is kept', '{0} за бонус': '{0} for the bonus',
  'Серебряные руны гаснут. Поместье снова ждет твоего заклинания.': 'The silver runes fade. The manor awaits your next spell.',
  'Тайны шкафа': 'Secrets of the cabinet',








};

/** Fixed labels only: player data never passes through here. */
export function draconaText(source: string, ...values: (string | number)[]): string {
  const label = language === 'en' && Object.hasOwn(english, source) ? english[source] : t(source);
  return values.length ? label.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)])) : label;
}
