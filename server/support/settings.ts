import { accounts, AuthError, type AccountStore } from '../accounts';
import { applySchemaMigration } from '../database-migrations';
import { SUPPORT_ACCOUNT_DAILY_MAX, SUPPORT_GLOBAL_DAILY_MAX, SUPPORT_HINTS_MAX, type DeskOperator } from '../../src/shared/support';
import type { SupportLimits } from './store';

// What the owner changes in «Поддержка» → «Настройки»: the assistant itself, the words it is told, its limits and the employees who answer.
// The limits and the employees named in the environment stay as they are until the owner sets others.

const OPERATORS_MAX = 50;
const bad = (text: string) => { throw new AuthError(400, text); };
/** The words of the owner for the assistant: lines stay, other control characters do not pass. */
export function supportHints(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : bad('Некорректный запрос.');
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) bad('В подсказках есть недопустимые символы.');
  if (text.length > SUPPORT_HINTS_MAX) bad(`Подсказки слишком длинные: до ${SUPPORT_HINTS_MAX} символов.`);
  return text;
}
function limitsOf(accountDaily: unknown, globalDaily: unknown): SupportLimits {
  const right = (value: unknown, max: number) => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;
  if (!right(accountDaily, SUPPORT_ACCOUNT_DAILY_MAX) || !right(globalDaily, SUPPORT_GLOBAL_DAILY_MAX)) bad(`Укажи целые числа: одному игроку от 1 до ${SUPPORT_ACCOUNT_DAILY_MAX}, всем вместе от 1 до ${SUPPORT_GLOBAL_DAILY_MAX}.`);
  if ((accountDaily as number) > (globalDaily as number)) bad('Лимит одного игрока не может быть больше общего.');
  return { accountDaily: accountDaily as number, globalDaily: globalDaily as number };
}

export type SupportSettingsValue = { assistant: boolean; hints: string; limits: SupportLimits };

export class SupportSettings {
  private db; readonly ready: Promise<void>;
  /** defaults: the limits until the owner sets others; fixed: the employees named in the environment of the server. */
  constructor(private store: AccountStore = accounts, private defaults: SupportLimits, private fixed: ReadonlySet<string> = new Set(), private now: () => number = Date.now) {
    this.db = store.financeAdmin.db;
    this.ready = store.ready.then(() => applySchemaMigration(this.db, { id: 'support-settings-v1', statements: [
      `CREATE TABLE support_settings(id INTEGER PRIMARY KEY CHECK(id=1), assistant BOOLEAN NOT NULL DEFAULT TRUE, hints TEXT NOT NULL DEFAULT '', account_daily INTEGER, global_daily INTEGER)`,
      'INSERT INTO support_settings(id) VALUES(1)',
      'CREATE TABLE support_operators(account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, added_by TEXT NOT NULL, added_at BIGINT NOT NULL)',
    ] }));
    this.ready.catch(() => {});
  }
  async read(): Promise<SupportSettingsValue> {
    await this.ready;
    const row = (await this.db.prepare('SELECT * FROM support_settings WHERE id=1').get())!;
    return { assistant: row.assistant === true, hints: String(row.hints),
      limits: { accountDaily: Number(row.account_daily ?? this.defaults.accountDaily), globalDaily: Number(row.global_daily ?? this.defaults.globalDaily) } };
  }
  /** The journal of the cabinet keeps who changed what; the text of the hints itself stays out of it. */
  private note(actorId: string, action: string, reason: string) { return this.store.financeAdmin.note(actorId, 'support', action, reason); }

