import type { PvpGameId } from '../shared/pvp';
import { formatNileUnits } from '../shared/nileWallet';

/** A stake as money: 0,10 instead of 0,1. */
export const stakeText = (units: string) => formatNileUnits(units).replace(/[.,]\d$/, '$&0');

const line = 'stroke="#342f2a" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"';
const svg = (body: string) => `<svg viewBox="0 0 48 48" aria-hidden="true">${body}</svg>`;
const cards = svg(`<rect x="8" y="9" width="20" height="29" rx="3" transform="rotate(-10 18 24)" fill="#fff" ${line}/><rect x="20" y="10" width="20" height="29" rx="3" transform="rotate(9 30 25)" fill="#fff" ${line}/><path d="M30 31c-4-4-6-6-5-9 1-2 4-2 5.5.5 1.5-2.5 5-2 5.5.5.5 3-2 5-6 8z" fill="#c8452f"/>`);
/** Drawn signs of the games two players can start from the hall. */
export const PVP_ICONS: Record<PvpGameId | 'cards', string> = {
  'tsu-e-fa': svg(`<path d="M15 5 27 29M33 5 21 29" ${line} style="stroke-width:5" fill="none"/><path d="M15 5 27 29M33 5 21 29" stroke="#cfd8d5" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="36" r="6.5" fill="none" stroke="#c8452f" stroke-width="5"/><circle cx="33" cy="36" r="6.5" fill="none" stroke="#c8452f" stroke-width="5"/>`),
  chess: svg(`<circle cx="24" cy="13" r="7.5" fill="#fff" ${line}/><path d="M18.5 21.5h11l-2 6c0 6 2.5 9.5 7 13h-21c4.5-3.5 7-7 7-13z" fill="#fff" ${line}/><path d="M11 43h26" ${line} style="stroke-width:4"/>`),
  pool: svg(`<circle cx="24" cy="24" r="19" fill="#2c2a33" ${line}/><circle cx="24" cy="20" r="9" fill="#fff"/><circle cx="24" cy="16.7" r="2.7" fill="none" stroke="#2c2a33" stroke-width="2"/><circle cx="24" cy="22.7" r="3.3" fill="none" stroke="#2c2a33" stroke-width="2"/>`),
  hockey: svg(`<ellipse cx="20" cy="30" rx="15" ry="9" fill="#d5503a" ${line}/><path d="M13 27v-9a7 5 0 0 1 14 0v9" fill="#ef7a5f" ${line}/><ellipse cx="39" cy="38" rx="7" ry="4" fill="#53b8c9" ${line}/>`),
  durak: cards, 'transfer-durak': cards, 'crazy-eights': cards, cards,
};
export const CLOSE_ICON = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3 3l12 12M15 3 3 15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
export const BACK_ICON = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M11.5 3 5.5 9l6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
