import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { createOwnerNotices } from '../../server/payments/runtime';
import { telegramSettings, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore, startChainGatewayWorker, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { NOTICE_EVENT_GAP_MS, NOTICE_HORIZON_MS, NOTICE_LISTED, NOTICE_QUIET_BY_CODE, NOTICE_QUIET_MS, NOTICE_REMIND_MS, NOTICE_RETRY_MAX_MS, NOTICE_STEP_MS, noticeGreeting, noticeMessage, type OwnerNotice, OwnerNotices }
  from '../../server/chain-gateway/notices';
import { PAYOUT_FUNDS_WAIT_MS, SAFE_RECHECK_MS } from '../../server/chain-gateway/payouts';
import { GAS_WAIT_MS } from '../../server/chain-gateway/sweeps';
import { loadTelegramToken, TELEGRAM_TEXT_MAX, TelegramFault, TelegramMessenger } from '../../server/chain-gateway/telegram';
import { CHAIN_ALERT_EVENTS, CHAIN_ALERT_LEVEL, CHAIN_ALERT_TELEGRAM_AFTER, chainAttention, chainTelegramText, type ChainAlertCode, type ChainAlertRow } from '../../src/shared/chainGatewayAdmin';

// The owner's Telegram notices: which alerts go, when they are repeated, what survives a restart and an outage, and that the bot token
// never shows. Nothing here reaches Telegram.

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const TOKEN = '1234567890:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQr', CHAT = '555000111';
const directory = mkdtempSync(join(tmpdir(), 'royal-telegram-'));
after(() => rmSync(directory, { recursive: true, force: true }));
let files = 0;
const tokenFile = (text = TOKEN + '\n', mode = 0o600) => { const path = join(directory, 'token-' + files++); writeFileSync(path, text, { mode }); return path; };

function network(overrides: Partial<ChainNetwork> = {}): ChainNetwork {
  return { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: '0xfac7000000000000000000000000000000000001', blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: '0x0000000000000000000000000000000000c0ffee', decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip', holdScore: 71 }, ...overrides };
}

/** The owner was greeted already, unless `greeted` is false. */
async function fixture(config: Partial<ChainGatewayConfig> = {}, greeted = true) {
  const db = new PostgresDatabase(':memory:');
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const provider = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = Date.UTC(2026, 11, 18, 9);
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, provider, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const settings: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, networks: [network()], ...config };
  const readers = () => { throw new Error('no provider here'); };
  const store = new ChainDepositStore(wallet, settings, readers, () => clock, () => {});
  await store.ready;
  const sent: string[] = [], log: string[] = [], faults: (TelegramFault | Error)[] = [];
  const messenger = { async send(text: string) { const fault = faults.shift(); if (fault) throw fault; sent.push(text); } };
  const open = () => new OwnerNotices(store, db, messenger, () => clock, message => log.push(message));
  const f = { db, store, sent, log, faults, messenger, open, notices: open(),
    raise(code: ChainAlertCode, input: Partial<ChainAlertInput> = {}, gated = false) { store.report({ network: 'base-sepolia', code, ...input }, code, gated); },
    /** One step of the worker after `ms`; the messages it sent. */
    async step(ms = NOTICE_STEP_MS) { clock += ms; const before = sent.length; await f.notices.step(); return sent.slice(before); },
    advance(ms: number) { clock += ms; }, get now() { return clock; }, close: () => db.close() };
  if (greeted) assert.deepEqual(await f.step(), [noticeGreeting(true)]);
  return f;
}
const approval = (payout: string) => ({ subject: payout, params: { payout, units: '12500000', token: 'USDC', reasons: 'manual' } });

test('an alert goes to the owner with the cabinet text, once, also after a restart', async () => {
  const f = await fixture();
  assert.deepEqual(await f.step(), [], 'nothing to tell');
  f.raise('payout-approval', approval('11111111-2222-4333-8444-555555555555'));
  const [text] = await f.step();
  assert.match(text, /^Шлюз Royal, тестовая сеть\n\n🟡 Предупреждение\nСеть Base Sepolia: вывод \S+ на 12,50 USDC ждёт решения\.\n/);
  assert.match(text, /\n18\.12, 12:00 по Москве$/);
  assert.equal(text.split('\n').length, 6);
  assert.deepEqual(await f.step(), []);
  f.notices = f.open();
  assert.deepEqual(await f.step(NOTICE_REMIND_MS + HOUR), [], 'a new process and a new day do not send one event again');
  await f.close();
});

test('urgent alerts come first in one message, and steps closer than the pause send nothing', async () => {
  const f = await fixture();
  f.raise('payout-approval', approval('11111111-2222-4333-8444-555555555555'));
  f.advance(1000);
  f.raise('payout-key', { subject: '7', params: { nonce: '7' } });
  const messages = await f.step();
  assert.equal(messages.length, 1);
  assert.ok(messages[0].indexOf('🔴 Важно') < messages[0].indexOf('🟡 Предупреждение'));
  f.raise('payout-key', { subject: '8', params: { nonce: '8' } });
  assert.deepEqual(await f.step(NOTICE_STEP_MS - 1), []);
  assert.equal((await f.step(1)).length, 1);
  await f.close();
});

test('an event raised again is told again, but not more often than every ten minutes', async () => {
  const f = await fixture();
  const refused = { network: '', subject: 'turnkey:credentials', params: { kind: 'turnkey', cause: 'credentials', during: 'sign' } };
  f.raise('payout-signer', refused);
  assert.equal((await f.step()).length, 1);
  f.advance(MINUTE); f.raise('payout-signer', refused);
  assert.deepEqual(await f.step(), [], 'a minute later it waits');
  const [again] = await f.step(NOTICE_EVENT_GAP_MS);
  assert.match(again, /🔴 Важно, повторно\nTurnkey не узнал ключ/, 'the second refusal is not lost');
  assert.deepEqual(await f.step(NOTICE_REMIND_MS), [], 'an event has no daily reminder');
  await f.close();
});

test('a condition that lasts is told at its start and once a day, over midnight and restarts', async () => {
  const f = await fixture();
  const gas = { params: { needed: '2000000000000', balance: '0', symbol: 'ETH' } };
  f.raise('payout-gas-empty', gas, true);
  assert.equal((await f.step()).length, 1);
  const messages: string[] = [];
  for (let i = 0; i < 24 * 6 - 1; i++) {
    f.advance(10 * MINUTE - NOTICE_STEP_MS);
    f.raise('payout-gas-empty', gas, true);
    if (i % 20 === 0) f.notices = f.open();
    messages.push(...await f.step());
  }
  assert.deepEqual(messages, [], 'quiet for a day');
  f.advance(10 * MINUTE); f.raise('payout-gas-empty', gas, true);
  messages.push(...await f.step());
  assert.equal(messages.length, 1);
  assert.match(messages[0], /🔴 Важно, повторно\n/);
  f.advance(20 * HOUR); await f.step();
  assert.equal(f.sent.length, 3, 'it has ended: nothing more');
  await f.close();
});

test('a condition that ended and came back is told at once, one raised every hour is not taken for that', async () => {
  const f = await fixture();
  const gas = { params: { needed: '2000000000000', balance: '0', symbol: 'ETH' } }, factory = { subject: 'factory', params: { cause: 'factory' } };
  f.raise('payout-gas-empty', gas, true); f.raise('sweep-factory', factory);
  assert.equal((await f.step()).length, 1);
  for (let i = 0; i < 5; i++) { f.advance(HOUR); f.raise('sweep-factory', factory); assert.deepEqual(await f.step(), [], 'hour ' + i); }
  f.raise('payout-gas-empty', gas, true);
  const [text] = await f.step();
  assert.match(text, /не хватает ETH/);
  assert.doesNotMatch(text, /фабрик/);
  f.advance(NOTICE_QUIET_MS + MINUTE); f.raise('sweep-factory', factory);
  assert.match((await f.step())[0], /фабрик/);
  await f.close();
});

test('an urgent condition the owner put right is told again soon after it comes back, and stays one message while it lasts', async () => {
  const f = await fixture();
  const gas = { params: { needed: '2000000000000', balance: '0', symbol: 'ETH' } };
  /** The condition lasts for `ms`, raised every fifteen minutes, the longest pause between two alerts of it; the messages it sent. */
  const last = async (ms: number) => {
    const before = f.sent.length;
    for (let at = 0; at <= ms; at += 15 * MINUTE) { if (at) f.advance(15 * MINUTE - NOTICE_STEP_MS); f.raise('payout-gas-empty', gas, true); await f.step(); }
    return f.sent.length - before;
  };
  assert.equal(await last(HOUR), 1);
  // The payout key is topped up, and ninety minutes later it is empty again for ten hours.
  f.advance(90 * MINUTE);
  assert.equal(await last(10 * HOUR), 1);
  assert.match(f.sent.at(-1)!, /🔴 Важно, повторно\n.*не хватает ETH/);
  f.advance(NOTICE_QUIET_BY_CODE['payout-gas-empty']!);
  assert.equal(await last(0), 1, 'half an hour is enough');
  f.advance(20 * MINUTE);
  assert.equal(await last(0), 0, 'a shorter silence is the same condition');
  // It comes back while Telegram does not answer: the message waits and is not taken for one the owner has.
  f.advance(40 * MINUTE);
  f.faults.push(new TelegramFault('network'));
  assert.equal(await last(0), 0);
  assert.equal((await f.step(MINUTE)).length, 1);
  assert.deepEqual(await f.step(), []);
  await f.close();
  // No pause between two alerts of a condition that lasts may look like its end.
  const pauses: [ChainAlertCode, number][] = [['payout-gas-empty', 10 * MINUTE + PAYOUT_FUNDS_WAIT_MS], ['payout-tokens', 10 * MINUTE + PAYOUT_FUNDS_WAIT_MS],
    ['payout-safe', SAFE_RECHECK_MS], ['sanctions-stale', 10 * MINUTE], ['sweep-gas-empty', GAS_WAIT_MS]];
  assert.deepEqual(Object.keys(NOTICE_QUIET_BY_CODE).sort(), pauses.map(([code]) => code).sort());
  for (const [code, pause] of pauses) {
    assert.equal(CHAIN_ALERT_LEVEL[code], 'critical', code);
    assert.ok(NOTICE_QUIET_BY_CODE[code]! >= 2 * pause && NOTICE_QUIET_BY_CODE[code]! < NOTICE_QUIET_MS, code);
  }
});

test('a failing step is told only after three repeats, and the cabinet-only alerts never', async () => {
  const f = await fixture();
  for (let i = 1; i <= 3; i++) {
    f.advance(10 * MINUTE);
    f.raise('poll', { params: { detail: 'https://a.example/secret-key unreachable' } }, true);
    const messages = await f.step();
    assert.equal(messages.length, i === 3 ? 1 : 0, 'repeat ' + i);
    if (i === 3) { assert.match(messages[0], /раз за сутки: 3$/); assert.doesNotMatch(messages[0], /secret-key|a\.example/, 'provider errors stay in the cabinet'); }
  }
  for (const code of Object.entries(CHAIN_ALERT_TELEGRAM_AFTER).filter(([, n]) => n === 0).map(([c]) => c as ChainAlertCode)) f.raise(code, { subject: 'x' });
  assert.deepEqual(await f.step(), []);
  // Told once; later hiccups the same day count from there, and three of them after a silence are a new failure.
  for (let i = 1; i <= 3; i++) { f.advance(NOTICE_QUIET_MS); f.raise('poll', {}, true); assert.equal((await f.step()).length, i === 3 ? 1 : 0, 'hiccup ' + i); }
  for (const code of CHAIN_ALERT_EVENTS) assert.equal(CHAIN_ALERT_TELEGRAM_AFTER[code], undefined);
  for (const [code, after] of Object.entries(CHAIN_ALERT_TELEGRAM_AFTER)) {
    assert.equal(CHAIN_ALERT_LEVEL[code as ChainAlertCode], 'warning', code + ': an urgent alert is never held back');
    assert.ok(Number.isInteger(after) && after !== 1);
  }
  await f.close();
});

test('an outage of Telegram loses nothing: the wait grows, the report says why, and the alert arrives afterwards', async () => {
  const f = await fixture();
  const status = async () => (await f.notices.decorate(await f.store.status())).telegram!;
  const greeted = f.now;
  assert.deepEqual(await status(), { lastSentAt: greeted, waiting: 0, fault: null });
  f.raise('halt', { subject: '1', params: { seq: 1, kind: 'chain-id', reason: 'provider chain id mismatch' } });
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    f.faults.push(new TelegramFault(i ? 'timeout' : 'network'));
    const next = (await status()).fault?.retryAt ?? f.now + NOTICE_STEP_MS;
    if (i) { assert.deepEqual(await f.step(next - f.now - 1), [], 'not before its time'); assert.equal(f.faults.length, 1); f.advance(1); } else f.advance(NOTICE_STEP_MS);
    await f.step(0);
    assert.equal(f.faults.length, 0);
    waits.push((await status()).fault!.retryAt - f.now);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 15, 15].map(n => n * MINUTE));
  assert.equal(waits.at(-1), NOTICE_RETRY_MAX_MS);
  const failing = await status();
  assert.deepEqual([failing.lastSentAt, failing.waiting, failing.fault!.cause], [greeted, 1, 'timeout']);
  const report = { ...await f.store.status(), telegram: failing };
  assert.ok(chainAttention(report, f.now).some(i => i.text.includes('Telegram не доходят')));
  assert.ok(!chainAttention(report, failing.fault!.since + 14 * MINUTE).some(i => i.text.includes('Telegram')), 'a short outage is not under attention');
  assert.match(chainTelegramText(failing, String)!, /не доходят с \d+: Telegram не отвечает\. Ждут отправки: 1/);
  const [text] = await f.step(NOTICE_RETRY_MAX_MS);
  assert.match(text, /🔴 Важно\nСеть Base Sepolia остановлена\./);
  assert.deepEqual({ ...await status(), lastSentAt: 0 }, { lastSentAt: 0, waiting: 0, fault: null });
  assert.equal((await status()).lastSentAt, f.now);
  await f.close();
});

