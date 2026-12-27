import { join } from 'node:path';
import { checksumAddress } from '../../server/chain-gateway/address';
import { safeLookup, SafeServiceSilent, safeServiceUrls as serviceUrls, transactionFile } from '../../server/chain-gateway/safe-owner';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { word } from '../../server/chain-gateway/transaction';
import { l1DataFee, settled, type PairReader } from './pair-reader';
import { safeExecWith, selector } from './safe-abi';
import { GUARD_SLOTS, safeTransactionHash, SAFE_VIEWS, storageCall, transactionHashCall } from './safe-contracts';
import { currentPrice, formatEth, keySigner, pause, READ_RETRY, RpcError, sendWithin, UsageError, writePrivateJson, type ProviderPair, type SendLimits } from './testnet';

// A transaction of the owner's Safe that the phone only signs, on the site of Safe, and a script of the owner sends: the launch
// (mainnet-launch.ts, enabling the module) and the operations after it (safe-operation.ts). A phone wallet that sent it itself might connect
// a smart account (EIP-7702) to the owner, as MetaMask did in the rehearsal of 21.12.2026. The one-time key that sends pays the gas and has no
// right anywhere: the Safe takes the call for the signature of its owners alone.

/**
 * safeService: the name of the network in the address of the Safe Transaction Service, null where Safe has none (test networks alone). coin: what the fees are paid in. opStack: the network adds
 * the L1 data fee of the OP Stack to every transaction.
 */
export interface SafeNetwork { title: string; chainId: number; prefix: string; safeService: string | null; coin: string; opStack: boolean; send: SendLimits }
/**
 * One plain call of the Safe (value 0). title and purpose name it in the log («Включение модуля», «включения модуля»); file, name and
 * description are for the file of the Transaction Builder.
 */
export interface SafeCall { safe: string; to: string; data: string; title: string; purpose: string; file: string; name: string; description: string }
type Log = (line: string) => void;
const label = (address: string) => checksumAddress(address);
export const AGAIN = 'Повтори запуск позже: он продолжит с того же места.';

