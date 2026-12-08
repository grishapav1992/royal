import { VolcanicPlinkoUI } from '../../src/ui/VolcanicPlinkoUI';
import { readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { PlinkoLoader } from './PlinkoLoader';
export const gameId = 'royal-plinko';
export const apiVersion = 1;
export const rulesVersion = 1;
export const progressVersion = 1;
export const mount: GameModuleV1['mount'] = host => {
 readGameHost();
 let game: VolcanicPlinkoUI | undefined, disposed = false, kept: HTMLImageElement[] = [];
 const build = () => {
  try { game = new VolcanicPlinkoUI(host); }
  catch (error) {
   // The host can no longer catch a failure of the deferred build, so the window offers its own retry.
   console.warn('Plinko did not open:', error instanceof Error ? error.message : 'build failed');
   const en = readGameHost().i18n.language === 'en', doc = host.ownerDocument, panel = doc.createElement('div'), text = doc.createElement('p'), retry = doc.createElement('button');
   panel.style.cssText = 'padding:32px;text-align:center;color:#ecebf7'; text.setAttribute('role', 'alert');
   text.textContent = en ? 'The game did not open. Retry. No coins were charged.' : 'Игра не открылась. Повтори попытку. Монеты не списывались.';
   retry.type = 'button'; retry.textContent = en ? 'Retry' : 'Повторить';
   retry.onclick = () => { if (!disposed) build(); };
   panel.append(text, retry); host.replaceChildren(panel);
  }
 };
 // The game is built only after its pictures are decoded; until then the window shows the loading card.
 const loader = new PlinkoLoader(host, () => {
  if (disposed) return;
  kept = loader.pictures(); loader.destroy();
  build();
 });
 void loader.load();
 return {
  getState: () => game?.getState() ?? { gameId, loading: true },
  destroy() { disposed = true; loader.destroy(); game?.destroy(); kept = []; },
 };
};

import '../../src/ui/active-game-viewport.css';