test('Telegram names the wait, and an unexpected error of the messenger is an outage, not a crash', async () => {
  const f = await fixture();
  f.raise('payout-approval', approval('11111111-2222-4333-8444-555555555555'));
  f.faults.push(new TelegramFault('busy', 42_000), new Error('odd'));
  assert.deepEqual(await f.step(), []);
  assert.deepEqual(await f.step(41_999), []);
  assert.equal(f.faults.length, 1);
  assert.deepEqual(await f.step(1), []);
  assert.equal(f.faults.length, 0);
  assert.equal((await f.step(2 * MINUTE)).length, 1);
  assert.ok(f.log.every(line => !line.includes('odd')), 'no text of an unknown error in the log');
  await f.close();
});

test('a message Telegram accepted is written down before anything else is sent', async () => {
  const f = await fixture();
  f.raise('payout-approval', approval('11111111-2222-4333-8444-555555555555'));
  // The table goes away while Telegram answers: the message is accepted and the write after it fails.
  const send = f.messenger.send;
  f.messenger.send = async text => { await send(text); await f.db.exec('ALTER TABLE chain_alert_messages RENAME TO moved'); };
  await assert.rejects(f.step(), /chain_alert_messages/);
  assert.equal(f.sent.length, 2);
  for (let i = 0; i < 3; i++) await assert.rejects(f.step(), /chain_alert_messages/);
  assert.equal(f.sent.length, 2, 'no repeat every fifteen seconds while the database refuses the row');
  await f.db.exec('ALTER TABLE moved RENAME TO chain_alert_messages');
  f.messenger.send = send;
  assert.deepEqual(await f.step(), []);
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_alert_messages').get())!.n), 2, 'the greeting and the alert');
  await f.close();
});

