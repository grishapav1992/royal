import { cardLabel, cardSuit, PVP_GAMES, type PvpCardGameId, type PvpCardMove, type PvpCardView } from '../shared/pvp';
import type { GameModuleContextV1 } from '../modules/GameHostContract';
import { cardFace } from './cardFace';
import { cardName, t, tr } from './cardDuelEn';

type CardMove = Extract<PvpCardMove, { card: number }>;
const SUITS = ['♠', '♥', '♦', '♣'] as const;
const SUIT_NAMES = [t('Пики'), t('Червы'), t('Бубны'), t('Трефы')];
const SUIT_GENITIVE = [t('пиковой'), t('червовой'), t('бубновой'), t('трефовой')];
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const face = (card: number, className = '', label = '') => cardFace(cardName(cardLabel(card)), className, label);
const isCardMove = (move: PvpCardMove): move is CardMove => 'card' in move;
const LABELS: Record<string, string> = { attack: t('Атаковать'), defend: t('Покрыть'), transfer: t('Перевести →'), play: t('Сыграть'), take: t('Взять карты'), draw: t('Взять из колоды'), pass: t('Пропустить ход') };

/** Two-player card table. The server sends the allowed moves; this view only lets the player pick one of them. */
export class CardDuelView {
  private unsubscribe: () => void;
  private target = 0;
  private pick: number | null = null;
  private suitFor: number | null = null;
  private renderKey = '';
  constructor(private root: HTMLElement, private id: PvpCardGameId, private context: NonNullable<GameModuleContextV1['pvp']>) {
    this.unsubscribe = context.subscribe(() => this.render()); this.render();
  }

  private hint(view: PvpCardView, mine: boolean, options: CardMove[]): string {
    if (view.phase === 'finished') return view.winner === null ? t('Ничья, ставки возвращены') : view.winner === view.self ? t('Ты выиграл партию') : t('Партия за соперником');
    if (!mine) return view.collecting ? t('Соперник берёт карты') : t('Ход соперника');
    if (view.collecting) return t('Соперник берёт карты: можно подкинуть');
    const open = view.table[this.target];
    if (open && open.defense === undefined && options.some(m => m.kind === 'defend')) {
      const suit = cardSuit(open.attack);
      return tr`Покрой <span>${escape(cardName(cardLabel(open.attack)))}</span>: старшей ${SUIT_GENITIVE[suit]}${view.trump !== null && cardSuit(view.trump) !== suit ? t(' или козырем') : ''}`;
    }
    if (options.some(m => m.kind === 'play')) return tr`Сыграй в масть <span>${SUITS[view.suit]}</span> или в ранг верхней карты`;
    if (options.some(m => m.kind === 'attack')) return view.table.length ? t('Подкинь карту того же ранга или скажи «Бито»') : t('Твой заход: выбери карту');
    return t('Твой ход');
  }

