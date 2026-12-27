import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { checksumAddress, normalizeAddress } from '../../server/chain-gateway/address';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { rlpEncode, type RlpItem } from '../../server/chain-gateway/rlp';
import { gasKeyFileAddress, loadGasSigner, type GasSigner } from '../../server/chain-gateway/signer';
import { balanceOfCall, transferCall, word } from '../../server/chain-gateway/transaction';

// Shared parts of the test network tools: the local demo chain, the setup, the test deposit and the demo launcher.
// Keys are read only through the gateway's own key file reader (server/chain-gateway/signer.ts): owner-only files outside every
// Git checkout, never printed. Provider addresses are never printed either. Test networks only: chain id 84532; mainnet-launch.ts takes
// from here only the provider client, the key reader and sendWithin with its own chain and ceilings.

export const TESTNET_DIR = join(homedir(), '.royal-testnet');
export const KEY_FILES = { operator: join(TESTNET_DIR, 'operator.key'), treasury: join(TESTNET_DIR, 'treasury.key'), gas: join(TESTNET_DIR, 'gas.key') };
export type ChainName = 'local' | 'base-sepolia';
export interface ChainPreset {
  /** Network id in the gateway settings; 'local' is the only one that may use plain http providers. */
  network: ChainName; name: string; chainId: number; primary: string; secondary: string;
  blockSeconds: number; maxBlockRange: number;
}
/** The local demo chain answers on two ports, so the two providers of the settings differ as the gateway requires. */
export const LOCAL_PORT = 8545;
export const CHAINS: Record<ChainName, ChainPreset> = {
  local: { network: 'local', name: 'Локальная (тест)', chainId: 84532, primary: `http://127.0.0.1:${LOCAL_PORT}`,
    secondary: `http://127.0.0.1:${LOCAL_PORT + 1}`, blockSeconds: 2, maxBlockRange: 1000 },
  // Base Sepolia produces five blocks per second. The public primary limits eth_getLogs to a range of 200.
  'base-sepolia': { network: 'base-sepolia', name: 'Base Sepolia (тест)', chainId: 84532, primary: 'https://sepolia.base.org',
    secondary: 'https://base-sepolia-rpc.publicnode.com', blockSeconds: 0.2, maxBlockRange: 200 },
};
export const deploymentFile = (chain: ChainName, directory = TESTNET_DIR) => join(directory, chain + '-deployment.json');
export const networksFile = (chain: ChainName, directory = TESTNET_DIR) => join(directory, chain + '-networks.json');
export const DEMO_ACCOUNTS_FILE = join(TESTNET_DIR, 'demo-accounts.txt');
// Safe mode of the test networks (scripts/crypto-gateway/safe-setup.ts). The owner key of the test Safe stands in for the owner's phone on
// test networks only. The Turnkey settings hold exactly the four values of the gateway's turnkey block; the API key file is read only by
// the payment service (TURNKEY_API_KEY_FILE), never by these tools.
export const safeOwnerKeyFile = (directory = TESTNET_DIR) => join(directory, 'safe-owner.key');
export const turnkeySettingsFile = (directory = TESTNET_DIR) => join(directory, 'turnkey-settings.json');
export const turnkeyApiKeyFile = (directory = TESTNET_DIR) => join(directory, 'turnkey-api-key.json');
export const safeDeploymentFile = (chain: ChainName, directory = TESTNET_DIR) => join(directory, chain + '-safe-deployment.json');
export const safeNetworksFile = (chain: ChainName, directory = TESTNET_DIR) => join(directory, chain + '-safe-networks.json');

/**
 * What demo.ts starts: the setup script and its arguments, and the payment service's settings file and payout signer. Without --safe the
 * network setup (testnet-setup.ts), the network settings and the casino wallet's key file, as before. With --safe the Safe mode setup
 * (safe-setup.ts, which runs the network setup first) and the Safe settings; the payout key is Turnkey when turnkey-settings.json exists
 * (TURNKEY_API_KEY_FILE, and never the casino wallet's key file: the payment service refuses both together), otherwise the casino
 * wallet's key file, which then only signs and pays the gas of the module's calls.
 */
