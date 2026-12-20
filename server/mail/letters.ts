import { confirmPageUrl, escapeHtml, type MailMessage } from './transport';

/** The only letter sent before the address is confirmed: no promo code, no advertising. */
export function confirmationEmail(to: string, site: string, token: string): MailMessage {
  const url = confirmPageUrl(site, token);
  const text = ['Привет!', '', 'Ты попросил присылать промокоды и новости клуба «Рояль» на эту почту.',
    'Подтверди, что адрес твой:', url, '', 'Ссылка действует 48 часов.', '',
    'Если это был не ты, ничего не делай: без подтверждения писем не будет.'].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;color:#1d1b22">
<p>Привет!</p><p>Ты попросил присылать промокоды и новости клуба «Рояль» на эту почту. Подтверди, что адрес твой.</p>
<p style="margin:24px 0"><a href="${escapeHtml(url)}" style="background:#241f34;color:#fff;border-radius:8px;padding:12px 20px;text-decoration:none">Подтвердить почту</a></p>
<p>Ссылка действует 48 часов.</p>
<p style="color:#77727f;font-size:12px">Если это был не ты, ничего не делай: без подтверждения писем не будет.</p></div>`;
  return { to, subject: 'Подтверди почту для писем клуба «Рояль»', text, html };
}
