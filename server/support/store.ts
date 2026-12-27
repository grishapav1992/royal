import { randomUUID } from 'node:crypto';
import { accounts, AuthError, type AccountStore } from '../accounts';
import type { DatabaseRow } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { newcomerQuestions, newcomerQuestionsTogether, SUPPORT_FILES_MAX, SUPPORT_STATUSES, SUPPORT_TEXT_MAX, type DeskFilter, type DeskList, type DeskMessage, type DeskRow, type SupportFile, type SupportMessage,
  type SupportNote, type SupportOperation, type SupportReason, type SupportStatus, type SupportTicket } from '../../src/shared/support';

// The questions of the players, the tickets made of them and the pictures. A question starts with the assistant and has no ticket;
// a ticket takes over the whole conversation of the last day and from then on only a person answers in it.

const MINUTE = 60_000, DAY = 86_400_000;
/** A conversation with the assistant goes on for a day after each line; later the player starts anew. */
const TALK_AGE = DAY;
/** Pictures live this long after the last line or the solving of the ticket, talks without a ticket this long in all. */
export const KEEP_MS = 30 * DAY;
const PER_MINUTE = 8, FILES_PER_DAY = 20, TICKETS_PER_DAY = 5, SHOWN = 200, PAGE = 30;
/** Lines of one player in a day, and in a ticket one after another until a person answers: nobody buries the desk or keeps it from answering. */
const LINES_PER_DAY = 60, LINES_UNANSWERED = 10;
/** So many questions without an answer of any service, the first of them this long ago, make a ticket. */
const SILENCES = 3, SILENCE_MS = 10 * MINUTE;
/** An operator stops the lines of a player for this long. */
const MUTE_MS = DAY;
/** Pictures kept at one time: of one player, and the size of all of them, so nobody fills the disk of the database. */
const FILES_KEPT = 60, ALL_FILES_BYTES = 2 * 1024 ** 3;
/** An account of the last week keeps fewer, and all such accounts together fill half of the place at most: the rest stays for the others. */
const NEW_ACCOUNT_MS = 7 * DAY, NEW_FILES_KEPT = 9, NEW_FILES_BYTES = ALL_FILES_BYTES / 2;

/**
 * A newcomer is a player without a real deposit or withdrawal. Accounts cost nothing, so newcomers get a third of the questions, share twice
 * the questions of one player per network address, and leave the last 30% of the club's questions to the others.
 */
const newcomerLimits = ({ accountDaily, globalDaily }: SupportLimits) => ({ account: newcomerQuestions(accountDaily), address: accountDaily * 2, all: newcomerQuestionsTogether(globalDaily) });

