import { createRoot } from 'react-dom/client';
import type { GameHostV1, GameModuleInstance } from '../../src/modules/GameHostContract';
import { createPhoneFit } from '../../src/ui/slotKit/SlotPhoneFit';
import { HeatwaveGame } from './HeatwaveGame';
import { createHeatwaveAudio } from './sound';
import type { HeatwaveServices } from './wallet-binding';

export function mountHeatwave(host: HTMLElement, { title, services, hostAudio }: { title: string; services: HeatwaveServices; hostAudio: GameHostV1['gameAudio'] }): GameModuleInstance {
  const root = createRoot(host);
  const phoneFit = createPhoneFit({ portraitWidth: 900 });
  const audio = createHeatwaveAudio(hostAudio);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = false, account = services.account();
  const render = () => {
    const inactive = paused || document.hidden;
    // A new account gets a fresh component: nothing from the previous player's round stays on screen.
    root.render(<div className="hw-frame" ref={phoneFit}><HeatwaveGame key={account ?? "signed-out"} title={title} services={services} audio={audio} paused={inactive} reducedMotion={motion.matches} /></div>);
  };
  const unsubscribe = services.subscribe(() => {
    const next = services.account();
    if (next === account) return;
    account = next; audio.cancel(); render();
  });
  const visibility = () => { if (document.hidden) audio.cancel(); render(); };
  motion.addEventListener('change', render);
  document.addEventListener('visibilitychange', visibility);
  render();
  return {
    pause() { paused = true; audio.pause(true); render(); },
    resume() { paused = false; audio.pause(false); render(); },
    getState: () => ({ audio: audio.getState() }),
    destroy() {
      paused = true;
      unsubscribe();
      motion.removeEventListener('change', render);
      document.removeEventListener('visibilitychange', visibility);
      root.unmount();
      audio.destroy();
    },
  };
}
