import { CosmicEscapeUI } from './CosmicEscapeUI';
import { mountGameHostRefresh, readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import '../../src/ui/studio-games.css';
import { StudioSlotUI } from '../../src/ui/StudioSlotUI';
import { LuelonGameRouter } from '../../src/ui/LuelonGameRouter';
export const gameId = 'studio-cosmic-escape';
export const apiVersion = 1;
export const rulesVersion = 2;
export const progressVersion = 1;

/** The host waits for the game stylesheet, so an import there kept the game closed while Google Fonts was slow or blocked. */
const FONTS = 'https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Unbounded:wght@500;700&display=swap';
function loadFonts() {
 if (document.head.querySelector('link[data-cosmic-fonts]')) return;
 const link = document.createElement('link');
 link.rel = 'stylesheet'; link.href = FONTS; link.dataset.cosmicFonts = 'true';
 link.onerror = () => link.remove();
 document.head.append(link);
}

export const mount: GameModuleV1['mount'] = host => {
 const runtime = readGameHost();
 if (runtime.cosmicStakeLimit !== 1) return mountGameHostRefresh(host, 'Cosmic Escape', runtime.i18n.language);
 loadFonts();
 return new LuelonGameRouter(host, gameId, body => new StudioSlotUI(body, gameId), body => new CosmicEscapeUI(body));
};

import '../../src/ui/active-game-viewport.css';
