import { readFileSync } from 'node:fs';
import { checksumAddress, forwarderImplementation, normalizeAddress } from '../../server/chain-gateway/address';
import { FACTORY_CODE_HASH, FACTORY_IMMUTABLES, FORWARDER_CODE_HASH, FORWARDER_IMMUTABLES, codeMatches, word } from '../../server/chain-gateway/transaction';
import { compileGatewayContracts } from './compile-contracts.mjs';
import {
  CHAINS, KEY_FILES, chainArgument, deploymentFile, formatCoins, formatEth, keySigner, mintCall, networksFile, providers, readDeployment,
  refuseProduction, sendAndWait, testWallets, UsageError, writePrivateJson, type ChainName, type Deployment, type Rpc,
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

refuseProduction();
try { await main(chainArgument(process.argv.slice(2))); } catch (error) {
  console.error(error instanceof Error ? error.message : 'Подготовка не удалась.');
  process.exit(error instanceof UsageError ? 2 : 1);
}

async function main(chain: ChainName) {
  const preset = CHAINS[chain], rpc = providers(chain), wallets = testWallets();
  console.log(`Сеть: ${preset.name}. Оператор ${checksumAddress(wallets.operator)}, кошелёк казино ${checksumAddress(wallets.treasury)}, `
    + `оплата комиссий ${checksumAddress(wallets.gasPayer)}.`);
  const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => {
    throw new Error(chain === 'local' ? 'Локальная сеть не отвечает. Сначала запусти: node --import tsx scripts/crypto-gateway/dev-chain.ts'
      : 'Провайдеры Base Sepolia не отвечают. Проверь интернет и повтори позже.');
  });
  if (ids.some(id => id !== preset.chainId)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${preset.chainId}. Ничего не сделано.`);

  // The operator pays for everything; without its coin nothing can start.
  const operatorEth = await rpc.primary.balance(wallets.operator);
  const needs = await nativeNeeds(rpc.primary, chain, wallets);
  const required = needs.reduce((sum, n) => sum + n.amount, 0n) + OPERATOR_GAS_RESERVE;
  if (operatorEth < required) {
    throw new Error(`У оператора ${checksumAddress(wallets.operator)} ${formatEth(operatorEth)} ETH в сети ${preset.name}, нужно не меньше ${formatEth(required)} ETH. `
      + (chain === 'base-sepolia' ? 'Пополни этот адрес из крана Base Sepolia и запусти подготовку снова. Ничего не сделано.'
        : 'Перезапусти локальную сеть (dev-chain.ts): она начинает с монетой у оператора.'));
  }

  const operator = keySigner(KEY_FILES.operator), compiled = compileGatewayContracts({ includeTests: true }).contracts as Record<string, { bytecode: string; deployedBytecode: string }>;
  const artifacts = JSON.parse(readFileSync(new URL('../../contracts/crypto-gateway/artifacts.json', import.meta.url), 'utf8')) as { contracts: Record<string, { bytecode: string }> };
  const previous = readDeployment(chain), send = (tx: Parameters<typeof sendAndWait>[3], label: string) => sendAndWait(rpc.primary, preset.chainId, operator, tx, label);

  // The factory: reused while its code on both providers is ours with this casino wallet, otherwise deployed again.
  let factory = previous?.factory && await factoryMatches(rpc, previous.factory, wallets.treasury) ? previous.factory : '';
  if (factory) console.log(`Фабрика адресов уже развёрнута: ${checksumAddress(factory)}.`);
  else {
    const receipt = await send({ to: null, data: artifacts.contracts.RoyalDepositFactory.bytecode + word(wallets.treasury) }, 'factory deployment');
    factory = receipt.contractAddress!;
    console.log(`Фабрика адресов развёрнута: ${checksumAddress(factory)} (блок ${receipt.block}).`);
  }
  const tokens = {} as Deployment['tokens'];
  for (const [symbol, contractName, blacklist] of [['USDC', 'TestStableToken', 'circle'], ['USDT', 'TestNoReturnToken', 'usdt']] as const) {
    const known = previous?.tokens?.[symbol]?.contract;
    const code = compiled[contractName].deployedBytecode.toLowerCase();
    let contract = known && (await Promise.all([rpc.primary.code(known), rpc.secondary.code(known)])).every(c => c === code) ? known : '';
    if (contract) console.log(`Тестовая монета ${symbol} уже развёрнута: ${checksumAddress(contract)}.`);
    else {
      const receipt = await send({ to: null, data: compiled[contractName].bytecode }, symbol + ' deployment');
      contract = receipt.contractAddress!;
      console.log(`Тестовая монета ${symbol} развёрнута: ${checksumAddress(contract)} (блок ${receipt.block}).`);
    }
    tokens[symbol] = { contract, decimals: 6, blacklist, contractName };
  }
  const deployment: Deployment = { chain, chainId: preset.chainId, operator: wallets.operator, treasury: wallets.treasury, gasPayer: wallets.gasPayer,
    factory, tokens, updatedAt: new Date().toISOString() };
  writePrivateJson(deploymentFile(chain), deployment);

  // Test coins: only what is missing up to the targets, so a second run mints nothing.
  for (const [symbol, token] of Object.entries(tokens)) {
    for (const [owner, label, target] of [[wallets.operator, 'оператора', OPERATOR_COINS], [wallets.treasury, 'кошелька казино', TREASURY_COINS]] as const) {
      const balance = await rpc.primary.tokenBalance(token.contract, owner);
      if (balance >= target) { console.log(`У ${label} ${formatCoins(balance, 6)} ${symbol}.`); continue; }
      await send({ to: token.contract, data: mintCall(owner, target - balance) }, symbol + ' mint');
      console.log(`Выпущено ${formatCoins(target - balance, 6)} тестовых ${symbol} для ${label}.`);
    }
  }
  // Test ETH for the casino wallet and the gas payer (the local chain starts them with enough).
  for (const need of await nativeNeeds(rpc.primary, chain, wallets)) {
    await send({ to: need.address, value: need.amount, gas: 21_000n }, 'ETH transfer');
    console.log(`Отправлено ${formatEth(need.amount)} ETH: ${need.label}.`);
  }

  if (!await factoryMatches(rpc, factory, wallets.treasury)) throw new Error('Код фабрики у провайдеров не совпал с проверенной сборкой. Настройки не записаны.');
  console.log('Код фабрики и логики адресов совпал с проверенной сборкой у обоих провайдеров, кошелёк казино в коде верный.');
  writePrivateJson(networksFile(chain), networkSettings(chain, deployment));
  console.log(`Настройки сети записаны: ${networksFile(chain)} (тестовые лимиты, не для боя).`);
  console.log(`Развёртывание: ${deploymentFile(chain)}.`);
}

/** ETH the operator still has to send: Base Sepolia only; the local chain starts every wallet with enough. */
async function nativeNeeds(rpc: Rpc, chain: ChainName, wallets: ReturnType<typeof testWallets>) {
  if (chain === 'local') return [];
  const needs: { address: string; amount: bigint; label: string }[] = [];
  for (const [address, label] of [[wallets.treasury, 'кошелёк казино (газ выплат)'], [wallets.gasPayer, 'адрес оплаты комиссий сбора']] as const) {
    const balance = await rpc.balance(address);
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
 * not a proposal for production: sweeping starts from 1 USD, payouts up to 50 USD are approved without the owner.
 */
function networkSettings(chain: ChainName, d: Deployment) {
  const preset = CHAINS[chain], treasury = normalizeAddress(d.treasury);
  return {
    comment: 'ТЕСТОВЫЕ ЗНАЧЕНИЯ для тестовой сети ' + preset.name + ', записаны scripts/crypto-gateway/testnet-setup.ts. Не для боя: лимиты владелец не утверждал.',
    gasPayer: d.gasPayer,
    networks: [{
      id: preset.network, name: preset.name, chainId: preset.chainId, factory: d.factory, blockSeconds: preset.blockSeconds,
      maxBlockRange: preset.maxBlockRange, lookbackSeconds: 3600, dailyRequestBudget: { primary: 100_000, secondary: 100_000 },
      tokens: [
        { symbol: 'USDC', contract: d.tokens.USDC.contract, decimals: 6, blacklist: 'circle' },
        { symbol: 'USDT', contract: d.tokens.USDT.contract, decimals: 6, blacklist: 'usdt' },
      ],
      sweep: { enabled: true, treasury, txType: 'eip1559', l1Fee: 'op-stack', maxFeeGwei: '1', minTipGwei: '0.001', nativeUsd: '5000',
        maxFeeShareBps: 500, batchUsd: 1, maxWaitHours: 1, maxAddresses: 10, lowGasBalance: '0.0005' },
      payout: { enabled: true, treasury, minUnits: '1000000', maxUnits: '500000000', playerDailyUnits: '1000000000', casinoDailyUnits: '5000000000',
        autoApproveUnits: '50000000', riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeGwei: '1', minTipGwei: '0.001', lowGasBalance: '0.0005' },
    }],
  };
}
