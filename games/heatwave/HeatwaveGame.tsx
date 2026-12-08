import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { t, tr } from './i18n';
import { slotStakeStep } from '../../src/ui/slotKit/SlotControls';
import { HW_COLS, HW_CREWS, HW_OBJECTS, HW_PAYTABLE, HW_RESPINS, HW_STRIPS, HW_WILD, hwLootUnits, type HwCrewMember, type HwHeist, type HwMode } from '../../src/shared/heatwaveMath';
import { formatCents } from '../../templates/slot-primitive/src/index.ts';
import type { HeatwaveAudio } from './sound';
import {
  BAG_ART, CREW_INFO, CREW_ORDER, CREW_RISK, DUO_POSES, MODE_INFO, NEWS, OBJECT_NAMES, SAFE_ART, SCENE_ART, continueOffer, crewIndex, has,
  heistCents, heistFactor, leaveCredit, lineCents, objectTarget, perkActive, phoneCells, symbolArt, symbolName, tierOf, unitCents, winningCells,
  type DuoPose, type Tier,
} from './story';
import type { HeatwaveServices, HwRound, HwSnapshot } from './wallet-binding';

/** Local presentation of a confirmed round. The server outcome is never changed by it. */
type Stage =
  | { kind: 'idle' }
  | { kind: 'spinning'; mode: 'normal' | 'hot' }
  | { kind: 'landing'; key: string; landed: number }
  | { kind: 'heist'; key: string; frame: number }
  | { kind: 'gamble'; key: string }
  // A free move is in flight: keep the current screen until its playback starts, so the result never flashes first.
  | { kind: 'pending'; screen: 'crew' | 'heist' };

const IDLE: Stage = { kind: 'idle' };
const STOP_STEP = 150, SPIN_MIN = 450, RESPIN_STEP = 620, GAMBLE_SHOW = 1400, CHEER_SHOW = 1500;
const DEFAULT_GRID = [4, 3, 1, 5, 0, 2, 5, 3, 6, 1, 0, 1, 4, 2, 3];
const keyOf = (round: HwRound) => `${round.id}:${round.revision}`;
const cents = (value: number) => formatCents(String(Math.max(0, Math.round(value))));
const STAR_PATH = 'M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7L12 17.3 5.8 20.9l1.6-7L2 9.2l7.1-.6z';

/** All poses of Cora and Dax stacked in one grid cell: only the shown one is opaque, a switch is a short cross-fade. */
function Duo({ pose, alt }: { pose: DuoPose; alt: string }) {
  return <>{(Object.keys(DUO_POSES) as DuoPose[]).map(p => <img key={p} className="hw-duo" src={DUO_POSES[p]} data-on={p === pose ? '' : undefined}
    alt={p === pose ? alt : ''} aria-hidden={p === pose && alt ? undefined : true} draggable={false} />)}</>;
}

/** A crew portrait with its normal and event pose stacked; the event pose fades in over the normal one. */
function Pose({ className, art, alt, on }: { className: string; art: string; alt: string; on: boolean }) {
  return <span className={className} aria-hidden="true">
    <i style={{ backgroundImage: `url(${art})` }} data-on={on ? undefined : ''} />
    <i style={{ backgroundImage: `url(${alt})` }} data-on={on ? '' : undefined} />
  </span>;
}

function Stars({ lit, label }: { lit: number; label: string }) {
  return <div className="hw-want" role="img" aria-label={tr`${label}: ${lit} из 5 звёзд`}>
    <span className="hw-want-label">{label}</span>
    <span className="hw-stars">{Array.from({ length: 5 }, (_, i) =>
      <svg key={i} viewBox="0 0 24 24" className={i < lit ? 'lit' : ''} aria-hidden="true"><path d={STAR_PATH} /></svg>)}</span>
  </div>;
}

function Dialog({ open, onClose, labelledBy, children, className = '' }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return <dialog ref={ref} className={`hw-dialog ${className}`} aria-labelledby={labelledBy} onClose={onClose} onCancel={onClose}>{open ? children : null}</dialog>;
}