  async setAssistant(actorId: string, on: unknown) {
    if (typeof on !== 'boolean') bad('Некорректный запрос.');
    await this.ready;
    const { changes } = await this.db.prepare('UPDATE support_settings SET assistant=? WHERE id=1 AND assistant<>?').run(on, on);
    if (changes) await this.note(actorId, on ? 'support-assistant-on' : 'support-assistant-off', on ? 'Сначала отвечает помощник.' : 'Новые вопросы сразу становятся заявками.');
  }
  /** basis: the saved hints the owner started from, so two owners do not overwrite each other unseen. */
  async setHints(actorId: string, hints: unknown, basis: unknown) {
    const text = supportHints(hints), before = supportHints(basis); await this.ready;
    const { changes } = await this.db.prepare('UPDATE support_settings SET hints=? WHERE id=1 AND hints=?').run(text, before);
    if (!changes) {
      if ((await this.read()).hints === text) return;
      throw new AuthError(409, 'Подсказки уже изменил другой администратор. Скопируй свой текст и нажми «Отменить правку», чтобы увидеть новый.', 'support_hints_changed');
    }
    if (text !== before) await this.note(actorId, 'support-hints', `Было символов: ${before.length}, стало: ${text.length}.`);
  }
  async setLimits(actorId: string, accountDaily: unknown, globalDaily: unknown) {
    const next = limitsOf(accountDaily, globalDaily), { limits } = await this.read();
    if (next.accountDaily === limits.accountDaily && next.globalDaily === limits.globalDaily) return;
    await this.db.prepare('UPDATE support_settings SET account_daily=?,global_daily=? WHERE id=1').run(next.accountDaily, next.globalDaily);
    await this.note(actorId, 'support-limits', `Одному игроку: ${limits.accountDaily} → ${next.accountDaily}, всем вместе: ${limits.globalDaily} → ${next.globalDaily} вопросов в сутки.`);
  }

  async isOperator(accountId: string) {
    if (this.fixed.has(accountId)) return true;
    await this.ready;
    return !!await this.db.prepare('SELECT 1 FROM support_operators WHERE account_id=?').get(accountId);
  }
  async operators(): Promise<DeskOperator[]> {
    await this.ready;
    const rows = await this.db.prepare(`SELECT a.id,a.name,a.email FROM accounts a LEFT JOIN support_operators o ON o.account_id=a.id
      WHERE o.account_id IS NOT NULL OR a.id=ANY(?::text[]) ORDER BY o.added_at NULLS FIRST,a.id`).all([...this.fixed]);
    return rows.map(row => ({ id: String(row.id), name: String(row.name), email: String(row.email), ...(this.fixed.has(String(row.id)) ? { fixed: true } : {}) }));
  }
  /** Owners answer anyway and are not in the list. */
  async addOperator(actorId: string, email: unknown, owners: ReadonlySet<string>) {
    const wanted = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!wanted || wanted.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(wanted)) bad('Проверь адрес почты.');
    await this.ready;
    const person = await this.db.prepare('SELECT id,name FROM accounts WHERE email=?').get(wanted);
    if (!person) throw new AuthError(404, 'Аккаунта с такой почтой нет. Сотруднику нужно сначала войти на сайт с этой почтой.');
    const id = String(person.id);
    if (owners.has(id)) throw new AuthError(409, 'Это администратор. Он отвечает на заявки и так.');
    const added = await this.db.transaction(async () => {
      if (await this.isOperator(id)) throw new AuthError(409, 'Этот сотрудник уже в списке.');
      const { n } = (await this.db.prepare('SELECT count(*)::int AS n FROM support_operators').get())!;
      if (Number(n) >= OPERATORS_MAX) throw new AuthError(409, `Операторов может быть не больше ${OPERATORS_MAX}.`);
      return this.db.prepare('INSERT INTO support_operators(account_id,added_by,added_at) VALUES(?,?,?)').run(id, actorId, this.now());
    }, { lockKey: 'support-operators' });
    if (added.changes) await this.note(actorId, 'support-operator-add', `${person.name} (${id})`);
  }
  async removeOperator(actorId: string, accountId: unknown) {
    if (typeof accountId !== 'string') bad('Некорректный запрос.');
    if (this.fixed.has(accountId as string)) throw new AuthError(409, 'Этот оператор задан в настройках сервера, убрать его можно только там.');
    await this.ready;
    const person = await this.db.prepare('DELETE FROM support_operators o USING accounts a WHERE a.id=o.account_id AND o.account_id=? RETURNING a.name').get(accountId);
    if (person) await this.note(actorId, 'support-operator-remove', `${person.name} (${accountId})`);
  }
}