/** Both providers answer for the chain that is meant, before anything else is asked of it. */
export async function checkChainId(rpc: ProviderPair, network: Pick<SafeNetwork, 'chainId'>, again = AGAIN) {
  let ids: number[] = [];
  for (let i = 0; i < READ_RETRY.attempts && !ids.length; i++) {
    if (i) await pause();
    ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => []);
  }
  if (!ids.length) throw new Error('Провайдеры сети не отвечают. ' + again);
  if (ids.some(id => id !== network.chainId)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${network.chainId}. Ничего не сделано.`);
}

const MODULES_START = '0x' + word(1n);
export const addressList = (answer: string, head: number) => {
  // ABI: `head` words, then the list at the offset of the first word.
  const words = answer.slice(2).match(/.{64}/g) ?? [], count = Number(BigInt('0x' + (words[head] ?? '0')));
  const list = words.slice(head + 1, head + 1 + count);
  return BigInt('0x' + (words[0] ?? '0')) === BigInt(head) * 32n && list.length === count && list.every(w => /^0{24}/.test(w)) ? list.map(w => '0x' + w.slice(24)) : null;
};
/** Who disposes of the Safe: its owners and how many must sign, whether a guard may refuse, and its modules. null: not readable. */
export async function safeRights(read: PairReader, safe: string) {
  const owners = addressList(await read.view(safe, SAFE_VIEWS.owners), 1), threshold = await read.view(safe, SAFE_VIEWS.threshold);
  let guard = false;
  for (const slot of GUARD_SLOTS) guard ||= await read.view(safe, storageCall(slot)) !== '0x' + word(32n) + word(32n) + word(0n);
  const modules = addressList(await read.view(safe, selector('getModulesPaginated(address,uint256)') + MODULES_START.slice(2) + word(20n)), 2);
  return { owners, threshold: /^0x[0-9a-f]{64}$/.test(threshold) ? Number(BigInt(threshold)) : 0, guard, modules };
}

/** What the network charges for the data of a transaction of `size` unsigned bytes on top of its gas; an answer that never came stops the run. */
export async function dataFee(network: SafeNetwork, rpc: ProviderPair, size: number, before = '') {
  if (!network.opStack) return 0n;
  const fee = await l1DataFee(rpc, size);
  if (fee === null) throw new Error('Комиссия за данные не читается. ' + before + AGAIN);
  return fee;
}
/** The most the transactions cost at the price of now: gas and unsigned size of each, with the fee for their data. */
export async function mostFee(network: SafeNetwork, rpc: ProviderPair, planned: (readonly [gas: bigint, size: number])[]) {
  const { maxFee } = await currentPrice(rpc.primary);
  let need = 0n;
  for (const [gas, size] of planned) {
    need += gas * maxFee + await dataFee(network, rpc, size + 150);
  }
  return need;
}
/** The bytes of execTransaction for `data` with `signatures` signatures, for the cost printed before there are any. */
export const execSize = (data: string, signatures = 1) => (safeExecWith('0x' + '0'.repeat(40), data, '0x' + '00'.repeat(65 * signatures)).length - 2) / 2;

export { batchChecksum, ownerSignatures } from '../../server/chain-gateway/safe-owner';
/** Where the site of Safe keeps a transaction that is signed and not sent (server/chain-gateway/safe-owner.ts); a run makes two requests. */
export const safeServiceUrls = (network: SafeNetwork, hash: string) => serviceUrls(named(network), hash);
const named = ({ safeService, title }: SafeNetwork) => {
  if (!safeService) throw new UsageError(`У Safe нет сайта для сети ${title}, телефоном там не подписать. Добавь --owner-key <файл тестового ключа владельца>.`);
  return safeService;
};
/** The signatures the services keep for a Safe transaction hash, unchecked: none when they do not know it. */
export type SafeService = (hash: string) => Promise<string[]>;
/** The services of Safe for this network. What they answer is checked by ownerSignatures, never trusted. */
export function safeService(network: SafeNetwork, get: typeof fetch = fetch): SafeService {
  const look = safeLookup(named(network), get);
  return async hash => {
    try { return (await look(hash)).signatures; } catch (error) {
      if (!(error instanceof SafeServiceSilent)) throw error;
      throw new Error(error.busy ? 'Служба Safe просит подождать: без ключа доступа она отвечает лишь на несколько запросов. Запусти эту же команду через минуту.'
        : 'Служба Safe не ответила. ' + AGAIN);
    }
  };
}

/**
 * Who signs for the owner of the Safe: undefined, so the phone on the site of Safe, or in a rehearsal the test key of `file`, which signs what the
 * command asks for at once. Never on a production network: there the owner's key is on the phone alone. The key is read now and not at the first
 * signature: that comes after the deployment, and other owners in the file would then mean other addresses and all of it again.
 */
export function standIn(s: { network: SafeNetwork & { test: boolean }; owners: string[]; threshold: number }, file: string | undefined, load: (file: string) => GasSigner = keySigner): SafeService | undefined {
  if (!file) return undefined;
  if (!s.network.test) throw new UsageError('Ключ владельца из файла подписывает только в тестовой сети. Ничего не отправлено.');
  const signer = load(file);
  if (!s.owners.includes(signer.address)) throw new UsageError('Файл --owner-key не от адреса из safe.owners файла настроек. Ничего не отправлено.');
  if (s.threshold > 1) throw new UsageError('С --owner-key подписывает один ключ, а в файле настроек safe.threshold больше 1. Ничего не отправлено.');
  return async hash => {
    console.log('Вместо телефона подписывает тестовый ключ владельца.');
    const { yParity, r, s: low } = signer.sign(Uint8Array.from(Buffer.from(hash.slice(2), 'hex')));
    return ['0x' + word(r) + word(low) + (27 + yParity).toString(16)];
  };
}

/** The nonce the Safe is at and the hash the owners sign for `call`, computed here and compared with the Safe's own. */
export async function safeCallHash(network: SafeNetwork, read: PairReader, call: SafeCall) {
  const nonce = BigInt(await read.view(call.safe, SAFE_VIEWS.nonce)), hash = safeTransactionHash(network.chainId, call.safe, call.to, call.data, nonce);
  if (await read.view(call.safe, transactionHashCall(call.to, call.data, nonce)) !== hash) throw new Error('Хеш транзакции Safe не совпал с расчётным. Ничего не подписывай.');
  return { nonce, hash };
}

/** What the phone does: a file for the Transaction Builder of the site of Safe and the same by hand, signed only. `check`: what the owner compares; `send`: the command that sends. */
export function phoneSteps(network: SafeNetwork, call: SafeCall, at: { nonce: bigint; hash: string }, words: { check: string; send: string }, directory: string, log: Log) {
  const file = join(directory, `${network.prefix}-${call.file}.json`);
  writePrivateJson(file, transactionFile({ chainId: network.chainId, safe: label(call.safe), to: label(call.to), data: call.data, name: call.name,
    description: call.description, createdAt: Date.now() }));
  log(`  1. На компьютере открой app.safe.global, подключи кошелёк телефона и открой Safe ${label(call.safe)} в сети ${network.title}.`);
  log(`  2. Там же в конструкторе транзакций (Transaction Builder) загрузи файл ${file}.`);
  log(`     Или впиши вручную: получатель ${label(call.to)}, сумма 0, данные ${call.data}`);
  log(`  3. Перед подписью сверь: ${words.check}, номер операции (nonce) ${at.nonce}, хеш транзакции Safe ${at.hash}.`);
  log(`     Если сайт предлагает другой номер, поставь ${at.nonce}: под другим номером скрипт подпись не найдёт.`);
  log('  4. На кнопке подтверждения открой список и выбери «Sign» вместо «Execute». Подтверди подпись на телефоне, комиссии там быть не должно.');
  log('     Кнопку Execute не нажимай, и после подписи тоже, когда сайт предложит её в очереди: отправка с телефона может подключить к кошельку «умный аккаунт», и тогда Safe слушается не только телефон.');
  log(`  5. ${words.send}: скрипт найдёт подпись в службе Safe, проверит её и отправит сам.`);
}

/** Sends `call`, signed by the owners for `nonce`, from the one-time key and waits until both providers show it (`done`). */
export async function sendSafeCall(o: { network: SafeNetwork; rpc: ProviderPair; read: PairReader; signer: GasSigner; call: SafeCall; nonce: bigint; signatures: string;
  done: () => Promise<boolean>; log: Log }) {
  const { call, read, signer, log } = o, { title } = call, data = safeExecWith(call.to, call.data, o.signatures);
  // The same call, only simulated: the Safe must take the signature, or nothing is signed.
  if (await read.both(p => read.call(p, call.safe, data, signer.address), 'пробная отправка, ' + title) !== '0x' + word(1n)) {
    throw new Error(`Пробная отправка, ${title}: Safe не принимает эту подпись. Ничего не отправлено.`);
  }
  let sent = '';
  try {
    const receipt = await sendWithin(o.network.send, o.rpc, signer, { to: call.safe, data }, title, {
      async beforeSign(gas, size) {
        const need = gas + await dataFee(o.network, o.rpc, size, 'Ничего не подписано. '), has = await read.eth(signer.address);
        if (has < need) throw new Error(`На разовом ключе ${label(signer.address)} ${formatEth(has)} ${o.network.coin}, для ${call.purpose} нужно до ${formatEth(need)} ${o.network.coin}. Пополни его и запусти снова. Ничего не подписано.`);
      },
      beforeSend(hash) { sent = hash; log(`${title}: отправляю ${hash}`); },
    });
    log(`${title}: в блоке ${receipt.block}`);
  } catch (error) {
    if (!sent || !(error instanceof RpcError)) throw error;
    if (error.reverted) {
      // Done before this transaction: by the same signature somebody else sent, which moved the nonce of the Safe, or without it (the payout key
      // pauses the module too).
      if (await settled(o.done, value => value)) {
        return log(`${title}: ` + (BigInt(await read.view(call.safe, SAFE_VIEWS.nonce)) > o.nonce ? 'уже сделано другой транзакцией с той же подписью.' : 'уже сделано без этой подписи, она не понадобилась.'));
      }
      throw new Error(`${title}: сеть отклонила транзакцию ${sent}, она ничего не изменила. Не запускай отправку снова, пока причина не найдена.`);
    }
    throw new Error(`${title}: провайдер не подтвердил транзакцию ${sent}. Та же подпись не сработает дважды, поэтому просто запусти эту же команду через минуту.`);
  }
  if (!await settled(o.done, value => value)) throw new Error(`${title}: провайдеры ещё не показывают результат, хотя транзакция уже в блоке. ${AGAIN}`);
}
