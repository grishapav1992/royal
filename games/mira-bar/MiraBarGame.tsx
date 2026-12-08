import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { t, tr } from './i18n';
import { slotStakeStep } from '../../src/ui/slotKit/SlotControls';
import {
  MB_COLS, MB_FREE_SPINS, MB_MAX_BONUS_SPINS, MB_ORDER_NEEDS, MB_ORDER_PRIZE, MB_PAYING, MB_PAYTABLE, MB_ROWS, MB_SHIFT_MULT, MB_SHIFT_STEPS, MB_STRIPS,
  type MbGrid,
} from '../../src/shared/miraBarMath';
import { formatCents } from '../../templates/slot-primitive/src/index.ts';
import { EVENT_LINES, FACES, GREETING, POSES, QUICK_MESSAGES, STAGE_LINES, chatReply, frameArt, type Face, type Line } from './mira';
import type { MiraBarAudio } from './sound';
import {
  BACKDROP, DEFAULT_GRID, OUTFITS, OUTFIT_NAMES, SPIN_MIN, TIER_NAMES, hundredthsCents, miraBarTimeline, multiplierOf, symbolArt, symbolName, tierOf,
  type Banner, type Frame, type Meter, type MiraEvent, type OrderView, type Outfit, type Tier,
} from './story';
import type { MbRoundView, MbSnapshot, MiraBarServices } from './wallet-binding';
import { faceOf, type MiraBarTalkService } from './talk';
import { MIRA_BAR_TALK_MAX, type MiraBarTalkEvent } from '../../src/shared/miraBarTalk';

/** Local playback of a confirmed round. The server outcome is never changed by it. */
type Play = { key: string; index: number; live: boolean };
type Age = 'adult' | 'no' | null;

const LAST_STEP = MB_SHIFT_STEPS[MB_SHIFT_STEPS.length - 1];
const AGE_KEY = 'royal.mira-bar.age:';
const TALK_STEP = 28, MOUTH_STEP = 140, REACT_HOLD = 1400, ANSWER_HOLD = 500, DRESS_DELAY = 3200;

function readAge(account: string | null): Age {
  if (!account) return null;
  try { const v = localStorage.getItem(AGE_KEY + account); return v === 'adult' || v === 'no' ? v : null; } catch { return null; }
}
function writeAge(account: string | null, age: Age) {
  if (!account) return;
  try { if (age) localStorage.setItem(AGE_KEY + account, age); else localStorage.removeItem(AGE_KEY + account); } catch { /* private mode: the answer lasts for this visit */ }
}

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
    <label htmlFor={id}>{t('Ставка')}</label>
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

