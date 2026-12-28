import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import type { EVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString } from '@ethereumjs/util';
import { compileGatewayContracts } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import { createTronEvm } from '../../scripts/crypto-gateway/tron-evm';
import { versionSalt } from '../../server/chain-gateway/address';
import { TRON_CHAIN_ID, TRON_NILE_CHAIN_ID, tronAddress } from '../../server/chain-gateway/tron';
import { payoutGasCap } from '../../server/chain-gateway/transaction';
import { tronDepositAddress, tronDepositAddressForSalt, tronForwarderLogic } from '../../server/chain-gateway/tron-code';

// The contracts of the TRON network on a local EVM that makes CREATE2 addresses the way TRON does. The same bytes were run by a free
// simulation on the machine of the TRON main network (docs/crypto-gateway.md).

const contracts = compileGatewayContracts({ includeTests: true }).contracts as Record<string, { bytecode: string; deployedBytecode: string }>;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const toBytes = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const keccak = (data: string | Uint8Array) => hex(keccak_256(typeof data === 'string' ? new TextEncoder().encode(data) : data));
const word = (v: string | bigint | number) => typeof v === 'string' ? v.replace(/^0x/, '').toLowerCase().padStart(64, '0') : BigInt(v).toString(16).padStart(64, '0');
const selector = (signature: string) => '0x' + keccak(signature).slice(0, 8);
const topic = (signature: string) => keccak(signature);
/** An ABI bytes argument: its length and its data padded to whole words. */
const blob = (data: string) => { const d = data.replace(/^0x/, ''); return word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); };

const DEPLOYER = '0x1000000000000000000000000000000000000001', STRANGER = '0x5000000000000000000000000000000000000005';
const PAYER = '0x5eeb000000000000000000000000000000000005', SWEEPER = '0x5eeb000000000000000000000000000000000006';
const NEXT = '0x5eeb000000000000000000000000000000000007', HOME = '0x7000000000000000000000000000000000000007';
const keys = [1, 2, 3].map(i => toBytes(keccak('tron owner ' + i))).map(key => ({ key,
  address: '0x' + keccak(secp256k1.getPublicKey(key, false).slice(1)).slice(24) })).sort((a, b) => a.address < b.address ? -1 : 1);
const player = (n: number) => '0x' + (0x9000000000000000000000000000000000000000n + BigInt(n)).toString(16).padStart(40, '0');
const id = (n: number) => '0x' + keccak('payment ' + n), who = (n: number) => '0x' + keccak('player ' + n);
const DAY = 86_400n, START = 1_800_000_000n, USD = 1_000_000n;
interface Limits { minimum: bigint; maximum: bigint; playerDay: bigint; casinoDay: bigint; reserve: bigint; withdrawals: number; singleBps: number; playerBps: number; casinoBps: number }
const LIMITS: Limits = { minimum: 1n * USD, maximum: 500n * USD, playerDay: 1000n * USD, casinoDay: 2000n * USD, reserve: 100n * USD, withdrawals: 3, singleBps: 5000, playerBps: 6000, casinoBps: 9000 };
const limitWords = (l: Limits) => Object.values(l).map(v => word(BigInt(v))).join('');

interface Result { ok: boolean; value: string; created?: string; logs: { address: string; topics: string[]; data: string }[]; energy: bigint }
class Chain {
  time = START;
  constructor(readonly evm: EVM) {}
  static async start(chainId = TRON_NILE_CHAIN_ID) {
    const chain = new Chain(await createTronEvm(chainId));
    for (const a of [DEPLOYER, STRANGER, PAYER, SWEEPER]) await chain.evm.stateManager.putAccount(createAddressFromString(a), createAccount({ balance: 10n ** 21n }));
    return chain;
  }
  async call(from: string, to: string | undefined, data: string, value = 0n): Promise<Result> {
    const header = { number: 1n, timestamp: this.time, coinbase: createAddressFromString(DEPLOYER), difficulty: 0n, prevRandao: new Uint8Array(32), gasLimit: 30_000_000n,
      baseFeePerGas: 1n, getBlobGasPrice: () => undefined };
    // A transaction of its own: transient storage must not outlive the call.
    this.evm.transientStorage.clear();
    const r = await this.evm.runCall({ block: { header }, caller: createAddressFromString(from), to: to ? createAddressFromString(to) : undefined, data: toBytes(data), value, gasLimit: 20_000_000n });
    return { ok: !r.execResult.exceptionError, energy: r.execResult.executionGasUsed, value: hex(r.execResult.returnValue), created: r.createdAddress?.toString().toLowerCase(),
      logs: (r.execResult.logs ?? []).map(([address, topics, payload]) => ({ address: '0x' + hex(address), topics: topics.map(t => hex(t)), data: hex(payload) })) };
  }
  async deploy(name: string, args = '') {
    const r = await this.call(DEPLOYER, undefined, contracts[name].bytecode + args);
    assert.ok(r.ok && r.created, 'deploy ' + name);
    return r.created!;
  }
  async view(to: string, data: string) { const r = await this.call(STRANGER, to, data); assert.ok(r.ok, 'view'); return r.value; }
  async balance(token: string, owner: string) { return BigInt('0x' + await this.view(token, selector('balanceOf(address)') + word(owner))); }
  mint(token: string, to: string, amount: bigint) { return this.call(DEPLOYER, token, selector('mint(address,uint256)') + word(to) + word(amount)); }
}

