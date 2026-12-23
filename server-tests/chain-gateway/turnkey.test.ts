import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { RLP } from '@ethereumjs/rlp';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ecrecover, publicToAddress } from '@ethereumjs/util';
import { checksumAddress } from '../../server/chain-gateway/address';
import { turnkeySettings, type ChainTurnkeySettings } from '../../server/chain-gateway/config';
import { rlpDecode, rlpEncode, type RlpDecoded } from '../../server/chain-gateway/rlp';
import { SignerFault, SignerUnavailable } from '../../server/chain-gateway/signer';
import { loadTurnkeyPayoutSigner, probeModuleTransaction, probePauseTransaction, probeTransaction, PROBE_NONCE, TURNKEY_REPEAT_MS, type TurnkeyKeyFileIo,
  type TurnkeyOptions } from '../../server/chain-gateway/turnkey';
import { MODULE_SELECTORS, SAFE_PAUSE_CALL, SAFE_PAUSE_GAS, SAFE_PROBE_CALL } from '../../server/chain-gateway/safe';
import { MAX_PAYOUT_GAS, signedRaw, signingDigest, transferCall, unsignedTransaction, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { ACTIVITY, activity, apiKeyPair, FakeTurnkey, keyFileOf, ORG, USER, walletKey, writeKeyFile, type Tamper } from './turnkey-fixture';

// The Turnkey payout signer against a local fake of the Turnkey API: stamps, body shapes, the two kinds of failure, and the check of
// every signed transaction it returns. Nothing here reaches Turnkey or a chain.

const directory = mkdtempSync(join(tmpdir(), 'royal-turnkey-'));
const API = apiKeyPair(), WALLET = walletKey();
const KEY_FILE = writeKeyFile(join(directory, 'api-key.json'), keyFileOf(API));
const SETTINGS: ChainTurnkeySettings = { organizationId: ORG, userId: USER, apiPublicKey: API.publicKey, signWith: WALLET.address };
const fake = await new FakeTurnkey(API.publicKey, WALLET.key).start();
after(async () => { await fake.close(); rmSync(directory, { recursive: true, force: true }); });

const ORDER = secp256k1.Point.CURVE().n;
const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e', PLAYER = '0x52908400098527886e0f7030069857d2e4169ee7';
const FIELDS: SweepTxFields = { type: 2, chainId: 84532n, nonce: 7n, tip: 1_000_000n, maxFee: 2_000_000_000n, gasLimit: 65_000n, to: USDC,
  data: transferCall(PLAYER, 12_340_000n) };
const make = (o: TurnkeyOptions = {}, settings = SETTINGS, path = KEY_FILE) =>
  loadTurnkeyPayoutSigner(path, settings, { baseUrl: fake.url, timeoutMs: 3_000, pollMs: 5, ...o });
/** Nothing secret in an error: neither the API key's private part nor its file path. */
const concealed = (error: unknown) => !inspect(error).includes(API.privateKey) && !inspect(error).includes(directory) && !String((error as Error).message).includes(API.privateKey);
const refused = (refusal: string) => (error: unknown) => {
  assert.ok(error instanceof SignerFault, String(error));
  assert.equal(error.refusal, refusal);
  assert.ok(concealed(error));
  return true;
};
const outage = (cause: string) => (error: unknown) => {
  assert.ok(error instanceof SignerUnavailable, String(error));
  assert.equal(error.outage, cause);
  assert.ok(concealed(error));
  return true;
};
const reset = () => { fake.answers = {}; fake.calls = []; fake.faults = []; };
const unsignedOf = (call: { body: Record<string, unknown> }) => String((call.body.parameters as Record<string, unknown>).unsignedTransaction);

test('the strict RLP decoder reads exactly what @ethereumjs/rlp encodes and refuses every other form', () => {
  const norm = (item: unknown): unknown => Array.isArray(item) ? item.map(norm) : Buffer.from(item as Uint8Array).toString('hex');
  const random = (depth: number): unknown => {
    const pick = Math.random();
    if (depth < 3 && pick < 0.3) return Array.from({ length: Math.floor(Math.random() * 5) }, () => random(depth + 1));
    const size = pick < 0.5 ? Math.floor(Math.random() * 3) : pick < 0.8 ? Math.floor(Math.random() * 60) : 55 + Math.floor(Math.random() * 300);
    return Uint8Array.from(randomBytes(size));
  };
  for (let i = 0; i < 500; i++) {
    const item = random(0), encoded = RLP.encode(item as never);
    const decoded = rlpDecode(encoded);
    assert.deepEqual(norm(decoded), norm(RLP.decode(encoded)));
    assert.deepEqual(Buffer.from(rlpEncode(decoded)), Buffer.from(encoded));
  }
  for (const bad of ['', '8105', 'b80161', 'b90038' + '61'.repeat(56), '8261', 'c3010203' + '00', 'c20102' + '03', 'c4c3010203' + '04', 'f80101',
    'c1', '83616263' + 'ff', 'b8', 'f9000101']) {
    assert.throws(() => rlpDecode(Buffer.from(bad, 'hex')), /RLP/, bad);
  }
  // Nesting deeper than any transaction is refused rather than recursing without end.
  assert.throws(() => rlpDecode(Buffer.from('c9c8c7c6c5c4c3c2c1c0', 'hex')), /too deep/);
});

test('the live probe of 17.12.2026 is our exact unsigned transaction, and its signed answer is accepted with its signature', async () => {
  const address = '0x5418F05Cbd096870270D9Bb4781Fecd9FAFccD3a';
  const unsigned = '02ea83014a34887fffffffffffffff8080825208945418f05cbd096870270d9bb4781fecd9fafccd3a8080c0';
  const signed = '02f86d83014a34887fffffffffffffff8080825208945418f05cbd096870270d9bb4781fecd9fafccd3a8080c001a0a2956be59e4ef01d961fa8e5ff52a339d3f5715464'
    + 'b7ebf833429bbdd5c4c5aba03f0e400b4a0004e450a1c8bae1e8b4de36fb5b2b508da12d53a6fee9730d16e5';
  const fields = probeTransaction(84532, address);
  assert.deepEqual(fields, { type: 2, chainId: 84532n, nonce: PROBE_NONCE, tip: 0n, maxFee: 0n, gasLimit: 21_000n, to: address.toLowerCase(), data: '0x' });
  assert.equal(PROBE_NONCE, 2n ** 63n - 1n);
  assert.equal(Buffer.from(unsignedTransaction(fields)).toString('hex'), unsigned);
  reset();
  fake.answers.sign = call => {
    assert.equal(unsignedOf(call), unsigned);
    assert.equal((call.body.parameters as Record<string, unknown>).signWith, address);
    return { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', signed) };
  };
  const signer = make({}, { ...SETTINGS, signWith: address.toLowerCase() });
  assert.deepEqual(await signer.probe(84532), { organizationName: 'Royal test', userName: 'payments' });
  const signature = await signer.signTransaction(fields);
  assert.deepEqual(signature, { yParity: 1, r: 0xa2956be59e4ef01d961fa8e5ff52a339d3f5715464b7ebf833429bbdd5c4c5abn,
    s: 0x3f0e400b4a0004e450a1c8bae1e8b4de36fb5b2b508da12d53a6fee9730d16e5n });
  assert.equal(signedRaw(fields, signature), '0x' + signed);
  assert.deepEqual(fake.calls.map(c => c.path), ['/public/v1/query/whoami', '/public/v1/submit/sign_transaction', '/public/v1/submit/sign_transaction']);
  assert.deepEqual(fake.faults, []);
});

test('a completed signature is checked and returned; every request carries a valid stamp over its exact body', async () => {
  reset();
  const signer = make();
  assert.equal(signer.kind, 'turnkey');
  assert.equal(signer.address, WALLET.address);
  assert.equal(signer.organizationId, ORG);
  assert.deepEqual(Object.keys(signer), ['address', 'kind', 'organizationId']);
  assert.ok(Object.isFrozen(signer));
  assert.equal(JSON.stringify({ signer }), '{"signer":"[turnkey signer]"}');
  assert.equal(inspect(signer), '[turnkey signer]');
  const signature = await signer.signTransaction(FIELDS);
  const pub = ecrecover(signingDigest(FIELDS), 27n + BigInt(signature.yParity), Buffer.from(signature.r.toString(16).padStart(64, '0'), 'hex'),
    Buffer.from(signature.s.toString(16).padStart(64, '0'), 'hex'));
  assert.equal('0x' + Buffer.from(publicToAddress(pub)).toString('hex'), WALLET.address);
  assert.ok(signature.s <= ORDER / 2n);
  const [call] = fake.calls;
  assert.equal(call.path, '/public/v1/submit/sign_transaction');
  assert.equal(unsignedOf(call), Buffer.from(unsignedTransaction(FIELDS)).toString('hex'));
  assert.equal((call.body.parameters as Record<string, unknown>).signWith, checksumAddress(WALLET.address));
  assert.deepEqual(fake.faults, []);
  // The probe: whoami, then a transfer of nothing to the signer itself at nonce 2^63-1 with zero fees on the given chain.
  reset();
  assert.deepEqual(await signer.probe(11155111), { organizationName: 'Royal test', userName: 'payments' });
  assert.deepEqual(fake.calls.map(c => c.path), ['/public/v1/query/whoami', '/public/v1/submit/sign_transaction']);
  assert.deepEqual(fake.calls[0].body, { organizationId: ORG });
  const probe = RLP.decode(Buffer.from(unsignedOf(fake.calls[1]), 'hex').subarray(1)) as Uint8Array[];
  const n = (b: Uint8Array) => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
  assert.deepEqual([n(probe[0]), n(probe[1]), n(probe[2]), n(probe[3]), n(probe[4]), '0x' + Buffer.from(probe[5]).toString('hex'), n(probe[6]), probe[7].length],
    [11155111n, 2n ** 63n - 1n, 0n, 0n, 21_000n, WALLET.address, 0n, 0]);
  assert.deepEqual(fake.faults, []);
  // Safe mode: first the module's pay call with zero arguments, then its pause() exactly as the emergency pause sends it, then the
  // self-transfer, all at nonce 2^63-1 with zero fees.
  reset();
  const module = '0x' + 'ab'.repeat(20);
  assert.deepEqual(await signer.probe(84532, [module]), { organizationName: 'Royal test', userName: 'payments' });
  assert.deepEqual(fake.calls.map(c => c.path), ['/public/v1/query/whoami', '/public/v1/submit/sign_transaction', '/public/v1/submit/sign_transaction',
    '/public/v1/submit/sign_transaction']);
  const fields = (call: number) => RLP.decode(Buffer.from(unsignedOf(fake.calls[call]), 'hex').subarray(1)) as Uint8Array[];
  const pay = fields(1), pause = fields(2), self = fields(3);
  assert.equal(SAFE_PAUSE_CALL, MODULE_SELECTORS.pause);
  assert.equal(SAFE_PAUSE_CALL, '0x8456cb59');
  assert.deepEqual([n(pause[0]), n(pause[1]), n(pause[2]), n(pause[3]), n(pause[4]), '0x' + Buffer.from(pause[5]).toString('hex'), n(pause[6]),
    '0x' + Buffer.from(pause[7]).toString('hex')], [84532n, 2n ** 63n - 1n, 0n, 0n, SAFE_PAUSE_GAS, module, 0n, '0x8456cb59']);
  assert.deepEqual(probePauseTransaction(84532, module), { type: 2, chainId: 84532n, nonce: PROBE_NONCE, tip: 0n, maxFee: 0n,
    gasLimit: SAFE_PAUSE_GAS, to: module, data: '0x8456cb59' });
  assert.deepEqual([n(pay[0]), n(pay[1]), n(pay[2]), n(pay[3]), n(pay[4]), '0x' + Buffer.from(pay[5]).toString('hex'), n(pay[6]),
    '0x' + Buffer.from(pay[7]).toString('hex')], [84532n, 2n ** 63n - 1n, 0n, 0n, BigInt(MAX_PAYOUT_GAS), module, 0n, SAFE_PROBE_CALL]);
  assert.deepEqual(probeModuleTransaction(84532, module), { type: 2, chainId: 84532n, nonce: PROBE_NONCE, tip: 0n, maxFee: 0n,
    gasLimit: BigInt(MAX_PAYOUT_GAS), to: module, data: SAFE_PROBE_CALL });
  assert.deepEqual([n(self[0]), n(self[1]), n(self[2]), n(self[3]), n(self[4]), '0x' + Buffer.from(self[5]).toString('hex'), n(self[6]), self[7].length],
    [84532n, 2n ** 63n - 1n, 0n, 0n, 21_000n, WALLET.address, 0n, 0]);
  assert.deepEqual(fake.faults, []);
  // A module that is not a lower-case address is refused before any request.
  for (const wrong of ['0x' + 'AB'.repeat(20), '0x1234', 'module']) {
    reset();
    await assert.rejects(signer.probe(84532, [wrong]), (error: unknown) => error instanceof SignerFault && error.refusal === 'request');
    assert.deepEqual(fake.calls, []);
  }
});

test('a pending activity is polled with get_activity until it completes; one still pending at the deadline is an outage', async () => {
  for (const first of ['ACTIVITY_STATUS_PENDING', 'ACTIVITY_STATUS_CREATED']) {
    reset();
    let polls = 0, unsigned = '';
    fake.answers.sign = call => { unsigned = unsignedOf(call); return { status: 200, body: activity(first) }; };
    fake.answers.poll = call => {
      assert.deepEqual(call.body, { organizationId: ORG, activityId: ACTIVITY });
      return { status: 200, body: ++polls < 3 ? activity('ACTIVITY_STATUS_PENDING') : activity('ACTIVITY_STATUS_COMPLETED', fake.sign(unsigned)) };
    };
    const signature = await make().signTransaction(FIELDS);
    assert.ok(signature.r > 0n);
    assert.equal(polls, 3);
    assert.deepEqual(fake.faults, []);
  }
  reset();
  fake.answers.sign = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING') });
  fake.answers.poll = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING') });
  await assert.rejects(make({ timeoutMs: 120, pollMs: 20 }).signTransaction(FIELDS), outage('pending'));
  // A poll that answers for another activity is refused.
  reset();
  fake.answers.sign = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING') });
  fake.answers.poll = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING', undefined, '00000000-0000-4000-8000-000000000000') });
  await assert.rejects(make().signTransaction(FIELDS), refused('answer'));
});

test('FAILED, REJECTED and CONSENSUS_NEEDED are refusals, at once or after a poll', async () => {
  for (const [status, refusal] of [['ACTIVITY_STATUS_FAILED', 'failed'], ['ACTIVITY_STATUS_REJECTED', 'rejected'],
    ['ACTIVITY_STATUS_CONSENSUS_NEEDED', 'consensus']] as const) {
    reset();
    fake.answers.sign = () => ({ status: 200, body: activity(status) });
    await assert.rejects(make().signTransaction(FIELDS), refused(refusal));
    reset();
    fake.answers.sign = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING') });
    fake.answers.poll = () => ({ status: 200, body: activity(status) });
    await assert.rejects(make().signTransaction(FIELDS), refused(refusal));
  }
});

test('a 429 tells a used up quota of signatures from a limit of requests; a body that cannot be read is the limit', async () => {
  // The first text is Turnkey's own answer on 18.12.2026 (its turnkeyErrorCode was empty); the others are of its docs.
  const used = 'Resource exhausted: Signing is disabled because your organization is over its allotted quota. Please upgrade to a paid plan, or reach out to the '
    + 'Turnkey team (help@turnkey.com) for more information.';
  for (const [body, cause] of [[{ code: 8, message: used, details: [], turnkeyErrorCode: '' }, 'quota'],
    [{ message: 'this organization cannot execute activities because it is over its allotted quota.' }, 'quota'],
    [{ code: 8, message: 'other words', turnkeyErrorCode: 'SIGNING_QUOTA_EXCEEDED' }, 'quota'],
    [{ code: 8, message: 'Too many requests in a short period of time. Please wait a few minutes and try again.' }, 'busy'],
    [{ code: 8, message: 'Resource exhausted; please wait a minute and try again.' }, 'busy'], [{ message: { text: used } }, 'busy'], [[used], 'busy'],
    [{ message: used + 'x'.repeat(100_000) }, 'busy']] as const) {
    reset();
    fake.answers.sign = () => ({ status: 429, body });
    await assert.rejects(make().signTransaction(FIELDS), outage(cause), JSON.stringify(body).slice(0, 80));
    await assert.rejects(make().probe(84532), outage(cause));
  }
  // Only a 429 is read for it: a refusal that speaks of a quota stays a refusal.
  reset();
  fake.answers.sign = () => ({ status: 403, body: { message: used } });
  await assert.rejects(make().signTransaction(FIELDS), refused('permission'));
});

test('a signature whose answer never came is asked for with the same request, so Turnkey makes and counts it once; a known outcome never is', async () => {
  reset();
  // Turnkey's rule (its docs, "Idempotency"): an equal body is the activity it already has, another timestamp makes a new one.
  const made = new Map<string, string>();
  let silent = true, ready = false, at = Date.now();
  fake.answers.sign = call => {
    const key = JSON.stringify(call.body);
    if (!made.has(key)) made.set(key, fake.sign(unsignedOf(call)));
    return silent ? { status: 200, hang: true } : { status: 200, body: ready ? activity('ACTIVITY_STATUS_COMPLETED', made.get(key)) : activity('ACTIVITY_STATUS_PENDING') };
  };
  fake.answers.poll = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING') });
  const signer = make({ timeoutMs: 150, now: () => at });
  await assert.rejects(signer.signTransaction(FIELDS), outage('timeout'));
  at += 10 * 60_000; silent = false;
  await assert.rejects(signer.signTransaction(FIELDS), outage('pending'));
  assert.equal(made.size, 1);
  // Another transaction is another request, and the first one is still remembered.
  await assert.rejects(signer.signTransaction({ ...FIELDS, nonce: 8n }), outage('pending'));
  assert.equal(made.size, 2);
  at += 10 * 60_000; ready = true;
  await signer.signTransaction(FIELDS);
  assert.equal(made.size, 2, 'the signature already made is taken');
  await signer.signTransaction(FIELDS);
  assert.equal(made.size, 3, 'after an answer the next request is a new one');
  // Turnkey takes a timestamp up to an hour old and five minutes ahead: an old request, or one before a clock was set back, is not repeated.
  for (const move of [TURNKEY_REPEAT_MS, -60_000]) {
    ready = false; at += 120_000;
    const count = made.size;
    await assert.rejects(signer.signTransaction(FIELDS), outage('pending'));
    assert.equal(made.size, count + 1);
    at += move; ready = true;
    await signer.signTransaction(FIELDS);
    assert.equal(made.size, count + 2, String(move));
  }
  // A refusal is final, and a 429 of the submission took nothing: the next request is a new one. A broken answer is asked for again.
  at += 120_000;
  for (const [answer, check, same] of [[{ status: 403 }, refused('permission'), false], [{ status: 429, body: {} }, outage('busy'), false],
    [{ status: 502 }, outage('server'), true], [{ status: 200, raw: '<html>', contentType: 'text/html' }, outage('network'), true]] as const) {
    const stamps: unknown[] = [];
    fake.answers.sign = call => { stamps.push(call.body.timestampMs); return stamps.length === 1 ? answer : { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', fake.sign(unsignedOf(call))) }; };
    await assert.rejects(signer.signTransaction(FIELDS), check);
    at += 1000;
    await signer.signTransaction(FIELDS);
    assert.equal(stamps[0] === stamps[1], same, JSON.stringify(answer));
    at += 1000;
  }
});

test('the probe leaves out what its round has already signed and keeps what passed before a fault', async () => {
  reset();
  const module = '0x' + 'ab'.repeat(20), signer = make(), proven = new Set<string>();
  const asked = () => fake.calls.filter(c => c.path.endsWith('sign_transaction')).map(unsignedOf);
  const shapes = [probeModuleTransaction(84532, module), probePauseTransaction(84532, module), probeTransaction(84532, WALLET.address)]
    .map(t => Buffer.from(unsignedTransaction(t)).toString('hex'));
  fake.answers.sign = call => unsignedOf(call) === shapes[1] ? { status: 503 } : { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', fake.sign(unsignedOf(call))) };
  await assert.rejects(signer.probe(84532, [module], proven), outage('server'));
  assert.deepEqual(asked(), shapes.slice(0, 2));
  reset();
  assert.deepEqual(await signer.probe(84532, [module], proven), { organizationName: 'Royal test', userName: 'payments' });
  assert.deepEqual(asked(), shapes.slice(1), 'the pay call is not signed again');
  reset();
  await signer.probe(84532, [module], proven);
  assert.deepEqual(fake.calls.map(c => c.path), ['/public/v1/query/whoami'], 'a full round costs no signature, the identity is still asked');
  await signer.probe(11155111, [module], proven);
  assert.equal(asked().length, 3, 'another chain id has signatures of its own');
  await signer.probe(84532, [module]);
  assert.equal(asked().length, 6, 'without a round every one is signed');
  assert.deepEqual(fake.faults, []);
});

test('HTTP answers: 401, 403, 404 and other 4xx refuse; 429, 425, 408 and 5xx are outages, whatever their body; a redirect is never followed', async () => {
  // A redirect is refused by fetch itself (redirect: 'error'), like a broken connection: an outage, asked again later. 408 (a timeout on
  // the way) and 425 (too early) are temporary like 429; another 2xx is not Turnkey's answer.
  for (const [status, check] of [[401, refused('credentials')], [403, refused('permission')], [404, refused('not-found')], [400, refused('request')],
    [409, refused('request')], [429, outage('busy')], [425, outage('busy')], [408, outage('timeout')], [500, outage('server')], [503, outage('server')],
    [302, outage('network')], [204, outage('network')]] as const) {
    reset();
    const body = status === 401 ? { code: 16, message: 'no user credentials found in organization with that public key', turnkeyErrorCode: 'PUBLIC_KEY_NOT_FOUND' }
      : status === 403 ? { message: "You don't have sufficient permissions to take this action." } : { message: 'x'.repeat(100_000) };
    fake.answers.sign = () => ({ status, body });
    fake.answers.whoami = () => ({ status, body });
    await assert.rejects(make().signTransaction(FIELDS), check, String(status));
    await assert.rejects(make().probe(84532), check, String(status) + ' whoami');
  }
});

test('no answer in time and no connection are outages', async () => {
  reset();
  fake.answers.sign = () => ({ status: 200, hang: true });
  const started = performance.now();
  await assert.rejects(make({ timeoutMs: 150 }).signTransaction(FIELDS), outage('timeout'));
  assert.ok(performance.now() - started < 2_000);
  // A port nobody listens on.
  const closed = createServer();
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = (closed.address() as { port: number }).port;
  await new Promise(resolve => closed.close(resolve));
  await assert.rejects(make({ baseUrl: 'http://127.0.0.1:' + port }).signTransaction(FIELDS), outage('network'));
  await assert.rejects(make({ baseUrl: 'http://127.0.0.1:' + port }).probe(84532), outage('network'));
});

test('a 200 that is not JSON is an outage, never a refusal: a captive portal or proxy page, an empty body, another content type, a body too large', async () => {
  const big = { ...activity('ACTIVITY_STATUS_PENDING'), pad: 'x'.repeat(70 * 1024) };
  const portal = '<html><body>Sign in to the hotel network</body></html>';
  const answers: { raw?: string; body?: unknown; chunked?: boolean; contentType?: string | null }[] = [
    { raw: portal, contentType: 'text/html; charset=utf-8' }, { raw: '', contentType: null }, { raw: '' }, { raw: '   ' }, { raw: 'not json' },
    { body: activity('ACTIVITY_STATUS_COMPLETED', 'ff'), contentType: 'text/plain' }, { body: activity('ACTIVITY_STATUS_PENDING'), contentType: null },
    { raw: portal, contentType: 'application/jsonp' }, { body: big }, { body: big, chunked: true },
  ];
  for (const answer of answers) {
    const label = JSON.stringify(answer).slice(0, 80);
    reset();
    fake.answers.sign = () => ({ status: 200, ...answer });
    await assert.rejects(make().signTransaction(FIELDS), outage('network'), label + ' sign');
    reset();
    fake.answers.whoami = () => ({ status: 200, ...answer });
    await assert.rejects(make().probe(84532), outage('network'), label + ' whoami');
    assert.equal(fake.calls.length, 1, 'no probe signature after whoami failed');
    // The same while a pending activity is polled.
    reset();
    fake.answers.sign = () => ({ status: 200, body: activity('ACTIVITY_STATUS_PENDING') });
    fake.answers.poll = () => ({ status: 200, ...answer });
    await assert.rejects(make().signTransaction(FIELDS), outage('network'), label + ' poll');
  }
  // JSON with its parameters is Turnkey's content type; parsed JSON of a wrong shape is still refused.
  reset();
  fake.answers.sign = call => ({ status: 200, contentType: 'application/json; charset=utf-8',
    body: activity('ACTIVITY_STATUS_COMPLETED', fake.sign(unsignedOf(call))) });
  assert.ok((await make().signTransaction(FIELDS)).r > 0n);
  reset();
  fake.answers.sign = () => ({ status: 200, contentType: 'application/json; charset=utf-8', body: { activity: null } });
  await assert.rejects(make().signTransaction(FIELDS), refused('answer'));
  assert.deepEqual(fake.faults, []);
});

test('an answer of another shape is refused', async () => {
  const bodies: { raw?: string; body?: unknown; chunked?: boolean }[] = [
    { raw: 'null' }, { raw: '7' }, { body: [] }, { body: { activity: null } },
    { body: activity('ACTIVITY_STATUS_UNKNOWN') }, { body: activity('ACTIVITY_STATUS_COMPLETED') },
    { body: activity('ACTIVITY_STATUS_COMPLETED', 'zz') }, { body: activity('ACTIVITY_STATUS_COMPLETED', '02') },
    { body: { activity: { ...activity('ACTIVITY_STATUS_PENDING').activity, type: 'ACTIVITY_TYPE_SIGN_TRANSACTION' } } },
    { body: { activity: { ...activity('ACTIVITY_STATUS_PENDING').activity, id: 'not-an-id' } } },
    { body: activity('ACTIVITY_STATUS_PENDING', undefined, ACTIVITY, { organizationId: '11111111-2222-4333-8444-555555555555' }) },
    { body: { activity: { ...activity('ACTIVITY_STATUS_COMPLETED').activity, result: { signTransactionResult: { signedTransaction: 7 } } } } },
  ];
  for (const answer of bodies) {
    reset();
    fake.answers.sign = () => ({ status: 200, ...answer });
    await assert.rejects(make().signTransaction(FIELDS), (error: unknown) =>
      error instanceof SignerFault && (error.refusal === 'answer' || error.refusal === 'mismatch') && concealed(error), JSON.stringify(answer).slice(0, 80));
  }
  // A whoami of another shape, organization or user.
  for (const [body, refusal] of [[{ organizationId: ORG }, 'answer'], [[], 'answer'],
    [{ organizationId: ORG, organizationName: 'Royal test', userId: '11111111-2222-4333-8444-555555555555', username: 'other' }, 'identity'],
    [{ organizationId: '11111111-2222-4333-8444-555555555555', organizationName: 'Other', userId: USER, username: 'payments' }, 'identity'],
    // A name never decides: another user without names is still another user.
    [{ organizationId: ORG, organizationName: '', userId: '11111111-2222-4333-8444-555555555555' }, 'identity']] as const) {
    reset();
    fake.answers.whoami = () => ({ status: 200, body });
    await assert.rejects(make().probe(84532), refused(refusal));
    assert.equal(fake.calls.length, 1, 'no probe signature after a failed whoami');
  }
  // Names are kept for the cabinet without control characters, at most 100 characters.
  reset();
  fake.answers.whoami = () => ({ status: 200, body: { organizationId: ORG, organizationName: 'Royal\ntest' + 'x'.repeat(200), userId: USER, username: 'pay\u0007ments' } });
  const names = await make().probe(84532);
  assert.equal(names.organizationName, 'Royal test' + 'x'.repeat(90));
  assert.equal(names.userName, 'pay ments');
});

test('names Turnkey gives are never a reason to refuse: an empty, blank, missing or overlong name is shown as a placeholder or cut', async () => {
  for (const [organizationName, username, expected] of [
    ['', '', ['без названия', 'без названия']], [' \n\u0007 ', undefined, ['без названия', 'без названия']], [7, null, ['без названия', 'без названия']],
    ['R'.repeat(5000), 'p'.repeat(1001), ['R'.repeat(100), 'p'.repeat(100)]], ['\tRoyal test ', 'payments', ['Royal test', 'payments']],
  ] as const) {
    reset();
    fake.answers.whoami = () => ({ status: 200, body: { organizationId: ORG, organizationName, userId: USER, ...(username === undefined ? {} : { username }) } });
    const names = await make().probe(84532);
    assert.deepEqual([names.organizationName, names.userName], expected, JSON.stringify(organizationName).slice(0, 40));
    assert.deepEqual(fake.calls.map(c => c.path), ['/public/v1/query/whoami', '/public/v1/submit/sign_transaction'], 'the probe signature follows');
    assert.deepEqual(fake.faults, []);
  }
});

test('a high-S signature of our transaction by the casino wallet is taken in its low-S form; the returned bytes are compared as signed', async () => {
  reset();
  let high = '', low = '';
  fake.answers.sign = call => {
    high = fake.sign(unsignedOf(call), undefined, undefined, true);
    low = fake.sign(unsignedOf(call));
    return { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', high) };
  };
  const signature = await make().signTransaction(FIELDS);
  const items = (hex: string) => RLP.decode(Buffer.from(hex, 'hex').subarray(1)) as Uint8Array[];
  const n = (b: Uint8Array) => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
  const [h, l] = [items(high), items(low)];
  assert.ok(n(h[11]) > ORDER / 2n, 'the fake answered the high-S twin');
  assert.deepEqual(signature, { yParity: Number(n(l[9])), r: n(l[10]), s: n(l[11]) }, 'the low-S form is returned');
  assert.equal(n(h[11]), ORDER - signature.s);
  assert.notEqual(Number(n(h[9])), signature.yParity);
  // What is sent is the low-S transaction, which recovers to the casino wallet.
  assert.equal(signedRaw(FIELDS, signature), '0x' + low);
  const pub = ecrecover(signingDigest(FIELDS), 27n + BigInt(signature.yParity), Buffer.from(signature.r.toString(16).padStart(64, '0'), 'hex'),
    Buffer.from(signature.s.toString(16).padStart(64, '0'), 'hex'));
  assert.equal('0x' + Buffer.from(publicToAddress(pub)).toString('hex'), WALLET.address);
  // The probe takes a high-S answer the same way.
  reset();
  fake.answers.sign = call => ({ status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', fake.sign(unsignedOf(call), undefined, undefined, true)) });
  assert.deepEqual(await make().probe(84532), { organizationName: 'Royal test', userName: 'payments' });
  // The low S with the yParity of the high-S answer recovers to another key: refused.
  reset();
  fake.answers.sign = call => {
    const it = items(fake.sign(unsignedOf(call), undefined, undefined, true));
    const lowOf = items(fake.sign(unsignedOf(call)));
    return { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', '02' + Buffer.from(RLP.encode([...it.slice(0, 10), it[10], lowOf[11]] as never)).toString('hex')) };
  };
  await assert.rejects(make().signTransaction(FIELDS), refused('mismatch'));
  assert.deepEqual(fake.faults, []);
});

test('a signed transaction is accepted only when it is exactly ours, by the casino wallet', async () => {
  const set = (k: number, value: Uint8Array | bigint): Tamper => items => items.map((item, i) => i === k ? value : item);
  const other = walletKey();
  const cases: { label: string; tamper?: Tamper; key?: Uint8Array; highS?: boolean; extra?: Uint8Array; edit?: (hex: string) => string }[] = [
    { label: 'chain id', tamper: set(0, 8453n) }, { label: 'nonce', tamper: set(1, 8n) }, { label: 'tip', tamper: set(2, 2n) },
    { label: 'max fee', tamper: set(3, 3n) }, { label: 'gas', tamper: set(4, 65_001n) },
    { label: 'to', tamper: set(5, Buffer.from(PLAYER.slice(2), 'hex')) }, { label: 'value', tamper: set(6, 1n) },
    { label: 'data', tamper: set(7, Buffer.from(transferCall(other.address, 12_340_000n).slice(2), 'hex')) },
    { label: 'access list', tamper: items => items.map((item, i) => i === 8 ? [[Buffer.alloc(20), []]] as never : item) },
    { label: 'wrong signer', key: other.key }, { label: 'high S of another key', key: other.key, highS: true },
    { label: 'high S of other fields', tamper: set(1, 8n), highS: true }, { label: 'extra item', extra: Uint8Array.of(1) },
    { label: 'trailing byte', edit: hex => hex + '00' }, { label: 'legacy type', edit: hex => '01' + hex.slice(2) },
    { label: 'no type', edit: hex => hex.slice(2) }, { label: 'cut', edit: hex => hex.slice(0, -2) },
  ];
  for (const c of cases) {
    reset();
    fake.answers.sign = call => {
      const signed = fake.sign(unsignedOf(call), c.tamper, c.key, c.highS, c.extra);
      return { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', c.edit ? c.edit(signed) : signed) };
    };
    await assert.rejects(make().signTransaction(FIELDS), (error: unknown) =>
      error instanceof SignerFault && (error.refusal === 'mismatch' || error.refusal === 'answer') && concealed(error), c.label);
  }
  // The signature fields themselves: yParity other than 0 or 1, r or s zero or with a leading zero byte.
  for (const k of [9, 10, 11]) {
    for (const value of [k === 9 ? 2n : 0n, Uint8Array.of(0, 1)]) {
      reset();
      fake.answers.sign = call => {
        const signed = Buffer.from(fake.sign(unsignedOf(call)), 'hex');
        const items = RLP.decode(signed.subarray(1)) as Uint8Array[];
        items[k] = value as never;
        return { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', '02' + Buffer.from(RLP.encode(items as never)).toString('hex')) };
      };
      await assert.rejects(make().signTransaction(FIELDS), refused('mismatch'), `item ${k}`);
    }
  }
  // A signature of the probe is never accepted for a payout, nor a type 0 transaction asked for.
  reset();
  fake.answers.sign = () => ({ status: 200, body: activity('ACTIVITY_STATUS_COMPLETED',
    fake.sign(Buffer.from(unsignedTransaction(probeTransaction(84532, WALLET.address))).toString('hex'))) });
  await assert.rejects(make().signTransaction(FIELDS), refused('mismatch'));
  reset();
  await assert.rejects(make().signTransaction({ ...FIELDS, type: 0 }), refused('request'));
  assert.equal(fake.calls.length, 0);
  // With 0x in front the same bytes are accepted.
  reset();
  fake.answers.sign = call => ({ status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', '0x' + fake.sign(unsignedOf(call))) });
  assert.ok((await make().signTransaction(FIELDS)).r > 0n);
});

test('the API key file: owner-only, exactly Turnkey\'s shape, a valid P-256 key matching the file and the settings; nothing of it in errors', () => {
  const pair = apiKeyPair(), settings = { ...SETTINGS, apiPublicKey: pair.publicKey };
  const file = (name: string, content: string | Record<string, unknown>, mode = 0o600) => writeKeyFile(join(directory, name), content, mode);
  const load = (path: string, s = settings) => loadTurnkeyPayoutSigner(path, s, { baseUrl: fake.url });
  const fails = (path: string, text: string, s = settings) => assert.throws(() => load(path, s), (error: Error) => {
    assert.equal(error.message, text);
    assert.ok(!inspect(error).includes(pair.privateKey) && !error.message.includes(directory), 'concealed');
    return true;
  }, path);
  assert.equal(load(file('good.json', keyFileOf(pair))).address, WALLET.address);
  // The labels are optional; the two keys are not; a byte-order mark and spaces are allowed.
  assert.equal(load(file('bare.json', { publicKey: pair.publicKey, privateKey: pair.privateKey })).kind, 'turnkey');
  assert.equal(load(file('bom.json', '﻿ \n' + JSON.stringify({ privateKey: pair.privateKey.toUpperCase(), publicKey: pair.publicKey.toUpperCase() }) + '\n')).kind, 'turnkey');
  fails(file('open.json', keyFileOf(pair), 0o644), 'TURNKEY_API_KEY_FILE must be readable by the service only');
  fails(file('group.json', keyFileOf(pair), 0o640), 'TURNKEY_API_KEY_FILE must be readable by the service only');
  fails(join(directory, 'missing.json'), 'TURNKEY_API_KEY_FILE not found');
  mkdirSync(join(directory, 'folder'), { recursive: true });
  fails(join(directory, 'folder'), 'TURNKEY_API_KEY_FILE is not a regular file');
  fails(file('large.json', { ...keyFileOf(pair), apiKeyName: 'x'.repeat(5000) }), 'TURNKEY_API_KEY_FILE is too large');
  const invalid = 'Invalid TURNKEY_API_KEY_FILE';
  for (const [name, content] of [
    ['extra', { ...keyFileOf(pair), curve: 'P256' }], ['no-private', { publicKey: pair.publicKey }], ['no-public', { privateKey: pair.privateKey }],
    ['short', { ...keyFileOf(pair), privateKey: pair.privateKey.slice(2) }], ['long', { ...keyFileOf(pair), privateKey: pair.privateKey + '00' }],
    ['prefix', { ...keyFileOf(pair), privateKey: '0x' + pair.privateKey.slice(2) }], ['not-hex', { ...keyFileOf(pair), privateKey: 'g' + pair.privateKey.slice(1) }],
    ['number', { ...keyFileOf(pair), apiKeyName: 7 }], ['array', [keyFileOf(pair)]], ['empty', {}], ['zero', { ...keyFileOf(pair), privateKey: '0'.repeat(64) }],
    ['order', { ...keyFileOf(pair), privateKey: 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551' }],
    ['above', { ...keyFileOf(pair), privateKey: 'f'.repeat(64) }], ['other-public', { ...keyFileOf(pair), publicKey: API.publicKey }],
    ['uncompressed', { ...keyFileOf(pair), publicKey: '04' + pair.publicKey.slice(2) }],
    ['duplicate', `{"publicKey":"${pair.publicKey}","privateKey":"${pair.privateKey}","privateKey":"${pair.privateKey}"}`],
    ['trailing', JSON.stringify(keyFileOf(pair)) + 'x'], ['two', JSON.stringify(keyFileOf(pair)) + JSON.stringify(keyFileOf(pair))],
    ['comma', JSON.stringify(keyFileOf(pair)).replace(/}$/, ',}')], ['escape', `{"publicKey":"${pair.publicKey}","privateKey":"\\u0030${pair.privateKey.slice(1)}"}`],
    ['plain', pair.privateKey], ['broken', '{"publicKey":"' + pair.publicKey],
  ] as const) fails(file(name + '.json', content as never), invalid);
  // The file's key and the settings' key must be the same.
  fails(file('settings.json', keyFileOf(pair)), 'TURNKEY_API_KEY_FILE does not match turnkey.apiPublicKey', { ...settings, apiPublicKey: API.publicKey });
  // The bytes read are zeroed, whatever the outcome.
  for (const content of [JSON.stringify(keyFileOf(pair)), JSON.stringify({ ...keyFileOf(pair), extra: 1 })]) {
    let read: Buffer | undefined;
    const io: TurnkeyKeyFileIo = { openSync: () => 3, closeSync: () => {}, fstatSync: () => ({ mode: 0o100600, size: content.length, isFile: () => true }),
      readFileSync: () => (read = Buffer.from(content)) };
    try { loadTurnkeyPayoutSigner('/key', settings, {}, io); } catch { /* the second is refused */ }
    assert.ok(read && read.every(byte => byte === 0), 'zeroed');
  }
  // Settings and addresses are checked before the file is read.
  assert.throws(() => load(KEY_FILE, { ...settings, organizationId: 'not-a-uuid' }), /^Error: Invalid turnkey settings$/);
  assert.throws(() => loadTurnkeyPayoutSigner(KEY_FILE, SETTINGS, { baseUrl: 'https://api.example.com' }), /Invalid Turnkey address/);
  assert.throws(() => loadTurnkeyPayoutSigner(KEY_FILE, SETTINGS, { timeoutMs: 0 }), /Invalid Turnkey timeouts/);
  assert.equal(loadTurnkeyPayoutSigner(KEY_FILE, SETTINGS).kind, 'turnkey', 'the default address is Turnkey\'s, and nothing is asked at load');
});

test('the turnkey settings: exactly four values, Turnkey\'s identifiers in lower case, the signing wallet as an address', () => {
  const good = { organizationId: ORG, userId: USER, apiPublicKey: API.publicKey, signWith: checksumAddress(WALLET.address) };
  assert.deepEqual(turnkeySettings(good), { ...good, signWith: WALLET.address });
  assert.deepEqual(turnkeySettings({ ...good, signWith: WALLET.address }).signWith, WALLET.address);
  for (const [bad, text] of [
    [{ ...good, apiKeyFile: '/x' }, /exactly apiPublicKey, organizationId, signWith and userId/], [{ organizationId: ORG }, /exactly/], [null, /exactly/], [[good], /exactly/],
    [{ ...good, organizationId: ORG.toUpperCase() }, /turnkey\.organizationId/], [{ ...good, userId: 'user' }, /turnkey\.userId/],
    [{ ...good, apiPublicKey: '04' + API.publicKey.slice(2) }, /turnkey\.apiPublicKey/], [{ ...good, apiPublicKey: API.publicKey.toUpperCase() }, /turnkey\.apiPublicKey/],
    [{ ...good, signWith: '0x' + '0'.repeat(40) }, /turnkey\.signWith/], [{ ...good, signWith: 'wallet' }, /turnkey\.signWith/],
    [{ ...good, signWith: '0x' + checksumAddress(WALLET.address).slice(2).split('').map(c => /[a-f]/.test(c) ? c.toUpperCase() : /[A-F]/.test(c) ? c.toLowerCase() : c).join('') }, /turnkey\.signWith/],
  ] as const) assert.throws(() => turnkeySettings(bad), text, JSON.stringify(bad));
});

// Only for the type checker: the decoder's item type is the encoder's input.
export const roundTrip = (item: RlpDecoded) => rlpEncode(item);
