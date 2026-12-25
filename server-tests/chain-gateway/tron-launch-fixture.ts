import type { TestContext } from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hex, pad, selector } from '../../scripts/crypto-gateway/evm-node';
import { READ_RETRY } from '../../scripts/crypto-gateway/testnet';
import { NILE, TRON, TRON_WAIT, TronRpc, type TronPair } from '../../scripts/crypto-gateway/tron-chain';
import { launchTron, tronCode, tronSettings, type TronSettings } from '../../scripts/crypto-gateway/tron-launch';
import { TronNode } from '../../scripts/crypto-gateway/tron-node';
import { operateTron, type TronOperation } from '../../scripts/crypto-gateway/tron-operation';
import { signedBy, type Phone, type PhoneRequest } from '../../scripts/crypto-gateway/tron-phone';
import { checksumAddress } from '../../server/chain-gateway/address';
import { tronAddress } from '../../server/chain-gateway/tron';
import { COMPILED } from './evm-node';
import { TRX, typedHash, wallet, type TypedData } from './tron-fixture';

// The launch (scripts/crypto-gateway/tron-launch.ts) and the orders after it (tron-operation.ts) on the local node of TRON: the settings file of the
// documents, filled in, two providers over the interface real nodes have, and phones that are keys of the test. No network, no money.
// Not a test file itself: the test glob takes *.test.ts only.
READ_RETRY.waitMs = 2;
TRON_WAIT.lookMs = 1;

export const EXAMPLE = readFileSync(new URL('../../docs/crypto-gateway-launch-tron.example.json', import.meta.url), 'utf8');
export type File = { deployer: unknown; vault: { owners: unknown[]; threshold: unknown }; limits: Record<string, unknown>;
  gateway: Record<string, unknown> & { gasPayer: unknown; turnkey?: Record<string, unknown>; signingServer?: Record<string, unknown>;
    networks: (Record<string, unknown> & { sweep: Record<string, unknown>; payout: Record<string, unknown>; tokens: Record<string, unknown>[] })[] } };
