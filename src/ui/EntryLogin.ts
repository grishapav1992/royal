import { t, translateMessage } from '../i18n/index';
import { AuthRequestError, confirmAdult, requestAuth } from '../network/AccountClient';
import type { Account } from '../../server/accounts';
import {
  entryModeCopy, entryOptionsMarkup, installPreviewMotion, isEntryMode, linkedEntryMode, renderEntryPage, type EntryMode,
} from './EntryModes';
import { mountEntryRecovery } from './EntryRecovery';
import { bindLoginForm, loginFormMarkup } from './LoginForm';
import { letterLanguage, mountSignupCode, needsSignupCode } from './SignupCode';

function failureText(error: unknown) {
  return error instanceof AuthRequestError
    ? translateMessage(error.message)
    : t('Не удалось подключиться. Попробуй ещё раз.');
}

const signInLabels: Record<EntryMode, string> = { casino: 'Войти и открыть игры', club: 'Войти в клуб' };
const continueLabels: Record<EntryMode, string> = { casino: 'Открыть игры', club: 'Открыть клуб' };

/**
 * The entry card: the mode tiles and the sign-in panel side by side, one screen.
 * Tiles select a mode. The player opens it by signing in or continuing an existing session.
 */
export function openEntry(): Promise<EntryMode> {
  let selected: EntryMode = linkedEntryMode() ?? 'casino';
  let account: Account | null | undefined;
  // The account's own 18+ statement; without it the club asks before opening.
  let adult = false;
  let emailDraft = '';

  const app = renderEntryPage(`
    <section class="entry-card" id="join-dialog" data-mode="${selected}" data-state="checking" aria-labelledby="entry-title">
      <div class="entry-choice">
        <div class="entry-choice-head">
          <h1 id="entry-title">${t('Как будешь играть?')}</h1>
          <span class="entry-choice-note">${t('Режим можно сменить в шапке')}</span>
        </div>
        ${entryOptionsMarkup(selected)}
        <p class="entry-choice-description" aria-hidden="true"></p>
      </div>
      <div class="entry-panel entry-login" aria-live="polite"></div>
    </section>`);
  const card = app.querySelector<HTMLElement>('.entry-card')!;
  const panel = card.querySelector<HTMLElement>('.entry-panel')!;
  const tiles = Array.from(card.querySelectorAll<HTMLButtonElement>('[data-entry-mode]'));
  const choiceDescription = card.querySelector<HTMLElement>('.entry-choice-description')!;
  const stopPreviewMotion = installPreviewMotion(app);
  let setModeLabel = (_mode: EntryMode) => {};

  return new Promise<EntryMode>(resolve => {
    const finish = (mode: EntryMode) => {
      stopPreviewMotion();
      for (const tile of tiles) tile.disabled = true;
      card.setAttribute('aria-busy', 'true');
      resolve(mode);
    };
    const select = (mode: EntryMode) => {
      selected = mode;
      card.dataset.mode = mode;
      for (const tile of tiles) tile.setAttribute('aria-pressed', String(tile.dataset.entryMode === mode));
      choiceDescription.textContent = t(entryModeCopy[mode].description);
      setModeLabel(mode);
    };
    const show = (state: 'checking' | 'login' | 'returning' | 'recovery' | 'signup-code' | 'error' | 'age', markup: string) => {
      card.dataset.state = state;
      setModeLabel = () => {};
      panel.innerHTML = markup;
    };

    const showChecking = () => show('checking', `<p class="entry-status" role="status">${t('Проверяем вход…')}</p>`);

    /** Opens the chosen mode, first asking once whether the player is 18 or older. */
    const proceed = () => { if (adult) finish(selected); else showAge(); };

    const showAge = () => {
      show('age', `
        <h2 id="join-title">${t('Тебе есть 18 лет?')}</h2>
        <p class="entry-login-hint">${t('Рояль только для взрослых. Подтверди, что тебе исполнилось 18 лет.')}</p>
        <button type="button" class="entry-primary" id="entry-adult-yes">${t('Да, мне есть 18')}</button>
        <p id="join-error" role="alert" hidden></p>
        <button type="button" class="entry-switch-account" id="entry-adult-no">${t('Нет, мне меньше 18')}</button>`);
      const yes = panel.querySelector<HTMLButtonElement>('#entry-adult-yes')!;
      const no = panel.querySelector<HTMLButtonElement>('#entry-adult-no')!;
      const feedback = panel.querySelector<HTMLElement>('#join-error')!;
      yes.onclick = async () => {
        yes.disabled = no.disabled = true;
        try {
          await confirmAdult();
          adult = true;
          finish(selected);
        } catch (error) {
          feedback.textContent = failureText(error);
          feedback.hidden = false;
          yes.disabled = no.disabled = false;
        }
      };
      no.onclick = async () => {
        yes.disabled = no.disabled = true;
        try { await requestAuth('/logout', {}); } catch { /* The session ends on the server's own schedule. */ }
        account = null;
        adult = false;
        emailDraft = '';
        showLogin(t('Рояль только для тех, кому исполнилось 18 лет.'));
      };
      yes.focus({ preventScroll: true });
    };

    const showError = (error: unknown) => {
      show('error', `
        <h2 id="join-title">${t('Проверка входа')}</h2>
        <p class="entry-login-hint" role="alert"></p>
        <button type="button" class="entry-primary entry-login-retry">${t('Повторить')}</button>`);
      panel.querySelector<HTMLElement>('[role="alert"]')!.textContent = failureText(error);
      const retry = panel.querySelector<HTMLButtonElement>('.entry-login-retry')!;
      retry.onclick = () => void checkSession();
      retry.focus({ preventScroll: true });
    };

    const showReturning = (current: Account) => {
      show('returning', `
        <h2 id="join-title">${t('С возвращением')}</h2>
        <p class="entry-login-hint">${t('Вход уже выполнен. Выбери режим и продолжай.')}</p>
        <div class="entry-account">
          <span class="entry-account-mark" aria-hidden="true"></span>
          <span class="entry-account-text"><strong></strong><span></span></span>
        </div>
        <button type="button" class="entry-primary" id="entry-continue"></button>
        <p id="join-error" role="alert" hidden></p>
        <button type="button" class="entry-switch-account">${t('Войти в другой аккаунт')}</button>`);
      const name = current.name || current.email;
      panel.querySelector('.entry-account-mark')!.textContent = [...name.trim()][0]?.toUpperCase() ?? '';
      panel.querySelector('.entry-account-text strong')!.textContent = name;
      panel.querySelector('.entry-account-text span')!.textContent = current.email;
      const go = panel.querySelector<HTMLButtonElement>('#entry-continue')!;
      setModeLabel = mode => { go.textContent = t(continueLabels[mode]); };
      setModeLabel(selected);
      go.onclick = () => proceed();
      const other = panel.querySelector<HTMLButtonElement>('.entry-switch-account')!;
      other.onclick = async () => {
        other.disabled = go.disabled = true;
        try {
          await requestAuth('/logout', {});
          account = null;
          emailDraft = '';
          showLogin();
        } catch (error) {
          const feedback = panel.querySelector<HTMLElement>('#join-error')!;
          feedback.textContent = failureText(error);
          feedback.hidden = false;
          other.disabled = go.disabled = false;
        }
      };
    };

    const signIn = async (credentials: { email: string; password: string; code?: string }) => {
      const { account: signedIn, adult: confirmed } = await requestAuth('/login', { ...credentials, language: letterLanguage() });
      if (!signedIn) throw new AuthRequestError(401, 'Не получилось войти. Попробуй ещё раз.');
      account = signedIn;
      adult = confirmed;
      proceed();
    };

    /** A new address: the server has sent a code and creates the account only with it. */
    const showSignupCode = (credentials: { email: string; password: string }, resendIn: number) => {
      const email = credentials.email.trim();
      emailDraft = email;
      show('signup-code', '');
      mountSignupCode(panel, { email, resendIn, back: () => showLogin(),
        signIn: code => signIn(code === undefined ? credentials : { ...credentials, code }) });
    };

    const showLogin = (notice?: string) => {
      show('login', `
        <div class="entry-login-form" id="login-step">
          <h2 id="join-title">${t('Вход в Рояль')}</h2>
          <p class="entry-login-hint">${t('Почта и пароль. Если почта новая, аккаунт создастся сам.')}</p>
          ${loginFormMarkup({ variant: 'entry', submitLabel: signInLabels[selected] })}
          <p id="join-error" role="alert" hidden></p>
        </div>`);
      const { form, email, password, setBusy, showFailure, setSubmitLabel, notify } = bindLoginForm(panel, async credentials => {
        setBusy(true);
        form.setAttribute('aria-busy', 'true');
        panel.querySelector<HTMLElement>('#join-error')!.hidden = true;
        try {
          await signIn(credentials);
        } catch (error) {
          if (needsSignupCode(error)) { showSignupCode(credentials, error.retryIn); return; }
          showFailure(error);
        } finally {
          form.removeAttribute('aria-busy');
          setBusy(false);
        }
      }, {
        onRecover: address => {
          emailDraft = address;
          if (!address || !email.checkValidity()) {
            notify(t('Укажи почту, и мы пришлём на неё код.'));
            email.focus();
            return;
          }
          showRecovery(address);
        },
      });
      email.value = emailDraft;
      email.addEventListener('input', () => { emailDraft = email.value; });
      setModeLabel = mode => setSubmitLabel(t(signInLabels[mode]));
      if (notice) {
        notify(notice, true);
        password.focus({ preventScroll: true });
      } else (emailDraft ? password : email).focus({ preventScroll: true });
    };

    const showRecovery = (address: string) => {
      show('recovery', '');
      mountEntryRecovery(panel, address, {
        saved: () => showLogin(t('Пароль изменён. Войди с новым паролем.')),
        back: () => showLogin(),
      });
    };

    const checkSession = async () => {
      showChecking();
      try {
        ({ account, adult } = await requestAuth('/me'));
      } catch (error) {
        if (!(error instanceof AuthRequestError && error.status === 401)) { showError(error); return; }
        account = null;
      }
      if (account) showReturning(account);
      else showLogin();
    };

    for (const tile of tiles) {
      tile.onclick = () => {
        const mode = tile.dataset.entryMode;
        if (!isEntryMode(mode)) return;
        // A tile only chooses the mode; the panel button opens it, with or without a session.
        select(mode);
      };
    }
    select(selected);
    void checkSession();
  });
}
