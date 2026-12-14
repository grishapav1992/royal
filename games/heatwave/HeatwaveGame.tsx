import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { t, tr } from './i18n';
import { slotStakeStep } from '../../src/ui/slotKit/SlotControls';
import { HW_COLS, HW_CREWS, HW_LINES, HW_OBJECTS, HW_PAYTABLE, HW_PHONE, HW_RESPINS, HW_STRIPS, HW_WILD, hwLootUnits, type HwCrewMember, type HwHeist, type HwMode } from '../../src/shared/heatwaveMath';
import { formatCents } from '../../templates/slot-primitive/src/index.ts';
import type { HeatwaveAudio, HwMusic } from './sound';
import {
  BAG_ART, CREW_INFO, CREW_ORDER, CREW_RISK, DUO_BLINK, DUO_POSES, MODE_INFO, NEWS, OBJECT_NAMES, SAFE_ART, SCENE_ART, continueOffer, crewIndex, has,
  headlineOf, heistCents, heistFactor, leaveCredit, lineCents, objectTarget, perkActive, phoneCells, symbolArt, symbolName, symbolTone, tierOf, unitCents,
  winningCells, type DuoPose, type Tier,
} from './story';
import type { HeatwaveServices, HwRound, HwSnapshot } from './wallet-binding';

/** Local presentation of a confirmed round. The server outcome is never changed by it. */
type Stage =
  | { kind: 'idle' }
  | { kind: 'spinning'; mode: 'normal' | 'hot' }
  // tease: two tip-off phones are already on the landed reels, so the next stop is held a moment longer.
  | { kind: 'landing'; key: string; landed: number; tease: boolean }
  | { kind: 'heist'; key: string; frame: number }
  | { kind: 'gamble'; key: string }
  // A free move is in flight: keep the current screen until its playback starts, so the result never flashes first.
  | { kind: 'pending'; screen: 'crew' | 'heist' };

const IDLE: Stage = { kind: 'idle' };
const STOP_STEP = 150, TEASE_STEP = 600, SPIN_MIN = 450, RESPIN_STEP = 620, GAMBLE_SHOW = 1400, CHEER_SHOW = 1500, MOOD_SHOW = 1800;
// Cora and Dax get bored after this long without a spin; blinks come at a random interval in this range.
const BORED_AFTER = 25000, BLINK_MIN = 3000, BLINK_SPREAD = 2500, BLINK_SHOW = 140;
const DEFAULT_GRID = [4, 3, 1, 5, 0, 2, 5, 3, 6, 1, 0, 1, 4, 2, 3];
const keyOf = (round: HwRound) => `${round.id}:${round.revision}`;
const cents = (value: number) => formatCents(String(Math.max(0, Math.round(value))));
const STAR_PATH = 'M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z';
const STAR_LABELS = ['×2', '×3', '×5', '×8'] as const;
const phonesIn = (grid: readonly number[], cols: number) => grid.filter((s, i) => s === HW_PHONE && i % HW_COLS < cols).length;

const InfoIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></svg>;
const SoundIcon = ({ muted }: { muted: boolean }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" />
  {muted ? <path d="M16.5 9.5l5 5M21.5 9.5l-5 5" /> : <><path d="M16.5 8.5a5 5 0 0 1 0 7" /><path d="M19 6a8.5 8.5 0 0 1 0 12" /></>}</svg>;
const PhoneIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18h2" /></svg>;
const CloseIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>;
const ArrowIcon = () => <svg viewBox="0 0 14 10" aria-hidden="true"><path d="M0 5h12M8 1l4 4-4 4" /></svg>;
const Star = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={STAR_PATH} /></svg>;

/**
 * All poses of Cora and Dax stacked in one box: only the shown one is opaque, a switch is a short cross-fade.
 * The blink frame is duo.webp with closed eyes and appears over the normal pose instantly, without a fade.
 */
function Duo({ pose, blink, alt }: { pose: DuoPose; blink: boolean; alt: string }) {
  return <div className="hw-duo-box">
    {(Object.keys(DUO_POSES) as DuoPose[]).map(p => <img key={p} className="hw-duo" src={DUO_POSES[p]} data-on={p === pose ? '' : undefined}
      alt={p === pose ? alt : ''} aria-hidden={p === pose && alt ? undefined : true} draggable={false} />)}
    <img className="hw-duo hw-blink" src={DUO_BLINK} data-on={blink && pose === 'idle' ? '' : undefined} alt="" aria-hidden="true" draggable={false} />
  </div>;
}

/** A crew portrait with its normal and event pose stacked; the event pose fades in over the normal one. */
function Pose({ className, art, alt, on }: { className: string; art: string; alt: string; on: boolean }) {
  return <span className={className} aria-hidden="true">
    <i style={{ backgroundImage: `url(${art})` }} data-on={on ? undefined : ''} />
    <i style={{ backgroundImage: `url(${alt})` }} data-on={on ? '' : undefined} />
  </span>;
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
    <label htmlFor={id}>{t('Ставка')} €</label>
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

function Reels({ grid, stage, mode, highlights, phones, lines, reducedMotion }: {
  grid: readonly number[]; stage: Stage; mode: 'normal' | 'hot'; highlights: Set<number>; phones: Set<number>; lines: readonly { line: number; count: number }[]; reducedMotion: boolean;
}) {
  const spinning = stage.kind === 'spinning';
  const landed = stage.kind === 'landing' ? stage.landed : HW_COLS;
  const tease = stage.kind === 'landing' && stage.tease;
  return <div className="hw-reels" data-spinning={spinning || landed < HW_COLS ? '' : undefined} data-won={lines.length ? '' : undefined} aria-label={t('Барабаны')} role="img">
    {Array.from({ length: HW_COLS }, (_, col) => {
      const moving = spinning || col >= landed;
      const teased = tease && col >= landed ? ' hw-col-tease' : '';
      if (moving && !reducedMotion) {
        const strip = HW_STRIPS[mode][col];
        const shown = Array.from({ length: 12 }, (_, i) => strip[(i * 3 + col * 5) % strip.length]);
        return <div className={`hw-col hw-col-spin${teased}`} key={col}>
          <div className="hw-strip" style={{ '--d': `${0.32 + col * 0.03}s` } as CSSProperties}>
            {[...shown, ...shown].map((symbol, i) => <div className={`hw-cell hw-t-${symbolTone(symbol) || 'lo'}`} key={i}><img src={symbolArt(symbol)} alt="" draggable={false} /></div>)}
          </div>
        </div>;
      }
      return <div className={`hw-col${col === landed - 1 && stage.kind === 'landing' ? ' hw-col-land' : ''}${teased}`} key={col}>
        {[0, 1, 2].map(row => {
          const cell = row * HW_COLS + col, symbol = grid[cell];
          const lit = !moving && highlights.has(cell), phone = !moving && phones.has(cell);
          return <div key={row} className={`hw-cell hw-t-${symbolTone(symbol) || 'lo'}${lit ? ' hw-hit' : ''}${phone ? ' hw-phone' : ''}${moving ? ' hw-dim' : ''}`}>
            <img src={symbolArt(symbol)} alt={moving ? '' : t(symbolName(symbol))} draggable={false} />
          </div>;
        })}
      </div>;
    })}
    {lines.length ? <svg className="hw-paylines" viewBox="0 0 500 300" preserveAspectRatio="none" aria-hidden="true">
      {lines.map(({ line, count }) => {
        const points = Array.from({ length: count }, (_, c) => `${c * 100 + 50},${HW_LINES[line][c] * 100 + 50}`).join(' ');
        return <g key={line}><polyline className="hw-pl-glow" points={points} /><polyline className="hw-pl-core" points={points} /></g>;
      })}
    </svg> : null}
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

/** Three objects of the job in a row, with their bag targets. */
function Route({ object, done, safecracker }: { object: number; done: boolean; safecracker: boolean }) {
  return <ol className="hw-route" aria-label={t('Маршрут ограбления')}>
    {OBJECT_NAMES.map((name, i) => {
      const state = i < object || (done && i === object) ? 'done' : i === object ? 'now' : 'next';
      return <li key={name} className={`hw-route-st hw-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
        <span className="hw-dot">{state === 'done' ? '✓' : i + 1}</span><b>{t(name)}</b>
        <small>{tr`цель ${HW_OBJECTS[i].target - (safecracker ? 1 : 0)}`}</small>
      </li>;
    })}
  </ol>;
}

function RouteChips() {
  return <div className="hw-chips" aria-label={t('Маршрут ограбления')}>
    {OBJECT_NAMES.map((name, i) => <span key={name}>{i ? <ArrowIcon /> : null}<b>{t(name)}</b></span>)}
  </div>;
}

function Wanted({ heist }: { heist: HwHeist }) {
  const lit = heist.phase === 'complete' && heist.outcome === 'raid' ? 5 : heist.stars;
  const factor = +heistFactor(heist).toFixed(3);
  return <div className="hw-wanted" role="img" aria-label={tr`Розыск: звёзд ${lit} из 5, множитель ×${factor}`}>
    <div className="hw-wanted-head"><span>{t('Розыск')}</span><b>×{factor}</b></div>
    <div className="hw-wanted-stars">
      {Array.from({ length: 5 }, (_, i) => <span key={i} className="hw-ws" data-on={i < lit ? '' : undefined} data-raid={i === 4 ? '' : undefined}>
        <i><Star /></i><small>{i < 4 ? STAR_LABELS[i] : t('облава')}</small>
      </span>)}
    </div>
    <div className="hw-heat" />
    <p>{t('Сирена во время пересъёма добавляет звезду. Сирена при четырёх звёздах означает облаву.')}</p>
  </div>;
}

/** What a crew member's perk is doing right now, read from the shown heist state. */
function mateNote(h: HwHeist, member: HwCrewMember): string {
  if (member === 'hacker') return h.spareUsed ? 'Лишний пересъём использован' : 'Лишний пересъём готов';
  if (member === 'muscle') return h.tankUsed ? 'Облава погашена' : 'Погасит одну облаву';
  if (member === 'driver') return 'При облаве сохранит 3/4';
  return 'Цель на мешок меньше';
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
    <h3>{t('Музыка и звуки')}</h3>
    <p className="hw-credits">{t('Музыка')}: {MUSIC_TITLES} · Kevin MacLeod · <a href="https://incompetech.com" target="_blank" rel="noopener noreferrer">incompetech.com</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>; {t('громкость выровнена, края треков сглажены.')}</p>
    <p className="hw-credits">{t('Звуки')}: Kenney, Music Jingles, Casino Audio, Impact Sounds, Interface Sounds · <a href="https://kenney.nl" target="_blank" rel="noopener noreferrer">kenney.nl</a> · CC0; {t('сведены из нескольких записей.')}</p>
  </Dialog>;
}

// Kevin MacLeod themes in the order they appear: four city themes, the crew call, two heists, the decision, the raid.
const MUSIC_TITLES = 'Miami Nights - Extended Theme, Miami Viceroy, Chill Wave, Newer Wave, Mystery Sax, Hiding Your Reality, Outfoxing the Fox, I Can Feel it Coming, Man Down';

export function HeatwaveGame({ title, services, audio, paused, reducedMotion }: {
  title: string; services: HeatwaveServices; audio: HeatwaveAudio; paused: boolean; reducedMotion: boolean;
}) {
  const [snapshot, setSnapshot] = useState<HwSnapshot>(() => services.read());
  const [draft, setDraft] = useState(() => formatCents(services.stakes.defaultCents));
  const [hot, setHot] = useState(false);
  const [stage, setStage] = useState<Stage>(IDLE);
  const [buy, setBuy] = useState<'heist' | 'bank' | null>(null);
  const [tips, setTips] = useState(false);
  const [picks, setPicks] = useState<HwCrewMember[]>([]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [celebrate, setCelebrate] = useState<string | null>(null);
  // Short reaction of Cora and Dax to a confirmed result of this visit: cheer, small win, a near tip-off.
  const [mood, setMood] = useState<{ key: string; pose: DuoPose } | null>(null);
  const [bored, setBored] = useState(false);
  const [blink, setBlink] = useState(false);
  const [details, setDetails] = useState(false);
  const [failure, setFailure] = useState('');
  const [info, setInfo] = useState(false);
  const [muted, setMuted] = useState(() => audio.muted());
  const [news, setNews] = useState(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const buyHeading = useId(), tipsHeading = useId();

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
    clearTimers(); audio.cancel(); setMood(null);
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

  function react(confirmed: HwRound, pose: DuoPose, ms: number) {
    const k = keyOf(confirmed);
    setMood({ key: k, pose });
    later(ms, () => setMood(current => (current?.key === k ? null : current)));
  }

  function finishRound(confirmed: HwRound) {
    audio.spinning(false);
    const tier = confirmed.state === 'settled' ? tierOf(confirmed.spentUnits, confirmed.returnedUnits) : 'none';
    if (confirmed.state === 'settled') {
      setCelebrate(keyOf(confirmed));
      if (tier === 'partial') audio.play('partial');
      else if (tier === 'win') audio.play('win');
      else if (tier === 'big' || tier === 'huge') audio.play(confirmed.result.heist?.outcome === 'clean' ? 'clean' : 'big');
      const outcome = confirmed.result.heist?.outcome;
      if (outcome !== 'raid' && (tier === 'big' || tier === 'huge' || outcome === 'clean')) react(confirmed, 'win', CHEER_SHOW);
      else if (tier === 'win' && !confirmed.result.heist) react(confirmed, 'small', MOOD_SHOW);
      else if (confirmed.result.base?.phones === 2 && !confirmed.result.heist) react(confirmed, 'miss', MOOD_SHOW);
    }
    setStage(IDLE);
  }

  function land(confirmed: HwRound) {
    const k = keyOf(confirmed), grid = confirmed.result.base?.grid ?? [];
    if (reducedMotion || pausedRef.current) { if (confirmed.result.phase === 'crew') audio.play('phone'); finishRound(confirmed); return; }
    const step = (landed: number) => {
      const tease = landed > 0 && landed < HW_COLS && phonesIn(grid, landed) >= 2;
      setStage({ kind: 'landing', key: k, landed, tease });
      if (landed > 0) audio.play('stop', landed);
      if (landed === HW_COLS) audio.spinning(false);
      else if (tease) audio.play('tease', landed);
      if (landed < HW_COLS) later(tease ? STOP_STEP + TEASE_STEP : STOP_STEP, () => step(landed + 1));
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
    setBuy(null); setTips(false); setCelebrate(null); setMood(null); setPicks([]); setDetails(false);
    setNews(value => value + 1);
    const started = performance.now();
    if (mode === 'normal' || mode === 'hot') { setStage({ kind: 'spinning', mode }); audio.play('spin'); audio.spinning(true); }
    void run(() => services.start(mode, draft), confirmed => {
      if (!confirmed.result.base) { finishRound(confirmed); return; }
      const wait = reducedMotion ? 0 : Math.max(0, SPIN_MIN - (performance.now() - started));
      if (wait) later(wait, () => land(confirmed)); else land(confirmed);
    }, () => { audio.spinning(false); setStage(IDLE); });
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

  function collect() { if (round) setDismissed(round.id); setCelebrate(null); setMood(null); setDetails(false); audio.play('collect'); }

  // ---------- which screen ----------

  const landing = stage.kind === 'landing' && stage.key === key;
  // Reels still stopping: no highlights or result text until the last reel has landed.
  const stopping = landing && stage.kind === 'landing' && stage.landed < HW_COLS;
  const teasing = landing && stage.kind === 'landing' && stage.tease;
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
  const paylines = baseShowsResult && !stopping && result?.base ? result.base.wins : [];
  const spinMode = stage.kind === 'spinning' ? stage.mode : result?.round.mode === 'hot' ? 'hot' : 'normal';
  // Tip-off phones on the field so far: during a stop only the landed reels count.
  const phoneCount = !baseShowsResult || !result?.base ? 0 : landing && stage.kind === 'landing' ? phonesIn(result.base.grid, stage.landed) : result.base.phones;

  let heist: HwHeist | null = null, previous: HwHeist | null = null;
  if (result?.heist && result.start) {
    if (heistPlaying && stage.kind === 'heist') {
      heist = stage.frame < 0 ? result.start : result.respins[stage.frame].after;
      previous = stage.frame < 0 ? null : result.respins[stage.frame].before;
    } else heist = result.heist;
  }
  const unit = result ? unitCents(result) : 0;
  // Each screen has its theme: the city, the crew call, the heist, the decision and its outcome.
  const music: HwMusic = screen === 'base' ? 'base' : screen === 'crew' ? 'crew'
    : screen === 'final' ? (result?.heist?.outcome === 'raid' ? 'raid' : 'decision')
    : result?.phase === 'decision' && !heistPlaying ? 'decision' : gamble ? (result?.heist?.outcome === 'raid' ? 'raid' : 'decision') : 'heist';
  useEffect(() => { audio.setMusic(music); }, [audio, music]);

  let line = '';
  if (status === 'signed-out') line = t('Войди в аккаунт, чтобы играть.');
  else if (status === 'busy' && screen === 'base' && stage.kind !== 'spinning') line = t('Ждём подтверждения сервера…');
  else if (screen === 'base' && baseShowsResult && result?.base && !stopping) {
    if (result.base.phones >= 3) line = t('Наводка! Собираем банду…');
    else if (shownRound?.state === 'settled') {
      const tier = tierOf(shownRound.spentUnits, shownRound.returnedUnits);
      line = tier === 'none' ? t('Без выигрыша')
        : tier === 'partial' ? tr`Возврат ${formatCents(shownRound.returnedUnits)} из ${formatCents(shownRound.spentUnits)}`
          : tr`Выигрыш ${formatCents(shownRound.returnedUnits)}`;
    }
  }

  const notice = status === 'recover' ? 'recover' : status === 'sync-required' ? 'sync' : status === 'unsupported' ? 'unsupported' : status === 'blocked' ? 'blocked' : null;
  const tier: Tier = shownRound?.state === 'settled' ? tierOf(shownRound.spentUnits, shownRound.returnedUnits) : 'none';
  const scene = screen === 'base' ? 'city' : 'vault';
  const tipsOpen = tips && screen === 'base';
  const reaction = mood !== null && mood.key === key && fresh ? mood.pose : null;
  // Cora and Dax react only to confirmed events: anticipation while the last reels stop, a tip-off, a fresh result.
  const duoPose: DuoPose = tipsOpen ? 'tip' : teasing ? 'wait' : phones.size ? 'tip' : reaction ?? (bored ? 'bored' : 'idle');
  const finalPose: DuoPose = result?.heist?.outcome === 'raid' ? 'raid' : result?.heist?.outcome === 'clean' || tier === 'big' || tier === 'huge' ? 'win' : 'leave';

  // Long quiet on the main screen: a bored pose until anything changes.
  const restful = screen === 'base' && stage.kind === 'idle' && !paused && !tipsOpen && buy === null && !info;
  useEffect(() => {
    setBored(false);
    if (!restful) return;
    const timer = setTimeout(() => setBored(true), BORED_AFTER);
    return () => clearTimeout(timer);
  }, [restful, key, draft, hot]);
  // Blinks only over the calm pose, never with reduced motion.
  const blinkable = screen === 'base' && duoPose === 'idle' && !paused && !reducedMotion;
  useEffect(() => {
    if (!blinkable) return;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => { setBlink(true); timer = setTimeout(() => { setBlink(false); next(); }, BLINK_SHOW); }, BLINK_MIN + Math.random() * BLINK_SPREAD);
    };
    next();
    return () => { clearTimeout(timer); setBlink(false); };
  }, [blinkable]);

  const hint = teasing ? t('ещё один, и банда в деле') : phoneCount >= 3 && !stopping ? t('банда в деле') : '';

  return <div className="hw-root" data-screen={screen} data-reduced={reducedMotion ? '' : undefined}>
    <div className="hw-bg" style={{ backgroundImage: `url(${SCENE_ART[scene]})` }} />
    <div className="hw-shade" />
    <header className="hw-top">
      <div className="hw-logo" aria-hidden="true">Heatwave</div>
      <h1 className="hw-sr">{title}</h1>
      {screen === 'base' ? <div className="hw-ticker" aria-live="polite"><i aria-hidden="true" /><b>{t('Сканер')}</b><span>{t(NEWS[news % NEWS.length])}</span></div>
        : screen === 'heist' && heist ? <Route object={heist.object} done={heist.phase !== 'running'} safecracker={has(heist, 'safecracker')} /> : <span />}
      <div className="hw-tools">
        <span className="hw-badge">EUR · {t('Виртуальные ставки')}</span>
        <button type="button" className="hw-icon" aria-label={t('Об игре')} onClick={() => { setInfo(true); audio.play('open'); }}><InfoIcon /></button>
        <button type="button" className="hw-icon" aria-label={muted ? t('Включить звук') : t('Выключить звук')} onClick={() => audio.setMuted(!muted)}><SoundIcon muted={muted} /></button>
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
      <Duo pose={duoPose} blink={blink} alt={t('Главари банды Кора и Дэкс')} />
      <div className="hw-center">
        <div className="hw-reels-wrap">
          <Reels grid={baseGrid} stage={stage} mode={spinMode} highlights={highlights} phones={phones} lines={paylines} reducedMotion={reducedMotion} />
          {line ? <p className={`hw-line${fresh && tier !== 'none' ? ` hw-tier-${tier}` : ''}`} aria-live="polite">{line}</p> : <p className="hw-line hw-line-empty" aria-live="polite" />}
        </div>
        <div className="hw-phones" role="img" aria-label={tr`Телефонов с наводкой: ${Math.min(phoneCount, 3)} из 3`}>
          <span className="hw-phones-k">{t('Телефоны с наводкой')}</span>
          {[0, 1, 2].map(i => <span key={i} className="hw-ph" data-on={i < phoneCount ? '' : undefined}><img src={symbolArt(HW_PHONE)} alt="" draggable={false} /></span>)}
          <span className="hw-phones-hint">{hint}</span>
        </div>
      </div>
      <aside className="hw-teaser" aria-label={t('Ограбление')}>
        <h2>{t('Ограбление')}</h2>
        <p>{t('Три телефона с наводкой в любом месте поля запускают дело.')}</p>
        <ol>{OBJECT_NAMES.map((name, i) => <li key={name}><b>{t(name)}</b><span>{tr`цель ${HW_OBJECTS[i].target} мешков`}</span></li>)}</ol>
        <p className="hw-teaser-x">{t('Звёзды розыска умножают добычу до ×8')}</p>
      </aside>
      <footer className="hw-ctl">
        <div className="hw-k hw-k-bal">{t('Баланс')} €<b>{balanceLabel ?? '–'}</b></div>
        <StakeControl draft={draft} stake={stake} presets={services.stakes.presetsCents} disabled={working} onDraft={setDraft} />
        <button type="button" className="hw-toggle" aria-pressed={hot} disabled={working} onClick={() => { setHot(!hot); audio.play('click'); }}>
          <span className="hw-knob"><i /></span>
          <span className="hw-toggle-tx"><b>{t(MODE_INFO.hot.title)}</b><small>{tr`спин ${price('hot')}, наводки вдвое чаще`}</small></span>
        </button>
        <button type="button" className="hw-spin" disabled={!canStart} onClick={() => startRound(hot ? 'hot' : 'normal')}
          aria-label={tr`Крутить за ${price(hot ? 'hot' : 'normal')}`}>
          <span>{t('Крутить')}</span><small>{tr`за ${price(hot ? 'hot' : 'normal')}`}</small>
        </button>
        <div className="hw-k hw-k-win">{t('Выигрыш')}<b>{shownRound?.state === 'settled' && !landing ? formatCents(shownRound.returnedUnits) : '0.00'}</b></div>
        <button type="button" className="hw-tips" aria-expanded={tipsOpen} disabled={working} onClick={() => { setTips(true); audio.play('open'); }}><PhoneIcon />{t('Наводки')}</button>
      </footer>
      {tipsOpen ? <>
        <div className="hw-scrim" onClick={() => setTips(false)} />
        <aside className="hw-drawer" aria-labelledby={tipsHeading} onKeyDown={event => { if (event.key === 'Escape') setTips(false); }}>
          <div className="hw-drawer-head">
            <h2 id={tipsHeading}>{t('Наводки')}</h2>
            <button type="button" className="hw-icon" aria-label={t('Закрыть')} autoFocus onClick={() => setTips(false)}><CloseIcon /></button>
          </div>
          <p>{tr`Цена считается от текущей ставки ${stake === undefined ? '–' : formatCents(stake)}. Списание одно, выбор банды и решения после дела бесплатны.`}</p>
          <div className="hw-offer">
            <div className="hw-offer-head"><h3>{t(MODE_INFO.heist.title)}</h3><b>{price('heist')}</b></div>
            <p>{tr`Полное дело: ювелирный, яхта-казино, банк. Это 70 ставок по ${stake === undefined ? '–' : formatCents(stake)}.`}</p>
            <RouteChips />
            <button type="button" className="hw-offer-go" disabled={!canStart} onClick={() => setBuy('heist')}>{tr`Купить за ${price('heist')}`}</button>
          </div>
          <div className="hw-offer">
            <div className="hw-offer-head"><h3>{t(MODE_INFO.bank.title)}</h3><b>{price('bank')}</b></div>
            <p>{tr`Только банк: старт с 6 мешками и 3 звёздами розыска. Это 40 ставок по ${stake === undefined ? '–' : formatCents(stake)}.`}</p>
            <button type="button" className="hw-offer-go hw-ghost" disabled={!canStart} onClick={() => setBuy('bank')}>{tr`Купить за ${price('bank')}`}</button>
          </div>
          <p className="hw-drawer-note">{t('Перед списанием покажем сумму ещё раз и попросим подтвердить.')}</p>
        </aside>
      </> : null}
    </section> : null}

    {screen === 'crew' && result ? <section className="hw-screen hw-crew-screen">
      <div className="hw-crew-head">
        <div>
          <h2 className="hw-ttl">{t('Наводка есть. Возьмите двоих в банду')}</h2>
          <p className="hw-sub">{result.entry && result.entry !== 'heist' ? (result.entry === 'bank' ? t('Сразу в банк: 6 мешков и 3 звезды розыска')
            : tr`Старт дела: ${result.entry[1]} мешка у ювелирного, звёзд розыска ${Math.min(Number(result.entry[3]), 2)}`) : t('Каждый помогает по-своему. Выбор бесплатный.')}</p>
        </div>
        <RouteChips />
      </div>
      <div className="hw-crew" role="group" aria-label={t('Банда')}>
        {CREW_ORDER.map(member => {
          const info = CREW_INFO[member], chosen = picks.includes(member);
          return <button type="button" key={member} className="hw-card" aria-pressed={chosen} disabled={working}
            data-off={picks.length === 2 && !chosen ? '' : undefined}
            onClick={() => { audio.play('click'); setPicks(current => (current.includes(member) ? current.filter(m => m !== member) : [...current.slice(-1), member])); }}>
            <Pose className="hw-pic" art={info.art} alt={info.ready} on={chosen} />
            {chosen ? <span className="hw-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span> : null}
            <span className="hw-tx"><span className="hw-tx-name"><b>{t(info.name)}</b><i>{t(info.role)}</i></span><span>{t(info.perk)}</span></span>
          </button>;
        })}
      </div>
      <div className="hw-crew-bar">
        <div className="hw-team"><span>{t('Банда')}</span><b>{picks.length ? picks.map(m => t(CREW_INFO[m].name)).join(t(' и ')) : t('Выберите двоих')}</b></div>
        <div className="hw-risk" aria-live="polite">
          <div className="hw-risk-head"><span>{t('Разброс выигрыша')}</span><b>{crewIndex(picks) >= 0 ? t(CREW_RISK[crewIndex(picks)]) : tr`выбрано ${picks.length} из 2`}</b></div>
          <div className="hw-segs">{[0, 1, 2].map(i => <span key={i} data-on={crewIndex(picks) >= 0 && i <= ['низкий', 'средний', 'высокий'].indexOf(CREW_RISK[crewIndex(picks)]) ? '' : undefined} />)}</div>
          <p>{t('Средняя отдача у любой пары одинакова, пара меняет только риск.')}</p>
        </div>
        <button type="button" className="hw-go" disabled={crewIndex(picks) < 0 || working || status !== 'crew'} onClick={goCrew}>{t('На дело')}</button>
      </div>
    </section> : null}

    {screen === 'heist' && heist && result && shownRound ? <section className="hw-screen hw-heist">
      <div className="hw-left">
        <span className="hw-cap">{t('Банда')}</span>
        {HW_CREWS[heist.crew].map(member => <div className="hw-mate" key={member}>
          <Pose className="hw-av" art={CREW_INFO[member].art} alt={CREW_INFO[member].skill} on={perkActive(heist!, member)} />
          <span><b>{t(CREW_INFO[member].name)}</b><span className={perkActive(heist!, member) ? 'hw-on' : ''}>{t(mateNote(heist!, member))}</span></span>
        </div>)}
        <div className="hw-object">
          <span>{tr`Объект ${heist.object + 1} из ${HW_OBJECTS.length}`}</span>
          <b>{t(OBJECT_NAMES[heist.object])}</b>
          <span>{tr`Цель ${objectTarget(heist)} мешков`}</span>
        </div>
      </div>
      <div className="hw-center">
        <Vault heist={heist} previous={previous} unit={unit} />
        <div className="hw-progress">
          <div className="hw-goal">
            <div className="hw-goal-head"><span>{t('Мешков до цели')}</span><b>{tr`${heist.grid.filter(Boolean).length} из ${objectTarget(heist)}`}</b></div>
            <div className="hw-bar"><i style={{ width: `${Math.min(100, heist.grid.filter(Boolean).length / objectTarget(heist) * 100)}%` }} /></div>
          </div>
          <div className="hw-respins" role="img" aria-label={tr`Пересъёмы: ${heist.respins} из ${HW_RESPINS}`}>
            <span>{t('Пересъёмы')}</span>
            <span className="hw-chipset">{Array.from({ length: Math.max(HW_RESPINS, heist.respins) }, (_, i) => <i key={i} data-on={i < heist!.respins ? '' : undefined} />)}</span>
          </div>
        </div>
        <p className="hw-line hw-heist-line" aria-live="polite">{heist.phase === 'running' ? '' : heist.outcome === 'raid' ? t('Облава!') : t('Дело сделано')}</p>
      </div>
      <div className="hw-right">
        <Wanted heist={heist} />
        <div className="hw-lootcard">
          <span>{t('Добыча сейчас')}</span>
          <b>{cents(heistCents(result, heist))}</b>
          <span>{tr`в мешках ${cents(hwLootUnits(heist) * unit)}, ×${+heistFactor(heist).toFixed(3)} за розыск`}</span>
        </div>
      </div>
      <footer className="hw-foot">{tr`Цена раунда ${formatCents(shownRound.spentUnits)}. Продолжение раунда бесплатно.`}</footer>
      {gamble || (heist.phase === 'complete' && heist.outcome === 'raid') ? <div className="hw-siren" aria-hidden="true" /> : null}
      {status === 'decision' && !heistPlaying && !gamble && stage.kind !== 'pending' ? <Decision result={result} disabled={working} onDecide={decide} /> : null}
    </section> : null}

    {screen === 'final' && result && shownRound ? <section className="hw-screen hw-final">
      <article className="hw-paper" data-tier={fresh ? tier : undefined}>
        <header className="hw-mast"><b>{t('Новости Порт-Корала')}</b><span>{t('Вечерний выпуск')}</span></header>
        <h2>{result.heist ? t(headlineOf(result.heist)) : ''}</h2>
        <div className="hw-paper-body">
          <figure>
            <img src={DUO_POSES[finalPose]} alt={t('Кора и Дэкс у розового кабриолета')} draggable={false} />
            <figcaption>{t('Подозреваемые у розового кабриолета. Снимок очевидца.')}</figcaption>
          </figure>
          <div className="hw-paper-tx">
            <div className="hw-sum"><span>{t('Банда ушла с')}</span><b>{formatCents(shownRound.returnedUnits)}</b></div>
            {tier === 'partial' ? <p className="hw-paper-note">{tr`Возврат меньше цены раунда ${formatCents(shownRound.spentUnits)}`}</p> : tier === 'none' ? <p className="hw-paper-note">{t('Без выигрыша')}</p> : null}
            {details ? <dl className="hw-rows">
              {result.base ? <><dt>{t('Линии на запускающем спине')}</dt><dd>{cents(lineCents(result))}</dd></> : null}
              <dt>{t('Добыча в мешках')}</dt><dd>{result.heist ? cents(hwLootUnits(result.heist) * unit) : '–'}</dd>
              <dt>{t('Множитель')}</dt><dd>×{result.heist ? +heistFactor(result.heist).toFixed(3) : 1}</dd>
              <dt>{t('Цена раунда')}</dt><dd>{formatCents(shownRound.spentUnits)}</dd>
              <dt>{t('Итого за раунд')}</dt><dd>{formatCents(shownRound.returnedUnits)}</dd>
            </dl> : <p className="hw-story">{t(result.heist?.outcome === 'clean' ? 'Ювелирный, казино на яхте и банк за один вечер. К закату след кабриолета потерялся у марины.'
              : result.heist?.outcome === 'raid' ? (has(result.heist, 'driver') ? 'Полиция накрыла банду у марины, но водитель успел вывезти три четверти добычи.' : 'Полиция накрыла банду у марины. Банде осталась половина добычи.')
                : 'Банда ушла до приезда полиции. Свидетели запомнили только розовый кабриолет.')}</p>}
            <button type="button" className="hw-more" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? t('Скрыть') : t('Подробнее')}</button>
          </div>
        </div>
      </article>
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
  const luck = offer.odds.numerator / d, of = offer.odds.denominator / d;
  const [a, b] = offer.share;
  return <div className="hw-modal" role="dialog" aria-modal="false" aria-labelledby={heading}>
    <div className="hw-decide-head">
      <h2 className="hw-ttl" id={heading}>{t(h.object === 2 && h.grid.filter(Boolean).length >= objectTarget(h) ? 'Хранилище вскрыто. Уходим?' : 'Дело закончено. Уходим?')}</h2>
      <div className="hw-wanted-pill" role="img" aria-label={tr`Звёзд розыска: ${h.stars}. Множитель добычи ×${offer.now}.`}>
        <span>{t('Розыск')}</span>
        {Array.from({ length: 5 }, (_, i) => <i key={i} data-on={i < h.stars ? '' : undefined}><Star /></i>)}
        <b>×{offer.now}</b>
      </div>
    </div>
    <div className="hw-halves">
      <section className="hw-half hw-half-leave">
        <img src={DUO_POSES.leave} alt="" draggable={false} />
        <h3>{t('Уйти с добычей')}</h3>
        <b className="hw-half-big">{leave === null ? '–' : formatCents(leave)}</b>
        <p>{t('Без риска. Сумма сразу уходит на баланс.')}</p>
        <button type="button" disabled={disabled} onClick={() => onDecide('leave')}>{leave === null ? t('Забрать') : tr`Забрать ${formatCents(leave)}`}</button>
      </section>
      <section className="hw-half hw-half-risk">
        <img src={DUO_POSES.wait} alt="" draggable={false} />
        <h3>{t('Ещё заход')}</h3>
        <div className="hw-half-mult"><b className="hw-half-big">×{offer.next}</b><span>{offer.clean ? tr`чистый уход вместо ×${offer.now}` : tr`вместо ×${offer.now}`}</span></div>
        {of <= 12 ? <div className="hw-luck" aria-hidden="true">{Array.from({ length: of }, (_, i) => <i key={i} data-on={i < luck ? '' : undefined} />)}</div>
          : <div className="hw-luck hw-luck-bar" aria-hidden="true"><i data-on="" style={{ flex: `0 0 ${luck / of * 100}%` }} /></div>}
        <p>{tr`Удача ${luck} из ${of}. При облаве останется ${a}/${b} текущей суммы.`}</p>
        <button type="button" disabled={disabled} onClick={() => onDecide('continue')}>{t('Рискнуть')}</button>
      </section>
    </div>
    <p className="hw-fair">{t('Средняя отдача у обоих вариантов одинакова: выбор меняет только риск.')}</p>
  </div>;
}
