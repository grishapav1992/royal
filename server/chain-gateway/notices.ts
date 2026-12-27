import type { DatabaseRow, PostgresDatabase } from '../database';
import { CHAIN_ALERT_EVENTS, CHAIN_ALERT_LEVEL, CHAIN_ALERT_TELEGRAM_AFTER, chainAlertText, chainUtcDay, type ChainAlertCode, type ChainAlertLevel,
  type ChainAlertRow, type ChainGatewayStatus, type ChainTelegramFault } from '../../src/shared/chainGatewayAdmin';
import { isTestNetwork } from './config';
import type { ChainDepositStore } from './deposits';
import { withShownAddresses } from './family';
import { TELEGRAM_TEXT_MAX, TelegramFault, type OwnerMessenger } from './telegram';

// Writes to the owner about alerts of the gateway journal (chain_alerts), with the cabinet's own texts. It only reads the journal: no
// deposit, sweep or payout waits for it, and it can do nothing but write a message.
// The first message is a greeting; alerts from before it stay in the cabinet. After it an alert is sent when it starts, again when it comes
// back after a silence (NOTICE_QUIET_MS, less for NOTICE_QUIET_BY_CODE), and once a day while it lasts; an alert of CHAIN_ALERT_EVENTS each time it is raised.
// CHAIN_ALERT_TELEGRAM_AFTER names the alerts that take several repeats, or are never sent.
// Alerts of one code and network share one block of the message, so a flood of one kind never hides another kind.
// What was sent is kept in the database: a restart sends nothing twice, and an outage of Telegram loses nothing for NOTICE_HORIZON_MS. A
// message Telegram accepted without its answer reaching us is sent again: twice is better than never.

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
/** One message at most per this time; everything that waits goes into it together. */
export const NOTICE_STEP_MS = 15 * SECOND;
/** The same event again within this time waits for it to pass. */
export const NOTICE_EVENT_GAP_MS = 10 * MINUTE;
/** A condition silent for this long has ended, and the next alert is a new one. Conditions are raised every ten minutes to every hour while they last. */
export const NOTICE_QUIET_MS = 2 * HOUR;
/**
 * Less for the urgent conditions raised more often than hourly while they last: the owner who has just put one right must hear soon that it is
 * back. Each is at least twice the longest time between two alerts of it: ten to fifteen minutes, half an hour for the gas of the sweeps.
 */
export const NOTICE_QUIET_BY_CODE: Partial<Record<ChainAlertCode, number>> = {
  'payout-gas-empty': 30 * MINUTE, 'payout-tokens': 30 * MINUTE, 'payout-safe': 30 * MINUTE, 'sanctions-stale': 30 * MINUTE, 'sweep-gas-empty': HOUR + 15 * MINUTE,
};
/** The silence that ends a condition, for a statement over rows of chain_alerts; its one parameter is NOTICE_QUIET_BY_CODE as JSON. */
const quiet = (row: string) => `coalesce((?::jsonb->>${row}.code)::bigint,${NOTICE_QUIET_MS})`;
/** A condition that still holds is told again after this time. */
export const NOTICE_REMIND_MS = 24 * HOUR;
/** Alerts older than this are no longer sent; the cabinet keeps them. */
export const NOTICE_HORIZON_MS = 72 * HOUR;
/** After a failure the next try waits 1, 2, 4... minutes, up to this, or as long as Telegram asked. */
export const NOTICE_RETRY_MAX_MS = 15 * MINUTE;
/** Alerts of one kind written out in one message; the others of the kind are only counted there. */
export const NOTICE_LISTED = 3;
/** Alerts read for one message, and the length of one block of it. */
const NOTICE_ROWS = 1000, NOTICE_TEXT_MAX = 1200;
const ENABLED = { network: '', key: 'enabled' };

/** An alert to tell; again: the owner was written to about the same network and key before. */
export interface OwnerNotice { row: ChainAlertRow; again: boolean }

