import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumAddress, forwarderImplementation } from '../../server/chain-gateway/address';
import { paymentGatewayConfig, ZERO_ADDRESS, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { boolAnswer, MODULE_SELECTORS, moduleMatches, readSafeLimits, safeCheckCause, SAFE_SELECTORS, tokenUnits, type SafeLimits } from '../../server/chain-gateway/safe';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { dearState, factoryBuild, forwarderMatches, sweeperAnswer, SWEEPER_SELECTOR, word } from '../../server/chain-gateway/transaction';
import { insideCheckout } from '../../server/payout-signer/key-file';
import { CHAIN_PAYOUT_SAFE_TEXT } from '../../src/shared/chainGatewayAdmin';
import { LAUNCH_NETWORKS, REHEARSALS, type LaunchNetwork } from './launch-networks';
import { isReleaseSafe, pairReader, settled, withoutFinalState, type PairReader } from './pair-reader';
import { selector, type Limits } from './safe-abi';
import {
  create2Address, createProxyCall, safeProxyAddress, safeRelease, safeSetupCall, SAFE_VERSION, SINGLETON_FACTORY, SINGLETON_FACTORY_CODE,
} from './safe-contracts';
import {
  AGAIN, checkChainId, dataFee, execSize, mostFee, ownerSignatures, phoneSteps, safeCallHash, safeRights, safeService, sendSafeCall, standIn, type SafeCall, type SafeService,
} from './safe-transaction';
import {
  formatCoins, formatEth, keySigner, option, Rpc, RpcError, sendWithin, typedAddress, UsageError, writePrivateJson, type ProviderPair,
} from './testnet';

// The contracts of the payment gateway on a production network (launch-networks.ts: USDC on Base, USDT on six more). One settings file is one
// network. Run by the owner on their own computer, never by the server:
//   node --import tsx scripts/crypto-gateway/mainnet-launch.ts <settings.json>                            looks and sends nothing
//   node --import tsx scripts/crypto-gateway/mainnet-launch.ts <settings.json> --send <code> --key <file>  deploys what is missing
//   ... --rehearsal   the same file on the test network of its network, with test coins and without MistTrack. On a network that Safe has no site for
//                     a key file signs instead of the phone: --owner-key <file>, taken with --rehearsal alone
// The settings file (docs/crypto-gateway-launch.example.json) holds the owner's numbers; this script has none of its own. It deploys three
// contracts: the Safe 1.5.0 owned by the owner's phone, the payout module v3 with the limits of the file, and the deposit factory that
// sends every deposit to that Safe. All three go through a CREATE2 factory, so each address follows from the file alone: a run cut off at any
// point is repeated without a second deployment, and other numbers give another module, never a changed one. `--send` needs the code the
// look printed for exactly this file. The one-time key pays the gas and gets no right anywhere. The module is enabled by a Safe transaction
// the phone only signs on the site of Safe, which keeps the signature in the services of Safe; this script finds it there, checks it and
// sends it with the one-time key. A phone wallet that sent it itself might connect a smart account (EIP-7702) to the owner, as MetaMask did
// in the rehearsal of 21.12.2026. The signature also proves that the phone holds the key of the Safe before any money arrives.
// When the final block of both providers shows everything, the settings of the payment service are written, for a payout switch still closed
// (CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED). Providers: CHAIN_GATEWAY_RPC_<NETWORK>_PRIMARY and _SECONDARY, or two public ones.
// Prints addresses, amounts and transaction hashes only, never a key or a provider address.

const label = (address: string) => checksumAddress(address);
/** The coin of a network: all that its amounts need. */
export type Coin = Pick<LaunchNetwork, 'token'>;
/** Ledger units (6 digits) of the coin of a network. */
export const money = (units: bigint, { token }: Coin) => {
  const [whole, fraction] = formatCoins(units, 6).split(',');
  return whole.replace(/\B(?=(\d{3})+$)/g, ' ') + (fraction ? ',' + fraction : '') + ' ' + token.symbol;
};
export const percent = (bps: number) => formatCoins(BigInt(bps), 2) + '%';

/**
 * Accounts of the test networks (docs/crypto-gateway-base-sepolia.md): the operator, the casino wallet, the gas payer, the test Safe owner, the
 * Turnkey test key and the reserve test key. Their keys lie in files of the test tools or were shown while testing: never on a production network.
 */
export const TEST_ACCOUNTS: readonly string[] = ['0xcbb340317715e9e8579b27b353129af9c1b8910d', '0x2caedb7265a60ab81633381680b015f71854505b',
  '0x57d12415e39fc16dd5256780317c4054dbd317ca', '0x07d330bffdd7b26cbf15975387d600526d058e46', '0x5418f05cbd096870270d9bb4781fecd9fafccd3a',
  '0xbffc1fe048382483317ac6ba8ace8d1bf1dc7431'];
/**
 * Gas each deployment reserves at most, for the cost the look prints; the transaction itself is estimated when it is sent. On Base the
 * estimates of 21.12.2026 with the fifth the sender adds are 321, 2 458 and 1 250 thousand: the rest covers a dearer price as well. coin: the
 * test coin of a rehearsal.
 */
export const PLANNED_GAS = { coin: 500_000n, safe: 450_000n, module: 3_300_000n, factory: 1_800_000n } as const;
/** The same for the Safe transaction that enables the module, sent by this script with the signature of the phone. */
export const ENABLE_GAS = 150_000n;
/**
 * Both where new state is dear (dearState): on Ethereum Sepolia on 27.12.2026 the limits were 1 468, 16 768 and 8 492 thousand and 357 for the module's
 * enabling, for a contract pays for each of its bytes there. Ethereum itself asks as little as Base until 26.01.2027.
 */
const DEAR_PLANNED_GAS = { coin: 3_500_000n, safe: 1_600_000n, module: 18_000_000n, factory: 9_500_000n, enable: 450_000n } as const;
export const plannedGas = (network: { id: string }) => dearState(network) ? DEAR_PLANNED_GAS : { ...PLANNED_GAS, enable: ENABLE_GAS };
/** Fixes the Safe's address together with its owners and the Safe build. */
const SAFE_SALT_NONCE = BigInt('0x' + Buffer.from('royal-base-safe/1').toString('hex'));
const ZERO_SALT = word(0n);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The settings file

export type Row = Record<string, unknown>;
export interface LaunchSettings {
  /** limits: in ledger units (6 digits), like every amount of the cashier; the module itself is given them in the units of the coin (rawLimits). */
  network: LaunchNetwork; deployer: string; owners: string[]; threshold: number; limits: SafeLimits; delay: number;
  /** The settings of the payment service without the addresses this script deploys; `complete` puts them in. */
  gateway: Row; gasPayer: string; payer: string; payerIs: 'turnkey' | 'server'; reserve: string | null;
}

export const row = (value: unknown, path: string, keys: readonly string[]): Row => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UsageError(`Файл настроек: нет раздела ${path}.`);
  const has = Object.keys(value), missing = keys.filter(k => !has.includes(k)), extra = has.filter(k => !keys.includes(k));
  if (missing.length || extra.length) {
    throw new UsageError(`Файл настроек, раздел ${path}: ` + [missing.length ? 'нет ' + missing.join(', ') : '', extra.length ? 'лишнее ' + extra.join(', ') : '']
      .filter(Boolean).join('; ') + '.');
  }
  return value as Row;
};
const PLACEHOLDER = /^ЗАПОЛНИТЬ/;
function placeholders(value: unknown, path: string): string[] {
  if (typeof value === 'string') return PLACEHOLDER.test(value) ? [path] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => placeholders(child, Array.isArray(value) ? `${path}[${key}]` : path ? path + '.' + key : key));
}
/** A decimal text ("2000", "12.5") as whole units of `decimals` digits; null for anything else. */
export function decimalUnits(value: unknown, decimals: number): bigint | null {
  if (typeof value !== 'string' || !new RegExp(`^(0|[1-9][0-9]{0,8})([.][0-9]{1,${decimals}})?$`).test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0'));
}
function amount(value: unknown, path: string, decimals: number) {
  const units = decimalUnits(value, decimals);
  if (units === null) throw new UsageError(`Файл настроек, ${path}: нужно число в кавычках, например "2000". Сейчас: ${JSON.stringify(value)}.`);
  return units;
}
/** What the module would refuse in these limits, by the rules of its own checkLimits, which only reverts; null when it takes them. */
export function limitsFault(l: SafeLimits): string | null {
  if (l.minimum <= 0n || l.minimum > l.maximum) return 'minimum должен быть больше нуля и не больше maximum';
  if (l.maximum > l.playerDay) return 'maximum не может быть больше playerDay';
  if (l.playerDay > l.casinoDay) return 'playerDay не может быть больше casinoDay';
  if (l.reserve <= 0n) return 'reserve должен быть больше нуля';
  if (l.singleBps <= 0 || l.singleBps > l.playerBps) return 'singlePercent должен быть больше нуля и не больше playerPercent';
  if (l.playerBps > l.casinoBps || l.casinoBps > 10_000) return 'playerPercent не может быть больше casinoPercent, а тот больше 100';
  return null;
}
export function whole(value: unknown, path: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(`Файл настроек, ${path}: нужно целое число от ${min} до ${max}. Сейчас: ${JSON.stringify(value)}.`);
  }
  return value;
}
export function address(value: unknown, path: string, strict = false) {
  let lower = '';
  try { lower = typedAddress(typeof value === 'string' ? value : undefined); } catch { /* refused below */ }
  if (!lower || lower === ZERO_ADDRESS) throw new UsageError(`Файл настроек, ${path}: это не адрес или в нём опечатка. Скопируй его целиком из кошелька.`);
  // The Safe belongs to this address for good: one wrong letter in an address without the checksum of its upper case letters shows nowhere.
  if (strict && value !== checksumAddress(lower)) {
    throw new UsageError(`Файл настроек, ${path}: адрес нужен с большими и маленькими буквами, как его показывает кошелёк: по ним видна опечатка.`);
  }
  return lower;
}

