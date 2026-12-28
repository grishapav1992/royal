import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAIN_ALERT_LEVEL, CHAIN_HALT_TEXT, CHAIN_ROLE_TEXT, CHAIN_SWEEP_FEE_ALERT_MS, CHAIN_SWEEP_RETRY_ALERT_MS, CHAIN_SWEEP_STUCK_MS, CHAIN_SWEEP_WAIT_FALLBACK,
  CHAIN_SWEEP_WAIT_TEXT, CHAIN_USAGE_LABELS,
  chainAlertText, chainAttention, chainDepositCreditText, chainDepositFreezeText, chainDepositFrozenText, chainDepositOldAddressText, chainNativeAmount, chainStatusDisabled,
  chainStrandedText, chainSweepRule, type ChainAlertCode, type ChainAlertRow, type ChainGatewayStatus, type ChainHaltKind,
  type ChainFrozenRow, type ChainNetworkStatus, type ChainSweepNetworkStatus, type ChainSweepWaitReason,
} from '../../src/shared/chainGatewayAdmin';
import {
  CHAIN_PAYOUT_BLOCK_TEXT, CHAIN_PAYOUT_SAFE_TEXT, CHAIN_PAYOUT_WAIT_TEXT, CHAIN_SIGNER_OUTAGE_TEXT, CHAIN_SIGNER_REFUSAL_TEXT, CHAIN_SIGNER_WAIT_ALERT_MS, chainPayoutStopText, chainPayoutWaitText, chainSignerRefusal, chainStandbyLine,
  chainSafeLines, chainSafePauseText, chainSignerDailyLine, chainSignerOutage, chainSignerText, safeWorstDay, type ChainSignerDaily, SAFE_OLD_KEY_TEXT, type ChainPayoutSafePause, type ChainPayoutNetworkStatus, type ChainPayoutSafeCause, type ChainPayoutSafeStatus, type ChainPayoutSignerStatus, type ChainPayoutStandbyStatus, type ChainSignerRefusal,
} from '../../src/shared/chainGatewayAdmin';
import { LIMITED_ROUND_MS } from '../../server/chain-gateway/deposits';
import { CHECK_WAIT_MS, FEE_ALERT_MS, RETRY_MS, STUCK_ALERT_MS } from '../../server/chain-gateway/sweeps';

const DEPOSIT = 'base-sepolia:0x' + '12ab'.repeat(15) + 'cdef:3';
const DETAIL = 'eth_getLogs failed: provider unreachable';
const PAYOUT = '7d1f2a40-5b6c-4d7e-8f90-a1b2c3d4e5f6';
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
  'deposit-held': { deposit: DEPOSIT, units: '30000000', token: 'USDC', cause: 'score', score: 85, level: 'High' },
  'deposit-check': { detail: 'relation "chain_deposit_checks" does not exist' },
  'risk-budget-90': { used: 4500, budget: 5000 }, 'risk-budget-100': { used: 5000, budget: 5000 },
  'deposit-rollback': { deposit: DEPOSIT, units: '30000000', token: 'USDC', block: '950', credited: 1 },
  'deposit-finality': { deposit: DEPOSIT, attempts: 10, cause: 'disagree' },
  dropped: {},
  'sanctions-late': { list: 'ofac', state: 'unconfirmed', fault: 'timeout', checkedAt: Date.UTC(2026, 11, 12, 11), published: '2026-12-11', staleAt: Date.UTC(2026, 11, 15, 11) },
  'sanctions-stale': { list: 'uk', state: 'stale', fault: 'refused', checkedAt: Date.UTC(2026, 11, 10, 11), published: '2026-12-09', staleAt: Date.UTC(2026, 11, 13, 11) },
  'sanctions-removed': { list: 'ofac', removed: 90, before: 217, left: 127, published: '2026-12-11', until: Date.UTC(2026, 11, 20, 11) },
  'sweep-factory': { cause: 'factory' },
  'sweep-frozen': { token: 'USDC', address: '0x' + 'b'.repeat(40), units: '12500000' },
  'sweep-unfrozen': { token: 'USDC', address: '0x' + 'b'.repeat(40) },
  'sweep-token': { token: 'USDT' },
  'sweep-gas-empty': { needed: '1500000000000000', balance: '200000000000000', symbol: 'ETH' },
  'sweep-gas-low': { balance: '4000000000000000', low: '10000000000000000', symbol: 'POL' },
  'sweep-key': { nonce: '7' },
  'sweep-rejected': { sweep: 12 },
  'sweep-signer': {},
  'sweep-fee': { cap: '0.5' },
  'sweep-stuck': { sweep: 12 },
  'sweep-reverted': { sweep: 12, outOfGas: 0 },
  'sweep-receipt': { sweep: 12 },
  'sweep-estimate': { gas: '2500000', limit: '1030000' },
  'sweep-short': { sweep: 12, token: 'USDC', swept: '4000000', expected: '10000000' },
  'sweep-unmatched': { sweep: 12, address: '0x' + 'b'.repeat(40), token: 'USDC', units: '30000' },
  'sweep-step': { detail: 'eth_estimateGas failed: provider unreachable' },
  'sweep-refused': { sweep: 12 },
  'sweep-unknown': { sweep: 12 },
  'sweep-blocked': { sweep: 12, cause: 'settings' },
  'sweep-emptied': { token: 'USDT', address: '0x' + 'b'.repeat(40), units: '500000000' },
  'sweep-reconcile': { sweep: 12, cause: 'pending', address: '0x' + 'b'.repeat(40) },
  'sweep-held': { sweep: 12, token: 'USDC', address: '0x' + 'b'.repeat(40) },
  'sweep-hold-moved': { token: 'USDC', address: '0x' + 'b'.repeat(40), units: '37000000' },
  'sweep-sweeper': { cause: 'other', sweeper: '0x' + 'c'.repeat(40), payer: '0x' + 'd'.repeat(40) },
  'payout-settings': { cause: 'treasury' },
  'payout-factory': { cause: 'factory' },
  'payout-signer': {},
  'payout-key': { nonce: '7' },
  'payout-resume': { seq: 1, reason: 'Ключ перенесён на новый кошелёк' },
  'payout-approval': { payout: PAYOUT, units: '150000000', token: 'USDC', reasons: 'amount,hold' },
  'payout-hit': { payout: PAYOUT, units: '10000000', token: 'USDT', check: 'sanctions' },
  'payout-check': { payout: PAYOUT, fails: 5 },
  'payout-risk': { payout: PAYOUT, code: 'ExceededRateLimit' },
  'payout-tokens': { payout: PAYOUT, token: 'USDC', needed: '50000000', balance: '5000000' },
  'payout-gas-empty': { needed: '1500000000000000', balance: '200000000000000', symbol: 'ETH' },
  'payout-gas-low': { balance: '4000000000000000', low: '10000000000000000', symbol: 'POL' },
  'payout-fee': { payout: PAYOUT, cap: '0.5' },
  'payout-estimate': { payout: PAYOUT, cause: 'reverted' },
  'payout-stuck': { payout: PAYOUT },
  'payout-rejected': { payout: PAYOUT },
  'payout-reverted': { payout: PAYOUT, units: '50000000', token: 'USDC' },
  'payout-receipt': { payout: PAYOUT },
  'payout-log': { payout: PAYOUT },
  'payout-step': { detail: 'eth_call failed: provider unreachable' },
  'payout-found': { payout: PAYOUT, units: '30000000', token: 'USDC' },
  'payout-limit': { payout: PAYOUT, scope: 'casino' },
  'payout-cancelled': { payout: PAYOUT, units: '10000000', token: 'USDC' },
  'payout-provider': { payout: PAYOUT, role: 'secondary', check: 'blacklist', cause: 'no-answer' },
  'payout-hit-wait': { payout: PAYOUT, check: 'sanctions', cause: 'range' },
  'payout-call': { payout: PAYOUT, cause: 'approval' },
  'payout-signer-wait': { cause: 'timeout', since: Date.UTC(2026, 11, 13, 11) },
  'payout-signer-daily': { feeWei: '4900000000000000', maxFeeWei: '5000000000000000', transactions: 42, maxTransactions: 100, symbol: 'ETH' },
  'payout-signer-daily-near': { feeWei: '4000000000000000', maxFeeWei: '5000000000000000', transactions: 42, maxTransactions: 100, symbol: 'ETH' },
  'payout-standby': { cause: 'timeout' },
  'payout-safe': { cause: 'paused', module: '0x' + 'a'.repeat(40), safe: '0x' + '5'.repeat(40), payer: '0x' + '7'.repeat(40) },
  'payout-safe-owner': { safe: '0x' + '5'.repeat(40), owner: '0x' + '6'.repeat(40), delegate: '0x' + '3'.repeat(40) },
  'limit-changed': { name: 'player-day', before: '500000000', after: '800000000' },
  'balance-credit': { player: 'd0c5f0a6-3f0e-4a53-9f43-0f0f0f0f0f0f', units: '25000000', kind: 'adjust' },
  'casino-request': { units: '100500000', address: '0x52908400098527886E0F7030069857D2E4169EE7' },
  'casino-cancelled': { units: '100500000', address: '0x52908400098527886E0F7030069857D2E4169EE7' },
  'casino-slow': { units: '100500000', address: '0x52908400098527886E0F7030069857D2E4169EE7', tx: '0x' + 'ab'.repeat(32) },
  'casino-paid': { units: '100500000', address: '0x52908400098527886E0F7030069857D2E4169EE7', tx: '0x' + 'ab'.repeat(32) },
  'casino-outflow': { units: '100500000', token: 'USDC', address: '0x52908400098527886E0F7030069857D2E4169EE7', tx: '0x' + 'ab'.repeat(32) },
  'writeoff-auto': { deposit: DEPOSIT, player: 'd0c5f0a6-3f0e-4a53-9f43-0f0f0f0f0f0f', units: '25000000', token: 'USDC', taken: '30000000', cancelled: 1 },
  'writeoff-owner': { deposit: DEPOSIT, player: 'd0c5f0a6-3f0e-4a53-9f43-0f0f0f0f0f0f', units: '25000000', token: 'USDC', cause: 'choice' },
  'writeoff-burst': { count: 4, limit: 3 },
  'payout-safe-pause': { nonce: '4', module: '0x' + 'a'.repeat(40), payer: '0x' + '7'.repeat(40), state: 'failed', cause: 'signer' },
  'provider-spare': { role: 'secondary', detail: 'eth_getLogs failed: HTTP 429' },
  'provider-back': { role: 'secondary' },
  'provider-down': { role: 'primary', minutes: 7, spare: 1 },
  'provider-spare-bad': { role: 'secondary', detail: 'behind the network' },
  'payout-slow': { payout: PAYOUT, units: '50000000', token: 'USDC', reason: 'retry', minutes: 10, waiting: 1 },
  'service-restarted': { ending: 'repair', parts: 'payouts,sweeps', times: 1 },
  'service-failing': { ending: 'repair', parts: 'payouts', times: 3 },
};
const NOW = Date.UTC(2026, 11, 13, 12), DAY = 24 * 3600_000;
const payoutCard: ChainPayoutNetworkStatus = { id: 'base-sepolia', name: 'Base Sepolia', enabled: true, block: null, blockDetail: null, treasury: null, signer: 'turnkey',
  risk: null, symbol: 'ETH', stop: null, wait: null, balances: { tokens: [], gasWei: null, lowGasWei: null, checkedAt: null },
  queue: { checking: 0, approval: 0, queued: 0, queuedUnits: '0', inflight: null }, limits: null };
