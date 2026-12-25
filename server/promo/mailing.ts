import { randomUUID } from 'node:crypto';
import type { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { PROMO_MAILING_MAX_DAILY, PROMO_MAILING_ROWS, promoUuid } from '../../src/shared/promoContract';
import { PromoError, ageStatement, digest, inviteAddress, moveLateLetters, queueInvitation } from './invitations';

const DAY = 86_400_000, HOUR = 3_600_000, MOSCOW = 3 * HOUR;
/** Letters reach the mail service this long before their time. Until then a pause or an opt-out still stops them. */
export const MAILING_LEAD_MS = HOUR;
/** Recipients prepared in one pass, so a large day never holds the invitation lock for long. */
const BATCH = 200;
/** The worker wakes every few seconds, so a letter for midnight sharp is found just after its time. */
const GRACE = 10 * 60_000;
const moscowDay = (now: number) => Math.floor((now + MOSCOW) / DAY) * DAY - MOSCOW;

export function prepareMailingTables(db: PostgresDatabase) {
  return applySchemaMigration(db, { id: 'promo-mailing-v1', statements: [
    'ALTER TABLE promo_invitations ADD COLUMN send_at BIGINT',
    'CREATE INDEX promo_invitation_day ON promo_invitations(campaign_id,send_at) WHERE send_at IS NOT NULL',
    `CREATE TABLE promo_mailings(campaign_id TEXT PRIMARY KEY REFERENCES promo_campaigns(id), issue_id TEXT NOT NULL REFERENCES promo_issues(id),
      state TEXT NOT NULL CHECK(state IN ('active','paused')), daily_limit INTEGER NOT NULL CHECK(daily_limit>0),
      age_statement TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at BIGINT NOT NULL)`,
    `CREATE TABLE promo_mailing_recipients(id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES promo_campaigns(id),
      email_hash TEXT NOT NULL, email TEXT, send_at BIGINT NOT NULL, created_at BIGINT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','queued','existing','suppressed','duplicate')),
      UNIQUE(campaign_id,email_hash))`,
    "CREATE INDEX promo_mailing_waiting ON promo_mailing_recipients(campaign_id,send_at) WHERE state='waiting'",
  ] });
}

async function activeCampaign(db: PostgresDatabase, campaignId: unknown, now: number) {
  const campaign = promoUuid(campaignId) && await db.prepare("SELECT * FROM promo_campaigns WHERE id=? AND state='active' AND valid_until>? FOR SHARE").get(campaignId, now);
  if (!campaign || campaign.type !== 'freespin_instant')
    throw new PromoError(400, 'Для рассылки нужен действующий промокод на фриспины без депозита.');
  return campaign;
}

const running = async (db: PostgresDatabase, campaignId: unknown) =>
  !!await db.prepare("SELECT 1 FROM promo_mailings WHERE campaign_id=? AND state='active'").get(promoUuid(campaignId) ? campaignId : '');
/**
 * Stores recipients. Nothing is sent until the owner starts the mailing; a mailing already going sends to them by itself, so then the upload
 * is confirmed like the start. A repeated upload corrects the time of those still waiting.
 */
export async function addRecipients(db: PostgresDatabase, value: Record<string, unknown>, now: number, confirm?: () => Promise<void>) {
  const { campaignId, rows } = value;
  if (!Array.isArray(rows) || !rows.length || rows.length > PROMO_MAILING_ROWS || !rows.every(row => Array.isArray(row) && row.length === 2 &&
      inviteAddress(row[0]) && Number.isSafeInteger(row[1]) && row[1] > 0))
    throw new PromoError(400, 'Проверь список: в каждой строке нужны почта и время отправки.');
  const recipients = new Map<string, number>(rows.map(([email, at]) => [email.trim().toLowerCase(), at]));
  const confirmed = await running(db, campaignId);
  if (confirmed) await confirm?.();
  return db.transaction(async () => {
    const campaign = await activeCampaign(db, campaignId, now);
    if (!confirmed && await running(db, campaignId)) throw new PromoError(409, 'Рассылка только что запущена. Загрузи список ещё раз.');
    const result = { saved: 0, already: 0, late: 0 };
    for (const [email, sendAt] of recipients) {
      if (sendAt >= Number(campaign.valid_until)) { result.late++; continue; }
      const { changes } = await db.prepare(`INSERT INTO promo_mailing_recipients(id,campaign_id,email_hash,email,send_at,created_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(campaign_id,email_hash) DO UPDATE SET send_at=excluded.send_at WHERE promo_mailing_recipients.state='waiting'`)
        .run(randomUUID(), campaign.id, digest(email), email, sendAt, now);
      if (changes) result.saved++; else result.already++;
    }
    return result;
  }, { lockKey: 'promo-invitations' });
}

export async function startMailing(db: PostgresDatabase, actor: string, value: Record<string, unknown>, now: number, confirm?: () => Promise<void>) {
  const { campaignId, dailyLimit, adultsOnly } = value;
  if (!Number.isInteger(dailyLimit) || Number(dailyLimit) < 1 || Number(dailyLimit) > PROMO_MAILING_MAX_DAILY)
    throw new PromoError(400, `Писем в день: от 1 до ${PROMO_MAILING_MAX_DAILY}.`);
  if (adultsOnly !== true) throw new PromoError(400, 'Подтверди, что всем получателям есть 18 лет.');
  await confirm?.();
  return db.transaction(async () => {
    const campaign = await activeCampaign(db, campaignId, now);
    const { changes } = await db.prepare("UPDATE promo_mailings SET state='active',daily_limit=?,age_statement=?,updated_by=?,updated_at=? WHERE campaign_id=?")
      .run(dailyLimit, ageStatement, actor, now, campaign.id);
    if (!changes) {
      const issue = randomUUID();
      await db.prepare('INSERT INTO promo_issues(id,campaign_id,actor_id,request_hash,result_json,created_at) VALUES(?,?,?,?,?,?)')
        .run(issue, campaign.id, actor, digest('mailing:' + campaign.id), '{"mailing":true}', now);
      await db.prepare("INSERT INTO promo_mailings(campaign_id,issue_id,state,daily_limit,age_statement,updated_by,updated_at) VALUES(?,?,'active',?,?,?,?)")
        .run(campaign.id, issue, dailyLimit, ageStatement, actor, now);
    }
    return { state: 'active', dailyLimit };
  }, { lockKey: 'promo-invitations' });
}

export async function pauseMailing(db: PostgresDatabase, actor: string, campaignId: unknown, now: number) {
  const { changes } = await db.prepare("UPDATE promo_mailings SET state='paused',updated_by=?,updated_at=? WHERE campaign_id=?")
    .run(actor, now, promoUuid(campaignId) ? campaignId : '');
  if (!changes) throw new PromoError(404, 'Рассылка не найдена.');
  return { state: 'paused' };
}

/**
 * Turns today's recipients into personal invitations, up to the daily limit. The day is a Moscow day.
 * Whoever did not fit, or whose time has already passed today, keeps the same time of day on the next day.
 */
export async function prepareMailings(db: PostgresDatabase, now: number) {
  // A list that can no longer be sent keeps no addresses.
  await db.prepare(`UPDATE promo_mailing_recipients r SET state='suppressed',email=NULL FROM promo_campaigns c
    WHERE c.id=r.campaign_id AND r.state='waiting' AND c.valid_until<=?`).run(now);
  // Letters left from an earlier day move first: they take their places in the limit of the day they move to.
  await moveLateLetters(db, now);
  const start = moscowDay(now), end = start + DAY;
  const mailings = await db.prepare(`SELECT m.campaign_id FROM promo_mailings m JOIN promo_campaigns c ON c.id=m.campaign_id
    WHERE m.state='active' AND c.state='active' AND c.valid_until>?`).all(now);
  let queued = 0;
  for (const { campaign_id } of mailings) queued += await db.transaction(async () => {
    const campaign = await db.prepare(`SELECT c.*,m.issue_id,m.daily_limit FROM promo_mailings m JOIN promo_campaigns c ON c.id=m.campaign_id
      WHERE m.campaign_id=? AND m.state='active' AND c.state='active' FOR SHARE`).get(campaign_id);
    if (!campaign) return 0;
    // Letters moved over from a paused day already belong to this day, so they use its limit too.
    const { used } = (await db.prepare(`SELECT COUNT(*) AS used FROM promo_invitations WHERE campaign_id=? AND send_at>=? AND send_at<? AND delivery<>'suppressed'`)
      .get(campaign_id, start, end))!;
    const free = campaign.daily_limit - Number(used);
    if (free <= 0) return 0;
    const due = await db.prepare(`SELECT id,email,at FROM (SELECT id,email,send_at,?::bigint+(send_at+${MOSCOW})%${DAY} AS at FROM promo_mailing_recipients
      WHERE campaign_id=? AND state='waiting' AND send_at<?) r WHERE at>? AND at<? ORDER BY send_at,id LIMIT ?`)
      .all(start, campaign_id, end, now - GRACE, campaign.valid_until, Math.min(free, BATCH));
    let count = 0;
    for (const row of due) {
      const at = Number(row.at);
      const state = await queueInvitation(db, campaign, campaign.issue_id, row.email, now, { sendAt: at, notBefore: Math.max(now, at - MAILING_LEAD_MS) });
      await db.prepare('UPDATE promo_mailing_recipients SET state=?,email=NULL WHERE id=?').run(state, row.id);
      if (state === 'queued') count++;
    }
    return count;
  }, { lockKey: 'promo-invitations' });
  return queued;
}

export async function mailingStats(db: PostgresDatabase, now: number) {
  const start = moscowDay(now);
  const rows = await db.prepare(`SELECT c.id,m.state,m.daily_limit,
    (SELECT COUNT(*) FROM promo_mailing_recipients r WHERE r.campaign_id=c.id AND r.state='waiting') AS waiting,
    (SELECT COUNT(*) FROM promo_invitations i WHERE i.campaign_id=c.id AND i.send_at>=? AND i.send_at<? AND i.delivery<>'suppressed') AS today
    FROM promo_campaigns c LEFT JOIN promo_mailings m ON m.campaign_id=c.id
    WHERE m.campaign_id IS NOT NULL OR EXISTS(SELECT 1 FROM promo_mailing_recipients r WHERE r.campaign_id=c.id)`).all(start, start + DAY);
  return Object.fromEntries(rows.map(r => [r.id, { state: r.state ?? 'draft', dailyLimit: r.daily_limit ?? null, waiting: Number(r.waiting), today: Number(r.today) }]));
}
