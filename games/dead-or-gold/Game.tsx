import { useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties } from 'react';
import { DG_MAX_WIN, DG_SHOTS, type DgPrize } from '../../src/shared/deadOrGoldMath';
import { Board, Stock, Target } from './targets';
import { Panels, type Panel } from './Panels';
import { compact, money, nextStake, type Story } from './story';
import type { Labels } from './i18n';
import type { Services } from './wallet-binding';
import type { CabinetAudio } from './sound';

type Phase = 'idle' | 'tipping' | 'rolling' | 'fire' | 'aim' | 'reveal' | 'checking';
type Action = 'normal' | 'buy' | 'retry' | number;
type Props = { t: Labels; services: Services; audio: CabinetAudio; reduced: boolean; paused: boolean };

const prize = (p: Exclude<DgPrize,'cartridge'>) => p === 'double' ? '×2' : '+' + p;
function Vault({ story, t, aim, enabled, fire, recent }: {
  story: Story; t: Labels; aim: number | null; enabled: boolean; fire: (n: number) => void; recent: boolean;
}) {
  const { remaining, round, bank } = story, last = round.shots.at(-1);
  return <section className="dg-vault" aria-label={t.vault}>
    <div className="vaultTitle"><strong>{t.vault}</strong>
      <span className="dg-ammo" aria-hidden="true">{Array.from({ length: DG_SHOTS }, (_, i) =>
        <i key={i} className={i < remaining ? '' : 'used'}/>)}</span>
    </div>
    <div className="dg-safes">{Array.from({ length: 12 }, (_, i) => {
      const shot = round.shots.find(s => s.index === i);
      const label = shot ? shot.prize === 'cartridge' ? '+2 · '+t.extra : prize(shot.prize) : '';
      return <button key={i} data-safe={i} disabled={!!shot || !enabled} aria-label={t.safe+' '+(i+1)+(label ? ' · '+label : '')}
        className={shot ? 'revealed'+(recent && shot === last ? ' recent' : '') : aim === i ? 'aim' : ''}
        onClick={() => fire(i)}>
        <Target id={shot ? (shot.prize === 'cartridge' ? 10 : 15) : 11}/>
        {shot && <b>{shot.prize === 'cartridge' ? <>+2 · +1<i className="dg-round"/></> : prize(shot.prize)}</b>}
      </button>;
    })}</div>
    <div className="vaultLine">
      <span>{t.shots} · {remaining} / {DG_SHOTS}</span>
      <strong>{t.bank} {money(Math.min(bank, DG_MAX_WIN) * Number(round.stakeUnits))}</strong>
    </div>
  </section>;
}

function Counter({ amount, name }: { amount: string; name: string }) {
  const text = money(amount).slice(1);
  return <span aria-hidden="true" className={'dg-'+name} style={{'--size': Math.min(1,4.4/text.length)} as CSSProperties}>{text}</span>;
}
function Notice({ t, story, vault }: { t: Labels; story: Story | null; vault: boolean }) {
  if (!story) return <>{t.ready}</>;
  if (vault) {
    const last = story.round.shots.at(-1);
    return !last ? <>{t.choose}</> :
      <>{t.safe} {last.index + 1}<b>{last.prize === 'cartridge' ? '+2 · '+t.extra : prize(last.prize)}</b></>;
  }
  if (!story.ended) return <>{t.vaultReady}</>;
  const feature = story.bonus ? t.vault : story.dynamite ? t.blast : story.bullet ? t.double : '';
  return <>{feature && feature+' · '}{t[story.outcome]}{story.credited !== '0' && <b>{money(story.credited)}</b>}</>;
}

