import { readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { Dracona } from './DraconaUI';
import { styles } from './styles';
import { requestStyles } from './requestStyles';
import { shortRulesStyles } from '../../src/ui/shortRulesStyles';
import { draconaText } from './text';
import './shell.css';

export const gameId = 'studio-dracona';
export const apiVersion = 1;
export const rulesVersion = 3;
export const progressVersion = 2;

export const mount: GameModuleV1['mount'] = host => {
  readGameHost();
  let disposed = false;
  let paused = false;
  const feedbackLifetime = new AbortController();
  const syncRequest = () => {
    const doc=frame.contentDocument;
    if(doc?.body)doc.body.dataset.requestPaused=String(paused||doc.hidden||host.ownerDocument.hidden);
  };
  host.ownerDocument.addEventListener('visibilitychange',syncRequest,{signal:feedbackLifetime.signal});
  let game: Dracona | undefined;
  const stage = host.closest<HTMLElement>('.mini-stage') ?? host;
  const resize = new ResizeObserver(() => {
    if (!disposed) frame.style.height = Math.max(1, stage.clientHeight) + 'px';
  });
  resize.observe(stage);
  // A fresh frame after a failed startup load: its new document no longer holds the failed pictures in any browser.
  const makeFrame = () => {
    const next = host.ownerDocument.createElement('iframe');
    next.title = draconaText('Дракона: Наследие Малфоев');
    next.className = 'dracona-frame';
    next.style.height = Math.max(1, stage.clientHeight) + 'px';
    next.addEventListener('load', () => build(next));
    next.src = 'about:blank';
    return next;
  };
  const build = (owner: HTMLIFrameElement) => {
    if (disposed || owner !== frame || !owner.contentDocument) return;
    game?.destroy();
    const doc = owner.contentDocument;
    doc.documentElement.lang = readGameHost().i18n.language;
    doc.title = owner.title;
    const style = doc.createElement('style'); style.textContent = styles+requestStyles+shortRulesStyles;
    doc.head.replaceChildren(style);
    const app = doc.createElement('div'); app.id = 'app';
    doc.body.replaceChildren(app);
    doc.addEventListener('visibilitychange',syncRequest,{signal:feedbackLifetime.signal});syncRequest();
    game = new Dracona(app, () => { if (disposed) return; const old = frame; game = undefined; frame = makeFrame(); old.replaceWith(frame); });
  };
  let frame = makeFrame();
  host.replaceChildren(frame);
  return {
    getState: () => game?.getState() ?? { gameId, loading: true },
    pause() { paused=true;syncRequest();game?.pause(); },
    resume() { paused=false;syncRequest(); },
    destroy() { disposed = true; feedbackLifetime.abort(); resize.disconnect(); game?.destroy(); frame.remove(); },
  };
};
