import '../i18n/clubLoadingEn';
import { t } from '../i18n/index';
import './club-loading.css';

/** What stands in place of the club while it is not on the screen: loading, a lost connection or lost graphics. */
export class ClubNotice {
  private text = document.createElement('p');
  private dot = document.createElement('span');
  private button = document.createElement('button');
  constructor(readonly root: HTMLElement) {
    const status = document.createElement('div');
    status.className = 'club-notice-status';
    root.classList.add('loading', 'club-notice');
    root.setAttribute('role', 'status');
    this.button.type = 'button'; this.button.className = 'primary-button'; this.button.hidden = true;
    status.append(this.text, this.dot);
    root.replaceChildren(status, this.button);
  }
  /** The running share is not read aloud: it changes with every file. */
  busy(text: string) { this.root.setAttribute('aria-live', 'off'); this.show(text, true); this.button.hidden = true; }
  /** `waiting` keeps the running dot: the page still works on it. */
  ask(text: string, label: string, action: () => void, waiting = false) {
    this.root.setAttribute('aria-live', 'polite');
    this.show(text, waiting);
    this.button.textContent = label; this.button.hidden = false; this.button.onclick = action;
  }
  private show(text: string, waiting: boolean) { if (this.text.textContent !== text) this.text.textContent = text; this.dot.hidden = !waiting; }
  remove() { this.root.remove(); }
}

/** The code of the page comes in a few large files and the browser never gives up on them. */
const SLOW_MS = 25_000;
export async function orOfferReload<T>(loading: Promise<T>, offer: () => void, after = SLOW_MS): Promise<T> {
  const timer = setTimeout(offer, after);
  try { return await loading; } finally { clearTimeout(timer); }
}
export const reloadPage = () => location.reload();

/** The browser usually gives lost graphics back at once. After this long it will not. */
const RETURN_MS = 5000;
/** Without a word the club was an empty dark field after the browser had dropped its graphics. */
export function watchGraphics(renderer: { on(event: string, listener: () => void): unknown }, parent: HTMLElement, wait = RETURN_MS) {
  let notice: ClubNotice | undefined, timer: ReturnType<typeof setInterval> | undefined;
  const clear = () => { clearInterval(timer); notice?.remove(); notice = undefined; };
  renderer.on('losewebgl', () => {
    clear();
    const root = document.createElement('div'), shown = notice = new ClubNotice(root);
    root.id = 'graphics-lost';
    shown.busy(t('Графика пропала. Восстанавливаем'));
    parent.append(root);
    let waited = 0;
    timer = setInterval(() => {
      // Phones return the graphics of a page only while it is on the screen.
      if (document.hidden || (waited += 500) < wait) return;
      clearInterval(timer);
      shown.ask(t('Телефон или браузер не вернул графику клуба.'), t('Перезапустить клуб'), reloadPage);
    }, 500);
  });
  renderer.on('restorewebgl', clear);
}
