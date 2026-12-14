import { isStudioGame, STUDIO_INFO } from '../shared/studioGames';
import previews from '../game/startupPreviews.json';
import { STUDIO_ART } from './StudioArtwork';
import starSpinCover from '../../games/wild-nudge/assets/catalog-cover.webp';

const covers: Record<string, string> = {
  'studio-wild-nudge':starSpinCover,
  'studio-forest-heart':'/assets/forest-heart/v1/catalog.webp',
  'royal-roulette':'/assets/royal-roulette/cover.svg',
  'studio-neopolis':'/assets/neopolis/cover-cabinet-v2.webp',
  'studio-cosmic-escape':'/assets/cosmic-guardians/v1/background.webp',
  'studio-caramel-carnival':'/assets/caramel-rebuild/v1/background.webp',
  'studio-velvet-reign':'/assets/velvet-rebuild/v1/background.webp',
  'studio-last-convoy':'/assets/last-convoy/v1/background.webp',
  'studio-nitro-run':'/assets/nitro-run/v1/background.webp',
  'studio-afterglow':'/assets/afterglow/v1/background-studio-v3.webp',
  'studio-meme-overload':'/assets/meme-overload/v1/desktop.svg',
  'github-crash':'/assets/last-exit/v1/highway.webp',
};
Object.assign(covers, previews.cabinets, previews.catalog);
export function royalGameArtwork(id: string): string {
  if(id==='studio-wild-nudge')return starSpinCover;
  return covers[id] ?? (isStudioGame(id) ? STUDIO_ART[STUDIO_INFO[id].theme] : '');
}
