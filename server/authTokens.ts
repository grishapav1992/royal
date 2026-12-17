import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PostgresDatabase } from './database';
import { ACCESS_TOKEN_TTL_MS, REFRESH_REUSE_GRACE_MS, REFRESH_TOKEN_TTL_MS, SESSION_FAMILY_MAX_AGE_MS } from '../src/shared/authContract';

/** Room and logout identity of a sign-in lineage. Legacy password sessions use their own hash instead. */
export const FAMILY_KEY_PREFIX = 'f:';
export const familyKey = (familyId: string) => FAMILY_KEY_PREFIX + familyId;
const familyIdOf = (key: string) => key.startsWith(FAMILY_KEY_PREFIX) ? key.slice(FAMILY_KEY_PREFIX.length) : undefined;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('hex');
export const isOpaqueToken = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export type IssuedSession = { accessToken: string; refreshToken: string; accessExpiresAt: number; refreshExpiresAt: number; familyKey: string };
export type RefreshOutcome =
  | { status: 'rotated'; accountId: string; session: IssuedSession }
  /** Another request rotated this token moments ago; its cookies are already on the way. */
  | { status: 'superseded' }
  | { status: 'invalid' }
  /** An old token came back after the grace window: the whole lineage is revoked. */
  | { status: 'reused'; familyKey: string };

/**
 * Short opaque access tokens plus rotating refresh tokens grouped in families.
 * Only SHA-256 digests are stored; the raw values live in HttpOnly cookies.
 */
export class AuthTokens {
  private nextCleanup = 0;
  private cleaning?: Promise<void>;
  constructor(private db: PostgresDatabase, readonly ready: Promise<void>) {}

  async issue(accountId: string, now = Date.now()): Promise<IssuedSession> {
    await this.ready;
    await this.cleanup(now);
    const familyId = randomUUID(), familyExpires = now + SESSION_FAMILY_MAX_AGE_MS;
    return this.db.transaction(async () => {
      await this.db.prepare('INSERT INTO auth_families(id,account_id,created_at,expires) VALUES(?,?,?,?)').run(familyId, accountId, now, familyExpires);
      return this.mint(familyId, accountId, now, familyExpires);
    }, { lockKey: 'auth-family:' + familyId });
  }

  private async mint(familyId: string, accountId: string, now: number, familyExpires: number): Promise<IssuedSession> {
    const accessToken = newToken(), refreshToken = newToken();
    const accessExpiresAt = Math.min(now + ACCESS_TOKEN_TTL_MS, familyExpires);
    const refreshExpiresAt = Math.min(now + REFRESH_TOKEN_TTL_MS, familyExpires);
    await this.db.prepare('INSERT INTO auth_access_tokens(hash,family_id,account_id,expires) VALUES(?,?,?,?)').run(digest(accessToken), familyId, accountId, accessExpiresAt);
    await this.db.prepare('INSERT INTO auth_refresh_tokens(hash,family_id,created_at,expires) VALUES(?,?,?,?)').run(digest(refreshToken), familyId, now, refreshExpiresAt);
    return { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt, familyKey: familyKey(familyId) };
  }

  /** Resolves a live access token. Revoked or expired lineages never authenticate. */
  async access(token: string | undefined, now = Date.now()): Promise<{ accountId: string; familyKey: string; expiresAt: number } | undefined> {
    if (!isOpaqueToken(token)) return undefined;
    await this.ready;
    const row = await this.db.prepare(`SELECT a.account_id,a.family_id,a.expires FROM auth_access_tokens a JOIN auth_families f ON f.id=a.family_id
      WHERE a.hash=? AND a.expires>? AND f.revoked_at IS NULL AND f.expires>?`).get(digest(token), now, now);
    return row ? { accountId: String(row.account_id), familyKey: familyKey(String(row.family_id)), expiresAt: Number(row.expires) } : undefined;
  }

