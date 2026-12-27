import { createRoot } from 'react-dom/client';
import type { GameHostV1, GameModuleInstance } from '../../src/modules/GameHostContract';
import { createPhoneFit } from '../../src/ui/slotKit/SlotPhoneFit';
import { MiraBarGame } from './MiraBarGame';
import { createMiraBarAudio } from './sound';
import { createMiraBarTalk } from './talk';
import type { MiraBarServices } from './wallet-binding';

export function mountMiraBar(host: HTMLElement, { title, services, hostAudio }: { title: string; services: MiraBarServices; hostAudio: GameHostV1['gameAudio'] }): GameModuleInstance {
  const root = createRoot(host);
  const phoneFit = createPhoneFit();
  const audio = createMiraBarAudio(hostAudio);
  const talk = createMiraBarTalk();
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = false, account = services.account();
  const render = () => {
    const inactive = paused || document.hidden;
    // A new account gets a fresh component: nothing from the previous player's round or chat stays on screen.
    root.render(<div className="mb-frame" ref={phoneFit}><MiraBarGame key={account ?? 'signed-out'} title={title} services={services} talk={talk} audio={audio} paused={inactive} reducedMotion={motion.matches} /></div>);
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
    pause() { paused = true; audio.cancel(); render(); },
    resume() { paused = false; render(); },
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