const MARK: Record<ChainAlertLevel, string> = { critical: '🔴 Важно', warning: '🟡 Предупреждение', info: '🔵 Сведения' };
const CABINET = 'в кабинете: «Настройки», «Сети»';
const moscow = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const heading = (test: boolean) => `Шлюз Royal${test ? ', тестовая сеть' : ''}`;
export const noticeGreeting = (test: boolean) => `${heading(test)}\n\nУведомления включены. Сюда будут приходить события платёжного шлюза. То, что случилось раньше, смотри ${CABINET}. `
  + 'Отвечать здесь не нужно, все решения принимаются там же.';
/** Ledger units as the cabinet writes them: at least two decimals, a decimal comma. */
const money = (units: string) => {
  const value = BigInt(units), fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return (value / 1_000_000n).toLocaleString('ru-RU') + ',' + fraction;
};
/** At most `limit` characters, without halves of surrogate pairs. */
const clip = (text: string, limit: number) => (text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\ud800-\udbff]$/, '') + '…').replace(/\p{Cs}/gu, '\ufffd');

function describe(row: ChainAlertRow, networkName: string): { title: string; advice: string } {
  // A row the texts cannot describe must not hold back every other notice.
  try { return chainAlertText(withShownAddresses(row), networkName, money); } catch { return { title: `Событие шлюза ${row.code}.`, advice: `Подробности ${CABINET}.` }; }
}

/** One block: the alerts of one code and network, the first NOTICE_LISTED of them written out; advice they share is written once. */
function block(kind: OwnerNotice[], networkName: string): string {
  const listed = kind.slice(0, NOTICE_LISTED).map(n => describe(n.row, networkName)), last = kind.reduce((a, b) => b.row.lastAt > a.row.lastAt ? b : a).row;
  const text = listed.map((n, i) => n.advice === listed[i + 1]?.advice ? n.title : n.title + '\n' + n.advice).join('\n');
  return `${MARK[CHAIN_ALERT_LEVEL[last.code] ?? 'warning']}${kind.every(n => n.again) ? ', повторно' : ''}\n${clip(text, NOTICE_TEXT_MAX)}\n`
    + (kind.length > listed.length ? `И ещё таких же: ${kind.length - listed.length}, список ${CABINET}.\n` : '')
    + `${kind.length > 1 ? 'Последнее ' : ''}${moscow.format(last.lastAt)} по Москве${kind.length === 1 && last.repeats > 1 ? `, раз за сутки: ${last.repeats}` : ''}`;
}

/** One message with as many kinds of alerts, in the order of their first one, as fit; sent: every alert it tells or counts. */
export function noticeMessage(notices: OwnerNotice[], names: ReadonlyMap<string, string>, test: boolean): { text: string; sent: OwnerNotice[] } {
  const kinds = new Map<string, OwnerNotice[]>();
  for (const notice of notices) {
    const key = notice.row.network + '|' + notice.row.code, kind = kinds.get(key);
    if (kind) kind.push(notice); else kinds.set(key, [notice]);
  }
  const rest = (n: number) => `Ещё уведомлений: ${n}. Придут следующим сообщением.`;
  const parts = [heading(test)], sent: OwnerNotice[] = [];
  let length = parts[0].length;
  for (const kind of kinds.values()) {
    const text = block(kind, names.get(kind[0].row.network) ?? kind[0].row.network);
    if (sent.length && length + 2 + text.length + 2 + rest(notices.length).length > TELEGRAM_TEXT_MAX) break;
    parts.push(text); sent.push(...kind); length += 2 + text.length;
  }
  if (notices.length > sent.length) parts.push(rest(notices.length - sent.length));
  return { text: parts.join('\n\n'), sent };
}

/** What the owner knows of an alert once a message is accepted. */
interface Covered { network: string; key: string; at: number; day: string; repeats: number }

export class OwnerNotices {
  private names: Map<string, string>;
  private test: boolean;
  private nextAt = 0;
  private fault: { cause: ChainTelegramFault; since: number; failures: number } | null = null;
  /** Since when messages wait; the fault above stays for the cabinet also when what waited is too old to send. */
  private stuckSince = 0;
  /** Accepted by Telegram and not yet written to the database; nothing more is sent before it is. */
  private accepted: { rows: Covered[]; at: number } | null = null;
  private stopping = new AbortController();
  private startedAt: number;
  constructor(private store: Pick<ChainDepositStore, 'ready' | 'flush' | 'config'>, private db: PostgresDatabase, private messenger: OwnerMessenger,
    private now = Date.now, private log: (message: string) => void = message => console.error(message)) {
    this.names = new Map(store.config.networks.map(n => [n.id, n.name]));
    this.test = store.config.networks.some(n => isTestNetwork(n.id, n.chainId));
    this.startedAt = this.now();
  }

