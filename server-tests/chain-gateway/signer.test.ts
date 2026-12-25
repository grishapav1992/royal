import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ecrecover, privateToAddress, publicToAddress, setLengthLeft } from '@ethereumjs/util';
import { SignerFault, createGasSigner, createTreasurySigner, gasKeyFileAddress, loadGasSigner, loadTreasurySigner, treasuryKeyFileAddress } from '../../server/chain-gateway/signer';
import { readTronAddress } from '../../server/chain-gateway/tron';
import { constants as FS } from 'node:fs';
import { keccak256 } from '../../server/chain-gateway/keccak';
import type { ChainGatewayConfig, ChainNetwork, ChainSweepSettings } from '../../server/chain-gateway/config';
import type { ChainDepositStore } from '../../server/chain-gateway/deposits';
import type { PostgresDatabase } from '../../server/database';
import { createChainSweeper } from '../../server/payments/runtime';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const N = secp256k1.Point.CURVE().n;
const KEY_HEX = '4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
const KEY = Uint8Array.from(Buffer.from(KEY_HEX, 'hex'));
const PAYER = '0x' + hex(privateToAddress(KEY));
const OTHER = '0x' + hex(privateToAddress(Uint8Array.from(Buffer.from('11'.repeat(32), 'hex'))));
const INVALID = 'Invalid CHAIN_GATEWAY_GAS_KEY_FILE';
const MISMATCH = 'CHAIN_GATEWAY_GAS_KEY_FILE does not match gasPayer';
const PERMISSIONS = 'CHAIN_GATEWAY_GAS_KEY_FILE must be readable by the service only';
const NOT_FOUND = 'CHAIN_GATEWAY_GAS_KEY_FILE not found';
const NOT_READABLE = 'CHAIN_GATEWAY_GAS_KEY_FILE is not readable by the service user';
const NOT_REGULAR = 'CHAIN_GATEWAY_GAS_KEY_FILE is not a regular file';
const UNREADABLE = 'CHAIN_GATEWAY_GAS_KEY_FILE cannot be read';

const directory = mkdtempSync(join(tmpdir(), 'royal-gas-key-'));
after(() => rmSync(directory, { recursive: true, force: true }));
let files = 0;
function keyFile(content: string | Uint8Array, mode = 0o400) {
  const path = join(directory, 'key-' + ++files);
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, mode);
  return path;
}

test('key files with or without 0x and with trailing spaces or line breaks give the payer address', () => {
  for (const text of [KEY_HEX, '0x' + KEY_HEX, KEY_HEX + '\n', '0x' + KEY_HEX + '\r\n', KEY_HEX.toUpperCase() + ' \n', KEY_HEX + '\n\n  ']) {
    for (const mode of [0o400, 0o600]) {
      const path = keyFile(text, mode);
      assert.equal(loadGasSigner(path, PAYER).address, PAYER, JSON.stringify(text));
      assert.equal(gasKeyFileAddress(path), PAYER);
    }
  }
  assert.equal(loadGasSigner(keyFile(KEY_HEX), PAYER.toUpperCase().replace('0X', '0x')).address, PAYER, 'the configured payer may be checksummed');
  // The address is derived independently of @ethereumjs/util for random keys too.
  for (let i = 0; i < 20; i++) {
    const key = secp256k1.utils.randomSecretKey();
    assert.equal(loadGasSigner(keyFile(hex(key)), '0x' + hex(privateToAddress(key))).address, '0x' + hex(privateToAddress(key)));
  }
});

test('the file buffer is wiped after reading, and the signer keeps its own copy of the key', () => {
  const buffers: Buffer[] = [];
  const io = {
    openSync: () => 7, closeSync: () => {}, fstatSync: () => ({ mode: 0o100400, isFile: () => true }),
    readFileSync: () => { const buffer = Buffer.from('0x' + KEY_HEX + '\n'); buffers.push(buffer); return buffer; },
  };
  assert.equal(loadGasSigner('/run/secrets/gas', PAYER, io).address, PAYER);
  assert.throws(() => loadGasSigner('/run/secrets/gas', OTHER, io), { message: MISMATCH });
  assert.equal(gasKeyFileAddress('/run/secrets/gas', io), PAYER);
  assert.equal(buffers.length, 3);
  for (const buffer of buffers) assert.ok(buffer.every(byte => byte === 0));
  // A caller's key array is copied by the signer, so the caller may wipe it.
  const key = Uint8Array.from(KEY), signer = createGasSigner(key, PAYER);
  key.fill(0);
  assert.equal(signer.sign(keccak256(Uint8Array.of(1))).r > 0n, true);
});

