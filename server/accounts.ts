import { nameTaken, playerNameError } from '../src/shared/playerName';
import { DemoWalletStore } from './demoWallet';
import { demoBalanceUnits, recordDemoUnits, saveDemoUnits } from './demoWalletAmounts';
import { allowedOrigins, originAllowed } from './cors';
import { CLUB_FINE_SOURCE } from '../src/shared/security';
import {CaribbeanCrewStore} from './caribbeanCrew';
import {StarSpinCollectionStore} from './starSpinCollection';
import { CasinoApiProWallet } from './casinoApiProWallet';
import { ModerationStore } from './moderation';
import { ClubSanctionStore } from './clubSanctions';
import { IntoxicationStore } from './intoxicationStore';
import { PaymentClient, paymentClientConfig } from './payments/client';
import { PaymentCredits } from './payments/credits';
import { SandboxPaymentStore } from './payments/sandbox';
import { sandboxConfig, SandboxNowPayments } from './payments/sandbox-provider';
import { normalizeAppearance } from '../src/shared/appearance';
import { normalizeCharacterAppearance, type CharacterAppearance } from '../src/shared/skinStudio';
import { SkinStudioStore } from './skinStudio';
import { CodexSkinDescriptions } from './skinDescriptions';
import { CodexSkinImages } from './skinImages';
import { NileSkinPayments } from './nileSkinPayments';
import { CommonSkinPayments } from './skinPayments';
import { VirtualPvpLedger } from './pvp/virtual-wallet';
import { PvpStore } from './pvp/store';
import { NileCombatEscrow } from './finance/combat-escrow';
import { isPlayerCharacter } from '../src/shared/characters';
import { PostgresDatabase } from './database';
import { applyAccountSchemaMigrations } from './game-database-migrations';
import { randomBytes, randomUUID, createHash, createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { FinanceAdminStore } from './admin/store';
import { ProgressionStore } from './progression/store';
import { instrumentProgressionWallet, instrumentProgressionPvpLedger } from './progression/sources';
import { LiveFreeSpinService } from './progression/freeSpins';
import { FreeSkinGenerations } from './progression/skinGenerations';

export type Account = { id: string; email: string; name: string; nameReview?: boolean; skin: number | null; appearance?: CharacterAppearance | null };
export class AuthError extends Error {
  constructor(public status: number, message: string, public code?: string, public retryAt?: number) { super(message); }
}

/** A browser that signed in before asks for letters from its own allowance, so a stranger cannot use it up. */
export const DEVICE_AGE = 400 * 24 * 60 * 60 * 1000;
const DEVICES_PER_ACCOUNT = 10;
const secretToken = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** The access key of a session works for an hour. The refresh key then gives a new pair, and the session ends after thirty days without a visit. */
export const ACCESS_AGE = 60 * 60 * 1000;
export const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
/** The browser drops the access cookie first, so a request never arrives with a key that has just ended. */
const ACCESS_LEEWAY = 5 * 60 * 1000;
/** Requests sent together carry the same refresh key; for this long the previous one gives the same answer. */
const REFRESH_GRACE = 2 * 60 * 1000;
/** A confirmation code of the cabinet covers the actions of the next ten minutes in the same session. */
export const ADMIN_CONFIRM_AGE = 10 * 60 * 1000;
export type SessionKeys = { access: string; refresh: string };

function accountEmail(raw: unknown) {
  if (typeof raw !== 'string') throw new AuthError(400, 'Введи почту.');
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError(400, 'Проверь адрес почты.');
  return email;
}

function gameName(value: unknown) {
  if (typeof value !== 'string') throw new AuthError(400, 'Введи игровое имя.');
  const error = playerNameError(value);
  if (error) throw new AuthError(400, error.message, error.code);
  return value;
}

function nameConflict(error: unknown): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg?.code === '23505' && pg.constraint === 'accounts_name_unique_v1')
    throw new AuthError(409, nameTaken, 'name_taken');
  throw error;
}

