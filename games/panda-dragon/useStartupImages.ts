import { useEffect, useRef, useState } from 'react';

export type StartupImages = { status: 'loading' | 'ready' | 'error'; loaded: number; total: number; recovered: boolean; retry: () => void };

/**
 * Downloads and decodes the pictures the first view shows, so the temple appears whole.
 * Once ready the game stays shown: pictures asked for later (another belt) load in the background.
 */
export function useStartupImages(urls: readonly string[]): StartupImages {
  const key = urls.join('\n');
  const kept = useRef(new Map<string, HTMLImageElement>());
  const ready = useRef(false);
  // Set when the pictures became ready after a failed attempt: elements that already showed a failed picture keep it.
  const failedBefore = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<StartupImages, 'retry'>>({ status: 'loading', loaded: 0, total: urls.length, recovered: false });
  useEffect(() => {
    let dead = false, failed = false;
    const list = key.split('\n'), count = () => list.filter(url => kept.current.has(url)).length;
    const report = (status: StartupImages['status']) => {
      if (dead) return;
      if (status === 'error' && !ready.current) failedBefore.current = true;
      const recovered = status === 'ready' && !ready.current && failedBefore.current;
      if (status === 'ready') ready.current = true;
      setState(previous => ({ status: ready.current ? 'ready' : status, loaded: count(), total: list.length, recovered: previous.recovered || recovered }));
    };
    report('loading');
    void Promise.all(list.map(async url => {
      if (kept.current.has(url)) return;
      const image = new Image();
      image.decoding = 'async';
      image.src = url;
      // A request that never answers counts as failed after 30 seconds, so the retry always appears.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Picture timed out')), 30_000); });
      try { await Promise.race([image.decode(), timeout]); } catch { failed = true; return; } finally { clearTimeout(timer); }
      if (dead) return;
      kept.current.set(url, image);
      report('loading');
    })).then(() => report(failed ? 'error' : 'ready'));
    return () => { dead = true; };
  }, [key, attempt]);
  return { ...state, retry: () => setAttempt(value => value + 1) };
}
