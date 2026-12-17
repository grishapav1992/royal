import { DemoWalletStore } from './demoWallet';
import { demoBalanceUnits, recordDemoUnits, saveDemoUnits } from './demoWalletAmounts';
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
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { FinanceAdminStore } from './admin/store';
import { ProgressionStore } from './progression/store';
import { instrumentProgressionWallet, instrumentProgressionPvpLedger } from './progression/sources';
import { LiveFreeSpinService } from './progression/freeSpins';
import { FreeSkinGenerations } from './progression/skinGenerations';
import { AuthTokens, FAMILY_KEY_PREFIX, type IssuedSession } from './authTokens';
import { EmailCodes } from './emailCodes';
import { mailerFromEnv, type Mailer } from './mail';
import { normalizeEmail } from '../src/shared/authContract';

export type Account = { id: string; email: string; name: string; skin: number | null; appearance?: CharacterAppearance | null };
type StoredAccount = Account & { password: string | null };
/** Password sign-in remains for local development and tests; production uses email codes unless explicitly re-enabled. */
export const passwordLoginEnabled = (env: NodeJS.ProcessEnv = process.env) => env.NODE_ENV !== 'production' || env.AUTH_PASSWORD_LOGIN === 'enabled';
export type RefreshResult =
  | { status: 'rotated'; account: Account; session: IssuedSession }
  | { status: 'superseded' | 'invalid' | 'reused' };