const MODULE_KEYS = ['minimum', 'maximum', 'playerDay', 'casinoDay', 'reserve', 'withdrawals', 'singlePercent', 'playerPercent', 'casinoPercent', 'delayHours'];

/** The file as JSON with every place filled in. */
export function filledFile(text: string): unknown {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new UsageError('Файл настроек не читается как JSON: проверь запятые и кавычки.'); }
  const empty = placeholders(raw, '');
  if (empty.length) throw new UsageError('Файл настроек: ещё не заполнено ' + empty.join(', ') + '.');
  return raw;
}
/** The limits of the section `path` and the delay of their change in seconds. */
export function limitsOf(value: unknown, path: string): { limits: SafeLimits; delay: number } {
  const m = row(value, path, MODULE_KEYS), at = (key: string) => path + '.' + key;
  const coins = (key: string) => amount(m[key], at(key), 6), share = (key: string) => Number(amount(m[key], at(key), 2));
  const limits: SafeLimits = { minimum: coins('minimum'), maximum: coins('maximum'), playerDay: coins('playerDay'), casinoDay: coins('casinoDay'),
    reserve: coins('reserve'), withdrawals: whole(m.withdrawals, at('withdrawals'), 1, 100), singleBps: share('singlePercent'),
    playerBps: share('playerPercent'), casinoBps: share('casinoPercent') };
  const delay = whole(m.delayHours, at('delayHours'), 1, 720) * 3600, fault = limitsFault(limits);
  if (fault) throw new UsageError(`Файл настроек, ${path}: ${fault}.`);
  return { limits, delay };
}
/** What the texts call the contract with the limits («модуль», «модуля», «в модуле») and where the money lies («денег Safe», «остаётся в Safe»). */
export interface Names { it: string; of: string; in: string; moneyOf: string; moneyIn: string }
export const MODULE_NAMES: Names = { it: 'модуль', of: 'модуля', in: 'в модуле', moneyOf: 'Safe', moneyIn: 'Safe' };
/** The cashier must not promise what the contract with the limits refuses, and the contract must not let out more than the cashier's own daily limit. */
export function cashierAgrees(config: ChainGatewayConfig, l: SafeLimits, coin: Coin, names = MODULE_NAMES) {
  const payout = config.networks[0].payout!, usd = (units: bigint) => money(units, coin), it = names.it;
  const agree = (fits: boolean, text: string) => { if (!fits) throw new UsageError(`Файл настроек, касса и ${it} расходятся: ${text}.`); };
  agree(payout.minUnits >= l.minimum, `касса выводит от ${usd(payout.minUnits)}, ${it} от ${usd(l.minimum)}`);
  agree(payout.maxUnits <= l.maximum, `касса выводит до ${usd(payout.maxUnits)}, ${it} до ${usd(l.maximum)}`);
  agree(payout.playerDailyUnits <= l.playerDay, `игроку за сутки в кассе ${usd(payout.playerDailyUnits)}, ${names.in} ${usd(l.playerDay)}`);
  agree(payout.casinoDailyUnits === l.casinoDay, `всем игрокам за сутки в кассе ${usd(payout.casinoDailyUnits)}, ${names.in} ${usd(l.casinoDay)}`);
  agree(config.playerDailyWithdrawals! <= l.withdrawals, `выводов игрока за сутки в кассе ${config.playerDailyWithdrawals}, ${names.in} ${l.withdrawals}`);
}
/** Who signs the payouts by the settings of the payment service, and the other signer of the file, if any. */
export function payoutKeys(config: ChainGatewayConfig) {
  if (!config.payoutSigner) throw new UsageError('Файл настроек, gateway: нужен turnkey или signingServer с payoutSigner, ключ из файла в основной сети не подписывает.');
  const server = config.payoutSigner === 'server';
  return { payerIs: config.payoutSigner, payer: server ? config.signingServer!.address : config.turnkey!.signWith,
    reserve: (server ? config.turnkey?.signWith : config.signingServer?.address) ?? null };
}
/** Every role has a key of its own, and on a production network none of them was a key of the tests. */
export function distinctRoles(roles: readonly (readonly [address: string, name: string])[], test: boolean, show: (address: string) => string = label) {
  roles.forEach(([a, name], i) => {
    const twin = roles.slice(0, i).find(([b]) => a === b);
    if (twin) throw new UsageError(`Файл настроек: ${twin[1]} и ${name} это один адрес ${show(a)}. У каждой роли должен быть свой ключ.`);
    if (!test && TEST_ACCOUNTS.includes(a)) throw new UsageError(`Файл настроек: ${name} ${show(a)} это ключ из тестовой сети. Для основной сети нужен новый.`);
  });
}

