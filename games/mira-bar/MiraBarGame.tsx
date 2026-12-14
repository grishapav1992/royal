import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { t, tr } from './i18n';
import { slotStakeStep } from '../../src/ui/slotKit/SlotControls';
import { AUTO_SPIN_COUNTS, Autoplay } from '../../src/ui/slotKit/SlotAutoplay';
import {
  MB_COLS, MB_FREE_SPINS, MB_MAX_BONUS_SPINS, MB_ORDER_NEEDS, MB_ORDER_PRIZE, MB_ORDER_PRIZE_BY_RULES, MB_PAYING, MB_PAYTABLE, MB_ROWS, MB_SHIFT_MULT, MB_SHIFT_STEPS, MB_STRIPS,
  type MbGrid, type MbRulesVersion,
} from '../../src/shared/miraBarMath';
import { formatCents } from '../../templates/slot-primitive/src/index.ts';
import { EVENT_LINES, EVENT_MOVES, FACES, FAREWELL_MOVE, POSES, SHOTS_OF, STAGE_MOVES, chatReply, greeting, stageLine, frameArt, idleMove, moveLength,
  type Beat, type Face, type Line, type Move, type Shot } from './mira';
import type { MiraBarAudio } from './sound';
import {
  BACKDROP, DEFAULT_GRID, OUTFITS, OUTFIT_NAMES, SPIN_MIN, TIER_NAMES, hundredthsCents, miraBarTimeline, multiplierOf, symbolArt, symbolName, tierOf,
  type Banner, type Frame, type Meter, type MiraEvent, type OrderView, type Outfit, type Tier,
} from './story';
import type { MbRoundView, MbSnapshot, MiraBarServices } from './wallet-binding';
import { faceOf, type MiraBarTalkService } from './talk';
import { MIRA_BAR_TALK_MAX, quietSession, type MiraBarTalkEvent, type MiraBarTalkSession } from '../../src/shared/miraBarTalk';
import { MIRA_BAR_SAID_MAX, isMiraBarLine } from '../../src/shared/miraBarLines';

/** Local playback of a confirmed round. The server outcome is never changed by it. */
type Play = { key: string; index: number; live: boolean };
/** One line of the conversation shown under Mira's portrait. */
type Turn = { id: number; who: 'mira' | 'me'; text: string };

const LAST_STEP = MB_SHIFT_STEPS[MB_SHIFT_STEPS.length - 1];
const TALK_STEP = 28, MOUTH_STEP = 140, REACT_HOLD = 1400, ANSWER_HOLD = 500, DRESS_DELAY = 3200, KEPT_TURNS = 30;
// A dry spell is mentioned at most once in this time, so a long autoplay does not repeat it.
const DRY_GAP = 180_000;
// Autoplay rests between rounds so a result can be seen; while the guest talks, Mira reacts to the reels with moves only.
const AUTO_GAP = 900, TALK_QUIET = 20000;

function Dialog({ open, onClose, labelledBy, children, className = '' }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return <dialog ref={ref} className={`mb-dialog ${className}`} aria-labelledby={labelledBy} onClose={onClose} onCancel={onClose}>{open ? children : null}</dialog>;
}

function StakeControl({ draft, stake, presets, maximum, disabled, onDraft }: {
  draft: string; stake: string | undefined; presets: readonly string[]; maximum: string; disabled: boolean; onDraft: (value: string) => void;
}) {
  const id = useId();
  const previous = stake === undefined ? undefined : slotStakeStep(presets, stake, -1);
  const next = stake === undefined ? undefined : slotStakeStep(presets, stake, 1);
  return <div className="mb-stake">
    <label htmlFor={id}>{t('Ставка')} €</label>
    <div className="mb-stake-row">
      <button type="button" className="mb-step" aria-label={t('Уменьшить ставку')} disabled={disabled || previous === undefined}
        onClick={() => previous !== undefined && onDraft(formatCents(previous))}>−</button>
      <input id={id} className="mb-stake-input" type="text" inputMode="decimal" autoComplete="off" maxLength={12} value={draft}
        aria-invalid={stake === undefined} aria-describedby={`${id}-hint`} disabled={disabled} onChange={event => onDraft(event.target.value)} />
      <select className="mb-stake-presets" aria-label={t('Быстрый выбор ставки')} value="" disabled={disabled}
        onChange={event => { if (event.target.value) onDraft(formatCents(event.target.value)); }}>
        <option value="" disabled>▾</option>
        {presets.map(value => <option key={value} value={value}>{formatCents(value)}</option>)}
      </select>
      <button type="button" className="mb-step" aria-label={t('Увеличить ставку')} disabled={disabled || next === undefined}
        onClick={() => next !== undefined && onDraft(formatCents(next))}>+</button>
    </div>
    <p className="mb-stake-hint" id={`${id}-hint`} aria-live="polite">{stake === undefined ? tr`от 0.10 до ${formatCents(maximum)}, шаг 0.01` : ''}</p>
  </div>;
}

