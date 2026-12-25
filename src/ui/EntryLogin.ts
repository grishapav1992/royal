import '../i18n/mailEn';
import { bindPlayerName, playerNameField } from './PlayerNameField';
import { t, tr, translateMessage } from '../i18n/index';
import { AuthRequestError, confirmAdult, requestAuth } from '../network/AccountClient';
import { promoAnswer, promoFormatHint, redeemPromoSurely } from '../network/PromoCode';
import { normalizePromoCode, type PromoRedeemResult } from '../shared/promoContract';
import { requestRewards } from './rewardsRequest';
import { activateInvitation, clearInvitation, invitationMessage, keepInvitation, readInvitation, type InvitationAnswer } from '../network/PromoInvitation';
import type { Account } from '../../server/accounts';
import {
  entryModeCopy, entryOptionsMarkup, installPreviewMotion, isEntryMode, linkedEntryMode, renderEntryPage, type EntryMode,
} from './EntryModes';
import { bindLoginForm, loginFormMarkup } from './LoginForm';
import { mountEmailCode, needsEmailCode } from './EmailCode';
import { loadMailSubscription, setMailSubscription } from '../network/MailClient';
import type { MailSubscription } from '../shared/mailContract';

function failureText(error: unknown) {
  return error instanceof AuthRequestError
    ? translateMessage(error.message)
    : t('Не удалось подключиться. Попробуй ещё раз.');
}

const signInLabels: Record<EntryMode, string> = { casino: 'Войти и открыть игры', club: 'Войти в клуб' };
const continueLabels: Record<EntryMode, string> = { casino: 'Открыть игры', club: 'Открыть клуб' };

const promoInput = '<input id="entry-promo" name="promo-code" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false">';
const promoMarkup = () => `
      <button type="button" class="entry-promo-open">${t('Есть промокод?')}</button>
      <div class="entry-promo-field" hidden><label for="entry-promo">${t('Промокод')}</label>${promoInput}</div>`;

/**
 * The entry card: the mode tiles and the sign-in panel side by side, one screen.
 * Tiles select a mode. The player opens it by signing in or continuing an existing session.
 */
