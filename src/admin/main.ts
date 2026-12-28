import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import './style.css';
import { FINANCE_KINDS,FINANCE_STATUSES,type FinanceSource,type FinanceReport,type FinanceOperation,type FinanceFilters,type FinanceGroup } from '../shared/financeAdmin';
import { hashBeside,inNetworkWords,shownHash } from '../shared/chainTron';
import { CHAIN_ROLLBACK_RETURN_TEXT,CHAIN_HALT_TEXT,CHAIN_WRITE_OFF_TEXT,chainDepositCreditText,chainDepositFreezeText,chainPayoutBlockText,chainPayoutStopText,chainRollbackCloseText,chainRollbackText,type ChainGatewayStatus,type ChainRollbackRow } from '../shared/chainGatewayAdmin';
import { CHAIN_AUTO_ACTOR,type WriteOffCalculation,type WriteOffSumView } from '../shared/chainWriteOff';
import type { ChainCasinoView } from '../shared/chainCasino';
import { CHAIN_LIMIT_EFFECT,CHAIN_LIMIT_HINT,CHAIN_LIMIT_TITLE,chainLimitAmount,chainLimitChangeText,chainLimitFault,chainLimitRange,type ChainLimitName } from '../shared/chainLimits';
import { gameNames } from './gameNames';
import { confirmByCode,mountCodeForm,type SentCode } from './codeForm';
import { confirmByKey,createAccessTab,mountEntry } from './access';
import { ADMIN_IDLE_MS,type AdminAccessState } from '../shared/adminAccess';
import { DAY,count,date,day,dayStart,gameTitle,h,money,plain,playerLink,signed,tone,units } from './format';
import { gradeOf } from './grades';
import { icon,type IconName } from './icons';
import { decisionCount,decisionsView,networkProblems,networksView,payoutWarning } from './gateway';
import { freeFigure,homeView,operationCoin,operationList,operationRows,pager,statusBadge } from './home';
import { createPromoTab } from './promo';
import { createGamesTab } from './games';
import { createSupportTab,QUIET } from './support';
import { createSupportSettings } from './supportSettings';
import { limitsView } from './limits';
import { createCasinoTab,WATCH } from './casino';
import { bindWallets,walletsView } from './wallets';

type Tab='home'|'support'|'support-settings'|'players'|'operations'|'deposits'|'withdrawals'|'casino'|'games'|'promo'|'limits'|'gateway'|'access'|'audit';
type SectionId='home'|'support'|'players'|'money'|'games'|'promo'|'settings';
/** Seven sections; a section with several parts shows them as tabs under its title. */
type Section={id:SectionId;title:string;tabs:readonly(readonly[id:Tab,title:string,short?:string])[]};
const SECTIONS:readonly Section[]=[
  {id:'home',title:'Главная',tabs:[['home','']]},{id:'players',title:'Игроки',tabs:[['players','']]},
  {id:'money',title:'Деньги',tabs:[['operations','Все операции','Все'],['deposits','Пополнения'],['withdrawals','Выводы'],['casino','Деньги казино','Казино']]},
  {id:'support',title:'Поддержка',tabs:[['support','Заявки'],['support-settings','Настройки']]},{id:'games',title:'Игры',tabs:[['games','']]},{id:'promo',title:'Промокоды',tabs:[['promo','']]},
  {id:'settings',title:'Настройки',tabs:[['limits','Лимиты'],['gateway','Сети'],['access','Вход'],['audit','Журнал действий']]},
];
/** An employee who only answers the players. The server refuses everything else by itself. */
const OPERATOR_SECTIONS:readonly Section[]=[{id:'support',title:'Поддержка',tabs:[['support','']]},{id:'settings',title:'Вход',tabs:[['access','']]}];
let role:'admin'|'operator'='admin';
/** The keys have a tab of their own only on a server that uses them. */
let keysUsed=false;
const shown=(id:Tab)=>id!=='access'||keysUsed;
const sections=()=>(role==='operator'?OPERATOR_SECTIONS:SECTIONS).filter(s=>s.tabs.some(([t])=>shown(t)));
const has=(id:Tab)=>shown(id)&&sections().some(s=>s.tabs.some(([t])=>t===id));
const sectionOf=(id:Tab)=>sections().find(s=>s.tabs.some(([t])=>t===id))!;
const RANGES={1:['Сегодня','за сегодня'],7:['7 дней','за 7 дней'],30:['30 дней','за 30 дней'],all:['Всё время','за всё время']} as const;
type Range=keyof typeof RANGES;
const RANGE_ORDER:readonly string[]=['1','7','30','all'];
const SOURCE_NAMES:Record<FinanceSource,string>={payments:'Касса',mainnet:'Архив старых платежей'};

const root=document.querySelector<HTMLDivElement>('#admin-app')!;
const $=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!;
type Account={id:string;name:string;email:string;level?:number;blocked?:boolean;joinedAt?:number;blockReason?:string};
let account:Account|undefined,report:FinanceReport|undefined,source:FinanceSource='payments',tab:Tab='home',drawn:Tab|undefined,page=1,sequence=0;
let sources:Record<FinanceSource,boolean>={payments:false,mainnet:false},profile:(Account&{report?:FinanceReport})|undefined;
/** The first page starts with today; a list would look empty on a quiet day, so the other sections start with everything. */
const ranges:Record<string,Range>={home:1,players:'all',money:'all',games:'all'};
type ListFilters=Pick<FinanceFilters,'from'|'to'|'game'|'mode'|'kind'|'status'|'minUnits'|'maxUnits'>;
let list:ListFilters={},filtersOpen=false,searches={players:'',money:'',audit:''},auditDates:Pick<FinanceFilters,'from'|'to'>={};
let audit:{count:number;rows:any[]}|undefined,pendingAction:Record<string,any>|undefined;
let gateway:ChainGatewayStatus|undefined,gatewayFault='',gatewaySequence=0,casinoView:ChainCasinoView|null|undefined;
const openedNetworks=new Set<string>();
const actionKey=()=>`royal-finance-action:${account?.id}`;
/** The archive is asked for in «Деньги» only; every other section shows the cashier. */
const listTab=()=>tab==='operations'||tab==='deposits'||tab==='withdrawals';
const moneySource=():FinanceSource=>listTab()?source:'payments';

