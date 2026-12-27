import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DG_LOOT } from '../../src/shared/deadOrGoldMath';
import { syncStakeSelect } from '../../src/ui/stakeSelection';
import { AUTO_SPIN_COUNTS } from '../../src/ui/slotKit/SlotAutoplay';
import type { Services } from './wallet-binding';
import type { Labels } from './i18n';
import { Target } from './targets';
import { money, type Story } from './story';

export type Panel = 'stake' | 'buy' | 'auto' | 'rules' | 'result';
type Props = {
  panel: Panel; stake: string; story: Story | null; t: Labels; services: Services; ready: boolean;
  close: () => void; setStake: (stake: string) => void; buy: () => void; auto: (n: number) => void;
};

function StakeEditor({ t, services, stake, setStake, close, ready }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(stake as string | undefined);
  const maximum = services.maximum();
  useLayoutEffect(() => {
    const node = box.current!, select = document.createElement('select');
    select.setAttribute('aria-label', t.stake);
    select.id = 'dg-stake-input';
    const presets = services.presets();
    for (const n of presets) select.add(new Option(money(n), n));
    node.append(select);
    syncStakeSelect(select, stake, presets, false, 100, maximum);
    const input = node.querySelector<HTMLInputElement>('[data-manual-stake]')!;
    const update = () => setDraft(services.parse(input.value));
    input.addEventListener('input', update);
    select.addEventListener('change', update);
    update();
    return () => node.replaceChildren();
  }, [services, maximum, stake, t]);
  function choose(units: string) {
    const input = box.current!.querySelector<HTMLInputElement>('input')!;
    input.value = money(units).slice(1);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return <form onSubmit={event => {
    event.preventDefault();
    const actual = services.parse(box.current!.querySelector('input')!.value);
    if (!ready || !actual || actual !== draft) return;
    setStake(actual);
    close();
  }}>
    <div className="options stakes">
      {services.presets().map(n => <button key={n} type="button" className={n === draft ? 'active' : ''} onClick={() => choose(n)}>{money(n)}</button>)}
    </div>
    <div className="dg-stake-control" ref={box}/>
    <p className="dg-caption">{t.range} {money(maximum)}</p>
    <button className="gold" type="submit" disabled={!draft || !ready}>{t.apply} {draft && money(draft)}</button>
  </form>;
}

export function Panels(props: Props) {
  const { panel, t, stake, services, story, close, ready } = props;
  const [selected, select] = useState<number>(10);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const last = document.activeElement;
    const node = ref.current!;
    const focusable = () => Array.from(node.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled'));
    (node.querySelector<HTMLElement>('.gold:enabled') || focusable()[0] || node).focus({preventScroll:true});
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (panel !== 'result') close();
      }
      if (e.key !== 'Tab') return;
      const all = focusable();
      if (document.activeElement === all[e.shiftKey ? 0 : all.length - 1]) {
        e.preventDefault();
        all[e.shiftKey ? all.length - 1 : 0]?.focus();
      }
    };
    node.addEventListener('keydown', keys);
    return () => {
      node.removeEventListener('keydown', keys);
      if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll:true });
    };
  }, [panel]);
  let body: ReactNode, title: string;
  switch (panel) {
    case 'rules':
      title = t.rules;
      body = <>
        <p>{t.info[0]}</p>
        <div className="dg-table">{DG_LOOT.map(([id, n]) => <div key={id} title={t.symbols[id]} aria-label={t.symbols[id]}>
          <Target id={id}/>×{n / 10}
        </div>)}</div>
        {t.info.slice(1).map(text => <p key={text}>{text}</p>)}
        <button className="gold" onClick={close}>{t.close}</button>
      </>;
      break;
    case 'stake':
      title = t.limit;
      body = <StakeEditor {...props}/>;
      break;
    case 'buy': {
      title = t.buy;
      const price = services.price('buy', stake);
      body = <>
        <div className="icon"><Target id={11}/></div>
        <p>{t.buyInfo}</p>
        <p className="dg-caption">{t.price} · 100 × {money(stake)}</p>
        <strong className="value">{money(price)}</strong>
        <button className="gold" onClick={props.buy} disabled={!ready}>{t.confirm} · {money(price)}</button>
      </>;
      break;
    }
    case 'auto':
      title = t.autoplay;
      body = <>
        <p>{t.rounds}</p>
        <div className="options">{AUTO_SPIN_COUNTS.map(n =>
          <button key={n} aria-pressed={selected === n} className={selected === n ? 'active' : ''} onClick={() => select(n)}>{n}</button>)}</div>
        <p className="dg-caption">{selected} × {money(stake)} · {money(selected * Number(stake))}</p>
        <button className="gold" disabled={!ready} onClick={() => props.auto(selected)}>{t.start}</button>
      </>;
      break;
    case 'result':
      if (!story?.ended) return null;
      title = story.outcome === 'big' ? t.big : t.vault;
      body = <>
        <div className="icon"><Target id={story.outcome === 'big' ? 6 : 11}/></div>
        <p>{t[story.outcome]}</p>
        <strong className="value">{money(story.credited)}</strong>
        <p className="dg-caption">{t.cost} {money(story.round.priceUnits)}</p>
        <button className="gold" onClick={close}>{t.next}</button>
      </>;
  }
  return <div className="dg-modal-mask" onClick={e => { if (panel !== 'result' && e.target === e.currentTarget) close(); }}>
    <div ref={ref} className="dg-modal" role="dialog" aria-modal="true" aria-labelledby="dg-heading" tabIndex={-1}>
      <div className="dg-inside">
        {panel !== 'result' && <button className="dg-x" aria-label={t.close} onClick={close}>×</button>}
        <h2 id="dg-heading">{title}</h2>
        {body}
      </div>
    </div>
  </div>;
}