  /** The time of the greeting: alerts up to it are not sent; null before Telegram accepted it. */
  private async enabledAt(): Promise<number | null> {
    const row = await this.db.prepare('SELECT covered_at FROM chain_alert_messages WHERE network=? AND alert_key=?').get(ENABLED.network, ENABLED.key);
    return row ? Number(row.covered_at) : null;
  }

  /** The newest row of every alert key the owner may be written to about, with what they know of it. One parameter: the time after which. */
  private static readonly LATEST = `SELECT DISTINCT ON (a.network,a.alert_key) a.*,m.covered_at,m.covered_day,m.covered_repeats,m.sent_at FROM chain_alerts a
    LEFT JOIN chain_alert_messages m ON m.network=a.network AND m.alert_key=a.alert_key WHERE a.last_at>? ORDER BY a.network,a.alert_key,a.day DESC`;

  /** Alerts to tell the owner now: urgent ones first, then the oldest. */
  private async waiting(now: number, enabledAt: number): Promise<OwnerNotice[]> {
    const critical = Object.entries(CHAIN_ALERT_LEVEL).filter(([, level]) => level === 'critical').map(([code]) => code);
    // needed: the repeats an alert takes, 0: never sent. news: how often it was raised after what the owner knows of.
    const rows = await this.db.prepare(`SELECT * FROM (SELECT l.*,coalesce((?::jsonb->>l.code)::int,1) AS needed,
          l.repeats-CASE WHEN l.covered_day=l.day THEN l.covered_repeats ELSE 0 END AS news FROM (${OwnerNotices.LATEST}) l) w
      WHERE w.needed>0 AND w.news>0 AND CASE WHEN w.sent_at IS NULL THEN w.repeats>=w.needed
        WHEN w.code=ANY(?::text[]) THEN w.sent_at<=?
        ELSE (w.last_at>=w.sent_at+? AND w.repeats>=w.needed) OR (w.last_at>=w.covered_at+${quiet('w')} AND w.news>=w.needed) END
      ORDER BY (w.code=ANY(?::text[])) DESC,w.last_at,w.id LIMIT ${NOTICE_ROWS}`)
      .all(JSON.stringify(CHAIN_ALERT_TELEGRAM_AFTER), Math.max(enabledAt, now - NOTICE_HORIZON_MS), CHAIN_ALERT_EVENTS, now - NOTICE_EVENT_GAP_MS,
        NOTICE_REMIND_MS, JSON.stringify(NOTICE_QUIET_BY_CODE), critical);
    return rows.map(row => ({ row: alertRow(row), again: row.sent_at !== null }));
  }

  /** A condition raised again without a silence that ends it is still the one the owner was written to about. */
  private async follow(now: number) {
    await this.db.prepare(`UPDATE chain_alert_messages m SET covered_at=l.last_at,covered_day=l.day,covered_repeats=l.repeats FROM (${OwnerNotices.LATEST}) l
      WHERE m.network=l.network AND m.alert_key=l.alert_key AND l.last_at>m.covered_at AND l.last_at<m.covered_at+${quiet('l')} AND NOT (l.code=ANY(?::text[]))`)
      .run(now - NOTICE_HORIZON_MS, JSON.stringify(NOTICE_QUIET_BY_CODE), CHAIN_ALERT_EVENTS);
  }

