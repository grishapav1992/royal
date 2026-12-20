import { CaramelCarnivalUI } from './CaramelCarnivalUI';
import { mountGameHostRefresh, readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import '../../src/ui/studio-games.css';
import { CascadeSlotUI } from '../../src/ui/CascadeSlotUI';
import { LuelonGameRouter } from '../../src/ui/LuelonGameRouter';
export const gameId = 'studio-caramel-carnival';
export const apiVersion = 1;
export const rulesVersion = 2;
export const progressVersion = 1;

/** The host waits for the game stylesheet, so an import there kept the game closed while Google Fonts was slow or blocked. */
const FONTS = 'https://fonts.googleapis.com/css2?family=Onest:wght@500;600;700;800;900&family=Shrikhand&display=swap';
function loadFonts() {
 if (document.head.querySelector('link[data-caramel-fonts]')) return;
 const link = document.createElement('link');
 link.rel = 'stylesheet'; link.href = FONTS; link.dataset.caramelFonts = 'true';
 link.onerror = () => link.remove();
 document.head.append(link);
}

export const mount: GameModuleV1['mount'] = host => {
 const runtime = readGameHost();
 if (runtime.caramelStakeLimit !== 1) return mountGameHostRefresh(host, 'Caramel Carnival', runtime.i18n.language);
 loadFonts();
 return new LuelonGameRouter(host, gameId, body => new CascadeSlotUI(body, gameId), body => new CaramelCarnivalUI(body));
};

import '../../src/ui/active-game-viewport.css';
