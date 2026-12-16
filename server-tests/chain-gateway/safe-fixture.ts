import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { privateToAddress } from '@ethereumjs/util';
import { createGasSigner, randomGasKey } from '../../server/chain-gateway/signer';
import { signedRaw, signingDigest, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { dynamic, enableCall, LOCAL_CHAIN, ownerDigest, pad, selector, type Limits, type Withdrawal } from '../../scripts/crypto-gateway/safe-abi';
import { A, ARTIFACTS, COMPILED, DEPLOYER, EvmNode, hex, toBytes, type EvmNode as ChainNode } from './evm-node';

const requireArtifact = createRequire(import.meta.url);
const base = '@safe-global/safe-smart-account/build/artifacts/contracts/';
const singletonCode: string = requireArtifact(base + 'Safe.sol/Safe.json').bytecode;
const factoryCode: string = requireArtifact(base + 'proxies/SafeProxyFactory.sol/SafeProxyFactory.json').bytecode;
const zero = pad(0n);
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

export const fieldsFor = (from: string, node: EvmNode, to: string, data: string): SweepTxFields => ({
  type: 2, chainId: LOCAL_CHAIN, nonce: node.nonceOf(from, node.head), tip: node.tip, maxFee: 100_000_000n, gasLimit: 700_000n, to, data,
});

export async function send(node: EvmNode, key: ReturnType<typeof testKey>, to: string, data: string) {
  const fields = fieldsFor(key.address, node, to, data);
  const hash = await node.accept(signedRaw(fields, key.sign(signingDigest(fields))));
  await node.mine();
  node.finalize();
  return node.receipts.get(hash)!.status === '0x1';
}

/**
 * A Safe transaction of a one-owner Safe calling `to` with `data`, with the owner's prevalidated signature (the enclosing transaction must
 * be sent by that owner), as enableCall builds it for the Safe itself.
 */
export function safeExecCall(to: string, data: string, owner: string) {
  const body = dynamic(data.replace(/^0x/, ''));
  return selector('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')
    + pad(to) + zero + pad(320n) + zero.repeat(6) + pad(320n + BigInt(body.length / 2)) + body + dynamic(pad(owner) + zero + '01');
}

/**
 * A Safe proxy of the pinned @safe-global/safe-smart-account build, created through its proxy factory: one owner and threshold one, no
 * delegated setup code or fallback handler. `owner` null leaves the proxy without setup (no owners, threshold zero).
 */
export async function deploySafe(node: Pick<ChainNode, 'deploy' | 'evm' | 'evmBlock'>, owner: string | null) {
  const singleton = await node.deploy(singletonCode), factory = await node.deploy(factoryCode);
  const setup = owner === null ? '' : selector('setup(address[],uint256,address,bytes,address,address,uint256,address)').slice(2)
    + pad(256n) + pad(1n) + zero + pad(320n) + zero.repeat(4) + pad(1n) + pad(owner) + zero;
  const create = selector('createProxyWithNonce(address,bytes,uint256)') + pad(singleton) + pad(96n) + pad(1n) + dynamic(setup);
  const deployed = await node.evm.runCall({ caller: A(DEPLOYER), to: A(factory), data: toBytes(create), gasLimit: 5_000_000n, block: node.evmBlock() });
  assert.equal(deployed.execResult.exceptionError, undefined);
  return '0x' + hex(deployed.execResult.returnValue).slice(-40);
}

export async function safeFixture(options: { relay?: string; limits?: Limits; owner?: string; falseToken?: boolean } = {}) {
  const device = testKey(), owner = options.owner ?? device.address, relayKey = testKey(), relay = options.relay ?? relayKey.address;
  // The gas payer of sweeps: the deposit factory accepts sweeps from it and from the Safe (the casino wallet).
  const gas = testKey();
  const node = await EvmNode.blank(Number(LOCAL_CHAIN), { funded: [[owner, 10n ** 18n], [relay, 10n ** 18n], [gas.address, 10n ** 18n]] });
  await node.mine([], START);
  // One owner, threshold one, no delegated setup code or fallback handler.
  const safe = await deploySafe(node, owner);
  node.usdc = await node.deploy(COMPILED[options.falseToken ? 'TestFalseToken' : 'TestStableToken'].bytecode);
  const limits = options.limits ?? TEST_LIMITS;
  const module = await node.deploy(COMPILED.RoyalSafePayoutModule.bytecode + [safe, node.usdc, owner, relay, DELAY, ...limits].map(pad).join(''));
  node.factory = await node.deploy(ARTIFACTS.contracts.RoyalDepositFactory.bytecode + pad(safe) + pad(gas.address));
  const view = async (data: string, target = module) => {
    const result = await node.simulate(DEPLOYER, target, data);
    assert.ok(result.ok);
    return BigInt(result.value);
  };
  const enabled = () => view(selector('isModuleEnabled(address)') + pad(module), safe);
  if (!options.owner) {
    assert.ok(await send(node, device, safe, enableCall(safe, module, owner)));
    assert.equal(await enabled(), 1n);
  }
  const time = () => node.times.get(node.head)!;
  const advance = async (seconds: number) => { await node.mine([], time() + seconds); node.finalize(); };
  const permission = async (w: Withdrawal, deadline = BigInt(time() + 900)) => {
    const epoch = await view(selector('epoch()'));
    const { r, s, yParity } = device.sign(ownerDigest(module, w, deadline, epoch));
    return { deadline, r, s, v: 27n + BigInt(yParity) };
  };
  const mint = (units: bigint) => node.mine([{ to: node.usdc, data: selector('mint(address,uint256)') + pad(safe) + pad(units) }]);
  return { node, safe, module, owner, relay, device, relayKey, gas, permission, view, time, advance, mint, enabled,
    control: (data: string) => send(node, device, module, data),
    /** A Safe transaction calling `to`, sent by the owner's device; true when it went through (a refused inner call reverts it). */
    exec: (to: string, data: string) => send(node, device, safe, safeExecCall(to, data, owner)),
    pay: (data: string) => send(node, relayKey, module, data),
    spent: (player = zero) => view(selector('spent(bytes32)') + pad(player)),
  };
}
