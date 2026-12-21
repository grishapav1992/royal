import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumAddress, forwarderImplementation, normalizeAddress } from '../../server/chain-gateway/address';
import { paymentGatewayConfig, ZERO_ADDRESS, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { boolAnswer, MODULE_SELECTORS, moduleMatches, readSafeLimits, safeCheckCause, SAFE_SELECTORS, type SafeLimits } from '../../server/chain-gateway/safe';
import { signatureMatches, type GasSigner } from '../../server/chain-gateway/signer';
import { factoryBuild, forwarderMatches, sweeperAnswer, SWEEPER_SELECTOR, word } from '../../server/chain-gateway/transaction';
import { insideCheckout } from '../../server/payout-signer/key-file';
import { CHAIN_PAYOUT_SAFE_TEXT } from '../../src/shared/chainGatewayAdmin';
import { isReleaseSafe, l1DataFee, pairReader, settled, type PairReader } from './pair-reader';
import { safeExecWith, selector } from './safe-abi';
import {
  create2Address, createProxyCall, GUARD_SLOTS, keccakText, safeProxyAddress, safeRelease, safeSetupCall, safeTransactionHash, SAFE_VERSION, SAFE_VIEWS, SINGLETON_FACTORY,
  SINGLETON_FACTORY_CODE, storageCall, transactionHashCall,
} from './safe-contracts';
import {
  CHAINS, currentPrice, formatCoins, formatEth, keySigner, option, Rpc, RpcError, sendWithin, TEST_SEND, typedAddress, UsageError, writePrivateJson,
  type ProviderPair, type SendLimits,
} from './testnet';

// The contracts of the payment gateway on Base itself (chain id 8453). Run by the owner on their own computer, never by the server:
//   node --import tsx scripts/crypto-gateway/mainnet-launch.ts <settings.json>                            looks and sends nothing
//   node --import tsx scripts/crypto-gateway/mainnet-launch.ts <settings.json> --send <code> --key <file>  deploys what is missing
//   ... --rehearsal   the same file on the Base Sepolia test network, with test USDC and without MistTrack
// The settings file (docs/crypto-gateway-launch.example.json) holds the owner's numbers; this script has none of its own. It deploys three
// contracts: the Safe 1.5.0 owned by the owner's phone, the payout module v2 with the limits of the file, and the deposit factory that
// sends every deposit to that Safe. All three go through a CREATE2 factory, so each address follows from the file alone: a run cut off at any
// point is repeated without a second deployment, and other numbers give another module, never a changed one. `--send` needs the code the
// look printed for exactly this file. The one-time key pays the gas and gets no right anywhere. The module is enabled by a Safe transaction
// the phone only signs on the site of Safe, which keeps the signature in the services of Safe; this script finds it there, checks it and
// sends it with the one-time key. A phone wallet that sent it itself might connect a smart account (EIP-7702) to the owner, as MetaMask did
// in the rehearsal of 21.12.2026. The signature also proves that the phone holds the key of the Safe before any money arrives.
// When the final block of both providers shows everything, the settings of the payment service are written, for a payout switch still closed
// (CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED). Providers: CHAIN_GATEWAY_RPC_BASE_PRIMARY and _SECONDARY, or the two public ones.
// Prints addresses, amounts and transaction hashes only, never a key or a provider address.

const GWEI = 10n ** 9n;
const label = (address: string) => checksumAddress(address);
const money = (units: bigint) => {
  const [whole, fraction] = formatCoins(units, 6).split(',');
  return whole.replace(/\B(?=(\d{3})+$)/g, ' ') + (fraction ? ',' + fraction : '') + ' USDC';
};
const percent = (bps: number) => formatCoins(BigInt(bps), 2) + '%';
const AGAIN = 'Повтори запуск позже: он продолжит с того же места.';

/** safeService: the name of the network in the address of the Safe Transaction Service (EIP-3770 short name). */
interface LaunchNetwork { id: string; title: string; chainId: number; prefix: string; safeService: string; providers: readonly [string, string]; send: SendLimits }
const BASE: LaunchNetwork = {
  id: 'base', title: 'Base', chainId: 8453, prefix: 'base', safeService: 'base', providers: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'],
  // The highest price in the 42 days to 18.12.2026 was 0.30 gwei (docs/crypto-gateway-mainnet-limits.md); the module needs about 2.5 million gas.
  send: { chainId: 8453, maxFeePerGas: GWEI, maxTxGasCost: 4_000_000n * GWEI },
};
const REHEARSAL: LaunchNetwork = { id: 'base-sepolia', title: 'Base Sepolia (репетиция, тестовые деньги)', chainId: 84532, prefix: 'rehearsal', safeService: 'basesep',
  providers: [CHAINS['base-sepolia'].primary, CHAINS['base-sepolia'].secondary], send: TEST_SEND };
export const LAUNCH_NETWORKS = { base: BASE, rehearsal: REHEARSAL };
/** The test USDC of Base Sepolia the rehearsal uses (docs/crypto-gateway-base-sepolia.md). */
export const REHEARSAL_USDC = '0xafce4940d18017ad222a699ce38b363d865bf90b';
/**
 * Accounts of the test networks (docs/crypto-gateway-base-sepolia.md): the operator, the casino wallet, the gas payer, the test Safe owner, the
 * Turnkey test key and the reserve test key. Their keys lie in files of the test tools or were shown while testing: never on Base.
 */
export const TEST_ACCOUNTS: readonly string[] = ['0xcbb340317715e9e8579b27b353129af9c1b8910d', '0x2caedb7265a60ab81633381680b015f71854505b',
  '0x57d12415e39fc16dd5256780317c4054dbd317ca', '0x07d330bffdd7b26cbf15975387d600526d058e46', '0x5418f05cbd096870270d9bb4781fecd9fafccd3a',
  '0xbffc1fe048382483317ac6ba8ace8d1bf1dc7431'];
/**
 * Gas each deployment reserves at most, for the cost the look prints; the transaction itself is estimated when it is sent. On Base the
 * estimates of 21.12.2026 with the fifth the sender adds are 321, 2 458 and 1 250 thousand: the rest covers a dearer price as well.
 */
export const PLANNED_GAS = { safe: 450_000n, module: 3_300_000n, factory: 1_800_000n } as const;
/** The same for the Safe transaction that enables the module, sent by this script with the signature of the phone. */
export const ENABLE_GAS = 150_000n;
/** Fixes the Safe's address together with its owners and the Safe build. */
const SAFE_SALT_NONCE = BigInt('0x' + Buffer.from('royal-base-safe/1').toString('hex'));
const ZERO_SALT = word(0n);
const MODULES_START = '0x' + word(1n);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The settings file

type Row = Record<string, unknown>;
export interface LaunchSettings {
  network: LaunchNetwork; deployer: string; owners: string[]; threshold: number; limits: SafeLimits; delay: number;
  /** The settings of the payment service without the addresses this script deploys; `complete` puts them in. */
  gateway: Row; gasPayer: string; payer: string; payerIs: 'turnkey' | 'server'; reserve: string | null;
}

const row = (value: unknown, path: string, keys: readonly string[]): Row => {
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
/** A decimal text ("2000", "12.5") as whole units of `decimals` digits. */
function amount(value: unknown, path: string, decimals: number) {
  if (typeof value !== 'string' || !new RegExp(`^(0|[1-9][0-9]{0,8})([.][0-9]{1,${decimals}})?$`).test(value)) {
    throw new UsageError(`Файл настроек, ${path}: нужно число в кавычках, например "2000". Сейчас: ${JSON.stringify(value)}.`);
  }
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0'));
}
function whole(value: unknown, path: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(`Файл настроек, ${path}: нужно целое число от ${min} до ${max}. Сейчас: ${JSON.stringify(value)}.`);
  }
  return value;
}
function address(value: unknown, path: string, strict = false) {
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

/** Reads and checks the settings file: everything that can be wrong without looking at the chain is refused here. */
export function launchSettings(text: string, rehearsal = false): LaunchSettings {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new UsageError('Файл настроек не читается как JSON: проверь запятые и кавычки.'); }
  const empty = placeholders(raw, '');
  if (empty.length) throw new UsageError('Файл настроек: ещё не заполнено ' + empty.join(', ') + '.');
  const file = row(raw, 'целиком', ['deployer', 'safe', 'module', 'gateway']), network = rehearsal ? REHEARSAL : BASE;
  const safe = row(file.safe, 'safe', ['owners', 'threshold']), m = row(file.module, 'module', MODULE_KEYS);
  const deployer = address(file.deployer, 'deployer');
  if (!Array.isArray(safe.owners) || !safe.owners.length || safe.owners.length > 10) throw new UsageError('Файл настроек, safe.owners: нужен список от 1 до 10 адресов.');
  const owners = safe.owners.map((owner, i) => address(owner, `safe.owners[${i}]`, true));
  const threshold = whole(safe.threshold, 'safe.threshold', 1, owners.length);

  const usdc = (key: string) => amount(m[key], 'module.' + key, 6), share = (key: string) => Number(amount(m[key], 'module.' + key, 2));
  const limits: SafeLimits = { minimum: usdc('minimum'), maximum: usdc('maximum'), playerDay: usdc('playerDay'), casinoDay: usdc('casinoDay'),
    reserve: usdc('reserve'), withdrawals: whole(m.withdrawals, 'module.withdrawals', 1, 100), singleBps: share('singlePercent'),
    playerBps: share('playerPercent'), casinoBps: share('casinoPercent') };
  const delay = whole(m.delayHours, 'module.delayHours', 1, 720) * 3600;
  // The same rules as the module's own checkLimits, which would only revert.
  const rule = (fits: boolean, text: string) => { if (!fits) throw new UsageError('Файл настроек, module: ' + text + '.'); };
  rule(limits.minimum > 0n && limits.minimum <= limits.maximum, 'minimum должен быть больше нуля и не больше maximum');
  rule(limits.maximum <= limits.playerDay, 'maximum не может быть больше playerDay');
  rule(limits.playerDay <= limits.casinoDay, 'playerDay не может быть больше casinoDay');
  rule(limits.reserve > 0n, 'reserve должен быть больше нуля');
  rule(limits.singleBps > 0 && limits.singleBps <= limits.playerBps, 'singlePercent должен быть больше нуля и не больше playerPercent');
  rule(limits.playerBps <= limits.casinoBps && limits.casinoBps <= 10_000, 'playerPercent не может быть больше casinoPercent, а тот больше 100');

  const gateway = gatewayDraft(file.gateway, network);
  // The addresses this script deploys are not known yet; any three stand in while the payment service's own reader checks the rest.
  const config = gatewayConfig(complete(gateway, { safe: '0x' + 'a1'.repeat(20), module: '0x' + 'a2'.repeat(20), factory: '0x' + 'a3'.repeat(20) }, delay), network);
  const [chain] = config.networks, payout = chain.payout!;
  const gasPayer = config.gasPayer!; // the reader above refuses sweep settings without it, and gatewayDraft a file without sweep
  if (!config.payoutSigner) throw new UsageError('Файл настроек, gateway: нужен turnkey или signingServer с payoutSigner, ключ из файла в основной сети не подписывает.');
  const payer = config.payoutSigner === 'server' ? config.signingServer!.address : config.turnkey!.signWith;
  const other = config.payoutSigner === 'server' ? config.turnkey?.signWith : config.signingServer?.address;

  // The cashier must not promise what the module refuses, and the module must not let out more than the cashier's own daily limit.
  const agree = (fits: boolean, text: string) => { if (!fits) throw new UsageError('Файл настроек, касса и модуль расходятся: ' + text + '.'); };
  agree(payout.minUnits >= limits.minimum, `касса выводит от ${money(payout.minUnits)}, модуль от ${money(limits.minimum)}`);
  agree(payout.maxUnits <= limits.maximum, `касса выводит до ${money(payout.maxUnits)}, модуль до ${money(limits.maximum)}`);
  agree(payout.playerDailyUnits <= limits.playerDay, `игроку за сутки в кассе ${money(payout.playerDailyUnits)}, в модуле ${money(limits.playerDay)}`);
  agree(payout.casinoDailyUnits === limits.casinoDay, `всем игрокам за сутки в кассе ${money(payout.casinoDailyUnits)}, в модуле ${money(limits.casinoDay)}`);
  agree(config.playerDailyWithdrawals! <= limits.withdrawals, `выводов игрока за сутки в кассе ${config.playerDailyWithdrawals}, в модуле ${limits.withdrawals}`);

  const roles: [string, string][] = [...owners.map((o, i): [string, string] => [o, `владелец Safe ${i + 1}`]), [deployer, 'deployer'], [gasPayer, 'gasPayer'],
    [payer, 'ключ выводов'], ...(other ? [[other, 'запасной ключ выводов'] as [string, string]] : [])];
  roles.forEach(([a, name], i) => {
    const twin = roles.slice(0, i).find(([b]) => a === b);
    if (twin) throw new UsageError(`Файл настроек: ${twin[1]} и ${name} это один адрес ${label(a)}. У каждой роли должен быть свой ключ.`);
    if (!rehearsal && TEST_ACCOUNTS.includes(a)) throw new UsageError(`Файл настроек: ${name} ${label(a)} это ключ из тестовой сети. Для основной сети нужен новый.`);
  });
  return { network, deployer, owners, threshold, limits, delay, gateway, gasPayer, payer, payerIs: config.payoutSigner, reserve: other ?? null };
}

/** The payment service's settings of the file; the four places this script fills must be absent. In a rehearsal the network becomes the test one. */
function gatewayDraft(raw: unknown, network: LaunchNetwork): Row {
  const gateway = structuredClone(raw) as Row, networks = gateway?.networks;
  if (!gateway || typeof gateway !== 'object' || !Array.isArray(networks) || networks.length !== 1) throw new UsageError('Файл настроек, gateway.networks: нужна ровно одна сеть.');
  const chain = networks[0] as Row, sweep = chain?.sweep as Row | undefined, payout = chain?.payout as Row | undefined;
  if (!sweep || !payout || typeof sweep !== 'object' || typeof payout !== 'object') throw new UsageError('Файл настроек, gateway.networks[0]: нужны разделы sweep и payout.');
  if (chain.id !== BASE.id || chain.chainId !== BASE.chainId) throw new UsageError('Файл настроек, gateway.networks[0]: сеть должна быть base с номером 8453.');
  const filled = [['factory', chain.factory], ['sweep.treasury', sweep.treasury], ['payout.treasury', payout.treasury], ['payout.safe', payout.safe]]
    .filter(([, value]) => value !== undefined).map(([key]) => key);
  if (filled.length) throw new UsageError(`Файл настроек, gateway.networks[0]: убери ${filled.join(', ')}. Эти адреса впишет скрипт.`);
  if (network === REHEARSAL) {
    Object.assign(chain, { id: REHEARSAL.id, name: 'Base Sepolia (репетиция)', chainId: REHEARSAL.chainId, maxBlockRange: CHAINS['base-sepolia'].maxBlockRange,
      tokens: [{ symbol: 'USDC', contract: REHEARSAL_USDC, decimals: 6, blacklist: 'circle' }], depositRisk: { ...chain.depositRisk as Row, mode: 'testnet-skip' } });
    payout.risk = 'testnet-skip';
  }
  return gateway;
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
function gatewayConfig(file: Row, network: LaunchNetwork): ChainGatewayConfig & { networks: ChainNetwork[] } {
  const key = 'CHAIN_GATEWAY_RPC_' + network.id.toUpperCase().replace(/-/g, '_');
  let config: ChainGatewayConfig;
  try {
    config = paymentGatewayConfig({ NODE_ENV: network === BASE ? 'production' : 'test', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'gateway',
      [key + '_PRIMARY']: 'https://primary.invalid', [key + '_SECONDARY']: 'https://secondary.invalid' }, () => JSON.stringify(file));
    const error = config.networks[0].payoutError;
    if (error) throw new Error(error);
  } catch (error) { throw new UsageError('Файл настроек, раздел gateway не принял платёжный сервис: ' + (error as Error).message + '.'); }
  return config;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The plan: every address and every call follow from the settings and the pinned builds

const release = safeRelease();
const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as {
  contracts: Record<'RoyalSafePayoutModule' | 'RoyalDepositFactory', { bytecode: string }> };

export type StepName = keyof typeof PLANNED_GAS;
interface Step { name: StepName; title: string; address: string; to: string; data: string }
export function launchPlan(s: LaunchSettings) {
  const usdc = normalizeAddress(String(((s.gateway.networks as Row[])[0].tokens as Row[])[0].contract)), l = s.limits;
  const setup = safeSetupCall(s.owners, s.threshold, release.fallbackHandler.address), safe = safeProxyAddress(release, setup, SAFE_SALT_NONCE);
  const moduleCode = artifacts.contracts.RoyalSafePayoutModule.bytecode + [word(safe), word(usdc), word(s.payer), word(BigInt(s.delay)), ...[l.minimum, l.maximum,
    l.playerDay, l.casinoDay, l.reserve, BigInt(l.withdrawals), BigInt(l.singleBps), BigInt(l.playerBps), BigInt(l.casinoBps)].map(v => word(v))].join('');
  const factoryCode = artifacts.contracts.RoyalDepositFactory.bytecode + word(safe) + word(s.gasPayer);
  const create2 = (code: string) => ({ address: create2Address(SINGLETON_FACTORY, ZERO_SALT, code), to: SINGLETON_FACTORY, data: '0x' + ZERO_SALT + code.slice(2) });
  const steps: Step[] = [
    { name: 'safe', title: 'Safe', address: safe, to: release.proxyFactory.address, data: createProxyCall(release.singleton.address, setup, SAFE_SALT_NONCE) },
    { name: 'module', title: 'Модуль вывода', ...create2(moduleCode) }, { name: 'factory', title: 'Фабрика адресов', ...create2(factoryCode) }];
  const at: LaunchAddresses = { safe, module: steps[1].address, factory: steps[2].address };
  // What the owner saw in the look: the network, the three addresses (which carry every number of the contracts) and the cashier's settings.
  const code = Buffer.from(keccak256(new TextEncoder().encode(JSON.stringify([s.network.chainId, s.deployer, at, s.gateway])))).toString('hex').slice(0, 8);
  return { usdc, steps, at, code, enable: selector('enableModule(address)') + word(at.module) };
}
export type LaunchPlan = ReturnType<typeof launchPlan>;

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The chain

const addressList = (answer: string, head: number) => {
  // ABI: `head` words, then the list at the offset of the first word.
  const words = answer.slice(2).match(/.{64}/g) ?? [], count = Number(BigInt('0x' + (words[head] ?? '0')));
  const list = words.slice(head + 1, head + 1 + count);
  return BigInt('0x' + (words[0] ?? '0')) === BigInt(head) * 32n && list.length === count && list.every(w => /^0{24}/.test(w)) ? list.map(w => '0x' + w.slice(24)) : null;
};
/** What stands at the address of a step: nothing yet, exactly what the plan deploys, or something else. */
async function stepState(read: PairReader, s: LaunchSettings, plan: LaunchPlan, step: Step): Promise<'missing' | 'ready' | 'other'> {
  const code = await read.code(step.address);
  if (code === '0x') return 'missing';
  if (step.name === 'safe') return code === release.proxy.code && await isReleaseSafe(read, release, step.address) ? 'ready' : 'other';
  if (step.name === 'module') return moduleMatches(code, plan.at.safe, plan.usdc, BigInt(s.delay), false) ? 'ready' : 'other';
  return factoryBuild(code, step.address, plan.at.safe) === 'current'
    && forwarderMatches(await read.code(forwarderImplementation(step.address)), step.address, plan.at.safe)
    && sweeperAnswer(await read.view(step.address, SWEEPER_SELECTOR)) === s.gasPayer ? 'ready' : 'other';
}

/** The chain itself, before anything else is asked of it: its number, the Safe contracts, USDC, and accounts that are plain keys. */
async function checkChain(rpc: ProviderPair, read: PairReader, s: LaunchSettings, plan: LaunchPlan) {
  const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => { throw new Error('Провайдеры сети не отвечают. ' + AGAIN); });
  if (ids.some(id => id !== s.network.chainId)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${s.network.chainId}. Ничего не сделано.`);
  for (const [name, at, code] of [...[release.singleton, release.proxyFactory, release.fallbackHandler].map(c => [c.name, c.address, c.code] as const),
    ['Safe singleton factory', SINGLETON_FACTORY, SINGLETON_FACTORY_CODE] as const]) {
    if (await read.code(at) !== code) throw new Error(`По адресу ${label(at)} в сети ${s.network.title} нет ${name} выпуска Safe ${SAFE_VERSION}. Ничего не сделано.`);
  }
  // The test coin of the rehearsal has no decimals(); on Base the address itself is fixed by the payment service (BASE_USDC).
  if (await read.code(plan.usdc) === '0x' || (s.network === BASE && await read.view(plan.usdc, selector('decimals()')) !== '0x' + word(6n))) throw new Error(`По адресу ${label(plan.usdc)} нет USDC. Ничего не сделано.`);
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

/** The Safe belongs to exactly the owners of the file, no guard may refuse and no other module may move its money. Returns whether ours is enabled. */
async function checkSafeRights(read: PairReader, s: LaunchSettings, plan: LaunchPlan) {
  const owners = addressList(await read.view(plan.at.safe, SAFE_VIEWS.owners), 1), threshold = await read.view(plan.at.safe, SAFE_VIEWS.threshold);
  if (!owners || [...owners].sort().join() !== [...s.owners].sort().join() || threshold !== '0x' + word(BigInt(s.threshold))) {
    throw new Error(`У Safe ${label(plan.at.safe)} другие владельцы или другое число подписей, чем в файле настроек: ${owners?.map(label).join(', ') || 'не читаются'}. Настройки не записаны.`);
  }
  for (const slot of GUARD_SLOTS) {
    if (await read.view(plan.at.safe, storageCall(slot)) !== '0x' + word(32n) + word(32n) + word(0n)) {
      throw new Error(`В Safe ${label(plan.at.safe)} включён сторож (guard): чужой контракт, который может запретить выводы или подписи телефона. Отключи его на сайте Safe. Настройки не записаны.`);
    }
  }
  const modules = addressList(await read.view(plan.at.safe, selector('getModulesPaginated(address,uint256)') + MODULES_START.slice(2) + word(20n)), 2);
  if (!modules) throw new Error(`Список модулей Safe ${label(plan.at.safe)} не читается. Настройки не записаны.`);
  const strangers = modules.filter(m => m !== plan.at.module);
  if (strangers.length) {
    throw new Error(`В Safe ${label(plan.at.safe)} включён другой модуль: ${strangers.map(label).join(', ')}. Он может выводить деньги мимо этих лимитов. `
      + 'Отключи его на сайте Safe (настройки, модули) и запусти снова. Настройки не записаны.');
  }
  return modules.includes(plan.at.module);
}
const sameLimits = (a: SafeLimits, b: SafeLimits) => Object.entries(a).every(([key, value]) => BigInt(value) === BigInt(b[key as keyof SafeLimits]));
/** The limits the module enforces now: the phone may have changed them since it was deployed. */
async function checkModule(read: PairReader, s: LaunchSettings, plan: LaunchPlan) {
  let now: SafeLimits | null = null;
  try { now = readSafeLimits(await read.view(plan.at.module, MODULE_SELECTORS.limits)); } catch (error) { if (!(error instanceof Error && error.message === 'Invalid Safe limits')) throw error; }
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
  const log = o.log ?? console.log, plan = launchPlan(s), { rpc } = o, read = pairReader(rpc, AGAIN);
  if (o.send && o.send.code !== plan.code) {
    throw new UsageError(`Код ${o.send.code} не от этого файла настроек. Запусти без --send, прочитай числа и возьми код оттуда. Ничего не отправлено.`);
  }
  await checkChain(rpc, read, s, plan);
  const states = new Map<StepName, 'missing' | 'ready'>();
  for (const step of plan.steps) {
    const state = await stepState(read, s, plan, step);
    if (state === 'other') throw new Error(`По адресу ${label(step.address)} стоит не ${step.title} из этого файла. Ничего не отправлено.`);
    states.set(step.name, state);
  }
  const missing = plan.steps.filter(step => states.get(step.name) === 'missing');
  const words = describe(s, plan);
  words.forEach(line => log(line));
  log('');
  log('Контракты');
  for (const step of plan.steps) log(`  ${step.title}: ${label(step.address)}, ${states.get(step.name) === 'ready' ? 'развёрнут' : 'ещё нет'}`);
  const enableLeft = missing.length > 0 || boolAnswer(await read.view(plan.at.safe, SAFE_SELECTORS.isModuleEnabled + word(plan.at.module))) !== true;
  await describeEth(s, plan, rpc, read, missing, enableLeft, log);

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
  const cause = await safeCheckCause({ code: final.code, call: (to, data) => final.view(to, data) }, { module: plan.at.module, safe: plan.at.safe, token: plan.usdc,
    delay: s.delay, sender: s.payer, casinoDay: s.limits.casinoDay, test: false }, true);
  if (cause) throw new Error(`Проверка платёжного сервиса не прошла: ${CHAIN_PAYOUT_SAFE_TEXT[cause]}. Настройки не записаны.`);
  writeSettings(s, plan, o.directory, log);
  return 'done';
}
function waiting(log: (line: string) => void): LaunchStage {
  log('\nМодуль включён, но сеть ещё не сделала это окончательным. В основной сети это обычно до 25 минут, в тестовой бывает 40. Запусти эту же команду позже.');
  return 'final-block';
}

/** The numbers of the file in plain words, for the owner to read before anything is sent. */
export function describe(s: LaunchSettings, plan: LaunchPlan): string[] {
  const l = s.limits, config = gatewayConfig(complete(s.gateway, plan.at, s.delay), s.network), payout = config.networks[0].payout!;
  const hours = s.delay / 3600;
  return [`Сеть ${s.network.title}, номер ${s.network.chainId}`, '', 'Кто за что отвечает',
    ...s.owners.map((owner, i) => `  Владелец Safe${s.owners.length > 1 ? ' ' + (i + 1) : ''} (телефон): ${label(owner)}`), `  Подписей для Safe: ${s.threshold} из ${s.owners.length}`,
    `  Ключ выводов (${s.payerIs === 'turnkey' ? 'Turnkey' : 'свой сервер подписи'}): ${label(s.payer)}`,
    `  Запасной ключ выводов: ${s.reserve ? label(s.reserve) : 'не указан'}`, `  Оплата сбора: ${label(s.gasPayer)}`,
    `  Разовый ключ развёртывания, прав нигде не получает: ${label(s.deployer)}`, '', 'Лимиты модуля вывода, их держит сама сеть',
    `  Один вывод: от ${money(l.minimum)} до ${money(l.maximum)}, не больше ${percent(l.singleBps)} денег Safe`,
    `  Один игрок за 24 часа: до ${money(l.playerDay)}, не больше ${percent(l.playerBps)}, выводов: ${l.withdrawals}`,
    `  Все игроки за 24 часа: до ${money(l.casinoDay)}, не больше ${percent(l.casinoBps)}`, `  Всегда остаётся в Safe: ${money(l.reserve)}`,
    `  Новые лимиты и снятие паузы действуют через ${hours} ч после подписи с телефона`,
    `  Если ключ выводов украдут, за 24 часа уйдёт не больше ${money(l.casinoDay)}`, '', 'Касса, начальные числа',
    `  Один вывод: от ${money(payout.minUnits)} до ${money(payout.maxUnits)}, игроку за 24 часа до ${money(payout.playerDailyUnits)}, выводов: ${config.playerDailyWithdrawals}`,
    `  Все игроки за 24 часа: до ${money(payout.casinoDailyUnits)}`];
}

async function describeEth(s: LaunchSettings, plan: LaunchPlan, rpc: ProviderPair, read: PairReader, missing: Step[], enableLeft: boolean,
  log: (line: string) => void) {
  const config = gatewayConfig(complete(s.gateway, plan.at, s.delay), s.network).networks[0];
  log('');
  log('ETH на комиссии');
  if (enableLeft) {
    const { maxFee } = await currentPrice(rpc.primary);
    let need = 0n;
    for (const [gas, size] of [...missing.map(step => [PLANNED_GAS[step.name], step.data.length / 2] as const), [ENABLE_GAS, ENABLE_SIZE] as const]) {
      const data = await l1DataFee(rpc, size + 150);
      if (data === null) throw new Error('Комиссия за данные не читается. ' + AGAIN);
      need += gas * maxFee + data;
    }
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
        const data = await l1DataFee(rpc, size);
        if (data === null) throw new Error('Комиссия за данные не читается. Ничего не подписано. ' + AGAIN);
        const need = gas + data, has = await read.eth(signer.address);
        if (has < need) throw new Error(`На разовом ключе ${label(signer.address)} ${formatEth(has)} ETH, для «${step.title}» нужно до ${formatEth(need)} ETH. Пополни его и запусти снова. Ничего не подписано.`);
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
 * The checksum the Transaction Builder of Safe puts into its files (safe-wallet-monorepo, apps/tx-builder/src/lib/checksum.ts, 21.12.2026):
 * without it the site says that the file was modified, and the owner would learn to ignore that warning.
 */
export function batchChecksum(batch: { meta: Record<string, unknown> } & Record<string, unknown>) {
  const { checksum: _, ...meta } = batch.meta;
  const serialized = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(serialized).join(',')}]`;
    if (typeof value !== 'object' || value === null) return JSON.stringify(value === undefined ? null : value);
    const keys = Object.keys(value).sort();
    return `{${JSON.stringify(keys)}${keys.map(key => serialized((value as Record<string, unknown>)[key]) + ',').join('')}}`;
  };
  return keccakText(serialized({ ...batch, meta: { ...meta, name: null } }));
}
/** The bytes of execTransaction enabling the module with one signature, for the cost the look prints. */
const ENABLE_SIZE = (safeExecWith(ZERO_ADDRESS, selector('enableModule(address)') + word(0n), '0x' + '00'.repeat(65)).length - 2) / 2;

/**
 * Where the site of Safe keeps a Safe transaction that is signed and not sent: the Safe Queue Service, which takes over the signatures from
 * the Safe Transaction Service, and the Transaction Service itself while both run and copy each other (docs.safe.global, Safe Queue Service
 * migration, 22.12.2026). Both are read without a key, which the services allow for a few requests; a run makes two.
 */
export const safeServiceUrls = (network: LaunchNetwork, hash: string) => [`https://api.safe.global/queue/api/v1/multisig-transactions/${hash}`,
  `https://api.safe.global/tx-service/${network.safeService}/api/v1/multisig-transactions/${hash}/`];
/** The signatures the services keep for a Safe transaction hash, unchecked: none when they do not know it. */
export type SafeService = (hash: string) => Promise<string[]>;
/**
 * The services of Safe for this network. None found while a service failed throws: the signature may lie in that one, so the owner is told
 * to run again, not to sign again. What they answer is checked by ownerSignatures, never trusted.
 */
export function safeService(network: LaunchNetwork, get: typeof fetch = fetch): SafeService {
  return async hash => {
    const found: string[] = [];
    let failed = false, busy = false;
    for (const url of safeServiceUrls(network, hash)) {
      let response: Response;
      try { response = await get(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) }); } catch { failed = true; continue; }
      if (response.status === 404) continue;
      if (response.status === 429) busy = true;
      let list: unknown = null;
      try {
        const text = response.ok ? await response.text() : '';
        list = text.length > 1_000_000 ? null : (JSON.parse(text) as { confirmations?: unknown } | null)?.confirmations;
      } catch { /* no list */ }
      if (!Array.isArray(list)) { failed = true; continue; }
      for (const c of list as { signature?: unknown }[]) if (typeof c?.signature === 'string') found.push(c.signature);
    }
    if (failed && !found.length) {
      throw new Error(busy ? 'Служба Safe просит подождать: без ключа доступа она отвечает лишь на несколько запросов. Запусти эту же команду через минуту.'
        : 'Служба Safe не ответила. ' + AGAIN);
    }
    return found;
  };
}