function Reels({ grid, rolling, mode, wins, shakers, shaking, revealed, reducedMotion, label }: {
  grid: MbGrid; rolling: number; mode: 'base' | 'bonus'; wins: ReadonlySet<number>; shakers: ReadonlySet<number>; shaking: boolean; revealed: boolean; reducedMotion: boolean; label: string;
}) {
  // `rolling` is the first reel that still rolls; MB_COLS means every reel has stopped.
  return <div className="mb-reels" data-bonus={mode === 'bonus' ? '' : undefined} role="img" aria-label={label}>
    {Array.from({ length: MB_COLS }, (_, col) => {
      if (col >= rolling && !reducedMotion) {
        const strip = MB_STRIPS[mode][col];
        const shown = Array.from({ length: 12 }, (_, i) => strip[(i * 3 + col * 5) % strip.length]);
        return <div className="mb-col mb-col-spin" key={col}>
          <div className="mb-strip" style={{ '--d': `${0.3 + col * 0.03}s` } as CSSProperties}>
            {[...shown, ...shown].map((symbol, i) => <div className="mb-cell" key={i}><img src={symbolArt(symbol)} alt="" draggable={false} /></div>)}
          </div>
        </div>;
      }
      return <div className={`mb-col${col === rolling - 1 && rolling < MB_COLS ? ' mb-col-land' : ''}`} key={col}>
        {Array.from({ length: MB_ROWS }, (_, row) => {
          const cell = row * MB_COLS + col, symbol = grid[col][row], moving = col >= rolling;
          const shaker = shakers.has(cell);
          return <div key={row} className={`mb-cell${wins.has(cell) && !moving ? ' mb-hit' : ''}${moving ? ' mb-dim' : ''}${shaker && shaking ? ' mb-shake' : ''}${shaker && revealed ? ' mb-reveal' : ''}`}>
            <img src={symbolArt(symbol)} alt={moving ? '' : t(symbolName(symbol))} draggable={false} />
          </div>;
        })}
      </div>;
    })}
  </div>;
}

/** Order cards of a confirmed round: prizes follow the rules the round was accepted under. */
function Orders({ orders, stakeUnits, stage, rules }: { orders: readonly OrderView[]; stakeUnits: string; stage: number; rules: MbRulesVersion }) {
  const mult = multiplierOf(stage);
  return <ol className="mb-orders" aria-label={t('Заказы гостей')}>
    {orders.map((order, i) => <li key={`${i}:${order.tier}:${order.symbols.join()}`} className="mb-order" data-done={order.done ? '' : undefined} data-tier={order.tier}>
      <div className="mb-order-head"><b>{t(TIER_NAMES[order.tier])}</b><span>{formatCents(hundredthsCents(stakeUnits, MB_ORDER_PRIZE_BY_RULES[rules][order.tier] * mult))}</span></div>
      <div className="mb-order-rows">
        {order.symbols.map((symbol, k) => <span key={k} className="mb-need" data-full={order.have[k] >= order.need[k] ? '' : undefined}>
          <img src={symbolArt(symbol)} alt={t(symbolName(symbol))} draggable={false} /><span>{order.have[k]}/{order.need[k]}</span>
        </span>)}
      </div>
    </li>)}
  </ol>;
}

function ShiftMeter({ meter }: { meter: Meter | null }) {
  const completed = meter?.completed ?? 0;
  return <div className="mb-card mb-shift">
    <h3>{t('После закрытия')}</h3>
    <div className="mb-meter" role="img" aria-label={tr`Выполнено заказов ${completed} из ${LAST_STEP}`}>
      {Array.from({ length: LAST_STEP }, (_, i) => <span key={i} data-full={i < completed ? '' : undefined} data-step={MB_SHIFT_STEPS.includes(i + 1) ? `×${MB_SHIFT_MULT[MB_SHIFT_STEPS.indexOf(i + 1) + 1]}` : undefined} />)}
    </div>
    {meter ? <dl className="mb-rows">
      <dt>{t('Заказов')}</dt><dd>{meter.completed}</dd>
      <dt>{t('Множитель призов')}</dt><dd>×{multiplierOf(meter.stage)}</dd>
      <dt>{t('Вращений осталось')}</dt><dd>{meter.spinsLeft}</dd>
    </dl> : <p className="mb-note">{tr`На ${MB_SHIFT_STEPS[0]}, ${MB_SHIFT_STEPS[1]} и ${MB_SHIFT_STEPS[2]} заказах призы растут до ×${MB_SHIFT_MULT[1]}, ×${MB_SHIFT_MULT[2]} и ×${MB_SHIFT_MULT[3]}.`}</p>}
  </div>;
}

/** Pays per way as multiples of the stake: exact at every stake, unlike rounded cents. */
function Paytable() {
  return <div className="mb-card mb-pays">
    <h3>{t('243 пути: за 3 / 4 / 5, × ставка')}</h3>
    <table><tbody>
      {[...MB_PAYING].reverse().map(symbol => <tr key={symbol}>
        <td><img src={symbolArt(symbol)} alt={t(symbolName(symbol))} draggable={false} /></td>
        {MB_PAYTABLE[symbol].map((pay, i) => <td key={i}>×{pay / 100}</td>)}
      </tr>)}
    </tbody></table>
  </div>;
}

