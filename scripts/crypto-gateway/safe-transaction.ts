import { join } from 'node:path';
import { checksumAddress } from '../../server/chain-gateway/address';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { signatureMatches, type GasSigner } from '../../server/chain-gateway/signer';
import { word } from '../../server/chain-gateway/transaction';
import { l1DataFee, settled, type PairReader } from './pair-reader';
import { safeExecWith, selector } from './safe-abi';
import { GUARD_SLOTS, keccakText, safeTransactionHash, SAFE_VIEWS, storageCall, transactionHashCall } from './safe-contracts';
import { currentPrice, formatEth, pause, READ_RETRY, RpcError, sendWithin, writePrivateJson, type ProviderPair, type SendLimits } from './testnet';

// A transaction of the owner's Safe that the phone only signs, on the site of Safe, and a script of the owner sends: the launch
// (mainnet-launch.ts, enabling the module) and the operations after it (safe-operation.ts). A phone wallet that sent it itself might connect
// a smart account (EIP-7702) to the owner, as MetaMask did in the rehearsal of 21.12.2026. The one-time key that sends pays the gas and has no
// right anywhere: the Safe takes the call for the signature of its owners alone.

/** safeService: the name of the network in the address of the Safe Transaction Service (EIP-3770 short name). */
export interface SafeNetwork { title: string; chainId: number; prefix: string; safeService: string; send: SendLimits }
/**
 * One plain call of the Safe (value 0). title and purpose name it in the log («Включение модуля», «включения модуля»); file, name and
 * description are for the file of the Transaction Builder.
 */
export interface SafeCall { safe: string; to: string; data: string; title: string; purpose: string; file: string; name: string; description: string }
type Log = (line: string) => void;
const label = (address: string) => checksumAddress(address);
export const AGAIN = 'Повтори запуск позже: он продолжит с того же места.';

/** Both providers answer for the chain that is meant, before anything else is asked of it. */
export async function checkChainId(rpc: ProviderPair, network: SafeNetwork) {
  let ids: number[] = [];
  for (let i = 0; i < READ_RETRY.attempts && !ids.length; i++) {
    if (i) await pause();
    ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]).catch(() => []);
  }
  if (!ids.length) throw new Error('Провайдеры сети не отвечают. ' + AGAIN);
  if (ids.some(id => id !== network.chainId)) throw new Error(`Провайдер отвечает номером сети ${ids.join(' и ')} вместо ${network.chainId}. Ничего не сделано.`);
}

const MODULES_START = '0x' + word(1n);
const addressList = (answer: string, head: number) => {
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

/** The most the transactions cost at the price of now: gas and unsigned size of each, with the L1 data fee. */
export async function mostEth(rpc: ProviderPair, planned: (readonly [gas: bigint, size: number])[]) {
  const { maxFee } = await currentPrice(rpc.primary);
  let need = 0n;
  for (const [gas, size] of planned) {
    const data = await l1DataFee(rpc, size + 150);
    if (data === null) throw new Error('Комиссия за данные не читается. ' + AGAIN);
    need += gas * maxFee + data;
  }
  return need;
}
/** The bytes of execTransaction for `data` with `signatures` signatures, for the cost printed before there are any. */
export const execSize = (data: string, signatures = 1) => (safeExecWith('0x' + '0'.repeat(40), data, '0x' + '00'.repeat(65 * signatures)).length - 2) / 2;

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

/**
 * Where the site of Safe keeps a Safe transaction that is signed and not sent: the Safe Queue Service, which takes over the signatures from
 * the Safe Transaction Service, and the Transaction Service itself while both run and copy each other (docs.safe.global, Safe Queue Service
 * migration, 22.12.2026). Both are read without a key, which the services allow for a few requests; a run makes two.
 */
export const safeServiceUrls = (network: SafeNetwork, hash: string) => [`https://api.safe.global/queue/api/v1/multisig-transactions/${hash}`,
  `https://api.safe.global/tx-service/${network.safeService}/api/v1/multisig-transactions/${hash}/`];
/** The signatures the services keep for a Safe transaction hash, unchecked: none when they do not know it. */
export type SafeService = (hash: string) => Promise<string[]>;
/**
 * The services of Safe for this network. None found while a service failed throws: the signature may lie in that one, so the owner is told
 * to run again, not to sign again. What they answer is checked by ownerSignatures, never trusted.
 */
export function safeService(network: SafeNetwork, get: typeof fetch = fetch): SafeService {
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
 * The signatures the Safe takes for `hash` from `owners`, one for each owner, sorted by owner as the Safe wants them, or null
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


/** The nonce the Safe is at and the hash the owners sign for `call`, computed here and compared with the Safe's own. */
export async function safeCallHash(network: SafeNetwork, read: PairReader, call: SafeCall) {
  const nonce = BigInt(await read.view(call.safe, SAFE_VIEWS.nonce)), hash = safeTransactionHash(network.chainId, call.safe, call.to, call.data, nonce);
  if (await read.view(call.safe, transactionHashCall(call.to, call.data, nonce)) !== hash) throw new Error('Хеш транзакции Safe не совпал с расчётным. Ничего не подписывай.');
  return { nonce, hash };
}

/** What the phone does: a file for the Transaction Builder of the site of Safe and the same by hand, signed only. `check`: what the owner compares; `send`: the command that sends. */
export function phoneSteps(network: SafeNetwork, call: SafeCall, at: { nonce: bigint; hash: string }, words: { check: string; send: string }, directory: string, log: Log) {
  const file = join(directory, `${network.prefix}-${call.file}.json`);
  const batch = { version: '1.0', chainId: String(network.chainId), createdAt: Date.now(),
    meta: { name: call.name, description: call.description, createdFromSafeAddress: label(call.safe), createdFromOwnerAddress: '' },
    transactions: [{ to: label(call.to), value: '0', data: call.data, contractMethod: null, contractInputsValues: null }] };
  writePrivateJson(file, { ...batch, meta: { ...batch.meta, checksum: batchChecksum(batch) } });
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
        const fee = await l1DataFee(o.rpc, size);
        if (fee === null) throw new Error('Комиссия за данные не читается. Ничего не подписано. ' + AGAIN);
        const need = gas + fee, has = await read.eth(signer.address);
        if (has < need) throw new Error(`На разовом ключе ${label(signer.address)} ${formatEth(has)} ETH, для ${call.purpose} нужно до ${formatEth(need)} ETH. Пополни его и запусти снова. Ничего не подписано.`);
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