export function demoPlan(argv: string[], directory = TESTNET_DIR) {
  const chain: ChainName = argv.includes('--chain') ? chainArgument(argv) : 'local';
  const safe = argv.includes('--safe');
  const script = 'scripts/crypto-gateway/' + (safe ? 'safe-setup.ts' : 'testnet-setup.ts');
  const setup = ['--chain', chain, ...(argv.includes('--new-factory') ? ['--new-factory'] : [])];
  const turnkey = safe && existsSync(turnkeySettingsFile(directory));
  // The payment service needs Turnkey's API key file with the Turnkey settings: checked here, before the chain, the setup, the build and the
  // database start. Only the kind and rights of the file, never its content.
  if (turnkey) {
    const file = turnkeyApiKeyFile(directory);
    let info: ReturnType<typeof lstatSync> | undefined;
    try { info = lstatSync(file); } catch { /* missing: refused below */ }
    if (!info?.isFile() || info.size === 0 || (Number(info.mode) & 0o077) !== 0) {
      throw new UsageError(`Есть ${turnkeySettingsFile(directory)}, но нет файла ключа API Turnkey ${file} (обычный непустой файл с правами только для `
        + 'владельца, 0400 или 0600). Положи файл, который выдал Turnkey, или убери turnkey-settings.json, чтобы выводы подписывал ключ кошелька казино. '
        + 'Ничего не запущено.');
    }
  }
  const treasuryKey = join(directory, 'treasury.key');
  const signer: Record<string, string> = turnkey ? { TURNKEY_API_KEY_FILE: turnkeyApiKeyFile(directory) } : { CHAIN_GATEWAY_TREASURY_KEY_FILE: treasuryKey };
  return { chain, safe, turnkey, script, setup, configFile: safe ? safeNetworksFile(chain, directory) : networksFile(chain, directory), signer };
}

export { createKeyFile } from '../../server/payout-signer/key-file';

export function refuseProduction() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Это инструмент тестовой сети. С NODE_ENV=production он не запускается.');
    process.exit(2);
  }
}

export function chainArgument(argv: string[]): ChainName {
  const at = argv.indexOf('--chain'), value = at >= 0 ? argv[at + 1] : undefined;
  if (value !== 'local' && value !== 'base-sepolia') throw new UsageError('Укажи сеть: --chain local или --chain base-sepolia');
  return value;
}
export function option(argv: string[], name: string) {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}
export class UsageError extends Error {}

/** The address of a key file, read with the gateway's own rules; the error names the file, never the key. */
export function keyAddress(file: string): string {
  try { return gasKeyFileAddress(file); } catch (error) { throw keyError(error, file); }
}
/** A signer of a key file with the gateway's own rules: owner-only file, the key lives only inside the signer. */
export function keySigner(file: string): GasSigner {
  try { return loadGasSigner(file, gasKeyFileAddress(file)); } catch (error) { throw keyError(error, file); }
}
function keyError(error: unknown, file: string) {
  // An empty key file is what a key creation cut off before 18.12.2026 could leave; nothing reads a key from it.
  let empty = false;
  try { empty = lstatSync(file).isFile() && lstatSync(file).size === 0; } catch { /* missing or unreadable: the reader's text */ }
  if (empty) {
    return new Error('Key file ' + file + ' is empty: its creation was cut off. Remove it by hand and run again (the Safe owner key is created '
      + 'again by safe-setup.ts, the other keys by gas-key.ts new).');
  }
  const text = error instanceof Error ? error.message : '';
  // The reader's texts are fixed and name only the variable; here the variable is the file of this tool.
  return new Error(/CHAIN_GATEWAY_GAS_KEY_FILE/.test(text) ? text.replace('CHAIN_GATEWAY_GAS_KEY_FILE', 'Key file ' + file)
    .replace('readable by the service only', 'readable by its owner only (chmod 400)').replace('by the service user', 'by this user') : 'Key file ' + file + ' cannot be used');
}
/** The three test wallets; only their addresses leave this function. */
export function testWallets() {
  return { operator: keyAddress(KEY_FILES.operator), treasury: keyAddress(KEY_FILES.treasury), gasPayer: keyAddress(KEY_FILES.gas) };
}