const alert = (code: ChainAlertCode, params = PARAMS[code], extra: Partial<ChainAlertRow> = {}): ChainAlertRow =>
  ({ id: 1, day: '2026-12-13', network: ['service-restarted', 'service-failing', 'dropped', 'sanctions-late', 'sanctions-stale', 'sanctions-removed', 'sweep-signer', 'payout-signer', 'payout-signer-wait', 'payout-standby', 'deposit-check', 'risk-budget-90', 'risk-budget-100'].includes(code) ? '' : 'base-sepolia',
    key: code, code, params, firstAt: NOW, lastAt: NOW,
    repeats: 3, ...extra });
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
  for (const cause of ['ledger', 'currency', 'amount', 'casino']) {
    const text = chainAlertText(alert('review', { ...PARAMS.review, cause, detail: 'limit' }), 'Base Sepolia', money);
    clean(text.advice, cause);
    assert.match(text.advice, /^(Журнал|Монета|Сумма|Перевод пришёл с адреса казино) .+\. Проверь перевод/);
  }
  // Both causes of a failed estimate, and both scopes of the daily limit at signing, have their own words.
  const gas = chainAlertText(alert('payout-estimate', { payout: PAYOUT, cause: 'gas', gas: '400000', cap: '300000' }), 'Base Sepolia', money);
  clean(gas.title, 'gas'); clean(gas.advice, 'gas');
  assert.doesNotMatch(gas.advice, /паузе|заморожен/);
  assert.match(chainAlertText(alert('payout-estimate'), 'Base Sepolia', money).advice, /паузе/);
  const player = chainAlertText(alert('payout-limit', { payout: PAYOUT, scope: 'player' }), 'Base Sepolia', money);
  clean(player.title, 'player limit'); clean(player.advice, 'player limit');
  assert.match(player.title, /лимит отправленных выводов игрока/);
  // A failed search after a check hit names the check, the provider by its role only (or the network's providers when the role is
  // unknown) and what went wrong: no answer, an answer for another chain, or a provider behind the payout's creation.
  assert.equal(chainAlertText(alert('payout-provider'), 'Base Sepolia', money).title,
    'Сеть Base Sepolia: адрес вывода 7d1f2a40 в чёрном списке эмитента монеты, но вернуть деньги игроку пока нельзя: нет ответа от второго провайдера.');
  const unknown = chainAlertText(alert('payout-provider', { payout: PAYOUT, check: 'sanctions' }), 'Base Sepolia', money);
  clean(unknown.title, 'provider without role');
  assert.match(unknown.title, /адрес вывода 7d1f2a40 в санкционном списке, но .+: нет ответа от провайдеров сети\.$/);
  const wrong = chainAlertText(alert('payout-provider', { payout: PAYOUT, check: 'address', cause: 'wrong-chain', role: 'primary' }), 'Base Sepolia', money);
  clean(wrong.title, 'wrong chain'); clean(wrong.advice, 'wrong chain');
  assert.match(wrong.title, /адрес вывода 7d1f2a40 стал адресом шлюза или пополнения, но .+: основной провайдер отвечает данными другой сети\.$/);
  assert.doesNotMatch(wrong.title, /нет ответа/);
  assert.match(wrong.advice, /Проверь адрес этого провайдера в настройках сети/);
  const behind = chainAlertText(alert('payout-provider', { payout: PAYOUT, check: 'blacklist', cause: 'behind', role: 'secondary' }), 'Base Sepolia', money);
  clean(behind.title, 'behind'); assert.match(behind.title, /: второй провайдер отстаёт от сети\.$/);
  // A refund search put off for long says why, that the money stays reserved, and what to do.
  for (const [cause, why, todo] of [['range', /поиск по истории сети не дошёл до конца\.$/, /не остановлена ли она/],
    ['finality', /сеть давно не делает блоки окончательными\.$/, /обозревателе блоков/], ['budget', /предел запросов .+ почти исчерпан\.$/, /03:00/]] as const) {
    const wait = chainAlertText(alert('payout-hit-wait', { payout: PAYOUT, check: 'blacklist', cause }), 'Base Sepolia', money);
    clean(wait.title, cause); clean(wait.advice, cause);
    assert.match(wait.title, /^Сеть Base Sepolia: адрес вывода 7d1f2a40 в чёрном списке эмитента монеты, но вернуть деньги игроку пока нельзя: /);
    assert.match(wait.title, why); assert.match(wait.advice, /Деньги остаются в резерве/); assert.match(wait.advice, todo);
  }
  // A settings file without the number of payouts per 24 hours has its own cause: the payout block itself is not blamed.
  const count = chainAlertText(alert('payout-settings', { cause: 'withdrawals' }), 'Base Sepolia', money);
  assert.equal(count.advice, 'В файле сетей нет числа выводов за 24 часа (playerDailyWithdrawals). Добавь его и перезапусти платёжный сервис.');
  assert.match(chainAlertText(alert('payout-settings', { cause: 'settings', detail: 'Invalid payout.maxUnits' }), 'Base Sepolia', money).advice,
    /^Блок payout в настройках сети не принят.+Подробности: Invalid payout\.maxUnits$/);
  const wallet = chainAlertText(alert('payout-call', { payout: PAYOUT, cause: 'wallet' }), 'Base Sepolia', money);
  clean(wallet.title, 'call wallet'); clean(wallet.advice, 'call wallet');
  assert.match(wallet.advice, /не подставляется/);
  // Alerts of the Safe module v1 saved before the update keep their own words; v2 has one cause, the owner's approval.
  const device = chainAlertText(alert('payout-call', { payout: PAYOUT, cause: 'device' }), 'Base Sepolia', money);
  clean(device.title, 'call device'); clean(device.advice, 'call device');
  const approval = chainAlertText(alert('payout-call'), 'Base Sepolia', money);
  assert.equal(approval.title, 'Сеть Base Sepolia: вывод 7d1f2a40 нельзя подписать без одобрения владельца.');
  assert.match(approval.advice, /^В режиме Safe каждый вывод одобряет владелец\. Одобри вывод в кабинете или отклони его\./);
  // Every cause of the Safe check names what is wrong and what the owner does; an unknown one still reads as a sentence.
  for (const cause of Object.keys(CHAIN_PAYOUT_SAFE_TEXT) as ChainPayoutSafeCause[]) {
    const text = chainAlertText(alert('payout-safe', { ...PARAMS['payout-safe'], cause }), 'Base Sepolia', money);
    clean(text.title, 'safe ' + cause); clean(text.advice, 'safe ' + cause);
    assert.equal(text.title, 'Сеть Base Sepolia: вывод остановлен, ' + CHAIN_PAYOUT_SAFE_TEXT[cause].title, cause);
    assert.ok(text.advice.startsWith(CHAIN_PAYOUT_SAFE_TEXT[cause].fix + ' Новые выводы не подписываются'), cause);
  }
  assert.deepEqual(Object.keys(CHAIN_PAYOUT_SAFE_TEXT).sort(), ['code', 'delay', 'limits', 'module', 'owner', 'paused', 'payer', 'safe', 'safe-code', 'token']);
  assert.match(CHAIN_PAYOUT_SAFE_TEXT.paused.fix, /^Снять паузу может только Safe: .+schedule с resume.+applyPending/);
  assert.match(CHAIN_PAYOUT_SAFE_TEXT.payer.fix, /setPayer.+turnkey\.signWith/);
  const odd = chainAlertText(alert('payout-safe', { cause: 'other' }), 'Base Sepolia', money);
  clean(odd.title, 'safe other'); clean(odd.advice, 'safe other');
  for (const label of [...Object.values(CHAIN_USAGE_LABELS), ...Object.values(CHAIN_ROLE_TEXT)]) clean(label, label);
  const levels = Object.entries(CHAIN_ALERT_LEVEL).reduce((all, [code, level]) => ({ ...all, [level]: [...(all[level] ?? []), code].sort() }), {} as Record<string, string[]>);
  assert.deepEqual(levels, {
    critical: ['address', 'casino-outflow', 'deposit-rollback', 'dropped', 'halt', 'payout-factory', 'payout-found', 'payout-gas-empty', 'payout-hit', 'payout-key', 'payout-log', 'payout-rejected', 'payout-reverted',
      'payout-safe', 'payout-safe-owner', 'payout-safe-pause', 'payout-settings', 'payout-signer', 'payout-signer-daily', 'payout-tokens', 'provider-down', 'review', 'risk-budget-100', 'sanctions-stale', 'service-failing', 'set-aside-stuck', 'sweep-emptied', 'sweep-factory', 'sweep-frozen', 'sweep-gas-empty',
      'sweep-hold-moved', 'sweep-key', 'sweep-refused', 'sweep-rejected', 'sweep-signer', 'sweep-sweeper', 'sweep-token', 'sweep-unknown', 'writeoff-burst', 'writeoff-owner'],
    info: ['casino-cancelled', 'casino-paid', 'payout-cancelled', 'payout-resume', 'provider-back', 'resume', 'sweep-unfrozen'],
    warning: ['balance-credit', 'budget-100', 'budget-80', 'casino-request', 'casino-slow', 'confirm', 'confirm-slow', 'deposit-check', 'deposit-finality', 'deposit-held', 'limit-changed', 'payout-approval', 'payout-call', 'payout-check', 'payout-estimate', 'payout-fee', 'payout-gas-low',
      'payout-hit-wait', 'payout-limit', 'payout-provider', 'payout-receipt', 'payout-risk', 'payout-signer-daily-near', 'payout-signer-wait', 'payout-slow', 'payout-standby', 'payout-step', 'payout-stuck', 'poll', 'provider-spare', 'provider-spare-bad', 'risk-budget-90', 'safety', 'sanctions-late', 'sanctions-removed', 'search', 'service-restarted', 'set-aside', 'skipped-retry', 'sweep-blocked', 'sweep-estimate',
      'sweep-fee', 'sweep-gas-low', 'sweep-held', 'sweep-receipt', 'sweep-reconcile', 'sweep-reverted', 'sweep-short', 'sweep-step', 'sweep-stuck', 'sweep-unmatched', 'writeoff-auto'] });
  // The service that ended by itself: what hung, that nothing is sent twice, and only when it goes on that somebody is needed.
  const again = (code: ChainAlertCode, params: Record<string, string | number>) => chainAlertText(alert(code, params), '', money);
  assert.deepEqual(again('service-restarted', { ending: 'repair', parts: 'payouts,sweeps', times: 1 }), { title: 'Касса перестала работать и перезапустилась сама.',
    advice: 'Делать ничего не нужно. Не работало: выводы, сбор. Начатые переводы продолжаются с того же места, второй раз ничего не отправляется.' });
  assert.equal(again('service-restarted', { ending: 'lost', parts: '', times: 1 }).title, 'Касса неожиданно остановилась и сразу запустилась снова.');
  assert.equal(again('service-failing', { ending: 'repair', parts: 'events', times: 3 }).title, 'Касса останавливается раз за разом: за сутки 3.');
  assert.match(again('service-failing', { ending: 'lost', parts: '', times: 4 }).advice, /^Перезапуск помогает ненадолго, нужен разработчик/);
  // A credit made in the cabinet: the sum, the player, and what to do when it was somebody else.
  const given = (params: Record<string, string>) => chainAlertText(alert('balance-credit', { player: 'p-1', units: '25000000', ...params }), '', money);
  assert.equal(given({ kind: 'adjust' }).title, 'Игроку начислили 25.00 USD из кабинета.'); assert.equal(given({ kind: 'return' }).title, 'Игроку вернули списанное пополнение: 25.00 USD.');
  assert.match(given({ kind: 'return' }).advice, /^Игрок: p-1\. .+Если это сделал не ты, сразу смени пароль от своей почты/);
  // A deposit that rolled back after the safe block: credited or not, the owner learns that nothing was debited and what to do.
  const lost = chainAlertText(alert('deposit-rollback'), 'Base Sepolia', money);
  assert.match(lost.title, /^Сеть Base Sepolia: зачисленное пополнение 30\.00 USDC пропало из сети после отката блока\.$/);
  assert.match(lost.advice, /Сервис ничего не списывает сам\..+Выводы этого игрока ждут.+«Списать и закрыть»/);
  const early = chainAlertText(alert('deposit-rollback', { deposit: DEPOSIT, units: '30000000', token: 'USDC', block: '950', credited: 0 }), 'Base Sepolia', money);
  assert.match(early.title, /пропало из сети до зачисления\.$/);
  assert.doesNotMatch(early.advice, /Выводы этого игрока ждут/);
  // With the automatic write-off the owner learns when it comes and how to stop it; a deposit never credited is not written off at all.
  const later = chainAlertText(alert('deposit-rollback', { ...PARAMS['deposit-rollback'], auto: 1 }), 'Base Sepolia', money);
  assert.doesNotMatch(later.advice, /ничего не списывает сам/); assert.match(later.advice, /Через 30 минут сервис спишет пополнение и выигрыш на нём сам.+«Закрыть без списания»/);
  // What it did, what it left to the owner and why, and a burst on one network.
  const done = chainAlertText(alert('writeoff-auto'), 'Base Sepolia', money);
  assert.equal(done.title, 'Сеть Base Sepolia: пропавшее пополнение 25.00 USDC списано автоматически.');
  assert.match(done.advice, /списано 30\.00 USD, отменено выводов: 1\. .+«Вернуть игроку»/);
  assert.doesNotMatch(chainAlertText(alert('writeoff-auto', { ...PARAMS['writeoff-auto'], cancelled: 0 }), 'Base Sepolia', money).advice, /отменено выводов/);
  const choose = chainAlertText(alert('writeoff-owner'), 'Base Sepolia', money), failed = chainAlertText(alert('writeoff-owner', { ...PARAMS['writeoff-owner'], cause: 'failed' }), 'Base Sepolia', money);
  assert.equal(choose.title, 'Сеть Base Sepolia: пропавшее пополнение 25.00 USDC ждёт твоего решения.');
  assert.match(choose.advice, /^Само оно не списывается: у игрока есть свои деньги.+ты выбираешь, что списать\.$/); assert.match(failed.advice, /^Автоматическое списание не прошло 3 раза подряд\. .+назовёт причину\.$/);
  const late = chainAlertText(alert('writeoff-owner', { ...PARAMS['writeoff-owner'], cause: 'late' }), 'Base Sepolia', money);
  assert.match(late.advice, /^Автоматическое списание не прошло за 2 часа после срока: у игрока всё время шёл раунд, деньги были в пути или сервис не отвечал\. Игрок: .+назовёт причину\.$/);
  assert.match(chainAlertText(alert('writeoff-burst'), 'Base Sepolia', money).advice, /не списывает, ждут разбора: 4\./);
  // The finality step names a provider without answers apart from providers that disagree, and a failed step apart from a deposit.
  assert.match(chainAlertText(alert('deposit-finality', { deposit: DEPOSIT, attempts: 10, cause: 'provider' }), 'Base Sepolia', money).advice, /^Провайдер не отвечает/);
  const step = chainAlertText(alert('deposit-finality', { detail: DETAIL }), 'Base Sepolia', money);
  assert.equal(step.title, 'Сеть Base Sepolia: проверка окончательности пополнений не выполнена.');
  clean(step.title, 'finality step'); clean(step.advice, 'finality step');
  // A failed deposit check is its own alert of the gateway (no network), not a broken sentence about a network poll.
  assert.deepEqual(chainAlertText(alert('deposit-check'), '', money), { title: 'Проверка отправителей пополнений не выполнена.',
    advice: 'Шаг повторяется сам через несколько секунд. Пока он не проходит, пополнения на проверке MistTrack не зачисляются и не переходят к тебе на решение. '
      + 'Если сообщение повторяется больше часа, проверь базу платёжного сервиса и его журнал.' });
  assert.match(chainAlertText(alert('risk-budget-90'), '', money).title, /^Израсходовано 90% суточного лимита запросов к MistTrack на проверку пополнений, 4\u00a0500 из 5\u00a0000\.$/);
  assert.match(chainAlertText(alert('risk-budget-100'), '', money).advice, /подними mistTrackDailyRequests в файле настроек шлюза/);
  // A held deposit that got no request says why and what to do, instead of a response code and advice about the key.
  for (const [error, why, todo] of [['budget', /лимит запросов к MistTrack \(mistTrackDailyRequests\) исчерпан/, /подними mistTrackDailyRequests/],
    ['no-budget', /нет суточного лимита запросов к MistTrack/, /Добавь mistTrackDailyRequests/], ['queue', /Очередь проверки не дошла/, /больше, чем запросов/]] as const) {
    const held = chainAlertText(alert('deposit-held', { deposit: DEPOSIT, units: '5000000', token: 'USDC', cause: 'no-answer', error }), 'Base Sepolia', money);
    clean(held.advice, error);
    assert.match(held.advice, why); assert.match(held.advice, todo); assert.doesNotMatch(held.advice, /Код ответа|MISTTRACK_API_KEY_FILE/);
  }
  for (const cause of ['settings', 'mint']) {
    clean(chainAlertText(alert('deposit-held', { deposit: DEPOSIT, units: '5000000', token: 'USDC', cause }), 'Base Sepolia', money).advice, cause);
  }
  // Payout texts name the payout by its first eight characters and the amount in the coin.
  assert.deepEqual(chainAlertText(alert('payout-approval'), 'Base Sepolia', money), {
    title: 'Сеть Base Sepolia: вывод 7d1f2a40 на 150.00 USDC ждёт решения.',
    advice: 'Причина: сумма выше порога автоматического вывода, на кошельке игрока стоит ограничение. Одобри или отклони вывод на «Главной» кабинета. Отклонение вернёт деньги игроку.' });
  assert.equal(chainAlertText(alert('payout-tokens'), 'Base Sepolia', money).advice,
    'Нужно 50.00 USDC, в кошельке 5.00. Пополни кошелёк казино, вывод продолжится сам. Игрок видит «в обработке».');
  // A transaction no provider takes, or whose price cannot be raised, is not a matter of the price ceiling: no advice to raise maxFeeGwei.
  for (const cause of ['signer', 'payer', 'settings', 'build', 'removed', 'unknown']) {
    const text = chainAlertText(alert('sweep-blocked', { sweep: 12, cause }), 'Base Sepolia', money);
    clean(text.title, cause); clean(text.advice, cause);
    assert.match(text.title, /^Сеть Base Sepolia: цену транзакции сбора 12 нельзя повысить, .+\.$/);
  }
  for (const code of ['sweep-refused', 'sweep-stuck', 'sweep-blocked'] as const) {
    assert.doesNotMatch(chainAlertText(alert(code), 'Base Sepolia', money).advice, /подними|повысь/i, code);
  }

  assert.deepEqual(chainAlertText(alert('budget-100'), 'Base Sepolia', money), {
    title: 'Сеть Base Sepolia: суточный предел запросов второго провайдера исчерпан, 100\u00a0000 из 100\u00a0000.',
    advice: 'До 03:00 по Москве поиск по нажатию идёт раз в 15 минут. Подтверждения, страховка и зачисления идут как обычно. '
      + 'Если так каждый день, подними предел в настройках или тариф провайдера.' });
  assert.equal(chainAlertText(alert('confirm-slow'), 'Base Sepolia', money).title,
    'Сеть Base Sepolia: перевод 0x12ab…cdef, запись 3 не подтверждён другим провайдером после 10 попыток.');
  assert.equal(chainAlertText(alert('review'), 'Base Sepolia', money).title, 'Сеть Base Sepolia: пополнение 50.00 EURC ждёт ручного разбора.');
  // Providers: which of the two, whether its spare works, and that the owner has nothing to do while it does.
  assert.equal(chainAlertText(alert('provider-spare'), 'Base Sepolia', money).title, 'Сеть Base Sepolia: второй узел не отвечает, касса работает через запасной.');
  assert.match(chainAlertText(alert('provider-spare'), 'Base Sepolia', money).advice, /^Делать ничего не нужно/);
  assert.equal(chainAlertText(alert('provider-back', { role: 'primary' }), 'Base Sepolia', money).title, 'Сеть Base Sepolia: основной узел снова отвечает, касса вернулась к нему.');
  assert.equal(chainAlertText(alert('provider-down'), 'Base Sepolia', money).title, 'Сеть Base Sepolia: основной узел и его запасной не отвечают уже 7 мин.');
  assert.match(chainAlertText(alert('provider-down', { role: 'secondary', minutes: 7, spare: 0 }), 'Base Sepolia', money).advice, /Запасного узла в настройках нет/);
  assert.equal(chainAlertText(alert('provider-spare-bad'), 'Base Sepolia', money).title, 'Сеть Base Sepolia: запасной узел для второго не прошёл проверку.');
  assert.equal(chainAlertText(alert('payout-estimate', { payout: PAYOUT, cause: 'token', token: 'USDC' }), 'Base Sepolia', money).title,
    'Сеть Base Sepolia: вывод 7d1f2a40 не отправить, монеты USDC больше нет в настройках сети.');
  assert.equal(chainAlertText(alert('payout-slow', { ...PARAMS['payout-slow'], waiting: 3 }), 'Base Sepolia', money).title,
    'Сеть Base Sepolia: одобренный вывод на 50.00 USDC не уходит уже 10 мин. За ним в очереди ждут ещё: 2.');
  assert.equal(chainAlertText(alert('dropped'), '', money).title, 'Часть уведомлений шлюза не сохранена: 3.');
  assert.equal(chainAlertText(alert('resume'), 'Base Sepolia', money).advice, 'Что проверено: Сверил перевод в обозревателе блоков');
});

