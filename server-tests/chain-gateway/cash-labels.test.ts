import assert from 'node:assert/strict';
import test from 'node:test';
import { cashLabel } from '../../src/ui/GameMoneyLabels';

test('the labels of a game read in dollars on the money of the cashier', () => {
  const labels: Record<string, string> = {
    'USDT': 'USD', ' USDT ': ' USD ', '0.10 USDT per field': '0.10 USD per field', 'Ставка, USDT': 'Ставка, USD',
    'Общая ставка делится в сотых USDT. Остаток получают первые.': 'Общая ставка делится в сотых USD. Остаток получают первые.',
    'USDT USDT,USDT': 'USD USD,USD',
    // The old test network has nothing to do with the money of the cashier.
    'Недостаточно USDT (Nile) для ставки.': 'Недостаточно USD для ставки.', 'USDT · NILE': 'USD', 'Выше или ниже · USDT · Nile': 'Выше или ниже · USD',
    'РОЯЛЬ / ИГРОВОЙ БАЛАНС': 'РОЯЛЬ / БАЛАНС', 'Общий игровой баланс': 'Общий баланс', 'Игровой баланс': 'Баланс', 'выплата с игрового баланса': 'выплата с баланса',
    'ROYAL / PLAY BALANCE': 'ROYAL / BALANCE', 'Shared play balance': 'Shared balance', 'Play balance': 'Balance',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(labels).map(text => [text, cashLabel(text)])), labels);
});

test('other words stay, and a corrected label is not corrected again', () => {
  for (const text of ['USDTs', 'my_USDT', 'USDT1', 'НеUSDT', 'USDC', '1 USD', 'display balance', 'Баланс игрока', '']) assert.equal(cashLabel(text), text);
  for (const text of ['USDT · NILE', 'Общий игровой баланс USDT']) assert.equal(cashLabel(cashLabel(text)), cashLabel(text));
});
