// The Safe payout key of the local tests and the demo: the payer of the payout module. It is a KMS key imitated by an isolated child
// process (safe-worker.ts), which holds the key and signs a digest only, and it reaches the payment service as an ordinary DigestPayoutSigner
// of kind 'kms', exactly like the KMS key of the payment service. Test tooling only, refused outside NODE_ENV=test.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { signatureMatches, type DigestPayoutSigner, type PayoutSignature } from '../../server/chain-gateway/signer';

export async function startLocalPayer() {
  if (process.env.NODE_ENV !== 'test') throw Error('The local Safe payout key is test tooling only');
  const child = fork(new URL('./safe-worker.ts', import.meta.url), [], { execArgv: ['--import', 'tsx'],
    env: { NODE_ENV: 'test' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
  let sequence = 0, closed = false;
  const waiting = new Map<number, (value?: unknown) => void>();
  const stop = () => {
    closed = true;
    for (const receive of waiting.values()) receive();
    waiting.clear();
  };
  child.once('error', stop);
  child.once('exit', stop);
  child.on('message', (message: { id: number; value?: unknown }) => waiting.get(message.id)?.(message.value));
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    stop();
    child.kill();
    await exited;
  };
  function request<T>(body?: object) {
    return new Promise<T>((resolve, reject) => {
      if (closed || !child.connected) return reject(Error('Local signer unavailable'));
      const id = sequence++;
      const timer = setTimeout(() => { child.kill(); stop(); }, 10_000);
      waiting.set(id, value => {
        clearTimeout(timer);
        waiting.delete(id);
        if (value === undefined) reject(Error('Local signer refused the request'));
        else resolve(value as T);
      });
      if (body) child.send({ ...body, id }, error => { if (error) stop(); });
    });
  }
  let address: string;
  try { address = await request<string>(); } catch (error) { await close(); throw error; }
  const signer: DigestPayoutSigner = Object.freeze({
    address, kind: 'kms' as const,
    async sign(digest: Uint8Array) {
      const signature = await request<PayoutSignature>({ digest: Uint8Array.from(digest) });
      if (!signatureMatches(digest, signature, address)) throw Error('Wrong payout key signature');
      return signature;
    },
  });
  return { address, close, signer };
}