test('bad key files are refused with fixed texts that never show the key or its address', () => {
  const zero = '0'.repeat(64), order = N.toString(16).padStart(64, '0'), beyond = (N + 5n).toString(16).padStart(64, '0');
  const cases: [string, string | Uint8Array, number, string][] = [
    ['63 digits', KEY_HEX.slice(1), 0o400, INVALID],
    ['63 digits and a line break', KEY_HEX.slice(1) + '\n', 0o400, INVALID],
    ['65 digits', KEY_HEX + 'a', 0o400, INVALID],
    ['a non-hex digit', KEY_HEX.slice(0, 63) + 'g', 0o400, INVALID],
    ['a tab after the key', KEY_HEX + '\t', 0o400, INVALID],
    ['a space before the key', ' ' + KEY_HEX, 0o400, INVALID],
    ['an upper case 0X', '0X' + KEY_HEX, 0o400, INVALID],
    ['two keys', KEY_HEX + '\n' + KEY_HEX, 0o400, INVALID],
    ['an empty file', '', 0o400, INVALID],
    ['key 0', zero, 0o400, INVALID],
    ['key n', order, 0o400, INVALID],
    ['key n + 5', beyond, 0o400, INVALID],
    ['mode 0644', KEY_HEX, 0o644, PERMISSIONS],
    ['mode 0640', KEY_HEX, 0o640, PERMISSIONS],
    ['mode 0604', KEY_HEX, 0o604, PERMISSIONS],
  ];
  const secrets = [KEY_HEX, KEY_HEX.slice(1), KEY_HEX.toUpperCase(), BigInt('0x' + KEY_HEX).toString(), N.toString(), (N + 5n).toString(), order, beyond, PAYER.slice(2)];
  const clean = (error: unknown, expected: string, label: string) => {
    assert.ok(error instanceof Error, label);
    assert.equal(error.message, expected, label);
    const text = (error.message + '\n' + error.stack).toLowerCase();
    for (const secret of secrets) assert.ok(!text.includes(secret.toLowerCase()), label + ' shows a secret');
    return true;
  };
  for (const [label, content, mode, expected] of cases) {
    const path = keyFile(content, mode);
    assert.throws(() => loadGasSigner(path, PAYER), error => clean(error, expected, label));
    assert.throws(() => gasKeyFileAddress(path), error => clean(error, expected, label));
  }
  assert.throws(() => loadGasSigner(keyFile(KEY_HEX), OTHER), error => clean(error, MISMATCH, 'another payer'));
  assert.throws(() => loadGasSigner(join(directory, 'missing'), PAYER), error => clean(error, NOT_FOUND, 'a missing file'));
  assert.throws(() => loadGasSigner(directory, PAYER), error => clean(error, NOT_REGULAR, 'a directory'));
  for (const key of [new Uint8Array(32), Uint8Array.from(Buffer.from(order, 'hex')), new Uint8Array(31), new Uint8Array(33)]) {
    assert.throws(() => createGasSigner(key, PAYER), error => clean(error, INVALID, 'createGasSigner ' + key.length));
  }
  assert.throws(() => createGasSigner(KEY, OTHER), error => clean(error, MISMATCH, 'createGasSigner mismatch'));
});