/** A money action the server wants confirmed asks for a code from a letter, or for the key, and then sends the same request once more. */
async function api(path:string,body?:unknown):Promise<any>{
  try{return await guarded(path,body);}catch(error){
    const {code}=error as {code?:string};
    if(code==='confirm_key_required')await confirmByKey(guarded);
    else if(code==='confirm_required')await confirmByCode(guarded);
    else throw error;
    return guarded(path,body);
  }
}
/** The cabinet gives way to its entry screen as soon as the server closes it. */
async function guarded(path:string,body?:unknown){
  try{return await request(path,body);}catch(error){if((error as {code?:string}).code==='admin_locked')void lock();throw error;}
}
async function request(path:string,body?:unknown):Promise<any>{
  let response:Response,result:any;if(path!=='access'&&!path.endsWith(WATCH)&&!path.endsWith(QUIET))lastRequest=Date.now();
  try{
    response=await fetch(apiUrl('/api/admin/'+path),{credentials: API_CREDENTIALS,cache:'no-store',method:body===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json','x-royal-site':location.origin,...(account?{'x-royal-admin-account':account.id}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    result=await response.json();
  }catch{throw new Error('Ответ сервера не получен. Проверь соединение и повтори запрос.');}
  if(!response.ok){const error=new Error(result.error??'Запрос не выполнен.') as Error&{status:number;code?:string;rejectedCommandId?:string};error.status=response.status;error.code=result.code;error.rejectedCommandId=result.rejectedCommandId;throw error;}return result;
}
function notice(message:string,error=false){
  let el=document.querySelector('#notice');if(!el){el=document.createElement('div');el.id='notice';el.setAttribute('role','status');document.body.append(el);}
  el.className=error?'notice error':'notice';el.textContent=message;window.setTimeout(()=>el?.remove(),7000);
}
function login(message=''){
  document.title='Вход · Рояль';document.body.classList.remove('locked');
  root.innerHTML=`<main class="login-wrap"><section class="login-card"><a class="brand" href="/">Р<span>Рояль</span></a><h1>Кабинет владельца</h1><p>Введи почту своего аккаунта казино, мы пришлём код.</p><form id="login"><label>Почта<input name="email" type="email" autocomplete="username" required></label><p class="form-error" role="alert">${h(message)}</p><button class="primary" type="submit">Получить код</button></form><a href="/" class="muted">Вернуться в казино</a></section></main>`;
  document.querySelector<HTMLFormElement>('#login')!.onsubmit=async event=>{
    event.preventDefault();const form=event.currentTarget as HTMLFormElement,button=form.querySelector('button')!;button.disabled=true;
    try{
      const email=String(new FormData(form).get('email')),sent=await signIn(email);
      if(!sent){await start();return;}
      const card=form.closest<HTMLElement>('.login-card')!;
      mountCodeForm(card,sent,{title:'Подтверди вход',button:'Войти в кабинет',cancel:'Изменить почту',
        send:async()=>await signIn(email)??{retryIn:60,kept:false},submit:async code=>{await signIn(email,code);await start();},onCancel:()=>login()});
    }catch(error){form.querySelector('.form-error')!.textContent=(error as Error).message;button.disabled=false;}
  };
}
/** Signed in to the casino with an account that may not open the cabinet: whose it is and the way to another one, not the form of a stranger. */
async function turnedAway(error:unknown){
  const {status,message}=error as Error&{status?:number};
  if(status===401){login();return;}
  let person:{name:string;email:string}|undefined;
  if(status===403)try{person=(await(await fetch(apiUrl('/api/auth/me'),{credentials:API_CREDENTIALS,cache:'no-store'})).json()).account??undefined;}catch{/* The refusal itself is enough. */}
  if(!person){login(message);return;}
  document.title='Нет доступа · Рояль';document.body.classList.remove('locked');
  root.innerHTML=`<main class="login-wrap"><section class="login-card"><a class="brand" href="/">Р<span>Рояль</span></a><h1>Нет доступа</h1><p>Ты вошёл как <strong>${h(person.name)}</strong><br>${h(person.email)}</p><p>${h(message)}</p><button type="button" class="primary" data-logout>Войти с другой почтой</button><a href="/" class="muted">Вернуться в казино</a></section></main>`;
}
/** Without a code the server sends one and says when the next may be asked for. Nothing is returned once the session is open. */
async function signIn(email:string,code?:string):Promise<SentCode|undefined>{
  const response=await fetch(apiUrl('/api/auth/login'),{method:'POST',credentials: API_CREDENTIALS,headers:{'Content-Type':'application/json'},body:JSON.stringify({email,code})});
  const data=await response.json();if(response.ok)return;
  if(code===undefined&&['signup_code_required','signup_code_kept'].includes(data.code))return{retryIn:Number(response.headers.get('Retry-After'))||60,kept:data.code==='signup_code_kept'};
  throw new Error(data.error??'Не удалось войти.');
}
/** The session of the club is not enough: the cabinet opens by a code or a key and closes after half an hour without a request. */
let entered=false,lastRequest=Date.now();
async function lock(message=''){
  if(root.querySelector('.entry-card'))return;
  const closed=entered,back=tab;entered=false;sequence++;gatewaySequence++;profile=undefined;operations.clear();
  document.querySelectorAll<HTMLDialogElement>('body>dialog').forEach(el=>el.close());
  document.title='Вход · Рояль';document.body.classList.remove('locked');
  root.innerHTML=`<main class="login-wrap"><section class="login-card entry-card"><a class="brand" href="/">Р<span>Рояль</span></a><div class="entry-step"><p>Загружаем…</p></div><button type="button" class="text-button" data-logout>Выйти из аккаунта</button></section></main>`;
  try{
    const state:AdminAccessState=await request('access');account={...state.account,email:''};
    if(state.entered){await start(back);return;}
    mountEntry(root.querySelector<HTMLElement>('.entry-step')!,state,guarded,{message:message||(closed?'Кабинет закрылся: 30 минут не было действий.':''),done:()=>void start(back)});
  }catch(error){await turnedAway(error);}
}
/** Another tab may keep the cabinet open, so an idle one asks the server before it closes. */
async function checkIdle(){
  if(!entered||Date.now()-lastRequest<ADMIN_IDLE_MS)return;
  // Without an answer the figures leave the screen too: nobody has looked at them for half an hour.
  let open=false;try{open=(await request('access')).entered;}catch(error){open=(error as any).status===404;}
  if(!open)await lock();
}
window.setInterval(()=>{void checkIdle();if(entered&&tab!=='support'&&!document.hidden)void supportTab.watch();},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkIdle();});
/** Reading and typing make no requests of their own, so they keep the cabinet open from here. */
for(const type of ['pointerdown','keydown'])document.addEventListener(type,()=>{if(entered&&Date.now()-lastRequest>5*60_000)void api('session').catch(()=>undefined);},true);
let testMoney=false;
/** Whether the money on the screen is real: the cashier may run on test coins that look the same. */
const setTest=(value:boolean)=>{testMoney=value;const pill=document.querySelector<HTMLElement>('#environment');if(pill)pill.hidden=!value;};
const headAction=(html:string)=>{const slot=$('#head-slot');slot.innerHTML=html;return slot.querySelector<HTMLButtonElement>('button')!;};
const shared={api,notice:(message:string,error?:boolean)=>notice(message,error),modal:(html:string)=>modal(html),h,date};
const promoTab=createPromoTab({...shared,headAction,active:()=>tab==='promo'});
const gamesTab=createGamesTab({...shared,active:()=>tab==='games',report:()=>askReport('payments',{...period(),page:1,size:100})});
let unansweredTickets=0;
const drawUnanswered=()=>root.querySelectorAll<HTMLElement>('.support-count').forEach(el=>{
  const value=unansweredTickets;el.hidden=!value;el.textContent=value>99?'99+':String(value);el.setAttribute('aria-label','Ждут ответа: '+value);});
const supportTab=createSupportTab({...shared,active:()=>entered&&tab==='support',owner:()=>role==='admin',unanswered:value=>{unansweredTickets=value;drawUnanswered();}});
const supportSettings=createSupportSettings({...shared,active:()=>entered&&tab==='support-settings'});
const accessTab=createAccessTab({...shared,ask:guarded,active:()=>tab==='access'});
const casinoTab=createCasinoTab({...shared,money:u=>money(u),environment:test=>{if(test)setTest(true);},active:()=>entered&&tab==='casino'});
/** Who made an action: the automatic write-off of lost deposits has no account. */
const actorName=(id:string,name?:string|null)=>id===CHAIN_AUTO_ACTOR?'Автоматически':name||(id===account?.id?account!.name:id);

const NAV_ICON:Record<SectionId,IconName>={home:'home',players:'players',money:'money',support:'support',games:'games',promo:'promo',settings:'settings'};
const MAIN_ON_PHONE:readonly SectionId[]=['home','players','money'];
const onPhone=(id:SectionId)=>role==='operator'||MAIN_ON_PHONE.includes(id);
const SUPPORT_SIGN='<b class="nav-count support-count" hidden></b>';
/** The number of decisions that wait, or a dot when a network needs attention. */
const navSign=(id:SectionId|'more')=>id==='support'?SUPPORT_SIGN:role==='operator'?'':id==='home'?'<b class="nav-count" hidden></b>':id==='settings'||id==='more'?'<i class="nav-dot" role="img" aria-label="Сети требуют внимания" hidden></i>'+(id==='more'?SUPPORT_SIGN:''):'';
const navButton=(s:typeof SECTIONS[number])=>`<button data-tab="${s.tabs[0][0]}" data-section="${s.id}">${icon(NAV_ICON[s.id])}<span>${s.title}</span>${navSign(s.id)}</button>`;
function shell(){
  drawn=undefined;
  root.innerHTML=`<div class="layout"><aside class="sidebar"><a class="brand" href="/" title="Открыть казино">Р<span>Рояль</span></a><nav aria-label="Разделы">${sections().map(navButton).join('')}</nav><div class="sidebar-foot"><strong>${h(account!.name)}</strong><button class="text-button" data-logout>Выйти</button></div></aside>
  <main class="workspace"><header class="topbar"><h1></h1><span id="environment" class="badge review" ${testMoney?'':'hidden'}>Тестовые деньги</span><div class="header-actions"><div class="segment" id="range" role="group" aria-label="Период">${RANGE_ORDER.map(r=>`<button data-range="${r}">${RANGES[r as unknown as Range][0]}</button>`).join('')}</div><div id="head-slot"></div><button id="refresh" class="icon-button" aria-label="Обновить" title="Обновить">${icon('refresh')}</button></div></header>
  <div id="pending"></div><div id="tabs" class="tabs" role="group" aria-label="Части раздела"></div><section id="content"></section></main></div>
  <div class="bottom-nav" role="navigation" aria-label="Разделы">${sections().filter(s=>onPhone(s.id)).map(navButton).join('')}<button data-more-menu aria-expanded="false">${icon('more')}<span>Ещё</span>${navSign('more')}</button></div>
  <div id="more" class="more-menu" hidden>${sections().filter(s=>!onPhone(s.id)).map(navButton).join('')}<a href="/">Открыть казино</a><button data-logout>Выйти</button></div>
  <dialog id="modal"></dialog><div id="shade" hidden></div><aside id="profile" class="profile" role="dialog" aria-label="Карточка игрока" hidden></aside>`;
}
async function logout(){
  await fetch(apiUrl('/api/auth/logout'),{credentials:API_CREDENTIALS,method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>undefined);
  supportTab.forget();supportSettings.forget();unansweredTickets=0;role='admin';
  entered=false;account=undefined;profile=undefined;gateway=undefined;casinoView=undefined;tab='home';history.replaceState(null,'',place(tab));login();
}
function moreMenu(open:boolean){
  const menu=document.querySelector<HTMLElement>('#more');if(!menu)return;menu.hidden=!open;
  $('[data-more-menu]').setAttribute('aria-expanded',String(open));
}
function go(next:Tab){if(next!==tab)history.pushState(null,'',place(next));open(next);}
function open(next:Tab){tab=next;page=1;moreMenu(false);void load();}
/** The open part of the cabinet stands after # in the address: a reload and the Back button keep it, and no server sees it. */
const place=(id:Tab)=>location.pathname+location.search+(id==='home'?'':'#'+id);
const placed=():Tab=>{const id=location.hash.slice(1) as Tab;return SECTIONS.some(s=>s.tabs.some(([t])=>t===id))?id:'home';};
/** The first part of the cabinet for whoever has no page of that name. */
const allowedTab=(id:Tab):Tab=>has(id)?id:sections()[0].tabs[0][0];
window.addEventListener('popstate',()=>{
  const next=allowedTab(placed());if(!entered||next===tab)return;
  document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(el=>el.close());closeProfile();open(next);
});

// One listener for every link of the cabinet: the lists are drawn anew often and need no binding of their own.
root.addEventListener('click',event=>{
  const target=event.target as HTMLElement,el=target.closest<HTMLElement>('button,a,summary,tr[data-open]');
  if(!target.closest('#more,[data-more-menu]'))moreMenu(false);
  root.querySelectorAll<HTMLDetailsElement>('details.menu[open]').forEach(menu=>{if(!menu.contains(target)||target.closest('details.menu button'))menu.open=false;});
  if(target.id==='shade'){closeProfile();return;}
  if(!el)return;const d=el.dataset;
  if(d.logout!==undefined)void logout();
  else if(d.moreMenu!==undefined)moreMenu(document.querySelector<HTMLElement>('#more')!.hidden);
  else if(d.tab)go(d.tab as Tab);
  else if(d.range){ranges[sectionOf(tab).id]=(d.range==='all'?'all':Number(d.range)) as Range;delete list.from;delete list.to;page=1;fillFilters();void load();}
  else if(el.id==='refresh')void load();
  else if(d.player)void openProfile(d.player);
  else if(d.operation||d.open){const op=operations.get((d.operation??d.open)!);if(op)operationModal(op);}
  else if(d.page){page=Number(d.page);void load();}
  else if(d.game){list={game:d.game};searches.money='';source='payments';ranges.money=ranges.games;go('operations');}
  else if(d.openNetwork!==undefined){if(d.openNetwork)openedNetworks.add(d.openNetwork);scrollTo=d.openNetwork||undefined;go('gateway');}
  else if(d.more!==undefined){
    const facts=el.closest('.decision')!.querySelector<HTMLElement>('.decision-more')!;facts.hidden=!facts.hidden;
    el.textContent=facts.hidden?'Подробнее':'Свернуть';el.setAttribute('aria-expanded',String(!facts.hidden));
  }
});
root.addEventListener('toggle',event=>{
  const el=event.target as HTMLElement;if(!el.matches('.network-card'))return;
  if((el as HTMLDetailsElement).open)openedNetworks.add(el.dataset.network!);else openedNetworks.delete(el.dataset.network!);
},true);
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||document.querySelector('dialog[open]'))return;
  if(document.querySelector<HTMLElement>('#more')?.hidden===false)moreMenu(false);else if(profile||document.querySelector<HTMLElement>('#profile')?.hidden===false)closeProfile();
});