/** Reads and checks the settings file: everything that can be wrong without looking at the chain is refused here. */
export function launchSettings(text: string, rehearsal = false): LaunchSettings {
  const raw = filledFile(text);
  const file = row(raw, 'целиком', ['deployer', 'safe', 'module', 'gateway']), { gateway, network } = gatewayDraft(file.gateway, rehearsal);
  const safe = row(file.safe, 'safe', ['owners', 'threshold']);
  row(file.module, 'module', MODULE_KEYS);
  const deployer = address(file.deployer, 'deployer');
  if (!Array.isArray(safe.owners) || !safe.owners.length || safe.owners.length > 10) throw new UsageError('Файл настроек, safe.owners: нужен список от 1 до 10 адресов.');
  const owners = safe.owners.map((owner, i) => address(owner, `safe.owners[${i}]`, true));
  const threshold = whole(safe.threshold, 'safe.threshold', 1, owners.length);
  const { limits, delay } = limitsOf(file.module, 'module');

  // The addresses this script deploys are not known yet; any three stand in while the payment service's own reader checks the rest.
  const config = gatewayConfig(complete(gateway, { safe: '0x' + 'a1'.repeat(20), module: '0x' + 'a2'.repeat(20), factory: '0x' + 'a3'.repeat(20) }, delay), network);
  const gasPayer = config.gasPayer!; // the reader above refuses sweep settings without it, and gatewayDraft a file without sweep
  const { payer, payerIs, reserve } = payoutKeys(config);
  cashierAgrees(config, limits, network);
  distinctRoles([...owners.map((o, i) => [o, `владелец Safe ${i + 1}`] as const), [deployer, 'deployer'], [gasPayer, 'gasPayer'], [payer, 'ключ выводов'],
    ...(reserve ? [[reserve, 'запасной ключ выводов'] as const] : [])], rehearsal);
  return { network, deployer, owners, threshold, limits, delay, gateway, gasPayer, payer, payerIs, reserve };
}

/**
 * The payment service's settings of the file and the network they are for; the four places this script fills must be absent. In a rehearsal the
 * network becomes the test one (REHEARSALS): its number, its coin, and what its nodes and its keys can do.
 */
