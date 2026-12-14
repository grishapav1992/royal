import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { TH_FREE_AWARD, TH_MAX_WIN, TH_PAYING, TH_RETRIGGER_SCATTERS, TH_TRIGGER_SCATTERS, type ThMode } from '../../src/shared/thunderHallMath';
import { slotStakeStep } from '../../src/ui/slotKit/SlotControls';
import { formatCents } from '../../templates/slot-primitive/src/index.ts';
import { t, tr } from './i18n';
import type { ThunderAudio } from './sound';
import { BoardStage, type BonusHud, type Plate, type StageUi } from './stage';
import { BACKDROP, BRIDGE, DEFAULT_GRID, EMBLEM, centsOf, orbArt, paysOf, symbolArt, symbolName, type ThStory } from './story';
import { ThorRig } from './thor';
import type { ThRoundView, ThSnapshot, ThunderServices } from './wallet-binding';

const NO_BONUS: BonusHud = { on: false, left: 0, multiplier: 0, played: 0 };
const FAST_KEY = 'royal.thunder-hall.fast';
/** Cents of a milli-stake amount at the round's charged price, rounded down for display; the settled amount always comes from the server. */
const moneyFor = (story: Pick<ThStory, 'priceUnits' | 'costMilli'> | null) => (milli: number) =>
  story ? formatCents(String(Math.floor(centsOf(story, milli) + 1e-9))) : (milli / 1000).toFixed(2);

function Dialog({ open, onClose, labelledBy, children, className = '' }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return <dialog ref={ref} className={`th-dialog ${className}`} aria-labelledby={labelledBy} onClose={onClose} onCancel={onClose}>{open ? children : null}</dialog>;
}

function StakeControl({ draft, stake, presets, maximum, disabled, onDraft }: {
  draft: string; stake: string | undefined; presets: readonly string[]; maximum: string; disabled: boolean; onDraft: (value: string) => void;
}) {
  const id = useId();
  const previous = stake === undefined ? undefined : slotStakeStep(presets, stake, -1);
  const next = stake === undefined ? undefined : slotStakeStep(presets, stake, 1);
  return <div className="th-stake">
    <label htmlFor={id}>{t('Ставка за вращение')}</label>
    <div className="th-stake-row">
      <button type="button" className="th-step" aria-label={t('Уменьшить ставку')} disabled={disabled || previous === undefined}
        onClick={() => previous !== undefined && onDraft(formatCents(previous))}>−</button>
      <input id={id} className="th-stake-input" type="text" inputMode="decimal" autoComplete="off" maxLength={12} value={draft}
        aria-invalid={stake === undefined} aria-describedby={`${id}-hint`} disabled={disabled} onChange={event => onDraft(event.target.value)} />
      <select className="th-stake-presets" aria-label={t('Быстрый выбор ставки')} value="" disabled={disabled}
        onChange={event => { if (event.target.value) onDraft(formatCents(event.target.value)); }}>
        <option value="" disabled>▾</option>
        {presets.map(value => <option key={value} value={value}>{formatCents(value)}</option>)}
      </select>
      <button type="button" className="th-step" aria-label={t('Увеличить ставку')} disabled={disabled || next === undefined}
        onClick={() => next !== undefined && onDraft(formatCents(next))}>+</button>
    </div>
    <p className="th-stake-hint" id={`${id}-hint`} aria-live="polite">{stake === undefined ? tr`от 0.10 до ${formatCents(maximum)}, шаг 0.01` : ''}</p>
  </div>;
}

