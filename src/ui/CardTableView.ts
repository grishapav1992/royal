import { language, t as translateText, tr, locale } from '../i18n/index';
import type { RuleText } from './shortRules';
import './short-rules.css';
import { resetGameOutcomes } from './gameReactions';
import { NEXT_VARIANT_DEFAULTS, duelMultiplier, duelWinChance, warMultiplier, splitStakeUnits, type NextVariantSettings, type NextVariantView } from '../shared/casinoNextVariants';
import { BATCH_VARIANT_DEFAULTS, POKER_TARGET_COUNTS, pokerTargetMultiplier, BLACKJACK_TARGET_COUNTS, blackjackTargetMultiplier, type BatchVariantSettings, type BatchVariantView } from '../shared/casinoBatchVariants';
import { CARD_GAME_NAMES, dealerForGame } from '../shared/cardTables';
import { DEMO_BETS } from '../shared/demoWallet';
import { expansionClient as client, type NewExpansionAction } from '../wallet/ExpansionClient';
import { emitExpansionDealer } from './CardDealerStage';
import { demoWallet } from '../wallet/WalletClient';
import { cardFace, chipClass } from './cardFace';

export type DealerTableGameId = 'variant-blackjack-target' | 'variant-triple-poker' | 'variant-duel' | 'variant-war';
type Settings = NextVariantSettings | BatchVariantSettings;
type View = NextVariantView | BatchVariantView;
type Spot = { id: string; label: string; caption: string; multiplier: number; chance?: number };

