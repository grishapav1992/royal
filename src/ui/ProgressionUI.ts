import { bonusCaption, bonusName, bonusText, choiceCard, seriesDetails, visibleOffer } from './LevelBonusUI';
import { bonusAt } from '../shared/levelBonuses';
import { locale, t, tr } from '../i18n/index';
import type { ClubHost } from '../ClubHost';
import { rewardGames, rewardLeaves, type LevelReward, type ProgressionGrant, type RewardGame } from '../shared/progression';
import { formatNileUnits } from '../shared/nileWallet';
import { DEMO_SYMBOLS } from '../shared/demoWallet';
import { progression, type ProgressionClient } from '../wallet/ProgressionClient';
import { demoWallet } from '../wallet/WalletClient';
import { fruitSymbol, FRUITS_SYMBOL_NAMES } from './FruitsArtwork';
import { registerGameChatDialog } from './GameChat';
import { ProgressionNotices } from './ProgressionNotices';
import { PromoCodeField } from './PromoCodeField';
import { clearRewardsRequest, rewardsRequested } from './rewardsRequest';
import { cashGamesShown } from '../network/apiBase';
import { promoCodes } from '../wallet/PromoClient';
import './InvitationLink';
import './progression.css';

const xp = (value: string | bigint) => BigInt(value).toLocaleString(locale);
const gameName = (game: RewardGame) => game === 'royal-coins' ? 'Royal Coins' : 'Royal Fruits';
function rewardText(reward: LevelReward | ProgressionGrant):string {
  if('stakeUnits' in reward)return `${reward.poolId ? t('Общие спины') : gameName(reward.gameId!)} · ${tr`${reward.count} спинов по ${formatNileUnits(reward.stakeUnits)} USDT`}`;
  if(reward.kind==='skin_generation')return tr`${reward.count} бесплатная генерация · 2 варианта на выбор`;
  return reward.rewards.map(rewardText).join(' + ');
}