function GameInfo({ open, onClose }: { open: boolean; onClose: () => void }) {
  const heading = useId();
  const symbols = Array.from({ length: TH_PAYING }, (_, i) => TH_PAYING - 1 - i);
  return <Dialog open={open} onClose={onClose} labelledBy={heading} className="th-info">
    <form method="dialog"><button className="th-close" autoFocus>{t('Закрыть')}</button></form>
    <h2 id={heading}>{t('Об игре')}</h2>
    <p>{t('Поле 6×5. Платят 8 и больше одинаковых символов в любом месте поля. Выигрышные символы раскалываются, оставшиеся оседают, сверху падают новые, пока складываются выигрыши.')}</p>
    <table className="th-paytable"><thead><tr><th>{t('Символ')}</th><th>8–9</th><th>10–11</th><th>12+</th></tr></thead><tbody>
      {symbols.map(symbol => <tr key={symbol}><td><img src={symbolArt(symbol)} alt="" />{t(symbolName(symbol))}</td>
        {paysOf(symbol).map((pay, i) => <td key={i}>×{pay}</td>)}</tr>)}
    </tbody></table>
    <p>{t('Выплаты указаны в ставках за вращение.')}</p>
    <h3><img className="th-info-icon" src={orbArt(25)} alt="" />{t('Руны-множители')}</h3>
    <p>{t('Руна от ×2 до ×500 остаётся на поле до конца вращения. Если в каскадах был выигрыш, значения рун складываются и умножают выигрыш вращения. Руна без выигрыша не срабатывает.')}</p>
    <h3><img className="th-info-icon" src={symbolArt(10)} alt="" />{t('Иггдрасиль и бонус')}</h3>
    <p>{tr`${TH_TRIGGER_SCATTERS}, 5 и 6 Иггдрасилей в любом месте платят 3, 5 и 100 ставок и дают ${TH_FREE_AWARD} бесплатных вращений. ${TH_RETRIGGER_SCATTERS} Иггдрасиля в бонусе добавляют 5 вращений, всего не больше 75.`}</p>
    <p>{t('В бонусе руны выигрышных вращений копятся в общий множитель до конца бонуса, и он умножает каждый следующий выигрыш.')}</p>
    <h3>{t('Цена раунда')}</h3>
    <p>{t('Ставка оплачивает всё вращение целиком, со всеми каскадами. «Двойной шанс» стоит 1,25 ставки с округлением вверх до цента и чаще приносит Иггдрасиль. Покупка бонуса стоит 100 ставок. Бесплатные вращения не списывают ставку.')}</p>
    <p>{tr`Выигрыш раунда ограничен ${TH_MAX_WIN} ставками. Теоретическая отдача 96% во всех режимах, оценка моделированием. Используется общий виртуальный баланс Royal. Реальных денег и вывода нет.`}</p>
  </Dialog>;
}

/** The big-win and bonus plate: rays, the hammered emblem and an amount counting up. A click closes it. */
function PlateView({ plate, money, reducedMotion, onClose }: { plate: Plate | null; money: (milli: number) => string; reducedMotion: boolean; onClose: () => void }) {
  const [shown, setShown] = useState('');
  useEffect(() => {
    if (!plate) return;
    if (plate.countMilli === undefined || reducedMotion) { setShown(plate.amount); return; }
    const target = plate.countMilli, started = performance.now(), length = 2600;
    let frame = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - started) / length);
      setShown(p < 1 ? money(Math.floor(target * (1 - (1 - p) ** 3))) : plate.amount);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [plate, money, reducedMotion]);
  if (!plate) return null;
  return <div className="th-plate" data-kind={plate.kind} role="dialog" aria-modal="false" aria-label={plate.title} onClick={onClose}>
    <div className="th-plate-box">
      <div className="th-rays" />
      <h3>{plate.title}</h3>
      <div className="th-emblem"><img src={EMBLEM} alt="" draggable={false} /><b>{shown}</b></div>
      <p>{plate.note}</p>
    </div>
  </div>;
}

type Phase = 'idle' | 'waiting' | 'playing';