test('a flood of one kind takes one block and never hides another kind', async () => {
  const f = await fixture();
  for (let i = 0; i < 450; i++) {
    f.raise('payout-hit', { subject: 'hit-' + i, params: { payout: `${String(i).padStart(8, '0')}-2222-4333-8444-555555555555`, units: '10000000', token: 'USDC', check: 'sanctions' } });
    if (i % 150 === 149) await f.store.flush();
  }
  f.advance(1000);
  f.raise('payout-key', { subject: '7', params: { nonce: '7' } });
  const [text, ...more] = await f.step();
  assert.equal(more.length, 0);
  assert.ok(text.length <= TELEGRAM_TEXT_MAX);
  assert.match(text, /отправил транзакцию не через платёжный сервис/);
  assert.equal(text.split('в санкционном списке').length - 1, NOTICE_LISTED);
  assert.match(text, new RegExp(`И ещё таких же: ${450 - NOTICE_LISTED}, список в кабинете, вкладка «Шлюз»\\.\nПоследнее 18`));
  assert.deepEqual(await f.step(), [], 'those only counted are told too');
  await f.close();
});

test('kinds that do not fit into one message follow in the next one, and alerts past the horizon stay in the cabinet', async () => {
  const f = await fixture();
  f.raise('payout-approval', approval('ffffffff-2222-4333-8444-555555555555'));
  await f.store.flush();
  f.advance(NOTICE_HORIZON_MS + MINUTE);
  const codes = (Object.keys(CHAIN_ALERT_LEVEL) as ChainAlertCode[]).filter(c => CHAIN_ALERT_TELEGRAM_AFTER[c] === undefined && c !== 'payout-approval');
  for (const code of codes) f.raise(code, { subject: 'x' });
  const messages: string[] = [];
  for (let i = 0; i < 12; i++) messages.push(...await f.step());
  assert.ok(messages.length > 1 && messages.every(m => m.length <= TELEGRAM_TEXT_MAX));
  const told = messages.map(m => m.split(/🔴|🟡|🔵/).length - 1);
  assert.equal(told.reduce((a, b) => a + b), codes.length, 'each kind once, the old alert not at all');
  let left = codes.length;
  for (const [i, message] of messages.entries()) {
    left -= told[i];
    assert.equal(Number(/\n\nЕщё уведомлений: (\d+)\. Придут следующим сообщением\.$/.exec(message)?.[1] ?? 0), left);
  }
  await f.close();
});

