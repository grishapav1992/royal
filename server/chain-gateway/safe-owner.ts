import { keccak256 } from './keccak';
import { signatureMatches } from './signer';
import { word } from './transaction';

// A transaction of the owner's Safe 1.5.0 that the phone only signs, on the site of Safe, and somebody else sends: the hash the owners sign,
// where the site keeps their signatures, which of them the Safe takes, and execTransaction with them. Shared by the payment service, which
// sends the casino's own money this way (casino.ts), and by the owner's commands (scripts/crypto-gateway/safe-transaction.ts). A phone wallet
// that sent such a transaction itself might connect a smart account (EIP-7702) to the owner, as MetaMask did in the rehearsal of 21.12.2026.

const bytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const keccakHex = (value: string) => '0x' + Buffer.from(keccak256(bytes(value))).toString('hex');
const keccakText = (text: string) => '0x' + Buffer.from(keccak256(new TextEncoder().encode(text))).toString('hex');
const selector = (signature: string) => keccakText(signature).slice(0, 10);
const dynamic = (data: string) => word(BigInt(data.length / 2)) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');

export const SAFE_NONCE = selector('nonce()'), SAFE_THRESHOLD = selector('getThreshold()');
/** ExecutionSuccess(bytes32 indexed txHash, uint256 payment) of the Safe: the transaction with this hash went through. */
export const EXECUTION_SUCCESS_TOPIC = keccakText('ExecutionSuccess(bytes32,uint256)');

/** getTransactionHash of a plain call from the Safe (value 0, no refund) at `nonce`, to compare with safeTransactionHash. */
export const transactionHashCall = (to: string, data: string, nonce: bigint) =>
  selector('getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)')
    + word(to) + word(0n) + word(320n) + word(0n).repeat(6) + word(nonce) + dynamic(data.replace(/^0x/, ''));

/**
 * The EIP-712 hash of a Safe 1.5.0 transaction calling `to` with `data` (value 0, a plain call, no refund) at the Safe's `nonce`: what an
 * owner signs. Computed here and compared with the Safe's own getTransactionHash before the owner is asked to sign it.
 */
export function safeTransactionHash(chainId: number, safe: string, to: string, data: string, nonce: bigint) {
  const domain = keccakHex(keccakText('EIP712Domain(uint256 chainId,address verifyingContract)').slice(2) + word(BigInt(chainId)) + word(safe));
  const typeHash = keccakText('SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,'
    + 'address gasToken,address refundReceiver,uint256 nonce)');
  const message = keccakHex(typeHash.slice(2) + word(to) + word(0n) + keccakHex(data).slice(2) + word(0n).repeat(6) + word(nonce));
  return keccakHex('1901' + domain.slice(2) + message.slice(2));
}

/** execTransaction of the Safe calling `to` with `data` (value 0, a plain call, no refund) with `signatures` of ownerSignatures. */
export function safeExecCall(to: string, data: string, signatures: string) {
  const body = dynamic(data.replace(/^0x/, ''));
  return selector('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')
    + word(to) + word(0n) + word(320n) + word(0n).repeat(6) + word(320n + BigInt(body.length / 2)) + body + dynamic(signatures.replace(/^0x/, ''));
}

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
/** The file of the Transaction Builder for one plain call: the owner loads it instead of typing. */
export function transactionFile(o: { chainId: number; safe: string; to: string; data: string; name: string; description: string; createdAt: number }) {
  const batch = { version: '1.0', chainId: String(o.chainId), createdAt: o.createdAt,
    meta: { name: o.name, description: o.description, createdFromSafeAddress: o.safe, createdFromOwnerAddress: '' },
    transactions: [{ to: o.to, value: '0', data: o.data, contractMethod: null, contractInputsValues: null }] };
  return { ...batch, meta: { ...batch.meta, checksum: batchChecksum(batch) } };
}

/**
 * Where the site of Safe keeps a Safe transaction that is signed and not sent: the Safe Queue Service, which takes over the signatures from
 * the Safe Transaction Service, and the Transaction Service itself while both run and copy each other (docs.safe.global, Safe Queue Service
 * migration, 22.12.2026). Both are read without a key, which the services allow for a few requests; one look makes two.
 * `service`: the name of the network in the address of the services.
 */
export const safeServiceUrls = (service: string, hash: string) => [`https://api.safe.global/queue/api/v1/multisig-transactions/${hash}`,
  `https://api.safe.global/tx-service/${service}/api/v1/multisig-transactions/${hash}/`];
/**
 * What the services say about a Safe transaction hash, unchecked: its signatures, and the transaction of the network that carried it out.
 * Neither is trusted: ownerSignatures checks the signatures, and the receipt of the network says what was carried out.
 */
export interface SafeFound { signatures: string[]; executed: string | null }
export type SafeLookup = (hash: string) => Promise<SafeFound>;
/** The services did not answer: the signature may lie in the one that is silent, so the owner is told to look again, not to sign again. */
export class SafeServiceSilent extends Error {
  constructor(readonly busy: boolean) { super('Safe services did not answer'); this.name = 'SafeServiceSilent'; }
}
/** The services of Safe for a network. Nothing found while one of them failed throws SafeServiceSilent. */
export function safeLookup(service: string, get: typeof fetch = fetch, timeoutMs = 20_000): SafeLookup {
  return async hash => {
    const signatures: string[] = [];
    let executed: string | null = null, failed = false, busy = false;
    for (const url of safeServiceUrls(service, hash)) {
      let response: Response;
      try { response = await get(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); } catch { failed = true; continue; }
      if (response.status === 404) continue;
      if (response.status === 429) busy = true;
      let body: Record<string, unknown> = {};
      try {
        const text = response.ok ? await response.text() : '';
        if (text.length <= 1_000_000) body = JSON.parse(text) as Record<string, unknown> ?? {};
      } catch { /* no answer */ }
      const { confirmations, isExecuted, transactionHash } = body;
      if (isExecuted === true && typeof transactionHash === 'string' && /^0x[0-9a-f]{64}$/i.test(transactionHash)) executed = transactionHash.toLowerCase();
      if (!Array.isArray(confirmations)) { failed = true; continue; }
      for (const c of confirmations as { signature?: unknown }[]) if (typeof c?.signature === 'string') signatures.push(c.signature);
    }
    if (failed && !signatures.length && !executed) throw new SafeServiceSilent(busy);
    return { signatures, executed };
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