let scrollTo:string|undefined;
/** Every operation drawn since the sign-in, so its details open from any list. */
const operations=new Map<string,FinanceOperation>();
const period=():Pick<FinanceFilters,'from'>=>{const r=ranges[sectionOf(tab).id];return r===undefined||r==='all'?{}:{from:dayStart(day(Date.now()))-(r-1)*DAY};};
/** everyone: the list of players also needs those who only played; the other pages do not, and it costs more requests. */
async function askReport(which:FinanceSource,filters:FinanceFilters,playerQuery='',everyone=false):Promise<FinanceReport>{
  if(!sources[which])throw new Error(which==='payments'?'Касса сейчас не подключена.':'Архив старых платежей сейчас не подключён.');
  const result:FinanceReport=await api('report',{source:which,filters,playerQuery,...(everyone?{everyone}:{})});
  for(const r of result.rows)operations.set(r.id,r);
  setTest(result.environment==='test');return result;
}
const loadingView='<div class="loading"><span></span>Загружаем…</div>';
const failure=(message:string)=>`<div class="empty panel"><h2>Данные пока недоступны</h2><p>${h(message)}</p><button id="retry" class="primary">Повторить</button></div>`;
/** Draws a block anew and leaves open the details the owner opened in it. */
function redraw(el:HTMLElement,html:string){
  const key=(d:Element)=>`${(d.closest('[data-network]') as HTMLElement|null)?.dataset.network??''}|${d.className}`;
  const all=()=>Array.from(el.querySelectorAll<HTMLDetailsElement>('details[class]:not(.menu)')),open=new Set(all().filter(d=>d.open).map(key));
  el.innerHTML=html;all().forEach(d=>{if(open.has(key(d)))d.open=true;});
  el.querySelector<HTMLButtonElement>('#retry')?.addEventListener('click',()=>void load());
}
function header(){
  const section=sectionOf(tab);
  $('.topbar h1').textContent=section.title;document.title=section.title+' · Рояль';
  root.querySelectorAll<HTMLElement>('[data-section]').forEach(b=>{const on=b.dataset.section===section.id;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  $('[data-more-menu]').classList.toggle('active',!onPhone(section.id));
  const tabs=$('#tabs');tabs.hidden=section.tabs.length<2;
  tabs.innerHTML=tabs.hidden?'':section.tabs.filter(([id])=>shown(id)).map(([id,title,short])=>`<button data-tab="${id}" ${id===tab?'class="active" aria-current="true"':''}>${short?`<span class="long">${title}</span><span class="short">${short}</span>`:title}${id==='support'?SUPPORT_SIGN:''}</button>`).join('');drawUnanswered();
  const range=$('#range'),custom=listTab()&&(list.from!==undefined||list.to!==undefined);
  range.hidden=!(section.id==='home'||section.id==='players'||section.id==='games'||listTab());
  range.querySelectorAll<HTMLElement>('[data-range]').forEach(b=>{const on=!custom&&String(ranges[section.id])===b.dataset.range;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});
  $('#pending').innerHTML=pendingAction?'<div class="pending-action"><p>Есть действие без ответа сервера. Проверь его, прежде чем делать новое.</p><button id="resume-action" class="secondary">Проверить тем же номером</button></div>':'';
  document.querySelector<HTMLButtonElement>('#resume-action')?.addEventListener('click',()=>resumeAction(pendingAction!));
}
const resumeAction=(op:Record<string,any>)=>{const action=String(op.action);
  (action==='chain-resume'?resumeModal:action.startsWith('chain-payout-')?payoutModal:action==='chain-deposit-writeoff'?writeOffModal:action.startsWith('chain-deposit-')?depositModal:action==='chain-limit-set'?limitModal:actionModal)(op);};

async function load(){
  const run=++sequence,content=$('#content'),fresh=drawn!==tab,now=()=>run===sequence;
  drawn=tab;header();content.classList.toggle('updating',!fresh);
  if(fresh){$('#head-slot').innerHTML='';content.innerHTML=loadingView;window.scrollTo(0,0);}
  const chain=tab==='home'||tab==='gateway'||tab==='limits',status=role==='operator'?Promise.resolve():refreshGateway();
  if(tab!=='support')void supportTab.watch();
  try{
    if(tab==='promo')await promoTab.load(content);
    else if(tab==='support')await supportTab.load(content);
    else if(tab==='support-settings')await supportSettings.load(content);
    else if(tab==='games')await gamesTab.load(content);
    else if(tab==='casino')await casinoTab.load(content);
    else if(tab==='access')await accessTab.load(content);
    else if(tab==='home')await loadHome(content,status,now);
    else if(chain){
      await status;if(!now())return;if(!gateway)throw new Error(gatewayFault);
      if(gateway.networks.some(n=>n.test))setTest(true);
      redraw(content,tab==='gateway'?networksView(gateway,openedNetworks):limitsView(gateway));bindChain(content);
      if(scrollTo&&tab==='gateway')content.querySelector(`[data-network="${CSS.escape(scrollTo)}"]`)?.scrollIntoView({block:'start'});scrollTo=undefined;
    }else{
      if(fresh||!content.querySelector('#results')){content.innerHTML=listFrame();bindTools(content);}
      if(tab==='withdrawals')void status.then(()=>{if(now())drawWallets();});
      const html=tab==='audit'?await auditList():tab==='players'?await playerList():await operationsList();
      if(now())redraw($('#results'),html);
    }
  }catch(error){if(now())redraw(content.querySelector<HTMLElement>('#results')??content,failure((error as Error).message));}
  finally{if(now())content.classList.remove('updating');}
}
/** Decisions, the figures of the period and the last week; the figures and the networks come from different services, each is shown without the other. */
async function loadHome(content:HTMLElement,status:Promise<void>,now:()=>boolean){
  const whole=ranges.home==='all';
  const [all,part]=await Promise.allSettled([askReport('payments',{page:1,size:25}),whole?Promise.resolve(undefined):askReport('payments',{...period(),page:1,size:25}),status]);
  if(!now())return;
  const decisions=gateway?decisionsView(gateway):`<section class="panel decisions"><div class="section-head"><h2>Ждёт твоего решения</h2></div><p class="decisions-empty">Заявки не загрузились. ${h(gatewayFault)}</p></section>`;
  const fault=[all,part].find(r=>r.status==='rejected') as PromiseRejectedResult|undefined;
  redraw(content,decisions+(fault?failure((fault.reason as Error).message)
    :homeView((all as PromiseFulfilledResult<FinanceReport>).value,(part as PromiseFulfilledResult<FinanceReport|undefined>).value??(all as PromiseFulfilledResult<FinanceReport>).value,RANGES[ranges.home][1],casinoView)));
  bindChain(content);if(!fault)await loadFree();
}
/** The wallets the withdrawals are paid from. The list below does not wait for them. */
function drawWallets(){
  const el=document.querySelector<HTMLElement>('#wallets');if(!el)return;
  redraw(el,walletsView(gateway,gatewayFault));bindWallets(el,notice);
}
/** What the casino may take now. The networks answer slowly, so the page does not wait for it. */
async function loadFree(){
  try{casinoView=await api('chain/casino');}catch{casinoView=null;}
  const figure=document.querySelector<HTMLElement>('#free-figure');if(figure)figure.innerHTML=freeFigure(casinoView);
}
/** The number of decisions and the state of the networks in the menu follow every page. */
async function refreshGateway(){
  const run=++gatewaySequence;
  try{const result=await api('chain');if(run!==gatewaySequence)return;gateway=result;gatewayFault='';}
  catch(error){if(run!==gatewaySequence)return;gateway=undefined;gatewayFault=(error as Error).message;}
  const waiting=gateway?decisionCount(gateway):0,problems=gateway?networkProblems(gateway):[];
  root.querySelectorAll<HTMLElement>('.nav-count:not(.support-count)').forEach(el=>{el.hidden=!waiting;el.textContent=waiting>99?'99+':String(waiting);el.setAttribute('aria-label','Ждут решения: '+waiting);});
  root.querySelectorAll<HTMLElement>('.nav-dot').forEach(el=>{el.hidden=!problems.length;el.className='nav-dot '+(problems.some(p=>p.level==='critical')?'critical':'warning');});
}

// Lists: the search and the filters stay in place while the rows below them change.
type SearchKey=keyof typeof searches;
const searchKey=():SearchKey=>tab==='players'?'players':tab==='audit'?'audit':'money';
const option=(value:string,text:string,chosen:string|undefined)=>`<option value="${h(value)}" ${value===(chosen??'')?'selected':''}>${h(text)}</option>`;
const dateValue=(at:number|undefined,back=0)=>at===undefined?'':day(at-back);
const dateField=(name:'from'|'to',title:string,at:number|undefined)=>`<label>${title}<input name="${name}" type="date" value="${dateValue(at,name==='to'?DAY:0)}"></label>`;
const filterCount=()=>Object.values(list).filter(v=>v!==undefined).length+(source==='payments'?0:1);
const filterFields=()=>`${tab==='operations'?`<label>Операция<select name="kind">${option('','Все',list.kind)}${Object.entries(FINANCE_KINDS).map(([v,l])=>option(v,l,list.kind)).join('')}</select></label>`:''}
  <label>Игра<select name="game">${option('','Все игры',list.game)}${[...new Set([...Object.keys(gameNames),...(list.game?[list.game]:[])])].sort((a,b)=>gameTitle(a).localeCompare(gameTitle(b),'ru')).map(id=>option(id,gameTitle(id),list.game)).join('')}</select></label>
  <label>Соперник<select name="mode">${option('','Любой',list.mode)}${option('house','Казино',list.mode)}${option('pvp','Другой игрок',list.mode)}</select></label>
  <label>Статус<select name="status">${option('','Любой',list.status)}${Object.entries(FINANCE_STATUSES).map(([v,l])=>option(v,l.replace(' / ошибка',''),list.status)).join('')}</select></label>
  ${dateField('from','Дата от',list.from)}${dateField('to','Дата до',list.to)}
  <label>Сумма от<input name="minUnits" inputmode="decimal" placeholder="0,00" value="${list.minUnits?plain(list.minUnits):''}"></label><label>Сумма до<input name="maxUnits" inputmode="decimal" placeholder="Без предела" value="${list.maxUnits?plain(list.maxUnits):''}"></label>
  <label>Источник<select name="source">${Object.entries(SOURCE_NAMES).map(([v,l])=>option(v,l,source)).join('')}</select></label>
  <button type="button" class="secondary" data-reset>Сбросить</button>`;
function listFrame(){
  const search=`<input type="search" id="search" aria-label="Игрок" placeholder="Имя, почта или номер игрока" maxlength="254" autocomplete="off" value="${h(searches[searchKey()])}">`;
  if(tab==='players')return`<section class="panel"><div class="tools-row">${search}</div><div id="results">${loadingView}</div></section>`;
  if(tab==='audit')return`<section class="panel"><form id="audit-tools" class="tools-row">${search}${dateField('from','Дата от',auditDates.from)}${dateField('to','Дата до',auditDates.to)}</form><div id="results">${loadingView}</div></section>`;
  return`<div class="free-strip" id="free-figure">${freeFigure(casinoView)}</div>${tab==='withdrawals'?`<div id="wallets"><section class="panel">${loadingView}</section></div>`:''}<section class="panel"><div class="tools-row">${search}<div class="tools-buttons"><button class="secondary" id="toggle-filters" aria-expanded="${filtersOpen}"></button><button class="secondary" id="export">Скачать</button></div></div>
    <form id="filters" class="filters" ${filtersOpen?'':'hidden'}>${filterFields()}</form><div id="results">${loadingView}</div></section>`;
}
const filterButton=()=>{const b=document.querySelector<HTMLElement>('#toggle-filters');if(b)b.textContent=filtersOpen?'Скрыть фильтры':'Фильтры'+(filterCount()?` (${filterCount()})`:'');};
/** Writes the filters into their fields again: a period chosen above replaces the dates. */
function fillFilters(){const form=document.querySelector<HTMLFormElement>('#filters');if(form){form.innerHTML=filterFields();form.querySelector<HTMLButtonElement>('[data-reset]')!.onclick=resetFilters;}filterButton();}
function resetFilters(){list={};source='payments';page=1;fillFilters();void load();}
function bindTools(content:HTMLElement){
  const search=content.querySelector<HTMLInputElement>('#search')!,key=searchKey();let timer=0;
  const apply=()=>{window.clearTimeout(timer);const value=search.value.trim();if(value===searches[key])return;searches[key]=value;page=1;void load();};
  search.oninput=()=>{window.clearTimeout(timer);timer=window.setTimeout(apply,400);};
  search.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();apply();}};search.onchange=apply;
  const dates=content.querySelector<HTMLFormElement>('#audit-tools');
  if(dates){dates.onsubmit=event=>event.preventDefault();dates.onchange=event=>{if(event.target===search)return;try{auditDates=readDates(new FormData(dates));page=1;void load();}catch(error){notice((error as Error).message,true);}};}
  const form=content.querySelector<HTMLFormElement>('#filters');if(!form)return;
  fillFilters();form.onsubmit=event=>{event.preventDefault();applyFilters(form);};form.onchange=()=>applyFilters(form);
  content.querySelector<HTMLButtonElement>('#toggle-filters')!.onclick=event=>{filtersOpen=form.hidden;form.hidden=!filtersOpen;(event.currentTarget as HTMLElement).setAttribute('aria-expanded',String(filtersOpen));filterButton();};
  content.querySelector<HTMLButtonElement>('#export')!.onclick=event=>void exportList(event.currentTarget as HTMLButtonElement);
  if(casinoView===undefined&&matchMedia('(max-width: 900px)').matches)void loadFree();
}
function readDates(v:FormData):Pick<FinanceFilters,'from'|'to'>{
  const from=String(v.get('from')??''),to=String(v.get('to')??''),dates={...(from?{from:dayStart(from)}:{}),...(to?{to:dayStart(to)+DAY}:{})} as Pick<FinanceFilters,'from'|'to'>;
  if(dates.from!==undefined&&dates.to!==undefined&&dates.from>=dates.to)throw new Error('Первая дата позже последней.');return dates;
}
function applyFilters(form:HTMLFormElement){
  try{
    const v=new FormData(form),f:Record<string,unknown>={...readDates(v)};
    for(const key of ['game','mode','kind','status'])if(v.get(key))f[key]=v.get(key);
    for(const key of ['minUnits','maxUnits']){const raw=String(v.get(key)??'').replace(/\s/g,'');if(raw)f[key]=units(raw);}
    if(f.minUnits&&f.maxUnits&&BigInt(f.minUnits as string)>BigInt(f.maxUnits as string))throw new Error('Сумма «от» больше суммы «до».');
    list=f as ListFilters;source=v.get('source') as FinanceSource;page=1;filterButton();void load();
  }catch(error){notice((error as Error).message,true);}
}
/** The filters of the open part of «Деньги»: own dates replace the period above. */
function listFilters():Omit<FinanceFilters,'page'|'size'>{
  const own=list.from!==undefined||list.to!==undefined,{kind,...rest}=list;
  return{...(own?{}:period()),...rest,...(tab==='deposits'?{kind:'deposit' as const}:tab==='withdrawals'?{kind:'withdrawal' as const}:kind?{kind}:{})};
}
const cards=(head:string,rows:string,empty:string,columns:number,cls='')=>`<div class="table-scroll"><table class="cards ${cls}"><thead><tr>${head}</tr></thead><tbody>${rows||`<tr><td colspan="${columns}"><div class="table-empty">${empty}</div></td></tr>`}</tbody></table></div>`;
async function operationsList(){
  const r=report=await askReport(source,{...listFilters(),page,size:25},searches.money);
  const notes=[r.balances.games!==undefined&&tab==='operations'&&source==='payments'?'Ставки на деньги кассы сюда не входят, они в разделе «Игры».':'',
    r.totals.undated?`У ${count(r.totals.undated)} старых операций нет даты, их видно только за всё время.`:'',source==='mainnet'?'Архив старых платежей: только просмотр.':''].filter(Boolean);
  return cards('<th>Время</th><th>Игрок</th><th>Операция</th><th class="number">Сумма, USDT</th><th>Статус</th>',operationRows(r.rows),'Операций не найдено.',5,'operations')
    +pager(r.totals.count,page)+(notes.length?`<p class="panel-note">${notes.map(h).join(' ')}</p>`:'');
}
async function playerList(){
  const query=searches.players,filters:FinanceFilters={...period(),page,size:25};let found:Account[]|undefined,more=false;
  if(query){const result=await api('search',{query});found=result.rows as Account[];more=result.more;if(!found.length)return'<div class="table-empty">Игроки не найдены.</div>';filters.playerIds=found.map(p=>p.id);filters.page=1;}
  const r=report=await askReport('payments',filters,'',!found),known=new Map(r.players.map(p=>[p.id,p]));
  // A player found by name is shown even when there was no operation in this period.
  const rows:FinanceGroup[]=found?found.map(p=>({count:0,rounds:0,deposits:'0',withdrawals:'0',stakes:'0',payouts:'0',ggr:'0',adjustments:'0',fees:'0',purchases:'0',...known.get(p.id),id:p.id,name:p.name,email:p.email,level:known.get(p.id)?.level??p.level,blocked:p.blocked??known.get(p.id)?.blocked})):r.players;
  return cards('<th>Игрок</th><th class="number">Грейд</th><th class="number">Уровень</th><th class="number">Баланс</th><th class="number">Поставил</th><th class="number">Выиграл</th><th class="number">Казино</th><th>Операции</th>',rows.map(p=>{const wallet=r.wallets[p.id];
    return`<tr><td>${playerLink(p.id,p.name,p.email??'')}</td><td class="number" data-label="Грейд">${p.level?gradeOf(p.level):'нет'}</td><td class="number" data-label="Уровень">${h(p.level??'нет')}</td><td class="number main"><strong>${wallet?money(wallet.available):'<span class="muted">нет</span>'}</strong></td><td class="number" data-label="Поставил">${money(p.stakes)}</td><td class="number" data-label="Выиграл">${money(p.payouts)}</td><td class="number ${tone(p.ggr)}" data-label="Казино">${signed(p.ggr)}</td><td class="state"><span class="badge ${p.blocked?'review':'finished'}">${p.blocked?'Закрыты':'Открыты'}</span></td></tr>`;}).join(''),'За этот период никто не играл и не платил.',7,'players')
    +(found?'':pager(r.playerCount,page))+`<p class="panel-note">${more?'Показаны первые 25 игроков, уточни поиск. ':''}Суммы в USDT.</p>`;
}
const AUDIT_ACTION:Record<string,string>={'access-key-add':'Добавлен ключ входа','access-key-remove':'Удалён ключ входа','access-code':'Вход по запасному коду','access-codes':'Новые запасные коды','access-enter':'Вход в кабинет','access-confirm':'Подтверждение денег','support-assistant-on':'Помощник поддержки включён','support-assistant-off':'Помощник поддержки выключен','support-hints':'Изменены подсказки помощнику','support-limits':'Изменены лимиты помощника','support-operator-add':'Добавлен оператор поддержки','support-operator-remove':'Убран оператор поддержки','promo-active':'Промокод включён','promo-paused':'Промокод приостановлен','promo-recipients':'Список рассылки загружен','promo-mailing-start':'Рассылка запущена','promo-mailing-pause':'Рассылка на паузе',adjust:'Изменение баланса',block:'Операции приостановлены',unblock:'Операции открыты',refresh:'Проверка платежа','chain-resume':'Возобновление сети','chain-payout-approve':'Одобрение вывода','chain-payout-reject':'Отклонение вывода','chain-payout-mark-paid':'Вывод отмечен выплаченным','chain-payout-cancel-stuck':'Отмена зависшего вывода','chain-payout-resume':'Возобновление вывода','chain-deposit-credit':'Зачисление пополнения после проверки','chain-deposit-freeze':'Заморозка пополнения','chain-deposit-resolve':'Разбор пропавшего пополнения без списания','chain-deposit-writeoff':'Списание пропавшего пополнения','chain-deposit-return':'Возврат списанного пополнения','chain-limit-set':'Изменение лимита кассы','chain-casino-request':'Вывод денег казино','chain-casino-send':'Деньги казино отправлены','chain-casino-cancel':'Вывод денег казино отменён'};
/** Their audit rows name the owner in place of a player: the journal needs an account. */
const AUDIT_NO_PLAYER=new Set(['chain-resume','chain-payout-resume','chain-limit-set','chain-casino-request','chain-casino-send','chain-casino-cancel']);
const AUDIT_STATE:Record<string,string>={completed:'Выполнено',pending:'Начато',retry:'Нужна проверка',rejected:'Отклонено'};
async function auditList(){
  const wanted=searches.audit.toLowerCase(),found:Account[]=wanted?(await api('search',{query:searches.audit})).rows:[];
  // A whole address or number means one player, though it may also be a part of another address.
  const exact=found.find(p=>p.email.toLowerCase()===wanted||p.id===wanted),ids=exact?[exact]:found;
  if(searches.audit&&ids.length!==1)return`<div class="table-empty">${ids.length?'Нашлось несколько игроков. Укажи точную почту или номер одного.':'Игрок не найден.'}</div>`;
  const result:{count:number;rows:any[]}=await api('audit',{page,...auditDates,...(ids.length?{playerId:ids[0].id}:{})});
  return cards('<th>Время</th><th>Действие</th><th>Игрок</th><th>Кто</th><th>Причина</th><th>Состояние</th>',result.rows.map(r=>`<tr><td class="date-cell">${h(date(Number(r.created_at)))}</td><td><strong>${h(AUDIT_ACTION[r.action]??r.action)}</strong><small>${h(r.source==='chain'?'Сети':r.source==='access'?'Вход в кабинет':r.source==='promo'?'Промокоды':r.source==='support'?'Поддержка':SOURCE_NAMES[r.source as FinanceSource]??'Прежняя касса')}</small></td>
    <td data-label="Игрок">${r.source==='access'||r.source==='promo'||r.source==='support'||AUDIT_NO_PLAYER.has(r.action)?'<span class="muted">Без игрока</span>':playerLink(r.player_id,r.player_name)}</td><td class="actor" data-label="Кто">${h(actorName(r.actor_id,r.actor_name))}</td><td class="reason" data-label="Причина" title="Номер действия: ${h(r.command_id)}">${h(r.reason)||'<span class="muted">нет</span>'}</td><td class="state"><span class="badge ${r.state==='completed'?'finished':r.state==='rejected'?'failed':'review'}">${h(AUDIT_STATE[r.state]??r.state)}</span></td></tr>`).join(''),'Действий пока нет.',6,'audit')+pager(result.count,page);
}
const EXPORT_PAGES=50;
/** Everything the filters show, page after page, as one table for a spreadsheet. */
async function exportList(button:HTMLButtonElement){
  const which=source,filters=listFilters(),query=searches.money,found=new Map<string,FinanceOperation>();button.disabled=true;
  try{
    let total=1;
    // An operation made meanwhile moves the others one place on, so the same row may come twice.
    for(let p=1;p<=EXPORT_PAGES&&(p-1)*100<total;p++){button.textContent=p===1?'Готовим…':`Готовим ${Math.floor((p-1)*10000/total)}%`;const r=await askReport(which,{...filters,page:p,size:100},query);total=r.totals.count;if(!r.rows.length)break;for(const row of r.rows)found.set(row.id,row);}
    const rows=[...found.values()];
    if(!rows.length){notice('По этим фильтрам операций нет.',true);return;}
    // A text that begins as a formula is shown as text; an amount stays a number the spreadsheet can add up.
    const cell=(v:unknown)=>'"'+String(v??'').replace(/^[=+@\-]/,"'$&").replaceAll('"','""')+'"',amount=(v:string)=>'"'+plain(v)+'"';
    const lines=[[...['Дата МСК','ID операции','ID игрока','Имя','Почта','Тип','Игра','ID партии','Противник','Статус','Сумма USDT','Изменение баланса USDT','Ставка USDT','Выплата USDT','Транзакция','Автор','Причина','Монета и сеть'].map(cell)],
      ...rows.map(r=>[...[date(r.createdAt),r.id,r.playerId,r.playerName,r.playerEmail,FINANCE_KINDS[r.kind],r.game,r.roundId,r.mode==='house'?'Казино':r.opponentId,FINANCE_STATUSES[r.status]].map(cell),
        ...[r.amountUnits,r.deltaUnits,r.stakeUnits,r.payoutUnits].map(amount),...[r.txId&&hashBeside(r.address??'',r.txId),r.actorId&&actorName(r.actorId,r.actorName),r.reason,r.network?operationCoin(r):''].map(cell)])];
    const url=URL.createObjectURL(new Blob(['\uFEFF'+lines.map(r=>r.join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download=`royal-${which}-operations.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    if(total>EXPORT_PAGES*100)notice(`Скачаны первые ${count(rows.length)} операций из ${count(total)}. Сузь период, чтобы получить остальные.`,true);
  }catch(error){notice((error as Error).message,true);}
  finally{button.disabled=false;button.textContent='Скачать';}
}
async function openProfile(id:string){
  const el=$('#profile'),again=profile?.id===id&&!el.hidden,from=moneySource();
  el.hidden=false;$('#shade').hidden=false;document.body.classList.add('locked');if(!again)el.innerHTML=loadingView;
  const wanted=profile={...(again?profile:{}),id} as typeof profile,close=`<button id="close-profile" class="text-button">Закрыть</button>`;
  try{
    const person=await api('players/'+encodeURIComponent(id)),r=await askReport(from,{playerIds:[id],page:1,size:25});
    if(profile!==wanted||el.hidden)return;profile={...person,report:r};
    const wallet=r.wallets[id],t=r.totals,fact=(title:string,value:string)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`;
    redraw(el,`<header class="profile-person"><span class="avatar" aria-hidden="true">${h(person.name.slice(0,1).toUpperCase())}</span><div><h2>${h(person.name)}</h2><p>${h(person.email)}</p>${person.level ? `<p>Грейд ${gradeOf(person.level)} · Уровень ${h(person.level)}</p>` : ''}</div>${close}</header>
      <div class="profile-balance"><div><span>${from==='mainnet'?'Баланс в архиве, USDT':'Баланс, USDT'}</span><strong>${wallet?money(wallet.available):'Кошелёк не создан'}</strong></div><span class="badge ${person.blocked?'review':'finished'}">${person.blocked?'Операции приостановлены':'Операции открыты'}</span></div>
      ${person.blocked&&person.blockReason?`<p class="block-reason">${h(person.blockReason)}</p>`:''}
      <div class="profile-actions"><button id="adjust-player" class="primary" ${wallet&&from==='payments'?'':'disabled'}>Изменить баланс</button><button id="block-player" class="secondary">${person.blocked?'Открыть операции':'Приостановить операции'}</button></div>
      <dl class="profile-totals">${fact('Поставил',money(t.stakes))}${fact('Выиграл',money(t.payouts))}${fact('Казино',signed(t.ggr))}${t.purchases==='0'?'':fact('Покупки',money(t.purchases))}</dl>
      <details class="profile-more"><summary>Подробнее</summary><dl class="sums">${fact('Пополнил',money(t.deposits))}${fact('Вывел',money(t.withdrawals))}${wallet&&wallet.games!==undefined?fact('Сейчас в играх',money(wallet.games)):''}${fact('В заявках на вывод',money(wallet?.reserved??'0'))}${fact('В казино с',h(date(Number(person.joinedAt))))}${fact('Номер игрока',`<code>${h(person.id)}</code>`)}</dl></details>
      <h3>Последние операции</h3>${r.rows.length?operationList(r.rows):'<div class="table-empty">Операций пока не было.</div>'}
      ${t.count>r.rows.length||r.rows.length?`<button id="all-player-ops" class="secondary wide">Все операции игрока</button>`:''}`);
    el.querySelector<HTMLButtonElement>('#adjust-player')!.onclick=()=>actionModal({action:'adjust',playerId:id});
    el.querySelector<HTMLButtonElement>('#block-player')!.onclick=()=>actionModal({action:person.blocked?'unblock':'block',playerId:id});
    el.querySelector<HTMLButtonElement>('#all-player-ops')?.addEventListener('click',()=>{searches.money=id;list={};source=from;ranges.money='all';closeProfile();drawn=undefined;go('operations');});
  }catch(error){if(profile!==wanted)return;el.innerHTML=`<header class="profile-person"><div><h2>Карточка недоступна</h2><p>${h((error as Error).message)}</p></div>${close}</header>`;}
  const button=el.querySelector<HTMLButtonElement>('#close-profile')!;button.onclick=closeProfile;if(!again&&!document.querySelector('dialog[open]'))button.focus();
}
function closeProfile(){profile=undefined;const el=document.querySelector<HTMLElement>('#profile');if(el){el.hidden=true;el.innerHTML='';}document.querySelector('#shade')?.setAttribute('hidden','');document.body.classList.remove('locked');}
/** The buttons of the decisions, the networks and the limits. */
function bindChain(content:HTMLElement){
  content.querySelectorAll<HTMLButtonElement>('[data-limit]').forEach(b=>b.onclick=()=>{
    const l=gateway?.limits?.values.find(l=>l.name===b.dataset.limit&&l.network===b.dataset.limitNetwork);
    if(l)limitModal({name:l.name,network:l.network,networkName:l.networkName,fromUnits:l.units,lowest:l.lowest,highest:l.highest});
  });
  content.querySelectorAll<HTMLButtonElement>('[data-resume]').forEach(b=>b.onclick=()=>{
    const n=gateway?.networks.find(n=>n.id===b.dataset.resume);if(n?.halt)resumeModal({network:n.id,networkName:n.name,haltSeq:n.halt.seq,haltKind:n.halt.kind,haltedAt:n.halt.at});
  });
  content.querySelectorAll<HTMLButtonElement>('[data-payout-resume]').forEach(b=>b.onclick=()=>{
    const n=gateway?.payouts?.networks.find(n=>n.id===b.dataset.payoutResume);
    if(n?.stop)payoutModal({action:'chain-payout-resume',network:n.id,networkName:n.name,stopSeq:n.stop.seq,stoppedAt:n.stop.at,stopReason:n.stop.reason,stopSigner:n.stop.signer??null,stopSignerKind:n.stop.signerKind??'turnkey',signer:n.signer??null,block:n.block,blockDetail:n.blockDetail??null});
  });
  content.querySelectorAll<HTMLButtonElement>('[data-payout-action]').forEach(b=>b.onclick=()=>{
    const p=gateway?.payouts,id=b.dataset.payoutId;
    const r=p?.approvals.find(r=>r.id===id)??p?.networks.map(n=>n.queue.inflight?.payout).find(r=>r?.id===id)??p?.recent.find(r=>r.id===id);if(!r)return;
    const name=p!.networks.find(n=>n.id===r.network)?.name??gateway!.networks.find(n=>n.id===r.network)?.name??r.network;
    payoutModal({action:'chain-payout-'+b.dataset.payoutAction,payoutId:r.id,playerId:r.playerId,playerName:r.playerName??'',network:r.network,networkName:name,
      token:r.token,units:r.units,address:r.address,txHash:r.evidence?.kind==='transfer'?r.evidence.txHash:'',...(b.dataset.payoutAction==='approve'?{checked:payoutWarning(r)}:{})});
  });
  content.querySelectorAll<HTMLButtonElement>('[data-rollback-writeoff]').forEach(b=>b.onclick=async()=>{
    const r=gateway?.rollbacks?.find(r=>r.id===b.dataset.rollbackWriteoff);if(!r)return;
    b.disabled=true;try{await writeOffLost(r);}finally{b.disabled=false;}
  });
  content.querySelectorAll<HTMLButtonElement>('[data-rollback-resolve]').forEach(b=>b.onclick=()=>{
    const r=gateway?.rollbacks?.find(r=>r.id===b.dataset.rollbackResolve);if(!r)return;
    depositModal({action:'chain-deposit-resolve',depositId:r.id,playerId:r.playerId,playerName:r.playerName??'',network:r.network,
      networkName:gateway!.networks.find(n=>n.id===r.network)?.name??r.network,token:r.token,units:r.units,txHash:r.txHash,deposit:r.deposit,cause:r.cause??'rollback'});
  });
  content.querySelectorAll<HTMLButtonElement>('[data-rollback-return]').forEach(b=>b.onclick=()=>{
    const r=gateway?.rollbacks?.find(r=>r.id===b.dataset.rollbackReturn);if(!r)return;
    depositModal({action:'chain-deposit-return',depositId:r.id,playerId:r.playerId,playerName:r.playerName??'',network:r.network,
      networkName:gateway!.networks.find(n=>n.id===r.network)?.name??r.network,token:r.token,units:r.units,takenUnits:r.takenUnits,txHash:r.txHash});
  });
  content.querySelectorAll<HTMLButtonElement>('[data-deposit-action]').forEach(b=>b.onclick=()=>{
    const r=gateway?.depositChecks?.find(r=>r.id===b.dataset.depositId);if(!r)return;
    const name=gateway!.networks.find(n=>n.id===r.network)?.name??r.network;
    depositModal({action:'chain-deposit-'+b.dataset.depositAction,depositId:r.id,playerId:r.playerId,playerName:r.playerName??'',network:r.network,networkName:name,
      token:r.token,units:r.units,sender:r.sender,score:r.score,level:r.level,swept:r.swept,sweeping:r.sweeping,addressReplacedAt:r.addressReplacedAt,
      uncollectedUnits:r.uncollectedUnits,addressFrozen:r.addressFrozen,configured:gateway!.networks.some(n=>n.id===r.network)});
  });
}
function modal(html:string){const el=document.querySelector<HTMLDialogElement>('#modal')!;el.innerHTML=`<button class="close" aria-label="Закрыть">${icon('close')}</button>`+html;el.querySelector<HTMLButtonElement>('.close')!.onclick=()=>el.close();if(!el.open)el.showModal();return el;}
function operationModal(op:FinanceOperation){
  const el=modal(`<h2>${h(FINANCE_KINDS[op.kind])}</h2>${statusBadge(op)}<strong class="operation-amount">${money(op.amountUnits)} ${h(op.network?op.currency.toUpperCase():'USDT')}</strong><dl class="details">${[['Номер',op.id],['Игрок',op.playerName||op.playerId||'Без привязки'],['Источник',SOURCE_NAMES[moneySource()]],['Дата',date(op.createdAt)],['Игра',gameTitle(op.game)],['Партия',op.roundId],['Противник',op.mode==='house'?'Казино':op.opponentName||op.opponentId],['Ставка, USDT',op.kind==='game'?money(op.stakeUnits):''],['Выплата, USDT',op.kind==='game'?money(op.payoutUnits):''],['Комиссия PvP, доля игрока',BigInt(op.feeUnits)>0n?money(op.feeUnits)+' USDT':''],['Изменение баланса, USDT',money(op.deltaUnits)],['Статус сервиса',op.providerStatus],['Транзакция',hashBeside(op.address,op.txId)],['Монета',op.currency&&operationCoin(op)],['Адрес',op.address],['Автор корректировки',op.actorId&&actorName(op.actorId,op.actorName)],['Причина',op.reason]].filter(([,v])=>v).map(([k,v])=>`<div><dt>${h(k)}</dt><dd>${h(v)}</dd></div>`).join('')}</dl>`);
}
type PlayerWallet=FinanceReport['wallets'][string];
/** What a debit can take: the money the player has now, also the part in the casino games. */
const debitText=(wallet:PlayerWallet)=>`Можно списать до ${money(wallet.available)} USDT`+(BigInt(wallet.games??0)>0n?`, из них в играх ${money(wallet.games)} USDT`:'')+'.'
  +(BigInt(wallet.reserved)>0n?` Ещё ${money(wallet.reserved)} USDT в заявках на вывод: сначала отклони неотправленную заявку.`:'')
  +' Если игрок сейчас играет, сначала приостанови его денежные операции, иначе сумма успеет измениться.';
/** What a credit can give: only what the casino has above everything it owes players. */
const creditText=(b:FinanceReport['balances'])=>b.house===null?`Сколько можно начислить, сейчас не видно. ${b.note??''}`.trim()
  :(BigInt(b.house)>0n?`Можно начислить до ${money(b.house)} USDT: это свободный резерв казино.`:'Начислить сейчас нечего: всё, что есть у казино, уже принадлежит игрокам.')
    +(b.waiting!==undefined?` Ещё ${money(b.waiting)} USDT пополнений ждут подтверждения сети, повтори позже.`:BigInt(b.house)>0n?'':' Сначала пополни кошелёк казино.');
function actionModal(data:Record<string,any>){
  const op:Record<string,any>={id:crypto.randomUUID(),source:moneySource(),...data},isAdjust=op.action==='adjust',existing=!!data.id;
  const wallet:PlayerWallet|undefined=isAdjust&&!existing&&profile?.id===op.playerId?(profile as any)?.report?.wallets[op.playerId]:undefined;
  const balances:FinanceReport['balances']|undefined=wallet&&(profile as any)?.report?.balances;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const title=({adjust:'Изменить баланс',block:'Приостановить операции',unblock:'Открыть операции'} as any)[op.action];
  const explanation=isAdjust?'Начисление перемещает средства из свободного резерва казино игроку. Списание берёт деньги игрока и в играх, и в кассе и возвращает их в резерв. Прежние записи сохраняются.':op.action==='block'?'Новые денежные запросы игрока будут закрыты. Уже принятые платежи и завершение начатых партий продолжат обрабатываться.':'Действие и его автор сохранятся в истории.';
  const el=modal(`<h2>${h(title)}</h2><p>Игрок ${h(profile?.id===op.playerId?profile!.name:op.playerId)}</p><p class="action-explanation">${h(explanation)}</p><form id="action-form"><input name="playerId" type="hidden" value="${h(op.playerId)}">${isAdjust?`<label>Направление<select name="direction" ${existing?'disabled':''}><option value="credit" ${String(op.deltaUnits).startsWith('-')?'':'selected'}>Начислить из резерва казино</option><option value="debit" ${String(op.deltaUnits).startsWith('-')?'selected':''}>Списать в резерв казино</option></select></label><label>Сумма, USDT<input name="amount" inputmode="decimal" placeholder="0,00" required ${existing?'readonly':''} value="${existing?h(plain(String(op.deltaUnits).replace('-',''))):''}"></label>${balances?`<div class="credit-help"><p>${h(creditText(balances))}</p></div>`:''}${wallet?`<div class="debit-help" hidden><p>${h(debitText(wallet))}</p><button type="button" class="secondary" data-debit-all ${BigInt(wallet.available)>0n?'':'disabled'}>Списать всё доступное</button></div>`:''}`:''}<label>Причина<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><p class="form-error" role="alert"></p><button class="primary" type="submit">${existing?'Повторить то же действие':'Подтвердить действие'}</button></form><small class="muted" data-number>Номер: ${h(op.id)}</small>`);
  const form=el.querySelector<HTMLFormElement>('#action-form')!;
  // Not the first button of the form: that one fills in the whole amount of a debit.
  const send=form.querySelector<HTMLButtonElement>('button.primary')!;
  let submitted=existing,uncertain=existing;
  const help=form.querySelector<HTMLElement>('.debit-help'),way=form.querySelector<HTMLSelectElement>('[name="direction"]');
  if(help&&way){
    const gives=form.querySelector<HTMLElement>('.credit-help'),show=()=>{help.hidden=way.value!=='debit';if(gives)gives.hidden=way.value==='debit';};way.onchange=show;show();
    help.querySelector<HTMLButtonElement>('button')!.onclick=()=>{if(!submitted)form.querySelector<HTMLInputElement>('[name="amount"]')!.value=plain(wallet!.available);};
  }
  const lock=(on=true)=>{
    form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[name="amount"],[name="reason"]').forEach(input=>input.readOnly=on);
    if(way)way.disabled=on;send.textContent=on?'Повторить то же действие':'Подтвердить действие';
  };
  form.onsubmit=async event=>{
    event.preventDefault();const values=new FormData(form);send.disabled=true;
    let sent=false;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Укажи причину от 5 до 500 символов в одной строке.');
        if(isAdjust){const amount=units(String(values.get('amount')));if(BigInt(amount)===0n||BigInt(amount)>1000000000000n)throw new Error('Сумма должна быть больше нуля и не превышать 1 000 000 USDT.');op.deltaUnits=(values.get('direction')==='debit'?'-':'')+amount;}
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      sent=true;await api('actions',op);pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice('Действие выполнено и сохранено в истории.');
      if(profile?.id===op.playerId)void openProfile(op.playerId);void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      if(sent&&refusedUnsaved(error,uncertain)){pendingAction=undefined;localStorage.removeItem(actionKey());submitted=false;lock(false);op.id=crypto.randomUUID();el.querySelector('[data-number]')!.textContent='Номер: '+op.id;}
      else if(sent)uncertain=true;
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');send.disabled=false;
    }
  };
}
/**
 * The server refused a confirmed action before saving it: no confirmation, a form error, no access, too many tries, a number used with other
 * values. Nothing was recorded with this number, so the saved action is dropped and the owner fixes and sends again. Only when this number
 * was sent before without an answer (uncertain), or got no answer or a 5xx now, it stays saved to be checked again with the same number.
 */
const refusedUnsaved=(error:unknown,uncertain:boolean)=>{
  const e=error as {status?:number;rejectedCommandId?:string};
  return!uncertain&&!e.rejectedCommandId&&typeof e.status==='number'&&e.status>=400&&e.status<500;
};
/** Lifts the halt the owner saw. The command is saved before sending, so a lost answer is checked again with the same number. */
function resumeModal(data:Record<string,any>){
  const existing=!!data.id;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const op:Record<string,any>=existing?{...data}:{id:crypto.randomUUID(),action:'chain-resume',network:data.network,networkName:data.networkName,haltSeq:data.haltSeq,haltKind:data.haltKind,haltedAt:data.haltedAt,reason:''};
  const name=op.networkName||op.network,cause=(CHAIN_HALT_TEXT[op.haltKind as keyof typeof CHAIN_HALT_TEXT]??CHAIN_HALT_TEXT.unknown).title;
  const el=modal(`<h2>Возобновить сеть ${h(name)}</h2><p>Причина остановки: ${h(cause)}${op.haltedAt===null||op.haltedAt===undefined?'':' Остановлена '+h(date(Number(op.haltedAt)))+'.'}</p><p class="action-explanation">Поиск, страховка и подтверждения продолжатся с места остановки, пропущенные блоки будут прочитаны. Если причина не устранена, сеть остановится снова. Действие и его автор сохранятся в истории.</p><form id="resume-form"><label>Что проверено<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><p class="form-error" role="alert"></p><button class="primary" type="submit">${existing?'Повторить то же действие':'Возобновить сеть'}</button></form><small class="muted" data-number>Номер: ${h(op.id)}</small>`);
  const form=el.querySelector<HTMLFormElement>('#resume-form')!;
  let submitted=existing,uncertain=existing;
  const lock=(on=true)=>{form.querySelector<HTMLTextAreaElement>('[name="reason"]')!.readOnly=on;form.querySelector('button')!.textContent=on?'Повторить то же действие':'Возобновить сеть';};
  form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector<HTMLButtonElement>('button')!,values=new FormData(form);button.disabled=true;
    let sent=false;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Опиши, что проверено: от 5 до 500 символов в одной строке.');
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      sent=true;await api('chain/resume',{id:op.id,network:op.network,haltSeq:op.haltSeq,reason:op.reason});
      pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice(`Сеть ${name} возобновлена. Действие сохранено в истории.`);void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      if(sent&&refusedUnsaved(error,uncertain)){pendingAction=undefined;localStorage.removeItem(actionKey());submitted=false;lock(false);op.id=crypto.randomUUID();el.querySelector('[data-number]')!.textContent='Номер: '+op.id;}
      else if(sent)uncertain=true;
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');button.disabled=false;
    }
  };
}
/** What each payout action does, for the confirmation: title, button, explanation and the notice after it. */
const PAYOUT_ACTIONS:Record<string,{path:string;title:string;button:string;reason:string;explain:string;done:string}>={
  'chain-payout-approve':{path:'approve',title:'Одобрить вывод',button:'Одобрить вывод',reason:'Почему вывод можно отправить',
    explain:'Вывод встанет в очередь сети и уйдёт с кошелька казино на адрес игрока. Отменить отправленный перевод нельзя.',done:'Вывод одобрен и встал в очередь сети.'},
  'chain-payout-reject':{path:'reject',title:'Отклонить вывод',button:'Отклонить вывод',reason:'Причина отклонения',
    explain:'Сервис сначала проверит перевод у обоих провайдеров. Деньги вернутся на доступный баланс игрока только после успешного отклонения. Если проверить перевод не удастся, сумма останется в резерве.',done:'Вывод отклонён, деньги вернулись игроку.'},
  'chain-payout-mark-paid':{path:'mark-paid',title:'Отметить вывод выплаченным',button:'Отметить выплаченным',reason:'Что проверено',
    explain:'Сервис проверит транзакцию у обоих провайдеров: в ней должен быть перевод из кошелька казино на адрес вывода ровно на сумму вывода. После этого вывод станет выплаченным, деньги игроку не вернутся.',done:'Вывод отмечен выплаченным.'},
  'chain-payout-cancel-stuck':{path:'cancel-stuck',title:'Отменить зависший вывод',button:'Отменить зависший вывод',reason:'Причина отмены',
    explain:'Кошелёк казино отправит себе пустую транзакцию с номером зависшего вывода. Деньги вернутся игроку, когда она станет окончательной. Если зависший перевод всё же пройдёт первым, вывод станет выплаченным.',done:'Отмена запрошена. Деньги вернутся игроку, когда отмена станет окончательной.'},
  'chain-payout-resume':{path:'resume',title:'Возобновить вывод',button:'Возобновить вывод',reason:'Что проверено',
    explain:'Остановка снимется: подпись выводов в сети продолжится, новые заявки снова принимаются. Если кошелёк казино снова отправит чужую транзакцию, вывод остановится снова.',done:'Остановка вывода в сети снята.'},
};
/**
 * A decision on a payout or the resume of payouts in a network. Like the network resume, the command is saved before sending,
 * so an answer that did not arrive is checked again with the same number and never makes a second decision.
 */
function payoutModal(data:Record<string,any>){
  const existing=!!data.id,info=PAYOUT_ACTIONS[data.action];if(!info)return;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const op:Record<string,any>=existing?{...data}:{id:crypto.randomUUID(),...data,reason:''};
  const resume=op.action==='chain-payout-resume',mark=op.action==='chain-payout-mark-paid',name=op.networkName||op.network;
  // Resuming lifts only the stop: another reason the network is switched off stays until it is fixed.
  const other=resume&&op.block&&op.block!=='stopped'?inNetworkWords(op.network,chainPayoutBlockText(op.block,op.blockDetail??null)):'';
  const explain=other?`Остановка снимется, но вывод в сети останется выключенным, пока не исправлено: ${other} До этого новые заявки не принимаются и выводы не подписываются.`
    :resume&&op.stopSigner?'Остановка снимется. Перед первой новой подписью сервис сделает пробную подпись'+(op.signer==='server'?' на запасном сервере подписи':' в Turnkey')+': если причина не исправлена, вывод во всех сетях снова остановится.'
    :inNetworkWords(op.network??'',info.explain);
  const facts=resume?`<p>Сеть ${h(name)}. ${h(inNetworkWords(op.network,chainPayoutStopText(op.stopSigner?{signer:op.stopSigner,signerKind:op.stopSignerKind}:null,op.signer??null)))}${op.stoppedAt===null||op.stoppedAt===undefined?'':' Остановлен '+h(date(Number(op.stoppedAt)))+'.'}</p>`
    :`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Сумма</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Адрес</dt><dd><code class="full-address">${h(op.address)}</code></dd></div><div><dt>Вывод</dt><dd><code>${h(op.payoutId)}</code></dd></div></dl>${op.checked?`<p class="payout-checked"><span class="badge ${h(op.checked.tone)}">${h(op.checked.note)}</span>${op.checked.hint?`<span class="warning">${h(op.checked.hint)}</span>`:''}</p>`:''}`;
  const el=modal(`<h2>${h(info.title)}${resume?' в сети '+h(name):''}</h2>${facts}<p class="action-explanation">${h(explain)} Действие и его автор сохранятся в истории.</p><form id="payout-form">${mark?`<label>Хеш транзакции<input name="txHash" required pattern="(0x)?[0-9a-fA-F]{64}" maxlength="66" spellcheck="false" autocomplete="off" value="${h(op.txHash??'')}" ${existing?'readonly':''}></label>`:''}<label>${h(info.reason)}<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><p class="form-error" role="alert"></p><button class="primary ${op.action==='chain-payout-reject'||op.action==='chain-payout-cancel-stuck'?'danger':''}" type="submit">${existing?'Повторить то же действие':h(info.button)}</button></form>`);
  const form=el.querySelector<HTMLFormElement>('#payout-form')!;
  let submitted=existing,uncertain=existing;
  const lock=(on=true)=>{
    form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[name="reason"],[name="txHash"]').forEach(input=>input.readOnly=on);
    form.querySelector('button')!.textContent=on?'Повторить то же действие':info.button;
  };
  form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector<HTMLButtonElement>('button')!,values=new FormData(form);button.disabled=true;
    let sent=false;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Укажи причину от 5 до 500 символов в одной строке.');
        if(mark){// The explorer of TRON writes a hash without 0x.
          op.txHash=String(values.get('txHash')).trim().replace(/^(?=[0-9a-fA-F]{64}$)/,'0x');if(!/^0x[0-9a-fA-F]{64}$/.test(op.txHash))throw new Error('Хеш транзакции: 64 символа 0-9, a-f, перед ними может стоять 0x.');}
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      const body=resume?{id:op.id,network:op.network,stopSeq:op.stopSeq,reason:op.reason}
        :{id:op.id,payoutId:op.payoutId,playerId:op.playerId,reason:op.reason,...mark?{txHash:op.txHash}:{}};
      sent=true;const result=await api('chain/payouts/'+info.path,body);
      pendingAction=undefined;localStorage.removeItem(actionKey());el.close();
      notice((result?.replayed||result?.result?.replayed?'Это действие уже было выполнено с этим номером. ':'')+info.done+' Действие сохранено в истории.');void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      // Refused before it was saved: nothing to check again, a new number for the corrected action.
      if(sent&&refusedUnsaved(error,uncertain)){pendingAction=undefined;localStorage.removeItem(actionKey());submitted=false;lock(false);op.id=crypto.randomUUID();}
      else if(sent)uncertain=true;
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');button.disabled=false;
    }
  };
}
/** Each decision on a held deposit, for the confirmation; what it does is said by the deposit (chainDepositCreditText, chainDepositFreezeText). */
const DEPOSIT_ACTIONS:Record<string,{path:string;title:string;button:string;reason:string;done:string}>={
  'chain-deposit-credit':{path:'credit',title:'Зачислить пополнение',button:'Зачислить',reason:'Почему пополнение можно зачислить',
    done:'Решение сохранено, пополнение пошло обычным путём.'},
  'chain-deposit-freeze':{path:'freeze',title:'Заморозить пополнение',button:'Заморозить',reason:'Причина заморозки',
    done:'Пополнение заморожено.'},
  'chain-deposit-resolve':{path:'resolve',title:'Завершить разбор пропавшего пополнения',button:'Завершить разбор',reason:'Что проверено',
    done:'Разбор завершён, выводы игрока больше не ждут это пополнение.'},
  'chain-deposit-return':{path:'return',title:'Вернуть списанное пополнение',button:'Вернуть игроку',reason:'Почему деньги возвращаются',
    done:'Деньги возвращены игроку.'},
};
/**
 * A decision on a deposit the risk check holds. As with payouts, the command is saved before sending, so an answer that did not arrive is
 * checked again with the same number and never makes a second decision.
 */
