import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { accounts, AuthError, type AccountStore } from '../accounts';
import { applySchemaMigration } from '../database-migrations';
import { ADMIN_IDLE_MS, type AdminAccessState, type AdminAssertion, type AdminRegistration } from '../../src/shared/adminAccess';

// The way into the cabinet. A session of the club opens the club only. By the decision of the owner of 27.12.2026 a code from a letter
// opens the cabinet and confirms its money actions. ROYAL_ADMIN_KEYS=on asks for a key of the owner's device instead (WebAuthn: Touch ID,
// Face ID, a phone): then the mailbox opens the cabinet once, to add the first key, and neither the entry nor a money action uses letters.

const MINUTE = 60_000, CHALLENGE_AGE = 10 * MINUTE, LONGEST_ENTRY = 12 * 60 * MINUTE, SEEN_STEP = MINUTE, FRESH_SIGN_IN = 5 * MINUTE;
const MAX_KEYS = 10, CODES = 10;
/** The journal and the keys change together, so both use the lock of the journal (FinanceAdminStore.command). */
const LOCK = { lockKey: 'admin-commands' };
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** ES256 and RS256: every platform key uses one of them. */
const ALGORITHMS = [-7, -257];
/** manage: a proof that serves one change of the keys or the codes; grant: the permission it gives. */
export type AccessPurpose = 'create' | 'enter' | 'confirm' | 'manage' | 'grant';

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest();
const hex = (value: string) => digest(value).toString('hex');
const refused = () => new AuthError(400, 'Ключ не подошёл. Попробуй ещё раз.', 'access_key_invalid');
const bytes = (value: unknown, max = 4096) => {
  if (typeof value !== 'string' || !value || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) throw refused();
  return Buffer.from(value, 'base64url');
};
const plainCode = (value: unknown) => typeof value === 'string' && value.length <= 40 ? value.toUpperCase().replace(/[\s-]/g, '') : '';
const newCode = () => Array.from(randomBytes(16), byte => ALPHABET[byte % ALPHABET.length]).join('').replace(/(.{4})(?=.)/g, '$1-');

/** What the browser signed: the page, the question and the kind of the answer. The origin was checked by the caller. */
function clientData(raw: Buffer, type: 'webauthn.create' | 'webauthn.get', origin: string) {
  let data: Record<string, unknown>;
  try { data = JSON.parse(raw.toString('utf8')); } catch { throw refused(); }
  if (!data || data.type !== type || data.origin !== origin || data.crossOrigin === true || typeof data.challenge !== 'string') throw refused();
  return data.challenge;
}
/** The key belongs to this site, and its owner was present and recognised by the device. */
function authenticator(raw: Buffer, host: string) {
  if (raw.length < 37 || !raw.subarray(0, 32).equals(digest(host)) || (raw[32] & 0x05) !== 0x05) throw refused();
  return { attested: !!(raw[32] & 0x40), counter: raw.readUInt32BE(33) };
}
function publicKey(spki: Buffer, algorithm: unknown) {
  let key;
  try { key = createPublicKey({ key: spki, format: 'der', type: 'spki' }); } catch { throw refused(); }
  const fits = algorithm === -7 ? key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
    : algorithm === -257 && key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
  if (!fits) throw new AuthError(400, 'Этот ключ не поддерживается. Выбери другое устройство.', 'access_key_invalid');
  return key;
}

/** A slip in the setting must not leave the cabinet with letters only while the owner believes that the keys are on. */
export function adminKeysRequired(env: NodeJS.ProcessEnv = process.env) {
  const value = env.ROYAL_ADMIN_KEYS?.trim() ?? '';
  if (value && value !== 'on') throw new Error('ROYAL_ADMIN_KEYS must be "on" or empty');
  return value === 'on';
}

