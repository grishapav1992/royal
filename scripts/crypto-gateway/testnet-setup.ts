import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checksumAddress, forwarderImplementation, normalizeAddress } from '../../server/chain-gateway/address';
import { FACTORY_CODE_HASH, FACTORY_IMMUTABLES, FORWARDER_CODE_HASH, FORWARDER_IMMUTABLES, GAS_PRICE_ORACLE, codeMatches, l1FeeCall, word } from '../../server/chain-gateway/transaction';
import { SetupJournal, type SetupAction } from './testnet-journal';
import { compileGatewayContracts } from './compile-contracts.mjs';
import {
  CHAINS, KEY_FILES, TESTNET_DIR, chainArgument, deploymentFile, formatCoins, formatEth, keySigner, mintCall, networksFile, providers, readDeployment,
  refuseProduction, sendAndWait, testWallets, UsageError, writePrivateJson, type ChainName, type Deployment, type SendTx,
} from './testnet';

// Prepares a test network for the gateway, again and again without harm:
//   node --import tsx scripts/crypto-gateway/testnet-setup.ts --chain local          the local demo chain (dev-chain.ts must run)
//   node --import tsx scripts/crypto-gateway/testnet-setup.ts --chain base-sepolia   the public Base Sepolia test network
// The operator wallet of ~/.royal-testnet pays for everything: it deploys the address factory (its treasury is the casino wallet) and two
// test tokens (USDC-like with Circle's blacklist view, USDT-like with Tether's), mints test coins to itself and to the casino wallet (so
// payouts have money), and on Base Sepolia sends test ETH to the casino wallet and the gas payer. It then checks the factory code exactly
// as the gateway does and writes the network settings of the payment service to ~/.royal-testnet/<chain>-networks.json, with TEST limits.
// What it deployed is kept in ~/.royal-testnet/<chain>-deployment.json and reused while the chain still holds that code.

const ETH = 10n ** 18n, USD = 1_000_000n;
/** Test coins the operator (the player's own wallet in the demo) and the casino wallet (payout money) should hold. */
const OPERATOR_COINS = 1_000n * USD, TREASURY_COINS = 2_000n * USD;
/** Test ETH the casino wallet (payout gas) and the gas payer (sweep gas) should hold on Base Sepolia; the local chain gives more. */
const NATIVE_TARGET = 3n * ETH / 1000n;
/** Gas the operator needs for the deployments and mints, at most; on top of the ETH it sends. */
const OPERATOR_GAS_RESERVE = ETH / 1000n;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  refuseProduction();
  try {
    const chain = chainArgument(process.argv.slice(2));
    await prepareTestnet(chain, providers(chain), testWallets(), () => keySigner(KEY_FILES.operator), TESTNET_DIR);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Подготовка не удалась.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}

