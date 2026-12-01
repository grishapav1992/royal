import { SYMBOLS } from '../../src/shared/draconaMath';
import { CHARACTER_ASSETS } from './character';
import { draconaText as T } from './text';

/** Every picture the first view of the manor shows. Sounds keep loading on their own and never block play. */
export const STARTUP_IMAGES: readonly string[] = [...new Set([
  '/assets/dracona/manor.webp',
  ...SYMBOLS.map(symbol => '/assets/dracona/' + symbol.file),
  ...Object.values(CHARACTER_ASSETS),
])];

export type LoadState = { status: 'loading' | 'ready' | 'error'; loaded: number; total: number };

export const loaderMarkup = () => `<div class="loader" id="loader" role="status" aria-live="polite">
  <div class="loader-card">
    <svg class="loader-mark" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 4 41 13v13c0 9-7 15-17 18C14 41 7 35 7 26V13z"/><path d="M24 13v18M16 22h16"/></svg>
    <strong id="loader-title">${T('Открываем поместье')}</strong>
    <div class="loader-meter"><progress id="loader-progress" max="${STARTUP_IMAGES.length}" value="0" aria-label="${T('Загрузка игры')}"></progress></div>
    <p id="loader-note">${T('Картинки: {0} из {1}', 0, STARTUP_IMAGES.length)}</p>
    <button type="button" id="loader-retry" class="dialog-primary" hidden>${T('Повторить загрузку')}</button>
  </div>
</div>`;

/** Downloads and decodes the startup pictures so the manor appears whole. Decoded images stay referenced while the game is open. */
export class StartupImages {
  private kept = new Map<string, HTMLImageElement>();
  private attempt = 0;
  private dead = false;

  constructor(private document: Document, private changed: (state: LoadState) => void, private urls: readonly string[] = STARTUP_IMAGES) {}

  async load(): Promise<boolean> {
    const attempt = ++this.attempt, total = this.urls.length;
    let failed = false;
    const report = (status: LoadState['status']) => { if (!this.dead && attempt === this.attempt) this.changed({ status, loaded: this.kept.size, total }); };
    report('loading');
    await Promise.all(this.urls.map(async url => {
      if (this.kept.has(url)) return;
      const image = new (this.document.defaultView!.Image)();
      image.decoding = 'async';
      image.src = url;
      try { await image.decode(); } catch { failed = true; return; }
      if (this.dead) return;
      this.kept.set(url, image);
      report('loading');
    }));
    if (this.dead || attempt !== this.attempt) return false;
    report(failed ? 'error' : 'ready');
    return !failed;
  }

  destroy() { this.dead = true; this.kept.clear(); }
}