export class ProgressionUI {
  readonly dialog = document.createElement('dialog');
  private button = document.createElement('button');
  private promoButton = document.createElement('button');
  private selectedLevel = 1;
  private tab: 'track' | 'rewards' = 'track';
  private rewardLevel?: number;
  private filter: 'all' | 'spins' | 'skins' | 'choices' = 'all';
  private renderedResult = '';
  private gameChoices = new Map<string, RewardGame>();
  private feedback = '';
  private account: string | null = null;
  private promo = new PromoCodeField(promoCodes, 'rewards');
  constructor(private scene: Pick<ClubHost, 'setLocked' | 'onAtelier' | 'goToAtelier'>, private client: ProgressionClient = progression) {
    this.button.type = 'button'; this.button.id = 'progression-button'; this.button.className = 'progression-button';
    this.button.hidden = true; this.button.onclick = () => this.show();
    document.querySelector('.profile-name')?.after(this.button);
    this.promoButton.type = 'button'; this.promoButton.id = 'promo-button'; this.promoButton.className = 'wallet-button';
    this.promoButton.textContent = t('Промокод'); this.promoButton.hidden = true;
    this.promoButton.onclick = () => {
      if (!this.client.accountId || document.querySelector('dialog[open]')) return;
      this.openRewards(); this.promo.focus();
    };
    // The header row has room for one more button only on a wide screen; otherwise it is the first line of the player menu.
    const narrow = matchMedia('(max-width:1279px)');
    const place = () => {
      const menu = document.querySelector('.profile-header-items');
      if (narrow.matches && menu) menu.prepend(this.promoButton); else document.querySelector('.header-wallets')?.append(this.promoButton);
    };
    narrow.addEventListener('change', place); place();
    this.dialog.id = 'progression-dialog'; this.dialog.setAttribute('aria-labelledby', 'progression-title');
    this.dialog.innerHTML = tr`<header class="progression-heading"><div><span class="eyebrow">Твой прогресс</span><h2 id="progression-title">Уровни локации</h2></div><button type="button" class="icon-button" data-progression-close aria-label="Закрыть уровни">×</button></header>
      <div class="progression-scroll"><p class="progression-status" data-progression-loading role="status"></p>
      <section data-progression-summary class="progression-summary" hidden><div class="progression-level" data-progression-current-level></div><div><h3 data-progression-location></h3><p data-progression-xp></p><progress data-progression-progress max="100" value="0"></progress><p data-progression-next-level></p></div></section>
      <section class="progression-next" data-progression-next hidden></section>
      <p class="progression-notes">Опыт начисляется после расчёта платных игр и ставок PvP. Бесплатные спины не дают XP.</p>
      <div class="progression-tools"><button type="button" data-progression-tab="track" aria-pressed="true">Дорожка наград</button><button type="button" data-progression-tab="rewards" aria-pressed="false">Мои награды</button><button type="button" data-progression-refresh>Обновить уровни</button></div>
      <p class="progression-error" data-progression-error role="alert" hidden></p><p class="progression-status" data-progression-pending role="status" hidden></p><button type="button" class="primary-button" data-progression-retry hidden>Проверить бесплатный спин</button>
      <section data-progression-track><div class="progression-detail" data-progression-detail></div><ol class="progression-roadmap" data-progression-roadmap aria-label="Дорожка наград"></ol><p class="progression-notes">Выбери пакет в разделе «Мои награды». Остальные награды начисляются автоматически.</p></section>
      <section data-progression-rewards hidden><section class="progression-result" data-progression-result role="status" hidden></section><div class="progression-tools progression-filters" data-reward-filters>
        <button type="button" data-reward-filter="all">Все награды</button>
        <button type="button" data-reward-filter="choices">На выбор</button>
        <button type="button" data-reward-filter="spins">Спины</button>
        <button type="button" data-reward-filter="skins">Скины</button>
      </div><div class="progression-grants" data-progression-grants></div></section>
      <p class="progression-notes">Прогресс этой локации сохраняется. В новой локации уровни начинаются с 1.</p></div>`;
    document.body.append(this.dialog);
    this.find('[data-progression-rewards]').prepend(this.promo.element);
    promoCodes.addEventListener('change', () => { if (this.dialog.open && this.tab === 'rewards' && this.client.snapshot) this.renderGrants(); });
    registerGameChatDialog(this.dialog);
    const toggle = this.dialog.querySelector('.game-chat-toggle');
    if (toggle) {
      this.find('[data-progression-close]').before(toggle);
      this.dialog.querySelector('.game-chat-toolbar')?.remove();
    }
    this.find('[data-progression-close]').onclick = () => this.dialog.close();
    this.find('[data-progression-refresh]').onclick = () => { void this.client.refresh(); };
    this.find('[data-progression-retry]').onclick = () => { void this.run(() => this.client.retry()); };
    this.dialog.addEventListener('close', () => {
      this.rewardLevel = undefined; this.client.holdGames(false);
      scene.setLocked(!!document.querySelector('dialog[open]'));
    });
    this.dialog.addEventListener('click', event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      if (!button) return;
      if (button.dataset.progressionTab) {
        this.tab = button.dataset.progressionTab as 'track' | 'rewards'; this.render();
      } else if (button.dataset.rewardFilter) {
        this.filter = button.dataset.rewardFilter as typeof this.filter;
        this.renderGrants();
      } else if (button.dataset.progressionLevel) {
        this.selectedLevel = Number(button.dataset.progressionLevel); this.renderDetail();
      } else if (button.dataset.bonusId) {
        void this.run(() => this.client.selectBonus(button.dataset.bonusId!, Number(button.dataset.bonusChoice)));
      } else if (button.dataset.progressionGrant) {
        const choice = button.closest('article')?.querySelector<HTMLSelectElement>('[data-progression-game]')?.value as RewardGame | undefined;
        this.tab = 'rewards';
        // The result sits above the packs, so a phone has to scroll up to it.
        void this.run(() => this.client.spin(button.dataset.progressionGrant!, choice))
          .then(() => this.find('[data-progression-result]').scrollIntoView({ block: 'nearest' }));
      } else if (button.hasAttribute('data-progression-atelier')) {
        // A game under this window closes too. The walk starts after the last close handler unlocks the world.
        const game = document.querySelector<HTMLDialogElement>('#mini-dialog[open]');
        (game ?? this.dialog).addEventListener('close', () => setTimeout(() => this.scene.goToAtelier?.(), 0), { once: true });
        this.dialog.close(); game?.close();
      }
    });
    window.addEventListener('royal-account', event => this.client.setAccount((event as CustomEvent<string | null>).detail));
    client.addEventListener('change', () => { this.render(); this.openRequested(); });
    demoWallet.addEventListener('change', () => this.render());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void client.refresh(); });
    setInterval(() => { if (client.accountId && !document.hidden) void client.refresh(); }, 15000);
    new ProgressionNotices(client, locked => scene.setLocked(locked), level => this.showRewards(level));
    // The first visit may start with the choice of a character: the rewards wait until that window is closed.
    document.addEventListener('close', () => this.openRequested(), true);
    client.setAccount(demoWallet.accountId); this.render();
  }
  private find<T extends HTMLElement = HTMLElement>(selector: string) { return this.dialog.querySelector<T>(selector)!; }
  private show() {
    if (!this.client.accountId || document.querySelector('dialog[open]')) return;
    this.open();
  }
  private open() {
    this.scene.setLocked(true); this.dialog.showModal(); this.render(); void this.client.refresh(); this.promo.refresh();
  }
  private openRewards() { this.tab = 'rewards'; this.filter = 'all'; this.open(); }
  /** The player chose to play the promo spins on the entry page. */
  private openRequested() {
    if (!rewardsRequested() || !this.client.accountId || !this.client.snapshot || document.querySelector('dialog[open]')) return;
    clearRewardsRequest(); this.openRewards();
  }
  /** Opened from a level reward, possibly over a running game, whose stakes then wait. */
  private showRewards(level: number) {
    if (!this.client.accountId || this.dialog.open) return;
    this.client.holdGames(!!document.querySelector('#mini-dialog[open]'));
    this.tab = 'rewards'; this.filter = 'all'; this.rewardLevel = level;
    this.open();
    this.find('[data-progression-grants]').scrollIntoView({ block: 'start' });
  }
  private async run(action: () => Promise<unknown>) {
    const account = this.client.accountId;
    this.feedback = '';
    try { await action(); }
    catch (error) {
      if (account === this.client.accountId) {
        const alert = this.find('[data-progression-error]');
        this.feedback = error instanceof Error ? error.message : t('Ответ бесплатного спина не подтверждён. Повтори проверку той же операции.');
        alert.textContent = this.feedback;
        alert.hidden = false;
      }
    }
    if (account === this.client.accountId) this.render();
  }
  private render() {
    const client = this.client, snapshot = client.snapshot;
    if (this.account !== client.accountId) {
      this.gameChoices.clear(); this.filter = 'all';
      this.find('[data-progression-grants]').replaceChildren();
      this.account = client.accountId; this.tab = 'track'; this.selectedLevel = 1; this.renderedResult = ''; this.feedback = '';
      this.find('[data-progression-roadmap]').dataset.policy = '';
      this.find('[data-progression-result]').hidden = true;
      if (!client.accountId) this.dialog.close();
    }
    const choices = snapshot?.bonusTrack?.earned.filter(b => b.choice === null).length ?? 0;
    this.button.toggleAttribute('data-awaiting-choice', choices > 0);
    const rewardsTab = this.find('[data-progression-tab="rewards"]');
    rewardsTab.textContent = t('Мои награды') + (choices ? ' · ' + tr`На выбор (${choices})` : '');
    this.button.hidden = !client.accountId;
    // Promo codes fill the test balance, which an account playing with the money of the cashier does not use.
    this.promoButton.hidden = !client.accountId || cashGamesShown();
    this.button.textContent = tr`Уровень ${snapshot?.level ?? '…'}`;
    this.button.setAttribute('aria-label', t('Уровни локации') + (choices ? ' · ' + tr`На выбор (${choices})` : ''));
    if (!this.dialog.open) return;
    this.find('[data-progression-loading]').textContent = !client.accountId ? t('Войди в аккаунт, чтобы открыть уровни.')
      : !snapshot && client.loading ? t('Загружаем уровни…') : '';
    this.find('[data-progression-summary]').hidden = !snapshot;
    this.find<HTMLButtonElement>('[data-progression-refresh]').disabled = client.loading || client.busy || !client.accountId;
    this.find('[data-progression-track]').hidden = this.tab !== 'track' || !snapshot;
    this.find('[data-progression-rewards]').hidden = this.tab !== 'rewards';
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-progression-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.progressionTab === this.tab)));
    const alert = this.find('[data-progression-error]');
    alert.textContent = client.error || this.feedback || (client.walletBlocked ? t('Сначала проверь незавершённую операцию в другой игре.')
      : snapshot && !snapshot.enabled ? t('Бесплатные спины временно приостановлены. Пакет сохранён.') : '');
    alert.hidden = !alert.textContent;
    const pending = this.find('[data-progression-pending]'); pending.hidden = !client.pending;
    pending.textContent = client.busy ? t('Проверяем результат…') : t('Ответ бесплатного спина не подтверждён. Повтори проверку той же операции.');
    const retry = this.find<HTMLButtonElement>('[data-progression-retry]');
    retry.hidden = !client.pending; retry.disabled = client.busy || client.walletBlocked || client.recoveryBlocked;
    this.dialog.setAttribute('aria-busy', String(client.busy));
    if (!snapshot) return;
    this.find('[data-progression-current-level]').textContent = String(snapshot.level);
    this.find('[data-progression-location]').textContent = snapshot.locationId === 'south-park' ? t('Южный парк') : snapshot.locationId;
    this.find('[data-progression-xp]').textContent = `${xp(snapshot.xp)} XP`;
    const current = snapshot.levels[snapshot.level - 1], next = snapshot.levels[snapshot.level];
    const total = BigInt(snapshot.xp), base = BigInt(current.xp);
    const percent = next ? Number((total - base) * 10000n / (BigInt(next.xp) - base)) / 100 : 100;
    const progress = this.find<HTMLProgressElement>('[data-progression-progress]');
    progress.value = Math.max(0, Math.min(100, percent)); progress.setAttribute('aria-label', tr`Уровень ${snapshot.level}`);
    this.find('[data-progression-next-level]').textContent = next ? tr`До следующего уровня: ${xp(BigInt(next.xp) > total ? BigInt(next.xp) - total : 0n)} XP` : t('Максимальный уровень');
    const nextReward = snapshot.levels.find(level => level.level > snapshot.level && (level.reward || visibleOffer(snapshot, level.level)));
    const nextHost = this.find('[data-progression-next]'); nextHost.hidden = !nextReward;
    nextHost.replaceChildren();
    if (nextReward) {
      const title = document.createElement('strong'); title.textContent = `${t('Ближайшая награда')} · ${tr`Уровень ${nextReward.level}`}`;
      const text = document.createElement('span'); text.textContent = nextReward.reward ? rewardText(nextReward.reward) : bonusText(bonusAt(nextReward.level)!);
      const distance = document.createElement('span'); distance.textContent = tr`До награды: ${xp(BigInt(nextReward.xp) > total ? BigInt(nextReward.xp) - total : 0n)} XP`;
      nextHost.append(title, text, distance);
    }
    if (this.tab === 'track') this.renderTrack();
    else { this.renderGrants(); this.renderLast(); }
  }
  private renderTrack() {
    const snapshot = this.client.snapshot!;
    const roadmap = this.find('[data-progression-roadmap]');
    const policy = snapshot.policyVersion + '/' + (snapshot.bonusTrack?.version ?? '') + '/' + snapshot.level;
    if (roadmap.dataset.policy !== policy) {
      roadmap.replaceChildren(); roadmap.dataset.policy = policy;
      for (const level of snapshot.levels) {
        const item = document.createElement('li'), button = document.createElement('button');
        const offer = visibleOffer(snapshot, level.level);
        button.type = 'button'; button.dataset.progressionLevel = String(level.level);
        button.dataset.reward = String(!!level.reward || !!offer);
        if (offer) button.dataset.bonus = offer.options.length > 1 ? 'choice' : offer.options[0].days.length > 1 ? 'series' : 'instant';
        button.append(String(level.level));
        const caption = document.createElement('small');
        const spin=level.reward?rewardLeaves(level.reward).find(r=>r.kind==='free_spins'):undefined;
        const skin = level.reward && rewardLeaves(level.reward).some(r => r.kind === 'skin_generation');
        caption.textContent = offer ? bonusCaption(offer) : spin ? spin.count + ' FS' + (skin ? ' + 🎨' : '') : xp(level.xp) + ' XP';
        button.title = level.reward ? rewardText(level.reward) : offer ? bonusText(offer) : caption.textContent;
        button.append(caption); item.append(button); roadmap.append(item);
      }
      this.selectedLevel = snapshot.level;
    }
    for (const button of Array.from(roadmap.querySelectorAll<HTMLButtonElement>('button'))) {
      const level = Number(button.dataset.progressionLevel);
      button.dataset.state = level === snapshot.level ? 'current' : level < snapshot.level ? 'reached' : 'ahead';
      button.setAttribute('aria-current', level === snapshot.level ? 'step' : 'false');
      button.setAttribute('aria-label', `${tr`Уровень ${level}`} · ${t(level === snapshot.level ? 'Текущий' : level < snapshot.level ? 'Достигнут' : 'Впереди')} · ${button.title}`);
    }
    this.renderDetail();
  }
  private renderDetail() {
    const snapshot = this.client.snapshot, selected = snapshot?.levels[this.selectedLevel - 1];
    if (!selected || !snapshot) return;
    const host = this.find('[data-progression-detail]'); host.replaceChildren();
    const title = document.createElement('strong'); title.textContent = `${tr`Уровень ${selected.level}`} · ${xp(selected.xp)} XP`;
    const offer = visibleOffer(snapshot, selected.level);
    const text = document.createElement('span'); text.textContent = selected.reward ? rewardText(selected.reward) : offer ? bonusText(offer)
      : t(selected.level <= snapshot.level ? 'Достигнут' : 'Впереди');
    host.append(title, text);
    if (offer && offer.options[0].days.length > 1) {
      const note = document.createElement('span'); note.textContent = t('Первая часть сразу. Пропущенные дни не сгорают.');
      host.append(note);
    }
    for (const button of Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('[data-progression-level]'))) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.progressionLevel) === selected.level));
    }
  }
  private renderGrants() {
    const snapshot = this.client.snapshot!, host = this.find('[data-progression-grants]');
    const disabled = this.client.busy || !!this.client.pending || this.client.recoveryBlocked || this.client.walletBlocked || !snapshot.enabled;
    host.replaceChildren();
    const earned = snapshot.bonusTrack?.earned ?? [];
    const choices = earned.filter(b => b.choice === null);
    const spins = this.client.spinGrants;
    const available = { all: true, choices: choices.length > 0, spins: spins.length > 0, skins: !!snapshot.skinGrants?.length };
    if (!available[this.filter]) this.filter = 'all';
    this.find('[data-reward-filters]').hidden = Object.values(available).filter(Boolean).length < 3;
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-reward-filter]').forEach(button => {
      const key = button.dataset.rewardFilter as keyof typeof available;
      button.hidden = !available[key];
      button.setAttribute('aria-pressed', String(this.filter === key));
    });
    if (this.filter === 'all' || this.filter === 'choices') {
      for (const bonus of choices) host.append(choiceCard(bonus, disabled));
    }
    if (!snapshot.grants.length && !snapshot.skinGrants?.length && !earned.length) {
      const empty = document.createElement('p'); empty.className = 'progression-empty';
      empty.textContent = t('Пакеты появятся здесь после достижения уровня с наградой или ввода промокода.'); host.append(empty); return;
    }
    if (this.filter === 'all' || this.filter === 'spins') for (const grant of spins.sort((a, b) => Number(b.remaining > 0) - Number(a.remaining > 0)
      || Number(b.level === this.rewardLevel) - Number(a.level === this.rewardLevel) || a.level - b.level)) {
      const card = document.createElement('article'); card.className = 'progression-grant'; card.dataset.empty = String(grant.remaining === 0);
      const bonus = earned.find(b => b.id === grant.id);
      card.dataset.grantLevel = String(grant.level);
      const title = document.createElement('h3'); title.textContent = bonus ? bonusName(bonusAt(grant.level)!) : grant.poolId ? t('Общие спины') : gameName(grant.gameId!);
      const promo = promoCodes.grantCode(grant.id);
      const origin = document.createElement('p'); origin.textContent = promo ? tr`Промокод ${promo}` : tr`Награда за уровень ${grant.level}`;
      const nominal = document.createElement('p'); nominal.textContent = tr`${grant.count} спинов по ${formatNileUnits(grant.stakeUnits)} USDT`;
      const remaining = document.createElement('p'); remaining.textContent = tr`Осталось: ${grant.remaining} из ${grant.count}`;
      const button = document.createElement('button'); button.type = 'button'; button.className = 'primary-button';
      button.dataset.progressionGrant = grant.id; button.textContent = t(grant.remaining ? 'Использовать спин' : 'Пакет использован');
      button.disabled = disabled || grant.remaining === 0;
      if (bonus) nominal.textContent = grant.count + ' × ' + formatNileUnits(grant.stakeUnits) + ' USDT';
      card.append(title, origin, nominal, remaining);
      if (bonus && seriesDetails(bonus, card) && grant.remaining === 0) {
        button.textContent = t('Ждём следующую часть');
        card.dataset.empty = 'false';
      }
      if (grant.poolId) {
        const label = document.createElement('label'); label.append(t('Игра'));
        const select = document.createElement('select'); select.dataset.progressionGame = '';
        for (const game of rewardGames(grant)) select.append(new Option(gameName(game), game));
        const selected = this.gameChoices.get(grant.id);
        if (selected) select.value = selected;
        select.onchange = () => this.gameChoices.set(grant.id, select.value as RewardGame);
        select.disabled = disabled || grant.remaining === 0; label.append(select); card.append(label);
      }
      card.append(button); host.append(card);
    }
    if (this.filter === 'all' || this.filter === 'skins') for(const grant of snapshot.skinGrants??[]){
      const card=document.createElement('article');card.className='progression-grant progression-skin-grant';card.dataset.empty=String(grant.remaining===0);
      const title=document.createElement('h3');title.textContent=t('Бесплатная генерация скина');
      const origin=document.createElement('p');origin.textContent=tr`Награда за уровень ${grant.level}`;
      const offer=document.createElement('p');offer.textContent=t('2 варианта на выбор · 1 образ навсегда');
      const remaining=document.createElement('p');remaining.textContent=tr`Осталось: ${grant.remaining} из ${grant.count}`;
      const button=document.createElement('button');button.type='button';button.className='primary-button';button.setAttribute('data-progression-atelier','');
      button.textContent=t(grant.remaining?'Идти к ателье':'Генерация использована');button.disabled=grant.remaining===0||!this.scene.goToAtelier;
      card.append(title,origin,offer,remaining,button);host.append(card);
    }
  }
  private renderLast() {
    const result = this.client.last;
    if (!result || this.renderedResult === result.id) return;
    const host = this.find('[data-progression-result]'); host.replaceChildren(); host.hidden = false; this.renderedResult = result.id;
    const title = document.createElement('h3'); title.textContent = `${t('Последний бесплатный спин')} · ${gameName(result.gameRound.gameId as RewardGame)}`;
    const symbols = document.createElement('div'); symbols.className = 'progression-symbols';
    if ('symbols' in result.gameRound.outcome) for (const symbol of result.gameRound.outcome.symbols) {
      const cell = document.createElement('span');
      if (result.gameRound.gameId === 'royal-fruits') {
        cell.innerHTML = fruitSymbol('royal-fruits', symbol); cell.setAttribute('aria-label', FRUITS_SYMBOL_NAMES[symbol]);
      } else cell.textContent = DEMO_SYMBOLS[symbol] ?? String(symbol);
      symbols.append(cell);
    }
    const payout = document.createElement('p'); payout.className = 'progression-payout'; payout.textContent = `${formatNileUnits(result.payoutUnits)} USDT`;
    const note = document.createElement('p'); note.textContent = t(BigInt(result.payoutUnits) > 0n ? 'Выплата начислена в общий кошелёк.' : 'Без выигрыша. Спин завершён.');
    const free = document.createElement('p'); free.textContent = t('Бесплатно · XP не начисляется');
    const receipt = document.createElement('p'); receipt.textContent = t('Результат подтверждён сервером');
    host.append(title, symbols, payout, note, free, receipt);
  }
}
