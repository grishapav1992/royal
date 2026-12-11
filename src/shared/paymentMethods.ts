export const PAYMENT_METHODS = [
  { id: 'nowpayments-sandbox', name: 'NOWPayments Sandbox', environment: 'sandbox' },
  { id: 'trybit', name: 'Trybit', environment: 'live' },
] as const;

export const RETIRED_PAYMENT_MESSAGE = 'Этот способ оплаты удалён. Пополняй баланс через кассу клуба.';