test('sweep alerts name the network, the amounts in ledger units and the network coin, and the cause', () => {
  const title = (code: ChainAlertCode, params = PARAMS[code]) => chainAlertText(alert(code, params), 'Base Sepolia', money).title;
  const advice = (code: ChainAlertCode, params = PARAMS[code]) => chainAlertText(alert(code, params), 'Base Sepolia', money).advice;
  assert.equal(title('sweep-factory'), 'Сеть Base Sepolia: сбор в кошелёк казино не запускается, по адресу фабрики нет нашего контракта или в нём другой кошелёк казино.');
  assert.equal(title('sweep-factory', { cause: 'chain-id' }), 'Сеть Base Sepolia: сбор в кошелёк казино не запускается, провайдер отвечает данными другой сети.');
  assert.equal(title('sweep-factory', { cause: 'legacy' }),
    'Сеть Base Sepolia: сбор в кошелёк казино не запускается, фабрика в настройках старой сборки: сбор с неё может запустить кто угодно.');
  assert.match(advice('sweep-factory', { cause: 'legacy' }), /^Разверни новую фабрику.+укажи её адрес в настройках сети\. Адреса пополнения игроков в этой сети станут новыми, поэтому запускай платёжный сервис с новой платёжной базой/);
  assert.match(advice('sweep-factory', { cause: 'legacy' }), /Уже отправленный сбор доводится до конца, новый не начинается\.$/);
  assert.match(advice('sweep-factory'), /^Сверь адрес фабрики/);
  // The factory accepts sweeps from another address than the gas payer, or names none: what to set where, by which side changed. A sweeper
  // the casino wallet set after a lost or leaked server key is taken into the settings; setSweeper back to the server's address is only for a
  // server key replaced on purpose, so the advice never hands sweeping back to a leaked key.
  const payer = '0x' + 'd'.repeat(40), other = '0x' + 'c'.repeat(40);
  assert.equal(title('sweep-sweeper'), 'Сеть Base Sepolia: сбор в кошелёк казино остановлен, фабрика принимает сбор не от адреса оплаты комиссий сервера.');
  assert.equal(advice('sweep-sweeper'), `В фабрике указан сборщик ${other}, а сервер платит комиссии с адреса ${payer}. Если ты сменил сборщика в фабрике, `
    + `потому что ключ сервера утерян или утёк, не возвращай в фабрику прежний адрес: укажи в настройках шлюза gasPayer ${other}, положи ключ этого адреса `
    + `в файл ключа и перезапусти платёжный сервис. Если ключ сервера заменили намеренно и новый адрес сервера ${payer}, отправь из кошелька казино `
    + `вызов setSweeper фабрики с адресом ${payer}. Пока адреса не совпадут, сбор не отправляется и газ не тратится, деньги остаются на адресах игроков. `
    + 'Пополнения ищутся и зачисляются как обычно. Проверка раз в час.');
  assert.doesNotMatch(advice('sweep-sweeper'), /Если ключ сервера (заменён или )?утерян, отправь/, 'a lost key is never named as a reason to set the old address back');
  assert.match(CHAIN_SWEEP_WAIT_TEXT.sweeper, /потому что ключ сервера утерян или утёк, укажи в настройках шлюза адрес и ключ нового сборщика\. Если ключ сервера заменили намеренно, отправь из кошелька казино вызов setSweeper/);
  // The casino wallet named itself: the server cannot sweep until the casino wallet names the server's address (a new one if the key leaked).
  const casino = '0x' + 'e'.repeat(40);
  assert.equal(title('sweep-sweeper', { cause: 'treasury', sweeper: casino, payer }),
    'Сеть Base Sepolia: сбор в кошелёк казино остановлен, в фабрике сборщиком указан сам кошелёк казино.');
  assert.equal(advice('sweep-sweeper', { cause: 'treasury', sweeper: casino, payer }), `Фабрика принимает сбор только от кошелька казино ${casino}, `
    + `поэтому сервер собирать не может. Чтобы сбор снова шёл сам, отправь из кошелька казино вызов setSweeper фабрики с адресом оплаты комиссий сервера ${payer}. `
    + 'Если ключ сервера утерян или утёк, сначала создай новый ключ, укажи его адрес в настройках шлюза (gasPayer), перезапусти платёжный сервис и в setSweeper '
    + 'укажи этот новый адрес. Пока адреса не совпадут, сбор не отправляется и газ не тратится, деньги остаются на адресах игроков. Пополнения ищутся '
    + 'и зачисляются как обычно. Проверка раз в час.');
  assert.equal(title('sweep-sweeper', { cause: 'missing', payer }),
    'Сеть Base Sepolia: сбор в кошелёк казино остановлен, фабрика не назвала адрес, от которого принимает сбор.');
  assert.match(advice('sweep-sweeper', { cause: 'missing', payer }), new RegExp(`^Провайдер не вернул адрес сборщика из фабрики\. Сверь адрес фабрики.+${payer}`));
  // Money leaving an address a frozen deposit holds: only the server and the casino wallet sweep, and the server does not sweep it.
  assert.equal(title('sweep-hold-moved'), `Сеть Base Sepolia: с адреса 0x${'b'.repeat(40)} с замороженным пополнением ушло 37.00 USDC, сервер этот адрес не собирал.`);
  assert.match(advice('sweep-hold-moved'), /^Сбор с адреса запускают только сервер и кошелёк казино\..+отправленный из кошелька казино или ключом оплаты комиссий не через платёжный сервис, либо их списал эмитент монеты\./);
  assert.doesNotMatch(advice('sweep-hold-moved'), /кто угодно/);
  const payoutTitle = (params: Record<string, string>) => chainAlertText(alert('payout-factory', params), 'Base Sepolia', money);
  assert.match(payoutTitle({ cause: 'legacy' }).title, /^Сеть Base Sepolia: вывод не запускается, фабрика в настройках старой сборки/);
  assert.match(payoutTitle({ cause: 'legacy' }).advice, /^Разверни новую фабрику.+Уже отправленный вывод доводится до конца, новые заявки ждут в очереди\.$/);
  assert.equal(payoutTitle({ cause: 'factory' }).title, 'Сеть Base Sepolia: вывод не запускается, проверка фабрики и кошелька казино не пройдена.');
  assert.equal(title('sweep-factory', { cause: 'forwarder' }),
    'Сеть Base Sepolia: сбор в кошелёк казино не запускается, логика адресов игроков у фабрики не совпадает с проверенной.');
  assert.equal(title('sweep-frozen'), `Сеть Base Sepolia: с адреса 0x${'b'.repeat(40)} нельзя собрать 12.50 USDC, эмитент монеты заморозил адрес.`);
  assert.equal(title('sweep-gas-empty'), 'Сеть Base Sepolia: на адресе оплаты комиссий не хватает ETH на сбор.');
  assert.match(advice('sweep-gas-empty'), /^Нужно не меньше 0,0015 ETH, на адресе 0,0002 ETH\. Пополни адрес оплаты комиссий/);
  // The amount the owner must have at least is rounded up, never below what the sweeper requires, and the balance down: a balance
  // below the need or the threshold never prints as the same figure, at either scale of the formatter.
  assert.match(advice('sweep-gas-empty', { needed: '1500000000000001', balance: '1499999999999999', symbol: 'ETH' }),
    /^Нужно не меньше 0,001501 ETH, на адресе 0,001499 ETH\./);
  assert.match(advice('sweep-gas-empty', { needed: '1500000000000000', balance: '1499999999999999', symbol: 'ETH' }),
    /^Нужно не меньше 0,0015 ETH, на адресе 0,001499 ETH\./);
  assert.match(advice('sweep-gas-empty', { needed: '1000001000000000000', balance: '1000000900000000000', symbol: 'ETH' }),
    /^Нужно не меньше 1,000001 ETH, на адресе 1 ETH\./);
  assert.match(advice('sweep-gas-empty', { needed: String(300_000n * 4_000_000n + 40_000_000_000n), balance: String(300_000n * 4_000_000n + 39_600_000_000n), symbol: 'ETH' }),
    /^Нужно не меньше 0,00000124 ETH, на адресе 0,00000123 ETH\./);
  // A provider refused for funds although the last reading covered the sweep: that reading is not printed as if it were short.
  assert.match(advice('sweep-gas-empty', { needed: '1500000000000000', balance: '1500000000000000', symbol: 'ETH' }),
    /^Нужно не меньше 0,0015 ETH, провайдер отказал в отправке из-за нехватки денег, хотя при последней проверке их хватало\. Пополни/);
  assert.equal(title('sweep-gas-low'), 'Сеть Base Sepolia: на адресе оплаты комиссий 0,004 POL, это ниже порога 0,01 POL.');
  // One Base fee below a threshold of 0.001 ETH, and the edges of half a display unit.
  for (const balance of [10n ** 15n - 1n, 10n ** 15n - 360_000_000_000n, 10n ** 15n - 499_999_999_999n, 10n ** 15n - 500_000_000_000n]) {
    assert.equal(title('sweep-gas-low', { balance: String(balance), low: String(10n ** 15n), symbol: 'ETH' }),
      'Сеть Base Sepolia: на адресе оплаты комиссий 0,000999 ETH, это ниже порога 0,001 ETH.', String(balance));
  }
  // Any balance below any need or threshold prints lower than it: needs and thresholds up, balances down.
  const exact = (text: string) => { const [whole, fraction = ''] = text.replace(/\u00a0/g, '').split(','); return BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, '0')); };
  let seed = 12345n;
  const random = (digits: number) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return seed % 10n ** BigInt(digits); };
  for (let i = 0; i < 3000; i++) {
    const high = 1n + random(1 + i % 24), low = high - 1n - random(i % 3 === 0 ? 3 : 1 + i % 20) % high;
    if (low < 0n) continue;
    assert.ok(exact(chainNativeAmount(String(low), 'down')) < exact(chainNativeAmount(String(high), 'up')), `${low} below ${high}`);
    assert.ok(exact(chainNativeAmount(String(low), 'down')) <= low && exact(chainNativeAmount(String(high), 'up')) >= high);
  }
  // Refused for its price or taken by a provider, a transaction waits for the market; refused otherwise or never answered, it is released
  // only after both providers refused it and neither holds an attempt, never while a provider does not answer. The price is ruled out for
  // the attempt being sent only: an older one may have been refused for it.
  assert.match(advice('sweep-stuck'), /пока её цена ниже рыночной, провайдеры могут и не принимать её\./);
  assert.match(advice('sweep-stuck'), /если повышению мешает что-то другое, придёт отдельное уведомление/);
  assert.match(advice('sweep-refused'), /^Ни один провайдер сети не принял транзакцию: они отказывают или не отвечают\. Отправляемую сейчас попытку отвергают не из-за низкой цены газа, повышать maxFeeGwei не нужно\./);
  assert.doesNotMatch(advice('sweep-refused'), /провайдеры не отказывали/);
  assert.match(advice('sweep-refused'),
    /Сбор освободится сам, только если оба провайдера откажут и ни один не держит его попыток; тогда он повторится через 6 часов\. Пока провайдер не отвечает, сбор ждёт\.$/);
  assert.doesNotMatch(advice('sweep-refused'), /трижды/);
  // Every source of a failed step but the frozen recheck repeats each minute; the 30 minutes are those of the card and the attention list.
  assert.equal(advice('sweep-step'), 'Шаг повторяется сам через минуту; только перепроверка замороженных адресов после сбоев повторяется реже, до раза в час. '
    + 'Если сбой длится больше 30 минут, проверь провайдеров сети.');
  assert.deepEqual([RETRY_MS, CHECK_WAIT_MS, CHAIN_SWEEP_RETRY_ALERT_MS], [60_000, 3_600_000, 30 * 60_000]);
  // A token is paused for itself or a frozen treasury only: addresses that all fail alone are marked frozen instead.
  assert.doesNotMatch(advice('sweep-token'), /ждущие адреса/);
  assert.match(advice('sweep-token'), /^Возможно, эмитент приостановил монету или заморозил кошелёк казино, или контракт монеты в настройках неверный\./);
  assert.equal(title('sweep-signer'), 'Подпись транзакций сбора не прошла самопроверку.');
  assert.match(advice('sweep-fee'), /ниже 0\.5 Gwei/);
  assert.equal(title('sweep-estimate'), 'Сеть Base Sepolia: сбор требует подозрительно много газа: 2\u00a0500\u00a0000 при пределе 1\u00a0030\u00a0000.');
  assert.equal(title('sweep-short'), 'Сеть Base Sepolia: сбор 12 перенёс 4.00 USDC из ожидаемых 10.00.');
  assert.equal(title('sweep-unmatched'), `Сеть Base Sepolia: с адреса 0x${'b'.repeat(40)} собрано на 0.03 USDC больше найденных пополнений.`);
  // A hand credit only for a transfer the gateway will not credit itself; missing money is not claimed to be in the casino wallet.
  assert.match(advice('sweep-unmatched'), /ни среди ждущих подтверждения.+игрок получит деньги дважды/);
  // Only a queued transfer of the sweep's coin to this address in the sweep's window holds the address back: the player may have others.
  assert.match(advice('sweep-unmatched'), /^Страховка уже прочитала блок сбора, и в очереди подтверждения нет перевода этой монеты на этот адрес за время сбора, /);
  assert.doesNotMatch(advice('sweep-unmatched'), /переводов этого игрока/);
  assert.doesNotMatch(advice('sweep-short'), /всё равно в кошельке казино/);
  assert.match(advice('sweep-short'), /списал эмитент монеты/);
  assert.equal(title('sweep-estimate', { ...PARAMS['sweep-estimate'], token: 'USDT' }),
    'Сеть Base Sepolia: сбор USDT требует подозрительно много газа: 2\u00a0500\u00a0000 при пределе 1\u00a0030\u00a0000.');
  assert.equal(title('sweep-emptied'), `Сеть Base Sepolia: на адресе 0x${'b'.repeat(40)} не хватает 500.00 USDT по сравнению с учтёнными пополнениями.`);
  assert.match(advice('sweep-emptied'), /обозревателе блоков.+сбор в кошелёк казино.+Возможно и списание эмитентом/);
  assert.match(advice('sweep-emptied'), /Зачисления игроку не меняются.+расхождение увеличится/);
  assert.doesNotMatch(advice('sweep-emptied'), /не придут|эмитент списал/);
  assert.match(title('sweep-unknown'), /сбор 12 ждёт больше часа.+проверить все попытки/);
  assert.match(advice('sweep-unknown'), /проверку транзакций.+повторит проверку сам/);
  // A reconciliation held up for 7 days names what holds it up; the swept money is already in the casino wallet.
  assert.equal(title('sweep-reconcile'), 'Сеть Base Sepolia: сверка сбора 12 отложена больше 7 дней.');
  // Only the first held address is named, so the advice claims nothing of the others held with it.
  assert.match(advice('sweep-reconcile'), new RegExp(`^Перевод на адрес 0x${'b'.repeat(40)} ждёт подтверждения другим провайдером\\..+Адреса без таких препятствий уже сверены\\.`));
  assert.match(advice('sweep-reconcile', { sweep: 12, cause: 'set-aside', address: '0x' + 'b'.repeat(40) }),
    new RegExp(`^Блок с переводами на адрес 0x${'b'.repeat(40)} отложен и не перечитан\\..+Адреса без таких препятствий уже сверены\\.`));
  for (const cause of ['pending', 'set-aside', 'safety']) {
    assert.doesNotMatch(advice('sweep-reconcile', { sweep: 12, cause, address: '0x' + 'b'.repeat(40) }), /Остальные адреса/);
  }
  assert.match(advice('sweep-reconcile', { sweep: 12, cause: 'safety' }), /^Страховка ещё не прочитала блок сбора\./);
  for (const cause of ['pending', 'set-aside', 'safety']) {
    assert.match(advice('sweep-reconcile', { sweep: 12, cause, address: '0x' + 'b'.repeat(40) }), /деньги в кошельке казино\. Сверка повторяется раз в час\.$/);
  }
  // A retry after a revert is promised only while the factory accepts the server: a changed sweeper turns it into sweep-sweeper.
  assert.equal(advice('sweep-reverted'), 'Комиссия списана, деньги остались на адресах игроков. Через 6 часов сбор попробует снова и исключит адреса, '
    + 'замороженные эмитентом. Если откат вызван сменой сборщика в фабрике, сбор не начнётся, пока фабрика не примет адрес оплаты комиссий сервера: '
    + 'об этом придёт отдельное уведомление с тем, что сделать.');
  assert.match(CHAIN_SWEEP_WAIT_TEXT.reverted, /если фабрика по-прежнему принимает сбор от адреса оплаты комиссий сервера\.$/);
  assert.match(advice('sweep-reverted', { sweep: 12, outOfGas: 1 }), /^Не хватило газа\./);
  assert.equal(CHAIN_USAGE_LABELS.sweep, 'сбор');
  // Wei with 18 decimals, written like the dollar amounts: a decimal comma, the whole part grouped by non-breaking spaces. From 0.001 at most
  // six decimals, below it three significant digits, so a Base fee never reads as 0; rounded half up, or up when asked; no trailing zeros.
  for (const [wei, text] of [['0', '0'], ['1', '0,000000000000000001'], ['360000000000', '0,00000036'], ['471207000000', '0,000000471'],
    ['499999999999', '0,0000005'], ['500000000000', '0,0000005'], ['52000000000000', '0,000052'], ['246000000000000', '0,000246'],
    ['999999999999999', '0,001'], ['1000000000000000', '0,001'], ['1000000000000000000', '1'], ['1234567890123456789', '1,234568'],
    ['1234500000000000000000', '1\u00a0234,5'], ['20000000000000000', '0,02'], ['123456000000000000000000', '123\u00a0456'], ['x', '0'], ['-1', '0'], ['', '0']] as const) {
    assert.equal(chainNativeAmount(wei), text, wei);
    if (text !== '0') assert.ok(!/^0(,0*)?$/.test(text), wei + ' is not zero');
  }
  for (const [wei, text] of [['0', '0'], ['1', '0,000000000000000001'], ['471207000001', '0,000000472'], ['1234567000000000000', '1,234567'],
    ['1234567000000000001', '1,234568'], ['999999999999999', '0,001']] as const) {
    assert.equal(chainNativeAmount(wei, 'up'), text, 'up ' + wei);
  }
  // Down for a balance next to a need or threshold: never zero for a positive amount, never above the amount.
  for (const [wei, text] of [['0', '0'], ['1', '0,000000000000000001'], ['471207999999', '0,000000471'], ['999999999999999', '0,000999'],
    ['1000000000000000', '0,001'], ['1999999999999999', '0,001999'], ['1234567999999999999', '1,234567'], ['1000000900000000000', '1'], ['x', '0']] as const) {
    assert.equal(chainNativeAmount(wei, 'down'), text, 'down ' + wei);
  }
});

