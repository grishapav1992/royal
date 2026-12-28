import { language } from '../i18n/index';
import { CLUB_OWNER, ownerReady } from './owner';

// Only the fixed guide text contains markup. Never interpolate a URL fragment or player data.
const text = (ru: string, en: string) => language === 'en' ? en : ru;
const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const email = escape(CLUB_OWNER.email);
const contact = `<a href="mailto:${email}">${email}</a>`;
const operator = ownerReady ? `<p>${escape(CLUB_OWNER.name)}<br>${escape(CLUB_OWNER.address)}<br>${contact}</p>` : '';
const adr = ownerReady ? `<p>${text('Служба разрешения споров', 'Dispute resolution provider')} (ADR) · ${escape(CLUB_OWNER.adrName)}<br>${escape(CLUB_OWNER.adrContact)}</p>` : '';

const ageRule = text(
  'Играть можно с 18 лет и только там, где это разрешено. Если местный закон требует большего возраста, действует он.',
  'You must be at least 18 and allowed to play where you are. A higher local minimum age takes precedence.',
);

export const sections = [
  {
    id: 'terms', title: text('Правила клуба', 'Club rules'),
    content: text(`
      <p>В «Рояле» можно открыть игру из каталога или зайти в клуб с персонажем. В обоих режимах ты используешь один аккаунт.</p>
      <h2>Кто может играть</h2>
      <p>${ageRule} Не передавай аккаунт другим людям и выходи из него на общем устройстве.</p>
      <h2>Перед ставкой</h2>
      <p>Проверь выбранный баланс, стоимость раунда и таблицу выплат в самой игре. Покупка бонуса или особый режим могут стоить дороже обычной ставки. Можно потерять всю ставку.</p>
      <p>Если связь оборвалась, открой ту же игру и проверь результат предыдущего раунда перед новой ставкой. Если баланс вызывает вопросы, сохрани время и сумму операции для <a href="#complaints">обращения</a>.</p>
      <h2>Деньги и бонусы</h2>
      <p>До пополнения прочитай <a href="#payments">условия платежей</a>. Для промокодов действуют <a href="#bonuses">отдельные условия</a>.</p>
      <h2>Общение в клубе</h2>
      <p>Сообщения в общем чате видят другие игроки. Не публикуй чужие данные и платёжные реквизиты. Никому не сообщай коды входа.</p>`, `
      <p>At Royal you can open a game from the catalogue or join the club with a character. Both modes use the same account.</p>
      <h2>Who can play</h2>
      <p>${ageRule} Keep your account private and sign out on shared devices.</p>
      <h2>Before placing a bet</h2>
      <p>Check which balance you are using, the cost of the round and the paytable in the game. A bonus purchase or a special mode can cost more than an ordinary bet. You may lose your entire stake.</p>
      <p>If you disconnect, reopen the same game and check the last result before placing another bet. For a <a href="#complaints">balance enquiry</a>, keep a record of the time and amount.</p>
      <h2>Funds and bonuses</h2>
      <p>Read the <a href="#payments">payment conditions</a> before depositing. <a href="#bonuses">Separate conditions</a> apply to promo codes.</p>
      <h2>Club chat</h2>
      <p>Other players can see the public chat. Keep personal information, payment details and login codes out of chat.</p>`) + operator + adr,
  },
  {
    id: 'payments', title: text('Платежи и вывод', 'Payments and withdrawals'),
    content: text(`
      <p>Баланс кассы считается в долларах. Если касса сообщает, что платежи не подключены, пополнить её пока нельзя.</p>
      <h2>Как пополнить</h2>
      <p>Открой кассу и выбери сеть. Касса покажет твой личный адрес и монету, которую принимает. Переведи сумму из своего кошелька и нажми «Я отправил перевод». Перевод другой монетой или в другой сети не зачислится, и деньги можно потерять.</p>
      <p>Монета зачисляется один к одному. Комиссию сети платит отправитель. Переводы меньше минимума копятся и зачисляются вместе, когда наберут минимум. Если сеть отмечена как тестовая, отправляй на этот адрес только тестовые монеты.</p>
      <h2>Как вывести</h2>
      <p>Каждую заявку на вывод проверяет администратор. Касса показывает лимиты на один вывод и на 24 часа до отправки заявки. Проверь сеть и адрес: перевод на ошибочный адрес вернуть нельзя. Пока вывод не отправлен, его можно отменить, и деньги вернутся на баланс.</p>
      <h2>Перевод не появился</h2>
      <p>Сверь в своём кошельке сеть, монету и адрес, затем открой «Историю» в кассе. Не повторяй перевод, пока не выяснишь судьбу первого. Некоторые переводы проверяет администратор, это занимает больше времени. Для <a href="#complaints">обращения</a> сохрани сумму, сеть, адрес и идентификатор перевода.</p>
      <p>Если сеть отменила перевод, который касса уже зачислила, его сумма снимается с баланса.</p>
      <p>NOWPayments Sandbox в окне игрового баланса имитирует платёж. Не переводи туда настоящие средства.</p>`, `
      <p>The cashier balance is kept in dollars. If the cashier says payments are not connected, you cannot top it up yet.</p>
      <h2>Topping up</h2>
      <p>Open the cashier and choose a network. It shows your personal address and the coin it accepts. Send the amount from your own wallet and press “I sent the transfer”. A different coin or network will not be credited and the money may be lost.</p>
      <p>Coins are credited one to one. The sender pays the network fee. Transfers below the minimum add up and are credited together once they reach it. If a network is marked as a test one, send only test coins to that address.</p>
      <h2>Withdrawing</h2>
      <p>An administrator reviews every withdrawal request. The cashier shows the limits for one withdrawal and for 24 hours before you submit it. Check the network and address: a transfer to a wrong address cannot be returned. Until a withdrawal is sent you can cancel it, and the money goes back to your balance.</p>
      <h2>Missing transfers</h2>
      <p>Check the network, coin and address in your own wallet, then open History in the cashier. Find out what happened to the first transfer before sending another. Some transfers are reviewed by an administrator and take longer. For an <a href="#complaints">enquiry</a>, keep the amount, network, address and transaction ID.</p>
      <p>If the network cancels a transfer that was already credited, its amount is taken off the balance.</p>
      <p>NOWPayments Sandbox in the play balance window simulates a payment. Do not send real funds to it.</p>`),
  },
  {
    id: 'bonuses', title: text('Бонусы и промокоды', 'Bonuses and promo codes'),
    content: text(`
      <p>Промокод действует один раз и только для аккаунта получателя. Проверь в предложении срок активации, игру, количество и стоимость вращений или процент и максимальную сумму бонуса.</p>
      <h2>Как получить награду</h2>
      <ul>
        <li>Введи код в кошельке или в «Моих наградах». Мгновенные вращения появятся в наградах.</li>
        <li>Для кода с пополнением сначала активируй код, затем проверь минимальную сумму и срок пополнения. Одно пополнение подходит только для одного кода.</li>
        <li>Код на вращения с условием пополнения принимает пополнение через кассу. Код с процентом к пополнению действует только для тестового баланса.</li>
        <li>Код из приглашения привязан к почте, на которую пришло письмо. Открой ссылку из письма и войди с этой почтой, и вращения появятся в наградах. Если ты зашёл на сайт без ссылки, введи слово из письма в «Моих наградах».</li>
        <li>Когда ты играешь на деньги кассы, выигрыш бесплатных вращений приходит на твой баланс, его можно вывести. Клуб разыгрывает такие подарки в пределах суточной суммы на всех игроков. Если она закончилась, вращения сохраняются.</li>
      </ul>
      <p>Бонус ограничен указанным максимумом и свободным местом на игровом балансе. Для этих промокодов дополнительный отыгрыш не требуется. Награды на тестовом балансе вывести нельзя.</p>`, `
      <p>A code can be used once, by the account that received it. Check the offer for its expiry, eligible game, spin count and value, or the percentage and maximum bonus.</p>
      <h2>Claiming a reward</h2>
      <ul>
        <li>Enter the code in the wallet or My rewards. Instant spins appear in your rewards.</li>
        <li>For a deposit code, activate the code first and check the minimum and deadline. One deposit can qualify for only one code.</li>
        <li>A code for spins that asks for a deposit accepts a deposit through the cashier. A code for a percentage of a deposit works on the test balance only.</li>
        <li>An invitation code belongs to the email address that received it. Open the link in the letter and sign in with that address, and the spins appear in your rewards. If you came to the site without the link, enter the word from the letter in My rewards.</li>
        <li>When you play with cashier money, wins of free spins go to your balance and can be withdrawn. The club gives such prizes within a daily sum for all players. When it runs out, your spins are saved.</li>
      </ul>
      <p>The bonus is capped by the offer and the room left on the game balance. These codes have no additional wagering requirement. Rewards on the test balance cannot be withdrawn.</p>`),
  },
  {
    id: 'verification', title: text('Проверки и безопасность', 'Verification and security'),
    content: text(`
      <h2>Возраст и личность</h2>
      <p>При входе клуб просит подтвердить возраст. Ответ «Да, мне есть 18» фиксирует твоё заявление. Проверка личности по документам (KYC) требует отдельной процедуры.</p>
      <h2>Защита платежей и противодействие отмыванию денег (AML)</h2>
      <p>Используй только свои платёжные средства. Не принимай и не переводи деньги по просьбе других игроков. Если статус операции изменился на «Требуется проверка», сохрани её номер и проверь историю в кассе.</p>
      <p>Не отправляй в чат или по почте документы, код входа, закрытые ключи или фразу восстановления кошелька. Вход идёт по коду из письма, поэтому береги доступ к своей почте. При подозрении на чужой вход смени пароль от почты, проверь историю операций и напиши оператору.</p>`, `
      <h2>Age and identity</h2>
      <p>The club asks you to confirm your age at sign-in. Selecting “Yes, I’m 18 or older” records your declaration. Document-based identity verification (KYC) is a separate procedure.</p>
      <h2>Payment safety and anti-money laundering (AML)</h2>
      <p>Use your own payment methods. Do not receive or forward money for other players. If a transaction requires review, keep its reference and check your cashier history.</p>
      <p>Keep documents, login codes, private keys and wallet recovery phrases out of chat and email. You sign in with a code sent by email, so protect your mailbox. If you suspect someone accessed your account, change your email password, review your transactions and contact the operator.</p>`),
  },
  {
    id: 'responsible', title: text('Ответственная игра', 'Responsible play'),
    content: text(`
      <p><strong>18+.</strong> Азартные игры могут вызвать зависимость. Выигрыш не гарантирован. Не играй на заёмные деньги или на средства для обязательных расходов.</p>
      <h2>Как сделать паузу</h2>
      <p>До игры задай бюджет и поставь таймер. Если хочется отыграться, скрыть траты или превысить бюджет, останови автоигру, выйди из аккаунта и поговори с близким человеком.</p>
      <h2>Самоисключение</h2>
      <p>Выход из аккаунта и отписка от писем не блокируют повторный вход. Если тебе нужно ограничить доступ к азартным играм на устройстве, можно использовать бесплатный блокировщик <a href="https://betblocker.org/">BetBlocker</a>. Он не оформляет самоисключение в клубе.</p>
      <p>Если нужна помощь, на сайте <a href="https://gamblingtherapy.org/">Gambling Therapy</a> есть материалы для игроков и близких, а также контакты специалистов.</p>`, `
      <p><strong>18+.</strong> Gambling can be addictive. Winnings are never guaranteed. Do not gamble with borrowed money or money you need for bills.</p>
      <h2>Taking a break</h2>
      <p>Set a budget and a timer before playing. If you feel an urge to chase losses, hide spending or go over budget, stop autoplay, sign out and talk to someone you trust.</p>
      <h2>Self-exclusion</h2>
      <p>Signing out or unsubscribing from emails still lets you sign back in. You can use <a href="https://betblocker.org/">BetBlocker</a> to limit access to gambling sites on your device for free. This does not register a self-exclusion request with the club.</p>
      <p>For independent support, <a href="https://gamblingtherapy.org/">Gambling Therapy</a> offers resources for players and families and ways to reach specialists.</p>`) +
      (ownerReady ? `<p>${text('Контакт оператора', 'Contact the operator')} · ${contact}</p>` : ''),
  },
  {
    id: 'privacy', title: text('Конфиденциальность', 'Privacy'),
    content: text(`
      <p>Для входа и защиты аккаунта клуб использует почту, игровой псевдоним, персонажа, ответ о возрасте с датой, историю входов и неудачных попыток. Пароль для входа не нужен. IP-адрес помогает ограничивать подбор кодов и массовую регистрацию.</p>
      <h2>Игры, платежи и общение</h2>
      <ul>
        <li>Клуб ведёт баланс и историю ставок, выигрышей, пополнений, наград и промокодов. Касса хранит адреса пополнения и вывода, суммы и идентификаторы переводов. Сами переводы видны всем в публичной сети. Адрес отправителя касса может проверять по санкционному списку и через сервис MistTrack.</li>
        <li>В сторонних играх Casino API Pro получает внутренний номер игрока, ставки и результаты.</li>
        <li>Последние сообщения общего чата доступны другим игрокам. Не оставляй в них личные сведения.</li>
        <li>Для диалогов с Мирой клуб хранит последние реплики и запомненные сведения. Сервисы ответов (codex.sale, Venice, A6API) могут получать этот контекст и описание образа.</li>
        <li>На вопросы в поддержке отвечает автоматический помощник. Для ответа сервис A6API или codex.sale получает последние сообщения и скриншоты разговора, баланс, последние операции кассы, ставки и выигрыши без твоей почты и адресов кошельков. Закрывай лишнее на скриншоте до отправки.</li>
        <li>Если вопрос передан оператору, сотрудник клуба видит переписку, скриншоты, псевдоним, баланс и последние операции. Разговор без заявки хранится 30 дней, скриншоты заявки удаляются через 30 дней после последнего сообщения в ней или её решения.</li>
        <li>Ателье сохраняет описание и готовый образ. Для генерации codex.sale получает описание и приложенный образец. Клуб удаляет образец после генерации.</li>
      </ul>
      <p>При подключении через Cloudflare этому сервису виден IP-адрес. Поставщики услуг могут обрабатывать данные в других странах.</p>
      <h2>Письма клуба</h2>
      <p>При регистрации и каждом входе мы отправляем на почту код из 6 цифр. Для этих писем подписка не нужна. Сервис mail.fresh-royal.xyz получает адрес и код.</p>
      <p>До регистрации можно получить приглашение с промокодом. Для него почтовый сервис получает адрес, промокод и ссылки. После отправки, отмены или окончания срока промокода клуб удаляет адрес и ссылки из очереди, а для проверки кода и отказа хранит хеш адреса. Отказаться от приглашений можно по ссылке в каждом письме. Приглашение не подключает подписку.</p>
      <p>Для рассылки клуба с промокодами и новостями нужны отдельное согласие и подтверждение почты. Играть можно и без подписки. При отправке UniOne получает адрес и текст письма и может учитывать открытия и переходы по ссылкам.</p>
      <p>Отписаться можно в настройках или по ссылке из письма. Клуб сохраняет даты согласия, подтверждения, отказа и отписки.</p>
      <h2>Хранение и запросы</h2>
      <p>Данные аккаунта хранятся, пока он открыт. Сроки для браузера указаны в разделе <a href="#cookies">Cookie</a>. Можно обратиться к оператору за копией данных, исправлением или удалением, возразить против обработки или отозвать согласие на рассылку. Сохрани копию обращения. Если ответ тебя не устроит, можно обратиться в орган защиты данных своей страны.</p>`, `
      <p>For access and account security, Royal uses your email, nickname, character, dated age declaration and records of sign-ins and failed attempts. No password is needed to sign in. IP addresses help prevent code guessing and bulk registrations.</p>
      <h2>Games, payments and conversations</h2>
      <ul>
        <li>Royal keeps your balance, bets, winnings, deposits, rewards and promo records. The cashier stores deposit and withdrawal addresses, amounts and transaction IDs. The transfers themselves are visible to everyone on the public network. The cashier may check the sender’s address against a sanctions list and with the MistTrack service.</li>
        <li>For third-party games, Casino API Pro receives the internal player ID, stakes and results.</li>
        <li>Other players can see recent public chat messages. Keep personal information out of chat.</li>
        <li>Royal stores recent conversations with Mira and the details she remembers. Response providers (codex.sale, Venice, A6API) may receive that context and your character description.</li>
        <li>An automatic assistant answers support questions. To reply, A6API or codex.sale receives the recent messages and screenshots of the conversation, your balance, latest cashier operations, stakes and wins, without your email or wallet addresses. Hide anything unnecessary in a screenshot before you send it.</li>
        <li>If the question goes to an operator, a member of the club’s staff sees the conversation, screenshots, nickname, balance and latest operations. A conversation without a ticket is kept for 30 days, and screenshots of a ticket are deleted 30 days after its last message or after it is solved.</li>
        <li>The studio stores your description and finished image. For generation, codex.sale receives the description and optional reference image. Royal deletes the reference after generation.</li>
      </ul>
      <p>Cloudflare sees your IP address when connections go through it. Providers may process data in other countries.</p>
      <h2>Club emails</h2>
      <p>When you register and each time you sign in, we email you a 6-digit code. You do not need a subscription for these messages. The email service mail.fresh-royal.xyz receives your email address and the code.</p>
      <p>You may receive an invitation with a promo code before you register. For it the email service receives the address, the code and the links. Once the letter is sent or cancelled, or the promo code expires, Royal removes the address and links from the queue and keeps a hash of the address to check the code and any opt-out. Every invitation has an opt-out link. An invitation does not subscribe you to club emails.</p>
      <p>Club emails with promo codes and news require separate consent and email confirmation. You can play without subscribing. UniOne receives the address and email content and may record opens and link clicks.</p>
      <p>Unsubscribe in settings or through the link in an email. Royal records dates of consent, confirmation, refusal and unsubscription.</p>
      <h2>Retention and requests</h2>
      <p>Account data is kept while the account is open. See <a href="#cookies">Cookies</a> for browser storage periods. You can contact the operator for access, correction or deletion, to object to processing or to withdraw email consent. Keep a copy of the request. If you are dissatisfied with the response, you can contact your local data protection authority.</p>`) +
      (ownerReady ? text(
        `<p>После закрытия аккаунта история игр и платежей хранится ${escape(CLUB_OWNER.retention)}. Напиши с почты аккаунта на ${contact}.</p>`,
        `<p>After account closure, game and payment records are kept for ${escape(CLUB_OWNER.retentionEn)}. Write to ${contact} from your account email.</p>`
      ) : ''),
  },
  {
    id: 'cookies', title: text('Cookie и настройки', 'Cookies and settings'),
    content: text(`
      <p>Клуб использует служебные cookie для входа и защиты аккаунта.</p>
      <ul>
        <li><b>royal_session</b> подтверждает вход и обновляется каждый час.</li>
        <li><b>royal_refresh</b> продлевает вход. Действует 30 дней после последнего посещения. Выход из аккаунта завершает сеанс.</li>
        <li><b>royal_code</b> связывает код из письма с браузером, который его запросил, и действует один час.</li>
        <li><b>royal_device</b> помогает узнать знакомый браузер при входе и действует до 400 дней.</li>
      </ul>
      <h2>Как управлять данными</h2>
      <p>Язык, звук и недавние игры сохраняются в памяти браузера. После перехода по ссылке из приглашения вкладка помнит его 30 минут. Их можно удалить в настройках браузера вместе с данными сайта. При удалении cookie потребуется снова войти. Очистка браузера не удаляет аккаунт или историю операций.</p>`, `
      <p>Royal uses cookies for sign-in and account security.</p>
      <ul>
        <li><b>royal_session</b> confirms your sign-in and is renewed every hour.</li>
        <li><b>royal_refresh</b> keeps you signed in for 30 days after your last visit. Signing out ends the session.</li>
        <li><b>royal_code</b> links the code from the email to the browser that requested it and lasts one hour.</li>
        <li><b>royal_device</b> helps recognise your browser at sign-in for up to 400 days.</li>
      </ul>
      <h2>Managing your data</h2>
      <p>Your browser stores language, sound settings and recent games. After you open an invitation link, the tab remembers it for 30 minutes. You can remove these in your browser’s site data settings. Clearing cookies signs you out. Clearing the browser leaves your account and transaction history intact.</p>`),
  },
  {
    id: 'complaints', title: text('Обращения и жалобы', 'Enquiries and complaints'),
    content: operator + text(`
      <p>Вопрос можно задать в окне «Поддержка»: кнопка находится в шапке сайта после входа. Сначала ответит автоматический помощник. Если вопрос должен решать человек, помощник создаст заявку с номером, и в этом же окне ответит оператор.</p>
      <p>Если результат раунда или сумма в кассе расходятся с ожидаемыми, сохрани сведения об операции. Не повторяй ставку или платёж, чтобы проверить, что произошло.</p>
      <h2>Что приложить к обращению</h2>
      <ul>
        <li>Дату, время, часовой пояс и адрес сайта.</li>
        <li>Для игры укажи её название, номер раунда, ставку и сумму выигрыша. Для платежа укажи сумму, сеть, адрес и идентификатор перевода.</li>
        <li>Опиши, что произошло, какого результата ты ожидал и что просишь проверить.</li>
      </ul>
      <p>Сохрани переписку и подтверждение обращения. Скрой личные сведения на снимках экрана. Не публикуй платёжные данные и документы в общем чате.</p>`, `
      <p>You can ask in the Support window: its button is in the site header after you sign in. An automatic assistant replies first. If a question needs a person, the assistant creates a numbered ticket and an operator replies in the same window.</p>
      <p>If a round result or cashier amount differs from what you expected, keep the transaction details. Do not repeat a bet or payment to check what happened.</p>
      <h2>What to include</h2>
      <ul>
        <li>The date, time, time zone and site address.</li>
        <li>For a game, include the title, round ID, stake and winnings. For a payment, include the amount, network, address and transaction ID.</li>
        <li>Describe what happened, what you expected and what you want reviewed.</li>
      </ul>
      <p>Keep the correspondence and confirmation of your enquiry. Redact personal details in screenshots. Keep documents and payment information out of public chat.</p>`) + adr,
  },
  {
    id: 'age', title: '18+',
    content: `<p>${ageRule}</p>`,
  },
];
