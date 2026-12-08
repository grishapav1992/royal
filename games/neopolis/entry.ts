import { readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { NeopolisUI } from './NeopolisUI';
import { NeopolisLoader } from './NeopolisLoader';
import { neopolisCopy } from './copy';
import './neopolis.css';
export const gameId = 'studio-neopolis';
export const apiVersion = 1;
export const rulesVersion = 4;
export const progressVersion = 4;
export const mount: GameModuleV1['mount'] = (host, context) => {
  context?.setTitle?.(neopolisCopy(readGameHost().i18n.language).title);
  let game: NeopolisUI | undefined, paused = false, disposed = false, kept: HTMLImageElement[] = [];
  // The game is built only after its pictures are decoded; until then the window shows the loading card.
  const loader = new NeopolisLoader(host, () => {
    if (disposed) return;
    kept = loader.pictures(); loader.destroy();
    try { game = new NeopolisUI(host); }
    catch (error) {
      // The host can no longer catch a failure of the deferred build, so the window offers its own retry.
      console.warn('Neopolis did not open:', error instanceof Error ? error.message : 'build failed');
      const en = readGameHost().i18n.language === 'en', panel = host.ownerDocument.createElement('div'), text = host.ownerDocument.createElement('p'), retry = host.ownerDocument.createElement('button');
      panel.style.cssText = 'padding:32px;text-align:center;color:inherit'; text.setAttribute('role', 'alert');
      text.textContent = en ? 'The game did not open. Retry. No coins were charged.' : 'Игра не открылась. Повтори попытку. Монеты не списывались.';
      retry.type = 'button'; retry.textContent = en ? 'Retry' : 'Повторить';
      retry.onclick = () => { if (disposed) return; try { game = new NeopolisUI(host); if (paused) game.pause(); } catch { /* The panel stays for another attempt. */ } };
      panel.append(text, retry); host.replaceChildren(panel); return;
    }
    context?.setTitle?.(game.title);
    if (paused) game.pause();
  });
  void loader.load();
  return {
    getState: () => game?.getState() ?? { gameId, loading: true },
    pause() { paused = true; game?.pause(); },
    resume() { paused = false; game?.resume(); },
    destroy() { disposed = true; loader.destroy(); game?.destroy(); kept = []; },
  };
};
