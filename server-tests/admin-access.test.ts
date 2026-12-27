import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { AdminAccess, adminKeysRequired } from '../server/admin/access';
import { CABINET_SITES } from '../server/admin/accessRoutes';
import { AdminConfirmation } from '../server/admin/confirmation';
import { installFinanceAdmin } from '../server/admin/routes';
import { AuthCodes } from '../server/mail/authCodes';
import { installPromoCodes } from '../server/promo/routes';
import { installRiskLimits } from '../server/risk/routes';

const minute = 60_000, ORIGIN = 'http://localhost:5173';
let now = Date.now(), url = '', mailUrl = '', letter = '', forMoney: boolean | undefined;
const codes = new AuthCodes(accounts.schema, accounts.ready, async sent => { letter = sent.code; forMoney = sent.money; });
const access = new AdminAccess(accounts, () => now, true), confirmation = new AdminConfirmation(accounts, codes, undefined, access);
const db = accounts.financeAdmin.db;
const owner = await accounts.login('key-owner@example.test'), second = await accounts.login('key-second@example.test'), player = await accounts.login('key-player@example.test'), mirrored = await accounts.login('key-mirror@example.test'), postal = await accounts.login('letter-owner@example.test');
const env = { FINANCE_ADMIN_ACCOUNT_IDS: [owner, second, mirrored, postal].map(signed => signed.account.id).join(',') };
const app = express();
installPromoCodes(app, { env, worker: false, confirmation });
installRiskLimits(app, { env, confirmation });
installFinanceAdmin(app, accounts, env, { confirmation });
const server = app.listen(0, '127.0.0.1');
// The cabinet as it works now: codes from letters, no keys (ROYAL_ADMIN_KEYS is not set).
const byMail = express(), mailAccess = new AdminAccess(accounts, () => now), mailConfirmation = new AdminConfirmation(accounts, codes, undefined, mailAccess);
installPromoCodes(byMail, { env, worker: false, confirmation: mailConfirmation });
installFinanceAdmin(byMail, accounts, env, { confirmation: mailConfirmation });
const mailServer = byMail.listen(0, '127.0.0.1');
before(async () => { if (!server.listening) await once(server, 'listening'); url = 'http://127.0.0.1:' + (server.address() as { port: number }).port; await codes.ready;
  if (!mailServer.listening) await once(mailServer, 'listening'); mailUrl = 'http://127.0.0.1:' + (mailServer.address() as { port: number }).port; });
after(async () => { for (const open of [server, mailServer]) { open.closeAllConnections(); open.close(); } await Promise.all([codes.close(), accounts.close()]); });

type Signed = { token: string; account: { id: string } };
const caller = ({ token, account }: Signed, base = () => url) => async (path: string, body?: unknown, origin = ORIGIN, site?: string) => {
  const res = await fetch(base() + '/api/admin/' + path, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Cookie: 'royal_session=' + token, 'Content-Type': 'application/json', Origin: origin, 'x-royal-admin-account': account.id, ...(site ? { 'x-royal-site': site } : {}) } });
  return { status: res.status, body: await res.json() as any };
};
const own = caller(owner);
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest();
const b64 = (value: Buffer) => value.toString('base64url');

