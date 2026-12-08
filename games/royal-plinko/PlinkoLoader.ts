import { readGameHost } from '../../src/modules/GameHostContract';
import { demoWallet } from '../../src/wallet/WalletClient';
import { VESPERA_POSTER } from '../../src/ui/vesperaMedia';
import './plinko-loader.css';

/**
 * The night world behind the board and the portrait of Vespera. The game is built only once both are decoded:
 * its stylesheet never asks for the world before it is in the cache, so a failed attempt leaves nothing broken.
 * The idle video is not awaited, it already starts over the portrait only when its first frame is ready.
 */
export const STARTUP_IMAGES: readonly string[] = ['/assets/arcane-plinko/world-ef0d9320252e.webp', VESPERA_POSTER];

/** The card shown in the game window until the startup pictures are decoded; a request that never answers fails after 30 seconds. */
export class PlinkoLoader {
  private kept = new Map<string, HTMLImageElement>();
  private attempt = 0;
  private dead = false;
  private root: HTMLElement;
  private en = readGameHost().i18n.language === 'en';

  constructor(host: HTMLElement, private ready: () => void) {
    const doc = host.ownerDocument, t = (ru: string, en: string) => this.en ? en : ru;
    // The volcanic-plinko class lets the host give the card the full game window, as it does for the game itself.
    this.root = doc.createElement('section');
    this.root.className = 'volcanic-plinko vp-load'; this.root.setAttribute('role', 'status'); this.root.setAttribute('aria-live', 'polite');
    this.root.innerHTML = '<div class="vp-load-card"><svg class="vp-load-mark" viewBox="0 0 48 48" aria-hidden="true"><path d="M30 6a18 18 0 1 0 12 30A15 15 0 0 1 30 6z"/><path class="vp-load-star" d="m35 13 1.4 3.6 3.6 1.4-3.6 1.4-1.4 3.6-1.4-3.6-3.6-1.4 3.6-1.4z"/></svg>'
      + '<small>VEIL OF NIGHT</small><strong data-vp-load="title"></strong><progress data-vp-load="bar" max="1" value="0" aria-label="' + t('Загрузка игры', 'Game loading') + '"></progress><p data-vp-load="note"></p>'
      + '<button type="button" class="vp-load-retry" data-vp-load="retry" hidden>' + t('Повторить загрузку', 'Retry loading') + '</button></div>';
    this.find('retry').addEventListener('click', () => void this.load());
    host.replaceChildren(this.root);
  }

  private find<T extends HTMLElement = HTMLElement>(name: string) { return this.root.querySelector<T>('[data-vp-load="' + name + '"]')!; }

  private paint(status: 'loading' | 'error') {
    const t = (ru: string, en: string) => this.en ? en : ru, failed = status === 'error', total = STARTUP_IMAGES.length;
    this.root.dataset.status = status;
    const bar = this.find<HTMLProgressElement>('bar'); bar.max = total; bar.value = this.kept.size;
    this.find('title').textContent = failed ? t('Завеса не открылась', 'The veil did not open') : t('Завеса открывается', 'The veil is opening');
    // An accepted drop waiting for its result is kept by the server and finishes once the pictures load.
    const pending = demoWallet.pending, saved = pending?.kind === 'play' && pending.gameId === 'royal-plinko';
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

  /** Decoded pictures stay referenced while the game is open, so the world never decodes again on first show. */
  pictures() { return [...this.kept.values()]; }
  destroy() { this.dead = true; this.root.remove(); }
}
