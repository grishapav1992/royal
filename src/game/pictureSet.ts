const FIRST_PAUSE_MS = 2000, LONGEST_PAUSE_MS = 30000;

/** Pictures loaded once per page. A failed one is requested again after a growing pause; the rest are never repeated. */
export class PictureSet {
  private readonly urls: readonly string[];
  private images = new Map<string, HTMLImageElement>();
  private watchers = new Set<() => void>();
  private started = false;
  constructor(urls: Iterable<string>) { this.urls = [...new Set(urls)]; }
  get(url: string | undefined) { return url ? this.images.get(url) : undefined; }
  /** `arrived` runs whenever there are new pictures to show, also late ones, until the returned function is called. */
  load(arrived?: () => void): () => void {
    if (arrived) {
      this.watchers.add(arrived);
      if (this.images.size) queueMicrotask(() => { if (this.watchers.has(arrived)) arrived(); });
    }
    if (!this.started) { this.started = true; void this.run(); }
    return () => { if (arrived) this.watchers.delete(arrived); };
  }
  private async run() {
    for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
      const before = this.images.size;
      await Promise.all(this.urls.filter(url => !this.images.has(url)).map(url => this.request(url)));
      if (this.images.size > before) for (const arrived of [...this.watchers]) arrived();
      if (this.images.size === this.urls.length) return;
      await new Promise(done => setTimeout(done, pause));
    }
  }
  private request(url: string) {
    return new Promise<void>(done => {
      const image = new Image(); image.decoding = 'async';
      image.onload = () => { this.images.set(url, image); done(); };
      image.onerror = () => done();
      image.src = url;
    });
  }
}
