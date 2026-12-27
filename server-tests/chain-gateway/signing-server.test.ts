import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { createServer as createSocketServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { RLP } from '@ethereumjs/rlp';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { checksumAddress } from '../../server/chain-gateway/address';
import { chainGatewayConfig, signingServerSettings } from '../../server/chain-gateway/config';
import { MODULE_SELECTORS, SAFE_PAUSE_CALL, SAFE_PAUSE_GAS, SAFE_PROBE_CALL, safePayCall, safePayDeadline, safePayExpiry } from '../../server/chain-gateway/safe';
import { createTreasurySigner, randomGasKey, SignerFault, SignerUnavailable, treasuryKeyFileAddress, type GasSigner } from '../../server/chain-gateway/signer';
import { createSigningServerSigner, loadSigningServerSigner } from '../../server/chain-gateway/signing-server';
import { CANCEL_GAS, payoutGasCap, signedRaw, signingDigest, unsignedTransaction, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { serviceSignature } from '../../server/payments/protocol';
import { createSigningApp, type SigningApp } from '../../server/payout-signer/app';
import { createKeyFile } from '../../server/payout-signer/key-file';
import { DAILY_PAUSES, ledgerFile, SigningLedger, type LedgerStore } from '../../server/payout-signer/ledger';
import { readUnsigned, signingNetworks, signingShape } from '../../server/payout-signer/policy';
import { CLOCK_STATUS, DAILY_STATUS, IDENTITY_PATH, loadSigningSecret, MAX_SIGNER_BODY, SIGNATURE_HEADER, SIGN_PATH, TIMESTAMP_HEADER } from '../../server/payout-signer/wire';

// The own signing server: what it signs and refuses, the HTTP service, the payment service's client against the real one, and the process
// itself with its key files. Keys are made here and live in temporary directories; nothing leaves the machine.

const NOW = Date.UTC(2026, 11, 18, 12), GWEI = 10n ** 9n;
const PAYOUT_GAS_CAP = payoutGasCap({ id: 'base-sepolia' });
const MODULE = '0x' + 'd'.repeat(40), OTHER_MODULE = '0x' + 'e'.repeat(40), STRANGER = '0x' + '9'.repeat(40), RECIPIENT = '0x' + '4'.repeat(40);
const KEY = randomGasKey(), ADDRESS = addressOf(KEY), SECRET = randomBytes(32).toString('hex');
const NETWORKS = signingNetworks({ networks: [{ chainId: 84532, modules: [MODULE], maxFeeGwei: '1', dailyFees: '0.01', dailyTransactions: 50 },
  { chainId: 421614, modules: [MODULE, OTHER_MODULE], maxFeeGwei: '0.5', dailyFees: '0.01', dailyTransactions: 50 }] });
const PAYOUT = randomUUID(), PLAYER = randomUUID();
const payCall = (deadline = safePayDeadline(NOW), amount = 10_000_000n, recipient = RECIPIENT) => safePayCall(PAYOUT, PLAYER, recipient, amount, deadline);
const pay = (change: Partial<SweepTxFields> = {}): SweepTxFields => ({ type: 2, chainId: 84532n, nonce: 4n, tip: GWEI / 1000n, maxFee: GWEI / 10n, gasLimit: 250_000n,
  to: MODULE, data: payCall(), ...change });
const unsignedHex = (fields: SweepTxFields) => '0x' + Buffer.from(unsignedTransaction(fields)).toString('hex');
const shape = (change: Partial<SweepTxFields> = {}, now = NOW) => signingShape(NETWORKS, ADDRESS, pay(change), now);

function addressOf(key: Uint8Array) {
  const directory = mkdtempSync(join(tmpdir(), 'royal-signer-address-')), path = join(directory, 'key');
  try {
    writeFileSync(path, Buffer.from(key).toString('hex') + '\n', { mode: 0o400 });
    return treasuryKeyFileAddress(path);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
const syncSigner = (key = KEY, address = ADDRESS): GasSigner => {
  const copy = Uint8Array.from(key);
  return { address, sign(digest) {
    const bytes = secp256k1.sign(digest, copy, { prehash: false, format: 'recovered' }), s = secp256k1.Signature.fromBytes(bytes, 'recovered');
    return { yParity: s.recovery as 0 | 1, r: s.r, s: s.s };
  } };
};
function directory(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'royal-payout-signer-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
async function listen(t: TestContext, server: Server) {
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}
/** A ledger kept in memory: `text` is what its file would hold, `full` a disk that takes nothing. */
function memory(text: string | null = null): LedgerStore & { text: string | null; full: boolean; writes: number } {
  const store = { text, full: false, writes: 0, read: () => store.text, write(next: string) { if (store.full) throw new Error('disk'); store.text = next; store.writes++; } };
  return store;
}
async function app(t: TestContext, change: Partial<SigningApp> = {}) {
  const lines: string[] = [], clock = { now: NOW };
  const server = createSigningApp({ networks: NETWORKS, signer: syncSigner(), secret: SECRET, ledger: new SigningLedger(ADDRESS, memory()), now: () => clock.now, log: line => lines.push(line), ...change });
  const url = await listen(t, server);
  /** A request as the payment service sends it; every part can be changed. */
  const post = async (path: string, body: string, o: { secret?: string; at?: number; signedPath?: string; signedBody?: string; purpose?: 'sign' | 'request'; headers?: Record<string, string> } = {}) => {
    const at = String(o.at ?? clock.now);
    const response = await fetch(url + path, { method: 'POST', body, headers: o.headers ?? { 'Content-Type': 'application/json', [TIMESTAMP_HEADER]: at,
      [SIGNATURE_HEADER]: serviceSignature(o.secret ?? SECRET, o.purpose ?? 'sign', at, 'POST', o.signedPath ?? path, o.signedBody ?? body) } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { url, lines, clock, post, sign: (fields: SweepTxFields) => post(SIGN_PATH, JSON.stringify({ unsigned: unsignedHex(fields) })) };
}
const client = (url: string, o: Parameters<typeof createSigningServerSigner>[2] = {}, address = ADDRESS, secret = SECRET) =>
  createSigningServerSigner(secret, { url, address }, { now: () => NOW, ...o });
const refused = (refusal: string) => (error: unknown) => error instanceof SignerFault && error.refusal === refusal && error.message === 'Signing server refused: ' + refusal;
const out = (outage: string) => (error: unknown) => error instanceof SignerUnavailable && error.outage === outage;

// ---------------------------------------------------------------- the policy

test('the signing settings: exactly the production networks of the cashier and test chains with their modules and price ceiling, everything else refused', () => {
  assert.deepEqual([...NETWORKS.values()], [{ chainId: 84532, modules: [MODULE], maxFeeWei: GWEI, dailyFeeWei: 10n ** 16n, dailyTransactions: 50 },
    { chainId: 421614, modules: [MODULE, OTHER_MODULE], maxFeeWei: GWEI / 2n, dailyFeeWei: 10n ** 16n, dailyTransactions: 50 }]);
  const network = { chainId: 84532, modules: [checksumAddress(MODULE)], maxFeeGwei: '1.5', dailyFees: '0.00045', dailyTransactions: 1 };
  assert.deepEqual([...signingNetworks({ networks: [network] }).values()], [{ chainId: 84532, modules: [MODULE], maxFeeWei: 1_500_000_000n, dailyFeeWei: PAYOUT_GAS_CAP * 1_500_000_000n, dailyTransactions: 1 }]);
  assert.deepEqual([...signingNetworks({ networks: [{ ...network, chainId: 8453 }] }).keys()], [8453], 'Base, where players are paid from the Safe');
  for (const bad of [null, [], {}, { networks: [] }, { networks: {} }, { networks: [network], extra: 1 }, { networks: [null] }, { networks: [{ ...network, name: 'x' }] },
    { networks: [{ chainId: 84532, modules: [MODULE] }] }, { networks: [network, network] }, { networks: [{ ...network, chainId: '84532' }] },
    // No other production chain is approved for payouts.
    { networks: [{ ...network, chainId: 100 }] }, { networks: [{ ...network, chainId: 59144 }] }, { networks: [{ ...network, chainId: 84531 }] },
    { networks: [{ ...network, modules: [] }] }, { networks: [{ ...network, modules: MODULE }] }, { networks: [{ ...network, modules: ['0x' + '0'.repeat(40)] }] },
    { networks: [{ ...network, modules: [MODULE, MODULE] }] }, { networks: [{ ...network, modules: ['0x12'] }] }, { networks: [{ ...network, modules: [5] }] },
    { networks: [{ ...network, modules: ['0xDDdddddddddddddddddddddddddddddddddddddd'] }] },
    { networks: [{ ...network, maxFeeGwei: 1 }] }, { networks: [{ ...network, maxFeeGwei: '0' }] }, { networks: [{ ...network, maxFeeGwei: '-1' }] }, { networks: [{ ...network, maxFeeGwei: '1e3' }] }, { networks: [{ ...network, maxFeeGwei: '1.0000000001' }] },
    // The allowance of a day is written out, and one payout at the highest price fits in it.
    { networks: [{ chainId: 84532, modules: [MODULE], maxFeeGwei: '1' }] }, { networks: [{ ...network, dailyFees: undefined }] }, { networks: [{ ...network, dailyFees: 1 }] }, { networks: [{ ...network, dailyFees: '0' }] },
    { networks: [{ ...network, dailyFees: '0.000449999999999999' }] }, { networks: [{ ...network, dailyFees: '0.0000000000000000001' }] }, { networks: [{ ...network, dailyFees: '-1' }] },
    { networks: [{ ...network, dailyTransactions: 0 }] }, { networks: [{ ...network, dailyTransactions: 10_001 }] }, { networks: [{ ...network, dailyTransactions: 1.5 }] }, { networks: [{ ...network, dailyTransactions: '5' }] }]) {
    assert.throws(() => signingNetworks(bad), /^Error: (Invalid signing|Duplicate signing network)/, JSON.stringify(bad));
  }
});

test('the example of the deployment: its settings are accepted, its server has no way out, no capability and one place to write, the ledger', () => {
  const folder = join(process.cwd(), 'deployment/payout-signer');
  assert.equal(signingNetworks(JSON.parse(readFileSync(join(folder, 'settings.example.json'), 'utf8'))).get(84532)?.maxFeeWei, GWEI);
  const compose = readFileSync(join(folder, 'compose.yaml'), 'utf8'), service = compose.slice(compose.indexOf('  payout-signer:'), compose.indexOf('  caddy:'));
  for (const line of ['command: [node, dist-server/payout-signer.js]', 'networks: [signer]', 'read_only: true', 'cap_drop: [ALL]', '"no-new-privileges:true"', ':/signer:ro', 'PAYOUT_SIGNER_LEDGER_FILE: /ledger/ledger.json', '"/opt/royal-payout-signer-ledger:/ledger"']) assert.ok(service.includes(line), line);
  assert.match(compose, /\n  signer:\n    internal: true\n/);
  assert.ok(!/ports:/.test(service) && !/PAYOUT_SIGNER_(KEY|SECRET):/.test(compose));
});

test('an unsigned transaction is read only from the exact bytes the gateway writes', () => {
  for (const fields of [pay(), pay({ nonce: 0n }), pay({ data: SAFE_PAUSE_CALL, gasLimit: SAFE_PAUSE_GAS }), pay({ to: ADDRESS, data: '0x', gasLimit: CANCEL_GAS }), pay({ data: SAFE_PROBE_CALL })]) {
    assert.deepEqual(readUnsigned(unsignedHex(fields)), fields);
  }
  // An independent library writes what the gateway never does.
  const n = (value: bigint) => value ? Uint8Array.from(Buffer.from(value.toString(16).padStart(value.toString(16).length + value.toString(16).length % 2, '0'), 'hex')) : new Uint8Array();
  const bytes = (text: string) => Uint8Array.from(Buffer.from(text.slice(2), 'hex'));
  const f = pay(), items = [n(f.chainId), n(f.nonce), n(f.tip), n(f.maxFee), n(f.gasLimit), bytes(f.to), new Uint8Array(), bytes(f.data), [] as Uint8Array[]];
  const raw = (list: unknown[], type = '0x02') => type + Buffer.from(RLP.encode(list as never)).toString('hex');
  const good = raw(items);
  assert.equal(good, unsignedHex(f));
  const change = (index: number, value: unknown) => { const next: unknown[] = [...items]; next[index] = value; return raw(next); };
  for (const [name, bad] of Object.entries({
    value: change(6, n(1n)), 'access list': change(8, [[bytes(MODULE), []]]), 'access list as bytes': change(8, new Uint8Array()), creation: change(5, new Uint8Array()), 'short recipient': change(5, bytes('0x1234')),
    'leading zero': change(1, Uint8Array.of(0, 4)), 'zero byte': change(1, Uint8Array.of(0)), 'too long integer': change(1, new Uint8Array(33).fill(1)), 'nested item': change(7, [bytes(f.data)]),
    'one item less': raw(items.slice(0, 8)), 'signed transaction': signedRaw(f, syncSigner().sign(signingDigest(f))), 'other type': raw(items, '0x01'), legacy: '0x' + good.slice(4),
    'bytes after': good + '00', cut: good.slice(0, -2), 'upper case': '0x02' + good.slice(4).toUpperCase(), 'no prefix': good.slice(2), empty: '0x02', 'not a list': '0x0280',
  })) assert.equal(readUnsigned(bad), null, name);
  for (const bad of [null, undefined, 5, {}, [good], '']) assert.equal(readUnsigned(bad), null);
});

test('the policy signs the module calls of the gateway and a cancel to itself, nothing else', () => {
  assert.deepEqual(shape(), { shape: 'pay' });
  assert.deepEqual(shape({ data: SAFE_PAUSE_CALL, gasLimit: SAFE_PAUSE_GAS }), { shape: 'pause' });
  assert.deepEqual(shape({ to: ADDRESS, data: '0x', gasLimit: CANCEL_GAS }), { shape: 'cancel' });
  assert.deepEqual(shape({ data: SAFE_PROBE_CALL, gasLimit: PAYOUT_GAS_CAP }), { shape: 'probe' });
  // The chain, then the price, then who is called and what.
  assert.deepEqual(shape({ chainId: 8453n }), { refusal: 'chain' });
  assert.deepEqual(shape({ chainId: 2n ** 60n + 84532n }), { refusal: 'chain' });
  assert.deepEqual(shape({ maxFee: GWEI, tip: GWEI }), { shape: 'pay' });
  assert.deepEqual(shape({ maxFee: GWEI + 1n }), { refusal: 'price' });
  assert.deepEqual(shape({ maxFee: 1n, tip: 2n }), { refusal: 'price' });
  assert.deepEqual(shape({ chainId: 421614n, maxFee: GWEI / 2n + 1n }), { refusal: 'price' }, 'the ceiling is its own on every chain');
  for (const to of [STRANGER, RECIPIENT, OTHER_MODULE]) assert.deepEqual(shape({ to }), { refusal: 'recipient' }, to);
  assert.deepEqual(shape({ chainId: 421614n, to: OTHER_MODULE }), { shape: 'pay' }, 'a module counts only on its own chain');
  assert.deepEqual(shape({ to: ADDRESS, data: payCall() }), { refusal: 'call' });
  assert.deepEqual(shape({ to: STRANGER, data: '0x', gasLimit: 21_000n }), { refusal: 'recipient' }, 'no coin and no call to a stranger');
  for (const data of ['0x', SAFE_PAUSE_CALL + '00', SAFE_PAUSE_CALL.slice(0, 8), '0x' + 'a9059cbb' + '0'.repeat(128), payCall() + '00', payCall().slice(0, -2), MODULE_SELECTORS.pay,
    ...Object.entries(MODULE_SELECTORS).filter(([name]) => name !== 'pay' && name !== 'pause').map(([, selector]) => selector + payCall().slice(10))]) {
    assert.deepEqual(shape({ data }), { refusal: 'call' }, data.slice(0, 20));
  }
  // Gas: the caps of the gateway itself.
  assert.deepEqual(shape({ gasLimit: PAYOUT_GAS_CAP }), { shape: 'pay' });
  assert.deepEqual(shape({ gasLimit: PAYOUT_GAS_CAP + 1n }), { refusal: 'gas' });
  const arbitrum = payoutGasCap({ id: 'arbitrum-sepolia' });
  assert.ok(arbitrum > PAYOUT_GAS_CAP);
  assert.deepEqual(shape({ chainId: 421614n, gasLimit: arbitrum }), { shape: 'pay' });
  assert.deepEqual(shape({ chainId: 421614n, gasLimit: arbitrum + 1n }), { refusal: 'gas' });
  assert.deepEqual(shape({ data: SAFE_PAUSE_CALL, gasLimit: SAFE_PAUSE_GAS + 1n }), { refusal: 'gas' });
  // What the pause took on Ethereum Sepolia on 27.12.2026, a third above it: the emergency brake must not run out of gas there.
  assert.ok(130_835n * 13n / 10n < SAFE_PAUSE_GAS);
  assert.deepEqual(shape({ to: ADDRESS, data: '0x', gasLimit: CANCEL_GAS + 1n }), { refusal: 'gas' });
  // Arbitrum counts the L1 data cost in the gas of the cancel and of the pause too.
  for (const [name, call] of Object.entries({ cancel: { to: ADDRESS, data: '0x' }, pause: { data: SAFE_PAUSE_CALL } })) {
    assert.deepEqual(shape({ chainId: 421614n, ...call, gasLimit: arbitrum }), { shape: name });
    assert.deepEqual(shape({ chainId: 421614n, ...call, gasLimit: arbitrum + 1n }), { refusal: 'gas' });
  }
  // The deadline: at most the gateway's own window and ten minutes of clock difference ahead; a past one does no harm.
  const at = BigInt(NOW / 1000);
  assert.deepEqual(shape({ data: payCall(at + 86_400n + 600n) }), { shape: 'pay' });
  assert.deepEqual(shape({ data: payCall(at + 86_400n + 601n) }), { refusal: 'deadline' });
  assert.deepEqual(shape({ data: payCall(at - 1n) }), { shape: 'pay' });
  // Arguments: no empty word, nothing in the bytes above an address, an amount or a time.
  const words = payCall().slice(10).match(/.{64}/g)!, call = (index: number, word: string) => MODULE_SELECTORS.pay + words.map((w, i) => i === index ? word : w).join('');
  assert.equal(call(9, ''), payCall());
  for (const index of [0, 1, 2, 3]) assert.deepEqual(shape({ data: call(index, '0'.repeat(64)) }), { refusal: 'arguments' }, String(index));
  for (const index of [2, 3, 4]) assert.deepEqual(shape({ data: call(index, '1' + words[index].slice(1)) }), { refusal: 'arguments' }, 'high bytes ' + index);
  // The expiry the payout worker reads back from a saved transaction is the deadline of the call; anything else has none.
  const signed = (fields: SweepTxFields) => signedRaw(fields, syncSigner().sign(signingDigest(fields)));
  assert.equal(safePayExpiry(signed(pay())), safePayDeadline(NOW));
  for (const raw of [signed(pay({ data: SAFE_PAUSE_CALL })), signed(pay({ to: ADDRESS, data: '0x' })), signed(pay({ data: '0xa9059cbb' + '0'.repeat(128) })), '0x02', '0x', 'x', '0xf86c']) {
    assert.equal(safePayExpiry(raw), null, raw.slice(0, 12));
  }
});

// ---------------------------------------------------------------- the allowance of a day

const HOUR = 3_600_000, DAY = 24 * HOUR;
const ALLOWANCE = (fees: bigint, transactions: number) => ({ ...NETWORKS.get(84532)!, dailyFeeWei: fees, dailyTransactions: transactions });
const pauseAt = (nonce: bigint) => pay({ nonce, data: SAFE_PAUSE_CALL, gasLimit: SAFE_PAUSE_GAS });

test('the ledger counts the most each nonce can cost within 24 hours and signs nothing above the fees of a day', () => {
  const store = memory(), ledger = new SigningLedger(ADDRESS, store), fee = 250_000n * GWEI / 10n, network = ALLOWANCE(3n * fee, 50);
  const take = (change: Partial<SweepTxFields>, at = NOW) => ledger.take(network, pay(change), 'pay', at);
  assert.equal(take({ nonce: 0n }), null);
  assert.equal(take({ nonce: 1n }, NOW + HOUR), null);
  assert.deepEqual(ledger.use(84532, NOW + HOUR), { feeWei: 2n * fee, transactions: 2 });
  // A raised price of the same nonce adds its difference: a block takes one of the two.
  assert.equal(take({ nonce: 1n, maxFee: GWEI / 5n }, NOW + 2 * HOUR), null);
  assert.deepEqual(ledger.use(84532, NOW + 2 * HOUR), { feeWei: 3n * fee, transactions: 2 });
  assert.equal(take({ nonce: 2n, maxFee: 1n }, NOW + 2 * HOUR), 'fees', 'one wei of price over it');
  assert.equal(take({ nonce: 1n, maxFee: GWEI / 5n + 1n }, NOW + 2 * HOUR), 'fees');
  // What costs nothing more is signed all the same: the same bytes again, a cheaper one, the cancel of a counted payout, a probe.
  const writes = store.writes;
  assert.equal(take({ nonce: 1n, maxFee: GWEI / 5n }, NOW + 3 * HOUR), null);
  assert.equal(ledger.take(network, pay({ nonce: 1n, to: ADDRESS, data: '0x', gasLimit: CANCEL_GAS, maxFee: GWEI }), 'cancel', NOW + 3 * HOUR), null);
  assert.equal(ledger.take(network, pay({ nonce: 2n ** 63n - 1n, tip: 0n, maxFee: 0n, data: SAFE_PROBE_CALL }), 'probe', NOW + 3 * HOUR), null);
  assert.equal(store.writes, writes, 'nothing new is written for them');
  // 24 hours after it was signed the first one is out; the raised one counts from the raise.
  assert.equal(take({ nonce: 2n }, NOW + DAY - 1), 'fees');
  assert.equal(take({ nonce: 2n }, NOW + DAY), null);
  assert.equal(take({ nonce: 3n }, NOW + DAY + 2 * HOUR - 1), 'fees', 'the raise at two hours is a signature of its own');
  assert.equal(take({ nonce: 3n }, NOW + DAY + 2 * HOUR), null);
  assert.deepEqual(ledger.use(84532, NOW + DAY + 2 * HOUR), { feeWei: 2n * fee, transactions: 2 });
  assert.equal(JSON.parse(store.text!).signed.length, 2, 'what is out leaves the file');
});

test('the ledger bounds the number of transactions, each chain id on its own, and keeps a few pauses beside', () => {
  const ledger = new SigningLedger(ADDRESS, memory()), network = ALLOWANCE(10n ** 16n, 2);
  // The L1 data fee of a transaction shows in none of its fields, so the cheapest ones are bounded by their number.
  for (const nonce of [0n, 1n]) assert.equal(ledger.take(network, pay({ nonce, maxFee: 1n, tip: 1n }), 'pay', NOW), null);
  assert.equal(ledger.take(network, pay({ nonce: 2n, maxFee: 1n, tip: 1n }), 'pay', NOW), 'transactions');
  assert.equal(ledger.take(network, pay({ nonce: 1n }), 'pay', NOW), null, 'a raised price is no new transaction');
  const other = { ...network, chainId: 421614 };
  assert.equal(ledger.take(other, pay({ chainId: 421614n, nonce: 2n }), 'pay', NOW), null);
  assert.deepEqual([ledger.use(84532, NOW).transactions, ledger.use(421614, NOW).transactions, ledger.use(80002, NOW)], [2, 1, { feeWei: 0n, transactions: 0 }]);
  // The brake is signed with the allowance used up, and has its own end: a thief cannot burn the coin with it either.
  for (let i = 0; i < DAILY_PAUSES; i++) assert.equal(ledger.take(network, pauseAt(BigInt(i)), 'pause', NOW), null);
  assert.equal(ledger.take(network, pauseAt(9n), 'pause', NOW), 'pauses');
  assert.equal(ledger.take(network, pauseAt(0n), 'pause', NOW), null);
  assert.equal(ledger.use(84532, NOW).transactions, 2, 'pauses are not in the allowance of payouts');
  assert.equal(ledger.take(network, pauseAt(9n), 'pause', NOW + DAY), null);
});

test('the ledger outlives a restart, starts anew for another key, and a spoiled or unwritable one signs nothing', t => {
  const store = memory(), network = ALLOWANCE(10n ** 16n, 1), first = new SigningLedger(ADDRESS, store);
  assert.equal(first.take(network, pay({ nonce: 0n }), 'pay', NOW), null);
  assert.equal(first.take(network, pauseAt(3n), 'pause', NOW), null);
  const again = new SigningLedger(ADDRESS, store);
  assert.deepEqual(again.use(84532, NOW), first.use(84532, NOW));
  assert.equal(again.take(network, pay({ nonce: 1n }), 'pay', NOW), 'transactions');
  assert.equal(again.take(network, pay({ nonce: 1n }), 'pay', NOW + DAY), null);
  // A full disk: the transaction is not counted and must not be signed, and the next one is judged by what is on the disk.
  store.full = true;
  assert.throws(() => again.take(network, pay({ nonce: 2n }), 'pay', NOW + 2 * DAY), /disk/);
  assert.deepEqual(again.use(84532, NOW + DAY), { feeWei: 250_000n * GWEI / 10n, transactions: 1 });
  // The brake does not wait for the disk: signed, counted in memory up to its own end, and saved by the next write that works.
  for (let i = 0; i < DAILY_PAUSES; i++) assert.equal(again.take(network, pauseAt(BigInt(10 + i)), 'pause', NOW + DAY + HOUR), null);
  assert.equal(again.take(network, pauseAt(20n), 'pause', NOW + DAY + HOUR), 'pauses');
  store.full = false;
  assert.equal(again.take({ ...network, dailyTransactions: 2 }, pay({ nonce: 2n }), 'pay', NOW + DAY + HOUR), null);
  assert.equal(JSON.parse(store.text!).signed.filter((e: { pause: boolean }) => e.pause).length, DAILY_PAUSES);
  assert.equal(new SigningLedger(STRANGER, store).use(84532, NOW + DAY).transactions, 0, 'another key has other coin');
  const entry = { chainId: 84532, nonce: '1', pause: false, feeWei: '5', at: NOW }, file = (signed: unknown, address: unknown = ADDRESS) => JSON.stringify({ address, signed });
  assert.equal(new SigningLedger(ADDRESS, memory(file([entry]))).use(84532, NOW).feeWei, 5n);
  for (const text of ['', '{', 'null', '[]', '{}', file({}), file([null]), file([entry], 5), file([{ ...entry, nonce: 1 }]), file([{ ...entry, feeWei: '-5' }]), file([{ ...entry, at: '5' }]),
    file([{ ...entry, pause: 0 }]), file([{ ...entry, chainId: 1.5 }]), file([{ ...entry, extra: 1 }]), file([{ chainId: 84532 }])]) {
    assert.throws(() => new SigningLedger(ADDRESS, memory(text)), /^Error: Invalid PAYOUT_SIGNER_LEDGER_FILE$/, text);
  }
  // The file itself: replaced whole, owner-only, and no text names its path.
  const folder = directory(t), path = join(folder, 'ledger.json'), real = new SigningLedger(ADDRESS, ledgerFile(path));
  assert.equal(real.take(network, pay({ nonce: 0n }), 'pay', NOW), null);
  assert.deepEqual([statSync(path).mode & 0o777, existsSync(path + '.tmp')], [0o600, false]);
  assert.equal(new SigningLedger(ADDRESS, ledgerFile(path)).use(84532, NOW).transactions, 1);
  assert.throws(() => new SigningLedger(ADDRESS, ledgerFile(join(folder, 'missing', 'ledger.json'))), /^Error: PAYOUT_SIGNER_LEDGER_FILE cannot be written$/);
  assert.throws(() => new SigningLedger(ADDRESS, ledgerFile(folder)), /^Error: PAYOUT_SIGNER_LEDGER_FILE cannot be read$/);
});

test('the service over its allowance answers 423 and tells the use; the client waits with that chain id only, and still gets a pause signed', async t => {
  const store = memory(), fee = 250_000n * GWEI / 10n;
  const networks = new Map([[84532, ALLOWANCE(10n ** 16n, 1)], [421614, NETWORKS.get(421614)!]]);
  const a = await app(t, { networks, ledger: new SigningLedger(ADDRESS, store) }), signer = client(a.url);
  assert.equal(signer.dailyUse!(84532), null, 'nothing is known before the first answer');
  await signer.probe(84532, [MODULE]);
  assert.deepEqual(signer.dailyUse!(84532), { feeWei: '0', maxFeeWei: String(10n ** 16n), transactions: 0, maxTransactions: 1, at: NOW }, 'probes use nothing');
  await signer.signTransaction(pay({ nonce: 0n }));
  const used = { feeWei: String(fee), maxFeeWei: String(10n ** 16n), transactions: 1, maxTransactions: 1 };
  assert.deepEqual(signer.dailyUse!(84532), { ...used, at: NOW });
  const lines = a.lines.length;
  await assert.rejects(signer.signTransaction(pay({ nonce: 1n })), out('daily'));
  assert.deepEqual(a.lines.slice(lines), ['Payout signer: refused (daily transactions), chain id 84532, nonce 1']);
  assert.deepEqual(await a.sign(pay({ nonce: 1n })), { status: DAILY_STATUS, body: { error: 'daily', limit: 'transactions', daily: used } });
  // A client that starts now learns the use from the refusal.
  const fresh = client(a.url);
  await assert.rejects(fresh.signTransaction(pay({ nonce: 1n })), out('daily'));
  assert.deepEqual([fresh.dailyUse!(84532), fresh.dailyUse!(421614)], [{ ...used, at: NOW }, null]);
  await signer.signTransaction(pay({ chainId: 421614n, nonce: 1n }));
  await signer.signTransaction(pauseAt(1n));
  await signer.probe(84532, [MODULE]);
  a.clock.now = NOW + DAY;
  assert.ok((await client(a.url, { now: () => NOW + DAY }).signTransaction(pay({ nonce: 1n }))).r > 0n);
  // The server of an earlier build tells no allowance and would sign without end: refused, though every signature of it is right.
  const older = client(a.url, { now: () => NOW + DAY, fetch: async (input: string, init: RequestInit) => {
    const answer = await fetch(input, init), body = await answer.json();
    if (body.chains) for (const chain of body.chains) delete chain.daily;
    return Response.json(body, { status: answer.status });
  } });
  await assert.rejects(older.probe(84532, [MODULE]), refused('answer'));
  // The ledger cannot be written: nothing is signed, and the payment service asks again later.
  store.full = true;
  assert.deepEqual(await a.sign(pay({ nonce: 2n, chainId: 421614n })), { status: 503, body: { error: 'ledger' } });
  assert.match(a.lines.at(-1)!, /^Payout signer: the ledger cannot be written, nothing is signed, chain id 421614, nonce 2$/);
  await assert.rejects(client(a.url, { now: () => NOW + DAY }).signTransaction(pay({ nonce: 2n, chainId: 421614n })), out('server'));
});

// ---------------------------------------------------------------- the service

test('the service answers only its caller, within a minute, for the exact path and body', async t => {
  const a = await app(t), body = JSON.stringify({ unsigned: unsignedHex(pay()) });
  assert.equal((await a.post(SIGN_PATH, body)).status, 200);
  for (const [name, o] of Object.entries<Parameters<typeof a.post>[2]>({ secret: { secret: randomBytes(32).toString('hex') },
    'secret and time': { secret: randomBytes(32).toString('hex'), at: NOW - 60_001 }, path: { signedPath: IDENTITY_PATH },
    body: { signedBody: body + ' ' }, purpose: { purpose: 'request' }, none: { headers: { 'Content-Type': 'application/json' } },
    'no time': { headers: { [SIGNATURE_HEADER]: serviceSignature(SECRET, 'sign', String(NOW), 'POST', SIGN_PATH, body) } } })) {
    assert.deepEqual(await a.post(SIGN_PATH, body, o), { status: 401, body: { error: 'signature' } }, name);
  }
  // The right secret at another minute: refused all the same, but told apart, so the payment service waits for the clocks instead of stopping.
  for (const at of [NOW - 60_001, NOW + 60_001, NOW - 86_400_000]) {
    for (const path of [SIGN_PATH, IDENTITY_PATH]) assert.deepEqual(await a.post(path, body, { at }), { status: CLOCK_STATUS, body: { error: 'clock' } }, path + at);
  }
  assert.equal((await a.post(SIGN_PATH, body, { at: NOW - 59_000 })).status, 200);
  assert.equal((await a.post(IDENTITY_PATH, '{}', { secret: 'f'.repeat(64) })).status, 401, 'the address is told to the payment service only');
  assert.deepEqual(await a.post(IDENTITY_PATH, '{}'), { status: 200, body: { address: ADDRESS, chains: [
    { chainId: 84532, maxFeeWei: '1000000000', daily: { feeWei: String(250_000n * GWEI / 10n), maxFeeWei: String(10n ** 16n), transactions: 1, maxTransactions: 50 } },
    { chainId: 421614, maxFeeWei: '500000000', daily: { feeWei: '0', maxFeeWei: String(10n ** 16n), transactions: 0, maxTransactions: 50 } }] } });
  // Paths, methods and sizes.
  for (const path of ['/', '/v1', '/v1/sign/', '/v1/sign?x=1', '/v1/key']) assert.equal((await a.post(path, body)).status, 404, path);
  for (const path of [SIGN_PATH, IDENTITY_PATH]) assert.equal((await fetch(a.url + path)).status, 405);
  assert.equal((await a.post('/healthz', '')).status, 405);
  const health = await fetch(a.url + '/healthz');
  assert.deepEqual([health.status, await health.json()], [200, { ok: true }]);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await a.post(SIGN_PATH, ' '.repeat(MAX_SIGNER_BODY) + body), { status: 413, body: { error: 'size' } });
  assert.equal((await a.post(SIGN_PATH, body)).status, 200, 'a refused body leaves the service running');
  // A caller that goes away in the middle of its body leaves it running too.
  await new Promise<void>(done => {
    const cut = httpRequest(a.url + SIGN_PATH, { method: 'POST', headers: { 'Content-Length': '500' } });
    cut.on('error', () => done());
    cut.write('{'); setTimeout(() => cut.destroy(), 20);
  });
  assert.equal((await a.post(SIGN_PATH, body)).status, 200);
  // Malformed bodies of the right caller.
  for (const bad of ['', '{', 'null', '[]', '5', '{}', JSON.stringify({ unsigned: 5 }), JSON.stringify({ unsigned: unsignedHex(pay()), chainId: 1 }), JSON.stringify({ unsigned: '0x02' })]) {
    assert.deepEqual(await a.post(SIGN_PATH, bad), { status: 400, body: { error: 'malformed' } }, bad.slice(0, 30));
  }
});

test('the service signs within its policy, names every refusal, and its journal holds no secret, signature or recipient', async t => {
  const a = await app(t), fields = pay(), answer = await a.sign(fields);
  const signature = answer.body.signature as { yParity: 0 | 1; r: string; s: string };
  assert.deepEqual(Object.keys(answer.body), ['signature', 'daily']);
  const own = syncSigner().sign(signingDigest(fields));
  assert.deepEqual([signature.yParity, BigInt(signature.r), BigInt(signature.s)], [own.yParity, own.r, own.s]);
  assert.deepEqual((await a.sign(fields)).body, answer.body, 'the same request gets the same signature');
  assert.deepEqual(await a.sign(pay({ to: STRANGER })), { status: 403, body: { error: 'recipient' } });
  assert.deepEqual(await a.sign(pay({ data: payCall(safePayDeadline(NOW) + 601n) })), { status: 403, body: { error: 'deadline' } });
  a.clock.now = NOW + 3_600_000;
  assert.deepEqual((await a.sign(pay({ data: payCall(safePayDeadline(NOW) + 601n) }))).status, 200, 'the deadline is judged by the clock of the service');
  assert.deepEqual(a.lines, [
    ...Array(2).fill(`Payout signer: signed pay, chain id 84532, nonce 4, payout ${payCall().slice(10, 26)}, amount 10000000`),
    'Payout signer: refused (recipient), chain id 84532, nonce 4', 'Payout signer: refused (deadline), chain id 84532, nonce 4',
    `Payout signer: signed pay, chain id 84532, nonce 4, payout ${payCall().slice(10, 26)}, amount 10000000`]);
  const journal = a.lines.join('\n');
  for (const secret of [SECRET, Buffer.from(KEY).toString('hex'), RECIPIENT.slice(2), own.r.toString(16)]) assert.ok(!journal.includes(secret));
  // The key fails its own check: 422 without a word about why.
  const broken = await app(t, { signer: { address: ADDRESS, sign() { throw new Error('key ' + Buffer.from(KEY).toString('hex')); } } });
  assert.deepEqual(await broken.sign(fields), { status: 422, body: { error: 'fault' } });
  assert.deepEqual(broken.lines, ['Payout signer: the key failed its self-check, chain id 84532, nonce 4']);
  // An unexpected fault is a bare 500.
  const odd = await app(t, { now: () => { throw new Error('clock'); } });
  assert.deepEqual(await odd.post(IDENTITY_PATH, '{}', { at: NOW }), { status: 500, body: { error: 'internal' } });
});

// ---------------------------------------------------------------- the payment service's client

test('the client signs through the real service and checks it: the key, the chains, the modules and the price ceiling', async t => {
  const a = await app(t), signer = client(a.url, { ceilings: new Map([[84532, GWEI], [421614, GWEI / 2n]]) });
  assert.deepEqual([signer.address, signer.kind, signer.organizationId], [ADDRESS, 'server', null]);
  const fields = pay(), own = syncSigner().sign(signingDigest(fields));
  assert.deepEqual(await signer.signTransaction(fields), own);
  assert.deepEqual(await signer.probe(84532, [MODULE]), { organizationName: null, userName: null });
  // The nonce of every check is one no account reaches, so its signature can never be mined.
  assert.deepEqual(a.lines.slice(1), ['probe', 'pause', 'cancel'].map(what => `Payout signer: signed ${what}, chain id 84532, nonce 9223372036854775807`));
  await signer.probe(421614, [MODULE, OTHER_MODULE]);
  // A module or a chain the server does not know, and a ceiling under ours, show at the check and not at the first payout.
  await assert.rejects(signer.probe(84532, [OTHER_MODULE]), refused('permission'));
  await assert.rejects(signer.probe(80002, [MODULE]), refused('permission'));
  await assert.rejects(client(a.url, { ceilings: new Map([[84532, GWEI + 1n]]) }).probe(84532, [MODULE]), refused('permission'));
  await assert.rejects(client(a.url, {}, STRANGER).probe(84532, [MODULE]), refused('identity'));
  await assert.rejects(client(a.url, {}, STRANGER).signTransaction(fields), refused('mismatch'), 'a signature of another key is never used');
  await assert.rejects(client(a.url, {}, ADDRESS, 'f'.repeat(64)).signTransaction(fields), refused('credentials'));
  await assert.rejects(client(a.url, { now: () => NOW + 120_000 }).signTransaction(fields), out('clock'), 'clocks too far apart');
  await assert.rejects(signer.signTransaction(pay({ to: STRANGER })), refused('permission'));
  await assert.rejects(signer.signTransaction({ ...fields, type: 0 } as unknown as SweepTxFields), refused('request'));
  // Nothing of the secret or the address of the server shows when the signer is printed.
  for (const text of [inspect(signer), JSON.stringify(signer), String(Object.values(signer))]) assert.ok(!text.includes(SECRET) && !text.includes(a.url), text);
  assert.throws(() => createSigningServerSigner('short', { url: a.url, address: ADDRESS }), /^Error: Invalid signing server settings$/);
});

test('every answer of something else is later or a stop, never a signature', async t => {
  const state: { status: number; body: string; hang?: boolean; location?: string; cut?: boolean } = { status: 200, body: '' };
  const fields = pay(), own = syncSigner().sign(signingDigest(fields)), hex = (v: bigint) => '0x' + v.toString(16);
  const good = { yParity: own.yParity, r: hex(own.r), s: hex(own.s) };
  const url = await listen(t, createServer((request, response) => {
    request.resume();
    if (state.hang) return;
    // Where the redirect leads, a right signature waits: only a client that does not go there refuses it.
    if (request.url === '/elsewhere') { response.end(JSON.stringify({ signature: good })); return; }
    if (state.cut) { response.writeHead(200, { 'Content-Length': '500' }); response.write('{'); setTimeout(() => response.destroy(), 10); return; }
    response.writeHead(state.status, state.location ? { location: state.location } : {});
    response.end(state.body);
  }));
  const signer = client(url, { timeoutMs: 300 });
  const expect = async (change: Partial<typeof state>, check: (error: unknown) => boolean, name: string) => {
    Object.assign(state, { status: 200, body: '', hang: false, location: undefined, cut: false }, change);
    await assert.rejects(signer.signTransaction(fields), check, name);
  };
  for (const [status, check] of [[401, refused('credentials')], [403, refused('permission')], [404, out('path')], [422, refused('failed')], [400, refused('request')], [413, refused('request')],
    [408, out('timeout')], [423, out('daily')], [425, out('clock')], [429, out('busy')], [500, out('server')], [502, out('server')], [503, out('server')], [204, out('network')]] as const) {
    await expect({ status, body: status === 204 ? '' : '{"error":"x"}' }, check, String(status));
  }
  for (const status of [302, 307]) await expect({ status, location: url + '/elsewhere' }, out('network'), 'a redirect is not followed: ' + status);
  await expect({ body: '<html>login</html>' }, out('network'), 'a page of a proxy');
  await expect({ body: ' '.repeat(MAX_SIGNER_BODY + 1) }, out('network'), 'too long');
  await expect({ hang: true }, out('timeout'), 'no answer in time');
  await expect({ cut: true }, out('network'), 'cut off');
  for (const body of [null, [], {}, { signature: null }, { signature: { ...good, yParity: 2 } }, { signature: { ...good, r: own.r.toString() } }, { signature: { ...good, s: '0x' } }, { signature: { ...good, r: '0x' + '1'.repeat(65) } }]) {
    await expect({ body: JSON.stringify(body) }, refused('answer'), JSON.stringify(body));
  }
  await expect({ body: JSON.stringify({ signature: { ...good, yParity: 1 - own.yParity } }) }, refused('mismatch'), 'another parity');
  const order = secp256k1.Point.CURVE().n;
  await expect({ body: JSON.stringify({ signature: { yParity: 1 - own.yParity, r: good.r, s: hex(order - own.s) } }) }, refused('mismatch'), 'the twin with a high s');
  Object.assign(state, { status: 200, body: JSON.stringify({ signature: good }), hang: false, cut: false });
  assert.deepEqual(await signer.signTransaction(fields), own);
  // The identity answer of the check.
  const daily = { feeWei: '0', maxFeeWei: '5', transactions: 0, maxTransactions: 5 }, who = { address: ADDRESS, chains: [{ chainId: 84532, maxFeeWei: '1000000000', daily }] };
  for (const [body, check] of [[[], refused('answer')], [{ chains: who.chains }, refused('answer')], [{ ...who, address: checksumAddress(ADDRESS) }, refused('identity')], [{ address: ADDRESS }, refused('permission')],
    [{ ...who, chains: [null, { chainId: 1 }] }, refused('permission')], [{ ...who, chains: [{ chainId: 84532 }] }, refused('answer')], [{ ...who, chains: [{ chainId: 84532, maxFeeWei: '-1' }] }, refused('answer')],
    // A server that tells no allowance has none.
    ...[undefined, null, { ...daily, feeWei: 0 }, { ...daily, maxFeeWei: '-5' }, { ...daily, transactions: '0' }, { ...daily, maxTransactions: -1 }].map(bad => [{ ...who, chains: [{ chainId: 84532, maxFeeWei: '1000000000', daily: bad }] }, refused('answer')] as const)] as const) {
    state.body = JSON.stringify(body);
    await assert.rejects(signer.probe(84532, [MODULE]), check, state.body);
  }
  // Nobody listens there.
  const gone = createServer(), address = await new Promise<string>(done => gone.listen(0, '127.0.0.1', () => done('http://127.0.0.1:' + (gone.address() as AddressInfo).port)));
  await new Promise<void>(done => gone.close(() => done()));
  await assert.rejects(client(address).signTransaction(fields), out('network'));
});

// ---------------------------------------------------------------- settings and key files

test('signingServer and payoutSigner in the gateway settings: an origin and another key, and the choice written out', () => {
  const server = { url: 'https://signer.example', address: checksumAddress(MODULE) };
  assert.deepEqual(signingServerSettings(server), { url: 'https://signer.example', address: MODULE });
  for (const url of ['https://signer.example/', 'https://signer.example:8443', 'http://127.0.0.1:2590', 'http://[::1]:2590', 'http://localhost:2590', 'http://payout-signer:2590']) {
    assert.equal(signingServerSettings({ ...server, url }).url, new URL(url).origin, url);
  }
  for (const url of ['http://signer.example', 'http://10.0.0.5:2590', 'https://user:pass@signer.example', 'https://signer.example/v1', 'https://signer.example?x=1', 'https://signer.example#x', 'ftp://signer', 'signer', '', 5, null]) {
    assert.throws(() => signingServerSettings({ ...server, url }), /Invalid signingServer\.url/, String(url));
  }
  for (const address of ['0x' + '0'.repeat(40), '0x12', 5, checksumAddress(MODULE).replace('D', 'd')]) assert.throws(() => signingServerSettings({ ...server, address }), /Invalid signingServer\.address/, String(address));
  for (const bad of [null, [], 'x', { url: server.url }, { ...server, secret: 'x' }]) assert.throws(() => signingServerSettings(bad), /expected exactly address and url/);
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/test', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://one.example/rpc', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://two.example/rpc' };
  const network = { id: 'base-sepolia', chainId: 84532, factory: '0x' + 'f'.repeat(40), blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: '0x' + 'a'.repeat(40), decimals: 6, blacklist: 'circle' }],
    dailyRequestBudget: { primary: 1000, secondary: 1000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 } };
  const turnkey = { organizationId: randomUUID(), userId: randomUUID(), apiPublicKey: '03' + 'b'.repeat(64), signWith: RECIPIENT };
  const read = (extra: Record<string, unknown>) => { const c = chainGatewayConfig(env, () => JSON.stringify({ networks: [network], ...extra })); return [c.payoutSigner, c.signingServer?.address]; };
  assert.deepEqual(read({}), [undefined, undefined]);
  assert.deepEqual(read({ turnkey }), ['turnkey', undefined]);
  assert.deepEqual(read({ turnkey, payoutSigner: 'turnkey' }), ['turnkey', undefined]);
  assert.deepEqual(read({ turnkey, signingServer: server, payoutSigner: 'turnkey' }), ['turnkey', MODULE]);
  assert.deepEqual(read({ turnkey, signingServer: server, payoutSigner: 'server' }), ['server', MODULE]);
  assert.deepEqual(read({ signingServer: server, payoutSigner: 'server' }), ['server', MODULE], 'Turnkey may be gone altogether');
  for (const [extra, error] of [[{ turnkey, signingServer: server }, /payoutSigner is required with signingServer/], [{ signingServer: server, payoutSigner: 'turnkey' }, /needs the turnkey settings/],
    [{ payoutSigner: 'server' }, /needs the signingServer settings/], [{ payoutSigner: 'turnkey' }, /needs the turnkey settings/], [{ turnkey, payoutSigner: 'kms' }, /Invalid payoutSigner/],
    [{ turnkey: { ...turnkey, signWith: MODULE }, signingServer: server, payoutSigner: 'turnkey' }, /must not be the key of Turnkey/], [{ signingServer: server, payoutSigner: 'server', gasPayer: MODULE }, /must not be gasPayer/]] as const) {
    assert.throws(() => read(extra), error);
  }
});

test('the shared secret comes from an owner-only file of 64 hex digits; no text names the file', async t => {
  const folder = directory(t), path = join(folder, 'shared-secret-file');
  createKeyFile(path);
  const secret = loadSigningSecret(path);
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.equal(statSync(path).mode & 0o777, 0o400);
  const a = await app(t, { secret });
  assert.equal(loadSigningServerSigner(path, { url: a.url, address: ADDRESS }).address, ADDRESS);
  await loadSigningServerSigner(path, { url: a.url, address: ADDRESS }, { now: () => NOW }).signTransaction(pay());
  const write = (text: string, mode = 0o600) => { const file = join(folder, randomUUID()); writeFileSync(file, text); chmodSync(file, mode); return file; };
  for (const text of ['', 'f'.repeat(63), 'F'.repeat(64), 'f'.repeat(65), '0x' + 'f'.repeat(64), 'f'.repeat(32) + '\n' + 'f'.repeat(32)]) {
    const file = write(text);
    assert.throws(() => loadSigningSecret(file), (error: Error) => /PAYOUT_SIGNER_SECRET_FILE/.test(error.message) && !error.message.includes(folder), JSON.stringify(text.slice(0, 8)));
  }
  assert.throws(() => loadSigningSecret(write('f'.repeat(64), 0o640)), /PAYOUT_SIGNER_SECRET_FILE/);
  assert.throws(() => loadSigningSecret(join(folder, 'missing')), /^Error: PAYOUT_SIGNER_SECRET_FILE not found$/);
});

const ENTRY = join(process.cwd(), 'server/payout-signer/index.ts'), CHECK = join(process.cwd(), 'scripts/crypto-gateway/payout-signer-check.ts');
/** The process itself, without the environment of the tests. */
function start(args: string[], env: Record<string, string> = {}, entry = ENTRY) {
  const child = spawn(process.execPath, ['--import', 'tsx', entry, ...args], { env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  const text = { out: '', err: '' };
  child.stdout.on('data', part => { text.out += part; }); child.stderr.on('data', part => { text.err += part; });
  return { child, text, done: new Promise<number | null>(done => child.once('close', code => done(code))) };
}
const command = async (args: string[], env?: Record<string, string>, entry?: string) => { const p = start(args, env, entry), code = await p.done; return { code, ...p.text }; };

test('the process makes its key and the shared secret in files, runs with them, signs for the client and stops on SIGTERM', async t => {
  const folder = directory(t), key = join(folder, 'payout.key'), secret = join(folder, 'shared.secret'), settings = join(folder, 'settings.json'), ledger = join(folder, 'ledger.json');
  const made = await command(['new-key', key]);
  assert.deepEqual([made.code, made.err], [0, '']);
  const address = made.out.trim().toLowerCase();
  assert.match(made.out, /^0x[0-9a-fA-F]{40}\n$/);
  assert.equal(made.out.trim(), checksumAddress(address));
  assert.equal(treasuryKeyFileAddress(key), address);
  assert.equal(statSync(key).mode & 0o777, 0o400);
  const bytes = readFileSync(key, 'utf8');
  const [again, told, shared, inside] = await Promise.all([command(['new-key', key]), command(['address', key]), command(['new-secret', secret]), command(['new-key', join(process.cwd(), 'payout-test.key')])]);
  assert.deepEqual(again, { code: 1, out: '', err: 'The file already exists; nothing was written.\n' });
  assert.equal(readFileSync(key, 'utf8'), bytes, 'an existing key is never replaced');
  assert.deepEqual(told, { code: 0, out: made.out, err: '' });
  assert.deepEqual([shared.code, shared.err, shared.out], [0, '', 'The secret is written. Give the same file to the payment service.\n']);
  assert.equal(inside.code, 1);
  assert.match(inside.err, /outside every Git checkout/);
  assert.equal(existsSync(join(process.cwd(), 'payout-test.key')), false);

  writeFileSync(settings, JSON.stringify({ networks: [{ chainId: 84532, modules: [MODULE], maxFeeGwei: '1', dailyFees: '0.0003', dailyTransactions: 5 }] }));
  const port = await new Promise<number>(done => { const probe = createSocketServer(); probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as AddressInfo; probe.close(() => done(free)); }); });
  const env = { PAYOUT_SIGNER_KEY_FILE: key, PAYOUT_SIGNER_SECRET_FILE: secret, PAYOUT_SIGNER_CONFIG_FILE: settings, PAYOUT_SIGNER_LEDGER_FILE: ledger, PORT: String(port) };
  const run = async () => {
    const started = start([], env);
    t.after(() => { started.child.kill('SIGKILL'); });
    for (let i = 0; i < 200 && !started.text.out.includes('signs on') && started.child.exitCode === null; i++) await new Promise(done => setTimeout(done, 50));
    return started;
  };
  const running = await run();
  assert.equal(running.text.out, `Payout signer ${checksumAddress(address)} signs on chain ids 84532\n`, running.text.err);
  const signer = loadSigningServerSigner(secret, { url: 'http://127.0.0.1:' + port, address });
  await signer.probe(84532, [MODULE]);
  const fields = pay({ data: payCall(safePayDeadline(Date.now())) });
  assert.ok((await signer.signTransaction(fields)).r > 0n);
  // The ledger is an owner-only file without a secret, and it holds over a kill: a dearer transaction does not fit in the day any more.
  assert.equal(statSync(ledger).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(ledger, 'utf8')).signed.map((e: { nonce: string; feeWei: string }) => [e.nonce, e.feeWei]), [['4', String(250_000n * GWEI / 10n)]]);
  const dear = { ...fields, nonce: 5n, maxFee: GWEI, gasLimit: 290_000n };
  await assert.rejects(signer.signTransaction(dear), out('daily'));
  running.child.kill('SIGKILL');
  await running.done;
  const second = await run();
  await assert.rejects(signer.signTransaction(dear), out('daily'), 'a restart gives no second allowance');
  assert.ok((await signer.signTransaction(fields)).r > 0n, 'what is counted already is signed again');
  // The owner's check by hand, with the settings of the gateway.
  const gateway = join(folder, 'gateway.json'), network = { id: 'base-sepolia', chainId: 84532, factory: '0x' + 'f'.repeat(40), blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: '0x' + 'a'.repeat(40), decimals: 6, blacklist: 'circle' }], dailyRequestBudget: { primary: 1000, secondary: 1000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 },
    payout: { enabled: true, treasury: '0x' + '5'.repeat(40), minUnits: '1000000', maxUnits: '500000000', playerDailyUnits: '1000000000', casinoDailyUnits: '1500000000', autoApproveUnits: '0', riskReviewScore: 70,
      risk: 'testnet-skip', txType: 'eip1559', maxFeeGwei: '1', minTipGwei: '0.001', lowGasBalance: '0.001', safe: { module: MODULE, delay: 60 } } };
  const write = (change: object = {}, payout: object = {}) => writeFileSync(gateway, JSON.stringify({ playerDailyWithdrawals: 1, networks: [{ ...network, payout: { ...network.payout, ...payout } }],
    signingServer: { url: 'http://127.0.0.1:' + port, address }, payoutSigner: 'server', ...change }));
  const look = () => command([], { CHAIN_GATEWAY_CONFIG_FILE: gateway, PAYOUT_SIGNER_SECRET_FILE: secret }, CHECK);
  write();
  const facts = `Signing address: ${checksumAddress(address)}\npayoutSigner: server\nChain id 84532, modules ${checksumAddress(MODULE)}\n`;
  const used = `Signed in 24 hours: 1 of 5 transactions, at most ${250_000n * GWEI / 10n} of ${3n * 10n ** 14n} wei of fees\n`;
  assert.deepEqual(await look(), { code: 0, out: facts + used + 'Probe signatures: ok\n', err: '' });
  write({}, { maxFeeGwei: '2' });
  assert.deepEqual(await look(), { code: 1, out: facts, err: 'The signing server refused: permission\n' });
  write({ signingServer: undefined, payoutSigner: undefined });
  assert.deepEqual(await look(), { code: 1, out: '', err: 'The network settings have no signingServer block.\n' });
  second.child.kill('SIGTERM');
  assert.equal(await second.done, 0);
  const all = running.text.out + running.text.err + second.text.out + second.text.err;
  assert.ok(!all.includes(bytes.trim()) && !all.includes(readFileSync(secret, 'utf8').trim()) && !all.includes(folder));

  // A key or a secret in the environment, a missing variable, a broken file: the start stops with a fixed text that shows none of it.
  const bad = join(folder, 'bad.json'), open = join(folder, 'open.key');
  writeFileSync(bad, '{'); writeFileSync(open, 'a'.repeat(64)); chmodSync(open, 0o644);
  const spoiled = join(folder, 'spoiled.json');
  writeFileSync(spoiled, '{"address":');
  const cases: [string, Record<string, string>, RegExp][] = [
    ['no ledger', { PAYOUT_SIGNER_KEY_FILE: key, PAYOUT_SIGNER_SECRET_FILE: secret, PAYOUT_SIGNER_CONFIG_FILE: settings }, /^PAYOUT_SIGNER_LEDGER_FILE is required\n$/],
    ['spoiled ledger', { ...env, PAYOUT_SIGNER_LEDGER_FILE: spoiled }, /^Invalid PAYOUT_SIGNER_LEDGER_FILE\n$/],
    ['no place for the ledger', { ...env, PAYOUT_SIGNER_LEDGER_FILE: join(folder, 'missing', 'ledger.json') }, /^PAYOUT_SIGNER_LEDGER_FILE cannot be written\n$/],
    ['key value', { ...env, PAYOUT_SIGNER_KEY: 'a'.repeat(64) }, /^Use PAYOUT_SIGNER_KEY_FILE\n$/], ['secret value', { ...env, PAYOUT_SIGNER_SECRET: 'a'.repeat(64) }, /^Use PAYOUT_SIGNER_SECRET_FILE\n$/],
    ['no key', { PAYOUT_SIGNER_SECRET_FILE: secret, PAYOUT_SIGNER_CONFIG_FILE: settings }, /^PAYOUT_SIGNER_KEY_FILE is required\n$/], ['not JSON', { ...env, PAYOUT_SIGNER_CONFIG_FILE: bad }, /^PAYOUT_SIGNER_CONFIG_FILE cannot be read as JSON\n$/],
    ['open key file', { ...env, PAYOUT_SIGNER_KEY_FILE: open }, /PAYOUT_SIGNER_KEY_FILE/], ['port', { ...env, PORT: '0' }, /^Invalid payout signer port\n$/]];
  const results = await Promise.all([...cases.map(([, e]) => command([], e)), command(['sign', key]), command(['new-key'])]);
  for (const [i, [name, , text]] of cases.entries()) {
    assert.equal(results[i].code, 1, name);
    assert.match(results[i].err, text, name);
    assert.ok(!results[i].err.includes('a'.repeat(64)) && !results[i].err.includes(folder), name);
  }
  for (const result of results.slice(cases.length)) { assert.equal(result.code, 1); assert.match(result.err, /^Use: payout-signer\.js/); }
});

test('the key file signer of the service is the one the payouts of a test network use', async () => {
  // Both signers of one key give the same signature, so a payout signed before the switch and its replacement after it agree.
  const key = createTreasurySigner(Uint8Array.from(KEY), ADDRESS), fields = pay();
  assert.deepEqual(await key.sign(signingDigest(fields)), syncSigner().sign(signingDigest(fields)));
});