export class AdminAccess {
  private db;
  readonly ready: Promise<void>;
  constructor(private store: AccountStore = accounts, private now = () => Date.now(), readonly keysRequired = adminKeysRequired()) {
    this.db = store.financeAdmin.db;
    this.ready = store.ready.then(() => applySchemaMigration(this.db, { id: 'admin-access-v1', statements: [
      `CREATE TABLE admin_access_keys(
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, host TEXT NOT NULL,
        public_key TEXT NOT NULL, algorithm INTEGER NOT NULL, counter BIGINT NOT NULL, transports TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL, created_at BIGINT NOT NULL, used_at BIGINT NOT NULL)`,
      'CREATE INDEX admin_access_keys_account_v1 ON admin_access_keys(account_id)',
      `CREATE TABLE admin_access_codes(
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, PRIMARY KEY(account_id,code_hash))`,
      `CREATE TABLE admin_access_entries(
        session_id TEXT PRIMARY KEY REFERENCES session_families(id) ON DELETE CASCADE, entered_at BIGINT NOT NULL, seen_at BIGINT NOT NULL)`,
      `CREATE TABLE admin_access_questions(
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session_families(id) ON DELETE CASCADE, purpose TEXT NOT NULL, created_at BIGINT NOT NULL)`,
      'CREATE INDEX admin_access_questions_session_v1 ON admin_access_questions(session_id)',
    ] })).then(() => this.closeOpened());
    this.ready.catch(() => {});
  }

  /** A server that asks for keys starts with every cabinet closed: whatever a letter opened before the switch does not outlive it. */
  private async closeOpened() {
    if (!this.keysRequired) return;
    await this.db.prepare('DELETE FROM admin_access_entries').run();
    await this.db.prepare('UPDATE session_families SET admin_until=0 WHERE admin_until>0').run();
  }
  async entered(session: string) { return !!await this.entry(session); }
  private async entry(session: string) {
    await this.ready; const now = this.now();
    return this.db.prepare('SELECT seen_at FROM admin_access_entries WHERE session_id=? AND seen_at>? AND entered_at>?').get(session, now - ADMIN_IDLE_MS, now - LONGEST_ENTRY);
  }
  /** Every request of the cabinet goes through here and keeps the entry alive; a page that polls by itself is quiet and does not. */
  async require(session: string, quiet = false) {
    const row = await this.entry(session);
    if (!row) throw new AuthError(403, 'Кабинет закрыт. Войди по ключу.', 'admin_locked');
    const now = this.now();
    if (!quiet && Number(row.seen_at) < now - SEEN_STEP) await this.db.prepare('UPDATE admin_access_entries SET seen_at=? WHERE session_id=?').run(now, session);
  }
  async hasKeys(accountId: string) {
    await this.ready;
    return !!await this.db.prepare('SELECT 1 FROM admin_access_keys WHERE account_id=? LIMIT 1').get(accountId);
  }
  /** Does not keep the entry alive: an open page asks it to learn whether it has to close. */
  async state(account: { id: string; name: string }, session: string): Promise<AdminAccessState> {
    const entered = !!await this.entry(session);
    const hosts = (await this.db.prepare('SELECT DISTINCT host FROM admin_access_keys WHERE account_id=?').all(account.id)).map(row => String(row.host));
    return { account: { id: account.id, name: account.name }, entered, keys: this.keysRequired, hosts };
  }
  async keys(accountId: string) {
    await this.ready;
    const keys = await this.db.prepare('SELECT id,name,host,created_at AS "createdAt",used_at AS "usedAt" FROM admin_access_keys WHERE account_id=? ORDER BY created_at,id').all(accountId);
    const left = await this.db.prepare('SELECT count(*)::int AS n FROM admin_access_codes WHERE account_id=?').get(accountId);
    return { keys, codesLeft: Number(left!.n) };
  }

