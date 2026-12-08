// English text of the HEATWAVE module. Keys are the Russian source strings; `tr` keys use {0}, {1} for values.
// The module carries its own dictionary, so English does not wait for a host release.
export const HEATWAVE_EN: Readonly<Record<string, string>> = {
  // reel symbols
  'Очки': 'Sunglasses', 'Золото': 'Gold', 'Часы': 'Watch', 'Бриллиант': 'Diamond', 'Кабриолет': 'Convertible',
  'Маска': 'Mask', 'Телефон с наводкой': 'Tip-off phone', 'Сирена': 'Siren',
  // crew
  'Искра': 'Spark', 'Хакер': 'Hacker', 'Один лишний пересъём на каждом объекте': 'One extra respin at every target',
  'Шина': 'Tyre', 'Водитель': 'Driver', 'При облаве остаётся 3/4 добычи вместо половины': 'In a raid the crew keeps 3/4 of the loot instead of half',
  'Дед': 'Gramps', 'Медвежатник': 'Safecracker', 'Цель каждого объекта на один мешок меньше': 'Every target needs one bag less',
  'Танк': 'Tank', 'Громила': 'Muscle', 'Один раз за дело гасит облаву': 'Stops one raid per heist',
  'низкий': 'low', 'средний': 'medium', 'высокий': 'high',
  'Ювелирный': 'Jeweller', 'Яхта-казино': 'Casino yacht', 'Банк': 'Bank',
  // modes
  'Обычный спин': 'Regular spin', 'Три телефона с наводкой запускают ограбление': 'Three tip-off phones start a heist',
  'Горячий район': 'Hot district', 'Наводки вдвое чаще, спин в 1,5 раза дороже': 'Tip-offs twice as often, spin costs 1.5×',
  'Купить наводку': 'Buy a tip-off', 'Сразу на дело: ювелирный, яхта, банк': 'Straight to the job: jeweller, yacht, bank',
  'Сразу в банк': 'Straight to the bank', 'Только банк: 6 мешков и 3 звезды розыска': 'Bank only: 6 bags and 3 wanted stars',
  // news
  'Порт-Корал. Новости': 'Port Coral News', 'П': 'P',
  'У ювелирного на Оушен-драйв второй час стоит розовый кабриолет. Полиция «не видит причин для беспокойства».':
    'A pink convertible has been parked outside the jeweller on Ocean Drive for two hours. Police see “no cause for concern”.',
  'Полиция Порт-Корала усилила патрули у марины. Яхтсмены недовольны.': 'Port Coral police step up patrols at the marina. Yacht owners are not amused.',
  'В казино на яхте «Коралл» сегодня закрытая вечеринка. Охрана в гавайских рубашках.': 'Private party tonight at the Coral casino yacht. Security wears Hawaiian shirts.',
  'Банк на Бэй-стрит меняет замки хранилища. Подрядчик пока неизвестен.': 'The bank on Bay Street is replacing its vault locks. The contractor remains unknown.',
  'Жара в Порт-Корале бьёт рекорды. Мэр советует не выходить без солнечных очков.': 'Port Coral heat breaks records. The mayor advises never leaving home without sunglasses.',
  'Свидетели видели у пристани фургон без номеров. Владелец уверяет, что везёт мороженое.': 'Witnesses saw a van without plates at the pier. The owner insists it carries ice cream.',
  // header and status
  'ОГРАБЛЕНИЕ В ПОРТ-КОРАЛЕ': 'A HEIST IN PORT CORAL', 'СБОР БАНДЫ': 'ASSEMBLE THE CREW', 'ДЕЛО СДЕЛАНО': 'JOB DONE',
  'Виртуальные ставки': 'Virtual stakes', 'Об игре': 'About the game', 'Музыка и звуки': 'Music and sounds', 'Музыка': 'Music', 'Звуки': 'Sounds',
  'громкость выровнена, края треков сглажены.': 'loudness matched, track edges smoothed.', 'сведены из нескольких записей.': 'layered from several recordings.', 'Включить звук': 'Sound on', 'Выключить звук': 'Sound off',
  'Войди в аккаунт, чтобы играть.': 'Sign in to play.', 'Крутим барабаны…': 'Spinning the reels…', 'Ждём подтверждения сервера…': 'Waiting for the server to confirm…',
  'Наводка! Собираем банду…': 'Tip-off! Assembling the crew…', 'Без выигрыша': 'No win',
  'Возврат {0} из {1}': 'Return {0} of {1}', 'Выигрыш {0}': 'Win {0}',
  'Ответ сервера не получен. Раунд сохранён.': 'No reply from the server. The round is saved.', 'Проверить раунд': 'Check round',
  'Баланс не загружен.': 'Balance not loaded.', 'Обновить': 'Refresh',
  'Этот раунд сохранён по другим правилам. Обнови страницу, ставка не списывается повторно.': 'This round was saved under other rules. Reload the page; the stake will not be charged again.',
  'Сначала завершится операция в другой игре.': 'An operation in another game must finish first.', 'Не удалось выполнить ход.': 'The move could not be completed.',
  // base screen
  'Главари банды Кора и Дэкс': 'Gang leaders Cora and Dex', 'Барабаны': 'Reels', '{0} за спин': '{0} per spin',
  'Баланс': 'Balance', 'Ставка': 'Stake', 'Выигрыш': 'Win', 'Крутить': 'Spin', 'Крутить за {0}': 'Spin for {0}',
  'Уменьшить ставку': 'Decrease stake', 'Увеличить ставку': 'Increase stake', 'Быстрый выбор ставки': 'Quick stake choice', '0,10–100,00, шаг 0,01': '0.10–100.00, step 0.01',
  // crew screen
  'Кого берём на дело?': 'Who joins the job?', 'Выбери двоих. Любой состав даёт одинаковую среднюю отдачу, меняется только разброс.': 'Pick two. Every crew has the same average return; only the spread differs.',
  'Старт дела: {0} мешка у ювелирного, звёзд розыска {1}': 'Heist start: {0} bags at the jeweller, {1} wanted stars',
  'Банда': 'Crew', 'В деле': 'In', 'Риск состава: {0}': 'Crew risk: {0}', 'Выбрано {0} из 2': '{0} of 2 chosen', 'На дело': 'Go', 'Продолжение раунда бесплатно': 'The rest of the round is free',
  // heist screen
  'Маршрут ограбления': 'Heist route', '{0}: {1} из 5 звёзд': '{0}: {1} of 5 stars', 'Розыск · ×{0}': 'Wanted · ×{0}',
  'Облава погашена': 'Raid stopped', 'Лишний пересъём': 'Extra respin', 'Добыча в мешках': 'Loot in bags', '× {0} за розыск ≈ {1}': '× {0} for wanted level ≈ {1}',
  'Хранилище: мешков {0} из 15': 'Vault: {0} of 15 bags', 'Каждый новый мешок возвращает пересъёмы к трём': 'Every new bag resets the respins to three',
  'Облава!': 'Raid!', 'Дело сделано': 'Job done', 'Пересъёмы': 'Respins', '{0} из {1}': '{0} of {1}', 'Мешков на объекте': 'Bags at this target', '{0} из 15': '{0} of 15',
  'Цель объекта': 'Target goal', '{0} мешков · {1}': '{0} bags · {1}', 'Цена раунда': 'Round price', 'Продолжение раунда': 'Rest of the round', 'Бесплатно': 'Free', 'Объект': 'Target',
  // decision
  'Хранилище вскрыто. Уходим?': 'The vault is open. Do we leave?', 'Дело закончено. Уходим?': 'The job is over. Do we leave?',
  'Звёзд розыска: {0}. Множитель добычи ×{1}.': 'Wanted stars: {0}. Loot multiplier ×{1}.',
  'Уйти с добычей': 'Leave with the loot', 'Добыча фиксируется, раунд заканчивается.': 'The loot is locked in and the round ends.',
  'Ещё заход': 'One more run', 'Чистый уход ×12': 'Clean getaway ×12', 'Множитель ×{0}': 'Multiplier ×{0}',
  'Шанс {0} из {1}. При облаве остаётся {2}/{3} текущей суммы.': 'Chance {0} in {1}. A raid keeps {2}/{3} of the current amount.',
  'Средняя отдача у обоих вариантов одинакова: решение меняет только риск.': 'Both options have the same average return: the choice only changes the risk.',
  // final
  'Облава. Водитель вывез три четверти добычи': 'Raid. The driver got away with three quarters of the loot', 'Облава. Банда сохранила половину добычи': 'Raid. The crew kept half of the loot',
  'Ушли с добычей': 'Got away with the loot', 'Возврат меньше цены раунда {0}': 'Return below the round price of {0}',
  'Линии на запускающем спине': 'Lines on the triggering spin', 'Множитель': 'Multiplier', 'Итого за раунд': 'Round total', 'Забрать': 'Collect',
  // purchase
  'Цена раунда: {0}': 'Round price: {0}', 'Это {0} ставок по {1}. Списание одно, выбор банды и решения после дела бесплатны.': 'That is {0} stakes of {1}. One charge; choosing the crew and the decisions after the job are free.',
  'Купить за {0}': 'Buy for {0}', 'Отмена': 'Cancel', 'Закрыть': 'Close',
  // about
  'Поле 5×3, 20 постоянных линий входят в одну ставку. Выигрыш линии считается слева направо. Маска заменяет платящие символы, пять масок платят 30 ставок.':
    '5×3 grid, 20 fixed lines included in one stake. Lines pay left to right. The mask replaces paying symbols; five masks pay 30 stakes.',
  'Символ': 'Symbol',
  'Три и более телефонов с наводкой в любом месте запускают ограбление. Сирены на этом спине дают стартовые звёзды розыска.':
    'Three or more tip-off phones anywhere start a heist. Sirens on that spin give starting wanted stars.',
  'Ограбление': 'Heist',
  'Перед делом выбираются двое из четырёх. Объекты идут подряд: ювелирный, яхта-казино, банк. Каждый новый мешок возвращает пересъёмы к {0}. Если цель объекта выполнена, добыча уходит в банк и начинается следующий объект.':
    'Before the job you pick two of four. Targets come in order: jeweller, casino yacht, bank. Every new bag resets the respins to {0}. When a target’s goal is met, its loot is banked and the next target begins.',
  'Звёзды розыска умножают добычу: ×1, ×2, ×3, ×5, ×8. Пятая звезда означает облаву: остаётся половина добычи при ×8, с водителем три четверти.':
    'Wanted stars multiply the loot: ×1, ×2, ×3, ×5, ×8. A fifth star means a raid: the crew keeps half of the loot at ×8, three quarters with the driver.',
  'После дела без облавы можно уйти с добычей или сделать ещё заход. Шанс захода подобран так, что средняя отдача у обоих вариантов одинакова: решение меняет только риск.':
    'After a job without a raid you can leave with the loot or make one more run. The odds are set so both options have the same average return: the choice only changes the risk.',
  'Режимы и цены': 'Modes and prices',
  'Обычный спин: цена равна ставке.': 'Regular spin: the price equals the stake.',
  'Горячий район: спин в 1,5 раза дороже ставки (с округлением вверх до цента), наводки вдвое чаще.': 'Hot district: a spin costs 1.5× the stake (rounded up to the cent), tip-offs twice as often.',
  'Купить наводку: 70 ставок, полное дело с ювелирного.': 'Buy a tip-off: 70 stakes, the full job from the jeweller.',
  'Сразу в банк: 40 ставок, только банк с 6 мешками и 3 звёздами.': 'Straight to the bank: 40 stakes, the bank only with 6 bags and 3 stars.',
  'Сразу в банк: 6 мешков и 3 звезды розыска': 'Straight to the bank: 6 bags and 3 wanted stars',
  'Цена списывается один раз за весь раунд. Выбор банды и решения после дела бесплатны. Все шесть составов банды дают одинаковую среднюю отдачу, отличается только разброс.':
    'The price is charged once for the whole round. Choosing the crew and the decisions after the job are free. All six crews have the same average return; only the spread differs.',
  'Теоретическая отдача 96% в каждом режиме. Наибольший выигрыш ограничен 10 000 ставок.': 'Theoretical return is 96% in every mode. The largest win is capped at 10,000 stakes.',
  'Используется общий виртуальный баланс Royal. Реальных денег и вывода нет.': 'The shared Royal virtual balance is used. No real money and no withdrawals.',
  // redesign: main screen and tip-off drawer
  'Сканер': 'Scanner', 'Телефоны с наводкой': 'Tip-off phones', 'Телефонов с наводкой: {0} из 3': 'Tip-off phones: {0} of 3',
  'ещё один, и банда в деле': 'one more and the crew is in', 'банда в деле': 'the crew is in',
  'Три телефона с наводкой в любом месте поля запускают дело.': 'Three tip-off phones anywhere on the field start the job.',
  'цель {0} мешков': 'goal {0} bags', 'цель {0}': 'goal {0}', 'Звёзды розыска умножают добычу до ×8': 'Wanted stars multiply the loot up to ×8',
  'спин {0}, наводки вдвое чаще': 'spin {0}, tip-offs twice as often', 'за {0}': 'for {0}', 'Наводки': 'Tip-offs',
  'Цена считается от текущей ставки {0}. Списание одно, выбор банды и решения после дела бесплатны.': 'Prices follow the current stake of {0}. One charge; choosing the crew and the decisions after the job are free.',
  'Полное дело: ювелирный, яхта-казино, банк. Это 70 ставок по {0}.': 'The full job: jeweller, casino yacht, bank. That is 70 stakes of {0}.',
  'Только банк: старт с 6 мешками и 3 звёздами розыска. Это 40 ставок по {0}.': 'Bank only: start with 6 bags and 3 wanted stars. That is 40 stakes of {0}.',
  'Перед списанием покажем сумму ещё раз и попросим подтвердить.': 'Before charging we show the amount again and ask you to confirm.',
  // redesign: crew
  'Наводка есть. Возьмите двоих в банду': 'Tip-off in hand. Take two into the crew', 'Каждый помогает по-своему. Выбор бесплатный.': 'Each one helps in their own way. The choice is free.',
  ' и ': ' and ', 'Выберите двоих': 'Pick two', 'Разброс выигрыша': 'Win spread', 'выбрано {0} из 2': '{0} of 2 chosen',
  'Средняя отдача у любой пары одинакова, пара меняет только риск.': 'Every pair has the same average return; the pair only changes the risk.',
  // redesign: heist
  'Розыск': 'Wanted', 'облава': 'raid', 'Розыск: звёзд {0} из 5, множитель ×{1}': 'Wanted: {0} of 5 stars, multiplier ×{1}',
  'Сирена во время пересъёма добавляет звезду. Сирена при четырёх звёздах означает облаву.': 'A siren during a respin adds a star. A siren at four stars means a raid.',
  'Лишний пересъём использован': 'Extra respin used', 'Лишний пересъём готов': 'Extra respin ready', 'Погасит одну облаву': 'Will stop one raid',
  'При облаве сохранит 3/4': 'Keeps 3/4 in a raid', 'Цель на мешок меньше': 'Goal one bag lower',
  'Объект {0} из {1}': 'Target {0} of {1}', 'Цель {0} мешков': 'Goal: {0} bags', 'Мешков до цели': 'Bags to the goal', 'Пересъёмы: {0} из {1}': 'Respins: {0} of {1}',
  'Добыча сейчас': 'Loot now', 'в мешках {0}, ×{1} за розыск': '{0} in bags, ×{1} for wanted level',
  'Цена раунда {0}. Продолжение раунда бесплатно.': 'Round price {0}. The rest of the round is free.',
  // redesign: decision
  'Без риска. Сумма сразу уходит на баланс.': 'No risk. The amount goes straight to the balance.', 'Забрать {0}': 'Collect {0}',
  'вместо ×{0}': 'instead of ×{0}', 'чистый уход вместо ×{0}': 'clean getaway instead of ×{0}', 'Рискнуть': 'Take the risk',
  'Удача {0} из {1}. При облаве останется {2}/{3} текущей суммы.': 'Luck {0} in {1}. A raid keeps {2}/{3} of the current amount.',
  'Средняя отдача у обоих вариантов одинакова: выбор меняет только риск.': 'Both options have the same average return: the choice only changes the risk.',
  // redesign: newspaper
  'Новости Порт-Корала': 'Port Coral News', 'Вечерний выпуск': 'Evening edition', 'Банда ушла с': 'The crew got away with',
  'Ювелирный на Оушен-драйв ограблен средь бела дня': 'Ocean Drive jeweller robbed in broad daylight',
  'Казино на яхте «Коралл» осталось без кассы': 'Coral casino yacht loses its takings',
  'Банк на Бэй-стрит обчищен средь бела дня': 'Bay Street bank cleaned out in broad daylight',
  'Чистый уход: банда растворилась в закате': 'Clean getaway: the crew vanished into the sunset',
  'Облава в Порт-Корале: банда ушла не со всем': 'Raid in Port Coral: the crew did not get away with everything',
  'Кора и Дэкс у розового кабриолета': 'Cora and Dex by the pink convertible',
  'Подозреваемые у розового кабриолета. Снимок очевидца.': 'Suspects by the pink convertible. Photo by a witness.',
  'Ювелирный, казино на яхте и банк за один вечер. К закату след кабриолета потерялся у марины.':
    'The jeweller, the casino yacht and the bank in one evening. By sunset the convertible’s trail went cold at the marina.',
  'Полиция накрыла банду у марины, но водитель успел вывезти три четверти добычи.': 'Police caught up with the crew at the marina, but the driver got away with three quarters of the loot.',
  'Полиция накрыла банду у марины. Банде осталась половина добычи.': 'Police caught up with the crew at the marina. The crew kept half of the loot.',
  'Банда ушла до приезда полиции. Свидетели запомнили только розовый кабриолет.': 'The crew left before the police arrived. Witnesses only remember a pink convertible.',
  'Подробнее': 'Details', 'Скрыть': 'Hide',
};
