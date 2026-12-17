import { fork } from 'node:child_process';
import { once } from 'node:events';
import { ecrecover, publicToAddress } from '@ethereumjs/util';
import { signingDigest, type SweepSignature, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { pad, payCall, paymentWords, quoteCall, readQuote, withdrawal, type Permission, type Withdrawal } from './safe-abi';

export async function startLocalRelay() {
  if (process.env.NODE_ENV !== 'test') throw Error('The Safe relay is local test tooling only');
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
  const permissions = new Map<string, { call: string; epoch: bigint }>();
  return {
    address, close,
    async attach(treasury: string, module: string, token: string, owner: string) {
      await request({ module, owner });
      return {
        harness: 'local-safe' as const, kind: 'kms' as const, address, treasury, module, token, quoteCall, readQuote,
        authorize(w: Withdrawal, proof: Permission, epoch: bigint) {
          permissions.set(paymentWords(w), { call: payCall(w, proof), epoch });
        },
        payment(id: string, player: string, recipient: string, amount: bigint) {
          return permissions.get(paymentWords(withdrawal(id, player, recipient, amount)))?.call ?? null;
        },
        async signTransaction(fields: SweepTxFields) {
          const epoch = permissions.get(fields.data.slice(10, 266))?.epoch ?? 0n;
          const signature = await request<SweepSignature>({ fields, epoch });
          const pub = ecrecover(signingDigest(fields), BigInt(signature.yParity) + 27n,
            Buffer.from(pad(signature.r), 'hex'), Buffer.from(pad(signature.s), 'hex'));
          if ('0x' + Buffer.from(publicToAddress(pub)).toString('hex') !== address) throw Error('Wrong relay signature');
          return signature;
        },
      };
    },
  };
}
