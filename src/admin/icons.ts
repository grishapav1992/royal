const PATHS={
  home:'M3 9l7-6 7 6v8h-5v-5H8v5H3z',players:'M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3.5 2.6-5 6-5s6 1.5 6 5',
  money:'M3 5h14v10H3zM10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',games:'M10 3l7 7-7 7-7-7z',
  promo:'M3 6h14v3a1.5 1.5 0 0 0 0 3v3H3v-3a1.5 1.5 0 0 0 0-3zM8 6v9',settings:'M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4',
  support:'M3.5 11.5V10a6.5 6.5 0 0 1 13 0v1.5M3.5 11H6v4.5H4.5a1 1 0 0 1-1-1zM16.5 11H14v4.5h1.5a1 1 0 0 0 1-1zM15.5 15.5c0 1.5-1.5 2-4 2',back:'M12 4l-6 6 6 6',
  more:'M4 10h.01M10 10h.01M16 10h.01',refresh:'M16 10a6 6 0 1 1-1.8-4.3M16 3v3.5h-3.5',close:'M5 5l10 10M15 5L5 15',lock:'M5 9h10v8H5zM7 9V6.5a3 3 0 0 1 6 0V9',
} as const;
export type IconName=keyof typeof PATHS;
/** Line icons of one 20 by 20 grid; the text next to an icon names it. */
export const icon=(name:IconName)=>`<svg class="icon" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="${name==='more'?3:1.6}" stroke-linejoin="round" stroke-linecap="round"><path d="${PATHS[name]}"/></svg>`;