function GameInfo({ open, onClose }: { open: boolean; onClose: () => void }) {
  const heading = useId();
  return <Dialog open={open} onClose={onClose} labelledBy={heading} className="mb-info">
    <form method="dialog"><button className="mb-close" autoFocus>{t('Закрыть')}</button></form>
    <h2 id={heading}>{t('Об игре')}</h2>
    <p>{t('Поле 5×3, 243 пути. Символ платит, если стоит на соседних барабанах слева направо в любой строке. Выплата за путь умножается на ставку, все пути входят в одну ставку.')}</p>
    <table className="mb-paytable"><thead><tr><th>{t('Символ')}</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody>
      {[...MB_PAYING].reverse().map(symbol => <tr key={symbol}><td><img src={symbolArt(symbol)} alt="" />{t(symbolName(symbol))}</td>
        {MB_PAYTABLE[symbol].map((pay, i) => <td key={i}>×{pay / 100}</td>)}</tr>)}
    </tbody></table>
    <p>{t('Шейкеры встряхиваются и все открываются одним и тем же символом.')}</p>
    <h3>{t('После закрытия')}</h3>
    <p>{tr`Три, четыре или пять колокольчиков «Последний заказ» в любом месте дают ${MB_FREE_SPINS[3]}, ${MB_FREE_SPINS[4]} или ${MB_FREE_SPINS[5]} бесплатных вращений.`}</p>
    <p>{tr`Гости делают три заказа: простой (два ингредиента по ${MB_ORDER_NEEDS.simple[0]}), средний (три ингредиента по ${MB_ORDER_NEEDS.medium[0]}, ${MB_ORDER_NEEDS.medium[1]} и ${MB_ORDER_NEEDS.medium[2]}) и фирменный «Рояль» (${MB_ORDER_NEEDS.signature[0]} коктейлей и два ингредиента по ${MB_ORDER_NEEDS.signature[1]}). Символы с барабанов наливаются во все заказы, которым они нужны.`}</p>
    <p>{tr`Выполненный заказ платит ${MB_ORDER_PRIZE.simple / 100}, ${MB_ORDER_PRIZE.medium / 100} или ${MB_ORDER_PRIZE.signature / 100} ставок и сменяется новым. Средний и фирменный дают ещё одно вращение, всего не больше ${MB_MAX_BONUS_SPINS}.`}</p>
    <p>{tr`На ${MB_SHIFT_STEPS[0]}, ${MB_SHIFT_STEPS[1]} и ${MB_SHIFT_STEPS[2]} заказах призы следующих заказов растут до ×${MB_SHIFT_MULT[1]}, ×${MB_SHIFT_MULT[2]} и ×${MB_SHIFT_MULT[3]}. Пути в бонусе платят как обычно.`}</p>
    <p>{t('Ставка списывается один раз за весь раунд, бонус входит в неё. Покупки бонуса нет. Теоретическая отдача 96%. Наибольший выигрыш ограничен 10 000 ставок.')}</p>
    <p>{t('Используется общий виртуальный баланс Royal. Реальных денег и вывода нет.')}</p>
    <h3>{t('Автоигра')}</h3>
    <p>{tr`Кнопка «Авто» крутит ${AUTO_SPIN_COUNTS.join(', ')} раундов подряд по выбранной ставке, каждый раунд оплачивается отдельно, как обычное вращение. Следующий начинается, когда предыдущий показан до конца, вместе со сменой. Автоигра останавливается кнопкой «Стоп», на паузе или в скрытой вкладке, при ошибке и когда не хватает баланса. Ставку во время автоигры менять нельзя.`}</p>
    <h3>{t('Образы Миры')}</h3>
    <p>{t('Шаги бонуса меняют образ Миры. Образ сохраняется только до конца бонуса и не продаётся.')}</p>
    <p className="mb-note">{t('Ответы Миры в чате пока заготовлены заранее.')}</p>
  </Dialog>;
}

/** Mira's portrait: every face of the current outfit stacked; only the shown one is opaque. */
// Faces with another arm pose cross-fade; action frames always switch sharply, like a flip book.
function Portrait({ outfit, shot: wanted }: { outfit: Outfit; shot: Shot }) {
  // An outfit's own frame may still be on when the outfit changes back; then the base pose stands in.
  const shot: Shot = SHOTS_OF[outfit].includes(wanted) ? wanted : 'base';
  const previous = useRef<Shot>(shot);
  const face = (s: Shot): s is Face => (FACES as readonly Shot[]).includes(s);
  const was = previous.current;
  const fade = face(shot) && face(was) && (POSES.has(shot) || POSES.has(was));
  useEffect(() => { previous.current = shot; }, [shot]);
  return <div className="mb-face">
    <div className="mb-portrait" data-fade={fade ? '' : undefined}>
      {SHOTS_OF[outfit].map(f => <img key={f} src={frameArt(outfit, f)} alt="" aria-hidden="true" draggable={false} data-on={f === shot ? '' : undefined} />)}
      {outfit !== 'dress' ? <span className="mb-outfit">{t(OUTFIT_NAMES[outfit])}</span> : null}
    </div>
  </div>;
}

/** The conversation under the portrait: earlier turns scroll up, Mira's current line is typed at the bottom. */
function Thread({ log, text, typing }: { log: readonly Turn[]; text: string; typing: boolean }) {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => { const list = ref.current; if (list) list.scrollTop = list.scrollHeight; }, [log, text]);
  return <ol className="mb-thread" ref={ref} aria-label={t('Разговор с Мирой')}>
    {log.map(turn => <li key={turn.id} className={turn.who === 'me' ? 'mb-turn mb-me' : 'mb-turn'}>
      <span className="mb-sr">{turn.who === 'me' ? t('Ты') : t('Мира')}: </span>{turn.text}</li>)}
    {text ? <li className="mb-turn" aria-live="polite" data-typing={typing ? '' : undefined}><span className="mb-sr">{t('Мира')}: </span>{text}</li> : null}
  </ol>;
}