test('the first message is a greeting: earlier alerts stay in the cabinet, and what happens before Telegram answers is not lost', async () => {
  const f = await fixture({}, false);
  f.raise('payout-key', { subject: '6', params: { nonce: '6' } });
  await f.store.flush();
  f.advance(MINUTE);
  f.notices = f.open();
  f.advance(MINUTE);
  f.raise('payout-key', { subject: '7', params: { nonce: '7' } });
  f.faults.push(new TelegramFault('blocked'));
  assert.deepEqual(await f.step(), []);
  const { telegram } = await f.notices.decorate(await f.store.status());
  assert.deepEqual([telegram!.lastSentAt, telegram!.fault!.cause], [null, 'blocked']);
  assert.match(chainTelegramText(telegram, String)!, /нажми «Запустить»\..*Сообщений в Telegram ещё не было/);
  assert.deepEqual(await f.step(MINUTE), [noticeGreeting(true)]);
  const [text] = await f.step();
  assert.match(text, /номер 7/);
  assert.doesNotMatch(text, /номер 6/);
  f.notices = f.open();
  assert.deepEqual(await f.step(), [], 'one greeting for good');
  assert.doesNotMatch(noticeGreeting(false), /тестовая/);
  await f.close();
});

test('a row without usable parameters or with odd characters still reaches the owner, shared advice is written once', () => {
  const row = (code: string, params: Record<string, string | number>): OwnerNotice => ({ again: false,
    row: { id: 1, day: '2026-12-18', network: 'base', key: code, code: code as ChainAlertCode, params, firstAt: 0, lastAt: 0, repeats: 1 } });
  const names = new Map([['base', 'Base']]), text = (...notices: OwnerNotice[]) => noticeMessage(notices, names, false).text;
  assert.match(text(row('payout-approval', { units: 'odd' }), row('newer-code', {})),
    /^Шлюз Royal\n\n🟡 Предупреждение\nСобытие шлюза payout-approval\.\n[^]*Сеть Base: событие шлюза\./);
  assert.match(text(row('resume', { reason: 'x'.repeat(1300) })), /x…\n/);
  const odd = text(row('resume', { reason: 'a\ud800b' }));
  assert.match(odd, /a\ufffdb/);
  assert.doesNotMatch(odd, /\p{Cs}/u);
  const tokens = (payout: string) => row('payout-tokens', { payout, token: 'USDC', needed: '1', balance: '0' }), shared = text(tokens('1'.repeat(8)), tokens('2'.repeat(8)));
  const advice = text(tokens('1'.repeat(8))).split('\n')[4];
  assert.equal(shared.split(advice).length - 1, 1);
  assert.match(shared, /11111111[^]*22222222/);
});

