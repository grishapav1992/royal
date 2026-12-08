// «Бар Миры»: module identity for the server round. The game is unpublished
// (isUnpublishedArcadeGame) and the host never opens it; the playable client is a
// later stage. Until then the entry only shows the host refresh notice.
import { mountGameHostRefresh, readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { MIRA_BAR } from '../../src/modules/GameModuleCatalog';

export const { gameId, apiVersion, rulesVersion, progressVersion } = MIRA_BAR;

export const mount: GameModuleV1['mount'] = (host, context) => {
  const runtime = readGameHost();
  const title = runtime.i18n.t(MIRA_BAR.title);
  context?.setTitle?.(title);
  return mountGameHostRefresh(host, title, runtime.i18n.language);
};