const MARKUP_LOOKALIKES: Record<string, string> = { '<': '‹', '>': '›', '"': '”', "'": '’', '`': '’' };
/** Names saved before the character rule are shown with harmless lookalikes; the stored value is unchanged. */
export const displayName = (name: string) => name.replace(/[<>"'`]/gu, character => MARKUP_LOOKALIKES[character]);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export class AccountStore {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  readonly schema: string;
  readonly wallet: DemoWalletStore;
  readonly progression: ProgressionStore;
  readonly rewardSpins: LiveFreeSpinService;
  readonly caribbeanCrew:CaribbeanCrewStore;
  readonly starSpinCollection:StarSpinCollectionStore;
  readonly pvp: PvpStore;
  readonly combat: NileCombatEscrow;
  readonly casinoApiProWallet: CasinoApiProWallet;
  readonly moderation: ModerationStore;
  readonly clubSanctions: ClubSanctionStore;
  readonly drinking: IntoxicationStore;
  readonly cryptoWallet: PaymentClient;
  readonly skinStudio: SkinStudioStore;
  readonly skinRewards: FreeSkinGenerations;
  readonly paymentCredits: PaymentCredits;
  readonly sandboxPayments: SandboxPaymentStore;
  readonly financeAdmin: FinanceAdminStore;
  readonly paymentEventSecret: string;
  readonly events = new EventEmitter();
  private sessionCleanup?: Promise<void>;
  private nextSessionCleanup = 0;
  private wagerSweep?:ReturnType<typeof setInterval>;
  private sweeping?:Promise<unknown>;
  /** Refresh keys this process has already marked as shown by the browser. */
  private readonly shownKeys = new Set<string>();
  constructor(name = 'royal_game') {
    this.db = new PostgresDatabase(name);
    this.schema = this.db.schema;
    const schemaReady = this.db.transaction(async () => this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL, skin INTEGER CHECK(skin >= 0), created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);`)).then(() => applyAccountSchemaMigrations(this.db));
    const commonWallet = new DemoWalletStore(this.db, undefined, undefined, schemaReady);
    this.progression = new ProgressionStore(this.db,{prerequisite:commonWallet.ready,
      onLevel: (accountId, level) => { this.events.emit('progression-level', accountId, level); }});
    this.wallet = instrumentProgressionWallet(this.db,commonWallet,this.progression);
    this.rewardSpins = new LiveFreeSpinService(this.db,this.wallet,this.progression,undefined,undefined,id=>this.financeAdmin.assertAllowed(id));
    this.caribbeanCrew=new CaribbeanCrewStore(this.db,schemaReady);
    this.starSpinCollection=new StarSpinCollectionStore(this.db,schemaReady);
    const sandbox = sandboxConfig();
    this.sandboxPayments = new SandboxPaymentStore(this.db, sandbox, new SandboxNowPayments(sandbox), this.wallet.ready);
    const virtualWallet=instrumentProgressionPvpLedger(this.db,new VirtualPvpLedger(this.db,this.wallet),this.progression);
    this.pvp=new PvpStore(virtualWallet);
    this.combat=new NileCombatEscrow(virtualWallet);
    this.casinoApiProWallet = new CasinoApiProWallet(this.db, schemaReady);
    this.moderation = new ModerationStore(this.db, schemaReady);
    this.drinking = new IntoxicationStore(this.db, (id, state) => { this.events.emit('drinking', id, state); }, schemaReady);
    const payments = paymentClientConfig();
    this.paymentCredits = new PaymentCredits(this.db, schemaReady);
    this.paymentEventSecret = payments.eventSecret;
    this.cryptoWallet = new PaymentClient(payments, this.paymentCredits);
    this.financeAdmin = new FinanceAdminStore(this.db,schemaReady);
    const commonSkins=new CommonSkinPayments(this.db,this.wallet.ready),legacySkins=new NileSkinPayments();
    this.skinRewards=new FreeSkinGenerations(this.db,this.progression.ready);
    this.skinStudio = new SkinStudioStore(this.db, {skinPurchase:async(account,id,action,terms)=>{
      const job=await this.db.prepare('SELECT payment_source,reward_grant_id FROM skin_jobs WHERE id=?').get(id);
      if(job?.reward_grant_id)return this.skinRewards.skinPurchase(account,id,action);
      if(job?.payment_source==='nile')return legacySkins.skinPurchase(account,id,action);
      return commonSkins.skinPurchase(account,id,action,terms);
    }}, new CodexSkinImages(), () => true,
      (id, appearance) => this.events.emit('appearance', id, appearance), Promise.all([this.wallet.ready,this.skinRewards.ready]).then(()=>{}), Date.now, new CodexSkinDescriptions(),this.skinRewards);
    this.clubSanctions = new ClubSanctionStore(this.db, this.moderation.ready, this.skinStudio.ready,
      (accountId, operationId, amountCents) => this.chargeClubFine(accountId, operationId, amountCents));
    this.ready = Promise.all([schemaReady, this.wallet.ready, this.progression.ready, this.rewardSpins.ready, this.caribbeanCrew.ready, this.starSpinCollection.ready, this.sandboxPayments.ready, this.pvp.ready, this.combat.ready, this.casinoApiProWallet.ready, this.moderation.ready, this.clubSanctions.ready, this.drinking.ready, this.paymentCredits.ready, this.skinStudio.ready, this.financeAdmin.ready]).then(() => {
      this.wagerSweep=setInterval(()=>{if(!this.sweeping)this.sweeping=Promise.allSettled([this.pvp.sweep(),this.combat.recoverExpired(),this.progression.processPending()]).finally(()=>{this.sweeping=undefined;});},1000);
      this.wagerSweep.unref();
    });
    this.events.setMaxListeners(0);
  }
  private async chargeClubFine(accountId: string, operationId: string, amountCents: number) {
    // The sanction store holds the same account lock as game wagers and skin purchases.
    if (!this.db.inTransaction) throw new Error('Fine debit requires an account transaction');
    await this.wallet.ready;
    await this.financeAdmin.assertAllowed(accountId);
    const balance = await demoBalanceUnits(this.db, accountId);
    if (balance < amountCents) return false;
    const remaining = balance - amountCents;
    await saveDemoUnits(this.db, accountId, remaining);
    await recordDemoUnits(this.db, accountId, `${CLUB_FINE_SOURCE}:${operationId}`, 'bet', -amountCents, remaining, CLUB_FINE_SOURCE, 'Клубный штраф');
    return true;
  }
  /** Opens a session for an address whose owner has just confirmed it. beforeSignup runs only for a new address and may throw to refuse the account. */
  async login(rawEmail: unknown, rawDevice?: unknown, beforeSignup?: () => void) {
    await this.ready;
    const email = accountEmail(rawEmail);
    await this.clearExpiredSessions(Date.now());
    return this.db.transaction(async () => {
      const fields = 'id,email,name,name_review AS "nameReview",skin,appearance';
      let row = await this.db.prepare(`SELECT ${fields} FROM accounts WHERE email = ?`).get(email) as Account | undefined;
      const now = Date.now();
      const device = row && await this.device(row.id, rawDevice, now);
      if (!row) {
        beforeSignup?.();
        const id = randomUUID();
        // Nobody signs in with a password any more. The column stays for a rollback and holds a value no password matches.
        const noPassword = randomBytes(16).toString('hex') + ':' + randomBytes(64).toString('hex');
        const signup = this.db.prepare(`INSERT INTO accounts (id,email,name,password,created_at) VALUES (?,?,?,?,?)
          ON CONFLICT (lower(name COLLATE "C")) DO NOTHING RETURNING ${fields}`);
        for (let attempt = 0; !row && attempt < 8; attempt++) {
          const name = 'Player_' + randomBytes(4).toString('hex').toUpperCase();
          row = await signup.get(id, email, name, noPassword, now) as Account | undefined;
        }
        if (!row) throw new AuthError(503, 'Не получилось войти. Попробуй ещё раз.');
      }
      let issuedDevice: string | undefined;
      if (device) await this.db.prepare('UPDATE account_devices SET last_used=? WHERE hash=?').run(now, device);
      else {
        issuedDevice = randomBytes(32).toString('hex');
        await this.db.prepare('INSERT INTO account_devices (hash,account_id,created_at,last_used) VALUES (?,?,?,?)').run(digest(issuedDevice), row.id, now, now);
        await this.db.prepare(`DELETE FROM account_devices WHERE account_id=? AND hash NOT IN (
          SELECT hash FROM account_devices WHERE account_id=? ORDER BY last_used DESC, created_at DESC LIMIT ${DEVICES_PER_ACCOUNT})`).run(row.id, row.id);
      }
      const keys = await this.openSession(randomBytes(32).toString('hex'), row.id, now);
      return { token: keys.access, refresh: keys.refresh, account: this.publicAccount(row), device: issuedDevice };
    }, { lockKey: 'email:' + email });
  }
  private async device(accountId: string, raw: unknown, now: number) {
    if (!secretToken(raw)) return;
    return (await this.db.prepare('SELECT hash FROM account_devices WHERE hash=? AND account_id=? AND last_used>?')
      .get(digest(raw), accountId, now - DEVICE_AGE))?.hash as string | undefined;
  }
  /** Whether this browser has signed in to the account of the address before. */
  async knownDevice(rawEmail: unknown, rawDevice: unknown) {
    await this.ready;
    const account = await this.db.prepare('SELECT id FROM accounts WHERE email=?').get(accountEmail(rawEmail));
    return !!account && !!await this.device(account.id, rawDevice, Date.now());
  }
  private async openSession(id: string, accountId: string, now: number, ends: number | null = null): Promise<SessionKeys> {
    // The first half of every refresh key names the session, the second half is the secret that changes.
    const handle = randomBytes(16).toString('hex'), refresh = handle + randomBytes(16).toString('hex');
    await this.db.prepare('INSERT INTO session_families(id,account_id,handle,secret,refresh_hash,rotated_at,expires,ends) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, accountId, handle, randomBytes(32).toString('hex'), digest(refresh), now, ends ?? now + SESSION_AGE, ends);
    return { access: await this.accessKey(id, accountId, now), refresh };
  }
  private async accessKey(family: string, accountId: string, now: number) {
    const access = randomBytes(32).toString('hex');
    await this.db.prepare('INSERT INTO sessions(hash,account_id,expires,family) VALUES(?,?,?,?)').run(digest(access), accountId, now + ACCESS_AGE + ACCESS_LEEWAY, family);
    return access;
  }
  /**
   * Exchanges a refresh key for a new pair. The next key is derived from the presented one, so requests sent together and a
   * repeat after a lost answer receive the same key. A replaced key that comes back after its successor was used, and any
   * older one, has been copied: the whole session ends.
   */
  async refresh(raw: string | undefined): Promise<SessionKeys | undefined> {
    await this.ready;
    if (!secretToken(raw)) return;
    const hash = digest(raw);
    const found = await this.db.prepare('SELECT id FROM session_families WHERE handle=?').get(raw.slice(0, 32));
    if (!found) return;
    await this.clearExpiredSessions(Date.now());
    const result = await this.db.transaction(async () => {
      const now = Date.now();
      const row = await this.db.prepare('SELECT * FROM session_families WHERE id=? AND expires>?').get(found.id, now);
      if (!row) return;
      const next = row.handle + createHmac('sha256', row.secret).update(raw).digest('hex').slice(0, 32);
      if (row.refresh_hash === hash) {
        await this.db.prepare('UPDATE session_families SET refresh_hash=?,previous_hash=?,seen=false,rotated_at=?,expires=LEAST(?,COALESCE(ends,?)) WHERE id=?')
          .run(digest(next), hash, now, now + SESSION_AGE, now + SESSION_AGE, row.id);
      } else if (row.previous_hash !== hash || (row.seen && row.rotated_at + REFRESH_GRACE < now)) {
        await this.db.prepare('DELETE FROM session_families WHERE id=?').run(row.id);
        return 'copied' as const;
      }
      return { access: await this.accessKey(row.id, row.account_id, now), refresh: next };
    }, { lockKey: 'session:' + found.id });
    if (result === 'copied') {
      console.warn(JSON.stringify({ event: 'session-key-reused' }));
      this.events.emit('logout', found.id);
      return;
    }
    return result;
  }
  /** The browser has shown the new refresh key, so the answer that carried it arrived. */
  async acknowledge(raw: string | undefined) {
    if (!secretToken(raw)) return;
    const hash = digest(raw);
    if (this.shownKeys.has(hash)) return;
    await this.ready;
    await this.db.prepare('UPDATE session_families SET seen=true WHERE refresh_hash=? AND NOT seen').run(hash);
    if (this.shownKeys.size >= 10_000) this.shownKeys.clear();
    this.shownKeys.add(hash);
  }
  /** Sessions opened before the hourly keys receive a pair on the next visit; they keep their id and the day they were to end. */
  async adopt(token: string | undefined): Promise<SessionKeys | undefined> {
    await this.ready;
    if (!secretToken(token)) return;
    const hash = digest(token);
    return this.db.transaction(async () => {
      const now = Date.now();
      const row = await this.db.prepare('SELECT account_id,expires FROM sessions WHERE hash=? AND family IS NULL AND expires>?').get(hash, now);
      if (!row) return;
      const keys = await this.openSession(hash, row.account_id, now, row.expires);
      await this.db.prepare('UPDATE sessions SET family=?,expires=LEAST(expires,?) WHERE hash=?').run(hash, now + ACCESS_AGE + ACCESS_LEEWAY, hash);
      return keys;
    }, { lockKey: 'session:' + hash });
  }

  private async clearExpiredSessions(now: number) {
    if (this.sessionCleanup) { await this.sessionCleanup; return; }
    if (now < this.nextSessionCleanup) return;
    const cleanup = this.db.transaction(async () => {
      await this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
      await this.db.prepare('DELETE FROM session_families WHERE expires <= ?').run(now);
      await this.db.prepare('DELETE FROM account_devices WHERE last_used <= ?').run(now - DEVICE_AGE);
    }, { lockKey: 'session-cleanup' });
    this.sessionCleanup = cleanup;
    try { await cleanup; this.nextSessionCleanup = now+60000; }
    finally { if (this.sessionCleanup === cleanup) this.sessionCleanup = undefined; }
  }
  private publicAccount(row: Account): Account { return { id: row.id, email: row.email, name: displayName(row.name), ...(row.nameReview && { nameReview: true }), skin: row.skin, appearance: normalizeCharacterAppearance(row.appearance) }; }
  async currentAccount(id: string): Promise<Account | undefined> {
    await this.ready;
    const row = await this.db.prepare('SELECT id,email,name,name_review AS "nameReview",skin,appearance FROM accounts WHERE id=?').get(id) as Account | undefined;
    return row ? this.publicAccount(row) : undefined;
  }
  /** hash names the session itself and stays the same while its hourly keys change. */
  async session(token: string | undefined) {
    await this.ready;
    if (!secretToken(token)) return undefined;
    return this.sessionBy('JOIN sessions s ON s.account_id=a.id WHERE s.hash=? AND s.expires>?', 'COALESCE(s.family,s.hash)', digest(token));
  }
  /** The same for a handshake, whose answer cannot carry new keys: a refresh key is recognised here without being spent. */
  async sessionOf(cookie: string | undefined) {
    const session = await this.session(cookieToken(cookie));
    const refresh = session ? undefined : cookieValue(cookie, REFRESH_COOKIE);
    if (session || !secretToken(refresh)) return session;
    const hash = digest(refresh);
    return await this.sessionBy('JOIN session_families f ON f.account_id=a.id WHERE f.refresh_hash=? AND f.expires>?', 'f.id', hash)
      // A request sent at the same moment may already have replaced the key.
      ?? this.sessionBy(`JOIN session_families f ON f.account_id=a.id WHERE f.previous_hash=? AND f.expires>? AND f.rotated_at>${Date.now() - REFRESH_GRACE}`, 'f.id', hash);
  }
  private async sessionBy(source: string, id: string, hash: string) {
    const row = await this.db.prepare(`SELECT ${id} AS session,a.id,a.email,a.name,a.name_review AS "nameReview",a.skin,a.appearance FROM accounts a ${source}`)
      .get(hash, Date.now()) as Account & { session: string } | undefined;
    return row ? { account: this.publicAccount(row), hash: row.session } : undefined;
  }
  async active(id: string) {
    await this.ready; const now = Date.now();
    return !!(await this.db.prepare(`SELECT 1 FROM session_families WHERE id=? AND expires>?
      UNION ALL SELECT 1 FROM sessions WHERE hash=? AND family IS NULL AND expires>?`).get(id, now, id, now));
  }
  /** The owner has entered the code from the letter: money actions of this session are allowed for a while. */
  async confirmAdmin(session: string) {
    await this.ready;
    const until = Date.now() + ADMIN_CONFIRM_AGE;
    const row = await this.db.prepare('UPDATE session_families SET admin_until=? WHERE id=? RETURNING id').get(until, session);
    if (!row) throw new AuthError(401, 'Войди в аккаунт ещё раз.');
    return until;
  }
  async adminConfirmed(session: string) {
    await this.ready; const now = Date.now();
    return !!(await this.db.prepare('SELECT 1 FROM session_families WHERE id=? AND admin_until>? AND expires>?').get(session, now, now));
  }
  async health() { await this.ready; await this.db.prepare('SELECT 1').get(); }
  async select(id: string, skin: unknown, rawName?: unknown, rawAppearance?: unknown) {
    await this.ready;
    const custom = rawAppearance !== undefined;
    const appearance = custom ? normalizeAppearance(rawAppearance) : null;
    if (custom && !appearance) throw new AuthError(400, 'Проверь настройки внешности.');
    if (!custom && !isPlayerCharacter(skin)) throw new AuthError(400, 'Выбери персонажа из списка.');
    const selectedSkin = custom ? 0 : skin as number;
    const name = rawName === undefined ? undefined : gameName(rawName);
    if (name === undefined) await this.db.prepare('UPDATE accounts SET skin=?,appearance=?::jsonb WHERE id=?').run(selectedSkin, appearance ? JSON.stringify(appearance) : null, id);
    else await this.db.prepare('UPDATE accounts SET skin=?,appearance=?::jsonb,name=?,name_review=false WHERE id=?').run(selectedSkin, appearance ? JSON.stringify(appearance) : null, name, id).catch(nameConflict);
    if (name !== undefined) this.events.emit('name', id, name);
    this.events.emit('skin', id, selectedSkin);
    this.events.emit('appearance', id, appearance);
  }
  async nameAvailable(id: string, rawName: unknown) {
    await this.ready;
    const name = gameName(rawName);
    const taken = await this.db.prepare('SELECT 1 FROM accounts WHERE lower(name COLLATE "C")=? AND id<>?').get(name.toLowerCase(), id);
    return !taken;
  }
  async rename(id: string, rawName: unknown) {
    await this.ready;
    const name = gameName(rawName);
    await this.db.prepare('UPDATE accounts SET name=?,name_review=false WHERE id=?').run(name, id).catch(nameConflict);
    this.events.emit('name', id, name);
  }
  /** Ends the whole session by either of its keys. */
  async logout(token: string | undefined, refresh?: string) {
    await this.ready;
    const ids = new Set<string>();
    if (secretToken(token)) {
      const row = await this.db.prepare('DELETE FROM sessions WHERE hash=? RETURNING hash,family').get(digest(token));
      if (row) ids.add(row.family ?? row.hash);
    }
    if (secretToken(refresh)) {
      const hash = digest(refresh);
      const row = await this.db.prepare('SELECT id FROM session_families WHERE refresh_hash=? OR previous_hash=?').get(hash, hash);
      if (row) ids.add(row.id);
    }
    for (const id of ids) {
      await this.db.prepare('DELETE FROM session_families WHERE id=?').run(id);
      this.events.emit('logout', id);
    }
  }
  async close() { await this.ready; clearInterval(this.wagerSweep);await this.sweeping; await this.db.close(); }
}
export const accounts = new AccountStore(process.env.NODE_ENV === 'test' ? process.env.AUTH_DB_PATH || ':memory:' : 'royal_game');
export const ACCESS_COOKIE = 'royal_session', REFRESH_COOKIE = 'royal_refresh';
export const cookieValue = (cookie: string | undefined, name: string) =>
  cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
export const cookieToken = (cookie: string | undefined) => cookieValue(cookie, ACCESS_COOKIE);
/** The origin of a request must be declared by the owner. A missing origin is a service call. */
export function allowedOrigin(origin: string | undefined) { return originAllowed(origin, allowedOrigins()); }