test('the messenger asks sendMessage only, with plain text, and reads every refusal as a fixed code without the token', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  let reply: () => Response | Promise<Response> = () => Response.json({ ok: true, result: {} });
  const messenger = new TelegramMessenger(TOKEN, CHAT, (async (url: string, init: RequestInit) => { calls.push({ url, init }); return reply(); }) as typeof fetch, 200);
  await messenger.send('Проверка <b>');
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { chat_id: CHAT, text: 'Проверка <b>', link_preview_options: { is_disabled: true } });
  assert.equal(calls[0].init.redirect, 'error');
  const error = (status: number, description: string, more = {}) => () => Response.json({ ok: false, error_code: status, description, ...more }, { status });
  const cases: [() => Response | Promise<Response>, string, number?][] = [
    [error(401, 'Unauthorized'), 'token'], [error(404, 'Not Found'), 'token'], [error(403, 'Forbidden: bot was blocked by the user'), 'blocked'],
    [error(400, 'Bad Request: chat not found'), 'chat'], [error(400, 'Bad Request: message text is empty'), 'request'], [error(502, 'Bad Gateway'), 'server'],
    [() => new Response('<html>', { status: 503 }), 'server'], [error(429, 'Too Many Requests', { parameters: { retry_after: 7 } }), 'busy', 7000],
    [error(429, 'Too Many Requests', { parameters: { retry_after: 1e9 } }), 'busy', HOUR], [error(429, 'Too Many Requests'), 'busy'],
    [() => new Response('<html>portal</html>'), 'network'], [() => new Response('<html>portal</html>', { status: 403 }), 'network'], [() => Response.json([]), 'network'],
    [() => new Response('x'.repeat(70_000)), 'network'],
    [() => { throw new TypeError('Failed to parse URL from https://api.telegram.org/bot' + TOKEN); }, 'network'],
  ];
  for (const [answer, fault, wait] of cases) {
    reply = answer;
    await assert.rejects(messenger.send('x'), (e: unknown) => {
      assert.ok(e instanceof TelegramFault);
      assert.deepEqual([e.fault, e.retryAfterMs], [fault, wait]);
      assert.ok(!inspect(e, { depth: 9 }).includes(TOKEN), 'the token is in the request address and must not leave with an error');
      return true;
    });
  }
  const silent = new TelegramMessenger(TOKEN, CHAT, ((_: string, init: RequestInit) => new Promise((_, reject) =>
    init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as typeof fetch, 30);
  await assert.rejects(silent.send('x'), (e: unknown) => e instanceof TelegramFault && e.fault === 'timeout');
  const stop = new AbortController(), pending = assert.rejects(silent.send('x', stop.signal), TelegramFault);
  stop.abort(); await pending;
  assert.ok(!inspect(messenger, { depth: 9, showHidden: true }).includes(TOKEN) && !JSON.stringify({ messenger }).includes(TOKEN));
});

