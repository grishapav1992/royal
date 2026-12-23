import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { inspect } from 'node:util';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as tools from '../../scripts/crypto-gateway/testnet';

const run = (script: string, args: string[], env: NodeJS.ProcessEnv) => spawnSync(process.execPath,
  ['--import', 'tsx', 'scripts/crypto-gateway/' + script + '.ts', ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/nonexistent/royal-demo', ...env }, timeout: 20_000,
  });

test('all test-network entry points refuse production before reading files or connecting', () => {
  for (const script of ['demo', 'send-deposit', 'testnet-setup', 'dev-chain']) {
    const result = run(script, ['--chain', 'local'], { NODE_ENV: 'production' });
    assert.equal(result.status, 2, script);
    assert.match(result.stderr, /NODE_ENV=production/);
  }
  assert.throws(() => tools.chainArgument(['--chain', 'mainnet']));
});

test('the internal account creator cannot inherit an unrelated database', () => {
  const result = run('demo', ['--create-accounts'], { DATABASE_URL: 'postgresql://127.0.0.1:1/unrelated' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /временной базы/);
});

test('a demo cannot reuse a client built with an external API origin', () => {
  const result = run('demo', ['--no-build'], {});
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--no-build/);
});

test('a provider cannot echo its endpoint or a signed request into errors or diagnostics', async t => {
  const secret = 'test-provider-secret';
  const client = new tools.Rpc('https://example.test/' + secret, 'primary');
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    id: 1, jsonrpc: '2.0', error: { code: -32000, message: secret },
  }));
  await assert.rejects(client.call('eth_sendRawTransaction'), e =>
    e instanceof tools.RpcError && e.code === -32000 && !e.message.includes(secret));
  assert.ok(!inspect(client, { showHidden: true }).includes(secret));
  assert.ok(!JSON.stringify(client).includes(secret));
});

test('wrong response ids and chain ids fail closed', async t => {
  const client = new tools.Rpc('http://127.0.0.1', 'primary');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 42, jsonrpc: '2.0', result: '0x14a34' }));
  await assert.rejects(client.chainId(), tools.RpcError);
  const signer = { address: '0x' + '1'.repeat(40), sign: () => { throw Error('signed'); } };
  await assert.rejects(tools.sendAndWait(client, 1, signer, { to: null }, 'demo'), /тестовой сети/);
});

test('the private demo login file is replaced atomically even if an old name is a symlink', t => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-login-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'other'), file = join(dir, 'accounts');
  writeFileSync(target, 'untouched');
  symlinkSync(target, file);
  tools.writePrivateText(file, 'demo');
  assert.equal(readFileSync(target, 'utf8'), 'untouched');
  assert.equal(readFileSync(file, 'utf8'), 'demo');
  chmodSync(file, 0o644);
  tools.writePrivateText(file, 'new');
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('demo services are local only and production keeps the default binding', async () => {
  const { listenHost } = await import('../../server/listenHost');
  assert.equal(listenHost({ NODE_ENV: 'development', ROYAL_DEMO_LOCAL: '1' }), '127.0.0.1');
  assert.equal(listenHost({ NODE_ENV: 'production', ROYAL_DEMO_LOCAL: '1' }), '0.0.0.0');
  assert.equal(listenHost({}), '0.0.0.0');
});

test('malformed provider results are never included in conversion errors', async t => {
  const marker = 'private-test-response';
  const client = new tools.Rpc('http://127.0.0.1', 'primary');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 1, jsonrpc: '2.0', result: marker }));
  await assert.rejects(client.chainId(), e => e instanceof tools.RpcError && !e.message.includes(marker));
});

test('the demo refuses a receipt from a different transaction', async t => {
  const { keccak256 } = await import('../../server/chain-gateway/keccak');
  const rpc = new tools.Rpc('http://127.0.0.1', 'primary');
  t.mock.method(rpc, 'call', async (method: string, params: string[]) => {
    switch (method) {
      case 'eth_chainId': return '0x14a34';
      case 'eth_getBlockByNumber': return { baseFeePerGas: '0x1' };
      case 'eth_sendRawTransaction': return '0x' + Buffer.from(keccak256(Buffer.from(params[0].slice(2), 'hex'))).toString('hex');
      case 'eth_getTransactionReceipt': return { transactionHash: '0x' + '1'.repeat(64), status: '0x1', blockNumber: '0x2' };
      default: return '0x1';
    }
  });
  const signer = { address: '0x' + '1'.repeat(40), sign: () => ({ yParity: 0 as const, r: 1n, s: 2n }) };
  await assert.rejects(tools.sendAndWait(rpc, tools.CHAINS.local.chainId, signer, { to: null }, 'demo'), /receipt does not match/);
});