/** The digest an EIP-191 signature (eth_sign) of the Safe transaction hash is made of: v 31 or 32 in the Safe. */
const ethSignDigest = (hash: string) => keccak256(Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n32'), Buffer.from(hash.slice(2), 'hex')]));
/**
 * The signatures the Safe takes for `hash` from the owners of the file, one for each owner, sorted by owner as the Safe wants them, or null
 * when fewer than `threshold` owners signed. Only an ECDSA signature by an owner's own key counts: of the hash (v 27 or 28) or of its eth_sign form (v 31 or 32),
 * low S. Anything else the services hold, a signature of another hash or another key included, is left out.
 */
export function ownerSignatures(signatures: string[], owners: string[], threshold: number, hash: string): string | null {
  const by = new Map<string, string>();
  for (const raw of signatures) {
    const sig = raw.toLowerCase();
    if (!/^0x[0-9a-f]{130}$/.test(sig)) continue;
    const v = parseInt(sig.slice(130), 16), digest = v === 27 || v === 28 ? Buffer.from(hash.slice(2), 'hex') : v === 31 || v === 32 ? ethSignDigest(hash) : null;
    if (!digest) continue;
    const signature = { yParity: (v - 27) % 4 as 0 | 1, r: BigInt('0x' + sig.slice(2, 66)), s: BigInt('0x' + sig.slice(66, 130)) };
    const owner = owners.find(o => signatureMatches(digest, signature, o));
    if (owner) by.set(owner, sig.slice(2));
  }
  if (by.size < threshold) return null;
  return '0x' + [...by].sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1)).map(([, sig]) => sig).join('');
}

