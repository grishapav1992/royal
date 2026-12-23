import { checksumAddress } from '../../server/chain-gateway/address';
import {
  CHAINS, KEY_FILES, chainArgument, coinUnits, formatCoins, keySigner, mintCall, option, providers, readDeployment, refuseProduction, sendAndWait,
  transferCall, typedAddress, UsageError,
} from './testnet';

// The player's own wallet sends test coins to an address, for example the deposit address the cashier shows:
//   node --import tsx scripts/crypto-gateway/send-deposit.ts --chain local --to 0x... --amount 25 --token USDC
// The operator wallet of ~/.royal-testnet plays that wallet. The token is a test token of testnet-setup.ts; if the operator holds less
// than the amount, the missing test coins are minted to it first (test tokens only, their mint is open).

refuseProduction();
try { await main(process.argv.slice(2)); } catch (error) {
  console.error(error instanceof Error ? error.message : 'Перевод не отправлен.');
  process.exit(error instanceof UsageError ? 2 : 1);
}

async function main(argv: string[]) {
  const chain = chainArgument(argv), to = typedAddress(option(argv, '--to')), symbol = (option(argv, '--token') ?? 'USDC').toUpperCase();
  if (symbol !== 'USDC' && symbol !== 'USDT') throw new UsageError('Монета: --token USDC или --token USDT');
  const deployment = readDeployment(chain);
  if (!deployment) throw new Error(`Сеть ещё не подготовлена. Запусти: node --import tsx scripts/crypto-gateway/testnet-setup.ts --chain ${chain}`);
  const token = deployment.tokens[symbol], amount = coinUnits(option(argv, '--amount') ?? '', token.decimals);
  const rpc = providers(chain).primary, operator = keySigner(KEY_FILES.operator), chainId = CHAINS[chain].chainId;
  if (await rpc.chainId() !== chainId) throw new Error('Провайдер отвечает другим номером сети. Ничего не отправлено.');
  if ((await rpc.code(token.contract)).length <= 2) {
    throw new Error(`Тестовой монеты ${symbol} в этой сети нет (локальная сеть перезапускалась?). Запусти testnet-setup.ts --chain ${chain} снова.`);
  }
  const held = await rpc.tokenBalance(token.contract, operator.address);
  if (held < amount) {
    await sendAndWait(rpc, chainId, operator, { to: token.contract, data: mintCall(operator.address, amount - held) }, symbol + ' mint');
    console.log(`У оператора было ${formatCoins(held, token.decimals)} ${symbol}, выпущено ещё ${formatCoins(amount - held, token.decimals)}.`);
  }
  const before = await rpc.tokenBalance(token.contract, to);
  const receipt = await sendAndWait(rpc, chainId, operator, { to: token.contract, data: transferCall(to, amount) }, symbol + ' transfer');
  const after = await rpc.tokenBalance(token.contract, to);
  console.log(`Отправлено ${formatCoins(amount, token.decimals)} ${symbol} в сети ${CHAINS[chain].name}`);
  console.log(`  с адреса ${checksumAddress(operator.address)} на ${checksumAddress(to)}`);
  console.log(`  транзакция ${receipt.hash}, блок ${receipt.block}; на адресе получателя было ${formatCoins(before, token.decimals)}, стало ${formatCoins(after, token.decimals)}.`);
}
