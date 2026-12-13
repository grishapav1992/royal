import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createEVM, type EVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, type Address } from '@ethereumjs/util';
import { compileGatewayContracts } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import {
  checksumAddress, createAddress, depositAddressForAccount, depositAddressForSalt, depositSalt, forwarderImplementation,
} from '../../server/chain-gateway/address';

type Compiled = ReturnType<typeof compileGatewayContracts>['contracts'][string];

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const toBytes = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const word = (h: string) => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const uint = (n: bigint) => n.toString(16).padStart(64, '0');
const selector = (signature: string) => hex(keccak_256(new TextEncoder().encode(signature))).slice(0, 8);
const topic = (signature: string) => hex(keccak_256(new TextEncoder().encode(signature)));

const DEPLOYER = '0x1000000000000000000000000000000000000001';
const TREASURY = '0x7000000000000000000000000000000000000007';
const STRANGER = '0x5000000000000000000000000000000000000005';
const PLAYER_A = '11111111-1111-4111-8111-111111111111';
const PLAYER_B = '22222222-2222-4222-9222-222222222222';

let contracts: Record<string, Compiled>;

interface CallResult { ok: boolean; returnValue: string; created?: string; logs: { address: string; topics: string[]; data: string }[] }

async function call(evm: EVM, from: string, to: string | undefined, data: string, value = 0n): Promise<CallResult> {
  const result = await evm.runCall({
    caller: createAddressFromString(from), to: to ? createAddressFromString(to) : undefined,
    data: toBytes(data), value, gasLimit: 10_000_000n,
  });
  const logs = (result.execResult.logs ?? []).map(([address, topics, payload]) => ({
    address: '0x' + hex(address), topics: topics.map(t => hex(t)), data: hex(payload),
  }));
  return {
    ok: !result.execResult.exceptionError, returnValue: hex(result.execResult.returnValue),
    created: result.createdAddress ? result.createdAddress.toString().toLowerCase() : undefined, logs,
  };
}

async function deploy(evm: EVM, name: string, args = ''): Promise<string> {
  const r = await call(evm, DEPLOYER, undefined, contracts[name].bytecode + args);
  assert.ok(r.ok && r.created, `deploy ${name}`);
  return r.created!;
}

async function view(evm: EVM, to: string, data: string) {
  const r = await call(evm, STRANGER, to, data);
  assert.ok(r.ok, 'view call');
  return r.returnValue;
}

const balanceOf = async (evm: EVM, token: string, owner: string) => BigInt('0x' + await view(evm, token, '0x' + selector('balanceOf(address)') + word(owner)));
const codeSize = async (evm: EVM, address: string) => (await evm.stateManager.getCode(createAddressFromString(address))).length;
const nativeBalance = async (evm: EVM, address: string) => (await evm.stateManager.getAccount(createAddressFromString(address)))?.balance ?? 0n;
const mint = (evm: EVM, token: string, to: string, amount: bigint) => call(evm, DEPLOYER, token, '0x' + selector('mint(address,uint256)') + word(to) + uint(amount));

function sweepData(salts: string[], token?: string) {
  const array = uint(BigInt(salts.length)) + salts.map(word).join('');
  return token === undefined
    ? '0x' + selector('sweepNative(bytes32[])') + uint(0x20n) + array
    : '0x' + selector('sweep(bytes32[],address)') + uint(0x40n) + word(token) + array;
}

async function freshChain() {
  const evm = await createEVM();
  for (const a of [DEPLOYER, STRANGER]) {
    await evm.stateManager.putAccount(createAddressFromString(a) as Address, createAccount({ balance: 10n ** 21n }));
  }
  const factory = await deploy(evm, 'RoyalDepositFactory', word(TREASURY));
  return { evm, factory };
}

