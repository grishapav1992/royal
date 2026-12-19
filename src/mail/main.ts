import '../i18n/mailEn';
import { language, t, translateMessage } from '../i18n/index';
import { AuthRequestError } from '../network/AccountClient';
import { confirmMail, unsubscribeMail } from '../network/MailClient';
import './page.css';

const actions = {
  confirm: { title: 'Подтвердить почту', text: 'Нажми кнопку, и мы будем присылать промокоды и новости клуба.', done: 'Почта подтверждена. Спасибо!', run: confirmMail },
  unsubscribe: { title: 'Отписаться от писем', text: 'Нажми кнопку, и промокоды с новостями больше не придут.', done: 'Готово, больше не пишем. Вернуть письма можно в настройках игрока.', run: unsubscribeMail },
};
const [, name, token] = /^#(confirm|unsubscribe)=([a-f0-9]{64})$/.exec(location.hash) ?? [];
const action = name ? actions[name as keyof typeof actions] : undefined;
// The address must not keep a working token in the history or in a screenshot.
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
document.documentElement.lang = language;
document.title = t('Письма клуба') + ' • ' + t('Рояль');

const app = document.querySelector<HTMLElement>('#mail-app')!;
app.innerHTML = `<a class="page-brand" href="/">♛ ${t('РОЯЛЬ')}</a><section class="page-card">
  <h1>${t(action?.title ?? 'Подписка на письма')}</h1>
  <p id="mail-text" role="status">${t(action?.text ?? 'Ссылка неполная. Открой её из письма ещё раз.')}</p>
  ${action ? `<button type="button" id="mail-action">${t(action.title)}</button>` : ''}
  <p id="mail-error" role="alert" hidden></p><p><a href="/">${t('Открыть клуб «Рояль»')}</a></p></section>`;
const button = app.querySelector<HTMLButtonElement>('#mail-action');
button?.addEventListener('click', async () => {
  const error = app.querySelector<HTMLElement>('#mail-error')!;
  button.disabled = true; error.hidden = true;
  try {
    await action!.run(token);
    app.querySelector('#mail-text')!.textContent = t(action!.done);
    button.remove();
  } catch (reason) {
    error.textContent = reason instanceof AuthRequestError ? translateMessage(reason.message) : t('Не удалось подключиться. Попробуй ещё раз.');
    error.hidden = false; button.disabled = false;
  }
});
