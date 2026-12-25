import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createEVM, type EVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, type Address } from '@ethereumjs/util';
import { compileGatewayContracts } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import {
  checksumAddress, createAddress, depositAddressForAccount, depositAddressForSalt, depositAddressForVersion, depositSalt, forwarderImplementation,
  MAX_ADDRESS_VERSION, versionSalt,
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
/** The casino server's gas payer named in the factory, and the one a lost key is replaced with. */
const SWEEPER = '0x5eeb000000000000000000000000000000000005';
const NEW_SWEEPER = '0x5eeb000000000000000000000000000000000006';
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

async function freshChain(sweeper = SWEEPER) {
  const evm = await createEVM();
  for (const a of [DEPLOYER, STRANGER]) {
    await evm.stateManager.putAccount(createAddressFromString(a) as Address, createAccount({ balance: 10n ** 21n }));
  }
  const factory = await deploy(evm, 'RoyalDepositFactory', word(TREASURY) + word(sweeper));
  return { evm, factory };
}

/** ABI revert data of a custom error with address arguments, as the contracts return it. */
const revertData = (signature: string, ...addresses: string[]) => selector(signature) + addresses.map(word).join('');
const setSweeperData = (sweeper: string) => '0x' + selector('setSweeper(address)') + word(sweeper);
const addressOf = (value: string) => '0x' + value.slice(24);

describe('crypto gateway contracts', () => {
  before(() => { contracts = compileGatewayContracts({ includeTests: true }).contracts; });

  it('server address math matches the factory and the real deployment, for every address version', async () => {
    const { evm, factory } = await freshChain();
    assert.equal(factory, createAddress(DEPLOYER, 0), 'CREATE address of the factory');
    const implementation = addressOf(await view(evm, factory, '0x' + selector('implementation()')));
    assert.equal(implementation, forwarderImplementation(factory), 'the forwarder logic is created at the factory nonce 1');
    assert.ok(await codeSize(evm, implementation) > 0);
    assert.equal(addressOf(await view(evm, factory, '0x' + selector('treasury()'))), TREASURY);
    assert.equal(addressOf(await view(evm, factory, '0x' + selector('sweeper()'))), SWEEPER);
    assert.equal(addressOf(await view(evm, implementation, '0x' + selector('factory()'))), factory, 'the logic obeys only its factory');
    assert.equal(addressOf(await view(evm, implementation, '0x' + selector('treasury()'))), TREASURY);

    for (const account of [PLAYER_A, PLAYER_B]) {
      for (const version of [0, 1, 2, 37, MAX_ADDRESS_VERSION]) {
        const salt = versionSalt(account, version);
        const onChain = addressOf(await view(evm, factory, '0x' + selector('depositAddress(bytes32)') + word(salt)));
        assert.equal(onChain, depositAddressForVersion(factory, account, version), `${account} version ${version}`);
      }
      assert.equal(depositAddressForVersion(factory, account, 0), depositAddressForAccount(factory, account));
    }
    assert.notEqual(depositAddressForAccount(factory, PLAYER_A), depositAddressForAccount(factory, PLAYER_B));
    assert.notEqual(depositAddressForVersion(factory, PLAYER_A, 1), depositAddressForAccount(factory, PLAYER_A));
    assert.match(checksumAddress(depositAddressForAccount(factory, PLAYER_A)), /^0x[0-9a-fA-F]{40}$/);
    assert.throws(() => depositSalt('not-an-account'));

    // A swept clone of version n sits at the derived address too, and its factory() reads the factory through the clone.
    const token = await deploy(evm, 'TestStableToken');
    const salt = versionSalt(PLAYER_B, 37), deposit = depositAddressForVersion(factory, PLAYER_B, 37);
    await mint(evm, token, deposit, 3n);
    assert.ok((await call(evm, SWEEPER, factory, sweepData([salt], token))).ok);
    assert.ok(await codeSize(evm, deposit) > 0);
    assert.equal(addressOf(await view(evm, deposit, '0x' + selector('factory()'))), factory);
    assert.equal(await balanceOf(evm, token, TREASURY), 3n);
  });

  it('the deployment names the sweeper in an event and refuses a zero sweeper or a zero treasury', async () => {
    const { evm } = await freshChain();
    const created = await call(evm, DEPLOYER, undefined, contracts.RoyalDepositFactory.bytecode + word(TREASURY) + word(SWEEPER));
    assert.ok(created.ok && created.created);
    const changed = created.logs.filter(l => l.topics[0] === topic('SweeperChanged(address,address)'));
    assert.deepEqual(changed.map(l => [l.address, l.topics[1], l.topics[2], l.data]), [[created.created, word('0x0'), word(SWEEPER), '']]);
    const noSweeper = await call(evm, DEPLOYER, undefined, contracts.RoyalDepositFactory.bytecode + word(TREASURY) + word('0x0'));
    assert.deepEqual([noSweeper.ok, noSweeper.returnValue], [false, revertData('ZeroSweeper()')]);
    const noTreasury = await call(evm, DEPLOYER, undefined, contracts.RoyalDepositFactory.bytecode + word('0x0') + word(SWEEPER));
    assert.deepEqual([noTreasury.ok, noTreasury.returnValue], [false, revertData('ZeroTreasury()')]);
    const other = await deploy(evm, 'RoyalDepositFactory', word(STRANGER) + word(SWEEPER));
    assert.equal(addressOf(await view(evm, other, '0x' + selector('treasury()'))), STRANGER);
  });

  it('only the sweeper and the treasury may sweep tokens; a stranger is refused and moves nothing', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    assert.equal(await codeSize(evm, deposit), 0);
    assert.ok((await mint(evm, token, deposit, 25_000_000n)).ok, 'money arrives before the clone exists');

    // A deposit address has no key, so it is never a caller (and runCall from it would bump its nonce and break its CREATE2).
    for (const caller of [STRANGER, DEPLOYER, NEW_SWEEPER]) {
      const refused = await call(evm, caller, factory, sweepData([salt], token));
      assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('NotSweeperOrTreasury(address)', caller)], caller);
    }
    assert.equal(await balanceOf(evm, token, deposit), 25_000_000n);
    assert.equal(await codeSize(evm, deposit), 0, 'a refused sweep deploys nothing');

    const swept = await call(evm, SWEEPER, factory, sweepData([salt], token));
    assert.ok(swept.ok, 'the sweeper sweeps');
    assert.equal(await balanceOf(evm, token, deposit), 0n);
    assert.equal(await balanceOf(evm, token, TREASURY), 25_000_000n);
    assert.equal(await balanceOf(evm, token, SWEEPER), 0n);
    assert.ok(await codeSize(evm, deposit) > 0, 'clone deployed on first sweep');
    const sweptLog = swept.logs.find(l => l.address === factory && l.topics[0] === topic('Swept(bytes32,address,address,uint256)'));
    assert.ok(sweptLog);
    assert.equal(sweptLog.topics[1], word(salt));
    assert.equal(BigInt('0x' + sweptLog.data), 25_000_000n);

    // A second deposit to the already deployed address, swept by the treasury itself, and an empty sweep.
    await mint(evm, token, deposit, 5n);
    assert.ok((await call(evm, TREASURY, factory, sweepData([salt, salt], token))).ok, 'the treasury sweeps');
    assert.equal(await balanceOf(evm, token, TREASURY), 25_000_005n);
    const empty = await call(evm, SWEEPER, factory, sweepData([salt], token));
    assert.ok(empty.ok);
    assert.equal(empty.logs.filter(l => l.topics[0] === topic('Swept(bytes32,address,address,uint256)')).length, 0);
    await mint(evm, token, deposit, 9n);
    assert.equal((await call(evm, STRANGER, factory, sweepData([salt], token))).ok, false, 'a deployed clone changes nothing for a stranger');
    assert.equal(await balanceOf(evm, token, deposit), 9n);
  });

  it('a clone and the forwarder logic obey only the factory: a direct sweep reverts for anyone, the sweeper and the treasury included', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt), logic = forwarderImplementation(factory);
    await mint(evm, token, deposit, 7n);
    assert.ok((await call(evm, SWEEPER, factory, sweepData([salt], token))).ok);
    await mint(evm, token, deposit, 9n);
    await evm.stateManager.putAccount(createAddressFromString(deposit) as Address, createAccount({ balance: 4n }));
    for (const caller of [STRANGER, SWEEPER, TREASURY, DEPLOYER]) {
      for (const target of [deposit, logic]) {
        for (const data of ['0x' + selector('sweep(address)') + word(token), '0x' + selector('sweepNative()')]) {
          const refused = await call(evm, caller, target, data);
          assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('NotFactory(address)', caller)], `${caller} on ${target}`);
        }
      }
    }
    assert.deepEqual([await balanceOf(evm, token, deposit), await nativeBalance(evm, deposit)], [9n, 4n]);
    assert.ok((await call(evm, TREASURY, factory, sweepData([salt], token))).ok, 'through the factory it still works');
    assert.deepEqual([await balanceOf(evm, token, TREASURY), await balanceOf(evm, token, STRANGER)], [16n, 0n]);
  });

  it('handles tokens without a return value and rejects tokens that return false', async () => {
    const { evm, factory } = await freshChain();
    const usdtLike = await deploy(evm, 'TestNoReturnToken');
    const falseToken = await deploy(evm, 'TestFalseToken');
    const salt = depositSalt(PLAYER_B), deposit = depositAddressForSalt(factory, salt);
    await mint(evm, usdtLike, deposit, 1_000n);
    assert.ok((await call(evm, SWEEPER, factory, sweepData([salt], usdtLike))).ok);
    assert.equal(await balanceOf(evm, usdtLike, TREASURY), 1_000n);

    await mint(evm, falseToken, deposit, 1_000n);
    const refused = await call(evm, SWEEPER, factory, sweepData([salt], falseToken));
    assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('TokenCallFailed(address)', falseToken)]);
    assert.equal((await call(evm, SWEEPER, factory, sweepData([salt], STRANGER))).ok, false, 'not a contract');
  });

  it('an issuer-frozen deposit address blocks the whole batch, so the server must isolate it', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const a = depositSalt(PLAYER_A), b = depositSalt(PLAYER_B);
    await mint(evm, token, depositAddressForSalt(factory, a), 10n);
    await mint(evm, token, depositAddressForSalt(factory, b), 20n);
    await call(evm, DEPLOYER, token, '0x' + selector('setBlacklisted(address,bool)') + word(depositAddressForSalt(factory, b)) + uint(1n));
    assert.equal((await call(evm, SWEEPER, factory, sweepData([a, b], token))).ok, false);
    assert.ok((await call(evm, SWEEPER, factory, sweepData([a], token))).ok);
    assert.equal(await balanceOf(evm, token, TREASURY), 10n);
  });

  it('forwards a mistaken native-coin transfer to the treasury, for the sweeper and the treasury only', async () => {
    const { evm, factory } = await freshChain();
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    await evm.stateManager.putAccount(createAddressFromString(deposit) as Address, createAccount({ balance: 3n * 10n ** 15n }));
    const refused = await call(evm, STRANGER, factory, sweepData([salt]));
    assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('NotSweeperOrTreasury(address)', STRANGER)]);
    assert.equal(await nativeBalance(evm, deposit), 3n * 10n ** 15n);
    assert.ok((await call(evm, SWEEPER, factory, sweepData([salt]))).ok);
    assert.equal(await nativeBalance(evm, deposit), 0n);
    assert.equal(await nativeBalance(evm, TREASURY), 3n * 10n ** 15n);
    assert.equal(await nativeBalance(evm, SWEEPER), 0n);
    assert.ok((await call(evm, STRANGER, deposit, '0x', 5n)).ok, 'deployed clone still accepts the native coin');
    assert.ok((await call(evm, TREASURY, factory, sweepData([salt]))).ok, 'the treasury sweeps the native coin too');
    assert.equal(await nativeBalance(evm, TREASURY), 3n * 10n ** 15n + 5n);
  });

  it('money sent by mistake to the forwarder logic itself goes to the treasury, swept by the sweeper or the treasury only', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const logic = forwarderImplementation(factory);
    await mint(evm, token, logic, 1_000n);
    assert.ok((await call(evm, STRANGER, logic, '0x', 7n)).ok, 'the logic accepts the native coin through its receive()');
    const tokenData = '0x' + selector('sweepImplementation(address)') + word(token), nativeData = '0x' + selector('sweepImplementationNative()');
    // A stranger moves nothing; a direct call of the logic stays refused for anyone, the sweeper and the treasury included.
    for (const data of [tokenData, nativeData]) {
      for (const caller of [STRANGER, DEPLOYER, NEW_SWEEPER]) {
        const refused = await call(evm, caller, factory, data);
        assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('NotSweeperOrTreasury(address)', caller)], caller);
      }
    }
    for (const caller of [SWEEPER, TREASURY]) {
      for (const data of ['0x' + selector('sweep(address)') + word(token), '0x' + selector('sweepNative()')]) {
        const refused = await call(evm, caller, logic, data);
        assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('NotFactory(address)', caller)]);
      }
    }
    assert.deepEqual([await balanceOf(evm, token, logic), await nativeBalance(evm, logic)], [1_000n, 7n]);

    // The sweeper takes the tokens, the treasury the native coin; Swept names salt zero and the logic address.
    const swept = (logs: CallResult['logs']) => logs.filter(l => l.topics[0] === topic('Swept(bytes32,address,address,uint256)'))
      .map(l => [l.address, l.topics[1], l.topics[2], l.topics[3], BigInt('0x' + l.data)]);
    const tokens = await call(evm, SWEEPER, factory, tokenData);
    assert.ok(tokens.ok);
    assert.deepEqual(swept(tokens.logs), [[factory, word('0x0'), word(logic), word(token), 1_000n]]);
    const native = await call(evm, TREASURY, factory, nativeData);
    assert.ok(native.ok);
    assert.deepEqual(swept(native.logs), [[factory, word('0x0'), word(logic), word('0x0'), 7n]]);
    assert.deepEqual([await balanceOf(evm, token, logic), await nativeBalance(evm, logic)], [0n, 0n]);
    assert.deepEqual([await balanceOf(evm, token, TREASURY), await nativeBalance(evm, TREASURY)], [1_000n, 7n]);
    assert.deepEqual([await balanceOf(evm, token, SWEEPER), await nativeBalance(evm, SWEEPER)], [0n, 0n], 'nothing reaches the caller');
    // Nothing left: no event. Later mistakes are recovered the same way, also by the other caller.
    const empty = await call(evm, TREASURY, factory, tokenData);
    assert.deepEqual([empty.ok, swept(empty.logs)], [true, []]);
    await mint(evm, token, logic, 5n);
    assert.ok((await call(evm, TREASURY, factory, tokenData)).ok);
    assert.equal(await balanceOf(evm, token, TREASURY), 1_005n);
    // Player deposit addresses are untouched by it.
    const deposit = depositAddressForSalt(factory, depositSalt(PLAYER_A));
    await mint(evm, token, deposit, 3n);
    assert.ok((await call(evm, SWEEPER, factory, tokenData)).ok);
    assert.equal(await balanceOf(evm, token, deposit), 3n);
  });

  it('a treasury that cannot make calls could never replace a lost sweeper; a sweeper equal to the treasury is accepted', async () => {
    // Why the deployment script refuses such a treasury (testnet-setup.ts): with the gas key lost, nobody else may sweep or set a sweeper.
    const { evm } = await freshChain();
    const mute = await deploy(evm, 'TestReceiveOnlyTreasury');
    const factory = await deploy(evm, 'RoyalDepositFactory', word(mute) + word(SWEEPER));
    const token = await deploy(evm, 'TestStableToken');
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    await mint(evm, token, deposit, 10n);
    for (const caller of [STRANGER, DEPLOYER, TREASURY]) {
      assert.equal((await call(evm, caller, factory, sweepData([salt], token))).ok, false, caller);
      assert.equal((await call(evm, caller, factory, setSweeperData(STRANGER))).ok, false, caller);
    }
    assert.equal(await balanceOf(evm, token, deposit), 10n, 'the money stays on the deposit address');
    // A treasury named as the sweeper too sweeps, and can name a server's gas payer later.
    const same = await deploy(evm, 'RoyalDepositFactory', word(TREASURY) + word(TREASURY));
    assert.equal(addressOf(await view(evm, same, '0x' + selector('sweeper()'))), TREASURY);
    assert.ok((await call(evm, TREASURY, same, setSweeperData(SWEEPER))).ok);
    assert.equal(addressOf(await view(evm, same, '0x' + selector('sweeper()'))), SWEEPER);
  });

  it('only the treasury changes the sweeper, never to zero; the old one is then refused and the new one sweeps', async () => {
    const { evm, factory } = await freshChain();
    const token = await deploy(evm, 'TestStableToken');
    const salt = depositSalt(PLAYER_A), deposit = depositAddressForSalt(factory, salt);
    for (const caller of [STRANGER, SWEEPER, NEW_SWEEPER, DEPLOYER]) {
      const refused = await call(evm, caller, factory, setSweeperData(NEW_SWEEPER));
      assert.deepEqual([refused.ok, refused.returnValue], [false, revertData('NotTreasury(address)', caller)], caller);
    }
    const zero = await call(evm, TREASURY, factory, setSweeperData('0x0'));
    assert.deepEqual([zero.ok, zero.returnValue], [false, revertData('ZeroSweeper()')]);
    assert.equal(addressOf(await view(evm, factory, '0x' + selector('sweeper()'))), SWEEPER);

    const changed = await call(evm, TREASURY, factory, setSweeperData(NEW_SWEEPER));
    assert.ok(changed.ok);
    assert.deepEqual(changed.logs.map(l => [l.address, ...l.topics, l.data]),
      [[factory, topic('SweeperChanged(address,address)'), word(SWEEPER), word(NEW_SWEEPER), '']]);
    assert.equal(addressOf(await view(evm, factory, '0x' + selector('sweeper()'))), NEW_SWEEPER);

    await mint(evm, token, deposit, 11n);
    for (const data of [sweepData([salt], token), sweepData([salt])]) {
      const old = await call(evm, SWEEPER, factory, data);
      assert.deepEqual([old.ok, old.returnValue], [false, revertData('NotSweeperOrTreasury(address)', SWEEPER)]);
    }
    assert.equal(await balanceOf(evm, token, deposit), 11n);
    assert.ok((await call(evm, NEW_SWEEPER, factory, sweepData([salt], token))).ok);
    assert.equal(await balanceOf(evm, token, TREASURY), 11n, 'the new sweeper too pays only the treasury');
    assert.ok((await call(evm, NEW_SWEEPER, factory, sweepData([salt]))).ok);
    // The new sweeper cannot change itself or name another; the treasury can name the old one again.
    assert.equal((await call(evm, NEW_SWEEPER, factory, setSweeperData(STRANGER))).ok, false);
    assert.ok((await call(evm, TREASURY, factory, setSweeperData(SWEEPER))).ok);
    assert.equal((await call(evm, NEW_SWEEPER, factory, sweepData([salt], token))).ok, false);
    assert.ok((await call(evm, SWEEPER, factory, sweepData([salt], token))).ok);
  });

  it('binds addresses to the treasury, and the factory has no other owner power', async () => {
    const { evm, factory } = await freshChain();
    const other = await deploy(evm, 'RoyalDepositFactory', word(STRANGER) + word(SWEEPER));
    assert.notEqual(depositAddressForAccount(factory, PLAYER_A), depositAddressForAccount(other, PLAYER_A));
    // The sweeper is storage, not code: another sweeper gives the same code and the same deposit addresses.
    const { evm: second, factory: same } = await freshChain(NEW_SWEEPER);
    assert.equal(same, factory);
    const code = async (chain: EVM) => hex(await chain.stateManager.getCode(createAddressFromString(factory)));
    assert.equal(await code(second), await code(evm));
    // The external functions of the factory: the views, the two sweeps, the two sweeps of the logic itself and setSweeper, nothing else.
    const functions = (contracts.RoyalDepositFactory.abi as { type: string; name?: string; stateMutability?: string }[])
      .filter(e => e.type === 'function').map(e => `${e.name}:${e.stateMutability}`).sort();
    assert.deepEqual(functions, ['depositAddress:view', 'implementation:view', 'setSweeper:nonpayable', 'sweep:nonpayable',
      'sweepImplementation:nonpayable', 'sweepImplementationNative:nonpayable', 'sweepNative:nonpayable', 'sweeper:view', 'treasury:view']);
    const forwarder = (contracts.RoyalDepositForwarder.abi as { type: string; name?: string; stateMutability?: string }[])
      .filter(e => e.type === 'function').map(e => `${e.name}:${e.stateMutability}`).sort();
    assert.deepEqual(forwarder, ['factory:view', 'sweep:nonpayable', 'sweepNative:nonpayable', 'treasury:view']);
    // The Safe payout module v3: views, pay, the pause and the Safe's own actions, nothing else.
    const module = (contracts.RoyalSafePayoutModule.abi as { type: string; name?: string; stateMutability?: string }[])
      .filter(e => e.type === 'function').map(e => `${e.name}:${e.stateMutability}`).sort();
    assert.deepEqual(module, ['applyAfter:view', 'applyPending:nonpayable', 'cancel:nonpayable', 'delay:view', 'epoch:view', 'limits:view', 'pause:nonpayable',
      'paused:view', 'pay:nonpayable', 'payer:view', 'pending:view', 'quote:view', 'resumePending:view', 'safe:view', 'schedule:nonpayable',
      'setPayer:nonpayable', 'spent:view', 'token:view', 'used:view']);
  });

  it('committed artifacts match a fresh compilation', async () => {
    const { readFile } = await import('node:fs/promises');
    const saved = JSON.parse(await readFile(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8'));
    const fresh = compileGatewayContracts();
    assert.equal(saved.compiler, fresh.compiler);
    const names = ['RoyalDepositFactory', 'RoyalDepositForwarder', 'RoyalSafePayoutModule', 'RoyalTronDepositFactory', 'RoyalTronDepositForwarder', 'RoyalTronVault'];
    assert.deepEqual(Object.keys(saved.contracts).sort(), names);
    for (const name of names) {
      assert.equal(saved.contracts[name].bytecode, fresh.contracts[name].bytecode, name);
      assert.equal(saved.contracts[name].deployedBytecode, fresh.contracts[name].deployedBytecode, name);
    }
  });
});
