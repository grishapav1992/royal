import { installPlayerRecoverySettings } from './ui/PlayerRecoverySettings';
import { FlagToteAnnouncement } from './ui/FlagToteAnnouncement';
import './i18n/paymentMethodsEn';
import { IndependentGameUI } from './modules/IndependentGameUI';
import { prepareGameModule } from './modules/GameModulePreparation';
import { gameModuleContract, MIRA_BAR } from './modules/GameModuleCatalog';
import { installLanguageSwitcher, t as translateText, tr } from './i18n/index';
import { GAME_REACTION_EVENT } from './ui/gameReactions';
import { GameViewport } from './ui/GameViewport';
import { followGameLabels } from './ui/GameMoneyLabels';
import { demoWallet } from './wallet/WalletClient';
import { RoyalPlatformCatalog, platformGameCabinet, type PlatformChoice } from './ui/RoyalPlatformCatalog';
import { CardTablesCatalog } from './ui/CardTablesCatalog';
import { CardDealerStage } from './ui/CardDealerStage';
import { ViceDealerStage } from './ui/ViceDealerStage';
import { isCardGame, dealerForGame } from './shared/cardTables';
import './ui/floor-navigation.css';
import { ElevatorUI } from './ui/ElevatorUI';
import { HolidayChestUI } from './ui/HolidayChestUI';
import { isStudioGame } from './shared/studioGames';
import { isVariantGame } from './shared/casinoVariants';
import { collectionGames, isRetiredArcadeGame } from './shared/arcadeCatalog';
import { RetiredArcadeRounds, RetiredArcadeRoundGuard, ownsRetiredArcadeRound, retiredGameName, type RetiredArcadeRound } from './ui/RetiredArcadeRounds';
import { isExpansionGame, EXPANSION_NAMES } from './shared/casinoExpansion';
import { isSessionGame } from './shared/casinoSessions';
import { ClubMap } from './ui/ClubMap';
import { DemoWalletUI } from './ui/DemoWalletUI';
import { ClubFineUI } from './ui/ClubFineUI';
import { SupportChat } from './ui/SupportChat';
import { CryptoWalletUI } from './ui/CryptoWalletUI';
import { MiraChat } from './ui/MiraChat';
import { isGithubGame } from './shared/githubGames';
import './demo-preview.css';
import { gameAudio } from './game/GameAudio';
import type Phaser from 'phaser';
import { ProgressionUI } from './ui/ProgressionUI';
import { CABINETS, GAME_CABINETS, cabinetHall, cabinetsInHall, type Cabinet } from './shared/cabinets';
import { ClubHost } from './ClubHost';
import { installModeSwitcher, type EntryMode } from './ui/EntryModes';
import './style.css';
import './paper-theme.css';
import './own-cabinets.css';
import './mira-dialog.css';
import './ui/compact-header.css';
import './ui/casino-lobby.css';
import { DRINKS, HALLS, hallLinks, isExteriorHall, isCasinoFloor, activityHall, type HallId } from './shared/world';
import type { BreakerStatus } from './game/breaker';
import { SocialUI } from './ui/SocialUI';
import { CatUI } from './ui/CatUI';
import { RoomLayout } from './ui/RoomLayout';
import { isPortraitClub, portraitPhone } from './ui/PortraitClub';
import { ClubNotice, orOfferReload, reloadPage, watchGraphics } from './ui/ClubLoading';
import { pageTurn } from './game/inTurns';
export async function startRoyal(initialMode: EntryMode) {
let mode = initialMode;
const offline = new URL(location.href).searchParams.get('offline') === '1';
let social: SocialUI | undefined;
const room = new ClubHost();
room.presentation = initialMode;
let worldGame: Phaser.Game | undefined;
let worldPromise: Promise<void> | undefined;

const icons = {
  crown: '<path d="m3 7 5 4 4-7 4 7 5-4-2 12H5L3 7Z"/><path d="M6 22h12"/>',
  game: '<path d="M8 7h8c3 0 4 3 5 8s-2 6-5 2H8c-3 4-6 3-5-2s2-8 5-8Z"/><path d="M7 10v5m-2-2h4m7-2h.01m2 3h.01"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 2-3 2-3 5m0 3h.01"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
};
const icon = (name: keyof typeof icons, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const catalogCabinets = cabinetsInHall('arcade');
const hallGameCount = (hall: HallId) => hall === 'arcade' ? collectionGames('royal').length : cabinetsInHall(hall).length + (hall === 'tables'||hall==='github' ? 3 : 0);
const cabinetCards = (cabinets: Cabinet[]) => cabinets.map(cabinet => {
  const index = catalogCabinets.indexOf(cabinet);
  return tr`<button id="${'cabinet-' + cabinet.id}" class="cabinet-card" data-cabinet="${cabinet.id}" data-hall="${cabinetHall(cabinet)}" aria-label="${tr`Подойти к автомату ${cabinet.name}`}"><div class="cabinet-art art-${index}" id="art-${index}"></div><div class="cabinet-copy">${cabinet.demo ? translateText('<span class="card-kicker">ДЕМО</span>') : ''}<strong>${cabinet.name}</strong><small>${cabinet.subtitle}</small></div>${icon('arrow', 'card-arrow')}</button>`;
}).join('');
const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = tr`
  <header class="header">
    <a class="brand" href="/" aria-label="Рояль, игровой зал"><span class="brand-mark">${icon('crown')}</span><span>РОЯЛЬ<small>ARCADE SOCIAL CLUB</small></span></a>
    <div class="header-center">${icon('game')}<span>Игровой зал</span></div>
    <div class="header-actions">
      <div class="header-wallets"></div>
      <div class="room-tools"><span class="local-label"><i></i>${translateText(offline ? 'Локальная игра' : 'Вход в зал')}</span><button class="icon-button" id="help" aria-label="Как играть" title="Как играть">${icon('help')}</button><button class="icon-button" id="fullscreen" aria-label="Полный экран" title="Полный экран">${icon('expand')}</button></div>
      <button type="button" class="profile-toggle" popovertarget="profile-menu" aria-label="Профиль и настройки" title="Профиль и настройки"><span class="avatar">${icon('person')}</span><span class="profile-toggle-name" aria-hidden="true">Гость</span><svg class="profile-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
    </div>
    <div class="profile" id="profile-menu" popover><div class="profile-summary"><span class="avatar">${icon('person')}</span><span class="profile-name">Гость<small>Приятно познакомиться</small></span></div><div class="profile-header-items"></div><span class="demo-badge">ДЕМО</span></div>
  </header>
  <main>
    <div class="workspace">
      <section class="room-panel" aria-label="Игровой зал">
        <div class="room-toolbar"><h1>Казино и бар <span>01</span></h1><nav id="floor-links" class="floor-links" aria-label="Лестницы между этажами"></nav></div>
        <div class="room-overlay"><span class="room-intoxication" id="room-intoxication" role="status" hidden></span><span class="npc-count"></span></div>
        <div id="game" tabindex="0" role="application" aria-label="Игровой зал. Передвижение стрелками или WASD, Shift для ускорения. Подойдите к столу или автомату и нажмите E."><div class="loading" id="loading">Открываем клуб<span></span></div></div>
        <div id="interaction" class="interaction" hidden><div><span class="eyebrow" id="machine-kind">ИГРОВОЙ АВТОМАТ</span><strong id="machine-name"></strong></div><button id="interact" class="primary-button"><kbd>E</kbd><span id="interact-label">Играть</span>${icon('arrow')}</button></div>
        <div class="lounge-controls"><button id="visit-bar">Мини-бар</button><button id="stand-up" hidden>Встать</button></div>
      </section>
      <section class="casino-panel" aria-label="Каталог казино" hidden><div id="casino-catalog"></div></section>
      <aside class="sidebar">
        <div class="sidebar-heading"><h2>Во что сыграем?</h2><span>${String(hallGameCount('arcade')).padStart(2, '0')}</span></div>
        <section id="card-tables-catalog" aria-label="Карточные столы и крупье" hidden></section>
        ${(['royal'] as const).map(collection=>`<section class="arcade-catalog-group" data-arcade-catalog data-cabinet-collection="${collection}" aria-label="${collection}"><h3>${translateText({royal:'Автоматы Royal',github:'Автоматы GitHub'}[collection])}</h3><p>${translateText('В каждом автомате доступен каталог своей коллекции.')}</p><div class="cabinet-list">${cabinetCards(catalogCabinets.filter(c=>c.collection===collection))}</div></section>`).join('')}
        <section data-arcade-catalog><div id="retired-arcade-rounds" hidden></div></section>
        <div class="player-card"><span class="player-portrait" id="player-portrait"></span><div><strong>Это ты</strong><small>Исследователь клуба</small></div><span class="player-dot"></span></div>
      </aside>
    </div>
    <footer class="footer room-dock"><nav class="panel-tabs" aria-label="Панели зала"></nav><button id="panel-close" type="button" hidden>Закрыть панель ×</button><span class="dock-hint">WASD · Shift: бег · Пробел: прыжок · Shift + C: подкат</span><button id="room-overview" type="button" aria-pressed="false">Весь этаж</button></footer>
  </main>
  <dialog id="help-dialog" class="help-dialog"><button class="dialog-close icon-button" data-close aria-label="Закрыть">${icon('close')}</button><h2>Как играть</h2><div class="help-steps"><p><span>01</span>WASD или стрелки: идти. Shift: бежать. Нажатие на пол: бежать к точке. Пробел: прыжок через автоматы и мебель. Shift + C: подкат под столами.</p><p><span>02</span>Нажми на автомат, стол или его карточку, чтобы подойти. Рядом нажми E, чтобы играть.</p><p><span>03</span>Первый этаж: автоматы и казино-игры. Второй этаж: шахматы, бильярд и аэрохоккей. Третий этаж: карточные столы с крупье. Поднимайся по светящимся лестницам или нажимай кнопки этажей наверху. Лифт рядом с лестницей позволяет сразу выбрать любой этаж. Кнопка «Игры» открывает список текущего этажа.</p></div><button class="primary-button" data-close>Понятно ${icon('game')}</button></dialog>
  <dialog id="mini-dialog" class="mini-dialog" aria-labelledby="mini-title"><div class="mini-top"><div><span class="eyebrow">ROYAL ORIGINALS / 01</span><h2 id="mini-title">Neon Breaker</h2></div><button type="button" id="studio-game-list" hidden>Все игры</button><button class="icon-button" data-close aria-label="Вернуться в зал">${icon('close')}</button></div><div class="mini-stats"><span>ОЧКИ <strong id="score">0000</strong></span><span>РЕКОРД <strong id="best">0000</strong></span><span>ЖИЗНИ <strong id="lives">● ● ●</strong></span></div><div class="mini-stage"><div id="card-dealer-stage" hidden></div><div id="mini-game"></div><div id="mini-message" class="mini-message"><h3 id="mini-message-title">Разбей все блоки</h3><p id="mini-message-copy">Лови мяч платформой. У тебя три жизни.</p><button class="primary-button" id="start-game">Начать игру</button></div></div><div class="demo-footer" hidden><span>Кредиты Luelon · Отдельно от кошелька клуба · Баланс сбрасывается при открытии</span><button type="button" class="text-button" id="retry-demo">Перезагрузить игру</button></div><div class="mini-bottom"><span>Мышь, палец или ← →</span><button class="text-button" data-close>Вернуться в зал <kbd>Esc</kbd></button></div></dialog>
  <dialog id="bar-dialog" class="bar-dialog"><button class="dialog-close icon-button" data-close aria-label="Вернуться в зал">×</button><span class="eyebrow">MIRA’S BAR</span><h2>Сделаем паузу?</h2><p>Угощение за счёт клуба.</p><div class="drink-list">${DRINKS.map(d=>`<button data-drink="${d.id}" style="--drink-color:${d.color}"><span class="drink-glass" aria-hidden="true">▰</span><span><strong>${d.name}</strong><small>${d.description}</small></span><span>↗</span></button>`).join('')}</div></dialog>
  <div id="toast" class="toast" role="status" hidden></div>
`;
installLanguageSwitcher(document.querySelector<HTMLElement>('.profile')!);
const profileMenu = document.querySelector<HTMLElement>('#profile-menu')!;
// The header button repeats the player name that account code writes into the menu.
const profileName = profileMenu.querySelector<HTMLElement>('.profile-name')!;
const toggleName = document.querySelector<HTMLElement>('.profile-toggle-name')!;
const syncToggleName = () => { toggleName.textContent = profileName.firstChild?.textContent?.trim() || ''; };
new MutationObserver(syncToggleName).observe(profileName, { childList: true, characterData: true, subtree: true });
syncToggleName();
// Phones keep one header row: wallets and room tools move into the player menu and back.
const phoneHeader = window.matchMedia('(max-width:600px), (pointer:coarse) and (orientation:landscape) and (max-height:599px)');
const headerActions = document.querySelector<HTMLElement>('.header-actions')!;
const headerWallets = document.querySelector<HTMLElement>('.header-wallets')!;
const roomTools = document.querySelector<HTMLElement>('.room-tools')!;
const placeHeaderItems = () => {
  if (phoneHeader.matches || isPortraitClub()) profileMenu.querySelector('.profile-header-items')!.append(headerWallets, roomTools);
  else headerActions.prepend(headerWallets, roomTools);
};
phoneHeader.addEventListener('change', placeHeaderItems);
portraitPhone.addEventListener('change', placeHeaderItems);
placeHeaderItems();
profileMenu.addEventListener('click', event => {
  if ((event.target as Element).closest('button') && profileMenu.matches(':popover-open')) profileMenu.hidePopover();
});
gameAudio.install();gameAudio.addSettingsButton(document.querySelector<HTMLElement>('.mini-top')!);
const layout=new RoomLayout();
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const miniDialog = $<HTMLDialogElement>('#mini-dialog');
new GameViewport(miniDialog);
followGameLabels(demoWallet, ['.mini-top', '#card-dealer-stage', '#mini-game', '.mini-bottom'].map(selector => miniDialog.querySelector(selector)!));
const helpDialog = $<HTMLDialogElement>('#help-dialog');
const barDialog = $<HTMLDialogElement>('#bar-dialog');
let mini: IndependentGameUI | undefined;
let cardDealerStage: CardDealerStage | undefined;
let viceDealerStage: ViceDealerStage | undefined;
let retiredRoundGuard: RetiredArcadeRoundGuard | undefined;
let activeGameId = 'breaker';
const descriptions: Record<string,{goal:string;controls:string}> = { breaker:{goal:translateText('Разбей все блоки'),controls:translateText('Лови мяч платформой. Мышь, палец или стрелки.')}, orbit:{goal:translateText('Защити орбиту'),controls:translateText('Сбей 20 кораблей. Стрельба автоматическая, движение мышью, пальцем или ← →.')}, drift:{goal:translateText('Ночная тысяча'),controls:translateText('Проедь 1000 м, обходи машины и собирай монеты. ← → или касание полосы.')}, pixel:{goal:translateText('Кристаллы ждут'),controls:translateText('Собери 5 кристаллов и найди выход за 75 секунд. Стрелки или касание клетки.')} };
let best = 0; try { best = Number(localStorage.getItem('royal-breaker-best')) || 0; } catch { /* Storage can be unavailable in private contexts. */ }
let openVersion = 0;
let toastTimer: ReturnType<typeof setTimeout>;
function toast(message: string) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, 3400); }
let openingCabinet = false;
function prepareCabinet(id:string) {
  const contract=gameModuleContract(id);
  if(!contract)return;
  room.deferDecorations();void prepareGameModule(contract.gameId);
}
let platformCabinet: Cabinet | undefined;
let platformSelection: RoyalPlatformCatalog | undefined;
let selectedPlatformGame: PlatformChoice | undefined;
function clearPlatformView() {
  openVersion++;
  mini?.destroy(); mini = undefined;
  platformSelection?.destroy(); platformSelection = undefined;
  $('#mini-game').replaceChildren();
}
function showPlatformCatalog() {
  if (mode === 'casino') { miniDialog.close(); return; }
  if (!platformCabinet?.collection || platformCabinet.collection==='luelon') return;
  const selected = selectedPlatformGame;
  clearPlatformView(); gameAudio.setGame(''); gameAudio.setCabinetOpen(false);
  miniDialog.classList.remove('demo-mode', 'card-table-mode');
  miniDialog.classList.add('wallet-game-mode', 'originals-mode');
  miniDialog.dataset.game = 'royal-catalog';
  $('#mini-title').textContent = translateText('Выбери игру');
  $('.mini-top .eyebrow').textContent = 'ROYAL PLATFORM / 01';
  $('#studio-game-list').hidden = true;
  $('.mini-stats').hidden = true; $('.demo-footer').hidden = true;
  $('#mini-message').hidden = true; $('#card-dealer-stage').hidden = true;
  $('.mini-bottom>span').textContent = translateText('Общий баланс клуба');
  $('.mini-top .settings-shortcut').hidden = false; $('.mini-bottom kbd').hidden = false;
  room.setLocked(true);
  if (!miniDialog.open) miniDialog.showModal();
  platformSelection = new RoyalPlatformCatalog($('#mini-game'), choice => { void selectPlatformGame(choice); }, platformCabinet.collection, selected);
}
async function selectPlatformGame(choice: PlatformChoice) {
  if (!platformCabinet?.collection || platformCabinet.collection==='luelon' || !miniDialog.open || !collectionGames(platformCabinet.collection).includes(choice.gameId)) return;
  prepareCabinet(choice.gameId);
  await openCabinetGame(platformGameCabinet(choice.gameId, platformCabinet), undefined, true, choice);
}

