import { AfterglowUI } from './AfterglowUI';
import { readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import '../../src/ui/studio-games.css';
export const gameId = 'studio-afterglow';
export const apiVersion = 1;
export const rulesVersion = 2;
export const progressVersion = 4;

/** The host waits for the game stylesheet, so an import there kept the game closed while Google Fonts was slow or blocked. */
const FONTS = 'https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Unbounded:wght@600;800&display=swap';
function loadFonts() {
 if (document.head.querySelector('link[data-girlhub-fonts]')) return;
 const link = document.createElement('link');
 link.rel = 'stylesheet'; link.href = FONTS; link.dataset.girlhubFonts = 'true';
 link.onerror = () => link.remove();
 document.head.append(link);
}

export const mount: GameModuleV1['mount'] = host => {
 readGameHost();
 loadFonts();
 return new AfterglowUI(host);
};

import '../../src/ui/active-game-viewport.css';
