import { useEffect, useState, type ReactNode } from 'react';
import { cabinetArt } from './story';
import type { Labels } from './i18n';

// The housing and all 24 targets use the same atlas.
const images = [cabinetArt];
export function Loader({ t, children }: { t: Labels; children: ReactNode }) {
  const [attempt, retry] = useState(0), [done, progress] = useState(0), [failed, fail] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => {
      for (const [index, url] of images.entries()) {
        const image = new Image();
        image.src = url;
        await image.decode();
        if (current) progress(index + 1);
      }
    };
    void load().catch(() => { if (current) fail(true); });
    return () => { current = false; };
  }, [attempt]);
  return done === images.length ? children :
    <div className="dg-loading" data-asset-state={failed ? 'error' : 'loading'} role="status">
      <span className="dg-spinner" aria-hidden="true">★</span>
      <h1>DEAD <em>OR</em> GOLD</h1>
      <progress aria-label={t.loading} max={images.length} value={done}/>
      <span>{failed ? t.failed : t.loading} · {done} / {images.length}</span>
      {failed && <button className="dg-retry" onClick={() => { fail(false); retry(n => n + 1); }}>{t.retry}</button>}
    </div>;
}
