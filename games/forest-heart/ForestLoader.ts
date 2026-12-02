import { FOREST_POSES } from './ForestCharacter';

/** Every picture the first view of the forest shows. Sounds and music keep loading on their own. */
export const STARTUP_IMAGES: readonly string[] = [...new Set([
  '/assets/forest-heart/v1/background.webp', '/assets/forest-heart/v1/flower.webp', '/assets/forest-heart/v2/crystal.webp',
  '/assets/forest-heart/v2/frame.webp', '/assets/forest-heart/v2/title.webp', '/assets/forest-heart/v4/roots.webp',
  '/assets/forest-heart/v4/tile.webp', '/assets/forest-heart/v5/blossom-gold.webp', '/assets/forest-heart/v5/blossom-pink.webp',
  '/assets/forest-heart/v5/bud.webp', '/assets/forest-heart/v5/gem-bottom.webp', '/assets/forest-heart/v5/gem-top.webp',
  ...FOREST_POSES.map(pose => `/assets/forest-heart/v3/elf-${pose}.webp`),
])];

export type LoadState = { status: 'loading' | 'ready' | 'error'; loaded: number; total: number };

/** Downloads and decodes the startup pictures; a request that never answers counts as failed after 30 seconds. */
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
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Picture timed out')), 30_000); });
      try { await Promise.race([image.decode(), timeout]); } catch { failed = true; return; } finally { clearTimeout(timer); }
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
