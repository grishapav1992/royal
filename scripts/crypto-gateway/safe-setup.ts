import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checksumAddress } from '../../server/chain-gateway/address';
import { chainGatewayConfig, turnkeySettings, type ChainTurnkeySettings } from '../../server/chain-gateway/config';
import {
  addressAnswer, boolAnswer, MODULE_SELECTORS, moduleMatches, readSafeLimits, safeCheckCause, type SafeLimits,
} from '../../server/chain-gateway/safe';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { GAS_PRICE_ORACLE, l1FeeCall, transferCall, word } from '../../server/chain-gateway/transaction';
import { CHAIN_PAYOUT_SAFE_TEXT } from '../../src/shared/chainGatewayAdmin';
import { selector, setPayerCall } from './safe-abi';
import {
  createProxyCall, FALLBACK_HANDLER_SLOT, safeProxyAddress, safeRelease, safeSetupCall, safeTransactionHash, SAFE_VERSION, SAFE_VIEWS,
  signedExecCall, SINGLETON_FACTORY, singletonFactoryCall, storageCall, transactionHashCall, type SafeContract,
} from './safe-contracts';
import { SAFE_JOURNAL, SetupJournal, type SafeSetupAction } from './testnet-journal';
import { factoryState, NATIVE_TARGET, prepareTestnet, treasuryKind } from './testnet-setup';
import {
  CHAINS, createKeyFile, formatCoins, formatEth, KEY_FILES, keyAddress, keySigner, mintCall, pause, providers, READ_RETRY, readDeployment, refuseProduction,
  RpcError, safeDeploymentFile, safeNetworksFile, safeOwnerKeyFile, sendAndWait, TESTNET_DIR, testWallets, turnkeyApiKeyFile, turnkeySettingsFile, UsageError,
  chainArgument, writePrivateJson, type ChainName, type Deployment, type Rpc, type SendTx,
} from './testnet';

// The Safe mode of the gateway on a test network, again and again without harm (owner decision of 17.12.2026, test networks only):
//   node --import tsx scripts/crypto-gateway/safe-setup.ts --chain local          the local demo chain (dev-chain.ts must run)
//   node --import tsx scripts/crypto-gateway/safe-setup.ts --chain base-sepolia   the public Base Sepolia test network
//   ... --new-factory   passed on to the network setup (testnet-setup.ts), which runs first
// First the network setup of testnet-setup.ts (factory, test coins, test ETH), without minting test coins to the casino wallet. Then:
// Safe 1.5.0 (SafeL2, its proxy factory, its fallback handler) at the canonical addresses, deployed through the Safe singleton factory when
// the chain lacks them; a Safe owned by the test owner key ~/.royal-testnet/safe-owner.key alone (threshold 1), which stands in for the
// owner's phone on test networks only; the payout module v2 with the owner's local test limits and a delay of 300 seconds, whose payer
// (the payout key) is Turnkey's signWith from ~/.royal-testnet/turnkey-settings.json or, without that file, the casino wallet's key; the
// module enabled by a Safe transaction the owner key signs and the operator sends; a deposit factory whose treasury is the Safe (the
// factory of the ordinary settings stays as it is); the casino wallet's test USDC moved to the Safe, or minted to it, so it holds at least
// 2 000; test ETH for the payout key. Every step is checked at both providers; at the end the gateway's own full Safe check runs, and only
// when everything passes the settings are written: ~/.royal-testnet/<chain>-safe-networks.json (the payment service in Safe mode, TEST
// limits) and ~/.royal-testnet/<chain>-safe-deployment.json. On Base Sepolia every transaction is kept in base-sepolia-safe-setup.json first,
// so a run cut off at any point resumes without a second deployment. Prints addresses and transaction hashes only, never a key.

const ETH = 10n ** 18n, USD = 1_000_000n;
/** The only chain id the payout module can be deployed on (its constructor checks it): Base Sepolia, and the local chain modelled on it. */
export const SAFE_CHAIN_ID = 84532;
/** Delay of the module's limit changes and resumes, in seconds: a test value. */
export const SAFE_DELAY = 300;
/**
 * The owner's local test table (docs/crypto-gateway.md, «Лимиты тестового Safe»): TEST values for test networks, not a proposal for
 * production. Payouts 1 to 500 USDC and at most 5% of the Safe's balance, per player 1 000 a day and 10%, the casino 5 000 a day and 20%,
 * 1 000 USDC the module never pays out, one payout per player in 24 hours.
 */
export const SAFE_TEST_LIMITS: SafeLimits = { minimum: USD, maximum: 500n * USD, playerDay: 1000n * USD, casinoDay: 5000n * USD,
  reserve: 1000n * USD, withdrawals: 1, singleBps: 500, playerBps: 1000, casinoBps: 2000 };
/** Test USDC the Safe should hold at least. */
const SAFE_COINS = 2000n * USD;
/** Test ETH the payout key should hold: it pays the gas of the module's calls. */
export const PAYER_TARGET = ETH / 1000n;
/** What the operator keeps for the gas of the setup when it tops up the payout key. */
const OPERATOR_KEEP = ETH / 2000n;
/** Test ETH for one transaction of the casino wallet: its own USDC transfer to the Safe, or what it keeps when it funds the payout key. */
const TREASURY_KEEP = ETH / 10_000n;
/** The salt nonce of the test Safe: with the owner, the Safe build and the fallback handler it fixes the Safe's address. */
export const SAFE_SALT_NONCE = BigInt('0x' + Buffer.from('royal-testnet-safe/1').toString('hex'));

