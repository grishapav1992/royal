import '../../src/style.css';
import '../../src/paper-theme.css';
import '../../src/own-cabinets.css';
import { GameViewport } from '../../src/ui/GameViewport';
import { CardDealerStage } from '../../src/ui/CardDealerStage';
import { IndependentGameUI } from '../../src/modules/IndependentGameUI';
import { installGameHost } from '../../src/modules/GameHostRuntime';
import { gameModuleContract } from '../../src/modules/GameModuleCatalog';
import { ROYAL_PLATFORM_GAMES } from '../../src/shared/arcadeCatalog';
import { ACTIVE_CARD_GAME_IDS } from '../../src/shared/cardTables';
import { demoWallet } from '../../src/wallet/WalletClient';
import { expansionClient } from '../../src/wallet/ExpansionClient';
import { casinoClients } from '../../src/wallet/CasinoClient';
import { CABINETS } from '../../src/shared/cabinets';
import { isCardGame } from '../../src/shared/cardTables';

const dialog = document.querySelector<HTMLDialogElement>('#mini-dialog')!;
const host = document.querySelector<HTMLElement>('#mini-game')!;
const dealerHost = document.querySelector<HTMLElement>('#card-dealer-stage')!;
new GameViewport(dialog);
const dimensions = new URL(location.href).searchParams;
const width = Number(dimensions.get('width')), height = Number(dimensions.get('height'));
if (width >= 300 && width <= 1900 && height >= 540 && height <= 1300) {
  dialog.style.width = width + 'px'; dialog.style.height = height + 'px';
}
let game: { destroy(): void } | undefined, dealer: CardDealerStage | undefined;
dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
const account = new URL(location.href).searchParams.get('account') ?? 'window-preview';
demoWallet.setAccount(account); expansionClient.setAccount(account);
for (const client of Object.values(casinoClients)) client.setAccount(account);
installGameHost();
const games = [...ROYAL_PLATFORM_GAMES, ...ACTIVE_CARD_GAME_IDS];
function mount(id: string) {
  game?.destroy(); dealer?.destroy(); host.replaceChildren(); dealerHost.replaceChildren();
  dialog.classList.toggle('card-table-mode', isCardGame(id)); dialog.dataset.game = id;
  document.querySelector('#mini-title')!.textContent = CABINETS.find(c => c.id === id)?.name ?? id;
  dealerHost.hidden = !isCardGame(id);
  if (isCardGame(id)) dealer = new CardDealerStage(dealerHost, id, host);
  const contract = gameModuleContract(id);
  if (!contract) throw Error('Game unavailable');
  game = new IndependentGameUI(host, contract.gameId);
  if (!dialog.open) dialog.showModal();
}
(window as any).windowPreview = { games, mount, demoWallet, expansionClient, casinoClients };
mount(new URL(location.href).searchParams.get('game') ?? 'royal-plinko');