/**
 * The Safe transaction that enables the module: signed by the phone on the site of Safe and sent by this script with the one-time key.
 * False: not sent now (no signature yet, or the run only looks); what to do next is said.
 */
async function enableStep(s: LaunchSettings, plan: LaunchPlan, rpc: ProviderPair, read: PairReader, o: LaunchOptions, log: (line: string) => void) {
  const { safe, module } = plan.at, nonce = BigInt(await read.view(safe, SAFE_VIEWS.nonce)), hash = safeTransactionHash(s.network.chainId, safe, safe, plan.enable, nonce);
  if (await read.view(safe, transactionHashCall(safe, plan.enable, nonce)) !== hash) throw new Error('Хеш транзакции Safe не совпал с расчётным. Ничего не подписывай.');
  const signatures = ownerSignatures(await (o.service ?? safeService(s.network))(hash), s.owners, s.threshold, hash);
  if (!signatures) {
    phoneStep(s, plan, hash, o.directory, log);
    return false;
  }
  log('');
  log(`Подпись телефона для включения модуля ${label(module)} найдена и проверена: хеш транзакции Safe ${hash}.`);
  if (!o.send) {
    log(`Ничего не отправлено. Запусти эту же команду с --send ${plan.code} --key <файл разового ключа>: скрипт отправит включение сам.`);
    return false;
  }
  const signer = o.send.signer();
  if (signer.address !== s.deployer) throw new UsageError(`Файл ключа не от адреса deployer ${label(s.deployer)}. Ничего не отправлено.`);
  const data = safeExecWith(safe, plan.enable, signatures), title = 'Включение модуля';
  // The same call, only simulated: the Safe must take the signature, or nothing is signed.
  if (await read.both(p => read.call(p, safe, data, signer.address), 'пробное включение модуля') !== '0x' + word(1n)) {
    throw new Error('Пробное включение модуля: Safe не принимает эту подпись. Ничего не отправлено.');
  }
  const enabled = async () => boolAnswer(await read.view(safe, SAFE_SELECTORS.isModuleEnabled + word(module))) === true;
  let sent = '';
  try {
    const receipt = await sendWithin(s.network.send, rpc, signer, { to: safe, data }, title, {
      async beforeSign(gas, size) {
        const fee = await l1DataFee(rpc, size);
        if (fee === null) throw new Error('Комиссия за данные не читается. Ничего не подписано. ' + AGAIN);
        const need = gas + fee, has = await read.eth(signer.address);
        if (has < need) throw new Error(`На разовом ключе ${label(signer.address)} ${formatEth(has)} ETH, для включения модуля нужно до ${formatEth(need)} ETH. Пополни его и запусти снова. Ничего не подписано.`);
      },
      beforeSend(hash) { sent = hash; log(`${title}: отправляю ${hash}`); },
    });
    log(`${title}: в блоке ${receipt.block}`);
  } catch (error) {
    if (!sent || !(error instanceof RpcError)) throw error;
    if (error.reverted) {
      // The same signature sent by somebody else first: the module is enabled, nothing is left to do.
      if (await settled(enabled, value => value)) {
        log(`${title}: модуль уже включён другой транзакцией с той же подписью.`);
        return true;
      }
      throw new Error(`${title}: сеть отклонила транзакцию ${sent}, модуль не включён. Не запускай отправку снова, пока причина не найдена.`);
    }
    throw new Error(`${title}: провайдер не подтвердил транзакцию ${sent}. Та же подпись не сработает дважды, поэтому просто запусти эту же команду через минуту.`);
  }
  if (!await settled(enabled, value => value)) throw new Error(`Провайдеры ещё не показывают модуль включённым, хотя транзакция уже в блоке. ${AGAIN}`);
  return true;
}

