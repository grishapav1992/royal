import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { privateToAddress } from '@ethereumjs/util';
import solc from 'solc';
import { COMPILER_SETTINGS } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import {
  isTronChain, isTronSigned, readTronAddress, readTronRaw, readTronSigned, tronAddress, tronDigest, tronRawData, tronSigned, tronTransactionId,
  type TronCall,
} from '../../server/chain-gateway/tron';
import {
  TRON_FACTORY_CODE_HASH, TRON_FACTORY_IMMUTABLES, TRON_FORWARDER_CODE_HASH, TRON_FORWARDER_CREATION, TRON_FORWARDER_IMMUTABLES, TRON_VAULT_CODE_HASH,
  TRON_VAULT_IMMUTABLES,
} from '../../server/chain-gateway/tron-code';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const USDT = '0xa614f803b6fd780986a42c78ec9c7f77e6ded13c';
/** Transactions of block 89174159 of the TRON main network, as a public node returned them: four USDT transfers and one of the coin itself. */
const CHAIN = JSON.parse(readFileSync('server-tests/chain-gateway/tron-transactions.json', 'utf8')) as {
  block: number; hash: string; transfers: { id: string; raw: string; signature: string; owner: string; timestamp: boolean }[]; coin: { id: string; raw: string } };

const CALL: TronCall = { owner: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', data: '0x8456cb59',
  refBytes: 'b08f', refHash: '94ca6138141276d1', expiration: 1798197600000n, timestamp: 1798197480000n, feeLimit: 100_000_000n };

test('addresses are written and read as wallets write them', () => {
  for (const [text, address] of [['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', USDT], ['T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', '0x' + '0'.repeat(40)]]) {
    assert.equal(tronAddress(address), text);
    assert.equal(readTronAddress(text), address);
  }
  assert.equal(tronAddress(USDT.toUpperCase().replace('0X', '0x')), 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
  // One letter changed, letter case changed, cut, longer, with spaces, another network, letters base58 does not have.
  for (const wrong of ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6T', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6tt',
    ' TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', USDT, '', 'T' + '0'.repeat(33), 'T' + 'z'.repeat(33), 'T' + '1'.repeat(33), '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa']) {
    assert.equal(readTronAddress(wrong), null, wrong);
  }
  for (let i = 0; i < 200; i++) {
    const address = '0x' + sha256(Uint8Array.of(i)).slice(0, 40), text = tronAddress(address);
    assert.match(text, /^T[1-9A-HJ-NP-Za-km-z]{33}$/);
    assert.equal(readTronAddress(text), address);
  }
  assert.throws(() => tronAddress('0x12'), /address/);
});

test('transfers taken from the network are read, packed again byte for byte, and signed by their senders', () => {
  assert.equal(CHAIN.transfers.length, 4);
  for (const { id, raw, signature, owner, timestamp } of CHAIN.transfers) {
    const bytes = toBytes(raw), call = readTronRaw(bytes);
    assert.equal(sha256(bytes), id);
    // The signature is that of the sender over the id.
    const [r, s, v] = [signature.slice(0, 64), signature.slice(64, 128), Number.parseInt(signature.slice(128), 16) % 27];
    const key = new secp256k1.Signature(BigInt('0x' + r), BigInt('0x' + s), v).recoverPublicKey(toBytes(id)).toBytes(false);
    assert.equal('41' + hex(keccak_256(key.subarray(1))).slice(24), owner);
    // We always write a time, so a transaction without one is nothing we signed.
    if (!timestamp) { assert.equal(call, null); continue; }
    assert.ok(call);
    assert.equal(call.owner, '0x' + owner.slice(2));
    assert.equal(call.to, USDT);
    assert.match(call.data, /^0xa9059cbb[0-9a-f]{128}$/);
    assert.equal(hex(tronRawData(call)), raw);
    assert.equal(hex(tronDigest(call)), id);
    const signed = tronSigned(call, { r: BigInt('0x' + r), s: BigInt('0x' + s), yParity: v as 0 | 1 });
    assert.ok(isTronSigned(signed));
    assert.equal(tronTransactionId(signed), '0x' + id);
    assert.deepEqual(readTronSigned(signed)?.call, call);
  }
  assert.equal(sha256(toBytes(CHAIN.coin.raw)), CHAIN.coin.id);
  assert.equal(readTronRaw(toBytes(CHAIN.coin.raw)), null, 'a transfer of the coin itself is no call');
});