const vaultArgs = (token: string, o: { payer?: string; limits?: Limits; owners?: string[]; threshold?: number; delay?: bigint } = {}) => {
  const owners = o.owners ?? keys.map(k => k.address);
  return word(token) + word(o.payer ?? PAYER) + word(o.delay ?? DAY) + limitWords(o.limits ?? LIMITS) + word(14n * 32n) + word(o.threshold ?? 2)
    + word(owners.length) + owners.map(word).join('');
};
async function vaultChain(o: Parameters<typeof vaultArgs>[1] = {}, held = 10_000n * USD) {
  const chain = await Chain.start(), token = await chain.deploy('TestTronToken'), vault = await chain.deploy('RoyalTronVault', vaultArgs(token, o));
  if (held) await chain.mint(token, vault, held);
  return { chain, token, vault };
}
const payData = (number: number, n: number, p: number, recipient: string, amount: bigint, deadline: bigint) =>
  selector('pay(uint64,bytes32,bytes32,address,uint128,uint64)') + word(number) + word(id(n)) + word(who(p)) + word(recipient) + word(amount) + word(deadline);
const YES = word(1), NO = word(0);
const sequence = async (chain: Chain, at: string) => BigInt('0x' + await chain.view(at, selector('sequence()')));
/** minimum, maximum, playerDay, casinoDay, playerLeft, casinoLeft, surplus, slots, included */
const quote = async (chain: Chain, vault: string, p: number, n: number) => {
  const answer = await chain.view(vault, selector('quote(bytes32,bytes32)') + word(who(p)) + word(id(n)));
  return answer.match(/.{64}/g)!.map(w => BigInt('0x' + w));
};

// EIP-712 of the owners' orders, computed here on its own. The chain id is the salt, so a wallet signs whatever network it shows.
const domain = (vault: string, chainId = TRON_NILE_CHAIN_ID) => keccak(toBytes(keccak('EIP712Domain(string name,string version,address verifyingContract,bytes32 salt)')
  + keccak('Royal TRON vault') + keccak('1') + word(vault) + word(chainId)));
const typed = (vault: string, struct: string, chainId?: number) => toBytes(keccak(toBytes('1901' + domain(vault, chainId) + struct)));
const withdrawalStruct = (to: string, dollars: bigint, cents: bigint, number: number, deadline: bigint) => keccak(toBytes(
  keccak('Withdrawal(string recipient,uint256 dollars,uint256 cents,uint256 number,uint256 deadline)') + keccak(tronAddress(to)) + word(dollars) + word(cents) + word(number) + word(deadline)));
const orderStruct = (target: string, value: bigint, data: string, number: number, deadline: bigint) => keccak(toBytes(
  keccak('Order(address target,uint256 value,bytes data,uint256 number,uint256 deadline)') + word(target) + word(value) + keccak(toBytes(data)) + word(number) + word(deadline)));
const sign = (digest: Uint8Array, signers = keys.slice(0, 2)) => signers.map(({ key }) => {
  const s = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' });
  return hex(s.slice(1)) + (27 + s[0]).toString(16);
}).join('');
const withdrawData = (to: string, dollars: bigint, cents: bigint, deadline: bigint, signatures: string) =>
  selector('withdraw(address,uint256,uint256,uint256,bytes)') + word(to) + word(dollars) + word(cents) + word(deadline) + word(5 * 32) + blob(signatures);
const orderData = (target: string, value: bigint, data: string, deadline: bigint, signatures: string) => {
  const first = blob(data);
  return selector('order(address,uint256,bytes,uint256,bytes)') + word(target) + word(value) + word(5 * 32) + word(deadline) + word(5 * 32 + first.length / 2) + first + blob(signatures);
};
const orders = new WeakMap<Chain, number>();
/** An order signed by the owners, by the next number, sent by a stranger. */
async function ordered(chain: Chain, vault: string, target: string, data: string, value = 0n) {
  const number = orders.get(chain) ?? 0, deadline = chain.time + 600n;
  const r = await chain.call(STRANGER, vault, orderData(target, value, data, deadline, sign(typed(vault, orderStruct(target, value, data, number, deadline)))));
  if (r.ok) orders.set(chain, number + 1);
  return r;
}

