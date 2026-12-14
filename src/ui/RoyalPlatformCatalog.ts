import { t, language } from '../i18n/index';
import { collectionGames, type CabinetCollection } from '../shared/arcadeCatalog';
import { DRAGON_PATH, HEATWAVE, MIRA_BAR, THUNDER_HALL } from '../modules/GameModuleCatalog';
import { GAME_CABINETS, type Cabinet } from '../shared/cabinets';
import { isStudioGame, STUDIO_INFO } from '../shared/studioGames';
import { CARIBBEAN_GAME } from '../shared/caribbeanTreasures';
import { demoWallet, coins } from '../wallet/WalletClient';
const studioCatalogName=(id:import('../shared/studioGames').StudioGameId)=>({'studio-cosmic-escape':'Cosmic Escape','studio-caramel-carnival':'Caramel Carnival','studio-velvet-reign':'Velvet Reign'} as Record<string,string>)[id]??STUDIO_INFO[id].name;
import { royalCatalogArtwork } from './RoyalCatalogArtwork';
import './royal-platform.css';

export type PlatformChoice = {gameId:string};
type Source = 'royal';
type Entry = PlatformChoice & {name:string; subtitle:string; kind:string; source:Source; art:string; keywords:string};
export function platformGameCabinet(id: string, seat: Cabinet): Cabinet {
  if (id === DRAGON_PATH.gameId || id === HEATWAVE.gameId || id === MIRA_BAR.gameId || id === THUNDER_HALL.gameId) return {
    ...seat, id, name: id === HEATWAVE.gameId ? HEATWAVE.title : t(id === MIRA_BAR.gameId ? MIRA_BAR.title : id === THUNDER_HALL.gameId ? THUNDER_HALL.title : DRAGON_PATH.title), subtitle: t('Виртуальные ставки'),
    wallet: true, github: false, defaultGameId: undefined, collection: undefined,
  };
  const studio = isStudioGame(id) ? STUDIO_INFO[id] : undefined;
  const existing = GAME_CABINETS.find(c => c.id === id);
  return {...seat, id, name:studio ? studioCatalogName(studio.id) : existing?.name ?? id,
    subtitle:studio?.subtitle ?? existing?.subtitle ?? '', wallet:!!studio || !!existing?.wallet,
    github:!studio && id !== 'studio-wild-nudge' && id !== 'flag-battle' && id !== 'studio-forest-heart' && id !== 'studio-flooded-temple' && id !== CARIBBEAN_GAME && id !== 'royal-roulette', defaultGameId:undefined,collection:undefined};
}
const kindNames: Record<string,string> = {
  all:t('Все жанры'), slot:t('Слоты'), crash:t('Крэш'),
  plinko:t('Плинко'), wheel:t('Колесо'), instant:t('Быстрые игры'),
};
const classicKinds: Record<string,string> = {
  'flag-battle':'instant', 'royal-roulette':'wheel', 'studio-forest-heart':'slot',
  'royal-plinko':'plinko', 'github-crash':'crash', 'original-cr-vs-leo':'instant', 'original-jackie-chan':'instant',
};
const sourceNames: Record<Source,string> = {royal:'RoyalGames'};
function localEntry(id: string): Entry {
  const game = platformGameCabinet(id, {id, name:id, subtitle:'', x:0,y:0,color:0,playable:true});
  if (id === DRAGON_PATH.gameId) return {
    gameId: id, name: game.name, subtitle: game.subtitle, kind: 'slot', source: 'royal',
    art: '/assets/panda-dragon/sym-panda.v3.webp', keywords: 'Панда Panda Dragon Path',
  };
  if (id === HEATWAVE.gameId) return {
    gameId: id, name: game.name, subtitle: t('Ограбления · Банда 2 из 4 · Розыск до ×8'), kind: 'slot', source: 'royal',
    art: '/assets/heatwave/cover.webp', keywords: 'HEATWAVE Хитвейв ограбление heist Порт-Корал Port Coral',
  };
  if (id === THUNDER_HALL.gameId) return {
    gameId: id, name: t(THUNDER_HALL.title), subtitle: t('Каскады · Руны до ×500 · Иггдрасиль'), kind: 'slot', source: 'royal',
    art: '/assets/thunder-hall/thor-idle.webp', keywords: 'Чертог грома Thunder Hall Тор Thor руны runes Иггдрасиль Yggdrasil',
  };
  if (id === MIRA_BAR.gameId) return {
    gameId: id, name: game.name, subtitle: t('243 пути · Шейкер · После закрытия'), kind: 'slot', source: 'royal',
    art: '/assets/mira-bar/frames/dress-smile.webp', keywords: 'Бар Миры Mira Bar Мира коктейль cocktail шейкер shaker',
  };
  const studio = isStudioGame(id) ? STUDIO_INFO[id] : undefined;
  return {gameId:id, name:game.name, subtitle:game.subtitle,
    kind:id===CARIBBEAN_GAME||id==='studio-wild-nudge'?'slot':studio?.kind ?? (id==='studio-flooded-temple'?'slot':classicKinds[id]), source:'royal', art:id==='original-jackie-chan'?'/assets/jackie-chan/cover.webp':royalCatalogArtwork(id),
    keywords:studio?.sourceReferenceId ?? ''};
}

const featured = (id: string): number => id === THUNDER_HALL.gameId ? 4 : id === MIRA_BAR.gameId ? 3 : id === DRAGON_PATH.gameId ? 2 : id === HEATWAVE.gameId ? 1 : 0;

