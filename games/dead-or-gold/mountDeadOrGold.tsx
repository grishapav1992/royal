import type { CSSProperties } from 'react';
import { cabinetArt } from './story';
import { createRoot } from 'react-dom/client';
import type { GameHostV1, GameModuleInstance } from '../../src/modules/GameHostContract';
import { createPhoneFit } from '../../src/ui/slotKit/SlotPhoneFit';
import { labels } from './i18n';
import { cabinetAudio } from './sound';
import { Loader } from './loader';
import { Game } from './Game';
import type { Services } from './wallet-binding';

export function mountDeadOrGold(host: HTMLElement, services: Services, output: GameHostV1['gameAudio'], language: string): GameModuleInstance {
  const root = createRoot(host), fit = createPhoneFit({ portraitWidth: 900 });
  const motion = matchMedia('(prefers-reduced-motion: reduce)'), audio = cabinetAudio(output), t = labels(language);
  let account = services.account(), paused = false;
  function render() {
    const inactive = paused || document.hidden;
    audio.pause(inactive);
    root.render(<div className="dg-frame" lang={language} ref={fit} style={{'--gallery': 'url("'+cabinetArt+'")'} as CSSProperties}>
      <Loader t={t}>
        <Game key={account ?? 'offline'} services={services} audio={audio} t={t} reduced={motion.matches} paused={inactive}/>
      </Loader>
    </div>);
  }
  const unsubscribe = services.subscribe(() => {
    if (account === services.account()) return;
    account = services.account();
    audio.cancel();
    render();
  });
  document.addEventListener('visibilitychange', render);
  motion.addEventListener('change', render);
  render();
  return {
    pause() { paused = true; render(); },
    resume() { paused = false; render(); },
    getState: () => ({ audio: audio.state(), status: services.read().status }),
    destroy() {
      unsubscribe();
      document.removeEventListener('visibilitychange', render);
      motion.removeEventListener('change', render);
      audio.destroy();
      root.unmount();
    },
  };
}
