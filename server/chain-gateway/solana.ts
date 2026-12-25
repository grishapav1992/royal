import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

// Solana for the gateway: addresses, transactions and the few instructions it sends. No network here and no money: whoever calls decides.
//
// The casino wallet is a vault of Squads v4, a multisig program nobody can change any more on the main network (its upgrade authority is none,
// read from two nodes on 25.12.2026). The key of the payouts is named in one spending limit of that vault: it may send the coin up to an amount a
// day without the owner, and nothing else. A deposit address is an ordinary wallet address, because wallets and exchanges derive the token
// account of the recipient themselves; so its key exists, and it signs the sweep.
//
// A transaction here is a legacy one, whose blockhash is the value of a durable nonce account. Two transactions with one value exclude each other,
// as two with one nonce do on the EVM networks, and the value moves on even when the rest of the transaction fails.

export const SOL_DECIMALS = 9;
/** The most bytes of a transaction a node accepts. */
export const SOLANA_TX_BYTES = 1232;

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes: Uint8Array): string {
  let value = 0n, text = '';
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  for (; value > 0n; value /= 58n) text = ALPHABET[Number(value % 58n)] + text;
  for (const byte of bytes) { if (byte) break; text = '1' + text; }
  return text;
}
/** The bytes of a base58 text of exactly `length` bytes; null for anything else. */
export function readBase58(text: string, length: number): Uint8Array | null {
  if (!text || text.length > length * 2) return null;
  let value = 0n;
  for (const letter of text) {
    const digit = ALPHABET.indexOf(letter);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const zeros = /^1*/.exec(text)![0].length, hex = value ? value.toString(16) : '', digits = hex.length % 2 ? '0' + hex : hex;
  return zeros + digits.length / 2 === length ? Uint8Array.from([...new Uint8Array(zeros), ...Buffer.from(digits, 'hex')]) : null;
}

/**
 * An address or another key of 32 bytes, as text. Nothing in an address checks its letters, unlike on the other networks: with one lost or changed
 * it is often another good address that nobody holds the key of. Whoever takes one from a person has to ask the network about it.
 */
export function readKey(text: string): Uint8Array {
  const key = readBase58(text, 32);
  if (!key) throw new Error('Invalid Solana address');
  return key;
}

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
export const RECENT_BLOCKHASHES = 'SysvarRecentB1ockHashes11111111111111111111';
export const SQUADS_PROGRAM = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
/** USDT of Tether on the main network, 6 decimals. */
export const SOLANA_USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Addresses that follow from others

const P = 2n ** 255n - 19n, D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
function power(base: bigint, exponent: bigint) {
  let result = 1n;
  for (let b = base % P, e = exponent; e > 0n; e >>= 1n, b = b * b % P) if (e & 1n) result = result * b % P;
  return result;
}
/** Whether the bytes are a point of ed25519, so that a private key may exist. An address of a program never is one. */
export function onCurve(key: Uint8Array): boolean {
  if (key.length !== 32) throw new Error('Invalid Solana key');
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = y * 256n + BigInt(i === 31 ? key[i] & 0x7f : key[i]);
  y %= P; // The node reads the bytes the same way: a value above the field is taken modulo it.
  const u = (y * y - 1n + P) % P, v = (D * y % P * y + 1n) % P, square = u * power(v, P - 2n) % P;
  return square === 0n || power(square, (P - 1n) / 2n) === 1n;
}

const sha256 = (...parts: (Uint8Array | string)[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();
/** The address a program signs for by itself: the first bump from 255 down whose hash is no point of the curve. */
export function programAddress(program: string, seeds: readonly Uint8Array[]): string {
  if (seeds.length > 15 || seeds.some(seed => seed.length > 32)) throw new Error('Invalid seeds');
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(...seeds, Uint8Array.of(bump), readKey(program), 'ProgramDerivedAddress');
    if (!onCurve(hash)) return base58(hash);
  }
  throw new Error('No program address');
}
/** The account of a coin that wallets and exchanges pay when they are given `owner`. */
export const tokenAccount = (owner: string, mint: string) => programAddress(ASSOCIATED_TOKEN_PROGRAM, [readKey(owner), readKey(TOKEN_PROGRAM), readKey(mint)]);

const seed = (text: string) => new TextEncoder().encode(text);
export const squadsMultisig = (createKey: string) => programAddress(SQUADS_PROGRAM, [seed('multisig'), seed('multisig'), readKey(createKey)]);
/** The wallet of a multisig: the address its money lies at. The multisig itself is another one, and coins sent to it are lost. */
export const squadsVault = (multisig: string, index = 0) => programAddress(SQUADS_PROGRAM, [seed('multisig'), readKey(multisig), seed('vault'), Uint8Array.of(index)]);
export const squadsLimit = (multisig: string, createKey: string) => programAddress(SQUADS_PROGRAM, [seed('multisig'), readKey(multisig), seed('spending_limit'), readKey(createKey)]);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Instructions

export interface SolanaAccount { key: string; signer?: boolean; writable?: boolean }
export interface SolanaInstruction { program: string; accounts: readonly SolanaAccount[]; data: Uint8Array }

function little(value: bigint | number, bytes: number): number[] {
  let rest = BigInt(value);
  if (rest < 0n || rest >= 1n << BigInt(bytes * 8)) throw new Error('Number out of range');
  return Array.from({ length: bytes }, () => { const byte = Number(rest & 0xffn); rest >>= 8n; return byte; });
}
/** Must be the first instruction: without it the value of the nonce account is no blockhash the network knows. */
export const advanceNonce = (nonce: string, authority: string): SolanaInstruction => ({ program: SYSTEM_PROGRAM, data: Uint8Array.from(little(4, 4)),
  accounts: [{ key: nonce, writable: true }, { key: RECENT_BLOCKHASHES }, { key: authority, signer: true }] });
/** What the transaction may use and what it pays for a unit, in millionths of a lamport. */
export const computeBudget = (units: number, price: bigint): SolanaInstruction[] => [
  { program: COMPUTE_BUDGET_PROGRAM, accounts: [], data: Uint8Array.from([2, ...little(units, 4)]) },
  { program: COMPUTE_BUDGET_PROGRAM, accounts: [], data: Uint8Array.from([3, ...little(price, 8)]) }];
/** Makes the token account of `owner`; does nothing when it is there. */
export const createTokenAccount = (payer: string, owner: string, mint: string): SolanaInstruction => ({ program: ASSOCIATED_TOKEN_PROGRAM, data: Uint8Array.of(1),
  accounts: [{ key: payer, signer: true, writable: true }, { key: tokenAccount(owner, mint), writable: true }, { key: owner }, { key: mint }, { key: SYSTEM_PROGRAM }, { key: TOKEN_PROGRAM }] });
/** Coins between two token accounts. The network checks the coin and its decimals. */
export const transferChecked = (t: { from: string; to: string; owner: string; mint: string; amount: bigint; decimals: number }): SolanaInstruction => ({
  program: TOKEN_PROGRAM, data: Uint8Array.from([12, ...little(t.amount, 8), ...little(t.decimals, 1)]),
  accounts: [{ key: t.from, writable: true }, { key: t.mint }, { key: t.to, writable: true }, { key: t.owner, signer: true }] });

const LIMIT_USE = sha256('global:spending_limit_use').subarray(0, 8);
export interface LimitPayment { multisig: string; vault: string; limit: string; member: string; to: string; mint: string; amount: bigint; decimals: number; memo: string }
/** A payout: the vault pays `to` out of the limit `member` is named in. The memo stays in the network, so it carries the number of the payout only. */
export function limitPayment(p: LimitPayment): SolanaInstruction {
  const memo = new TextEncoder().encode(p.memo);
  return { program: SQUADS_PROGRAM, data: Uint8Array.from([...LIMIT_USE, ...little(p.amount, 8), ...little(p.decimals, 1), 1, ...little(memo.length, 4), ...memo]),
    accounts: [{ key: p.multisig }, { key: p.member, signer: true }, { key: p.limit, writable: true }, { key: p.vault, writable: true }, { key: p.to, writable: true },
      { key: SYSTEM_PROGRAM }, { key: p.mint }, { key: tokenAccount(p.vault, p.mint), writable: true }, { key: tokenAccount(p.to, p.mint), writable: true }, { key: TOKEN_PROGRAM }] };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Transactions

function compact(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new Error('Number out of range');
  const out = [];
  for (let rest = value; ; rest >>= 7) { if (rest < 0x80) return [...out, rest]; out.push(rest & 0x7f | 0x80); }
}
/** The bytes every signer signs. `payer` pays the fee and signs first; `blockhash`: the value of the nonce account, or a recent block. */
export function solanaMessage(payer: string, blockhash: string, instructions: readonly SolanaInstruction[]): Uint8Array {
  const roles = new Map<string, { signer: boolean; writable: boolean }>([[payer, { signer: true, writable: true }]]);
  const add = (key: string, signer = false, writable = false) => {
    const held = roles.get(key);
    roles.set(key, { signer: signer || !!held?.signer, writable: writable || !!held?.writable });
  };
  for (const i of instructions) i.accounts.forEach(a => add(a.key, a.signer, a.writable));
  for (const i of instructions) add(i.program);
  const rank = ([, r]: [string, { signer: boolean; writable: boolean }]) => (r.signer ? 0 : 2) + (r.writable ? 0 : 1);
  const sorted = [...roles].sort((a, b) => rank(a) - rank(b)); // The payer was put in first and the sort keeps the order of equals.
  const keys = sorted.map(([key]) => key), count = (test: number) => sorted.filter(entry => rank(entry) === test).length;
  if (keys.length > 256) throw new Error('Too many accounts');
  return Uint8Array.from([count(0) + count(1), count(1), count(3), ...compact(keys.length), ...keys.flatMap(key => [...readKey(key)]), ...readKey(blockhash),
    ...compact(instructions.length), ...instructions.flatMap(i => [keys.indexOf(i.program), ...compact(i.accounts.length), ...i.accounts.map(a => keys.indexOf(a.key)),
      ...compact(i.data.length), ...i.data])]);
}

export interface SolanaMessage { signers: string[]; payer: string; blockhash: string; instructions: SolanaInstruction[] }
/** The message read back, null when a byte is out of place. What is signed or was saved is compared with what was meant by this. */
export function readSolanaMessage(bytes: Uint8Array): SolanaMessage | null {
  let at = 0;
  const take = (length: number) => { if (at + length > bytes.length) throw new RangeError(); return bytes.subarray(at, at += length); };
  const number = () => {
    let value = 0;
    for (let i = 0; i < 3; i++) { const byte = take(1)[0]; value |= (byte & 0x7f) << 7 * i; if (byte < 0x80) { if (i && !byte) throw new RangeError(); return value; } }
    throw new RangeError();
  };
  try {
    const [signed, readSigned, readOnly] = take(3);
    if (signed & 0x80) return null; // A versioned message: the gateway writes none.
    const keys = Array.from({ length: number() }, () => base58(take(32)));
    if (!signed || readSigned >= signed || signed + readOnly > keys.length || new Set(keys).size !== keys.length) return null;
    const account = (index: number): SolanaAccount => {
      if (index >= keys.length) throw new RangeError();
      const signer = index < signed, writable = signer ? index < signed - readSigned : index < keys.length - readOnly;
      return { key: keys[index], signer, writable };
    };
    const blockhash = base58(take(32));
    const instructions = Array.from({ length: number() }, () => {
      const program = account(take(1)[0]).key, accounts = [...take(number())].map(account);
      return { program, accounts, data: Uint8Array.from(take(number())) };
    });
    return at === bytes.length ? { signers: keys.slice(0, signed), payer: keys[0], blockhash, instructions } : null;
  } catch (error) { if (error instanceof RangeError) return null; throw error; }
}

const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex'), SPKI = Buffer.from('302a300506032b6570032100', 'hex');
export interface SolanaKey { readonly address: string; sign(message: Uint8Array): Uint8Array }
/** A key of this server from its 32 secret bytes. Nothing of the secret is on the object. */
export function solanaKey(secret: Uint8Array): SolanaKey {
  if (secret.length !== 32) throw new Error('Invalid Solana secret');
  const key: KeyObject = createPrivateKey({ key: Buffer.concat([PKCS8, secret]), format: 'der', type: 'pkcs8' });
  const address = base58(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(SPKI.length));
  return { address, sign: message => new Uint8Array(sign(null, message, key)) };
}
export const solanaVerifies = (address: string, message: Uint8Array, signature: Uint8Array) => signature.length === 64
  && verify(null, message, createPublicKey({ key: Buffer.concat([SPKI, readKey(address)]), format: 'der', type: 'spki' }), signature);

/** The transaction as it is sent, and its id: the first signature. Every signer of the message must have signed exactly it. */
export function solanaTransaction(message: Uint8Array, signatures: ReadonlyMap<string, Uint8Array>): { id: string; raw: Uint8Array } {
  const read = readSolanaMessage(message);
  if (!read) throw new Error('Invalid Solana message');
  const ordered = read.signers.map(address => {
    const signature = signatures.get(address);
    if (!signature || !solanaVerifies(address, message, signature)) throw new Error('Missing or wrong signature of ' + address);
    return signature;
  });
  const raw = Uint8Array.from([...compact(ordered.length), ...ordered.flatMap(s => [...s]), ...message]);
  if (raw.length > SOLANA_TX_BYTES) throw new Error('Transaction too large');
  return { id: base58(ordered[0]), raw };
}
