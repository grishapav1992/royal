import { LEVEL_BONUS_VERSION } from '../../src/shared/levelBonuses';
import { moscowDayStart } from '../../src/shared/riskLimits';
import { randomUUID, createHash } from 'node:crypto';
import type { PostgresDatabase, DatabaseRow } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { mailAllowedSql } from '../mail/subscriptions';
import { demoBalanceUnits, demoReservedUnits, MAX_DEMO_UNITS, recordDemoUnits, saveDemoUnits } from '../demoWalletAmounts';
import { PROGRESSION_CURRENCY, PROGRESSION_LOCATION } from '../../src/shared/progression';
import {
  normalizePromoCode, promoBonusCents, promoTermsError, promoUuid, PROMO_LIVE_STATUSES, PROMO_MAX_ISSUE_PLAYERS, PROMO_POLICY_VERSION,
  PROMO_SPIN_POOL, PROMO_STATUSES,
  type AdminPromoCode, type AdminPromoEvent, type DailyChest, type PlayerPromo, type PromoCampaign, type PromoCampaignRequest, type PromoEvent,
  type PromoIssueResult, type PromoRedeemResult, type PromoStatus,
} from '../../src/shared/promoContract';

import { hasInvitation, materializeInvitation, prepareInvitations, PromoError, validInvite } from './invitations';
import { prepareMailingTables } from './mailing';
import { issueByLevel, previewByLevel, readLevels } from './recipients';
export { PromoError };
const fail = (status: number, message: string): never => { throw new PromoError(status, message); };

/** Only deposits that fund the shared virtual wallet can complete a deposit promo. */
export const PROMO_DEPOSIT_SOURCES = ['nowpayments-sandbox'] as const;
/** A sandbox payment started inside the window may be credited a little later: deposits credited up to this long after the deadline still count,
 * and the window expires only after it. */
export const PROMO_DEPOSIT_GRACE_MS = 30 * 60000;
/** A letter is claimed before sending; if recording the result fails, it is retried only after this pause. */
export const PROMO_MAIL_CLAIM_MS = 10 * 60000;
const MAX_SEND_ATTEMPTS = 5;
/** The separate bonus track never consumes a promo slot. */
const MAX_PLAYER_SPIN_GRANTS = 100;
const live = PROMO_LIVE_STATUSES.map(s => `'${s}'`).join(',');
const enterable = "'new','sent','send_failed'";
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const num = (value: unknown) => value === null || value === undefined ? null : Number(value);

/** Players whose games use the money of the cashier: they get free spins, but never a percent of a deposit on top of real money. */
export type PromoCash = { active(accountId: string): boolean; deposits(accountId: string, since: number): Promise<{ id: string; cents: number; at: number }[]> };
const PERCENT_CLOSED = 'Этот промокод добавляет процент к пополнению. На деньги кассы такие бонусы не начисляются.';
/** Why a code of a percent ended before its time: the first deposit through the cashier moved the player to real money. */
const CASH_BALANCE = 'cash_balance';

export type PromoMessage = { promo: PlayerPromo; email: string; name: string; unsubscribeToken: string };