const escape = (value: string) => translateText(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const number = (value: number, digits = 2) => value.toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: digits });
const money = (value: number) => Number.isInteger(value) ? number(value) : value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = (units: string | number) => tr`${money(Number(units) / 100)} USDT`;
const times = (value: number) => `×${value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const percent = (value: number) => `${number(value * 100, 1)}%`;
const DUEL_GAPS: Record<string, [number, number]> = { tie: [0, 0], near: [1, 3], middle: [4, 7], far: [8, 12] };

const PRINTS: Record<DealerTableGameId, string> = {
  'variant-blackjack-target': 'Royal · 21', 'variant-triple-poker': 'Royal · Three card club',
  'variant-duel': translateText('Royal · Дракон и тигр'), 'variant-war': translateText('Royal · Два фронта'),
};
/** Short table rules. The long texts stay with the frozen mathematics and are not shown. */
const RULES: Record<DealerTableGameId, readonly RuleText[]> = {
  'variant-blackjack-target': [
    ['Выбери сумму трёх карт: 17-18, 19-20 или ровно 21.', 'Pick the total of three cards: 17-18, 19-20 or exactly 21.'],
    ['Раздай карты. Совпало: ты выиграл.', 'Deal the cards. A match wins.'],
    ['Картинки стоят 10. Туз стоит 11, а при переборе 1.', 'Face cards count as 10. An ace is 11, or 1 if the total goes over 21.'],
  ],
  'variant-triple-poker': [
    ['Выбери, что выпадет в трёх картах: пара, одна масть или три подряд.', 'Pick what the three cards will form: a pair, a flush or a straight.'],
    ['Раздай карты. Совпало: ты выиграл.', 'Deal the cards. A match wins.'],
    ['Тройка тоже считается парой. Туз подходит и к А-2-3, и к Д-К-А.', 'Three of a kind counts as a pair. An ace fits both A-2-3 and Q-K-A.'],
  ],
  'variant-duel': [
    ['Выйдут две карты. Угадай разрыв между ними: ничья, 1-3, 4-7 или 8-12.', 'Two cards come out. Guess the gap between them: a tie, 1-3, 4-7 or 8-12.'],
    ['Чем реже такой разрыв, тем больше выплата.', 'The rarer the gap, the bigger the payout.'],
    ['Туз считается единицей.', 'An ace counts as one.'],
  ],
  'variant-war': [
    ['Ставка делится на два фронта. На каждом побеждает старшая карта, туз самый старший.', 'Your stake is split between two fronts. The higher card wins each one, the ace is the highest.'],
    ['«Щит»: победа платит ×1,96 своей половины, ничья ×0,98.', 'Shield: a win pays ×1.96 of its half, a tie ×0.98.'],
    ['«Атака»: победа платит ×2,0825 своей половины, но ничья проигрывает.', 'Attack: a win pays ×2.0825 of its half, but a tie loses.'],
  ],
};
const START: Record<DealerTableGameId, string> = {
  'variant-blackjack-target': translateText('Раздать'), 'variant-triple-poker': translateText('Раздать'),
  'variant-duel': translateText('Открыть карты'), 'variant-war': translateText('Открыть оба фронта'),
};

/** One dealer table for the four card games. Results and payouts always come from the saved server session. */
export class CardTableView {
  private stake = '1000';
  private settings: Settings;
  private sessionId = '';
  private preview = false;
  private error = '';
  private destroyed = false;
  private focusKey?: string;
  private change = () => this.render();

  constructor(private host: HTMLElement, private game: DealerTableGameId) {
    resetGameOutcomes(host);
    this.settings = structuredClone(this.batch ? BATCH_VARIANT_DEFAULTS[game as 'variant-triple-poker'] : NEXT_VARIANT_DEFAULTS[game as 'variant-duel']) as Settings;
    client.addEventListener('change', this.change);
    demoWallet.addEventListener('change', this.change);
    this.render();
    void client.refresh();
  }

  private get batch() { return this.game === 'variant-triple-poker' || this.game === 'variant-blackjack-target'; }
  private get choice(): string {
    const v = this.settings.variant as { target?: string; band?: string; mode?: string };
    return v.target ?? v.band ?? v.mode ?? '';
  }
  private choose(value: string) {
    if (this.game === 'variant-duel') this.settings = { variant: { band: value } } as NextVariantSettings;
    else if (this.game === 'variant-war') this.settings = { variant: { mode: value } } as NextVariantSettings;
    else this.settings = { variant: { target: value } } as BatchVariantSettings;
  }
  private sync(view: View) {
    if (view.kind === 'duel') this.choose(view.band);
    else if (view.kind === 'war') this.choose(view.mode);
    else if (view.kind === 'triple-poker' || view.kind === 'blackjack-target') this.choose(view.target);
  }

  private async run(operation: () => Promise<unknown>, action = false) {
    this.rememberFocus();
    this.error = '';
    if (action) this.preview = false;
    try { await operation(); } catch (e) { if (!this.destroyed) this.error = (e as Error).message; }
    this.render();
  }

  private rememberFocus() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.host.contains(active) && active.dataset.focus) this.focusKey = active.dataset.focus;
  }
  private restoreFocus() {
    if (!this.focusKey || this.destroyed || client.busy) return;
    const target = Array.from(this.host.querySelectorAll<HTMLElement>('[data-focus]')).find(element => element.dataset.focus === this.focusKey && !(element instanceof HTMLButtonElement && element.disabled))
      ?? this.host.querySelector<HTMLElement>('[data-start]:not(:disabled),[data-refresh]:not(:disabled)');
    target?.focus({ preventScroll: true });
  }

  private spots(): Spot[] {
    switch (this.game) {
      case 'variant-blackjack-target': return (['17-18', '19-20', '21'] as const).map((id, i) => ({ id, label: id === '21' ? translateText('Ровно 21') : id,
        caption: [translateText('первый диапазон'), translateText('второй диапазон'), translateText('точная сумма')][i]!, multiplier: blackjackTargetMultiplier(id), chance: BLACKJACK_TARGET_COUNTS[id] / 22100 }));
      case 'variant-triple-poker': return (['pair', 'flush', 'straight'] as const).map((id, i) => ({ id, label: [translateText('Пара'), translateText('Флеш'), translateText('Стрит')][i]!,
        caption: [translateText('пара или тройка'), translateText('одна масть'), translateText('три подряд')][i]!, multiplier: pokerTargetMultiplier(id), chance: POKER_TARGET_COUNTS[id] / 22100 }));
      case 'variant-duel': return (['tie', 'near', 'middle', 'far'] as const).map((id, i) => ({ id, label: [translateText('Равные'), translateText('Рядом'), translateText('Средний'), translateText('Далеко')][i]!,
        caption: [tr`разрыв 0`, tr`разрыв 1–3`, tr`разрыв 4–7`, tr`разрыв 8–12`][i]!, multiplier: duelMultiplier(id), chance: duelWinChance(id) }));
      case 'variant-war': return (['shield', 'attack'] as const).map(id => ({ id, label: id === 'shield' ? translateText('Щит') : translateText('Атака'),
        caption: id === 'shield' ? tr`ничья ${times(warMultiplier('shield', 'tie'))}` : translateText('ничья проигрывает'), multiplier: warMultiplier(id, 'win') }));
    }
  }

  private play(view: View | undefined, ended: boolean): string {
    switch (this.game) {
      case 'variant-blackjack-target': {
        const r = view?.kind === 'blackjack-target' ? view : undefined;
        return `<div class="rc-play"><div class="rc-cards fan">${[0, 1, 2].map(i => cardFace(r?.cards[i], r?.won ? 'hi' : '', tr`Карта ${i + 1}`)).join('')}</div>
          <div class="rc-dial" role="img" aria-label="${r ? tr`Счёт трёх карт: ${r.total}` : translateText('Расклад ещё не открыт')}"><small>${translateText('Счёт')}</small><b>${r ? r.total : '?'}</b><small>${r ? r.total > 21 ? translateText('перебор') : translateText('три карты') : translateText('туз 11 или 1')}</small></div></div>`;
      }
      case 'variant-triple-poker': {
        const r = view?.kind === 'triple-poker' ? view : undefined;
        return `<div class="rc-play"><div class="rc-cards fan">${[0, 1, 2].map(i => cardFace(r?.cards[i], r?.won ? 'hi' : '', tr`Карта ${i + 1}`)).join('')}</div></div>`;
      }
      case 'variant-duel': {
        const r = view?.kind === 'duel' ? view : undefined, [low, high] = DUEL_GAPS[r?.band ?? this.choice] ?? [0, 0];
        return `<div class="rc-play"><div><div class="rc-label">${translateText('Дракон')}</div>${cardFace(r?.dragon, '', translateText('Карта дракона'))}</div>
          <div class="rc-dial dash" role="img" aria-label="${r ? tr`Разрыв ${r.gap}` : translateText('Разрыв ещё не известен')}"><small>${translateText('Разрыв')}</small><b>${r ? r.gap : '?'}</b><small>${translateText('туз = 1')}</small></div>
          <div><div class="rc-label">${translateText('Тигр')}</div>${cardFace(r?.tiger, '', translateText('Карта тигра'))}</div></div>
          <div class="rc-ruler" role="img" aria-label="${tr`Разрыв рангов от 0 до 12, выбранные значения от ${low} до ${high}`}">${Array.from({ length: 13 }, (_, gap) => `<span class="${gap >= low && gap <= high ? 'in' : ''} ${ended && r?.gap === gap ? 'hit' : ''}">${gap}</span>`).join('')}</div>`;
      }
      case 'variant-war': {
        const r = view?.kind === 'war' ? view : undefined, portions = splitStakeUnits(this.stake, 2);
        const result = { win: translateText('Взят'), tie: translateText('Ничья'), loss: translateText('Потерян') };
        return `<div class="rc-play"><div class="rc-fronts">${[0, 1].map(i => {
          const f = r?.fronts[i];
          return `<article class="rc-front ${f?.result ?? ''}"><header>${tr`Фронт ${i + 1}`} · <span>${amount(f?.stakeUnits ?? portions[i]!)}</span></header>
            <div class="pair">${cardFace(f?.player, f?.result === 'win' ? 'hi' : f?.result === 'loss' ? 'dim' : '', translateText('Твоя карта'))}<span class="vs">${translateText('против')}</span>${cardFace(f?.dealer, f?.result === 'loss' ? 'hi' : f?.result === 'win' ? 'dim' : '', translateText('Карта крупье'))}</div>
            <div class="who"><span>${translateText('Ты')}</span><span>${translateText('Крупье')}</span></div>
            <footer>${f ? `${result[f.result]}${Number(f.returnedUnits) > 0 ? ` · ${amount(f.returnedUnits)}` : ''}` : translateText('Ждёт открытия')}</footer></article>`;
        }).join('')}</div></div>`;
      }
    }
  }

  private render() {
    if (this.destroyed) return;
    this.rememberFocus();
    const session = client.sessions.find(s => s.gameId === this.game);
    if (session?.id !== this.sessionId) {
      this.sessionId = session?.id ?? '';
      this.preview = false;
      if (session) { this.stake = session.stakeUnits; if (session.view.variant) this.sync(session.view.variant as View); }
    }
    const playing = session?.state === 'active', blocked = client.busy || !!client.pending;
    const balance = demoWallet.wallet?.balance ?? client.wallet?.balance;
    const ready = !!client.accountId && balance !== undefined;
    const locked = playing || blocked || client.loading;
    if (playing) this.stake = session.stakeUnits;
    const shown = this.preview ? undefined : session, view = shown?.view.variant as View | undefined;
    const ended = !!shown && !playing;
    const won = (view as { won?: boolean } | undefined)?.won;
    const spots = this.spots(), current = (view as { target?: string; band?: string; mode?: string } | undefined);
    const picked = current?.target ?? current?.band ?? current?.mode ?? this.choice;
    const spotsHtml = `<div class="rc-spots ${['', '', 'two', 'three', 'four'][spots.length]}" role="group" aria-label="${translateText('Поле ставки')}">${spots.map(spot => {
      const on = spot.id === picked, hit = on && ended && (won ?? (view?.kind === 'war' && view.fronts.some(f => f.result === 'win')));
      return `<button type="button" class="rc-spot ${hit ? 'hit' : ''}" data-setting="${spot.id}" data-focus="setting-${spot.id}" aria-pressed="${on}" ${locked ? 'disabled' : ''}>${on ? `<span class="rc-stack ${chipClass(this.stake)}" aria-hidden="true">${Number(this.stake) / 100}</span>` : ''}<strong>${escape(spot.label)}</strong><b>${times(spot.multiplier)}</b><small>${escape(spot.caption)}${spot.chance === undefined ? '' : ` · ${percent(spot.chance)}`}</small></button>`;
    }).join('')}</div>`;

    let ribbon = '';
    if (ended && shown) {
      const spent = Number(shown.spentUnits), back = Number(shown.returnedUnits);
      ribbon = back > spent ? `<div class="rc-result" role="status"><small>${translateText('Выигрыш')}</small><b>${amount(back)}</b><span>${translateText('зачислено на баланс')}</span></div>`
        : back > 0 ? `<div class="rc-result lose" role="status"><small>${translateText('Возвращено')}</small><b>${amount(back)} ${translateText('из')} ${money(spent / 100)}</b></div>`
        : `<div class="rc-result lose" role="status"><small>${translateText('Не в этот раз')}</small><b>${escape(shown.view.message)}</b></div>`;
    }

    const actions = playing
      ? session.view.actions.map(action => `<button type="button" class="rc-deal" data-move="${escape(action.move)}" data-focus="move-${escape(action.move)}" ${blocked || !ready || client.loading || action.cost > (balance ?? 0) * 100 ? 'disabled' : ''}>${escape(action.label)}</button>`).join('')
      : `<button type="button" class="rc-deal" data-start data-focus="start" ${blocked || !ready || client.loading || Number(this.stake) > (balance ?? 0) * 100 ? 'disabled' : ''}>${ended ? translateText('Ещё раз') : START[this.game]} · ${amount(this.stake)}<small>${ended ? translateText('те же условия') : translateText('ставка на выбранное поле')}</small></button>`;

    let status = translateText('Выбери поле и фишку, затем раздай карты.');
    if (!client.accountId) status = translateText('Войди в аккаунт, чтобы играть.');
    else if (!ready) status = translateText('Загружаем баланс…');
    else if (client.pending) status = translateText('Ход ожидает подтверждения. После обрыва связи нажми «Проверить ход».');
    else if (playing) status = translateText('Раунд сохранён. Заверши его.');
    else if (this.preview) status = translateText('Условия изменены. Раздай карты.');
    else if (shown) status = escape(shown.view.message);

    const dealer = dealerForGame(this.game), rulesOpen = this.host.querySelector<HTMLDetailsElement>('.rc-rules')?.open ? 'open' : '';
    this.host.innerHTML = `<section class="rc-game rc-dealer ${this.game}" data-game="${this.game}" style="--felt:${dealer?.tableColor ?? '#305b50'}" aria-label="${escape(CARD_GAME_NAMES[this.game])}">
      <div class="rc-felt">${this.play(view, ended)}${spotsHtml}<div class="rc-print" aria-hidden="true">${escape(PRINTS[this.game])}</div></div>
      ${ribbon}
      <div class="rc-bar"><div class="rc-chips" role="group" aria-label="${translateText('Ставка')}"><span>${translateText('Ставка')}</span>${DEMO_BETS.map(value => `<button type="button" class="rc-chip ${chipClass(value * 100)}" data-stake="${value * 100}" data-focus="stake-${value}" aria-pressed="${String(value * 100) === this.stake}" aria-label="${tr`Ставка ${value} USDT`}" ${locked ? 'disabled' : ''}>${value}</button>`).join('')}</div>${actions}</div>
      <div class="rc-foot"><span class="rc-balance">${translateText('Баланс')} <b data-card-balance>${balance === undefined ? '…' : tr`${number(balance)} USDT`}</b></span><p class="rc-status" ${ribbon ? '' : 'role="status"'}>${status}</p>
        ${client.pending ? `<button type="button" class="rc-tool" data-retry data-focus="retry" ${client.busy ? 'disabled' : ''}>${translateText('Проверить ход')}</button>` : ''}
        <button type="button" class="rc-tool round" data-refresh data-focus="refresh" aria-label="${translateText('Обновить')}" title="${translateText('Обновить')}" ${client.busy || client.loading ? 'disabled' : ''}>↻</button>
        <p class="rc-error" role="alert">${escape(this.error || client.error)}</p>
        <details class="rc-rules" ${rulesOpen}><summary data-focus="rules">${translateText('Правила и выплаты')}</summary><ul class="short-rules">${RULES[this.game].map(([ru, en]) => `<li>${language === 'en' ? en : ru}</li>`).join('')}</ul><p>${language === 'en' ? 'The payout includes your stake. RTP is about 98%.' : 'Выплата уже включает ставку. Средний возврат около 98%.'}</p></details></div></section>`;
    emitExpansionDealer(this.host, this.game, session, client.accountId, client.busy, !!client.pending);

    this.host.querySelectorAll<HTMLButtonElement>('[data-stake]').forEach(button => button.onclick = () => {
      if (locked) return;
      this.stake = button.dataset.stake!; this.preview = true; this.render();
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-setting]').forEach(button => button.onclick = () => {
      if (locked) return;
      this.choose(button.dataset.setting!); this.preview = true; this.render();
    });
    this.host.querySelector<HTMLButtonElement>('[data-start]')?.addEventListener('click', () => void this.run(() => client.act({ gameId: this.game, action: 'start', stakeUnits: this.stake, settings: this.settings } as NewExpansionAction), true));
    this.host.querySelectorAll<HTMLButtonElement>('[data-move]').forEach(button => button.onclick = () => void this.run(() => client.act({ gameId: this.game, action: 'move', sessionId: session!.id, move: button.dataset.move! } as NewExpansionAction), true));
    this.host.querySelector<HTMLButtonElement>('[data-retry]')?.addEventListener('click', () => void this.run(() => client.retry(), true));
    this.host.querySelector<HTMLButtonElement>('[data-refresh]')!.onclick = () => void this.run(() => client.refresh());
    this.restoreFocus();
  }

  destroy() {
    this.destroyed = true;
    client.removeEventListener('change', this.change);
    demoWallet.removeEventListener('change', this.change);
    this.host.replaceChildren();
  }
}