test('the token comes from a closed file, the chat from the settings, and both are given together', async () => {
  assert.equal(loadTelegramToken(tokenFile()), TOKEN);
  for (const [path, text] of [[tokenFile(TOKEN, 0o644), 'CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE must be readable by the service only'],
    [join(directory, 'none'), 'CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE not found'], [tokenFile('nonsense'), 'Invalid CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE'],
    [tokenFile(TOKEN + '/../x'), 'Invalid CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE'], [directory, 'CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE is not a regular file']]) {
    assert.throws(() => loadTelegramToken(path), (e: unknown) => (e as Error).message === text && !inspect(e).includes(directory));
  }
  assert.deepEqual(telegramSettings({ chatId: CHAT }), { chatId: CHAT });
  for (const bad of [null, {}, { chatId: 555000111 }, { chatId: '-100123456' }, { chatId: '@royal' }, { chatId: CHAT, token: 'x' }, [CHAT], { chatId: '' }]) {
    assert.throws(() => telegramSettings(bad), /^Error: Invalid telegram settings/);
  }
  const f = await fixture(), { db } = f;
  const make = (config: Partial<ChainGatewayConfig>, env: NodeJS.ProcessEnv) =>
    createOwnerNotices({ config: { ...f.store.config, ...config }, ready: f.store.ready, flush: async () => {} } as unknown as ChainDepositStore, db, env);
  const telegram = { chatId: CHAT }, file = tokenFile();
  assert.ok(make({ telegram }, { CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE: file }) instanceof OwnerNotices);
  assert.equal(make({}, {}), undefined);
  assert.equal(make({ enabled: false, telegram }, {}), undefined, 'a gateway switched off needs no token');
  assert.throws(() => make({ telegram }, {}), /CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE is required/);
  assert.throws(() => make({}, { CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE: file }), /needs the telegram settings/);
  assert.throws(() => make({ telegram }, { CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE: file, CHAIN_GATEWAY_TELEGRAM_TOKEN: TOKEN }),
    (e: unknown) => (e as Error).message === 'Use CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE');
  assert.equal((await f.store.status()).telegram, null, 'the report says it is not set up');
  assert.match(chainTelegramText(null, String)!, /не настроены/);
  assert.equal(chainTelegramText(undefined, String), null);
  await f.close();
});

