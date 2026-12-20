import '../i18n/entryModesEn';
import { installLanguageSwitcher, t } from '../i18n/index';
import { ownerReady } from '../legal/owner';
import clubPreview from './entry-previews/club.webp';
import catalogPreview from './entry-previews/catalog.webp';
import flagBattlePreview from './entry-previews/flag-battle.webp';
import clubMotion from './entry-previews/club.mp4';
import { createFlagBattlePreview } from './FlagBattlePreview';
import { siteNoticesMarkup } from './SiteNotices';
import './entry-modes.css';

export type EntryMode = 'club' | 'casino';
export const isEntryMode = (value: unknown): value is EntryMode => value === 'club' || value === 'casino';

export function renderEntryPage(content: string) {
  const app = document.querySelector<HTMLElement>('#app')!;
  app.innerHTML = `
    <main class="entry-page">
      <header class="entry-header">
        <a class="entry-brand" href="/" aria-label="${t('Рояль')}">
          <span aria-hidden="true">♛</span> ${t('РОЯЛЬ')}<small>SOCIAL CASINO CLUB</small>
        </a>
      </header>
      ${content}
      ${siteNoticesMarkup()}
      ${ownerReady ? `<footer class="entry-footer"><a href="/legal.html">${t('Правила, приватность и контакты')}</a></footer>` : ''}
    </main>`;
  installLanguageSwitcher(app.querySelector<HTMLElement>('.entry-header')!);
  return app;
}

/** Plays the tile previews only while they are on screen and motion is allowed; returns a stop function. */
export function installPreviewMotion(app: HTMLElement) {
  const clip = app.querySelector<HTMLVideoElement>('.entry-club video')!;
  const flags = app.querySelector<HTMLCanvasElement>('.entry-casino canvas')!;
  const demo = createFlagBattlePreview(flags);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const visible = new Set<Element>();
  const visibleThreshold = 0.4;
  const listeners = new AbortController();
  const { signal } = listeners;

  const update = () => {
    const allowMotion = !document.hidden && !reducedMotion.matches;
    if (allowMotion && visible.has(flags)) demo?.play();
    else demo?.pause();
    if (allowMotion && visible.has(clip)) {
      if (!clip.getAttribute('src')) clip.src = clip.dataset.clip!;
      if (clip.paused) void clip.play().catch(() => { /* The poster stays visible if playback is blocked. */ });
    } else clip.pause();
  };

  const observer = new IntersectionObserver(entries => {
    if (signal.aborted) return;
    for (const { target, intersectionRatio } of entries) {
      if (intersectionRatio >= visibleThreshold) visible.add(target);
      else visible.delete(target);
    }
    update();
  }, { threshold: visibleThreshold });

  clip.muted = true;
  clip.addEventListener('playing', () => { clip.dataset.hasFrame = ''; }, { signal });
  observer.observe(clip);
  observer.observe(flags);
  reducedMotion.addEventListener('change', update, { signal });
  document.addEventListener('visibilitychange', update, { signal });
  update();

  return () => {
    observer.disconnect();
    listeners.abort();
    demo?.pause();
    clip.pause();
  };
}

/** Reads `?mode=club` or `?mode=casino` from the address, which preselects that mode on the entry card. */
export function linkedEntryMode(): EntryMode | undefined {
  const mode = new URL(location.href).searchParams.get('mode');
  return isEntryMode(mode) ? mode : undefined;
}

export const entryModeCopy: Record<EntryMode, { title: string; description: string }> = {
  casino: { title: 'Сразу к играм', description: 'Каталог игр и игровое окно. Общий чат будет рядом.' },
  club: { title: 'В клуб с персонажем', description: 'Залы, бар и общение. Игры открываются прямо из клуба.' },
};

/** The two mode tiles of the entry card. Each tile is a toggle button; `aria-pressed` marks the chosen mode. */
export function entryOptionsMarkup(selected: EntryMode) {
  const linked = linkedEntryMode();
  const copy = (mode: EntryMode) => `
          <span class="entry-copy">
            ${linked === mode ? `<span class="entry-mode-hint">${t('Режим из ссылки')}</span>` : ''}
            <span class="entry-card-heading">
              <span class="entry-radio" aria-hidden="true"></span>
              <strong id="entry-${mode}-title">${t(entryModeCopy[mode].title)}</strong>
            </span>
            <span class="entry-description" id="entry-${mode}-description">${t(entryModeCopy[mode].description)}</span>
          </span>
          <span class="entry-selected" aria-hidden="true">${t('Выбрано')}</span>`;
  const pressed = (mode: EntryMode) => String(mode === selected);
  return `
      <div class="entry-options" role="group" aria-labelledby="entry-title">
        <button type="button" class="entry-option entry-casino" data-entry-mode="casino" aria-pressed="${pressed('casino')}" aria-labelledby="entry-casino-title" aria-describedby="entry-casino-description">
          <span class="entry-art entry-casino-art" aria-hidden="true">
            <img class="entry-catalog-preview" src="${catalogPreview}" alt="" width="550" height="340">
            <img class="entry-game-preview" src="${flagBattlePreview}" alt="" width="568" height="350">
            <canvas class="entry-game-preview entry-preview-motion" width="568" height="350"></canvas>
          </span>${copy('casino')}
        </button>
        <button type="button" class="entry-option entry-club" data-entry-mode="club" aria-pressed="${pressed('club')}" aria-labelledby="entry-club-title" aria-describedby="entry-club-description">
          <span class="entry-art entry-club-art" aria-hidden="true">
            <img src="${clubPreview}" alt="" width="640" height="336">
            <video class="entry-preview-motion" data-clip="${clubMotion}" width="640" height="336" muted loop playsinline preload="none"></video>
          </span>${copy('club')}
        </button>
      </div>`;
}

export function installModeSwitcher(initial: EntryMode, change: (mode: EntryMode) => Promise<boolean | void>) {
  let current = initial, busy = false;
  const nav = document.createElement('nav'); nav.className = 'entry-mode-switcher'; nav.setAttribute('aria-label', t('Режим Royal'));
  nav.innerHTML = `<button type="button" data-view-mode="club">${t('Клуб')}</button><button type="button" data-view-mode="casino">${t('Казино')}</button>`;
  document.querySelector('.header .brand')?.after(nav);
  const render = () => nav.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.viewMode === current)); button.disabled = busy;
  });
  render();
  const open = async (mode: EntryMode) => {
    if (mode === current) return true;
    if (busy) return false;
    busy = true; render();
    try {
      if (await change(mode) === false) return false;
      current = mode;
      const url = new URL(location.href); if (url.searchParams.has('mode')) { url.searchParams.set('mode', mode); history.replaceState(history.state, '', url); }
      return true;
    } catch (error) { console.warn('Mode change failed', error); return false; }
    finally { busy = false; render(); }
  };
  nav.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.onclick = () => {
    if (isEntryMode(button.dataset.viewMode)) void open(button.dataset.viewMode);
  });
  return open;
}
