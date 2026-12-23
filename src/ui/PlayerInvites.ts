import type { RoomScene } from '../game/RoomScene';
import type { PvpClient } from '../network/PvpClient';
import { PVP_GAMES, isDeferredPvp, isFreePvp, isNegotiatedPvp, isTableOffer, type PvpChallenge, type PvpGameId } from '../shared/pvp';
import { language, t, tr } from '../i18n/index';
import { isTableGame } from '../shared/gameTables';
import { allBusy, freeCount } from './tableTexts';
import { placeInHall } from './hallAnchor';
import { PVP_ICONS, stakeText } from './pvpIcons';
import { PLAY_ONLY } from '../shared/cashBalance';
import { cashGamesShown } from '../network/apiBase';
import './player-menu.css';

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (units: string) => stakeText(units) + ' USDT';
const INVITED: Record<PvpGameId, string> = {
  hockey: t('зовёт в аэрохоккей'), pool: t('зовёт в бильярд'), chess: t('зовёт в шахматы'), durak: t('зовёт в подкидного дурака'),
  'transfer-durak': t('зовёт в переводного дурака'), 'crazy-eights': t('зовёт в восьмёрки'), 'tsu-e-fa': t('зовёт в цу-е-фа'),
};
/** Where a player is on the way to the table of the match. */
export type TableTrip = 'walking' | 'strayed' | 'waiting' | 'failed';
type Actions = { /** Walks to the own place, or loads the game again. */ go: () => void; trip: () => TableTrip; accept: (id: string) => void; cancel: (id: string) => void; /** The result window, when it may hold the card. */ resultHost: () => HTMLElement | null; /** The player is in a game that an invitation must not cover. */ playing: () => boolean };