  /**
   * One change of the keys or the codes. The confirmation of money is shared by the whole session for ten minutes, so a copied
   * session could use it to add a key of its own; this permission is known only to the page that asked for it.
   */
  grant(session: string) { return this.issue(session, 'grant'); }
  /** The first key needs the code from a letter, every other change an open cabinet and a proof made for it. */
  private async mayChange(accountId: string, session: string, grant: unknown) {
    const known = await this.hasKeys(accountId);
    if (known) await this.require(session);
    if (typeof grant !== 'string' || !await this.spend(grant, session, 'grant'))
      throw new AuthError(403, known ? 'Подтверди действие ключом.' : 'Подтверди вход кодом из письма.', known ? 'grant_key_required' : 'confirm_required');
  }
  private async issue(session: string, purpose: AccessPurpose) {
    await this.ready;
    const now = this.now(), value = randomBytes(32).toString('base64url');
    await this.db.prepare('DELETE FROM admin_access_questions WHERE created_at<=?').run(now - CHALLENGE_AGE);
    try { await this.db.prepare('INSERT INTO admin_access_questions(id,session_id,purpose,created_at) VALUES(?,?,?,?)').run(hex(value), session, purpose, now); }
    catch (error) { if ((error as { code?: string }).code === '23503') throw new AuthError(401, 'Войди в аккаунт ещё раз.'); throw error; }
    return value;
  }
  async question(account: { id: string; email: string }, session: string, purpose: unknown, host: string, grant?: unknown) {
    if (purpose !== 'create' && purpose !== 'enter' && purpose !== 'confirm' && purpose !== 'manage') throw refused();
    if (purpose === 'create') await this.mayChange(account.id, session, grant);
    const challenge = await this.issue(session, purpose);
    const rows = await this.db.prepare('SELECT id,transports FROM admin_access_keys WHERE account_id=? AND host=?').all(account.id, host);
    return { challenge, host, keys: rows.map(row => ({ id: String(row.id), transports: String(row.transports).split(',').filter(Boolean) })),
      ...(purpose === 'create' ? { user: { id: digest('royal-cabinet:' + account.id).toString('base64url'), name: account.email }, algorithms: ALGORITHMS } : {}) };
  }
  /** A question is answered once, in the session and for the purpose it was asked for. */
  private async spend(value: string, session: string, purpose: AccessPurpose) {
    return !!await this.db.prepare('DELETE FROM admin_access_questions WHERE id=? AND session_id=? AND purpose=? AND created_at>? RETURNING id')
      .get(hex(value), session, purpose, this.now() - CHALLENGE_AGE);
  }
  private async answered(challenge: string, session: string, purpose: AccessPurpose) {
    if (!await this.spend(challenge, session, purpose)) throw new AuthError(400, 'Время вышло. Попробуй ещё раз.', 'access_key_invalid');
  }

