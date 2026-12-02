import { readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { ForestHeartUI } from './ForestHeartUI';
import { styles } from './styles';
import './shell.css';

export const gameId = 'studio-forest-heart';
export const apiVersion = 1;
export const rulesVersion = 1;
export const progressVersion = 1;
export const mount: GameModuleV1['mount'] = host => {
  const language = readGameHost().i18n.language;
  const stage = host.closest<HTMLElement>('.mini-stage') ?? host;
  let game: ForestHeartUI | undefined, disposed = false;
  const fit = () => { frame.style.height = Math.max(1, stage.clientHeight) + 'px'; };
  // A fresh frame after a failed startup load: its new document no longer holds the failed pictures in any browser.
  const makeFrame = () => {
    const next = host.ownerDocument.createElement('iframe');
    next.className = 'forest-heart-frame';
    next.title = language === 'en' ? 'Forest Heart' : 'Сердце леса';
    next.style.height = Math.max(1, stage.clientHeight) + 'px';
    next.addEventListener('load', () => build(next));
    next.src = 'about:blank';
    return next;
  };
  const build = (owner: HTMLIFrameElement) => {
    if (disposed || owner !== frame || !owner.contentDocument) return;
    game?.destroy();
    const doc = owner.contentDocument; doc.documentElement.lang = language;
    const style = doc.createElement('style'); style.textContent = styles;
    doc.head.replaceChildren(style); const root = doc.createElement('div');
    doc.body.replaceChildren(root);
    game = new ForestHeartUI(root, () => { if (disposed) return; const old = frame; game = undefined; frame = makeFrame(); old.replaceWith(frame); });
  };
  let frame = makeFrame(); host.replaceChildren(frame);
  const observer = new ResizeObserver(fit); observer.observe(stage); fit();
  return {
    getState: () => game?.getState() ?? { gameId, loading: true },
    pause: () => game?.pause(), resume: () => game?.resume(),
    destroy() { disposed = true; observer.disconnect(); game?.destroy(); frame.remove(); },
  };
};