export class AuthError extends Error { constructor(public status: number, message: string) { super(message); } }
function gameName(value: unknown) {
  if (typeof value !== 'string') throw new AuthError(400, 'Введи игровое имя.');
  const name = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (Array.from(name).length > 24 || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(name) || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)) {
    throw new AuthError(400, 'Игровое имя должно содержать от 1 до 24 символов.');
  }
  return name;
}
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const derive = (password: string, salt: string) => new Promise<Buffer>((resolve, reject) => {
  scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => error ? reject(error) : resolve(key));
});
export const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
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
  readonly tokens: AuthTokens;
  readonly emailCodes: EmailCodes;
  readonly events = new EventEmitter();
  private sessionCleanup?: Promise<void>;
  private nextSessionCleanup = 0;
  private wagerSweep?:ReturnType<typeof setInterval>;
  private sweeping?:Promise<unknown>;
  constructor(name = 'royal_game', options: { mailer?: Mailer } = {}) {
    this.db = new PostgresDatabase(name);
    this.schema = this.db.schema;
    const schemaReady = this.db.transaction(async () => this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL, skin INTEGER CHECK(skin >= 0), created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);`)).then(() => applyAccountSchemaMigrations(this.db));
    this.tokens = new AuthTokens(this.db, schemaReady);
    this.emailCodes = new EmailCodes(this.db, schemaReady, options.mailer ?? mailerFromEnv());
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
  async login(rawEmail: unknown, rawPassword: unknown) {
    await this.ready;
    if (typeof rawEmail !== 'string' || typeof rawPassword !== 'string') throw new AuthError(400, 'Введи почту и пароль.');
    const email = rawEmail.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthError(400, 'Проверь адрес почты.');
    if (rawPassword.length < 8 || rawPassword.length > 128) throw new AuthError(400, 'Пароль должен содержать от 8 до 128 символов.');
    const fields = 'id,email,name,password,skin,appearance';
    let row = (await this.db.prepare(`SELECT ${fields} FROM accounts WHERE email = ?`).get(email)) as StoredAccount | undefined;
    if (!row) {
      const salt = randomBytes(16).toString('hex');
      const password = `${salt}:${(await derive(rawPassword, salt)).toString('hex')}`;
      const id = randomUUID();
      row = await this.db.transaction(async () => {
        const inserted = await this.db.prepare(`INSERT INTO accounts (id,email,name,password,created_at) VALUES (?,?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING ${fields}`)
          .get(id, email, `Игрок ${id.slice(0,6).toUpperCase()}`, password, Date.now());
        return (inserted ?? await this.db.prepare(`SELECT ${fields} FROM accounts WHERE email = ?`).get(email)) as StoredAccount;
      }, { lockKey: 'email:'+email });
    }
    // Accounts created by an email code have no password and cannot use this route.
    if (!row.password?.includes(':')) throw new AuthError(401, 'Неверная почта или пароль.');
    const [salt, expected] = row.password.split(':');
    const actual = await derive(rawPassword, salt);
    if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) throw new AuthError(401, 'Неверная почта или пароль.');
    const token = randomBytes(32).toString('hex');
    await this.clearExpiredSessions(Date.now());
    (await this.db.prepare('INSERT INTO sessions (hash,account_id,expires) VALUES (?,?,?)').run(digest(token), row.id, Date.now() + SESSION_AGE));
    return { token, account: this.publicAccount(row) };
  }
  private email(raw: unknown) {
    const email = normalizeEmail(raw);
    if (!email) throw new AuthError(400, 'Проверь адрес почты.');
    return email;
  }
  /** Sends a sign-in code. The response is the same for new and existing addresses. */
  async requestEmailCode(rawEmail: unknown, ip: string, language: 'ru' | 'en' = 'ru') {
    await this.ready;
    return this.emailCodes.send({ email: this.email(rawEmail), purpose: 'login', ip, language });
  }
  /** A correct code proves the mailbox: the account is created only now, then a new token family starts. */
  async loginWithEmailCode(rawEmail: unknown, code: unknown) {
    await this.ready;
    const email = this.email(rawEmail);
    await this.emailCodes.verify({ email, code, purpose: 'login' });
    const fields = 'id,email,name,password,skin,appearance';
    let row = await this.db.prepare(`SELECT ${fields} FROM accounts WHERE email = ?`).get(email) as StoredAccount | undefined;
    if (!row) {
      const id = randomUUID();
      row = await this.db.transaction(async () => {
        const inserted = await this.db.prepare(`INSERT INTO accounts (id,email,name,password,created_at) VALUES (?,?,?,NULL,?) ON CONFLICT(email) DO NOTHING RETURNING ${fields}`)
          .get(id, email, `Игрок ${id.slice(0,6).toUpperCase()}`, Date.now());
        return (inserted ?? await this.db.prepare(`SELECT ${fields} FROM accounts WHERE email = ?`).get(email)) as StoredAccount;
      }, { lockKey: 'email:'+email });
    }
    const session = await this.tokens.issue(row.id);
    return { session, account: this.publicAccount(row) };
  }
  /** Confirms a sensitive action with a code sent to the signed-in account's own address. */
  async requestConfirmationCode(accountId: string, ip: string, language: 'ru' | 'en' = 'ru') {
    const account = await this.currentAccount(accountId);
    if (!account) throw new AuthError(401, 'Аккаунт не найден.');
    return this.emailCodes.send({ email: account.email, purpose: 'confirm', accountId, ip, language });
  }
  async verifyConfirmationCode(accountId: string, code: unknown) {
    const account = await this.currentAccount(accountId);
    if (!account) throw new AuthError(401, 'Аккаунт не найден.');
    await this.emailCodes.verify({ email: account.email, code, purpose: 'confirm', accountId });
  }
  async refreshSession(refreshToken: string | undefined): Promise<RefreshResult> {
    await this.ready;
    const outcome = await this.tokens.refresh(refreshToken);
    if (outcome.status === 'reused') { this.events.emit('logout', outcome.familyKey); return { status: 'reused' }; }
    if (outcome.status !== 'rotated') return { status: outcome.status };
    const account = await this.currentAccount(outcome.accountId);
    if (!account) return { status: 'invalid' };
    return { status: 'rotated', account, session: outcome.session };
  }
  private async clearExpiredSessions(now: number) {
    if (this.sessionCleanup) { await this.sessionCleanup; return; }
    if (now < this.nextSessionCleanup) return;
    const cleanup = this.db.transaction(async () => { await this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now); }, { lockKey: 'session-cleanup' });
    this.sessionCleanup = cleanup;
    try { await cleanup; this.nextSessionCleanup = now+60000; }
    finally { if (this.sessionCleanup === cleanup) this.sessionCleanup = undefined; }
  }
  private publicAccount(row: Account): Account { return { id: row.id, email: row.email, name: row.name, skin: row.skin, appearance: normalizeCharacterAppearance(row.appearance) }; }
  async currentAccount(id: string): Promise<Account | undefined> {
    await this.ready;
    const row = await this.db.prepare('SELECT id,email,name,skin,appearance FROM accounts WHERE id=?').get(id) as Account | undefined;
    return row ? this.publicAccount(row) : undefined;
  }
  /**
   * Resolves the access cookie. `hash` identifies the sign-in for rooms and logout:
   * the session digest for legacy password sessions, or the token family key.
   */
  async session(token: string | undefined) {
    await this.ready;
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return undefined;
    const hash = digest(token);
    const row = (await this.db.prepare('SELECT a.id,a.email,a.name,a.skin,a.appearance FROM accounts a JOIN sessions s ON s.account_id=a.id WHERE s.hash=? AND s.expires>?').get(hash, Date.now())) as Account | undefined;
    if (row) return { account: this.publicAccount(row), hash };
    const access = await this.tokens.access(token);
    const account = access && await this.currentAccount(access.accountId);
    return account ? { account, hash: access.familyKey, accessExpiresAt: access.expiresAt } : undefined;
  }
  async active(hash: string) {
    await this.ready;
    if (hash.startsWith(FAMILY_KEY_PREFIX)) return this.tokens.active(hash);
    return !!(await this.db.prepare('SELECT hash FROM sessions WHERE hash=? AND expires>?').get(hash, Date.now()));
  }
  async verifyPassword(id:string,value:unknown){
    await this.ready;
    if(typeof value!=='string'||value.length<8||value.length>128)throw new AuthError(401,'Подтверди действие паролем своего аккаунта.');
    const row=await this.db.prepare('SELECT password FROM accounts WHERE id=?').get(id);
    if(!row)throw new AuthError(401,'Аккаунт не найден.');
    if(!String(row.password??'').includes(':'))throw new AuthError(401,'Подтверди действие кодом из письма.');
    const[salt,expected]=String(row.password).split(':');
    if(!timingSafeEqual(await derive(value,salt),Buffer.from(expected,'hex')))throw new AuthError(401,'Неверный пароль подтверждения.');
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
    else await this.db.prepare('UPDATE accounts SET skin=?,appearance=?::jsonb,name=? WHERE id=?').run(selectedSkin, appearance ? JSON.stringify(appearance) : null, name, id);
    if (name !== undefined) this.events.emit('name', id, name);
    this.events.emit('skin', id, selectedSkin);
    this.events.emit('appearance', id, appearance);
  }
  async rename(id: string, rawName: unknown) {
    await this.ready;
    const name = gameName(rawName);
    (await this.db.prepare('UPDATE accounts SET name=? WHERE id=?').run(name, id));
    this.events.emit('name', id, name);
  }
  /** Ends the sign-in behind either cookie: a legacy session, or the whole token family. */
  async logout(token: string | undefined, refreshToken?: string) {
    await this.ready;
    if (token) {
      const hash = digest(token);
      await this.db.prepare('DELETE FROM sessions WHERE hash=?').run(hash);
      this.events.emit('logout', hash);
    }
    const family = await this.tokens.familyOf(token, refreshToken);
    if (family) { await this.tokens.revoke(family, 'logout'); this.events.emit('logout', family); }
  }
  async close() { await this.ready; clearInterval(this.wagerSweep);await this.sweeping; await this.db.close(); }
}
export const accounts = new AccountStore(process.env.NODE_ENV === 'test' ? process.env.AUTH_DB_PATH || ':memory:' : 'royal_game');
export function cookieToken(cookie: string | undefined) { return cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('royal_session='))?.slice('royal_session='.length); }
export function allowedOrigin(origin: string | undefined) {
  if (!origin) return true;
  if (process.env.NODE_ENV === 'production') return origin === process.env.PUBLIC_ORIGIN;
  return /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+):\d+$/.test(origin);
}