export const KEYS = { deployer: wallet('launch deployer'), phone: wallet('launch phone'), gas: wallet('launch gas'), payer: wallet('launch payer'), reserve: wallet('launch reserve') };
/** The example of the documents, filled in as the owner fills it: the phone as MetaMask shows it, the others as TRON does. */
export function filled(edit?: (file: File) => void) {
  const file = JSON.parse(EXAMPLE) as File, g = file.gateway;
  file.deployer = tronAddress(KEYS.deployer.address);
  file.vault.owners = [checksumAddress(KEYS.phone.address)];
  g.gasPayer = tronAddress(KEYS.gas.address);
  g.telegram = { chatId: '555000111' };
  g.turnkey = { organizationId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', apiPublicKey: '02' + 'ab'.repeat(32), signWith: tronAddress(KEYS.payer.address) };
  g.signingServer = { address: tronAddress(KEYS.reserve.address), url: 'https://signer.example.com' };
  edit?.(file);
  return JSON.stringify(file);
}
/** What a wallet answers to eth_signTypedData_v4: it reads the typed data itself and never sees our digest. */
export const signature = (key: { key: Uint8Array }, typedData: unknown) => {
  const s = secp256k1.sign(typedHash(JSON.parse(JSON.stringify(typedData)) as TypedData), key.key, { prehash: false, format: 'recovered' });
  return '0x' + hex(s.slice(1)) + (27 + s[0]).toString(16);
};
/** Phones that sign whatever they are shown; `seen` keeps it. */
export function phones(...keys: { key: Uint8Array; address: string }[]): Phone & { seen: PhoneRequest[] } {
  const seen: PhoneRequest[] = [];
  return Object.assign(async (request: PhoneRequest) => {
    seen.push(request);
    return new Map(keys.map(k => [k.address, signedBy(signature(k, request.typedData), request.hash, [k.address])!.signature]));
  }, { seen });
}

/** The two providers, and how each of them fails. */
export interface Trouble {
  /** Throws for a request that gets no answer. */
  lost?: (node: 'one' | 'two', path: string, body: Record<string, unknown>) => boolean | Promise<boolean>;
  /** Another answer than the node's. */
  answer?: (node: 'one' | 'two', path: string, body: Record<string, unknown>, own: Record<string, unknown>) => Record<string, unknown>;
}
export interface Stage {
  node: TronNode; rpc: TronPair; directory: string; settings: TronSettings; lines: string[]; asked: { node: 'one' | 'two'; path: string }[]; trouble: Trouble;
  /** Seconds between two blocks. */
  clock: { step: number };
  text(edit?: (file: File) => void): TronSettings;
  look(s?: TronSettings): Promise<'look' | 'done'>;
  send(o?: { phone?: Phone; settings?: TronSettings; code?: string; key?: { signer: typeof KEYS.deployer.signer } }): Promise<'look' | 'done'>;
  operate(name: TronOperation, args?: string[], o?: { phone?: Phone; settings?: TronSettings; look?: boolean }): ReturnType<typeof operateTron>;
  /** Lets the time of the network pass. */
  later(seconds: number): Promise<void>;
  journal(): Record<string, { signed: string; id: string; address: string }>;
  files(): string[];
  read(name: string): string;
}
const DECIMALS = selector('decimals()').slice(2);
const HOSTS = { one: 'https://one.invalid', two: 'https://two.invalid#key-of-the-node' } as const;
/** A chain of Nile (`main`: of the main network) with the coin at its real address, funded keys and a directory of its own. */
export async function stage(t: TestContext, o: { main?: boolean; sun?: bigint; edit?: (file: File) => void; start?: number } = {}): Promise<Stage> {
  const network = o.main ? TRON : NILE;
  const node = await TronNode.blank(network.chainId, { funded: [[KEYS.deployer.address, o.sun ?? 2_000n * TRX], [KEYS.payer.address, 500n * TRX], [KEYS.gas.address, 500n * TRX]] });
  node.times.set(node.head, o.start ?? Math.floor(Date.UTC(2026, 11, 25, 12) / 1000));
  const coin = await node.deploy(COMPILED.TestTronToken.bytecode);
  await node.preinstall(network.token.contract, await node.code(coin));
  node.usdt = network.token.contract;
  const directory = mkdtempSync(join(tmpdir(), 'royal-tron-launch-')), lines: string[] = [], asked: Stage['asked'] = [], trouble: Trouble = {}, clock = { step: 3 };
  // The two nodes are one machine here, so their requests go one after another. A look for a transaction lets the network make a block.
  let turn: Promise<unknown> = Promise.resolve();
  const serve = (who: 'one' | 'two', url: string, body: Record<string, unknown>) => {
    const path = new URL(url).pathname.slice(1), run = async () => {
      asked.push({ node: who, path });
      if (await trouble.lost?.(who, path, body)) throw new TypeError('fetch failed');
      if (path.endsWith('gettransactioninfobyid') && who === 'one') {
        await node.mine([], (node.times.get(node.head) ?? 0) + clock.step);
        node.final = node.head > 2n ? node.head - 2n : 0n;
      }
      // The coin of the tests has no decimals(); the real one answers six.
      const decimals = body.data === DECIMALS && body.contract_address === '41' + network.token.contract.slice(2);
      const own = decimals ? { result: { result: true }, constant_result: [pad(6n)] } : await node.wallet(path, body);
      return trouble.answer?.(who, path, body, own) ?? own;
    };
    const next = turn.then(run, run);
    turn = next.catch(() => {});
    return next;
  };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), who = url.startsWith('https://one.invalid/') ? 'one' : url.startsWith('https://two.invalid/') ? 'two' : null;
    if (!who) return real(input, init);
    return new Response(JSON.stringify(await serve(who, url, JSON.parse(String(init!.body)))), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; rmSync(directory, { recursive: true, force: true }); });
  await node.mine(); await node.mine(); await node.mine();
  node.final = node.head - 1n;
  const rpc = { primary: new TronRpc(HOSTS.one, 'primary'), secondary: new TronRpc(HOSTS.two, 'secondary') }, text = (edit?: (file: File) => void) => tronSettings(filled(edit), !o.main);
  const settings = text(o.edit), log = (line: string) => { lines.push(line); };
  const it: Stage = {
    node, rpc, directory, settings, lines, asked, trouble, clock, text,
    look: (s = settings) => launchTron(s, { rpc, directory, log }),
    send: (q = {}) => launchTron(q.settings ?? settings, { rpc, directory, log, phone: q.phone ?? phones(KEYS.phone),
      send: { code: q.code ?? tronCode(q.settings ?? settings), signer: () => (q.key ?? KEYS.deployer).signer } }),
    operate: (name, args = [], q = {}) => operateTron(q.settings ?? settings, name, args, { rpc, directory, log, phone: q.phone ?? phones(KEYS.phone), ...(q.look ? {} : { signer: () => KEYS.deployer.signer }) }),
    later: async seconds => { for (const step of [seconds, 3, 3, 3]) await node.mine([], (node.times.get(node.head) ?? 0) + step); node.finalize(); },
    journal: () => JSON.parse(it.read(network.prefix + '-contracts.json')),
    files: () => readdirSync(directory).sort(), read: name => readFileSync(join(directory, name), 'utf8'),
  };
  return it;
}
