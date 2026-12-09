import { t, translateMessage } from '../i18n/index';
import { AuthRequestError, requestAuth } from '../network/AccountClient';
import type { Account } from '../../server/accounts';
import {
  entryModeCopy, entryOptionsMarkup, installPreviewMotion, isCatalogOnlyDevice, isEntryMode, linkedEntryMode, renderEntryPage, type EntryMode,
} from './EntryModes';
import { mountEntryRecovery } from './EntryRecovery';
import { bindLoginForm, loginFormMarkup } from './LoginForm';

function failureText(error: unknown) {
  return error instanceof AuthRequestError
    ? translateMessage(error.message)
    : t('Не удалось подключиться. Попробуй ещё раз.');
}

const signInLabels: Record<EntryMode, string> = { casino: 'Войти и открыть игры', club: 'Войти в клуб' };
const continueLabels: Record<EntryMode, string> = { casino: 'Открыть игры', club: 'Открыть клуб' };

/**
 * The entry card: the mode tiles and the sign-in panel side by side, one screen.
 * The session is checked as the card opens. With a session a tile opens its mode at once;
 * without one a tile only selects the mode and the form signs in to it.
 * Resolves with the mode to open once a session exists.
 * A phone shows only the sign-in panel and always opens the game catalogue.
 */
export function openEntry(): Promise<EntryMode> {
  const catalogOnly = isCatalogOnlyDevice();
  let selected: EntryMode = catalogOnly ? 'casino' : linkedEntryMode() ?? 'casino';
  let account: Account | null | undefined;
  let launchWhenReady = false;
  let emailDraft = '';

  const app = renderEntryPage(`
    <section class="entry-card" id="join-dialog" data-mode="${selected}" data-state="checking"${catalogOnly ? ' data-catalog-only=""' : ''} aria-labelledby="${catalogOnly ? 'join-title' : 'entry-title'}">
      ${catalogOnly ? '' : `<div class="entry-choice">
        <div class="entry-choice-head">
          <h1 id="entry-title">${t('Как будешь играть?')}</h1>
          <span class="entry-choice-note">${t('Режим можно сменить в шапке')}</span>
        </div>
        ${entryOptionsMarkup(selected)}
        <p class="entry-choice-description" aria-hidden="true"></p>
      </div>`}
      <div class="entry-panel entry-login" aria-live="polite"></div>
    </section>`);
  const card = app.querySelector<HTMLElement>('.entry-card')!;
  const panel = card.querySelector<HTMLElement>('.entry-panel')!;
  const tiles = Array.from(card.querySelectorAll<HTMLButtonElement>('[data-entry-mode]'));
  const choiceDescription = card.querySelector<HTMLElement>('.entry-choice-description');
  const stopPreviewMotion = catalogOnly ? () => {} : installPreviewMotion(app);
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
      if (choiceDescription) choiceDescription.textContent = t(entryModeCopy[mode].description);
      setModeLabel(mode);
    };
    const show = (state: 'checking' | 'login' | 'returning' | 'recovery' | 'error', markup: string) => {
      card.dataset.state = state;
      setModeLabel = () => {};
      panel.innerHTML = markup;
    };

    const showChecking = () => show('checking', `<p class="entry-status" role="status">${t('Проверяем вход…')}</p>`);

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
        <p class="entry-login-hint">${t(catalogOnly ? 'Вход уже выполнен.' : 'Вход уже выполнен. Выбери режим и продолжай.')}</p>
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
      go.onclick = () => finish(selected);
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
          const { account: signedIn } = await requestAuth('/login', credentials);
          if (!signedIn) throw new AuthRequestError(401, 'Не получилось войти. Попробуй ещё раз.');
          password.value = '';
          account = signedIn;
          finish(selected);
        } catch (error) {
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
        account = (await requestAuth('/me')).account;
      } catch (error) {
        if (!(error instanceof AuthRequestError && error.status === 401)) { showError(error); return; }
        account = null;
      }
      if (account && launchWhenReady) { finish(selected); return; }
      launchWhenReady = false;
      if (account) showReturning(account);
      else showLogin();
    };

    for (const tile of tiles) {
      tile.onclick = () => {
        const mode = tile.dataset.entryMode;
        if (!isEntryMode(mode)) return;
        select(mode);
        // With a session the tile opens its mode, as it did on the separate choice screen.
        if (account) finish(mode);
        else if (account === undefined) launchWhenReady = true;
      };
    }
    select(selected);
    void checkSession();
  });
}
