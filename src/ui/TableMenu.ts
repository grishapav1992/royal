import type { RoomScene } from '../game/RoomScene';
import type { PvpClient } from '../network/PvpClient';
import { activityHall, type PlayerView } from '../shared/world';
import { PVP_GAMES, isTableOffer, type PvpChallenge, type PvpGameId } from '../shared/pvp';
import { t, tr } from '../i18n/index';
import { HallPanel } from './HallPanel';
import { playerLevelStatus } from './playerLevelStatus';
import { stakeText } from './pvpIcons';
import { balanceOf, escapeHtml, panelHead, stakeButtons, stakeHead, typedStake } from './stakeStep';

const SHOWN = 4;
type Actions = { wait: (gameId: PvpGameId, stakeUnits: string) => void; play: (id: string) => void; withdraw: (id: string) => void };

/** Opens beside a game table: play with someone who waits there, or wait for an opponent. */
export class TableMenu extends HallPanel {
  private game: PvpGameId = 'chess'; private own = false; private players: PlayerView[] = [];
  constructor(scene: RoomScene, private client: PvpClient, private actions: Actions) {
    super(scene, 'table-actions');
    client.addEventListener('change', () => { this.showSigns(); if (this.isOpen) this.render(); }, { signal: this.events.signal });
  }
  protected anchor() { return this.scene.tableAnchor(this.game); }
  update(players: PlayerView[]) { this.players = players; }
  open(game: PvpGameId, keyboard = false) { if (document.querySelector('dialog[open]')) return; this.game = game; this.own = false; this.show(keyboard); }
  /** Offers at this table, the longest waiting first. */
  private waiting(game: PvpGameId) {
    return (this.client.snapshot?.challenges ?? []).filter(c => c.status === 'open' && isTableOffer(c) && c.gameId === game && !c.disconnected.length).sort((a, b) => a.createdAt - b.createdAt);
  }
  private showSigns() {
    const signs = new Map<PvpGameId, string>();
    if (this.client.connected) for (const game of Object.keys(PVP_GAMES) as PvpGameId[]) {
      const offers = this.waiting(game); if (!offers.length) continue;
      const [first] = offers as [PvpChallenge, ...PvpChallenge[]], name = [...first.creatorName];
      signs.set(game, offers.length > 1 ? tr`Ждут соперника: ${offers.length}` : first.creatorId === this.client.accountId ? tr`Ты ждёшь соперника · ${stakeText(first.stakeUnits)}`
        : tr`${name.length > 14 ? name.slice(0, 13).join('') + '…' : first.creatorName} ждёт соперника · ${stakeText(first.stakeUnits)}`);
    }
    this.scene.setTableSigns(signs);
  }
  private level(accountId: string) {
    const session = this.client.snapshot?.people.find(p => p.accountId === accountId)?.sessionId, player = this.players.find(p => p.id === session), rank = playerLevelStatus(player?.level);
    return rank && player ? `${t('Уровень')} ${player.level} · ${escapeHtml(rank.title)}` : '';
  }
  protected render() {
    if (activityHall(this.game) !== this.scene.hall) { this.close(); return; }
    const snapshot = this.client.snapshot, self = this.client.accountId, active = snapshot?.active, balance = balanceOf(snapshot), title = t(PVP_GAMES[this.game]);
    this.root.setAttribute('aria-label', title);
    if (active && ['arriving', 'playing'].includes(active.status)) { this.close(); return; }
    const pending = !this.client.connected || !snapshot || !!this.client.pending;
    const mine = active?.status === 'open' && active.creatorId === self ? active : undefined;
    if (mine && isTableOffer(mine) && mine.gameId === this.game) {
      this.paint(panelHead(title, '', false) + `<h3>${tr`Ты ждёшь соперника · ${stakeText(mine.stakeUnits)}`}</h3><p>${t('Можно гулять по этажу. Когда соперник сядет, игра откроется сама. Деньги пока не списаны.')}</p>
        <div class="player-menu-cards"><button type="button" class="plain" data-withdraw="${mine.id}" data-key="withdraw" ${pending ? 'disabled' : ''}>${t('Снять вызов')}</button></div>`);
      return;
    }
    const button = t('Ждать');
    if (this.own) { this.paint(stakeHead(this.game) + stakeButtons(this.game, true, balance, button, '', pending)); return; }
    const offers = this.waiting(this.game).filter(c => c.creatorId !== self);
    const rows = offers.slice(0, SHOWN).map(c => `<li><div><b>${escapeHtml(c.creatorName)}</b><small>${this.level(c.creatorId)}</small></div><button type="button" data-play="${c.id}" data-key="${c.id}" ${pending || BigInt(c.stakeUnits) > balance ? 'disabled' : ''}>${tr`Сыграть за ${stakeText(c.stakeUnits)}`}</button></li>`).join('');
    const status = !this.client.connected || !snapshot ? t('Нет связи с залом.') : mine && !isTableOffer(mine) ? t('Ты уже ждёшь ответа на приглашение.') : '';
    this.paint(panelHead(title, t('1 на 1'), false)
      + (rows ? `<h3>${t('Ждут соперника')}</h3><ul class="table-menu-offers">${rows}</ul>` + (offers.length > SHOWN ? `<p>${tr`И ещё ${offers.length - SHOWN}. Все вызовы есть в окне «Поединки».`}</p>` : '') + `<h3>${t('Или жди своего')}</h3>` : `<h3>${t('Ждать соперника со ставкой, USDT')}</h3>`)
      + (status ? `<p role="status">${status}</p>` : stakeButtons(this.game, false, balance, button, mine ? tr`Вызов за столом «${t(PVP_GAMES[mine.gameId])}» будет снят.` : t('Над столом все увидят твой вызов. Деньги спишутся, когда игра начнётся. Победитель получает банк минус 5%.'), pending)));
  }
  protected press(button: HTMLButtonElement) {
    const { play, withdraw, playerStake } = button.dataset;
    if ('back' in button.dataset) { this.own = false; this.render(); }
    else if ('own' in button.dataset) { this.own = true; this.render(); this.root.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }); }
    else if (play) { this.close(); this.actions.play(play); }
    else if (withdraw) { this.close(); this.actions.withdraw(withdraw); }
    else if (playerStake) this.wait(playerStake);
  }
  protected submit(text: string) {
    const { units, error } = typedStake(text, balanceOf(this.client.snapshot));
    if (error) this.showError(error); else this.wait(units);
  }
  private wait(stakeUnits: string) { this.close(); this.actions.wait(this.game, stakeUnits); }
}