export type SupportLimits = { accountDaily: number; globalDaily: number };
export function supportLimits(env: NodeJS.ProcessEnv = process.env): SupportLimits {
  const limit = (name: string, fallback: number) => {
    const value = env[name]?.trim(); if (!value) return fallback;
    if (!/^[1-9]\d{0,6}$/.test(value)) throw new Error(`${name} must be a positive integer`);
    return Number(value);
  };
  return { accountDaily: limit('SUPPORT_ACCOUNT_DAILY_LIMIT', 30), globalDaily: limit('SUPPORT_GLOBAL_DAILY_LIMIT', 1000) };
}

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
export const uuid = (value: unknown) => {
  if (typeof value !== 'string' || !UUID.test(value)) throw new AuthError(400, 'Некорректный запрос.');
  return value;
};
/** Lines and tabs stay; other control characters and an empty text do not pass. */
export function supportText(value: unknown, required: boolean) {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  if (value !== undefined && typeof value !== 'string' || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw new AuthError(400, 'Некорректный текст сообщения.');
  if (required && !text) throw new AuthError(400, 'Напиши сообщение.');
  if (text.length > SUPPORT_TEXT_MAX) throw new AuthError(400, 'Сообщение слишком длинное: до 2000 символов.');
  return text;
}
export type Answer = { text: string; operation?: SupportOperation; note?: SupportNote };
export type Handover = { reason: SupportReason; topic: string; why: string };
/** files: how many pictures the line had; pictures: those the assistant gets to see. */
export type TalkLine = { player: boolean; text: string; files: number; pictures: Buffer[] };
export type Posted = { seq: number; ticket: SupportTicket | null };

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

export class SupportStore {
  readonly db;
  readonly ready: Promise<void>;
  constructor(store: AccountStore = accounts, readonly limits: SupportLimits = supportLimits(), private now: () => number = Date.now) {
    this.db = store.financeAdmin.db;
    this.ready = store.ready.then(() => applySchemaMigration(this.db, { id: 'support-desk-v1', statements: [
      `CREATE TABLE support_tickets(
        number BIGINT GENERATED ALWAYS AS IDENTITY (START WITH 1001) PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('new','progress','waiting','solved')), topic TEXT NOT NULL, reason TEXT NOT NULL, why TEXT NOT NULL DEFAULT '',
        shown BOOLEAN NOT NULL DEFAULT TRUE, unanswered BOOLEAN NOT NULL DEFAULT TRUE, seen BIGINT NOT NULL DEFAULT 0, letter_after BIGINT NOT NULL DEFAULT 0,
        waiting_since BIGINT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, solved_at BIGINT)`,
      'CREATE UNIQUE INDEX support_tickets_shown_v1 ON support_tickets(account_id) WHERE shown',
      'CREATE INDEX support_tickets_account_v1 ON support_tickets(account_id,created_at)',
      'CREATE INDEX support_tickets_status_v1 ON support_tickets(status,updated_at)',
      `CREATE TABLE support_messages(
        seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        ticket BIGINT REFERENCES support_tickets(number) ON DELETE CASCADE, request_id TEXT NOT NULL,
        author TEXT NOT NULL CHECK(author IN ('player','assistant','operator','note')), text TEXT NOT NULL, note TEXT, operation TEXT,
        offer BOOLEAN NOT NULL DEFAULT FALSE, files INTEGER NOT NULL DEFAULT 0, operator_id TEXT, answers BIGINT, created_at BIGINT NOT NULL)`,
      'CREATE UNIQUE INDEX support_messages_request_v1 ON support_messages(account_id,request_id)',
      'CREATE INDEX support_messages_ticket_v1 ON support_messages(ticket,seq)',
      'CREATE INDEX support_messages_account_v1 ON support_messages(account_id,created_at)',
      `CREATE TABLE support_files(
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        message BIGINT REFERENCES support_messages(seq) ON DELETE CASCADE, body BYTEA NOT NULL, size INTEGER NOT NULL, created_at BIGINT NOT NULL)`,
      'CREATE INDEX support_files_message_v1 ON support_files(message)',
      'CREATE INDEX support_files_account_v1 ON support_files(account_id,created_at)',
      `CREATE TABLE support_usage(
        day TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, calls INTEGER NOT NULL, PRIMARY KEY(day,account_id))`,
      'CREATE INDEX support_usage_account_v1 ON support_usage(account_id)',
      'CREATE TABLE support_mutes(account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, until BIGINT NOT NULL, operator_id TEXT NOT NULL)',
    ] }));
    this.ready.catch(() => {});
  }
  private own<T>(accountId: string, run: () => Promise<T>) { return this.ready.then(() => this.db.transaction(run, { lockKey: 'support:' + accountId })); }

  private async shownTicket(accountId: string): Promise<(SupportTicket & { seen: number }) | null> {
    const row = await this.db.prepare('SELECT number,status,seen FROM support_tickets WHERE account_id=? AND shown').get(accountId);
    return row ? { number: Number(row.number), status: row.status as SupportStatus, seen: Number(row.seen) } : null;
  }
  private async filesOf(seqs: number[]) {
    const rows = seqs.length ? await this.db.prepare('SELECT id,message,size FROM support_files WHERE message=ANY(?::bigint[]) ORDER BY created_at,id').all(seqs) : [];
    const found = new Map<number, SupportFile[]>();
    for (const row of rows) { const key = Number(row.message); found.set(key, [...found.get(key) ?? [], { id: String(row.id), size: Number(row.size) }]); }
    return found;
  }
  private message(row: DatabaseRow, files: Map<number, SupportFile[]>): SupportMessage {
    const seq = Number(row.seq);
    return { seq, author: row.author as SupportMessage['author'], text: String(row.text), at: Number(row.created_at), files: files.get(seq) ?? [],
      ...(row.note ? { note: row.note as SupportNote } : {}), ...(row.operation ? { operation: JSON.parse(String(row.operation)) as SupportOperation } : {}) };
  }
  /** What the chat of the player shows: the ticket with all of its lines, or the talk with the assistant of the last day. */
  async view(accountId: string) {
    await this.ready;
    const ticket = await this.shownTicket(accountId);
    const rows = (ticket
      ? await this.db.prepare(`SELECT * FROM support_messages WHERE ticket=? ORDER BY seq DESC LIMIT ${SHOWN}`).all(ticket.number)
      : await this.talk(accountId)).reverse();
    const files = await this.filesOf(rows.filter(row => Number(row.files)).map(row => Number(row.seq)));
    const messages = rows.map(row => this.message(row, files));
    return { ticket: ticket && { number: ticket.number, status: ticket.status }, messages, unread: ticket ? messages.filter(m => m.author === 'operator' && m.seq > ticket.seen).length : 0 };
  }
  /** Newest first. */
  private talk(accountId: string) {
    return this.db.prepare(`SELECT * FROM support_messages WHERE account_id=? AND ticket IS NULL AND created_at>? ORDER BY seq DESC LIMIT ${SHOWN}`).all(accountId, this.now() - TALK_AGE);
  }
  async unread(accountId: string) {
    await this.ready;
    const row = await this.db.prepare(`SELECT count(m.seq)::int AS n FROM support_tickets t LEFT JOIN support_messages m ON m.ticket=t.number AND m.author='operator' AND m.seq>t.seen
      WHERE t.account_id=? AND t.shown GROUP BY t.number`).get(accountId);
    return row ? { ticket: true, unread: Number(row.n) } : { ticket: false, unread: 0 };
  }
  async markSeen(accountId: string, upTo: unknown) {
    if (!Number.isSafeInteger(upTo) || (upTo as number) < 0) throw new AuthError(400, 'Некорректный запрос.');
    await this.ready;
    // Never beyond the lines that exist: a later answer has to light the badge.
    await this.db.prepare(`UPDATE support_tickets SET seen=GREATEST(seen,LEAST(?::bigint,(SELECT coalesce(max(seq),0) FROM support_messages WHERE ticket=number)))
      WHERE account_id=? AND shown`).run(upTo, accountId);
  }

  private async add(accountId: string, line: { author: SupportMessage['author']; text?: string; ticket?: number | null; requestId?: string; files?: number; operatorId?: string; answers?: number } & Omit<Partial<Answer>, 'text'>) {
    const row = await this.db.prepare(`INSERT INTO support_messages(account_id,ticket,request_id,author,text,note,operation,files,operator_id,answers,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING seq`)
      .get(accountId, line.ticket ?? null, line.requestId ?? randomUUID(), line.author, line.text ?? '', line.note ?? null, line.operation ? JSON.stringify(line.operation) : null,
        line.files ?? 0, line.operatorId ?? null, line.answers ?? null, this.now());
    return Number(row!.seq);
  }
  private async mutedUntil(accountId: string) {
    const row = await this.db.prepare('SELECT until FROM support_mutes WHERE account_id=? AND until>?').get(accountId, this.now());
    return row ? Number(row.until) : undefined;
  }
  private async mayWrite(accountId: string) {
    if (await this.mutedUntil(accountId)) throw new AuthError(403, 'Оператор остановил твои сообщения на сутки. Его ответы ты увидишь здесь.', 'support_muted');
  }
  /** A line of the player. The same request id makes one line however often it is sent. */
  async post(accountId: string, value: { id?: unknown; text?: unknown; files?: unknown }): Promise<Posted> {
    const id = uuid(value.id), files = value.files ?? [];
    if (!Array.isArray(files) || files.length > SUPPORT_FILES_MAX || new Set(files).size !== files.length) throw new AuthError(400, 'К сообщению можно приложить до трёх скриншотов.');
    files.forEach(uuid);
    const text = supportText(value.text, !files.length);
    return this.own(accountId, async () => {
      const known = await this.db.prepare('SELECT seq FROM support_messages WHERE account_id=? AND request_id=?').get(accountId, id);
      const ticket = await this.shownTicket(accountId);
      if (known) return { seq: Number(known.seq), ticket: ticket && { number: ticket.number, status: ticket.status } };
      await this.mayWrite(accountId);
      const recent = await this.db.prepare("SELECT count(*)::int AS today,count(*) FILTER (WHERE created_at>?)::int AS n FROM support_messages WHERE account_id=? AND author='player' AND created_at>?").get(this.now() - MINUTE, accountId, this.now() - DAY);
      if (Number(recent!.n) >= PER_MINUTE) throw new AuthError(429, 'Слишком много сообщений подряд. Подожди минуту.');
      if (Number(recent!.today) >= LINES_PER_DAY) throw new AuthError(429, 'Сегодня уже отправлено 60 сообщений. Остальное можно написать завтра.');
      if (ticket) {
        const waiting = await this.db.prepare(`SELECT count(*)::int AS n FROM support_messages WHERE ticket=? AND author='player'
          AND seq>(SELECT coalesce(max(seq),0) FROM support_messages WHERE ticket=? AND (operator_id IS NOT NULL OR note='ticket'))`).get(ticket.number, ticket.number);
        if (Number(waiting!.n) >= LINES_UNANSWERED) throw new AuthError(429, 'Оператор уже получил 10 сообщений подряд. Дождись ответа, потом можно написать ещё.');
      }
      const seq = await this.add(accountId, { author: 'player', text, ticket: ticket?.number, requestId: id, files: files.length });
      if (files.length) {
        const taken = await this.db.prepare('UPDATE support_files SET message=? WHERE account_id=? AND message IS NULL AND id=ANY(?::text[])').run(seq, accountId, files);
        if (taken.changes !== files.length) throw new AuthError(409, 'Скриншот не сохранился. Приложи его ещё раз.');
      }
      if (!ticket) return { seq, ticket: null };
      const status = ticket.status === 'solved' ? 'new' : ticket.status === 'waiting' ? 'progress' : ticket.status;
      if (ticket.status === 'solved') await this.add(accountId, { author: 'note', note: 'reopened', ticket: ticket.number });
      await this.db.prepare('UPDATE support_tickets SET status=?,waiting_since=CASE WHEN unanswered THEN waiting_since ELSE ? END,unanswered=TRUE,updated_at=?,solved_at=NULL WHERE number=?').run(status, this.now(), this.now(), ticket.number);
      return { seq, ticket: { number: ticket.number, status } };
    });
  }
  /** Whether the assistant still owes an answer. It stands in the database, so a restart of the server in the middle of an answer loses nothing. */
  async owed(accountId: string) {
    await this.ready;
    return !!await this.db.prepare(`SELECT 1 FROM support_messages WHERE account_id=? AND ticket IS NULL AND author='player' AND created_at>?
      AND seq>(SELECT coalesce(max(answers),0) FROM support_messages WHERE account_id=?) AND NOT EXISTS(SELECT 1 FROM support_tickets WHERE account_id=? AND shown) LIMIT 1`)
      .get(accountId, this.now() - TALK_AGE, accountId, accountId);
  }
  /** The talk as the assistant reads it, oldest first; an answer stands after the line it answers. upTo: the newest line of the player in it. The bodies of the pictures come with the newest lines only: at most three in all. */
  async history(accountId: string, limit = 12): Promise<{ talk: TalkLine[]; upTo: number }> {
    await this.ready;
    const rows = (await this.talk(accountId)).filter(row => row.author === 'player' || row.author === 'assistant')
      .sort((a, b) => Number(b.answers ?? b.seq) - Number(a.answers ?? a.seq) || Number(b.seq) - Number(a.seq)).slice(0, limit), lines: TalkLine[] = [];
    let left = SUPPORT_FILES_MAX;
    for (const row of rows) {
      const pictures = Number(row.files) && left ? await this.db.prepare('SELECT body FROM support_files WHERE message=? ORDER BY created_at,id LIMIT ?').all(row.seq, left) : [];
      left -= pictures.length;
      lines.push({ player: row.author === 'player', text: String(row.text), files: Number(row.files), pictures: pictures.map(picture => picture.body as Buffer) });
    }
    return { talk: lines.reverse(), upTo: Number(rows.find(row => row.author === 'player')?.seq ?? 0) };
  }
  /** The answer of the assistant to the lines up to `answers`. A ticket made while it was thinking silences it. */
  async answer(accountId: string, answers: number, answer: Answer, handover?: Handover): Promise<void> {
    await this.own(accountId, async () => {
      if (await this.shownTicket(accountId)) return;
      await this.add(accountId, { author: answer.note ? 'note' : 'assistant', answers, ...answer });
      if (handover) await this.handOver(accountId, answers, handover);
    });
  }
  /** Without a ticket left for today the player reads that instead of waiting for a person. */
  private async handOver(accountId: string, answers: number, handover: Handover) {
    await this.create(accountId, handover).catch(async error => {
      if (!(error instanceof AuthError)) throw error;
      await this.add(accountId, { author: 'note', note: 'limit', answers });
    });
  }
  /** No service answered. The player is asked to write again; a silence that lasts hands the question to a person. */
  async silent(accountId: string, answers: number): Promise<void> {
    await this.own(accountId, async () => {
      if (await this.shownTicket(accountId)) return;
      const rows = await this.talk(accountId), said = rows.findIndex(row => row.author !== 'player' && row.note !== 'unavailable'), lately = said < 0 ? rows : rows.slice(0, said);
      const silences = lately.filter(row => row.note === 'unavailable');
      if (silences.length < SILENCES - 1 || Number(silences.at(-1)!.created_at) > this.now() - SILENCE_MS) { await this.add(accountId, { author: 'note', note: 'unavailable', answers }); return; }
      await this.handOver(accountId, answers, { reason: 'failed', topic: String(lately.filter(row => row.author === 'player').at(-1)?.text ?? ''), why: '' });
    });
  }
  /** The assistant is switched off: the newest question makes a ticket of the talk. */
  async callOperator(accountId: string, answers: number): Promise<void> {
    await this.own(accountId, async () => {
      if (await this.shownTicket(accountId)) return;
      const question = (await this.talk(accountId)).find(row => row.author === 'player');
      if (question) await this.handOver(accountId, answers, { reason: 'off', topic: String(question.text), why: '' });
    });
  }
  private async create(accountId: string, { reason, topic, why }: Handover): Promise<SupportTicket> {
    const now = this.now(), today = await this.db.prepare('SELECT count(*)::int AS n FROM support_tickets WHERE account_id=? AND created_at>?').get(accountId, now - DAY);
    if (Number(today!.n) >= TICKETS_PER_DAY) throw new AuthError(429, 'Сегодня уже создано 5 заявок. Напиши завтра или продолжи в последней заявке.');
    const title = topic.replace(/\s+/g, ' ').trim(), short = title.length > 90 ? title.slice(0, 89).trimEnd() + '…' : title || 'Скриншот без описания';
    const row = await this.db.prepare('INSERT INTO support_tickets(account_id,status,topic,reason,why,waiting_since,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) RETURNING number')
      .get(accountId, 'new', short, reason, why, now, now, now);
    const number = Number(row!.number);
    await this.db.prepare('UPDATE support_messages SET ticket=? WHERE account_id=? AND ticket IS NULL AND created_at>?').run(number, accountId, now - TALK_AGE);
    await this.add(accountId, { author: 'note', note: 'ticket', ticket: number });
    return { number, status: 'new' };
  }
  /** «Новый вопрос» after a solved ticket: the chat goes back to the assistant, the ticket stays in the cabinet. */
  async startOver(accountId: string) {
    await this.own(accountId, async () => {
      const ticket = await this.shownTicket(accountId);
      if (ticket && ticket.status !== 'solved') throw new AuthError(409, 'Заявка ещё открыта. Напиши в неё, оператор увидит.');
      if (ticket) await this.db.prepare('UPDATE support_tickets SET shown=FALSE WHERE number=?').run(ticket.number);
    });
  }

  /** Refused before the picture is decoded; saveFile checks once more under the lock. */
  async mayUpload(accountId: string) {
    await this.ready; await this.mayWrite(accountId);
    const row = await this.db.prepare('SELECT count(*)::int AS n FROM support_files WHERE account_id=? AND created_at>?').get(accountId, this.now() - DAY);
    if (Number(row!.n) >= FILES_PER_DAY) throw new AuthError(429, 'Сегодня уже приложено 20 скриншотов. Остальные можно добавить завтра.');
    const since = this.now() - NEW_ACCOUNT_MS, kept = (await this.db.prepare(`SELECT count(*) FILTER (WHERE f.account_id=?)::int AS mine,coalesce(sum(f.size),0)::bigint AS bytes,
      coalesce(sum(f.size) FILTER (WHERE a.created_at>?),0)::bigint AS fresh,(SELECT created_at>? FROM accounts WHERE id=?) AS newcomer FROM support_files f JOIN accounts a ON a.id=f.account_id`).get(accountId, since, since, accountId))!;
    if (Number(kept.mine) >= (kept.newcomer ? NEW_FILES_KEPT : FILES_KEPT) || Number(kept.bytes) >= ALL_FILES_BYTES || kept.newcomer && Number(kept.fresh) >= NEW_FILES_BYTES) throw new AuthError(429, 'Сейчас скриншот приложить не получится. Опиши словами, что на нём.');
  }
  async saveFile(accountId: string, body: Buffer): Promise<SupportFile> {
    return this.own(accountId, async () => {
      await this.mayUpload(accountId);
      const id = randomUUID();
      await this.db.prepare('INSERT INTO support_files(id,account_id,body,size,created_at) VALUES(?,?,?,?,?)').run(id, accountId, body, body.length, this.now());
      return { id, size: body.length };
    });
  }
  /** Without an account: for the desk, which sees only pictures of tickets. */
  async file(id: unknown, accountId?: string): Promise<Buffer> {
    await this.ready;
    const row = accountId !== undefined ? await this.db.prepare('SELECT body FROM support_files WHERE id=? AND account_id=?').get(uuid(id), accountId)
      : await this.db.prepare('SELECT f.body FROM support_files f JOIN support_messages m ON m.seq=f.message WHERE f.id=? AND m.ticket IS NOT NULL').get(uuid(id));
    if (!row) throw new AuthError(404, 'Скриншот не найден. Он хранится 30 дней после последнего сообщения или решения заявки.');
    return row.body as Buffer;
  }

  /** Questions of newcomers by network address, today only and only in memory: addresses are not kept in the database. */
  private addresses = { day: '', calls: new Map<string, number>() };
  private fromAddress(address: string, change: number) {
    const day = utcDay(this.now()); if (this.addresses.day !== day) this.addresses = { day, calls: new Map() };
    const calls = Math.max(0, (this.addresses.calls.get(address) ?? 0) + change); if (change) this.addresses.calls.set(address, calls);
    return calls;
  }
  /** Reserves one question to the paid service. newcomer: the address of a player who has not brought money yet. */
  async consume(accountId: string, newcomer?: string, limits = this.limits): Promise<'ok' | 'account' | 'global'> {
    await this.ready;
    const today = utcDay(this.now()), fresh = newcomer === undefined ? undefined : newcomerLimits(limits);
    return this.db.transaction(async () => {
      const row = await this.db.prepare('SELECT coalesce(sum(calls),0)::int AS total,coalesce(sum(calls) FILTER (WHERE account_id=?),0)::int AS mine FROM support_usage WHERE day=?').get(accountId, today);
      if (Number(row!.mine) >= (fresh?.account ?? limits.accountDaily) || fresh && this.fromAddress(newcomer!, 0) >= fresh.address) return 'account';
      if (Number(row!.total) >= (fresh?.all ?? limits.globalDaily)) return 'global';
      await this.db.prepare('INSERT INTO support_usage(day,account_id,calls) VALUES(?,?,1) ON CONFLICT(day,account_id) DO UPDATE SET calls=support_usage.calls+1').run(today, accountId);
      if (fresh) this.fromAddress(newcomer!, 1);
      return 'ok';
    }, { lockKey: 'support-usage' });
  }
  async usedToday() {
    await this.ready;
    return Number((await this.db.prepare('SELECT coalesce(sum(calls),0)::int AS n FROM support_usage WHERE day=?').get(utcDay(this.now())))!.n);
  }
  /** Gives the question back when no service answered it. */
  async release(accountId: string, newcomer?: string) {
    await this.db.prepare('UPDATE support_usage SET calls=calls-1 WHERE day=? AND account_id=? AND calls>0').run(utcDay(this.now()), accountId);
    if (newcomer !== undefined) this.fromAddress(newcomer, -1);
  }

  // The desk of the operator.
  private rowOf(row: DatabaseRow): DeskRow {
    return { number: Number(row.number), playerId: String(row.account_id), player: String(row.player), topic: String(row.topic), status: row.status as SupportStatus,
      updatedAt: Number(row.updated_at), unanswered: row.unanswered === true, waitingSince: Number(row.waiting_since) };
  }
  async list(filter: unknown, page: unknown): Promise<DeskList> {
    const wanted = filter as DeskFilter;
    if (wanted !== 'all' && !SUPPORT_STATUSES.includes(wanted) || !Number.isSafeInteger(page) || (page as number) < 1 || (page as number) > 10_000) throw new AuthError(400, 'Некорректный фильтр заявок.');
    await this.ready;
    const rows = await this.db.prepare(`SELECT t.*,a.name AS player FROM support_tickets t JOIN accounts a ON a.id=t.account_id WHERE ?='all' OR t.status=?
      ORDER BY t.unanswered DESC,CASE WHEN t.unanswered THEN t.waiting_since END,t.updated_at DESC,t.number DESC LIMIT ${PAGE} OFFSET ?`).all(wanted, wanted, ((page as number) - 1) * PAGE);
    const count = await this.db.prepare("SELECT count(*)::int AS n FROM support_tickets WHERE ?='all' OR status=?").get(wanted, wanted);
    const files = await this.db.prepare('SELECT coalesce(sum(size),0)::bigint AS bytes FROM support_files').get();
    return { rows: rows.map(row => this.rowOf(row)), count: Number(count!.n), unanswered: await this.unanswered(), filesFull: Math.min(100, Math.floor(Number(files!.bytes) / ALL_FILES_BYTES * 100)) };
  }
  async unanswered() {
    await this.ready;
    return Number((await this.db.prepare('SELECT count(*)::int AS n FROM support_tickets WHERE unanswered').get())!.n);
  }
  private async found(number: unknown) {
    if (!Number.isSafeInteger(number) || (number as number) < 1) throw new AuthError(400, 'Некорректный номер заявки.');
    await this.ready;
    const row = await this.db.prepare('SELECT t.*,a.name AS player FROM support_tickets t JOIN accounts a ON a.id=t.account_id WHERE t.number=?').get(number);
    if (!row) throw new AuthError(404, 'Заявка не найдена.');
    return row;
  }
  async ticket(number: unknown) {
    const row = await this.found(number);
    const lines = (await this.db.prepare(`SELECT m.*,a.name AS operator FROM support_messages m LEFT JOIN accounts a ON a.id=m.operator_id WHERE m.ticket=? ORDER BY m.seq DESC LIMIT ${SHOWN}`).all(number)).reverse();
    const files = await this.filesOf(lines.filter(line => Number(line.files)).map(line => Number(line.seq)));
    const messages = lines.map((line): DeskMessage => { const message = this.message(line, files), gone = Number(line.files) - message.files.length;
      return { ...message, ...(line.operator ? { operator: String(line.operator) } : {}), ...(gone > 0 ? { gone } : {}) }; });
    return { ...this.rowOf(row), reason: row.reason as SupportReason, why: String(row.why), createdAt: Number(row.created_at), seen: Number(row.seen), shown: row.shown === true, mutedUntil: await this.mutedUntil(String(row.account_id)), messages };
  }
  /**
   * The answer of a person. basis: the last line the operator had on the screen, so an answer never misses what the player has just added.
   * force: the operator has seen the refusal and answers all the same; the ticket then still waits for an answer.
   * letter: the first answer the player has not seen yet; the next ones send no more letters.
   */
  async reply(operatorId: string, number: unknown, value: { id?: unknown; text?: unknown; basis?: unknown; force?: unknown }) {
    const id = uuid(value.id), text = supportText(value.text, true), { account_id } = await this.found(number), accountId = String(account_id);
    if (!Number.isSafeInteger(value.basis) || ![undefined, true].includes(value.force as undefined)) throw new AuthError(400, 'Некорректный запрос.');
    return this.own(accountId, async () => {
      if (await this.db.prepare('SELECT 1 FROM support_messages WHERE account_id=? AND request_id=?').get(accountId, id)) return { accountId, letter: false };
      const newer = await this.newer(number, value.basis);
      const before = (await this.db.prepare('SELECT seen,letter_after,shown FROM support_tickets WHERE number=?').get(number))!;
      if (!before.shown) throw new AuthError(409, 'Игрок уже начал новый разговор и ответ в этой заявке не увидит.');
      if (newer && !value.force) throw new AuthError(409, 'Игрок написал ещё. Прочитай новое сообщение и отправь ответ ещё раз.', 'support_newer');
      const seq = await this.add(accountId, { author: 'operator', text, ticket: number as number, requestId: id, operatorId }), now = this.now();
      const letter = Number(before.letter_after) <= Number(before.seen);
      await this.db.prepare(`UPDATE support_tickets SET status=?,unanswered=?,updated_at=?,solved_at=NULL,letter_after=CASE WHEN ? THEN ? ELSE letter_after END WHERE number=?`)
        .run(newer ? 'progress' : 'waiting', newer, now, letter, seq, number);
      return { accountId, letter };
    });
  }
  private async newer(number: unknown, basis: unknown) {
    return !!await this.db.prepare("SELECT 1 FROM support_messages WHERE ticket=? AND author='player' AND seq>? LIMIT 1").get(number, basis);
  }
  /** Stops the lines of a player for a day or lets them through again; the answers of the operator still reach the player. */
  async mute(operatorId: string, number: unknown, muted: unknown) {
    if (typeof muted !== 'boolean') throw new AuthError(400, 'Некорректный запрос.');
    const accountId = String((await this.found(number)).account_id);
    await this.own(accountId, async () => {
      if (muted) await this.db.prepare('INSERT INTO support_mutes(account_id,until,operator_id) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET until=excluded.until,operator_id=excluded.operator_id').run(accountId, this.now() + MUTE_MS, operatorId);
      else await this.db.prepare('DELETE FROM support_mutes WHERE account_id=?').run(accountId);
    });
  }
  /** The next answer tries a letter again. */
  async letterFailed(number: number) { await this.ready; await this.db.prepare('UPDATE support_tickets SET letter_after=0 WHERE number=?').run(number); }
  /** basis: as in reply, so a status never puts out a line the operator has not read. */
  async setStatus(operatorId: string, number: unknown, status: unknown, basis: unknown) {
    if (!SUPPORT_STATUSES.includes(status as SupportStatus)) throw new AuthError(400, 'Некорректный статус заявки.');
    if (!Number.isSafeInteger(basis)) throw new AuthError(400, 'Некорректный запрос.');
    const accountId = String((await this.found(number)).account_id);
    await this.own(accountId, async () => {
      const now = this.now(), before = (await this.db.prepare('SELECT status,shown FROM support_tickets WHERE number=?').get(number))!;
      if (before.status === status) return;
      if (before.status === 'solved' && !before.shown) throw new AuthError(409, 'Игрок уже начал новый разговор. Эту заявку открыть нельзя.');
      if (await this.newer(number, basis)) throw new AuthError(409, 'Игрок написал ещё. Прочитай новое сообщение и выбери статус ещё раз.', 'support_newer');
      await this.db.prepare('UPDATE support_tickets SET status=?,updated_at=?,solved_at=?,unanswered=unanswered AND ? WHERE number=?')
        .run(status, now, status === 'solved' ? now : null, status === 'new' || status === 'progress', number);
      if (status === 'solved' || before.status === 'solved') await this.add(accountId, { author: 'note', note: status === 'solved' ? 'solved' : 'reopened', ticket: number as number, operatorId });
    });
  }

  /** Deletes what has served its time. Runs every hour. */
  async sweep() {
    await this.ready;
    const now = this.now(), old = now - KEEP_MS;
    await this.db.prepare(`DELETE FROM support_files f USING support_messages m,support_tickets t WHERE m.seq=f.message AND t.number=m.ticket AND t.updated_at<?`).run(old);
    await this.db.prepare('DELETE FROM support_files WHERE message IS NULL AND created_at<?').run(now - DAY);
    await this.db.prepare('DELETE FROM support_messages WHERE ticket IS NULL AND created_at<?').run(old);
    await this.db.prepare('DELETE FROM support_mutes WHERE until<?').run(now);
    await this.db.prepare('DELETE FROM support_usage WHERE day<?').run(utcDay(now - 7 * DAY));
  }
}
