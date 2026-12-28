import type { RoomScene } from '../game/RoomScene';
import type { PvpClient } from '../network/PvpClient';
import { activityHall, type PlayerView } from '../shared/world';
import { PVP_GAMES, isTableOffer, type PvpChallenge, type PvpGameId } from '../shared/pvp';
import { t, tr } from '../i18n/index';
import { HallPanel } from './HallPanel';
import { playerLevelStatus } from './playerLevelStatus';
import { stakeText } from './pvpIcons';
import { GAME_TABLES, gameTable, isTableGame, type GameTable } from '../shared/gameTables';
import type { TableSign } from '../game/TableSigns';
import { allBusy, cutName, freeCount, tableSign } from './tableTexts';
import { MIXED_BALANCES } from '../shared/cashClub';
import { balanceOf, escapeHtml, panelHead, stakeButtons, stakeHead, typedStake } from './stakeStep';

const SHOWN = 4;
type Actions = { wait: (gameId: PvpGameId, stakeUnits: string, table?: string) => void; play: (id: string) => void; withdraw: (id: string) => void };

/** Opens beside a game table: play with someone who waits there, or wait for an opponent. */
export class TableMenu extends HallPanel {
  private game: PvpGameId = 'chess'; private table?: GameTable; private own = false; private players: PlayerView[] = [];
  constructor(scene: RoomScene, private client: PvpClient, private actions: Actions) {
    super(scene, 'table-actions');
    client.addEventListener('change', () => { scene.tableStatus.setRows(client.connected ? client.snapshot?.tables : undefined); this.showSigns(); if (this.isOpen) this.render(); }, { signal: this.events.signal });
  }
  protected anchor() { return this.scene.tableAnchor(this.game, this.table); }
  update(players: PlayerView[], self: string) { this.players = players; this.scene.tableStatus.setPlayers(players, self); this.showSigns(); }
  open(game: PvpGameId, keyboard = false, table?: GameTable) { if (document.querySelector('dialog[open]')) return; this.game = game; this.table = table; this.own = false; this.show(keyboard); }
  /** The author plays on the other balance, so this player cannot accept the offer. */
  private other(id: string) { return !!this.client.snapshot?.otherBalance?.includes(id); }
  /** Offers at this table, the longest waiting first. */
  private waiting(game: PvpGameId) {
    return (this.client.snapshot?.challenges ?? []).filter(c => c.status === 'open' && isTableOffer(c) && c.gameId === game && !c.disconnected.length && !this.other(c.id)).sort((a, b) => a.createdAt - b.createdAt);
  }
  private showSigns() {
    const signs = new Map<string, TableSign>(), status = this.scene.tableStatus;
    if (this.client.connected) for (const game of Object.keys(PVP_GAMES) as PvpGameId[]) {
      if (isTableGame(game) && status.known) continue;
      const offers = this.waiting(game); if (!offers.length) continue;
      const [first] = offers as [PvpChallenge, ...PvpChallenge[]];
      signs.set(isTableGame(game) ? game + '-1' : game, { tone: 'waiting', text: offers.length > 1 ? tr`Ждут соперника: ${offers.length}` : first.creatorId === this.client.accountId ? tr`Ты ждёшь соперника · ${stakeText(first.stakeUnits)}`
        : tr`${cutName(first.creatorName, 14)} ждёт соперника · ${stakeText(first.stakeUnits)}` });
    }
    if (this.client.connected && status.known) for (const { id } of GAME_TABLES) signs.set(id, tableSign(status, id, this.client.snapshot?.active?.id));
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
    if (this.table && this.scene.tableStatus.known) { if (this.renderTable(this.table, mine, pending)) return; }
    else if (mine && isTableOffer(mine) && mine.gameId === this.game) {
      this.paint(panelHead(title, '', false) + `<h3>${tr`Ты ждёшь соперника · ${stakeText(mine.stakeUnits)}`}</h3><p>${t('Можно гулять по этажу. Когда соперник сядет, игра откроется сама. Деньги пока не списаны.')}</p>
        <div class="player-menu-cards"><button type="button" class="plain" data-withdraw="${mine.id}" data-key="withdraw" ${pending ? 'disabled' : ''}>${t('Снять вызов')}</button></div>`);
      return;
    }
    const seat = this.table && this.scene.tableStatus.known, button = seat ? t('Сесть и ждать') : t('Ждать');
    if (this.own) { this.paint(stakeHead(this.game) + stakeButtons(this.game, true, balance, button, '', pending)); return; }
    const offers = seat ? [] : this.waiting(this.game).filter(c => c.creatorId !== self);
    const rows = offers.slice(0, SHOWN).map(c => `<li><div><b>${escapeHtml(c.creatorName)}</b><small>${this.level(c.creatorId)}</small></div><button type="button" data-play="${c.id}" data-key="${c.id}" ${pending || BigInt(c.stakeUnits) > balance ? 'disabled' : ''}>${tr`Сыграть за ${stakeText(c.stakeUnits)}`}</button></li>`).join('');
    const status = !this.client.connected || !snapshot ? t('Нет связи с залом.') : mine && !isTableOffer(mine) ? t('Ты уже ждёшь ответа на приглашение.') : '';
    this.paint(panelHead(title, seat && isTableGame(this.game) ? freeCount(this.scene.tableStatus, this.game) : t('1 на 1'), false)
      + (rows ? `<h3>${t('Ждут соперника')}</h3><ul class="table-menu-offers">${rows}</ul>` + (offers.length > SHOWN ? `<p>${tr`И ещё ${offers.length - SHOWN}. Все вызовы есть в окне «Поединки».`}</p>` : '') + `<h3>${t('Или жди своего')}</h3>` : `<h3>${seat ? t('Сесть и ждать соперника, ставка в USDT') : t('Ждать соперника со ставкой, USDT')}</h3>`)
      + (status ? `<p role="status">${status}</p>` : stakeButtons(this.game, false, balance, button, mine ? tr`Вызов за столом «${t(PVP_GAMES[mine.gameId])}» будет снят.` : seat ? t('Над столом все увидят, что ты ждёшь. Сесть напротив может любой. Деньги спишутся, когда игра начнётся. Победитель получает банк минус 5%.') : t('Над столом все увидят твой вызов. Деньги спишутся, когда игра начнётся. Победитель получает банк минус 5%.'), pending)));
  }
  /** A table that is not free has its own short view. Returns false when the player may sit down here. */
  private renderTable(table: GameTable, mine: PvpChallenge | undefined, pending: boolean) {
    const status = this.scene.tableStatus, game = table.game, row = status.match(table.id), title = t(PVP_GAMES[game]);
    if (!row && !status.sitting(table.id)) return false;
    const other = status.free(game)[0], head = panelHead(title, freeCount(status, game), false);
    if (row?.status === 'open' && row.match === mine?.id) {
      this.paint(head + `<h3>${tr`Ты ждёшь соперника · ${stakeText(row.stakeUnits)}`}</h3><p>${t('Сиди за столом: когда соперник сядет, игра откроется сама. Если встать, вызов снимется. Деньги пока не списаны.')}</p>
        <div class="player-menu-cards"><button type="button" class="plain" data-withdraw="${row.match}" data-key="withdraw" ${pending ? 'disabled' : ''}>${t('Снять вызов')}</button></div>`);
      return true;
    }
    const offer = row?.status === 'open' ? this.client.snapshot?.challenges.find(c => c.id === row.match) : undefined;
    if (offer && this.other(offer.id)) {
      this.paint(head + `<h3>${tr`${escapeHtml(cutName(offer.creatorName, 18))} ждёт соперника`}</h3><p>${t(MIXED_BALANCES)}</p>`
        + (other ? `<div class="player-menu-cards"><button type="button" data-free="${other.id}" data-key="free">${t('К свободному столу')}</button></div>` : ''));
      return true;
    }
    if (offer) {
      const poor = BigInt(offer.stakeUnits) > balanceOf(this.client.snapshot);
      this.paint(head + `<h3>${t('Ждёт соперника')}</h3><ul class="table-menu-offers"><li><div><b>${escapeHtml(offer.creatorName)}</b><small>${this.level(offer.creatorId)}</small></div><button type="button" data-play="${offer.id}" data-key="play" ${pending || poor || offer.disconnected.length ? 'disabled' : ''}>${tr`Сыграть за ${stakeText(offer.stakeUnits)}`}</button></li></ul><p>${poor ? t('Недостаточно USDT для ставки.') : t('Ты сядешь напротив. Деньги спишутся, когда за столом будут оба.')}</p>`);
      return true;
    }
    const names = row?.names.map(name => escapeHtml(cutName(name, 18)));
    this.paint(head + `<h3>${names ? row!.status === 'playing' ? tr`Играют ${names[0]} и ${names[1]}` : tr`${names[0]} и ${names[1]} идут сюда` : t('За столом ещё сидят')}</h3><p>${other ? t('Этот стол занят, но есть свободный.') : allBusy(game)}</p>`
      + (other ? `<div class="player-menu-cards"><button type="button" data-free="${other.id}" data-key="free">${t('К свободному столу')}</button></div>` : ''));
    return true;
  }
  protected press(button: HTMLButtonElement) {
    if (button.dataset.free) { const table = gameTable(button.dataset.free); this.close(); if (table) this.scene.approachActivity(table.game, table); return; }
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
  private wait(stakeUnits: string) { this.close(); this.actions.wait(this.game, stakeUnits, this.table && this.scene.tableStatus.known ? this.table.id : undefined); }
}
