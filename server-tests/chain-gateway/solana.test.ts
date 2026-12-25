import test from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { advanceNonce, ASSOCIATED_TOKEN_PROGRAM, base58, computeBudget, createTokenAccount, limitPayment, onCurve, readBase58, readKey, readSolanaMessage, SOLANA_USDT, solanaKey,
  solanaMessage, solanaTransaction, solanaVerifies, SQUADS_PROGRAM, squadsVault, SYSTEM_PROGRAM, tokenAccount, TOKEN_PROGRAM, transferChecked } from '../../server/chain-gateway/solana';

// The bytes of Solana. No network. The payout is compared with one that somebody really made on the main network through the same program:
// transaction 2K4YRwZ5YW13qMVD72umvihZba97nemnjYifa1JBbHxGZyRaKgfK3ASsDXVmoYfniMfb8pwuTDX9UABRSTHhtYKU, read from a public node on 25.12.2026.

const REAL = {
  data: '1039827fc1149b86709a76010000000006012400000064336436373261612d343338382d343631302d623962302d373433636435333934616366',
  accounts: ['AB8WJiqWR9pDJ4rj3CRsWFVCHmruv8o3gHkvYmbDDZdP', 'AE2RGS1hhdmMMFrM6HAaZx8XmZL4TuSfQX8wjCpDXv2p', 'J2xShgsy8a3bu561DzDHD8UorC7ygsZxA1j1ypiG3y6h',
    'CsYKpdCLVQUKHqDfFRo8ox85MpzDQicAjSAocWv75Yy5', '9ipHpNhrRsoVbHRBKrwXssevUPPgUdpxZ3HXfvrHUaEg', SYSTEM_PROGRAM, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    '3xLsN9Evc27FKY6kU8qcLZiBZEVkQofYf5vzdx2FjayD', 'AZmeoAu53h2LHnocX6pEvNDcxrUoFzDB3KnjAz8diV2Y', TOKEN_PROGRAM] };
const [MULTISIG, MEMBER, LIMIT, VAULT, TO, , USDC, VAULT_COINS, TO_COINS] = REAL.accounts;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const key = (n: number) => solanaKey(new Uint8Array(32).fill(n));

test('base58 and addresses: there and back, and nothing that is not exactly 32 bytes', () => {
  assert.equal(base58(new Uint8Array(32)), SYSTEM_PROGRAM);
  for (const address of [...REAL.accounts, SOLANA_USDT, SQUADS_PROGRAM, ASSOCIATED_TOKEN_PROGRAM]) assert.equal(base58(readKey(address)), address);
  for (const wrong of ['', '0' + VAULT.slice(1), VAULT.slice(2), VAULT + '1', '1' + VAULT, 'l'.repeat(44), '1'.repeat(31), '1'.repeat(33), ' ' + VAULT, 'z'.repeat(44), 'T'.repeat(500)]) {
    assert.equal(readBase58(wrong, 32), null, wrong);
    assert.throws(() => readKey(wrong), /Invalid Solana address/);
  }
  assert.ok(readBase58(VAULT.slice(1), 32), 'a lost letter may leave a good address: the text alone proves nothing');
});

test('the curve: as an independent library says, for keys, for program addresses and at the edges', () => {
  const library = (bytes: Uint8Array) => { try { ed25519.Point.fromBytes(bytes, true); return true; } catch { return false; } };
  assert.deepEqual([onCurve(readKey(key(7).address)), onCurve(readKey(VAULT)), onCurve(readKey(VAULT_COINS)), onCurve(readKey(MEMBER))], [true, false, false, true]);
  let points = 0;
  for (let i = 0; i < 400; i++) {
    const bytes = Uint8Array.from({ length: 32 }, (_, j) => (i * 167 + j * j * 31 + i * j) & 0xff);
    assert.equal(onCurve(bytes), library(bytes), hex(bytes));
    points += Number(onCurve(bytes));
  }
  assert.ok(points > 100 && points < 300);
  const edge = (first: number, last: number) => Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? first : i === 31 ? last : 0);
  for (const bytes of [edge(0, 0), edge(1, 0), edge(1, 0x80), edge(2, 0), edge(0, 0x80)]) assert.equal(onCurve(bytes), library(bytes), hex(bytes));
});

