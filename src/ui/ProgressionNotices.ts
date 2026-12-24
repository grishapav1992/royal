import { language } from '../i18n/index';
import { formatNileUnits } from '../shared/nileWallet';
import { type ProgressionSnapshot } from '../shared/progression';
import type { ProgressionClient } from '../wallet/ProgressionClient';
import { demoWallet } from '../wallet/WalletClient';
import { GAME_ROUND_PRESENTED_EVENT } from './gameReactions';
import './progression-notices.css';

const en = language === 'en';
const levelText = (level: number) => en ? `Level ${level}` : `Уровень ${level}`;
const bannerTime = 1200;
const rewardLock = 'progression-notice';

export class ProgressionNotices {
  private dialog = document.createElement('dialog');
  private banner = document.createElement('div');
  private title = document.createElement('h2');
  private rewards = document.createElement('ul');
  private error = document.createElement('p');
  private useSpins = document.createElement('button');
  private ok = document.createElement('button');
  private account: string | null = null;
  private level?: number;
  private displayedReward?: number;
  private bannerTimer?: ReturnType<typeof setTimeout>;
  private stakesLocked = false;
  private waitingForResult = false;
  private presentationRevision = 0;
  private gameDialog = document.querySelector<HTMLDialogElement>('#mini-dialog');

