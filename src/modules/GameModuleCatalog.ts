import { DRAGON_PATH_GAME, DRAGON_PATH_RULES_VERSION, DRAGON_PATH_TITLE } from '../shared/dragonPathProtocol.ts';
import { HEATWAVE_GAME, HW_RULES_VERSION } from '../shared/heatwaveMath.ts';
import { DEAD_OR_GOLD_GAME, DG_RULES_VERSION } from '../shared/deadOrGoldMath.ts';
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
 { gameId: 'studio-orbit', slug: 'orbit', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-velvet-reign', slug: 'velvet-reign', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-deep-current', slug: 'deep-current', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-ember-vault', slug: 'ember-vault', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-lumen-grove', slug: 'lumen-grove', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-neon-crown', slug: 'neon-crown', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-sky-lanterns', slug: 'sky-lanterns', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-stormforge-duel', slug: 'stormforge-duel', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-copperline-express', slug: 'copperline-express', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-saffron-cipher', slug: 'saffron-cipher', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-prism-atelier', slug: 'prism-atelier', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-midnight-market', slug: 'midnight-market', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-pulse-district', slug: 'pulse-district', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-rivet-rally', slug: 'rivet-rally', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-petal-parlor', slug: 'petal-parlor', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-frostline-courier', slug: 'frostline-courier', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-beacon-bay', slug: 'beacon-bay', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-sunbird-trails', slug: 'sunbird-trails', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-gale-riders', slug: 'gale-riders', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-dune-hopper', slug: 'dune-hopper', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-canopy-crossing', slug: 'canopy-crossing', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-aurora-lift', slug: 'aurora-lift', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-tidal-relay', slug: 'tidal-relay', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-mosaic-muse', slug: 'mosaic-muse', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-obsidian-drop', slug: 'obsidian-drop', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-signal-fox', slug: 'signal-fox', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-saffron-spin', slug: 'saffron-spin', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-fossil-trail', slug: 'fossil-trail', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-blazing-orchard', slug: 'blazing-orchard', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-jade-koi', slug: 'jade-koi', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-moonlit-mint', slug: 'moonlit-mint', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-starfall-oracle', slug: 'starfall-oracle', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-lucky-spotlight', slug: 'lucky-spotlight', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'studio-last-convoy', slug: 'last-convoy', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-nitro-run', slug: 'nitro-run', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'studio-afterglow', slug: 'girlhub', apiVersion: 1, rulesVersion: 2, progressVersion: 4 },
 { gameId: 'studio-meme-overload', slug: 'meme-overload', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
] as const;

export const CASINO_GAME_MODULES = [
 { gameId: 'flag-tote', slug: 'flag-tote', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'original-jackie-chan', slug: 'jackie-chan', apiVersion: 1, rulesVersion: 1, progressVersion: 2 },
 { gameId: 'flag-battle', slug: 'flag-battle', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'original-cr-vs-leo', slug: 'cr-vs-leo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-crash', slug: 'last-exit', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-wheel', slug: 'royal-wheel', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-flight', slug: 'royal-flight', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-dice', slug: 'royal-dice', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-plinko', slug: 'royal-plinko', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-limbo', slug: 'royal-limbo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-keno', slug: 'royal-keno', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-mines', slug: 'royal-mines', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-coins', slug: 'royal-coins', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-fruits', slug: 'royal-fruits', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'royal-roulette', slug: 'royal-roulette', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-blackjack', slug: 'github-blackjack', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-poker', slug: 'github-poker', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-video-poker', slug: 'github-video-poker', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-baccarat', slug: 'github-baccarat', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-craps', slug: 'github-craps', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-hilo', slug: 'github-hilo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-diamonds', slug: 'github-diamonds', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-three-card', slug: 'github-three-card', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-caribbean', slug: 'github-caribbean', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-let-it-ride', slug: 'github-let-it-ride', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-ultimate', slug: 'github-ultimate', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-war', slug: 'github-war', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-red-dog', slug: 'github-red-dog', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-pai-gow', slug: 'github-pai-gow', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'github-dragon-tiger', slug: 'github-dragon-tiger', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-deuces', slug: 'github-deuces', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-sic-bo', slug: 'github-sic-bo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-mississippi', slug: 'github-mississippi', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-four-card', slug: 'github-four-card', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-crazy-four', slug: 'github-crazy-four', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'github-flush', slug: 'github-flush', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-holdem-bonus', slug: 'github-holdem-bonus', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'github-oasis', slug: 'github-oasis', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-russian', slug: 'github-russian', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-caribbean-draw', slug: 'github-caribbean-draw', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-spanish', slug: 'github-spanish', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-exposure', slug: 'github-exposure', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-switch', slug: 'github-switch', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'github-free-bet', slug: 'github-free-bet', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'github-rummy', slug: 'github-rummy', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'github-andar-bahar', slug: 'github-andar-bahar', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-dice', slug: 'variant-dice', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-plinko', slug: 'variant-plinko', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-limbo', slug: 'variant-limbo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-mines', slug: 'variant-mines', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-sic-bo', slug: 'variant-sic-bo', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-diamonds', slug: 'variant-diamonds', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-keno', slug: 'variant-keno', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-color', slug: 'variant-color', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-keys', slug: 'variant-keys', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-fruits', slug: 'variant-fruits', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-duel', slug: 'variant-duel', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-war', slug: 'variant-war', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-target-plinko', slug: 'variant-target-plinko', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-triple-poker', slug: 'variant-triple-poker', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-blackjack-target', slug: 'variant-blackjack-target', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-gem-collection', slug: 'variant-gem-collection', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-double-mines', slug: 'variant-double-mines', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'variant-dice-streak', slug: 'variant-dice-streak', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
] as const;

export const ACTIVITY_GAME_MODULES = [
 { gameId: 'mortal-kombat', slug: 'mortal-kombat', apiVersion: 1, rulesVersion: 2, progressVersion: 1 },
 { gameId: 'hockey', slug: 'hockey', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'pool', slug: 'pool', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'chess', slug: 'chess', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'piano', slug: 'piano', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
] as const;

export const ARCADE_GAME_MODULES = [
 { gameId: 'breaker', slug: 'breaker', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'orbit', slug: 'arcade-orbit', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'drift', slug: 'drift', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'pixel', slug: 'pixel', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
] as const;

export const PROVIDER_GAME_MODULES = [
 { gameId: 'luelon', slug: 'luelon', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
 { gameId: 'casinoapipro', slug: 'casinoapipro', apiVersion: 1, rulesVersion: 1, progressVersion: 1 },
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
export const DEAD_OR_GOLD = { gameId: DEAD_OR_GOLD_GAME, slug: 'dead-or-gold', apiVersion: 1, rulesVersion: DG_RULES_VERSION, progressVersion: 1, title: 'DEAD OR GOLD' } as const;
export const GAME_MODULES = [...STUDIO_GAME_MODULES, ...CASINO_GAME_MODULES, ...ACTIVITY_GAME_MODULES, ...ARCADE_GAME_MODULES, ...PROVIDER_GAME_MODULES,...PVP_GAME_MODULES, DRAGON_PATH, HEATWAVE, MIRA_BAR, THUNDER_HALL, DEAD_OR_GOLD] as const;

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
