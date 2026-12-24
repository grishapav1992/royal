import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import type { emailApiFromEnv } from '../mail/emailApi';
import { PROMO_MAX_ISSUE_PLAYERS, promoUuid } from '../../src/shared/promoContract';

export class PromoError extends Error { constructor(readonly status: number, message: string) { super(message); } }
export type InviteApi = NonNullable<ReturnType<typeof emailApiFromEnv>>;
const secret = () => randomBytes(32).toString('hex');
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const validInvite = (token: unknown): token is string => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
export const ageStatement = 'adult-email-invitations-v1';
const maxAttempts = 5;
export const inviteAddress = (value: unknown): value is string => typeof value === 'string' && value.length <= 254 &&
  /^[^\s@<>\0,;]+@[^\s@<>\0,;]+\.[^\s@<>\0,;]+$/.test(value.trim());

export function prepareInvitations(db: PostgresDatabase) {
  return applySchemaMigration(db, { id: 'promo-invitations-v1', statements: [
    `CREATE TABLE promo_invitations(
      id TEXT PRIMARY KEY, issue_id TEXT NOT NULL REFERENCES promo_issues(id), campaign_id TEXT NOT NULL REFERENCES promo_campaigns(id),
      email_hash TEXT NOT NULL, code TEXT NOT NULL, link_hash TEXT UNIQUE NOT NULL, unsubscribe_hash TEXT UNIQUE NOT NULL, outbox TEXT,
      age_statement TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
      delivery TEXT NOT NULL DEFAULT 'queued' CHECK(delivery IN ('queued','accepted','failed','suppressed')),
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt BIGINT NOT NULL, claimed_account TEXT REFERENCES accounts(id),
      UNIQUE(campaign_id,email_hash))`,
    'CREATE INDEX promo_invitation_lookup ON promo_invitations(email_hash,code)',
    "CREATE INDEX promo_invitation_expiry ON promo_invitations(expires_at) WHERE delivery='queued'",
    "CREATE INDEX promo_invitation_queue ON promo_invitations(next_attempt) WHERE delivery='queued'",
    'CREATE TABLE promo_invitation_optouts(email_hash TEXT PRIMARY KEY, created_at BIGINT NOT NULL)',
  ] });
}