/** An authenticator in memory: it signs what a browser would. The options spoil one thing at a time. */
function device(host = 'localhost', kind: 'ec' | 'rsa' = 'ec') {
  const { privateKey, publicKey } = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
  const id = randomBytes(32); let counter = 0;
  const data = (type: string, challenge: string, over: object = {}) => Buffer.from(JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false, ...over }));
  const head = (flags: number, count: number, rp = host) => { const tail = Buffer.alloc(5); tail[0] = flags; tail.writeUInt32BE(count, 1); return Buffer.concat([sha(rp), tail]); };
  return { id: b64(id),
    create: (challenge: string, { flags = 0x45, client = {}, rp }: { flags?: number; client?: object; rp?: string } = {}) => ({ id: b64(id), clientData: b64(data('webauthn.create', challenge, client)),
      authenticator: b64(Buffer.concat([head(flags, 0, rp), Buffer.alloc(16), Buffer.from([0, id.length]), id])), publicKey: b64(publicKey.export({ format: 'der', type: 'spki' })),
      algorithm: kind === 'ec' ? -7 : -257, transports: ['internal'] }),
    get: (challenge: string, { flags = 0x05, client = {}, rp, count = ++counter }: { flags?: number; client?: object; rp?: string; count?: number } = {}) => {
      const raw = head(flags, count, rp), clientData = data('webauthn.get', challenge, client);
      return { id: b64(id), clientData: b64(clientData), authenticator: b64(raw), signature: b64(sign('sha256', Buffer.concat([raw, sha(clientData)]), privateKey)) };
    } };
}
const question = async (call: typeof own, purpose: string, grant?: string) => { const { status, body } = await call('access/question', { purpose, grant }); assert.equal(status, 200, JSON.stringify(body)); return body.challenge as string; };
const byLetter = async (call: typeof own) => { const { body } = await call('confirm/code', {}), answer = await call('confirm', { challenge: body.challenge, code: letter }); assert.equal(answer.status, 200); return answer.body.grant as string; };
/** A permission for one change of the keys. */
const manage = async (call: typeof own, key: ReturnType<typeof device>, count?: number) => { const answer = await call('access/manage', { key: key.get(await question(call, 'manage'), count ? { count } : {}) }); assert.equal(answer.status, 200); return answer.body.grant as string; };
const unconfirm = () => db.prepare('UPDATE session_families SET admin_until=0').run();
const session = async (signed: Signed) => (await accounts.session(signed.token))!.hash;
const mac = device();
let recovery: string[] = [];

test('without a key a session of the club opens no part of the cabinet', async () => {
  for (const path of ['session', 'chain', 'promo/campaigns', 'risk', 'players/' + player.account.id, 'access/keys']) {
    const answer = await own(path); assert.deepEqual([path, answer.status, answer.body.code], [path, 403, 'admin_locked']);
  }
  for (const [path, body] of [['report', { source: 'payments', filters: {} }], ['search', { query: 'a' }], ['actions', {}], ['audit', {}], ['promo/campaigns', {}], ['risk', {}]] as const)
    assert.equal((await own(path, body)).body.code, 'admin_locked', path);
  assert.deepEqual((await own('access')).body, { account: { id: owner.account.id, name: owner.account.name }, entered: false, keys: true, hosts: [] });
  assert.equal((await caller(player)('access')).status, 403);
  assert.equal((await fetch(url + '/api/admin/access')).status, 401);
  assert.equal((await own('access/question', { purpose: 'enter' }, 'https://evil.example')).status, 403);
});

test('the first key needs the code from a letter and opens the cabinet', async () => {
  assert.deepEqual([(await own('access/question', { purpose: 'create' })).body.code], ['confirm_required']);
  const challenge = await question(own, 'create', await byLetter(own));
  assert.equal(await accounts.adminConfirmed(await session(owner)), false, 'the letter confirms no money');
  const spoiled: [string, (challenge: string) => object][] = [
    ['not recognised by the device', c => mac.create(c, { flags: 0x41 })], ['a key of another site', c => mac.create(c, { rp: 'evil.example' })],
    ['signed on another page', c => mac.create(c, { client: { origin: 'https://evil.example' } })], ['inside a frame of another site', c => mac.create(c, { client: { crossOrigin: true } })],
    ['an answer to another question', () => mac.create(b64(randomBytes(32)))], ['an answer of an entry', c => mac.create(c, { client: { type: 'webauthn.get' } })],
    ['a weak algorithm', c => ({ ...mac.create(c), algorithm: -8 })], ['another credential', c => ({ ...mac.create(c), id: device().id })]];
  for (const [name, make] of spoiled) assert.equal((await own('access/keys', { name: 'Mac', key: make(challenge) })).status, 400, name);
  assert.equal(await access.hasKeys(owner.account.id), false);
  const added = await own('access/keys', { name: 'Mac', key: mac.create(challenge) });
  assert.equal(added.status, 200); recovery = added.body.codes;
  assert.equal(new Set(recovery).size, 10); assert.ok(recovery.every(code => /^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/.test(code)));
  assert.equal((await own('session')).status, 200); assert.equal((await own('promo/campaigns')).status, 200); assert.equal((await own('risk')).status, 200);
  assert.equal((await own('access/keys', { name: 'Mac', key: mac.create(challenge) })).status, 400, 'a question is answered once');
  const stored = JSON.stringify(await db.prepare('SELECT * FROM admin_access_codes').all());
  assert.ok(recovery.every(code => !stored.includes(code) && !stored.includes(code.replaceAll('-', ''))));
});

