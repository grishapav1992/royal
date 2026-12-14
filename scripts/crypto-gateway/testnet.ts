import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
// Git checkout, never printed. Provider addresses are never printed either. Test networks only: chain id 84532.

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
  const text = error instanceof Error ? error.message : '';
  // The reader's texts are fixed and name only the variable; here the variable is the file of this tool.
  return new Error(/CHAIN_GATEWAY_GAS_KEY_FILE/.test(text) ? text.replace('CHAIN_GATEWAY_GAS_KEY_FILE', 'Key file ' + file)
    .replace('readable by the service only', 'readable by its owner only (chmod 400)').replace('by the service user', 'by this user') : 'Key file ' + file + ' cannot be used');
}
/** The three test wallets; only their addresses leave this function. */
export function testWallets() {
  return { operator: keyAddress(KEY_FILES.operator), treasury: keyAddress(KEY_FILES.treasury), gasPayer: keyAddress(KEY_FILES.gas) };
}

export class RpcError extends Error { constructor(message: string, readonly code?: number) { super(message); } }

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
    let body: { id?: number; jsonrpc?: string; result?: T; error?: { code?: number } };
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
    if (body.error) throw new RpcError(`${label} refused the request`, typeof body.error.code === 'number' ? body.error.code : undefined);
    if (!Object.hasOwn(body, 'result')) throw new RpcError(`${label} returned no result`);
    return body.result as T;
  }
  chainId = async () => Number(rpcInteger(await this.call<string>('eth_chainId')));
  balance = async (address: string) => rpcInteger(await this.call<string>('eth_getBalance', [address, 'latest']));
  code = async (address: string) => String(await this.call<string>('eth_getCode', [address, 'latest'])).toLowerCase();
  tokenBalance = async (token: string, owner: string) => rpcInteger(await this.call<string>('eth_call', [{ to: token, data: balanceOfCall(owner) }, 'latest']));
}
export const providers = (chain: ChainName) => ({ primary: new Rpc(CHAINS[chain].primary, 'primary'), secondary: new Rpc(CHAINS[chain].secondary, 'secondary') });

/** A type 2 transaction of the test tools: any recipient (or none, to create a contract), any value. */
export interface SendTx { to: string | null; data?: string; value?: bigint; gas?: bigint }
const hexBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const hex = (bytes: Uint8Array) => '0x' + Buffer.from(bytes).toString('hex');

export type TestTxTerms = { nonce: string; tip: string; maxFee: string; gasLimit: string };
export type TestTxGuard = {
  retry?: TestTxTerms & { hash: string };
  beforeSign(maxGasCost: bigint, unsignedSize: number): Promise<void>;
  beforeSend(hash: string, created: string | null, terms: TestTxTerms): void;
};
async function quote(rpc: Rpc, from: string, tx: SendTx) {
  const data = tx.data ?? '0x', value = tx.value ?? 0n;
  const block = await rpc.call<{ baseFeePerGas?: string }>('eth_getBlockByNumber', ['latest', false]);
  const base = rpcInteger(block?.baseFeePerGas ?? '0x0');
  let tip = 1_000_000n;
  try { tip = rpcInteger(await rpc.call<string>('eth_maxPriorityFeePerGas')); } catch { /* the default tip of 0.001 gwei */ }
  if (tip < 1_000_000n) tip = 1_000_000n;
  const maxFee = base * 2n + tip;
  const estimate = tx.gas ?? rpcInteger(await rpc.call<string>('eth_estimateGas', [{ from, ...(tx.to ? { to: tx.to } : {}), data, value: '0x' + value.toString(16) }]));
  const gasLimit = tx.gas ?? estimate + estimate / 5n + 10_000n;
  return { tip, maxFee, gasLimit };
}

/**
 * Signs, sends and waits for one transaction of `signer` on the chain; returns its receipt. One at a time per sender: the next nonce
 * is read after the previous receipt, which keeps load-balanced public providers in step.
 */
export async function sendAndWait(rpc: Rpc, chainId: number, signer: GasSigner, tx: SendTx, label: string,
  guard?: TestTxGuard) {
  const retry = guard?.retry;
  if (chainId !== CHAINS.local.chainId || await rpc.chainId() !== chainId) throw new RpcError('Неверный номер тестовой сети.');
  const from = signer.address, data = tx.data ?? '0x', value = tx.value ?? 0n;
  const nonce = rpcInteger(await rpc.call<string>('eth_getTransactionCount', [from, 'pending']));
  if (retry && String(nonce) !== retry.nonce) throw new RpcError('Номер транзакции оператора изменился. Проверь предыдущую отправку.');
  const { tip, maxFee, gasLimit } = retry
    ? { tip: BigInt(retry.tip), maxFee: BigInt(retry.maxFee), gasLimit: BigInt(retry.gasLimit) }
    : await quote(rpc, from, tx);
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
  const answer = await rpc.call<string>('eth_sendRawTransaction', [hex(raw)]);
  if (String(answer).toLowerCase() !== hash) throw new RpcError(label + ': the provider answered another transaction hash');
  const started = Date.now();
  for (;;) {
    const receipt = await rpc.call<{ transactionHash: string; status: string; blockNumber: string; contractAddress?: string | null } | null>('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (receipt) {
      if (receipt.transactionHash?.toLowerCase() !== hash) throw new RpcError(label + ': receipt does not match the transaction');
      if (receipt.status !== '0x1') throw new RpcError(label + ': transaction ' + hash + ' reverted');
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
/** An EVM address typed by a person: 0x and 40 hex digits, with a correct EIP-55 checksum when it is in mixed case. */
export function typedAddress(text: string | undefined): string {
  if (!text || !/^0x[0-9a-fA-F]{40}$/.test(text)) throw new UsageError('Адрес: 0x и 40 шестнадцатеричных знаков');
  const lower = normalizeAddress(text);
  if (text !== lower && text.slice(2) !== text.slice(2).toUpperCase() && checksumAddress(lower) !== text) throw new UsageError('У адреса не сходится контрольная сумма');
  return lower;
}
