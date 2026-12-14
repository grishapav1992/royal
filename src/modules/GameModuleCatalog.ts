import { DRAGON_PATH_GAME, DRAGON_PATH_RULES_VERSION, DRAGON_PATH_TITLE } from '../shared/dragonPathProtocol.ts';
import { HEATWAVE_GAME, HW_RULES_VERSION } from '../shared/heatwaveMath.ts';
import { THUNDER_GAME, TH_RULES_VERSION } from '../shared/thunderHallMath.ts';
const HEATWAVE_TITLE = 'HEATWAVE';
import { MIRA_BAR_GAME, MB_RULES_VERSION } from '../shared/miraBarMath.ts';
const MIRA_BAR_TITLE = 'Бар Миры';

/** Independent client packages supported by this host release. */
export const STUDIO_GAME_MODULES = [
 { gameId: 'studio-wild-nudge', slug: 'wild-nudge', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-flooded-temple', slug: 'flooded-temple', apiVersion: 1, rulesVersion: 2, progressVersion: 2 },
 { gameId: 'studio-forest-heart', slug: 'forest-heart', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-caribbean-treasures', slug: 'caribbean-treasures', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-neopolis', slug: 'neopolis', apiVersion: 1, rulesVersion: 4, progressVersion: 4 },
 { gameId: 'studio-dracona', slug: 'dracona', apiVersion: 1, rulesVersion: 3, progressVersion: 2 },
 { gameId: 'studio-cosmic-escape', slug: 'cosmic-escape', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-caramel-carnival', slug: 'caramel-carnival', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-velvet-reign', slug: 'velvet-reign', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-last-convoy', slug: 'last-convoy', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-nitro-run', slug: 'nitro-run', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-afterglow', slug: 'girlhub', apiVersion: 1, rulesVersion: 2, progressVersion: 4 },
 { gameId: 'studio-meme-overload', slug: 'meme-overload', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
] as const;

export const CASINO_GAME_MODULES = [
 { gameId: 'original-jackie-chan', slug: 'jackie-chan', apiVersion: 1, rulesVersion: 1, progressVersion: 2 },
 { gameId: 'flag-battle', slug: 'flag-battle', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'original-cr-vs-leo', slug: 'cr-vs-leo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-crash', slug: 'last-exit', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-plinko', slug: 'royal-plinko', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-roulette', slug: 'royal-roulette', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-duel', slug: 'variant-duel', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-war', slug: 'variant-war', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-triple-poker', slug: 'variant-triple-poker', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-blackjack-target', slug: 'variant-blackjack-target', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
] as const;

export const ACTIVITY_GAME_MODULES = [
 { gameId: 'mortal-kombat', slug: 'mortal-kombat', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'hockey', slug: 'hockey', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'pool', slug: 'pool', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'chess', slug: 'chess', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
] as const;

export const PVP_GAME_MODULES=[
 {gameId:'durak',slug:'durak',apiVersion:1,rulesVersion:1,progressVersion:1},
 {gameId:'transfer-durak',slug:'transfer-durak',apiVersion:1,rulesVersion:1,progressVersion:1},
 {gameId:'crazy-eights',slug:'crazy-eights',apiVersion:1,rulesVersion:1,progressVersion:1},
 {gameId:'tsu-e-fa',slug:'tsu-e-fa',apiVersion:1,rulesVersion:4,progressVersion:1},
] as const;
export const DRAGON_PATH = { gameId: DRAGON_PATH_GAME, slug: 'panda-dragon', apiVersion: 1, rulesVersion: DRAGON_PATH_RULES_VERSION, progressVersion: 2, title: DRAGON_PATH_TITLE } as const;
// HEATWAVE: virtual-stake slot in the Royal collection, opened through the shared module loader.
export const HEATWAVE = { gameId: HEATWAVE_GAME, slug: 'heatwave', apiVersion: 1, rulesVersion: HW_RULES_VERSION, progressVersion: 1, title: HEATWAVE_TITLE } as const;
// «Бар Миры»: virtual-stake slot in the Royal collection, opened through the shared module loader.
export const MIRA_BAR = { gameId: MIRA_BAR_GAME, slug: 'mira-bar', apiVersion: 1, rulesVersion: MB_RULES_VERSION, progressVersion: 1, title: MIRA_BAR_TITLE } as const;
// «Чертог грома»: virtual-stake slot in the Royal collection, opened through the shared module loader.
export const THUNDER_HALL = { gameId: THUNDER_GAME, slug: 'thunder-hall', apiVersion: 1, rulesVersion: TH_RULES_VERSION, progressVersion: 1, title: 'Чертог грома' } as const;
export const GAME_MODULES = [...STUDIO_GAME_MODULES, ...CASINO_GAME_MODULES, ...ACTIVITY_GAME_MODULES, ...PVP_GAME_MODULES, DRAGON_PATH, HEATWAVE, MIRA_BAR, THUNDER_HALL] as const;

export type IndependentGameId = typeof GAME_MODULES[number]['gameId'];
export interface GameModuleContract {
 readonly gameId: IndependentGameId;
 readonly slug: string;
 readonly apiVersion: 1;
 readonly rulesVersion: number;
 readonly progressVersion: number;
}
export const GAME_MODULE_CATALOG = Object.freeze(Object.fromEntries(
 GAME_MODULES.map(contract => [contract.gameId, Object.freeze(contract)]),
)) as Readonly<Record<IndependentGameId, GameModuleContract>>;

export function gameModuleContract(gameId: string): GameModuleContract | undefined {
 return Object.hasOwn(GAME_MODULE_CATALOG, gameId) ? GAME_MODULE_CATALOG[gameId as IndependentGameId] : undefined;
}
