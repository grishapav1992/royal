import type { RoomScene } from '../game/RoomScene';
import type { PvpClient } from '../network/PvpClient';
import type { PlayerView } from '../shared/world';
import { PVP_DECLINE_PAUSE_MS, PVP_GAMES, isPvpCardGame, isTableOffer, type PvpGameId } from '../shared/pvp';
import { t, tr } from '../i18n/index';
import { isTableGame } from '../shared/gameTables';
import { HallPanel } from './HallPanel';
import { tablesObstacle } from './tableTexts';
import { playerLevelStatus } from './playerLevelStatus';
import { CLOSE_ICON, PVP_ICONS } from './pvpIcons';
import { balanceOf, escapeHtml, panelHead, stakeButtons, stakeHead, typedStake } from './stakeStep';

const TABLE_GAMES = ['tsu-e-fa', 'chess', 'pool', 'hockey'] as const satisfies readonly PvpGameId[];
const CARD_GAMES = (Object.keys(PVP_GAMES) as PvpGameId[]).filter(isPvpCardGame);
type Step = { name: 'games' } | { name: 'cards' } | { name: 'stake'; game: PvpGameId; own?: boolean };

/** Opens beside a character in the hall: pick a game, then a stake. */
export class PlayerMenu extends HallPanel {
  private players: PlayerView[] = []; private self = ''; private selected = '';
  private step: Step = { name: 'games' };
  private declined = new Map<string, number>();
  private prior; private handler = (id: string, keyboard?: boolean) => this.open(id, keyboard);
  constructor(scene: RoomScene, private client: PvpClient, private offer: (accountId: string, gameId: PvpGameId, stakeUnits: string) => void) {
    super(scene, 'player-actions');
    this.prior = scene.onPlayer; scene.onPlayer = this.handler;
    client.addEventListener('change', () => this.noteRefusal(), { signal: this.events.signal });
  }
  protected anchor() { return this.scene.playerAnchor(this.selected); }
  update(players: PlayerView[], self: string) { this.players = players; this.self = self; this.render(); }
  open(id: string, keyboard = false) {
    if (id === this.self || !this.players.some(p => p.id === id && p.connected) || document.querySelector('dialog[open]')) return;
    this.selected = id; this.step = { name: 'games' }; this.show(keyboard);
  }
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
    if (active?.status === 'open' && active.creatorId === this.client.accountId && !isTableOffer(active) || this.client.pending) return t('Ты уже ждёшь ответа на приглашение.');
    if (!person?.available) return t('Игрок сейчас занят.');
    const wait = (this.declined.get(person.accountId) ?? 0) - this.client.now();
    if (wait > 0) return tr`Игрок пока не хочет играть. Позвать снова можно через ${Math.ceil(wait / 60_000)} мин.`;
    return '';
  }
  protected render() {
    if (!this.isOpen) return;
    const target = this.players.find(p => p.id === this.selected);
    if (!target) { this.close(); return; }
    const obstacle = this.obstacle(target), step = this.step, rank = playerLevelStatus(target.level);
    if (obstacle && step.name !== 'games') this.step = { name: 'games' };
    let html: string;
    if (this.step.name === 'games') {
      const status = this.scene.tableStatus, notes: string[] = [];
      const game = (id: string, icon: string, name: string) => {
        const busy = tablesObstacle(status, id, target.id), free = isTableGame(id) ? status.free(id, target.id).length : 0;
        if (busy) notes.push(busy);
        const [tone, small] = !status.known ? ['', ''] : busy ? ['busy', t('занято')] : isTableGame(id) ? ['free', tr`свободно ${free}`] : ['', id === 'cards' ? t('3 этаж') : t('без стола')];
        return `<button type="button" data-player-game="${id}" data-key="${id}" ${obstacle || busy ? 'disabled' : ''}>${icon}<span>${name}</span>${small ? `<small class="${tone}">${small}</small>` : ''}</button>`;
      };
      html = `<header><strong>${escapeHtml(target.name)}</strong><button type="button" class="player-menu-wave" data-wave><i aria-hidden="true">👋</i>${t('Помахать')}</button><button type="button" class="player-menu-icon" data-close aria-label="${t('Закрыть')}">${CLOSE_ICON}</button></header>`
        + (rank ? `<div class="player-menu-rank" ${rank.legendary ? 'data-legendary' : ''}><i aria-hidden="true">${escapeHtml(rank.symbol)}</i><b>${t('Уровень')} ${target.level}</b><span>${escapeHtml(rank.title)}</span></div>` : '')
        + `<h3 id="player-menu-offer">${t('Предложить игру')}</h3>`
        + `<div class="player-menu-games" role="group" aria-labelledby="player-menu-offer">${TABLE_GAMES.map(id => game(id, PVP_ICONS[id], id === 'hockey' ? t('Хоккей') : t(PVP_GAMES[id]))).join('')}${game('cards', PVP_ICONS.cards, t('Карты'))}</div>`
        + (obstacle || notes.length ? `<p role="status">${escapeHtml(obstacle || notes[0])}</p>` : '');
    } else if (this.step.name === 'cards') {
      html = panelHead(t('Карты'), t('какая игра?'), true) + `<div class="player-menu-cards">${CARD_GAMES.map(id => `<button type="button" data-player-game="${id}">${t(PVP_GAMES[id])}</button>`).join('')}</div>`;
    } else {
      const { game, own } = this.step;
      html = stakeHead(game) + stakeButtons(game, !!own, balanceOf(this.client.snapshot), t('Позвать'), isTableGame(game) && this.scene.tableStatus.known ? t('Соперник согласится, и вы оба пойдёте к своему столу. Деньги спишутся, когда оба сядут. Победитель получает банк минус 5%.') : t('Нажатие сразу отправит приглашение. Деньги спишутся, когда игра начнётся. Победитель получает банк минус 5%.'));
    }
    this.root.setAttribute('aria-label', target.name);
    this.paint(html);
  }
  private go(step: Step) { this.step = step; this.render(); if (step.name === 'stake' && step.own) this.root.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }); }
  protected press(button: HTMLButtonElement) {
    const { playerGame, playerStake } = button.dataset;
    if ('back' in button.dataset) this.go(this.step.name !== 'stake' ? { name: 'games' } : this.step.own ? { name: 'stake', game: this.step.game } : { name: isPvpCardGame(this.step.game) ? 'cards' : 'games' });
    else if ('wave' in button.dataset) { this.close(); this.scene.wave(); }
    else if ('own' in button.dataset && this.step.name === 'stake') this.go({ ...this.step, own: true });
    else if (playerGame === 'cards') this.go({ name: 'cards' });
    else if (playerGame) this.go({ name: 'stake', game: playerGame as PvpGameId });
    else if (playerStake) this.send(playerStake);
  }
  protected submit(text: string) {
    const { units, error } = typedStake(text, balanceOf(this.client.snapshot));
    if (error) this.showError(error); else this.send(units);
  }
  private send(stakeUnits: string) {
    const person = this.person(); if (this.step.name !== 'stake' || !person) return;
    const game = this.step.game; this.close(); this.offer(person.accountId, game, stakeUnits);
  }
  reset() { this.declined.clear(); this.close(); }
  override destroy() { super.destroy(); if (this.scene.onPlayer === this.handler) this.scene.onPlayer = this.prior; }
}