test('a payout by the limit is byte for byte the one of the main network, its accounts derived and not given', () => {
  assert.equal(squadsVault(MULTISIG), VAULT);
  assert.deepEqual([tokenAccount(VAULT, USDC), tokenAccount(TO, USDC)], [VAULT_COINS, TO_COINS]);
  const mine = limitPayment({ multisig: MULTISIG, vault: VAULT, limit: LIMIT, member: MEMBER, to: TO, mint: USDC, amount: 24_550_000n, decimals: 6, memo: 'd3d672aa-4388-4610-b9b0-743cd5394acf' });
  assert.equal(hex(mine.data), REAL.data);
  assert.deepEqual([mine.program, mine.accounts.map(a => a.key)], [SQUADS_PROGRAM, REAL.accounts]);
  assert.deepEqual(mine.accounts.filter(a => a.signer).map(a => a.key), [MEMBER]);
  assert.deepEqual(mine.accounts.filter(a => a.writable).map(a => a.key), [LIMIT, VAULT, TO, VAULT_COINS, TO_COINS]);
  for (const amount of [-1n, 2n ** 64n]) assert.throws(() => limitPayment({ multisig: MULTISIG, vault: VAULT, limit: LIMIT, member: MEMBER, to: TO, mint: USDC, amount, decimals: 6, memo: '' }), /out of range/);
});

test('a transaction: every account once with its strongest role, the payer first, read back as meant, and only with the right signatures', () => {
  const gas = key(1), player = key(2), nonce = key(3).address, vault = VAULT, blockhash = key(4).address;
  const from = tokenAccount(player.address, SOLANA_USDT), to = tokenAccount(vault, SOLANA_USDT);
  const orders = [advanceNonce(nonce, gas.address), ...computeBudget(60_000, 1_000n), createTokenAccount(gas.address, vault, SOLANA_USDT),
    transferChecked({ from, to, owner: player.address, mint: SOLANA_USDT, amount: 25_000_000n, decimals: 6 })];
  const message = solanaMessage(gas.address, blockhash, orders), read = readSolanaMessage(message)!;
  assert.deepEqual([read.payer, read.signers, read.blockhash], [gas.address, [gas.address, player.address], blockhash]);
  assert.deepEqual(read.instructions.map(i => [i.program, i.accounts.map(a => a.key), hex(i.data)]), orders.map(i => [i.program, i.accounts.map(a => a.key), hex(i.data)]));
  const roles = new Map(read.instructions.flatMap(i => i.accounts).map(a => [a.key, `${a.signer ? 's' : '-'}${a.writable ? 'w' : '-'}`]));
  assert.deepEqual([gas.address, player.address, nonce, from, to, vault, SOLANA_USDT].map(a => roles.get(a)), ['sw', 's-', '-w', '-w', '-w', '--', '--']);

  const signatures = new Map([gas, player].map(k => [k.address, k.sign(message)])), sent = solanaTransaction(message, signatures);
  assert.equal(sent.id, base58(signatures.get(gas.address)!));
  assert.equal(hex(sent.raw), '02' + hex(signatures.get(gas.address)!) + hex(signatures.get(player.address)!) + hex(message));
  assert.ok(ed25519.verify(signatures.get(player.address)!, message, readKey(player.address)), 'an independent library accepts the signature');
  assert.equal(solanaVerifies(gas.address, message, signatures.get(player.address)!), false);
  assert.throws(() => solanaTransaction(message, new Map([[gas.address, signatures.get(gas.address)!]])), new RegExp('signature of ' + player.address));
  assert.throws(() => solanaTransaction(message, new Map([[gas.address, signatures.get(gas.address)!], [player.address, signatures.get(gas.address)!]])), /signature of/);
  assert.throws(() => solanaTransaction(solanaMessage(gas.address, key(5).address, orders), signatures), /signature of/, 'signatures of another blockhash');
  const many = Array.from({ length: 12 }, (_, i) => transferChecked({ from: key(20 + i).address, to, owner: gas.address, mint: SOLANA_USDT, amount: 1n, decimals: 6 }));
  const big = solanaMessage(gas.address, blockhash, [...many, ...many, ...many, ...many]);
  assert.throws(() => solanaTransaction(big, new Map([[gas.address, gas.sign(big)]])), /too large/);
});

test('a message that is cut, longer, versioned or inconsistent is not read', () => {
  const message = solanaMessage(key(1).address, key(4).address, [advanceNonce(key(3).address, key(1).address)]);
  assert.ok(readSolanaMessage(message));
  for (let length = 0; length < message.length; length++) assert.equal(readSolanaMessage(message.subarray(0, length)), null, String(length));
  assert.equal(readSolanaMessage(Uint8Array.from([...message, 0])), null);
  const changed = (at: number, value: number) => { const copy = Uint8Array.from(message); copy[at] = value; return readSolanaMessage(copy); };
  assert.equal(changed(0, 0x80), null, 'a versioned message');
  assert.equal(changed(0, 0), null, 'nobody signs');
  assert.equal(changed(1, 1), null, 'the payer would not pay');
  assert.equal(changed(message.length - 5, 9), null, 'an account that is not there');
});

test('a key shows its address and nothing of its secret', () => {
  const secret = Uint8Array.from({ length: 32 }, (_, i) => i), one = solanaKey(secret);
  assert.equal(one.address, base58(ed25519.getPublicKey(secret)));
  assert.deepEqual(Object.keys(one), ['address', 'sign']);
  assert.throws(() => solanaKey(secret.subarray(1)), /Invalid Solana secret/);
});
