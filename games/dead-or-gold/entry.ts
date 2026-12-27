import { readGameHost, mountGameHostRefresh, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { DEAD_OR_GOLD } from '../../src/modules/GameModuleCatalog';
import { createServices } from './wallet-binding';
import { mountDeadOrGold } from './mountDeadOrGold';
import './dead-or-gold.css';

export const { gameId, apiVersion, rulesVersion, progressVersion } = DEAD_OR_GOLD;
export const mount: GameModuleV1['mount'] = (host, context) => {
  const runtime = readGameHost();
  context?.setTitle?.(DEAD_OR_GOLD.title);
  if (runtime.manualStakes !== 1 || runtime.expansionClient.deadOrGoldRules !== rulesVersion)
    return mountGameHostRefresh(host, DEAD_OR_GOLD.title, runtime.i18n.language);
  const services = createServices(runtime);
  void services.refresh();
  return mountDeadOrGold(host, services, runtime.gameAudio, runtime.i18n.language);
};