  async refresh(token: string | undefined, now = Date.now()): Promise<RefreshOutcome> {
    if (!isOpaqueToken(token)) return { status: 'invalid' };
    await this.ready;
    const hash = digest(token);
    const located = await this.db.prepare('SELECT family_id FROM auth_refresh_tokens WHERE hash=?').get(hash);
    if (!located) return { status: 'invalid' };
    const familyId = String(located.family_id);
    return this.db.transaction(async (): Promise<RefreshOutcome> => {
      const row = await this.db.prepare(`SELECT t.expires,t.used_at,f.account_id,f.expires AS family_expires,f.revoked_at
        FROM auth_refresh_tokens t JOIN auth_families f ON f.id=t.family_id WHERE t.hash=? FOR UPDATE OF t`).get(hash);
      if (!row || row.revoked_at !== null || Number(row.family_expires) <= now) return { status: 'invalid' };
      if (row.used_at !== null) {
        if (now - Number(row.used_at) <= REFRESH_REUSE_GRACE_MS) return { status: 'superseded' };
        await this.revokeFamily(familyId, 'refresh-reuse', now);
        return { status: 'reused', familyKey: familyKey(familyId) };
      }
      if (Number(row.expires) <= now) return { status: 'invalid' };
      await this.db.prepare('UPDATE auth_refresh_tokens SET used_at=? WHERE hash=?').run(now, hash);
      const accountId = String(row.account_id);
      return { status: 'rotated', accountId, session: await this.mint(familyId, accountId, now, Number(row.family_expires)) };
    }, { lockKey: 'auth-family:' + familyId });
  }

  /** A lineage stays usable while it is not revoked, not too old and still has an unused refresh token. */
  async active(key: string, now = Date.now()): Promise<boolean> {
    const familyId = familyIdOf(key);
    if (!familyId) return false;
    await this.ready;
    return !!await this.db.prepare(`SELECT 1 FROM auth_families f WHERE f.id=? AND f.revoked_at IS NULL AND f.expires>?
      AND EXISTS(SELECT 1 FROM auth_refresh_tokens t WHERE t.family_id=f.id AND t.used_at IS NULL AND t.expires>?)`).get(familyId, now, now);
  }

  /** Finds the lineage of an access or refresh token, even after the access token expired. */
  async familyOf(accessToken: string | undefined, refreshToken: string | undefined): Promise<string | undefined> {
    await this.ready;
    for (const [table, token] of [['auth_access_tokens', accessToken], ['auth_refresh_tokens', refreshToken]] as const) {
      if (!isOpaqueToken(token)) continue;
      const row = await this.db.prepare(`SELECT family_id FROM ${table} WHERE hash=?`).get(digest(token));
      if (row) return familyKey(String(row.family_id));
    }
    return undefined;
  }

  async revoke(key: string, reason: string, now = Date.now()): Promise<boolean> {
    const familyId = familyIdOf(key);
    if (!familyId) return false;
    await this.ready;
    return this.db.transaction(() => this.revokeFamily(familyId, reason, now), { lockKey: 'auth-family:' + familyId });
  }

  private async revokeFamily(familyId: string, reason: string, now: number) {
    const result = await this.db.prepare('UPDATE auth_families SET revoked_at=?,revoke_reason=? WHERE id=? AND revoked_at IS NULL').run(now, reason.slice(0, 64), familyId);
    await this.db.prepare('DELETE FROM auth_access_tokens WHERE family_id=?').run(familyId);
    return result.changes > 0;
  }

  /** Bounded physical cleanup. Expiry is always enforced by the queries above. */
  async cleanup(now = Date.now()) {
    if (this.cleaning) return this.cleaning;
    if (now < this.nextCleanup) return;
    this.cleaning = (async () => {
      await this.db.prepare('DELETE FROM auth_access_tokens WHERE expires<=?').run(now);
      await this.db.prepare('DELETE FROM auth_refresh_tokens WHERE expires<=?').run(now);
      await this.db.prepare('DELETE FROM auth_families WHERE expires<=? OR revoked_at<=?').run(now, now - 7 * 24 * 60 * 60 * 1000);
      this.nextCleanup = now + 60000;
    })().finally(() => { this.cleaning = undefined; });
    return this.cleaning;
  }
}
