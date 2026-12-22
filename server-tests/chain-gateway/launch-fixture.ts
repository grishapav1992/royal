import type { TestContext } from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateToAddress } from '@ethereumjs/util';
import { hex, NodeError, EvmNode } from '../../scripts/crypto-gateway/evm-node';
import { launch, launchPlan, launchSettings, REHEARSAL_USDC, type LaunchSettings } from '../../scripts/crypto-gateway/mainnet-launch';
import { safeExecCall } from '../../scripts/crypto-gateway/safe-abi';
import { safeRelease, SINGLETON_FACTORY, SINGLETON_FACTORY_CODE } from '../../scripts/crypto-gateway/safe-contracts';
import { READ_RETRY, Rpc, RpcError } from '../../scripts/crypto-gateway/testnet';
import { checksumAddress } from '../../server/chain-gateway/address';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { createGasSigner, randomGasKey } from '../../server/chain-gateway/signer';
import { word } from '../../server/chain-gateway/transaction';
import { BASE_USDC_STATE, send, type TestKey } from './safe-fixture';
import { A, toBytes } from './evm-node';

// The launch on Base (scripts/crypto-gateway/mainnet-launch.ts) and the operations of the Safe after it (safe-operation.ts) on a local chain with Base's number: the real Safe 1.5.0 at its canonical
// addresses, the real code of USDC, the real singleton factory. No network, no money; the phone is a key of the test.
READ_RETRY.waitMs = 5;

const ETH = 10n ** 18n;
export const EXAMPLE = readFileSync(new URL('../../docs/crypto-gateway-launch.example.json', import.meta.url), 'utf8');
export type File = { deployer: unknown; safe: { owners: unknown[]; threshold: unknown }; module: Record<string, unknown>;
  gateway: Record<string, unknown> & { gasPayer: unknown; turnkey?: Record<string, unknown>; signingServer?: Record<string, unknown>;
    networks: (Record<string, unknown> & { sweep: Record<string, unknown>; payout: Record<string, unknown>; tokens: Record<string, unknown>[] })[] } };
export const keyOf = () => { const secret = randomGasKey(); return createGasSigner(secret, '0x' + hex(privateToAddress(secret))); };
export type Keys = Record<'deployer' | 'phone' | 'gas' | 'payer' | 'reserve', TestKey>;
export const newKeys = (): Keys => ({ deployer: keyOf(), phone: keyOf(), gas: keyOf(), payer: keyOf(), reserve: keyOf() });

/** The step after the trial of the example, as in docs/crypto-gateway-mainnet-limits.md: the module and the file of networks. */
export const START = { module: { maximum: '2000', playerDay: '2000', casinoDay: '2000' }, mistTrackDailyRequests: 100,
  payout: { minUnits: '50000000', maxUnits: '500000000', playerDailyUnits: '500000000', casinoDailyUnits: '2000000000' } };
