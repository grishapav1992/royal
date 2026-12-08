import type React from 'react';
import { createRoot } from 'react-dom/client';
import type { GameHostV1, GameModuleInstance } from '../../src/modules/GameHostContract';
import { HeatwaveGame } from './HeatwaveGame';
import { createHeatwaveAudio } from './sound';
import type { HeatwaveServices } from './wallet-binding';

export function mountHeatwave(host: HTMLElement, { title, services, hostAudio }: { title: string; services: HeatwaveServices; hostAudio: GameHostV1['gameAudio'] }): GameModuleInstance {
  const root = createRoot(host);
  const audio = createHeatwaveAudio(hostAudio);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = false, account = services.account(), avail: number | null = null, land = false;
  // On a phone the host lets the page scroll ("flow"). The cabinet is then fitted to the visible stage height,
  // so the reels shrink instead of pushing the spin button below the screen.
  const stage = host.closest<HTMLElement>('.mini-stage');
  const dialog = host.closest<HTMLElement>('#mini-dialog');
  const measure = () => {
    let next: number | null = null;
    if (stage && dialog?.dataset.gameViewport === 'flow') {
      const offset = host.getBoundingClientRect().top - stage.getBoundingClientRect().top + stage.scrollTop;
      next = Math.max(0, Math.floor(stage.clientHeight - offset));
    }
    // A phone on its side keeps the wide cabinet even when the window is narrower than the portrait breakpoint.
    const nextLand = next !== null && next < host.clientWidth * 0.6;
    if (next === avail && nextLand === land) return;
    avail = next; land = nextLand; render();
  };
  const render = () => {
    const inactive = paused || document.hidden;
    const fit = avail === null ? undefined : { '--hw-avail': `${avail}px` } as React.CSSProperties;
    // A new account gets a fresh component: nothing from the previous player's round stays on screen.
    root.render(<div className="hw-frame" data-fit={avail === null ? undefined : land ? 'land' : avail < 540 ? 'low' : 'tall'} style={fit}><HeatwaveGame key={account ?? "signed-out"} title={title} services={services} audio={audio} paused={inactive} reducedMotion={motion.matches} /></div>);
  };
  const unsubscribe = services.subscribe(() => {
    const next = services.account();
    if (next === account) return;
    account = next; audio.cancel(); render();
  });
  const visibility = () => { if (document.hidden) audio.cancel(); render(); };
  motion.addEventListener('change', render);
  document.addEventListener('visibilitychange', visibility);
  const resize = new ResizeObserver(measure);
  if (stage) resize.observe(stage);
  const viewport = new MutationObserver(measure);
  if (dialog) viewport.observe(dialog, { attributes: true, attributeFilter: ['data-game-viewport'] });
  render();
  measure();
  return {
    pause() { paused = true; audio.cancel(); render(); },
    resume() { paused = false; render(); },
    destroy() {
      paused = true;
      unsubscribe();
      resize.disconnect();
      viewport.disconnect();
      motion.removeEventListener('change', render);
      document.removeEventListener('visibilitychange', visibility);
      root.unmount();
      audio.destroy();
    },
  };
}