export function openEntry(): Promise<EntryMode> {
  let invitation = readInvitation();
  let selected: EntryMode = linkedEntryMode() ?? 'casino';
  let account: Account | null | undefined;
  // The account's own 18+ statement; without it the club asks before opening.
  let adult = false;
  let emailDraft = '';
  // The word from a letter, typed before the sign-in and applied right after it.
  let promoDraft = '';
  // Asked for as soon as the account is known, so the next step does not wait for it.
  let letters: Promise<MailSubscription | undefined> = Promise.resolve(undefined);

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
      window.removeEventListener('hashchange', onInvitation);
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
    const show = (state: 'checking' | 'login' | 'returning' | 'promo' | 'email-code' | 'error' | 'age' | 'name' | 'letters', markup: string) => {
      card.dataset.state = state;
      setModeLabel = () => {};
      panel.innerHTML = markup;
    };

    const showChecking = () => show('checking', `<p class="entry-status" role="status">${t('Проверяем вход…')}</p>`);

    /** Opens the chosen mode. The age is asked once; a name the club had to change and the letters are separate questions after it. */
    const proceed = async () => {
      if (!adult) { showAge(); return; }
      if (account?.nameReview) { showNameReview(account); return; }
      const mail = await letters;
      if (mail?.available && mail.state === 'none') showLetters(mail);
      else finish(selected);
    };

    const showNameReview = (current: Account) => {
      show('name', `
        <h2 id="join-title">${t('Выбери игровое имя')}</h2>
        <p class="entry-login-hint">${t('Теперь имена в клубе уникальны. Прежнее имя недоступно. Оставь предложенное или введи своё.')}</p>
        <form id="review-name-form">
          <label for="review-name">${t('Игровое имя')}</label>${playerNameField('review-name')}
          <p id="join-error" role="alert" hidden></p>
          <button type="submit" class="entry-primary">${t('Сохранить и продолжить')}</button>
        </form>`);
      const form = panel.querySelector<HTMLFormElement>('#review-name-form')!;
      const error = form.querySelector<HTMLElement>('#join-error')!;
      const field = bindPlayerName(form, 'review-name', error);
      field.reset(current.name);
      const save = form.querySelector('button')!;
      form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled) return;
        error.hidden = true;
        try {
          const name = field.read();
          save.disabled = true;
          account = (await requestAuth('/profile', { name })).account;
          if (!account) return showLogin();
          await proceed();
        } catch (reason) {
          if (reason instanceof AuthRequestError && reason.status === 401) return showLogin();
          error.textContent = reason instanceof Error && !save.disabled ? reason.message : failureText(reason);
          error.hidden = false;
          save.disabled = false;
        }
      };
    };

    /** After the answer about letters. A failure never holds back the game, but the player is told about it. */
    const answerLetters = async (subscribe: boolean, address: string) => {
      let failure = '';
      try { await setMailSubscription(subscribe, 'entry'); } catch (error) { failure = failureText(error); }
      if (!subscribe) { finish(selected); return; }
      show('letters', `
        <h2 id="join-title">${t(failure ? 'Письма клуба' : 'Проверь почту')}</h2>
        <p class="entry-login-hint" role="status"></p>
        <button type="button" class="entry-primary" id="entry-letters-done">${t('Понятно, играть')}</button>`);
      panel.querySelector('[role="status"]')!.textContent = failure
        || tr`Мы отправили письмо на ${address}. Нажми в нём «Подтвердить почту», иначе письма приходить не будут.`;
      const done = panel.querySelector<HTMLButtonElement>('#entry-letters-done')!;
      done.onclick = () => finish(selected);
      done.focus({ preventScroll: true });
    };

    const showLetters = (mail: MailSubscription) => {
      show('letters', `
        <h2 id="join-title">${t('Присылать тебе промокоды и новости?')}</h2>
        <p class="entry-login-hint"></p>
        <div class="entry-letters">
          <button type="button" id="entry-letters-yes">${t('Да, хочу')}</button>
          <button type="button" id="entry-letters-no">${t('Нет, спасибо')}</button>
        </div>`);
      panel.querySelector('.entry-login-hint')!.textContent = tr`Письма клуба на ${mail.email}. Играть можно и без них, отписаться можно в любой момент.`;
      const yes = panel.querySelector<HTMLButtonElement>('#entry-letters-yes')!, no = panel.querySelector<HTMLButtonElement>('#entry-letters-no')!;
      const answer = (subscribe: boolean) => { yes.disabled = no.disabled = true; void answerLetters(subscribe, mail.email); };
      yes.onclick = () => answer(true);
      no.onclick = () => answer(false);
      panel.querySelector<HTMLElement>('#join-title')!.tabIndex = -1;
      panel.querySelector<HTMLElement>('#join-title')!.focus({ preventScroll: true });
    };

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
          await proceed();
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

    const spendMarkup = () => `
        <button type="button" class="entry-primary" id="entry-spend">${t('Потратить фриспины')}</button>
        <button type="button" class="entry-secondary" id="entry-continue"></button>`;
    /** One way on at a time: a session that is being closed must not open the club, and the other way round. */
    const lockPanel = (locked: boolean) => { panel.querySelectorAll('button').forEach(button => { button.disabled = locked; }); };
    /** The ways on from a signed-in panel: into the chosen mode, or there with the rewards open. */
    const bindContinue = (label?: string) => {
      const go = panel.querySelector<HTMLButtonElement>('#entry-continue')!, spend = panel.querySelector<HTMLButtonElement>('#entry-spend');
      setModeLabel = mode => { go.textContent = t(label ?? continueLabels[mode]); };
      setModeLabel(selected);
      const leave = () => { lockPanel(true); void proceed(); };
      go.onclick = leave;
      if (spend) spend.onclick = () => { requestRewards(); leave(); };
    };

    const showPromoApplied = (result: PromoRedeemResult) => {
      const spins = result.outcome === 'rewarded' && !!result.promo.freeSpinCount;
      show('promo', `
        <h2 id="join-title" tabindex="-1"></h2>
        <p class="entry-login-hint" role="status"></p>
        ${spins ? spendMarkup() : '<button type="button" class="entry-primary" id="entry-continue"></button>'}`);
      panel.querySelector('#join-title')!.textContent = tr`Промокод ${result.promo.code} применён`;
      panel.querySelector('[role="status"]')!.textContent = promoAnswer(result);
      bindContinue();
      panel.querySelector<HTMLElement>('#join-title')!.focus({ preventScroll: true });
    };

    /** The sign-in is done whatever happens to the code: a mistake is corrected here or left for later. */
    const showPromoRefused = (current: Account, code: string, reason: string) => {
      show('promo', `
        <h2 id="join-title">${t('Промокод не применён')}</h2>
        <p class="entry-login-hint">${t('Вход выполнен. Проверь код или продолжи без него.')}</p>
        <form id="entry-promo-form" novalidate>
          <label for="entry-promo">${t('Промокод')}</label>${promoInput}
          <p id="join-error" role="alert"></p>
          <button type="submit" class="entry-primary">${t('Применить')}</button>
          <button type="button" class="entry-secondary" id="entry-continue"></button>
        </form>`);
      const form = panel.querySelector<HTMLFormElement>('#entry-promo-form')!;
      const input = form.querySelector<HTMLInputElement>('#entry-promo')!, feedback = form.querySelector<HTMLElement>('#join-error')!;
      const apply = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
      bindContinue('Продолжить без промокода');
      input.value = code;
      feedback.textContent = reason;
      input.oninput = () => { feedback.hidden = true; };
      form.onsubmit = async event => {
        event.preventDefault();
        if (apply.disabled) return;
        const word = normalizePromoCode(input.value);
        if (!word) { feedback.textContent = promoFormatHint(); feedback.hidden = false; input.focus(); return; }
        lockPanel(true);
        input.readOnly = true;
        await applyPromo(current, word);
      };
      input.focus({ preventScroll: true });
      input.select();
    };

    const applyPromo = async (current: Account, code: string) => {
      try {
        const result = await redeemPromoSurely(current.id, code);
        promoDraft = '';
        showPromoApplied(result);
      } catch (error) { showPromoRefused(current, code, (error as Error).message); }
    };

    const showReturning = (current: Account, answer?: InvitationAnswer) => {
      show('returning', `
        <h2 id="join-title">${t('С возвращением')}</h2>
        <p class="entry-login-hint">${t('Вход уже выполнен. Выбери режим и продолжай.')}</p>
        <div class="entry-account">
          <span class="entry-account-mark" aria-hidden="true"></span>
          <span class="entry-account-text"><strong></strong><span></span></span>
        </div>
        ${typeof answer === 'object' && answer.spins ? spendMarkup() : `<button type="button" class="entry-primary" id="entry-continue"></button>`}
        <p id="join-error" role="alert" hidden></p>
        <button type="button" class="entry-switch-account">${t('Войти в другой аккаунт')}</button>`);
      const name = current.name || current.email;
      panel.querySelector('.entry-account-mark')!.textContent = [...name.trim()][0]?.toUpperCase() ?? '';
      panel.querySelector('.entry-account-text strong')!.textContent = name;
      panel.querySelector('.entry-account-text span')!.textContent = current.email;
      bindContinue();
      if (answer) {
        panel.querySelector('.entry-login-hint')!.textContent = invitationMessage(answer);
        // After a refusal the link still works on this page for another account, but a reload does not try it again.
        if (answer !== 'later') clearInvitation();
        else if (invitation) keepInvitation(invitation);
        if (typeof answer === 'object') invitation = undefined;
      }
      const other = panel.querySelector<HTMLButtonElement>('.entry-switch-account')!;
      other.onclick = async () => {
        lockPanel(true);
        try {
          await requestAuth('/logout', {});
          account = null;
          emailDraft = '';
          showLogin();
        } catch (error) {
          const feedback = panel.querySelector<HTMLElement>('#join-error')!;
          feedback.textContent = failureText(error);
          feedback.hidden = false;
          lockPanel(false);
        }
      };
    };

    const signIn = async (email: string, code?: string) => {
      const { account: signedIn, adult: confirmed, reward } = await requestAuth('/login', { email, code, invitation });
      if (!signedIn) throw new AuthRequestError(401, 'Не получилось войти. Попробуй ещё раз.');
      account = signedIn;
      adult = confirmed;
      letters = loadMailSubscription();
      if (invitation) showReturning(signedIn, reward === undefined ? 'later' : reward ?? 'refused');
      else if (normalizePromoCode(promoDraft)) await applyPromo(signedIn, normalizePromoCode(promoDraft)!);
      else await proceed();
    };

    /** The server has sent a code to the address and opens the session only with it. */
    const showEmailCode = (email: string, resendIn: number) => {
      show('email-code', '');
      mountEmailCode(panel, { email, resendIn, submitLabel: signInLabels[selected], signIn: code => signIn(email, code), back: () => showLogin() });
      const submit = panel.querySelector<HTMLButtonElement>('#email-code-form button')!;
      setModeLabel = mode => { submit.textContent = t(signInLabels[mode]); };
    };

    const showLogin = (notice?: string) => {
      show('login', `
        <div class="entry-login-form" id="login-step">
          <h2 id="join-title">${t('Вход в Рояль')}</h2>
          <p class="entry-login-hint">${t(invitation ? 'Введи почту из приглашения. После подтверждения фриспины появятся в «Моих наградах».' : 'Введи почту. Мы пришлём код для входа или регистрации.')}</p>
          ${loginFormMarkup({ variant: 'entry', submitLabel: 'Получить код', extra: invitation ? '' : promoMarkup() })}
          <p id="join-error" role="alert" hidden></p>
        </div>`);
      const promo = panel.querySelector<HTMLInputElement>('#entry-promo');
      const { form, email, setBusy, showFailure, notify } = bindLoginForm(panel, async address => {
        // A word that no code can have is corrected before the letter is sent.
        if (promo && promoDraft.trim() && !normalizePromoCode(promoDraft)) { notify(promoFormatHint()); promo.focus(); return; }
        emailDraft = address;
        setBusy(true);
        form.setAttribute('aria-busy', 'true');
        panel.querySelector<HTMLElement>('#join-error')!.hidden = true;
        try {
          await signIn(address);
        } catch (error) {
          if (needsEmailCode(error)) showEmailCode(address, error.retryIn);
          else showFailure(error);
        } finally {
          form.removeAttribute('aria-busy');
          setBusy(false);
        }
      });
      email.value = emailDraft;
      email.addEventListener('input', () => { emailDraft = email.value; });
      if (promo) {
        const open = panel.querySelector<HTMLButtonElement>('.entry-promo-open')!, field = panel.querySelector<HTMLElement>('.entry-promo-field')!;
        const reveal = () => { open.hidden = true; field.hidden = false; };
        promo.value = promoDraft;
        if (promoDraft) reveal();
        open.onclick = () => { reveal(); promo.focus(); };
        promo.oninput = () => { promoDraft = promo.value; panel.querySelector<HTMLElement>('#join-error')!.hidden = true; };
      }
      if (notice) notify(notice, true);
      email.focus({ preventScroll: true });
    };

    const checkSession = async () => {
      showChecking();
      try {
        ({ account, adult } = await requestAuth('/me'));
      } catch (error) {
        if (!(error instanceof AuthRequestError && error.status === 401)) { showError(error); return; }
        account = null;
      }
      if (account) {
        letters = loadMailSubscription();
        showReturning(account, invitation ? await activateInvitation(account.id, invitation) : undefined);
      }
      else showLogin();
    };

    const onInvitation = () => {
      if (!card.isConnected || !location.hash.startsWith('#promo=')) return;
      invitation = readInvitation();
      if (invitation) void checkSession();
    };
    window.addEventListener('hashchange', onInvitation);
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