describe('TRON deposit factory', () => {
  const sweepData = (number: number, salts: string[], token: string) =>
    selector('sweep(uint64,bytes32[],address)') + word(number) + word(96) + word(token) + word(salts.length) + salts.map(word).join('');
  const forwardData = (salts: string[], token: string) => selector('forward(bytes32[],address)') + word(64) + word(token) + word(salts.length) + salts.map(word).join('');
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-9222-222222222222';
  async function factoryChain() {
    const chain = await Chain.start(), token = await chain.deploy('TestTronToken'), factory = await chain.deploy('RoyalTronDepositFactory', word(HOME) + word(SWEEPER));
    const logic = tronForwarderLogic(factory, HOME);
    return { chain, token, factory, logic };
  }

  it('makes the addresses the server computes, with the prefix of TRON', async () => {
    const { chain, factory, logic } = await factoryChain();
    assert.equal(await chain.view(factory, selector('implementation()')), word(logic));
    assert.equal(await chain.view(logic, selector('treasury()')), word(HOME));
    assert.equal(await chain.view(logic, selector('factory()')), word(factory));
    for (const account of [A, B]) for (const version of [0, 1, 7]) {
      const onChain = await chain.view(factory, selector('depositAddress(bytes32)') + word(versionSalt(account, version)));
      assert.equal(onChain, word(tronDepositAddress(factory, HOME, account, version)));
    }
  });

  it('collects by the next number only, and once per number', async () => {
    const { chain, token, factory } = await factoryChain(), salts = [versionSalt(A, 0), versionSalt(B, 0)], homes = salts.map(s => tronDepositAddressForSalt(factory, HOME, s));
    await chain.mint(token, homes[0], 25n * USD);
    await chain.mint(token, homes[1], 5n * USD);
    for (const [from, number] of [[STRANGER, 0], [HOME, 0], [SWEEPER, 1]] as const) assert.equal((await chain.call(from, factory, sweepData(number, salts, token))).ok, false);
    const done = await chain.call(SWEEPER, factory, sweepData(0, salts, token));
    assert.deepEqual([done.ok, done.value, await chain.balance(token, HOME)], [true, YES, 30n * USD]);
    assert.deepEqual(done.logs.filter(l => l.topics[0] === topic('Swept(bytes32,address,address,uint256)')).map(l => [l.topics[1], l.topics[2], l.topics[3], l.data]),
      homes.map((home, i) => [word(salts[i]), word(home), word(token), word([25n * USD, 5n * USD][i])]));
    assert.equal(await sequence(chain, factory), 1n);
    // A copy of the same work, or an old one that comes late, is refused as a whole.
    assert.equal((await chain.call(SWEEPER, factory, sweepData(0, salts, token))).ok, false);
    await chain.mint(token, homes[0], 3n * USD);
    assert.equal((await chain.call(SWEEPER, factory, sweepData(1, [salts[0]], token))).value, YES);
    assert.equal(await chain.balance(token, HOME), 33n * USD);
  });

  it('uses up the number and moves nothing when one address is refused', async () => {
    const { chain, token, factory } = await factoryChain(), salts = [versionSalt(A, 0), versionSalt(B, 0)], homes = salts.map(s => tronDepositAddressForSalt(factory, HOME, s));
    for (const home of homes) await chain.mint(token, home, 5n * USD);
    await chain.call(DEPLOYER, token, selector('setBlacklisted(address,bool)') + word(homes[1]) + word(1));
    const refused = await chain.call(SWEEPER, factory, sweepData(0, salts, token));
    assert.deepEqual([refused.ok, refused.value, refused.logs.map(l => l.topics)], [true, NO, [[topic('Refused(uint64)'), word(0)]]]);
    assert.deepEqual([await chain.balance(token, homes[0]), await chain.balance(token, HOME), await sequence(chain, factory)], [5n * USD, 0n, 1n]);
    assert.equal((await chain.call(SWEEPER, factory, sweepData(1, [salts[0]], token))).value, YES);
    // A token without code is refused the same way.
    assert.equal((await chain.call(SWEEPER, factory, sweepData(2, [salts[0]], player(1)))).value, NO);
  });

  it('lets the treasury collect without a number and name another sweeper; nobody else', async () => {
    const { chain, token, factory, logic } = await factoryChain(), salt = versionSalt(A, 0), home = tronDepositAddressForSalt(factory, HOME, salt);
    await chain.mint(token, home, 5n * USD);
    for (const from of [STRANGER, SWEEPER]) {
      assert.equal((await chain.call(from, factory, forwardData([salt], token))).ok, false);
      assert.equal((await chain.call(from, factory, selector('setSweeper(address)') + word(NEXT))).ok, false);
    }
    assert.equal((await chain.call(HOME, factory, forwardData([salt], token))).ok, true);
    assert.deepEqual([await chain.balance(token, HOME), await sequence(chain, factory)], [5n * USD, 0n]);
    assert.equal((await chain.call(HOME, factory, selector('setSweeper(address)') + word(0))).ok, false);
    assert.equal((await chain.call(HOME, factory, selector('setSweeper(address)') + word(NEXT))).ok, true);
    assert.equal((await chain.call(SWEEPER, factory, sweepData(0, [salt], token))).ok, false);
    assert.equal((await chain.call(NEXT, factory, sweepData(0, [salt], token))).value, YES);
    // Only the factory moves the logic and its clones.
    for (const at of [home, logic]) assert.equal((await chain.call(HOME, at, selector('sweep(address)') + word(token))).ok, false);
  });

  it('forwards the network coin and money sent to the logic by mistake', async () => {
    const { chain, token, factory, logic } = await factoryChain(), salt = versionSalt(A, 0), home = tronDepositAddressForSalt(factory, HOME, salt);
    await chain.call(STRANGER, home, '0x', 7n);
    await chain.mint(token, logic, 2n * USD);
    const native = selector('sweepNative(bytes32[])') + word(32) + word(1) + word(salt);
    assert.equal((await chain.call(STRANGER, factory, native)).ok, false);
    assert.equal((await chain.call(SWEEPER, factory, native)).ok, true);
    assert.equal((await chain.evm.stateManager.getAccount(createAddressFromString(HOME)))?.balance, 7n);
    assert.equal((await chain.call(SWEEPER, factory, selector('sweepImplementation(address)') + word(token))).ok, true);
    assert.equal(await chain.balance(token, HOME), 2n * USD);
  });
});