function depositModal(data:Record<string,any>){
  const existing=!!data.id,info=DEPOSIT_ACTIONS[data.action];if(!info)return;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const op:Record<string,any>=existing?{...data}:{id:crypto.randomUUID(),...data,reason:''};
  const name=op.networkName||op.network,freeze=op.action==='chain-deposit-freeze',resolve=op.action==='chain-deposit-resolve',back=op.action==='chain-deposit-return';
  const risk=op.score===null||op.score===undefined?'не получена':`${op.score}${op.level?', '+op.level:''}`;
  const facts=back?`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Пополнение</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Вернётся игроку</dt><dd>${money(op.takenUnits??'0')} USD</dd></div><div><dt>Транзакция</dt><dd><code class="full-address">${h(shownHash(op.network??'',op.txHash))}</code></dd></div></dl>`
    :resolve?`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Сумма</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Что с пополнением</dt><dd>${h(chainRollbackText({deposit:op.deposit??null,state:op.cause==='settings'?'provisional':'rolled_back',cause:op.cause}))}</dd></div><div><dt>Транзакция</dt><dd><code class="full-address">${h(shownHash(op.network??'',op.txHash))}</code></dd></div></dl>`
    :`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Сумма</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Отправитель</dt><dd><code class="full-address">${h(op.sender)}</code></dd></div><div><dt>Оценка риска</dt><dd>${h(risk)}</dd></div><div><dt>Пополнение</dt><dd><code>${h(op.depositId)}</code></dd></div></dl>`;
  // Each decision explains itself by the deposit: where a freeze leaves the money and what it costs the casino, a new address only from the
  // current one; a credit on an address another freeze keeps out of sweeps is covered by the casino.
  const explain=back?CHAIN_ROLLBACK_RETURN_TEXT:resolve?chainRollbackCloseText({deposit:op.deposit??null}):freeze?chainDepositFreezeText({swept:op.swept,sweeping:op.sweeping,addressReplacedAt:op.addressReplacedAt,uncollectedUnits:op.uncollectedUnits},date,money,op.configured!==false)
    :chainDepositCreditText({addressFrozen:op.addressFrozen,units:op.units,token:op.token},money);
  const el=modal(`<h2>${h(info.title)}</h2>${facts}<p class="action-explanation">${h(explain)} Действие и его автор сохранятся в истории.</p><form id="deposit-form"><label>${h(info.reason)}<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><p class="form-error" role="alert"></p><button class="primary ${freeze?'danger':''}" type="submit">${existing?'Повторить то же действие':h(info.button)}</button></form>`);
  const form=el.querySelector<HTMLFormElement>('#deposit-form')!;
  let submitted=existing,uncertain=existing;
  const lock=(on=true)=>{form.querySelector<HTMLTextAreaElement>('[name="reason"]')!.readOnly=on;form.querySelector('button')!.textContent=on?'Повторить то же действие':info.button;};
  form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector<HTMLButtonElement>('button')!,values=new FormData(form);button.disabled=true;
    let sent=false;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Укажи причину от 5 до 500 символов в одной строке.');
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      sent=true;const result=await api('chain/deposits/'+info.path,{id:op.id,depositId:op.depositId,playerId:op.playerId,reason:op.reason});
      pendingAction=undefined;localStorage.removeItem(actionKey());el.close();
      notice((result?.replayed||result?.result?.replayed?'Это действие уже было выполнено с этим номером. ':'')+info.done+' Действие сохранено в истории.');void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      if(sent&&refusedUnsaved(error,uncertain)){pendingAction=undefined;localStorage.removeItem(actionKey());submitted=false;lock(false);op.id=crypto.randomUUID();}
      else if(sent)uncertain=true;
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');button.disabled=false;
    }
  };
}
/** The calculation of the write-off comes first: the owner sees what is taken and what is left before the confirmation. */
async function writeOffLost(r:ChainRollbackRow){
  if(pendingAction){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  try{
    const plan=await api('chain/deposits/writeoff-plan',{depositId:r.id,playerId:r.playerId}) as WriteOffCalculation;
    writeOffModal({action:'chain-deposit-writeoff',depositId:r.id,playerId:r.playerId,playerName:r.playerName??'',networkName:gateway?.networks.find(n=>n.id===r.network)?.name??r.network,
      token:r.token,txHash:r.txHash,plan});
  }catch(error){notice((error as Error).message,true);}
}
/**
 * The write-off of a deposit that never arrived: the withdrawals of its money are cancelled, it is debited with what was won on it and the
 * review is closed, all or nothing. With own money in the balance nobody can tell what was won with which, so the owner chooses. As with
 * the other decisions, the command is saved before sending and an answer that did not arrive is checked again with the same number.
 */
function writeOffModal(data:Record<string,any>){
  const existing=!!data.id;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const op:Record<string,any>=existing?{...data}:{id:crypto.randomUUID(),...data,mode:data.plan.choice?'':'all',reason:''},plan=op.plan as WriteOffCalculation;
  const row=(title:string,value:string,note='')=>`<div><dt>${title}</dt><dd>${value}${note?`<small>${note}</small>`:''}</dd></div>`,won=BigInt(plan.resultUnits),above=(v:string)=>BigInt(v)>0n;
  const where=[above(plan.gamesUnits)?'в играх '+money(plan.gamesUnits):'',above(plan.inPayoutsUnits)?'в заявках на вывод '+money(plan.inPayoutsUnits):''].filter(Boolean).join(', ');
  const sums=row('Пропавшее пополнение',money(plan.units))+row(won<0n?'Проиграно в играх после него':'Выиграно в играх после него',money(String(won<0n?-won:won)))
    +row('Свои деньги игрока',money(plan.ownUnits),'без этого пополнения и игр после него')
    +(above(plan.otherUnits)?row('Другие пополнения без подтверждения сети',money(plan.otherUnits)):'')
    +row('Сейчас у игрока',money(plan.totalUnits),where)+(above(plan.signedUnits)?row('Уже отправлено игроку',money(plan.signedUnits),'эти деньги не вернуть'):'');
  const total=(s:WriteOffSumView)=>(above(s.takeUnits)?`Спишется <strong>${money(s.takeUnits)} USD</strong>, у игрока останется <strong>${money(s.leftUnits)} USD</strong>.`
      :'Списывать нечего: этих денег у игрока уже нет. Разбор закроется, и его выводы больше не будут ждать.')
    +(s.cancel.length?` ${s.cancel.length===1?'Заявка на вывод':'Заявки на вывод'} ${s.cancel.map(p=>money(p.units)).join(', ')} USD ${s.cancel.length===1?'отменится':'отменятся'}.`:'');
  const option=(mode:'all'|'deposit',title:string)=>`<label class="writeoff-option"><input type="radio" name="mode" value="${mode}" required ${op.mode===mode?'checked':''} ${existing?'disabled':''}><span><strong>${title}</strong>${total(plan[mode])}</span></label>`;
  const what=plan.choice?`<fieldset class="writeoff-choice"><legend>Выиграно вперемешку со своими деньгами. Что списать?</legend>${option('all','Пополнение и весь выигрыш после него')}${option('deposit','Только пополнение, выигрыш оставить')}</fieldset>`
    :`<p class="writeoff-total">${total(plan.all)}</p>`;
  const el=modal(`<h2>Списать пропавшее пополнение</h2><dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Пополнение</dt><dd>${money(plan.units)} ${h(op.token)}, ${h(op.networkName)}</dd></div><div><dt>Транзакция</dt><dd><code class="full-address">${h(shownHash(op.network??'',op.txHash))}</code></dd></div></dl><p class="action-explanation">${h(CHAIN_WRITE_OFF_TEXT)}</p><dl class="writeoff-sums">${sums}</dl><form id="writeoff-form">${what}<label>Что проверено<textarea name="reason" required minlength="5" maxlength="500" placeholder="Например: перевода нет в обозревателе блоков" ${existing?'readonly':''}>${h(op.reason)}</textarea></label><p class="form-error" role="alert"></p><button class="primary danger" type="submit">${existing?'Повторить то же действие':'Списать и закрыть разбор'}</button></form>`);
  const form=el.querySelector<HTMLFormElement>('#writeoff-form')!,button=form.querySelector<HTMLButtonElement>('button')!;
  let submitted=existing,uncertain=existing;
  const lock=(on=true)=>{form.querySelector<HTMLTextAreaElement>('[name="reason"]')!.readOnly=on;form.querySelectorAll<HTMLInputElement>('[name="mode"]').forEach(i=>i.disabled=on);
    button.textContent=on?'Повторить то же действие':'Списать и закрыть разбор';};
  form.onsubmit=async event=>{
    event.preventDefault();const values=new FormData(form);button.disabled=true;
    let sent=false;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();if(plan.choice)op.mode=String(values.get('mode')??'');
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Напиши, что проверено: от 5 до 500 символов в одной строке.');
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      sent=true;const answer=await api('chain/deposits/writeoff',{id:op.id,depositId:op.depositId,playerId:op.playerId,mode:op.mode,reason:op.reason});
      pendingAction=undefined;localStorage.removeItem(actionKey());el.close();
      const taken=answer?.result?.takenUnits as string|undefined;
      notice((answer?.replayed||answer?.result?.replayed?'Это действие уже было выполнено с этим номером. ':'')+(taken===undefined?'Пополнение списано':above(taken)?`Списано ${money(taken)} USD`:'Списывать было нечего')
        +', разбор завершён. Действие сохранено в истории.');void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      if(sent&&refusedUnsaved(error,uncertain)){pendingAction=undefined;localStorage.removeItem(actionKey());submitted=false;lock(false);op.id=crypto.randomUUID();}
      else if(sent)uncertain=true;
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');button.disabled=false;
    }
  };
}
/**
 * A new number for a limit of the cashier. The command carries the number the owner saw, so a change made meanwhile elsewhere refuses it. As
 * with payouts, it is saved before sending: an answer that did not arrive is checked again with the same number and changes nothing twice.
 */
