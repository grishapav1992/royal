import { PROMO_TYPE_NAMES } from '../../src/shared/promoContract';
import { escapeHtml as escape, unsubscribeHeaders, unsubscribePageUrl, type Mailer, type MailMessage } from '../mail/transport';
import { MailRejectedError } from '../mail/unione';
import type { PromoMessage, PromoStore } from './store';

/** Records that a person left the letters at the mail service, so the club stops writing to them too. */
export type LeftLetters = (unsubscribeToken: string) => Promise<unknown>;

const usd = (cents: number) => (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const spinNominal = (units: string) => (Number(BigInt(units) / 10000n) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 });
const day = (at: number) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'long', timeStyle: 'short' }).format(at);

/** Plain conditions shown in the letter and in the club. */
export function promoConditions(p: PromoMessage['promo']): string[] {
  const lines: string[] = [];
  if (p.freeSpinCount) lines.push(`${p.freeSpinCount} бесплатных вращений по ${spinNominal(p.freeSpinStakeUnits!)} USDT в Royal Coins или Royal Fruits.`);
  if (p.bonusPercent) lines.push(`Бонус ${p.bonusPercent}% к депозиту, не больше ${usd(p.maxBonusCents!)} USDT.`);
  if (p.type !== 'freespin_instant') {
    lines.push(`Пополни игровой баланс${p.minDepositCents ? ` минимум на ${usd(p.minDepositCents)} USDT` : ''} в течение ${p.depositWindowHours} ч после ввода кода.`);
    if (p.maxDepositCents !== null) lines.push(`Бонус считается от депозита до ${usd(p.maxDepositCents)} USDT.`);
  } else lines.push('Депозит не нужен.');
  lines.push('Выигрыш сразу поступает на баланс, отыгрывать не нужно.');
  lines.push(`Ввести код можно до ${day(p.validUntil)} по Москве. Код действует один раз и только в твоём аккаунте.`);
  return lines;
}

export function promoEmail(message: PromoMessage, clubUrl: string): MailMessage {
  const unsubscribe = unsubscribePageUrl(clubUrl, message.unsubscribeToken);
  const p = message.promo, conditions = promoConditions(p), greeting = message.name ? `${message.name}, привет!` : 'Привет!';
  const text = [greeting, '', `${p.title}`, ...(p.description ? [p.description] : []), '', `Твой промокод: ${p.code}`, '',
    'Как использовать: открой клуб, нажми «Игровой баланс» или «Мои награды» и введи код.', '', ...conditions.map(c => '• ' + c), '',
    `Клуб: ${clubUrl}`, '', 'Ты получил это письмо, потому что подписался на промокоды и новости клуба «Рояль».', `Отписаться: ${unsubscribe}`].filter(l => l !== undefined).join('\n');
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;color:#1d1b22">
<p>${escape(greeting)}</p><h2 style="margin:16px 0 4px">${escape(p.title)}</h2>${p.description ? `<p>${escape(p.description)}</p>` : ''}
<p style="margin:20px 0 6px">Твой промокод:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:2px;background:#f4efe3;border-radius:8px;padding:12px 16px;display:inline-block;margin:0">${escape(p.code)}</p>
<p>Открой клуб, нажми «Игровой баланс» или «Мои награды» и введи код.</p>
<ul>${conditions.map(c => `<li>${escape(c)}</li>`).join('')}</ul>
<p><a href="${escape(clubUrl)}">Открыть клуб</a></p>
<p style="color:#77727f;font-size:12px">Ты получил это письмо, потому что подписался на промокоды и новости клуба «Рояль». <a href="${escape(unsubscribe)}" style="color:#77727f">Отписаться</a></p></div>`;
  return { to: message.email, subject: `Промокод ${p.code}: ${PROMO_TYPE_NAMES[p.type].toLowerCase()}`, text, html,
    headers: unsubscribeHeaders(clubUrl, message.unsubscribeToken) };
}

/** Sends pending letters. A disabled mailer leaves every instance untouched. */
export async function sendPromoMail(store: PromoStore, mailer: Mailer, clubUrl: string, left?: LeftLetters) {
  if (mailer.kind === 'disabled') return { sent: 0, failed: 0 };
  let sent = 0, failed = 0;
  for (const message of await store.pendingMessages()) {
    if (!await store.claimMessage(message.promo.id)) continue;
    try { await mailer.send(promoEmail(message, clubUrl)); }
    catch (error) {
      await store.markSendFailed(message.promo.id, (error as Error).message || 'Почта не приняла письмо'); failed++;
      if (error instanceof MailRejectedError && error.left) await left?.(message.unsubscribeToken);
      continue;
    }
    if (await store.markSent(message.promo.id)) sent++;
  }
  return { sent, failed };
}

/** One non-overlapping background loop: deposits first, then expiry, then letters. */
export function startPromoWorker(store: PromoStore, mailer: Mailer, clubUrl: string, left?: LeftLetters, intervalMs = 5000) {
  let running: Promise<unknown> | undefined;
  const tick = () => {
    if (running) return;
    running = (async () => {
      for (const [name, step] of [['deposits', () => store.processDeposits()], ['expiry', () => store.expire()],
        ['mail', () => sendPromoMail(store, mailer, clubUrl, left)]] as const) {
        try { await step(); } catch (error) { console.warn(JSON.stringify({ event: 'promo-worker-failed', step: name, error: (error as Error).message })); }
      }
    })().finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, intervalMs); timer.unref();
  return () => clearInterval(timer);
}
