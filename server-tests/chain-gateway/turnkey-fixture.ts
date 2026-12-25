import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RLP } from '@ethereumjs/rlp';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { readTronAddress } from '../../server/chain-gateway/tron';

// A local stand-in for the Turnkey API: checks the stamp of every request (P-256 over the exact body with the configured public key) and
// the shape of every body, signs with a secp256k1 key of its own (an independent RLP library builds the signed transaction) and answers
// as a test sets it. No request leaves the machine.

/** Made-up identifiers: never the owner's organization. */
export const ORG = '0b5e7c1a-4d2f-4c3b-9a8e-1f2d3c4b5a69';
export const USER = 'c3a1f2e4-7b6d-4e5f-8a9b-0c1d2e3f4a5b';
export const ACTIVITY = '5f0e1d2c-3b4a-4968-8776-655443322110';
export const SIGN_TYPE = 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2';

/** A fresh P-256 API key: the private scalar and the compressed public point, both in hex, as Turnkey's key file holds them. */
export function apiKeyPair() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const d = Buffer.from(jwk.d!, 'base64url').toString('hex').padStart(64, '0');
  const x = Buffer.from(jwk.x!, 'base64url'), y = Buffer.from(jwk.y!, 'base64url');
  return { privateKey: d, publicKey: (y[y.length - 1] & 1 ? '03' : '02') + x.toString('hex').padStart(64, '0') };
}

export function writeKeyFile(path: string, content: string | Record<string, unknown>, mode = 0o600) {
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  chmodSync(path, mode);
  return path;
}

export const keyFileOf = (pair: { privateKey: string; publicKey: string }) =>
  ({ userName: 'payments', apiKeyName: 'payout signer', publicKey: pair.publicKey, privateKey: pair.privateKey });

const ORDER = secp256k1.Point.CURVE().n;
/** contentType: the Content-Type of the answer (application/json by default, null for none), as a proxy on the way might send it. */
type Answer = { status: number; body?: unknown; raw?: string | Buffer; chunked?: boolean; hang?: boolean; contentType?: string | null };
type Call = { path: string; body: Record<string, unknown> };
export type Tamper = (items: Uint8Array[]) => (Uint8Array | bigint | Uint8Array[])[];

export function activity(status: string, signed?: string, id = ACTIVITY, extra: Record<string, unknown> = {}) {
  return { activity: { id, organizationId: ORG, status, type: SIGN_TYPE,
    result: signed === undefined ? null : { signTransactionResult: { signedTransaction: signed } }, failure: null, ...extra } };
}

export class FakeTurnkey {
  calls: Call[] = [];
  /** Requests whose stamp or body shape was wrong; a test asserts none. */
  faults: string[] = [];
  /** Answers by path; the default answers whoami and signs. */
  answers: Partial<Record<'whoami' | 'sign' | 'poll', (call: Call) => Answer>> = {};
  url = '';
  private server: Server;
  private apiKey: KeyObject;

  constructor(readonly apiPublicKey: string, public walletKey: Uint8Array) {
    this.apiKey = createPublicKey({ key: Buffer.concat([Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex'),
      Buffer.from(apiPublicKey, 'hex')]), format: 'der', type: 'spki' });
    this.server = createServer((request, response) => { void this.handle(request, response); });
  }

  async start() {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = 'http://127.0.0.1:' + (this.server.address() as AddressInfo).port;
    return this;
  }

  async close() {
    this.server.closeAllConnections();
    await new Promise(resolve => this.server.close(resolve));
  }

  /** Signs the unsigned transaction (hex without 0x), after `tamper` changed its items, with `key` (the wallet's by default). */
  sign(unsignedHex: string, tamper?: Tamper, key = this.walletKey, highS = false, extra?: Uint8Array) {
    const bytes = Buffer.from(unsignedHex, 'hex');
    assert.equal(bytes[0], 2);
    const items = RLP.decode(bytes.subarray(1)) as Uint8Array[];
    const fields = tamper ? tamper(items) : items;
    const unsigned = Buffer.concat([Buffer.of(2), Buffer.from(RLP.encode(fields as never))]);
    const signature = secp256k1.sign(keccak256(unsigned), key, { prehash: false, lowS: true, format: 'recovered' });
    let yParity = BigInt(signature[0]), s = BigInt('0x' + Buffer.from(signature.subarray(33, 65)).toString('hex'));
    const r = BigInt('0x' + Buffer.from(signature.subarray(1, 33)).toString('hex'));
    if (highS) { s = ORDER - s; yParity ^= 1n; }
    const all = [...fields, yParity, r, s, ...(extra ? [extra] : [])];
    return '02' + Buffer.from(RLP.encode(all as never)).toString('hex');
  }