describe('TRON vault', () => {
  it('starts on TRON only, with settings that make sense', async () => {
    for (const chainId of [TRON_CHAIN_ID, TRON_NILE_CHAIN_ID, 1, 84532]) {
      const chain = await Chain.start(chainId), token = await chain.deploy('TestTronToken');
      assert.equal((await chain.call(DEPLOYER, undefined, contracts.RoyalTronVault.bytecode + vaultArgs(token))).ok, chainId > 1e6, String(chainId));
    }
    const chain = await Chain.start(), token = await chain.deploy('TestTronToken'), owner = keys[0].address;
    const wrong: [string, Parameters<typeof vaultArgs>[1]][] = [
      ['payer is an owner', { payer: owner }], ['payer is zero', { payer: '0x' + '0'.repeat(40) }], ['payer is the token', { payer: token }], ['no delay', { delay: 0n }],
      ['no owners', { owners: [], threshold: 0 }], ['threshold zero', { threshold: 0 }], ['threshold above owners', { threshold: 4 }],
      ['twice the same owner', { owners: [owner, owner] }], ['zero owner', { owners: [owner, '0x' + '0'.repeat(40)] }], ['the token owns', { owners: [owner, token] }],
      ['eleven owners', { owners: Array.from({ length: 11 }, (_, i) => player(i + 1)) }],
      ...(Object.entries({ minimum: 0n, maximum: 0n, playerDay: 1n, casinoDay: 1n, reserve: 0n, withdrawals: 0, singleBps: 0, playerBps: 1, casinoBps: 10_001 })
        .map(([name, value]) => [name, { limits: { ...LIMITS, [name]: value } }] as [string, Parameters<typeof vaultArgs>[1]])),
    ];
    for (const [name, o] of wrong) assert.equal((await chain.call(DEPLOYER, undefined, contracts.RoyalTronVault.bytecode + vaultArgs(token, o))).ok, false, name);
    const noCode = await chain.call(DEPLOYER, undefined, contracts.RoyalTronVault.bytecode + vaultArgs(player(1)));
    assert.equal(noCode.ok, false);
  });

  it('writes addresses as TRON wallets do', async () => {
    const { chain, vault } = await vaultChain();
    for (const address of ['0xa614f803b6fd780986a42c78ec9c7f77e6ded13c', '0x' + '0'.repeat(40), '0x' + 'f'.repeat(40), player(1)]) {
      const text = Buffer.from((await chain.view(vault, selector('tronAddress(address)') + word(address))).slice(128, 128 + 68), 'hex').toString();
      assert.equal(text, tronAddress(address));
    }
    assert.equal(tronAddress('0xa614f803b6fd780986a42c78ec9c7f77e6ded13c'), 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
  });

  it('pays within the limits by the next number, although the token answers false', async () => {
    const { chain, token, vault } = await vaultChain();
    const paid = await chain.call(PAYER, vault, payData(0, 1, 1, player(1), 200n * USD, chain.time + 60n));
    assert.deepEqual([paid.ok, paid.value, await chain.balance(token, player(1)), await chain.balance(token, vault)], [true, YES, 200n * USD, 9_800n * USD]);
    const log = paid.logs.find(l => l.address === vault)!;
    assert.deepEqual([log.topics, log.data], [[topic('Paid(bytes32,bytes32,uint64,address,uint128)'), word(id(1)), word(who(1)), word(0)], word(player(1)) + word(200n * USD)]);
    // The same call again, another number, another caller: nothing moves and no number is used.
    for (const [from, number] of [[PAYER, 0], [PAYER, 2], [STRANGER, 1], [keys[0].address, 1], [SWEEPER, 1]] as const) {
      assert.equal((await chain.call(from, vault, payData(number, 2, 1, player(1), 200n * USD, chain.time + 60n))).ok, false);
    }
    assert.equal(await sequence(chain, vault), 1n);
    assert.equal(await chain.balance(token, player(1)), 200n * USD);
    // An owner is a recipient like any other: a payout to one must not hold up those behind it.
    assert.equal((await chain.call(PAYER, vault, payData(1, 2, 2, keys[1].address, 10n * USD, chain.time))).value, YES);
  });

  it('pays and gives out the whole sum or nothing once the token keeps a fee', async () => {
    const chain = await Chain.start(), token = await chain.deploy('TestFeeToken'), vault = await chain.deploy('RoyalTronVault', vaultArgs(token)), t = chain.time;
    await chain.mint(token, vault, 1_000n * USD);
    const out = withdrawData(player(2), 10n, 0n, t, sign(typed(vault, withdrawalStruct(player(2), 10n, 0n, 0, t))));
    await chain.call(DEPLOYER, token, selector('setFee(uint256)') + word(USD));
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), 10n * USD, t))).ok, false);
    assert.equal((await chain.call(STRANGER, vault, out)).ok, false);
    assert.deepEqual([await sequence(chain, vault), await chain.balance(token, vault)], [0n, 1_000n * USD]);
    await chain.call(DEPLOYER, token, selector('setFee(uint256)') + word(0));
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), 10n * USD, t))).value, YES);
    assert.equal((await chain.call(STRANGER, vault, out)).ok, true);
    assert.deepEqual([await chain.balance(token, player(1)), await chain.balance(token, player(2))], [10n * USD, 10n * USD]);
  });

  it('uses up the number without paying whenever a payment does not fit', async () => {
    const { chain, token, vault } = await vaultChain();
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), 400n * USD, chain.time))).value, YES);
    const t = chain.time;
    const refused: [string, string][] = [
      ['late', payData(1, 2, 2, player(2), 10n * USD, t - 1n)], ['the same payment', payData(1, 1, 2, player(2), 10n * USD, t)],
      ['below the minimum', payData(1, 2, 2, player(2), USD - 1n, t)], ['above the maximum', payData(1, 2, 2, player(2), 500n * USD + 1n, t)],
      ['to nobody', payData(1, 2, 2, '0x' + '0'.repeat(40), 10n * USD, t)], ['to the token', payData(1, 2, 2, token, 10n * USD, t)],
      ['to the vault', payData(1, 2, 2, vault, 10n * USD, t)],
      ['to the payer', payData(1, 2, 2, PAYER, 10n * USD, t)],
      ['without an id', payData(1, 2, 2, player(2), 10n * USD, t).replace(word(id(2)), word(0))], ['without a player', payData(1, 2, 2, player(2), 10n * USD, t).replace(word(who(2)), word(0))],
    ];
    let number = 1;
    for (const [name, data] of refused) {
      const r = await chain.call(PAYER, vault, data.slice(0, 10) + word(number) + data.slice(74));
      assert.deepEqual([r.ok, r.value, r.logs.map(l => l.topics[0])], [true, NO, [topic('Refused(bytes32,uint64)')]], name);
      assert.equal(await sequence(chain, vault), BigInt(++number), name);
    }
    assert.equal(await chain.balance(token, vault), 9_600n * USD);
    // A blacklisted vault pays nobody; the number is used up and nothing is recorded as paid.
    await chain.call(DEPLOYER, token, selector('setBlacklisted(address,bool)') + word(vault) + word(1));
    assert.equal((await chain.call(PAYER, vault, payData(number, 3, 3, player(3), 10n * USD, t))).value, NO);
    assert.equal((await quote(chain, vault, 3, 3))[8], 0n);
  });

  it('counts the last 24 hours of a player and of the casino, and gives them back after a day', async () => {
    const { chain, vault } = await vaultChain();
    const pay = async (n: number, p: number, usd: bigint) => (await chain.call(PAYER, vault, payData(Number(await sequence(chain, vault)), n, p, player(p), usd * USD, chain.time))).value === YES;
    assert.ok(await pay(1, 1, 500n) && await pay(2, 1, 400n));
    assert.equal(await pay(3, 1, 101n), false);
    assert.ok(await pay(4, 1, 100n));
    assert.equal(await pay(5, 1, 1n), false);
    const full = await quote(chain, vault, 1, 1);
    assert.deepEqual([full[4], full[5], full[7], full[8]], [0n, 1000n * USD, 0n, 1n]);
    chain.time += DAY / 2n;
    assert.ok(await pay(6, 2, 500n) && await pay(7, 3, 499n));
    assert.equal(await pay(8, 4, 2n), false);
    assert.ok(await pay(9, 4, 1n));
    chain.time = START + DAY - 1n;
    assert.equal(await pay(10, 5, 1n), false);
    chain.time = START + DAY;
    assert.ok(await pay(11, 1, 500n));
    assert.equal((await quote(chain, vault, 1, 1))[8], 0n);
  });

  it('keeps shares of the balance and the reserve', async () => {
    const { chain, token, vault } = await vaultChain({ limits: { ...LIMITS, singleBps: 2000, playerBps: 2000, casinoBps: 2500 } }, 400n * USD);
    const q = await quote(chain, vault, 1, 1);
    assert.deepEqual(q.slice(0, 7), [1n, 80n, 80n, 100n, 80n, 100n, 300n].map(v => v * USD));
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), 80n * USD + 1n, chain.time))).value, NO);
    assert.equal((await chain.call(PAYER, vault, payData(1, 1, 1, player(1), 80n * USD, chain.time))).value, YES);
    // A quarter of the 400 of the day, however it is split: 20 are left of it, though the vault holds 320 now.
    assert.deepEqual((await quote(chain, vault, 2, 2)).slice(1, 7), [80n, 80n, 100n, 80n, 20n, 220n].map(v => v * USD));
    const low = await vaultChain({ limits: { ...LIMITS, singleBps: 10_000, playerBps: 10_000, casinoBps: 10_000 } }, 110n * USD);
    assert.equal((await low.chain.call(PAYER, low.vault, payData(0, 1, 1, player(1), 10n * USD + 1n, low.chain.time))).value, NO);
    assert.equal((await low.chain.call(PAYER, low.vault, payData(1, 1, 1, player(1), 10n * USD, low.chain.time))).value, YES);
    assert.equal(await low.chain.balance(low.token, low.vault), 100n * USD);
    void token;
  });

  it('remembers 200 payments a day and pays no more until the oldest is a day old', async () => {
    const wide = { ...LIMITS, withdrawals: 1000, casinoBps: 10_000, singleBps: 5000, playerBps: 6000 };
    const { chain, vault } = await vaultChain({ limits: wide });
    const energy: bigint[] = [];
    for (let n = 0; n < 200; n++) {
      const paid = await chain.call(PAYER, vault, payData(n, n, n, player(n + 1), USD, chain.time));
      assert.equal(paid.value, YES, String(n)); energy.push(paid.energy);
      if (n === 0) chain.time += 10n;
    }
    // A payment reads the whole last day: the busiest one still fits the ceiling with the third on top that the gateway asks for,
    // even where the transfer itself takes 130 285 energy (USDT to an address without any, measured on 25.12.2026).
    assert.ok((130_285n + energy[199]) * 13n / 10n < payoutGasCap({ id: 'tron' }), String(energy[199]));
    assert.equal((await quote(chain, vault, 500, 500))[7], 0n);
    assert.equal((await chain.call(PAYER, vault, payData(200, 200, 200, player(1), USD, chain.time))).value, NO);
    chain.time = START + DAY;
    // The very first payment is a day old: one place, no more.
    assert.equal((await chain.call(PAYER, vault, payData(201, 201, 201, player(1), USD, chain.time))).value, YES);
    assert.equal((await chain.call(PAYER, vault, payData(202, 202, 202, player(1), USD, chain.time))).value, NO);
    assert.equal((await quote(chain, vault, 199, 199))[8], 1n);
  });

  it('gives a stuck number up without a payment', async () => {
    const { chain, vault } = await vaultChain(), skip = (n: number) => selector('skip(uint64)') + word(n);
    for (const [from, n] of [[STRANGER, 0], [PAYER, 1], [keys[0].address, 0]] as const) assert.equal((await chain.call(from, vault, skip(n))).ok, false);
    const done = await chain.call(PAYER, vault, skip(0));
    assert.deepEqual([done.ok, done.logs.map(l => l.topics)], [true, [[topic('Refused(bytes32,uint64)'), word(0), word(0)]]]);
    // The payment signed for that number comes late and pays nothing.
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), USD, chain.time))).ok, false);
    assert.equal((await chain.call(PAYER, vault, payData(1, 1, 1, player(1), USD, chain.time))).value, YES);
  });

  it('takes money of the casino out by the signatures of the owners alone', async () => {
    const { chain, token, vault } = await vaultChain(), to = player(77), t = chain.time + 600n;
    const digest = typed(vault, withdrawalStruct(to, 123n, 45n, 0, t));
    assert.equal(await chain.view(vault, selector('withdrawalDigest(address,uint256,uint256,uint256)') + word(to) + word(123) + word(45) + word(t)), hex(digest));
    const good = sign(digest);
    const wrong: [string, string][] = [
      ['one owner of two', withdrawData(to, 123n, 45n, t, sign(digest, keys.slice(0, 1)))], ['the same owner twice', withdrawData(to, 123n, 45n, t, sign(digest, [keys[0], keys[0]]))],
      ['out of order', withdrawData(to, 123n, 45n, t, sign(digest, [keys[1], keys[0]]))], ['more signatures', withdrawData(to, 123n, 45n, t, sign(digest, keys))],
      ['another amount', withdrawData(to, 124n, 45n, t, good)], ['another recipient', withdrawData(player(78), 123n, 45n, t, good)],
      ['another deadline', withdrawData(to, 123n, 45n, t + 1n, good)], ['another number', withdrawData(to, 123n, 45n, t, sign(typed(vault, withdrawalStruct(to, 123n, 45n, 1, t))))],
      ['another network', withdrawData(to, 123n, 45n, t, sign(typed(vault, withdrawalStruct(to, 123n, 45n, 0, t), TRON_CHAIN_ID)))],
      ['another vault', withdrawData(to, 123n, 45n, t, sign(typed(player(5), withdrawalStruct(to, 123n, 45n, 0, t))))],
      ['no signature', withdrawData(to, 123n, 45n, t, '')], ['a stranger', withdrawData(to, 123n, 45n, t, sign(digest, [{ key: toBytes(keccak('x')), address: '' }, keys[2]]))],
      ['a hundred cents', withdrawData(to, 123n, 100n, t, sign(typed(vault, withdrawalStruct(to, 123n, 100n, 0, t))))],
      ['nothing', withdrawData(to, 0n, 0n, t, sign(typed(vault, withdrawalStruct(to, 0n, 0n, 0, t))))],
      ['more than there is', withdrawData(to, 10_001n, 0n, t, sign(typed(vault, withdrawalStruct(to, 10_001n, 0n, 0, t))))],
      ['late', withdrawData(to, 123n, 45n, chain.time - 1n, sign(typed(vault, withdrawalStruct(to, 123n, 45n, 0, chain.time - 1n))))],
    ];
    for (const [name, data] of wrong) assert.equal((await chain.call(STRANGER, vault, data)).ok, false, name);
    const n = secp256k1.Point.CURVE().n, high = good.slice(0, 64) + word(n - BigInt('0x' + good.slice(64, 128))) + (good.slice(128, 130) === '1b' ? '1c' : '1b') + good.slice(130);
    assert.equal((await chain.call(STRANGER, vault, withdrawData(to, 123n, 45n, t, high))).ok, false, 'the twin of a signature');
    const done = await chain.call(STRANGER, vault, withdrawData(to, 123n, 45n, t, good));
    assert.equal(done.ok, true);
    assert.equal(await chain.balance(token, to), 123_450_000n);
    assert.deepEqual(done.logs.find(l => l.address === vault)!.topics, [topic('Withdrawn(uint256,address,uint256)'), word(0), word(to)]);
    assert.equal((await chain.call(STRANGER, vault, withdrawData(to, 123n, 45n, t, good))).ok, false, 'a second time');
    // The reserve and the daily limits bind the payer, not the owners.
    const rest = sign(typed(vault, withdrawalStruct(to, 9_876n, 55n, 1, t)));
    assert.equal((await chain.call(STRANGER, vault, withdrawData(to, 9_876n, 55n, t, rest))).ok, true);
    assert.equal(await chain.balance(token, vault), 0n);
  });

  it('pauses at once and resumes only by the owners after the delay', async () => {
    const { chain, vault } = await vaultChain(), pause = selector('pause()'), t = () => chain.time;
    const schedule = (l: Limits, resume: boolean) => selector('schedule((uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16),bool)') + limitWords(l) + word(resume ? 1 : 0);
    const apply = selector('applyPending()'), cancel = selector('cancel()');
    for (const from of [STRANGER, keys[0].address]) for (const data of [pause, schedule(LIMITS, false), apply, cancel, selector('setPayer(address)') + word(NEXT)]) {
      assert.equal((await chain.call(from, vault, data)).ok, false);
    }
    for (const data of [schedule(LIMITS, false), apply, cancel, selector('setPayer(address)') + word(NEXT)]) assert.equal((await chain.call(PAYER, vault, data)).ok, false);
    assert.equal((await ordered(chain, vault, vault, schedule({ ...LIMITS, maximum: 50n * USD }, true))).ok, false, 'nothing to resume');
    assert.equal((await ordered(chain, vault, vault, schedule({ ...LIMITS, maximum: 50n * USD }, false))).ok, true);
    // The payer's pause stops payments and keeps what the owners scheduled.
    assert.equal((await chain.call(PAYER, vault, pause)).ok, true);
    assert.equal((await chain.call(PAYER, vault, pause)).ok, false);
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), USD, t()))).value, NO);
    assert.equal(await chain.view(vault, selector('paused()')), YES);
    chain.time += DAY - 1n;
    assert.equal((await ordered(chain, vault, vault, apply)).ok, false);
    chain.time += 1n;
    assert.equal((await ordered(chain, vault, vault, apply)).ok, true);
    assert.equal(await chain.view(vault, selector('paused()')), YES, 'a change without resume keeps the pause');
    assert.equal((await ordered(chain, vault, vault, schedule(LIMITS, true))).ok, true);
    assert.equal((await ordered(chain, vault, vault, cancel)).ok, true);
    assert.equal((await ordered(chain, vault, vault, cancel)).ok, false);
    assert.equal((await ordered(chain, vault, vault, schedule(LIMITS, true))).ok, true);
    chain.time += DAY;
    assert.equal((await ordered(chain, vault, vault, apply)).ok, true);
    assert.equal((await chain.call(PAYER, vault, payData(1, 1, 1, player(1), 51n * USD, t()))).value, YES);
    // The owners' own pause drops a scheduled change.
    assert.equal((await ordered(chain, vault, vault, schedule(LIMITS, false))).ok, true);
    assert.equal((await ordered(chain, vault, vault, pause)).ok, true);
    assert.equal(await chain.view(vault, selector('applyAfter()')), word(0));
    // Also when the payer was faster: the order of the owners must not fail and leave the change waiting.
    assert.equal((await ordered(chain, vault, vault, schedule(LIMITS, true))).ok, true);
    chain.time += DAY;
    assert.equal((await ordered(chain, vault, vault, apply)).ok, true);
    assert.equal((await ordered(chain, vault, vault, schedule({ ...LIMITS, maximum: 50n * USD }, false))).ok, true);
    assert.equal((await chain.call(PAYER, vault, pause)).ok, true);
    assert.notEqual(await chain.view(vault, selector('applyAfter()')), word(0));
    assert.equal((await ordered(chain, vault, vault, pause)).ok, true);
    assert.deepEqual([await chain.view(vault, selector('applyAfter()')), await chain.view(vault, selector('paused()'))], [word(0), YES]);
  });

  it('changes the payer and the owners by an order, never into one another', async () => {
    const { chain, token, vault } = await vaultChain();
    const setPayer = (a: string) => selector('setPayer(address)') + word(a);
    const setOwners = (list: string[], needed: number) => selector('setOwners(address[],uint256)') + word(64) + word(needed) + word(list.length) + list.map(word).join('');
    for (const a of [keys[0].address, vault, token, '0x' + '0'.repeat(40)]) assert.equal((await ordered(chain, vault, vault, setPayer(a))).ok, false);
    assert.equal((await ordered(chain, vault, vault, setPayer(NEXT))).ok, true);
    assert.equal((await chain.call(PAYER, vault, payData(0, 1, 1, player(1), USD, chain.time))).ok, false);
    assert.equal((await chain.call(NEXT, vault, payData(0, 1, 1, player(1), USD, chain.time))).value, YES);
    // Neither the payer, the vault and its coin, nor another contract, which has no key to sign with.
    const contract = await chain.deploy('RoyalTronVault', vaultArgs(token));
    for (const [list, needed] of [[[NEXT], 1], [[], 0], [[keys[0].address], 2], [[vault], 1], [[token], 1], [[contract], 1], [[keys[0].address, contract], 1]] as const) {
      assert.equal((await ordered(chain, vault, vault, setOwners([...list], needed))).ok, false);
    }
    assert.equal((await ordered(chain, vault, vault, setOwners([keys[2].address, player(9)], 1))).ok, true);
    const owners = await chain.view(vault, selector('getOwners()'));
    assert.equal(owners, word(32) + word(2) + word(keys[2].address) + word(player(9)));
    assert.equal(await chain.view(vault, selector('isOwner(address)') + word(keys[0].address)), NO);
    assert.equal((await ordered(chain, vault, vault, setPayer(PAYER))).ok, false, 'the old owners order nothing');
    const t = chain.time, one = sign(typed(vault, withdrawalStruct(player(1), 1n, 0n, 2, t)), [keys[2]]);
    assert.equal((await chain.call(STRANGER, vault, withdrawData(player(1), 1n, 0n, t, one))).ok, true);
  });

  it('carries any other order of the owners, the network coin included', async () => {
    const { chain, vault } = await vaultChain(), factory = await chain.deploy('RoyalTronDepositFactory', word(vault) + word(SWEEPER));
    assert.equal((await ordered(chain, vault, factory, selector('setSweeper(address)') + word(NEXT))).ok, true);
    assert.equal(await chain.view(factory, selector('sweeper()')), word(NEXT));
    assert.equal((await chain.call(STRANGER, vault, '0x', 9n)).ok, true);
    assert.equal((await ordered(chain, vault, player(3), '0x', 9n)).ok, true);
    assert.equal((await chain.evm.stateManager.getAccount(createAddressFromString(player(3))))?.balance, 9n);
    const t = chain.time;
    assert.equal(await chain.view(vault, selector('orderDigest(address,uint256,bytes,uint256)') + word(player(3)) + word(1) + word(128) + word(t) + blob('0xaabb')),
      hex(typed(vault, orderStruct(player(3), 1n, '0xaabb', 2, t))));
  });

  it('refuses a second payment from inside the transfer', async () => {
    const chain = await Chain.start(), token = await chain.deploy('TestReentrantToken'), payer = await chain.deploy('TestReentrantPayer');
    const vault = await chain.deploy('RoyalTronVault', vaultArgs(token, { payer }));
    await chain.mint(token, vault, 10_000n * USD);
    const args = (data: string) => word(32) + blob(data);
    await chain.call(DEPLOYER, payer, selector('setModule(address)') + word(vault));
    await chain.call(DEPLOYER, token, selector('setHook(address)') + word(payer));
    for (const again of [payData(1, 2, 2, player(2), USD, chain.time), selector('skip(uint64)') + word(0)]) {
      const at = Number(await sequence(chain, vault));
      await chain.call(DEPLOYER, payer, selector('setAgain(bytes)') + args(again.slice(0, 10) + (again.length > 80 ? word(at) + again.slice(74) : word(at))));
      assert.equal((await chain.call(DEPLOYER, payer, selector('forward(bytes)') + args(payData(at, at + 10, 1, player(1), USD, chain.time)))).ok, true);
      assert.deepEqual([await chain.view(payer, selector('tried()')), await chain.view(payer, selector('reentered()'))], [YES, NO]);
      assert.equal(await sequence(chain, vault), BigInt(at + 1));
    }
    assert.equal(await chain.balance(token, player(2)), 0n);
  });
});