function StakeControl({ draft, stake, presets, disabled, onDraft }: { draft: string; stake: string | undefined; presets: readonly string[]; disabled: boolean; onDraft: (value: string) => void }) {
  const id = useId();
  const previous = stake === undefined ? undefined : slotStakeStep(presets, stake, -1);
  const next = stake === undefined ? undefined : slotStakeStep(presets, stake, 1);
  return <div className="hw-stake">
    <label htmlFor={id}>{t('Ставка')}</label>
    <div className="hw-stake-row">
      <button type="button" className="hw-step" aria-label={t('Уменьшить ставку')} disabled={disabled || previous === undefined}
        onClick={() => previous !== undefined && onDraft(formatCents(previous))}>−</button>
      <input id={id} className="hw-stake-input" type="text" inputMode="decimal" autoComplete="off" maxLength={12} value={draft}
        aria-invalid={stake === undefined} aria-describedby={`${id}-hint`} disabled={disabled} onChange={event => onDraft(event.target.value)} />
      <select className="hw-stake-presets" aria-label={t('Быстрый выбор ставки')} value="" disabled={disabled}
        onChange={event => { if (event.target.value) onDraft(formatCents(event.target.value)); }}>
        <option value="" disabled>▾</option>
        {presets.map(value => <option key={value} value={value}>{formatCents(value)}</option>)}
      </select>
      <button type="button" className="hw-step" aria-label={t('Увеличить ставку')} disabled={disabled || next === undefined}
        onClick={() => next !== undefined && onDraft(formatCents(next))}>+</button>
    </div>
    <p className="hw-stake-hint" id={`${id}-hint`} aria-live="polite">{stake === undefined ? t('0,10–100,00, шаг 0,01') : ''}</p>
  </div>;
}

function Reels({ grid, stage, mode, highlights, phones, reducedMotion }: {
  grid: readonly number[]; stage: Stage; mode: 'normal' | 'hot'; highlights: Set<number>; phones: Set<number>; reducedMotion: boolean;
}) {
  const spinning = stage.kind === 'spinning';
  const landed = stage.kind === 'landing' ? stage.landed : HW_COLS;
  return <div className="hw-reels" data-spinning={spinning || landed < HW_COLS ? '' : undefined} aria-label={t('Барабаны')} role="img">
    {Array.from({ length: HW_COLS }, (_, col) => {
      const moving = spinning || col >= landed;
      if (moving && !reducedMotion) {
        const strip = HW_STRIPS[mode][col];
        const shown = Array.from({ length: 12 }, (_, i) => strip[(i * 3 + col * 5) % strip.length]);
        return <div className="hw-col hw-col-spin" key={col}>
          <div className="hw-strip" style={{ '--d': `${0.32 + col * 0.03}s` } as CSSProperties}>
            {[...shown, ...shown].map((symbol, i) => <div className="hw-cell" key={i}><img src={symbolArt(symbol)} alt="" draggable={false} /></div>)}
          </div>
        </div>;
      }
      return <div className={`hw-col${col === landed - 1 && stage.kind === 'landing' ? ' hw-col-land' : ''}`} key={col}>
        {[0, 1, 2].map(row => {
          const cell = row * HW_COLS + col, symbol = grid[cell];
          const lit = !moving && highlights.has(cell), phone = !moving && phones.has(cell);
          return <div key={row} className={`hw-cell${lit ? ' hw-hit' : ''}${phone ? ' hw-phone' : ''}${moving ? ' hw-dim' : ''}`}>
            <img src={symbolArt(symbol)} alt={moving ? '' : t(symbolName(symbol))} draggable={false} />
          </div>;
        })}
      </div>;
    })}
  </div>;
}

function Vault({ heist, previous, unit }: { heist: HwHeist; previous: HwHeist | null; unit: number }) {
  return <div className="hw-reels hw-vault" role="img" aria-label={tr`Хранилище: мешков ${heist.grid.filter(Boolean).length} из 15`}>
    {Array.from({ length: HW_COLS }, (_, col) => <div className="hw-col" key={col}>
      {[0, 1, 2].map(row => {
        const cell = row * HW_COLS + col, units = heist.grid[cell];
        const fresh = units > 0 && previous !== null && previous.object === heist.object && !previous.grid[cell];
        return <div key={row} className={`hw-cell${units ? ' hw-held' : ' hw-empty'}${fresh ? ' hw-fresh' : ''}`}>
          {units ? <>
            <img src={units >= 20 ? SAFE_ART : BAG_ART} alt="" draggable={false} />
            <span className="hw-val">{cents(units * unit)}</span>
          </> : null}
        </div>;
      })}
    </div>)}
  </div>;
}