export class PromoStore {
  readonly ready: Promise<void>;
  readonly locationId: string;
  readonly environment: string;
  private attempts = new Map<string, number[]>();
  constructor(readonly db: PostgresDatabase, private options: { prerequisite?: Promise<unknown>; now?: () => number;
    locationId?: string; environment?: string; cashSchema?: string; cash?: PromoCash; redeemAttemptsPerMinute?: number;
    /** Whether money operations of the account are allowed (finance block). Deposit rewards wait while it is false. */
    moneyAllowed?: (accountId: string) => Promise<boolean> } = {}) {
    this.locationId = options.locationId ?? PROGRESSION_LOCATION;
    this.environment = options.environment ?? PROGRESSION_CURRENCY;
    this.ready = (options.prerequisite ?? Promise.resolve()).then(() => applySchemaMigration(db, { id: 'promo-codes-v1', statements: [
      `CREATE TABLE IF NOT EXISTS promo_campaigns(id TEXT PRIMARY KEY,code TEXT NOT NULL CHECK(code ~ '^[A-Z0-9]{3,20}$'),
        type TEXT NOT NULL CHECK(type IN ('freespin_instant','freespin_after_dep','deposit_bonus')),title TEXT NOT NULL,description TEXT NOT NULL,
        free_spin_count INTEGER CHECK(free_spin_count BETWEEN 1 AND 500),free_spin_stake_units TEXT,bonus_percent INTEGER CHECK(bonus_percent BETWEEN 1 AND 500),
        max_bonus_cents BIGINT CHECK(max_bonus_cents>0),min_deposit_cents BIGINT NOT NULL DEFAULT 0 CHECK(min_deposit_cents>=0),max_deposit_cents BIGINT,
        deposit_window_hours INTEGER CHECK(deposit_window_hours BETWEEN 1 AND 720),valid_until BIGINT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused')),request_hash TEXT NOT NULL,created_by TEXT NOT NULL,created_at BIGINT NOT NULL,
        CHECK((type='deposit_bonus')=(free_spin_count IS NULL)),CHECK((type='deposit_bonus')=(bonus_percent IS NOT NULL)),
        CHECK((type='freespin_instant')=(deposit_window_hours IS NULL)))`,
      `CREATE TABLE IF NOT EXISTS promo_issues(id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL REFERENCES promo_campaigns(id),actor_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,result_json TEXT NOT NULL,created_at BIGINT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS promo_codes(id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL REFERENCES promo_campaigns(id),
        issue_id TEXT NOT NULL REFERENCES promo_issues(id),account_id TEXT NOT NULL REFERENCES accounts(id),
        type TEXT NOT NULL CHECK(type IN ('freespin_instant','freespin_after_dep','deposit_bonus')),code TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('new','sent','send_failed','activated','rewarded','expired','cancelled')),
        expires_at BIGINT NOT NULL,activated_at BIGINT,deposit_deadline BIGINT,rewarded_at BIGINT,deposit_operation_id TEXT UNIQUE,
        reward_grant_id TEXT UNIQUE,bonus_cents BIGINT CHECK(bonus_cents>0),send_attempts INTEGER NOT NULL DEFAULT 0,next_send_at BIGINT,send_error TEXT,
        created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,UNIQUE(issue_id,account_id))`,
      `CREATE UNIQUE INDEX IF NOT EXISTS promo_codes_live_v1 ON promo_codes(account_id,code) WHERE status IN (${live})`,
      'CREATE INDEX IF NOT EXISTS promo_codes_account_v1 ON promo_codes(account_id,created_at)',
      'CREATE INDEX IF NOT EXISTS promo_codes_status_v1 ON promo_codes(status,next_send_at)',
      'CREATE INDEX IF NOT EXISTS promo_codes_campaign_v1 ON promo_codes(campaign_id,status)',
      `CREATE TABLE IF NOT EXISTS promo_code_events(id TEXT PRIMARY KEY,seq BIGINT GENERATED ALWAYS AS IDENTITY,promo_code_id TEXT NOT NULL REFERENCES promo_codes(id),account_id TEXT NOT NULL,
        event TEXT NOT NULL CHECK(event IN ('created','sent','send_failed','activated','rewarded','expired','cancelled')),details JSONB NOT NULL,created_at BIGINT NOT NULL)`,
      'CREATE INDEX IF NOT EXISTS promo_code_events_code_v1 ON promo_code_events(promo_code_id,seq)',
    ] })).then(() => prepareInvitations(db)).then(() => prepareMailingTables(db))
      .then(() => applySchemaMigration(db, { id: 'promo-daily-chests-v1', statements: [
        `CREATE TABLE promo_daily_chests(
          account_id TEXT NOT NULL REFERENCES accounts(id), day_started_at BIGINT NOT NULL,
          promo_id TEXT NOT NULL REFERENCES promo_codes(id), opened_at BIGINT NOT NULL,
          PRIMARY KEY(account_id, day_started_at))`,
        'CREATE INDEX promo_daily_chests_code ON promo_daily_chests(promo_id)',
      ] }));
    this.ready.catch(() => {});
  }
  private now() { return (this.options.now ?? Date.now)(); }
  private async event(row: { id: string; account_id: string }, event: PromoEvent, details: Record<string, unknown> = {}) {
    await this.db.prepare('INSERT INTO promo_code_events(id,promo_code_id,account_id,event,details,created_at) VALUES(?,?,?,?,?::jsonb,?)')
      .run(randomUUID(), row.id, row.account_id, event, JSON.stringify(details), this.now());
  }
  private async move(row: { id: string; account_id: string }, from: readonly PromoStatus[], to: PromoStatus, event: PromoEvent,
    details: Record<string, unknown> = {}, extra = '', values: unknown[] = []) {
    const changed = await this.db.prepare(`UPDATE promo_codes SET status=?,updated_at=?${extra} WHERE id=? AND status IN (${from.map(() => '?').join(',')})`)
      .run(to, this.now(), ...values, row.id, ...from);
    if (changed.changes === 1) await this.event(row, event, details);
    return changed.changes === 1;
  }