/** reverted: the provider said the call reverted (code 3, or a revert in its text, which itself is never kept). */
export class RpcError extends Error { constructor(message: string, readonly code?: number, readonly reverted = false) { super(message); } }

function rpcInteger(value: unknown): bigint {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{1,64}$/i.test(value)) throw new RpcError('Invalid number from the test network');
  return BigInt(value);
}

/** JSON-RPC of one provider. Errors name the role of the provider, never its address (a provider address may carry a key). */
export class Rpc {
  private serial = 0;
  readonly #url: string;
  constructor(url: string, readonly role: string) { this.#url = url; }
  async call<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
    const id = ++this.serial;
    const label = `${method}: ${this.role} provider`;
    let body: { id?: number; jsonrpc?: string; result?: T; error?: { code?: number; message?: unknown } };
    try {
      const response = await fetch(this.#url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
      if (!response.ok) throw new RpcError(`${label} answered HTTP ${response.status}`);
      body = await response.json();
    } catch (e) {
      if (e instanceof RpcError) throw e;
      throw new RpcError(`${label} did not return JSON`);
    }
    if (body?.id !== id || body.jsonrpc !== '2.0') throw new RpcError(`${label} answered a different request`);
    // Never forward the remote text. It may echo a URL, credentials or signed transaction bytes.
    if (body.error) {
      const code = typeof body.error.code === 'number' ? body.error.code : undefined;
      throw new RpcError(`${label} refused the request`, code, code === 3 || /revert/i.test(String(body.error.message ?? '')));
    }
    if (!Object.hasOwn(body, 'result')) throw new RpcError(`${label} returned no result`);
    return body.result as T;
  }
  chainId = async () => Number(rpcInteger(await this.call<string>('eth_chainId')));
  balance = async (address: string) => rpcInteger(await this.call<string>('eth_getBalance', [address, 'latest']));
  code = async (address: string) => String(await this.call<string>('eth_getCode', [address, 'latest'])).toLowerCase();
  tokenBalance = async (token: string, owner: string) => rpcInteger(await this.call<string>('eth_call', [{ to: token, data: balanceOfCall(owner) }, 'latest']));
}
export const providers = (chain: ChainName) => ({ primary: new Rpc(CHAINS[chain].primary, 'primary'), secondary: new Rpc(CHAINS[chain].secondary, 'secondary') });
/** The two providers of a chain. */
export type ProviderPair = { primary: Rpc; secondary: Rpc };

/**
 * Reads of the two public providers, which lag each other by a few blocks: how many times a read is made while they differ or one fails
 * (a refusal, HTTP 429, a lost answer), and the pause between the reads. Tests shorten the pause.
 */
export const READ_RETRY = { attempts: 5, waitMs: 2000 };
export const pause = (ms = READ_RETRY.waitMs) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The nonce of the next transaction of `from`: the latest and the pending count at both providers, all four alike, so both have seen the
 * sender's last transaction and nothing of it waits in a pool. Read again while they differ or a provider fails; then nothing is signed.
 */
async function agreedNonce(pair: ProviderPair, from: string) {
  let seen = 'нет ответа';
  for (let i = 0; i < READ_RETRY.attempts; i++) {
    if (i) await pause();
    try {
      const counts = await Promise.all([pair.primary, pair.secondary].flatMap(provider => ['latest', 'pending'].map(async tag =>
        rpcInteger(await provider.call<string>('eth_getTransactionCount', [from, tag])))));
      if (counts.every(count => count === counts[0])) return counts[0];
      seen = counts.join(', ');
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      seen = 'нет ответа';
    }
  }
  throw new RpcError(`Провайдеры не сходятся в номере следующей транзакции ${checksumAddress(from)} (последний, ожидающий у первого и у второго: `
    + `${seen}). Ничего не подписано, повтори позже.`);
}

/** A type 2 transaction of the test tools: any recipient (or none, to create a contract), any value. */
export interface SendTx { to: string | null; data?: string; value?: bigint; gas?: bigint }
const hexBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const hex = (bytes: Uint8Array) => '0x' + Buffer.from(bytes).toString('hex');

export type TestTxTerms = { nonce: string; tip: string; maxFee: string; gasLimit: string };
export type TestTxGuard = {
  /** The attempt kept in the journal, sent again with exactly the same bytes. */
  retry?: TestTxTerms & { hash: string };
  beforeSign(maxGasCost: bigint, unsignedSize: number): Promise<void>;
  beforeSend(hash: string, created: string | null, terms: TestTxTerms): void;
  /** The provider refused the journaled transaction `hash`: true when it never left (the journal then lets the next attempt go). */
  refused?(hash: string): Promise<boolean>;
};
/**
 * The most a test transaction may offer per gas: 5 gwei. Base Sepolia usually asks about 0.005 gwei and the setup offers twice the base fee
 * and a tip, so only a spike of the base fee a thousand times over reaches it; the transaction is then not signed at all.
 */
export const MAX_FEE_PER_GAS = 5_000_000_000n;
/**
 * The most gas one test transaction may reserve, its gas limit times the maximum fee: 0.002 ETH. The largest transaction of the tools, SafeL2
 * through the Safe singleton factory, reserves about 5.9 million gas, about 0.00006 ETH at 0.005 gwei, so the ceiling leaves thirty times
 * that, and a spike cannot take more than a third of the 0.007 ETH a first setup asks the faucet for.
 */
export const MAX_TX_GAS_COST = 2_000_000_000_000_000n;
/** The chain a transaction may go to, the coin its fees are paid in and the most it may cost: a test network here, the others in launch-networks.ts. */
export interface SendLimits { chainId: number; coin: string; maxFeePerGas: bigint; maxTxGasCost: bigint }
export const TEST_SEND: SendLimits = { chainId: 84532, coin: 'ETH', maxFeePerGas: MAX_FEE_PER_GAS, maxTxGasCost: MAX_TX_GAS_COST };
/** The price a transaction offers now: twice the base fee and the tip the provider names, at least 0.001 gwei. */
export async function currentPrice(rpc: Rpc) {
  const block = await rpc.call<{ baseFeePerGas?: string }>('eth_getBlockByNumber', ['latest', false]);
  const base = rpcInteger(block?.baseFeePerGas ?? '0x0');
  let tip = 1_000_000n;
  try { tip = rpcInteger(await rpc.call<string>('eth_maxPriorityFeePerGas')); } catch { /* the default tip of 0.001 gwei */ }
  if (tip < 1_000_000n) tip = 1_000_000n;
  return { tip, maxFee: base * 2n + tip };
}
/** The most gas one transaction may ask for (EIP-7825). */
const MOST_TX_GAS = 16_777_216n;
/** A fifth above the estimate, as far as that limit: the payout module alone takes 13.7 million on Ethereum Sepolia. */
export const roomyGas = (estimate: bigint) => {
  const roomy = estimate + estimate / 5n + 10_000n;
  return estimate < MOST_TX_GAS && roomy > MOST_TX_GAS ? MOST_TX_GAS : roomy;
};
async function quote(rpc: Rpc, from: string, tx: SendTx) {
  const data = tx.data ?? '0x', value = tx.value ?? 0n, { tip, maxFee } = await currentPrice(rpc);
  const estimate = tx.gas ?? rpcInteger(await rpc.call<string>('eth_estimateGas', [{ from, ...(tx.to ? { to: tx.to } : {}), data, value: '0x' + value.toString(16) }]));
  const gasLimit = tx.gas ?? roomyGas(estimate);
  return { tip, maxFee, gasLimit };
}

/** sendWithin for the test tools: never on another chain than the test one, whatever the caller asks for. */
export async function sendAndWait(providers: Rpc | ProviderPair, chainId: number, signer: GasSigner, tx: SendTx, label: string, guard?: TestTxGuard) {
  if (chainId !== TEST_SEND.chainId) throw new RpcError('Неверный номер тестовой сети.');
  return sendWithin(TEST_SEND, providers, signer, tx, label, guard);
}

/**
 * Signs, sends and waits for one transaction of `signer` on the chain of `limits`; returns its receipt. One at a time per sender: the next nonce
 * is read after the previous receipt, which keeps load-balanced public providers in step. With both providers (`providers`) the nonce is
 * the one both agree on (agreedNonce) and the transaction goes through the primary; with one provider, its pending count.
 */
export async function sendWithin(limits: SendLimits, providers: Rpc | ProviderPair, signer: GasSigner, tx: SendTx, label: string,
  guard?: TestTxGuard) {
  const { chainId } = limits;
  const retry = guard?.retry, rpc = providers instanceof Rpc ? providers : providers.primary;
  if (await rpc.chainId() !== chainId) throw new RpcError(chainId === TEST_SEND.chainId ? 'Неверный номер тестовой сети.' : 'Провайдер отвечает номером другой сети. Ничего не подписано.');
  const from = signer.address, data = tx.data ?? '0x', value = tx.value ?? 0n;
  const nonce = providers instanceof Rpc ? rpcInteger(await rpc.call<string>('eth_getTransactionCount', [from, 'pending']))
    : await agreedNonce(providers, from);
  if (retry && String(nonce) !== retry.nonce) throw new RpcError('Номер транзакции отправителя изменился. Проверь предыдущую отправку.');
  const { tip, maxFee, gasLimit } = retry
    ? { tip: BigInt(retry.tip), maxFee: BigInt(retry.maxFee), gasLimit: BigInt(retry.gasLimit) }
    : await quote(rpc, from, tx);
  // A fee spike must not burn the ETH: nothing above the ceilings is signed.
  if (maxFee > limits.maxFeePerGas || gasLimit * maxFee > limits.maxTxGasCost) {
    throw new Error(`${label}: сеть просит слишком дорогой газ (наибольшая цена ${formatGwei(maxFee)} gwei, газ до ${formatEth(gasLimit * maxFee)} ${limits.coin}; `
      + `предел ${formatGwei(limits.maxFeePerGas)} gwei и ${formatEth(limits.maxTxGasCost)} ${limits.coin} на транзакцию). Ничего не подписано, повтори позже.`);
  }
  const fields: RlpItem[] = [BigInt(chainId), nonce, tip, maxFee, gasLimit, tx.to ? hexBytes(normalizeAddress(tx.to)) : new Uint8Array(), value, hexBytes(data), []];
  const unsigned = Uint8Array.of(2, ...rlpEncode(fields));
  await guard?.beforeSign(gasLimit * maxFee, unsigned.length);
  const { yParity, r, s } = signer.sign(keccak256(unsigned));
  const raw = Uint8Array.of(2, ...rlpEncode([...fields, BigInt(yParity), r, s]));
  const hash = hex(keccak256(raw));
  // Only public identifiers leave the signer before broadcast. A lost answer must not lose the deployment address.
  const created = tx.to === null ? '0x' + hex(keccak256(rlpEncode([hexBytes(from), nonce]))).slice(-40) : null;
  if (retry && retry.hash !== hash) throw new RpcError('Повторная транзакция отличается от сохранённой. Отправка остановлена.');
  guard?.beforeSend(hash, created, { nonce: String(nonce), tip: String(tip), maxFee: String(maxFee), gasLimit: String(gasLimit) });
  let answer: string;
  try { answer = await rpc.call<string>('eth_sendRawTransaction', [hex(raw)]); } catch (error) {
    // The provider answered with a refusal (a JSON-RPC error; a lost answer has no code and may still have reached a pool). The journal
    // lets the next attempt go only when neither provider knows the transaction; the same bytes are never sent again in this run.
    if (error instanceof RpcError && error.code !== undefined && guard?.refused) {
      const dropped = await guard.refused(hash);
      throw new RpcError(`${label}: провайдер отказал в транзакции ${hash}. ` + (dropped
        ? 'Её нет ни у одного провайдера: попытка снята с журнала, запусти подготовку снова.'
        : 'Провайдеры её видят: запусти подготовку снова, она дождётся квитанции.'), error.code);
    }
    throw error;
  }
  if (String(answer).toLowerCase() !== hash) throw new RpcError(label + ': the provider answered another transaction hash');
  const started = Date.now();
  for (;;) {
    const receipt = await rpc.call<{ transactionHash: string; status: string; blockNumber: string; contractAddress?: string | null } | null>('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (receipt) {
      if (receipt.transactionHash?.toLowerCase() !== hash) throw new RpcError(label + ': receipt does not match the transaction');
      if (receipt.status !== '0x1') throw new RpcError(label + ': transaction ' + hash + ' reverted', undefined, true);
      const contractAddress = receipt.contractAddress ? normalizeAddress(receipt.contractAddress) : null;
      if (contractAddress !== created) throw new RpcError(label + ': unexpected contract address');
      return { hash, block: rpcInteger(receipt.blockNumber), contractAddress };
    }
    if (Date.now() - started > 180_000) throw new RpcError(label + ': transaction ' + hash + ' is not in a block after 3 minutes');
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

export const mintCall = (to: string, amount: bigint) => '0x40c10f19' + word(to) + word(amount);
export { transferCall };

/** What testnet-setup.ts deployed, so a second run reuses it. */
export interface Deployment {
  chain: ChainName; chainId: number; operator: string; treasury: string; gasPayer: string; factory: string;
  tokens: Record<'USDC' | 'USDT', { contract: string; decimals: 6; blacklist: 'circle' | 'usdt'; contractName: string }>;
  updatedAt: string;
}
export function readDeployment(chain: ChainName, directory = TESTNET_DIR): Deployment | null {
  const file = deploymentFile(chain, directory);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as Deployment;
}
/** Owner-only JSON in the test wallet directory, written whole or not at all. */
export function writePrivateJson(file: string, value: unknown) {
  writePrivateText(file, JSON.stringify(value, null, 2) + '\n');
}

export function writePrivateText(file: string, text: string) {
  const next = file + '.' + randomBytes(6).toString('hex');
  writeFileSync(next, text, { mode: 0o600, flag: 'wx' });
  try { renameSync(next, file); }
  finally { rmSync(next, { force: true }); }
}

/** A decimal amount of whole coins with up to six decimals, as units of a token with `decimals`. */
export function coinUnits(text: string, decimals: number): bigint {
  if (!/^(0|[1-9][0-9]{0,8})([.,][0-9]{1,6})?$/.test(text)) throw new UsageError('Сумма: число монет, до шести знаков после запятой, например 25 или 12,5');
  const [whole, fraction = ''] = text.split(/[.,]/);
  const units = BigInt(whole) * 10n ** 6n + BigInt(fraction.padEnd(6, '0'));
  if (units <= 0n) throw new UsageError('Сумма должна быть больше нуля');
  return units * 10n ** BigInt(decimals - 6);
}
export const formatCoins = (raw: bigint, decimals: number) => {
  const whole = raw / 10n ** BigInt(decimals), fraction = (raw % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '');
  return whole.toString() + (fraction ? ',' + fraction : '');
};
export const formatEth = (wei: bigint) => formatCoins(wei, 18);
export const formatGwei = (wei: bigint) => formatCoins(wei, 9);
/** An EVM address typed by a person: 0x and 40 hex digits, with a correct EIP-55 checksum when it is in mixed case. */
export function typedAddress(text: string | undefined): string {
  if (!text || !/^0x[0-9a-fA-F]{40}$/.test(text)) throw new UsageError('Адрес: 0x и 40 шестнадцатеричных знаков');
  const lower = normalizeAddress(text);
  if (text !== lower && text.slice(2) !== text.slice(2).toUpperCase() && checksumAddress(lower) !== text) throw new UsageError('У адреса не сходится контрольная сумма');
  return lower;
}