  /** The same for the raw data of a TRON transaction: packed with its signature as a node takes it, or (`bare`) the 65 bytes of the signature alone. */
  signTron(rawHex: string, bare = false, key = this.walletKey, v = 0) {
    const raw = Buffer.from(rawHex, 'hex'), length = (n: number) => n < 128 ? Buffer.of(n) : Buffer.of(n & 127 | 128, n >> 7);
    const [parity, ...rs] = secp256k1.sign(createHash('sha256').update(raw).digest(), key, { prehash: false, format: 'recovered' });
    const signature = Buffer.from([...rs, parity + v]);
    return (bare ? signature : Buffer.concat([Buffer.of(0x0a), length(raw.length), raw, Buffer.of(0x12), length(65), signature])).toString('hex');
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8'), path = request.url ?? '';
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { this.faults.push(path + ': body is not JSON'); }
    this.checkStamp(path, String(request.headers['x-stamp'] ?? ''), raw);
    if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json') this.faults.push(path + ': method or content type');
    const call = { path, body };
    this.calls.push(call);
    let answer: Answer;
    try { answer = this.answer(path, body, call); } catch (error) {
      // A failed assertion of a test's answer: recorded, and answered so that the signer refuses.
      this.faults.push(path + ': ' + (error as Error).message);
      answer = { status: 400, body: { message: 'fake' } };
    }
    if (answer.hang) return;
    const headers: Record<string, string> = answer.contentType === null ? {} : { 'Content-Type': answer.contentType ?? 'application/json' };
    if (answer.chunked) {
      response.writeHead(answer.status, headers);
      const text = Buffer.from(answer.raw ?? JSON.stringify(answer.body));
      for (let at = 0; at < text.length; at += 8192) response.write(text.subarray(at, at + 8192));
      response.end();
      return;
    }
    const text = answer.raw ?? (answer.body === undefined ? '' : JSON.stringify(answer.body));
    response.writeHead(answer.status, headers);
    response.end(text);
  }

  private answer(path: string, body: Record<string, unknown>, call: Call): Answer {
    let answer: Answer;
    if (path === '/public/v1/query/whoami') {
      this.shape(path, body, ['organizationId']);
      answer = this.answers.whoami?.(call) ?? { status: 200, body: { organizationId: ORG, organizationName: 'Royal test', userId: USER, username: 'payments' } };
    } else if (path === '/public/v1/submit/sign_transaction') {
      this.shape(path, body, ['organizationId', 'parameters', 'timestampMs', 'type']);
      const p = body.parameters as Record<string, unknown>;
      this.shape(path + ' parameters', p, ['signWith', 'type', 'unsignedTransaction']);
      const tron = p?.type === 'TRANSACTION_TYPE_TRON', stale = typeof body.timestampMs !== 'string' || !/^[1-9][0-9]{12}$/.test(body.timestampMs) || Math.abs(Number(body.timestampMs) - Date.now()) > 60_000;
      if (tron) {
        if (body.type !== SIGN_TYPE || stale || !/^0a([0-9a-f]{2})+$/.test(String(p.unsignedTransaction)) || readTronAddress(String(p.signWith)) === null) this.faults.push(path + ': parameters');
      } else if (body.type !== SIGN_TYPE || p?.type !== 'TRANSACTION_TYPE_ETHEREUM' || typeof p?.unsignedTransaction !== 'string'
        || !/^02([0-9a-f]{2})+$/.test(p.unsignedTransaction) || typeof p.signWith !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(p.signWith)
        || p.signWith === p.signWith.toLowerCase() || stale) this.faults.push(path + ': parameters');
      answer = this.answers.sign?.(call) ?? { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', tron ? this.signTron(String(p.unsignedTransaction)) : this.sign(String(p?.unsignedTransaction))) };
    } else if (path === '/public/v1/query/get_activity') {
      this.shape(path, body, ['activityId', 'organizationId']);
      answer = this.answers.poll?.(call) ?? { status: 404, body: { message: 'no such activity' } };
    } else {
      this.faults.push(path + ': unknown path');
      answer = { status: 404 };
    }
    if (body.organizationId !== ORG) this.faults.push(path + ': organization');
    return answer;
  }

  private shape(path: string, body: unknown, keys: string[]) {
    if (!body || typeof body !== 'object' || Object.keys(body).sort().join(',') !== keys.join(',')) this.faults.push(path + ': keys');
  }

  private checkStamp(path: string, header: string, raw: string) {
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(header)) throw new Error('not base64url without padding');
      const stamp = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as Record<string, string>;
      if (Object.keys(stamp).join(',') !== 'publicKey,scheme,signature' || stamp.publicKey !== this.apiPublicKey
        || stamp.scheme !== 'SIGNATURE_SCHEME_TK_API_P256' || !/^[0-9a-f]+$/.test(stamp.signature)) throw new Error('stamp fields');
      if (!verify('sha256', Buffer.from(raw, 'utf8'), { key: this.apiKey, dsaEncoding: 'der' }, Buffer.from(stamp.signature, 'hex'))) {
        throw new Error('signature');
      }
    } catch (error) {
      this.faults.push(path + ': stamp ' + (error as Error).message);
    }
  }
}

/** A wallet key and its address, for the fake to sign with. */
export function walletKey() {
  const key = secp256k1.utils.randomSecretKey();
  const point = secp256k1.getPublicKey(key, false);
  return { key, address: '0x' + Buffer.from(keccak256(point.subarray(1))).toString('hex').slice(24) };
}
