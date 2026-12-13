import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAIN_ALERT_LEVEL, CHAIN_HALT_TEXT, CHAIN_ROLE_TEXT, CHAIN_USAGE_LABELS, chainAlertText, chainAttention, chainStatusDisabled,
  type ChainAlertCode, type ChainAlertRow, type ChainGatewayStatus, type ChainHaltKind, type ChainNetworkStatus,
} from '../../src/shared/chainGatewayAdmin';
import { LIMITED_ROUND_MS } from '../../server/chain-gateway/deposits';

const DEPOSIT = 'base-sepolia:0x' + '12ab'.repeat(15) + 'cdef:3';
const DETAIL = 'eth_getLogs failed: provider unreachable';
const PARAMS: Record<ChainAlertCode, Record<string, string | number>> = {
  halt: { seq: 2, kind: 'receipt-mismatch', reason: 'providers disagree on transfer ' + DEPOSIT },
  resume: { seq: 2, reason: 'Сверил перевод в обозревателе блоков' },
  address: {},
  'budget-80': { role: 'primary', used: 80_000, budget: 100_000 },
  'budget-100': { role: 'secondary', used: 100_000, budget: 100_000 },
  poll: { detail: DETAIL }, search: { detail: DETAIL }, safety: { detail: DETAIL }, 'skipped-retry': { detail: DETAIL },
  'set-aside': { block: '950', address: '0x' + 'a'.repeat(40) },
  'set-aside-stuck': { block: '950', address: '0x' + 'a'.repeat(40), attempts: 5 },
  confirm: { deposit: DEPOSIT, detail: DETAIL },
  'confirm-slow': { deposit: DEPOSIT, attempts: 10 },
  review: { deposit: DEPOSIT, units: '50000000', token: 'EURC', cause: 'currency' },
  dropped: {},
};
const NOW = Date.UTC(2026, 11, 13, 12);
const alert = (code: ChainAlertCode, params = PARAMS[code], extra: Partial<ChainAlertRow> = {}): ChainAlertRow =>
  ({ id: 1, day: '2026-12-13', network: code === 'dropped' ? '' : 'base-sepolia', key: code, code, params, firstAt: NOW, lastAt: NOW, repeats: 3, ...extra });
const money = (units: string) => (Number(units) / 1e6).toFixed(2);
const clean = (text: string, label: string) => {
  assert.ok(text.trim().length > 0, label + ' is empty');
  assert.ok(!text.includes('\u2014'), label + ' has a long dash');
  assert.ok(!text.includes('undefined') && !text.includes('{') && !text.includes('NaN'), label + ': ' + text);
};

test('every alert code and halt kind has a title and advice without placeholders or long dashes', () => {
  assert.deepEqual(Object.keys(PARAMS).sort(), Object.keys(CHAIN_ALERT_LEVEL).sort(), 'every code has a level and a sample');
  for (const code of Object.keys(PARAMS) as ChainAlertCode[]) {
    const text = chainAlertText(alert(code), 'Base Sepolia', money);
    clean(text.title, code + ' title'); clean(text.advice, code + ' advice');
  }
  for (const kind of Object.keys(CHAIN_HALT_TEXT) as ChainHaltKind[]) {
    clean(CHAIN_HALT_TEXT[kind].title, kind); clean(CHAIN_HALT_TEXT[kind].advice, kind);
    const text = chainAlertText(alert('halt', { ...PARAMS.halt, kind }), 'Base Sepolia', money);
    assert.ok(text.title.endsWith(CHAIN_HALT_TEXT[kind].title) && text.advice.startsWith(CHAIN_HALT_TEXT[kind].advice), kind);
  }
  assert.deepEqual(Object.keys(CHAIN_HALT_TEXT).sort(), ['chain-id', 'log-range', 'receipt-mismatch', 'unknown']);
  for (const cause of ['ledger', 'currency', 'amount']) {
    const text = chainAlertText(alert('review', { ...PARAMS.review, cause, detail: 'limit' }), 'Base Sepolia', money);
    clean(text.advice, cause);
    assert.match(text.advice, /^(Журнал|Монета|Сумма) .+\. Проверь перевод/);
  }
  for (const label of [...Object.values(CHAIN_USAGE_LABELS), ...Object.values(CHAIN_ROLE_TEXT)]) clean(label, label);
  const levels = Object.entries(CHAIN_ALERT_LEVEL).reduce((all, [code, level]) => ({ ...all, [level]: [...(all[level] ?? []), code].sort() }), {} as Record<string, string[]>);
  assert.deepEqual(levels, { critical: ['address', 'dropped', 'halt', 'review', 'set-aside-stuck'], info: ['resume'],
    warning: ['budget-100', 'budget-80', 'confirm', 'confirm-slow', 'poll', 'safety', 'search', 'set-aside', 'skipped-retry'] });

  assert.deepEqual(chainAlertText(alert('budget-100'), 'Base Sepolia', money), {
    title: 'Сеть Base Sepolia: суточный предел запросов второго провайдера исчерпан, 100\u00a0000 из 100\u00a0000.',
    advice: 'До 03:00 по Москве поиск по нажатию идёт раз в 15 минут. Подтверждения, страховка и зачисления идут как обычно. '
      + 'Если так каждый день, подними предел в настройках или тариф провайдера.' });
  assert.equal(chainAlertText(alert('confirm-slow'), 'Base Sepolia', money).title,
    'Сеть Base Sepolia: перевод 0x12ab…cdef, запись 3 не подтверждён другим провайдером после 10 попыток.');
  assert.equal(chainAlertText(alert('review'), 'Base Sepolia', money).title, 'Сеть Base Sepolia: пополнение 50.00 EURC ждёт ручного разбора.');
  assert.equal(chainAlertText(alert('dropped'), '', money).title, 'Часть уведомлений шлюза не сохранена: 3.');
  assert.equal(chainAlertText(alert('resume'), 'Base Sepolia', money).advice, 'Что проверено: Сверил перевод в обозревателе блоков');
});

