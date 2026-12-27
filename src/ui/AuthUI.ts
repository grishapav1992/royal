import '../i18n/takeoverEn';
import { bindPlayerName, playerNameField } from './PlayerNameField';
import { translateMessage } from '../i18n/index';
import { isUserMessage, t as translateText, installLanguageSwitcher } from '../i18n/index';
import { gameAudio } from '../game/GameAudio';
import {forgetSession} from '../network/sessionRecovery';
import { LOBBY_PLACE_HELD, LOBBY_PLACE_IN_MATCH } from '../shared/lobbyConnection';
import { AuthRequestError, requestAuth } from '../network/AccountClient';
import { CharacterSelector } from './CharacterSelector';
import { bindLoginForm, loginFormMarkup } from './LoginForm';
import { createMailSettings } from './MailSettings';
import { needsEmailCode, showEmailCode } from './EmailCode';
import { SkinStudioUI } from './SkinStudioUI';
import type { Account } from '../../server/accounts';
import type { PlayerControls } from './PlayerControls';

export class AuthUI {
  readonly dialog = document.createElement('dialog');
  readonly error: HTMLParagraphElement;
  private currentAccount: Account | null = null;
  get account() { return this.currentAccount; }
  set account(value: Account | null) {
    if (this.currentAccount?.id !== value?.id) {
      document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(dialog => {
        if (dialog !== this.dialog) dialog.close();
      });
    }
    this.currentAccount = value;
    window.dispatchEvent(new CustomEvent('royal-account', { detail: value?.id ?? null }));
  }
  private entrySelector = new CharacterSelector('entry');
  private settingsSelector = new CharacterSelector('settings');
  private busy = false;
  private loginForm: ReturnType<typeof bindLoginForm>;
  private inRoom = false;
  /** This account holds its place elsewhere: the entry button closes that place and enters here. */
  private takeover = false;
  private logoutButton = document.createElement('button');
  private renameButton = document.createElement('button');
  private entryName: ReturnType<typeof bindPlayerName>;
  private nameDialog = document.createElement('dialog');
  private mailSettings = createMailSettings();
  constructor(private scene: PlayerControls, private enter: (takeover: boolean) => Promise<void>, private leave: () => void) {
    this.dialog.id = 'join-dialog'; this.dialog.className = 'join-dialog auth-dialog';
    this.dialog.setAttribute('aria-labelledby', 'join-title');
    this.dialog.innerHTML = translateText(`
      <span class="eyebrow">РОЯЛЬ / ТВОЁ МЕСТО В КЛУБЕ</span>
      <h2 id="join-title">Твой вход в клуб</h2>
      <section id="login-step">
        <p class="auth-description">Введи почту. Мы пришлём код для входа или регистрации.</p>
        ${loginFormMarkup()}
      </section>
      <section id="character-step" hidden>
        <p class="auth-description">Выбери готового персонажа. Позже его можно сменить в настройках.</p>
        <div class="account-badge"><strong id="account-name"></strong><span id="account-email"></span></div>
        <label for="game-name">Игровое имя</label>${playerNameField('game-name')}
        <div id="character-selection"></div>
        <div class="character-selection-actions"><button id="join-button" class="primary-button" type="button" disabled>Войти в зал</button>
        <button id="switch-account" class="text-button" type="button">Другой аккаунт</button></div>
      </section>
      <section id="connection-step" hidden>
        <p class="auth-description">Входим в зал с сохранённым персонажем.</p>
        <button id="retry-entry" class="primary-button" type="button">Войти в зал</button>
        <button id="connection-logout" class="text-button" type="button">Другой аккаунт</button>
      </section>
      <p id="join-error" role="alert" hidden></p>
      <button id="new-room" class="text-button" type="button" hidden>Войти в другой зал</button>`);
    installLanguageSwitcher(this.dialog);
    document.body.append(this.dialog);
    this.nameDialog.id = 'name-dialog'; this.nameDialog.className = 'join-dialog auth-dialog';
    this.nameDialog.setAttribute('aria-labelledby','name-title');
    this.nameDialog.innerHTML = translateText(`<span class="eyebrow">РОЯЛЬ / ТВОЙ ПРОФИЛЬ</span><h2 id="name-title">Настройки игрока</h2><form id="name-form"><label for="new-game-name">Новое игровое имя</label>${playerNameField('new-game-name')}<p class="auth-description">Твой персонаж</p><div id="settings-character-selection"></div><p id="name-error" role="alert" hidden></p><div class="character-selection-actions"><button class="primary-button" type="submit">Сохранить настройки</button><button id="cancel-name" class="text-button" type="button">Отмена</button></div></form>`);
    this.nameDialog.querySelector('h2')!.after(gameAudio.createSettings());
    this.nameDialog.append(this.mailSettings.element);
    installLanguageSwitcher(this.nameDialog);
    document.body.append(this.nameDialog);
    const profileName = bindPlayerName(this.nameDialog, 'new-game-name', this.nameDialog.querySelector('#name-error')!);
    this.nameDialog.querySelector('#cancel-name')!.addEventListener('click', () => this.nameDialog.close());
    this.nameDialog.addEventListener('close', () => { if (this.inRoom) scene.setLocked(Boolean(document.querySelector('dialog[open]'))); });
    this.nameDialog.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault(); void this.perform(async () => {
        const name = profileName.read();
        const skin = this.settingsSelector.value;
        const result = this.settingsSelector.hasSelection && skin !== null
          ? await this.api('/character', { skin, name })
          : await this.api('/profile', { name });
        this.account = result.account;
        document.querySelector('.profile-name')!.firstChild!.textContent = this.account!.name;
        this.nameDialog.close();
      });
    });
    this.error = this.dialog.querySelector<HTMLParagraphElement>('#join-error')!;
    this.entryName = bindPlayerName(this.dialog, 'game-name', this.error);
    this.dialog.querySelector('#character-selection')!.append(this.entrySelector.element);
    this.nameDialog.querySelector('#settings-character-selection')!.append(this.settingsSelector.element);
    this.dialog.addEventListener('cancel', event => event.preventDefault());
    this.dialog.addEventListener('close', () => { scene.setLocked(false); });
    this.loginForm = bindLoginForm(this.dialog, email => {
      void this.perform(async () => {
        const signIn = async (code?: string) => {
          this.account = (await this.api('/login', { email, code })).account;
        };
        try { await signIn(); }
        catch (error) {
          if (!needsEmailCode(error)) { this.loginForm.showFailure(error); return; }
          showEmailCode({ email, resendIn: error.retryIn, signIn,
            back: () => { if (this.account) void this.perform(() => this.continueEntry()); } });
          return;
        }
        await this.continueEntry();
      });
    });
    this.dialog.querySelector('#join-button')!.addEventListener('click', () => { void this.perform(async () => {
      const name = this.entryName.read();
      const skin = this.entrySelector.value;
      if (skin === null) throw new Error(translateText('Выбери персонажа из списка.'));
      const result = await this.api('/character', { skin, name }); this.account = result.account;
      await this.enterRoom();
    }); });
    this.dialog.querySelector('#new-room')!.addEventListener('click', () => {
      if (this.busy) return;
      forgetSession();
      const url = new URL(location.href); url.searchParams.delete('room'); history.replaceState(null,'',url);
      this.error.hidden = true; this.dialog.querySelector<HTMLElement>('#new-room')!.hidden = true;
      void this.perform(() => this.continueEntry());
    });
    this.dialog.querySelector('#retry-entry')!.addEventListener('click', () => void this.perform(() => this.continueEntry()));
    this.dialog.querySelector('#connection-logout')!.addEventListener('click', () => void this.logout());
    this.dialog.querySelector('#switch-account')!.addEventListener('click', () => void this.logout());
    this.logoutButton.type = 'button'; this.logoutButton.id = 'logout-button'; this.logoutButton.className = 'logout-button'; this.logoutButton.textContent = translateText('Выйти'); this.logoutButton.hidden = true;
    this.logoutButton.addEventListener('click', () => void this.logout()); document.querySelector('.profile')!.append(this.logoutButton);
    this.renameButton.type = 'button'; this.renameButton.id = 'player-settings-button'; this.renameButton.className = 'logout-button'; this.renameButton.textContent = translateText('Настройки'); this.renameButton.setAttribute('aria-label',translateText('Настройки игрока')); this.renameButton.hidden = true;
    this.renameButton.addEventListener('click', () => {
      if (!this.account || this.dialog.open || this.nameDialog.open) return;
      profileName.reset(this.account.name);
      this.settingsSelector.value = this.account.appearance ? null : this.account.skin; this.renderSelection();
      this.nameDialog.querySelector<HTMLElement>('#name-error')!.hidden = true;
      void this.mailSettings.refresh();
      scene.setLocked(true); this.nameDialog.showModal(); this.nameDialog.querySelector<HTMLElement>('#sound-enabled')!.focus();
    });
    this.logoutButton.before(this.renameButton);
    new SkinStudioUI(scene, () => this.account, async () => {
      const result = await this.api('/me'); this.account = result.account;
    });
    scene.setLocked(true); this.dialog.showModal();
    this.showConnection();
    void this.perform(async () => { const result = await this.api('/me'); this.account = result.account; await this.continueEntry(); });
  }
  private async api(path: string, body?: object) {
    try {
      return await requestAuth(path, body);
    } catch (error) {
      if (error instanceof AuthRequestError && error.status === 401 && path !== '/login') {
        this.account = null;
        this.showLogin();
        this.error.textContent = translateMessage(error.message);
        this.error.hidden = false;
      }
      throw error;
    }
  }
  private async perform(action: () => Promise<void>) {
    if (this.busy) return;
    const errorElement = this.nameDialog.open ? this.nameDialog.querySelector<HTMLParagraphElement>('#name-error')! : this.error;
    this.busy = true; delete errorElement.dataset.loginFeedback; errorElement.hidden = true; this.renderSelection();
    try { await action(); } catch (error) {
      const message = error instanceof Error ? error.message : '';
      errorElement.textContent = isUserMessage(message) ? translateMessage(message) : translateText('Не удалось подключиться. Проверь интернет или попробуй другой зал.');
      errorElement.hidden = false;
      this.dialog.querySelector<HTMLElement>('#new-room')!.hidden = this.takeover || !this.account || !new URL(location.href).searchParams.has('room');
    } finally { this.busy = false; this.renderSelection(); }
  }
  private renderSelection() {
    this.entrySelector.setBusy(this.busy); this.settingsSelector.setBusy(this.busy);
    this.dialog.querySelector<HTMLButtonElement>('#join-button')!.disabled = this.busy;
    this.loginForm.setBusy(this.busy);
    this.dialog.querySelector<HTMLButtonElement>('#switch-account')!.disabled = this.busy;
    for (const id of ['retry-entry', 'connection-logout', 'new-room']) this.dialog.querySelector<HTMLButtonElement>(`#${id}`)!.disabled = this.busy;
    this.dialog.querySelector('#retry-entry')!.textContent = this.busy ? translateText('Подключаемся…') : translateText(this.takeover ? 'Войти здесь' : 'Войти в зал');
    this.logoutButton.disabled = this.busy;
    this.renameButton.disabled = this.busy;
    this.nameDialog.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.disabled = this.busy);
  }
  private async continueEntry() {
    if (!this.account) { this.showLogin(); return; }
    if (this.account.skin === null && this.scene.presentation === 'casino') {
      const result = await this.api('/character', { skin: 0 });
      this.account = result.account;
    }
    if (this.account?.skin === null) { this.showCharacter(); return; }
    this.showConnection();
    await this.enterRoom();
  }
  private async enterRoom() {
    try { await this.enter(this.takeover); }
    catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      this.takeover = code === LOBBY_PLACE_HELD || code === LOBBY_PLACE_IN_MATCH;
      if (this.takeover) this.showConnection('Этот аккаунт уже в зале на другом устройстве или в другой вкладке. Войди здесь, и там вход закроется.');
      if (code === LOBBY_PLACE_HELD) return;
      throw error;
    }
    this.takeover = false;
    this.inRoom = true;
    this.logoutButton.hidden = false; this.renameButton.hidden = false;
  }
  private showConnection(text = 'Входим в зал с сохранённым персонажем.') {
    this.dialog.querySelector('#connection-step .auth-description')!.textContent = translateText(text);
    this.dialog.querySelector('#join-title')!.textContent = translateText('Вход в зал');
    this.dialog.querySelector<HTMLElement>('#login-step')!.hidden = true;
    this.dialog.querySelector<HTMLElement>('#character-step')!.hidden = true;
    this.dialog.querySelector<HTMLElement>('#connection-step')!.hidden = false;
  }
  private showCharacter() {
    if (!this.account) return;
    this.entrySelector.value = this.account.skin ?? 0;
    this.dialog.querySelector('#join-title')!.textContent = translateText('Выбери персонажа');
    this.dialog.querySelector<HTMLElement>('#login-step')!.hidden = true;
    this.dialog.querySelector<HTMLElement>('#character-step')!.hidden = false;
    this.dialog.querySelector<HTMLElement>('#connection-step')!.hidden = true;
    this.dialog.querySelector('#account-name')!.textContent = this.account.name;
    this.entryName.reset(this.account.name);
    this.dialog.querySelector('#account-email')!.textContent = this.account.email;
    this.logoutButton.hidden = false; this.renameButton.hidden = false; this.renderSelection();
  }
  private showLogin() {
    this.inRoom = false; this.takeover = false;
    this.logoutButton.hidden = true; this.renameButton.hidden = true; this.nameDialog.close();
    this.dialog.querySelector('#join-title')!.textContent = translateText('Твой вход в клуб');
    this.dialog.querySelector<HTMLElement>('#login-step')!.hidden = false;
    this.dialog.querySelector<HTMLElement>('#character-step')!.hidden = true;
    this.dialog.querySelector<HTMLElement>('#connection-step')!.hidden = true;
    this.dialog.querySelector<HTMLElement>('#new-room')!.hidden = true;
    document.querySelector('.profile-name')!.firstChild!.textContent = translateText('Гость');
    if (!this.dialog.open) this.dialog.showModal(); this.scene.setLocked(true);
  }
  private async logout() {
    await this.perform(async () => {
      await this.api('/logout',{});
      const url = new URL(location.href); url.searchParams.delete('room'); history.replaceState(null,'',url);
      this.leave(); this.account = null;
      location.reload();
    });
  }
  showRejoin(takenOver = false) {
    this.inRoom = false; this.takeover = takenOver; this.nameDialog.close();
    void this.perform(async () => {
      const result = await this.api('/me'); this.account = result.account;
      if (this.account?.skin != null) this.showConnection(takenOver ? 'Вход в зал открыт на другом устройстве или в другой вкладке. Войди здесь, и там вход закроется.' : undefined); else if (this.account) this.showCharacter(); else this.showLogin();
      if (!this.dialog.open) this.dialog.showModal(); this.scene.setLocked(true);
      this.error.textContent = translateText('Связь с залом прервалась. Войди снова.'); this.error.hidden = takenOver;
    });
  }
}