function Orders({ orders, stakeUnits, stage }: { orders: readonly OrderView[]; stakeUnits: string; stage: number }) {
  const mult = multiplierOf(stage);
  return <ol className="mb-orders" aria-label={t('Заказы гостей')}>
    {orders.map((order, i) => <li key={`${i}:${order.tier}:${order.symbols.join()}`} className="mb-order" data-done={order.done ? '' : undefined} data-tier={order.tier}>
      <div className="mb-order-head"><b>{t(TIER_NAMES[order.tier])}</b><span>{formatCents(hundredthsCents(stakeUnits, MB_ORDER_PRIZE[order.tier] * mult))}</span></div>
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
    <h3>{t('Смена Миры')}</h3>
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

function GameInfo({ open, onClose, age, canChangeAge, onChangeAge }: { open: boolean; onClose: () => void; age: Age; canChangeAge: boolean; onChangeAge: () => void }) {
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
    <h3>{t('Смена Миры')}</h3>
    <p>{tr`Три, четыре или пять колокольчиков «Последний заказ» в любом месте дают ${MB_FREE_SPINS[3]}, ${MB_FREE_SPINS[4]} или ${MB_FREE_SPINS[5]} бесплатных вращений.`}</p>
    <p>{tr`Гости делают три заказа: простой (два ингредиента по ${MB_ORDER_NEEDS.simple[0]}), средний (три ингредиента по ${MB_ORDER_NEEDS.medium[0]}, ${MB_ORDER_NEEDS.medium[1]} и ${MB_ORDER_NEEDS.medium[2]}) и фирменный «Рояль» (${MB_ORDER_NEEDS.signature[0]} коктейлей и два ингредиента по ${MB_ORDER_NEEDS.signature[1]}). Символы с барабанов наливаются во все заказы, которым они нужны.`}</p>
    <p>{tr`Выполненный заказ платит ${MB_ORDER_PRIZE.simple / 100}, ${MB_ORDER_PRIZE.medium / 100} или ${MB_ORDER_PRIZE.signature / 100} ставок и сменяется новым. Средний и фирменный дают ещё одно вращение, всего не больше ${MB_MAX_BONUS_SPINS}.`}</p>
    <p>{tr`На ${MB_SHIFT_STEPS[0]}, ${MB_SHIFT_STEPS[1]} и ${MB_SHIFT_STEPS[2]} заказах призы следующих заказов растут до ×${MB_SHIFT_MULT[1]}, ×${MB_SHIFT_MULT[2]} и ×${MB_SHIFT_MULT[3]}. Пути в бонусе платят как обычно.`}</p>
    <p>{t('Ставка списывается один раз за весь раунд, бонус входит в неё. Покупки бонуса нет. Теоретическая отдача 96%. Наибольший выигрыш ограничен 10 000 ставок.')}</p>
    <p>{t('Используется общий виртуальный баланс Royal. Реальных денег и вывода нет.')}</p>
    <h3>{t('Образы Миры')}</h3>
    <p>{t('Шаги смены меняют образ Миры только после подтверждения, что вам есть 18 лет. Образ сохраняется только до конца смены и не продаётся.')}</p>
    <p className="mb-note">{age === 'adult' ? t('18+ подтверждено.') : age === 'no' ? t('18+ не подтверждено: Мира остаётся в платье.') : t('Ответ о возрасте ещё не дан.')}</p>
    <button type="button" className="mb-ghost" disabled={!canChangeAge} onClick={onChangeAge}>{t('Изменить ответ о возрасте')}</button>
    <p className="mb-note">{t('Ответы Миры в чате пока заготовлены заранее.')}</p>
  </Dialog>;
}

/** Mira's portrait: every face of the current outfit stacked; only the shown one is opaque. */
function Portrait({ outfit, face, text, typing }: { outfit: Outfit; face: Face; text: string; typing: boolean }) {
  const previous = useRef<Face>(face);
  const fade = POSES.has(face) || POSES.has(previous.current);
  useEffect(() => { previous.current = face; }, [face]);
  return <div className="mb-face">
    <div className="mb-portrait" data-fade={fade ? '' : undefined}>
      {FACES.map(f => <img key={f} src={frameArt(outfit, f)} alt="" aria-hidden="true" draggable={false} data-on={f === face ? '' : undefined} />)}
      {outfit !== 'dress' ? <span className="mb-outfit">{t(OUTFIT_NAMES[outfit])}</span> : null}
    </div>
    <p className="mb-bubble" aria-live="polite" data-typing={typing ? '' : undefined}>{text}</p>
  </div>;
}

/** Mira's speech: an optional reaction face first, then typed text with a moving mouth, and blinking at rest. */
function useMira(paused: boolean, reducedMotion: boolean) {
  const [reaction, setReaction] = useState<Face | null>(null);
  const [full, setFull] = useState('');
  const [typed, setTyped] = useState(0);
  const [mouth, setMouth] = useState(0);
  const [blink, setBlink] = useState(false);
  const token = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = (ms: number, run: () => void) => { const id = setTimeout(() => { timers.current.delete(id); run(); }, ms); timers.current.add(id); };
  const stop = () => { for (const id of timers.current) clearTimeout(id); timers.current.clear(); };
  useEffect(() => stop, []);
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

  function say(line: Line, text = t(line.text), hold = REACT_HOLD) {
    const mine = ++token.current;
    stop();
    setFull(text);
    if (reducedMotion || paused) { setReaction(line.face); setTyped(text.length); later(2600, () => mine === token.current && setReaction(null)); return; }
    setReaction(line.face); setTyped(0);
    const type = (n: number) => { if (mine !== token.current) return; setTyped(n); if (n < text.length) later(TALK_STEP, () => type(n + 1)); };
    later(hold, () => { if (mine !== token.current) return; setReaction(null); type(1); });
  }
  /** Mira thinks while the server prepares her answer. */
  function wait() { ++token.current; stop(); setFull(''); setTyped(0); setReaction('think'); }
  const face: Face = reaction ?? (talking && mouth ? (mouth === 1 ? 'talkA' : 'talkB') : blink ? 'blink' : 'base');
  const text = reaction !== null && typed === 0 ? '…' : full.slice(0, typed);
  return { face, text, typing: talking, say, wait };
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
  const [age, setAge] = useState<Age>(() => readAge(services.account()));
  const [failure, setFailure] = useState('');
  const [info, setInfo] = useState(false);
  const [message, setMessage] = useState('');
  const [asking, setAsking] = useState(false);
  // The last confirmed event Mira may talk about. It only colours her words.
  const lastEvent = useRef<MiraBarTalkEvent>('none');
  const asked = useRef<AbortController | null>(null);
  const [muted, setMuted] = useState(() => audio.muted());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const dry = useRef(0);
  const greeted = useRef(false);
  const ageHeading = useId(), chatId = useId();
  const mira = useMira(paused, reducedMotion);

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

  // Greeting once the age question is answered (or was answered before).
  useEffect(() => {
    if (greeted.current || age === null || status === 'signed-out') return;
    greeted.current = true; mira.say(GREETING);
  }, [age, status]); // eslint-disable-line react-hooks/exhaustive-deps

  // With 18+ confirmed, the shift outfits are loaded ahead so a step never waits for the network.
  useEffect(() => {
    if (age !== 'adult') return;
    for (const outfit of OUTFITS) if (outfit !== 'dress') for (const face of FACES) { const image = new Image(); image.src = frameArt(outfit, face); }
  }, [age]);

  // ---------- presentation after a confirmed answer ----------

  function react(event: MiraEvent, frame: Frame) {
    if (event === 'stage' && frame.meter) {
      const stage = frame.meter.stage, faces: Face[] = ['wink', 'smirk', 'freeHips'];
      const face = faces[Math.floor(Math.random() * faces.length)];
      if (age === 'adult') mira.say({ text: STAGE_LINES[stage], face });
      else mira.say({ text: '', face }, tr`Смена идёт: призы теперь ×${multiplierOf(stage)}.`);
      return;
    }
    if (event === 'bonus') lastEvent.current = 'bonus';
    if (event === 'order' && Math.random() < 0.5) return;
    if (event !== 'stage') mira.say(EVENT_LINES[event]());
  }

  function finish(confirmed: MbRoundView) {
    const tier = tierOf(confirmed.spentUnits, confirmed.returnedUnits);
    setCelebrate(confirmed.id); setVeil(null);
    if (tier === 'partial') audio.play('partial');
    else if (tier === 'win') audio.play('win');
    else if (tier === 'big' || tier === 'huge') audio.play('big');
    lastEvent.current = confirmed.story.bonusStart ? 'end' : tier === 'big' || tier === 'huge' ? 'big' : tier === 'win' ? 'win' : dry.current >= 2 ? 'dry' : 'none';
    if (confirmed.story.bonusStart) { dry.current = 0; later(DRESS_DELAY, () => setDressed(confirmed.id)); return; }
    if (tier === 'big' || tier === 'huge') { dry.current = 0; mira.say(EVENT_LINES.big()); }
    else if (tier === 'win') { dry.current = 0; if (Math.random() < 0.4) mira.say(EVENT_LINES.win()); }
    else if (++dry.current >= 6) { dry.current = 0; mira.say(EVENT_LINES.dry()); }
  }

  function enter(confirmed: MbRoundView, all: Frame[], index: number) {
    setPlay({ key: confirmed.id, index, live: true });
    const frame = all[index];
    if (frame.sfx) audio.play(frame.sfx, frame.landed);
    if (frame.event) react(frame.event, frame);
    if (index < all.length - 1) later(frame.ms, () => enter(confirmed, all, index + 1));
    else finish(confirmed);
  }

  function skip() {
    if (!round || !frames || !playing) return;
    clearTimers(); audio.cancel(); audio.play('click');
    setPlay({ key: round.id, index: frames.length - 1, live: true });
    finish(round);
  }

  async function startRound() {
    if (!canStart) return;
    audio.unlock(); audio.play('click'); audio.play('spin');
    clearTimers(); setFailure(''); setCelebrate(null); setPlay(null); setDressed(null); setVeil({ before: round?.id ?? null });
    setSpinning(true);
    const started = performance.now();
    try {
      const confirmed = await services.start(draft);
      if (!confirmed) { setSpinning(false); setVeil(null); return; }
      const all = miraBarTimeline(confirmed.story);
      const go = () => {
        setSpinning(false);
        if (reducedMotion || pausedRef.current) { setPlay({ key: confirmed.id, index: all.length - 1, live: true }); finish(confirmed); setDressed(confirmed.id); return; }
        enter(confirmed, all, 0);
      };
      const wait = reducedMotion ? 0 : Math.max(0, SPIN_MIN - (performance.now() - started));
      if (wait) later(wait, go); else go();
    } catch (cause) {
      setSpinning(false); setVeil(null);
      setFailure(cause instanceof Error ? cause.message : t('Не удалось начать раунд.'));
    }
  }

  function chat(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || asking) return;
    setMessage('');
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
      stage: (shiftOn ? stage : 0) as 0 | 1 | 2 | 3, adult: age === 'adult' };
    const answer = await talk(text.slice(0, MIRA_BAR_TALK_MAX), context, controller.signal);
    if (controller.signal.aborted) return;
    asked.current = null; setAsking(false);
    if (answer.ok) mira.say({ text: answer.reply, face: faceOf(answer.emotion) }, answer.reply, ANSWER_HOLD);
    else if (answer.status === 429 && answer.error) mira.say({ text: answer.error, face: 'think' }, answer.error, ANSWER_HOLD);
    else mira.say(chatReply(text), undefined, ANSWER_HOLD);
  }

  function answerAge(next: Age) { setAge(next); writeAge(services.account(), next); audio.play('click'); }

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
  const outfit: Outfit = age === 'adult' && live && frame?.meter && round && dressed !== round.id ? OUTFITS[stage] : 'dress';
  const shiftOn = mode === 'bonus' && live && !atEnd || (mode === 'bonus' && live && atEnd && round !== null && dressed !== round.id);

  const bannerText = (banner: Banner, stakeUnits: string) => {
    switch (banner.kind) {
      case 'reveal': return tr`Шейкеры открылись: ${t(symbolName(banner.symbol))} ×${banner.count}`;
      case 'bonus': return tr`Последний заказ! «Смена Миры»: ${banner.spins} бесплатных вращений`;
      case 'orders': {
        const list = banner.done.map(d => `${t(TIER_NAMES[d.tier])} +${formatCents(hundredthsCents(stakeUnits, d.hundredths))}`).join(', ');
        return tr`Заказ готов: ${list}`;
      }
      case 'stage': return age === 'adult' ? tr`Шаг смены ${banner.stage}: призы ×${multiplierOf(banner.stage)}, ${t(OUTFIT_NAMES[OUTFITS[banner.stage]]).toLowerCase()}` : tr`Шаг смены ${banner.stage}: призы ×${multiplierOf(banner.stage)}`;
      case 'end': return tr`Смена окончена: выполнено заказов ${banner.completed}`;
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
  else if (!frame) line = t('Три колокольчика запускают «Смену Миры»');
  // The win box shows a running estimate during playback; the settled amount always comes from the server.
  const winLabel = round && frame && !spinning ? (atEnd ? formatCents(round.returnedUnits) : `≈ ${formatCents(hundredthsCents(round.stakeUnits, frame.hundredths))}`) : '0.00';
  const reelsLabel = spinning || rolling < MB_COLS ? t('Барабаны вращаются') : tr`Барабаны: ${grid.map(col => col.map(s => t(symbolName(s))).join(', ')).join('; ')}`;
  // The whole round is credited at once; until the playback reaches its result the balance is shown before that credit.
  const shownBalance = veil && round && round.id !== veil.before && balanceCents !== null ? services.balanceText(balanceCents - BigInt(round.returnedUnits)) : balanceLabel ?? '–';
  const notice = status === 'recover' ? 'recover' : status === 'sync-required' ? 'sync' : status === 'unsupported' ? 'unsupported' : status === 'blocked' ? 'blocked' : null;
  const gateOpen = age === null && status !== 'signed-out';

  return <div className="mb-root" data-shift={shiftOn ? '' : undefined} data-reduced={reducedMotion ? '' : undefined}>
    <div className="mb-bg" style={{ backgroundImage: `url(${BACKDROP})` }} />
    <div className="mb-shade" />
    <header className="mb-top">
      <div className="mb-logo" aria-hidden="true">{t('Бар Миры')}<small>{t(shiftOn ? 'СМЕНА МИРЫ' : '243 ПУТИ · ШЕЙКЕРЫ · ЗАКАЗЫ')}</small></div>
      <h1 className="mb-sr">{title}</h1>
      <span />
      <div className="mb-tools">
        <span className="mb-badge">{t('Виртуальные ставки')}</span>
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
        <Portrait outfit={outfit} face={mira.face} text={mira.text} typing={mira.typing} />
        <form className="mb-chat" onSubmit={chat}>
          <label className="mb-sr" htmlFor={chatId}>{t('Сообщение Мире')}</label>
          <input id={chatId} value={message} maxLength={MIRA_BAR_TALK_MAX} autoComplete="off" placeholder={t('Написать Мире…')} onChange={event => setMessage(event.target.value)} />
          <button type="submit" className="mb-send" disabled={!message.trim() || asking}>{t('Отправить')}</button>
        </form>
        <div className="mb-quick">{QUICK_MESSAGES.map(q => <button type="button" key={q} disabled={asking} onClick={() => void ask(t(q))}>{t(q)}</button>)}</div>
      </aside>

      <div className="mb-center">
        {frame?.orders && round ? <Orders orders={frame.orders} stakeUnits={round.stakeUnits} stage={stage} />
          : <p className="mb-hint">{t('Три колокольчика «Последний заказ» запускают «Смену Миры»: гости делают заказы, ингредиенты с барабанов наливаются в рецепты.')}</p>}
        <Reels grid={grid} rolling={rolling} mode={spinning ? 'base' : mode} wins={wins} shakers={shakers} shaking={!!frame?.shaking} revealed={!!frame?.revealed}
          reducedMotion={reducedMotion} label={reelsLabel} />
        <p className={`mb-line${fresh && atEnd && tier !== 'none' ? ` mb-tier-${tier}` : ''}`} aria-live="polite">{line}</p>
      </div>

      <aside className="mb-side">
        <ShiftMeter meter={frame?.meter ?? null} />
        <Paytable />
      </aside>

      <footer className="mb-ctl">
        <div className="mb-k">{t('Баланс')}<b>{shownBalance}</b></div>
        <StakeControl draft={draft} stake={stake} presets={services.stakes.presetsCents} maximum={services.stakes.maximumCents} disabled={working} onDraft={setDraft} />
        {playing ? <button type="button" className="mb-spin mb-skip" onClick={skip}><span>{t('Быстрее')}</span><small>{t('показать итог')}</small></button>
          : <button type="button" className="mb-spin" disabled={!canStart} onClick={() => void startRound()} aria-label={tr`Крутить за ${stake === undefined ? '–' : formatCents(stake)}`}>
            <span>{t('Крутить')}</span><small>{stake === undefined ? '–' : formatCents(stake)}</small>
          </button>}
        <div className="mb-k">{t('Выигрыш')}<b>{winLabel}</b></div>
      </footer>
    </section>

    <Dialog open={gateOpen} onClose={() => { if (readAge(services.account()) === null) answerAge('no'); }} labelledBy={ageHeading} className="mb-gate">
      <h2 id={ageHeading}>{t('Вам есть 18 лет?')}</h2>
      <p>{t('В бонусе «Смена Миры» она снимает фартук, спускает платье и остаётся в белье. Без подтверждения Мира весь бонус остаётся в платье. Выигрыши от ответа не зависят.')}</p>
      <div className="mb-gate-row">
        <button type="button" className="mb-go" onClick={() => answerAge('adult')}>{t('Да, мне есть 18')}</button>
        <button type="button" className="mb-ghost" onClick={() => answerAge('no')}>{t('Нет')}</button>
      </div>
    </Dialog>
    <GameInfo open={info} onClose={() => setInfo(false)} age={age} canChangeAge={!playing} onChangeAge={() => { setInfo(false); answerAge(null); }} />
  </div>;
}
