import { english } from './en';

export const paymentMethodsEnglish: Record<string, string> = {
  'виртуальных USDT': 'virtual USDT',
  'NOWPayments · Боевой': 'NOWPayments · Live',
  'Боевой баланс': 'Live balance',
  'Реальные средства. Этот баланс хранится отдельно от тестового баланса клуба. Ставки на реальные средства пока недоступны.': 'Real funds. This balance is separate from the club test balance. Real-money wagers are not available yet.',
  'EUR · Демо': 'EUR · Demo',
  '◈ {0} EUR · Демо': '◈ {0} EUR · Demo',
  'Виртуальные средства для игр, ателье и поединков.': 'Virtual funds for games, the atelier and duels.',
  'Денежный баланс хранится отдельно. Виртуальные средства нельзя вывести.': 'The cash balance is separate. Virtual funds cannot be withdrawn.',
  'Аккаунт изменился. Проверь баланс после входа.': 'The account changed. Check the balance after signing in.',
  'Создаётся': 'Creating',
  'Подтверждается': 'Confirming',
  'Зачисляется': 'Crediting',
  'Оплачен частично': 'Partially paid',
  'Ожидает проверки': 'Awaiting review',
  'Ожидает места на игровом балансе': 'Waiting for room on the game balance',
  'Зачислено': 'Credited',
  'Этот способ оплаты удалён. Пополняй баланс через кассу клуба.': 'This payment method was removed. Top up through the club cashier.',
};

Object.assign(paymentMethodsEnglish, {
  "Денежный баланс": "Cash balance",
  "Оплати Stars в боте. Подтверждённый платёж пополнит денежный баланс в USDT.": "Pay with Stars in the bot. Confirmed payments credit your cash balance in USDT.",
  "Количество Stars": "Number of Stars",
  "Принимаю": "I accept the",
  "условия оплаты": "payment terms",
  "Создать счёт Stars": "Create Stars invoice",
  "Оплатить в Telegram": "Pay in Telegram",
  "Проверить сохранённый платёж Stars": "Check saved Stars payment",
  "Платёж Stars не подтверждён.": "Stars payment is not confirmed.",
  "Счёт создан. Открой ссылку «Оплатить в Telegram» ниже.": "Invoice created. Open the Pay in Telegram link below.",
  "Возврат Stars, требуется сверка": "Stars refunded, review required",
  "{0} Stars: {1} USDT на баланс": "{0} Stars: {1} USDT to your balance"
});
Object.assign(paymentMethodsEnglish, {
  "Telegram не подтвердил операцию. Проверь тот же платёж позже.": "Telegram did not confirm the operation. Check the same payment later.",
  "Укажи от 100 до 10 000 Stars и прими условия оплаты.": "Choose 100 to 10,000 Stars and accept the payment terms.",
  "Нельзя изменить сохранённый платёж Stars.": "A saved Stars payment cannot be changed.",
  "Оплата Telegram Stars пока не подключена.": "Telegram Stars payments are not connected yet.",
  "Подожди минуту перед новым платежом Stars.": "Wait a minute before creating another Stars payment.",
  "Вывод приостановлен: требуется сверка возврата Stars. Обратись в поддержку.": "Withdrawals are paused while a Stars refund is reviewed. Contact support.",
  "Платёж Stars уже использован.": "This Stars payment has already been used."
});
Object.assign(paymentMethodsEnglish, { 'Баланс хранится в USDT.': 'Your balance is held in USDT.' });
Object.assign(paymentMethodsEnglish, {
  'Оплатить можно из кошелька в Telegram, другого криптокошелька или с биржи, если они поддерживают выбранную монету и сеть.':
    'Pay from a wallet in Telegram, another crypto wallet or an exchange that supports the selected asset and network.',
});
Object.assign(paymentMethodsEnglish, {
  "Оплата USDT или USDC в удобной сети на странице Trybit. На баланс поступает сумма, которая дошла после комиссии Trybit.": "Pay with USDT or USDC on the network you prefer on the Trybit page. Your balance receives the amount that arrives after the Trybit fee.",
  "Сумма в USDT": "Amount in USDT",
  "Перейти к оплате Trybit": "Continue to Trybit payment",
  "Проверить сохранённый платёж Trybit": "Check saved Trybit payment",
  "Платёж Trybit не подтверждён.": "Trybit payment is not confirmed.",
  "Счёт не подтверждён": "Invoice not confirmed",
  "Ожидает оплаты": "Awaiting payment",
  "Счёт истёк": "Invoice expired",
  "Требуется проверка": "Review required",
  "Тестовый платёж, без зачисления": "Test payment, not credited",
  "Оплатить": "Pay",
  "Проверь сумму пополнения.": "Check the top-up amount.",
  " · зачислено {0} USDT": " · credited {0} USDT",
  "Укажи сумму от {0} до {1} USDT.": "Enter an amount from {0} to {1} USDT.",
  "Счёт создан. Нажми «Оплатить» ниже: страница Trybit откроется в новой вкладке.": "Invoice created. Press Pay below: the Trybit page opens in a new tab.",
  "Trybit не подтвердил счёт. Проверь историю ниже или создай новый платёж.": "Trybit did not confirm the invoice. Check the history below or create a new payment.",
  "Trybit не подтвердил операцию. Проверь тот же платёж позже.": "Trybit did not confirm the operation. Check the same payment later.",
  "Нельзя изменить сохранённый платёж Trybit.": "A saved Trybit payment cannot be changed.",
  "Оплата через Trybit пока не подключена.": "Trybit payments are not connected yet.",
  "Оплата через Trybit пока не подключена для этого аккаунта.": "Trybit payments are not connected for this account yet.",
  "Подожди минуту перед новым платежом.": "Wait a minute before creating another payment.",
  "Платёж Trybit уже использован.": "This Trybit payment has already been used."
});
Object.assign(english, paymentMethodsEnglish);
