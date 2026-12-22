import type { RoomScene } from '../game/RoomScene';
import type { PvpClient } from '../network/PvpClient';
import type { PlayerView } from '../shared/world';
import { PVP_DECLINE_PAUSE_MS, PVP_GAMES, isPvpCardGame, validVirtualPvpStake, type PvpGameId } from '../shared/pvp';
import { TSU_DUEL_STAKES } from '../shared/tsuDuel';
import { usdtUnits } from '../shared/cryptoWallet';
import { t, tr } from '../i18n/index';
import { playerLevelStatus } from './playerLevelStatus';
import { placeByPlayer } from './hallAnchor';
import { BACK_ICON, CLOSE_ICON, PVP_ICONS, stakeText } from './pvpIcons';
import './player-menu.css';

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const QUICK_STAKES = ['100000', '1000000', '5000000'];
const TABLE_GAMES = ['tsu-e-fa', 'chess', 'pool', 'hockey'] as const satisfies readonly PvpGameId[];
const CARD_GAMES = (Object.keys(PVP_GAMES) as PvpGameId[]).filter(isPvpCardGame);
type Step = { name: 'games' } | { name: 'cards' } | { name: 'stake'; game: PvpGameId; own?: boolean };

/** Opens beside a character in the hall: pick a game, then a stake. The hall stays live underneath. */
export class PlayerMenu {
  private root = document.createElement('section');
  private players: PlayerView[] = []; private self = ''; private selected = '';
  private step: Step = { name: 'games' }; private error = ''; private shown = ''; private frame = 0;
  private declined = new Map<string, number>();
  private prior; private handler = (id: string, keyboard?: boolean) => this.open(id, keyboard);
  private events = new AbortController();
  constructor(private scene: RoomScene, private client: PvpClient, private offer: (accountId: string, gameId: PvpGameId, stakeUnits: string) => void) {
    this.prior = scene.onPlayer; scene.onPlayer = this.handler;
    this.root.id = 'player-actions'; this.root.className = 'player-menu'; this.root.hidden = true; this.root.setAttribute('role', 'dialog');
    document.body.append(this.root);
    const signal = this.events.signal;
    this.root.addEventListener('click', event => this.press(event), { signal });
    this.root.addEventListener('submit', event => { event.preventDefault(); this.ownStake(); }, { signal });
    // Capture runs before the hall handles the same press, so a press on another character opens their menu.
    document.addEventListener('pointerdown', event => { if (this.isOpen && !this.root.contains(event.target as Node)) this.close(); }, { capture: true, signal });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && this.isOpen) { event.preventDefault(); this.close(); } }, { signal });
    client.addEventListener('change', () => this.noteRefusal(), { signal });
  }
  get isOpen() { return !this.root.hidden; }
  update(players: PlayerView[], self: string) { this.players = players; this.self = self; this.render(); }
  open(id: string, keyboard = false) {
    if (id === this.self || !this.players.some(p => p.id === id && p.connected) || document.querySelector('dialog[open]')) return;
    this.selected = id; this.step = { name: 'games' }; this.error = ''; this.root.hidden = false; this.render();
    cancelAnimationFrame(this.frame); this.follow();
    if (keyboard) this.root.querySelector<HTMLButtonElement>('.player-menu-games button:not(:disabled)')?.focus({ preventScroll: true });
  }
  close() {
    if (!this.isOpen) return;
    const focused = this.root.contains(document.activeElement);
    this.root.hidden = true; this.shown = ''; this.root.innerHTML = ''; cancelAnimationFrame(this.frame);
    if (focused) document.querySelector<HTMLElement>('#game')?.focus({ preventScroll: true });
  }
  tick() { if (this.isOpen) { if (document.querySelector('dialog[open]')) this.close(); else this.render(); } }
  private follow = () => { if (!this.isOpen) return; placeByPlayer(this.root, this.scene, this.selected); this.frame = requestAnimationFrame(this.follow); };
  private noteRefusal() {
    const c = this.client.snapshot?.active;
    if (c?.declined && c.creatorId === this.client.accountId && c.targetId) this.declined.set(c.targetId, c.expiresAt + PVP_DECLINE_PAUSE_MS);
    else if (c?.opponentId) this.declined.delete(c.creatorId === this.client.accountId ? c.opponentId : c.creatorId);
    this.render();
  }
  private person() { return this.client.snapshot?.people.find(p => p.sessionId === this.selected); }
  /** Why a game cannot be offered right now. Empty text means it can. */
  private obstacle(target: PlayerView): string {
    const snapshot = this.client.snapshot, active = snapshot?.active, person = this.person();
    if (!this.client.connected || !snapshot) return t('Нет связи с залом.');
    if (!target.connected) return t('Игрок сейчас не в сети.');
    if (target.hall !== this.scene.hall) return t('Игрок находится на другом этаже.');
    if (active && ['arriving', 'playing'].includes(active.status)) return t('Сначала заверши текущую игру.');
    if (active?.status === 'open' && active.creatorId === this.client.accountId || this.client.pending) return t('Ты уже ждёшь ответа на приглашение.');
    if (!person?.available) return t('Игрок сейчас занят.');
    const wait = (this.declined.get(person.accountId) ?? 0) - this.client.now();
    if (wait > 0) return tr`Игрок пока не хочет играть. Позвать снова можно через ${Math.ceil(wait / 60_000)} мин.`;
    return '';
  }
  private balance() { const wallet = this.client.snapshot?.wallet; return wallet?.state === 'assigned' ? BigInt(wallet.balanceUnits) : 0n; }
  private render() {
    if (!this.isOpen) return;
    const target = this.players.find(p => p.id === this.selected);
    if (!target) { this.close(); return; }
    const obstacle = this.obstacle(target), step = this.step, rank = playerLevelStatus(target.level);
    if (obstacle && step.name !== 'games') this.step = { name: 'games' };
    const head = (title: string, detail: string, back: boolean) => `<header>${back ? `<button type="button" class="player-menu-icon" data-back aria-label="${t('Назад')}">${BACK_ICON}</button>` : ''}<strong>${title}</strong><span>${detail}</span><button type="button" class="player-menu-icon" data-close aria-label="${t('Закрыть')}">${CLOSE_ICON}</button></header>`;
    let html: string;
    if (this.step.name === 'games') {
      const game = (id: string, icon: string, name: string) => `<button type="button" data-player-game="${id}" ${obstacle ? 'disabled' : ''}>${icon}<span>${name}</span></button>`;
      html = `<header><strong>${escape(target.name)}</strong><button type="button" class="player-menu-wave" data-wave><i aria-hidden="true">👋</i>${t('Помахать')}</button><button type="button" class="player-menu-icon" data-close aria-label="${t('Закрыть')}">${CLOSE_ICON}</button></header>`
        + (rank ? `<div class="player-menu-rank" ${rank.legendary ? 'data-legendary' : ''}><i aria-hidden="true">${escape(rank.symbol)}</i><b>${t('Уровень')} ${target.level}</b><span>${escape(rank.title)}</span></div>` : '')
        + `<h3 id="player-menu-offer">${t('Предложить игру')}</h3>`
        + `<div class="player-menu-games" role="group" aria-labelledby="player-menu-offer">${TABLE_GAMES.map(id => game(id, PVP_ICONS[id], id === 'hockey' ? t('Хоккей') : t(PVP_GAMES[id]))).join('')}${game('cards', PVP_ICONS.cards, t('Карты'))}</div>`
        + (obstacle ? `<p role="status">${escape(obstacle)}</p>` : '');
    } else if (this.step.name === 'cards') {
      html = head(t('Карты'), t('какая игра?'), true) + `<div class="player-menu-cards">${CARD_GAMES.map(id => `<button type="button" data-player-game="${id}">${t(PVP_GAMES[id])}</button>`).join('')}</div>`;
    } else {
      const { game, own } = this.step, balance = this.balance();
      const stake = (units: string) => `<button type="button" data-player-stake="${units}" ${BigInt(units) > balance ? 'disabled' : ''}>${stakeText(units)}</button>`;
      html = head(t(PVP_GAMES[game]), t('ставка, USDT'), true);
      if (balance < BigInt(QUICK_STAKES[0]!)) html += `<p>${t('Не хватает USDT для самой маленькой ставки.')}</p><div class="player-menu-cards"><button type="button" data-top-up>${t('Пополнить USDT')}</button></div>`;
      else if (own && game === 'tsu-e-fa') html += `<div class="player-menu-stakes three">${TSU_DUEL_STAKES.map(stake).join('')}</div>`;
      else if (own) html += `<form><input name="own" inputmode="decimal" autocomplete="off" aria-label="${t('Ставка с каждого, USDT')}" placeholder="2,50"><button type="submit">${t('Позвать')}</button></form><p data-own-note role="status"></p>`;
      else html += `<div class="player-menu-stakes">${QUICK_STAKES.map(stake).join('')}<button type="button" class="plain" data-own>${t('Другая')}</button></div><p>${t('Нажатие сразу отправит приглашение. Деньги спишутся, когда игра начнётся. Победитель получает банк минус 5%.')}</p>`;
    }
    if (html !== this.shown) {
      const focused = document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement) ? document.activeElement : null;
      const key = focused && ['playerGame', 'playerStake'].map(name => focused.dataset[name]).find(Boolean);
      this.shown = html; this.root.innerHTML = html;
      if (focused) (key && this.root.querySelector<HTMLElement>(`[data-player-game="${key}"]:not(:disabled),[data-player-stake="${key}"]:not(:disabled)`) || this.root.querySelector<HTMLElement>('input,div button:not(:disabled)') || this.root.querySelector<HTMLElement>('[data-close]'))?.focus({ preventScroll: true });
    }
    this.root.setAttribute('aria-label', target.name);
    const note = this.root.querySelector<HTMLElement>('[data-own-note]');
    if (note) { const text = this.error || t('От 0,10 до 500 USDT, шаг 0,10.'); if (note.textContent !== text) note.textContent = text; note.classList.toggle('error', !!this.error); }
  }
  private go(step: Step) { this.step = step; this.error = ''; this.render(); if (step.name === 'stake' && step.own) this.root.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }); }
  private press(event: Event) {
    const button = (event.target as Element).closest<HTMLButtonElement>('button'); if (!button || button.disabled) return;
    const { playerGame, playerStake } = button.dataset;
    if ('close' in button.dataset) this.close();
    else if ('back' in button.dataset) this.go(this.step.name !== 'stake' ? { name: 'games' } : this.step.own ? { name: 'stake', game: this.step.game } : { name: isPvpCardGame(this.step.game) ? 'cards' : 'games' });
    else if ('wave' in button.dataset) { this.close(); this.scene.wave(); }
    else if ('topUp' in button.dataset) { this.close(); window.dispatchEvent(new Event('royal-open-wallet')); }
    else if ('own' in button.dataset && this.step.name === 'stake') this.go({ ...this.step, own: true });
    else if (playerGame === 'cards') this.go({ name: 'cards' });
    else if (playerGame) this.go({ name: 'stake', game: playerGame as PvpGameId });
    else if (playerStake) this.send(playerStake);
  }
  private ownStake() {
    const text = this.root.querySelector<HTMLInputElement>('input')!.value.trim().replace(',', '.');
    let units = ''; try { units = usdtUnits(text); } catch { /* reported below */ }
    if (!validVirtualPvpStake(units)) this.error = t('Нужна сумма от 0,10 до 500 USDT с шагом 0,10.');
    else if (BigInt(units) > this.balance()) this.error = t('Недостаточно USDT для ставки.');
    else { this.send(units); return; }
    this.render();
  }
  private send(stakeUnits: string) {
    const person = this.person(); if (this.step.name !== 'stake' || !person) return;
    const game = this.step.game; this.close(); this.offer(person.accountId, game, stakeUnits);
  }
  reset() { this.declined.clear(); this.close(); }
  destroy() { this.close(); this.events.abort(); this.root.remove(); if (this.scene.onPlayer === this.handler) this.scene.onPlayer = this.prior; }
}
