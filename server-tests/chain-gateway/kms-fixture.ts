import { createPublicKey } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import type { KmsPayoutClient } from '../../server/chain-gateway/signer';

// No network or SDK. The fixture accepts only a test key from the calling test.
export const KEY_ARN = 'arn:aws:kms:eu-central-1:000000000000:key/00000000-0000-4000-8000-000000000001';
export const ALGORITHM = 'ECDSA_SHA_256';

export function mockKms(key: Uint8Array) {
  const point = Buffer.from(secp256k1.getPublicKey(key, false));
  const publicKey = createPublicKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'secp256k1', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'),
  } }).export({ format: 'der', type: 'spki' });
  const calls: Parameters<KmsPayoutClient['sign']>[0][] = [];
  const client: KmsPayoutClient = {
    async getPublicKey() {
      return { KeyId: KEY_ARN, KeyUsage: 'SIGN_VERIFY', KeySpec: 'ECC_SECG_P256K1', SigningAlgorithms: [ALGORITHM], PublicKey: publicKey };
    },
    async sign(input) {
      calls.push(input);
      const Signature = secp256k1.sign(input.Message, key, { prehash: false, format: 'der' });
      return { KeyId: KEY_ARN, SigningAlgorithm: ALGORITHM, Signature };
    },
  };
  return { client, publicKey, calls };
}
