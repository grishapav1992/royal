import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ecrecover, privateToAddress, publicToAddress } from '@ethereumjs/util';
import { createKmsTreasurySigner, SignerFault, type KmsPayoutClient } from '../../server/chain-gateway/signer';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { ALGORITHM, KEY_ARN, mockKms } from './kms-fixture';

const key = secp256k1.utils.randomSecretKey();
const treasury = '0x' + Buffer.from(privateToAddress(key)).toString('hex');
const digest = keccak256(new TextEncoder().encode('test payment'));
const scalar = (n: bigint) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
const order = secp256k1.Point.CURVE().n;
const create = (client: KmsPayoutClient) => createKmsTreasurySigner(client, KEY_ARN, treasury);
const concealed = (error: unknown) => error instanceof SignerFault && !/private-canary|arn:aws/.test(inspect(error));

test('KMS pins the key ARN and signs the original Keccak digest, with Ethereum recovery and low S for either DER form', async () => {
  const { client, calls } = mockKms(key);
  const get = client.getPublicKey, sign = client.sign;
  let reads = 0;
  client.getPublicKey = async (input, options) => {
    reads++;
    assert.deepEqual(input, { KeyId: KEY_ARN });
    return get(input, options);
  };
  let high = false;
  client.sign = async (input, options) => {
    const reply = await sign(input, options);
    const sig = secp256k1.Signature.fromBytes(reply.Signature!, 'der');
    return { ...reply, Signature: high ? new secp256k1.Signature(sig.r, order - sig.s).toBytes('der') : reply.Signature };
  };
  const signer = await create(client);
  assert.equal(signer.kind, 'kms');
  assert.equal(signer.address, treasury);
  assert.ok(Object.isFrozen(signer));
  const first = await signer.sign(digest);
  high = true;
  assert.deepEqual(await signer.sign(digest), first);
  assert.equal(reads, 1);
  assert.equal(calls.length, 2);
  for (const call of calls) assert.deepEqual(call, { KeyId: KEY_ARN, SigningAlgorithm: ALGORITHM, MessageType: 'DIGEST', Message: digest });
  assert.ok(first.s > 0n && first.s <= order / 2n);
  const pub = ecrecover(digest, 27n + BigInt(first.yParity), scalar(first.r), scalar(first.s));
  assert.deepEqual(publicToAddress(pub), privateToAddress(key));
});

test('rejects aliases and bad destinations before calling KMS, and refuses a different treasury', async () => {
  const { client } = mockKms(key);
  const get = client.getPublicKey;
  let count = 0;
  client.getPublicKey = async (...args) => { count++; return get(...args); };
  for (const id of ['alias/treasury', KEY_ARN.replace(':key/', ':alias/'), '', KEY_ARN + '\n']) {
    await assert.rejects(createKmsTreasurySigner(client, id, treasury), concealed);
  }
  await assert.rejects(createKmsTreasurySigner(client, KEY_ARN, 'bad-address'), concealed);
  assert.equal(count, 0);
  await assert.rejects(createKmsTreasurySigner(client, KEY_ARN, '0x' + '1'.repeat(40)), concealed);
  assert.equal(count, 1);
});

test('the public key must match the key ARN, signing role, algorithm, curve and canonical SPKI bytes', async () => {
  const { client, publicKey, calls } = mockKms(key);
  const wrongCurve = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' });
  for (const bad of [{ KeyId: 'private-canary' }, { KeySpec: 'ECC_NIST_P256' }, { KeyUsage: 'ENCRYPT_DECRYPT' },
    { SigningAlgorithms: ['ECDSA_SHA_384'] }, { SigningAlgorithms: undefined }, { PublicKey: undefined },
    { PublicKey: wrongCurve }, { PublicKey: publicKey.subarray(1) }, { PublicKey: Buffer.concat([publicKey, Buffer.alloc(1)]) }]) {
    await assert.rejects(create({ ...client, getPublicKey: async (...args) => ({ ...await client.getPublicKey(...args), ...bad }) }), concealed);
  }
  assert.equal(calls.length, 0);
});

test('the signer rejects malformed input before signing and refuses wrong, stale, rehashed and malformed signatures', async () => {
  const { client, calls } = mockKms(key);
  const signer = await create(client);
  for (const len of [0, 31, 33]) await assert.rejects(signer.sign(new Uint8Array(len)), concealed);
  assert.equal(calls.length, 0);
  const der = secp256k1.sign(digest, key, { prehash: false, format: 'der' });
  for (const bad of [{ KeyId: 'private-canary' }, { SigningAlgorithm: 'ECDSA_SHA_384' }, { Signature: undefined },
    { Signature: Uint8Array.of(48, 6, 2, 1, 0, 2, 1, 1) }, { Signature: Buffer.concat([der, Buffer.alloc(1)]) },
    { Signature: secp256k1.sign(digest, key, { format: 'der' }) },
    { Signature: secp256k1.sign(digest, secp256k1.utils.randomSecretKey(), { prehash: false, format: 'der' }) },
    { Signature: secp256k1.sign(new Uint8Array(32), key, { prehash: false, format: 'der' }) }]) {
    const broken = await create({ ...client, sign: async () => ({ KeyId: KEY_ARN, SigningAlgorithm: ALGORITHM, Signature: der, ...bad }) });
    await assert.rejects(broken.sign(digest), concealed);
  }
});

test('a provider cannot replace the digest in place or leak its diagnostics through signer or errors', async () => {
  const { client, calls } = mockKms(key);
  const signer = await create({ ...client, sign: async (input, options) => {
    input.Message.fill(0);
    return client.sign(input, options);
  } });
  const copy = Uint8Array.from(digest);
  await assert.rejects(signer.sign(copy), concealed);
  assert.deepEqual(copy, digest);
  assert.equal(calls.length, 1);
  const fail = async () => { throw new Error('private-canary ' + KEY_ARN); };
  await assert.rejects(create({ ...client, getPublicKey: fail }), concealed);
  const offline = await create({ ...client, sign: fail });
  await assert.rejects(offline.sign(digest), concealed);
  assert.deepEqual(Object.keys(offline), ['address', 'kind']);
  assert.doesNotMatch([JSON.stringify(offline), inspect(offline), inspect(offline, { customInspect: false, showHidden: true })].join(' '),
    /private-canary|arn:aws/);
});

test('a hung client aborts on both calls and does not retry', async () => {
  const { client } = mockKms(key);
  let aborted = 0;
  const hang = (_: unknown, { abortSignal }: { abortSignal: AbortSignal }) => new Promise<never>(() => {
    abortSignal.addEventListener('abort', () => aborted++);
  });
  await assert.rejects(createKmsTreasurySigner({ ...client, getPublicKey: hang }, KEY_ARN, treasury, 40), concealed);
  const signer = await createKmsTreasurySigner({ ...client, sign: hang }, KEY_ARN, treasury, 40);
  await assert.rejects(signer.sign(digest), concealed);
  assert.equal(aborted, 2);
});