  /** Checks a key or a recovery code; a code works once. */
  private async prove(accountId: string, session: string, purpose: 'enter' | 'confirm' | 'manage', origin: string, body: { key?: AdminAssertion; code?: unknown }) {
    try { return await this.checked(accountId, session, purpose, origin, body); }
    catch (error) {
      if (error instanceof AuthError) console.warn(JSON.stringify({ event: 'admin-access-refused', purpose, by: body.code === undefined ? 'key' : 'code' }));
      throw error;
    }
  }
  private async checked(accountId: string, session: string, purpose: 'enter' | 'confirm' | 'manage', origin: string, body: { key?: AdminAssertion; code?: unknown }): Promise<{ by: 'key' | 'code'; name?: string }> {
    await this.ready;
    if (body.code !== undefined) { await this.spendCode(accountId, body.code); return { by: 'code' }; }
    const key = body.key;
    if (!key || typeof key !== 'object') throw refused();
    const host = new URL(origin).hostname, rawClient = bytes(key.clientData), rawAuthenticator = bytes(key.authenticator), signature = bytes(key.signature);
    bytes(key.id, 1400);
    const challenge = clientData(rawClient, 'webauthn.get', origin), { counter } = authenticator(rawAuthenticator, host);
    await this.answered(challenge, session, purpose);
    const row = await this.db.prepare('SELECT public_key,algorithm,name FROM admin_access_keys WHERE id=? AND account_id=? AND host=?').get(key.id, accountId, host);
    if (!row) throw refused();
    const signed = Buffer.concat([rawAuthenticator, digest(rawClient)]);
    if (!verify('sha256', signed, publicKey(Buffer.from(String(row.public_key), 'base64url'), Number(row.algorithm)), signature)) throw refused();
    // Keys synchronised between devices always send zero; a key that counts never goes back.
    const used = await this.db.prepare('UPDATE admin_access_keys SET counter=?,used_at=? WHERE id=? AND (counter<? OR (counter=0 AND ?=0)) RETURNING id')
      .get(counter, this.now(), key.id, counter, counter);
    if (!used) { console.warn(JSON.stringify({ event: 'admin-key-counter' })); throw refused(); }
    return { by: 'key', name: String(row.name) };
  }
  private async spendCode(accountId: string, value: unknown) {
    await this.db.transaction(async () => {
      const row = await this.db.prepare('DELETE FROM admin_access_codes WHERE account_id=? AND code_hash=? RETURNING code_hash').get(accountId, hex(accountId + ':' + plainCode(value)));
      if (!row) throw new AuthError(400, 'Запасной код не подошёл. Каждый код работает один раз.', 'access_code_invalid');
      await this.record(accountId, 'access-code', 'Использован запасной код');
    }, LOCK);
  }
  private async open(session: string) {
    const now = this.now();
    await this.db.prepare(`INSERT INTO admin_access_entries(session_id,entered_at,seen_at) VALUES(?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET entered_at=excluded.entered_at,seen_at=excluded.seen_at`).run(session, now, now);
  }
  /** Whoever signed in by a code a moment ago has shown the mailbox already. A session carried over from an older sign-in has an end of its own. */
  async justSignedIn(session: string) {
    await this.ready;
    return !!await this.db.prepare('SELECT 1 FROM session_families WHERE id=? AND previous_hash IS NULL AND ends IS NULL AND rotated_at>?').get(session, this.now() - FRESH_SIGN_IN);
  }
  /** The caller has checked the code. */
  async enterByLetter(accountId: string, session: string) {
    await this.db.transaction(async () => { await this.open(session); await this.record(accountId, 'access-enter', 'Вход по коду из письма'); }, LOCK);
  }
  async confirmByLetter(accountId: string, session: string) {
    await this.require(session);
    // The journal first: without its line the money stays closed.
    await this.record(accountId, 'access-confirm', 'Денежные действия открыты на 10 минут кодом из письма');
    return this.store.confirmAdmin(session);
  }
  async enter(accountId: string, session: string, origin: string, body: { key?: AdminAssertion; code?: unknown }) {
    const { by, name } = await this.prove(accountId, session, 'enter', origin, body);
    await this.db.transaction(async () => {
      await this.open(session);
      if (by === 'key') await this.record(accountId, 'access-enter', 'Вход по ключу: ' + name);
    }, LOCK);
    // Whoever lost the device enters by a code and adds a new key at once: one code is enough for both.
    return by === 'code' ? { by, grant: await this.grant(session) } : { by };
  }
  async confirm(accountId: string, session: string, origin: string, body: { key?: AdminAssertion; code?: unknown }) {
    await this.require(session);
    const { by, name } = await this.prove(accountId, session, 'confirm', origin, body);
    if (by === 'key') await this.record(accountId, 'access-confirm', 'Денежные действия открыты на 10 минут ключом: ' + name);
    return { until: await this.store.confirmAdmin(session) };
  }
  async manage(accountId: string, session: string, origin: string, body: { key?: AdminAssertion; code?: unknown }) {
    await this.require(session);
    await this.prove(accountId, session, 'manage', origin, body);
    return { grant: await this.grant(session) };
  }
  /** The question for a new key was given for a permission, so its answer needs no other. */
  async add(accountId: string, session: string, origin: string, body: { key?: AdminRegistration; name?: unknown }) {
    const { key } = body, name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!key || typeof key !== 'object') throw refused();
    if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) throw new AuthError(400, 'Назови ключ: до 40 символов.');
    const host = new URL(origin).hostname, id = bytes(key.id, 1400), rawAuthenticator = bytes(key.authenticator);
    const challenge = clientData(bytes(key.clientData), 'webauthn.create', origin), { attested, counter } = authenticator(rawAuthenticator, host);
    const length = rawAuthenticator.length >= 55 ? rawAuthenticator.readUInt16BE(53) : 0;
    if (!attested || !length || !rawAuthenticator.subarray(55, 55 + length).equals(id)) throw refused();
    const spki = bytes(key.publicKey); publicKey(spki, key.algorithm);
    const transports = (Array.isArray(key.transports) ? key.transports : []).filter(t => typeof t === 'string' && /^[a-z-]{2,20}$/.test(t)).slice(0, 8).join(',');
    await this.answered(challenge, session, 'create');
    const codes = await this.db.transaction(async () => {
      const count = Number((await this.db.prepare('SELECT count(*)::int AS n FROM admin_access_keys WHERE account_id=?').get(accountId))!.n);
      // Two pages may have started with no keys. The one that comes second is not the first key any more.
      if (count && !await this.entry(session)) throw new AuthError(403, 'Кабинет закрыт. Войди по ключу.', 'admin_locked');
      if (count >= MAX_KEYS) throw new AuthError(409, 'Уже добавлено 10 ключей. Удали лишний.');
      const now = this.now();
      const added = await this.db.prepare(`INSERT INTO admin_access_keys(id,account_id,host,public_key,algorithm,counter,transports,name,created_at,used_at)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING id`)
        .get(key.id, accountId, host, spki.toString('base64url'), key.algorithm, counter, transports, name, now, now);
      if (!added) throw new AuthError(409, 'Этот ключ уже добавлен.');
      await this.record(accountId, 'access-key-add', 'Добавлен ключ: ' + name);
      if (count) return;
      await this.open(session);
      return this.writeCodes(accountId);
    }, LOCK);
    return codes ? { codes } : {};
  }
  async remove(accountId: string, session: string, host: string, { id, grant }: { id?: unknown; grant?: unknown }) {
    await this.mayChange(accountId, session, grant);
    await this.db.transaction(async () => {
      const rows = await this.db.prepare('SELECT id,name,host FROM admin_access_keys WHERE account_id=?').all(accountId), found = rows.find(key => key.id === id);
      if (!found) throw new AuthError(404, 'Ключ не найден. Обнови страницу.');
      // Without any key a letter would open the cabinet again.
      if (rows.length === 1) throw new AuthError(409, 'Это последний ключ. Сначала добавь другой.');
      if (found.host === host && rows.filter(key => key.host === host).length === 1) throw new AuthError(409, 'Это последний ключ для этого сайта. Сначала добавь другой.');
      await this.db.prepare('DELETE FROM admin_access_keys WHERE id=?').run(found.id);
      // A key is removed when a device is lost or sold: whatever it opened closes.
      await this.db.prepare('DELETE FROM admin_access_entries e USING session_families f WHERE f.id=e.session_id AND f.account_id=? AND f.id<>?').run(accountId, session);
      await this.record(accountId, 'access-key-remove', 'Удалён ключ: ' + found.name);
    }, LOCK);
    return this.keys(accountId);
  }
  /** New codes replace the old ones. They are shown once: the table keeps hashes only. */
  async renewCodes(accountId: string, session: string, grant: unknown) {
    if (!await this.hasKeys(accountId)) throw new AuthError(409, 'Сначала добавь ключ.');
    await this.mayChange(accountId, session, grant);
    return this.db.transaction(async () => {
      await this.record(accountId, 'access-codes', 'Созданы новые запасные коды');
      return { codes: await this.writeCodes(accountId) };
    }, LOCK);
  }
  private async writeCodes(accountId: string) {
    const codes = Array.from({ length: CODES }, newCode);
    await this.db.prepare('DELETE FROM admin_access_codes WHERE account_id=?').run(accountId);
    for (const code of codes) await this.db.prepare('INSERT INTO admin_access_codes(account_id,code_hash) VALUES(?,?)').run(accountId, hex(accountId + ':' + plainCode(code)));
    return codes;
  }
  private async record(accountId: string, action: string, reason: string) {
    await this.store.financeAdmin.command({ id: randomUUID(), actorId: accountId, playerId: accountId, source: 'access', action, reason }, async () => ({}));
  }
}