/** The host owns this catalogue; choosing a game never changes its physical seat. */
export class RoyalPlatformCatalog {
  private lifetime = new AbortController();
  private entries:Entry[] = [];
  private source: Source | 'all' = 'all';
  private disposed = false;
  private grid: HTMLElement;
  private search: HTMLInputElement;
  private genre: HTMLSelectElement;
  private updateBalance = () => {
    const label = this.collection === 'royal' ? 'USDT' : `USDT · ${t('Демо')}`;
    this.host.querySelector('[data-platform-wallet]')!.textContent = demoWallet.wallet
      ? `${coins(demoWallet.wallet.balance)} ${label}`
      : label;
  };
  constructor(private host: HTMLElement, private select: (choice:PlatformChoice)=>void, private collection:CabinetCollection, private selected?:PlatformChoice, presentation: 'cabinet' | 'casino' = 'cabinet') {
    this.entries = [...collectionGames(collection)]
      // The virtual-stake games lead the catalogue: the newest «Чертог грома» first, then «Бар Миры», Dragon Path and HEATWAVE.
      .sort((left, right) => featured(right) - featured(left))
      .map(localEntry);
    this.source='royal';
    const title=t('Игры Royal');
    const casino = presentation === 'casino';
    const heading = casino ? 'h1' : 'h3';
    host.dataset.collection=collection;
    host.innerHTML = `
      <section class="royal-platform" aria-label="${t('Каталог игр Рояль')}">
        <header class="rp-heading">
          <div><span>${casino ? 'ROYAL CASINO' : 'ROYAL PLATFORM'}</span><${heading}>${title}</${heading}></div>
          <button type="button" data-platform-wallet></button>
        </header>
        ${casino ? '' : `
          <p class="rp-intro">${t('Выбирай игру и оставайся за своим автоматом. Чат и сохранённые партии всегда рядом.')}</p>
          <nav class="rp-sources" aria-label="${t('Коллекция игр')}">
            <button type="button" data-source="${collection}" aria-pressed="true">${sourceNames.royal}<span></span></button>
          </nav>`}
        <div class="rp-tools">
          <label class="rp-search">${t('Найти игру')}
            <input type="search" aria-label="${t('Найти игру')}" placeholder="${t('Название или тема')}">
          </label>
          <label>${t('Жанр')}
            <select aria-label="${t('Жанр')}">
              ${Object.entries(kindNames).map(([id, name]) => `<option value="${id}">${name}</option>`).join('')}
            </select>
          </label>
        </div>
        <p class="rp-count" role="status"></p>
        <div class="rp-grid"></div>
        <p class="rp-empty" role="status" hidden>${t('Игры не найдены. Измени поиск или жанр.')}</p>
      </section>`;
    this.grid=host.querySelector('.rp-grid')!; this.search=host.querySelector('input')!; this.genre=host.querySelector('select')!;
    this.search.oninput=()=>this.render(); this.genre.onchange=()=>this.render();
    host.querySelectorAll<HTMLButtonElement>('[data-source]').forEach(button=>button.onclick=()=>{this.source=button.dataset.source as Source|'all';this.render();});
    host.querySelector<HTMLButtonElement>('[data-platform-wallet]')!.onclick=()=>window.dispatchEvent(new Event('royal-open-wallet'));
    demoWallet.addEventListener('change',this.updateBalance,{signal:this.lifetime.signal});
    this.updateBalance();this.render();
  }
  private render() {
    if(this.disposed)return;
    const query=this.search.value.trim().toLocaleLowerCase();
    const entries=this.entries.filter(entry=>(this.source==='all'||entry.source===this.source)&&(this.genre.value==='all'||entry.kind===this.genre.value)&&`${entry.name} ${entry.subtitle} ${entry.keywords}`.toLocaleLowerCase().includes(query));
    this.host.querySelectorAll<HTMLButtonElement>('[data-source]').forEach(button=>{const source=button.dataset.source!;button.setAttribute('aria-pressed',String(source===this.source));button.querySelector('span')!.textContent=String(source==='all'?this.entries.length:this.entries.filter(entry=>entry.source===source).length);});
    this.host.querySelector('.rp-count')!.textContent=`${t('Показано')}: ${entries.length} / ${this.entries.length}`;
    this.host.querySelector<HTMLElement>('.rp-empty')!.hidden=entries.length>0;this.grid.replaceChildren();
    for(const entry of entries){
      const button=document.createElement('button');button.type='button';button.className='rp-card';button.dataset.platformGame=entry.gameId;
      button.setAttribute('aria-label',`${t('Играть')}: ${entry.name}`);
      if(this.selected?.gameId===entry.gameId)button.setAttribute('aria-current','true');
      const art=document.createElement('span');art.className='rp-art';
      if(entry.art){const img=document.createElement('img');img.src=entry.art;img.alt='';img.loading='lazy';img.decoding='async';img.width=512;img.height=320;img.referrerPolicy='no-referrer';img.onerror=()=>img.remove();art.append(img);}
      const kind=document.createElement('span');kind.className='rp-kind';kind.textContent=kindNames[entry.kind]??entry.kind;art.append(kind);
      const copy=document.createElement('span');copy.className='rp-copy';
      for(const [tag,text] of [['small',sourceNames[entry.source]],['strong',entry.name],['span',entry.subtitle]]){const el=document.createElement(tag);el.textContent=text;copy.append(el);}
      button.append(art,copy);button.onclick=()=>this.select({gameId:entry.gameId});this.grid.append(button);
    }
  }
  destroy(){this.disposed=true;this.lifetime.abort();this.host.replaceChildren();delete this.host.dataset.collection;}
}