export async function prepareTestnet(chain: ChainName, rpc: ReturnType<typeof providers>, wallets: ReturnType<typeof testWallets>,
  sign: () => ReturnType<typeof keySigner>, directory: string) {
  refuseProduction();
  const preset = CHAINS[chain];
  console.log(`Сеть: ${preset.name}. Оператор ${checksumAddress(wallets.operator)}, кошелёк казино ${checksumAddress(wallets.treasury)}, `
    + `оплата комиссий ${checksumAddress(wallets.gasPayer)}.`);
  const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => {
    throw new Error(chain === 'local' ? 'Локальная сеть не отвечает. Сначала запусти: node --import tsx scripts/crypto-gateway/dev-chain.ts'
      : 'Провайдеры Base Sepolia не отвечают. Проверь интернет и повтори позже.');
  });
  if (ids.some(id => id !== preset.chainId)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${preset.chainId}. Ничего не сделано.`);

  const previous = readDeployment(chain, directory);
  const journal = chain === 'base-sepolia' ? new SetupJournal(directory, wallets) : null;
  if (previous && journal && (previous.chain !== chain || previous.chainId !== preset.chainId || previous.operator !== wallets.operator ||
      previous.treasury !== wallets.treasury || previous.gasPayer !== wallets.gasPayer)) {
    throw new Error('В сохранённых настройках Base Sepolia другая сеть или другие кошельки.');
  }
  await journal?.confirm(rpc);
  // A new installation needs the full reserve. A resumed installation has already spent some of it.
  const operatorEth = await rpc.primary.balance(wallets.operator);
  const needs = await nativeNeeds(rpc, chain, wallets);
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
    const receipt = await sendAndWait(rpc.primary, preset.chainId, operator, tx, action, journal ? {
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
    } : undefined);
    await journal?.confirm(rpc, true);
    return receipt;
  };

  // A missing contract on the ephemeral chain is normal after a restart. Public addresses must never silently change.
  const knownFactory = journal?.contract('factory') ?? previous?.factory;
  let factory = knownFactory && await factoryMatches(rpc, knownFactory, wallets.treasury) ? knownFactory : '';
  if (journal && knownFactory && !factory) throw new Error('Не удалось подтвердить код сохранённой фабрики у обоих провайдеров.');
  if (factory) console.log(`Фабрика адресов уже развёрнута: ${checksumAddress(factory)}.`);
  else {
    const receipt = await send({ to: null, data: artifacts.contracts.RoyalDepositFactory.bytecode + word(wallets.treasury) }, 'factory');
    factory = receipt.contractAddress!;
    if (!await factoryMatches(rpc, factory, wallets.treasury)) throw new Error('Провайдеры не подтвердили код новой фабрики и логики адресов.');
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

  // Test coins: only what is missing up to the targets, so a second run mints nothing.
  for (const [symbol, token] of Object.entries(tokens)) {
    for (const [owner, label, target] of [[wallets.operator, 'оператора', OPERATOR_COINS], [wallets.treasury, 'кошелька казино', TREASURY_COINS]] as const) {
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
    const current = await nativeNeeds(rpc, chain, wallets);
    remaining = current.reduce((sum, n) => sum + n.amount, 0n);
    const need = current.find(row => row.address === address);
    if (!need) continue;
    await send({ to: need.address, value: need.amount, gas: 21_000n }, 'fund');
    console.log(`Отправлено ${formatEth(need.amount)} ETH: ${need.label}.`);
  }

  if (journal?.retry) throw new Error('В журнале осталась непроверенная транзакция: ' + journal.retry.hash);
  if (!await factoryMatches(rpc, factory, wallets.treasury)) throw new Error('Код фабрики у провайдеров не совпал с проверенной сборкой. Настройки не записаны.');
  console.log('Код фабрики и логики адресов совпал с проверенной сборкой у обоих провайдеров, кошелёк казино в коде верный.');
  writePrivateJson(deploymentFile(chain, directory), deployment);
  writePrivateJson(networksFile(chain, directory), networkSettings(chain, deployment));
  console.log(`Настройки сети записаны: ${networksFile(chain, directory)} (тестовые лимиты, не для боя).`);
  console.log(`Развёртывание: ${deploymentFile(chain, directory)}.`);
}

/** ETH the operator still has to send: Base Sepolia only; the local chain starts every wallet with enough. */
async function nativeNeeds(rpc: ReturnType<typeof providers>, chain: ChainName, wallets: ReturnType<typeof testWallets>) {
  if (chain === 'local') return [];
  const needs: { address: string; amount: bigint; label: string }[] = [];
  for (const [address, label] of [[wallets.treasury, 'кошелёк казино (газ выплат)'], [wallets.gasPayer, 'адрес оплаты комиссий сбора']] as const) {
    const balance = await rpc.primary.balance(address);
    if (balance !== await rpc.secondary.balance(address)) throw new Error('У провайдеров расходятся остатки ETH. Повтори проверку позже.');
    if (balance < NATIVE_TARGET) needs.push({ address, amount: NATIVE_TARGET - balance, label });
  }
  return needs;
}

/** The gateway's own check: factory and forwarder code are the verified build, with this treasury and the derived logic in place. */
async function factoryMatches(rpc: ReturnType<typeof providers>, factory: string, treasury: string) {
  const logic = forwarderImplementation(factory), t = word(treasury);
  const codes = await Promise.all([rpc.primary.code(factory), rpc.secondary.code(factory), rpc.primary.code(logic), rpc.secondary.code(logic)]);
  const ours = [{ word: word(logic), offsets: FACTORY_IMMUTABLES.implementation }, { word: t, offsets: FACTORY_IMMUTABLES.treasury }];
  return codes.slice(0, 2).every(code => code.length > 2 && codeMatches(code, FACTORY_CODE_HASH, ours))
    && codes.slice(2).every(code => code.length > 2 && codeMatches(code, FORWARDER_CODE_HASH, [{ word: t, offsets: FORWARDER_IMMUTABLES.treasury }]));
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