test('a stranger with the mailbox stays outside once there is a key', async () => {
  await unconfirm();
  const thief = caller(await accounts.login('key-owner@example.test'));
  assert.equal((await thief('session')).body.code, 'admin_locked');
  assert.deepEqual((await thief('access')).body.hosts, ['localhost']);
  assert.equal((await thief('confirm/code', {})).status, 409);
  assert.equal((await thief('confirm', { challenge: 'a'.repeat(64), code: letter })).status, 409);
  assert.equal((await thief('access/question', { purpose: 'create' })).body.code, 'admin_locked');
  assert.equal((await thief('access/manage', { code: recovery[9] })).body.code, 'admin_locked');
  assert.equal((await thief('access/codes', {})).body.code, 'admin_locked');
  assert.equal((await thief('access/keys/remove', { id: mac.id })).body.code, 'admin_locked');
  assert.equal((await thief('access/confirm', { code: recovery[9] })).body.code, 'admin_locked', 'and spends no recovery code');
  assert.equal((await thief('access/enter', { key: device().get(await question(thief, 'enter')) })).status, 400);
  // A question belongs to the session that asked for it.
  assert.equal((await thief('access/enter', { key: mac.get(await question(own, 'enter')) })).status, 400);
  assert.equal((await thief('session')).body.code, 'admin_locked');
});

test('the key enters a new session, and a spoiled answer does not', async () => {
  const call = caller(await accounts.login('key-owner@example.test'));
  const spoiled: [string, (c: string) => object][] = [['not recognised', c => mac.get(c, { flags: 0x01 })], ['another site', c => mac.get(c, { rp: 'evil.example' })],
    ['another page', c => mac.get(c, { client: { origin: 'http://localhost:5174' } })], ['a copied key', c => mac.get(c, { count: 1 })],
    ['a changed signature', c => ({ ...mac.get(c), authenticator: mac.get(c).authenticator })], ['an answer of a creation', c => mac.get(c, { client: { type: 'webauthn.create' } })]];
  assert.equal((await call('access/enter', { key: mac.get(await question(call, 'enter')) })).status, 200);
  await db.prepare('DELETE FROM admin_access_entries WHERE session_id<>?').run(await session(owner));
  for (const [name, make] of spoiled) { assert.equal((await call('access/enter', { key: make(await question(call, 'enter')) })).status, 400, name); assert.equal((await call('session')).status, 403, name); }
  assert.equal((await call('access/enter', { key: mac.get(await question(call, 'confirm')) })).status, 400, 'a question of another purpose');
  const late = await question(call, 'enter'); now += 11 * minute;
  assert.equal((await call('access/enter', { key: mac.get(late) })).status, 400, 'an old question');
  assert.equal((await call('access/enter', { key: mac.get(await question(call, 'enter')) })).status, 200);
  assert.equal((await call('session')).status, 200);
});

