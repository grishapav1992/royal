import { t as translateText } from '../i18n/index';
import type { DealerAction } from '../shared/cardTables';
import { DEALER_SIZE } from '../game/dealerArt';
import { drawVice, loadViceArt, viceForGame, type Vice, type ViceAction } from '../game/viceDealers';
import { drawBandDecor, loadViceDecor } from '../game/viceDecor';
import { playViceVoice, stopViceVoices } from '../game/viceVoices';
import { CARD_DEALER_EVENT, type CardDealerSnapshot } from './CardDealerStage';
import './vice-dealers.css';

/**
 * Presentation hypothesis for this table, not a payout rule: a return of at least five times the stake gets the
 * bigger reaction. A returned stake (return equal to the stake) is never celebrated.
 */
const BIG_WIN_MULTIPLE = 5n;

type Line = 'welcome' | 'pending' | 'waiting' | 'turn' | 'dealt' | 'win' | 'bigwin' | 'lose' | 'push';
/** The shared stage's status texts, mapped to the character line shown instead. */
const STATUS: [string, Line][] = [
  ['Добро пожаловать за стол', 'welcome'], ['Проверяем сохранённый ход', 'pending'], ['Ожидаем подтверждение', 'waiting'],
  ['Твой ход, карты на столе', 'turn'], ['Карты розданы', 'dealt'], ['Поздравляю с выигрышем', 'win'], ['Раздача завершена', 'lose'], ['Ставка возвращена', 'push'],
];
const LINES: Record<Vice, Record<Line, string>> = {
  gluttony: {
    welcome: 'Садись, только пончики мои', pending: 'Жую и проверяю ход', waiting: 'Секунду, дожую', turn: 'Твой ход, а я перекушу',
    dealt: 'Карты сладкие, как глазурь', win: 'Эх, это был мой обед', bigwin: 'Ты съел всю мою кассу!', lose: 'Ням, твоя ставка вкусная', push: 'Ни туда ни сюда, как диета',
  },
  lust: {
    welcome: 'Присаживайся поближе, милый', pending: 'Не торопись, я проверяю', waiting: 'Ммм, жду подтверждения', turn: 'Твой ход, удиви меня',
    dealt: 'Карты легли, как шёлк', win: 'Ох, какой ты везучий', bigwin: 'Кажется, я влюбилась!', lose: 'Не грусти, красавчик', push: 'Скучно. Ставка вернулась',
  },
  sloth: {
    welcome: 'А? Да, садись…', pending: 'Проверяю… медленно', waiting: 'Жду. Мне не сложно', turn: 'Твой ход. Не спеши',
    dealt: 'Раздал. Можно поспать?', win: 'Ну вот, разбудил', bigwin: 'Я даже проснулся!', lose: 'Отлично, можно вздремнуть', push: 'Всё вернулось. Лень считать',
  },
  wrath: {
    welcome: 'Садись. Только без глупостей', pending: 'Проверяю. Не зли меня', waiting: 'Жду. Терпение кончается', turn: 'Ходи уже!',
    dealt: 'Карты на столе. Быстро!', win: 'Да как так-то?!', bigwin: 'Это возмутительно!!!', lose: 'Ха! Так тебе и надо', push: 'Ничья? Подозрительно',
  },
};

/**
 * Host-only layer over the card dealer stage for the four painted vice dealers. The shared stage keeps deciding
 * the confirmed dealer action and status; this layer reads them and only paints, speaks a character line and
 * plays a short sound. It never sends a game action and leaves the shared stage source, which game modules also
 * bundle, unchanged.
 */
export class ViceDealerStage {
  private readonly vice: Vice;
  private readonly root: HTMLElement;
  private readonly portrait = document.createElement('canvas');
  private readonly decor = document.createElement('canvas');
  private readonly line = document.createElement('span');
  private readonly media = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly observer: MutationObserver;
  private readonly statusObserver?: MutationObserver;
  private readonly resize: ResizeObserver;
  private readonly idleOffset = Math.random() * 30;
  private action: ViceAction = 'idle';
  private started = performance.now();
  private frame?: number;
  private last?: CardDealerSnapshot;
  private dealtAt = -Infinity;
  private destroyed = false;
  private unwatch: (() => void)[];
  private motionChanged = () => this.restart();
  private snapshot = (event: Event) => { const s = (event as CustomEvent<CardDealerSnapshot>).detail; if (s?.gameId === this.root.dataset.cardDealer) this.last = s; };