function Route({ object, done }: { object: number; done: boolean }) {
  return <ol className="hw-route" aria-label={t('Маршрут ограбления')}>
    {OBJECT_NAMES.map((name, i) => {
      const state = i < object || (done && i === object) ? 'done' : i === object ? 'now' : 'next';
      return <li key={name} className={`hw-route-st hw-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
        <span className="hw-dot">{state === 'done' ? '✓' : i + 1}</span>{t(name)}
      </li>;
    })}
  </ol>;
}

function GameInfo({ open, onClose }: { open: boolean; onClose: () => void }) {
  const heading = useId();
  const names = ['Очки', 'Золото', 'Часы', 'Бриллиант', 'Кабриолет'];
  return <Dialog open={open} onClose={onClose} labelledBy={heading} className="hw-info">
    <form method="dialog"><button className="hw-close" autoFocus>{t('Закрыть')}</button></form>
    <h2 id={heading}>{t('Об игре')}</h2>
    <p>{t('Поле 5×3, 20 постоянных линий входят в одну ставку. Выигрыш линии считается слева направо. Маска заменяет платящие символы, пять масок платят 30 ставок.')}</p>
    <table className="hw-pays"><thead><tr><th>{t('Символ')}</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody>
      {names.map((name, i) => <tr key={name}><td><img src={symbolArt(i)} alt="" />{t(name)}</td>{HW_PAYTABLE[i].map((p, j) => <td key={j}>×{p / 100}</td>)}</tr>)}
      <tr><td><img src={symbolArt(HW_WILD)} alt="" />{t('Маска')}</td><td>–</td><td>–</td><td>×{HW_PAYTABLE[HW_WILD][2] / 100}</td></tr>
    </tbody></table>
    <p>{t('Три и более телефонов с наводкой в любом месте запускают ограбление. Сирены на этом спине дают стартовые звёзды розыска.')}</p>
    <h3>{t('Ограбление')}</h3>
    <p>{tr`Перед делом выбираются двое из четырёх. Объекты идут подряд: ювелирный, яхта-казино, банк. Каждый новый мешок возвращает пересъёмы к ${HW_RESPINS}. Если цель объекта выполнена, добыча уходит в банк и начинается следующий объект.`}</p>
    <p>{t('Звёзды розыска умножают добычу: ×1, ×2, ×3, ×5, ×8. Пятая звезда означает облаву: остаётся половина добычи при ×8, с водителем три четверти.')}</p>
    <p>{t('После дела без облавы можно уйти с добычей или сделать ещё заход. Шанс захода подобран так, что средняя отдача у обоих вариантов одинакова: решение меняет только риск.')}</p>
    <h3>{t('Режимы и цены')}</h3>
    <ul>
      <li>{t('Обычный спин: цена равна ставке.')}</li>
      <li>{t('Горячий район: спин в 1,5 раза дороже ставки (с округлением вверх до цента), наводки вдвое чаще.')}</li>
      <li>{t('Купить наводку: 70 ставок, полное дело с ювелирного.')}</li>
      <li>{t('Сразу в банк: 40 ставок, только банк с 6 мешками и 3 звёздами.')}</li>
    </ul>
    <p>{t('Цена списывается один раз за весь раунд. Выбор банды и решения после дела бесплатны. Все шесть составов банды дают одинаковую среднюю отдачу, отличается только разброс.')}</p>
    <p>{t('Теоретическая отдача 96% в каждом режиме. Наибольший выигрыш ограничен 10 000 ставок.')}</p>
    <p>{t('Используется общий виртуальный баланс Royal. Реальных денег и вывода нет.')}</p>
  </Dialog>;
}

export function HeatwaveGame({ title, services, audio, paused, reducedMotion }: {
  title: string; services: HeatwaveServices; audio: HeatwaveAudio; paused: boolean; reducedMotion: boolean;
}) {
  const [snapshot, setSnapshot] = useState<HwSnapshot>(() => services.read());
  const [draft, setDraft] = useState(() => formatCents(services.stakes.defaultCents));
  const [hot, setHot] = useState(false);
  const [stage, setStage] = useState<Stage>(IDLE);
  const [buy, setBuy] = useState<'heist' | 'bank' | null>(null);
  const [picks, setPicks] = useState<HwCrewMember[]>([]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [celebrate, setCelebrate] = useState<string | null>(null);
  // Round key Cora and Dax cheer for, briefly after a big win or a clean getaway is confirmed.
  const [cheer, setCheer] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const [info, setInfo] = useState(false);
  const [muted, setMuted] = useState(() => audio.muted());
  const [news, setNews] = useState(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const buyHeading = useId();

  useEffect(() => services.subscribe(() => setSnapshot(services.read())), [services]);
  useEffect(() => audio.subscribeMute(() => setMuted(audio.muted())), [audio]);
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => { timers.current.delete(timer); run(); }, ms);
    timers.current.add(timer);
  };
  const clearTimers = () => { for (const timer of timers.current) clearTimeout(timer); timers.current.clear(); };
  useEffect(() => clearTimers, []);
  // Pause, hiding and closing stop decorative playback; the confirmed round stays as the server saved it.
  useEffect(() => {
    if (!paused) return;
    clearTimers(); audio.cancel(); setCheer(null);
    setStage(current => (current.kind === 'spinning' || current.kind === 'pending' ? current : IDLE));
  }, [paused, audio]);

  const { status, round, balanceLabel, error } = snapshot;
  const stake = services.stakes.parse(draft);
  const result = round?.result ?? null;
  const key = round ? keyOf(round) : '';
  const working = stage.kind !== 'idle' || status === 'busy';
  const canStart = status === 'ready' && stake !== undefined && !working;
  const price = (mode: HwMode) => (stake === undefined ? '–' : formatCents(services.price(mode, stake)));

  // ---------- presentation after a confirmed answer ----------

  function finishRound(confirmed: HwRound) {
    const tier = confirmed.state === 'settled' ? tierOf(confirmed.spentUnits, confirmed.returnedUnits) : 'none';
    if (confirmed.state === 'settled') {
      setCelebrate(keyOf(confirmed));
      if (tier === 'partial') audio.play('partial');
      else if (tier === 'win') audio.play('win');
      else if (tier === 'big' || tier === 'huge') audio.play(confirmed.result.heist?.outcome === 'clean' ? 'clean' : 'big');
      const outcome = confirmed.result.heist?.outcome;
      if (outcome !== 'raid' && (tier === 'big' || tier === 'huge' || outcome === 'clean')) {
        const k = keyOf(confirmed);
        setCheer(k);
        later(CHEER_SHOW, () => setCheer(current => (current === k ? null : current)));
      }
    }
    setStage(IDLE);
  }

  function land(confirmed: HwRound) {
    const k = keyOf(confirmed);
    if (reducedMotion || pausedRef.current) { if (confirmed.result.phase === 'crew') audio.play('phone'); finishRound(confirmed); return; }
    const step = (landed: number) => {
      setStage({ kind: 'landing', key: k, landed });
      if (landed > 0) audio.play('stop', landed);
      if (landed < HW_COLS) later(STOP_STEP, () => step(landed + 1));
      else later(220, () => {
        if (confirmed.result.phase === 'crew') { audio.play('phone'); later(900, () => finishRound(confirmed)); }
        else finishRound(confirmed);
      });
    };
    step(0);
  }

  function playHeist(confirmed: HwRound) {
    const k = keyOf(confirmed), steps = confirmed.result.respins;
    if (reducedMotion || pausedRef.current || !steps.length) { finishRound(confirmed); return; }
    const show = (frame: number) => {
      setStage({ kind: 'heist', key: k, frame });
      if (frame >= 0) {
        const { before, after } = steps[frame];
        if (after.outcome === 'raid') audio.play('raid');
        else if (after.object !== before.object) audio.play('banked');
        else if (after.stars > before.stars) audio.play('siren');
        else if (after.grid.some((v, i) => v && !before.grid[i])) audio.play('bag', frame % 4);
      }
      if (frame < steps.length - 1) later(RESPIN_STEP, () => show(frame + 1));
      else later(RESPIN_STEP + 300, () => finishRound(confirmed));
    };
    show(-1);
  }

  async function run(action: () => Promise<HwRound | null>, next: (confirmed: HwRound) => void, onFail = () => setStage(IDLE)) {
    setFailure('');
    try {
      const confirmed = await action();
      if (confirmed) next(confirmed); else onFail();
    } catch (cause) {
      onFail();
      setFailure(cause instanceof Error ? cause.message : t('Не удалось выполнить ход.'));
    }
  }

  function startRound(mode: HwMode) {
    if (!canStart) return;
    audio.unlock(); audio.play('click');
    // A new round has a new id; the collected one stays hidden while the request is in flight.
    setBuy(null); setCelebrate(null); setCheer(null); setPicks([]);
    setNews(value => value + 1);
    const started = performance.now();
    if (mode === 'normal' || mode === 'hot') { setStage({ kind: 'spinning', mode }); audio.play('spin'); }
    void run(() => services.start(mode, draft), confirmed => {
      if (!confirmed.result.base) { finishRound(confirmed); return; }
      const wait = reducedMotion ? 0 : Math.max(0, SPIN_MIN - (performance.now() - started));
      if (wait) later(wait, () => land(confirmed)); else land(confirmed);
    });
  }

  function goCrew() {
    const crew = crewIndex(picks);
    if (!round || status !== 'crew' || crew < 0 || working) return;
    audio.unlock(); audio.play('click');
    setStage({ kind: 'pending', screen: 'crew' });
    void run(() => services.crew(round, crew), playHeist);
  }

  function decide(choice: 'leave' | 'continue') {
    if (!round || status !== 'decision' || working) return;
    audio.unlock(); audio.play('click');
    if (choice === 'leave') { void run(() => services.leave(round), finishRound); return; }
    setStage({ kind: 'pending', screen: 'heist' });
    void run(() => services.continue(round), confirmed => {
      const h = confirmed.result.heist!;
      if (reducedMotion || pausedRef.current) { finishRound(confirmed); return; }
      setStage({ kind: 'gamble', key: keyOf(confirmed) });
      audio.play(h.outcome === 'raid' ? 'raid' : 'star');
      later(GAMBLE_SHOW, () => finishRound(confirmed));
    });
  }

  function collect() { if (round) setDismissed(round.id); setCelebrate(null); setCheer(null); audio.play('click'); }

  // ---------- which screen ----------

  const landing = stage.kind === 'landing' && stage.key === key;
  // Reels still stopping: no highlights or result text until the last reel has landed.
  const stopping = landing && stage.kind === 'landing' && stage.landed < HW_COLS;
  const heistPlaying = stage.kind === 'heist' && stage.key === key;
  const gamble = stage.kind === 'gamble' && stage.key === key;
  const shownRound = round && round.id !== dismissed ? round : null;
  type Screen = 'base' | 'crew' | 'heist' | 'final';
  let screen: Screen = 'base';
  if (stage.kind !== 'spinning' && shownRound && result) {
    if (landing) screen = 'base';
    else if (stage.kind === 'pending') screen = stage.screen;
    else if (result.phase === 'crew') screen = 'crew';
    else if (result.heist) screen = shownRound.state === 'settled' && !heistPlaying && !gamble ? 'final' : 'heist';
  }
  // A settled round from before this visit is shown without a new celebration.
  const fresh = round !== null && celebrate === key;
  const baseGrid = stage.kind === 'spinning' ? (result?.base?.grid ?? DEFAULT_GRID) : (shownRound && result?.base ? result.base.grid : result?.base?.grid ?? DEFAULT_GRID);
  const baseShowsResult = !!(shownRound && result?.base && stage.kind !== 'spinning');
  const highlights = useMemo(() => (baseShowsResult && !stopping && result ? winningCells(result) : new Set<number>()), [baseShowsResult, stopping, result]);
  const phones = useMemo(() => new Set(baseShowsResult && !stopping && result?.base && result.base.phones >= 3 ? phoneCells(result.base.grid) : []), [baseShowsResult, stopping, result]);
  const spinMode = stage.kind === 'spinning' ? stage.mode : result?.round.mode === 'hot' ? 'hot' : 'normal';

  let heist: HwHeist | null = null, previous: HwHeist | null = null;
  if (result?.heist && result.start) {
    if (heistPlaying && stage.kind === 'heist') {
      heist = stage.frame < 0 ? result.start : result.respins[stage.frame].after;
      previous = stage.frame < 0 ? null : result.respins[stage.frame].before;
    } else heist = result.heist;
  }
  const unit = result ? unitCents(result) : 0;

  let line = '';
  if (status === 'signed-out') line = t('Войди в аккаунт, чтобы играть.');
  else if (stage.kind === 'spinning') line = t('Крутим барабаны…');
  else if (status === 'busy' && screen === 'base') line = t('Ждём подтверждения сервера…');
  else if (screen === 'base' && baseShowsResult && result?.base && !stopping) {
    if (result.base.phones >= 3) line = t('Наводка! Собираем банду…');
    else if (shownRound?.state === 'settled') {
      const tier = tierOf(shownRound.spentUnits, shownRound.returnedUnits);
      line = tier === 'none' ? t('Без выигрыша')
        : tier === 'partial' ? tr`Возврат ${formatCents(shownRound.returnedUnits)} из ${formatCents(shownRound.spentUnits)}`
          : tr`Выигрыш ${formatCents(shownRound.returnedUnits)}`;
    }
  } else if (screen === 'base') line = t('Три телефона с наводкой запускают ограбление');

  const notice = status === 'recover' ? 'recover' : status === 'sync-required' ? 'sync' : status === 'unsupported' ? 'unsupported' : status === 'blocked' ? 'blocked' : null;
  const tier: Tier = shownRound?.state === 'settled' ? tierOf(shownRound.spentUnits, shownRound.returnedUnits) : 'none';
  const scene = screen === 'heist' ? 'vault' : 'city';
  // Cora and Dax react only to confirmed events: a tip-off on the landed reels, a fresh big win or clean getaway, a raid on the final card.
  const cheering = cheer !== null && cheer === key && fresh;
  const duoPose: DuoPose = screen === 'base' ? (phones.size ? 'tip' : cheering ? 'win' : 'idle')
    : screen === 'final' ? (result?.heist?.outcome === 'raid' ? 'raid' : cheering ? 'win' : 'idle') : 'idle';

  return <div className="hw-root" data-screen={screen} data-reduced={reducedMotion ? '' : undefined}>
    <div className="hw-bg" style={{ backgroundImage: `url(${SCENE_ART[scene]})` }} />
    <div className="hw-shade" />
    <header className="hw-top">
      <div className="hw-logo" aria-hidden="true">Heatwave<small>{t(screen === 'crew' ? 'СБОР БАНДЫ' : screen === 'final' ? 'ДЕЛО СДЕЛАНО' : 'ОГРАБЛЕНИЕ В ПОРТ-КОРАЛЕ')}</small></div>
      <h1 className="hw-sr">{title}</h1>
      {screen === 'base' ? <div className="hw-news" aria-live="polite"><i aria-hidden="true">{t('П')}</i><div><b>{t('Порт-Корал. Новости')}</b><span>{t(NEWS[news % NEWS.length])}</span></div></div>
        : screen === 'heist' && heist ? <Route object={heist.object} done={heist.phase !== 'running'} /> : <span />}
      <div className="hw-tools">
        <span className="hw-badge">{t('Виртуальные ставки')}</span>
        <button type="button" className="hw-icon" aria-label={t('Об игре')} onClick={() => setInfo(true)}>i</button>
        <button type="button" className="hw-icon" aria-label={muted ? t('Включить звук') : t('Выключить звук')} onClick={() => audio.setMuted(!muted)}>{muted ? '🔇' : '🔊'}</button>
      </div>
    </header>

    {notice ? <div className="hw-notice" role="alert">
      {notice === 'recover' ? <>{t('Ответ сервера не получен. Раунд сохранён.')} <button type="button" onClick={() => void services.recover().catch(() => undefined)}>{t('Проверить раунд')}</button></>
        : notice === 'sync' ? <>{t('Баланс не загружен.')} <button type="button" onClick={() => void services.refresh()}>{t('Обновить')}</button></>
          : notice === 'unsupported' ? t('Этот раунд сохранён по другим правилам. Обнови страницу, ставка не списывается повторно.')
            : t('Сначала завершится операция в другой игре.')}
    </div> : null}
    {(failure || error) && !notice ? <div className="hw-notice" role="alert">{t(failure || error || '')}</div> : null}

    {screen === 'base' ? <section className="hw-screen hw-base">
      <Duo pose={duoPose} alt={t('Главари банды Кора и Дэкс')} />
      <div className="hw-center">
        <Reels grid={baseGrid} stage={stage} mode={spinMode} highlights={highlights} phones={phones} reducedMotion={reducedMotion} />
        <p className={`hw-line${fresh && tier !== 'none' ? ` hw-tier-${tier}` : ''}`} aria-live="polite">{line}</p>
      </div>
      <div className="hw-buy">
        <button type="button" className="hw-tog" aria-pressed={hot} disabled={working} onClick={() => { setHot(!hot); audio.play('click'); }}>
          <b>{t(MODE_INFO.hot.title)}</b><span>{t(MODE_INFO.hot.note)}</span><em>{tr`${price('hot')} за спин`}</em>
        </button>
        <button type="button" disabled={!canStart} onClick={() => setBuy('heist')}>
          <b>{t(MODE_INFO.heist.title)}</b><span>{t(MODE_INFO.heist.note)}</span><em>{price('heist')}</em>
        </button>
        <button type="button" className="hw-hot" disabled={!canStart} onClick={() => setBuy('bank')}>
          <b>{t(MODE_INFO.bank.title)}</b><span>{t(MODE_INFO.bank.note)}</span><em>{price('bank')}</em>
        </button>
      </div>
      <footer className="hw-ctl">
        <div className="hw-k">{t('Баланс')}<b>{balanceLabel ?? '–'}</b></div>
        <StakeControl draft={draft} stake={stake} presets={services.stakes.presetsCents} disabled={working} onDraft={setDraft} />
        <button type="button" className="hw-spin" disabled={!canStart} onClick={() => startRound(hot ? 'hot' : 'normal')}
          aria-label={tr`Крутить за ${price(hot ? 'hot' : 'normal')}`}>
          <span>{t('Крутить')}</span><small>{price(hot ? 'hot' : 'normal')}</small>
        </button>
        <div className="hw-k">{t('Выигрыш')}<b>{shownRound?.state === 'settled' && !landing ? formatCents(shownRound.returnedUnits) : '0.00'}</b></div>
      </footer>
    </section> : null}

    {screen === 'crew' && result ? <section className="hw-screen hw-crew-screen">
      <h2 className="hw-ttl">{t('Кого берём на дело?')}</h2>
      <p className="hw-sub">{t('Выбери двоих. Любой состав даёт одинаковую среднюю отдачу, меняется только разброс.')}</p>
      {result.entry && result.entry !== 'heist' ? <p className="hw-sub hw-entry">{result.entry === 'bank' ? t('Сразу в банк: 6 мешков и 3 звезды розыска')
        : tr`Старт дела: ${result.entry[1]} мешка у ювелирного, звёзд розыска ${Math.min(Number(result.entry[3]), 2)}`}</p> : null}
      <div className="hw-crew" role="group" aria-label={t('Банда')}>
        {CREW_ORDER.map(member => {
          const info = CREW_INFO[member], chosen = picks.includes(member);
          return <button type="button" key={member} className="hw-card" aria-pressed={chosen} disabled={working}
            onClick={() => { audio.play('click'); setPicks(current => (current.includes(member) ? current.filter(m => m !== member) : [...current.slice(-1), member])); }}>
            <Pose className="hw-pic" art={info.art} alt={info.ready} on={chosen} />
            <span className="hw-tx"><b>{t(info.name)}</b><i>{t(info.role)}</i><span>{t(info.perk)}</span></span>
            {chosen ? <span className="hw-in">{t('В деле')}</span> : null}
          </button>;
        })}
      </div>
      <p className="hw-risk" aria-live="polite">{crewIndex(picks) >= 0 ? tr`Риск состава: ${t(CREW_RISK[crewIndex(picks)])}` : tr`Выбрано ${picks.length} из 2`}</p>
      <button type="button" className="hw-go" disabled={crewIndex(picks) < 0 || working || status !== 'crew'} onClick={goCrew}>{t('На дело')}</button>
      <p className="hw-free">{t('Продолжение раунда бесплатно')}</p>
    </section> : null}

    {screen === 'heist' && heist && result && shownRound ? <section className="hw-screen hw-heist">
      <Stars lit={heist.phase === 'complete' && heist.outcome === 'raid' ? 5 : heist.stars} label={tr`Розыск · ×${heistFactor(heist)}`} />
      <div className="hw-mates">
        {HW_CREWS[heist.crew].map(member => <div className="hw-mate" key={member}>
          <Pose className="hw-av" art={CREW_INFO[member].art} alt={CREW_INFO[member].skill} on={perkActive(heist!, member)} />
          <span><b>{t(CREW_INFO[member].name)}</b><span>{t(CREW_INFO[member].perk)}</span>
            {member === 'muscle' && heist.tankUsed ? <span className="hw-on">{t('Облава погашена')}</span> : null}
            {member === 'hacker' && heist.spareUsed ? <span className="hw-on">{t('Лишний пересъём')}</span> : null}</span>
        </div>)}
        <div className="hw-loot">
          <span className="hw-k">{t('Добыча в мешках')}</span>
          <b>{cents(hwLootUnits(heist) * unit)}</b>
          <span className="hw-f">{tr`× ${heistFactor(heist)} за розыск ≈ ${cents(heistCents(result, heist))}`}</span>
        </div>
      </div>
      <div className="hw-center">
        <Vault heist={heist} previous={previous} unit={unit} />
        <p className="hw-line">{heist.phase === 'running' ? t('Каждый новый мешок возвращает пересъёмы к трём')
          : heist.outcome === 'raid' ? t('Облава!') : t('Дело сделано')}</p>
      </div>
      <div className="hw-side">
        <div className="hw-pill"><span className="hw-k">{t('Пересъёмы')}</span><b className="hw-r">{tr`${heist.respins} из ${HW_RESPINS}`}</b>
          <span className="hw-pips">{Array.from({ length: HW_RESPINS }, (_, i) => <span key={i} className={i < heist!.respins ? '' : 'off'} />)}</span></div>
        <div className="hw-pill"><span className="hw-k">{t('Мешков на объекте')}</span><b>{tr`${heist.grid.filter(Boolean).length} из 15`}</b></div>
        <div className="hw-pill"><span className="hw-k">{t('Цель объекта')}</span><b className="hw-sm">{tr`${objectTarget(heist)} мешков · ${t(OBJECT_NAMES[heist.object])}`}</b></div>
      </div>
      <footer className="hw-ctl">
        <div className="hw-k">{t('Цена раунда')}<b>{formatCents(shownRound.spentUnits)}</b></div>
        <div className="hw-k">{t('Продолжение раунда')}<b>{t('Бесплатно')}</b></div>
        <div className="hw-k">{t('Объект')}<b>{tr`${heist.object + 1} из ${HW_OBJECTS.length}`}</b></div>
      </footer>
      {gamble || (heist.phase === 'complete' && heist.outcome === 'raid') ? <div className="hw-siren" aria-hidden="true" /> : null}
      {status === 'decision' && !heistPlaying && !gamble && stage.kind !== 'pending' ? <Decision result={result} disabled={working} onDecide={decide} /> : null}
    </section> : null}

    {screen === 'final' && result && shownRound ? <section className="hw-screen hw-final">
      <Duo pose={duoPose} alt="" />
      <div className="hw-final-card" data-tier={fresh ? tier : undefined}>
        <p className="hw-sub">{result.heist?.outcome === 'raid' ? t(has(result.heist, 'driver') ? 'Облава. Водитель вывез три четверти добычи' : 'Облава. Банда сохранила половину добычи')
          : result.heist?.outcome === 'clean' ? t('Чистый уход ×12') : t('Ушли с добычей')}</p>
        <div className="hw-big">{formatCents(shownRound.returnedUnits)}</div>
        {tier === 'partial' ? <p className="hw-sub">{tr`Возврат меньше цены раунда ${formatCents(shownRound.spentUnits)}`}</p> : tier === 'none' ? <p className="hw-sub">{t('Без выигрыша')}</p> : null}
        <dl className="hw-rows">
          {result.base ? <><dt>{t('Линии на запускающем спине')}</dt><dd>{cents(lineCents(result))}</dd></> : null}
          <dt>{t('Добыча в мешках')}</dt><dd>{result.heist ? cents(hwLootUnits(result.heist) * unit) : '–'}</dd>
          <dt>{t('Множитель')}</dt><dd>×{result.heist ? +heistFactor(result.heist).toFixed(3) : 1}</dd>
          <dt>{t('Цена раунда')}</dt><dd>{formatCents(shownRound.spentUnits)}</dd>
          <dt>{t('Итого за раунд')}</dt><dd>{formatCents(shownRound.returnedUnits)}</dd>
        </dl>
      </div>
      <button type="button" className="hw-go" onClick={collect}>{t('Забрать')}</button>
    </section> : null}

    <Dialog open={buy !== null} onClose={() => setBuy(null)} labelledBy={buyHeading} className="hw-confirm">
      {buy ? <>
        <h2 id={buyHeading}>{t(MODE_INFO[buy].title)}</h2>
        <p>{t(MODE_INFO[buy].note)}</p>
        <p className="hw-price">{tr`Цена раунда: ${price(buy)}`}</p>
        <p className="hw-sub">{tr`Это ${buy === 'heist' ? 70 : 40} ставок по ${stake === undefined ? '–' : formatCents(stake)}. Списание одно, выбор банды и решения после дела бесплатны.`}</p>
        <div className="hw-confirm-row">
          <button type="button" className="hw-go" disabled={!canStart} onClick={() => startRound(buy)}>{tr`Купить за ${price(buy)}`}</button>
          <button type="button" className="hw-cancel" onClick={() => setBuy(null)}>{t('Отмена')}</button>
        </div>
      </> : null}
    </Dialog>
    <GameInfo open={info} onClose={() => setInfo(false)} />
  </div>;
}

function Decision({ result, disabled, onDecide }: { result: NonNullable<HwRound['result']>; disabled: boolean; onDecide: (choice: 'leave' | 'continue') => void }) {
  const heading = useId();
  const h = result.heist!, offer = continueOffer(h), leave = leaveCredit(result);
  const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x), d = gcd(offer.odds.numerator, offer.odds.denominator);
  const [a, b] = offer.share;
  return <div className="hw-modal" role="dialog" aria-modal="false" aria-labelledby={heading}>
    <div className="hw-box">
      <h2 className="hw-ttl" id={heading}>{t(h.object === 2 && h.grid.filter(Boolean).length >= objectTarget(h) ? 'Хранилище вскрыто. Уходим?' : 'Дело закончено. Уходим?')}</h2>
      <p className="hw-sub">{tr`Звёзд розыска: ${h.stars}. Множитель добычи ×${offer.now}.`}</p>
      <div className="hw-ch">
        <button type="button" disabled={disabled} onClick={() => onDecide('leave')}>
          <b>{t('Уйти с добычей')}</b><em>{leave === null ? '–' : formatCents(leave)}</em><span>{t('Добыча фиксируется, раунд заканчивается.')}</span>
        </button>
        <button type="button" className="hw-risky" disabled={disabled} onClick={() => onDecide('continue')}>
          <b>{t('Ещё заход')}</b><em>{offer.clean ? t('Чистый уход ×12') : tr`Множитель ×${offer.next}`}</em>
          <span>{tr`Шанс ${offer.odds.numerator / d} из ${offer.odds.denominator / d}. При облаве остаётся ${a}/${b} текущей суммы.`}</span>
        </button>
      </div>
      <p className="hw-fair">{t('Средняя отдача у обоих вариантов одинакова: решение меняет только риск.')}</p>
    </div>
  </div>;
}

