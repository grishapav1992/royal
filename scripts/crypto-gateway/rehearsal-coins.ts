import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumAddress } from '../../server/chain-gateway/address';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { launchProviders, launchSettings, settingsText, type LaunchSettings } from './mainnet-launch';
import { checkChainId } from './safe-transaction';
import { coinUnits, formatCoins, formatEth, keySigner, mintCall, option, refuseProduction, sendWithin, transferCall, typedAddress, UsageError, type ProviderPair } from './testnet';

// The worthless coins of a rehearsal (launch-networks.ts, REHEARSALS), all from one address, the deployer of the settings file: whoever asks the
// faucets for test coins needs to name that address alone.
//   node --import tsx scripts/crypto-gateway/rehearsal-coins.ts <settings file> [--also 0x...,0x...]
//       what the keys of the file, and the addresses of --also, hold of the coin the fees are paid in; sends nothing
//   ... --key <file of the deployer's key>              tops each of them up to twice what the settings call low
//   ... --usdt <amount> --to 0x... --key <key file>     mints test USDT to an address, or with --from-wallet sends what the key itself holds,
//                                                       as a player pays in from their own wallet

export interface CoinOptions { rpc: ProviderPair; also?: string[]; signer?: () => GasSigner; log?: (line: string) => void }
type Low = { lowGasBalance: string };
/** Twice what the settings call low: the service then works, and warns before a key is empty. */
const wanted = (settings: LaunchSettings, part: 'sweep' | 'payout') =>
  2n * coinUnits(((settings.gateway.networks as Record<string, Low>[])[0][part]).lowGasBalance, 18);
const known = (settings: LaunchSettings) => {
  if (!settings.network.test) throw new UsageError('Раздача монет есть только в тестовых сетях. Ничего не отправлено.');
  return settings.network;
};

/** Shows the fee coin of each key and, with the signer, tops up those below the target. Returns how much is still missing, the fees of the transfers not counted. */
export async function fuel(settings: LaunchSettings, o: CoinOptions): Promise<bigint> {
  const network = known(settings), log = o.log ?? console.log, { rpc } = o, sweep = wanted(settings, 'sweep'), payout = wanted(settings, 'payout');
  await checkChainId(rpc, network);
  const targets: [string, string, bigint][] = [['сбор пополнений', settings.gasPayer, sweep], ['выводы', settings.payer, payout],
    ...(o.also ?? []).map((address): [string, string, bigint] => ['ещё адрес', address, payout])];
  const balance = async (address: string) => BigInt(await rpc.primary.call<string>('eth_getBalance', [address, 'latest']));
  const [own, ...held] = await Promise.all([settings.deployer, ...targets.map(([, address]) => address)].map(balance));
  log(`Сеть ${network.title}: на раздающем адресе ${checksumAddress(settings.deployer)} ${formatEth(own)} ${network.coin}`);
  const short = targets.map(([, , target], i) => held[i] < target ? target - held[i] : 0n), missing = short.reduce((sum, v) => sum + v, 0n);
  targets.forEach(([name, address], i) => log(`  ${name} ${checksumAddress(address)}: ${formatEth(held[i])} ${network.coin}${short[i] ? `, не хватает ${formatEth(short[i])}` : ''}`));
  if (!o.signer || !missing) return missing;
  const signer = deployer(settings, o.signer);
  if (own <= missing) throw new Error(`На раздающем адресе меньше, чем нужно раздать (${formatEth(missing)} ${network.coin}). Ничего не отправлено.`);
  for (const [i, [name, address]] of targets.entries()) if (short[i]) {
    const { hash } = await sendWithin(network.send, rpc, signer, { to: address, value: short[i] }, name);
    log(`  отправлено ${formatEth(short[i])} ${network.coin}, ${name}: ${hash}`);
  }
  return 0n;
}
const deployer = (settings: LaunchSettings, load: () => GasSigner) => {
  const signer = load();
  if (signer.address !== settings.deployer) throw new UsageError('Файл ключа не от адреса deployer из файла настроек. Ничего не отправлено.');
  return signer;
};

/** Test USDT to `to`: minted, or sent from what the key holds. The coin of Base has another contract and its own tool (send-deposit.ts). */
export async function testUsdt(settings: LaunchSettings, to: string, amount: string, o: CoinOptions & { signer: () => GasSigner; fromWallet?: boolean }) {
  const network = known(settings), { contract, decimals, symbol } = network.token, units = coinUnits(amount, decimals), signer = o.signer();
  if (!network.coinBuild) throw new UsageError('В этой сети монета чужая, её выпускает send-deposit.ts. Ничего не отправлено.');
  await checkChainId(o.rpc, network);
  if (await o.rpc.primary.code(contract) !== network.coinBuild.code) throw new Error('Тестовой монеты в этой сети ещё нет: сначала развёртывание. Ничего не отправлено.');
  const { hash, block } = await sendWithin(network.send, o.rpc, signer, { to: contract, data: o.fromWallet ? transferCall(to, units) : mintCall(to, units) }, 'тестовые ' + symbol);
  (o.log ?? console.log)(`${o.fromWallet ? 'Отправлено' : 'Выпущено'} ${formatCoins(units, decimals)} ${symbol} на ${checksumAddress(to)} в сети ${network.title}: ${hash}, блок ${block}`);
  return hash;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    refuseProduction();
    const argv = process.argv.slice(2), [path] = argv, key = option(argv, '--key'), amount = option(argv, '--usdt'), also = option(argv, '--also');
    const flags = argv.filter(a => a.startsWith('--')), allowed = ['--key', '--usdt', '--to', '--also', '--from-wallet'];
    if (!path || path.startsWith('--') || flags.some(f => !allowed.includes(f)) || new Set(flags).size !== flags.length || (argv.includes('--key') && !key)
      || argv.includes('--usdt') !== argv.includes('--to') || (argv.includes('--usdt') && !(amount && key)) || (argv.includes('--from-wallet') && !amount) || (argv.includes('--also') && !also)) {
      throw new UsageError('Запуск: rehearsal-coins.ts <файл настроек> [--also 0x...,0x...] [--key <файл ключа>] [--usdt <сумма> --to 0x... [--from-wallet]]');
    }
    const settings = launchSettings(settingsText(resolve(path)), true), rpc = launchProviders(settings.network), signer = key ? () => keySigner(resolve(key)) : undefined;
    if (amount) await testUsdt(settings, typedAddress(option(argv, '--to')), amount, { rpc, signer: signer!, fromWallet: argv.includes('--from-wallet') });
    else await fuel(settings, { rpc, also: also?.split(',').map(address => typedAddress(address)), signer });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Монеты не отправлены.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