  static attach(container: HTMLElement, gameId: string, gameHost: HTMLElement): ViceDealerStage | undefined {
    const vice = viceForGame(gameId), root = container.querySelector<HTMLElement>(`.card-dealer-stage[data-card-dealer="${gameId}"]`);
    return vice && root ? new ViceDealerStage(root, vice, gameHost) : undefined;
  }
  private constructor(root: HTMLElement, vice: Vice, private readonly gameHost: HTMLElement) {
    this.root = root; this.vice = vice;
    const original = root.querySelector<HTMLCanvasElement>('canvas.card-dealer-portrait');
    this.portrait.width = DEALER_SIZE.width * 3; this.portrait.height = DEALER_SIZE.height * 3;
    this.portrait.className = 'card-dealer-portrait vice-dealer-portrait'; this.portrait.setAttribute('role', 'img');
    this.portrait.setAttribute('aria-label', original?.getAttribute('aria-label') ?? '');
    original?.setAttribute('aria-hidden', 'true');
    this.decor.className = 'vice-dealer-decor'; this.decor.setAttribute('aria-hidden', 'true');
    root.classList.add('is-vice-dealer'); root.dataset.vice = vice;
    if (original) original.after(this.portrait); else root.append(this.portrait);
    root.querySelector('.card-dealer-caption')?.before(this.decor);
    // The shared status stays available to screen readers; the character line is its visible, decorative twin.
    const status = root.querySelector<HTMLElement>('.card-dealer-status');
    this.line.className = 'vice-dealer-line'; this.line.setAttribute('aria-hidden', 'true'); status?.after(this.line);
    if (status) { this.statusObserver = new MutationObserver(() => this.statusChanged(status)); this.statusObserver.observe(status, { childList: true, characterData: true, subtree: true }); this.statusChanged(status); }
    gameHost.addEventListener(CARD_DEALER_EVENT, this.snapshot);
    this.action = this.fromStage(false);
    // The shared stage writes every confirmed action change to this attribute, including a repeat of the same action.
    this.observer = new MutationObserver(() => this.setAction(this.fromStage(true)));
    this.observer.observe(root, { attributes: true, attributeFilter: ['data-dealer-action'] });
    this.resize = new ResizeObserver(() => this.sizeDecor()); this.resize.observe(root);
    this.media.addEventListener('change', this.motionChanged);
    this.sizeDecor();
    // A moving dealer picks up new pictures with its next frame; a still one is drawn again.
    const arrived = () => { if (this.frame === undefined) this.draw(performance.now()); };
    this.unwatch = [loadViceArt(arrived), loadViceDecor(arrived)];
    this.restart();
  }
  private isBig() {
    const s = this.last; if (!s) return false;
    const spent = BigInt(s.spentUnits), returned = BigInt(s.returnedUnits);
    return spent > 0n && returned >= spent * BIG_WIN_MULTIPLE;
  }
  private fromStage(live: boolean): ViceAction {
    const action = (this.root.dataset.dealerAction as DealerAction | undefined) ?? 'idle', s = this.last;
    // A finished round that returned exactly the stake leaves the shared action at idle; it gets one unimpressed look.
    if (action === 'idle' && s?.sessionId && !s.active && !s.busy && !s.pending && BigInt(s.spentUnits) > 0n && s.spentUnits === s.returnedUnits) return 'push';
    return action === 'win' && live && this.isBig() ? 'bigwin' : action;
  }
  private setAction(next: ViceAction) {
    // Sounds belong to a fresh round only: a result restored when the window opens stays silent.
    const now = performance.now(); if (next === 'deal') this.dealtAt = now;
    const fresh = next === 'deal' || (next !== 'idle' && now - this.dealtAt < 3000);
    this.action = next; this.restart();
    if (fresh) playViceVoice(this.vice, next);
  }
  private statusChanged(status: HTMLElement) {
    const text = status.textContent ?? '', match = STATUS.find(([source]) => translateText(source) === text);
    const key: Line | undefined = match?.[1] === 'win' && this.isBig() ? 'bigwin' : match?.[1];
    this.line.textContent = key ? translateText(LINES[this.vice][key]) : text;
  }
  private restart() { this.started = performance.now(); this.stop(); this.draw(this.started); }
  private stop() { if (this.frame !== undefined) cancelAnimationFrame(this.frame); this.frame = undefined; }
  private sizeDecor() {
    const ratio = Math.min(2, window.devicePixelRatio || 1), w = Math.max(1, Math.round(this.root.clientWidth * ratio)), h = Math.max(1, Math.round(this.root.clientHeight * ratio));
    if (this.decor.width !== w || this.decor.height !== h) { this.decor.width = w; this.decor.height = h; if (this.frame === undefined) this.draw(performance.now()); }
  }
  private draw(now: number) {
    if (this.destroyed) return;
    const reduced = this.media.matches, t = (now - this.started) / 1000;
    const ctx = this.portrait.getContext('2d')!; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.portrait.width, this.portrait.height);
    ctx.scale(this.portrait.width / DEALER_SIZE.width, this.portrait.height / DEALER_SIZE.height);
    drawVice(ctx, this.vice, this.action, t, reduced, this.idleOffset);
    const felt = this.root.querySelector<HTMLElement>('.card-dealer-felt'), width = this.root.clientWidth;
    const band = this.decor.getContext('2d')!, ratio = this.decor.width / Math.max(1, width);
    band.setTransform(1, 0, 0, 1, 0, 0); band.clearRect(0, 0, this.decor.width, this.decor.height); band.scale(ratio, ratio);
    if (felt) drawBandDecor(band, this.vice, (now / 1000 + this.idleOffset), { width, top: felt.offsetTop, height: felt.offsetHeight }, reduced);
    if (!reduced) this.frame = requestAnimationFrame(time => this.draw(time));
  }
  destroy() {
    if (this.destroyed) return; this.destroyed = true; this.stop(); stopViceVoices();
    for (const stop of this.unwatch) stop();
    this.observer.disconnect(); this.statusObserver?.disconnect(); this.resize.disconnect(); this.media.removeEventListener('change', this.motionChanged);
    this.gameHost.removeEventListener(CARD_DEALER_EVENT, this.snapshot);
    this.portrait.remove(); this.decor.remove(); this.line.remove(); this.root.classList.remove('is-vice-dealer'); delete this.root.dataset.vice;
  }
}
