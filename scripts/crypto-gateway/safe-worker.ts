// Isolated local signing process. No network listener, files, RPC client or AWS SDK.
import { ecrecover, privateToAddress, publicToAddress } from '@ethereumjs/util';
import { KEY_ARN, mockKms } from '../../server-tests/chain-gateway/kms-fixture';
import { createKmsTreasurySigner, randomGasKey } from '../../server/chain-gateway/signer';
import { signingDigest, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { LOCAL_CHAIN, ownerDigest, PAY } from './safe-abi';

if (!process.send || process.env.NODE_ENV !== 'test') throw Error('Local test IPC only');
const key = randomGasKey();
const address = '0x' + Buffer.from(privateToAddress(key)).toString('hex');
const { client, calls } = mockKms(key);
const signer = await createKmsTreasurySigner(client, KEY_ARN, address);
const valid = (value: string) => /^0x[0-9a-f]{40}$/.test(value) && BigInt(value) !== 0n;
let moduleAddress: string | undefined, device: string | undefined;

function allowed(f: SweepTxFields, epoch: bigint) {
  if (!moduleAddress || !device || f.type !== 2 || f.chainId !== LOCAL_CHAIN || f.nonce < 0n || f.nonce >= 2n ** 64n
    || f.gasLimit > 300_000n || f.tip < 0n || f.maxFee < f.tip || f.maxFee > 1_000_000_000n) return false;
  if (f.to === address) return f.data === '0x' && f.gasLimit === 21_000n;
  if (f.to !== moduleAddress || f.gasLimit <= 21_000n || !f.data.startsWith(PAY) || !/^[0-9a-f]{512}$/.test(f.data.slice(10))) return false;
  const [id, player, target, amount, expiry, parity, r, s] = f.data.slice(10).match(/.{64}/g)!;
  const number = (word: string) => BigInt('0x' + word);
  const w = { id, player, recipient: '0x' + target.slice(24), amount: number(amount) };
  if (!target.startsWith('0'.repeat(24)) || !valid(w.recipient) || w.amount <= 0n || w.amount >= 2n ** 128n
    || number(expiry) >= 2n ** 64n || ![27n, 28n].includes(number(parity))) return false;
  const message = ownerDigest(moduleAddress, w, number(expiry), epoch);
  const pub = ecrecover(message, number(parity), Buffer.from(r, 'hex'), Buffer.from(s, 'hex'));
  return '0x' + Buffer.from(publicToAddress(pub)).toString('hex') === device;
}

process.on('disconnect', () => { key.fill(0); process.exit(0); });
process.on('message', async (request: { id: number; module?: string; owner?: string; fields?: SweepTxFields; epoch: bigint }) => {
  try {
    if (!moduleAddress && !request.fields && request.module && request.owner && valid(request.module) && valid(request.owner)
      && new Set([address, request.module, request.owner]).size === 3) {
      moduleAddress = request.module;
      device = request.owner;
      process.send!({ id: request.id, value: true });
      return;
    }
    if (request.fields && allowed(request.fields, request.epoch)) {
      const signature = await signer.sign(signingDigest(request.fields));
      calls.length = 0;
      process.send!({ id: request.id, value: signature });
      return;
    }
  } catch { /* No request data or cryptographic errors leave the worker. */ }
  process.send!({ id: request.id, error: true });
});
process.send({ id: 0, value: address });