/** The card of a received invitation and the "waiting for an answer" pill. Neither stops the player from walking. */
export class PlayerInvites {
  private card = document.createElement('section');
  private pill = document.createElement('div');
  private waiting?: { id: string; name: string; table: boolean }; private frame = 0; private following = ''; private arriving = '';
  constructor(private scene: RoomScene, private client: PvpClient, private actions: Actions) {
    this.card.id = 'pvp-incoming'; this.card.className = 'player-invite'; this.card.hidden = true; this.card.setAttribute('role', 'dialog'); this.card.setAttribute('aria-labelledby', 'pvp-incoming-title');
    this.pill.id = 'pvp-waiting'; this.pill.className = 'player-waiting'; this.pill.hidden = true; this.pill.setAttribute('role', 'status');
    document.body.append(this.card, this.pill);
    this.card.onclick = event => {
      event.stopPropagation(); // The card may stand inside another window.
      const button = (event.target as Element).closest('button'), id = this.card.dataset.match; if (!button || !id) return;
      if ('accept' in button.dataset) this.actions.accept(id); else if ('decline' in button.dataset) this.actions.cancel(id); else window.dispatchEvent(new Event('royal-open-wallet'));
    };
    this.pill.onclick = event => { const button = (event.target as Element).closest('button'); if (!button) return; if ('go' in button.dataset) this.actions.go(); else if (this.arriving) this.actions.cancel(this.arriving); else if (this.waiting) this.actions.cancel(this.waiting.id); };
  }
  private name(accountId: string | null) { return this.client.snapshot?.people.find(p => p.accountId === accountId)?.name ?? t('Игрок'); }
  private session(accountId: string | null) { return this.client.snapshot?.people.find(p => p.accountId === accountId)?.sessionId ?? ''; }
  /** The invitation addressed to this player that still waits for an answer. */
  incoming() { return this.client.snapshot?.challenges.find(c => c.status === 'open' && c.targetId === this.client.accountId && c.creatorId !== this.client.accountId); }
  tick() {
    const self = this.client.accountId, active = this.client.snapshot?.active, invitation = this.incoming();
    this.finishWaiting(active);
    const busy = !!active && ['arriving', 'playing'].includes(active.status);
    this.scene.setInviteMark(invitation ? this.session(invitation.creatorId) : '', invitation?.gameId);
    this.renderCard(busy ? undefined : invitation);
    const mine = active?.status === 'open' && active.creatorId === self && (active.targetId || isTableOffer(active)) ? active : undefined;
    if (mine) this.waiting = { id: mine.id, name: this.name(mine.targetId), table: isTableOffer(mine) };
    this.arriving = active?.status === 'arriving' && active.table ? active.id : '';
    this.renderPill(this.arriving ? active! : mine);
  }
  private finishWaiting(active: PvpChallenge | null | undefined) {
    const waiting = this.waiting; if (!waiting || active?.id === waiting.id && active.status === 'open') return;
    if (active) this.waiting = undefined;
    if (active?.id !== waiting.id) return;
    if (active.reason === 'left') this.scene.onNotice(t('Ты ушёл от стола, вызов снят. Деньги не списаны.'));
    else if (waiting.table && active.reason === 'expired') this.scene.onNotice(t('За столом никто не сел. Деньги не списаны.'));
    else if (active.declined) this.scene.onNotice(tr`${waiting.name} сейчас не играет. Деньги не списаны.`);
    else if (active.reason === 'expired') this.scene.onNotice(tr`${waiting.name} не отвечает. Деньги не списаны.`);
  }
  private renderCard(c?: PvpChallenge) {
    // Everything outside the upper window is inert, so the card moves into it.
    const open = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('dialog[open]') ?? document.querySelector('dialog[open]');
    const result = open && this.actions.resultHost(), host = result || (open?.id === 'pvp-dialog' ? null : open ?? document.body);
    if (!c || !this.client.connected || !host || open && this.actions.playing()) { this.card.hidden = true; return; }
    this.card.classList.toggle('over', host === open);
    if (this.card.parentElement !== host) host.append(this.card);
    const active = this.client.snapshot?.active, again = active?.status === 'finished' && [active.creatorId, active.opponentId].includes(c.creatorId) && active.gameId === c.gameId;
    const busy = !!this.client.pending, wallet = this.client.snapshot?.wallet;
    const closed = !isFreePvp(c) && cashGamesShown(), poor = !closed && !isFreePvp(c) && wallet?.state === 'assigned' && BigInt(wallet.balanceUnits) < BigInt(c.stakeUnits);
    const negotiated = isNegotiatedPvp(c) && !c.offeredStake, status = this.scene.tableStatus, limited = status.known && isTableGame(c.gameId) ? c.gameId : undefined, author = this.session(c.creatorId), full = !!limited && !status.free(limited, author).length;
    const terms = negotiated ? t('Ставку от 0,10 USDT вы выберете вместе в окне игры.') : isFreePvp(c) ? t('Бесплатная игра. Без списаний и комиссии.')
      : tr`Ставка ${money(c.stakeUnits)}, победителю ${money(c.payoutUnits)}.` + (full ? ' ' + allBusy(limited!) : limited ? ' ' + freeCount(status, limited, author) + '.' : isDeferredPvp(c) ? '' : ' ' + t('Играть нужно за столом.'));
    const html = `<div class="player-invite-row">${PVP_ICONS[c.gameId]}<div><h2 id="pvp-incoming-title">${escape(c.creatorName)} ${again ? t('хочет ещё раз') : INVITED[c.gameId]}</h2><p>${closed ? t(PLAY_ONLY) : poor ? t('Недостаточно USDT для ставки.') : terms}</p></div></div>
      <div class="player-invite-actions">${closed ? '' : poor ? `<button type="button" class="main" data-wallet>${t('Пополнить USDT')}</button>` : `<button type="button" class="main" data-accept ${busy || full ? 'disabled' : ''}>${full ? t('Столы заняты') : negotiated || isFreePvp(c) ? t('Играть') : tr`Играть за ${stakeText(c.stakeUnits)}`}</button>`}<button type="button" data-decline ${busy ? 'disabled' : ''}>${language === 'en' ? 'No' : 'Нет'}</button></div><i data-time></i>`;
    if (this.card.dataset.render !== html) {
      const key = this.card.contains(document.activeElement) ? ['accept', 'decline'].find(name => name in (document.activeElement as HTMLElement).dataset) : '';
      this.card.dataset.render = html; this.card.innerHTML = html;
      if (key) this.card.querySelector<HTMLElement>(`[data-${key}]`)?.focus({ preventScroll: true });
    }
    this.card.dataset.match = c.id; this.card.hidden = false;
    // The chat takes the right side of a wide screen, so the card is centred on the hall.
    const hall = document.querySelector('#game')!.getBoundingClientRect();
    this.card.style.left = host === document.body && hall.width > 300 ? Math.round(hall.left + hall.width / 2) + 'px' : '';
    this.card.querySelector<HTMLElement>('[data-time]')!.style.width = Math.max(0, Math.min(100, (c.expiresAt - this.client.now()) / (c.expiresAt - c.createdAt) * 100)) + '%';
  }
  private renderPill(c?: PvpChallenge) {
    if (!c || document.querySelector('dialog[open]') || document.querySelector('.player-menu:not([hidden])') || !c.targetId && !this.arriving && !this.card.hidden) { this.pill.hidden = true; cancelAnimationFrame(this.frame); this.following = ''; return; }
    let html = '', time = '';
    if (this.arriving) {
      const left = Math.max(0, Math.ceil((c.expiresAt - this.client.now()) / 1000)), clock = '<b data-left></b>', trip = this.actions.trip();
      time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      const text = trip === 'waiting' ? tr`Ты за столом, ждём соперника. Осталось ${clock}` : trip === 'failed' ? t('Игра не загрузилась. Деньги не списаны.') : trip === 'strayed' ? tr`Стол ваш. Подойди к нему за ${clock}` : tr`Стол ваш, идём к нему. Осталось ${clock}`;
      html = `${PVP_ICONS[c.gameId]}<span>${text}<small>${t('Деньги не списаны')}</small></span>${trip === 'strayed' || trip === 'failed' ? `<button type="button" class="main" data-go>${trip === 'failed' ? t('Повторить') : t('К столу')}</button>` : ''}<button type="button" ${this.client.pending ? 'disabled' : ''}>${t('Отменить')}</button>`;
    } else html = `${PVP_ICONS[c.gameId]}<span>${c.targetId ? tr`Ждём ответа · ${escape(this.name(c.targetId))}` : tr`Ждём соперника за столом · ${stakeText(c.stakeUnits)}`}</span><button type="button" ${this.client.pending ? 'disabled' : ''}>${t('Отозвать')}</button>`;
    if (this.pill.dataset.render !== html) { this.pill.dataset.render = html; this.pill.innerHTML = html; }
    // Only the text of the clock changes every second: new buttons would lose a press and the focus.
    const left = this.pill.querySelector('[data-left]'); if (left && left.textContent !== time) left.textContent = time;
    this.pill.hidden = false;
    const first = !this.following; this.following = this.arriving ? 'table' : c.targetId ?? 'table'; if (first) this.follow();
  }
  private follow = () => { if (this.pill.hidden) return; placeInHall(this.pill, this.following === 'table' ? null : this.scene.playerAnchor(this.session(this.following))); this.frame = requestAnimationFrame(this.follow); };
  reset() { this.waiting = undefined; this.arriving = ''; this.card.hidden = this.pill.hidden = true; this.following = ''; cancelAnimationFrame(this.frame); this.scene.setInviteMark(''); }
  destroy() { this.reset(); this.card.remove(); this.pill.remove(); }
}