  /** One step of the worker: at most one message. A fault of Telegram is kept for the report and never thrown. */
  async step(): Promise<void> {
    const now = this.now();
    if (this.stopping.signal.aborted || now < this.nextAt) return;
    this.nextAt = now + NOTICE_STEP_MS;
    await this.store.ready;
    await this.record();
    const enabledAt = await this.enabledAt();
    if (enabledAt === null) {
      // Nothing raised since this service started is lost while Telegram does not answer yet.
      await this.tell(noticeGreeting(this.test), [{ ...ENABLED, at: this.startedAt, day: chainUtcDay(this.startedAt), repeats: 0 }]);
      return;
    }
    // Alerts still in memory go with this message; a failed write is reported by the worker's own timer and they go with a later one.
    await this.store.flush().catch(() => {});
    const notices = await this.waiting(now, enabledAt);
    await this.follow(now);
    if (!notices.length) { this.stuckSince = 0; return; }
    const { text, sent } = noticeMessage(notices, this.names, this.test);
    await this.tell(text, sent.map(({ row }) => ({ network: row.network, key: row.key, at: row.lastAt, day: row.day, repeats: row.repeats })));
  }

  private async tell(text: string, rows: Covered[]) {
    if (this.stopping.signal.aborted) return;
    try {
      await this.messenger.send(text, this.stopping.signal);
    } catch (error) {
      if (!this.stopping.signal.aborted) this.failed(error instanceof TelegramFault ? error : new TelegramFault('network'));
      return;
    }
    if (this.fault) this.log('Chain gateway Telegram notices are delivered again');
    this.fault = null; this.stuckSince = 0;
    this.accepted = { rows, at: this.now() };
    await this.record();
  }

  private failed(error: TelegramFault) {
    const now = this.now(), failures = (this.fault?.failures ?? 0) + 1;
    const wait = error.retryAfterMs ?? Math.min(NOTICE_RETRY_MAX_MS, MINUTE * 2 ** Math.min(failures - 1, 10));
    this.fault = { cause: error.fault, since: this.fault?.since ?? now, failures };
    this.stuckSince ||= now;
    this.nextAt = now + wait;
    this.log(`Chain gateway Telegram notice not delivered (${error.fault}); next try at ${new Date(this.nextAt).toISOString()}`);
  }

  private async record() {
    const accepted = this.accepted;
    if (!accepted) return;
    const column = <T>(pick: (row: Covered) => T) => accepted.rows.map(pick);
    await this.db.prepare(`INSERT INTO chain_alert_messages(network,alert_key,covered_at,covered_day,covered_repeats,sent_at)
      SELECT u.*,?::bigint FROM unnest(?::text[],?::text[],?::bigint[],?::text[],?::int[]) u
      ON CONFLICT (network,alert_key) DO UPDATE SET covered_at=excluded.covered_at,covered_day=excluded.covered_day,covered_repeats=excluded.covered_repeats,
        sent_at=excluded.sent_at`)
      .run(accepted.at, column(r => r.network), column(r => r.key), column(r => r.at), column(r => r.day), column(r => r.repeats));
    this.accepted = null;
  }

  /** Adds to the owner's report whether Telegram gets the notices. */
  async decorate(status: ChainGatewayStatus): Promise<ChainGatewayStatus> {
    const now = this.now(), waiting = await this.waiting(now, await this.enabledAt() ?? this.startedAt);
    const last = await this.db.prepare('SELECT max(sent_at) AS at FROM chain_alert_messages').get();
    return { ...status, telegram: { lastSentAt: last?.at === null || last?.at === undefined ? null : Number(last.at), waiting: waiting.length,
      fault: this.fault && { cause: this.fault.cause, since: this.fault.since, retryAt: this.nextAt } } };
  }

  /** For how long Telegram has not taken a message that still waits for it; 0 while nothing waits. */
  silentFor(): number { return this.stuckSince ? this.now() - this.stuckSince : 0; }

  stop() { this.stopping.abort(); }
}

function alertRow(row: DatabaseRow): ChainAlertRow {
  let params: ChainAlertRow['params'] = {};
  try { const value = JSON.parse(String(row.params)); if (value && typeof value === 'object') params = value; } catch { /* shown without details */ }
  return { id: Number(row.id), day: String(row.day), network: String(row.network), key: String(row.alert_key), code: String(row.code) as ChainAlertCode,
    params, firstAt: Number(row.first_at), lastAt: Number(row.last_at), repeats: Number(row.repeats) };
}