describe('crypto gateway contracts', () => {
  before(() => { contracts = compileGatewayContracts({ includeTests: true }).contracts; });

  it('server address math matches the factory and the real deployment', async () => {
    const { evm, factory } = await freshChain();
    assert.equal(factory, createAddress(DEPLOYER, 0), 'CREATE address of the factory');
    const implementation = '0x' + (await view(evm, factory, '0x' + selector('implementation()'))).slice(24);
    assert.equal(implementation, forwarderImplementation(factory));
    assert.equal('0x' + (await view(evm, factory, '0x' + selector('treasury()'))).slice(24), TREASURY);

    for (const account of [PLAYER_A, PLAYER_B]) {
      const salt = depositSalt(account);
      const onChain = '0x' + (await view(evm, factory, '0x' + selector('depositAddress(bytes32)') + word(salt))).slice(24);
      assert.equal(onChain, depositAddressForAccount(factory, account));
    }
    assert.notEqual(depositAddressForAccount(factory, PLAYER_A), depositAddressForAccount(factory, PLAYER_B));
    assert.match(checksumAddress(depositAddressForAccount(factory, PLAYER_A)), /^0x[0-9a-fA-F]{40}$/);
    assert.throws(() => depositSalt('not-an-account'));
  });

  it('accepts money before deployment and sweeps it only to the treasury', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    assert.equal(await codeSize(evm, deposit), 0);
    assert.ok((await mint(evm, token, deposit, 25_000_000n)).ok);

    const swept = await call(evm, STRANGER, factory, sweepData([salt], token));
    assert.ok(swept.ok, 'anyone may trigger a sweep');
    assert.equal(await balanceOf(evm, token, deposit), 0n);
    assert.equal(await balanceOf(evm, token, TREASURY), 25_000_000n);
    assert.ok(await codeSize(evm, deposit) > 0, 'clone deployed on first sweep');
    const sweptLog = swept.logs.find(l => l.address === factory && l.topics[0] === topic('Swept(bytes32,address,address,uint256)'));
    assert.ok(sweptLog);
    assert.equal(sweptLog.topics[1], word(salt));
    assert.equal(BigInt('0x' + sweptLog.data), 25_000_000n);

    // A second deposit to the already deployed address, and an empty sweep.
    await mint(evm, token, deposit, 5n);
    assert.ok((await call(evm, STRANGER, factory, sweepData([salt, salt], token))).ok);
    assert.equal(await balanceOf(evm, token, TREASURY), 25_000_005n);
    const empty = await call(evm, STRANGER, factory, sweepData([salt], token));
    assert.ok(empty.ok);
    assert.equal(empty.logs.filter(l => l.topics[0] === topic('Swept(bytes32,address,address,uint256)')).length, 0);
  });

  it('a direct call on the clone also pays only the treasury', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    await mint(evm, token, deposit, 7n);
    await call(evm, STRANGER, factory, sweepData([salt], token));
    await mint(evm, token, deposit, 9n);
    assert.ok((await call(evm, STRANGER, deposit, '0x' + selector('sweep(address)') + word(token))).ok);
    assert.equal(await balanceOf(evm, token, STRANGER), 0n);
    assert.equal(await balanceOf(evm, token, TREASURY), 16n);
  });

  it('handles tokens without a return value and rejects tokens that return false', async () => {
    const { evm, factory } = await freshChain();
    const usdtLike = await deploy(evm, 'TestNoReturnToken');
    const falseToken = await deploy(evm, 'TestFalseToken');
    const salt = depositSalt(PLAYER_B), deposit = depositAddressForSalt(factory, salt);
    await mint(evm, usdtLike, deposit, 1_000n);
    assert.ok((await call(evm, STRANGER, factory, sweepData([salt], usdtLike))).ok);
    assert.equal(await balanceOf(evm, usdtLike, TREASURY), 1_000n);

    await mint(evm, falseToken, deposit, 1_000n);
    assert.equal((await call(evm, STRANGER, factory, sweepData([salt], falseToken))).ok, false);
    assert.equal((await call(evm, STRANGER, factory, sweepData([salt], STRANGER))).ok, false, 'not a contract');
  });

  it('an issuer-frozen deposit address blocks the whole batch, so the server must isolate it', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const a = depositSalt(PLAYER_A), b = depositSalt(PLAYER_B);
    await mint(evm, token, depositAddressForSalt(factory, a), 10n);
    await mint(evm, token, depositAddressForSalt(factory, b), 20n);
    await call(evm, DEPLOYER, token, '0x' + selector('setBlacklisted(address,bool)') + word(depositAddressForSalt(factory, b)) + uint(1n));
    assert.equal((await call(evm, STRANGER, factory, sweepData([a, b], token))).ok, false);
    assert.ok((await call(evm, STRANGER, factory, sweepData([a], token))).ok);
    assert.equal(await balanceOf(evm, token, TREASURY), 10n);
  });

  it('forwards a mistaken native-coin transfer to the treasury', async () => {
    const { evm, factory } = await freshChain();
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    await evm.stateManager.putAccount(createAddressFromString(deposit) as Address, createAccount({ balance: 3n * 10n ** 15n }));
    assert.ok((await call(evm, STRANGER, factory, sweepData([salt]))).ok);
    assert.equal(await nativeBalance(evm, deposit), 0n);
    assert.equal(await nativeBalance(evm, TREASURY), 3n * 10n ** 15n);
    assert.ok((await call(evm, STRANGER, deposit, '0x', 5n)).ok, 'deployed clone still accepts the native coin');
  });

  it('binds addresses to the treasury and refuses a zero treasury', async () => {
    const { evm, factory } = await freshChain();
    const other = await deploy(evm, 'RoyalDepositFactory', word(STRANGER));
    assert.notEqual(depositAddressForAccount(factory, PLAYER_A), depositAddressForAccount(other, PLAYER_A));
    const zero = await call(evm, DEPLOYER, undefined, contracts.RoyalDepositFactory.bytecode + word('0x0'));
    assert.equal(zero.ok, false);
  });

  it('committed artifacts match a fresh compilation', async () => {
    const { readFile } = await import('node:fs/promises');
    const saved = JSON.parse(await readFile(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8'));
    const fresh = compileGatewayContracts();
    assert.equal(saved.compiler, fresh.compiler);
    for (const name of ['RoyalDepositFactory', 'RoyalDepositForwarder']) {
      assert.equal(saved.contracts[name].bytecode, fresh.contracts[name].bytecode, name);
    }
  });
});