test('the slowed search interval in the texts is the one the scanner uses', () => {
  assert.equal(LIMITED_ROUND_MS, 15 * 60_000);
  assert.match(chainAlertText(alert('budget-100'), 'Base Sepolia', money).advice, /раз в 15 минут/);
});

test('attention items follow the current state and stay silent for a healthy gateway', () => {
  const usage = { budget: 1000, requests: 10, failed: 0, byKind: { chain: 1, head: 1, search: 8, safety: 0, retry: 0, receipt: 0 } };
  const healthy: ChainNetworkStatus = { id: 'base-sepolia', name: 'Base Sepolia', halt: null, limited: false, usage: { primary: usage, secondary: usage },
    searches: { active: 3, due: 1 }, pending: { count: 2, stuck: 0, oldestAt: NOW }, skipped: { open: 1, stuck: 0, oldestAt: NOW },
    review: { count: 4, units: '4000000', recent: 0 }, safety: { running: false, startedAt: null, nextAt: NOW + 3600_000 } };
  const status = (network: Partial<ChainNetworkStatus>, alerts: ChainAlertRow[] = []): ChainGatewayStatus =>
    ({ ...chainStatusDisabled(NOW), enabled: true, networks: [{ ...healthy, ...network }], alerts });
  assert.deepEqual(chainAttention(status({}, [alert('address', {}, { lastAt: NOW - 25 * 3600_000 }), alert('poll')]), NOW), [], 'a healthy gateway');
  assert.deepEqual(chainAttention(chainStatusDisabled(NOW), NOW), []);
  const one = (network: Partial<ChainNetworkStatus>, alerts: ChainAlertRow[] = []) => chainAttention(status(network, alerts), NOW).map(i => [i.level, i.network, i.text]);
  assert.deepEqual(one({ halt: { seq: 1, kind: 'chain-id', reason: 'provider chain id mismatch', at: NOW } }),
    [['critical', 'base-sepolia', 'Сеть Base Sepolia остановлена, пополнения в ней не зачисляются.']]);
  assert.deepEqual(one({ skipped: { open: 3, stuck: 2, oldestAt: NOW } }), [['critical', 'base-sepolia', 'Сеть Base Sepolia: отложенные блоки не читаются (2).']]);
  assert.deepEqual(one({ review: { count: 4, units: '4000000', recent: 1 } }),
    [['critical', 'base-sepolia', 'Сеть Base Sepolia: пополнения на ручном разборе за 7 дней: 1.']]);
  assert.deepEqual(one({}, [alert('address', {}, { lastAt: NOW - 3600_000 })]), [['critical', 'base-sepolia', 'Сеть Base Sepolia: адреса пополнения скрыты от игроков.']]);
  assert.deepEqual(one({ limited: true }), [['warning', 'base-sepolia', 'Сеть Base Sepolia: поиск переводов замедлен до 03:00 по Москве.']]);
  assert.deepEqual(one({ pending: { count: 2, stuck: 1, oldestAt: NOW } }), [['warning', 'base-sepolia', 'Сеть Base Sepolia: переводы долго не подтверждаются (1).']]);
  const all = chainAttention(status({ limited: true, halt: { seq: 1, kind: 'unknown', reason: 'x', at: null }, pending: { count: 2, stuck: 1, oldestAt: NOW } }), NOW);
  assert.deepEqual(all.map(i => i.level), ['critical', 'warning', 'warning'], 'critical items first');
  for (const item of all) clean(item.text, item.text);
});
