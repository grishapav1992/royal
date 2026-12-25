import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as admin from '../../src/shared/chainGatewayAdmin';
import { CHAIN_LIMIT_UNREAD, chainLimitFault } from '../../src/shared/chainLimits';
import { CHAIN_CASINO_NOTE_TEXT } from '../../src/shared/chainCasino';
import { chainAddress, chainAddressFault, inNetworkWords, TRON_WORDS, tronTransactionLink } from '../../src/shared/chainTron';
import { isTronId, priceText, withShownAddresses } from '../../server/chain-gateway/family';
import { SUN, tronAddress } from '../../server/chain-gateway/tron';

// Every text of the cabinet about a network, said about TRON: nothing there is a Safe, a module or gas, and no price is raised.

/** Words that name what TRON does not have, the button of the cabinet that looks for a signature on the site of Safe among them. */
const FOREIGN = /Safe|Проверь подпись|«Проверить подпись|0x[0-9a-f]{64}|модул|gwei|(?<![а-яё])газ(?:а|у|ом|е)?(?![а-яё])|maxFeeGwei|enableModule|payout\.(?:safe|treasury)|sweep\.treasury|пуст[а-яё]+ транзакц|цен[а-яё]+ повыша|повыша[а-яё]+ цен/i;
const money = (units: string) => units, date = () => '25.12';

