import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pad, selector } from './evm-node';
import { SAFE_PAUSE_CALL, safePayDeadline } from '../../server/chain-gateway/safe';
import { SignerFault } from '../../server/chain-gateway/signer';
import { createSigningServerSigner } from '../../server/chain-gateway/signing-server';
import { payoutGasCap, signingDigest, transferCall, TRON_PAUSE_ENERGY, TRON_SKIP_ENERGY, tronSkipCall, unsignedTransaction, word, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { SUN, TRON_CHAIN_ID, TRON_NILE_CHAIN_ID, TRON_TX_MS, tronAddress } from '../../server/chain-gateway/tron';
import { loadTurnkeyPayoutSigner, PROBE_NONCE, probeTronTransactions } from '../../server/chain-gateway/turnkey';
import { VAULT_PROBE_CALL, vaultPayCall } from '../../server/chain-gateway/vault';
import { createSigningApp } from '../../server/payout-signer/app';
import { DAILY_PAUSES, SigningLedger } from '../../server/payout-signer/ledger';
import { readRequest, readUnsigned, readUnsignedTron, signingNetworks, signingShape } from '../../server/payout-signer/policy';
import { wallet } from './tron-fixture';
import { activity, apiKeyPair, FakeTurnkey, keyFileOf, ORG, USER, writeKeyFile } from './turnkey-fixture';

// Both remote signers of payouts on TRON: Turnkey behind its local fake, and the own signing server with its policy and its ledger.

const NOW = Date.UTC(2026, 11, 25, 12), HOUR = 3_600_000, DAY = 24 * HOUR, SECRET = randomBytes(32).toString('hex');
const KEY = wallet('payer'), STRANGER = wallet('stranger').address, VAULT = '0x' + 'd'.repeat(40), RECIPIENT = wallet('player').address;
const NETWORK = { chainId: TRON_NILE_CHAIN_ID, modules: [tronAddress(VAULT)], maxEnergySun: '210', dailyFees: '200', dailyTransactions: 5 };
const NETWORKS = signingNetworks({ networks: [NETWORK] }), PAYOUT = randomUUID(), PLAYER = randomUUID();
const payCall = (deadline = safePayDeadline(NOW), amount = 10_000_000n, number = 4n, recipient = RECIPIENT) => vaultPayCall(number, PAYOUT, PLAYER, recipient, amount, deadline);
const PART = { owner: KEY.address, refBytes: 'ab12', refHash: '0123456789abcdef', timestamp: BigInt(NOW), expiration: BigInt(NOW) + TRON_TX_MS };
const pay = (change: Partial<SweepTxFields> = {}, part: Partial<typeof PART> = {}): SweepTxFields => ({ type: 41, chainId: BigInt(TRON_NILE_CHAIN_ID), nonce: 4n, tip: 100n * SUN,
  maxFee: 100n * SUN, gasLimit: 130_000n, to: VAULT, data: payCall(), ...change, tron: { ...PART, ...part } });
const hex = (fields: SweepTxFields) => Buffer.from(unsignedTransaction(fields)).toString('hex');
const body = (fields: SweepTxFields) => ({ chainId: Number(fields.chainId), unsigned: '0x' + hex(fields) });
const shape = (fields: SweepTxFields, now = NOW) => signingShape(NETWORKS, KEY.address, readRequest(body(fields))!, now);
const refused = (refusal: string) => (error: unknown) => error instanceof SignerFault && error.refusal === refusal;

test('the settings of the signing server name a TRON network by its vault and the price of energy in sun', () => {
  assert.deepEqual([...NETWORKS.values()], [{ chainId: TRON_NILE_CHAIN_ID, modules: [VAULT], maxFeeWei: 210n * SUN, dailyFeeWei: 200n * 10n ** 18n, dailyTransactions: 5 }]);
  assert.deepEqual(signingNetworks({ networks: [{ ...NETWORK, chainId: TRON_CHAIN_ID, modules: [VAULT] }] }).get(TRON_CHAIN_ID)?.modules, [VAULT]);
  const { maxEnergySun: _, ...rest } = NETWORK;
  const least = Number(payoutGasCap({ id: 'tron' })) * 210 / 1e6;
  assert.ok(signingNetworks({ networks: [{ ...NETWORK, dailyFees: String(least) }] }));
  for (const bad of [{ ...rest, maxFeeGwei: '1' }, { ...NETWORK, maxFeeGwei: '1' }, { ...NETWORK, chainId: 84532 }, { ...NETWORK, maxEnergySun: 210 }, { ...NETWORK, maxEnergySun: '210.5' },
    { ...NETWORK, maxEnergySun: '0' }, { ...NETWORK, dailyFees: String(least - 0.001) }, { ...NETWORK, modules: [tronAddress(VAULT).slice(0, 33) + '1'] },
    { ...NETWORK, modules: [tronAddress(VAULT), VAULT] }, { ...NETWORK, modules: [tronAddress('0x' + '0'.repeat(40))] }]) {
    assert.throws(() => signingNetworks({ networks: [bad] }), /^Error: Invalid signing network/, JSON.stringify(bad));
  }
});

test('an unsigned TRON transaction is read only from the exact bytes the gateway writes, with the chain told beside them', () => {
  const fields = pay(), read = readRequest(body(fields))!;
  assert.deepEqual([read.type, read.chainId, read.nonce, read.to, read.data, read.tron, read.gasLimit * read.maxFee], [41, fields.chainId, 4n, VAULT, fields.data, fields.tron, fields.gasLimit * fields.maxFee]);
  assert.deepEqual(signingDigest(read), signingDigest(fields), 'what is signed is the bytes that came');
  const good = '0x' + hex(fields);
  for (const [name, chainId, unsigned] of [['another chain', 84532, good], ['no chain', undefined, good], ['a chain as text', String(TRON_NILE_CHAIN_ID), good], ['bytes after', TRON_NILE_CHAIN_ID, good + '00'],
    ['cut', TRON_NILE_CHAIN_ID, good.slice(0, -2)], ['no prefix', TRON_NILE_CHAIN_ID, good.slice(2)], ['a memo', TRON_NILE_CHAIN_ID, good + '520161'], ['nothing', TRON_NILE_CHAIN_ID, null]] as const) {
    assert.equal(readUnsignedTron(chainId, unsigned), null, name);
  }
  assert.equal(readUnsigned(good), null);
  for (const bad of [null, [], 5, {}, { unsigned: good }, { ...body(fields), more: 1 }, { chainId: TRON_NILE_CHAIN_ID }]) assert.equal(readRequest(bad), null);
});

test('the policy signs the three calls of the vault, by its own key, for a short time and within the price, nothing else', () => {
  assert.deepEqual(shape(pay()), { shape: 'pay' });
  assert.deepEqual(shape(pay({ data: SAFE_PAUSE_CALL, gasLimit: TRON_PAUSE_ENERGY })), { shape: 'pause' });
  assert.deepEqual(shape(pay({ data: tronSkipCall(4n), gasLimit: TRON_SKIP_ENERGY })), { shape: 'cancel' });
  for (const [what, fields] of Object.entries(probeTronTransactions(TRON_NILE_CHAIN_ID, KEY.address, VAULT))) assert.deepEqual(shape(fields), { shape: what === 'pay' ? 'probe' : what });
  const cap = payoutGasCap({ id: 'tron-nile' }), top = { tip: 210n * SUN, maxFee: 210n * SUN };
  assert.deepEqual(shape(pay({ ...top, gasLimit: cap })), { shape: 'pay' });
  const zeroed = (index: number) => { const data = payCall(), at = 10 + index * 64; return data.slice(0, at) + '0'.repeat(64) + data.slice(at + 64); };
  for (const [refusal, name, fields] of [
    ['price', 'a payment over the ceiling', pay({ ...top, gasLimit: cap + 1n })], ['price', 'a pause over it', pay({ data: SAFE_PAUSE_CALL, ...top, gasLimit: TRON_PAUSE_ENERGY + 1n })],
    ['price', 'a skip over it', pay({ data: tronSkipCall(4n), ...top, gasLimit: TRON_SKIP_ENERGY + 1n })],
    ['recipient', 'the coin itself', pay({ to: '0x' + 'c'.repeat(40), data: transferCall(RECIPIENT, 5n) })], ['recipient', 'to the key', pay({ to: KEY.address })],
    ['arguments', 'from another account', pay({}, { owner: STRANGER })],
    ['deadline', 'an end too far away', pay({}, { expiration: BigInt(NOW) + TRON_TX_MS + 600_001n })],
    ['deadline', 'a payment that may wait too long', pay({ data: payCall(safePayDeadline(NOW) + 1200n) })],
    ['call', 'an order of the owners', pay({ data: selector('withdraw(address,uint256,uint256,uint256,bytes)') + pad(RECIPIENT) })], ['call', 'the pay of a Safe module', pay({ data: selector('pay(bytes32,bytes32,address,uint128,uint64)') + payCall().slice(74) })],
    ['call', 'a word more', pay({ data: payCall() + word(0n) })], ['call', 'a skip with more', pay({ data: tronSkipCall(4n) + word(0n) })], ['call', 'a pause with more', pay({ data: SAFE_PAUSE_CALL + '00' })],
    ['arguments', 'a number over 64 bits', pay({ data: payCall().slice(0, 10) + 'f'.repeat(64) + payCall().slice(74) })], ['arguments', 'a skip over 64 bits', pay({ data: tronSkipCall(4n).slice(0, 10) + 'f'.repeat(64) })],
    ...[1, 2, 3, 4].map(index => ['arguments', 'word ' + index + ' empty', pay({ data: zeroed(index) })] as const),
  ] as const) assert.deepEqual(shape(fields), { refusal }, name);
  assert.deepEqual(signingShape(NETWORKS, KEY.address, readRequest({ ...body(pay()), chainId: TRON_CHAIN_ID })!, NOW), { refusal: 'chain' }, 'a network of TRON that is not in the settings');
  // The fields of the two families never pass as each other's.
  assert.deepEqual(signingShape(NETWORKS, KEY.address, { ...pay(), type: 2, tron: undefined }, NOW), { refusal: 'chain' });
});

test('the ledger counts every TRON transaction by itself: each may get into a block and burn its own limit, whatever number it names', () => {
  const store = { read: () => null, write: () => {} }, ledger = new SigningLedger(KEY.address, store), network = NETWORKS.get(TRON_NILE_CHAIN_ID)!, fee = 13n * 10n ** 18n;
  const take = (fields: SweepTxFields, kind: 'pay' | 'pause' | 'cancel' | 'probe' = 'pay', at = NOW) => ledger.take(network, readRequest(body(fields))!, kind, at);
  const later = (ms: bigint) => pay({}, { timestamp: PART.timestamp + ms, expiration: PART.expiration + ms });
  assert.equal(take(pay()), null);
  assert.equal(take(pay()), null, 'the same bytes again are the same transaction');
  assert.deepEqual(ledger.use(TRON_NILE_CHAIN_ID, NOW), { feeWei: fee, transactions: 1 });
  assert.equal(take(later(1n)), null);
  assert.deepEqual(ledger.use(TRON_NILE_CHAIN_ID, NOW), { feeWei: 2n * fee, transactions: 2 });
  for (const ms of [2n, 3n, 4n]) assert.equal(take(later(ms)), null);
  assert.equal(take(later(5n)), 'transactions');
  for (const fields of Object.values(probeTronTransactions(TRON_NILE_CHAIN_ID, KEY.address, VAULT))) assert.equal(take(fields, 'probe'), null, 'one that ended long ago costs nothing');
  const pause = (ms: bigint) => ({ ...later(ms), data: SAFE_PAUSE_CALL, gasLimit: TRON_PAUSE_ENERGY });
  for (let i = 0; i < DAILY_PAUSES; i++) assert.equal(take(pause(BigInt(i)), 'pause'), null);
  assert.equal(take(pause(99n), 'pause'), 'pauses');
  assert.equal(take(later(6n), 'pay', NOW + DAY), null);
  const dear = pay({ gasLimit: 1_000_000n }, { expiration: PART.expiration + 7n });
  for (let i = 0n; i < 2n; i++) assert.equal(new SigningLedger(KEY.address, store).take(network, { ...dear, gasLimit: 1_000_000n + i * 1_000_001n }, 'pay', NOW), i ? 'fees' : null);
});

async function server(t: TestContext) {
  const lines: string[] = [], app = createSigningApp({ networks: NETWORKS, signer: KEY.signer, secret: SECRET, ledger: new SigningLedger(KEY.address, { read: () => null, write: () => {} }),
    now: () => NOW, log: line => lines.push(line) });
  await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { app.close(() => done()); app.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + (app.address() as AddressInfo).port;
  return { lines, client: (ceiling = 210n * SUN, address = KEY.address) => createSigningServerSigner(SECRET, { url, address }, { now: () => NOW, ceilings: new Map([[TRON_NILE_CHAIN_ID, ceiling]]) }) };
}

test('the own signing server signs a TRON payment for its client, passes the check and names what it signed', async t => {
  const s = await server(t), signer = s.client();
  assert.deepEqual(await signer.signTransaction(pay()), KEY.signer.sign(signingDigest(pay())));
  assert.match(s.lines[0], new RegExp(`^Payout signer: signed pay, chain id ${TRON_NILE_CHAIN_ID}, nonce 4, payout [0-9a-f]{16}, amount 10000000$`));
  assert.ok(s.lines[0].includes(payCall().slice(74, 90)));
  assert.deepEqual(signer.dailyUse!(TRON_NILE_CHAIN_ID), { feeWei: String(13n * 10n ** 18n), maxFeeWei: String(200n * 10n ** 18n), transactions: 1, maxTransactions: 5, at: NOW });
  await signer.probe(TRON_NILE_CHAIN_ID, [VAULT]);
  assert.deepEqual(s.lines.slice(1).map(line => line.split(' ')[3].replace(',', '')), ['probe', 'pause', 'cancel']);
  assert.equal(signer.dailyUse!(TRON_NILE_CHAIN_ID)!.transactions, 1);
  await assert.rejects(signer.signTransaction(pay({}, { owner: STRANGER })), refused('permission'));
  await assert.rejects(signer.probe(TRON_NILE_CHAIN_ID, ['0x' + 'e'.repeat(40)]), refused('permission'));
  await assert.rejects(s.client(211n * SUN).probe(TRON_NILE_CHAIN_ID, [VAULT]), refused('permission'), 'a ceiling below ours shows at the check');
  await assert.rejects(signer.probe(TRON_CHAIN_ID, [VAULT]), refused('permission'));
});

test('Turnkey is asked for a TRON transaction by its T... address and raw data; a packed answer and a bare signature are taken, only over our bytes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'royal-turnkey-tron-')), api = apiKeyPair(), fake = await new FakeTurnkey(api.publicKey, KEY.key).start();
  t.after(async () => { await fake.close(); rmSync(directory, { recursive: true, force: true }); });
  const signer = loadTurnkeyPayoutSigner(writeKeyFile(join(directory, 'key.json'), keyFileOf(api)), { organizationId: ORG, userId: USER, apiPublicKey: api.publicKey, signWith: KEY.address },
    { baseUrl: fake.url, timeoutMs: 3_000, pollMs: 5, ceilings: new Map([[TRON_NILE_CHAIN_ID, 210n * SUN]]) });
  const fields = pay(), ours = KEY.signer.sign(signingDigest(fields));
  const answer = (signed: string) => { fake.answers.sign = () => ({ status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', signed) }); };
  assert.deepEqual(await signer.signTransaction(fields), ours);
  assert.deepEqual(fake.calls[0].body.parameters, { signWith: tronAddress(KEY.address), unsignedTransaction: hex(fields), type: 'TRANSACTION_TYPE_TRON' });
  for (const [bare, v] of [[true, 0], [true, 27], [false, 27]] as const) { answer(fake.signTron(hex(fields), bare, KEY.key, v)); assert.deepEqual(await signer.signTransaction(fields), ours); }
  answer('0x' + fake.signTron(hex(fields)).toUpperCase());
  assert.deepEqual(await signer.signTransaction(fields), ours);
  for (const [name, signed] of [['another transaction', fake.signTron(hex(pay({ data: payCall(safePayDeadline(NOW), 11_000_000n) })))], ['another key', fake.signTron(hex(fields), false, wallet('stranger').key)],
    ['another key, bare', fake.signTron(hex(fields), true, wallet('stranger').key)], ['the signature of another transaction', fake.signTron(hex(pay({ nonce: 5n, data: payCall(undefined, undefined, 5n) })), true)],
    ['a wrong parity', fake.signTron(hex(fields), true, KEY.key, 4)], ['the bytes unsigned', hex(fields)], ['more after it', fake.signTron(hex(fields)) + '00']]) {
    answer(signed);
    await assert.rejects(signer.signTransaction(fields), refused('mismatch'), name);
  }
  for (const signed of ['', 'zz', '0x0']) { answer(signed); await assert.rejects(signer.signTransaction(fields), refused('answer')); }
  // The check: the three shapes of the vault, over long ago, each signed once in a round.
  fake.answers = {}; fake.calls = [];
  const proven = new Set<string>();
  await signer.probe(TRON_NILE_CHAIN_ID, [VAULT], proven);
  await signer.probe(TRON_NILE_CHAIN_ID, [VAULT], proven);
  const asked = fake.calls.filter(call => call.path.endsWith('sign_transaction')).map(call => readUnsignedTron(TRON_NILE_CHAIN_ID, '0x' + (call.body.parameters as { unsignedTransaction: string }).unsignedTransaction)!);
  assert.deepEqual(asked.map(f => [f.to, f.data]), [[VAULT, VAULT_PROBE_CALL], [VAULT, SAFE_PAUSE_CALL], [VAULT, tronSkipCall(PROBE_NONCE)]]);
  assert.ok(asked.every(f => f.tron!.expiration < BigInt(NOW - DAY)));
  // For the most the service may ever pay: a policy with a lower limit is found here and not at the first dear payout.
  assert.equal(asked[0].gasLimit * asked[0].maxFee, payoutGasCap({ id: 'tron-nile' }) * 210n * SUN);
  assert.deepEqual(fake.faults, []);
});