export interface SafeWallets { operator: string; treasury: string; gasPayer: string; owner: string; payer: string }
/** The signers the setup may need, each loaded only when its first transaction or signature is due. */
export interface SafeKeys { operator: () => GasSigner; treasury: () => GasSigner; owner: () => GasSigner }
/** What safe-setup.ts deployed and checked, so a second run reuses it. Public identifiers only. */
export interface SafeDeployment {
  chain: ChainName; chainId: number; safeVersion: string; singletonFactory: string;
  contracts: { singleton: string; singletonName: 'SafeL2'; proxyFactory: string; fallbackHandler: string };
  operator: string; treasury: string; gasPayer: string; owner: string; threshold: 1; saltNonce: string; safe: string;
  payer: string; payerKey: 'turnkey' | 'casino-wallet-key'; module: string; delay: number; limits: Record<keyof SafeLimits, string>;
  factory: string; usdc: string; updatedAt: string;
}

/** Refuses production and every chain the payout module cannot be deployed on, before any file or provider is touched. */
export function safeChain(chain: ChainName) {
  refuseProduction();
  if (CHAINS[chain].chainId !== SAFE_CHAIN_ID) throw new UsageError(`Режим Safe только в тестовой сети с номером ${SAFE_CHAIN_ID}. Ничего не сделано.`);
  return CHAINS[chain];
}

/** The command: the network setup in Safe mode, then the Safe, with the wallets and key files of ~/.royal-testnet. */
export async function prepareSafeMode(chain: ChainName, options: { newFactory?: boolean } = {}) {
  safeChain(chain);
  const wallets = testWallets();
  const ownerFile = safeOwnerKeyFile();
  if (!existsSync(ownerFile)) {
    createKeyFile(ownerFile);
    console.log(`Создан ключ тестового владельца Safe ${ownerFile} (только для тестовых сетей, вместо телефона владельца).`);
  }
  const owner = keyAddress(ownerFile), turnkey = readTurnkeyTestSettings();
  const rpc = providers(chain);
  await setUpSafeMode(chain, rpc, { ...wallets, owner },
    { operator: () => keySigner(KEY_FILES.operator), treasury: () => keySigner(KEY_FILES.treasury), owner: () => keySigner(ownerFile) }, TESTNET_DIR, turnkey, options);
}

/**
 * Both setups in order, with the payout key they share: Turnkey's signWith, or the casino wallet without Turnkey. With a separate payout key
 * the network setup leaves the casino wallet without test ETH (casinoIdle).
 */
export async function setUpSafeMode(chain: ChainName, rpc: ReturnType<typeof providers>, wallets: Omit<SafeWallets, 'payer'>, keys: SafeKeys,
  directory: string, turnkey: ChainTurnkeySettings | null, options: { newFactory?: boolean } = {}) {
  const payer = turnkey?.signWith ?? wallets.treasury;
  await prepareTestnet(chain, rpc, wallets, keys.operator, directory, { newFactory: options.newFactory, safe: true, casinoIdle: payer !== wallets.treasury });
  return prepareSafe(chain, rpc, { ...wallets, payer }, keys, directory, turnkey);
}

/**
 * The Turnkey settings of the test network: exactly the four values of the gateway's turnkey block, checked with the gateway's own reader.
 * null without the file: the payout key is then the casino wallet's key file.
 */
export function readTurnkeyTestSettings(directory = TESTNET_DIR): ChainTurnkeySettings | null {
  const file = turnkeySettingsFile(directory);
  if (!existsSync(file)) return null;
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`Файл ${file} не читается как JSON. Ничего не сделано.`); }
  try { return turnkeySettings(raw); } catch (error) { throw new Error(`Файл ${file}: ${(error as Error).message}. Ничего не сделано.`); }
}

export function readSafeDeployment(chain: ChainName, directory = TESTNET_DIR): SafeDeployment | null {
  const file = safeDeploymentFile(chain, directory);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as SafeDeployment : null;
}

const limitWords = (l: SafeLimits) => [l.minimum, l.maximum, l.playerDay, l.casinoDay, l.reserve, BigInt(l.withdrawals), BigInt(l.singleBps),
  BigInt(l.playerBps), BigInt(l.casinoBps)].map(v => word(v)).join('');
const sameLimits = (a: SafeLimits, b: SafeLimits) => limitWords(a) === limitWords(b);
const label = (address: string) => checksumAddress(address);

/**
 * The Safe mode on top of a prepared network (prepareTestnet with safe: true). `wallets.payer` is the payout key: Turnkey's signWith or
 * the casino wallet. `turnkey`: the settings copied into the network file, or null.
 */