$('#studio-game-list').addEventListener('click', showPlatformCatalog);
async function play(cabinet: Cabinet) {
  const recoveryVersion = playerRecoveryVersion;
  if (openingCabinet || document.querySelector('dialog[open]')) return;
  if (!cabinet.playable) { toast(tr`${cabinet.name} пока недоступен.`); return; }
  const physical = CABINETS.find(c => c.id === cabinet.id);
  if (!physical) return;
  prepareCabinet(cabinet.defaultGameId ?? cabinet.id);
  openingCabinet = true;
  try {
    if (!await room.beginCabinet(physical)) {
      room.setLocked(Boolean(document.querySelector('dialog[open]')) || Boolean(social && social.client.status !== 'connected'));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, room.getState().reducedMotion ? 0 : 420));
    if (recoveryVersion !== playerRecoveryVersion || room.getState().security || (social && social.client.status !== 'connected')) { room.endCabinet(); return; }
    if (cabinet.collection && cabinet.collection!=='luelon') {
      platformCabinet = cabinet;
      selectedPlatformGame = undefined;
      showPlatformCatalog();
    } else await openCabinetGame(cabinet);
  } catch {
    if (miniDialog.open) miniDialog.close();
    else room.endCabinet();
    room.setLocked(Boolean(document.querySelector('dialog[open]')) || Boolean(social && social.client.status !== 'connected'));
    toast(translateText('Не получилось открыть игру. Попробуй ещё раз.'));
  } finally { openingCabinet = false; }
}
async function openCabinetGame(cabinet: Cabinet, recovery?: RetiredArcadeRound, switchPlatform = false, choice?: PlatformChoice) {
  if (!offline && (!social || social.client.status !== 'connected') || room.getState().security) { toast(translateText('Войди в клуб, чтобы открыть игру.')); return; }
  if (switchPlatform && (!platformCabinet || !miniDialog.open || !platformCabinet.collection || platformCabinet.collection==='luelon' || !collectionGames(platformCabinet.collection).includes(cabinet.id))) return;
  if (isRetiredArcadeGame(cabinet.id) && (!recovery || recovery.gameId !== cabinet.id || !ownsRetiredArcadeRound(recovery))) return;
  if (!cabinet.playable) { toast(tr`${cabinet.name} пока недоступен.`); return; }
  if (miniDialog.open && !switchPlatform) return;
  if (switchPlatform) clearPlatformView();
  if (platformCabinet) selectedPlatformGame = choice ?? {gameId:cabinet.id};
  $('#studio-game-list').hidden = !platformCabinet;
  activeGameId = cabinet.id;
  miniDialog.classList.toggle('demo-mode', !!cabinet.demo);
  miniDialog.classList.toggle('wallet-game-mode', !!cabinet.wallet);
  miniDialog.classList.toggle('originals-mode', !!platformCabinet || cabinet.wallet === true || cabinet.github === true);
  miniDialog.classList.toggle('card-table-mode', isCardGame(cabinet.id));
  miniDialog.dataset.game = cabinet.id;
  $('.mini-stats').hidden = !!(platformCabinet || cabinet.demo || cabinet.wallet || cabinet.github);
  $('.demo-footer').hidden = !cabinet.demo;
  $('.mini-top .eyebrow').textContent = cabinet.demo ? translateText('LUELON PLAY / ДЕМО') : 'ROYAL ORIGINALS / 01';
  $('.mini-top .settings-shortcut').hidden = false;
  $('.mini-bottom kbd').hidden = !!cabinet.demo;
  try { best = Number(localStorage.getItem('royal-'+activeGameId+'-best')) || 0; } catch { best=0; }
  $('#mini-title').textContent = cabinet.name;
  document.querySelector('.mini-bottom>span')!.textContent = cabinet.id==='pixel'?translateText('Стрелки или касание клетки'):cabinet.id==='drift'?translateText('← → или касание полосы'):translateText('Мышь, палец или ← →');
  room.setLocked(true); miniDialog.showModal(); $('#mini-message').hidden = false;
  gameAudio.setCabinetOpen(true); gameAudio.setGame(cabinet.demo ? 'demo' : cabinet.id);
  $('#mini-message-title').textContent = translateText('Загружаем автомат…'); $('#mini-message-copy').textContent = ''; $('#start-game').hidden = true;
  const version = ++openVersion;
  if(isCardGame(cabinet.id)){
    $('#mini-message').hidden=true;
    $('#card-dealer-stage').hidden=false;
    $('.mini-top .eyebrow').textContent=translateText('КАРТОЧНЫЙ САЛОН / ЭТАЖ 3');
    const practice=isGithubGame(cabinet.id)&&!isExpansionGame(cabinet.id)&&!isSessionGame(cabinet.id);
    $('.mini-bottom>span').textContent=practice?translateText('Отдельные учебные фишки'):translateText('Общий игровой баланс');
    cardDealerStage=new CardDealerStage($('#card-dealer-stage'),cabinet.id,$('#mini-game'),action=>room.setDealerAction(cabinet.id,action));
    viceDealerStage=ViceDealerStage.attach($('#card-dealer-stage'),cabinet.id,$('#mini-game'));
  } else if (isStudioGame(cabinet.id)) {
    $('.mini-top .eyebrow').textContent = 'ROYAL PLATFORM / 01';
    $('.mini-bottom>span').textContent = translateText('Общий баланс клуба');
  } else if (isVariantGame(cabinet.id) || isExpansionGame(cabinet.id)) {
    $('.mini-top .eyebrow').textContent = translateText('ЭТАЖ 1 / ОБЩИЙ БАЛАНС');
    $('.mini-bottom>span').textContent = translateText('Общий баланс клуба');
  } else if (isSessionGame(cabinet.id)) {
    $('.mini-top .eyebrow').textContent = translateText('ЭТАЖ 1 / СТАВКИ');
    $('.mini-bottom>span').textContent = translateText('Общий баланс клуба');
  } else if (cabinet.github && isGithubGame(cabinet.id)) {
    $('.mini-top .eyebrow').textContent = translateText('ЭТАЖ 1 / УЧЕБНЫЕ ИГРЫ');
    $('.mini-bottom>span').textContent = translateText('Бесплатные игры с отдельными учебными фишками');
  } else if (cabinet.wallet) {
    $('.mini-top .eyebrow').textContent = translateText('РОЯЛЬ / ИГРОВОЙ БАЛАНС');
    $('.mini-bottom>span').textContent = translateText(cabinetHall(cabinet) === 'arcade' ? 'Общий баланс клуба' : 'Общий игровой баланс');
  } else if (cabinet.demo) {
    $('.mini-bottom>span').textContent = translateText('Звук и управление внутри игры');
  }
  const contract = gameModuleContract(cabinet.id);
  if (!contract) { miniDialog.close(); toast(translateText('Не получилось загрузить игру. Попробуй открыть автомат ещё раз.')); return; }
  if (!Object.hasOwn(descriptions, cabinet.id)) $('#mini-message').hidden = true;
  let previousPhase = '';
  const onStatus = (state: BreakerStatus) => {
      if (!miniDialog.open || version !== openVersion) return;
      if (state.phase !== previousPhase && (state.phase === 'won' || state.phase === 'lost')) room.reactToGame(state.phase === 'won' ? 'win' : 'lose');
      previousPhase = state.phase;
      $('#score').textContent = String(state.score).padStart(4, '0');
      if (state.score > best) { best = state.score; try { localStorage.setItem('royal-'+activeGameId+'-best', String(best)); } catch { /* Keep the current record in memory. */ } }
      $('#best').textContent = String(best).padStart(4, '0'); $('#lives').textContent = '● '.repeat(state.lives) || '0';
      $('#mini-message').hidden = state.phase === 'playing'; $('#start-game').hidden = false;
      $('#mini-message-title').textContent = state.phase === 'won' ? translateText('Красиво сыграно!') : state.phase === 'lost' ? translateText('Ещё один раунд?') : descriptions[cabinet.id].goal;
      $('#mini-message-copy').textContent = state.phase === 'won' ? translateText('Отличный результат! Попробуй побить свой рекорд.') : state.phase === 'lost' ? tr`Твой результат: ${state.score} очков.` : descriptions[cabinet.id].controls;
      $('#start-game').textContent = state.phase === 'won' || state.phase === 'lost' ? translateText('Сыграть ещё') : cabinet.id==='breaker' && state.lives < 3 ? translateText('Продолжить') : translateText('Начать игру');
    };

  mini = new IndependentGameUI($('#mini-game'), contract.gameId, {
    onStatus,
    scene: room,
    onClosed: () => { if (version === openVersion && miniDialog.open) showPlatformCatalog(); },
    provider: cabinet.id === 'casinoapipro' && platformCabinet ? {embedded:true, gameId:choice?.providerGame?.id, gameName:choice?.providerGame?.name, onCatalogue:showPlatformCatalog} : undefined,
    setTitle: name => { if (miniDialog.open && version === openVersion) $('#mini-title').textContent = name; },
  });
}
let elevator: ElevatorUI | undefined;
let playerRecoveryVersion = 0;
function ensureWorld() {
  if (worldPromise) return worldPromise;
  worldPromise = (async () => {
  const notice = new ClubNotice($('#loading'));
  notice.busy(translateText('Открываем клуб'));
  const { createClubWorld } = await orOfferReload(import('./game/ClubWorld'), () =>
    notice.ask(translateText('Клуб загружается дольше обычного.'), translateText('Обновить страницу'), reloadPage, true));
  const openWorld = () => createClubWorld({
  onProgress: share => notice.busy(tr`Открываем клуб: ${Math.round(share * 100)}%`),
  onWeak: () => notice.busy(translateText('Связь прерывается. Пробуем ещё раз')),
  onNear: cabinet => {
    $('#interaction').hidden = !cabinet;
    document.querySelectorAll<HTMLButtonElement>('[data-cabinet]').forEach(el => el.classList.toggle('near', el.dataset.cabinet === cabinet?.id));
    if (cabinet) {
      const card=isCardGame(cabinet.id);
      $('#machine-kind').textContent=card?translateText('КАРТОЧНЫЙ СТОЛ'):translateText('ИГРОВОЙ АВТОМАТ');
      $('#machine-name').textContent=card?`${cabinet.name} · ${dealerForGame(cabinet.id)!.name}`:cabinet.name;
      const occupant = room.cabinetOccupant(cabinet.id);
      $('#interact-label').textContent=occupant?translateText('Занято'):cabinet.playable?(card?translateText('Сесть за стол'):translateText('Играть')):translateText('Осмотреть');
      $<HTMLButtonElement>('#interact').disabled=Boolean(occupant);
      $('#machine-name').textContent += occupant ? translateText(' · играет ') + occupant : '';
    }
  },
  onPlay: cabinet => { void play(cabinet); },
  });
  let world: Awaited<ReturnType<typeof openWorld>> | undefined;
  while (!world) try { world = await openWorld(); } catch (error) {
    console.warn('The club did not open', error);
    // From the casino the player simply stays there and can try again.
    if (mode === 'casino') { notice.busy(translateText('Открываем клуб')); throw error; }
    await new Promise<void>(resolve => notice.ask(translateText('Клуб не загрузился: связь обрывается.'), translateText('Повторить'), resolve));
    notice.busy(translateText('Открываем клуб'));
  }
    const { scene, game } = world;
    await pageTurn();
    worldGame = game;
    watchGraphics(game.renderer, $('#game'));
    // Offline there is no studio controller. Keep the counter's sign-in notice on approach.
    if (offline) room.onAtelier = scene.onAtelier;
    room.attach(scene);
    await social?.attachWorld(scene);
    new ClubMap(scene);
    const unlock = () => room.setLocked(Boolean(document.querySelector('dialog[open]')) || Boolean(social && social.client.status !== 'connected'));
    elevator = new ElevatorUI(scene, unlock);
    if (!offline) new HolidayChestUI(scene, unlock);
    if (!offline) new FlagToteAnnouncement($('.room-panel'), () => {
      if (openingCabinet || document.querySelector('dialog[open]')) return;
      const cabinet = GAME_CABINETS.find(c => c.id === 'flag-tote');
      if (cabinet) { platformCabinet = undefined; selectedPlatformGame = undefined; void openCabinetGame(cabinet); }
    });
    notice.remove();
    catalogCabinets.forEach((c, artIndex) => {
      const i=CABINETS.indexOf(c);
      const img = document.createElement('img'); img.src = game.textures.getBase64(`cabinet-${i}`); img.alt = ''; document.querySelector(`#art-${artIndex}`)?.append(img);
    });
    const portrait = document.createElement('img'); portrait.src = scene.portrait(); portrait.alt = ''; $('#player-portrait').append(portrait);
    if (offline) scene.onActivity=()=>toast(translateText('Войди в онлайн-зал, чтобы играть вместе и слушать рояль.'));
    new CatUI(scene);
    if (offline) {
      const settings=document.createElement('dialog');settings.id='name-dialog';settings.className='join-dialog auth-dialog';settings.setAttribute('aria-labelledby','name-title');
      settings.innerHTML=translateText('<h2 id="name-title">Настройки игрока</h2><button type="button" id="close-settings" class="primary-button">Готово</button>');
      settings.querySelector('h2')!.after(gameAudio.createSettings());document.body.append(settings);
      const button=document.createElement('button');button.type='button';button.className='logout-button';button.textContent=translateText('Настройки');button.setAttribute('aria-label',translateText('Настройки игрока'));document.querySelector('.profile')!.append(button);
      button.addEventListener('click',()=>{room.setLocked(true);settings.showModal();});
      settings.querySelector('#close-settings')!.addEventListener('click',()=>settings.close());
      settings.addEventListener('close',()=>room.setLocked(Boolean(document.querySelector('dialog[open]'))));
    }
    installPlayerRecoverySettings($<HTMLDialogElement>('#name-dialog'), async () => {
      playerRecoveryVersion++;
      if (!await room.recoverPlayer()) return false;
      document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(dialog => dialog.close());
      room.setLocked(Boolean(social && social.client.status !== 'connected'));
      $('#game').focus({ preventScroll: true });
      toast(translateText('Персонаж вернулся ко входу на этаж.'));
      return true;
    });
    layout.attach(scene);
    updateHall(room.hall);
  })().catch(error => { worldPromise = undefined; throw error; });
  return worldPromise;
}
const miraChat = new MiraChat(barDialog, {
  portraitFrame: (action, frame) => room.getPortraitFrame(action, frame),
  playerState: () => room.world!.getDialoguePlayer(),
  onDrink: id => room.world?.orderDrink(id) ?? false,
  onAttention: phase => room.world?.setMiraAttention(phase),
  onPlay: () => { void playMiraBar(); },
});
/** «Играть» at the bar opens «Бар Миры» straight from the club, as the casino catalogue would. */
async function playMiraBar() {
  if (openingCabinet || miniDialog.open || !collectionGames('royal').includes(MIRA_BAR.gameId) || isRetiredArcadeGame(MIRA_BAR.gameId)) return;
  barDialog.close();
  const state = room.getState();
  const base: Cabinet = { id: 'mira-bar-counter', name: 'Royal', subtitle: '', x: state.x, y: state.y, color: 0, playable: true, collection: 'royal' };
  prepareCabinet(MIRA_BAR.gameId);
  openingCabinet = true;
  try { await openCabinetGame(platformGameCabinet(MIRA_BAR.gameId, base)); }
  catch { if (miniDialog.open) miniDialog.close(); toast(translateText('Не получилось открыть игру. Попробуй ещё раз.')); }
  finally { openingCabinet = false; }
}
room.onApproach = prepareCabinet;
let intentTimer: ReturnType<typeof setTimeout>;
const cabinetIntent = (event: Event) => {
  clearTimeout(intentTimer);
  if (document.querySelector('dialog[open]') || !(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLElement>('[data-cabinet],[data-studio],[data-card-table]');
  const id = button?.dataset.cabinet ?? button?.dataset.studio ?? button?.dataset.cardTable;
  if (!id) return;
  if (event.type === 'pointerover') intentTimer = setTimeout(() => prepareCabinet(id), 120);
  else prepareCabinet(id);
};
document.addEventListener('pointerover', cabinetIntent);
document.addEventListener('focusin', cabinetIntent);
document.addEventListener('pointerdown', cabinetIntent);
document.querySelectorAll<HTMLButtonElement>('[data-cabinet]').forEach(button => button.addEventListener('click', () => room.approach(button.dataset.cabinet!)));
window.addEventListener('royal-open-casinoapipro', () => {
  if (platformCabinet && miniDialog.open) { if(platformCabinet.collection==='casinoapipro')showPlatformCatalog(); return; }
  if (room.hall !== 'arcade' || document.querySelector('dialog[open]')) return;
  const state=room.getState();
  const cabinet=cabinetsInHall('arcade').filter(c=>c.collection==='casinoapipro'&&!room.cabinetOccupant(c.id)).sort((a,b)=>Math.hypot(a.x-state.x,a.y-state.y)-Math.hypot(b.x-state.x,b.y-state.y))[0];
  if(!cabinet)return;
  room.setLocked(Boolean(social && social.client.status !== 'connected'));
  room.approach(cabinet.id);
});
new CardTablesCatalog($('#card-tables-catalog'), id => room.approach(id));
new RetiredArcadeRounds($('#retired-arcade-rounds'), async round => {
  if (openingCabinet || document.querySelector('dialog[open]') || !ownsRetiredArcadeRound(round)) return;
  openingCabinet = true;
  try {
    const state = room.getState();
    if (state.hall !== 'arcade' || state.security || social && social.client.status !== 'connected') return;
    await openCabinetGame({id:round.gameId, name:retiredGameName(round.gameId), subtitle:translateText('Сохранённая партия'), x:state.x, y:state.y, color:0xc8b17a, playable:true, wallet:true, hall:'arcade'}, round);
    if (miniDialog.open) retiredRoundGuard = new RetiredArcadeRoundGuard($('#mini-game'), round, () => miniDialog.close());
  } catch {
    if (miniDialog.open) miniDialog.close();
    throw Error(translateText('Не получилось открыть сохранённую партию. Обнови её и попробуй ещё раз.'));
  } finally { openingCabinet = false; }
});
$('#floor-links').addEventListener('click', event => {
  const button=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-floor-target]');
  const link=hallLinks(room.hall).find(link=>link.target===button?.dataset.floorTarget);
  if(!link)return;
  layout.closePanels();room.world?.approachFloor(link.target);
});
$('#interact').addEventListener('click', () => room.world?.interact());
$('#help').addEventListener('click', () => { room.setLocked(true); helpDialog.showModal(); });
$('#start-game').addEventListener('click', () => mini?.start());
$('#retry-demo').addEventListener('click', () => { void mini?.load(); });
room.onBar = () => { room.setLocked(true); if (!barDialog.open) barDialog.show(); miraChat.open(); };
room.onNotice = toast;
document.addEventListener(GAME_REACTION_EVENT, event => {
  const reaction = (event as CustomEvent<{reaction?:string}>).detail?.reaction;
  if (reaction === 'win' || reaction === 'lose') room.reactToGame(reaction);
});
function updateHall(hall:HallId){
  const elevatorShortcut=document.querySelector<HTMLButtonElement>('#elevator-shortcut');if(elevatorShortcut)elevatorShortcut.hidden=!isCasinoFloor(hall);
  document.querySelector('h1')!.innerHTML=HALLS[hall].name+' <span>'+HALLS[hall].number+'</span>';
  document.querySelectorAll<HTMLElement>('[data-activity]:not(.mira-portrait)').forEach(b=>b.hidden=b.dataset.activity==='piano'||activityHall(b.dataset.activity!)!==hall);
  const sharedCards=document.querySelector<HTMLElement>('.shared-cards');if(sharedCards)sharedCards.hidden=hall!=='tables'&&hall!=='github';
  document.querySelectorAll<HTMLElement>('[data-arcade-catalog]').forEach(section => section.hidden = hall !== 'arcade');
  $('#card-tables-catalog').hidden=hall!=='github';
  $('#floor-links').innerHTML=hallLinks(hall).filter(link=>link.target!=='toilet'&&(link.target!=='roof'||hall==='toilet')).map(link=>{
    const target=HALLS[link.target];
    if(hall==='toilet'&&link.target==='roof')return tr`<button type="button" data-floor-target="roof"><span aria-hidden="true">↗</span> На крышу</button>`;
    if(hall==='roof')return tr`<button type="button" data-floor-target="street"><span aria-hidden="true">↓</span> Во двор</button>`;
    if(link.target==='street')return tr`<button type="button" data-floor-target="street"><span aria-hidden="true">↗</span> На улицу</button>`;
    if(hall==='street')return tr`<button type="button" data-floor-target="arcade"><span aria-hidden="true">↳</span> В казино</button>`;
    return tr`<button type="button" data-floor-target="${link.target}" aria-label="На ${target.floor} этаж: ${target.name}"><span aria-hidden="true">${target.floor>HALLS[hall].floor?'↑':'↓'}</span> Этаж ${target.floor}</button>`;
  }).join('');
  const overview=$<HTMLButtonElement>('#room-overview');
  overview.textContent=overview.getAttribute('aria-pressed')==='true'?translateText('Вернуться к игроку'):translateText(hall==='toilet'?'Весь туалет':hall==='roof'?'Вся крыша':hall==='street'?'Вся улица':'Весь этаж');
  document.querySelectorAll<HTMLElement>('[data-cabinet]').forEach(card=>card.hidden=card.dataset.hall!==hall);
  $('.lounge-controls').hidden=hall!=='arcade';
  const gameCount=hallGameCount(hall);
  $('.sidebar-heading span').textContent=String(gameCount).padStart(2,'0');
  const gamesTab=document.querySelector<HTMLButtonElement>('#games-tab');if(gamesTab){gamesTab.textContent=translateText('Игры · ')+String(gameCount);gamesTab.hidden=!isCasinoFloor(hall);}
  if(!isCasinoFloor(hall))layout.closePanels();
  social?.activities?.hallChanged();
}
room.onHall=updateHall;
$('#visit-bar').addEventListener('click',()=>room.world?.approachBar());
$('#stand-up').addEventListener('click',()=>room.world?.stand());
for (const dialog of [miniDialog, helpDialog, barDialog]) {
  dialog.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', event => { if (event.target === dialog) { const bounds = dialog.getBoundingClientRect(); const { clientX: x, clientY: y } = event; if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) dialog.close(); } });
  dialog.addEventListener('close', () => {
    if(dialog===miniDialog){
      platformSelection?.destroy(); platformSelection = undefined; platformCabinet = undefined; selectedPlatformGame = undefined;
      $('#studio-game-list').hidden = true;
      retiredRoundGuard?.destroy(); retiredRoundGuard = undefined;
      if(isCardGame(activeGameId))room.setDealerAction(activeGameId,'idle');
      viceDealerStage?.destroy();viceDealerStage=undefined;cardDealerStage?.destroy();cardDealerStage=undefined;
      $('#card-dealer-stage').hidden=true;$('#card-dealer-stage').replaceChildren();
    }
    if (dialog === miniDialog) { room.endCabinet(); openVersion++; mini?.destroy(); mini = undefined; gameAudio.setGame(''); gameAudio.setCabinetOpen(false); $('#mini-game').replaceChildren(); }
    room.setLocked(Boolean(document.querySelector('dialog[open]'))); $('#game').focus({ preventScroll: true });
  });
}
$('#fullscreen').addEventListener('click', async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
  catch { toast(translateText('Полный экран недоступен в этом браузере.')); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && miniDialog.open) { mini?.pause(); } else if (miniDialog.open) { mini?.resume(); } });
