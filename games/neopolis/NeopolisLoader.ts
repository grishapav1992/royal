import { readGameHost } from '../../src/modules/GameHostContract';
import { NEOPOLIS_GAME } from '../../src/shared/neopolis';

/**
 * Every picture of the city, the team, the villains and the reliefs. The game is built only once they are decoded:
 * its stylesheet never asks for a picture before it is in the cache, so a failed attempt leaves nothing broken.
 */
export const STARTUP_IMAGES: readonly string[] = [
  '/assets/neopolis/city-v2.webp', '/assets/neopolis/citadel-v3.webp', '/assets/neopolis/observatory-v3.webp',
  '/assets/neopolis/team-night-v5.webp', '/assets/neopolis/team-eclipse-v5.webp', '/assets/neopolis/team-chrono-v5.webp',
  '/assets/neopolis/null-v2.webp', '/assets/neopolis/vespera-v3.webp', '/assets/neopolis/aeon-v3.webp',
  '/assets/neopolis/cover-v2.webp', '/assets/neopolis/symbols-v2.webp',
];

/** The card shown in the game window until the startup pictures are decoded; a request that never answers fails after 30 seconds. */
export class NeopolisLoader {
  private kept = new Map<string, HTMLImageElement>();
  private attempt = 0;
  private dead = false;
  private root: HTMLElement;
  private en = readGameHost().i18n.language === 'en';

  constructor(host: HTMLElement, private ready: () => void) {
    const doc = host.ownerDocument, t = (ru: string, en: string) => this.en ? en : ru;
    this.root = doc.createElement('section'); // The np class lets the host give the card the full game window, as it does for the game itself.
    this.root.className = 'np np-load'; this.root.setAttribute('role', 'status'); this.root.setAttribute('aria-live', 'polite');
    this.root.innerHTML = '<div class="np-load-card"><svg class="np-load-mark" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 4 42 12v12c0 10-8 17-18 20C14 41 6 34 6 24V12z"/><path d="m24 13 3.5 7.2 7.9 1.1-5.7 5.6 1.3 7.9L24 31.1l-7 3.7 1.3-7.9-5.7-5.6 7.9-1.1z"/></svg>'
      + '<strong data-np-load="title"></strong><progress data-np-load="bar" max="1" value="0" aria-label="' + t('Загрузка игры', 'Game loading') + '"></progress><p data-np-load="note"></p>'
      + '<button type="button" class="np-load-retry" data-np-load="retry" hidden>' + t('Повторить загрузку', 'Retry loading') + '</button></div>';
    this.find('retry').addEventListener('click', () => void this.load());
    host.replaceChildren(this.root);
  }

  private find<T extends HTMLElement = HTMLElement>(name: string) { return this.root.querySelector<T>('[data-np-load="' + name + '"]')!; }

  private paint(status: 'loading' | 'error') {
    const t = (ru: string, en: string) => this.en ? en : ru, failed = status === 'error', total = STARTUP_IMAGES.length;
    this.root.dataset.status = status;
    const bar = this.find<HTMLProgressElement>('bar'); bar.max = total; bar.value = this.kept.size;
    this.find('title').textContent = failed ? t('ГОРОД НЕ ОТКРЫЛСЯ', 'THE CITY DID NOT OPEN') : t('СОБИРАЕМ КОМАНДУ', 'ASSEMBLING THE TEAM');
    // An accepted round waiting for its result is kept by the server and finishes once the pictures load.
    const saved = readGameHost().expansionClient.pending?.gameId === NEOPOLIS_GAME;
    this.find('note').textContent = failed
      ? (saved ? t('Принятый ход сохранён. Повтори загрузку, чтобы его завершить.', 'Your accepted round is saved. Retry loading to finish it.') : t('Проверь соединение и повтори загрузку. Монеты не списываются.', 'Check your connection and retry. No coins are charged.'))
      : t('Картинки: ' + this.kept.size + ' из ' + total, 'Pictures: ' + this.kept.size + ' of ' + total);
    const retry = this.find<HTMLButtonElement>('retry'); retry.hidden = !failed;
    if (failed && !this.root.ownerDocument.activeElement?.matches('input,textarea,select,[contenteditable="true"]')) retry.focus({ preventScroll: true });
  }

  async load() {
    const attempt = ++this.attempt;
    let failed = false;
    this.paint('loading');
    await Promise.all(STARTUP_IMAGES.map(async url => {
      if (this.kept.has(url)) return;
      const image = new Image(); image.decoding = 'async'; image.src = url;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Picture timed out')), 30_000); });
      try { await Promise.race([image.decode(), timeout]); } catch { failed = true; return; } finally { clearTimeout(timer); }
      if (this.dead || attempt !== this.attempt) return;
      this.kept.set(url, image);
      this.paint('loading');
    }));
    if (this.dead || attempt !== this.attempt) return;
    if (failed) { this.paint('error'); return; }
    this.dead = true; this.ready();
  }

  /** Decoded pictures stay referenced while the game is open, so the city never decodes again on first show. */
  pictures() { return [...this.kept.values()]; }
  destroy() { this.dead = true; this.root.remove(); }
}