/** What the phone does: a file for the Transaction Builder of the Safe app and the same by hand, signed only. */
function phoneStep(s: LaunchSettings, plan: LaunchPlan, hash: string, directory: string, log: (line: string) => void) {
  const { safe, module } = plan.at, file = join(directory, s.network.prefix + '-enable-module.json');
  const batch = { version: '1.0', chainId: String(s.network.chainId), createdAt: Date.now(),
    meta: { name: 'Royal: включить модуль вывода', description: 'enableModule(' + label(module) + ')', createdFromSafeAddress: label(safe), createdFromOwnerAddress: '' },
    transactions: [{ to: label(safe), value: '0', data: plan.enable, contractMethod: null, contractInputsValues: null }] };
  writePrivateJson(file, { ...batch, meta: { ...batch.meta, checksum: batchChecksum(batch) } });
  log('');
  log('Контракты развёрнуты. Осталось включить модуль: телефон только подписывает, отправит этот скрипт.');
  log(`  1. На компьютере открой app.safe.global, подключи кошелёк телефона и открой Safe ${label(safe)} в сети ${s.network.title}.`);
  log(`  2. Там же в конструкторе транзакций (Transaction Builder) загрузи файл ${file}.`);
  log(`     Или впиши вручную: получатель ${label(safe)}, сумма 0, данные ${plan.enable}`);
  log(`  3. Перед подписью сверь: действие enableModule, модуль ${label(module)}, хеш транзакции Safe ${hash}.`);
  log('  4. Если сайт спросит «Would you like to execute the transaction immediately?», выбери «No, later». Подтверди подпись на телефоне.');
  log('     Кнопку Execute не нажимай: отправка с телефона может подключить к кошельку «умный аккаунт», и тогда Safe слушается не только телефон.');
  log(`  5. Запусти эту же команду с --send ${plan.code} --key <файл разового ключа>: скрипт найдёт подпись в службе Safe, проверит её и отправит сам.`);
  log('До этого деньги на Safe не отправляй: подпись доказывает, что телефон им управляет.');
}