// Read-only diagnostics for browser smoke checks.
if (import.meta.env.DEV && import.meta.env.VITE_LOCAL_ATELIER === '1') {
  document.querySelector('.header-center')!.textContent = 'Локальное ателье';
}
Object.assign(window, { royalDemo: { getState: () => room.getState(), getElevator: () => elevator?.getState() ?? null, getTailor: () => room.getTailorState(), getMiniState: () => mini?.getState() ?? null, getNetworkState: () => social?.client.getState() ?? null, getAudio: () => gameAudio.getState(), getActivities: () => social?.activities?.getState() ?? null, getEntryMode: () => mode, isWorldLoaded: () => Boolean(room.world) } });

new DemoWalletUI(room, toast);
new CryptoWalletUI(room);
if (!offline) {
  new ClubFineUI(room);
  social = new SocialUI(room, toast);
}
new ProgressionUI(room);
if (!offline) new SupportChat();
let casinoCatalog: RoyalPlatformCatalog | undefined;
const casinoChat = document.createElement('button');
casinoChat.type = 'button';
casinoChat.className = 'casino-chat-toggle';
casinoChat.textContent = translateText('Чат');
casinoChat.setAttribute('aria-label', translateText('Общий чат'));
casinoChat.setAttribute('aria-controls', 'club-chat-dock');
casinoChat.setAttribute('aria-expanded', 'false');
// The chat toggle stays in the header row on every width, next to the player button.
$('.profile-toggle').before(casinoChat);
const setCasinoChat = (open: boolean) => {
  document.body.dataset.casinoChat = open ? 'open' : 'closed'; casinoChat.setAttribute('aria-expanded', String(open));
  if (open) $('#chat-input')?.focus(); else casinoChat.focus();
};
casinoChat.onclick = () => setCasinoChat(document.body.dataset.casinoChat !== 'open');
const closeChat = document.createElement('button'); closeChat.type = 'button'; closeChat.className = 'casino-chat-close'; closeChat.textContent = '×'; closeChat.setAttribute('aria-label', translateText('Закрыть общий чат')); closeChat.onclick = () => setCasinoChat(false);
document.querySelector('.chat-heading')?.append(closeChat);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.body.dataset.casinoChat === 'open' && !miniDialog.open) { event.preventDefault(); setCasinoChat(false); } });
let modeRequest = 0;
async function changeMode(next: EntryMode) {
  if (offline && next === 'casino') { toast(translateText('Войди в клуб, чтобы открыть игру.')); return false; }
  if (document.querySelector('dialog[open]') && mode !== next) return false;
  const request = ++modeRequest;
  if (next === 'club') {
    $('.casino-panel').hidden = true;
    $('.room-panel').hidden = false;
    try {
      await ensureWorld();
    } catch (error) {
      $('.room-panel').hidden = mode !== 'club';
      $('.casino-panel').hidden = mode !== 'casino';
      toast(translateText('Не получилось открыть клуб. Попробуй ещё раз.'));
      throw error;
    }
    // The player went to the casino while the club was still loading.
    if (request !== modeRequest) { worldGame?.loop.sleep(); return false; }
    worldGame?.loop.wake();
    room.setLocked(Boolean(document.querySelector('dialog[open]')) || Boolean(social && social.client.status !== 'connected'));
  } else {
    room.cancelMovement(); room.endCabinet(); social?.client.releaseCabinet();
    room.setLocked(true); worldGame?.loop.sleep();
    if (!casinoCatalog) casinoCatalog = new RoyalPlatformCatalog($('#casino-catalog'), choice => {
      if (!collectionGames('royal').includes(choice.gameId) || isRetiredArcadeGame(choice.gameId)) return;
      const base: Cabinet = { id: 'casino-catalog', name: 'Royal', subtitle: '', x: 0, y: 0, color: 0, playable: true, collection: 'royal' };
      platformCabinet = base;
      void openCabinetGame(platformGameCabinet(choice.gameId, base), undefined, false, choice);
    }, 'royal', undefined, 'casino');
  }
  mode = next; room.presentation = next;
  room.setLocked(Boolean(document.querySelector('dialog[open]')) || Boolean(social && social.client.status !== 'connected'));
  document.body.dataset.entryMode = next; document.body.dataset.casinoChat = 'closed'; casinoChat.setAttribute('aria-expanded', 'false');
  if (portraitPhone.matches) placeHeaderItems();
  $('.room-panel').hidden = next !== 'club'; $('.casino-panel').hidden = next !== 'casino';
  if (next === 'casino') $('h1').textContent = translateText('Каталог игр'); else updateHall(room.hall);
  layout.closePanels();
}
const openMode = installModeSwitcher(initialMode, changeMode);
room.enterClub = () => openMode('club');
await changeMode(initialMode);
}