test('money needs a fresh confirmation by the key, not by a letter', async () => {
  await unconfirm();
  const block = { id: crypto.randomUUID(), source: 'payments', action: 'block', playerId: player.account.id, reason: 'Проверка ключа' };
  assert.deepEqual([(await own('actions', block)).status, (await own('actions', block)).body.code], [403, 'confirm_key_required']);
  assert.equal((await own('confirm/code', {})).status, 409);
  assert.equal((await own('access/confirm', { key: mac.get(await question(own, 'enter')) })).status, 400);
  assert.equal((await own('access/confirm', { key: mac.get(await question(own, 'confirm')) })).status, 200);
  assert.equal((await own('actions', block)).status, 200);
  // A copy of the session waits for this moment: ten minutes of money do not let it change the keys.
  for (const [path, body] of [['access/question', { purpose: 'create' }], ['access/codes', {}], ['access/keys/remove', { id: mac.id }], ['access/codes', { grant: 'a'.repeat(43) }]] as const)
    assert.equal((await own(path, body)).body.code, 'grant_key_required', path);
  assert.equal((await own('access/manage', { key: mac.get(await question(own, 'confirm')) })).status, 400);
  const grant = await manage(own, mac), other = caller(await accounts.login('key-owner@example.test'));
  assert.equal((await other('access/enter', { key: mac.get(await question(other, 'enter')) })).status, 200);
  assert.equal((await other('access/question', { purpose: 'create', grant })).body.code, 'grant_key_required', 'a permission belongs to its session');
  await question(own, 'create', grant);
  assert.equal((await own('access/question', { purpose: 'create', grant })).body.code, 'grant_key_required', 'and serves one change');
});

test('the cabinet closes after half an hour without a request and after twelve hours anyway', async () => {
  for (let i = 0; i < 3; i++) { now += 29 * minute; assert.equal((await own('session')).status, 200); }
  // The section that follows a transfer by itself does not keep the cabinet open either.
  now += 20 * minute; assert.equal((await own('session?watch=1')).status, 200); now += 11 * minute; assert.equal((await own('session?watch=1')).body.code, 'admin_locked');
  assert.equal((await own('access/enter', { key: mac.get(await question(own, 'enter')) })).status, 200);
  // An open page that asks whether it has to close does not keep the cabinet open.
  now += 29 * minute; assert.equal((await own('access')).body.entered, true);
  now += 2 * minute; assert.equal((await own('access')).body.entered, false); assert.equal((await own('session')).body.code, 'admin_locked');
  assert.equal((await own('access/enter', { key: mac.get(await question(own, 'enter')) })).status, 200);
  for (let i = 0; i < 28; i++) { now += 25 * minute; assert.equal((await own('session')).status, 200, String(i)); }
  now += 25 * minute; assert.equal((await own('session')).body.code, 'admin_locked');
});

test('a recovery code works once, lets a new key in, and removing a key closes the other sessions', async () => {
  await unconfirm();
  assert.equal((await own('access/enter', { code: 'AAAA-AAAA-AAAA-AAAA' })).body.code, 'access_code_invalid');
  assert.equal((await caller(second)('access/enter', { code: recovery[0] })).status, 400, 'a code belongs to its owner');
  const entry = (await own('access/enter', { code: ' ' + recovery[0].toLowerCase().replaceAll('-', ' ') })).body; assert.equal(entry.by, 'code');
  assert.equal((await own('access/enter', { code: recovery[0] })).status, 400);
  assert.equal((await own('access/keys')).body.codesLeft, 9);
  const phone = device('localhost', 'rsa'), added = await own('access/keys', { name: 'Телефон', key: phone.create(await question(own, 'create', entry.grant)) });
  assert.deepEqual([added.status, added.body], [200, {}]);
  const other = caller(await accounts.login('key-owner@example.test'));
  assert.equal((await other('access/enter', { key: phone.get(await question(other, 'enter')) })).status, 200);
  assert.equal((await own('access/keys/remove', { id: mac.id })).body.code, 'grant_key_required');
  assert.deepEqual((await own('access/keys/remove', { id: mac.id, grant: await manage(own, phone, 50) })).body.keys.map((key: any) => key.name), ['Телефон']);
  assert.equal((await other('session')).body.code, 'admin_locked'); assert.equal((await own('session')).status, 200);
  assert.equal((await own('access/keys/remove', { id: phone.id, grant: await manage(own, phone, 60) })).status, 409, 'the last key stays');
  assert.equal((await own('access/enter', { key: mac.get(await question(own, 'enter')) })).status, 400);
  const fresh = (await own('access/codes', { grant: await manage(own, phone, 70) })).body.codes as string[];
  assert.equal(fresh.length, 10); assert.equal((await own('access/confirm', { code: recovery[1] })).status, 400); assert.equal((await own('access/confirm', { code: fresh[0] })).status, 200);
  const journal: any[] = [];
  for (let page = 1; ; page++) { const { rows } = (await own('audit', { playerId: owner.account.id, page })).body; if (!rows.length) break; journal.push(...rows); }
  const lines = journal.filter(row => row.source === 'access');
  assert.deepEqual(new Set(lines.map(row => row.action)), new Set(['access-key-add', 'access-key-remove', 'access-code', 'access-codes', 'access-enter', 'access-confirm']));
  assert.deepEqual(new Set(lines.map(row => row.state)), new Set(['completed']), 'one line for each step');
  assert(lines.some(row => row.action === 'access-enter' && row.reason === 'Вход по ключу: Телефон'));
  assert(journal.every(row => row.actor_name === owner.account.name), 'the journal names its author');
});