export async function prepareSafe(chain: ChainName, rpc: ReturnType<typeof providers>, wallets: SafeWallets, keys: SafeKeys, directory: string,
  turnkey: ChainTurnkeySettings | null) {
  const preset = safeChain(chain), w = wallets;
  if (turnkey && turnkey.signWith !== w.payer) throw new Error('Ключ выводов должен быть адресом turnkey.signWith. Ничего не сделано.');
  const roles = [w.operator, w.treasury, w.gasPayer, w.owner];
  if (new Set(roles).size !== roles.length) throw new Error('Оператор, кошелёк казино, оплата сбора и владелец Safe должны быть разными адресами. Ничего не сделано.');
  // The payout key holds no right in the Safe and shares no nonce with sweeps; the operator is the player's own wallet the demo pays to.
  if ([w.owner, w.gasPayer, w.operator].includes(w.payer)) {
    throw new Error('Ключ выводов не может быть владельцем Safe, адресом оплаты сбора или оператором (кошельком игрока в показе). Ничего не сделано.');
  }
  // The key in Turnkey is a key of its own: never the casino wallet of the key file, whose key then signed beside Turnkey.
  if (turnkey && w.payer === w.treasury) {
    throw new Error('turnkey.signWith совпадает с кошельком казино (treasury.key): ключ выводов в Turnkey должен быть отдельным адресом. Ничего не сделано.');
  }
  console.log(`Режим Safe в сети ${preset.name}: владелец Safe ${label(w.owner)} (тестовый ключ вместо телефона владельца), ключ выводов `
    + `${label(w.payer)} (${turnkey ? 'Turnkey' : 'ключ кошелька казино'}), оператор ${label(w.operator)} платит газ.`);
  const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => {
    throw new Error(chain === 'local' ? 'Локальная сеть не отвечает. Сначала запусти: node --import tsx scripts/crypto-gateway/dev-chain.ts'
      : 'Провайдеры Base Sepolia не отвечают. Проверь интернет и повтори позже.');
  });
  if (ids.some(id => id !== SAFE_CHAIN_ID)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${SAFE_CHAIN_ID}. Ничего не сделано.`);
  const release = safeRelease();
  const base = readDeployment(chain, directory);
  if (!base || base.chainId !== SAFE_CHAIN_ID || base.operator !== w.operator || base.treasury !== w.treasury || base.gasPayer !== w.gasPayer) {
    throw new Error('Нет подготовки сети с этими кошельками (testnet-setup.ts). Ничего не сделано.');
  }
  const usdc = base.tokens.USDC.contract;

  const previous = readSafeDeployment(chain, directory);
  const journal = chain === 'base-sepolia'
    ? new SetupJournal<SafeSetupAction>(directory, { operator: w.operator, treasury: w.treasury, gasPayer: w.gasPayer, owner: w.owner }, SAFE_JOURNAL) : null;
  if (previous && journal && (previous.chain !== chain || previous.chainId !== SAFE_CHAIN_ID || previous.owner !== w.owner
      || previous.operator !== w.operator || previous.treasury !== w.treasury || previous.gasPayer !== w.gasPayer || previous.usdc !== usdc)) {
    throw new Error('В сохранённом развёртывании Safe в Base Sepolia другой владелец, другие кошельки или другой USDC. Ничего не сделано.');
  }
  await journal?.confirm(rpc);

  /**
   * One answer both providers gave alike. The two public providers lag each other by a few blocks: while they differ or one fails (a
   * refusal, HTTP 429, a lost answer), the read is made again, READ_RETRY.attempts times READ_RETRY.waitMs apart; then the setup stops
   * before it changes anything more, saying which of the two it was.
   */
  const both = async <T>(read: (provider: Rpc) => Promise<T>, what: string) => {
    let failed = false;
    for (let i = 0; i < READ_RETRY.attempts; i++) {
      if (i) await pause();
      try {
        const [a, b] = await Promise.all([read(rpc.primary), read(rpc.secondary)]);
        if (a === b) return a;
        failed = false;
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        failed = true;
      }
    }
    throw new Error((failed ? `Провайдер не ответил: ${what}` : `Провайдеры по-разному отвечают: ${what}`)
      + '. Повтори подготовку позже: она продолжит с того же места. Настройки Safe не записаны.');
  };
  /**
   * What a transaction just made must show, read (alike at both providers) until `done` accepts it, READ_RETRY.attempts times: a provider
   * still behind the block of the receipt answers the old state. Returns the last answer; the caller tells "not visible yet" from "wrong".
   */
  const settled = async <T>(read: () => Promise<T>, done: (value: T) => boolean) => {
    let value = await read();
    for (let i = 1; i < READ_RETRY.attempts && !done(value); i++) {
      await pause();
      value = await read();
    }
    return value;
  };
  /** The providers do not show yet what a transaction in a block made: no verdict about it, the next run looks again. */
  const notYet = (what: string) => new Error(`Провайдеры ещё не показывают ${what}, хотя транзакция уже в блоке. Повтори подготовку позже: `
    + 'она продолжит с того же места. Настройки Safe не записаны.');
  // A view that reverts answers '0x', as in the gateway's check; any other refusal stops the setup.
  const call = async (provider: Rpc, to: string, data: string, from?: string) => {
    try { return String(await provider.call<string>('eth_call', [{ ...(from ? { from } : {}), to, data }, 'latest'])).toLowerCase(); }
    catch (error) { if (error instanceof RpcError && error.reverted) return '0x'; throw error; }
  };
  /** Whether a call would go through: true, false when it reverts; any other refusal stops the setup. */
  const accepts = async (provider: Rpc, to: string, data: string, from: string) => {
    try { await provider.call('eth_call', [{ from, to, data }, 'latest']); return true; }
    catch (error) { if (error instanceof RpcError && error.reverted) return false; throw error; }
  };
  const view = (to: string, data: string, what = 'чтение контракта ' + label(to)) => both(p => call(p, to, data), what);
  const code = (address: string) => both(p => p.code(address), 'код по адресу ' + label(address));
  const coins = (owner: string) => both(p => p.tokenBalance(usdc, owner), 'остаток USDC ' + label(owner));
  const eth = (owner: string) => both(p => p.balance(owner), 'остаток ETH ' + label(owner));

  const signers: Partial<Record<'operator' | 'treasury', GasSigner>> = {};
  const send = async (role: 'operator' | 'treasury', tx: SendTx, action: SafeSetupAction, what: string) => {
    const signer = signers[role] ??= keys[role]();
    if (signer.address !== w[role]) throw new Error('Изменился адрес ' + (role === 'operator' ? 'оператора' : 'кошелька казино') + '. Отправка остановлена.');
    const retry = journal?.retry;
    if (retry && (retry.action !== action || retry.from !== signer.address)) {
      throw new Error('В журнале подготовки Safe ждёт другая транзакция: ' + retry.hash + '. Проверь её и повтори запуск. Ничего не отправлено.');
    }
    const receipt = await sendAndWait(rpc, preset.chainId, signer, tx, action, journal ? {
      retry,
      // OP Stack charges the L1 data fee on top of EVM gas; the sender must hold both and the value before anything is signed.
      async beforeSign(gas, size) {
        // The larger of the two estimates; read again while a provider fails or answers something else than one word.
        let fee: bigint | null = null;
        for (let i = 0; i < READ_RETRY.attempts && fee === null; i++) {
          if (i) await pause();
          try {
            const fees = await Promise.all([rpc.primary, rpc.secondary].map(async provider =>
              String(await provider.call<string>('eth_call', [{ to: GAS_PRICE_ORACLE, data: l1FeeCall(size + 8) }, 'latest']))));
            if (fees.every(value => /^0x[0-9a-f]{64}$/i.test(value))) fee = fees.map(value => BigInt(value)).reduce((a, b) => a > b ? a : b);
          } catch (error) { if (!(error instanceof RpcError)) throw error; }
        }
        if (fee === null) throw new Error('Не удалось проверить комиссию за данные в Base Sepolia: провайдеры не ответили. Ничего не подписано, повтори позже.');
        const need = gas + fee + (tx.value ?? 0n), has = await eth(signer.address);
        if (has < need) {
          throw new Error(`У ${role === 'operator' ? 'оператора' : 'кошелька казино'} ${label(signer.address)} ${formatEth(has)} ETH, на эту транзакцию `
            + `(${what}) нужно до ${formatEth(need)} ETH. Пополни его из крана Base Sepolia и запусти подготовку снова.`);
        }
      },
      beforeSend: (hash, created, terms) => journal.begin(action, tx.to, hash, created, terms, signer.address),
      refused: hash => journal.refused(rpc, hash),
    } : undefined);
    await journal?.confirm(rpc, true);
    console.log(`${what}: транзакция ${receipt.hash}, блок ${receipt.block}.`);
    return receipt;
  };

  // 1. Safe 1.5.0 at its canonical addresses: exactly the package's code at both providers, or deployed through the singleton factory.
  for (const contract of [release.singleton, release.proxyFactory, release.fallbackHandler]) {
    const found = await code(contract.address);
    if (found === contract.code) { console.log(`${contract.name} Safe ${SAFE_VERSION} уже есть: ${label(contract.address)}.`); continue; }
    if (found !== '0x') {
      throw new Error(`По адресу ${contract.name} Safe ${SAFE_VERSION} ${label(contract.address)} в сети ${preset.name} другой код, не сборка `
        + `пакета @safe-global/safe-smart-account ${SAFE_VERSION}. Такой Safe не используется. Настройки Safe не записаны.`);
    }
    await singletonFactoryReady(contract);
    await send('operator', { to: SINGLETON_FACTORY, data: singletonFactoryCall(contract) }, 'safe-contract', `${contract.name} Safe ${SAFE_VERSION} развёрнут`);
    const deployed = await settled(() => code(contract.address), value => value === contract.code);
    if (deployed === '0x') throw notYet(`код ${contract.name} по адресу ${label(contract.address)}`);
    if (deployed !== contract.code) {
      throw new Error(`По адресу ${contract.name} ${label(contract.address)} после развёртывания не код пакета Safe ${SAFE_VERSION}. Настройки Safe не записаны.`);
    }
  }
  /** The singleton factory deploys exactly this contract at its canonical address: code there and a simulated call answering the address. */
  async function singletonFactoryReady(contract: SafeContract) {
    const missing = `В сети ${preset.name} нет ${contract.name} Safe ${SAFE_VERSION} (${label(contract.address)}) и нет фабрики Safe singleton factory `
      + `${label(SINGLETON_FACTORY)}, через которую он разворачивается по тем же адресам. Safe по другим адресам скрипт не разворачивает. `
      + 'Настройки Safe не записаны.';
    if (await code(SINGLETON_FACTORY) === '0x') throw new Error(missing);
    const answer = await both(p => call(p, SINGLETON_FACTORY, singletonFactoryCall(contract), w.operator), 'проверка фабрики Safe singleton factory');
    if (answer !== contract.address) {
      throw new Error(`Фабрика Safe singleton factory ${label(SINGLETON_FACTORY)} не разворачивает ${contract.name} по адресу ${label(contract.address)}. `
        + 'Настройки Safe не записаны.');
    }
  }

  // 2. The Safe: the test owner alone, threshold 1, the fallback handler; its address is fixed by them and the saved salt nonce.
  const saltNonce = previous && previous.owner === w.owner ? BigInt(previous.saltNonce) : SAFE_SALT_NONCE;
  const initializer = safeSetupCall([w.owner], 1, release.fallbackHandler.address);
  const safe = safeProxyAddress(release, initializer, saltNonce);
  if (journal && previous && previous.safe !== safe) throw new Error(`Сохранённый Safe ${label(previous.safe)} не совпадает с расчётным. Ничего не сделано.`);
  let safeCode = await code(safe);
  if (safeCode === '0x') {
    await send('operator', { to: release.proxyFactory.address, data: createProxyCall(release.singleton.address, initializer, saltNonce) }, 'safe',
      `Safe ${label(safe)} создан`);
    safeCode = await settled(() => code(safe), value => value === release.proxy.code);
    if (safeCode === '0x') throw notYet(`Safe ${label(safe)}`);
  } else console.log(`Safe уже создан: ${label(safe)}.`);
  if (safeCode !== release.proxy.code) throw new Error(`По адресу Safe ${label(safe)} не прокси Safe ${SAFE_VERSION}. Настройки Safe не записаны.`);
  const singleton = addressAnswer(await view(safe, SAFE_VIEWS.masterCopy)), version = await view(safe, SAFE_VIEWS.version);
  const handler = addressAnswer(await view(safe, storageCall(FALLBACK_HANDLER_SLOT)).then(answer => '0x' + answer.slice(2 + 128)));
  if (singleton !== release.singleton.address || version !== '0x' + word(32n) + word(5n) + Buffer.from(SAFE_VERSION).toString('hex').padEnd(64, '0')
      || handler !== release.fallbackHandler.address) {
    throw new Error(`Safe ${label(safe)} не SafeL2 ${SAFE_VERSION} с обработчиком CompatibilityFallbackHandler. Настройки Safe не записаны.`);
  }

  /** A Safe transaction of the owner key: the Safe's own hash, checked against ours, signed by the owner key and sent by the operator. */
  const execSafe = async (to: string, data: string, action: SafeSetupAction, what: string) => {
    if (await view(safe, SAFE_VIEWS.isOwner + word(w.owner)) !== '0x' + word(1n) || BigInt(await view(safe, SAFE_VIEWS.threshold)) !== 1n) {
      throw new Error(`Тестовый ключ владельца больше не подписывает Safe ${label(safe)} один (владельцы или порог изменены). ${what} делает владелец `
        + 'в приложении Safe. Настройки Safe не записаны.');
    }
    const nonce = BigInt(await view(safe, SAFE_VIEWS.nonce));
    const hash = safeTransactionHash(SAFE_CHAIN_ID, safe, to, data, nonce);
    if (await view(safe, transactionHashCall(to, data, nonce)) !== hash) throw new Error('Хеш транзакции Safe не совпал с расчётным. Ничего не подписано.');
    const owner = keys.owner();
    if (owner.address !== w.owner) throw new Error('Изменился адрес владельца Safe. Отправка остановлена.');
    return send('operator', { to: safe, data: signedExecCall(to, data, owner.sign(Buffer.from(hash.slice(2), 'hex'))) }, action, what);
  };

  // 3. The payout module v2: the Safe, the test USDC, the payout key, the delay and the test limits in its code and storage.
  const knownModule = journal?.contract('module') ?? (previous?.safe === safe ? previous.module : undefined);
  const moduleFits = async (address: string) => moduleMatches(await code(address), safe, usdc, BigInt(SAFE_DELAY), true);
  // On Base Sepolia a saved module is confirmed patiently (a provider may be behind); the local chain redeploys a missing one.
  let module = knownModule && (journal ? moduleMatches(await settled(() => code(knownModule), value => moduleMatches(value, safe, usdc, BigInt(SAFE_DELAY), true)),
    safe, usdc, BigInt(SAFE_DELAY), true) : await moduleFits(knownModule)) ? knownModule : '';
  if (journal && knownModule && !module) {
    throw new Error(`Не удалось подтвердить у обоих провайдеров код сохранённого модуля вывода ${label(knownModule)} для Safe ${label(safe)}. `
      + 'Ничего не отправлено.');
  }
  if (module) console.log(`Модуль вывода уже развёрнут: ${label(module)}.`);
  else {
    const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as {
      contracts: Record<string, { bytecode: string }> };
    const data = artifacts.contracts.RoyalSafePayoutModule.bytecode + word(safe) + word(usdc) + word(w.payer) + word(BigInt(SAFE_DELAY))
      + limitWords(SAFE_TEST_LIMITS);
    const receipt = await send('operator', { to: null, data }, 'module', 'Модуль вывода развёрнут');
    module = receipt.contractAddress!;
    const deployed = await settled(() => code(module), value => moduleMatches(value, safe, usdc, BigInt(SAFE_DELAY), true));
    if (deployed === '0x') throw notYet(`код модуля вывода ${label(module)}`);
    if (!moduleMatches(deployed, safe, usdc, BigInt(SAFE_DELAY), true)) throw new Error(`По адресу нового модуля ${label(module)} не код модуля версии 2 для этого Safe. Настройки Safe не записаны.`);
    console.log(`Модуль вывода: ${label(module)}, задержка ${SAFE_DELAY} с, тестовые лимиты.`);
  }
  // The limits of the module, new or reused: the settings written below repeat them, so a module with other limits is not taken.
  const limits = await view(module, MODULE_SELECTORS.limits);
  let fits = false;
  try { fits = sameLimits(readSafeLimits(limits), SAFE_TEST_LIMITS); } catch { /* not the limits of a module: no fit */ }
  if (!fits) {
    throw new Error(`Лимиты модуля вывода ${label(module)} не совпадают с тестовыми лимитами (docs/crypto-gateway.md, «Лимиты тестового Safe»). `
      + 'Настройки Safe не записаны.');
  }
  // A payout key changed since the module was deployed (Turnkey settings added or changed): the Safe names it at once (setPayer).
  if (addressAnswer(await view(module, MODULE_SELECTORS.payer)) !== w.payer) {
    await execSafe(module, setPayerCall(w.payer), 'payer', `Плательщиком модуля назначен ключ выводов ${label(w.payer)} (транзакция Safe setPayer)`);
    if (addressAnswer(await settled(() => view(module, MODULE_SELECTORS.payer), answer => addressAnswer(answer) === w.payer)) !== w.payer) {
      throw notYet(`нового плательщика модуля ${label(w.payer)}`);
    }
  }

  // 4. The module enabled in the Safe.
  const enabled = async () => boolAnswer(await view(safe, SAFE_VIEWS.isModuleEnabled + word(module)));
  if (await enabled() !== true) {
    await execSafe(safe, selector('enableModule(address)') + word(module), 'enable', 'Модуль вывода включён в Safe (транзакция Safe enableModule)');
    if (await settled(enabled, value => value === true) !== true) throw notYet('модуль вывода включённым в Safe');
  } else console.log('Модуль вывода уже включён в Safe.');

  // 5. A deposit factory whose treasury is the Safe and whose sweeper is the gas payer; the factory of the ordinary settings stays.
  const owners = { treasury: safe, gasPayer: w.gasPayer };
  /** factoryState at both providers, read again while they differ (null) or fail: what a factory just deployed must show. */
  const factoryOurs = (address: string) => settled(() => factoryState(rpc, address, owners).catch(error => {
    if (error instanceof RpcError) return null;
    throw error;
  }), state => state === 'ours');
  const knownFactory = journal?.contract('safe-factory') ?? (previous?.safe === safe ? previous.factory : undefined);
  // On Base Sepolia a saved factory is confirmed patiently; the local chain has one node behind both ports and redeploys a missing one.
  let factory = knownFactory && (journal ? await factoryOurs(knownFactory) : await factoryState(rpc, knownFactory, owners)) === 'ours' ? knownFactory : '';
  if (journal && knownFactory && !factory) {
    throw new Error(`Не удалось подтвердить у обоих провайдеров код сохранённой фабрики адресов Safe ${label(knownFactory)} и её сборщика. Ничего не отправлено.`);
  }
  if (factory) console.log(`Фабрика адресов для Safe уже развёрнута: ${label(factory)}.`);
  else {
    const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as {
      contracts: Record<string, { bytecode: string }> };
    const receipt = await send('operator', { to: null, data: artifacts.contracts.RoyalDepositFactory.bytecode + word(safe) + word(w.gasPayer) },
      'safe-factory', 'Фабрика адресов для Safe развёрнута');
    factory = receipt.contractAddress!;
    if (await factoryOurs(factory) !== 'ours') {
      throw new Error('Провайдеры не подтвердили одинаково код новой фабрики, Safe в ней и адрес оплаты сбора (один из них может отставать). '
        + 'Повтори подготовку позже. Настройки Safe не записаны.');
    }
    console.log(`Фабрика адресов для Safe: ${label(factory)} (сбор в Safe, сборщик ${label(w.gasPayer)}).`);
  }

  // 6. Test USDC in the Safe: everything of the casino wallet, then a mint of what is missing up to 2 000 if the wallet is empty.
  const held = await coins(w.treasury);
  if (held > 0n) {
    // Its gas: with a separate payout key the network setup gives the casino wallet no test ETH, and it may hold the coins of a setup cut
    // off before its ETH.
    const has = await eth(w.treasury);
    if (has < TREASURY_KEEP) {
      await send('operator', { to: w.treasury, value: TREASURY_KEEP - has, ...(await code(w.treasury) === '0x' ? { gas: 21_000n } : {}) }, 'treasury-fund',
        `Отправлено ${formatEth(TREASURY_KEEP - has)} ETH кошельку казино (газ перевода USDC в Safe)`);
      if (await settled(() => eth(w.treasury), value => value >= TREASURY_KEEP) < TREASURY_KEEP) throw notYet('газ кошелька казино');
    }
    await send('treasury', { to: usdc, data: transferCall(safe, held) }, 'usdc', `${formatCoins(held, 6)} тестовых USDC кошелька казино переведены в Safe`);
    if (await settled(() => coins(w.treasury), value => value === 0n) !== 0n) throw notYet('перевод тестовых USDC кошелька казино в Safe');
  }
  let inSafe = await coins(safe);
  if (inSafe < SAFE_COINS) {
    if (await coins(w.treasury) !== 0n) throw new Error('У кошелька казино остались тестовые USDC. Повтори подготовку.');
    const mint = mintCall(safe, SAFE_COINS - inSafe);
    // The test token mints to anyone who asks; a token that refuses (the simulated call reverts) is not minted to.
    if (!await both(p => accepts(p, usdc, mint, w.operator), 'проверка выпуска тестового USDC')) {
      throw new Error(`Тестовый USDC ${label(usdc)} не выпускает монеты оператору, а в Safe ${formatCoins(inSafe, 6)} из ${formatCoins(SAFE_COINS, 6)}. `
        + 'Переведи тестовые USDC в Safe и повтори. Настройки Safe не записаны.');
    }
    await send('operator', { to: usdc, data: mint }, 'safe-mint', `Выпущено ${formatCoins(SAFE_COINS - inSafe, 6)} тестовых USDC в Safe`);
    inSafe = await settled(() => coins(safe), value => value >= SAFE_COINS);
    if (inSafe < SAFE_COINS) throw notYet('выпуск тестовых USDC в Safe');
  }
  console.log(`В Safe ${formatCoins(inSafe, 6)} тестовых USDC.`);

  // 7. Test ETH for a separate payout key: from the casino wallet, which sends nothing more in Safe mode then (it keeps only the gas of this
  // transfer), or from the operator.
  const separatePayer = w.payer !== w.treasury;
  if (separatePayer) {
    const has = await eth(w.payer);
    if (has < PAYER_TARGET) {
      const need = PAYER_TARGET - has, plain = await code(w.payer) === '0x';
      const source = await eth(w.treasury) >= need + TREASURY_KEEP ? 'treasury' : 'operator';
      const short = source === 'operator' ? need + OPERATOR_KEEP - await eth(w.operator) : 0n;
      if (short > 0n) {
        throw new Error(`Ключу выводов ${label(w.payer)} нужно ${formatEth(need)} ETH на газ, а у оператора ${label(w.operator)} не хватает: пополни его `
          + `не меньше чем на ${formatEth(short)} ETH из крана Base Sepolia и запусти подготовку снова.`);
      }
      await send(source, { to: w.payer, value: need, ...(plain ? { gas: 21_000n } : {}) }, 'payer-fund',
        `Отправлено ${formatEth(need)} ETH ключу выводов от ${source === 'treasury' ? 'кошелька казино' : 'оператора'}`);
      if (await settled(() => eth(w.payer), value => value >= PAYER_TARGET) < PAYER_TARGET) throw notYet('газ ключа выводов');
    }
  }

  // Without a separate payout key the casino wallet pays the module's calls: on Base Sepolia it gets back to its own target of the network
  // setup (testnet-setup.ts), so the next run of that setup has nothing to send. With Turnkey it sends nothing and gets nothing.
  if (chain !== 'local' && !separatePayer && await eth(w.treasury) < NATIVE_TARGET) {
    const need = NATIVE_TARGET - await eth(w.treasury);
    const short = need + OPERATOR_KEEP - await eth(w.operator);
    if (short > 0n) {
      throw new Error(`Кошельку казино ${label(w.treasury)} нужно ${formatEth(need)} ETH на газ, а у оператора ${label(w.operator)} не хватает: пополни `
        + `его не меньше чем на ${formatEth(short)} ETH из крана Base Sepolia и запусти подготовку снова.`);
    }
    await send('operator', { to: w.treasury, value: need, ...(await code(w.treasury) === '0x' ? { gas: 21_000n } : {}) }, 'treasury-fund',
      `Отправлено ${formatEth(need)} ETH кошельку казино (газ выплат)`);
  }

  // 8. The gateway's own full Safe check, the factory and the Safe as the sweeps see them, the money and the gas; then the settings.
  if (journal?.retry) throw new Error('В журнале подготовки Safe осталась непроверенная транзакция: ' + journal.retry.hash);
  // Read again while it fails: the last transaction may not be visible yet at a provider that answers the old state alike with the other.
  const cause = await settled(() => safeCheckCause({ code, call: (to, data) => view(to, data) },
    { module, safe, token: usdc, delay: SAFE_DELAY, sender: w.payer, casinoDay: SAFE_TEST_LIMITS.casinoDay, test: true }, true), value => value === null);
  if (cause) {
    throw new Error(`Проверка Safe, как её делает шлюз, не прошла (${cause}): ${CHAIN_PAYOUT_SAFE_TEXT[cause].title} Если провайдер только отстаёт, `
      + 'повтори подготовку позже. Настройки Safe не записаны.');
  }
  if (await factoryOurs(factory) !== 'ours') throw new Error('Фабрика адресов для Safe не прошла проверку шлюза. Настройки Safe не записаны.');
  // The casino wallet check of the network setup; its disagreement of the two providers is read again like every other read here.
  const kind = await settled(() => treasuryKind(rpc, safe, preset.name).catch(error => {
    if (error instanceof RpcError || (error instanceof Error && error.message.startsWith('Провайдеры по-разному описывают'))) return null;
    throw error;
  }), value => value === 'safe');
  if (kind !== 'safe') {
    throw new Error(kind === null ? 'Провайдеры не ответили одинаково на проверку Safe как кошелька казино. Повтори подготовку позже. Настройки Safe не записаны.'
      : `Safe не прошёл проверку кошелька казино (${kind}). Настройки Safe не записаны.`);
  }
  if (await coins(safe) < SAFE_COINS) throw new Error('В Safe меньше 2 000 тестовых USDC. Настройки Safe не записаны.');
  if (await eth(w.payer) < PAYER_TARGET) throw new Error(`У ключа выводов меньше ${formatEth(PAYER_TARGET)} ETH. Настройки Safe не записаны.`);
  console.log('Проверка шлюза прошла у обоих провайдеров: модуль версии 2 для этого Safe, этой USDC и задержки, модуль включён, плательщик это '
    + 'ключ выводов, он не владелец Safe, пауза снята; фабрика адресов собирает в Safe.');

  const deployment: SafeDeployment = { chain, chainId: SAFE_CHAIN_ID, safeVersion: SAFE_VERSION, singletonFactory: SINGLETON_FACTORY,
    contracts: { singleton: release.singleton.address, singletonName: 'SafeL2', proxyFactory: release.proxyFactory.address,
      fallbackHandler: release.fallbackHandler.address },
    operator: w.operator, treasury: w.treasury, gasPayer: w.gasPayer, owner: w.owner, threshold: 1, saltNonce: String(saltNonce), safe,
    payer: w.payer, payerKey: turnkey ? 'turnkey' : 'casino-wallet-key', module, delay: SAFE_DELAY,
    limits: Object.fromEntries(Object.entries(SAFE_TEST_LIMITS).map(([k, v]) => [k, String(v)])) as SafeDeployment['limits'],
    factory, usdc, updatedAt: new Date().toISOString() };
  const settings = safeNetworkSettings(chain, base, deployment, turnkey);
  // The settings start the payment service as they are: read back with the gateway's own reader before they are written.
  const env = 'CHAIN_GATEWAY_RPC_' + preset.network.toUpperCase().replace(/-/g, '_');
  const parsed = chainGatewayConfig({ CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'safe-networks.json',
    [env + '_PRIMARY']: 'https://primary.invalid', [env + '_SECONDARY']: 'https://secondary.invalid' }, () => JSON.stringify(settings));
  const [network] = parsed.networks;
  if (!network?.payout?.safe || network.payoutError || network.payout.safe.module !== module || network.payout.treasury !== safe) {
    throw new Error('Настройки режима Safe не прошли проверку шлюза: ' + (network?.payoutError ?? 'нет блока payout.safe') + '. Настройки Safe не записаны.');
  }
  writePrivateJson(safeDeploymentFile(chain, directory), deployment);
  writePrivateJson(safeNetworksFile(chain, directory), settings);
  console.log(`Настройки режима Safe записаны: ${safeNetworksFile(chain, directory)} (тестовые лимиты, не для боя).`);
  console.log(`Развёртывание Safe: ${safeDeploymentFile(chain, directory)}.`);
  console.log(`Safe ${label(safe)}, модуль вывода ${label(module)}, фабрика адресов ${label(factory)}, ключ выводов ${label(w.payer)}.`);
  if (turnkey) {
    console.log(`Политика Turnkey должна разрешать ключу выводов ${label(w.payer)} вызовы pay и pause модуля ${label(module)} и пустой перевод самому себе `
      + '(docs/crypto-gateway.md, «Политика Turnkey в режиме Safe»). Проверка политики: CHAIN_GATEWAY_CONFIG_FILE=' + safeNetworksFile(chain, directory)
      + ' TURNKEY_API_KEY_FILE=' + turnkeyApiKeyFile(directory) + ' node --import tsx scripts/crypto-gateway/turnkey-check.ts ' + SAFE_CHAIN_ID);
  }
  return deployment;
}

/**
 * The network file of the payment service in Safe mode (CHAIN_GATEWAY_CONFIG_FILE). TEST values for this test network, not a proposal for
 * production: the payout block keeps the limits of the ordinary test settings (equal to the module's test limits), the Safe is the
 * treasury of payouts and sweeps, the owner approves every payout. USDT stays for deposits only: Safe mode pays out exactly one USDC.
 */
export function safeNetworkSettings(chain: ChainName, base: Deployment, d: SafeDeployment, turnkey: ChainTurnkeySettings | null) {
  const preset = CHAINS[chain];
  return {
    comment: 'ТЕСТОВЫЕ ЗНАЧЕНИЯ для тестовой сети ' + preset.name + ' в режиме Safe, записаны scripts/crypto-gateway/safe-setup.ts. Не для боя: '
      + 'лимиты владелец не утверждал.',
    gasPayer: base.gasPayer,
    playerDailyWithdrawals: Number(d.limits.withdrawals),
    mistTrackDailyRequests: 100,
    networks: [{
      id: preset.network, name: preset.name, chainId: preset.chainId, factory: d.factory, blockSeconds: preset.blockSeconds,
      maxBlockRange: preset.maxBlockRange, lookbackSeconds: 3600, dailyRequestBudget: { primary: 100_000, secondary: 100_000 },
      depositRisk: { mode: 'testnet-skip', holdScore: 71 },
      creditAt: 'safe',
      tokens: [
        { symbol: 'USDC', contract: base.tokens.USDC.contract, decimals: 6, blacklist: 'circle' },
        { symbol: 'USDT', contract: base.tokens.USDT.contract, decimals: 6 },
      ],
      sweep: { enabled: true, treasury: d.safe, txType: 'eip1559', l1Fee: 'op-stack', maxFeeGwei: '1', minTipGwei: '0.001', nativeUsd: '5000',
        maxFeeShareBps: 500, batchUsd: 1, maxWaitHours: 1, maxAddresses: 10, lowGasBalance: '0.0005' },
      payout: { enabled: true, treasury: d.safe, minUnits: d.limits.minimum, maxUnits: d.limits.maximum, playerDailyUnits: d.limits.playerDay,
        casinoDailyUnits: d.limits.casinoDay, autoApproveUnits: '0', riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeGwei: '1',
        minTipGwei: '0.001', lowGasBalance: '0.0005', safe: { module: d.module, delay: d.delay } },
    }],
    ...(turnkey ? { turnkey: { organizationId: turnkey.organizationId, userId: turnkey.userId, apiPublicKey: turnkey.apiPublicKey, signWith: turnkey.signWith } } : {}),
  };
}

// The command runs last, once every constant of the module is defined.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  refuseProduction();
  try {
    const argv = process.argv.slice(2);
    await prepareSafeMode(chainArgument(argv), { newFactory: argv.includes('--new-factory') });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Подготовка режима Safe не удалась.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