function gatewayDraft(raw: unknown, rehearsal: boolean): { gateway: Row; network: LaunchNetwork } {
  const gateway = structuredClone(raw) as Row, networks = gateway?.networks;
  if (!gateway || typeof gateway !== 'object' || !Array.isArray(networks) || networks.length !== 1) throw new UsageError('Файл настроек, gateway.networks: нужна ровно одна сеть.');
  const chain = networks[0] as Row, sweep = chain?.sweep as Row | undefined, payout = chain?.payout as Row | undefined;
  if (!sweep || !payout || typeof sweep !== 'object' || typeof payout !== 'object') throw new UsageError('Файл настроек, gateway.networks[0]: нужны разделы sweep и payout.');
  const id = typeof chain.id === 'string' ? chain.id : '', main = Object.hasOwn(LAUNCH_NETWORKS, id) ? LAUNCH_NETWORKS[id] : undefined;
  if (!main) throw new UsageError(`Файл настроек, gateway.networks[0].id: сеть должна быть одной из ${Object.keys(LAUNCH_NETWORKS).join(', ')}.`);
  if (chain.chainId !== main.chainId) throw new UsageError(`Файл настроек, gateway.networks[0]: у сети ${id} номер ${main.chainId}, а в файле ${JSON.stringify(chain.chainId)}.`);
  const filled = [['factory', chain.factory], ['sweep.treasury', sweep.treasury], ['payout.treasury', payout.treasury], ['payout.safe', payout.safe]]
    .filter(([, value]) => value !== undefined).map(([key]) => key);
  if (filled.length) throw new UsageError(`Файл настроек, gateway.networks[0]: убери ${filled.join(', ')}. Эти адреса впишет скрипт.`);
  if (!rehearsal) return { gateway, network: main };
  const network = REHEARSALS[id], { name, maxBlockRange, blacklist, blockSeconds, lowGas } = network.gateway!;
  Object.assign(chain, { id: network.id, name, chainId: network.chainId, maxBlockRange, ...(blockSeconds ? { blockSeconds } : {}),
    tokens: [{ ...network.token, blacklist }], depositRisk: { ...chain.depositRisk as Row, mode: 'testnet-skip' } });
  payout.risk = 'testnet-skip';
  if (lowGas) [sweep.lowGasBalance, payout.lowGasBalance] = [lowGas.sweep, lowGas.payout];
  return { gateway, network };
}
export interface LaunchAddresses { safe: string; module: string; factory: string }
/** The settings of the payment service with the deployed addresses in their four places. */
export function complete(gateway: Row, at: LaunchAddresses, delay: number): Row {
  const file = structuredClone(gateway), chain = (file.networks as Row[])[0];
  chain.factory = label(at.factory);
  chain.sweep = { ...chain.sweep as Row, treasury: label(at.safe) };
  chain.payout = { ...chain.payout as Row, treasury: label(at.safe), safe: { module: label(at.module), delay } };
  return file;
}
/** The file as the payment service itself reads it on production; a rehearsal is read as a test network. */
export function gatewayConfig(file: Row, network: Pick<LaunchNetwork, 'id' | 'test'>): ChainGatewayConfig & { networks: ChainNetwork[] } {
  const key = 'CHAIN_GATEWAY_RPC_' + network.id.toUpperCase().replace(/-/g, '_');
  let config: ChainGatewayConfig;
  try {
    config = paymentGatewayConfig({ NODE_ENV: network.test ? 'test' : 'production', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'gateway',
      [key + '_PRIMARY']: 'https://primary.invalid', [key + '_SECONDARY']: 'https://secondary.invalid' }, () => JSON.stringify(file));
    const error = config.networks[0].payoutError;
    if (error) throw new Error(error);
  } catch (error) { throw new UsageError('Файл настроек, раздел gateway не принял платёжный сервис: ' + (error as Error).message + '.'); }
  return config;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The plan: every address and every call follow from the settings and the pinned builds

export const release = safeRelease();
const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as {
  contracts: Record<'RoyalSafePayoutModule' | 'RoyalDepositFactory', { bytecode: string }> };

/** The limits in the order the module takes them, its amounts in the units of the coin: the USDT of BNB Chain has 18 digits. */
export const rawLimits = (l: SafeLimits, { token }: Coin): Limits => {
  const raw = (units: bigint) => tokenUnits(units, token.decimals);
  return [raw(l.minimum), raw(l.maximum), raw(l.playerDay), raw(l.casinoDay), raw(l.reserve), BigInt(l.withdrawals), BigInt(l.singleBps), BigInt(l.playerBps), BigInt(l.casinoBps)];
};
export type StepName = keyof typeof PLANNED_GAS;
interface Step { name: StepName; title: string; address: string; to: string; data: string }
export function launchPlan(s: LaunchSettings) {
  const { token, coinBuild } = s.network, setup = safeSetupCall(s.owners, s.threshold, release.fallbackHandler.address), safe = safeProxyAddress(release, setup, SAFE_SALT_NONCE);
  const moduleCode = artifacts.contracts.RoyalSafePayoutModule.bytecode + [word(safe), word(token.contract), word(s.payer), word(BigInt(s.delay)),
    ...rawLimits(s.limits, s.network).map(v => word(v))].join('');
  const factoryCode = artifacts.contracts.RoyalDepositFactory.bytecode + word(safe) + word(s.gasPayer);
  const create2 = (code: string) => ({ address: create2Address(SINGLETON_FACTORY, ZERO_SALT, code), to: SINGLETON_FACTORY, data: '0x' + ZERO_SALT + code.slice(2) });
  const steps: Step[] = [
    ...(coinBuild ? [{ name: 'coin' as const, title: 'Тестовая монета', address: token.contract, to: SINGLETON_FACTORY, data: coinBuild.data }] : []),
    { name: 'safe', title: 'Safe', address: safe, to: release.proxyFactory.address, data: createProxyCall(release.singleton.address, setup, SAFE_SALT_NONCE) },
    { name: 'module', title: 'Модуль вывода', ...create2(moduleCode) }, { name: 'factory', title: 'Фабрика адресов', ...create2(factoryCode) }];
  const [module, factory] = steps.slice(-2), at: LaunchAddresses = { safe, module: module.address, factory: factory.address };
  // What the owner saw in the look: the network, the three addresses (which carry every number of the contracts) and the cashier's settings.
  const code = Buffer.from(keccak256(new TextEncoder().encode(JSON.stringify([s.network.chainId, s.deployer, at, s.gateway])))).toString('hex').slice(0, 8);
  return { steps, at, code, enable: enableCall(at.module) };
}
const enableCall = (module: string) => selector('enableModule(address)') + word(module);
export type LaunchPlan = ReturnType<typeof launchPlan>;
/**
 * The plan for what stands in the network. The address of the module follows from its build, so after a new version of the contract the
 * same settings name another one. In a rehearsal a module of the previous version already enabled in the Safe is kept while the payment
 * service accepts it there (moduleMatches). One of this build at another address means an edited file, and a production network has only this build.
 */
export async function standingPlan(read: PairReader, s: LaunchSettings, plan: LaunchPlan): Promise<LaunchPlan> {
  if (!s.network.test || await read.code(plan.at.safe) !== release.proxy.code || await read.code(plan.at.module) !== '0x') return plan;
  for (const module of (await safeRights(read, plan.at.safe)).modules ?? []) {
    const code = await read.code(module), matches = (test: boolean) => moduleMatches(code, plan.at.safe, s.network.token.contract, BigInt(s.delay), test);
    if (!matches(true) || matches(false)) continue;
    return { ...plan, at: { ...plan.at, module }, steps: plan.steps.map(step => step.name === 'module' ? { ...step, address: module } : step), enable: enableCall(module) };
  }
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The chain

/** What stands at the address of a step: nothing yet, exactly what the plan deploys, or something else. */
async function stepState(read: PairReader, s: LaunchSettings, plan: LaunchPlan, step: Step): Promise<'missing' | 'ready' | 'other'> {
  const code = await read.code(step.address);
  if (code === '0x') return 'missing';
  if (step.name === 'coin') return code === s.network.coinBuild!.code && await read.view(step.address, selector('decimals()')) === '0x' + word(BigInt(s.network.token.decimals)) ? 'ready' : 'other';
  if (step.name === 'safe') return code === release.proxy.code && await isReleaseSafe(read, release, step.address) ? 'ready' : 'other';
  if (step.name === 'module') return moduleMatches(code, plan.at.safe, s.network.token.contract, BigInt(s.delay), s.network.test) ? 'ready' : 'other';
  return await factorySweeper(read, plan) === s.gasPayer ? 'ready' : 'other';
}
/** Who sweeps by the factory of the plan; null when something else stands there. */
async function factorySweeper(read: PairReader, { at: { factory, safe } }: LaunchPlan) {
  return factoryBuild(await read.code(factory), factory, safe) === 'current' && forwarderMatches(await read.code(forwarderImplementation(factory)), factory, safe)
    ? sweeperAnswer(await read.view(factory, SWEEPER_SELECTOR)) : null;
}
/** Only the Safe can have named another one (safe-operation.ts, sweeper): the settings written here would name a key the factory no longer obeys. */
async function otherSweeper(read: PairReader, s: LaunchSettings, plan: LaunchPlan) {
  const now = await factorySweeper(read, plan);
  return now && `Собирать пополнения может ${label(now)}, а в файле настроек gasPayer ${label(s.gasPayer)}: ключ сбора сменили после развёртывания. Файл настроек не исправляй, по нему находятся контракты. `
    + `Если ${s.network.prefix}-networks.json уже записан, поставь новый gasPayer в нём. Если ещё нет, верни прежний ключ командой sweeper (safe-operation.ts), закончи запуск и смени ключ снова. Ничего не отправлено.`;
}

/** The chain itself, before anything else is asked of it: its number, the Safe contracts, the coin, and accounts that are plain keys. */
async function checkChain(rpc: ProviderPair, read: PairReader, s: LaunchSettings) {
  const { token } = s.network;
  await checkChainId(rpc, s.network);
  const blind = await withoutFinalState(rpc, SINGLETON_FACTORY), nodes = 'CHAIN_GATEWAY_RPC_' + s.network.id.toUpperCase().replace(/-/g, '_');
  if (blind.length) throw new Error(`${blind.length > 1 ? 'Оба узла не отвечают' : blind[0] === 'primary' ? 'Первый узел не отвечает' : 'Второй узел не отвечает'} про окончательный блок сети, а настройки берутся из него. Ничего не сделано. Если повтор через минуту не поможет, задай другой узел: ${blind.map(which => `${nodes}_${which.toUpperCase()}`).join(' и ')}.`);
  for (const [name, at, code] of [...[release.singleton, release.proxyFactory, release.fallbackHandler].map(c => [c.name, c.address, c.code] as const),
    ['Safe singleton factory', SINGLETON_FACTORY, SINGLETON_FACTORY_CODE] as const]) {
    if (await read.code(at) !== code) throw new Error(`По адресу ${label(at)} в сети ${s.network.title} нет ${name} выпуска Safe ${SAFE_VERSION}. Ничего не сделано.`);
  }
  // The test coin of Base has no decimals(); on a production network the address itself is fixed by the payment service (MAINNET_TOKENS). The
  // coin a rehearsal deploys itself is a step of its plan.
  if (!s.network.coinBuild && await read.code(token.contract) === '0x' || (!s.network.test && await read.view(token.contract, selector('decimals()')) !== '0x' + word(BigInt(token.decimals)))) {
    throw new Error(`По адресу ${label(token.contract)} нет ${token.symbol}. Ничего не сделано.`);
  }
  await checkOwners(read, s);
  for (const [a, name] of [[s.deployer, 'deployer'], [s.payer, 'ключ выводов'], [s.gasPayer, 'gasPayer'], ...(s.reserve ? [[s.reserve, 'запасной ключ выводов']] : [])]) {
    if (await read.code(a) !== '0x') throw new Error(`По адресу ${label(a)} (${name}) контракт, а нужен обычный кошелёк. Ничего не сделано.`);
  }
}
/**
 * An owner of the Safe is a plain key. Where an owner has code, an EIP-7702 delegation of a phone wallet included, the Safe also accepts
 * what that code calls a signature (EIP-1271): whoever wrote the code could then sign for the Safe without the phone.
 */
async function checkOwners(read: PairReader, s: LaunchSettings) {
  for (const owner of s.owners) {
    const code = await read.code(owner);
    if (/^0xef0100[0-9a-f]{40}$/.test(code)) {
      throw new Error(`К кошельку владельца Safe ${label(owner)} подключён код «умного аккаунта» (EIP-7702, контракт ${label('0x' + code.slice(8))}). Safe тогда принимает подпись и от этого кода, `
        + 'не только от телефона. Отключи его в кошельке или возьми для Safe отдельный адрес. Дальше ничего не сделано.');
    }
    if (code !== '0x') throw new Error(`По адресу ${label(owner)} (владелец Safe) контракт, а нужен обычный кошелёк. Дальше ничего не сделано.`);
  }
}

export const sameOwners = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
/** The Safe belongs to exactly the owners of the file, no guard may refuse and no other module may move its money. Returns whether ours is enabled. */
async function checkSafeRights(read: PairReader, s: LaunchSettings, plan: LaunchPlan) {
  const { owners, threshold, guard, modules } = await safeRights(read, plan.at.safe);
  if (!owners || !sameOwners(owners, s.owners) || threshold !== s.threshold) {
    throw new Error(`У Safe ${label(plan.at.safe)} другие владельцы или другое число подписей, чем в файле настроек: ${owners?.map(label).join(', ') || 'не читаются'}. Настройки не записаны.`);
  }
  if (guard) throw new Error(`В Safe ${label(plan.at.safe)} включён сторож (guard): чужой контракт, который может запретить выводы или подписи телефона. Отключи его на сайте Safe. Настройки не записаны.`);
  if (!modules) throw new Error(`Список модулей Safe ${label(plan.at.safe)} не читается. Настройки не записаны.`);
  const strangers = modules.filter(m => m !== plan.at.module);
  if (strangers.length) {
    throw new Error(`В Safe ${label(plan.at.safe)} включён другой модуль: ${strangers.map(label).join(', ')}. Он может выводить деньги мимо этих лимитов. `
      + 'Отключи его на сайте Safe (настройки, модули) и запусти снова. Настройки не записаны.');
  }
  return modules.includes(plan.at.module);
}
export const sameLimits = (a: SafeLimits, b: SafeLimits) => Object.entries(a).every(([key, value]) => BigInt(value) === BigInt(b[key as keyof SafeLimits]));
/** The limits the module enforces now: the phone may have changed them since it was deployed. */
async function checkModule(read: PairReader, s: LaunchSettings, plan: LaunchPlan) {
  let now: SafeLimits | null = null;
  try { now = readSafeLimits(await read.view(plan.at.module, MODULE_SELECTORS.limits), s.network.token.decimals); } catch (error) { if (!(error instanceof Error && error.message === 'Invalid Safe limits')) throw error; }
  if (!now || !sameLimits(now, s.limits)) throw new Error(`Лимиты модуля ${label(plan.at.module)} в сети уже не те, что в файле настроек: их меняли после развёртывания. Настройки не записаны.`);
  if (await read.view(plan.at.module, selector('applyAfter()')) !== '0x' + word(0n)) throw new Error(`В модуле ${label(plan.at.module)} ждут своего часа другие лимиты, подписанные телефоном. Отмени их или дождись их и поправь файл. Настройки не записаны.`);
  if (boolAnswer(await read.view(plan.at.module, MODULE_SELECTORS.paused)) !== false) throw new Error(`Модуль ${label(plan.at.module)} стоит на паузе. Настройки не записаны.`);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The run

/** service: where the signatures of the phone are looked for (safeService, or a stand-in of the tests). */
export interface LaunchOptions { rpc: ProviderPair; directory: string; send?: { code: string; signer: () => GasSigner }; log?: (line: string) => void; service?: SafeService }
export type LaunchStage = 'deploy' | 'enable' | 'final-block' | 'done';

/** One run: looks at the chain, deploys what is missing when asked to, and says what the owner does next. */
export async function launch(s: LaunchSettings, o: LaunchOptions): Promise<LaunchStage> {
  const log = o.log ?? console.log, planned = launchPlan(s), { rpc } = o, read = pairReader(rpc, AGAIN);
  if (o.send && o.send.code !== planned.code) {
    throw new UsageError(`Код ${o.send.code} не от этого файла настроек. Запусти без --send, прочитай числа и возьми код оттуда. Ничего не отправлено.`);
  }
  // Nothing is deployed where nobody could sign afterwards.
  if (o.send && !o.service) safeService(s.network);
  await checkChain(rpc, read, s);
  const plan = await standingPlan(read, s, planned);
  const states = new Map<StepName, 'missing' | 'ready'>();
  for (const step of plan.steps) {
    const state = await stepState(read, s, plan, step);
    if (state === 'other') throw new Error(step.name === 'factory' && await otherSweeper(read, s, plan) || `По адресу ${label(step.address)} стоит не ${step.title} из этого файла. Ничего не отправлено.`);
    states.set(step.name, state);
  }
  const missing = plan.steps.filter(step => states.get(step.name) === 'missing');
  const words = describe(s, plan);
  words.forEach(line => log(line));
  log('');
  log('Контракты');
  for (const step of plan.steps) log(`  ${step.title}: ${label(step.address)}, ${states.get(step.name) === 'ready' ? 'развёрнут' : 'ещё нет'}`);
  const enableLeft = missing.length > 0 || boolAnswer(await read.view(plan.at.safe, SAFE_SELECTORS.isModuleEnabled + word(plan.at.module))) !== true;
  await describeFees(s, plan, rpc, read, missing, enableLeft, log);

  if (missing.length && !o.send) {
    log('');
    log(`Код этого файла: ${plan.code}`);
    log('Ничего не отправлено. Если все числа и адреса верны, запусти ещё раз с --send ' + plan.code + ' --key <файл разового ключа>.');
    return 'deploy';
  }
  if (missing.length) {
    log('');
    const signer = o.send!.signer();
    if (signer.address !== s.deployer) throw new UsageError(`Файл ключа не от адреса deployer ${label(s.deployer)}. Ничего не отправлено.`);
    for (const step of missing) await deploy(s, plan, rpc, read, step, signer, log);
  } else if (o.send && !enableLeft) log('\nВсё уже развёрнуто, модуль включён, отправлять нечего.');

  // The module is enabled by the signature of the phone, which this script sends; from then on it only reads.
  await checkModule(read, s, plan);
  if (!await checkSafeRights(read, s, plan)) {
    if (!await enableStep(s, plan, rpc, read, o, log)) return 'enable';
  }
  // The gateway takes its settings from the final block: a block that may still be replaced proves nothing about the address players pay to.
  const final = pairReader(rpc, AGAIN, 'finalized');
  for (const step of plan.steps) {
    if (await stepState(final, s, plan, step) !== 'ready') return waiting(log);
  }
  await checkOwners(final, s);
  if (!await checkSafeRights(final, s, plan)) return waiting(log);
  await checkModule(final, s, plan);
  const cause = await safeCheckCause({ code: final.code, call: (to, data) => final.view(to, data) }, { module: plan.at.module, safe: plan.at.safe, token: s.network.token,
    delay: s.delay, sender: s.payer, casinoDay: s.limits.casinoDay, test: s.network.test }, true);
  if (cause) throw new Error(`Проверка платёжного сервиса не прошла: ${CHAIN_PAYOUT_SAFE_TEXT[cause]}. Настройки не записаны.`);
  writeSettings(s, plan, o.directory, log);
  return 'done';
}
function waiting(log: (line: string) => void): LaunchStage {
  log('\nМодуль включён, но сеть ещё не сделала это окончательным. В основной сети это обычно до 25 минут, в тестовой бывает 40. Запусти эту же команду позже.');
  return 'final-block';
}

/** The limits in plain words. */
export const limitLines = (l: SafeLimits, n: Coin, names = MODULE_NAMES) => [`  Один вывод: от ${money(l.minimum, n)} до ${money(l.maximum, n)}, не больше ${percent(l.singleBps)} денег ${names.moneyOf}`,
  `  Один игрок за 24 часа: до ${money(l.playerDay, n)}, не больше ${percent(l.playerBps)}, выводов: ${l.withdrawals}`,
  `  Все игроки за 24 часа: до ${money(l.casinoDay, n)}, не больше ${percent(l.casinoBps)}`, `  Всегда остаётся в ${names.moneyIn}: ${money(l.reserve, n)}`];
/** The numbers of the file in plain words, for the owner to read before anything is sent. */
export function describe(s: LaunchSettings, plan: LaunchPlan): string[] {
  const n = s.network, config = gatewayConfig(complete(s.gateway, plan.at, s.delay), s.network);
  const hours = s.delay / 3600;
  return [`Сеть ${n.title}, номер ${n.chainId}, монета ${n.token.symbol} ${label(n.token.contract)}`, '', 'Кто за что отвечает',
    ...s.owners.map((owner, i) => `  Владелец Safe${s.owners.length > 1 ? ' ' + (i + 1) : ''} (телефон): ${label(owner)}`), `  Подписей для Safe: ${s.threshold} из ${s.owners.length}`,
    `  Ключ выводов (${s.payerIs === 'turnkey' ? 'Turnkey' : 'свой сервер подписи'}): ${label(s.payer)}`,
    `  Запасной ключ выводов: ${s.reserve ? label(s.reserve) : 'не указан'}`, `  Оплата сбора: ${label(s.gasPayer)}`,
    `  Разовый ключ развёртывания, прав нигде не получает: ${label(s.deployer)}`, '', 'Лимиты модуля вывода, их держит сама сеть', ...limitLines(s.limits, n),
    `  Новые лимиты и снятие паузы действуют через ${hours} ч после подписи с телефона`,
    `  Если ключ выводов украдут, за 24 часа из этого Safe уйдёт не больше ${money(s.limits.casinoDay, n)}`, ...cashierLines(config, n)];
}
/** The numbers the cashier itself starts with. */
export function cashierLines(config: ChainGatewayConfig, n: Coin) {
  const payout = config.networks[0].payout!;
  return ['', 'Касса, начальные числа',
    `  Один вывод: от ${money(payout.minUnits, n)} до ${money(payout.maxUnits, n)}, игроку за 24 часа до ${money(payout.playerDailyUnits, n)}, выводов: ${config.playerDailyWithdrawals}`,
    `  Все игроки за 24 часа: до ${money(payout.casinoDailyUnits, n)}`];
}

async function describeFees(s: LaunchSettings, plan: LaunchPlan, rpc: ProviderPair, read: PairReader, missing: Step[], enableLeft: boolean,
  log: (line: string) => void) {
  const config = gatewayConfig(complete(s.gateway, plan.at, s.delay), s.network).networks[0];
  log('');
  log(`${s.network.coin} на комиссии`);
  if (enableLeft) {
    const gas = plannedGas(s.network), need = await mostFee(s.network, rpc, [...missing.map(step => [gas[step.name], step.data.length / 2] as const), [gas.enable, execSize(plan.enable)]]);
    const has = await read.eth(s.deployer);
    log(`  Разовый ключ развёртывания: ${formatEth(has)}, на ${missing.length ? 'оставшиеся контракты и включение модуля' : 'включение модуля'} нужно до `
      + `${formatEth(need)}${has < need ? '. НЕ ХВАТАЕТ, пополни его' : ''}`);
  }
  for (const [name, at, low] of [['Ключ выводов', s.payer, config.payout!.lowGasWei], ['Запасной ключ выводов', s.reserve, null],
    ['Оплата сбора', s.gasPayer, config.sweep!.lowGasWei]] as const) {
    if (!at) continue;
    const has = await read.eth(at);
    log(`  ${name}: ${formatEth(has)}${low !== null && has < low ? `, до открытия вывода нужно не меньше ${formatEth(low)}` : low === null && has === 0n ? ', до открытия вывода пополни' : ''}`);
  }
}

async function deploy(s: LaunchSettings, plan: LaunchPlan, rpc: ProviderPair, read: PairReader, step: Step, signer: GasSigner, log: (line: string) => void) {
  // The same call, only simulated: it must answer exactly the planned address, or nothing is signed.
  const answer = await read.both(p => read.call(p, step.to, step.data, s.deployer), 'пробное развёртывание, ' + step.title);
  if (answer !== (step.name === 'safe' ? '0x' + word(step.address) : step.address)) {
    // Somebody else may send the same bytes first: the contract is then there, the same one, and nothing is left to do.
    if (await stepState(read, s, plan, step) === 'ready') return;
    throw new Error(`Пробное развёртывание, ${step.title}: сеть отвечает не адресом ${label(step.address)}. Ничего не отправлено.`);
  }
  let sent = '';
  try {
    const receipt = await sendWithin(s.network.send, rpc, signer, { to: step.to, data: step.data }, step.title, {
      async beforeSign(gas, size) {
        const need = gas + await dataFee(s.network, rpc, size, 'Ничего не подписано. '), has = await read.eth(signer.address);
        if (has < need) throw new Error(`На разовом ключе ${label(signer.address)} ${formatEth(has)} ${s.network.coin}, для «${step.title}» нужно до ${formatEth(need)} ${s.network.coin}. Пополни его и запусти снова. Ничего не подписано.`);
      },
      beforeSend(hash) { sent = hash; log(`${step.title}: отправляю ${hash}`); },
    });
    log(`${step.title}: в блоке ${receipt.block}, адрес ${label(step.address)}`);
  } catch (error) {
    if (!sent || !(error instanceof RpcError)) throw error;
    if (error.reverted) {
      // The same bytes of somebody else came first: the contract is there, the same one. Anything else is no reason to pay again.
      if (await settled(() => stepState(read, s, plan, step), value => value === 'ready') === 'ready') return log(`${step.title}: уже развёрнут другой такой же транзакцией, адрес ${label(step.address)}`);
      throw new Error(`${step.title}: сеть отклонила транзакцию ${sent}, контракт не появился. Не запускай отправку снова, пока причина не найдена.`);
    }
    throw new Error(`${step.title}: провайдер не подтвердил транзакцию ${sent}. Второй раз тот же контракт развернуть нельзя, поэтому просто запусти эту же команду через минуту.`);
  }
  const state = await settled(() => stepState(read, s, plan, step), value => value === 'ready');
  if (state === 'missing') throw new Error(`Провайдеры ещё не показывают ${step.title}, хотя транзакция уже в блоке. ${AGAIN}`);
  if (state === 'other') throw new Error(`По адресу ${label(step.address)} после развёртывания не ${step.title} из этого файла. Дальше ничего не отправлено.`);
}

/**
 * The Safe transaction that enables the module: signed by the phone on the site of Safe and sent by this script with the one-time key.
 * False: not sent now (no signature yet, or the run only looks); what to do next is said.
 */
async function enableStep(s: LaunchSettings, plan: LaunchPlan, rpc: ProviderPair, read: PairReader, o: LaunchOptions, log: (line: string) => void) {
  const { safe, module } = plan.at, command = `--send ${plan.code} --key <файл разового ключа>`;
  const call: SafeCall = { safe, to: safe, data: plan.enable, title: 'Включение модуля', purpose: 'включения модуля', file: 'enable-module',
    name: 'Royal: включить модуль вывода', description: 'enableModule(' + label(module) + ')' };
  const at = await safeCallHash(s.network, read, call), signatures = ownerSignatures(await (o.service ?? safeService(s.network))(at.hash), s.owners, s.threshold, at.hash);
  log('');
  if (!signatures) {
    log('Контракты развёрнуты. Осталось включить модуль: телефон только подписывает, отправит этот скрипт.');
    phoneSteps(s.network, call, at, { check: `действие enableModule, модуль ${label(module)}`, send: 'Запусти эту же команду с ' + command }, o.directory, log);
    log('До этого деньги на Safe не отправляй: подпись доказывает, что телефон им управляет.');
    return false;
  }
  log(`Подпись телефона для включения модуля ${label(module)} найдена и проверена: хеш транзакции Safe ${at.hash}.`);
  if (!o.send) {
    log(`Ничего не отправлено. Запусти эту же команду с ${command}: скрипт отправит включение сам.`);
    return false;
  }
  const signer = o.send.signer();
  if (signer.address !== s.deployer) throw new UsageError(`Файл ключа не от адреса deployer ${label(s.deployer)}. Ничего не отправлено.`);
  await sendSafeCall({ network: s.network, rpc, read, signer, call, nonce: at.nonce, signatures, log,
    done: async () => boolAnswer(await read.view(safe, SAFE_SELECTORS.isModuleEnabled + word(module))) === true });
  return true;
}

/** The condition of the Turnkey policy (docs/crypto-gateway.md, «Политика Turnkey в режиме Safe») for this module and payout key: addresses
 * in lower case, as in the policy that passed on Base Sepolia (docs/crypto-gateway-base-sepolia.md), for Turnkey compares them as text. */
export function turnkeyPolicy(chainId: number, module: string, payer: string) {
  const to = (a: string) => `eth.tx.to == '${a}' && eth.tx.value == 0`;
  return `eth.tx.chain_id == ${chainId} && ((${to(module)} && eth.tx.data[0..10] == '${MODULE_SELECTORS.pay}') || (${to(module)} && eth.tx.data == '${MODULE_SELECTORS.pause}')`
    + ` || (${to(payer)} && eth.tx.data == '0x'))`;
}

/** Whether the settings of the payment service lie in `file` already; other ones there are never written over. */
export function alreadyThere(file: string, settings: Row) {
  if (!existsSync(file)) return false;
  let same = false;
  try { same = JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) === JSON.stringify(settings); } catch { /* not ours: kept */ }
  if (!same) throw new Error(`Файл ${file} уже есть, и в нём другие настройки. Скрипт его не трогает: убери его сам и запусти снова.`);
  return true;
}
function writeSettings(s: LaunchSettings, plan: LaunchPlan, directory: string, log: (line: string) => void) {
  const file = join(directory, s.network.prefix + '-networks.json'), settings = complete(s.gateway, plan.at, s.delay);
  gatewayConfig(settings, s.network);
  if (!alreadyThere(file, settings)) writePrivateJson(file, settings);
  log('');
  log('Всё сходится у обоих провайдеров в окончательном блоке.');
  log(`Настройки платёжного сервиса: ${file}`);
  if (s.payerIs === 'turnkey') log(`Условие политики Turnkey для ключа выводов:\n${turnkeyPolicy(s.network.chainId, plan.at.module, s.payer)}`);
  log('Вывод остаётся закрытым, пока на сервере не поставлен CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED=true.');
}

/** The addresses of the two providers of the network: the variables of the payment service, or the public ones. */
export function providerUrls(network: Pick<LaunchNetwork, 'id' | 'providers'>, env: NodeJS.ProcessEnv = process.env): [string, string] {
  const key = 'CHAIN_GATEWAY_RPC_' + network.id.toUpperCase().replace(/-/g, '_');
  const urls = [env[key + '_PRIMARY']?.trim() || network.providers[0], env[key + '_SECONDARY']?.trim() || network.providers[1]].map(url => {
    let parsed: URL | undefined;
    try { parsed = new URL(url); } catch { /* refused below */ }
    if (parsed?.protocol !== 'https:') throw new UsageError(`Адреса провайдеров ${key}_PRIMARY и ${key}_SECONDARY должны начинаться с https.`);
    return parsed;
  });
  if (urls[0].host === urls[1].host) throw new UsageError('Провайдеры должны быть двумя разными сервисами: один проверяет другого.');
  return [urls[0].href, urls[1].href];
}
export function launchProviders(network: LaunchNetwork, env?: NodeJS.ProcessEnv): ProviderPair {
  const [primary, secondary] = providerUrls(network, env);
  return { primary: new Rpc(primary, 'primary'), secondary: new Rpc(secondary, 'secondary') };
}

export function launchArguments(argv: string[], script = 'mainnet-launch.ts') {
  // On TRON the phone opens a page of the command itself, so no key stands in for it there.
  const stands = script === 'mainnet-launch.ts', usage = `Запуск: ${script} <файл настроек> [--rehearsal${stands ? ' [--owner-key <файл тестового ключа владельца>]' : ''}] [--send <код> --key <файл ключа>]`;
  const known = ['--rehearsal', '--send', '--key', ...(stands ? ['--owner-key'] : [])], [path] = argv, code = option(argv, '--send'), key = option(argv, '--key'), ownerKey = option(argv, '--owner-key');
  const flags = argv.filter(a => a.startsWith('--')), values = [path, ...([['--send', code], ['--key', key], ['--owner-key', ownerKey]] as const).filter(([flag]) => argv.includes(flag)).map(([, value]) => value)];
  if (!path || path.startsWith('--') || flags.some(f => !known.includes(f)) || new Set(flags).size !== flags.length || values.some(v => !v || v.startsWith('--'))
    || argv.length !== flags.length + values.length || argv.includes('--send') !== argv.includes('--key') || (ownerKey && !argv.includes('--rehearsal'))) throw new UsageError(usage);
  return { path: resolve(path), rehearsal: argv.includes('--rehearsal'), send: code && key ? { code, key: resolve(key) } : undefined, ...(ownerKey ? { ownerKey: resolve(ownerKey) } : {}) };
}

/** The text of the settings file, which lies outside every checkout. */
export function settingsText(path: string) {
  if (insideCheckout(path)) throw new UsageError('Держи файл настроек в отдельной папке вне репозитория: рядом с ним скрипт запишет свои файлы.');
  try { return readFileSync(path, 'utf8'); } catch { throw new UsageError(`Файл настроек ${path} не читается.`); }
}

// The command runs last, once every constant of the module is defined.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { path, rehearsal, send, ownerKey } = launchArguments(process.argv.slice(2)), settings = launchSettings(settingsText(path), rehearsal);
    await launch(settings, { rpc: launchProviders(settings.network), directory: dirname(path), service: standIn(settings, ownerKey), ...(send ? { send: { code: send.code, signer: () => keySigner(send.key) } } : {}) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Запуск не удался.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
