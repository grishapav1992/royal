import '../i18n/mailEn';
import { t, translateMessage } from '../i18n/index';
import { AuthRequestError } from '../network/AccountClient';

/** `dialog` keeps the club dialog markup; `entry` is the entry page card. */
export type LoginFormOptions = { variant?: 'dialog' | 'entry'; submitLabel?: string; /** Markup between the address and the button. */ extra?: string };

/** One field: the code comes to this address whether or not it has an account. */
export function loginFormMarkup({ variant = 'dialog', submitLabel = 'Продолжить', extra = '' }: LoginFormOptions = {}) {
  return `
    <form id="login-form" data-login-variant="${variant}">
      <label for="email">${t('Почта')}</label>
      <input id="email" type="email" name="email" maxlength="254" autocomplete="email" placeholder="you@example.com" required>${extra}
      <button id="login-button" class="primary-button" type="submit">${t(submitLabel)}</button>
    </form>`;
}

export function bindLoginForm(host: HTMLElement, login: (email: string) => void) {
  const form = host.querySelector<HTMLFormElement>('#login-form')!;
  const email = form.querySelector<HTMLInputElement>('#email')!;
  const submit = form.querySelector<HTMLButtonElement>('#login-button')!;
  const feedback = host.querySelector<HTMLParagraphElement>('#join-error')!;
  const label = submit.textContent!;

  /** Shows a message under the form. */
  const notify = (message: string, success = false) => {
    feedback.textContent = message;
    feedback.dataset.loginFeedback = success ? 'success' : 'error';
    feedback.hidden = false;
  };
  const setBusy = (busy: boolean) => {
    submit.disabled = busy;
    email.readOnly = busy;
    submit.textContent = busy ? t('Отправляем код…') : label;
  };
  const showFailure = (error: unknown) => notify(error instanceof AuthRequestError ? translateMessage(error.message) : t('Не удалось подключиться. Попробуй ещё раз.'));
  email.addEventListener('input', () => { feedback.hidden = true; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!submit.disabled) login(email.value.trim());
  });
  return { form, email, setBusy, showFailure, notify };
}