/** One personal invitation. The caller holds the invitation lock and the campaign row. */
export async function queueInvitation(db: PostgresDatabase, campaign: Record<string, any>, issueId: string, email: string, now: number,
  schedule?: { sendAt: number; notBefore: number }): Promise<'queued' | 'existing' | 'suppressed' | 'duplicate'> {
  if (await db.prepare('SELECT 1 FROM accounts WHERE lower(email)=?').get(email)) return 'existing';
  if (await db.prepare('SELECT 1 FROM promo_invitation_optouts WHERE email_hash=?').get(digest(email))) return 'suppressed';
  if (await db.prepare('SELECT 1 FROM promo_invitations WHERE email_hash=? AND code=? AND expires_at>?').get(digest(email), campaign.code, now)) return 'duplicate';
  const outbox = { email, link: secret(), unsubscribe: secret() };
  const created = await db.prepare(`INSERT INTO promo_invitations(id,issue_id,campaign_id,email_hash,code,link_hash,unsubscribe_hash,outbox,
    age_statement,created_at,expires_at,next_attempt,send_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
    .run(randomUUID(), issueId, campaign.id, digest(email), campaign.code, digest(outbox.link), digest(outbox.unsubscribe),
      JSON.stringify(outbox), ageStatement, now, campaign.valid_until, schedule?.notBefore ?? now, schedule?.sendAt ?? null);
  return created.changes ? 'queued' : 'duplicate';
}

/** A distinct, explicit owner action. Never turn old promo_codes or unconfirmed registrations into a mailing list. */
export async function invitePlayers(db: PostgresDatabase, actor: string, value: Record<string, unknown>, now: number, confirm?: () => Promise<void>) {
  const { id, campaignId, players, adultsOnly } = value;
  if (!promoUuid(id) || !promoUuid(campaignId) || !Array.isArray(players) || !players.length ||
      players.length > PROMO_MAX_ISSUE_PLAYERS || !players.every(inviteAddress))
    throw new PromoError(400, 'Проверь список адресов приглашённых.');
  if (adultsOnly !== true) throw new PromoError(400, 'Подтверди, что всем получателям есть 18 лет.');
  await confirm?.();
  const emails = [...new Set(players.map(p => p.trim().toLowerCase()))].sort();
  const hash = digest(JSON.stringify({ campaignId, emails, actor, ageStatement }));
  return db.transaction(async () => {
    const prior = await db.prepare('SELECT request_hash,result_json FROM promo_issues WHERE id=?').get(id);
    if (prior) {
      if (prior.request_hash !== hash) throw new PromoError(409, 'Номер выдачи уже использован.');
      return { ...JSON.parse(prior.result_json), replayed: true };
    }
    const campaign = await db.prepare("SELECT * FROM promo_campaigns WHERE id=? AND state='active' AND valid_until>? FOR SHARE").get(campaignId, now);
    if (!campaign || campaign.type !== 'freespin_instant')
      throw new PromoError(400, 'Для приглашений нужен действующий промокод на фриспины без депозита.');
    await db.prepare('INSERT INTO promo_issues(id,campaign_id,actor_id,request_hash,result_json,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, campaignId, actor, hash, '{}', now);
    const result = { queued: 0, existing: 0, suppressed: 0, duplicate: 0, replayed: false };
    for (const email of emails) result[await queueInvitation(db, campaign, id, email, now)]++;
    await db.prepare('UPDATE promo_issues SET result_json=? WHERE id=?').run(JSON.stringify(result), id);
    return result;
  }, { lockKey: 'promo-invitations' });
}

export async function unsubscribeInvitation(db: PostgresDatabase, token: unknown) {
  if (!validInvite(token)) throw new PromoError(400, 'Проверь ссылку отписки.');
  return db.transaction(async () => {
    const row = await db.prepare('SELECT email_hash FROM promo_invitations WHERE unsubscribe_hash=?').get(digest(token));
    if (!row) throw new PromoError(400, 'Проверь ссылку отписки.');
    await db.prepare('INSERT INTO promo_invitation_optouts VALUES(?,?) ON CONFLICT DO NOTHING').run(row.email_hash, Date.now());
    await db.prepare("UPDATE promo_invitations SET delivery='suppressed',outbox=NULL WHERE email_hash=? AND delivery='queued'").run(row.email_hash);
    return { ok: true };
  }, { lockKey: 'promo-invitations' });
}

/** Letters of a mailing also need the mailing itself to be running. */
const mailingRuns = "(i.send_at IS NULL OR EXISTS(SELECT 1 FROM promo_mailings m WHERE m.campaign_id=i.campaign_id AND m.state='active'))";

/** A mailing letter that missed its time (a pause, a stopped server) keeps the same time of day instead of leaving at night.
 * It is dropped when its code would have ended by then. */
export const moveLateLetters = (db: PostgresDatabase, now: number) => db.prepare(`UPDATE promo_invitations SET send_at=send_at+shift,next_attempt=next_attempt+shift,
    delivery=CASE WHEN send_at+shift<expires_at THEN delivery ELSE 'suppressed' END,outbox=CASE WHEN send_at+shift<expires_at THEN outbox END
    FROM (SELECT id AS late,((?::bigint-send_at)/86400000+1)*86400000 AS shift FROM promo_invitations
      WHERE delivery='queued' AND attempts=0 AND send_at<?) s WHERE id=late AND attempts=0 AND delivery='queued' AND send_at<?`).run(now, now - 3600000, now - 3600000);

/** Claim one at a time. Each retry uses the original UUID, even if a response was lost. */
export async function sendInvitations(db: PostgresDatabase, api: InviteApi, now = Date.now) {
  // The address and both raw links are needed only while this item can still be dispatched.
  await db.prepare("UPDATE promo_invitations SET delivery='suppressed',outbox=NULL WHERE delivery='queued' AND expires_at<=?").run(now());
  await moveLateLetters(db, now());
  const due = await db.prepare(`SELECT i.id FROM promo_invitations i JOIN promo_campaigns c ON c.id=i.campaign_id
    WHERE ${mailingRuns} AND i.delivery='queued' AND i.next_attempt<=? AND i.expires_at>? AND c.state='active' ORDER BY i.next_attempt,i.id LIMIT 20`).all(now(), now());
  for (const { id } of due) {
    const at = now();
    const row = await db.prepare(`UPDATE promo_invitations i SET attempts=attempts+1,next_attempt=?
      FROM promo_campaigns c WHERE i.id=? AND ${mailingRuns} AND c.id=i.campaign_id AND c.state='active' AND i.delivery='queued'
      AND i.next_attempt<=? AND i.expires_at>? AND i.claimed_account IS NULL
      RETURNING i.*,c.title,c.description,c.free_spin_count,c.free_spin_stake_units`).get(at + 600000, id, at, at);
    if (!row) continue;
    const outbox = JSON.parse(row.outbox);
    if (row.attempts > maxAttempts || await db.prepare('SELECT 1 FROM accounts WHERE lower(email)=?').get(outbox.email) ||
        await db.prepare('SELECT 1 FROM promo_invitation_optouts WHERE email_hash=?').get(row.email_hash)) {
      await db.prepare("UPDATE promo_invitations SET delivery='suppressed',outbox=NULL WHERE id=? AND delivery='queued'").run(id);
      continue;
    }
    const stake = (Number(row.free_spin_stake_units) / 1e6).toFixed(2);
    const expiry = new Date(Number(row.expires_at)).toISOString().slice(0,16).replace('T',' ');
    const description = [row.title, row.description, `${row.free_spin_count} фриспинов по ${stake} USDT без депозита до ${expiry} UTC.`,
      'Зарегистрируйся на этот адрес и подтверди почту. По ссылке спины начислятся автоматически. Или введи код в разделе «Мои награды».'].filter(Boolean).join(' ');
    try {
      await api.send({ recipientEmail: outbox.email, emailType: 'promo', idempotencyKey: row.id, ...(row.send_at === null ? {} : { sendAt: new Date(Number(row.send_at)) }), templateData: {
        promoCode: row.code, promoDescription: description, promoActivationUrl: api.site + '/#promo=' + outbox.link,
        unsubscribeUrl: api.site + '/mail.html#promo-unsubscribe=' + outbox.unsubscribe,
        privacyPolicyUrl: api.site + '/legal.html#privacy', termsOfUseUrl: api.site + '/legal.html#terms',
      } });
    } catch {
      await db.prepare(`UPDATE promo_invitations SET delivery=?,next_attempt=?,outbox=CASE WHEN attempts>=? THEN NULL ELSE outbox END WHERE id=? AND delivery='queued' AND attempts=?`)
        .run(row.attempts >= maxAttempts ? 'failed' : 'queued', now() + 60000 * 2 ** (row.attempts - 1), maxAttempts, id, row.attempts);
      continue;
    }
    await db.prepare("UPDATE promo_invitations SET delivery='accepted',outbox=NULL WHERE id=? AND delivery='queued'").run(id);
  }
}

export async function hasInvitation(db: PostgresDatabase, email: string | null, campaignId: string, code: string, now: number) {
  return email && db.prepare(`SELECT 1 FROM promo_invitations WHERE email_hash=? AND (campaign_id=? OR (code=? AND expires_at>?))`)
    .get(digest(email.toLowerCase()), campaignId, code, now);
}

/** Called inside the same locked account transaction as the reward. A link selects one exact issue, never a later reuse of its word. */
export async function materializeInvitation(db: PostgresDatabase, accountId: string, selector: { token: string } | { code: string }, now: number) {
  const link = 'token' in selector;
  const account = await db.prepare('SELECT email FROM accounts WHERE id=?').get(accountId);
  if (!account?.email) return;
  const row = await db.prepare(`SELECT * FROM promo_invitations WHERE email_hash=?
    AND ${link ? 'link_hash=?' : 'code=?'} AND expires_at>? FOR UPDATE`)
    .get(digest(account.email.toLowerCase()), link ? digest(selector.token) : selector.code, now);
  if (!row) return;
  if (row.claimed_account) return row.claimed_account === accountId ? row.id as string : undefined;
  const proof = await db.prepare('SELECT 1 FROM auth_signup_proofs WHERE account_id=? AND address_hash=?').get(accountId, row.email_hash);
  if (!proof) return;
  const exists = await db.prepare('SELECT 1 FROM promo_codes WHERE account_id=? AND campaign_id=?').get(accountId, row.campaign_id);
  if (exists) throw new PromoError(409, 'Этот промокод уже выдан.');
  const inserted = await db.prepare(`INSERT INTO promo_codes(id,campaign_id,issue_id,account_id,type,code,status,expires_at,created_at,updated_at)
    VALUES(?,?,?,?,'freespin_instant',?,'new',?,?,?) ON CONFLICT DO NOTHING`)
    .run(row.id, row.campaign_id, row.issue_id, accountId, row.code, row.expires_at, now, now);
  if (!inserted.changes) throw new PromoError(409, 'У тебя уже есть такой промокод.');
  await db.prepare(`UPDATE promo_invitations SET claimed_account=?,outbox=NULL,delivery=CASE WHEN delivery='queued' THEN 'suppressed' ELSE delivery END WHERE id=?`).run(accountId, row.id);
  await db.prepare("INSERT INTO promo_code_events(id,promo_code_id,account_id,event,details,created_at) VALUES(?,?,?,'created',?,?)")
    .run(randomUUID(), row.id, accountId, JSON.stringify({ issueId: row.issue_id, invitation: true }), now);
  return row.id as string;
}