  private playerPromo(row: DatabaseRow): PlayerPromo {
    return { id: row.id, code: row.code, type: row.type, status: row.status, title: row.title, description: row.description,
      freeSpinCount: num(row.free_spin_count), freeSpinStakeUnits: row.free_spin_stake_units ?? null, bonusPercent: num(row.bonus_percent),
      maxBonusCents: num(row.max_bonus_cents), minDepositCents: Number(row.min_deposit_cents), maxDepositCents: num(row.max_deposit_cents),
      depositWindowHours: num(row.deposit_window_hours), validUntil: Number(row.expires_at), activatedAt: num(row.activated_at),
      depositDeadline: num(row.deposit_deadline), rewardedAt: num(row.rewarded_at), rewardGrantId: row.reward_grant_id ?? null, bonusCents: num(row.bonus_cents),
      ...(row.closed_reason === CASH_BALANCE ? { cashClosedAt: Number(row.updated_at) } : {}) };
  }
  private select(where: string) {
    return `SELECT p.*,c.title,c.description,c.free_spin_count,c.free_spin_stake_units,c.bonus_percent,c.max_bonus_cents,c.min_deposit_cents,
      c.max_deposit_cents,c.deposit_window_hours,c.state AS campaign_state,
      CASE WHEN p.status='expired' THEN (SELECT e.details->>'reason' FROM promo_code_events e WHERE e.promo_code_id=p.id AND e.event='expired' ORDER BY e.seq DESC LIMIT 1) END AS closed_reason
      FROM promo_codes p JOIN promo_campaigns c ON c.id=p.campaign_id WHERE ${where}`;
  }

  // ---- Administration ----

  async createCampaign(actorId: string, value: unknown): Promise<PromoCampaign> {
    await this.ready;
    const error = promoTermsError(value, this.now());
    if (error) fail(400, error);
    const v = value as PromoCampaignRequest, requestHash = hash(v);
    return this.db.transaction(async () => {
      const old = await this.db.prepare('SELECT * FROM promo_campaigns WHERE id=?').get(v.id);
      if (old) {
        if (old.request_hash !== requestHash) fail(409, 'Этот номер промокода уже использован с другими условиями.');
        return this.campaign(old);
      }
      const row = (await this.db.prepare(`INSERT INTO promo_campaigns(id,code,type,title,description,free_spin_count,free_spin_stake_units,bonus_percent,
        max_bonus_cents,min_deposit_cents,max_deposit_cents,deposit_window_hours,valid_until,request_hash,created_by,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`).get(v.id, v.code, v.type, v.title.trim(), v.description.trim(), v.freeSpinCount,
        v.freeSpinStakeUnits, v.bonusPercent, v.maxBonusCents, v.minDepositCents, v.maxDepositCents, v.depositWindowHours, v.validUntil,
        requestHash, actorId, this.now()))!;
      return this.campaign(row);
    }, { lockKey: 'promo-campaign:' + v.id });
  }
  private async campaign(row: DatabaseRow): Promise<PromoCampaign> {
    const counts = await this.db.prepare('SELECT status,count(*) AS n FROM promo_codes WHERE campaign_id=? GROUP BY status').all(row.id);
    return { id: row.id, code: row.code, type: row.type, title: row.title, description: row.description, freeSpinCount: num(row.free_spin_count),
      freeSpinStakeUnits: row.free_spin_stake_units ?? null, bonusPercent: num(row.bonus_percent), maxBonusCents: num(row.max_bonus_cents),
      minDepositCents: Number(row.min_deposit_cents), maxDepositCents: num(row.max_deposit_cents), depositWindowHours: num(row.deposit_window_hours),
      validUntil: Number(row.valid_until), state: row.state, createdAt: Number(row.created_at), createdBy: row.created_by,
      counts: Object.fromEntries(counts.map(c => [c.status, Number(c.n)])) };
  }
  async campaigns(): Promise<PromoCampaign[]> {
    await this.ready;
    const rows = await this.db.prepare('SELECT * FROM promo_campaigns ORDER BY created_at DESC LIMIT 200').all();
    return Promise.all(rows.map(row => this.campaign(row)));
  }
  /** Switching on lets the codes be redeemed again, so it is confirmed; a pause is not. */
  async setCampaignState(campaignId: unknown, state: unknown, confirm?: () => Promise<void>) {
    await this.ready;
    if (!promoUuid(campaignId) || !['active', 'paused'].includes(state as string)) fail(400, 'Некорректное состояние промокода.');
    if (state === 'active') await confirm?.();
    const row = await this.db.prepare('UPDATE promo_campaigns SET state=? WHERE id=? RETURNING *').get(state, campaignId);
    if (!row) fail(404, 'Промокод не найден.');
    return this.campaign(row!);
  }

  private get recipientSource() {
    return { db: this.db, environment: this.environment, locationId: this.locationId, cashSchema: this.options.cashSchema };
  }
  async preview(value: unknown) {
    await this.ready;
    return previewByLevel(this.recipientSource, value, this.now());
  }

