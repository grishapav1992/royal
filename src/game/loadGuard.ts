import type Phaser from 'phaser';

/** No new bytes of a file for this long means its connection is dead: a slow connection still brings some. */
export const STALL_MS = 10_000;

export class ClubLoadError extends Error {
  constructor(readonly file: string) { super('The club could not be loaded: ' + file); this.name = 'ClubLoadError'; }
}

type Handlers = {
  /** Share of the files that are ready, 0 to 1. */
  onProgress: (share: number) => void;
  /** A file stopped arriving and is requested again. */
  onWeak: () => void;
  /** The connection failed for good; the loader has been stopped. */
  onFail: (error: ClubLoadError) => void;
};

/**
 * Phaser waits for a file without any limit, so one connection cut half-way kept the loading screen up forever.
 * A silent file is requested again once, and then the whole loading stops with an error the page can show.
 * A file the server refuses is only missing artwork: the club opens without it, as before.
 */
export function guardLoading(scene: Phaser.Scene, { onProgress, onWeak, onFail }: Handlers, stall = STALL_MS) {
  const loader = scene.load, silent = new Map<Phaser.Loader.File, { xhr: XMLHttpRequest; for: number }>(), retried = new Set<Phaser.Loader.File>();
  const tick = stall / 10;
  let last = performance.now();
  const stop = () => {
    clearInterval(timer);
    loader.off('progress', onProgress); loader.off('loaderror', failed); loader.off('complete', stop);
  };
  const failed = (file: Phaser.Loader.File) => {
    if ((file.xhrLoader?.status ?? 0) >= 400) return;
    stop();
    const waiting = [...loader.inflight.entries as Phaser.Loader.File[]];
    loader.reset();
    for (const other of waiting) { const xhr = other.xhrLoader; other.resetXHR(); xhr?.abort(); }
    onFail(new ClubLoadError(String(file.src ?? file.key)));
  };
  const timer = setInterval(() => {
    const now = performance.now();
    // A page in the background or a phone asleep receives nothing: that time does not count.
    const passed = document.hidden ? 0 : Math.min(now - last, tick * 1.5);
    last = now;
    for (const file of [...loader.inflight.entries as Phaser.Loader.File[]]) {
      const xhr = file.xhrLoader;
      if (!xhr || xhr.readyState === XMLHttpRequest.DONE) { silent.delete(file); continue; }
      let quiet = silent.get(file);
      if (quiet?.xhr !== xhr) {
        const fresh = quiet = { xhr, for: 0 };
        silent.set(file, fresh);
        xhr.addEventListener('progress', () => { fresh.for = 0; });
      }
      quiet.for += passed;
      if (quiet.for < stall) continue;
      silent.delete(file);
      if (retried.has(file)) { failed(file); return; }
      retried.add(file);
      onWeak();
      file.resetXHR(); xhr.abort();
      file.load();
    }
  }, tick);
  loader.on('progress', onProgress); loader.on('loaderror', failed); loader.once('complete', stop);
  scene.events.once('destroy', stop);
}
