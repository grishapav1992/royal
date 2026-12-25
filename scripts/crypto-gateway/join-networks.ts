// One settings file of the payment service from the files the launches wrote, one per network. Run by the owner on their own computer:
//   node --import tsx scripts/crypto-gateway/join-networks.ts <new file> <base-networks.json> [<ethereum-networks.json> <tron-networks.json> ...]
// Everything outside the networks (keys, signers, sanctions, the chat) is one for all of them and must be the same in every file. The result is
// read by the payment service's own rules, so a mistake shows here and not as a service that does not start. Nothing is sent or changed.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { insideCheckout } from '../../server/payout-signer/key-file';
import { isTestNetwork, NATIVE_SYMBOL, paymentGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { isTronChain, tronAddress } from '../../server/chain-gateway/tron';
import { checksumAddress } from '../../server/chain-gateway/address';
import { filledFile, type Row } from './mainnet-launch';
import { UsageError, writePrivateJson } from './testnet';

const variable = (id: string) => 'CHAIN_GATEWAY_RPC_' + id.toUpperCase().replace(/-/g, '_');
/** The nodes of a network as the service names them; the spares are not required, but one refusal stops the network without them. */
export const nodeVariables = (id: string) => ['_PRIMARY', '_SECONDARY', '_PRIMARY_SPARE', '_SECONDARY_SPARE'].map(end => variable(id) + end + '_FILE');

const same = (a: unknown, b: unknown): boolean => {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b;
  const [x, y] = [a as Row, b as Row], keys = Object.keys(x);
  return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(y).length && keys.every(key => key in y && same(x[key], y[key]));
};

/** The files as one, in the order given. Every difference outside the networks is named at once, without its values: the chat is private. */
export function joinNetworks(files: readonly { name: string; text: string }[]): Row {
  const read = files.map(({ name, text }) => {
    let row: Row;
    try { row = filledFile(text) as Row; } catch (error) { throw new UsageError(`${name}: ${(error as Error).message}`); }
    if (!row || typeof row !== 'object' || Array.isArray(row) || !Array.isArray(row.networks) || !row.networks.length) throw new UsageError(`${name}: это не файл сетей, в нём нет списка networks.`);
    if (row.networks.some(n => !(n as Row | null)?.factory)) throw new UsageError(`${name}: у сети нет адреса фабрики. Нужен файл, который записал запуск («…-networks.json»), а не файл с настройками запуска.`);
    return { name, row };
  });
  const [first, ...rest] = read;
  for (const { name, row } of rest) {
    const differs = [...new Set([...Object.keys(first.row), ...Object.keys(row)])].filter(key => key !== 'networks' && !same(first.row[key], row[key]));
    if (differs.length) throw new UsageError(`${name} и ${first.name} расходятся в общих разделах: ${differs.join(', ')}. Они одни на все сети, сделай их одинаковыми.`);
  }
  const networks = read.flatMap(({ name, row }) => (row.networks as Row[]).map(network => ({ name, network })));
  networks.forEach(({ name, network }, i) => {
    const before = networks.slice(0, i).find(other => other.network.id === network.id || other.network.chainId === network.chainId);
    if (before) throw new UsageError(`Сеть ${String(network.name ?? network.id)} есть и в ${before.name}, и в ${name}.`);
  });
  return { ...first.row, networks: networks.map(({ network }) => network) };
}

/** The file by the rules of the service on production, with nodes that exist nowhere: none is asked. A file of test networks only is read as with
 * the switch of the test coins (CHAIN_GATEWAY_TEST_NETWORK_ENABLED), whose list of accounts stands in the settings of the server. */
export function serviceConfig(file: Row): ChainGatewayConfig & { networks: ChainNetwork[] } {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'gateway' };
  for (const { id } of file.networks as Row[]) for (const end of ['_PRIMARY', '_SECONDARY']) env[variable(String(id)) + end] = `https://${end.slice(1).toLowerCase()}.invalid`;
  if ((file.networks as Row[]).every(n => isTestNetwork(String(n.id), Number(n.chainId)))) {
    Object.assign(env, { CHAIN_GATEWAY_TEST_NETWORK_ENABLED: 'true', CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS: '00000000-0000-4000-8000-000000000000' });
  }
  let config: ChainGatewayConfig;
  try { config = paymentGatewayConfig(env, () => JSON.stringify(file)); } catch (error) { throw new UsageError('Платёжный сервис не принял бы этот файл: ' + (error as Error).message + '.'); }
  const wrong = config.networks.filter(n => n.payoutError || !n.payout);
  if (wrong.length) throw new UsageError(wrong.map(n => `${n.name}: вывод был бы выключен (${n.payoutError ?? 'нет раздела payout'}).`).join('\n'));
  return config;
}

const dollars = (units: bigint) => (Number(units) / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' $';
export function report(config: ChainGatewayConfig, log: (line: string) => void) {
  const total = (pick: (n: ChainNetwork) => bigint) => config.networks.reduce((sum, n) => sum + pick(n), 0n);
  for (const n of config.networks) {
    const show = isTronChain(n.chainId) ? tronAddress : checksumAddress, p = n.payout!;
    log(`${n.name}, номер ${n.chainId}, ${n.tokens.map(t => t.symbol).join(', ')}`);
    log(`  Кошелёк казино: ${show(p.treasury)}`);
    log(`  Один вывод от ${dollars(p.minUnits)} до ${dollars(p.maxUnits)}, игроку за 24 часа до ${dollars(p.playerDailyUnits)}, всем до ${dollars(p.casinoDailyUnits)}`);
  }
  if (config.networks.length > 1) {
    log('');
    log(`Лимиты сетей складываются. За 24 часа из всех кошельков казино может уйти до ${dollars(total(n => n.payout!.casinoDailyUnits))}, одному игроку до ${dollars(total(n => n.payout!.playerDailyUnits))}.`);
    log(`Выводов одному игроку за 24 часа во всех сетях вместе: ${config.playerDailyWithdrawals}.`);
  }
  log('');
  log(`Монеты на комиссии нужны в каждой сети: ${[...new Set(config.networks.map(n => NATIVE_SYMBOL[n.id] ?? 'TRX'))].join(', ')}.`);
  log('До установки файла на сервере должны быть адреса узлов, у каждой сети два основных и два запасных. Без основных не запустится ни одна сеть:');
  for (const n of config.networks) for (const name of nodeVariables(n.id)) log('  ' + name);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [out, ...names] = process.argv.slice(2);
    if (!out || !names.length || [out, ...names].some(name => name.startsWith('--'))) throw new UsageError('Запуск: join-networks.ts <новый файл> <файл сети> [<файл сети> ...]');
    if (insideCheckout(out)) throw new UsageError('Новый файл держи вне репозитория: в нём личный чат владельца.');
    if (existsSync(out)) throw new UsageError(`${out} уже есть, он не тронут. Назови новый файл.`);
    const file = joinNetworks(names.map(name => {
      try { return { name, text: readFileSync(name, 'utf8') }; } catch { throw new UsageError(`${name} не читается.`); }
    }));
    report(serviceConfig(file), line => console.log(line));
    writePrivateJson(resolve(out), file);
    console.log(`\nЗаписано: ${resolve(out)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Не получилось.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
