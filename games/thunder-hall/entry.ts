import { mountGameHostRefresh, readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { THUNDER_HALL } from '../../src/modules/GameModuleCatalog';
import { createThunderServices } from './wallet-binding';
import { mountThunderHall } from './mountThunderHall';
import './thunder-hall.css';
import '../../src/ui/short-rules.css';

export const { gameId, apiVersion, rulesVersion, progressVersion } = THUNDER_HALL;

export const mount: GameModuleV1['mount'] = (host, context) => {
  const runtime = readGameHost();
  const title = runtime.i18n.t(THUNDER_HALL.title);
  context?.setTitle?.(title);
  // An older host without the shared editable stakes or these rules gets the refresh notice and never a paid start.
  if (runtime.manualStakes !== 1 || runtime.expansionClient.thunderRules !== rulesVersion)
    return mountGameHostRefresh(host, title, runtime.i18n.language);
  const services = createThunderServices(runtime);
  void services.refresh();
  return mountThunderHall(host, { title, services, hostAudio: runtime.gameAudio });
};