export function ThunderHallGame({ title, services, audio, paused, reducedMotion }: {
  title: string; services: ThunderServices; audio: ThunderAudio; paused: boolean; reducedMotion: boolean;
}) {
  const [snapshot, setSnapshot] = useState<ThSnapshot>(() => services.read());
  const [draft, setDraft] = useState(() => formatCents(services.stakes.defaultCents));
  const [double, setDouble] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [shownStory, setShownStory] = useState<ThStory | null>(null);
  const playingRound = useRef<ThRoundView | null>(null);
  const [status, setStatus] = useState('');
  const [winMilli, setWinMilli] = useState<number | null>(null);
  const [bonus, setBonus] = useState<BonusHud>(NO_BONUS);
  const [bump, setBump] = useState(0);
  const [plate, setPlate] = useState<Plate | null>(null);
  const [buying, setBuying] = useState(false);
  const [info, setInfo] = useState(false);
  const [failure, setFailure] = useState('');
  const [fast, setFast] = useState(() => { try { return localStorage.getItem(FAST_KEY) === '1'; } catch { return false; } });
  const [muted, setMuted] = useState(() => audio.muted());
  // While a new round is requested and played, its credit is kept out of the shown balance. Holds the id of the round before it.
  const [veil, setVeil] = useState<{ before: string | null } | null>(null);
  const plateDone = useRef<(() => void) | null>(null);
  const multiplierRef = useRef<HTMLDivElement>(null);
  const thorSlot = useRef<HTMLDivElement>(null), boardSlot = useRef<HTMLDivElement>(null), overlayRef = useRef<HTMLDivElement>(null);
  const thor = useRef<ThorRig | null>(null), stage = useRef<BoardStage | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const buyHeading = useId();

  const { status: wallet, round, balanceLabel, balanceCents, error } = snapshot;
  const stake = services.stakes.parse(draft);
  const mode: ThMode = double ? 'double' : 'normal';
  const spinPrice = stake === undefined ? undefined : services.price(mode, stake);
  const buyPrice = stake === undefined ? undefined : services.price('buy', stake);
  const working = phase !== 'idle' || wallet === 'busy';
  const canStart = wallet === 'ready' && stake !== undefined && !working;
  const money = useMemo(() => moneyFor(shownStory ?? round?.story ?? null), [shownStory, round]);

  useEffect(() => services.subscribe(() => setSnapshot(services.read())), [services]);
  useEffect(() => audio.subscribeMute(() => setMuted(audio.muted())), [audio]);

  // Thor and the board are long-lived DOM owned by this component; React only places them.
  useEffect(() => {
    const doc = document, overlay = overlayRef.current!;
    const rig = new ThorRig(doc, t('Тор с молотом'));
    const board = new BoardStage(doc, overlay, t('Поле 6×5'));
    thorSlot.current!.append(rig.element);
    boardSlot.current!.append(board.element);
    thor.current = rig; stage.current = board;
    board.show(services.read().round?.story.spins.at(-1)?.spin.final ?? DEFAULT_GRID);
    return () => { board.destroy(); rig.destroy(); thor.current = null; stage.current = null; };
  }, [services]);
  useEffect(() => { thor.current?.setPaused(paused); }, [paused]);
  useEffect(() => { thor.current?.setReduced(reducedMotion); stage.current?.setReduced(reducedMotion); }, [reducedMotion]);
  useEffect(() => { stage.current?.setSpeed(fast ? 2 : 1); try { localStorage.setItem(FAST_KEY, fast ? '1' : '0'); } catch { /* private mode */ } }, [fast]);

  // A round confirmed while this view was away (another tab, reopen, a recovered lost answer) shows its settled field and amount without celebration.
  const settledId = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== 'idle' || !round || settledId.current === round.id) return;
    settle(round, false);
  }, [round?.id, phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const closePlate = () => { const done = plateDone.current; plateDone.current = null; setPlate(null); done?.(); };

  const ui: StageUi = {
    status: setStatus,
    win: setWinMilli,
    bonus: setBonus,
    multiplierBump: () => setBump(n => n + 1),
    plate(next, ms) {
      plateDone.current?.();
      return new Promise<void>(resolve => {
        const timer = setTimeout(() => { if (plateDone.current === finish) closePlate(); }, ms);
        const finish = () => { clearTimeout(timer); resolve(); };
        plateDone.current = finish;
        setPlate(next);
      });
    },
    sfx: (sfx, variant) => audio.play(sfx, variant),
    strike: hold => thor.current?.strike(hold),
    rest: () => thor.current?.rest(),
    multiplierTarget: () => multiplierRef.current,
  };

  function settle(confirmed: ThRoundView, celebrate: boolean) {
    const story = confirmed.story, last = story.spins.at(-1);
    settledId.current = confirmed.id;
    stage.current?.settled(story);
    thor.current?.rest();
    setPlate(null); plateDone.current = null;
    setBonus(last?.free ? { on: true, left: 0, multiplier: last.multiplierAfter, played: last.playedAfter } : NO_BONUS);
    setWinMilli(story.totalMilli);
    setPhase('idle'); setVeil(null); setShownStory(story); playingRound.current = null;
    const spent = BigInt(confirmed.spentUnits), back = BigInt(confirmed.returnedUnits);
    setStatus(back === 0n ? t('Без выигрыша') : back < spent ? tr`Возврат ${formatCents(confirmed.returnedUnits)} из ${formatCents(confirmed.spentUnits)}` : tr`Выигрыш ${formatCents(confirmed.returnedUnits)}`);
    if (celebrate) audio.play(back === 0n ? 'click' : back < spent ? 'partial' : 'end');
    if (last?.free) setTimeout(() => setBonus(b => (b.left === 0 ? NO_BONUS : b)), 2600);
  }

  async function run(confirmed: ThRoundView) {
    const board = stage.current;
    if (!board || reducedMotion || pausedRef.current) { settle(confirmed, false); return; }
    setPhase('playing'); setShownStory(confirmed.story); playingRound.current = confirmed;
    const finished = await board.play(confirmed.story, ui, moneyFor(confirmed.story));
    if (finished && playingRound.current === confirmed) settle(confirmed, true);
  }

  async function startRound(chosen: ThMode) {
    if (!canStart) return;
    audio.unlock(); audio.play('click'); audio.play('spin');
    setFailure(''); setBonus(NO_BONUS); setWinMilli(null); setStatus(t('Ждём подтверждения сервера…'));
    setVeil({ before: round?.id ?? null }); setPhase('waiting');
    try {
      const confirmed = await services.start(draft, chosen);
      if (!confirmed) { setPhase('idle'); setVeil(null); setStatus(''); return; }
      await run(confirmed);
    } catch (cause) {
      setPhase('idle'); setVeil(null); setStatus('');
      setFailure(cause instanceof Error ? cause.message : t('Не удалось начать раунд.'));
    }
  }

  function skip() {
    const confirmed = playingRound.current;
    if (phase !== 'playing' || !confirmed) return;
    audio.cancel(); audio.play('click');
    stage.current?.skip();
    settle(confirmed, true);
  }

  // Pause, hiding and closing stop decorative playback: the round jumps to its settled picture.
  useEffect(() => {
    const confirmed = playingRound.current;
    if (!paused || phase !== 'playing' || !confirmed) return;
    audio.cancel(); stage.current?.skip(); settle(confirmed, false);
  }, [paused]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownBalance = veil && round && round.id !== veil.before && balanceCents !== null
    ? services.balanceText(balanceCents - BigInt(round.returnedUnits)) : balanceLabel ?? '–';
  const settledWin = phase === 'idle' && round && winMilli !== null ? formatCents(round.returnedUnits) : null;
  const winLabel = settledWin ?? (winMilli === null ? '0.00' : money(winMilli));
  const notice = wallet === 'recover' ? 'recover' : wallet === 'sync-required' ? 'sync' : wallet === 'unsupported' ? 'unsupported' : wallet === 'blocked' ? 'blocked' : null;
  // The bonus purchase and the double chance show their complete price before anything is charged.
  const extras = <>
    <button type="button" className="th-btn th-buy" disabled={!canStart || buyPrice === undefined} onClick={() => setBuying(true)}>
      {t('Купить бонус')}<small>{buyPrice === undefined ? '–' : tr`${formatCents(buyPrice)} · 100 ставок`}</small>
    </button>
    <button type="button" className="th-btn th-toggle" aria-pressed={double} disabled={working} onClick={() => setDouble(d => !d)}>
      {t('Двойной шанс')}<small>{double ? tr`вкл · вращение ${spinPrice === undefined ? '–' : formatCents(spinPrice)}` : t('выкл · чаще Иггдрасиль за 1,25 ставки')}</small>
    </button>
  </>;
  let line = status;
  if (wallet === 'signed-out') line = t('Войди в аккаунт, чтобы играть.');
  else if (!line) line = t('4 Иггдрасиля открывают 15 бесплатных вращений');

  return <div className="th-root" data-bonus={bonus.on ? '' : undefined} data-reduced={reducedMotion ? '' : undefined} data-phase={phase}>
    <img className="th-bg" src={BACKDROP} alt="" draggable={false} />
    <img className="th-bg th-bg-bonus" src={BRIDGE} alt="" draggable={false} />
    <div className="th-snow" /><div className="th-shade" />
    <div className="th-thor-slot" ref={thorSlot} />
    <header className="th-top">
      <div className="th-logo" aria-hidden="true">{t('Чертог грома')}<small>{t(bonus.on ? 'БЕСПЛАТНЫЕ ВРАЩЕНИЯ' : '8 ОДИНАКОВЫХ В ЛЮБОМ МЕСТЕ')}</small></div>
      <h1 className="th-sr">{title}</h1>
      <div className="th-tools">
        <span className="th-badge">EUR · {t('Виртуальные ставки')}</span>
        <button type="button" className="th-icon" aria-pressed={fast} aria-label={t('Быстрая анимация')} title={t('Быстрая анимация')} onClick={() => setFast(f => !f)}>⚡</button>
        <button type="button" className="th-icon" aria-label={t('Об игре')} onClick={() => setInfo(true)}>i</button>
        <button type="button" className="th-icon" aria-label={muted ? t('Включить звук') : t('Выключить звук')} onClick={() => audio.setMuted(!muted)}>{muted ? '🔇' : '🔊'}</button>
      </div>
    </header>

    {notice ? <div className="th-notice" role="alert">
      {notice === 'recover' ? <>{t('Ответ сервера не получен. Раунд сохранён.')} <button type="button" onClick={() => void services.recover().catch(() => undefined)}>{t('Проверить раунд')}</button></>
        : notice === 'sync' ? <>{t('Баланс не загружен.')} <button type="button" onClick={() => void services.refresh()}>{t('Обновить')}</button></>
          : notice === 'unsupported' ? t('Этот раунд сохранён по другим правилам. Обнови страницу, ставка не списывается повторно.')
            : t('Сначала завершится операция в другой игре.')}
    </div> : (failure || error) ? <div className="th-notice" role="alert">{t(failure || error || '')}</div> : null}

    <div className="th-board-slot" ref={boardSlot} />

    <aside className="th-side">
      <div className="th-panel th-bonus-panel" hidden={!bonus.on}>
        <div className="th-k">{t('Общий множитель бонуса')}</div>
        <div className="th-mult" ref={multiplierRef} key={bump} data-bump={bump ? '' : undefined}>×{bonus.multiplier}</div>
      </div>
      <div className="th-panel th-bonus-panel" hidden={!bonus.on}>
        <div className="th-k">{t('Бесплатные вращения')}</div>
        <div className="th-mult th-free">{bonus.left}</div>
      </div>
      {extras}
      <p className="th-note">{t('Иггдрасиль: 4 и больше открывают 15 бесплатных вращений.')}</p>
    </aside>

    <footer className="th-bar">
      <div className="th-cell"><div className="th-k">{t('Баланс')} €</div><div className="th-v">{shownBalance}</div></div>
      <div className="th-cell"><div className="th-k">{t('Выигрыш')}</div><div className="th-v">{winLabel}</div></div>
      <StakeControl draft={draft} stake={stake} presets={services.stakes.presetsCents} maximum={services.stakes.maximumCents} disabled={working} onDraft={setDraft} />
      {phase === 'playing'
        ? <button type="button" className="th-spin th-skip" onClick={skip} aria-label={t('Показать итог')}><span>»</span><small>{t('итог')}</small></button>
        : <button type="button" className="th-spin" disabled={!canStart} onClick={() => void startRound(mode)}
          aria-label={tr`Вращать за ${spinPrice === undefined ? '–' : formatCents(spinPrice)}`}><span>ᛉ</span><small>{spinPrice === undefined ? '–' : formatCents(spinPrice)}</small></button>}
      <div className="th-phone-extra">{extras}</div>
      <p className="th-status" aria-live="polite">{line}</p>
    </footer>

    <div className="th-overlay" ref={overlayRef} aria-hidden="true" />
    <PlateView plate={plate} money={money} reducedMotion={reducedMotion} onClose={closePlate} />

    <Dialog open={buying} onClose={() => setBuying(false)} labelledBy={buyHeading} className="th-buy-dialog">
      <h2 id={buyHeading}>{t('Купить бонус')}</h2>
      <p>{buyPrice === undefined || stake === undefined ? '' : tr`Цена ${formatCents(buyPrice)}: 100 ставок по ${formatCents(stake)}. Сумма спишется один раз до начала бонуса, все ${TH_FREE_AWARD} бесплатных вращений и дополнительные входят в неё.`}</p>
      <div className="th-dialog-row">
        <button type="button" className="th-btn th-buy" disabled={!canStart} onClick={() => { setBuying(false); void startRound('buy'); }}>{buyPrice === undefined ? t('Купить') : tr`Купить за ${formatCents(buyPrice)}`}</button>
        <button type="button" className="th-btn" onClick={() => setBuying(false)}>{t('Отмена')}</button>
      </div>
    </Dialog>
    <GameInfo open={info} onClose={() => setInfo(false)} />
  </div>;
}
