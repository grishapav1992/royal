import { t, tr, translateMessage } from '../i18n/index';
import { AuthRequestError, requestPasswordRecovery } from '../network/AccountClient';
import { checkPasswordRules, passwordRulesMarkup } from './LoginForm';

const RESEND_SECONDS = 60;

const failureText = (failure: unknown) => failure instanceof AuthRequestError
  ? translateMessage(failure.message)
  : t('Не удалось подключиться. Попробуй ещё раз.');

/**
 * The server chooses a reset link or the existing two-step code flow.
 * It uses the same recovery API as the club dialog. `saved` returns to sign-in once the
 * password is changed; `back` returns without changing it.
 */
export function mountEntryRecovery(host: HTMLElement, email: string, { saved, back }: { saved: () => void; back: () => void }) {
  host.innerHTML = `
    <div class="entry-recovery" aria-labelledby="recovery-title">
      <button type="button" class="entry-back"><span aria-hidden="true">←</span>${t('Ко входу')}</button>
      <h2 id="recovery-title">${t('Восстановление пароля')}</h2>
      <div class="entry-steps" aria-hidden="true" hidden><span data-step="1"></span><span data-step="2"></span></div>
      <p class="entry-step-label"></p>
      <p class="entry-login-hint" id="recovery-address"></p>
      <form id="recovery-code-form" hidden novalidate>
        <label for="recovery-code">${t('Код из письма')}</label>
        <input id="recovery-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="000000" aria-describedby="recovery-code-hint" required>
        <span id="recovery-code-hint" class="entry-field-hint">${t('6 цифр из письма. Код действует 10 минут.')}</span>
        <button type="submit" class="entry-primary">${t('Подтвердить код')}</button>
      </form>
      <div class="entry-resend">
        <span class="entry-resend-timer" aria-live="off"></span>
        <button type="button" id="recovery-send">${t('Отправить письмо ещё раз')}</button>
      </div>
      <form id="recovery-password-form" hidden novalidate>
        <label for="recovery-password">${t('Новый пароль')}</label>
        <input id="recovery-password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" aria-describedby="recovery-password-rules" required>
        <div id="recovery-password-rules" class="login-password-rules">${passwordRulesMarkup()}</div>
        <label for="recovery-confirmation">${t('Повтори новый пароль')}</label>
        <input id="recovery-confirmation" name="password-confirmation" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
        <button type="submit" class="entry-primary">${t('Сохранить новый пароль')}</button>
      </form>
      <p class="recovery-error" role="alert" hidden></p>
    </div>`;
  const root = host.querySelector<HTMLElement>('.entry-recovery')!;
  const address = root.querySelector<HTMLParagraphElement>('#recovery-address')!;
  const stepLabel = root.querySelector<HTMLParagraphElement>('.entry-step-label')!;
  const error = root.querySelector<HTMLParagraphElement>('.recovery-error')!;
  const codeForm = root.querySelector<HTMLFormElement>('#recovery-code-form')!;
  const passwordForm = root.querySelector<HTMLFormElement>('#recovery-password-form')!;
  const code = root.querySelector<HTMLInputElement>('#recovery-code')!;
  const password = root.querySelector<HTMLInputElement>('#recovery-password')!;
  const confirmation = root.querySelector<HTMLInputElement>('#recovery-confirmation')!;
  const rules = root.querySelector<HTMLElement>('#recovery-password-rules')!;
  const send = root.querySelector<HTMLButtonElement>('#recovery-send')!;
  const timer = root.querySelector<HTMLElement>('.entry-resend-timer')!;
  const backButton = root.querySelector<HTMLButtonElement>('.entry-back')!;
  let byLink = false;
  let resetToken = '';
  let busy = false;
  let resendAt = 0;
  let tick: number | undefined;

  const setStep = (step: 1 | 2) => {
    root.dataset.step = String(step);
    stepLabel.textContent = step === 1 ? t('Шаг 1 из 2: код из письма') : t('Шаг 2 из 2: новый пароль');
  };
  const showError = (message: string) => { error.textContent = message; error.hidden = false; };
  const renderTimer = () => {
    const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
    send.disabled = busy || left > 0;
    const time = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    timer.textContent = left > 0 ? (byLink ? tr`Новое письмо через ${time}` : tr`Новый код через ${time}`) : '';
    if (!left) { window.clearInterval(tick); tick = undefined; }
  };
  const startTimer = (seconds: number) => {
    resendAt = Date.now() + seconds * 1000;
    window.clearInterval(tick);
    tick = window.setInterval(renderTimer, 1000);
    renderTimer();
  };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    error.hidden = true;
    root.setAttribute('aria-busy', 'true');
    const buttons = Array.from(root.querySelectorAll('button'));
    buttons.forEach(button => { button.disabled = true; });
    try { await action(); }
    catch (failure) {
      if (failure instanceof AuthRequestError && failure.retryIn > 0) startTimer(failure.retryIn);
      showError(failureText(failure));
    } finally {
      busy = false;
      buttons.forEach(button => { button.disabled = false; });
      root.removeAttribute('aria-busy');
      renderTimer();
    }
  };
  const stop = () => { window.clearInterval(tick); resetToken = ''; };

  const requestLetter = () => run(async () => {
    const result = await requestPasswordRecovery('/request', { email });
    if (result.delivery === 'link') {
      byLink = true;
      address.textContent = tr`Если аккаунт есть, на ${email} придёт ссылка для смены пароля. Она действует 10 минут. Проверь и папку «Спам».`;
      send.textContent = t('Отправить письмо ещё раз');
      backButton.focus();
      startTimer(RESEND_SECONDS);
      return;
    }
    send.textContent = t('Запросить новый код');
    codeForm.append(resend);
    codeForm.hidden = false;
    root.querySelector<HTMLElement>('.entry-steps')!.hidden = false;
    setStep(1);
    address.textContent = tr`Если аккаунт есть, код отправлен на ${email}. Проверь и папку «Спам».`;
    startTimer(RESEND_SECONDS);
    code.focus();
  });

  send.addEventListener('click', () => void requestLetter());
  code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
  codeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.value)) { showError(t('Введи 6 цифр из письма.')); code.focus(); return; }
    void run(async () => {
      const result = await requestPasswordRecovery('/verify', { email, code: code.value });
      if (!result.resetToken) throw new Error('Missing password reset token');
      resetToken = result.resetToken;
      window.clearInterval(tick);
      codeForm.hidden = true;
      passwordForm.hidden = false;
      address.textContent = t('Код подтверждён. Придумай новый пароль.');
      setStep(2);
      password.focus();
    });
  });
  password.addEventListener('input', () => checkPasswordRules(rules, password.value));
  passwordForm.addEventListener('submit', event => {
    event.preventDefault();
    if (password.value !== confirmation.value) { showError(t('Пароли не совпадают.')); confirmation.focus(); return; }
    void run(async () => {
      try { await requestPasswordRecovery('/reset', { email, resetToken, password: password.value }); }
      catch (failure) {
        if (failure instanceof AuthRequestError && failure.code === 'reset_expired') {
          passwordForm.reset();
          checkPasswordRules(rules, '');
          passwordForm.hidden = true;
          codeForm.hidden = false;
          code.value = '';
          setStep(1);
        }
        throw failure;
      }
      stop();
      saved();
    });
  });
  backButton.addEventListener('click', () => { if (!busy) { stop(); back(); } });

  const resend = root.querySelector<HTMLElement>('.entry-resend')!;
  address.textContent = t('Запрашиваем письмо…');
  void requestLetter();
}