/** Every value the texts compare a cause, a state or a kind with, read from the source, so a new one is read here too. */
const source = readFileSync(new URL('../../src/shared/chainGatewayAdmin.ts', import.meta.url), 'utf8');
const VALUES = [...new Set([...source.matchAll(/(?:=== |^ {2})'?([a-z][a-z0-9-]*)'?(?=[:' ?)])/gm)].map(found => found[1])), 'none'];

function alertTexts(network: string): string[] {
  const said = new Set<string>();
  for (const code of Object.keys(admin.CHAIN_ALERT_LEVEL) as admin.ChainAlertCode[]) for (const cause of VALUES) for (const kind of ['turnkey', 'server']) {
    for (const extra of [{}, { delegate: '0x1' }, { scope: 'casino' }, { tx: '0x' + 'ab'.repeat(32) }]) {
      const params = { cause, kind, state: cause, cap: '210', needed: '1', balance: '1', low: '1', symbol: 'TRX', module: 'T1', nonce: '7', payout: '7d1f2a40-5b6c-4d7e-8f90-a1b2c3d4e5f6',
        units: '1000000', token: 'USDT', native: 'TRX', limit: '5', gas: '9', ...extra };
      const { title, advice } = admin.chainAlertText({ id: 1, day: '2026-12-25', network, key: code, code, params, firstAt: 1, lastAt: 1, repeats: 1 }, 'TRON', money);
      said.add(title); said.add(advice);
    }
  }
  return [...said];
}
/** The entry under attention on a network where the payout key could not pause the casino wallet, or the check of it failed or keeps waiting. */
function attention(network: string): string[] {
  const now = Date.UTC(2026, 11, 25), old = now - 24 * 3600_000;
  const payouts = [{ stop: { seq: 1, reason: 'x', at: old, pause: { state: 'failed', cause: 'signer', txHash: null, nonce: 7, at: old } } }, { stop: null, wait: { reason: 'safe', since: old } },
    ...Object.keys(admin.CHAIN_PAYOUT_SAFE_TEXT).map(cause => ({ stop: null, block: 'safe', blockDetail: cause }))]
    .map(state => ({ id: network, name: 'TRON', enabled: true, signer: 'server', wait: null, block: null, blockDetail: null, balances: { gasWei: null, lowGasWei: null },
      queue: { approval: 0, inflight: null }, ...state }));
  return admin.chainAttention({ networks: [], alerts: [], payouts: { networks: payouts, sanctions: { error: null, lists: [] } } } as unknown as admin.ChainGatewayStatus, now).map(item => item.text);
}
const LIMITS = { minimum: '1', maximum: '2', playerDay: '3', casinoDay: '4', reserve: '5', withdrawals: 1, singleBps: 1, playerBps: 1, casinoBps: 1 };
/** «Лимиты»: the refusals of a new number, and what the page says about the limits the casino wallet itself keeps. */
function limitTexts(): string[] {
  const bound = { units: '2000000', reason: 'safe' as const }, limit = { units: '2000000', lowest: bound, highest: bound };
  return [chainLimitFault(limit, 1n, money)!, chainLimitFault(limit, 3_000_000n, money)!, CHAIN_LIMIT_UNREAD, 'Лимит Safe ещё не прочитан', 'Safe пропускает до 5', 'В Safe 5, в настройках 6',
    'TRON: подпиши новый лимит в Safe с телефона, он включится через 1 день.'];
}
function cardTexts(): string[] {
  const safe = (paused: boolean) => ({ safe: 'T1', module: 'T1', sender: 'T2', token: 'USDT', check: { status: 'ok', cause: null, at: 1 },
    view: { payer: 'T3', paused, at: 1, limits: LIMITS, left: { casinoLeft: '1', casinoDay: '1', surplus: '1', maximum: '1' } } }) as unknown as admin.ChainPayoutSafeStatus;
  return [...Object.values(admin.CHAIN_SWEEP_WAIT_TEXT), ...Object.values(admin.CHAIN_PAYOUT_WAIT_TEXT), ...Object.values(admin.CHAIN_PAYOUT_BLOCK_TEXT),
    ...Object.values(admin.CHAIN_PAYOUT_SAFE_TEXT).flatMap(text => [text.title, text.fix]), ...Object.values(admin.CHAIN_HALT_TEXT).flatMap(text => [text.title, text.advice]),
    ...[true, false].flatMap(paused => admin.chainSafeLines(safe(paused), money, date).map(line => `${line.title}: ${line.value}`)), ...Object.values(CHAIN_CASINO_NOTE_TEXT),
    ...['signing', 'sent', 'paused', 'failed', 'late'].flatMap(state => ['server', 'turnkey'].map(signer => admin.chainPayoutStopText({ pause: { state, cause: 'signer' } } as never, signer as never))),
    'Кошелёк казино отправит себе пустую транзакцию с номером зависшего вывода. Деньги вернутся игроку, когда она станет окончательной.',
    'Отмена отправит пустую транзакцию с тем же номером. Деньги вернутся игроку, когда она станет окончательной.', ...limitTexts(),
    'когда пустая транзакция кошелька казино станет окончательной', 'Нужен газ', 'Ждёт цены газа', 'Ждёт проверки Safe'];
}

test('no text about TRON names a Safe, a module, gas or a price that is raised', () => {
  const texts = [...alertTexts('tron'), ...attention('tron'), ...cardTexts().map(text => inNetworkWords('tron', text))];
  assert.ok(texts.length > 300, String(texts.length));
  assert.deepEqual(texts.filter(text => FOREIGN.test(text)), []);
  assert.ok(texts.some(text => text.includes('210 sun')) && texts.some(text => text.includes('maxEnergySun')));
});

test('the texts of the other networks stay as they were', () => {
  const texts = alertTexts('base');
  assert.ok(texts.some(text => text.includes('Safe')) && texts.some(text => /210 gwei/i.test(text)));
  for (const text of cardTexts()) assert.equal(inNetworkWords('base', text), text);
});

test('every replacement still finds its text: a reworded sentence of the cabinet must not fall back to the words of a Safe', () => {
  const said = [...alertTexts('base'), ...attention('base'), ...cardTexts()].join('\n');
  const missing = TRON_WORDS.flatMap(([from]) => typeof from === 'string' && !said.includes(from) ? [from] : []);
  assert.deepEqual(missing, []);
});

test('addresses: each family has its own form, and the report writes those of TRON as T...', () => {
  const evm = '0x' + 'ab'.repeat(20), tron = tronAddress(evm);
  assert.ok(chainAddress(evm) && chainAddress(tron) && !chainAddress('T' + '0'.repeat(33)) && !chainAddress(evm + '0'));
  assert.equal(chainAddressFault('tron', tron), ''); assert.equal(chainAddressFault('base', evm), '');
  assert.match(chainAddressFault('tron', evm), /начинается с T/); assert.match(chainAddressFault('base', tron), /начинаться с 0x/);
  const hash = '0x' + 'cd'.repeat(32);
  const report = { networks: [{ id: 'tron', sweep: { payer: evm } }, { id: 'base', sweep: { payer: evm } }], alerts: [{ id: 1, network: 'tron', params: { address: evm, deposit: hash } }],
    sweeps: [{ network: 'base', address: evm }], none: null, count: 3 };
  assert.deepEqual(withShownAddresses(report), { networks: [{ id: 'tron', sweep: { payer: tron } }, { id: 'base', sweep: { payer: evm } }],
    alerts: [{ id: 1, network: 'tron', params: { address: tron, deposit: hash } }], sweeps: [{ network: 'base', address: evm }], none: null, count: 3 });
});

test('prices are in sun on TRON and in gwei elsewhere; links lead to the explorer of the network', () => {
  assert.equal(priceText({ chainId: 728126428 }, 210n * SUN), '210');
  assert.equal(priceText({ chainId: 8453 }, 1_500_000_000n), '1.5');
  assert.equal(tronTransactionLink('tron', '0x' + 'ab'.repeat(32)), 'https://tronscan.org/#/transaction/' + 'ab'.repeat(32));
  assert.equal(tronTransactionLink('base', '0x1'), null);
  assert.ok(isTronId('tron') && isTronId('tron-nile') && !isTronId('base'));
});