/** The condition of the Turnkey policy (docs/crypto-gateway.md, «Политика Turnkey в режиме Safe») for this module and payout key: addresses
 * in lower case, as in the policy that passed on Base Sepolia (docs/crypto-gateway-base-sepolia.md), for Turnkey compares them as text. */
export function turnkeyPolicy(chainId: number, module: string, payer: string) {
  const to = (a: string) => `eth.tx.to == '${a}' && eth.tx.value == 0`;
  return `eth.tx.chain_id == ${chainId} && ((${to(module)} && eth.tx.data[0..10] == '${MODULE_SELECTORS.pay}') || (${to(module)} && eth.tx.data == '${MODULE_SELECTORS.pause}')`
    + ` || (${to(payer)} && eth.tx.data == '0x'))`;
}

function writeSettings(s: LaunchSettings, plan: LaunchPlan, directory: string, log: (line: string) => void) {
  const file = join(directory, s.network.prefix + '-networks.json'), settings = complete(s.gateway, plan.at, s.delay);
  gatewayConfig(settings, s.network);
  if (existsSync(file)) {
    let same = false;
    try { same = JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) === JSON.stringify(settings); } catch { /* not ours: kept */ }
    if (!same) throw new Error(`Файл ${file} уже есть, и в нём другие настройки. Скрипт его не трогает: убери его сам и запусти снова.`);
  } else writePrivateJson(file, settings);
  log('');
  log('Всё сходится у обоих провайдеров в окончательном блоке.');
  log(`Настройки платёжного сервиса: ${file}`);
  if (s.payerIs === 'turnkey') log(`Условие политики Turnkey для ключа выводов:\n${turnkeyPolicy(s.network.chainId, plan.at.module, s.payer)}`);
  log('Вывод остаётся закрытым, пока на сервере не поставлен CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED=true.');
}

