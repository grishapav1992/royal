import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumAddress } from '../../server/chain-gateway/address';
import { ZERO_ADDRESS } from '../../server/chain-gateway/config';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { MODULE_SELECTORS, type SafeLimits } from '../../server/chain-gateway/safe';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { payoutGasCap, sweeperAnswer, SWEEPER_SELECTOR, TRON_SKIP_SELECTOR, word } from '../../server/chain-gateway/transaction';
import { readTronAddress, SUN, tronAddress } from '../../server/chain-gateway/tron';
import { tronFactoryMatches, tronForwarderLogic, tronForwarderMatches, tronVaultMatches } from '../../server/chain-gateway/tron-code';
import { VAULT_PAY_SELECTOR, vaultCheckCause } from '../../server/chain-gateway/vault';
import { orderHash, orderHashCall, orderTypedData, type VaultOrder } from '../../server/chain-gateway/vault-owner';
import { CHAIN_PAYOUT_SAFE_TEXT } from '../../src/shared/chainGatewayAdmin';
import {
  address, alreadyThere, cashierAgrees, cashierLines, distinctRoles, filledFile, gatewayConfig, launchArguments, limitLines, limitsOf, money, payoutKeys, rawLimits, row,
  sameLimits, sameOwners, settingsText, whole, type Names, type Row,
} from './mainnet-launch';
import { settled } from './pair-reader';
import { selector } from './safe-abi';
import { SAFE_VIEWS } from './safe-contracts';
import { moduleState, when, type ModuleState } from './safe-operation';
import { addressList, checkChainId } from './safe-transaction';
import { keySigner, UsageError, writePrivateJson } from './testnet';
import {
  AGAIN, broadcast, dryCreate, follow, MAX_ENERGY_SUN, NILE, signContract, sunOf, TRON, tronFee, tronProviders, tronReader, TronRefused, tronTime, trx,
  type TronNetwork, type TronPair, type TronReader, type TronSent,
} from './tron-chain';
import { createdAddress, readCreation } from './tron-create';
import { missing as unsigned, phonePage, signedBy, type Phone, type PhoneRequest, type Signatures } from './tron-phone';

// The contracts of the payment gateway on TRON: the casino wallet (RoyalTronVault, the Safe and its payout module in one) and the factory of the
// deposit addresses. Run by the owner on their own computer, never by the server:
//   node --import tsx scripts/crypto-gateway/tron-launch.ts <settings.json>                            looks and sends nothing
//   node --import tsx scripts/crypto-gateway/tron-launch.ts <settings.json> --send <code> --key <file>  deploys what is missing
//   ... --rehearsal   the same file on Nile, the test network, with test USDT and without MistTrack
// The settings file (docs/crypto-gateway-launch-tron.example.json) holds the owner's numbers; this script has none of its own.
// Two things differ from the other networks (mainnet-launch.ts). First, the owner's phone proves that it can sign before anything is paid for:
// the wallet belongs to that key for good, and a deployment costs about a hundred dollars. Second, the address of a contract follows from its
// transaction, not from the file, so every signed transaction is written into the journal beside the settings file before it is sent. A run cut
// off at any point sends the same bytes again, and a new transaction is signed only when the final block of both nodes is past the end of the
// old one without it. Nothing is ever deployed twice while the journal is there.
// When the final block of both nodes shows everything, the settings of the payment service are written, for a payout switch still closed.
// Nodes: CHAIN_GATEWAY_RPC_TRON_PRIMARY and _SECONDARY, or two public ones. Prints addresses, amounts and transaction ids only.

export const VAULT_NAMES: Names = { it: 'кошелёк казино', of: 'кошелька казино', in: 'в кошельке казино', moneyOf: 'кошелька', moneyIn: 'кошельке' };
/** An address the way the wallets of TRON write it, with the form our settings use. */
export const both = (address: string) => `${tronAddress(address)} (${checksumAddress(address)})`;

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The settings file

export interface TronSettings {
  network: TronNetwork; deployer: string; owners: string[]; threshold: number; limits: SafeLimits; delay: number;
  /** The settings of the payment service without what this script fills in. */
  gateway: Row; gasPayer: string; payer: string; payerIs: 'turnkey' | 'server'; reserve: string | null;
}
/** An address of the file: as TRON writes it, or in our form. */
export const place = (value: unknown, path: string) => (typeof value === 'string' ? readTronAddress(value) : null) ?? address(value, path);
/** The key of a phone. A T address of a phone wallet is another key than the one that signs orders there, so only the 0x form is taken. */
export function ownerPlace(value: unknown, path: string) {
  if (typeof value === 'string' && readTronAddress(value)) {
    throw new UsageError(`Файл настроек, ${path}: нужен адрес, который начинается с 0x. Адрес на T в MetaMask это другой ключ, приказы кошельку казино он не подпишет.`);
  }
  return address(value, path, true);
}