test('the slowed search interval in the texts is the one the scanner uses', () => {
  assert.equal(LIMITED_ROUND_MS, 15 * 60_000);
  assert.match(chainAlertText(alert('budget-100'), 'Base Sepolia', money).advice, /раз в 15 минут/);
});

test('attention items follow the current state and stay silent for a healthy gateway', () => {
  const usage = { budget: 1000, requests: 10, failed: 0, byKind: { chain: 1, head: 1, search: 8, safety: 0, retry: 0, receipt: 0, sweep: 0, payout: 0 } };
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

test('sweep attention items follow the sweep state; waiting for the amount, the budget or an estimate stays silent', () => {
  const usage = { budget: 1000, requests: 10, failed: 0, byKind: { chain: 1, head: 1, search: 8, safety: 0, retry: 0, receipt: 0, sweep: 0, payout: 0 } };
  const healthy: ChainNetworkStatus = { id: 'base-sepolia', name: 'Base Sepolia', halt: null, limited: false, usage: { primary: usage, secondary: usage },
    searches: { active: 0, due: 0 }, pending: { count: 0, stuck: 0, oldestAt: null }, skipped: { open: 0, stuck: 0, oldestAt: null },
    review: { count: 0, units: '0', recent: 0 }, safety: { running: false, startedAt: null, nextAt: null } };
  const idle: ChainSweepNetworkStatus = { enabled: true, payer: '0x' + '1'.repeat(40), treasury: '0x' + '2'.repeat(40), symbol: 'ETH', batchUnits: '500000000',
    maxWaitHours: 72, maxFeeGwei: '0.5', wait: { reason: 'amount', since: NOW - 2 * DAY, until: NOW + 300_000 }, tokenWaits: [],
    gas: { balanceWei: '20000000000000000', checkedAt: NOW - 3600_000, lowWei: '10000000000000000', perSweepWei: '30000000000000', reserveWei: '72000000000000' },
    waiting: [{ token: 'USDC', units: '42000000', addresses: 3, oldestAt: NOW - DAY }], open: null, frozen: { count: 2, recent: 0 }, foreign: { recent: 0 },
    week: { sweeps: 4, units: '900000000', feeWei: '120000000000000' } };
  const items = (sweep: Partial<ChainSweepNetworkStatus>, extra: Partial<ChainGatewayStatus> = {}) =>
    chainAttention({ ...chainStatusDisabled(NOW), enabled: true, networks: [{ ...healthy, sweep: { ...idle, ...sweep } }], ...extra }, NOW).map(i => [i.level, i.text]);
  const wait = (reason: ChainSweepWaitReason, since: number | null = NOW - 3600_000) => ({ wait: { reason, since, until: since === null ? null : NOW + 900_000 } });
  for (const quiet of [{}, { wait: null }, wait('amount'), wait('budget'), wait('estimate'), wait('off', null), wait('fee', NOW - CHAIN_SWEEP_FEE_ALERT_MS + 1),
    { open: { id: 7, token: 'USDC', nonce: 3, addresses: 3, expectedUnits: '42000000', attempts: 1, txHash: '0x' + 'ab'.repeat(32), createdAt: NOW - CHAIN_SWEEP_STUCK_MS + 1,
      acceptedAt: NOW - 60_000, minedBlock: null } },
    { open: { id: 7, token: 'USDC', nonce: 3, addresses: 3, expectedUnits: '42000000', attempts: 4, txHash: '0x' + 'ab'.repeat(32), createdAt: NOW - 5 * 3600_000,
      acceptedAt: NOW - 5 * 3600_000, minedBlock: 1200 } },
    { gas: { ...idle.gas, balanceWei: null } }, { gas: { ...idle.gas, balanceWei: idle.gas.lowWei } }, { gas: { ...idle.gas, balanceWei: 'not wei' } },
    // A gas payer below its threshold is no matter while no sweep starts or is open: switched off, the dot goes out.
    { enabled: false, ...wait('off', null), gas: { ...idle.gas, balanceWei: '1' } },
    // A retry passes unnoticed for its first 30 minutes.
    wait('retry', NOW - CHAIN_SWEEP_RETRY_ALERT_MS + 1)]) {
    assert.deepEqual(items(quiet as Partial<ChainSweepNetworkStatus>), [], JSON.stringify(quiet));
  }
  assert.deepEqual(chainAttention({ ...chainStatusDisabled(NOW), enabled: true, networks: [healthy] }, NOW), [], 'a network without a sweep block');
  const critical = (text: string) => [['critical', 'Сеть Base Sepolia: ' + text]], warning = (text: string) => [['warning', 'Сеть Base Sepolia: ' + text]];
  assert.deepEqual(items(wait('gas')), critical('сбор ждёт пополнения адреса оплаты комиссий.'));
  assert.deepEqual(items(wait('factory')), critical('сбор не запускается, фабрика или провайдеры не прошли проверку.'));
  assert.deepEqual(items(wait('sweeper')), critical('сбор остановлен, фабрика не принимает сбор от адреса оплаты комиссий.'));
  assert.deepEqual(items(wait('signer', null)), critical('подпись сбора остановлена до перезапуска платёжного сервиса.'));
  assert.deepEqual(items(wait('rejected')), critical('провайдеры отвергли транзакцию сбора.'));
  assert.deepEqual(items({ tokenWaits: [{ token: 'USDT', until: NOW + 3600_000 }, { token: 'EURC', until: NOW + 600_000 }] }),
    critical('монета не переводится в кошелёк казино (USDT, EURC).'));
  assert.deepEqual(items({ frozen: { count: 3, recent: 1 } }), critical('адреса, замороженные эмитентом за 7 дней: 1.'));
  assert.deepEqual(items({ gas: { ...idle.gas, balanceWei: '9999999999999999' } }), warning('на адресе оплаты комиссий меньше порога.'));
  assert.deepEqual(items({ enabled: false, wait: null, gas: { ...idle.gas, balanceWei: '1' }, open: { id: 7, token: 'USDC', nonce: 3, addresses: 3,
    expectedUnits: '42000000', attempts: 1, txHash: '0x' + 'ab'.repeat(32), createdAt: NOW - 60_000, acceptedAt: NOW - 60_000, minedBlock: null } }),
    warning('на адресе оплаты комиссий меньше порога.'), 'switched off with a sweep still open: its replacements need gas');
  assert.deepEqual(items(wait('retry', NOW - CHAIN_SWEEP_RETRY_ALERT_MS)), warning('шаг сбора не выполняется больше 30 минут, проверь провайдеров сети.'));
  // The number of a sweep was taken by another transaction, or both providers counted more transactions of the gas payer: for 7 days.
  // The payment service counts sweep-key rows over 7 days (key.recent); without the count, a report of an older service, the cabinet
  // looks at the alert rows it lists.
  const leak = critical('ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.');
  assert.deepEqual(items({ foreign: { recent: 1 } }), leak);
  assert.deepEqual(items({ key: { recent: 1 } }), leak, 'counted although no row is listed');
  assert.deepEqual(items({ key: { recent: 0 } }, { alerts: [alert('sweep-key')] }), [], 'the count wins over the list');
  assert.deepEqual(items({ key: { recent: 2 }, foreign: { recent: 1 } }), leak, 'one item for both counts');
  assert.deepEqual(items({}, { alerts: [alert('sweep-key', PARAMS['sweep-key'], { lastAt: NOW - 6 * DAY })] }), leak);
  assert.deepEqual(items({ foreign: { recent: 2 } }, { alerts: [alert('sweep-key')] }), leak, 'one item for both');
  assert.deepEqual(items({}, { alerts: [alert('sweep-key', PARAMS['sweep-key'], { lastAt: NOW - 7 * DAY })] }), [], 'older than 7 days');
  assert.deepEqual(items({}, { alerts: [alert('sweep-key', PARAMS['sweep-key'], { network: 'polygon-amoy' })] }), [], 'another network');
  // An issuer took the balance of a frozen address in the last 7 days.
  const row = (emptiedAt?: number, network = 'base-sepolia'): ChainFrozenRow => ({ network, token: 'USDT', address: '0x' + 'b'.repeat(40), playerId: 'p',
    units: '500000000', since: NOW - 9 * DAY, checkedAt: NOW - DAY, ...(emptiedAt === undefined ? {} : { emptiedAt }) });
  assert.deepEqual(items({}, { frozen: [row(NOW - DAY), row(NOW - 2 * DAY), row(NOW - 8 * DAY), row(), row(NOW, 'polygon-amoy')] }),
    critical('замороженных адресов с расхождением за 7 дней: 2.'), 'a report without the count: the listed rows');
  // The payment service counts every emptied mark of the last 7 days, also those beyond the 50 newest freezes it lists.
  assert.deepEqual(items({ frozen: { count: 51, recent: 0, emptied: 1 } }, { frozen: [] }), critical('замороженных адресов с расхождением за 7 дней: 1.'));
  assert.deepEqual(items({ frozen: { count: 2, recent: 0, emptied: 0 } }, { frozen: [row(NOW - DAY)] }), [], 'the count wins over the list');
  assert.deepEqual(items(wait('fee', NOW - CHAIN_SWEEP_FEE_ALERT_MS)), warning('сбор отложен из-за высокой комиссии больше 6 часов.'));
  assert.deepEqual(items({ open: { id: 7, token: 'USDC', nonce: 3, addresses: 3, expectedUnits: '42000000', attempts: 2, txHash: '0x' + 'ab'.repeat(32),
    createdAt: NOW - CHAIN_SWEEP_STUCK_MS, acceptedAt: null, minedBlock: null } }), warning('транзакция сбора не попадает в блок больше часа.'));
  assert.deepEqual(items(wait('reverted')), warning('транзакция сбора откатилась, повтор через 6 часов.'));
  const all = items({ ...wait('gas'), gas: { ...idle.gas, balanceWei: '1' }, frozen: { count: 1, recent: 1 } });
  assert.deepEqual(all.map(([level]) => level), ['critical', 'critical', 'warning'], 'critical items first');
  for (const [, text] of all) clean(text, text);
  // The cabinet explains every pause with the same wording as the advice of the alerts.
  assert.deepEqual(Object.keys(CHAIN_SWEEP_WAIT_TEXT).sort(),
    ['amount', 'budget', 'estimate', 'factory', 'fee', 'gas', 'off', 'rejected', 'retry', 'reverted', 'signer', 'sweeper']);
  for (const text of [...Object.values(CHAIN_SWEEP_WAIT_TEXT), CHAIN_SWEEP_WAIT_FALLBACK]) clean(text, text);
  assert.match(CHAIN_SWEEP_WAIT_TEXT.retry, /больше 30 минут/);
  // Amounts that do not pay their own share of the fee wait without a deadline: the amount wait and the rule line promise them nothing.
  assert.match(CHAIN_SWEEP_WAIT_TEXT.amount, /не окупают свою долю комиссии \(maxFeeShareBps\), ждёт без срока и в сумму не входит: он уйдёт в сбор, когда газ подешевеет или на него придёт больше денег\.$/);
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 16);
  const rule = (waiting: ChainSweepNetworkStatus['waiting']) => chainSweepRule({ ...idle, waiting }, NOW, money, date);
  // A lone address pays the transaction's own cost too: an amount that pays only its own share may still wait.
  const share = 'Сумма и срок считаются только по адресам, которые окупают свою долю комиссии вместе с частью платы за саму транзакцию.';
  assert.equal(rule([{ token: 'USDC', units: '42000000', addresses: 3, oldestAt: NOW - DAY }, { token: 'USDT', units: '1000000', addresses: 1, oldestAt: null }]),
    `Сбор начнётся при 500.00 USD по одной монете или через 72 ч после перевода (для самого старого перевода это ${date(NOW + 2 * DAY)}). ${share}`);
  for (const waiting of [[{ token: 'USDC', units: '42000000', addresses: 3, oldestAt: NOW - 4 * DAY }], [{ token: 'USDC', units: '1', addresses: 1, oldestAt: null }], []]) {
    assert.equal(rule(waiting), `Сбор начнётся при 500.00 USD по одной монете или через 72 ч после перевода. ${share}`, 'no date once it has passed, or without one');
  }
  clean(rule([]), 'rule');
  assert.equal(CHAIN_SWEEP_RETRY_ALERT_MS, 30 * 60_000);
  // A reason of a newer payment service, and a code this cabinet does not know, still read as plain words.
  assert.deepEqual(items(wait('later' as ChainSweepWaitReason)), []);
  const unknown = chainAlertText(alert('sweep-later' as ChainAlertCode, {}), 'Base Sepolia', money);
  clean(unknown.title, 'unknown code'); clean(unknown.advice, 'unknown code');
  assert.equal(CHAIN_SWEEP_FEE_ALERT_MS, FEE_ALERT_MS);
  assert.equal(CHAIN_SWEEP_STUCK_MS, STUCK_ALERT_MS);
});

test('the freeze texts tell where the money is, what it costs the casino and whether and when the player gets a new address', () => {
  const date = (at: number) => `<${at}>`, dash = '\u2014', money = (units: string) => (Number(units) / 1e6).toFixed(2);
  // Not swept yet, on the current address: the money stays, the address is not swept for the token, the player gets a new address on
  // every network that shows it.
  const kept = chainDepositFreezeText({ swept: false, addressReplacedAt: null }, date, money);
  assert.match(kept, /деньги останутся на его адресе пополнения/);
  assert.match(kept, /Адрес не будет собираться в кошелёк казино по этой монете/);
  assert.match(kept, /Игрок получит новый адрес пополнения во всех сетях, где касса показывала этот адрес, и касса будет показывать только новый\.$/);
  assert.doesNotMatch(kept, /не будет собрано/, 'nothing credited there: no cost');
  // Money credited on the same address and token stays there too: the dialog says how much the casino covers.
  const costly = chainDepositFreezeText({ swept: false, addressReplacedAt: null, uncollectedUnits: '37400000' }, date, money);
  assert.match(costly, /Адрес не будет собираться в кошелёк казино по этой монете\. Уже зачислено игроку и не будет собрано: 37\.40 USD, это покроет казино\. Игрок получит/);
  assert.doesNotMatch(chainDepositFreezeText({ swept: false, addressReplacedAt: null, uncollectedUnits: '0' }, date, money), /не будет собрано/);
  // The network is out of the settings: the other networks of the address change at once, this one when it is back.
  assert.match(chainDepositFreezeText({ swept: false, addressReplacedAt: null }, date, money, false),
    /Игрок получит новый адрес пополнения: в других сетях, где касса показывала этот адрес, сразу, а в этой сети, когда она вернётся в настройки\.$/);
  // A sweep moved the transfer before it was found: the money is in the casino wallet and nothing stays on the address.
  const swept = chainDepositFreezeText({ swept: true, addressReplacedAt: null }, date, money);
  assert.match(swept, /Деньги этого перевода уже в кошельке казино: сбор перенёс их туда раньше, чем перевод нашёлся/);
  assert.match(swept, /Сбор с адреса по этой монете продолжится/);
  assert.doesNotMatch(swept, /останутся на его адресе|не будет собираться/);
  // A sweep already sent moves it: it is on its way to the casino wallet, which cannot be stopped.
  const sweeping = chainDepositFreezeText({ swept: false, sweeping: true, addressReplacedAt: null }, date, money);
  assert.match(sweeping, /^Решение окончательное: пополнение не зачислится игроку\. Деньги этого перевода переносит в кошелёк казино сбор, который уже отправлен в сеть, раньше чем перевод нашёлся\. Отменить отправленный сбор нельзя\./);
  assert.doesNotMatch(sweeping, /останутся на его адресе|не будет собираться/);
  // A transfer to an address replaced before: no new address.
  const replaced = chainDepositFreezeText({ swept: false, addressReplacedAt: 42 }, date, money);
  assert.match(replaced, /Этот адрес игрока уже заменён <42>, новый адрес из-за этой заморозки не выдаётся/);
  assert.doesNotMatch(replaced, /получит новый адрес/);
  // An older report without the fields: only the general rule.
  assert.equal(chainDepositFreezeText({}, date, money), 'Решение окончательное: пополнение не зачислится игроку, а деньги останутся на его адресе пополнения. '
    + 'Адрес не будет собираться в кошелёк казино по этой монете.');
  // A credit on an address and token another freeze keeps out of sweeps: the casino covers it.
  const credit = chainDepositCreditText({ addressFrozen: false, units: '5000000', token: 'USDC' }, money);
  assert.equal(credit, 'Пополнение пойдёт обычным путём: сумма зачислится на баланс игрока, а если она меньше минимума, добавится к накоплению до минимума. '
    + 'Отменить зачисление нельзя.');
  const covered = chainDepositCreditText({ addressFrozen: true, units: '5000000', token: 'USDC' }, money);
  assert.equal(covered, credit + ' Адрес этого перевода не собирается по этой монете из-за замороженного пополнения, поэтому сбор не возьмёт и эти 5.00 USDC: '
    + 'их покроет казино.');

  // The card reports the new address when it was written; until then, when the player gets it.
  const frozen = { decidedAt: 7, swept: false, addressReplacedAt: 7, addressReplacedByThis: true, newAddressAt: 8 };
  assert.equal(chainDepositFrozenText(frozen, date), 'Заморожено <7>. Пополнение не зачислится, адрес не собирается по этой монете. '
    + 'Игрок получил новый адрес пополнения <8>.');
  assert.equal(chainDepositFrozenText({ ...frozen, newAddressAt: null }, date, false), 'Заморожено <7>. Пополнение не зачислится, адрес не собирается по этой монете. '
    + 'Игрок получит новый адрес, когда сеть вернётся в настройки.');
  assert.match(chainDepositFrozenText({ ...frozen, newAddressAt: null }, date), /Игрок получит новый адрес, когда откроет кассу\.$/);
  assert.match(chainDepositFrozenText({ ...frozen, newAddressAt: undefined }, date), /Игрок получил новый адрес пополнения <7>\.$/, 'an older report');
  assert.equal(chainDepositFrozenText({ ...frozen, swept: true, addressReplacedAt: 5, addressReplacedByThis: false }, date),
    'Заморожено <7>. Пополнение не зачислится. Его деньги уже в кошельке казино: сбор перенёс их раньше, чем перевод нашёлся. '
    + 'Адрес был заменён раньше, <5>, после другой заморозки.');
  assert.match(chainDepositFrozenText({ ...frozen, sweeping: true }, date), /Его деньги переносит в кошелёк казино сбор, отправленный раньше, чем перевод нашёлся\./);
  assert.equal(chainDepositFrozenText({ decidedAt: null }, date), 'Заморожено. Пополнение не зачислится, адрес не собирается по этой монете.');

  // A transfer found after its address was replaced came to an old address; one found before went to the address of the time.
  assert.equal(chainDepositOldAddressText({ state: 'review', addressReplacedAt: 9, foundAt: 10, createdAt: 10 }, date), 'Перевод пришёл на старый адрес игрока, заменённый <9>.');
  assert.equal(chainDepositOldAddressText({ state: 'review', addressReplacedAt: 9, foundAt: 5, createdAt: 12 }, date), 'Адрес этого перевода заменён <9> после другой заморозки.');
  assert.equal(chainDepositOldAddressText({ state: 'review', addressReplacedAt: 9, createdAt: 12 }, date), 'Перевод пришёл на старый адрес игрока, заменённый <9>.');
  for (const row of [{ state: 'review' as const, addressReplacedAt: null, createdAt: 1 }, { state: 'frozen' as const, addressReplacedAt: 9, createdAt: 10 },
    { state: 'checking' as const, createdAt: 1 }]) {
    assert.equal(chainDepositOldAddressText(row, date), '');
  }

  assert.equal(chainStrandedText({ units: '37400000', addresses: 2 }, money), '37.40 USD на адресах с замороженными пополнениями: 2. Сбор их не возьмёт, '
    + 'казино покрывает эту сумму из своих денег. Учитывай её при сверке кошелька казино.');
  assert.equal(chainStrandedText({ units: '0', addresses: 0 }, money), 'нет денег, которые сбор не возьмёт.');
  for (const text of [kept, costly, swept, sweeping, replaced, credit, covered, chainDepositFrozenText(frozen, date), chainStrandedText({ units: '1', addresses: 1 }, money)]) {
    assert.ok(!text.includes(dash) && !/\{\d\}|undefined|null|NaN/.test(text), text);
  }
});

/** While Turnkey does not answer or refuses, a new gas price and the cancel of a stuck payout wait too: the owner reads it. */
const LATER = /Новая цена газа для уже отправленного перевода и отмена зависшего вывода тоже подписываются через Turnkey\. Поэтому отправленный перевод с низкой ценой газа получит новую цену, а зависший вывод отменится, только когда Turnkey снова подпишет/;

test('Turnkey texts: every refusal names its cause and fix, an outage its cause, and a stop by Turnkey reads apart from a foreign transaction', () => {
  const refusals = Object.keys(CHAIN_SIGNER_REFUSAL_TEXT).sort() as ChainSignerRefusal[];
  assert.deepEqual(refusals, ['answer', 'consensus', 'credentials', 'failed', 'identity', 'mismatch', 'not-found', 'permission', 'rejected', 'request']);
  for (const cause of refusals) {
    for (const during of ['sign', 'probe']) {
      const text = chainAlertText(alert('payout-signer', { kind: 'turnkey', cause, during }), 'Base Sepolia', money);
      clean(text.title, cause + ' title'); clean(text.advice, cause + ' advice');
      assert.ok(text.title.endsWith(CHAIN_SIGNER_REFUSAL_TEXT[cause].title), cause);
      assert.equal(text.title.startsWith('Пробная подпись: '), during === 'probe', cause);
      assert.match(text.advice, /^Вывод во всех сетях остановлен: .+резерве\. Уже отправленные переводы доводятся до конца\. /);
      assert.match(text.advice, LATER, cause + ' advice');
      assert.match(text.advice, /возобнови вывод в карточке сети: перед первой подписью сервис сделает пробную подпись\.$/);
    }
    const stop = chainPayoutStopText({ signer: cause });
    clean(stop, cause + ' stop');
    assert.match(stop, /^Вывод в сети остановлен: Turnkey отказал в подписи\. /);
    assert.match(stop, LATER, cause + ' stop');
  }
  assert.doesNotMatch(chainPayoutStopText({}), LATER, 'a stop by a foreign transaction does not speak of Turnkey');
  assert.match(CHAIN_SIGNER_REFUSAL_TEXT.permission.fix, /sign_transaction для счёта turnkey\.signWith на номерах сетей вывода/);
  assert.match(CHAIN_SIGNER_REFUSAL_TEXT.credentials.fix, /TURNKEY_API_KEY_FILE.+turnkey\.apiPublicKey/);
  // An unknown refusal code from a newer service still reads, and the old self-check alert keeps its text.
  const unknown = chainAlertText(alert('payout-signer', { kind: 'turnkey', cause: 'other' }), 'Base Sepolia', money);
  clean(unknown.title, 'unknown refusal'); clean(unknown.advice, 'unknown refusal');
  assert.equal(chainAlertText(alert('payout-signer', {}), 'Base Sepolia', money).title, 'Подпись выводов не прошла самопроверку.');
  assert.equal(chainPayoutStopText(null), CHAIN_PAYOUT_BLOCK_TEXT.stopped);
  assert.equal(chainPayoutStopText({}), CHAIN_PAYOUT_BLOCK_TEXT.stopped);
  for (const cause of Object.keys(CHAIN_SIGNER_OUTAGE_TEXT) as (keyof typeof CHAIN_SIGNER_OUTAGE_TEXT)[]) {
    const text = chainAlertText(alert('payout-signer-wait', { cause, since: NOW }), 'Base Sepolia', money);
    clean(text.title, cause); clean(text.advice, cause);
    assert.ok(text.title.includes(CHAIN_SIGNER_OUTAGE_TEXT[cause]), cause);
    assert.match(text.advice, /вывод продолжится сам\.$/);
    assert.match(text.advice, LATER, cause);
  }
  assert.match(CHAIN_SIGNER_OUTAGE_TEXT.network, /посредник по пути/);
  // A used up quota is told at once, so its alert does not speak of 15 minutes of silence, and it names both ways out.
  const quota = chainAlertText(alert('payout-signer-wait', { cause: 'quota', since: NOW }), 'Base Sepolia', money);
  assert.match(quota.title, /^Turnkey не подписывает выводы: закончились подписи по тарифу Turnkey\.$/);
  assert.match(quota.advice, /платный тариф.+Account Settings.+запасной сервер подписи/);
  assert.equal(chainSignerOutage('server', 'quota'), undefined, 'the own server has no quota');
  clean(CHAIN_PAYOUT_WAIT_TEXT.signer, 'signer wait');
  assert.match(CHAIN_PAYOUT_WAIT_TEXT.signer, /^Ждёт Turnkey: /);
  assert.match(CHAIN_PAYOUT_WAIT_TEXT.signer, LATER);
  for (const block of ['signer', 'kms', 'treasury', 'safe', 'mainnet'] as const) clean(CHAIN_PAYOUT_BLOCK_TEXT[block], block);
  for (const wait of ['safe', 'payment'] as const) clean(CHAIN_PAYOUT_WAIT_TEXT[wait], wait);
  assert.match(CHAIN_PAYOUT_BLOCK_TEXT.treasury, /плательщиком модуля \(payer\)/);
  assert.match(CHAIN_PAYOUT_BLOCK_TEXT.kms, /модуль вывода Safe с лимитами владельца/);
  assert.doesNotMatch(CHAIN_PAYOUT_BLOCK_TEXT.kms, /AWS KMS/);

  // Attention: a stop by Turnkey and one by a foreign transaction read apart; a wait for Turnkey warns only after 15 minutes.
  const base = payoutCard;
  const items = (n: Partial<ChainPayoutNetworkStatus>) => chainAttention({ ...chainStatusDisabled(NOW), enabled: true,
    payouts: { networks: [{ ...base, ...n }], approvals: [], approvalTotal: 0, recent: [], sanctions: { configured: false, count: null, fileAt: null, loadedAt: null, error: null } } }, NOW)
    .map(i => [i.level, i.text]);
  assert.deepEqual(items({}), []);
  assert.deepEqual(items({ stop: { seq: 1, reason: 'turnkey refused: permission', at: NOW, signer: 'permission' }, block: 'stopped' }),
    [['critical', 'Сеть Base Sepolia: вывод остановлен, Turnkey отказал в подписи.']]);
  assert.deepEqual(items({ stop: { seq: 1, reason: 'foreign transaction at nonce 4', at: NOW }, block: 'stopped' }),
    [['critical', 'Сеть Base Sepolia: вывод остановлен, кошелёк казино отправил чужую транзакцию.']]);
  // Safe mode: the payout key paused the module (or its pause is on its way): the stop as above; it could not: pause from the Safe now.
  for (const state of ['signing', 'sent', 'paused'] as const) {
    assert.deepEqual(items({ stop: { seq: 1, reason: 'foreign transaction at nonce 4', at: NOW, pause: { state, cause: null, txHash: null, nonce: 5, at: NOW } },
      block: 'stopped' }), [['critical', 'Сеть Base Sepolia: вывод остановлен, кошелёк казино отправил чужую транзакцию.']], state);
  }
  for (const state of ['failed', 'late'] as const) {
    assert.deepEqual(items({ stop: { seq: 1, reason: 'foreign transaction at nonce 4', at: NOW, pause: { state, cause: 'signer', txHash: null, nonce: null, at: NOW } },
      block: 'stopped' }), [['critical', 'Сеть Base Sepolia: ключ выводов использован не через платёжный сервис, поставить модуль на паузу им не вышло. '
      + 'Поставь модуль на паузу из Safe немедленно.']], state);
  }
  assert.deepEqual(items({ wait: { reason: 'signer', since: NOW - CHAIN_SIGNER_WAIT_ALERT_MS + 1 } }), []);
  assert.deepEqual(items({ wait: { reason: 'signer', since: NOW - CHAIN_SIGNER_WAIT_ALERT_MS } }),
    [['warning', 'Сеть Base Sepolia: выводы ждут Turnkey дольше 15 минут.']]);
  // Safe mode: a mismatch names what to fix; a check that does not get through warns after 30 minutes.
  assert.deepEqual(items({ block: 'safe', blockDetail: 'paused' }),
    [['critical', 'Сеть Base Sepolia: вывод остановлен, ' + CHAIN_PAYOUT_SAFE_TEXT.paused.title + ' ' + CHAIN_PAYOUT_SAFE_TEXT.paused.fix]]);
  assert.deepEqual(items({ block: 'safe', blockDetail: null }), [['critical', 'Сеть Base Sepolia: вывод остановлен, ' + CHAIN_PAYOUT_BLOCK_TEXT.safe]]);
  assert.deepEqual(items({ wait: { reason: 'safe', since: NOW - CHAIN_SWEEP_RETRY_ALERT_MS + 1 } }), []);
  assert.deepEqual(items({ wait: { reason: 'safe', since: NOW - CHAIN_SWEEP_RETRY_ALERT_MS } }),
    [['warning', 'Сеть Base Sepolia: проверка Safe и модуля вывода не проходит больше 30 минут, проверь провайдеров сети.']]);
});

test('the Safe part of a network card: addresses, the module, its limits, what is left and the last check with what to do', () => {
  const units = (n: number) => String(n * 1_000_000);
  const safe: ChainPayoutSafeStatus = { safe: '0x' + '5'.repeat(40), module: '0x' + 'a'.repeat(40), sender: '0x' + '7'.repeat(40),
    check: { status: 'ok', cause: null, at: NOW, nextAt: NOW + DAY },
    view: { payer: '0x' + '7'.repeat(40), paused: false, at: NOW,
      limits: { minimum: units(1), maximum: units(500), playerDay: units(1000), casinoDay: units(5000), reserve: units(1000), withdrawals: 2, singleBps: 500,
        playerBps: 1250, casinoBps: 2000 },
      left: { maximum: units(99), casinoDay: units(400), casinoLeft: units(390), surplus: units(990) } } };
  const lines = (s: ChainPayoutSafeStatus) => chainSafeLines(s, money, () => '13.12 12:00');
  const ok = lines(safe);
  for (const l of ok) { clean(l.title, l.title); clean(l.value, l.title); }
  assert.deepEqual(ok.map(l => [l.title, l.level]), [['Safe с деньгами игроков', ''], ['Модуль вывода', ''], ['Ключ выводов (плательщик модуля)', ''],
    ['Состояние модуля', ''], ['Лимиты модуля', ''], ['Осталось сейчас', ''], ['Если ключ выводов украдут', ''], ['Модуль прочитан', ''], ['Проверка в сети', '']]);
  assert.equal(ok[4].value, 'одна выплата от 1.00 до 500.00 USDC и не больше 5% баланса Safe; игрок за 24 часа до 1000.00 USDC (12,5%) и не больше 2 выводов; '
    + 'казино за 24 часа до 5000.00 USDC (20%); неприкосновенный остаток 1000.00 USDC');
  assert.equal(ok[5].value, 'казино за 24 часа 390.00 из 400.00 USDC, сверх остатка 990.00 USDC, одна выплата до 99.00 USDC');
  // The worst case with a stolen payout key: the whole casino day at this balance (400), not what is left of it (390), as payouts older
  // than 24 hours leave the window within the next 24 hours; never more than the balance above the reserve.
  assert.equal(ok[6].value, 'за 24 часа можно потерять не больше 400.00 USDC: так устроены лимиты модуля. Лимиты игрока не защищают, вор может '
    + 'придумать сколько угодно игроков; держат суточный лимит казино и неприкосновенный остаток. Расчёт по нынешнему балансу Safe: пополнения его увеличивают.');
  assert.equal(safeWorstDay({ casinoDay: units(400), surplus: units(990) }), units(400));
  assert.equal(safeWorstDay({ casinoDay: units(400), surplus: units(150) }), units(150), 'the reserve bounds it');
  assert.equal(safeWorstDay({ casinoDay: units(400), surplus: '0' }), '0', 'a paused module pays nothing');
  assert.match(lines({ ...safe, view: { ...safe.view!, left: { ...safe.view!.left!, surplus: units(150) } } })[6].value,
    /^за 24 часа можно потерять не больше 150\.00 USDC: /);
  assert.equal(ok[8].value, 'пройдена 13.12 12:00');
  // Paused, with another payer and nothing left: the lines say so and what the owner does.
  const paused = lines({ ...safe, check: { status: 'mismatch', cause: 'paused', at: NOW, nextAt: NOW + 600_000 },
    view: { ...safe.view!, paused: true, payer: '0x' + '8'.repeat(40), left: { ...safe.view!.left!, casinoLeft: '0' } } });
  assert.deepEqual(paused.filter(l => l.level).map(l => [l.title, l.level]), [['Плательщик в модуле', 'critical'], ['Состояние модуля', 'critical'],
    ['Осталось сейчас', 'warning'], ['Проверка в сети', 'critical']]);
  assert.equal(paused.at(-1)!.value, 'не пройдена 13.12 12:00: ' + CHAIN_PAYOUT_SAFE_TEXT.paused.title + ' ' + CHAIN_PAYOUT_SAFE_TEXT.paused.fix);
  // Before the first reading of the module, and while the providers do not answer.
  const first = lines({ ...safe, sender: null, check: { status: 'outage', cause: null, at: null, nextAt: null }, view: null });
  assert.deepEqual(first.map(l => [l.title, l.value]), [['Safe с деньгами игроков', safe.safe], ['Модуль вывода', safe.module],
    ['Ключ выводов (плательщик модуля)', 'не загружен'], ['Состояние модуля', 'ещё не читалось'],
    ['Проверка в сети', 'провайдеры не ответили или ответили по-разному, повтор через минуту']]);
  assert.equal(lines({ ...safe, check: { status: 'unchecked', cause: null, at: null, nextAt: null } }).at(-1)!.value, 'ещё не было');
});

test('the emergency pause of the payout key: alert, network card and attention say what happened and when the owner must pause from the Safe', () => {
  const p = (state: ChainPayoutSafePause['state'], cause: string | null = null) => ({ state, cause, nonce: '4', module: '0x' + 'a'.repeat(40) });
  const sent = chainSafePauseText('Base Sepolia', p('sent'));
  assert.equal(sent.title, 'Сеть Base Sepolia: ключ выводов использован не через платёжный сервис, номер 4. Ключ выводов поставил модуль вывода на паузу.');
  assert.match(sent.advice, /Снять паузу может только Safe\. Ключ выводов мог утечь: назначь новый ключ выводов транзакцией Safe \(setPayer\)/);
  assert.doesNotMatch(sent.advice, /Немедленно/);
  for (const cause of ['key', 'nonce', 'network', 'signer', 'send', 'restart', 'other']) {
    const text = chainSafePauseText('Base Sepolia', p('failed', cause));
    clean(text.title, cause); clean(text.advice, cause);
    assert.match(text.title, /^Сеть Base Sepolia: ключ выводов использован не через платёжный сервис, номер 4\. Модуль вывода не на паузе: /, cause);
    assert.match(text.advice, /^Немедленно поставь модуль на паузу в Safe: транзакция Safe pause с телефона владельца\./, cause);
  }
  assert.match(chainSafePauseText('Base Sepolia', p('late')).title, /не появилась в сети за 10 минут\.$/);
  // The card: the stop names the pause and, when it failed, what to do at once.
  const stop = (pause: ChainPayoutSafePause) => chainPayoutStopText({ pause });
  const pause = (state: ChainPayoutSafePause['state'], cause: string | null = null): ChainPayoutSafePause => ({ state, cause, txHash: null, nonce: 4, at: NOW });
  assert.match(stop(pause('paused')), /Модуль на паузе: его поставил ключ выводов\. Снять паузу может только Safe\./);
  assert.match(stop(pause('failed', 'signer')), /Поставить модуль на паузу ключом выводов не вышло\. Причина: Turnkey не подписал паузу: отказал или не ответил\. Немедленно/);
  assert.match(stop(pause('late')), /не появилась в сети за 10 минут\. Немедленно поставь модуль на паузу в Safe/);
  for (const state of ['signing', 'sent', 'paused', 'failed', 'late'] as const) clean(stop(pause(state, 'send')), state);
  // The pause text of the old key, used by the cancel and the payer advice.
  clean(SAFE_OLD_KEY_TEXT, 'old key');
  assert.ok(CHAIN_PAYOUT_SAFE_TEXT.payer.fix.includes(SAFE_OLD_KEY_TEXT));
  clean(CHAIN_PAYOUT_SAFE_TEXT.delay.title, 'delay'); clean(CHAIN_PAYOUT_SAFE_TEXT.delay.fix, 'delay');
});

test('own signing server texts: refusals, outages, stops and waits name the server, never Turnkey; a stop of the other signer only asks to resume', () => {
  const codes = ['credentials', 'permission', 'request', 'failed', 'answer', 'mismatch', 'identity'] as const;
  for (const cause of codes) {
    for (const during of ['sign', 'probe']) {
      const text = chainAlertText(alert('payout-signer', { kind: 'server', cause, during }), 'Base Sepolia', money);
      clean(text.title, cause); clean(text.advice, cause);
      assert.equal(text.title, (during === 'probe' ? 'Пробная подпись: ' : '') + chainSignerRefusal('server', cause)!.title);
      assert.match(text.advice, /^Вывод во всех сетях остановлен: .+тоже подписывает запасной сервер\. /);
      assert.doesNotMatch(text.title + text.advice, /Turnkey/, cause);
    }
    const stop = chainPayoutStopText({ signer: cause, signerKind: 'server' }, 'server');
    clean(stop, cause);
    assert.match(stop, /^Вывод в сети остановлен: запасной сервер подписи отказал в подписи\. /);
    assert.doesNotMatch(stop, /Turnkey/);
  }
  assert.match(chainSignerRefusal('server', 'permission')!.fix, /PAYOUT_SIGNER_CONFIG_FILE.+payout\.safe\.module.+maxFeeGwei/);
  assert.match(chainSignerRefusal('server', 'credentials')!.fix, /PAYOUT_SIGNER_SECRET_FILE/);
  for (const cause of ['network', 'timeout', 'server', 'busy', 'pending', 'clock', 'path', 'daily', 'other']) {
    const text = chainAlertText(alert('payout-signer-wait', { kind: 'server', cause, since: NOW }), 'Base Sepolia', money);
    clean(text.title, cause); clean(text.advice, cause);
    assert.doesNotMatch(text.title + text.advice, /Turnkey/, cause);
    assert.match(text.title, /^Запасной сервер подписи не отвечает дольше 15 минут: /);
    assert.equal(/причина в журнале/.test(text.title), cause === 'other', cause);
  }
  // Clocks that drifted apart and an edge that lets the payment service in no more name what to set right; neither stops a payout.
  assert.match(chainSignerOutage('server', 'clock')!, /часы .+ расходятся больше чем на минуту/);
  assert.match(chainSignerOutage('server', 'path')!, /signingServer\.url.+PAYMENTS_HOST_IP/);
  assert.equal(chainSignerRefusal('server', 'not-found'), undefined, 'the own server has no such refusal');
  // After the switch an old refusal of Turnkey is only a stop to lift: nothing to fix at Turnkey.
  const old = chainPayoutStopText({ signer: 'credentials' }, 'server');
  assert.match(old, /Turnkey не узнал ключ.+Теперь выводы подписывает запасной сервер подписи\. Возобнови вывод в карточке сети: перед первой подписью/);
  assert.doesNotMatch(old, /Создай новый ключ API|TURNKEY_API_KEY_FILE/);
  assert.match(chainPayoutStopText({ signer: 'failed', signerKind: 'server' }, 'turnkey'), /Теперь выводы подписывает Turnkey\./);
  assert.equal(chainPayoutStopText({ signer: 'permission' }, 'turnkey'), chainPayoutStopText({ signer: 'permission' }));
  // The wait, the pause and the signer line.
  assert.match(chainPayoutWaitText('signer', 'server')!, /^Ждёт запасной сервер подписи: он не ответил\./);
  assert.doesNotMatch(chainPayoutWaitText('signer', 'server')!, /Turnkey/);
  assert.equal(chainPayoutWaitText('signer', 'turnkey'), CHAIN_PAYOUT_WAIT_TEXT.signer);
  assert.equal(chainPayoutWaitText('gas', 'server'), CHAIN_PAYOUT_WAIT_TEXT.gas);
  const pause: ChainPayoutSafePause = { state: 'failed', cause: 'signer', txHash: null, nonce: 4, at: NOW };
  assert.match(chainPayoutStopText({ pause }, 'server'), /Причина: запасной сервер подписи не подписал паузу/);
  const paused = { state: 'failed' as const, cause: 'signer', nonce: '4', module: '0x' + 'a'.repeat(40) };
  assert.match(chainSafePauseText('Base', { ...paused, signer: 'server' }).title, /запасной сервер подписи не подписал паузу/);
  assert.match(chainSafePauseText('Base', paused).title, /Turnkey не подписал паузу/);
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  const at = Date.UTC(2026, 11, 18, 18, 5);
  const status = (o: Partial<ChainPayoutSignerStatus>): ChainPayoutSignerStatus => ({ kind: 'server', organizationId: null, probe: null, outage: null, refused: null, ...o });
  assert.equal(chainSignerText('server', status({}), date), 'запасной сервер подписи, пробной подписи ещё не было');
  assert.equal(chainSignerText('server', status({ probe: { at, ok: true, chainId: null, organizationName: null, cause: null }, chains: [{ chainId: 84532, at }] }), date),
    'запасной сервер подписи, последняя пробная подпись 2026-12-18 18:05 (номер сети 84532)');
  assert.equal(chainSignerText('server', status({ probe: { at, ok: false, chainId: 84532, organizationName: null, cause: 'identity' } }), date),
    'запасной сервер подписи, пробная подпись 2026-12-18 18:05 (номер сети 84532) не прошла: На запасном сервере подписи лежит другой ключ');
});

test('the allowance of 24 hours of the signing server: its line in the card, the two alerts with what to compare and do, the wait and the entry under attention', () => {
  const date = () => '18.12 21:05', coin = (wei: string, round: 'up' | 'down') => `${chainNativeAmount(wei, round)} ETH`;
  const use = (o: Partial<ChainSignerDaily> = {}) => [{ network: 'base-sepolia', at: NOW, feeWei: '1234567890123456', maxFeeWei: '5000000000000000', transactions: 12, maxTransactions: 100, ...o }];
  assert.equal(chainSignerDailyLine(undefined, 'base-sepolia', date, coin), null);
  assert.equal(chainSignerDailyLine(use(), 'polygon-amoy', date, coin), null);
  assert.deepEqual(chainSignerDailyLine(use(), 'base-sepolia', date, coin),
    { text: 'переводов 12 из 100, комиссии не больше 0,001235 ETH из 0,005 ETH (по ответу 18.12 21:05)', level: '' });
  // Either half of the allowance warns from 80% on.
  for (const [o, level] of [[{ transactions: 79 }, ''], [{ transactions: 80 }, 'warning'], [{ feeWei: '3999999999999999' }, ''], [{ feeWei: '4000000000000000' }, 'warning'],
    [{ feeWei: '0', transactions: 0 }, '']] as [Partial<ChainSignerDaily>, string][]) assert.equal(chainSignerDailyLine(use(o), 'base-sepolia', date, coin)!.level, level, JSON.stringify(o));
  const reached = chainAlertText(alert('payout-signer-daily'), 'Base Sepolia', money), near = chainAlertText(alert('payout-signer-daily-near'), 'Base Sepolia', money);
  assert.equal(reached.title, 'Сеть Base Sepolia: запасной сервер подписи исчерпал свой предел на 24 часа, выводы ждут.');
  assert.equal(near.title, 'Сеть Base Sepolia: запасной сервер подписи использовал больше 80% своего предела на 24 часа.');
  assert.match(reached.advice, /^Подписано за 24 часа: переводов 42 из 100, комиссии не больше 0,0049 ETH из 0,005 ETH\. Деньги игроков в резерве, .+продолжится сам/);
  assert.match(near.advice, /^Подписано за 24 часа: .+ Выводы пока идут\. /);
  for (const text of [reached, near]) assert.match(text.advice, /Сравни .+dailyFees или dailyTransactions.+PAYOUT_SIGNER_CONFIG_FILE.+Если их было меньше, .+пауз.+общий секрет/);
  // A refusal whose answer told no numbers leaves them out.
  const bare = chainAlertText(alert('payout-signer-daily', {}), 'Base Sepolia', money);
  clean(bare.title, 'bare'); clean(bare.advice, 'bare');
  assert.match(bare.advice, /^Деньги игроков в резерве/);
  clean(chainPayoutWaitText('signer-daily', 'server')!, 'wait');
  assert.match(chainPayoutWaitText('signer-daily', 'server')!, /^Запасной сервер подписи исчерпал свой предел на 24 часа в этой сети\..+продолжится сам/);
  const found = chainAttention({ ...chainStatusDisabled(NOW), enabled: true, payouts: { networks: [{ ...payoutCard, wait: { reason: 'signer-daily', since: NOW } }], approvals: [], approvalTotal: 0, recent: [],
    sanctions: { configured: false, count: null, fileAt: null, loadedAt: null, error: null }, signer: null } }, NOW);
  assert.ok(found.some(i => i.level === 'critical' && /запасной сервер подписи исчерпал свой предел на 24 часа, выводы ждут\.$/.test(i.text)), JSON.stringify(found));
});

test('the reserve signing server in the cabinet: ready, not ready with what to fix, and its coin for gas; one warning for each under attention', () => {
  const at = Date.UTC(2026, 11, 18, 18, 5), address = '0x' + '7'.repeat(40);
  const date = () => '18.12 21:05', coin = (wei: string) => `${Number(wei) / 1e18} ETH`;
  const standby = (o: Partial<ChainPayoutStandbyStatus>): ChainPayoutStandbyStatus => ({ kind: 'server', address, probe: { at, ok: true, chainId: null, cause: null },
    gas: [{ network: 'base-sepolia', wei: '20000000000000000', lowWei: '1000000000000000' }], ...o });
  const line = (o: Partial<ChainPayoutStandbyStatus>) => chainStandbyLine(standby(o), 'base-sepolia', date, coin);
  assert.equal(chainStandbyLine(null, 'base-sepolia', date, coin), null);
  assert.equal(chainStandbyLine(undefined, 'base-sepolia', date, coin), null);
  assert.deepEqual(line({}), { text: `готов, проверен 18.12 21:05. Ключ ${address}, на комиссии 0.02 ETH.`, level: '' });
  assert.deepEqual(line({ probe: null, gas: [] }), { text: `ещё не проверялся. Ключ ${address}.`, level: '' });
  assert.deepEqual(line({ gas: [{ network: 'base-sepolia', wei: '0', lowWei: '1000000000000000' }] }),
    { text: `готов, проверен 18.12 21:05. Ключ ${address}, на комиссии 0 ETH при пороге 0.001 ETH: пополни его заранее.`, level: 'warning' });
  for (const cause of ['credentials', 'permission', 'request', 'failed', 'answer', 'mismatch', 'identity', 'network', 'timeout', 'server', 'busy', 'pending', 'clock', 'path', 'daily'] as const) {
    const found = line({ probe: { at, ok: false, chainId: 84532, cause } })!;
    clean(found.text, cause);
    assert.equal(found.level, 'warning');
    assert.match(found.text, /^не готов, проверен 18\.12 21:05: [^А-ЯЁ]/, cause);
    assert.doesNotMatch(found.text, /[Вв]озобнови вывод/, 'nothing is stopped by the reserve');
    const text = chainAlertText(alert('payout-standby', { cause }), 'Base Sepolia', money);
    clean(text.title, cause); clean(text.advice, cause);
    assert.match(text.advice, /^Вывод через Turnkey идёт как обычно, но переключиться/);
    assert.doesNotMatch(text.advice, /[Вв]озобнови вывод/);
  }
  const gas = chainAlertText(alert('payout-standby', { cause: 'gas', balance: '100000000000000', low: '1000000000000000', symbol: 'ETH' }, { network: 'base-sepolia' }), 'Base Sepolia', money);
  assert.equal(gas.title, 'Сеть Base Sepolia: на ключе запасного сервера подписи мало монеты сети: 0,0001 при пороге 0,001 ETH.');
  const used = chainAlertText(alert('payout-standby', { cause: 'used', transactions: 3 }, { network: 'base-sepolia' }), 'Base Sepolia', money);
  assert.equal(used.title, 'Сеть Base Sepolia: запасной сервер подписи подписывал переводы, хотя выводы идут через Turnkey. За 24 часа: 3.');
  clean(used.advice, 'used');
  assert.match(used.advice, /^Если в последние сутки ты переключал подпись на него, всё в порядке\. .+общий секрет украден.+PAYOUT_SIGNER_SECRET_FILE/);
  const attention = (signer: ChainPayoutStandbyStatus | null, transactions = 0) => chainAttention({ ...chainStatusDisabled(NOW), enabled: true,
    payouts: { networks: [], approvals: [], approvalTotal: 0, recent: [], sanctions: { configured: false, count: null, fileAt: null, loadedAt: null, error: null },
      signer: { kind: 'turnkey', organizationId: 'org-1', probe: null, outage: null, refused: null, standby: signer,
        daily: [{ network: 'base-sepolia', at, feeWei: '1', maxFeeWei: '1000', transactions, maxTransactions: 100 }] } } }, NOW).map(i => [i.level, i.text]);
  assert.deepEqual(attention(standby({})), []);
  assert.deepEqual(attention(standby({}), 1), [['warning', 'Сеть base-sepolia: запасной сервер подписи подписывал переводы, хотя выводы идут через Turnkey.']]);
  assert.deepEqual(attention(null, 1), [], 'the server in use signs the payouts');
  assert.deepEqual(attention(null), []);
  assert.deepEqual(attention(standby({ probe: { at, ok: false, chainId: 84532, cause: 'timeout' }, gas: [{ network: 'base-sepolia', wei: '1', lowWei: '2' }] })),
    [['warning', 'Запасной сервер подписи не готов: запасной сервер подписи не ответил вовремя.'],
      ['warning', 'Сеть base-sepolia: на ключе запасного сервера подписи меньше порога монеты сети.']]);
});

test('the signer line of a network card: Turnkey with its organization and the probe on every chain id, the oldest time or the one that failed', () => {
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  const at = Date.UTC(2026, 11, 17, 18, 5), earlier = at - 3600_000;
  const signer = (o: Partial<ChainPayoutSignerStatus>): ChainPayoutSignerStatus =>
    ({ kind: 'turnkey', organizationId: 'org-1', probe: null, outage: null, refused: null, ...o });
  const line = (o: Partial<ChainPayoutSignerStatus>) => chainSignerText('turnkey', signer(o), date);
  assert.equal(chainSignerText('key-file', null, date), 'ключ из файла (только тестовые сети)');
  assert.equal(chainSignerText('kms', null, date), 'AWS KMS');
  assert.equal(chainSignerText(null, null, date), 'ключ не загружен');
  assert.equal(chainSignerText('turnkey', null, date), 'Turnkey, организация не известна, пробной подписи ещё не было');
  assert.equal(line({ chains: [{ chainId: 84532, at: null }] }), 'Turnkey, организация org-1, пробной подписи ещё не было');
  const ok = { at, ok: true, chainId: null, organizationName: 'Royal test', cause: null };
  assert.equal(line({ probe: ok, chains: [{ chainId: 84532, at }] }), 'Turnkey, организация «Royal test», последняя пробная подпись 2026-12-17 18:05 (номер сети 84532)');
  assert.equal(line({ probe: ok, chains: [{ chainId: 84532, at }, { chainId: 11155111, at: earlier }] }),
    'Turnkey, организация «Royal test», последняя пробная подпись 2026-12-17 17:05 (номера сетей 84532, 11155111)', 'the oldest of them');
  assert.equal(line({ probe: ok, chains: [{ chainId: 84532, at }, { chainId: 11155111, at: null }] }),
    'Turnkey, организация «Royal test», последняя пробная подпись 2026-12-17 18:05 (номер сети 84532), на номере сети 11155111 пробной подписи ещё не было');
  // An older report without chains.
  assert.equal(line({ probe: ok }), 'Turnkey, организация «Royal test», последняя пробная подпись 2026-12-17 18:05');
  assert.equal(line({ probe: { at, ok: false, chainId: 11155111, organizationName: 'Royal test', cause: 'permission' }, chains: [{ chainId: 84532, at }, { chainId: 11155111, at: null }] }),
    'Turnkey, организация «Royal test», пробная подпись 2026-12-17 18:05 (номер сети 11155111) не прошла: Политика Turnkey не разрешает эту подпись');
  assert.equal(line({ probe: { at, ok: false, chainId: 84532, organizationName: null, cause: 'timeout' } }),
    'Turnkey, организация org-1, пробная подпись 2026-12-17 18:05 (номер сети 84532) не прошла: Turnkey не ответил вовремя');
  assert.equal(line({ probe: { at, ok: false, chainId: null, organizationName: null, cause: 'unknown' } }),
    'Turnkey, организация org-1, пробная подпись 2026-12-17 18:05 не прошла: причина в журнале');
  for (const text of [line({ probe: ok, chains: [{ chainId: 84532, at }] })]) assert.ok(!text.includes('\u2014'));
});