test('a key file that is missing, unreadable or not a file is named as such, from one open descriptor, and only bad content is invalid', () => {
  const path = join(directory, 'secret-path-' + ++files);
  // Each fixed text names the fix and neither the path nor the key; the descriptor is closed on every way out.
  const expect = (io: Parameters<typeof loadGasSigner>[2], text: string, label: string) => {
    for (const read of [() => loadGasSigner(path, PAYER, io), () => gasKeyFileAddress(path, io)]) {
      assert.throws(read, (error: Error) => error.message === text && !(error.message + error.stack).includes('secret-path'), label);
    }
  };
  const errno = (code: string) => () => { throw Object.assign(new Error(`${code}: open '${path}'`), { code }); };
  const calls: string[] = [];
  const io = (rest: Partial<NonNullable<Parameters<typeof loadGasSigner>[2]>> = {}) => ({
    openSync: (_: string, flags: number) => { calls.push('open:' + flags); return 9; },
    fstatSync: (fd: number) => { calls.push('fstat:' + fd); return { mode: 0o100400, isFile: () => true }; },
    readFileSync: (fd: number) => { calls.push('read:' + fd); return Buffer.from(KEY_HEX); },
    closeSync: (fd: number) => { calls.push('close:' + fd); }, ...rest });
  expect(io({ openSync: errno('ENOENT') }), NOT_FOUND, 'ENOENT');
  expect(io({ openSync: errno('ENOTDIR') }), NOT_FOUND, 'ENOTDIR');
  expect(io({ openSync: errno('EACCES') }), NOT_READABLE, 'EACCES');
  expect(io({ openSync: errno('EPERM') }), NOT_READABLE, 'EPERM');
  expect(io({ openSync: errno('EISDIR') }), NOT_REGULAR, 'EISDIR');
  expect(io({ openSync: errno('EIO') }), UNREADABLE, 'EIO');
  assert.deepEqual(calls, [], 'nothing to close when the open failed');
  expect(io({ fstatSync: () => ({ mode: 0o040700, isFile: () => false }) }), NOT_REGULAR, 'a directory or pipe');
  expect(io({ fstatSync: () => ({ mode: 0o100640, isFile: () => true }) }), PERMISSIONS, 'group may read');
  expect(io({ fstatSync: errno('EIO') }), UNREADABLE, 'fstat fails');
  expect(io({ readFileSync: errno('EIO') }), UNREADABLE, 'read fails');
  expect(io({ readFileSync: () => Buffer.from('not a key') }), INVALID, 'bad content');
  assert.equal(calls.filter(c => c.startsWith('close')).length, calls.filter(c => c.startsWith('open')).length, 'a descriptor is closed after every fault');
  calls.length = 0;
  assert.equal(loadGasSigner(path, PAYER, io()).address, PAYER);
  // The checked file is the read one: one open, then fstat and read of that descriptor, never a second lookup of the path.
  assert.deepEqual(calls, ['open:' + (FS.O_RDONLY | (FS.O_NONBLOCK ?? 0)), 'fstat:9', 'read:9', 'close:9']);
  calls.length = 0;
  expect(io({ fstatSync: (fd: number) => { calls.push('fstat:' + fd); return { mode: 0o100644, isFile: () => true }; } }), PERMISSIONS, 'mode');
  assert.deepEqual(calls.filter(c => c.startsWith('read')), [], 'a file others may read is never read');
  assert.equal(calls.filter(c => c.startsWith('close')).length, calls.filter(c => c.startsWith('open')).length, 'every descriptor is closed');

  // The same on the disk: a file the service user cannot open (root reads everything, so only checked as another user), a named pipe
  // (opened without waiting for a writer) and a directory.
  const locked = keyFile(KEY_HEX, 0o000);
  if (process.getuid?.() !== 0) assert.throws(() => loadGasSigner(locked, PAYER), (error: Error) => error.message === NOT_READABLE);
  const pipe = join(directory, 'pipe-' + ++files);
  let fifo = false;
  try { execFileSync('mkfifo', ['-m', '600', pipe]); fifo = true; } catch { /* no mkfifo here */ }
  if (fifo) assert.throws(() => loadGasSigner(pipe, PAYER), (error: Error) => error.message === NOT_REGULAR);
  assert.throws(() => gasKeyFileAddress(directory), (error: Error) => error.message === NOT_REGULAR);
});

test('gas-key.ts writes a new key only outside every Git checkout, whatever the path looks like', () => {
  const script = fileURLToPath(new URL('../../scripts/crypto-gateway/gas-key.ts', import.meta.url)), root = dirname(dirname(dirname(script)));
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { cwd: root, encoding: 'utf8' });
  const place = realpathSync.native(mkdtempSync(join(tmpdir(), 'royal-gas-script-')));
  try {
    // A clone has a .git directory, a worktree a .git file; a symlink and another letter case lead into them.
    const clone = join(place, 'Clone'), worktree = join(place, 'worktree'), outside = join(place, 'outside');
    mkdirSync(join(clone, '.git', 'objects'), { recursive: true }); mkdirSync(join(clone, 'deep', 'er'), { recursive: true });
    mkdirSync(worktree); writeFileSync(join(worktree, '.git'), 'gitdir: ' + join(clone, '.git') + '\n'); mkdirSync(outside);
    symlinkSync(join(clone, 'deep'), join(outside, 'link'));
    const refused = [join(clone, 'chain-gas-key'), join(clone, 'deep', 'er', 'key'), join(worktree, 'key'), join(outside, 'link', 'key'),
      join(place, 'CLONE', 'key'), join(clone, '..gas'), join(place, 'missing', 'key'), join(root, 'chain-gas-key')];
    for (const path of refused) {
      const result = run('new', path);
      assert.equal(result.status, 2, path + ': ' + result.stderr);
      assert.match(result.stderr, /outside every Git checkout/);
      assert.equal(result.stdout, '');
      assert.ok(!existsSync(path), path + ' was written');
    }
    // A name starting with two dots right beside the checkout is outside it.
    const key = join(outside, 'chain-gas-key'), beside = join(place, '..gas-key');
    for (const path of [key, beside]) {
      const made = run('new', path);
      assert.equal(made.status, 0, made.stderr);
      assert.match(made.stdout, /^0x[0-9a-fA-F]{40}\n$/);
      assert.equal(statSync(path).mode & 0o777, 0o400);
      assert.equal(run('address', path).stdout, made.stdout);
      assert.equal(readTronAddress(run('tron', path).stdout.trim()), made.stdout.trim().toLowerCase());
    }
    assert.match(run('new', key).stderr, /already exists/);
    // Reading the address of a file inside a checkout is allowed; its texts name neither the path nor the key.
    const missing = run('address', join(clone, 'none'));
    assert.deepEqual([missing.status, missing.stderr.trim()], [1, NOT_FOUND]);
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
});