test('the worker runs the notices beside everything else: a silent Telegram holds up nothing and a stop ends its request', async () => {
  const events: string[] = [];
  let release = () => {};
  const notices = { step: () => { events.push('notice'); return new Promise<void>(resolve => { release = resolve; }); }, stop: () => { events.push('stop'); release(); } };
  const stop = startChainGatewayWorker({ config: { enabled: true } as ChainGatewayConfig, scan: async () => { events.push('scan'); }, checkStep: async () => {},
    flush: async () => {} }, 5, 1000, undefined, undefined, notices);
  while (events.filter(e => e === 'scan').length < 3) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(events.filter(e => e === 'notice').length, 1);
  await stop();
  assert.ok(events.includes('stop'));
  const f = await fixture();
  f.raise('payout-approval', approval('11111111-2222-4333-8444-555555555555'));
  let aborted = false;
  f.messenger.send = async (_text: string, signal?: AbortSignal) => { f.notices.stop(); aborted = signal!.aborted; throw new TelegramFault('network'); };
  assert.deepEqual(await f.step(), []);
  assert.deepEqual([aborted, f.log.length], [true, 0], 'a stopped request is not an outage');
  assert.deepEqual(await f.step(HOUR), []);
  await f.close();
});

test('migration v14 applies on a database of the previous release, keeps its alerts and applies once', async () => {
  const f = await fixture({}, false);
  f.raise('payout-key', { subject: '7', params: { nonce: '7' } });
  await f.store.flush();
  await f.db.exec(`DROP TABLE chain_alert_messages; DELETE FROM _royal_migrations WHERE id='chain-gateway-alert-messages-v14'`);
  for (let i = 0; i < 2; i++) {
    const wallet = (f.store as any).wallet as CryptoStore;
    await new ChainDepositStore(wallet, f.store.config, () => { throw new Error('no provider here'); }, () => f.now, () => {}).ready;
  }
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM _royal_migrations WHERE id='chain-gateway-alert-messages-v14'").get())!.n), 1);
  assert.equal((await f.store.status()).alerts.length, 1);
  assert.equal((await f.step()).length, 1);
  await f.close();
});
