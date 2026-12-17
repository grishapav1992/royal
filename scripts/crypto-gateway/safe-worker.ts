// Isolated local signing process of the Safe payout key: an imitation of the KMS key that signs the payout transactions. No network
// listener, files, RPC client or AWS SDK. Like KMS it signs a 32-byte digest and nothing else; what the key may do on chain is decided by
// the payout module (only pay, within the module's limits) and by the payment service, which builds and checks every transaction.
import { privateToAddress } from '@ethereumjs/util';
import { KEY_ARN, mockKms } from '../../server-tests/chain-gateway/kms-fixture';
import { createKmsTreasurySigner, randomGasKey } from '../../server/chain-gateway/signer';

if (!process.send || process.env.NODE_ENV !== 'test') throw Error('Local test IPC only');
const key = randomGasKey();
const address = '0x' + Buffer.from(privateToAddress(key)).toString('hex');
const { client, calls } = mockKms(key);
const signer = await createKmsTreasurySigner(client, KEY_ARN, address);

process.on('disconnect', () => { key.fill(0); process.exit(0); });
process.on('message', async (request: { id: number; digest?: unknown }) => {
  try {
    if (request.digest instanceof Uint8Array && request.digest.length === 32) {
      const signature = await signer.sign(request.digest);
      calls.length = 0;
      process.send!({ id: request.id, value: signature });
      return;
    }
  } catch { /* No request data or cryptographic errors leave the worker. */ }
  process.send!({ id: request.id, error: true });
});
process.send({ id: 0, value: address });