  /** Creates one personal instance per player. Players are account ids or emails; repeating the same command id is a replay. */
  async issue(actorId: string, value: unknown, confirm?: () => Promise<void>): Promise<PromoIssueResult> {
    await this.ready;
    const v = value as Record<string, unknown>;
    if (!v || !promoUuid(v.id) || !promoUuid(v.campaignId) || !Array.isArray(v.players) || !v.players.length
      || v.players.length > PROMO_MAX_ISSUE_PLAYERS || !v.players.every(p => typeof p === 'string' && p.trim().length > 0 && p.length <= 254))
      fail(400, `Укажи от 1 до ${PROMO_MAX_ISSUE_PLAYERS} игроков: ID или почту.`);
    const levels = v.levels === undefined ? undefined : readLevels(v.levels);
    const players = [...new Set((v.players as string[]).map(p => p.trim().toLowerCase()))].sort();
    if (levels && !players.every(promoUuid)) fail(400, 'Для выдачи по уровню выбери игроков из предпросмотра.');
    await confirm?.();
    const requestHash = hash({ campaignId: v.campaignId, players, levels });
    return this.db.transaction(async () => {
      const old = await this.db.prepare('SELECT * FROM promo_issues WHERE id=?').get(v.id);
      if (old) {
        if (old.request_hash !== requestHash) fail(409, 'Этот номер выдачи уже использован с другим списком.');
        return { ...JSON.parse(old.result_json), replayed: true };
      }
      const campaign = await this.db.prepare('SELECT * FROM promo_campaigns WHERE id=? FOR SHARE').get(v.campaignId);
      if (!campaign) fail(404, 'Промокод не найден.');
      if (campaign!.state !== 'active') fail(409, 'Промокод приостановлен. Включи его перед выдачей.');
      if (Number(campaign!.valid_until) <= this.now()) fail(409, 'Срок промокода уже истёк.');
      const now = this.now(), issueId = v.id as string;
      await this.db.prepare('INSERT INTO promo_issues(id,campaign_id,actor_id,request_hash,result_json,created_at) VALUES(?,?,?,?,?,?)')
        .run(issueId, v.campaignId, actorId, requestHash, '{}', now);
      const outcome = levels
        ? { created: await issueByLevel(this.recipientSource, campaign!, levels, players, issueId, actorId, now), skipped: [], notFound: [] }
        : await this.issueManually(campaign!, players, issueId, actorId, now);
      const result: PromoIssueResult = { id: issueId, campaignId: campaign!.id, ...outcome, replayed: false };
      await this.db.prepare('UPDATE promo_issues SET result_json=? WHERE id=?').run(JSON.stringify(result), issueId);
      return result;
    }, { lockKey: 'promo-issue' });
  }

  private async issueManually(campaign: DatabaseRow, players: string[], issueId: string, actorId: string, now: number) {
    const notFound: string[] = [], skipped: string[] = [], seen = new Set<string>();
    let created = 0;
    for (const player of players) {
      const account = player.includes('@')
        ? await this.db.prepare('SELECT id,email FROM accounts WHERE lower(email)=?').get(player)
        : await this.db.prepare('SELECT id,email FROM accounts WHERE id=?').get(player);
      if (!account) { notFound.push(player); continue; }
      // The same account can be listed by both ID and email.
      if (seen.has(account.id)) continue;
      seen.add(account.id);
      if (await hasInvitation(this.db, account.email, campaign.id, campaign.code, now)) {
        skipped.push(player); continue;
      }
      const row = await this.db.prepare(`INSERT INTO promo_codes(id,campaign_id,issue_id,account_id,type,code,status,expires_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,'new',?,?,?) ON CONFLICT DO NOTHING RETURNING id,account_id`)
        .get(randomUUID(), campaign.id, issueId, account.id, campaign.type, campaign.code, campaign.valid_until, now, now);
      if (!row) { skipped.push(player); continue; }
      await this.event(row as { id: string; account_id: string }, 'created', { issueId, actorId });
      created++;
    }
    return { created, notFound, skipped };
  }