function limitModal(data:Record<string,any>){
  const existing=!!data.id;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const {lowest,highest,...fields}=data,op:Record<string,any>=existing?fields:{id:crypto.randomUUID(),action:'chain-limit-set',...fields,units:'',reason:''};
  const name=op.name as ChainLimitName,range=lowest&&highest?inNetworkWords(op.network??'',chainLimitRange({name,lowest,highest},u=>money(u))):'';
  const el=modal(`<h2>${h(CHAIN_LIMIT_TITLE[name]??'Лимит')}${op.networkName?', '+h(op.networkName):''}</h2><p>Сейчас <strong>${chainLimitAmount(name,op.fromUnits,u=>money(u))}</strong>. ${h(CHAIN_LIMIT_HINT[name]??'')}</p><p class="action-explanation">${h(CHAIN_LIMIT_EFFECT[name]??'')} Изменение и его автор сохранятся в истории.</p><form id="limit-form"><label>${name==='casino-share'?'Новый процент':'Новая сумма, USD'}<input name="units" inputmode="decimal" required maxlength="14" autocomplete="off" value="${existing?h(money(op.units)):''}" ${existing?'readonly':''}>${range?`<small>${h(range)}</small>`:''}</label><label>Комментарий, если нужен<textarea name="reason" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><p class="form-error" role="alert"></p><button class="primary" type="submit">${existing?'Повторить то же действие':'Изменить лимит'}</button></form>`);
  const form=el.querySelector<HTMLFormElement>('#limit-form')!;
  let submitted=existing,uncertain=existing;
  const lock=(on=true)=>{
    form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[name="units"],[name="reason"]').forEach(input=>input.readOnly=on);
    form.querySelector('button')!.textContent=on?'Повторить то же действие':'Изменить лимит';
  };
  form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector<HTMLButtonElement>('button')!,values=new FormData(form);button.disabled=true;
    let sent=false;
    try{
      if(!submitted){
        op.units=units(String(values.get('units')));op.reason=String(values.get('reason')).trim();
        const fault=chainLimitFault({name,units:op.fromUnits,lowest,highest},BigInt(op.units),u=>money(u));if(fault)throw new Error(inNetworkWords(op.network??'',fault));
        if(op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Комментарий до 500 символов в одной строке.');
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      sent=true;const result=await api('chain/limits',{id:op.id,name:op.name,network:op.network,fromUnits:op.fromUnits,units:op.units,reason:op.reason});
      pendingAction=undefined;localStorage.removeItem(actionKey());el.close();
      notice((result?.replayed||result?.result?.replayed?'Это действие уже было выполнено с этим номером. ':'')
        +chainLimitChangeText({name,networkName:op.networkName,beforeUnits:op.fromUnits,units:op.units},u=>money(u))+'. Касса уже работает по новому числу.');void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      if(sent&&refusedUnsaved(error,uncertain)){pendingAction=undefined;localStorage.removeItem(actionKey());submitted=false;lock(false);op.id=crypto.randomUUID();}
      else if(sent)uncertain=true;
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');button.disabled=false;
    }
  };
}
async function start(first:Tab=placed()){
  try{
    const session=await api('session');account=session.account;sources=session.sources;role=session.role==='operator'?'operator':'admin';keysUsed=session.keys===true;first=allowedTab(first);
    try{
      const saved=JSON.parse(localStorage.getItem(actionKey())??'null');
      // An action of a removed payment method has no answer any more and would hold back every new one.
      if(saved?.action==='refresh'||saved?.source==='nile')localStorage.removeItem(actionKey());
      else if(saved&&saved.id&&(saved.playerId||saved.action==='chain-resume'||saved.action==='chain-payout-resume'||saved.action==='chain-limit-set'))pendingAction=saved;}catch{pendingAction=undefined;}
    entered=true;tab=first;history.replaceState(null,'',place(first));shell();await load();
  }catch(error){if((error as any).code!=='admin_locked')await turnedAway(error);}
}
void start();
