import { identifier, type DatabaseRow, type PostgresDatabase } from '../database';
import { PROMO_LIVE_STATUSES, PROMO_MAX_ISSUE_PLAYERS, PROMO_PREVIEW_PAGE_SIZE, promoUuid,
  type PromoLevels, type PromoPreview } from '../../src/shared/promoContract';
import { PromoError } from './invitations';

type Source = { db: PostgresDatabase; environment: string; locationId: string; cashSchema?: string };

export function readLevels(value: unknown): PromoLevels {
  const levels = value as PromoLevels;
  if (!levels || Object.keys(levels).sort().join(',') !== 'max,min' || !Number.isInteger(levels.min) || !Number.isInteger(levels.max)
    || levels.min < 1 || levels.max > 100 || levels.min > levels.max) throw new PromoError(400, 'Выбери уровни от 1 до 100 по возрастанию.');
  return { min: levels.min, max: levels.max };
}

// The cash schema is absent when the cashier is off. Its players get free spins like everybody, but no percent of a deposit (store.ts).
function recipients(source: Source, campaign: DatabaseRow, levels: PromoLevels, now: number, ids?: string[]) {
  const cash = source.cashSchema && campaign.type === 'deposit_bonus' ? `WHEN EXISTS (SELECT 1 FROM ${identifier(source.cashSchema)}.accounts WHERE id=a.id) THEN 'cash'` : '';
  const sql = `WITH candidates AS (
    SELECT a.id, a.name, a.email, coalesce(p.level,1) AS level,
      CASE WHEN f.blocked THEN 'blocked' ${cash}
        WHEN EXISTS (SELECT 1 FROM promo_codes c WHERE c.account_id=a.id AND
          ((c.code=? AND c.status=ANY(?::text[])) OR (c.campaign_id=? AND c.status='rewarded'))) THEN 'issued'
        WHEN EXISTS (SELECT 1 FROM promo_invitations i WHERE i.email_hash=encode(sha256(convert_to(lower(a.email),'UTF8')),'hex')
          AND (i.campaign_id=? OR (i.code=? AND i.expires_at>?))) THEN 'invited'
        ELSE 'available' END AS status
    FROM accounts a LEFT JOIN progression_players p ON p.account_id=a.id AND p.scope=?
      LEFT JOIN finance_player_controls f ON f.player_id=a.id
    WHERE coalesce(p.level,1) BETWEEN ? AND ? ${ids ? 'AND a.id=ANY(?::text[])' : ''}
  )`;
  const args = [campaign.code, PROMO_LIVE_STATUSES, campaign.id, campaign.id, campaign.code, now,
    source.environment + ':' + source.locationId, levels.min, levels.max];
  if (ids) args.push(ids);
  return { sql, args };
}

export async function previewByLevel(source: Source, value: unknown, now: number): Promise<PromoPreview> {
  const request = value as Record<string, unknown>;
  if (!request || Object.keys(request).sort().join(',') !== 'campaignId,levels,page' || !promoUuid(request.campaignId)
    || typeof request.page !== 'number' || !Number.isSafeInteger(request.page) || request.page < 1 || request.page > 100000000)
    throw new PromoError(400, 'Проверь параметры предпросмотра.');
  const levels = readLevels(request.levels);
  const campaign = await source.db.prepare("SELECT id,code,type FROM promo_campaigns WHERE id=? AND state='active' AND valid_until>?")
    .get(request.campaignId, now);
  if (!campaign) throw new PromoError(409, 'Промокод недоступен. Обнови список.');
  const { sql, args } = recipients(source, campaign, levels, now);
  const summary = await source.db.prepare(`${sql}, totals AS (
      SELECT count(*) AS total, count(*) FILTER (WHERE status='available') AS available,
        count(*) FILTER (WHERE status IN ('issued','invited')) AS issued FROM candidates
    ) SELECT totals.*,
      CASE WHEN available<=? THEN ARRAY(SELECT id FROM candidates WHERE status='available' ORDER BY id) END AS available_ids,
      (SELECT json_agg(page) FROM (SELECT id,name,email,level,status FROM candidates ORDER BY level,id LIMIT ? OFFSET ?) page) AS rows
    FROM totals`).get(...args, PROMO_MAX_ISSUE_PLAYERS, PROMO_PREVIEW_PAGE_SIZE, (request.page - 1) * PROMO_PREVIEW_PAGE_SIZE);
  const { total, available, issued, available_ids, rows } = summary!;
  return { total, available, issued, ...(available_ids && { availableIds: available_ids }),
    rows: (rows ?? []).map(({ id, name, email, level, status }: DatabaseRow) => ({ id, name, level, status,
      maskedEmail: email?.includes('@') ? email.replace(/^([^@]{0,2})[^@]*@/, '$1***@') : '' })) };
}

/** A single statement rechecks only the selected IDs, writes the codes and records their events in the issue transaction. */
export async function issueByLevel(source: Source, campaign: DatabaseRow, levels: PromoLevels, players: string[],
  issueId: string, actorId: string, now: number) {
  const { sql, args } = recipients(source, campaign, levels, now, players);
  const result = await source.db.prepare(`${sql}, created AS (
    INSERT INTO promo_codes(id,campaign_id,issue_id,account_id,type,code,status,expires_at,created_at,updated_at)
    SELECT gen_random_uuid()::text,?,?,id,?,?,'new',?,?,? FROM candidates WHERE status='available'
    ON CONFLICT DO NOTHING RETURNING id,account_id
  ) INSERT INTO promo_code_events(id,promo_code_id,account_id,event,details,created_at)
    SELECT gen_random_uuid()::text,id,account_id,'created',?::jsonb,? FROM created`)
    .run(...args, campaign.id, issueId, campaign.type, campaign.code, campaign.valid_until, now, now,
      JSON.stringify({ issueId, actorId, levels }), now);
  if (result.changes !== players.length) throw new PromoError(409, 'Список получателей изменился. Ничего не выдано. Обнови предпросмотр.');
  return result.changes;
}
