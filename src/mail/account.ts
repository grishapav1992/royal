import '../i18n/entryModesEn';
import { t, translateMessage } from '../i18n/index';
import { clearInvitation, invitationMessage } from '../network/PromoInvitation';
import { AuthRequestError, requestAuth, requestPasswordRecovery } from '../network/AccountClient';

/** An email preview must never consume the link. Only an explicit submission sends the token. */
export function showAccountLink(app: HTMLElement, action: 'signup' | 'reset', token: string) {
  const signup = action === 'signup';
  app.innerHTML = `<a class="page-brand" href="/">♛ ${t('РОЯЛЬ')}</a>
    <section class="page-card">
      <h1>${t(signup ? 'Подтверждение почты' : 'Восстановление пароля')}</h1>
      <p role="status">${t(signup
        ? 'Укажи почту, на которую пришло письмо. Для входа будет использоваться пароль, который ты задашь здесь.'
        : 'Укажи почту, на которую пришло письмо, и задай новый пароль. После смены пароля нужно будет войти заново.')}</p>
      <form class="account-link" method="post">
        <label for="email">${t('Почта')}</label>
        <input id="email" type="email" autocomplete="username" maxlength="254" required>
        <label for="password">${t('Новый пароль')}</label>
        <input id="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" aria-describedby="hint" required>
        <small id="hint">${t('От 8 символов, с прописной и строчной буквами, цифрой и спецсимволом.')}</small>
        <label for="repeat">${t('Повтори новый пароль')}</label>
        <input id="repeat" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
        <button type="submit">${t(signup ? 'Подтвердить почту и создать аккаунт' : 'Сохранить новый пароль')}</button>
      </form>
      <p role="alert" hidden></p>
      <a href="/">${t('Открыть клуб «Рояль»')}</a>
    </section>`;
  const form = app.querySelector('form')!;
  const button = form.querySelector('button')!;
  const email = form.querySelector<HTMLInputElement>('#email')!;
  const password = form.querySelector<HTMLInputElement>('#password')!;
  const repeat = form.querySelector<HTMLInputElement>('#repeat')!;
  const error = app.querySelector<HTMLElement>('[role=alert]')!;
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    error.hidden = true;
    if (password.value !== repeat.value) {
      error.textContent = t('Пароли не совпадают.');
      error.hidden = false;
      repeat.focus();
      return;
    }
    button.disabled = true;
    const credentials = { email: email.value.trim(), password: password.value };
    try {
      let notice = '';
      if (signup) {
        const { reward } = await requestAuth('/signup/confirm', { ...credentials, token });
        if (reward !== undefined) {
          notice = ' ' + invitationMessage(reward);
          clearInvitation();
        }
      } else await requestPasswordRecovery('/reset', { ...credentials, resetToken: token });
      form.reset();
      form.remove();
      app.querySelector('[role=status]')!.textContent = t(signup
        ? 'Почта подтверждена. Аккаунт создан.' : 'Пароль изменён. Войди с новым паролем.') + notice;
      app.querySelector<HTMLAnchorElement>('.page-card a')!.focus();
    } catch (reason) {
      error.textContent = reason instanceof AuthRequestError ? translateMessage(reason.message) : t('Не удалось подключиться. Попробуй ещё раз.');
      error.hidden = false;
      button.disabled = false;
    }
  };
}