test('the signer shows only its address and keeps its key out of inspection and JSON', () => {
  const signer = loadGasSigner(keyFile('0x' + KEY_HEX), PAYER);
  assert.deepEqual(Object.keys(signer), ['address']);
  assert.equal(JSON.stringify(signer), '"[gas signer]"');
  assert.equal(JSON.stringify({ signer }), '{"signer":"[gas signer]"}');
  assert.equal(inspect(signer), '[gas signer]');
  assert.equal(inspect({ signer }, { showHidden: true, depth: 5 }), '{ signer: [gas signer] }');
  assert.ok(Object.isFrozen(signer));
  assert.throws(() => { (signer as { address: string }).address = OTHER; });
  for (const text of [JSON.stringify(signer), inspect(signer), String(Object.getOwnPropertyNames(signer))]) {
    assert.ok(!text.toLowerCase().includes(KEY_HEX), text);
  }
});

test('signatures are low-s, deterministic and recover to the payer; any fault is a fixed SignerFault', () => {
  const signer = createGasSigner(KEY, PAYER);
  for (let i = 0; i < 50; i++) {
    const digest = keccak256(Uint8Array.of(i, 7, 9));
    const { yParity, r, s } = signer.sign(digest);
    assert.ok(s <= N / 2n && r > 0n && (yParity === 0 || yParity === 1));
    const recovered = ecrecover(digest, BigInt(yParity) + 27n, setLengthLeft(Buffer.from(r.toString(16).padStart(64, '0'), 'hex'), 32),
      setLengthLeft(Buffer.from(s.toString(16).padStart(64, '0'), 'hex'), 32));
    assert.equal('0x' + hex(publicToAddress(recovered)), PAYER);
    assert.deepEqual(signer.sign(digest), { yParity, r, s });
  }
  const digest = keccak256(Uint8Array.of(1, 2, 3));
  const faults: [string, typeof secp256k1][] = [];
  for (const [label, position] of [['recovery byte', 0], ['r', 5], ['s', 40], ['last bit of s', 64]] as const) {
    faults.push([label, { ...secp256k1, sign: (...args: Parameters<typeof secp256k1.sign>) => {
      const signature = secp256k1.sign(...args);
      signature[position] ^= 1;
      return signature;
    } }]);
  }
  faults.push(['a compact signature', { ...secp256k1, sign: (message, key) => secp256k1.sign(message, key, { prehash: false }) }]);
  faults.push(['a high s', { ...secp256k1, sign: (message, key) => secp256k1.sign(message, key, { prehash: false, lowS: false, format: 'recovered' }) }]);
  faults.push(['a library error that prints the key', { ...secp256k1, sign: () => { throw new RangeError('expected valid secret key, got ' + BigInt('0x' + KEY_HEX)); } }]);
  faults.push(['a sha256 prehash', { ...secp256k1, sign: (message, key) => secp256k1.sign(message, key, { prehash: true, format: 'recovered' }) }]);
  let highS = false;
  for (const [label, curve] of faults) {
    const faulty = createGasSigner(KEY, PAYER, curve);
    for (let i = 0; i < 8; i++) {
      const message = keccak256(Uint8Array.of(i, 42));
      // Half of all signatures already have a low s, which lowS: false keeps; a fault is only expected for the other half.
      if (label === 'a high s') {
        const raw = secp256k1.sign(message, KEY, { prehash: false, lowS: false, format: 'recovered' });
        if (BigInt('0x' + hex(raw.slice(33))) <= N / 2n) continue;
        highS = true;
      }
      assert.throws(() => faulty.sign(message), (error: Error) => error instanceof SignerFault && error.message === 'Gas signer failed'
        && !error.message.includes(KEY_HEX), label);
    }
  }
  assert.ok(highS, 'a high s was produced and refused');
  for (const bad of [new Uint8Array(31), new Uint8Array(33), 'digest' as unknown as Uint8Array]) {
    assert.throws(() => signer.sign(bad), SignerFault);
  }
  assert.ok(signer.sign(digest));
});

