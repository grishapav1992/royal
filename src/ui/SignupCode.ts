import { t, tr, translateMessage } from '../i18n/index';
import { AuthRequestError } from '../network/AccountClient';
import './password-recovery.css';

export const needsSignupCode = (error: unknown): error is AuthRequestError =>
  error instanceof AuthRequestError && (error.code === 'signup_code_required' || error.code === 'signup_code_kept');

export type SignupCodeOptions = {
  email: string;
  /** Seconds until another letter may be requested. */
  resendIn: number;
  /** Repeats the sign-in with the code, or without one to ask for a new letter. */
  signIn: (code?: string) => Promise<void>;
  back: () => void;
};

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** The code step of a new account: the account is created only after the digits from the letter. */
export function mountSignupCode(host: HTMLElement, { email, resendIn, signIn, back }: SignupCodeOptions) {
  host.innerHTML = `
    <div class="entry-recovery signup-code">
      <button type="button" class="entry-back"><span aria-hidden="true">←</span>${t('Изменить почту')}</button>
      <h2 id="signup-code-title">${t('Подтверди почту')}</h2>
      <p class="entry-login-hint" role="status"></p>
      <form id="signup-code-form" novalidate>
        <label for="signup-code">${t('Код из письма')}</label>
        <input id="signup-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="000000" aria-describedby="signup-code-hint" required>
        <span id="signup-code-hint" class="entry-field-hint">${t('6 цифр из письма. Код действует 10 минут.')}</span>
        <button type="submit" class="entry-primary recovery-primary">${t('Создать аккаунт')}</button>
      </form>
      <div class="entry-resend">
        <span class="entry-resend-timer" aria-live="off"></span>
        <button type="button" id="signup-code-send">${t('Запросить новый код')}</button>
      </div>
      <p class="recovery-error" role="alert" hidden></p>
    </div>`;
  const root = host.querySelector<HTMLElement>('.signup-code')!;
  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  const error = root.querySelector<HTMLElement>('.recovery-error')!;
  const form = root.querySelector<HTMLFormElement>('#signup-code-form')!;
  const code = root.querySelector<HTMLInputElement>('#signup-code')!;
  const submit = form.querySelector<HTMLButtonElement>('button')!;
  const send = root.querySelector<HTMLButtonElement>('#signup-code-send')!;
  const timer = root.querySelector<HTMLElement>('.entry-resend-timer')!;
  const backButton = root.querySelector<HTMLButtonElement>('.entry-back')!;
  let busy = false;
  let resendAt = 0;
  let tick: number | undefined;

  const stop = () => { window.clearInterval(tick); tick = undefined; };
  const refresh = () => {
    if (!root.isConnected) { stop(); return; }
    const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
    submit.disabled = backButton.disabled = busy;
    code.readOnly = busy;
    send.disabled = busy || left > 0;
    timer.textContent = left > 0 ? tr`Новый код через ${clock(left)}` : '';
    if (!left) stop();
  };
  const wait = (seconds: number) => {
    resendAt = Date.now() + seconds * 1000;
    stop();
    tick = window.setInterval(refresh, 1000);
    refresh();
  };
  const showError = (message: string) => { error.textContent = message; error.hidden = false; };
  const run = async (value?: string) => {
    if (busy) return;
    busy = true;
    error.hidden = true;
    root.setAttribute('aria-busy', 'true');
    refresh();
    try { await signIn(value); }
    catch (failure) {
      if (value === undefined && needsSignupCode(failure)) {
        wait(failure.retryIn);
        // Without a new letter the digits already typed may be the right ones.
        const kept = failure.code === 'signup_code_kept';
        if (!kept) code.value = '';
        status.textContent = kept ? translateMessage(failure.message) : tr`Код отправлен на ${email}. Проверь и папку «Спам».`;
        code.focus();
        return;
      }
      if (value === undefined && failure instanceof AuthRequestError && failure.retryIn > 0) wait(failure.retryIn);
      if (failure instanceof AuthRequestError && failure.code === 'signup_code_invalid') code.select();
      showError(failure instanceof AuthRequestError ? translateMessage(failure.message) : t('Не удалось подключиться. Попробуй ещё раз.'));
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      refresh();
    }
  };

  code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.value)) { showError(t('Введи 6 цифр из письма.')); code.focus(); return; }
    void run(code.value);
  });
  send.addEventListener('click', () => void run());
  backButton.addEventListener('click', () => { if (!busy) { stop(); back(); } });
  status.textContent = tr`Код отправлен на ${email}. Проверь и папку «Спам».`;
  wait(resendIn);
  code.focus({ preventScroll: true });
}

/** The same step over the club sign-in dialog. */
export function showSignupCode({ signIn, back, ...options }: SignupCodeOptions) {
  const dialog = document.createElement('dialog');
  dialog.className = 'password-recovery';
  dialog.setAttribute('aria-labelledby', 'signup-code-title');
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => { if (dialog.querySelector('[aria-busy]')) event.preventDefault(); });
  dialog.addEventListener('close', () => { dialog.remove(); back(); }, { once: true });
  dialog.showModal();
  mountSignupCode(dialog, { ...options, back: () => dialog.close(),
    signIn: async code => { await signIn(code); dialog.close(); } });
}