/** Mira's speech: an optional reaction face first, then typed text with a moving mouth, and blinking at rest. */
function useMira(paused: boolean, reducedMotion: boolean) {
  const [reaction, setReaction] = useState<Face | null>(null);
  const [full, setFull] = useState('');
  const [typed, setTyped] = useState(0);
  const [mouth, setMouth] = useState(0);
  const [blink, setBlink] = useState(false);
  const [log, setLog] = useState<readonly Turn[]>([]);
  // The frame of an action in progress; it is shown over any face.
  const [beat, setBeat] = useState<Beat | null>(null);
  const moving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const said = useRef('');
  // Her prepared lines since the guest last wrote: the server adds them to the conversation she answers.
  const spoken = useRef<string[]>([]);
  const turnId = useRef(0);
  const token = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = (ms: number, run: () => void) => { const id = setTimeout(() => { timers.current.delete(id); run(); }, ms); timers.current.add(id); };
  const stop = () => { for (const id of timers.current) clearTimeout(id); timers.current.clear(); };
  const still = () => { if (moving.current) clearTimeout(moving.current); moving.current = null; setBeat(null); };
  useEffect(() => () => { stop(); if (moving.current) clearTimeout(moving.current); }, []);
  useEffect(() => { if (paused || reducedMotion) still(); }, [paused, reducedMotion]);
  useEffect(() => {
    if (paused || reducedMotion) { setBlink(false); return; }
    let timer: ReturnType<typeof setTimeout>;
    const loop = () => { timer = setTimeout(() => { setBlink(true); timer = setTimeout(() => { setBlink(false); loop(); }, 150); }, 3000 + Math.random() * 2000); };
    loop();
    return () => clearTimeout(timer);
  }, [paused, reducedMotion]);
  const talking = typed < full.length && reaction === null;
  useEffect(() => {
    if (!talking || reducedMotion) { setMouth(0); return; }
    const id = setInterval(() => setMouth(m => (m + 1) % 3), MOUTH_STEP);
    return () => clearInterval(id);
  }, [talking, reducedMotion]);

  /** Mira's finished line moves into the conversation before she says the next one. */
  function keep(turn?: Omit<Turn, 'id'>) {
    const previous = said.current;
    said.current = '';
    const added = [...(previous ? [{ who: 'mira' as const, text: previous }] : []), ...(turn ? [turn] : [])];
    if (added.length) setLog(list => [...list, ...added.map(item => ({ ...item, id: ++turnId.current }))].slice(-KEPT_TURNS));
  }
  /** Plays an action frame by frame. With reduced motion or a hidden window Mira keeps her face only. */
  function act(move: Move) {
    still();
    if (paused || reducedMotion || !move.length) return;
    const step = (i: number) => {
      if (i >= move.length) { moving.current = null; setBeat(null); return; }
      setBeat(move[i]); moving.current = setTimeout(() => step(i + 1), move[i].ms);
    };
    step(0);
  }
  function say(line: Line, text = t(line.text), hold = REACT_HOLD) {
    const mine = ++token.current;
    stop(); still(); keep();
    said.current = text;
    if (isMiraBarLine(line.text)) spoken.current = [...spoken.current, text].slice(-MIRA_BAR_SAID_MAX);
    setFull(text);
    if (reducedMotion || paused) { setReaction(line.face); setTyped(text.length); later(2600, () => mine === token.current && setReaction(null)); return; }
    setReaction(line.face); setTyped(0);
    const type = (n: number) => { if (mine !== token.current) return; setTyped(n); if (n < text.length) later(TALK_STEP, () => type(n + 1)); };
    later(hold, () => { if (mine !== token.current) return; setReaction(null); type(1); });
  }
  /** Mira thinks while the server prepares her answer. */
  function wait() { ++token.current; stop(); still(); setFull(''); setTyped(0); setReaction('think'); }
  /** The guest's own message joins the conversation after Mira's last line. */
  function heard(text: string) { keep({ who: 'me', text }); setFull(''); setTyped(0); }
  const face: Face = reaction ?? (talking && mouth ? (mouth === 1 ? 'talkA' : 'talkB') : blink ? 'blink' : 'base');
  const text = reaction !== null && typed === 0 ? '…' : full.slice(0, typed);
  const shot: Shot = beat?.shot ?? face;
  /** Mira is free for an action of her own: not talking, reacting, thinking or already moving. */
  const free = beat === null && reaction === null && !talking;
  // Timers of a round's playback outlive the render that started them, so they ask through a ref.
  const freeNow = useRef(free);
  freeNow.current = free;
  /** Hands over her prepared lines for the next message; lines of a message that failed are given back. */
  const takeSaid = () => { const lines = spoken.current; spoken.current = []; return lines; };
  const giveBack = (lines: readonly string[]) => { spoken.current = [...lines, ...spoken.current].slice(-MIRA_BAR_SAID_MAX); };
  return { shot, dressedAs: beat?.outfit, free, isFree: () => freeNow.current, text, typing: talking, log, say, wait, heard, act, takeSaid, giveBack };
}

