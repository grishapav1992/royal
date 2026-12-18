import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checksumAddress, forwarderImplementation, normalizeAddress } from '../../server/chain-gateway/address';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { GAS_PRICE_ORACLE, SWEEPER_SELECTOR, factoryBuild, forwarderMatches, l1FeeCall, sweeperAnswer, word } from '../../server/chain-gateway/transaction';
import { SetupJournal, type SetupAction } from './testnet-journal';
import { compileGatewayContracts } from './compile-contracts.mjs';
import {
  CHAINS, KEY_FILES, TESTNET_DIR, chainArgument, deploymentFile, formatCoins, formatEth, keySigner, mintCall, networksFile, providers, readDeployment,
  refuseProduction, sendAndWait, testWallets, UsageError, writePrivateJson, type ChainName, type Deployment, type SendTx,
} from './testnet';

// Prepares a test network for the gateway, again and again without harm:
//   node --import tsx scripts/crypto-gateway/testnet-setup.ts --chain local          the local demo chain (dev-chain.ts must run)
//   node --import tsx scripts/crypto-gateway/testnet-setup.ts --chain base-sepolia   the public Base Sepolia test network
//   ... --chain base-sepolia --new-factory   once, with the owner: replaces a saved factory of the build before 17.12.2026 (its sweep open
//                                            to anyone) with a new one; player deposit addresses of the network change with it
// The operator wallet of ~/.royal-testnet pays for everything: it deploys the address factory (its treasury is the casino wallet, its
// sweeper the gas payer: only those two may sweep) and two
// test tokens (USDC-like with Circle's blacklist view, USDT-like with Tether's), mints test coins to itself and to the casino wallet (so
// payouts have money), and on Base Sepolia sends test ETH to the casino wallet and the gas payer. It then checks the factory code exactly
// as the gateway does and writes the network settings of the payment service to ~/.royal-testnet/<chain>-networks.json, with TEST limits.
// What it deployed is kept in ~/.royal-testnet/<chain>-deployment.json and reused while the chain still holds that code.
// Before anything is sent it checks at both providers that the casino wallet can send calls (treasuryKind): only it can name a new
// sweeper when the gas key is lost, so a wallet that can only receive would leave player money on the deposit addresses for good.

const ETH = 10n ** 18n, USD = 1_000_000n;
/** Test coins the operator (the player's own wallet in the demo) and the casino wallet (payout money) should hold. */
const OPERATOR_COINS = 1_000n * USD, TREASURY_COINS = 2_000n * USD;
/** Test ETH the casino wallet (payout gas) and the gas payer (sweep gas) should hold on Base Sepolia; the local chain gives more. */
export const NATIVE_TARGET = 3n * ETH / 1000n;
/** Gas the operator needs for the deployments and mints, at most; on top of the ETH it sends. */
const OPERATOR_GAS_RESERVE = ETH / 1000n;

/**
 * newFactory: replace a saved factory of the build before 17.12.2026 on Base Sepolia (the local chain replaces any stale one by itself).
 * safe: the Safe mode setup runs next (scripts/crypto-gateway/safe-setup.ts): the payout money lives in the Safe, so no test coins are
 * minted to the casino wallet; whatever it holds moves to the Safe.
 * casinoIdle: in that mode a separate payout key (Turnkey) signs and pays the payouts' gas, so the casino wallet gets no test ETH here (the
 * Safe setup gives it the gas of its USDC transfer if it lacks it); the test ETH of the three wallets (about 0.007 on Base Sepolia) cannot
 * also hold 0.003 for it next to the payout key's.
 */
