/**
 * Server answers and the frozen game rules are covered by the RTP source hashes, so their stored text keeps
 * the old "demo" and "test" wording. Players see the neutral wording, the same one the interface uses.
 * English versions live in the dictionary under the original Russian keys.
 */
const labelled = /демо(?:баланс|монет)|тестов/i;
const replacements: readonly (readonly [RegExp, string])[] = [
  [/ Только тестовые монеты(?: клуба)?\./g, ''],
  [/в (?:общий )?тестовый кошел[её]к/g, 'на баланс'],
  [/через общий тестовый кошел[её]к/g, 'через общий баланс'],
  [/в тестовом кошельке/g, 'на балансе'],
  [/подключить тестовый кошел[её]к/g, 'подключить кошелёк'],
  [/Недостаточно тестовых USDT/g, 'Недостаточно USDT'],
  [/Недостаточно демомонет/g, 'Недостаточно средств'],
  [/ на демомонеты/g, ''],
  [/не списывают демомонеты/g, 'не списывают средства'],
  [/демобаланс/g, 'баланс'],
  [/Демобаланс/g, 'Баланс'],
];

export function plainMoney(source: string): string {
  if (!labelled.test(source)) return source;
  return replacements.reduce((text, [pattern, value]) => text.replace(pattern, value), source);
}
