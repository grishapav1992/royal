import { appendFile } from 'node:fs/promises';
import { PROMO_TYPE_NAMES } from '../../src/shared/promoContract';
import type { PromoMessage, PromoStore } from './store';

/** Same shape as the shared Mailer of the e-mail login work, so it can be passed in directly once that lands in main. */
export type PromoMailMessage = { to: string; subject: string; text: string; html: string };
export interface PromoMailer { readonly kind: string; send(message: PromoMailMessage): Promise<void> }

/** Nothing is sent and instances stay "new"; the administration shows that mail is not connected. */
export class DisabledPromoMailer implements PromoMailer { readonly kind = 'disabled'; async send(): Promise<void> { throw new Error('mail_disabled'); } }
class LogPromoMailer implements PromoMailer {
  readonly kind = 'log';
  async send(message: PromoMailMessage) { console.info(JSON.stringify({ event: 'promo-mail-preview', to: message.to, subject: message.subject })); }
}
class FilePromoMailer implements PromoMailer {
  readonly kind = 'file';
  constructor(private file: string) {}
  async send(message: PromoMailMessage) {
    await appendFile(this.file, JSON.stringify({ at: Date.now(), ...message }) + '\n', { mode: 0o600 });
  }
}
export class MemoryPromoMailer implements PromoMailer {
  readonly kind = 'memory';
  readonly sent: PromoMailMessage[] = [];
  failNext = false;
  async send(message: PromoMailMessage) {
    if (this.failNext) { this.failNext = false; throw new Error('Simulated mail failure'); }
    this.sent.push(message);
  }
}

/** Production has no promo mail transport until the shared SMTP mailer is in main. */
export function promoMailerFromEnv(env: NodeJS.ProcessEnv = process.env): PromoMailer {
  if (env.NODE_ENV === 'production') return new DisabledPromoMailer();
  const transport = env.PROMO_MAIL_TRANSPORT?.trim();
  if (transport === 'log') return new LogPromoMailer();
  if (transport === 'file' && env.PROMO_MAIL_OUTBOX_FILE?.trim()) return new FilePromoMailer(env.PROMO_MAIL_OUTBOX_FILE.trim());
  return new DisabledPromoMailer();
}

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const usd = (cents: number) => (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const spinNominal = (units: string) => (Number(BigInt(units) / 10000n) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 });
const day = (at: number) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'long', timeStyle: 'short' }).format(at);

/** Plain conditions shown in the letter and in the club. */
export function promoConditions(p: PromoMessage['promo']): string[] {
  const lines: string[] = [];
  if (p.freeSpinCount) lines.push(`${p.freeSpinCount} бесплатных вращений по ${spinNominal(p.freeSpinStakeUnits!)} USDT в Royal Coins или Royal Fruits.`);
  if (p.bonusPercent) lines.push(`Бонус ${p.bonusPercent}% к депозиту, не больше ${usd(p.maxBonusCents!)} USDT.`);
  if (p.type !== 'freespin_instant') {
    lines.push(`Пополни тестовый баланс${p.minDepositCents ? ` минимум на ${usd(p.minDepositCents)} USDT` : ''} в течение ${p.depositWindowHours} ч после ввода кода.`);
    if (p.maxDepositCents !== null) lines.push(`Бонус считается от депозита до ${usd(p.maxDepositCents)} USDT.`);
  } else lines.push('Депозит не нужен.');
  lines.push('Выигрыш сразу поступает на баланс, отыгрывать не нужно.');
  lines.push(`Ввести код можно до ${day(p.validUntil)} по Москве. Код действует один раз и только в твоём аккаунте.`);
  return lines;
}

export function promoEmail(message: PromoMessage, clubUrl: string): PromoMailMessage {
  const p = message.promo, conditions = promoConditions(p), greeting = message.name ? `${message.name}, привет!` : 'Привет!';
  const text = [greeting, '', `${p.title}`, ...(p.description ? [p.description] : []), '', `Твой промокод: ${p.code}`, '',
    'Как использовать: открой клуб, нажми «Тестовый баланс» или «Мои награды» и введи код.', '', ...conditions.map(c => '• ' + c), '',
    `Клуб: ${clubUrl}`, '', 'Если ты не хочешь получать письма с промокодами, ответь на это письмо словом «Отписаться».'].filter(l => l !== undefined).join('\n');
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;color:#1d1b22">
<p>${escape(greeting)}</p><h2 style="margin:16px 0 4px">${escape(p.title)}</h2>${p.description ? `<p>${escape(p.description)}</p>` : ''}
<p style="margin:20px 0 6px">Твой промокод:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:2px;background:#f4efe3;border-radius:8px;padding:12px 16px;display:inline-block;margin:0">${escape(p.code)}</p>
<p>Открой клуб, нажми «Тестовый баланс» или «Мои награды» и введи код.</p>
<ul>${conditions.map(c => `<li>${escape(c)}</li>`).join('')}</ul>
<p><a href="${escape(clubUrl)}">Открыть клуб</a></p>
<p style="color:#77727f;font-size:12px">Если ты не хочешь получать письма с промокодами, ответь на это письмо словом «Отписаться».</p></div>`;
  return { to: message.email, subject: `Промокод ${p.code}: ${PROMO_TYPE_NAMES[p.type].toLowerCase()}`, text, html };
}

/** Sends pending letters. A disabled mailer leaves every instance untouched. */
export async function sendPromoMail(store: PromoStore, mailer: PromoMailer, clubUrl: string) {
  if (mailer.kind === 'disabled') return { sent: 0, failed: 0 };
  let sent = 0, failed = 0;
  for (const message of await store.pendingMessages()) {
    if (!await store.claimMessage(message.promo.id)) continue;
    if (!message.email) { await store.markSendFailed(message.promo.id, 'У игрока нет почты'); failed++; continue; }
    try { await mailer.send(promoEmail(message, clubUrl)); }
    catch (error) { await store.markSendFailed(message.promo.id, (error as Error).message || 'Почта не приняла письмо'); failed++; continue; }
    if (await store.markSent(message.promo.id)) sent++;
  }
  return { sent, failed };
}

/** One non-overlapping background loop: deposits first, then expiry, then letters. */
export function startPromoWorker(store: PromoStore, mailer: PromoMailer, clubUrl: string, intervalMs = 5000) {
  let running: Promise<unknown> | undefined;
  const tick = () => {
    if (running) return;
    running = (async () => {
      for (const [name, step] of [['deposits', () => store.processDeposits()], ['expiry', () => store.expire()],
        ['mail', () => sendPromoMail(store, mailer, clubUrl)]] as const) {
        try { await step(); } catch (error) { console.warn(JSON.stringify({ event: 'promo-worker-failed', step: name, error: (error as Error).message })); }
      }
    })().finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, intervalMs); timer.unref();
  return () => clearInterval(timer);
}