/** The example of the documents, filled in as the owner fills it: with the numbers of the start, or (`trial`) those it has, of the trial. */
export function filled(keys: Keys, edit?: (file: File) => void, trial = false) {
  const file = JSON.parse(EXAMPLE) as File, g = file.gateway;
  if (!trial) {
    Object.assign(file.module, START.module);
    g.mistTrackDailyRequests = START.mistTrackDailyRequests;
    Object.assign(g.networks[0].payout, START.payout);
  }
  file.deployer = checksumAddress(keys.deployer.address);
  file.safe.owners = [checksumAddress(keys.phone.address)];
  g.gasPayer = checksumAddress(keys.gas.address);
  g.telegram = { chatId: '555000111' };
  g.turnkey = { organizationId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', apiPublicKey: '02' + 'ab'.repeat(32),
    signWith: checksumAddress(keys.payer.address) };
  g.signingServer = { address: checksumAddress(keys.reserve.address), url: 'https://signer.example.com' };
  edit?.(file);
  return JSON.stringify(file);
}
/** What the phone gives the site of Safe: its signature of the Safe transaction hash, EIP-712 (v 27, 28) or, `eth`, in the eth_sign form (v 31, 32). */
export function signHash(key: TestKey, hash: string, eth = false) {
  const bytes = Buffer.from(hash.slice(2), 'hex');
  const { yParity, r, s } = key.sign(eth ? keccak256(Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n32'), bytes])) : bytes);
  return '0x' + word(r) + word(s) + ((eth ? 31 : 27) + yParity).toString(16);
}
/** A local chain with the number and the contracts of Base (or of the test network of the rehearsal), the keys and a settings file. */
export async function fixture(t: TestContext, o: { rehearsal?: boolean; trial?: boolean; edit?: (file: File) => void; without?: 'safe' | 'usdc'; deployerEth?: bigint } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'royal-launch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const keys = newKeys(), release = safeRelease();
  const node = await EvmNode.blank(o.rehearsal ? 84532 : 8453, { l1Fee: 20_000_000n,
    funded: [[keys.deployer.address, o.deployerEth ?? ETH / 100n], ...(['phone', 'gas', 'payer'] as const).map((k): [string, bigint] => [keys[k].address, ETH / 100n])] });
  await node.mine([], 1_800_000_000);
  await node.preinstall(SINGLETON_FACTORY, SINGLETON_FACTORY_CODE);
  if (o.without !== 'safe') for (const c of [release.singleton, release.proxyFactory, release.fallbackHandler]) await node.preinstall(c.address, c.code);
  const real = BASE_USDC_STATE, usdc = o.rehearsal ? REHEARSAL_USDC : real.usdc;
  if (o.without !== 'usdc') {
    await node.preinstall(usdc, real.proxyCode);
    await node.preinstall(real.implementation, real.implementationCode);
    for (const [slot, value] of Object.entries(real.storage)) await node.evm.stateManager.putStorage(A(usdc), toBytes(slot), toBytes(value));
  }
  node.usdc = usdc;
  // answer: what a provider says instead of the node. final: whether the final block already shows the latest state.
  const fault = { answer: null as null | ((role: string, method: string, params: unknown[]) => unknown), final: true, dropAnswer: 0 };
  class Provider extends Rpc {
    override async call<T>(method: string, params: unknown[] = []): Promise<T> {
      const other = fault.answer?.(this.role, method, params);
      if (other !== undefined) { if (other instanceof Error) throw other; return other as T; }
      if (!fault.final && params[1] === 'finalized' && (method === 'eth_getCode' || method === 'eth_call')) return '0x' as T;
      let result: unknown;
      try { result = await node.rpc(method, params); } catch (error) {
        if (error instanceof NodeError) throw new RpcError(`${method}: ${this.role} provider refused the request`, error.code, error.code === 3);
        throw error;
      }
      if (method === 'eth_sendRawTransaction') {
        await node.mine();
        node.finalize();
        if (node.sent.length === fault.dropAnswer) throw new RpcError('answer lost');
      }
      return result as T;
    }
  }
  const rpc = { primary: new Provider('', 'primary'), secondary: new Provider('', 'secondary') };
  const settings = (edit = o.edit) => launchSettings(filled(keys, edit, o.trial), o.rehearsal);
  const lines: string[] = [], signers = { loaded: 0 };
  /** The services of Safe: the signatures they hold for any hash asked (none until the phone signs), and the hashes asked. */
  const service = { signatures: [] as string[], asked: [] as string[] };
  /** One run of the command; `code`: the owner's --send. */
  const run = async (code?: string, s: LaunchSettings = settings(), signer = keys.deployer) => {
    lines.length = 0;
    return launch(s, { rpc, directory, log: line => { lines.push(...line.split('\n')); }, service: async hash => { service.asked.push(hash); return service.signatures; },
      ...(code === undefined ? {} : { send: { code, signer: () => { signers.loaded++; return signer; } } }) });
  };
  const plan = launchPlan(settings()), said = () => lines.join('\n');
  /** The phone signs a Safe transaction calling `to`. */
  const phone = (to: string, data: string) => send(node, keys.phone, plan.at.safe, safeExecCall(to, data, [keys.phone.address]));
  return { node, keys, rpc, fault, settings, run, plan, said, lines, phone, directory, signers, service, files: () => readdirSync(directory).sort() };
}
