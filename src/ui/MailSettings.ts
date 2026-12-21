import '../i18n/mailEn';
import { t, tr, translateMessage } from '../i18n/index';
import { AuthRequestError } from '../network/AccountClient';
import { loadMailSubscription, setMailSubscription } from '../network/MailClient';
import { MAIL_CONSENT_TEXT, type MailSubscription } from '../shared/mailContract';
import './mail-settings.css';

/** The letters switch in player settings. It stays hidden while the club has no mail service. */
export function createMailSettings() {
  const element = document.createElement('section');
  element.className = 'mail-settings'; element.hidden = true; element.setAttribute('aria-labelledby', 'mail-settings-title');
  element.innerHTML = `<h3 id="mail-settings-title">${t('Письма клуба')}</h3>
    <label class="mail-settings-choice"><input type="checkbox" id="mail-consent"><span>${t(MAIL_CONSENT_TEXT)}</span></label>
    <p class="mail-settings-address"></p>
    <p class="mail-settings-status" role="status"></p>
    <button type="button" class="text-button" id="mail-resend" hidden>${t('Отправить письмо ещё раз')}</button>`;
  const choice = element.querySelector<HTMLInputElement>('#mail-consent')!;
  const status = element.querySelector<HTMLElement>('.mail-settings-status')!;
  const resend = element.querySelector<HTMLButtonElement>('#mail-resend')!;
  let request = 0;
  const show = (value: MailSubscription | undefined) => {
    element.hidden = !value?.available;
    if (!value) return;
    const pending = value.state === 'pending';
    choice.checked = pending || value.state === 'confirmed';
    resend.hidden = !pending;
    element.querySelector('.mail-settings-address')!.textContent = tr`Письмо придёт на ${value.email}. Отписаться можно в любой момент.`;
    status.textContent = pending ? t('Ждём подтверждения. Открой письмо и нажми «Подтвердить почту». Проверь и папку «Спам».')
      : value.state === 'confirmed' ? t('Подписка включена.') : value.state === 'unsubscribed' ? t('Письма отключены.') : '';
  };
  const refresh = async () => {
    const id = ++request, value = await loadMailSubscription();
    if (id === request) show(value);
  };
  const save = async (subscribe: boolean) => {
    const id = ++request;
    choice.disabled = resend.disabled = true; status.textContent = t('Сохраняем…');
    try {
      const value = await setMailSubscription(subscribe, 'settings');
      if (id === request) show(value);
    } catch (error) {
      // The server keeps the real state: show it first, then the reason.
      const value = await loadMailSubscription();
      if (id === request) {
        if (value) show(value); else choice.checked = !subscribe;
        status.textContent = error instanceof AuthRequestError ? translateMessage(error.message) : t('Не удалось подключиться. Попробуй ещё раз.');
      }
    } finally { choice.disabled = resend.disabled = false; }
  };
  choice.addEventListener('change', () => void save(choice.checked));
  resend.addEventListener('click', () => void save(true));
  return { element, refresh };
}