  async codes(filter: { campaignId?: unknown; status?: unknown; query?: unknown; page?: unknown }): Promise<{ rows: AdminPromoCode[]; count: number }> {
    await this.ready;
    const where: string[] = [], values: unknown[] = [];
    if (filter.campaignId !== undefined) { if (!promoUuid(filter.campaignId)) fail(400, 'Некорректный промокод.'); where.push('p.campaign_id=?'); values.push(filter.campaignId); }
    if (filter.status !== undefined) { if (!(PROMO_STATUSES as readonly unknown[]).includes(filter.status)) fail(400, 'Некорректный статус.'); where.push('p.status=?'); values.push(filter.status); }
    if (filter.query !== undefined) {
      if (typeof filter.query !== 'string' || filter.query.length > 254) fail(400, 'Некорректный поиск.');
      const q = (filter.query as string).trim().toLowerCase();
      if (q) { where.push('(a.id=? OR lower(a.email) LIKE ? OR lower(a.name) LIKE ?)'); values.push(q, `%${q}%`, `%${q}%`); }
    }
    const page = filter.page === undefined ? 1 : Number(filter.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail(400, 'Некорректная страница.');
    const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const count = await this.db.prepare(`SELECT count(*) AS n FROM promo_codes p JOIN accounts a ON a.id=p.account_id ${clause}`).get(...values);
    const rows = await this.db.prepare(`SELECT p.*,a.name AS player_name,a.email AS player_email FROM promo_codes p JOIN accounts a ON a.id=p.account_id
      ${clause} ORDER BY p.created_at DESC,p.id LIMIT 50 OFFSET ?`).all(...values, (page - 1) * 50);
    return { count: Number(count?.n ?? 0), rows: rows.map(r => ({ id: r.id, campaignId: r.campaign_id, code: r.code, type: r.type, status: r.status,
      accountId: r.account_id, playerName: r.player_name ?? '', playerEmail: r.player_email ?? '', createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
      expiresAt: Number(r.expires_at), activatedAt: num(r.activated_at), rewardedAt: num(r.rewarded_at), bonusCents: num(r.bonus_cents),
      sendAttempts: Number(r.send_attempts), sendError: r.send_error ?? null })) };
  }
  async events(promoId: unknown): Promise<AdminPromoEvent[]> {
    await this.ready;
    if (!promoUuid(promoId)) fail(400, 'Некорректный промокод игрока.');
    const rows = await this.db.prepare('SELECT event,details,created_at FROM promo_code_events WHERE promo_code_id=? ORDER BY seq').all(promoId);
    return rows.map(r => ({ event: r.event, createdAt: Number(r.created_at), details: typeof r.details === 'string' ? JSON.parse(r.details) : r.details }));
  }
  async cancel(actorId: string, promoId: unknown) {
    await this.ready;
    if (!promoUuid(promoId)) fail(400, 'Некорректный промокод игрока.');
    const row = await this.db.prepare('SELECT id,account_id,status FROM promo_codes WHERE id=?').get(promoId);
    if (!row) fail(404, 'Промокод игрока не найден.');
    return this.db.transaction(async () => {
      if (!await this.move(row as any, PROMO_LIVE_STATUSES, 'cancelled', 'cancelled', { actorId }))
        fail(409, 'Отменить можно только промокод, по которому ещё не выдана награда.');
      return { ok: true };
    }, { lockKey: 'account:' + row!.account_id });
  }

  // ---- Player ----

  /** One reveal per account and Moscow day, shared by all the chests. Opening never redeems a code. */
  async dailyChest(accountId: string, openDay?: number): Promise<DailyChest> {
    await this.ready;
    return this.db.transaction<DailyChest>(async () => {
      const now = this.now(), dayStartedAt = moscowDayStart(now);
      if (openDay !== undefined && openDay !== dayStartedAt) fail(409, 'Начался новый день. Проверь сундук ещё раз.');
      const previous = await this.db.prepare('SELECT promo_id FROM promo_daily_chests WHERE account_id=? AND day_started_at=?')
        .get(accountId, dayStartedAt);
      if (previous) {
        const row = await this.db.prepare(this.select(`p.id=? AND p.account_id=? AND (p.status IN ('activated','rewarded')
          OR (p.status IN (${enterable}) AND c.state='active' AND p.expires_at>? AND c.valid_until>?))`))
          .get(previous.promo_id, accountId, now, now);
        return { dayStartedAt, state: 'opened', promo: row ? this.playerPromo(row) : null };
      }
      const row = await this.db.prepare(this.select(`p.account_id=? AND p.status IN (${enterable}) AND c.state='active'
        ${this.options.cash?.active(accountId) ? "AND p.type<>'deposit_bonus'" : ''} AND p.expires_at>? AND c.valid_until>? ORDER BY p.expires_at, p.created_at, p.id LIMIT 1 FOR SHARE OF p,c`))
        .get(accountId, now, now);
      if (!row) return { dayStartedAt, state: 'empty', promo: null };
      if (openDay === undefined) return { dayStartedAt, state: 'available', promo: null };
      await this.db.prepare('INSERT INTO promo_daily_chests(account_id,day_started_at,promo_id,opened_at) VALUES (?,?,?,?)')
        .run(accountId, dayStartedAt, row.id, now);
      return { dayStartedAt, state: 'opened', promo: this.playerPromo(row) };
    }, { lockKey: 'account:' + accountId });
  }

  async list(accountId: string): Promise<PlayerPromo[]> {
    await this.ready;
    const now = this.now();
    const rows = await this.db.prepare(`SELECT codes.*, status IN (${enterable}) AND expires_at>? AND campaign_state='active'
      AND EXISTS (SELECT 1 FROM promo_daily_chests d WHERE d.promo_id=codes.id AND d.account_id=codes.account_id) AS from_chest
      FROM (${this.select(`p.account_id=? AND (p.status IN (${live}) OR p.updated_at>?) AND p.status<>'cancelled'`)}) codes
      ORDER BY from_chest DESC, created_at DESC LIMIT 50`).all(now, accountId, now - 30 * 86400000);
    return rows.map(row => row.from_chest ? { ...this.playerPromo(row), fromChest: true } : this.playerPromo(row));
  }

  /** Promo origin of every spin package of the player, so old packages keep their label after they leave the promo list. */
  async grantCodes(accountId: string): Promise<Record<string, string>> {
    await this.ready;
    const rows = await this.db.prepare(`SELECT p.reward_grant_id,p.code FROM promo_codes p JOIN progression_rewards r ON r.id=p.reward_grant_id
      WHERE p.account_id=? ORDER BY p.rewarded_at DESC LIMIT 200`).all(accountId);
    return Object.fromEntries(rows.map(r => [r.reward_grant_id, r.code]));
  }

  private allowAttempt(accountId: string) {
    const now = this.now(), limit = this.options.redeemAttemptsPerMinute ?? 10;
    const recent = (this.attempts.get(accountId) ?? []).filter(at => now - at < 60000);
    if (this.attempts.size > 10000) for (const [key, times] of this.attempts) if (!times.some(at => now - at < 60000)) this.attempts.delete(key);
    if (recent.length >= limit) fail(429, 'Слишком много попыток ввода промокода. Подожди минуту.');
    recent.push(now); this.attempts.set(accountId, recent);
  }

  async redeem(accountId: string, rawCode: unknown): Promise<PromoRedeemResult> {
    this.allowAttempt(accountId);
    const code = normalizePromoCode(rawCode);
    if (!code) return fail(404, 'Промокод не найден. Проверь слово из письма.');
    return this.applyCode(accountId, { code });
  }

  /** A link can be opened again when some or all of its spins have been played, so the answer names what is left. */
  async redeemInvitation(accountId: string, token: unknown): Promise<PromoRedeemResult & { spinsLeft: number }> {
    this.allowAttempt(accountId);
    if (!validInvite(token)) return fail(404, 'Проверь ссылку из письма.');
    const result = await this.applyCode(accountId, { token });
    const grant = await this.db.prepare('SELECT remaining FROM progression_rewards WHERE id=? AND account_id=?').get(result.promo.rewardGrantId, accountId);
    return { ...result, spinsLeft: Number(grant?.remaining ?? 0) };
  }

  private async applyCode(accountId: string, selector: { token: string } | { code: string }): Promise<PromoRedeemResult> {
    await this.ready;
    return this.db.transaction(async () => {
      const invited = await materializeInvitation(this.db, accountId, selector, this.now());
      const row = invited
        ? await this.db.prepare(this.select("p.account_id=? AND p.id=? AND p.status<>'cancelled'")).get(accountId, invited)
        : 'code' in selector ? await this.db.prepare(this.select(`p.account_id=? AND p.code=? AND p.status<>'cancelled'
          ORDER BY (p.status IN (${live})) DESC,p.created_at DESC LIMIT 1`)).get(accountId, selector.code) : undefined;
      if (!row) return fail(404, 'Промокод не найден. Проверь слово из письма.');
      const now = this.now();
      if (row.status === 'activated') return { promo: this.playerPromo(row), outcome: 'already_activated' as const };
      if (row.status === 'rewarded' && 'token' in selector) return { promo: this.playerPromo(row), outcome: 'rewarded' as const };
      if (row.status === 'rewarded') fail(409, 'Этот промокод уже использован.');
      if (row.closed_reason === CASH_BALANCE) fail(409, PERCENT_CLOSED);
      if (row.status === 'expired') fail(410, 'Срок этого промокода истёк.');
      // The expiry sweep records the event; a failed request rolls its own writes back.
      if (Number(row.expires_at) <= now) fail(410, 'Срок этого промокода истёк.');
      if (row.campaign_state !== 'active') fail(503, 'Промокод временно недоступен. Попробуй позже.');
      if (row.type === 'deposit_bonus' && this.options.cash?.active(accountId)) fail(409, PERCENT_CLOSED);
      if (row.type === 'freespin_instant') {
        await this.move(row as any, ['new', 'sent', 'send_failed'], 'activated', 'activated', {}, ',activated_at=?', [now]);
        await this.grantSpins(row, {});
      } else {
        const deadline = now + Number(row.deposit_window_hours) * 3600000;
        await this.move(row as any, ['new', 'sent', 'send_failed'], 'activated', 'activated', { depositDeadline: deadline },
          ',activated_at=?,deposit_deadline=?', [now, deadline]);
      }
      const fresh = (await this.db.prepare(this.select('p.id=?')).get(row.id))!;
      return { promo: this.playerPromo(fresh), outcome: fresh.status === 'rewarded' ? 'rewarded' as const : 'activated' as const };
    }, { lockKey: 'account:' + accountId });
  }

  /** Inserts a promo package into the existing qualified free spin pool. Runs inside the account transaction. */
  private async grantSpins(row: DatabaseRow, details: Record<string, unknown>, extra = '', values: unknown[] = []) {
    const grants = await this.db.prepare('SELECT count(*) AS n FROM progression_rewards WHERE account_id=? AND location_id=? AND currency=? AND policy_version<>?')
      .get(row.account_id, this.locationId, this.environment, LEVEL_BONUS_VERSION);
    if (Number(grants?.n ?? 0) >= MAX_PLAYER_SPIN_GRANTS) fail(409, 'В «Моих наградах» слишком много пакетов. Используй старые пакеты и повтори.');
    const grantId = randomUUID(), count = Number(row.free_spin_count);
    await this.db.prepare(`INSERT INTO progression_rewards(id,account_id,location_id,milestone_id,policy_version,type,level,game_id,count,remaining,
      nominal_units,currency,rules_version,created_at,pool_id) VALUES(?,?,?,?,?,'free_spins',1,'',?,?,?,?,1,?,?)`)
      .run(grantId, row.account_id, this.locationId, 'promo:' + row.id, PROMO_POLICY_VERSION, count, count, row.free_spin_stake_units,
        this.environment, this.now(), PROMO_SPIN_POOL);
    const moved = await this.move(row as any, ['activated'], 'rewarded', 'rewarded', { grantId, freeSpinCount: count, stakeUnits: row.free_spin_stake_units, ...details },
      ',rewarded_at=?,reward_grant_id=?' + extra, [this.now(), grantId, ...values]);
    if (!moved) throw new Error('promo_state_changed');
  }

  // ---- Background work ----

  /** Matches confirmed deposits made inside the window of each activated deposit promo. */
  async processDeposits(limit = 200) {
    await this.ready;
    const pending = await this.db.prepare(`SELECT id,account_id,type,activated_at FROM promo_codes WHERE status='activated' AND type<>'freespin_instant'
      ORDER BY activated_at,id LIMIT ?`).all(limit);
    let rewarded = 0;
    for (const item of pending) {
      // A blocked account keeps its promo waiting; the window still closes as usual.
      if (this.options.moneyAllowed && !await this.options.moneyAllowed(item.account_id).catch(() => false)) continue;
      try {
        // Asked before the transaction: the cashier is another service.
        const cashier = item.type === 'freespin_after_dep' ? await this.options.cash?.deposits(item.account_id, Number(item.activated_at)) : undefined;
        if (await this.db.transaction(() => this.matchDeposit(item.id, cashier), { lockKey: 'account:' + item.account_id })) rewarded++;
      }
      catch (error) { console.warn(JSON.stringify({ event: 'promo-deposit-match-failed', promoId: item.id, error: (error as Error).message })); }
    }
    return rewarded;
  }
  private async matchDeposit(promoId: string, cashier: { id: string; cents: number; at: number }[] = []) {
    const row = await this.db.prepare(this.select("p.id=? AND p.status='activated'")).get(promoId);
    if (!row) return false;
    const sources = PROMO_DEPOSIT_SOURCES.map(() => '?').join(',');
    const until = Number(row.deposit_deadline) + PROMO_DEPOSIT_GRACE_MS;
    const deposits = await this.db.prepare(`SELECT operation_id,sum(amount_units) AS amount,min(created_at) AS at FROM demo_ledger
      WHERE account_id=? AND entry_type='deposit' AND source IN (${sources}) AND created_at>=? AND created_at<=?
      AND operation_id NOT IN (SELECT deposit_operation_id FROM promo_codes WHERE deposit_operation_id IS NOT NULL)
      GROUP BY operation_id ORDER BY min(created_at),operation_id`).all(row.account_id, ...PROMO_DEPOSIT_SOURCES, Number(row.activated_at), until);
    const enough = (cents: number) => cents >= Number(row.min_deposit_cents);
    let deposit = deposits.find(d => enough(Number(d.amount)));
    if (!deposit && row.type === 'freespin_after_dep') for (const d of [...cashier].sort((x, y) => x.at - y.at)) {
      if (d.at > until || !enough(d.cents) || await this.db.prepare('SELECT 1 FROM promo_codes WHERE deposit_operation_id=?').get(d.id)) continue;
      deposit = { operation_id: d.id, amount: d.cents, at: d.at }; break;
    }
    if (!deposit) {
      // No deposit of this player can earn the percent any more, so the code says so at once instead of waiting for its window to close.
      if (row.type === 'deposit_bonus' && this.options.cash?.active(row.account_id)) await this.move(row as any, ['activated'], 'expired', 'expired', { reason: CASH_BALANCE });
      return false;
    }
    const amount = Number(deposit.amount);
    if (row.type === 'freespin_after_dep') {
      await this.grantSpins(row, { depositOperationId: deposit.operation_id, depositCents: amount }, ',deposit_operation_id=?', [deposit.operation_id]);
      return true;
    }
    const balance = await demoBalanceUnits(this.db, row.account_id), reserved = await demoReservedUnits(this.db, row.account_id);
    const fullBonus = promoBonusCents(amount, { bonusPercent: num(row.bonus_percent), maxBonusCents: num(row.max_bonus_cents),
      maxDepositCents: num(row.max_deposit_cents) });
    const bonus = Math.min(fullBonus, Math.max(0, MAX_DEMO_UNITS - balance - reserved));
    // A full wallet cannot take the bonus now: the promo keeps waiting for space until its window closes.
    if (bonus <= 0) return false;
    await saveDemoUnits(this.db, row.account_id, balance + bonus);
    await recordDemoUnits(this.db, row.account_id, 'promo:' + row.id, 'deposit', bonus, balance + bonus, 'promo', 'Промокод ' + row.code);
    const moved = await this.move(row as any, ['activated'], 'rewarded', 'rewarded', { depositOperationId: deposit.operation_id, depositCents: amount, bonusCents: bonus,
      ...(bonus < fullBonus ? { fullBonusCents: fullBonus, limitedByWallet: true } : {}) },
      ',rewarded_at=?,deposit_operation_id=?,bonus_cents=?', [this.now(), deposit.operation_id, bonus]);
    if (!moved) throw new Error('promo_state_changed');
    return true;
  }

  /** Codes past their date, and deposit promos whose window closed without a matching deposit. */
  async expire() {
    await this.ready;
    const now = this.now();
    const rows = await this.db.prepare(`SELECT id,account_id,status FROM promo_codes WHERE (status IN (${enterable}) AND expires_at<=?)
      OR (status='activated' AND deposit_deadline IS NOT NULL AND deposit_deadline<=?) LIMIT 500`).all(now, now - PROMO_DEPOSIT_GRACE_MS);
    let expired = 0;
    for (const row of rows) {
      await this.db.transaction(async () => {
        if (await this.move(row as any, [row.status], 'expired', 'expired', { reason: row.status === 'activated' ? 'deposit_window' : 'valid_until' })) expired++;
      }, { lockKey: 'account:' + row.account_id });
    }
    return expired;
  }

  /** Instances waiting for their e-mail. The caller sends and then reports the outcome. */
  /** Only players who are 18 or older, agreed to letters and confirmed their address. The others keep their code in the club. */
  async pendingMessages(limit = 20): Promise<PromoMessage[]> {
    await this.ready;
    const rows = await this.db.prepare(this.select(`p.status IN ('new','send_failed') AND p.send_attempts<${MAX_SEND_ATTEMPTS} AND (p.next_send_at IS NULL OR p.next_send_at<=?)
      AND p.expires_at>? AND ${mailAllowedSql('p.account_id')} ORDER BY p.created_at,p.id LIMIT ?`))
      .all(this.now(), this.now(), limit);
    const result: PromoMessage[] = [];
    for (const row of rows) {
      const account = await this.db.prepare(`SELECT a.email,a.name,s.unsubscribe_token FROM accounts a
        JOIN account_mail_subscriptions s ON s.account_id=a.id WHERE a.id=?`).get(row.account_id);
      if (account) result.push({ promo: this.playerPromo(row), email: account.email, name: account.name ?? '', unsubscribeToken: account.unsubscribe_token });
    }
    return result;
  }
  /** Takes one letter before sending: counts the attempt and holds it back, so a lost result never resends it at once
   * and two senders never send it together. Returns false when the letter is no longer due or the player has unsubscribed. */
  async claimMessage(promoId: string) {
    const now = this.now();
    const changed = await this.db.prepare(`UPDATE promo_codes SET send_attempts=send_attempts+1,next_send_at=?,updated_at=?
      WHERE id=? AND status IN ('new','send_failed') AND send_attempts<? AND (next_send_at IS NULL OR next_send_at<=?) AND expires_at>?
      AND ${mailAllowedSql('promo_codes.account_id')}`)
      .run(now + PROMO_MAIL_CLAIM_MS, now, promoId, MAX_SEND_ATTEMPTS, now, now);
    return changed.changes === 1;
  }
  async markSent(promoId: string) {
    const row = await this.db.prepare('SELECT id,account_id FROM promo_codes WHERE id=?').get(promoId);
    if (!row) return false;
    return this.db.transaction(() => this.move(row as any, ['new', 'send_failed'], 'sent', 'sent', {}, ',send_error=NULL,next_send_at=NULL'),
      { lockKey: 'account:' + row.account_id });
  }
  /** Records a failed claimed attempt and schedules the next one with a growing pause. */
  async markSendFailed(promoId: string, reason: string) {
    const row = await this.db.prepare('SELECT id,account_id,send_attempts FROM promo_codes WHERE id=?').get(promoId);
    if (!row) return false;
    const attempts = Number(row.send_attempts), next = this.now() + 60000 * 2 ** Math.min(attempts, 6);
    return this.db.transaction(() => this.move(row as any, ['new', 'send_failed'], 'send_failed', 'send_failed', { reason: reason.slice(0, 200), attempt: attempts },
      ',next_send_at=?,send_error=?', [next, reason.slice(0, 200)]), { lockKey: 'account:' + row.account_id });
  }
}