/** The two providers of the network: the variables of the payment service, or the public ones. */
export function launchProviders(network: LaunchNetwork, env: NodeJS.ProcessEnv = process.env): ProviderPair {
  const key = 'CHAIN_GATEWAY_RPC_' + network.id.toUpperCase().replace(/-/g, '_');
  const urls = [env[key + '_PRIMARY']?.trim() || network.providers[0], env[key + '_SECONDARY']?.trim() || network.providers[1]].map(url => {
    let parsed: URL | undefined;
    try { parsed = new URL(url); } catch { /* refused below */ }
    if (parsed?.protocol !== 'https:') throw new UsageError(`Адреса провайдеров ${key}_PRIMARY и ${key}_SECONDARY должны начинаться с https.`);
    return parsed;
  });
  if (urls[0].host === urls[1].host) throw new UsageError('Провайдеры должны быть двумя разными сервисами: один проверяет другого.');
  return { primary: new Rpc(urls[0].href, 'primary'), secondary: new Rpc(urls[1].href, 'secondary') };
}

export function launchArguments(argv: string[]) {
  const usage = 'Запуск: mainnet-launch.ts <файл настроек> [--rehearsal] [--send <код> --key <файл ключа>]';
  const known = ['--rehearsal', '--send', '--key'], [path] = argv, code = option(argv, '--send'), key = option(argv, '--key');
  const flags = argv.filter(a => a.startsWith('--')), values = [path, ...(argv.includes('--send') ? [code] : []), ...(argv.includes('--key') ? [key] : [])];
  if (!path || path.startsWith('--') || flags.some(f => !known.includes(f)) || new Set(flags).size !== flags.length || values.some(v => !v || v.startsWith('--'))
    || argv.length !== flags.length + values.length || argv.includes('--send') !== argv.includes('--key')) throw new UsageError(usage);
  return { path: resolve(path), rehearsal: argv.includes('--rehearsal'), send: code && key ? { code, key: resolve(key) } : undefined };
}

// The command runs last, once every constant of the module is defined.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { path, rehearsal, send } = launchArguments(process.argv.slice(2));
    if (insideCheckout(path)) throw new UsageError('Держи файл настроек в отдельной папке вне репозитория: рядом с ним скрипт запишет свои файлы.');
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { throw new UsageError(`Файл настроек ${path} не читается.`); }
    const settings = launchSettings(text, rehearsal);
    await launch(settings, { rpc: launchProviders(settings.network), directory: dirname(path), ...(send ? { send: { code: send.code, signer: () => keySigner(send.key) } } : {}) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Запуск не удался.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
