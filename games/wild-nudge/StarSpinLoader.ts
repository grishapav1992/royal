import { readGameHost } from '../../src/modules/GameHostContract';

/**
 * The background, the reliefs and the companions' portraits. The game is built only once they are decoded:
 * the game is built at once, so after a failed attempt or a lost race it is rebuilt or its pictures are asked for again.
 * The animated companions load their own files and keep their portrait until they are ready.
 */
export const STARTUP_IMAGES: readonly string[] = [
  '/assets/wild-nudge/background.webp',
  ...Array.from({ length: 8 }, (_, index) => `/assets/wild-nudge/symbol-${index}.webp`),
  ...['aeliri', 'lyra', 'nyxara', 'vespera'].map(id => `/assets/wild-nudge/characters/${id}.webp`),
];

/** The card laid over the game until the startup pictures are decoded; a request that never answers fails after 30 seconds. */
export class StarSpinLoader {
  private kept = new Map<string, HTMLImageElement>();
  private attempt = 0;
  private dead = false;
  private root: HTMLElement;
  private en = readGameHost().i18n.language === 'en';

  /** ready receives true when the pictures loaded only after a failed attempt. */
  constructor(private game: HTMLElement, private ready: (recovered: boolean) => void, private urls: readonly string[] = STARTUP_IMAGES) {
    const t = (ru: string, en: string) => this.en ? en : ru;
    this.root = game.ownerDocument.createElement('div');
    this.root.className = 'gn-load'; this.root.setAttribute('role', 'status'); this.root.setAttribute('aria-live', 'polite');
    this.root.innerHTML = '<div class="gn-load-card"><svg class="gn-load-mark" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="18"/><circle cx="24" cy="24" r="8"/><path d="M24 2v8M24 38v8M2 24h8M38 24h8"/></svg>'
      + '<strong data-gn-load="title"></strong><progress data-gn-load="bar" max="1" value="0" aria-label="' + t('Загрузка игры', 'Game loading') + '"></progress><p data-gn-load="note"></p>'
      + '<button type="button" class="gn-load-retry" data-gn-load="retry" hidden>' + t('Повторить загрузку', 'Retry loading') + '</button></div>';
    this.find('retry').addEventListener('click', () => void this.load());
    game.dataset.assets = 'loading';
    this.cover(true);
    game.append(this.root);
  }
  private failedOnce = false;
  /** The game below stays out of reach while the card covers it. */
  private cover(on: boolean) { for (const part of Array.from(this.game.children)) if (part !== this.root && !part.matches('dialog')) (part as HTMLElement).inert = on; }

  private find<T extends HTMLElement = HTMLElement>(name: string) { return this.root.querySelector<T>('[data-gn-load="' + name + '"]')!; }

  private paint(status: 'loading' | 'error') {
    const t = (ru: string, en: string) => this.en ? en : ru, failed = status === 'error', total = this.urls.length;
    this.root.dataset.status = status; this.game.dataset.assets = status;
    const bar = this.find<HTMLProgressElement>('bar'); bar.max = total; bar.value = this.kept.size;
    this.find('title').textContent = failed ? t('РЕАКТОР НЕ ЗАПУСТИЛСЯ', 'THE REACTOR DID NOT START') : t('ЗАПУСКАЕМ РЕАКТОР', 'STARTING THE REACTOR');
    // An accepted round waiting for its result is kept by the server and finishes once the pictures load.
    const saved = readGameHost().expansionClient.pending?.gameId === 'studio-wild-nudge';
    if (failed) this.failedOnce = true;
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
    await Promise.all(this.urls.map(async url => {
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
    this.dead = true; this.game.dataset.assets = 'ready'; this.cover(false); this.root.remove(); this.ready(this.failedOnce);
  }

  /** Decoded pictures stay referenced while the game is open. */
  pictures() { return [...this.kept.values()]; }
  destroy() { this.dead = true; this.cover(false); this.root.remove(); }
}
