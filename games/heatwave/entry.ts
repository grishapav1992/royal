import { mountGameHostRefresh, readGameHost, type GameModuleV1 } from '../../src/modules/GameHostContract';
import { HEATWAVE } from '../../src/modules/GameModuleCatalog';
import { createHeatwaveServices } from './wallet-binding';
import { mountHeatwave } from './mountHeatwave';
import './heatwave.css';
import '../../src/ui/short-rules.css';

export const { gameId, apiVersion, rulesVersion, progressVersion } = HEATWAVE;

export const mount: GameModuleV1['mount'] = (host, context) => {
  const runtime = readGameHost();
  const title = runtime.i18n.t(HEATWAVE.title);
  context?.setTitle?.(title);
  if (runtime.manualStakes !== 1 || runtime.expansionClient.heatwaveRules !== rulesVersion)
    return mountGameHostRefresh(host, title, runtime.i18n.language);
  const services = createHeatwaveServices(runtime);
  void services.refresh();
  return mountHeatwave(host, { title, services, hostAudio: runtime.gameAudio });
};
