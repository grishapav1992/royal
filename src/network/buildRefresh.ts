/**
 * A tab keeps the build it was opened with. After a newer build is published, the parts of the
 * old build that load on demand (the game window, the club) may be gone from the server, and every
 * attempt to open a game fails until the page is reloaded. Vite reports each such failure as
 * `vite:preloadError`. The tab then reads the live page: when it names another entry script, a
 * newer build is live and the tab reloads itself once. A failure with the same build live (a lost
 * connection) changes nothing, and a second reload within a minute is skipped so a broken release
 * cannot loop the page.
 */
const RELOADED_AT = 'royal-build-refresh-at';
const RELOAD_PAUSE_MS = 60_000;

function entryScript(root: ParentNode, base: string) {
  const src = root.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src');
  return src ? new URL(src, base).pathname : undefined;
}

function recentlyReloaded(now: number) {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT));
    if (Number.isFinite(last) && now - last >= 0 && now - last < RELOAD_PAUSE_MS) return true;
    sessionStorage.setItem(RELOADED_AT, String(now));
    return false;
  } catch {
    return false;
  }
}

/** Resolves true when the live page names a different entry script than this tab runs. */
export async function newerBuildIsLive(fetchPage: () => Promise<string> = defaultFetchPage) {
  const current = entryScript(document, location.href);
  if (!current) return false;
  const live = entryScript(new DOMParser().parseFromString(await fetchPage(), 'text/html'), location.href);
  return Boolean(live && live !== current);
}

async function defaultFetchPage() {
  const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw Error('The live page is unavailable');
  return response.text();
}

export function installBuildRefresh() {
  let checking = false;
  window.addEventListener('vite:preloadError', () => {
    if (checking) return;
    checking = true;
    void newerBuildIsLive()
      .then(newer => { if (newer && !recentlyReloaded(Date.now())) location.reload(); })
      .catch(() => {})
      .finally(() => { checking = false; });
  });
}