  constructor(private client: ProgressionClient, private setLocked: (locked: boolean) => void, private openRewards: (level: number) => void) {
    this.banner.className = 'level-up-banner';
    this.banner.setAttribute('popover', 'manual');
    this.banner.setAttribute('role', 'status');
    this.dialog.className = 'level-reward-dialog';
    this.dialog.id = 'level-reward-dialog';
    this.dialog.setAttribute('aria-labelledby', 'level-reward-title');
    this.title.id = 'level-reward-title';
    const summary = document.createElement('p');
    summary.textContent = en ? 'Your rewards are credited. Find them in your profile under My rewards.'
      : 'Награды начислены. Они ждут в профиле, в разделе «Мои награды».';
    this.error.setAttribute('role', 'alert');
    this.useSpins.className = 'primary-button';
    this.useSpins.type = 'button';
    this.useSpins.textContent = en ? 'Use free spins' : 'Использовать спины';
    this.useSpins.onclick = () => { void this.acknowledge(true); };
    this.ok.className = 'level-reward-ok';
    this.ok.type = 'button';
    this.ok.textContent = 'OK';
    this.ok.onclick = () => { void this.acknowledge(); };
    const actions = document.createElement('div');
    actions.className = 'level-reward-actions';
    actions.append(this.useSpins, this.ok);
    this.dialog.append(this.title, summary, this.rewards, this.error, actions);
    document.body.append(this.banner, this.dialog);
    this.dialog.addEventListener('cancel', event => event.preventDefault());
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open) {
        if (!this.bannerTimer) this.lockStakes(false);
        this.setLocked(!!document.querySelector('dialog[open]'));
      }
    });
    client.addEventListener('change', () => this.render());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.hideBanner();
      else this.render();
    });
    document.addEventListener(GAME_ROUND_PRESENTED_EVENT, event => {
      if (!(event.target instanceof Node) || !this.gameDialog?.contains(event.target)) return;
      const revision = this.presentationRevision;
      // The round's final UI can be updated in the same event loop turn.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!this.gameDialog?.open || revision !== this.presentationRevision) return;
        this.waitingForResult = false;
        void client.refresh();
        this.render();
      }));
    });
    demoWallet.addEventListener('change', () => {
      if (this.gameRequestInProgress()) {
        this.waitingForResult = true;
        this.presentationRevision++;
      }
    });
    new MutationObserver(records => {
      const changed = records.filter(({ target }) => target instanceof HTMLDialogElement && target !== this.dialog);
      if (!changed.length) return;
      if (changed.some(({ target }) => target === this.gameDialog)) {
        this.waitingForResult = this.gameRequestInProgress();
        this.presentationRevision++;
      }
      if (this.dialog.open && this.gameDialog?.open && changed.some(({ target, attributeName }) => target === this.gameDialog && attributeName === 'open')) {
        // A game that opened after the notice would cover it while its stakes stay locked.
        this.dialog.close();
        this.dialog.showModal();
        this.focusAction();
      }
      this.render();
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open', 'data-phase', 'data-game'] });
    this.render();
  }

  private gameRequestInProgress() {
    const kind = demoWallet.pending?.kind;
    // The notice's own wallet lock is independent of a game's pending result.
    return !!this.gameDialog?.open && (kind === 'play' || kind === 'spin' ||
      (!this.stakesLocked && demoWallet.hasExternalBusy('progression')));
  }

  private lockStakes(locked: boolean) {
    this.stakesLocked = locked;
    demoWallet.setExternalBusy(rewardLock, locked);
  }

  private render() {
    const { accountId, snapshot } = this.client;
    if (accountId !== this.account) {
      this.account = accountId;
      this.level = this.displayedReward = undefined;
      this.lockStakes(false);
      this.waitingForResult = this.gameRequestInProgress();
      this.presentationRevision++;
      this.disable(false);
      this.error.textContent = '';
      this.hideBanner();
      this.dialog.close();
    }
    const level = this.level ??= this.client.initialPublicLevel ?? snapshot?.level;
    if (!snapshot || level === undefined || document.hidden || document.querySelector('#join-dialog[open]')) return;
    if ((this.gameDialog?.open && this.waitingForResult) || document.querySelector('#pvp-dialog[open][data-phase="playing"]')) return;
    const reward = snapshot.pendingRewardLevels?.[0];
    if (snapshot.level > level && !this.bannerTimer && !this.dialog.open) {
      this.level = snapshot.level;
      if (reward !== undefined) this.lockStakes(true);
      const extras = snapshot.bonusTrack?.earned.filter(b => b.level > level) ?? [];
      this.showBanner(snapshot.level, extras.length, extras.some(b => b.choice === null));
      return;
    }
    if (this.bannerTimer || this.ok.disabled) return;
    if (reward === undefined) {
      this.displayedReward = undefined;
      this.dialog.close();
      this.lockStakes(false);
    } else if (document.querySelector('#progression-dialog[open]')) {
      // The next reward waits until the player closes the rewards they are using.
      this.lockStakes(false);
    } else if (reward !== this.displayedReward || !this.dialog.open) {
      this.showReward(snapshot, reward);
    }
  }

  private showBanner(level: number, extras: number, choice: boolean) {
    this.banner.textContent = `${levelText(level)}!`;
    if (extras) {
      const detail = document.createElement('small');
      detail.textContent = choice ? (en ? 'Choose a pack in My rewards' : 'Выбери пакет в «Моих наградах»')
        : (en ? 'New spins in My rewards' : 'Новые спины в «Моих наградах»');
      this.banner.append(detail);
    }
    // Putting it inside the active dialog also keeps the announcement accessible.
    const open = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
    (open[open.length - 1] ?? document.body).append(this.banner);
    this.banner.showPopover();
    this.bannerTimer = setTimeout(() => {
      this.hideBanner();
      this.render();
    }, bannerTime);
  }

  private hideBanner() {
    clearTimeout(this.bannerTimer);
    this.bannerTimer = undefined;
    if (this.banner.matches(':popover-open')) this.banner.hidePopover();
  }

  private showReward(snapshot: ProgressionSnapshot, level: number) {
    const lines: string[] = [];
    for (const grant of snapshot.grants.filter(grant => grant.level === level)) {
      const amount = formatNileUnits(grant.stakeUnits);
      const stake = snapshot.currency === 'VIRTUAL_USD' ? `$${amount}` : `${amount} ${snapshot.currency}`;
      lines.push(en ? `Free spins: ${grant.count} at ${stake} each.` : `Бесплатные спины: ${grant.count} по ${stake} за спин.`);
    }
    for (const grant of snapshot.skinGrants?.filter(grant => grant.level === level) ?? []) {
      lines.push(en ? `Free skin generations: ${grant.count}. Each gives two designs to choose from.`
        : `Бесплатные генерации скина: ${grant.count}. Каждая даёт два образа на выбор.`);
    }
    if (!lines.length) {
      if (!this.dialog.open) this.lockStakes(false);
      return;
    }
    this.displayedReward = level;
    this.title.textContent = en ? `Level ${level} rewards` : `Награды за ${level}-й уровень`;
    this.rewards.replaceChildren(...lines.map(line => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
    this.error.textContent = '';
    this.useSpins.hidden = !snapshot.grants.some(grant => grant.level === level && grant.remaining > 0);
    this.ok.classList.toggle('primary-button', this.useSpins.hidden);
    if (!this.dialog.open) {
      this.lockStakes(true);
      this.setLocked(true);
      this.dialog.showModal();
    }
    this.focusAction();
  }

  private focusAction() { (this.useSpins.hidden ? this.ok : this.useSpins).focus({ preventScroll: true }); }

  private disable(disabled: boolean) { this.ok.disabled = this.useSpins.disabled = disabled; }

  private async acknowledge(useSpins = false) {
    const level = this.displayedReward, account = this.account;
    if (level === undefined || this.ok.disabled) return;
    this.disable(true);
    this.error.textContent = '';
    let saved = false;
    try {
      await this.client.acknowledgeReward(level);
      saved = true;
    } catch {
      if (account === this.account) this.error.textContent = en ? 'Could not save. Press the button again.' : 'Не удалось сохранить. Нажми кнопку ещё раз.';
    } finally {
      if (account === this.account) {
        this.disable(false);
        if (saved && useSpins) {
          this.displayedReward = undefined;
          this.dialog.close();
          this.openRewards(level);
        }
        this.render();
      }
    }
  }
}