test('createChainSweeper reads the gas key file when a network has a sweep block, needs it once one sweeps, and never takes it from the environment', () => {
  const sweep = (enabled: boolean): ChainSweepSettings => ({ enabled, treasury: '0x7ea5000000000000000000000000000000000007', txType: 'eip1559', l1Fee: 'none',
    maxFeeWei: 10n ** 11n, minTipWei: 10n ** 9n, nativeUsdCents: 500_000n, maxFeeShareBps: 100, batchUnits: 100_000_000n, maxWaitMs: 72 * 3_600_000,
    maxAddresses: 50, lowGasWei: 10n ** 16n, symbol: 'POL' });
  const network = (id: string, chainId: number, settings?: ChainSweepSettings): ChainNetwork => ({ id, name: id, chainId,
    factory: '0xfac7000000000000000000000000000000000001', blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: '0x0000000000000000000000000000000000c0ffee', decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1000, secondary: 1000 },
    depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, ...(settings ? { sweep: settings } : {}) });
  const chain = (config: Partial<ChainGatewayConfig>) => ({ config: { enabled: true, minDepositUnits: 1n, networks: [], gasPayer: PAYER, ...config } }) as unknown as ChainDepositStore;
  const db = {} as PostgresDatabase;
  const reads: string[] = [];
  const spy: typeof loadGasSigner = (path, payer, io) => { reads.push(path); return loadGasSigner(path, payer, io); };
  const file = keyFile(KEY_HEX);

  assert.throws(() => createChainSweeper(chain({ networks: [network('amoy', 80002, sweep(true))] }), db, { CHAIN_GATEWAY_GAS_KEY: KEY_HEX }, spy),
    (error: Error) => error.message === 'Use CHAIN_GATEWAY_GAS_KEY_FILE');
  assert.throws(() => createChainSweeper(chain({}), db, { CHAIN_GATEWAY_GAS_KEY: '', CHAIN_GATEWAY_GAS_KEY_FILE: file }, spy),
    (error: Error) => error.message === 'Use CHAIN_GATEWAY_GAS_KEY_FILE', 'even an empty variable, and before anything else');
  assert.throws(() => createChainSweeper(chain({ networks: [network('base', 8453), network('amoy', 80002, sweep(true))] }), db, {}, spy),
    (error: Error) => error.message === 'CHAIN_GATEWAY_GAS_KEY_FILE is required when sweeping is enabled');
  assert.deepEqual(reads, []);

  // Without a sweep block or with the gateway off there is no sweeper, and the key file is never opened.
  assert.equal(createChainSweeper(chain({ networks: [network('amoy', 80002)] }), db, { CHAIN_GATEWAY_GAS_KEY_FILE: file }, spy), undefined, 'no network sweeps');
  assert.equal(createChainSweeper(chain({ enabled: false, networks: [network('amoy', 80002, sweep(true))] }), db, { CHAIN_GATEWAY_GAS_KEY_FILE: file }, spy),
    undefined, 'the gateway is off');
  assert.deepEqual(reads, [], 'the key file was never opened');
  // Blocks with enabled: false start no new sweep but carry an open one to the end. Without a file nothing is read and nothing is signed;
  // a given file is read, so the open sweep can still be repriced.
  const unkeyed = createChainSweeper(chain({ networks: [network('amoy', 80002, sweep(false))] }), db, {}, spy);
  assert.ok(unkeyed);
  assert.deepEqual(reads, [], 'no file, no read');
  const idle = createChainSweeper(chain({ networks: [network('amoy', 80002, sweep(false))] }), db, { CHAIN_GATEWAY_GAS_KEY_FILE: file }, spy);
  assert.ok(idle);
  assert.deepEqual(reads, [file], 'every block off: the given key is read for open sweeps');
  assert.throws(() => createChainSweeper(chain({ gasPayer: OTHER, networks: [network('amoy', 80002, sweep(false))] }), db, { CHAIN_GATEWAY_GAS_KEY_FILE: file }),
    (error: Error) => error.message === MISMATCH, 'a key that does not match gasPayer stops the start also while every block is off');

  reads.length = 0;
  const active = createChainSweeper(chain({ networks: [network('amoy', 80002, sweep(true)), network('base', 8453, sweep(false))] }), db,
    { CHAIN_GATEWAY_GAS_KEY_FILE: file }, spy);
  assert.ok(active);
  assert.deepEqual(reads, [file], 'one read for all networks');
  assert.throws(() => createChainSweeper(chain({ gasPayer: OTHER, networks: [network('amoy', 80002, sweep(true))] }), db, { CHAIN_GATEWAY_GAS_KEY_FILE: file }),
    (error: Error) => error.message === MISMATCH);
  for (const text of [inspect(active, { depth: 6 }), JSON.stringify(Object.keys(active!))]) assert.ok(!text.toLowerCase().includes(KEY_HEX), 'the sweeper shows no key');

  // The reconcile tool builds the payment runtime only; the bundle check in keccak.test.ts proves no key reader is in it.
  const reconcile = readFileSync(new URL('../../scripts/crypto-reconcile.ts', import.meta.url), 'utf8');
  assert.ok(!reconcile.includes('createChainSweeper') && !reconcile.includes('GAS_KEY'));
  const runtime = readFileSync(new URL('../../server/payments/runtime.ts', import.meta.url), 'utf8');
  const body = runtime.slice(runtime.indexOf('export function createPaymentRuntime'), runtime.indexOf('export function createChainSweeper'));
  assert.ok(body.length > 100 && !body.includes('createChainSweeper(') && !body.includes('loadGasSigner'), 'createPaymentRuntime never reads the key');
});

