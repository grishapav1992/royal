import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { privateToAddress } from '@ethereumjs/util';
import { createGasSigner, randomGasKey } from '../../server/chain-gateway/signer';
import { signedRaw, signingDigest, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { safePayCall } from '../../server/chain-gateway/safe';
import { dynamic, enableCall, LOCAL_CHAIN, pad, safeExecCall, selector, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { A, ARTIFACTS, COMPILED, DEPLOYER, EvmNode, hex, toBytes, type EvmNode as ChainNode } from './evm-node';

const requireArtifact = createRequire(import.meta.url);
/**
 * The USDC of Base as it was at a final block of 21.12.2026: the code of the proxy and of its implementation (Circle's FiatToken, public
 * chain data) and the first storage slots, without any balance. safe-mainnet.test.ts pays from the module in this very contract.
 */
export const BASE_USDC_STATE: { block: number; usdc: string; implementation: string; proxyCode: string; implementationCode: string;
  storage: Record<string, string> } = requireArtifact('./base-usdc.json');
/**
 * The real USDT of the six networks of the owner's decision of 25.12.2026, read that day from public nodes at one block each: the code (of the
 * proxy and of its implementation) and the first storage slots, public chain data without any balance. view: how the contract answers whether
 * an address is blocked (config.ts, ChainBlacklist), null for the one that has no such list.
 */
export const USDT_STATE: Record<UsdtNetwork, { chainId: number; block: number; usdt: string; decimals: number; view: 'usdt' | 'blocked' | null;
  implementation: string | null; code: string; implementationCode?: string; storage: Record<string, string> }> = requireArtifact('./usdt-networks.json');
export type UsdtNetwork = 'ethereum' | 'optimism' | 'bnb' | 'polygon' | 'arbitrum' | 'avalanche';
/** Version 2 of the module, as the Safe of the owner's test network has it (server/chain-gateway/safe.ts, MODULE_V2). */
export const LEGACY_MODULE: { bytecode: string; deployedBytecode: string } = requireArtifact('./legacy-module.json').RoyalSafePayoutModule;
/** Version 3 and the first TRON vault, as the test networks of the cashier have them (safe.ts, MODULE_V3; tron-code.ts, TRON_VAULT_V1). */
export const LEGACY_V3: { RoyalSafePayoutModuleV3: { bytecode: string; deployedBytecode: string }; RoyalTronVaultV1: { bytecode: string; deployedBytecode: string } }
  = requireArtifact('./legacy-module.json');
const base = '@safe-global/safe-smart-account/build/artifacts/contracts/';
const singletonCode: string = requireArtifact(base + 'Safe.sol/Safe.json').bytecode;
const factoryCode: string = requireArtifact(base + 'proxies/SafeProxyFactory.sol/SafeProxyFactory.json').bytecode;
const zero = pad(0n);
const word32 = (slot: string) => toBytes(pad(BigInt(slot)));
export const USD = 1_000_000n;
/** Payouts per player in 24 hours of the local test Safe: a test value, like every limit here. */
export const TEST_DAILY_WITHDRAWALS = 1;
export const TEST_GUARDS = [1000n * USD, BigInt(TEST_DAILY_WITHDRAWALS), 500n, 1000n, 2000n] as const;
export const TEST_LIMITS: Limits = [USD, 500n * USD, 1000n * USD, 5000n * USD, ...TEST_GUARDS];
// A separate policy for exercising cumulative caps that one transfer alone cannot reach.
export const TWO_PAYOUT_LIMITS: Limits = [...TEST_LIMITS];
TWO_PAYOUT_LIMITS[5] = 2n;
export const START = 1_800_000_000;
export const DELAY = 60n;
export const DESTINATION = '0x52908400098527886e0f7030069857d2e4169ee7';

export function testKey() {
  const key = randomGasKey();
  return createGasSigner(key, '0x' + hex(privateToAddress(key)));
}
export type TestKey = ReturnType<typeof testKey>;

export const fieldsFor = (from: string, node: EvmNode, to: string, data: string): SweepTxFields => ({
  type: 2, chainId: BigInt(node.chainId), nonce: node.nonceOf(from, node.head), tip: node.tip, maxFee: 100_000_000n, gasLimit: 700_000n, to, data,
});

export async function send(node: EvmNode, key: TestKey, to: string, data: string) {
  const fields = fieldsFor(key.address, node, to, data);
  const hash = await node.accept(signedRaw(fields, key.sign(signingDigest(fields))));
  await node.mine();
  node.finalize();
  return node.receipts.get(hash)!.status === '0x1';
}

export { safeExecCall };

/**
 * A Safe proxy of the pinned @safe-global/safe-smart-account build, created through its proxy factory, with `owners` and `threshold`,
 * no delegated setup code or fallback handler. `owners` null leaves the proxy without setup (no owners, threshold zero).
 */
export async function deploySafe(node: Pick<ChainNode, 'deploy' | 'evm' | 'evmBlock'>, owners: string | string[] | null, threshold = 1) {
  const singleton = await node.deploy(singletonCode), factory = await node.deploy(factoryCode);
  const list = owners === null ? null : typeof owners === 'string' ? [owners] : owners;
  const setup = list === null ? '' : selector('setup(address[],uint256,address,bytes,address,address,uint256,address)').slice(2)
    + pad(256n) + pad(BigInt(threshold)) + zero + pad(256n + 32n * BigInt(list.length + 1)) + zero.repeat(4)
    + pad(BigInt(list.length)) + list.map(pad).join('') + zero;
  const create = selector('createProxyWithNonce(address,bytes,uint256)') + pad(singleton) + pad(96n) + pad(1n) + dynamic(setup);
  const deployed = await node.evm.runCall({ caller: A(DEPLOYER), to: A(factory), data: toBytes(create), gasLimit: 5_000_000n, block: node.evmBlock() });
  assert.equal(deployed.execResult.exceptionError, undefined);
  return '0x' + hex(deployed.execResult.returnValue).slice(-40);
}

/** A payout the payer sends: the gateway's own encoding (server/chain-gateway/safe.ts), with hashes of the ids as the module's keys. */
export type Order = { id: string; player: string; recipient: string; amount: bigint };
export const order = (id = '1', amount = 10n, player = 'a', recipient = DESTINATION): Order => ({ id, player, recipient, amount: amount * USD });

/**
 * The local Safe 1.5.0 with the payout module v3. `owners` Safe owners (keys of the tests; the first is the device) with threshold
 * `threshold`; the module's payer is `payer` (an address) or a key of its own. `owner` instead names one outside owner (the device page of
 * the demo), and the module is then left for that owner to enable. `token` picks the test token (on Base it stands at the address of USDC); `usdt` instead the real USDT of a network, on
 * a chain with its number. `legacy` deploys version 2 of the module.
 */
const TOKENS = { stable: 'TestStableToken', false: 'TestFalseToken', reentrant: 'TestReentrantToken', silent: 'TestNoReturnToken', fee: 'TestFeeToken',
  odd: 'TestOddAnswerToken' } as const;
export async function safeFixture(options: { payer?: string; limits?: Limits; owner?: string; owners?: number; threshold?: number;
  token?: keyof typeof TOKENS | 'base'; usdt?: UsdtNetwork; delay?: bigint; chainId?: number; legacy?: boolean } = {}) {
  const keys = Array.from({ length: options.owners ?? 1 }, testKey), device = keys[0];
  const owners = options.owner ? [options.owner] : keys.map(k => k.address), owner = owners[0];
  // spare: a funded key that holds no role, for a new payer; its secret builds a key-file signer of the payment service (spareSecret).
  const spareSecret = randomGasKey(), spare = createGasSigner(spareSecret, '0x' + hex(privateToAddress(spareSecret)));
  const payerKey = testKey(), payer = options.payer ?? payerKey.address, stranger = testKey();
  // The gas payer of sweeps: the deposit factory accepts sweeps from it and from the Safe (the casino wallet).
  const gas = testKey();
  const funded: [string, bigint][] = [...new Set([...owners, ...keys.map(k => k.address), payer, payerKey.address, gas.address, stranger.address, spare.address])]
    .map(a => [a, 10n ** 18n]);
  const real = options.usdt && USDT_STATE[options.usdt];
  const node = await EvmNode.blank(real?.chainId ?? options.chainId ?? Number(LOCAL_CHAIN), { funded });
  await node.mine([], START);
  const safe = await deploySafe(node, owners, options.threshold ?? 1);
  const token = options.token ?? 'stable';
  if (real) {
    await node.preinstall(real.usdt, real.code);
    if (real.implementation) await node.preinstall(real.implementation, real.implementationCode!);
    for (const [slot, value] of Object.entries(real.storage)) await node.evm.stateManager.putStorage(A(real.usdt), word32(slot), toBytes(value));
    node.usdc = real.usdt;
  } else if (token === 'base') {
    const real = BASE_USDC_STATE;
    await node.preinstall(real.usdc, real.proxyCode);
    await node.preinstall(real.implementation, real.implementationCode);
    for (const [slot, value] of Object.entries(real.storage)) await node.evm.stateManager.putStorage(A(real.usdc), toBytes(slot), toBytes(value));
    node.usdc = real.usdc;
    // Test coins come the way Circle makes them: the contract's own master minter names a minter.
    const minter = '0x' + (await node.simulate(DEPLOYER, real.usdc, selector('masterMinter()'))).value.slice(-40);
    await node.mine([{ to: real.usdc, from: minter, data: selector('configureMinter(address,uint256)') + pad(DEPLOYER) + pad(10n ** 15n) }]);
  } else {
    node.usdc = await node.deploy(COMPILED[TOKENS[token]].bytecode);
    // The settings of Base take only the address of its USDC: the test token stands there.
    if (node.chainId === 8453) {
      await node.preinstall(BASE_USDC_STATE.usdc, await node.code(node.usdc));
      node.usdc = BASE_USDC_STATE.usdc;
    }
  }
  const limits = options.limits ?? TEST_LIMITS, delay = options.delay ?? DELAY;
  const module = await node.deploy((options.legacy ? LEGACY_MODULE : COMPILED.RoyalSafePayoutModule).bytecode + [safe, node.usdc, payer, delay, ...limits].map(pad).join(''));
  node.factory = await node.deploy(ARTIFACTS.contracts.RoyalDepositFactory.bytecode + pad(safe) + pad(gas.address));
  const raw = async (data: string, target = module) => {
    const result = await node.simulate(DEPLOYER, target, data);
    assert.ok(result.ok);
    return result.value;
  };
  const view = async (data: string, target = module) => BigInt(await raw(data, target));
  const enabled = () => view(selector('isModuleEnabled(address)') + pad(module), safe);
  /**
   * A Safe transaction calling `to` with `data`, signed by `signers` (keys of owners): every signer but the first approves the Safe
   * transaction's hash on chain first, the first sends execTransaction. True when it went through (a refused inner call reverts it).
   */
  const execBy = async (signers: TestKey[], to: string, data: string) => {
    const body = dynamic(data.replace(/^0x/, ''));
    for (const other of signers.slice(1)) {
      const nonce = await view(selector('nonce()'), safe);
      const hash = await raw(selector('getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)')
        + pad(to) + zero + pad(320n) + zero.repeat(6) + pad(nonce) + body, safe);
      assert.ok(await send(node, other, safe, selector('approveHash(bytes32)') + pad(hash)));
    }
    return send(node, signers[0], safe, safeExecCall(to, data, signers.map(s => s.address)));
  };
  const threshold = options.threshold ?? 1;
  if (!options.owner) {
    assert.ok(await execBy(keys.slice(0, threshold), safe, selector('enableModule(address)') + pad(module)));
    assert.equal(await enabled(), 1n);
  }
  const time = () => node.times.get(node.head)!;
  const advance = async (seconds: number) => { await node.mine([], time() + seconds); node.finalize(); };
  /** Units of the real USDT: written where the contract itself reads the balance of `to` from (its mapping is found by trying the slots). */
  const giveUsdt = async (units: bigint, to = safe) => {
    const held = await node.tokenBalance(node.usdc, to), next = held + units;
    for (let slot = 0n; slot < 300n; slot++) {
      const at = keccak_256(toBytes(pad(to) + pad(slot))), was = await node.evm.stateManager.getStorage(A(node.usdc), at);
      if (BigInt('0x' + (hex(was) || '0')) !== held) continue;
      await node.evm.stateManager.putStorage(A(node.usdc), at, toBytes(pad(next)));
      if (await node.tokenBalance(node.usdc, to) === next) return;
      await node.evm.stateManager.putStorage(A(node.usdc), at, was);
    }
    throw new Error('No balance slot found');
  };
  const mint = (units: bigint, to = safe) => real ? giveUsdt(units, to) : node.mine([{ to: node.usdc, data: selector('mint(address,uint256)') + pad(to) + pad(units) }]);
  /** Puts `address` on the blacklist of the real USDT, written where the contract itself reads it from. */
  const block = async (address: string, view: string) => {
    const blocked = async () => (await node.simulate(DEPLOYER, node.usdc, selector(view) + pad(address))).value === '0x' + pad(1n);
    for (let slot = 0n; slot < 300n; slot++) {
      const at = keccak_256(toBytes(pad(address) + pad(slot))), was = await node.evm.stateManager.getStorage(A(node.usdc), at);
      if (was.some(byte => byte !== 0)) continue;
      await node.evm.stateManager.putStorage(A(node.usdc), at, toBytes(pad(1n)));
      if (await blocked()) return;
      await node.evm.stateManager.putStorage(A(node.usdc), at, was);
    }
    throw new Error('No blacklist slot found');
  };
  const payData = (o: Order, deadline = BigInt(time() + 900)) => safePayCall(o.id, o.player, o.recipient, o.amount, deadline);
  return { node, safe, module, owner, owners, keys, payer, device, payerKey, stranger, spare, spareSecret, gas, view, raw, time, advance, mint, block, enabled, payData,
    /** A Safe transaction calling `to`, signed by the first `threshold` owners; true when it went through. */
    exec: (to: string, data: string) => execBy(keys.slice(0, threshold), to, data),
    execBy,
    /** The payer's payout call of `o`, valid for 15 minutes unless `deadline` says otherwise. */
    pay: (o: Order, deadline?: bigint) => send(node, payerKey, module, payData(o, deadline)),
    call: (key: TestKey, data: string) => send(node, key, module, data),
    spent: (player = zero) => view(selector('spent(bytes32)') + pad(player)),
  };
}

export { enableCall };