export function MiraBarGame({ title, services, talk, audio, paused, reducedMotion }: {
  title: string; services: MiraBarServices; talk: MiraBarTalkService; audio: MiraBarAudio; paused: boolean; reducedMotion: boolean;
}) {
  const [snapshot, setSnapshot] = useState<MbSnapshot>(() => services.read());
  const [draft, setDraft] = useState(() => formatCents(services.stakes.defaultCents));
  const [play, setPlay] = useState<Play | null>(null);
  const [spinning, setSpinning] = useState(false);
  // Round id after whose shift Mira is dressed again; outfits never carry over to the next round.
  const [dressed, setDressed] = useState<string | null>(null);
  const [celebrate, setCelebrate] = useState<string | null>(null);
  // While a new round is requested and played, its credit is kept out of the shown balance. Holds the id of the round before it.
  const [veil, setVeil] = useState<{ before: string | null } | null>(null);
  const [failure, setFailure] = useState('');
  const [info, setInfo] = useState(false);
  const [message, setMessage] = useState('');
  const [asking, setAsking] = useState(false);
  // The last confirmed event Mira may talk about. It only colours her words.
  const lastEvent = useRef<MiraBarTalkEvent>('none');
  // This visit at the slot, as Mira may remember it: wins in hundredths of the stake. It only colours her words.
  const visit = useRef<MiraBarTalkSession>(quietSession);
  const asked = useRef<AbortController | null>(null);
  const [muted, setMuted] = useState(() => audio.muted());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const dry = useRef(0);
  const dryAt = useRef(-Infinity);
  const greeted = useRef(false);
  const chatId = useId();
  const mira = useMira(paused, reducedMotion);
  // When the guest last wrote to Mira; her comments on the reels give way to the conversation for a while.
  const chattedAt = useRef(-Infinity);
  const inTalk = () => asked.current !== null || performance.now() - chattedAt.current < TALK_QUIET;
  // Autoplay: each round is an ordinary paid start of the shown stake; the next one waits until the last is shown in full.
  const [, redraw] = useState(0);
  const [autoMenu, setAutoMenu] = useState(false);
  const series = useRef<AbortController | null>(null);
  const settledRound = useRef<string | null>(null);
  const onSettled = useRef<(() => void) | null>(null);
  const startLatest = useRef<() => Promise<boolean>>(async () => false);
  const betweenLatest = useRef<() => Promise<void>>(async () => undefined);
  const [auto] = useState(() => new Autoplay(() => startLatest.current(), () => redraw(v => v + 1), () => betweenLatest.current()));

  useEffect(() => services.subscribe(() => setSnapshot(services.read())), [services]);
  useEffect(() => audio.subscribeMute(() => setMuted(audio.muted())), [audio]);
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => { timers.current.delete(timer); run(); }, ms);
    timers.current.add(timer);
  };
  const clearTimers = () => { for (const timer of timers.current) clearTimeout(timer); timers.current.clear(); };
  useEffect(() => clearTimers, []);
  useEffect(() => () => asked.current?.abort(), []);

  const { status, round, balanceLabel, balanceCents, error } = snapshot;
  const stake = services.stakes.parse(draft);
  const frames = useMemo(() => (round ? miraBarTimeline(round.story) : null), [round]);
  const playing = !!(play && round && play.key === round.id && play.live && frames && play.index < frames.length - 1);
  const working = spinning || playing || status === 'busy';
  const canStart = status === 'ready' && stake !== undefined && !working;

  // Pause, hiding and closing stop decorative playback: the round jumps to its settled picture and Mira dresses again.
  useEffect(() => {
    if (!paused) return;
    clearTimers(); audio.cancel();
    setPlay(current => (current && frames ? { ...current, index: frames.length - 1, live: false } : current));
    if (round) setDressed(round.id);
    setVeil(null);
  }, [paused, audio, frames, round]);

  // The age is confirmed when the guest enters the club, so the slot greets at once and never asks again.
  useEffect(() => {
    if (greeted.current || status === 'signed-out') return;
    greeted.current = true; mira.say(greeting());
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  // The shift outfits are loaded ahead so a step never waits for the network.
  useEffect(() => {
    for (const outfit of OUTFITS) for (const shot of SHOTS_OF[outfit]) { const image = new Image(); image.src = frameArt(outfit, shot); }
  }, []);

  // ---------- presentation after a confirmed answer ----------

  function react(event: MiraEvent, frame: Frame) {
    if (event === 'bonus') lastEvent.current = 'bonus';
    // While the guest talks to her, the reels never cut into the conversation: she only moves, and only when free.
    if (inTalk()) {
      const quietMove = event === 'stage' && frame.meter ? STAGE_MOVES[frame.meter.stage] : event === 'shake' || event === 'bonus' || event === 'order' ? EVENT_MOVES[event] : undefined;
      // An outfit change always plays, so her look follows the shift.
      if (quietMove && (event === 'stage' || mira.isFree())) mira.act(quietMove);
      return;
    }
    if (event === 'stage' && frame.meter) {
      const stage = frame.meter.stage, faces: Face[] = ['wink', 'smirk', 'freeHips'];
      const face = faces[Math.floor(Math.random() * faces.length)];
      // She first changes her outfit, then says her line.
      const change = STAGE_MOVES[stage] ?? [];
      if (stage >= 1) mira.say({ text: stageLine(stage as 1 | 2 | 3), face }, undefined, Math.max(REACT_HOLD, moveLength(change)));
      mira.act(change);
      return;
    }
    const move: Move | undefined = event === 'shake' ? EVENT_MOVES.shake : event === 'bonus' ? EVENT_MOVES.bonus : event === 'order' ? EVENT_MOVES.order : undefined;
    // Half of the orders pass with a pour only, so she does not comment on every one.
    if (event === 'order' && Math.random() < 0.5) { if (mira.isFree()) mira.act(EVENT_MOVES.order); return; }
    if (event === 'stage') return;
    mira.say(EVENT_LINES[event](), undefined, move ? Math.max(REACT_HOLD, moveLength(move)) : REACT_HOLD);
    if (move) mira.act(move);
  }

  /** The round has been shown in full, including Mira dressing again after a shift. */
  function settle(id: string) {
    settledRound.current = id;
    const done = onSettled.current; onSettled.current = null; done?.();
  }

  function finish(confirmed: MbRoundView, all: readonly Frame[]) {
    const tier = tierOf(confirmed.spentUnits, confirmed.returnedUnits);
    const quiet = inTalk();
    setCelebrate(confirmed.id); setVeil(null);
    if (tier === 'partial') audio.play('partial');
    else if (tier === 'win') audio.play('win');
    else if (tier === 'big' || tier === 'huge') audio.play('big');
    const won = confirmed.story.totalHundredths, was = visit.current;
    visit.current = { spins: was.spins + 1, dry: won > 0 ? 0 : was.dry + 1, shifts: was.shifts + (confirmed.story.bonusStart ? 1 : 0),
      lastWin: won, bestWin: Math.max(was.bestWin, won) };
    lastEvent.current = confirmed.story.bonusStart ? 'end' : tier === 'big' || tier === 'huge' ? 'big' : tier === 'win' ? 'win' : dry.current >= 2 ? 'dry' : 'none';
    if (confirmed.story.bonusStart) {
      dry.current = 0;
      // A shift that reached lingerie ends with her closing scene; she dresses again once it is over.
      const lingerie = all.some(f => (f.meter?.stage ?? 0) >= 3) && !paused && !reducedMotion;
      if (lingerie) mira.act(FAREWELL_MOVE);
      later(lingerie ? Math.max(DRESS_DELAY, moveLength(FAREWELL_MOVE) + 400) : DRESS_DELAY, () => { setDressed(confirmed.id); settle(confirmed.id); });
      return;
    }
    if (tier === 'big' || tier === 'huge') {
      dry.current = 0;
      if (!quiet) mira.say(EVENT_LINES.big(), undefined, moveLength(EVENT_MOVES.big));
      if (!quiet || mira.isFree()) mira.act(EVENT_MOVES.big);
    }
    else if (tier === 'win') {
      dry.current = 0;
      if (Math.random() < 0.4) {
        const kiss = Math.random() < 0.5;
        if (!quiet) mira.say(EVENT_LINES.win(), undefined, kiss ? moveLength(EVENT_MOVES.kiss) : REACT_HOLD);
        if (kiss && (!quiet || mira.isFree())) mira.act(EVENT_MOVES.kiss);
      }
    }
    else if (++dry.current >= 6 && !quiet && performance.now() - dryAt.current >= DRY_GAP) {
      dry.current = 0; dryAt.current = performance.now(); mira.say(EVENT_LINES.dry());
    }
    settle(confirmed.id);
  }

  function enter(confirmed: MbRoundView, all: Frame[], index: number) {
    setPlay({ key: confirmed.id, index, live: true });
    const frame = all[index];
    if (frame.sfx) audio.play(frame.sfx, frame.landed);
    if (frame.event) react(frame.event, frame);
    if (index < all.length - 1) later(frame.ms, () => enter(confirmed, all, index + 1));
    else finish(confirmed, all);
  }

  function skip() {
    if (!round || !frames || !playing) return;
    clearTimers(); audio.cancel(); audio.play('click');
    setPlay({ key: round.id, index: frames.length - 1, live: true });
    finish(round, frames);
  }

  async function startRound(): Promise<boolean> {
    if (!canStart) return false;
    settledRound.current = null;
    audio.unlock(); audio.play('click'); audio.play('spin');
    clearTimers(); setFailure(''); setCelebrate(null); setPlay(null); setDressed(null); setVeil({ before: round?.id ?? null });
    setSpinning(true);
    const started = performance.now();
    try {
      const confirmed = await services.start(draft);
      if (!confirmed) { setSpinning(false); setVeil(null); return false; }
      const all = miraBarTimeline(confirmed.story);
      const go = () => {
        setSpinning(false);
        if (reducedMotion || pausedRef.current) { setPlay({ key: confirmed.id, index: all.length - 1, live: true }); finish(confirmed, all); setDressed(confirmed.id); return; }
        enter(confirmed, all, 0);
      };
      const wait = reducedMotion ? 0 : Math.max(0, SPIN_MIN - (performance.now() - started));
      if (wait) later(wait, go); else go();
      return true;
    } catch (cause) {
      setSpinning(false); setVeil(null);
      setFailure(cause instanceof Error ? cause.message : t('Не удалось начать раунд.'));
      return false;
    }
  }
  startLatest.current = async () => (series.current && !series.current.signal.aborted ? startRound() : false);

  /** Between autoplay rounds: wait until the round is shown in full, then rest a moment. Stopping ends the wait at once. */
  async function betweenRounds() {
    const signal = series.current?.signal;
    if (!signal || signal.aborted) return;
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(rest); signal.removeEventListener('abort', done); onSettled.current = null; resolve(); };
      let rest: ReturnType<typeof setTimeout> | undefined;
      const shown = () => { rest = setTimeout(done, reducedMotion ? AUTO_GAP / 2 : AUTO_GAP); };
      signal.addEventListener('abort', done, { once: true });
      if (settledRound.current !== null) shown(); else onSettled.current = shown;
    });
  }
  betweenLatest.current = betweenRounds;
  function startAuto(count: number) {
    setAutoMenu(false);
    if (series.current || !canStart || !AUTO_SPIN_COUNTS.some(value => value === count)) return;
    const controller = new AbortController();
    series.current = controller;
    void auto.start(count).catch(cause => { console.error('Mira Bar autoplay stopped.', cause); })
      .finally(() => { if (series.current === controller) series.current = null; redraw(v => v + 1); });
  }
  function stopAuto() { auto.stop(); series.current?.abort(); }

  function chat(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || asking) return;
    setMessage('');
    chattedAt.current = performance.now();
    mira.heard(text);
    void ask(text);
  }

  // Mira answers through the server. When it cannot (no connection, provider failure) she falls back
  // to a canned line; a limit or pause is said in her bubble as the server worded it.
  async function ask(text: string) {
    if (asking) return;
    audio.unlock();
    const controller = new AbortController();
    asked.current = controller;
    setAsking(true); mira.wait();
    const context = { mode: shiftOn ? 'bonus' as const : 'base' as const, event: lastEvent.current,
      stage: (shiftOn ? stage : 0) as 0 | 1 | 2 | 3, adult: true, session: visit.current };
    const said = mira.takeSaid();
    const answer = await talk(text.slice(0, MIRA_BAR_TALK_MAX), context, controller.signal, said);
    if (!answer.ok) mira.giveBack(said);
    if (controller.signal.aborted) return;
    // Her answer opens a quiet spell of its own, so the reels do not talk over it.
    asked.current = null; setAsking(false); chattedAt.current = performance.now();
    // A flirty answer sometimes comes with an air kiss before the words.
    if (answer.ok && answer.emotion === 'tease' && Math.random() < 0.35) { mira.say({ text: answer.reply, face: 'wink' }, answer.reply, moveLength(EVENT_MOVES.kiss)); mira.act(EVENT_MOVES.kiss); }
    else if (answer.ok) mira.say({ text: answer.reply, face: faceOf(answer.emotion) }, answer.reply, ANSWER_HOLD);
    else if (answer.status === 429 && answer.error) mira.say({ text: answer.error, face: 'think' }, answer.error, ANSWER_HOLD);
    else mira.say(chatReply(text), undefined, ANSWER_HOLD);
  }

  // ---------- what is on screen ----------

  const current = round && frames ? (play && play.key === round.id ? frames[play.index] : frames[frames.length - 1]) : null;
  const live = !!(play && round && play.key === round.id && play.live);
  const fresh = !!round && celebrate === round.id;
  const frame = spinning ? null : current;
  const grid = frame?.grid ?? round?.story.base.grid ?? DEFAULT_GRID;
  const rolling = spinning ? 0 : frame?.landed ?? MB_COLS;
  const mode = frame?.mode ?? 'base';
  const wins = useMemo(() => new Set(frame && frame.landed === MB_COLS ? frame.wins : []), [frame]);
  const shakers = useMemo(() => new Set(frame?.shakers ?? []), [frame]);
  const atEnd = !!(round && frames && frame === frames[frames.length - 1]);
  const stage = frame?.meter?.stage ?? 0;
  const outfit: Outfit = live && frame?.meter && round && dressed !== round.id ? OUTFITS[stage] : 'dress';
  const shiftOn = mode === 'bonus' && live && !atEnd || (mode === 'bonus' && live && atEnd && round !== null && dressed !== round.id);

  // Mira's own life: when nothing else holds her attention she polishes a glass, sips, fixes her hair...
  // During the shift she moves more often, so every outfit gets its moments.
  const idle = mira.free && !paused && !reducedMotion && status !== 'signed-out' && !asking;
  useEffect(() => {
    if (!idle) return;
    const gap = shiftOn ? 2500 + Math.random() * 1500 : 6000 + Math.random() * 4000;
    const id = setTimeout(() => mira.act(idleMove(outfit)), gap);
    return () => clearTimeout(id);
  }, [idle, shiftOn, outfit]); // eslint-disable-line react-hooks/exhaustive-deps

  const bannerText = (banner: Banner, stakeUnits: string) => {
    switch (banner.kind) {
      case 'reveal': return tr`Шейкеры открылись: ${t(symbolName(banner.symbol))} ×${banner.count}`;
      case 'bonus': return tr`Последний заказ! «После закрытия»: ${banner.spins} бесплатных вращений`;
      case 'orders': {
        const list = banner.done.map(d => `${t(TIER_NAMES[d.tier])} +${formatCents(hundredthsCents(stakeUnits, d.hundredths))}`).join(', ');
        return tr`Заказ готов: ${list}`;
      }
      case 'stage': return tr`Шаг ${banner.stage}: призы ×${multiplierOf(banner.stage)}, ${t(OUTFIT_NAMES[OUTFITS[banner.stage]]).toLowerCase()}`;
      case 'end': return tr`Бар снова открыт: выполнено заказов ${banner.completed}`;
    }
  };
  const tier: Tier = round ? tierOf(round.spentUnits, round.returnedUnits) : 'none';
  let line = '';
  if (status === 'signed-out') line = t('Войди в аккаунт, чтобы играть.');
  else if (spinning) line = status === 'busy' ? t('Ждём подтверждения сервера…') : t('Крутим барабаны…');
  else if (frame?.banner && round) line = bannerText(frame.banner, round.stakeUnits);
  else if (frame && round && atEnd) line = tier === 'none' ? t('Без выигрыша')
    : tier === 'partial' ? tr`Возврат ${formatCents(round.returnedUnits)} из ${formatCents(round.spentUnits)}` : tr`Выигрыш ${formatCents(round.returnedUnits)}`;
  else if (frame?.meter) line = tr`Бесплатное вращение ${frame.meter.spinsPlayed}`;
  else if (!frame) line = t('Три колокольчика закрывают бар: начинается «После закрытия»');
  // The win box shows a running estimate during playback; the settled amount always comes from the server.
  const winLabel = round && frame && !spinning ? (atEnd ? formatCents(round.returnedUnits) : `≈ ${formatCents(hundredthsCents(round.stakeUnits, frame.hundredths))}`) : '0.00';
  const reelsLabel = spinning || rolling < MB_COLS ? t('Барабаны вращаются') : tr`Барабаны: ${grid.map(col => col.map(s => t(symbolName(s))).join(', ')).join('; ')}`;
  // The whole round is credited at once; until the playback reaches its result the balance is shown before that credit.
  const shownBalance = veil && round && round.id !== veil.before && balanceCents !== null ? services.balanceText(balanceCents - BigInt(round.returnedUnits)) : balanceLabel ?? '–';
  const notice = status === 'recover' ? 'recover' : status === 'sync-required' ? 'sync' : status === 'unsupported' ? 'unsupported' : status === 'blocked' ? 'blocked' : null;

  // Autoplay stops on a pause or hidden window, a sign-out, an unconfirmed round, a failed start or a not enough balance.
  const autoOn = auto.state.active;
  useEffect(() => {
    if (autoOn && (paused || status === 'signed-out' || notice !== null || !!failure || stake === undefined)) stopAuto();
  });
  useEffect(() => {
    const hidden = () => { if (document.hidden) stopAuto(); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); series.current?.abort(); auto.stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const menuOpen = autoMenu && canStart && !autoOn;
  useEffect(() => {
    if (!menuOpen) return;
    const away = (event: PointerEvent) => { if (!(event.target instanceof Element && event.target.closest('.mb-auto'))) setAutoMenu(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setAutoMenu(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [menuOpen]);
  const autoLeft = auto.state.total - auto.state.completed;

  return <div className="mb-root" data-shift={shiftOn ? '' : undefined} data-reduced={reducedMotion ? '' : undefined}>
    <div className="mb-bg" style={{ backgroundImage: `url(${BACKDROP})` }} />
    <div className="mb-shade" />
    <header className="mb-top">
      <div className="mb-logo" aria-hidden="true">{t('Бар Миры')}<small>{t(shiftOn ? 'ПОСЛЕ ЗАКРЫТИЯ' : '243 ПУТИ · ШЕЙКЕРЫ · ЗАКАЗЫ')}</small></div>
      <h1 className="mb-sr">{title}</h1>
      <span />
      <div className="mb-tools">
        <span className="mb-badge">EUR · {t('Виртуальные ставки')}</span>
        <button type="button" className="mb-icon" aria-label={t('Об игре')} onClick={() => setInfo(true)}>i</button>
        <button type="button" className="mb-icon" aria-label={muted ? t('Включить звук') : t('Выключить звук')} onClick={() => audio.setMuted(!muted)}>{muted ? '🔇' : '🔊'}</button>
      </div>
    </header>

    {notice ? <div className="mb-notice" role="alert">
      {notice === 'recover' ? <>{t('Ответ сервера не получен. Раунд сохранён.')} <button type="button" onClick={() => void services.recover().catch(() => undefined)}>{t('Проверить раунд')}</button></>
        : notice === 'sync' ? <>{t('Баланс не загружен.')} <button type="button" onClick={() => void services.refresh()}>{t('Обновить')}</button></>
          : notice === 'unsupported' ? t('Этот раунд сохранён по другим правилам. Обнови страницу, ставка не списывается повторно.')
            : t('Сначала завершится операция в другой игре.')}
    </div> : null}
    {(failure || error) && !notice ? <div className="mb-notice" role="alert">{t(failure || error || '')}</div> : null}

    <section className="mb-screen">
      <aside className="mb-mira">
        <Portrait outfit={mira.dressedAs ?? outfit} shot={mira.shot} />
        <Thread log={mira.log} text={mira.text} typing={mira.typing} />
        <form className="mb-chat" onSubmit={chat}>
          <label className="mb-sr" htmlFor={chatId}>{t('Сообщение Мире')}</label>
          <input id={chatId} value={message} maxLength={MIRA_BAR_TALK_MAX} autoComplete="off" placeholder={t('Написать Мире…')} onChange={event => setMessage(event.target.value)} />
          <button type="submit" className="mb-send" disabled={!message.trim() || asking}>{t('Отправить')}</button>
        </form>
      </aside>

      {/* The reels take the whole height of the field; the result line sits on their lower edge. */}
      <div className="mb-center">
        <div className="mb-stage">
          <Reels grid={grid} rolling={rolling} mode={spinning ? 'base' : mode} wins={wins} shakers={shakers} shaking={!!frame?.shaking} revealed={!!frame?.revealed}
            reducedMotion={reducedMotion} label={reelsLabel} />
          <p className={`mb-line${fresh && atEnd && tier !== 'none' ? ` mb-tier-${tier}` : ''}`} aria-live="polite">{line}</p>
        </div>
      </div>

      {/* The guests' orders replace the paytable while the shift is on. */}
      <aside className="mb-side">
        <ShiftMeter meter={frame?.meter ?? null} />
        {frame?.orders && round ? <Orders orders={frame.orders} stakeUnits={round.stakeUnits} stage={stage} rules={round.story.rules} /> : <Paytable />}
      </aside>

      <footer className="mb-ctl">
        <div className="mb-k">{t('Баланс')} €<b>{shownBalance}</b></div>
        <StakeControl draft={draft} stake={stake} presets={services.stakes.presetsCents} maximum={services.stakes.maximumCents} disabled={working || autoOn} onDraft={setDraft} />
        {/* Autoplay frees the guest's hands for the conversation; each round costs the shown stake. */}
        <div className="mb-auto">
          {autoOn
            ? <button type="button" className="mb-autobtn mb-autostop" onClick={stopAuto} disabled={auto.state.stopping}
              aria-label={auto.state.stopping ? t('Автоигра останавливается') : tr`Остановить автоигру, осталось вращений: ${autoLeft}`}>
              <span>{t(auto.state.stopping ? 'Стоп…' : 'Стоп')}</span><small>{auto.state.stopping ? t('доигрываем') : autoLeft > 0 ? tr`ещё ${autoLeft}` : t('последнее')}</small>
            </button>
            : <button type="button" className="mb-autobtn" disabled={!canStart} aria-expanded={menuOpen} aria-haspopup="true" onClick={() => setAutoMenu(open => !open)}>
              <span>{t('Авто')}</span><small>{t('вращения')}</small>
            </button>}
          {menuOpen && stake !== undefined ? <div className="mb-automenu" role="group" aria-label={t('Автоигра')}>
            <p>{tr`Сколько вращений? Каждое по ${formatCents(stake)}`}</p>
            <div className="mb-autolist">
              {AUTO_SPIN_COUNTS.map(count => <button type="button" key={count} onClick={() => startAuto(count)}
                aria-label={tr`${count} вращений, всего до ${formatCents(String(BigInt(stake) * BigInt(count)))}`}>
                <b>{count}</b><small>{formatCents(String(BigInt(stake) * BigInt(count)))}</small>
              </button>)}
            </div>
            <p className="mb-autonote">{t('Остановится кнопкой «Стоп», на паузе, при ошибке или когда не хватит баланса.')}</p>
          </div> : null}
        </div>
        {playing ? <button type="button" className="mb-spin mb-skip" onClick={skip}><span>{t('Быстрее')}</span><small>{t('показать итог')}</small></button>
          : <button type="button" className="mb-spin" disabled={!canStart || autoOn} onClick={() => void startRound()} aria-label={tr`Крутить за ${stake === undefined ? '–' : formatCents(stake)}`}>
            <span>{t('Крутить')}</span><small>{stake === undefined ? '–' : formatCents(stake)}</small>
          </button>}
        <div className="mb-k">{t('Выигрыш')}<b>{winLabel}</b></div>
      </footer>
    </section>

    <GameInfo open={info} onClose={() => setInfo(false)} />
  </div>;
}