test('two pages that add the first key at once leave one key', async () => {
  const one = caller(second), two = caller(await accounts.login('key-second@example.test'));
  const first = await byLetter(one); now += minute; await db.prepare('DELETE FROM auth_codes').run();
  const [a, b] = [device(), device()], questions = [await question(one, 'create', first), await question(two, 'create', await byLetter(two))];
  const answers = await Promise.all([one('access/keys', { name: 'А', key: a.create(questions[0]) }), two('access/keys', { name: 'Б', key: b.create(questions[1]) })]);
  assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 403]);
  assert.equal(Number((await db.prepare('SELECT count(*)::int AS n FROM admin_access_keys WHERE account_id=?').get(second.account.id))!.n), 1);
  assert.equal((await accounts.financeAdmin.db.prepare('SELECT count(*)::int AS n FROM admin_access_keys WHERE account_id=?').get(player.account.id))!.n, 0);
});

test('the last key stays, also when it works on another site, and a refused key leaves a line in the log', async () => {
  // «second» has one key only, and it belongs to another site: without it a letter would open the cabinet again.
  const call = caller(second), [only] = await db.prepare("UPDATE admin_access_keys SET host='old.example' WHERE account_id=? RETURNING id").all(second.account.id);
  await db.prepare('INSERT INTO admin_access_entries(session_id,entered_at,seen_at) VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET entered_at=excluded.entered_at,seen_at=excluded.seen_at').run(await session(second), now, now);
  const grant = await access.grant(await session(second)), refused = await call('access/keys/remove', { id: only.id, grant });
  assert.deepEqual([refused.status, refused.body.error], [409, 'Это последний ключ. Сначала добавь другой.']);
  const lines: string[] = [], warn = console.warn; console.warn = (line: string) => { lines.push(line); };
  try { assert.equal((await call('access/confirm', { code: 'AAAA' })).status, 400); } finally { console.warn = warn; }
  assert.deepEqual(lines.map(line => JSON.parse(line)), [{ event: 'admin-access-refused', purpose: 'confirm', by: 'code' }]);
});