export async function prepareTestnet(chain: ChainName, rpc: ReturnType<typeof providers>, wallets: ReturnType<typeof testWallets>,
  sign: () => ReturnType<typeof keySigner>, directory: string, options: { newFactory?: boolean; safe?: boolean; casinoIdle?: boolean } = {}) {
  refuseProduction();
  const preset = CHAINS[chain];
  console.log(`Сеть: ${preset.name}. Оператор ${checksumAddress(wallets.operator)}, кошелёк казино ${checksumAddress(wallets.treasury)}, `
    + `оплата комиссий ${checksumAddress(wallets.gasPayer)}.`);
  const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => {
    throw new Error(chain === 'local' ? 'Локальная сеть не отвечает. Сначала запусти: node --import tsx scripts/crypto-gateway/dev-chain.ts'
      : 'Провайдеры Base Sepolia не отвечают. Проверь интернет и повтори позже.');
  });
  if (ids.some(id => id !== preset.chainId)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${preset.chainId}. Ничего не сделано.`);
  // The casino wallet must be able to call the factory (setSweeper, sweep): checked at both providers before any send.
  const treasuryWallet = await treasuryKind(rpc, wallets.treasury, preset.name);

  const previous = readDeployment(chain, directory);
  const journal = chain === 'base-sepolia' ? new SetupJournal(directory, wallets) : null;
  if (previous && journal && (previous.chain !== chain || previous.chainId !== preset.chainId || previous.operator !== wallets.operator ||
      previous.treasury !== wallets.treasury || previous.gasPayer !== wallets.gasPayer)) {
    throw new Error('В сохранённых настройках Base Sepolia другая сеть или другие кошельки.');
  }
  await journal?.confirm(rpc);
  // A new installation needs the full reserve. A resumed installation has already spent some of it.
  const operatorEth = await rpc.primary.balance(wallets.operator);
  const needs = await nativeNeeds(rpc, chain, wallets, !!options.casinoIdle);
  let remaining = needs.reduce((sum, n) => sum + n.amount, 0n);
  const required = remaining + (journal && (journal.started || previous) ? 0n : OPERATOR_GAS_RESERVE);
  if (operatorEth < required) {
    throw new Error(`У оператора ${checksumAddress(wallets.operator)} ${formatEth(operatorEth)} ETH в сети ${preset.name}, нужно не меньше ${formatEth(required)} ETH. `
      + (chain === 'base-sepolia' ? 'Пополни этот адрес из крана Base Sepolia и запусти подготовку снова. Ничего не сделано.'
        : 'Перезапусти локальную сеть (dev-chain.ts): она начинает с монетой у оператора.'));
  }

  const compiled = compileGatewayContracts({ includeTests: true }).contracts as Record<string, { bytecode: string; deployedBytecode: string }>;
  const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as { contracts: Record<string, { bytecode: string }> };
  let operator: ReturnType<typeof sign> | undefined;
  const send = async (tx: SendTx, action: SetupAction) => {
    operator ??= sign();
    if (operator.address !== wallets.operator) throw new Error('Изменился адрес оператора. Отправка остановлена.');
    const receipt = await sendAndWait(rpc, preset.chainId, operator, tx, action, journal ? {
      retry: journal.retry,
      // Preserve the ETH still needed by the two wallets. OP Stack charges the L1 data fee on top of EVM gas.
      async beforeSign(gas, size) {
        const fees = await Promise.all([rpc.primary, rpc.secondary].map(async provider => {
          const value = await provider.call<string>('eth_call', [{ to: GAS_PRICE_ORACLE, data: l1FeeCall(size + 8) }, 'latest']);
          if (!/^0x[0-9a-f]{64}$/i.test(value)) throw new Error('Не удалось проверить комиссию за данные в Base Sepolia.');
          return BigInt(value);
        }));
        const l1 = fees[0] > fees[1] ? fees[0] : fees[1];
        if (await rpc.primary.balance(wallets.operator) < remaining + gas + l1) {
          throw new Error('У оператора не хватает тестовых ETH на переводы и комиссии. Пополни его из крана Base Sepolia.');
        }
      },
      beforeSend: (hash, created, terms) => journal.begin(action, tx.to, hash, created, terms),
      refused: hash => journal.refused(rpc, hash),
    } : undefined);
    await journal?.confirm(rpc, true);
    return receipt;
  };

  // A missing contract on the ephemeral chain is normal after a restart. Public addresses must never silently change: on Base Sepolia a
  // saved factory is replaced only when it is of the build before 17.12.2026 and the owner asked for it (--new-factory).
  const knownFactory = journal?.contract('factory') ?? previous?.factory;
  const known = knownFactory ? await factoryState(rpc, knownFactory, wallets) : null;
  let factory = known === 'ours' ? knownFactory! : '';
  if (journal && knownFactory && !factory) {
    if (known === 'legacy' && !options.newFactory) {
      throw new Error(`Сохранённая фабрика ${checksumAddress(knownFactory)} старой сборки: сбор с неё может запустить кто угодно, и шлюз её не примет. `
        + 'Новую фабрику разворачиваем вместе с владельцем: запусти подготовку с ключом --new-factory. Адреса пополнения игроков в Base Sepolia '
        + 'станут новыми, демо и так запускается с новой базой. Ничего не сделано.');
    }
    if (known === 'sweeper') {
      throw new Error(`В сохранённой фабрике ${checksumAddress(knownFactory)} сбор принимается не от адреса оплаты комиссий ${checksumAddress(wallets.gasPayer)}. `
        + 'Кошелёк казино должен вызвать в фабрике setSweeper с этим адресом. Ничего не сделано.');
    }
    if (known !== 'legacy') throw new Error('Не удалось подтвердить код сохранённой фабрики у обоих провайдеров.');
    console.log(`Сохранённая фабрика ${checksumAddress(knownFactory)} старой сборки, разворачиваю новую по просьбе владельца.`);
  }
  if (factory) console.log(`Фабрика адресов уже развёрнута: ${checksumAddress(factory)}.`);
  else {
    // The constructor takes the casino wallet (treasury) and the sweeper: the gas payer of the gateway settings written below.
    const receipt = await send({ to: null, data: artifacts.contracts.RoyalDepositFactory.bytecode + word(wallets.treasury) + word(wallets.gasPayer) }, 'factory');
    factory = receipt.contractAddress!;
    if (await factoryState(rpc, factory, wallets) !== 'ours') throw new Error('Провайдеры не подтвердили код новой фабрики, логики адресов и адрес оплаты сбора.');
    console.log(`Фабрика адресов развёрнута: ${checksumAddress(factory)} (блок ${receipt.block}).`);
  }
  const tokens = {} as Deployment['tokens'];
  for (const [symbol, contractName, blacklist] of [['USDC', 'TestStableToken', 'circle'], ['USDT', 'TestNoReturnToken', 'usdt']] as const) {
    const known = journal?.contract(symbol) ?? previous?.tokens?.[symbol]?.contract;
    const code = compiled[contractName].deployedBytecode.toLowerCase();
    let contract = known && (await Promise.all([rpc.primary.code(known), rpc.secondary.code(known)])).every(c => c === code) ? known : '';
    if (journal && known && !contract) throw new Error(`Не удалось подтвердить код сохранённой монеты ${symbol} у обоих провайдеров.`);
    if (contract) console.log(`Тестовая монета ${symbol} уже развёрнута: ${checksumAddress(contract)}.`);
    else {
      const receipt = await send({ to: null, data: compiled[contractName].bytecode }, symbol);
      contract = receipt.contractAddress!;
      if (!(await Promise.all([rpc.primary.code(contract), rpc.secondary.code(contract)])).every(c => c === code)) {
        throw new Error('Провайдеры не подтвердили код новой тестовой монеты ' + symbol + '.');
      }
      console.log(`Тестовая монета ${symbol} развёрнута: ${checksumAddress(contract)} (блок ${receipt.block}).`);
    }
    tokens[symbol] = { contract, decimals: 6, blacklist, contractName };
  }
  const deployment: Deployment = { chain, chainId: preset.chainId, operator: wallets.operator, treasury: wallets.treasury, gasPayer: wallets.gasPayer,
    factory, tokens, updatedAt: new Date().toISOString() };

  // Test coins: only what is missing up to the targets, so a second run mints nothing. In Safe mode the payout money is the Safe's.
  const holders = [[wallets.operator, 'оператора', OPERATOR_COINS], [wallets.treasury, 'кошелька казино', TREASURY_COINS]] as const;
  for (const [symbol, token] of Object.entries(tokens)) {
    for (const [owner, label, target] of options.safe ? holders.slice(0, 1) : holders) {
      const balance = await rpc.primary.tokenBalance(token.contract, owner);
      if (journal && balance !== await rpc.secondary.tokenBalance(token.contract, owner)) {
        throw new Error('У провайдеров расходятся остатки ' + symbol + '. Повтори проверку позже.');
      }
      if (balance >= target) { console.log(`У ${label} ${formatCoins(balance, 6)} ${symbol}.`); continue; }
      await send({ to: token.contract, data: mintCall(owner, target - balance) }, 'mint');
      console.log(`Выпущено ${formatCoins(target - balance, 6)} тестовых ${symbol} для ${label}.`);
    }
  }
  // Test ETH for the casino wallet and the gas payer (the local chain starts them with enough).
  for (const { address } of needs) {
    // A wallet may have been topped up while the contracts were deploying.
    const current = await nativeNeeds(rpc, chain, wallets, !!options.casinoIdle);
    remaining = current.reduce((sum, n) => sum + n.amount, 0n);
    const need = current.find(row => row.address === address);
    if (!need) continue;
    // A Safe runs code when it receives the coin, so its transfer is estimated; a plain address takes exactly 21 000 gas.
    const safe = treasuryWallet === 'safe' && need.address === wallets.treasury;
    await send({ to: need.address, value: need.amount, ...(safe ? {} : { gas: 21_000n }) }, 'fund');
    console.log(`Отправлено ${formatEth(need.amount)} ETH: ${need.label}.`);
  }

  if (journal?.retry) throw new Error('В журнале осталась непроверенная транзакция: ' + journal.retry.hash);
  if (await factoryState(rpc, factory, wallets) !== 'ours') {
    throw new Error('Код фабрики у провайдеров не совпал с проверенной сборкой или сбор в ней принимается не от адреса оплаты комиссий. Настройки не записаны.');
  }
  console.log('Код фабрики и логики адресов совпал с проверенной сборкой у обоих провайдеров, кошелёк казино в коде верный, '
    + 'сбор фабрика принимает от адреса оплаты комиссий.');
  writePrivateJson(deploymentFile(chain, directory), deployment);
  writePrivateJson(networksFile(chain, directory), networkSettings(chain, deployment));
  console.log(`Настройки сети записаны: ${networksFile(chain, directory)} (тестовые лимиты, не для боя).`);
  console.log(`Развёртывание: ${deploymentFile(chain, directory)}.`);
}

/** ETH the operator still has to send: Base Sepolia only; the local chain starts every wallet with enough. casinoIdle: see prepareTestnet. */
async function nativeNeeds(rpc: ReturnType<typeof providers>, chain: ChainName, wallets: ReturnType<typeof testWallets>, casinoIdle = false) {
  if (chain === 'local') return [];
  const needs: { address: string; amount: bigint; label: string }[] = [];
  const holders = [[wallets.treasury, 'кошелёк казино (газ выплат)'], [wallets.gasPayer, 'адрес оплаты комиссий сбора']] as const;
  for (const [address, label] of casinoIdle ? holders.slice(1) : holders) {
    const balance = await rpc.primary.balance(address);
    if (balance !== await rpc.secondary.balance(address)) throw new Error('У провайдеров расходятся остатки ETH. Повтори проверку позже.');
    if (balance < NATIVE_TARGET) needs.push({ address, amount: NATIVE_TARGET - balance, label });
  }
  return needs;
}

const selector = (signature: string) => '0x' + Buffer.from(keccak256(new TextEncoder().encode(signature))).toString('hex').slice(0, 8);
/** Answered by the Safe proxy itself from its own storage: the address of the Safe code (singleton) it runs. */
const MASTER_COPY_SELECTOR = selector('masterCopy()');
/** Safe.getThreshold(): owner signatures a Safe transaction needs; zero for a proxy nobody has set up (anyone could still set it up). */
const THRESHOLD_SELECTOR = selector('getThreshold()');
/** An address returned as one ABI word; null for anything else. */
const addressWord = (answer: unknown) => typeof answer === 'string' && /^0x0{24}[0-9a-fA-F]{40}$/.test(answer) ? '0x' + answer.slice(26).toLowerCase() : null;
/**
 * The Safe build the local Safe test deploys (server-tests/chain-gateway/safe-fixture.ts): the proxy's code and the code of the Safe it
 * runs (Safe or SafeL2), from the pinned @safe-global/safe-smart-account. Read only when the casino wallet has code.
 */
function safeBuild() {
  const artifact = createRequire(import.meta.url), base = '@safe-global/safe-smart-account/build/artifacts/contracts/';
  const code = (path: string) => String((artifact(base + path) as { deployedBytecode: string }).deployedBytecode).toLowerCase();
  return { proxy: code('proxies/SafeProxy.sol/SafeProxy.json'), singletons: [code('Safe.sol/Safe.json'), code('SafeL2.sol/SafeL2.json')] };
}

/**
 * What the casino wallet is, at both providers: 'address' without code (a key holds it and can send any call), or 'safe': the proxy of the
 * Safe build above, running that Safe, with at least one owner (a Safe transaction can call the factory). Anything else is refused before
 * any send: a contract that can only receive (or whose calls the script cannot verify) could never send setSweeper or a sweep, so with the
 * gas key lost the money would stay on the player deposit addresses for good (RoyalDepositFactory has no other way out).
 */
export async function treasuryKind(rpc: ReturnType<typeof providers>, treasury: string, network: string): Promise<'address' | 'safe'> {
  const label = checksumAddress(treasury);
  const both = async <T>(read: (provider: ReturnType<typeof providers>['primary']) => Promise<T>) => {
    const answers = await Promise.all([read(rpc.primary), read(rpc.secondary)]);
    if (answers[0] !== answers[1]) throw new Error(`Провайдеры по-разному описывают кошелёк казино ${label}. Повтори подготовку позже. Ничего не сделано.`);
    return answers[0];
  };
  const code = await both(provider => provider.code(treasury));
  if (code === '0x') return 'address';
  const refused = `По адресу кошелька казино ${label} в сети ${network} контракт, но не Safe. Скрипт не может проверить, что такой кошелёк умеет отправлять `
    + 'вызовы фабрике: тогда при потере ключа оплаты комиссий никто не сменит сборщика и деньги останутся на адресах игроков. '
    + 'Укажи кошелёк казино с ключом (адрес без кода) или Safe. Ничего не сделано.';
  const safe = safeBuild();
  if (code !== safe.proxy) throw new Error(refused);
  const singleton = await both(async provider => addressWord(await provider.call<string>('eth_call', [{ to: treasury, data: MASTER_COPY_SELECTOR }, 'latest'])));
  if (!singleton || !safe.singletons.includes(await both(provider => provider.code(singleton)))) throw new Error(refused);
  const threshold = await both(async provider => {
    const answer = await provider.call<string>('eth_call', [{ to: treasury, data: THRESHOLD_SELECTOR }, 'latest']);
    return typeof answer === 'string' && /^0x[0-9a-fA-F]{64}$/.test(answer) ? BigInt(answer) : null;
  });
  if (!threshold) {
    throw new Error(`Safe кошелька казино ${label} не настроен: у него нет владельцев. Настрой Safe или укажи другой кошелёк казино. Ничего не сделано.`);
  }
  return 'safe';
}

/**
 * The gateway's own checks at both providers: 'ours' when the factory and forwarder code are the verified build, with this treasury and
 * the derived logic in place, and the factory's sweeper() is the gas payer; 'sweeper' when only the sweeper differs; 'legacy' when the
 * factory is the build before 17.12.2026 (its sweep open to anyone, no sweeper()); null otherwise.
 */
export async function factoryState(rpc: ReturnType<typeof providers>, factory: string, wallets: Pick<ReturnType<typeof testWallets>, 'treasury' | 'gasPayer'>) {
  const logic = forwarderImplementation(factory);
  const codes = await Promise.all([rpc.primary.code(factory), rpc.secondary.code(factory), rpc.primary.code(logic), rpc.secondary.code(logic)]);
  const builds = codes.slice(0, 2).map(code => factoryBuild(code, factory, wallets.treasury));
  if (builds.every(build => build === 'legacy')) return 'legacy';
  if (!builds.every(build => build === 'current') || !codes.slice(2).every(code => forwarderMatches(code, factory, wallets.treasury))) return null;
  const sweepers = await Promise.all([rpc.primary, rpc.secondary].map(async provider =>
    sweeperAnswer(String(await provider.call<string>('eth_call', [{ to: factory, data: SWEEPER_SELECTOR }, 'latest'])))));
  return sweepers.every(sweeper => sweeper === wallets.gasPayer) ? 'ours' : 'sweeper';
}

/**
 * The network file of the payment service (CHAIN_GATEWAY_CONFIG_FILE). Every limit here is a TEST value for this test network,
 * not a proposal for production: sweeping starts from 1 USD, every payout requires owner approval.
 */
function networkSettings(chain: ChainName, d: Deployment) {
  const preset = CHAINS[chain], treasury = normalizeAddress(d.treasury);
  return {
    comment: 'ТЕСТОВЫЕ ЗНАЧЕНИЯ для тестовой сети ' + preset.name + ', записаны scripts/crypto-gateway/testnet-setup.ts. Не для боя: лимиты владелец не утверждал.',
    gasPayer: d.gasPayer,
    // Payouts per player in 24 hours across every network: one, a test value as well.
    playerDailyWithdrawals: 1,
    // MistTrack requests of the deposit check per UTC day, a test value too: the test chain skips the check (testnet-skip), so none is
    // made; a network switched to misttrack needs the number.
    mistTrackDailyRequests: 100,
    networks: [{
      id: preset.network, name: preset.name, chainId: preset.chainId, factory: d.factory, blockSeconds: preset.blockSeconds,
      maxBlockRange: preset.maxBlockRange, lookbackSeconds: 3600, dailyRequestBudget: { primary: 100_000, secondary: 100_000 },
      // The test chain is not scored by MistTrack: deposits go without the risk check. 71 is the owner's threshold for production.
      depositRisk: { mode: 'testnet-skip', holdScore: 71 },
      // Deposits are credited at the safe block, as the owner decided for Base on 17.12.2026: provisional until their block is final.
      creditAt: 'safe',
      tokens: [
        { symbol: 'USDC', contract: d.tokens.USDC.contract, decimals: 6, blacklist: 'circle' },
        { symbol: 'USDT', contract: d.tokens.USDT.contract, decimals: 6, blacklist: 'usdt' },
      ],
      sweep: { enabled: true, treasury, txType: 'eip1559', l1Fee: 'op-stack', maxFeeGwei: '1', minTipGwei: '0.001', nativeUsd: '5000',
        maxFeeShareBps: 500, batchUsd: 1, maxWaitHours: 1, maxAddresses: 10, lowGasBalance: '0.0005' },
      payout: { enabled: true, treasury, minUnits: '1000000', maxUnits: '500000000', playerDailyUnits: '1000000000', casinoDailyUnits: '5000000000',
        autoApproveUnits: '0', riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeGwei: '1', minTipGwei: '0.001', lowGasBalance: '0.0005' },
    }],
  };
}

// The command runs last, once every constant of the module is defined.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  refuseProduction();
  try {
    const chain = chainArgument(process.argv.slice(2));
    if (process.argv.includes('--safe')) {
      throw new UsageError('Режим Safe готовит node --import tsx scripts/crypto-gateway/safe-setup.ts --chain ' + chain + ': он делает и эту подготовку. Ничего не сделано.');
    }
    await prepareTestnet(chain, providers(chain), testWallets(), () => keySigner(KEY_FILES.operator), TESTNET_DIR,
      { newFactory: process.argv.includes('--new-factory') });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Подготовка не удалась.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