test('only our own form of a call is read back', () => {
  const raw = tronRawData(CALL), text = hex(raw);
  assert.deepEqual(readTronRaw(raw), CALL);
  // A memo, a second contract, a permission id, an appended byte, a cut end, a number with a needless byte.
  const memo = text.replace('5a6d', '520261625a6d');
  assert.notEqual(memo, text);
  for (const wrong of [memo, text + '00', text.slice(0, -2), text + '900101', '', '0a', 'ff'.repeat(40), text.replace(/^0a02/, '0a8200')]) assert.equal(readTronRaw(toBytes(wrong)), null, wrong);
  for (const wrong of [{ expiration: CALL.timestamp }, { feeLimit: 0n }, { data: '0x' }, { refBytes: 'b0' }, { refHash: 'b08f' }, { owner: '0x11' }, { feeLimit: 1n << 63n }]) {
    assert.throws(() => tronRawData({ ...CALL, ...wrong }), JSON.stringify(Object.keys(wrong)));
  }
  assert.ok(isTronChain(728126428) && isTronChain(3448148188n) && !isTronChain(1) && !isTronChain(8453));
});

test('a signed call names its sender whatever the signature, and other bytes are no signed call', () => {
  const key = new Uint8Array(32).fill(7), owner = '0x' + hex(privateToAddress(key)), call = { ...CALL, owner };
  const bytes = secp256k1.sign(tronDigest(call), key, { prehash: false, format: 'recovered' }), parsed = secp256k1.Signature.fromBytes(bytes, 'recovered');
  const signed = tronSigned(call, { r: parsed.r, s: parsed.s, yParity: parsed.recovery as 0 | 1 });
  assert.equal(tronTransactionId(signed), '0x' + hex(tronDigest(call)));
  assert.equal(tronTransactionId(tronSigned(call, { r: 1n, s: 1n, yParity: 0 })), tronTransactionId(signed));
  for (const wrong of ['0x', '0x02f86b', '0x0a02', signed.slice(0, -2), signed + '00', 'zz']) {
    assert.equal(readTronSigned(wrong), null);
    assert.throws(() => tronTransactionId(wrong));
  }
  for (const wrong of [{ r: 0n, s: 1n, yParity: 0 }, { r: 1n, s: 0n, yParity: 0 }, { r: 1n << 256n, s: 1n, yParity: 0 }, { r: 1n, s: 1n, yParity: 2 }]) {
    assert.throws(() => tronSigned(call, wrong as { r: bigint; s: bigint; yParity: 0 }));
  }
});

test('the code of the TRON contracts the server knows is that of a fresh compilation', () => {
  const dir = 'contracts/crypto-gateway/', files = readdirSync(dir).filter(name => name.endsWith('.sol'));
  const input = { language: 'Solidity', sources: Object.fromEntries(files.map(name => [name, { content: readFileSync(dir + name, 'utf8') }])),
    settings: { ...COMPILER_SETTINGS, outputSelection: { '*': { '*': ['evm.bytecode.object', 'evm.deployedBytecode'], '': ['ast'] } } } };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const names: Record<string, string> = {};
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as { nodeType?: string; id?: number; name?: string };
    if (n.nodeType === 'VariableDeclaration') names[n.id!] = n.name!;
    for (const value of Object.values(node)) walk(value);
  };
  for (const source of Object.values(output.sources) as { ast: unknown }[]) walk(source.ast);
  const built = (name: string) => {
    const { evm } = output.contracts[name + '.sol'][name], references = evm.deployedBytecode.immutableReferences as Record<string, { start: number; length: number }[]>;
    return { hash: '0x' + hex(keccak_256(toBytes(evm.deployedBytecode.object))), creation: '0x' + evm.bytecode.object,
      immutables: Object.fromEntries(Object.entries(references).map(([id, refs]) => [names[id], refs.map(r => r.start).sort((a, b) => a - b)])) };
  };
  const [factory, forwarder, vault] = ['RoyalTronDepositFactory', 'RoyalTronDepositForwarder', 'RoyalTronVault'].map(built);
  assert.deepEqual([factory.hash, factory.immutables], [TRON_FACTORY_CODE_HASH, TRON_FACTORY_IMMUTABLES]);
  assert.deepEqual([forwarder.hash, forwarder.immutables], [TRON_FORWARDER_CODE_HASH, TRON_FORWARDER_IMMUTABLES]);
  assert.deepEqual([vault.hash, vault.immutables], [TRON_VAULT_CODE_HASH, TRON_VAULT_IMMUTABLES]);
  assert.equal(forwarder.creation, TRON_FORWARDER_CREATION);
});
