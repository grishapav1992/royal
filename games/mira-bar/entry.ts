import { mountGameHostRefresh, readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { MIRA_BAR } from '../../src/modules/GameModuleCatalog';
import { createMiraBarServices } from './wallet-binding';
import { mountMiraBar } from './mountMiraBar';
import './mira-bar.css';
import '../../src/ui/short-rules.css';

export const { gameId, apiVersion, rulesVersion, progressVersion } = MIRA_BAR;

export const mount: GameModuleV1['mount'] = (host, context) => {
  const runtime = readGameHost();
  const title = runtime.i18n.t(MIRA_BAR.title);
  context?.setTitle?.(title);
  if (runtime.manualStakes !== 1 || runtime.expansionClient.miraBarRules !== rulesVersion)
    return mountGameHostRefresh(host, title, runtime.i18n.language);
  const services = createMiraBarServices(runtime);
  void services.refresh();
  return mountMiraBar(host, { title, services, hostAudio: runtime.gameAudio });
};