export function tronSettings(text: string, rehearsal = false): TronSettings {
  const file = row(filledFile(text), 'целиком', ['deployer', 'vault', 'limits', 'gateway']), { gateway, network } = gatewayDraft(file.gateway, rehearsal);
  const vault = row(file.vault, 'vault', ['owners', 'threshold']), deployer = place(file.deployer, 'deployer');
  if (!Array.isArray(vault.owners) || !vault.owners.length || vault.owners.length > 10) throw new UsageError('Файл настроек, vault.owners: нужен список от 1 до 10 адресов.');
  const owners = vault.owners.map((owner, i) => ownerPlace(owner, `vault.owners[${i}]`)), threshold = whole(vault.threshold, 'vault.threshold', 1, owners.length);
  const { limits, delay } = limitsOf(file.limits, 'limits');
  // The addresses of the contracts are not known yet; any two stand in while the payment service's own reader checks the rest.
  const config = gatewayConfig(completeTron(gateway, { vault: '0x' + 'a1'.repeat(20), factory: '0x' + 'a3'.repeat(20) }, delay), network);
  const gasPayer = config.gasPayer!, { payer, payerIs, reserve } = payoutKeys(config);
  cashierAgrees(config, limits, network, VAULT_NAMES);
  distinctRoles([...owners.map((o, i) => [o, `владелец кошелька казино ${i + 1}`] as const), [deployer, 'deployer'], [gasPayer, 'gasPayer'], [payer, 'ключ выводов'],
    ...(reserve ? [[reserve, 'запасной ключ выводов'] as const] : []), [network.token.contract, 'контракт USDT'], [ZERO_ADDRESS, 'нулевой адрес']], rehearsal, both);
  return { network, deployer, owners, threshold, limits, delay, gateway, gasPayer, payer, payerIs, reserve };
}
function gatewayDraft(raw: unknown, rehearsal: boolean): { gateway: Row; network: TronNetwork } {
  const gateway = structuredClone(raw) as Row, networks = gateway?.networks;
  if (!gateway || typeof gateway !== 'object' || !Array.isArray(networks) || networks.length !== 1) throw new UsageError('Файл настроек, gateway.networks: нужна ровно одна сеть.');
  const chain = networks[0] as Row, payout = chain?.payout as Row | undefined;
  if (!chain?.sweep || typeof chain.sweep !== 'object' || !payout || typeof payout !== 'object') throw new UsageError('Файл настроек, gateway.networks[0]: нужны разделы sweep и payout.');
  if (chain.id !== TRON.id || chain.chainId !== TRON.chainId) throw new UsageError(`Файл настроек, gateway.networks[0]: нужна сеть tron с номером ${TRON.chainId}. Для других сетей есть mainnet-launch.ts.`);
  const filled = [['factory', chain.factory], ['treasury', chain.treasury], ['payout.vaultDelay', payout.vaultDelay]].filter(([, value]) => value !== undefined).map(([key]) => key);
  if (filled.length) throw new UsageError(`Файл настроек, gateway.networks[0]: убери ${filled.join(', ')}. Это впишет скрипт.`);
  // The payment service knows the keys all networks share only in the 0x form; a wallet of TRON shows the other one.
  const plain = (at: Row | undefined, key: string) => { const known = typeof at?.[key] === 'string' ? readTronAddress(at[key] as string) : null; if (known) at![key] = checksumAddress(known); };
  plain(gateway, 'gasPayer');
  plain(gateway.turnkey as Row | undefined, 'signWith');
  plain(gateway.signingServer as Row | undefined, 'address');
  if (rehearsal) {
    const { symbol, contract, decimals } = NILE.token;
    Object.assign(chain, { id: NILE.id, name: 'TRON Nile (репетиция)', chainId: NILE.chainId, tokens: [{ symbol, contract: tronAddress(contract), decimals, blacklist: 'usdt' }],
      depositRisk: { ...chain.depositRisk as Row, mode: 'testnet-skip' } });
    payout.risk = 'testnet-skip';
  }
  return { gateway, network: rehearsal ? NILE : TRON };
}
export interface TronAddresses { vault: string; factory: string }
/** The settings of the payment service with what the deployment gives. */
export function completeTron(gateway: Row, at: TronAddresses, delay: number): Row {
  const file = structuredClone(gateway), chain = (file.networks as Row[])[0];
  Object.assign(chain, { factory: tronAddress(at.factory), treasury: tronAddress(at.vault) });
  chain.payout = { ...chain.payout as Row, vaultDelay: delay };
  return file;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The contracts and the journal

const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as {
  contracts: Record<'RoyalTronVault' | 'RoyalTronDepositFactory', { bytecode: string }> };
const hash = (value: string) => Buffer.from(keccak256(new TextEncoder().encode(value))).toString('hex');
/** The creation code of the vault with every number of the file. */
export const vaultCode = (s: Pick<TronSettings, 'network' | 'payer' | 'delay' | 'limits' | 'owners' | 'threshold'>) => artifacts.contracts.RoyalTronVault.bytecode
  + [word(s.network.token.contract), word(s.payer), word(BigInt(s.delay)), ...rawLimits(s.limits, s.network).map(v => word(v)), word(14n * 32n), word(BigInt(s.threshold)),
    word(BigInt(s.owners.length)), ...s.owners.map(o => word(o))].join('');
const factoryCode = (s: TronSettings, vault: string) => artifacts.contracts.RoyalTronDepositFactory.bytecode + word(vault) + word(s.gasPayer);
/** What the owner saw in the look: the network, the key that deploys, every number of the contracts and the cashier's settings. */
export const tronCode = (s: TronSettings) => hash(JSON.stringify([s.network.chainId, s.deployer, vaultCode(s), s.gasPayer, s.gateway])).slice(0, 8);

type ContractName = 'vault' | 'factory';
const TITLES = { vault: 'Кошелёк казино', factory: 'Фабрика адресов' } as const, CONTRACTS = { vault: 'RoyalTronVault', factory: 'RoyalTronDepositFactory' } as const;
interface Entry extends TronSent { address: string }
/** `spent`: the signed bytes of what never came to be, kept for whoever has to look into it. */
interface Journal { proof?: { data: string; deadline: string; signatures: Record<string, string> }; vault?: Entry; factory?: Entry; spent?: string[] }
export const journalFile = (network: TronNetwork, directory: string) => join(directory, network.prefix + '-contracts.json');
export const networksFile = (network: TronNetwork, directory: string) => join(directory, network.prefix + '-networks.json');

/** The journal of the deployment: whatever it says of a transaction is read again from the signed bytes in it. */
export function readJournal(network: TronNetwork, directory: string): Journal | null {
  const file = journalFile(network, directory), broken = () => new Error(`Журнал развёртывания ${file} не читается. Не удаляй его: по нему видно, что уже развёрнуто. Ничего не сделано.`);
  if (!existsSync(file)) return null;
  let raw: { chainId?: unknown; proof?: Journal['proof']; vault?: { signed?: unknown }; factory?: { signed?: unknown }; spent?: string[] };
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw broken(); }
  if (raw?.chainId !== network.chainId) throw broken();
  const entry = (value: { signed?: unknown } | undefined): Entry | undefined => {
    if (value === undefined) return undefined;
    const made = typeof value?.signed === 'string' ? readCreation(value.signed) : null;
    if (!made) throw broken();
    return { id: made.id, address: createdAddress(made.id, made.creation.owner), end: String(made.creation.expiration), signed: value.signed as string };
  };
  return { ...(raw.proof ? { proof: raw.proof } : {}), vault: entry(raw.vault), factory: entry(raw.factory), ...(raw.spent ? { spent: raw.spent } : {}) };
}
/** The creation code inside a transaction of the journal. */
const codeOf = (entry: Entry) => readCreation(entry.signed)!.creation;
/** Where the contracts are: by the settings of the payment service this script wrote once everything was checked, or by the journal before that. */
export function tronAddresses(network: TronNetwork, directory: string): TronAddresses | null {
  try {
    const [chain] = (JSON.parse(readFileSync(networksFile(network, directory), 'utf8')) as { networks: Row[] }).networks;
    const vault = readTronAddress(String(chain.treasury)), factory = readTronAddress(String(chain.factory));
    if (chain.chainId === network.chainId && vault && factory) return { vault, factory };
  } catch { /* the journal tells */ }
  const journal = readJournal(network, directory);
  return journal?.vault && journal.factory ? { vault: journal.vault.address, factory: journal.factory.address } : null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The chain

export interface VaultState extends ModuleState { owners: string[]; threshold: number; orders: bigint; sweeper: string }
/** What the vault and its factory hold now. */
export async function vaultState(read: TronReader, network: TronNetwork, at: TronAddresses): Promise<VaultState> {
  const held = await moduleState(read, at.vault, network), owners = addressList(await read.view(at.vault, SAFE_VIEWS.owners), 1);
  const number = async (view: string) => { const answer = await read.view(at.vault, selector(view)); return /^0x[0-9a-f]{64}$/.test(answer) ? BigInt(answer) : null; };
  const threshold = await number('threshold()'), orders = await number('orders()'), sweeper = sweeperAnswer(await read.view(at.factory, SWEEPER_SELECTOR));
  if (!owners?.length || !threshold || orders === null || !sweeper) throw new Error(`Кошелёк казино ${tronAddress(at.vault)} не читается. Ничего не сделано. ${AGAIN}`);
  return { ...held, owners, threshold: Number(threshold), orders, sweeper };
}
/** Whether our builds stand at the two addresses, the factory pays the vault, and its forwarder is ours. */
export async function ourContracts(read: TronReader, network: TronNetwork, delay: number, at: TronAddresses) {
  return tronVaultMatches(await read.code(at.vault), network.token.contract, delay, network.test) && tronFactoryMatches(await read.code(at.factory), at.factory, at.vault)
    && tronForwarderMatches(await read.code(tronForwarderLogic(at.factory, at.vault)), at.factory, at.vault);
}

/** The chain itself, before anything else is asked of it: its number, the coin, and accounts that are plain keys. */
async function checkChain(rpc: TronPair, read: TronReader, s: TronSettings) {
  const { token } = s.network;
  await checkChainId(rpc, s.network, AGAIN);
  if (await read.code(token.contract) === '0x' || await read.view(token.contract, selector('decimals()')) !== '0x' + word(BigInt(token.decimals))) {
    throw new Error(`По адресу ${tronAddress(token.contract)} нет ${token.symbol}. Ничего не сделано.`);
  }
  for (const [a, name] of [...s.owners.map(o => [o, 'владелец кошелька казино'] as const), [s.deployer, 'deployer'], [s.payer, 'ключ выводов'], [s.gasPayer, 'gasPayer'],
    ...(s.reserve ? [[s.reserve, 'запасной ключ выводов']] : [])]) {
    if (await read.code(a) !== '0x') throw new Error(`По адресу ${both(a)} (${name}) контракт, а нужен обычный кошелёк. Ничего не сделано.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The run

export interface TronLaunchOptions { rpc: TronPair; directory: string; send?: { code: string; signer: () => GasSigner }; phone?: Phone; log?: (line: string) => void }
interface Run { s: TronSettings; rpc: TronPair; read: TronReader; journal: Journal; keep: () => void; log: (line: string) => void }
/** After the end of a transaction, in milliseconds, its block is final in any case. */
const OVER_MS = 300_000n;
const written = (file: string) => existsSync(file) ? readFileSync(file, 'utf8') : null;
/** Nodes may forget old transactions, or call one failed: what stands at the address tells whether its contract is there. */
const stands = async (read: TronReader, entry: Entry) => await read.code(entry.address) !== '0x';
const drop = (journal: Journal, name: ContractName) => {
  journal.spent = [...journal.spent ?? [], journal[name]!.signed];
  delete journal[name];
};

/** One run: looks at the chain, deploys what is missing when asked to, and says what the owner does next. */
export async function launchTron(s: TronSettings, o: TronLaunchOptions): Promise<'look' | 'done'> {
  const log = o.log ?? console.log, { rpc } = o, read = tronReader(rpc), code = tronCode(s);
  if (o.send && o.send.code !== code) {
    throw new UsageError(`Код ${o.send.code} не от этого файла настроек. Запусти без --send, прочитай числа и возьми код оттуда. Ничего не отправлено.`);
  }
  const file = journalFile(s.network, o.directory);
  let last = written(file);
  const known = readJournal(s.network, o.directory), journal = known ?? {}, finished = existsSync(networksFile(s.network, o.directory));
  // Without the journal nothing says where the contracts of these settings are: another pair would be paid for.
  if (!known && finished) {
    throw new Error(`Рядом лежат готовые настройки ${networksFile(s.network, o.directory)}, а журнала развёртывания нет: контракты уже стоят. Ничего не сделано.`);
  }
  await checkChain(rpc, read, s);
  // What never got into a block and what the network refused is not there: other numbers may take its place.
  const said: string[] = [], ready = new Set<ContractName>();
  for (const name of ['vault', 'factory'] as const) {
    const entry = journal[name];
    if (!entry) { said.push(`  ${TITLES[name]}: ещё нет`); continue; }
    const found = await follow(rpc, entry, true, true), id = entry.id.slice(2), failed = found === 'gone' || typeof found === 'object' && !found.ok;
    // Long over, and one node has forgotten it: the contract itself tells, and its numbers are checked below.
    const old = found === 'waiting' && await tronTime(rpc) * 1000n > BigInt(entry.end) + OVER_MS && await stands(read, entry);
    if (failed && !await stands(read, entry)) {
      drop(journal, name);
      said.push(`  ${TITLES[name]}: ещё нет, прошлая транзакция ${id} ` + (found === 'gone' ? 'не попала в блок' : `не удалась (${found.reason}), списано ${trx(found.fee)}`));
    } else if (failed || old || typeof found === 'object') {
      ready.add(name);
      said.push(`  ${TITLES[name]}: ${tronAddress(entry.address)}, развёрнут`);
    } else said.push(`  ${TITLES[name]}: отправлен ${id}, в окончательном блоке его ещё нет`);
  }
  if (journal.vault && (codeOf(journal.vault).code !== vaultCode(s) || codeOf(journal.vault).owner !== s.deployer)
    || journal.factory && codeOf(journal.factory).code !== factoryCode(s, journal.vault?.address ?? ZERO_ADDRESS)) {
    throw new Error(`Контракты уже отправляли с другими числами, чем сейчас в файле настроек (журнал ${journalFile(s.network, o.directory)}). Верни прежние числа: `
      + 'лимиты, ключ выводов и владельцев потом меняет tron-operation.ts. Ничего не сделано.');
  }
  const run: Run = { s, rpc, read, journal, log, keep: () => {
    // Always before a sending: of two runs at once only the first to write goes on.
    if (written(file) !== last) throw new Error(`Журнал развёртывания ${file} изменился: идёт ещё один запуск. Ничего не отправлено. Дождись его конца и запусти эту же команду снова.`);
    writePrivateJson(file, { chainId: s.network.chainId, ...journal });
    last = written(file);
  } };
  describeTron(s).forEach(line => log(line));
  log('');
  log('Контракты');
  said.forEach(line => log(line));
  const left = (['vault', 'factory'] as const).filter(name => !ready.has(name));
  // The settings are written last, after everything stood in a final block.
  if (left.length && finished) {
    throw new Error(`Развёртывание уже закончено: рядом лежат готовые настройки ${networksFile(s.network, o.directory)}. Узлы сейчас не показывают эти контракты. Второй раз ничего не отправлено. ${AGAIN}`);
  }
  const lacks = await describeFees(run, left);

  if (left.length && !o.send) {
    log('');
    log(`Код этого файла: ${code}`);
    log('Ничего не отправлено. Если все числа и адреса верны, запусти ещё раз с --send ' + code + ' --key <файл разового ключа>.');
    return 'look';
  }
  if (left.length) {
    const signer = o.send!.signer();
    if (signer.address !== s.deployer) throw new UsageError(`Файл ключа не от адреса deployer ${both(s.deployer)}. Ничего не отправлено.`);
    if (lacks) throw new Error(`На разовом ключе ${both(s.deployer)} не хватает TRX. Пополни его и запусти снова. Ничего не подписано.`);
    if (!journal.vault) await proof(run, code, o.phone ?? phonePage({ log }));
    for (const name of left) await create(run, name, signer);
  } else if (o.send) log('\nВсё уже развёрнуто, отправлять нечего.');

  const at = { vault: journal.vault!.address, factory: journal.factory!.address };
  await checkContracts(run, at);
  writeSettings(s, at, o.directory, log);
  return 'done';
}

/** The numbers of the file in plain words, for the owner to read before anything is sent. */
export function describeTron(s: TronSettings): string[] {
  const n = s.network, config = gatewayConfig(completeTron(s.gateway, { vault: '0x' + 'a1'.repeat(20), factory: '0x' + 'a3'.repeat(20) }, s.delay), n);
  return [`Сеть ${n.title}, номер ${n.chainId}, монета ${n.token.symbol} ${tronAddress(n.token.contract)}`, '', 'Кто за что отвечает',
    ...s.owners.map((owner, i) => `  Владелец кошелька казино${s.owners.length > 1 ? ' ' + (i + 1) : ''} (телефон): ${checksumAddress(owner)}`), `  Подписей для приказа: ${s.threshold} из ${s.owners.length}`,
    `  Ключ выводов (${s.payerIs === 'turnkey' ? 'Turnkey' : 'свой сервер подписи'}): ${both(s.payer)}`,
    `  Запасной ключ выводов: ${s.reserve ? both(s.reserve) : 'не указан'}`, `  Оплата сбора: ${both(s.gasPayer)}`,
    `  Разовый ключ развёртывания, к деньгам доступа не получает: ${both(s.deployer)}`, '', 'Лимиты кошелька казино, их держит сама сеть', ...limitLines(s.limits, n, VAULT_NAMES),
    `  Новые лимиты и снятие паузы действуют через ${s.delay / 3600} ч после подписи с телефона`,
    `  Если ключ выводов украдут, за 24 часа из этого кошелька уйдёт не больше ${money(s.limits.casinoDay, n)}`, ...cashierLines(config, n)];
}

/** The bytes a creation has beside its code, more than there ever are. */
const FORM_BYTES = 300;
const RESERVE_VAULT = '0x' + 'a1'.repeat(20);
/** What the creation would take now, refused when the network would refuse it. */
async function estimate({ s, read, journal }: Run, name: ContractName) {
  const code = name === 'vault' ? vaultCode(s) : factoryCode(s, journal.vault?.address ?? RESERVE_VAULT);
  const dry = await dryCreate(read, s.deployer, code, 'пробное развёртывание, ' + TITLES[name]);
  // The code of the vault holds only its coin and its delay; the code of the factory also names its own address, which only the transaction gives.
  if (!dry.ok || name === 'vault' && !dry.codes.every(c => tronVaultMatches(c, s.network.token.contract, s.delay, false))) {
    throw new Error(`Пробное развёртывание, ${TITLES[name]}: сеть отказала бы. Ничего не отправлено.`);
  }
  return { code, fee: await tronFee(read, dry.energy, code.length / 2 + FORM_BYTES, MAX_ENERGY_SUN) };
}
/** Prints the coin of every key; true when the one-time key cannot pay for what is left. */
async function describeFees(run: Run, left: readonly ContractName[]) {
  const { s, read, log, journal } = run, config = gatewayConfig(completeTron(s.gateway, { vault: RESERVE_VAULT, factory: '0x' + 'a3'.repeat(20) }, s.delay), s.network).networks[0];
  log('');
  log('TRX на комиссии');
  let need = 0n, lacks = false;
  // What is sent already has its price in the journal; only what is still to be signed is counted.
  for (const name of left) if (!journal[name]) need += (await estimate(run, name)).fee.most;
  if (left.length) {
    const has = await sunOf(read, s.deployer);
    lacks = has < need;
    log(`  Разовый ключ развёртывания: ${trx(has)}` + (need ? `, на оставшиеся контракты нужно до ${trx(need)}${lacks ? '. НЕ ХВАТАЕТ, пополни его' : ''}` : ''));
  }
  for (const [name, at, low] of [['Ключ выводов', s.payer, config.payout!.lowGasWei], ['Запасной ключ выводов', s.reserve, null], ['Оплата сбора', s.gasPayer, config.sweep!.lowGasWei]] as const) {
    if (!at) continue;
    const has = await sunOf(read, at);
    log(`  ${name}: ${trx(has)}${low !== null && has < low / SUN ? `, до открытия вывода нужно не меньше ${trx(low / SUN)}` : low === null && has === 0n ? ', до открытия вывода пополни' : ''}`);
  }
  return lacks;
}

/** An order to nobody, for a vault at the address of the one-time key, where none can ever stand: a signature of it proves the account and gives no right. */
export function harmless(s: TronSettings, { data, deadline, ...rest }: Pick<PhoneRequest, 'title' | 'lines' | 'who' | 'count'> & { data: string; deadline: bigint }): PhoneRequest {
  const order: VaultOrder = { chainId: s.network.chainId, vault: s.deployer, target: s.deployer, data, number: 0n, deadline };
  return { ...rest, typedData: orderTypedData(order), hash: orderHash(order) };
}
/** The phone proves that it signs what the vault will ask of it, with the code of the settings as the data. Kept in the journal, so a run cut off later does not ask again. */
async function proof(run: Run, code: string, phone: Phone) {
  const { s, rpc, journal, log } = run, data = '0x' + code;
  const request = (deadline: bigint) => harmless(s, { data, deadline, title: 'Проверка телефона', who: s.owners, count: s.threshold,
    lines: ['Эта подпись ничего не отправляет и никуда не платит. Она показывает, что телефон владеет ключом кошелька казино.', `Код настроек: ${code}`] });
  const kept = journal.proof;
  if (kept?.data === data && /^\d{1,12}$/.test(kept.deadline)) {
    const wanted = request(BigInt(kept.deadline)), given = new Map(Object.values(kept.signatures ?? {}).flatMap(one => { const by = signedBy(one, wanted.hash, s.owners); return by ? [[by.account, by.signature]] : []; }));
    if (!unsigned(wanted, given)) return;
  }
  log('');
  log('Сначала проверка телефона: кошелёк казино навсегда будет слушаться только его, а развёртывание стоит денег.');
  const wanted = request(await tronTime(rpc) + 3600n), given = await phone(wanted);
  if (unsigned(wanted, given)) throw new Error('Телефон не подтвердил, что владеет ключом. Ничего не отправлено.');
  journal.proof = { data, deadline: wanted.typedData.message.deadline, signatures: Object.fromEntries(given) };
  run.keep();
  log('Телефон подписывает, как нужно.' + (s.owners.length > given.size ? ' Остальные владельцы не проверены: проверь их телефоны до того, как на них полагаться.' : ''));
}

/** Sends the creation of a contract and waits until it is final at both nodes with our code; what the journal has already is waited for first. */
async function create(run: Run, name: ContractName, signer: GasSigner) {
  const { s, rpc, read, journal, log } = run, title = TITLES[name];
  for (let attempt = 0; attempt < 3; attempt++) {
    let entry = journal[name], fresh = false;
    if (!entry) {
      const { code, fee } = await estimate(run, name), has = await sunOf(read, signer.address);
      if (has < fee.most) throw new Error(`На разовом ключе ${both(signer.address)} ${trx(has)}, для «${title}» нужно до ${trx(fee.most)}. Пополни его и запусти снова. Ничего не подписано.`);
      entry = journal[name] = await signContract(rpc, signer, code, CONTRACTS[name], fee.feeLimit);
      // Before the sending: a lost answer or a cut-off run must not lose the only thing that tells where the contract is.
      run.keep();
      fresh = true;
    }
    log(`${title}: ${fresh ? 'отправляю' : 'ищу отправленное раньше'} ${entry.id.slice(2)}`);
    const found = fresh ? 'waiting' : await follow(rpc, entry, true, true);
    if (found === 'waiting') {
      try { await broadcast(rpc, entry); } catch (error) {
        if (!(error instanceof TronRefused)) throw error;
        // Sent before and too old now: whether it got into a block is told below.
        if (fresh || !['TRANSACTION_EXPIRATION_ERROR', 'TAPOS_ERROR'].includes(error.code)) {
          throw new Error(`${title}: сеть не приняла транзакцию, ${error.message}. Исправь это и запусти эту же команду снова: она отправит ту же самую транзакцию или дождётся её конца.`);
        }
      }
      log('  Жду окончательный блок, обычно около минуты.');
    }
    const outcome = typeof found === 'object' || found === 'gone' ? found : await follow(rpc, entry, true);
    if ((outcome === 'gone' || typeof outcome === 'object' && !outcome.ok) && await stands(read, entry)) {
      log(`${title}: уже стоит, адрес ${tronAddress(entry.address)}`);
      return;
    }
    if (outcome === 'gone') {
      log(`${title}: транзакция не попала в блок за свой срок и уже не попадёт, за неё ничего не списано.`);
      drop(journal, name);
      run.keep();
      continue;
    }
    if (typeof outcome === 'string') throw new Error(`${title}: узлы не показывают транзакцию ${entry.id.slice(2)} или говорят о ней разное. ${AGAIN}`);
    if (!outcome.ok) {
      drop(journal, name);
      run.keep();
      throw new Error(`${title}: сеть отклонила транзакцию ${entry.id.slice(2)} (${outcome.reason}), списано ${trx(outcome.fee)}, контракт не появился. Не запускай отправку снова, пока причина не найдена.`);
    }
    if (outcome.contract !== entry.address) throw new Error(`${title}: сеть назвала другой адрес контракта, чем следует из транзакции. Дальше ничего не отправлено.`);
    log(`${title}: в окончательном блоке ${outcome.block}, адрес ${tronAddress(entry.address)}, комиссия ${trx(outcome.fee)}`);
    return;
  }
  throw new Error(`${title}: сеть три раза подряд не взяла транзакцию в блок. Ничего не списано. ${AGAIN}`);
}

/** Everything the payment service and the owner rely on, from the final block of both nodes. */
async function checkContracts({ s, rpc }: Run, at: TronAddresses) {
  const final = tronReader(rpc, 'finalized'), not = ' Настройки не записаны.';
  // A node may be behind the block of the contract for a moment.
  if (!await settled(() => ourContracts(final, s.network, s.delay, at), ok => ok)) throw new Error('По адресам из журнала стоят не наши контракты.' + not);
  const now = await vaultState(final, s.network, at);
  if (!sameOwners(now.owners, s.owners) || now.threshold !== s.threshold) {
    throw new Error(`У кошелька казино другие владельцы или другое число подписей, чем в файле настроек: ${now.owners.map(checksumAddress).join(', ')}.` + not);
  }
  if (!sameLimits(now.limits, s.limits)) throw new Error('Лимиты кошелька казино в сети уже не те, что в файле настроек: их меняли после развёртывания.' + not);
  if (now.applyAfter) throw new Error(`В кошельке казино ждут своего часа другие лимиты, с ${when(now.applyAfter)}. Отмени их или дождись их и поправь файл.` + not);
  if (now.paused) throw new Error('Кошелёк казино стоит на паузе.' + not);
  if (now.sweeper !== s.gasPayer) throw new Error(`Собирать пополнения может ${both(now.sweeper)}, а в файле настроек gasPayer ${both(s.gasPayer)}.` + not);
  // The digest this program asks a phone to sign is the one the vault computes.
  const probe: VaultOrder = { chainId: s.network.chainId, vault: at.vault, target: at.factory, data: '0x' + tronCode(s), number: now.orders, deadline: 1n };
  if (await final.view(at.vault, orderHashCall(probe)) !== orderHash(probe)) throw new Error('Кошелёк казино считает подпись владельца иначе, чем эта программа.' + not);
  const cause = await vaultCheckCause({ code: final.code, call: (to, data) => final.view(to, data) }, { module: at.vault, safe: at.vault, token: s.network.token, delay: s.delay,
    sender: s.payer, casinoDay: s.limits.casinoDay, test: s.network.test }, true);
  if (cause) throw new Error(`Проверка платёжного сервиса не прошла: ${CHAIN_PAYOUT_SAFE_TEXT[cause]}.` + not);
}

/**
 * The condition of the Turnkey policy for the payout key: calls of the vault only, and of it only the three the payment service makes, for a fee it
 * may pay. Written by the documentation of Turnkey (docs.turnkey.com, networks/tron, 25.12.2026), which gives addresses as T… and data without 0x.
 */
export function turnkeyTronPolicy(vault: string, feeLimit: bigint) {
  const at = 'tron.tx.contract[0].', bare = (value: string) => value.slice(2);
  return `${at}type == 'TriggerSmartContract' && ${at}contract_address == '${tronAddress(vault)}' && ${at}call_value == 0 && tron.tx.fee_limit <= ${feeLimit}`
    + ` && (${at}data[0..8] == '${bare(VAULT_PAY_SELECTOR)}' || ${at}data[0..8] == '${bare(TRON_SKIP_SELECTOR)}' || ${at}data == '${bare(MODULE_SELECTORS.pause)}')`;
}
function writeSettings(s: TronSettings, at: TronAddresses, directory: string, log: (line: string) => void) {
  const file = networksFile(s.network, directory), settings = completeTron(s.gateway, at, s.delay), [chain] = gatewayConfig(settings, s.network).networks;
  if (!alreadyThere(file, settings)) writePrivateJson(file, settings);
  log('');
  log('Всё сходится у обоих узлов в окончательном блоке.');
  log(`Кошелёк казино: ${both(at.vault)}`);
  log(`Фабрика адресов: ${both(at.factory)}`);
  log(`Настройки платёжного сервиса: ${file}`);
  log(`Журнал развёртывания, его не удаляй: ${journalFile(s.network, directory)}`);
  if (s.payerIs === 'turnkey') {
    log(`Условие политики Turnkey для ключа выводов:\n${turnkeyTronPolicy(at.vault, payoutGasCap(chain) * chain.payout!.maxFeeWei / SUN)}`);
    log('Оно написано по описанию Turnkey и в работе не проверено: сначала испытай его в тестовой сети Nile.');
  }
  log('Вывод остаётся закрытым, пока на сервере не поставлен CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED=true.');
}

// The command runs last, once every constant of the module is defined.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { path, rehearsal, send } = launchArguments(process.argv.slice(2), 'tron-launch.ts'), settings = tronSettings(settingsText(path), rehearsal);
    await launchTron(settings, { rpc: tronProviders(settings.network), directory: dirname(path), ...(send ? { send: { code: send.code, signer: () => keySigner(send.key) } } : {}) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Запуск не удался.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