export function Game({ t, services, audio, reduced, paused }: Props) {
  const [, update] = useReducer(n => n+1, 0);
  const current = services.read(), { status, story } = current;
  const [stake, setStake] = useState(story?.round.stakeUnits ?? services.defaultStake);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [fast, setFast] = useState(false), [left, setLeft] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  const [pendingTarget, aim] = useState<number | null>(null);
  const [old, freeze] = useState<Story | null>(null);
  const [error, fail] = useState(false);
  const epoch = useRef(0), locked = useRef(false), inactive = useRef(paused);
  const timeout = useRef<{ id: number; cancel: () => void } | null>(null);
  const wait = (ms: number) => new Promise<void>(resolve => {
    const id = window.setTimeout(() => { timeout.current = null; resolve(); }, reduced ? 0 : ms);
    timeout.current = { id, cancel: () => { clearTimeout(id); resolve(); } };
  });
  const busy = phase !== 'idle';
  const display = phase === 'tipping' || phase === 'aim' || phase === 'checking' ? old : story;
  const showVault = !!display?.bonus && (!display.ended || phase === 'reveal' || panel === 'result') &&
    phase !== 'rolling' && phase !== 'fire';
  const canPlay = !paused && !busy && status === 'ready';
  const canStake = canPlay && !left && !panel;
  const top = services.maximum();
  const units = story && (!story.ended || phase === 'fire' || phase === 'rolling' || panel === 'result') ? story.round.stakeUnits :
    Number(stake) <= top ? stake : services.defaultStake;
  const purchase = compact(services.price('buy',units));
  const paid = display?.ended && !['tipping','aim','rolling','checking'].includes(phase) ? display.credited : '0';
  const recover = status === 'recover', refresh = status === 'sync-required';
  const lockedReason = status === 'signed-out' ? t.signIn : status === 'blocked' ? t.blocked :
    status === 'unsupported' ? t.unavailable : '';
  const waiting = phase === 'aim' || phase === 'checking' || phase === 'tipping' || status === 'busy';

  useLayoutEffect(() => {
    const stop = services.subscribe(update), stopSound = audio.subscribe(update);
    update();
    return () => { stop(); stopSound(); ++epoch.current; timeout.current?.cancel(); };
  }, [services, audio]);
  useLayoutEffect(() => {
    inactive.current = paused;
    if (paused) {
      ++epoch.current;
      locked.current = false;
      timeout.current?.cancel();
      setPhase('idle'); aim(null); freeze(null); setLeft(0);
    }
  }, [paused]);
  useEffect(() => {
    if (story && !story.ended) setStake(story.round.stakeUnits);
  }, [story]);

  async function perform(action: Action) {
    if (locked.current || inactive.current || document.hidden) return;
    if (typeof action === 'number' ? !story || status !== 'vault' : action === 'retry' ? !recover : !canPlay) return;
    const run = ++epoch.current;
    const valid = () => run === epoch.current && !inactive.current && !document.hidden;
    locked.current = true;
    setPanel(null); fail(false); freeze(story);
    const shot = typeof action === 'number';
    setPhase(shot ? 'aim' : action === 'retry' ? 'checking' : 'tipping');
    aim(shot ? action : null);
    audio.unlock();
    if (action !== 'retry') audio.play(shot ? 'tap' : 'lever');
    try {
      const request = shot ? services.shoot(story!, action) : action === 'retry' ? services.retry() : services.start(action, units);
      const [next] = await Promise.all([request, wait(shot ? 95 : fast ? 85 : 185)]);
      if (!valid()) return;
      if (!next) { fail(true); setLeft(0); return; }
      if (action === 'normal') setLeft(n => Math.max(0, n - 1));
      if (action !== 'retry') {
        if (action === 'normal') {
          setPhase('rolling');
          if (reduced) audio.play('seat');
          else for (let i=0; i<6; i++) audio.play('seat', fast ? 104+i*24 : 213+i*55);
          await wait(fast ? 380 : 775);
          if (!valid()) return;
          if (next.score?.collected || next.bonus) {
            setPhase('fire');
            audio.play(next.dynamite ? 'blast' : 'tap', reduced ? 0 : fast ? 88 : 235);
            await wait(fast ? 435 : 985);
            if (!valid()) return;
          }
        }
        if (shot) {
          aim(null); setPhase('reveal'); audio.play('shot');
          await wait(fast ? 195 : next.ended ? 670 : 345);
          if (!valid()) return;
        } else if (next.bonus) audio.play('lock');
        if (next.ended && (next.outcome === 'win' || next.outcome === 'big')) audio.play(next.outcome === 'big' ? 'big' : 'coin');
      }
      if (next.ended && (next.bonus || next.outcome === 'big')) setPanel('result');
    } catch {
      if (valid()) { fail(true); setLeft(0); }
    } finally {
      if (run === epoch.current) {
        timeout.current?.cancel();
        locked.current = false;
        freeze(null); aim(null); setPhase('idle');
      }
    }
  }

  useEffect(() => {
    if (!left || busy || paused || panel || status === 'vault') return;
    if (!canPlay || document.hidden || units !== stake) { setLeft(0); return; }
    const timer = window.setTimeout(() => void perform('normal'), fast ? 350 : 850);
    return () => clearTimeout(timer);
  }, [left, busy, paused, panel, status, fast, units, stake]);
  const change = (dir: -1 | 1) => setStake(nextStake(units, dir, services.presets(), top));
  const open = (next: Panel) => { audio.unlock(); setPanel(next); };
  const again = () => { fail(false); void services.refresh(); };
  const warning = current.error || (error ? t.network : '');
  return <>
    <Stock/>
    <div className={'dg-game'+(fast ? ' dg-fast' : '')} inert={!!panel || paused} data-phase={phase} data-status={status}>
      <nav>
        <div className="balance"><small>{t.balance}</small><strong>{current.balance === null ? '...' : '$'+current.balance}</strong></div>
        <span className="dg-status" role="status" aria-live="polite">
          {waiting ? t.wait : phase === 'rolling' ? t.rolling : recover || refresh ?
            <button className="gold" onClick={() => recover ? void perform('retry') : again()}>{recover ? t.recover : t.sync}</button> :
            lockedReason || warning || <Notice t={t} story={display} vault={showVault}/>}
        </span>
        <div>
          <button className="brass dg-speed" aria-pressed={fast} title={t.speed} aria-label={t.speed+' · '+(fast?t.fast:t.normal)} onClick={() => setFast(!fast)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 5l10 7L2 19zm10 0 10 7-10 7z"/></svg>{fast?t.fast:t.normal}
          </button>
          <button className="brass dg-sound" aria-label={t.sound} title={t.sound} aria-pressed={!audio.muted()} onClick={audio.toggle}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9h4l6-5v16l-6-5H3z"/>
              <path fill="none" stroke="currentColor" strokeWidth="2" d={audio.muted() ? 'M16 9l6 6m0-6-6 6' : 'M16 8q4 4 0 8m3-11q7 7 0 14'}/></svg>
          </button>
          <button className="brass dg-help" aria-label={t.rules} disabled={!!left || busy} onClick={() => open('rules')}>?</button>
        </div>
      </nav>
      <div className={'dg-machine'+(phase === 'tipping' || phase === 'rolling' ? ' cranked' : '')}>
        <div className="art" role="img" aria-label="DEAD OR GOLD"/>
        <div className="cabinet">
          {showVault && display ? <Vault story={display} t={t} aim={pendingTarget} enabled={!busy && status === 'vault' && !paused}
            fire={i => void perform(i)} recent={phase === 'reveal'}/> : <Board story={display} phase={phase} t={t}/>}
        </div>
        <footer>
          <button className="dg-buy" disabled={!canStake} onClick={() => open('buy')}>
            <span>{t.bonus}</span><b className={purchase.length > 4 ? 'long-price' : ''}>{purchase}</b>
          </button>
          <div className="stake">
            <button className="dg-less" aria-label={t.less} disabled={!canStake || Number(units) <= 10} onClick={() => change(-1)}>−</button>
            <button className="dg-change" disabled={!canStake} onClick={() => open('stake')}>
              <small>{t.stake}</small><strong className="dg-current">{money(units)}</strong><Counter name="digits" amount={units}/>
            </button>
            <button className="dg-more" aria-label={t.more} disabled={!canStake || Number(units) >= top} onClick={() => change(1)}>+</button>
          </div>
          <button className={'dg-go'+(busy && !left ? ' busy' : '')} aria-label={left ? t.stop : t.spin}
            disabled={!left && !canStake} onClick={() => left ? setLeft(0) : void perform('normal')}>
            <svg aria-hidden="true" viewBox="0 0 64 64"><path fill="currentColor" d="M5 30a27 27 0 0147-16l7-7v23H36l9-9A17 17 0 0015 30zm54 4a27 27 0 01-47 16l-7 7V34h23l-9 9a17 17 0 0030-9z"/></svg>
            <span className="dg-stop" hidden={!left}>{t.stop}<b>{left}</b></span>
          </button>
          <div className={'dg-payout'+(paid === '0' ? '' : ' paid')}>
            <small>{t.payout} <b style={{fontSize: paid.length > 5 ? '.78em' : '1em'}}>{money(paid)}</b></small>
            <Counter name="total" amount={paid}/>
          </div>
          <button className="dg-auto" aria-label={t.autoplay} disabled={!canStake} onClick={() => open('auto')}><span>{t.auto}</span><i/></button>
        </footer>
        <button className="dg-lever" aria-label={t.lever} title={t.lever} disabled={!canStake} onClick={() => void perform('normal')}><i/></button>
      </div>
    </div>
    {panel && <Panels panel={panel} t={t} stake={units} setStake={setStake} story={story} services={services} ready={canPlay}
      close={() => setPanel(null)} auto={n => { setPanel(null); setLeft(n); }} buy={() => void perform('buy')}/>}
    {paused && <div className="dg-pause" role="status">Ⅱ</div>}
  </>;
}