test('behind the mirror, which replaces Origin, a key belongs to the site of the page', async () => {
  const site = 'https://royal-park.top', call = caller(mirrored), client = { origin: site };
  // Origin is the address of the server in every request that came through the mirror.
  const behind: typeof own = (path, body) => call(path, body, ORIGIN, site), phone = device('royal-park.top');
  await db.prepare('DELETE FROM auth_codes').run();
  const asked = (await behind('access/question', { purpose: 'create', grant: await byLetter(behind) })).body;
  assert.equal(asked.host, 'royal-park.top');
  assert.equal((await call('access/keys', { name: 'iPhone', key: phone.create(asked.challenge, { client }) })).status, 400, 'the page has to name itself');
  assert.equal((await behind('access/keys', { name: 'iPhone', key: phone.create(asked.challenge) })).status, 400, 'signed on the address of the server');
  assert.equal((await behind('access/keys', { name: 'iPhone', key: phone.create(asked.challenge, { client }) })).status, 200);
  assert.deepEqual((await behind('access')).body.hosts, ['royal-park.top']);
  assert.equal((await behind('access/enter', { key: phone.get(await question(behind, 'enter'), { client }) })).status, 200);
  assert.equal((await behind('access/confirm', { key: phone.get(await question(behind, 'confirm'), { client }) })).status, 200);
  const next = await behind('access/question', { purpose: 'enter' }); assert.deepEqual(next.body.keys.map((key: any) => key.id), [phone.id]);
  for (const other of ['https://evil.example', 'http://royal-park.top', 'https://royal-park.top.evil.example', 'https://royal-park.top/', 'null'])
    assert.equal((await call('access/question', { purpose: 'enter' }, ORIGIN, other)).status, 403, other);
  assert.deepEqual(CABINET_SITES, readFileSync('deployment/mirror-proxy/domains.txt', 'utf8').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#')));
});

test('without keys a code from a letter opens the cabinet, and money needs a code of its own', async () => {
  now = Date.now(); const post = (signed: Signed) => caller(signed, () => mailUrl), call = post(postal), id = await session(postal);
  const ask = async (purpose?: string) => {
    await db.prepare('DELETE FROM auth_codes').run(); const { status, body } = await call('confirm/code', { purpose });
    assert.equal(status, 200); assert.equal(body.money, !!forMoney); return { challenge: body.challenge, code: letter };
  };
  const old = () => db.prepare('UPDATE session_families SET rotated_at=? WHERE id=?').run(now - 6 * minute, id);
  const other = (code: string) => code === '000000' ? '000001' : '000000';
  await old();
  assert.deepEqual((await call('access')).body, { account: { id: postal.account.id, name: postal.account.name }, entered: false, keys: false, hosts: [] });
  for (const path of ['session', 'promo/campaigns']) assert.equal((await call(path)).body.code, 'admin_locked', path);
  assert.deepEqual([(await call('access/enter', {})).body.code, (await call('session')).status], ['confirm_required', 403], 'an old session of the club proves nothing');
  const block = { id: crypto.randomUUID(), source: 'payments', action: 'block', playerId: player.account.id, reason: 'Проверка письма' };
  assert.equal((await call('actions', block)).body.code, 'admin_locked');
  const first = await ask(); assert.equal(forMoney, undefined, 'a page of the previous release enters by a sign-in letter');
  assert.equal((await call('confirm', first)).body.code, 'admin_locked', 'a closed cabinet confirms no money and does not spend the code');
  assert.equal((await call('access/enter', { ...first, code: other(first.code) })).body.code, 'signup_code_invalid');
  assert.equal((await post(second)('access/enter', first)).status, 400, 'a code belongs to its owner');
  assert.equal((await caller(player, () => mailUrl)('access/enter', first)).status, 403);
  assert.equal((await call('access/enter', { ...first, extra: 1 })).status, 400);
  assert.equal((await call('access/enter', first)).status, 200);
  assert.deepEqual([(await call('session')).body.keys, (await call('promo/campaigns')).status], [false, 200]);
  assert.equal((await call('access/enter', first)).status, 400, 'a code works once');
  // The entry confirms no money; the second code does, for ten minutes.
  assert.equal((await call('actions', block)).body.code, 'confirm_required');
  // Each letter names its purpose and its code serves nothing else.
  assert.equal((await call('confirm', await ask('enter'))).body.code, 'signup_code_invalid'); assert.equal(forMoney, undefined);
  const money = await ask('confirm'); assert.equal(forMoney, true); assert.equal((await call('access/enter', money)).body.code, 'signup_code_invalid');
  assert.equal((await call('actions', block)).body.code, 'confirm_required');
  // Without a line in the journal the money stays closed, and the code is not spent.
  const command = accounts.financeAdmin.command; accounts.financeAdmin.command = async () => { throw new Error('no journal'); };
  try { assert.equal((await call('confirm', money)).status, 503); } finally { accounts.financeAdmin.command = command; }
  assert.equal(await accounts.adminConfirmed(id), false);
  assert.equal((await call('confirm', money)).status, 200); assert.equal((await call('actions', block)).status, 200);
  await db.prepare('UPDATE session_families SET admin_until=0 WHERE id=?').run(id);
  assert.equal((await call('confirm', await ask())).status, 200, 'a page of the previous release confirms money in an open cabinet'); assert.equal(forMoney, true);
  // Nobody adds a key here, so a stranger in the mailbox cannot lock the owner out.
  for (const path of ['access/question', 'access/keys', 'access/confirm', 'access/manage', 'access/codes']) assert.equal((await call(path, {})).status, 404, path);
  now += 31 * minute; assert.equal((await call('session')).body.code, 'admin_locked');
  assert.equal((await call('access/enter', {})).body.code, 'confirm_required');
  const journal = (await call('audit', { playerId: postal.account.id })).body; assert.equal(journal.code, 'admin_locked');
  assert.equal((await call('access/enter', await ask())).status, 200);
  const lines = (await call('audit', { playerId: postal.account.id })).body.rows.filter((row: any) => row.source === 'access').map((row: any) => row.reason).sort();
  assert.deepEqual(lines, ['Вход по коду из письма', 'Вход по коду из письма',
    'Денежные действия открыты на 10 минут кодом из письма', 'Денежные действия открыты на 10 минут кодом из письма']);
});

test('a wrong code leaves a line in the log without the code and the address', async () => {
  now = Date.now(); const call = caller(postal, () => mailUrl), lines: string[] = [], warn = console.warn; console.warn = line => { lines.push(String(line)); };
  try { assert.equal((await call('access/enter', { challenge: 'a'.repeat(64), code: '135790' })).status, 400); assert.equal((await call('confirm', { challenge: 'a'.repeat(64), code: '135790' })).status, 400); }
  finally { console.warn = warn; }
  assert.deepEqual(lines.map(line => JSON.parse(line)), ['enter', 'confirm'].map(purpose => ({ event: 'admin-access-refused', purpose, by: 'letter' })));
});

test('switching the keys on closes what letters have opened, and a slip in the setting stops the server', async () => {
  const id = await session(postal); await accounts.confirmAdmin(id);
  await new AdminAccess(accounts, () => now, false).ready;
  assert.deepEqual([await mailAccess.entered(id), await accounts.adminConfirmed(id)], [true, true], 'a restart without the keys keeps the entry');
  await new AdminAccess(accounts, () => now, true).ready;
  assert.deepEqual([await mailAccess.entered(id), await accounts.adminConfirmed(id)], [false, false]);
  assert.deepEqual([undefined, '', ' ', 'on'].map(ROYAL_ADMIN_KEYS => adminKeysRequired({ ROYAL_ADMIN_KEYS })), [false, false, false, true]);
  for (const ROYAL_ADMIN_KEYS of ['true', '1', 'ON', 'off']) assert.throws(() => adminKeysRequired({ ROYAL_ADMIN_KEYS }), /ROYAL_ADMIN_KEYS/);
});

test('a sign-in by a code of a moment ago opens the cabinet without a second letter', async () => {
  now = Date.now(); const signed = await accounts.login('letter-owner@example.test'), call = caller(signed, () => mailUrl), id = await session(signed);
  const refused = async (why: string) => assert.equal((await call('access/enter', {})).body.code, 'confirm_required', why);
  await db.prepare('UPDATE session_families SET ends=expires WHERE id=?').run(id); await refused('a session carried over from the older sign-in');
  await db.prepare("UPDATE session_families SET ends=NULL,previous_hash='renewed' WHERE id=?").run(id); await refused('a session with renewed keys');
  await db.prepare('UPDATE session_families SET previous_hash=NULL WHERE id=?').run(id);
  now += 6 * minute; await refused('five minutes later'); now -= 6 * minute;
  assert.equal((await call('access/enter', {})).status, 200); assert.equal((await call('session')).status, 200);
});

test('signing out of the club closes the cabinet, and a production server without the keys refuses it', async () => {
  const signed = await accounts.login('key-owner@example.test'), id = await session(signed as Signed);
  await db.prepare('INSERT INTO admin_access_entries(session_id,entered_at,seen_at) VALUES(?,?,?)').run(id, now, now);
  await accounts.logout(signed.token);
  assert.equal(await db.prepare('SELECT 1 FROM admin_access_entries WHERE session_id=?').get(id), undefined);
  const saved = process.env.NODE_ENV;
  try { process.env.NODE_ENV = 'production'; await assert.rejects(new AdminConfirmation(accounts, codes).entered(id), { status: 503 }); }
  finally { process.env.NODE_ENV = saved; }
});