test('the treasury key file signer has the same checks with texts that name its own variable, and signs what recovers to the casino wallet', async () => {
  const fixed = (error: unknown, text: string) => error instanceof Error && error.message === text
    && !(error.message + error.stack).toLowerCase().includes(KEY_HEX) && !(error.message + error.stack).toLowerCase().includes(PAYER.slice(2));
  assert.throws(() => loadTreasurySigner(keyFile(KEY_HEX), OTHER), error => fixed(error, 'CHAIN_GATEWAY_TREASURY_KEY_FILE does not match the casino wallet (payout treasury)'));
  assert.throws(() => loadTreasurySigner(keyFile(KEY_HEX, 0o644), PAYER), error => fixed(error, 'CHAIN_GATEWAY_TREASURY_KEY_FILE must be readable by the service only'));
  assert.throws(() => loadTreasurySigner(keyFile(KEY_HEX.slice(1)), PAYER), error => fixed(error, 'Invalid CHAIN_GATEWAY_TREASURY_KEY_FILE'));
  assert.throws(() => treasuryKeyFileAddress(join(directory, 'missing')), error => fixed(error, 'CHAIN_GATEWAY_TREASURY_KEY_FILE not found'));
  // The gas texts stay as they were: a gas key error never names the treasury.
  assert.throws(() => loadGasSigner(keyFile(KEY_HEX), OTHER), error => fixed(error, MISMATCH));
  const signer = loadTreasurySigner(keyFile(KEY_HEX + '\n'), PAYER);
  assert.equal(treasuryKeyFileAddress(keyFile(KEY_HEX)), PAYER);
  assert.deepEqual(Object.keys(signer), ['address', 'kind']);
  assert.equal(signer.kind, 'key-file');
  assert.equal(JSON.stringify({ signer }), '{"signer":"[treasury signer]"}');
  assert.equal(inspect(signer), '[treasury signer]');
  const digest = keccak256(new TextEncoder().encode('payout'));
  const { yParity, r, s } = await signer.sign(digest);
  assert.ok(s <= N / 2n, 'low s');
  const recovered = publicToAddress(ecrecover(digest, BigInt(yParity) + 27n, setLengthLeft(Buffer.from(r.toString(16).padStart(64, '0'), 'hex'), 32),
    setLengthLeft(Buffer.from(s.toString(16).padStart(64, '0'), 'hex'), 32)));
  assert.equal('0x' + hex(recovered), PAYER);
  assert.deepEqual(await createTreasurySigner(KEY, PAYER).sign(digest), { yParity, r, s }, 'deterministic');
});