  private render(force = false) {
    const snapshot = this.context.get(), view = snapshot?.cards, match = snapshot?.active;
    if (!view || view.gameId !== this.id || !match) {
      this.renderKey = '';
      this.root.innerHTML = t('<section class="rc-game rc-pvp"><div class="rc-felt"><p class="rc-empty">Стол готов. Партия начнётся после подтверждения обоих игроков.</p></div></section>');
      return;
    }
    const busy = this.context.busy();
    if (!view.table[this.target] || view.table[this.target]!.defense !== undefined) this.target = Math.max(0, view.table.findIndex(pair => pair.defense === undefined));
    const cardMoves = view.moves.filter(isCardMove), actions = view.moves.filter(m => !isCardMove(m));
    if (this.pick !== null && !cardMoves.some(m => m.card === this.pick)) this.pick = null;
    if (this.suitFor !== null && !cardMoves.some(m => m.card === this.suitFor)) this.suitFor = null;
    const key = [match.id, view.revision, match.status, busy, this.target, this.pick, this.suitFor].join(':');
    if (!force && this.renderKey === key) return;
    this.renderKey = key;
    const mine = view.phase !== 'finished' && view.actor === view.self;
    const playable = new Set(cardMoves.map(m => m.card));
    const otherName = String(view.self === 0 ? match.opponentName : match.creatorName);
    const eights = this.id === 'crazy-eights';

    const opponent = tr`<div class="rc-seat ${!mine && view.phase !== 'finished' ? 'active' : ''}"><span class="rc-ava" aria-hidden="true">${escape(otherName.trim().charAt(0).toUpperCase() || '?')}</span><span class="nm"><b>${escape(otherName)}</b><small>${tr`${view.opponentCount} карт`}</small></span><span class="rc-turn">${view.phase === 'finished' ? t('Партия окончена') : mine ? t('Ждёт') : view.collecting ? t('Берёт') : t('Ходит')}</span></div>
      <div class="rc-opp-hand" role="img" aria-label="Закрытые карты соперника: ${view.opponentCount}">${Array.from({ length: Math.min(view.opponentCount, 10) }, () => cardFace(undefined, '', t('Карта соперника'))).join('')}</div>`;

    const deck = eights
      ? tr`<div class="rc-deck">${view.stockCount ? cardFace(undefined, 'stock', t('Колода')) : ''}<span class="rc-count">Колода ${view.stockCount}</span></div>`
      : tr`<div class="rc-deck">${view.trump !== null ? tr`<span class="rc-badge">Козырь ${SUITS[cardSuit(view.trump)]}</span>${view.stockCount ? face(view.trump, 'trump', t('Козырь')) : ''}` : tr`<span class="rc-badge">Козырь ${SUITS[view.suit]}</span>`}${view.stockCount > 1 ? cardFace(undefined, 'stock', t('Колода')) : ''}<span class="rc-count">Колода ${view.stockCount}</span></div>`;
    const bito = `<div class="rc-bito ${view.discardCount ? '' : 'empty'}" role="img" aria-label="${eights ? tr`Сброс: ${view.discardCount}` : tr`Бито: ${view.discardCount}`}">${view.discardCount ? cardFace(undefined) + (view.discardCount > 1 ? cardFace(undefined) : '') : ''}<span class="rc-count">${eights ? tr`Сброс ${view.discardCount}` : tr`Бито ${view.discardCount}`}</span></div>`;

    let middle: string;
    if (eights) {
      const top = view.table.at(-1)?.attack;
      middle = tr`<div class="rc-pile">${top === undefined ? '<span class="rc-mark">ROYAL</span>' : face(top, '', t('Верхняя карта'))}<div class="rc-suitnow">Масть<b class="${view.suit === 1 || view.suit === 2 ? 'red' : ''}">${SUITS[view.suit]}</b>${SUIT_NAMES[view.suit]}</div></div>`;
    } else {
      middle = `<div class="rc-bouts">${view.table.length ? view.table.map((pair, index) => {
        const open = pair.defense === undefined, target = open && index === this.target && mine && cardMoves.some(m => m.kind === 'defend');
        return tr`<button type="button" class="rc-bout ${target ? 'target' : ''}" data-target="${index}" aria-label="Атака ${escape(cardName(cardLabel(pair.attack)))}${open ? t(', не покрыта') : tr`, покрыта ${escape(cardName(cardLabel(pair.defense!)))}`}" ${busy || !open ? 'disabled' : ''}>${face(pair.attack)}${open ? (target ? t('<span class="rc-slot" aria-hidden="true">Покрой</span>') : '') : face(pair.defense!, 'def')}</button>`;
      }).join('') : '<span class="rc-mark">ROYAL</span>'}</div>`;
    }

    let message = this.hint(view, mine, cardMoves);
    if (this.pick !== null) {
      const pick = this.pick, kinds = [...new Set(cardMoves.filter(m => m.card === pick).map(m => m.kind))];
      const open = view.table[this.target], trumpCover = view.trump !== null && cardSuit(pick) === cardSuit(view.trump) && !!open && cardSuit(open.attack) !== cardSuit(view.trump);
      message = tr`<span>${escape(cardName(cardLabel(pick)))}</span>${kinds.map(kind => `<button type="button" class="${kind === 'transfer' ? 't' : ''}" data-kind="${kind}" ${busy ? 'disabled' : ''}>${LABELS[kind]}${kind === 'defend' && trumpCover ? t(' козырем') : ''}</button>`).join('')}<button type="button" data-cancel ${busy ? 'disabled' : ''}>Отмена</button>`;
    }

    const hand = view.hand.map(value => {
      const ok = mine && playable.has(value);
      return `<button type="button" class="rc-hold" data-card="${value}" aria-label="${escape(cardName(cardLabel(value)))}${ok ? '' : t(', сейчас нельзя сыграть')}" ${ok && !busy ? '' : 'disabled'}>${face(value, this.pick === value || this.suitFor === value ? 'pick' : ok ? 'ok' : mine ? 'dim' : '')}</button>`;
    }).join('');
    const turnLabel = view.phase === 'finished' ? (view.winner === view.self ? t('Победа') : view.winner === null ? t('Ничья') : t('Поражение')) : mine ? t('Твой ход') : t('Ждём');
    const me = tr`<div class="rc-seat ${mine ? 'active' : ''}"><span class="rc-ava" aria-hidden="true">${t('Ты').charAt(0)}</span><span class="nm"><b>Ты · ${escape(t(PVP_GAMES[this.id]))}</b><small>${tr`${view.hand.length} карт`}</small></span><span class="rc-turn">${turnLabel}</span></div>`;
    const buttons = actions.map(move => `<button type="button" class="${move.kind === 'done' || move.kind === 'pass' ? 'main' : ''}" data-action="${move.kind}" ${busy ? 'disabled' : ''}>${move.kind === 'done' ? (view.collecting ? t('Хватит подкидывать') : t('Бито')) : LABELS[move.kind]}</button>`).join('');
    const suitChoices = this.suitFor === null ? [] : [...new Set(cardMoves.filter(m => m.card === this.suitFor && m.suit !== undefined).map(m => m.suit!))].sort();
    const suits = this.suitFor === null ? '' : tr`<div class="rc-suitpick" role="dialog" aria-label="Выбор масти"><h3>Восьмёрка меняет масть</h3><p>Какую масть заказать сопернику?</p><div>${suitChoices.map(suit => `<button type="button" class="${suit === 1 || suit === 2 ? 'red' : ''}" data-suit="${suit}" ${busy ? 'disabled' : ''}>${SUITS[suit]}<small>${SUIT_NAMES[suit]}</small></button>`).join('')}</div><button type="button" data-cancel>Отмена</button></div>`;
    const rules = eights
      ? t('Сбрось все карты первым. Играй в масть или в ранг верхней карты. Восьмёрка меняет масть. За ход можно взять одну карту; если после этого есть допустимая карта, её нужно сыграть. Последняя карта объявляется автоматически.')
      : tr`Колода 36 карт, по шесть карт в руке. Покрывай старшей картой той же масти или козырем. Подкидывать можно ранги со стола, не больше шести карт и не больше исходного числа карт защитника. После взятия нападающий может подкинуть ещё карты. ${this.id === 'transfer-durak' ? t('Переводить можно только до первого покрытия, картой того же ранга, если у нового защитника хватает карт.') : ''} Обмена козырной шестёрки нет. Если оба избавились от карт одновременно, ничья.`;
    const rulesOpen = this.root.querySelector<HTMLDetailsElement>('.rc-rules')?.open ? 'open' : '';

    this.root.innerHTML = tr`<section class="rc-game rc-pvp ${this.id}" aria-label="${escape(t(PVP_GAMES[this.id]))}"><div class="rc-felt">
      ${opponent}
      <div class="rc-mid">${deck}${middle}${bito}</div>
      <p class="rc-msg" role="status">${message}</p>
      <div class="rc-hand" role="group" aria-label="Твои карты">${hand}</div>
      ${me}
      <div class="rc-actions"><button type="button" class="rc-tool" data-rules aria-label="Правила стола" title="Правила стола">?</button>${buttons}</div>
      <details class="rc-rules" ${rulesOpen}><summary>Правила стола</summary><p>${rules}</p><p>На ход 60 секунд. При ничьей ставки возвращаются. Комиссия с выигранного банка: 5%.</p></details>
      ${suits}</div></section>`;

    const send = (move: PvpCardMove) => { this.pick = null; this.suitFor = null; this.context.move(move); };
    const targeted = (moves: CardMove[]) => moves.find(m => m.target === undefined || m.target === this.target) ?? moves[0];
    this.root.querySelectorAll<HTMLButtonElement>('[data-target]').forEach(button => button.onclick = () => { this.target = Number(button.dataset.target); this.render(true); });
    this.root.querySelectorAll<HTMLButtonElement>('[data-card]').forEach(button => button.onclick = () => {
      const card = Number(button.dataset.card), options = cardMoves.filter(m => m.card === card);
      if (!options.length) return;
      if (new Set(options.map(m => m.kind)).size > 1) { this.pick = this.pick === card ? null : card; this.suitFor = null; this.render(true); return; }
      if (new Set(options.filter(m => m.suit !== undefined).map(m => m.suit)).size > 1) { this.suitFor = card; this.pick = null; this.render(true); return; }
      const move = targeted(options); if (move) send(move);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-kind]').forEach(button => button.onclick = () => {
      const move = targeted(cardMoves.filter(m => m.card === this.pick && m.kind === button.dataset.kind)); if (move) send(move);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-suit]').forEach(button => button.onclick = () => {
      const move = cardMoves.find(m => m.card === this.suitFor && m.suit === Number(button.dataset.suit)); if (move) send(move);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-cancel]').forEach(button => button.onclick = () => { this.pick = null; this.suitFor = null; this.render(true); });
    this.root.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(button => button.onclick = () => { const move = actions.find(m => m.kind === button.dataset.action); if (move) send(move); });
    this.root.querySelector<HTMLButtonElement>('[data-rules]')!.onclick = () => { const details = this.root.querySelector<HTMLDetailsElement>('.rc-rules'); if (details) details.open = !details.open; };
  }
  destroy() { this.unsubscribe(); this.root.replaceChildren(); }
}
