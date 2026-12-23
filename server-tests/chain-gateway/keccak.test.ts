import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { build } from 'esbuild';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { checksumAddress } from '../../server/chain-gateway/address';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

test('Keccak-256 matches the Ethereum vectors and the reference library on random input of every padding case', () => {
  assert.equal(hex(keccak256(new Uint8Array())), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(hex(keccak256(new TextEncoder().encode('abc'))), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  // Transfer(address,address,uint256), the event the scanner reads.
  assert.equal(hex(keccak256(new TextEncoder().encode('Transfer(address,address,uint256)'))), 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
  // EIP-55 example addresses.
  for (const address of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB']) {
    assert.equal(checksumAddress(address.toLowerCase()), address);
  }
  // Every length around the 136-byte block edge, then random lengths.
  for (let length = 0; length <= 420; length++) {
    const data = randomBytes(length);
    assert.equal(hex(keccak256(data)), hex(keccak_256(data)), 'length ' + length);
  }
  for (let i = 0; i < 300; i++) {
    const data = randomBytes(Math.floor(Math.random() * 2000));
    assert.equal(hex(keccak256(data)), hex(keccak_256(data)));
  }
});

test('the payment service bundles need production dependencies only', async () => {
  // The payment image runs npm ci --omit=dev. Signing sweeps needs @noble/curves, so it is a pinned production dependency
  // and the image must be rebuilt with it, or the release must bundle it into dist-server/payments.js (cashier-payments-20261223-v1).
  const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  assert.equal(pkg.dependencies['@noble/curves'], '2.5.0');
  assert.equal(pkg.devDependencies['@noble/curves'], undefined);
  const allowed = (path: string) => builtinModules.includes(path.replace(/^node:/, '')) || path.startsWith('node:')
    || Object.keys(pkg.dependencies).some(name => path === name || path.startsWith(name + '/'));
  for (const entry of ['server/payments/index.ts', 'scripts/crypto-reconcile.ts']) {
    const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', packages: 'external', format: 'esm', write: false, metafile: true, logLevel: 'silent' });
    const external = Object.values(result.metafile.outputs).flatMap(output => output.imports).filter(row => row.external).map(row => row.path);
    assert.deepEqual(external.filter(path => !allowed(path)), [], entry + ' imports a package the production image does not install');
    // server/chain-gateway/signer.ts is the only importer of noble code: secp256k1 for the gas key, nothing else.
    assert.deepEqual(external.filter(path => path.startsWith('@noble/') && path !== '@noble/curves/secp256k1.js'), [], entry + ' imports other noble code');
    if (entry === 'scripts/crypto-reconcile.ts') {
      // The reconcile tool builds the payment runtime without the sweeper and the payouts, so no code that reads a key is in it.
      assert.ok(!result.outputFiles.some(file => file.text.includes('CHAIN_GATEWAY_GAS_KEY')), 'crypto-reconcile can read the gas key');
      // The settings name the treasury key file in a refusal; the code that reads it (runtime, signer, payout checks) is left out.
      // The cabinet's texts name TURNKEY_API_KEY_FILE too; the refusal, the key reader, the signer and its stamp are left out.
      for (const text of ['Use CHAIN_GATEWAY_TREASURY_KEY_FILE', '[treasury signer]', 'MISTTRACK_API_KEY', 'Use TURNKEY_API_KEY_FILE',
        'TURNKEY_API_KEY_FILE must be readable', '[turnkey signer]', 'SIGNATURE_SCHEME_TK_API_P256', 'Use CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE',
        '[telegram messenger]', '/sendMessage']) {
        assert.ok(!result.outputFiles.some(file => file.text.includes(text)), 'crypto-reconcile can read a payout key or the bot token: ' + text);
      }
    } else {
      // The payment service signs sweeps itself: the signer and its key loader are in its bundle.
      assert.ok(Object.keys(result.metafile.inputs).some(path => path.endsWith('server/chain-gateway/signer.ts')), entry + ' carries the signer');
      assert.ok(result.outputFiles.some(file => file.text.includes('CHAIN_GATEWAY_GAS_KEY_FILE')), entry + ' reads the gas key file');
      assert.ok(result.outputFiles.some(file => file.text.includes('CHAIN_GATEWAY_TREASURY_KEY_FILE')), entry + ' reads the treasury key file');
      // The Turnkey signer: its key reader and its stamped requests, with node:crypto only (no package of its own).
      assert.ok(Object.keys(result.metafile.inputs).some(path => path.endsWith('server/chain-gateway/turnkey.ts')), entry + ' carries the Turnkey signer');
      assert.ok(result.outputFiles.some(file => file.text.includes('Use TURNKEY_API_KEY_FILE') && file.text.includes('SIGNATURE_SCHEME_TK_API_P256')),
        entry + ' reads the Turnkey key file and stamps requests');
      assert.ok(Object.keys(result.metafile.inputs).some(path => path.endsWith('server/chain-gateway/payouts.ts')), entry + ' carries the payouts');
      assert.deepEqual([...new Set(external.filter(path => path.startsWith('@noble/')))], ['@noble/curves/secp256k1.js'], entry + ' signs with secp256k1');
    }
    assert.ok(Object.keys(result.metafile.inputs).some(path => path.endsWith('server/chain-gateway/keccak.ts')), entry + ' carries the gateway');
    // Payment releases accept only project sources as bundle inputs.
    assert.deepEqual(Object.keys(result.metafile.inputs).filter(path => !/^(server|src|scripts)\//.test(path)), []);
  }
});

test('the bundle of the own signing server needs its key library and node only: no database, no gateway worker, no provider and no other key', async () => {
  const result = await build({ entryPoints: ['server/payout-signer/index.ts'], bundle: true, platform: 'node', packages: 'external', format: 'esm', write: false, metafile: true, logLevel: 'silent' });
  const external = [...new Set(Object.values(result.metafile.outputs).flatMap(output => output.imports).filter(row => row.external).map(row => row.path))];
  assert.deepEqual(external.filter(path => !path.startsWith('node:')), ['@noble/curves/secp256k1.js']);
  const inputs = Object.keys(result.metafile.inputs);
  assert.deepEqual(inputs.filter(path => !/^(server|src)\//.test(path)), []);
  for (const name of ['payouts.ts', 'deposits.ts', 'turnkey.ts', 'signing-server.ts', 'sweeps.ts', 'rpc.ts', 'database.ts']) assert.ok(!inputs.some(path => path.endsWith('/' + name)), name);
  assert.ok(result.outputFiles[0].text.includes('PAYOUT_SIGNER_KEY_FILE'));
  for (const text of ['PAYOUT_SIGNER_KEY_FILE belongs', 'SIGNATURE_SCHEME_TK_API_P256', 'eth_sendRawTransaction', 'CHAIN_GATEWAY_GAS_KEY_FILE must']) assert.ok(!result.outputFiles[0].text.includes(text), text);
});
