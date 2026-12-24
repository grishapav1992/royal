import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import './style.css';
import { FINANCE_KINDS,FINANCE_SOURCES,FINANCE_STATUSES,type FinanceSource,type FinanceReport,type FinanceOperation,type FinanceFilters,type FinanceGroup } from '../shared/financeAdmin';
import { CHAIN_ALERT_LEVEL,CHAIN_ROLLBACK_RETURN_TEXT,chainRollbackReturnable,chainTelegramText,CHAIN_PAYOUT_SAFE_TEXT,chainPayoutBlockText,chainPayoutStopText,chainSafeLines,chainSanctionsLines,chainSignerDailyLine,chainSignerText,chainStandbyLine,chainPayoutWaitText,type ChainPayoutSafeCause,type ChainPayoutSignerStatus,CHAIN_DEPOSIT_HOLD_TEXT,CHAIN_DEPOSIT_NO_REQUEST_TEXT,CHAIN_HALT_TEXT,CHAIN_PAYOUT_BLOCK_TEXT,CHAIN_SWEEP_STUCK_MS,CHAIN_SWEEP_WAIT_FALLBACK,CHAIN_SWEEP_WAIT_TEXT,CHAIN_USAGE_LABELS,chainAlertText,chainAttention,chainDepositCreditText,chainDepositFreezeText,chainDepositFrozenText,chainDepositOldAddressText,chainStrandedText,chainNativeAmount,chainPayoutReviewText,chainRollbackText,chainSweepRule,shortPayout,chainRollbackCloseText,CHAIN_WRITE_OFF_TEXT,type ChainGatewayStatus,type ChainRollbackRow,type ChainNetworkStatus,type ChainDepositCheckRow,type ChainPayoutCheck,type ChainPayoutChecks,type ChainPayoutNetworkStatus,type ChainPayoutRow,type ChainPayoutState,type ChainPayoutWait,type ChainProviderRole,type ChainProviderSpare,type ChainSweepNetworkStatus,type ChainSweepWaitReason,type ChainUsageKind } from '../shared/chainGatewayAdmin';
import {AUTO_WRITE_OFF_AFTER_MS,AUTO_WRITE_OFF_BURST,CHAIN_AUTO_ACTOR,type WriteOffCalculation,type WriteOffSumView} from '../shared/chainWriteOff';
import {gameNames} from './gameNames';
import {createPromoTab} from './promo';
import {createRiskTab} from './risk';
import {limitsView} from './limits';
import {createCasinoTab} from './casino';
import {CHAIN_LIMIT_EFFECT,CHAIN_LIMIT_HINT,CHAIN_LIMIT_TITLE,chainLimitChangeText,chainLimitFault,chainLimitRange,type ChainLimitName} from '../shared/chainLimits';

const root=document.querySelector<HTMLDivElement>('#admin-app')!;
const gameTitle=(id:string)=>gameNames[id]??id;
const h=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const money=(value:string|null|undefined)=>{
  if(value===null||value===undefined)return 'Не подтверждено';
  const n=BigInt(value),abs=n<0n?-n:n,fraction=(abs%1000000n).toString().padStart(6,'0').replace(/0+$/,'').padEnd(2,'0');
  return(n<0n?'−':'')+(abs/1000000n).toLocaleString('ru-RU')+','+fraction;
};
/** The amount as the owner types it: no spaces between thousands. */
const plain=(value:string)=>money(value).replace(/\s/g,'');
const date=(at:number|null)=>at===null?'Дата не сохранена':new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}).format(at);
const units=(raw:string)=>{
  const v=raw.trim().replace(',','.');if(!/^\d{1,7}(\.\d{1,6})?$/.test(v))throw new Error('Укажи сумму с точностью до шести знаков.');
  const[a,b='']=v.split('.');return(BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'))).toString();
};
type Account={id:string;name:string;email:string;blocked?:boolean;joinedAt?:number;blockReason?:string};
let account:Account|undefined,report:FinanceReport|undefined,source:FinanceSource='payments',tab='overview',page=1,busy=false,sequence=0;
let sources:Record<FinanceSource,boolean>={payments:false,mainnet:false},coverage='',profile:Account|undefined;
let filters:FinanceFilters={page:1,size:25},playerQuery='',audit:{count:number;rows:any[]}|undefined;
let pendingAction:Record<string,any>|undefined;
let gateway:ChainGatewayStatus|undefined,gatewaySequence=0;
const actionKey=()=>`royal-finance-action:${account?.id}`;

async function api(path:string,body?:unknown){
  let response:Response,result:any;
  try{
    response=await fetch(apiUrl('/api/admin/'+path),{credentials: API_CREDENTIALS,cache:'no-store',method:body===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json',...(account?{'x-royal-admin-account':account.id}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    result=await response.json();
  }catch{throw new Error('Ответ сервера не получен. Проверь соединение и повтори запрос.');}
  if(!response.ok){const error=new Error(result.error??'Запрос не выполнен.') as Error&{status:number;rejectedCommandId?:string};error.status=response.status;error.rejectedCommandId=result.rejectedCommandId;throw error;}return result;
}
const promoTab=createPromoTab({api,notice:(message,error)=>notice(message,error),modal:html=>modal(html),h,date,active:()=>tab==='promo'});
const riskTab=createRiskTab({api,notice:(message,error)=>notice(message,error),modal:html=>modal(html),h,date,active:()=>tab==='risk'});
const casinoTab=createCasinoTab({api,notice:(message,error)=>notice(message,error),modal:html=>modal(html),h,date,money:u=>money(u),active:()=>tab==='casino'});
function notice(message:string,error=false){
  let el=document.querySelector('#notice');if(!el){el=document.createElement('div');el.id='notice';el.setAttribute('role','status');document.body.append(el);}
  el.className=error?'notice error':'notice';el.textContent=message;window.setTimeout(()=>el?.remove(),7000);
}
function login(message=''){
  root.innerHTML=`<main class="login-wrap"><section class="login-card"><a class="brand" href="/">Р<span>Рояль</span></a><span class="eyebrow">КАБИНЕТ ВЛАДЕЛЬЦА</span><h1>Финансы под контролем</h1><p>Войди своим аккаунтом казино. Доступ открыт назначенным администраторам.</p><form id="login"><label>Почта<input name="email" type="email" autocomplete="username" required></label><label>Пароль<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert">${h(message)}</p><button class="primary" type="submit">Войти в кабинет <span>↗</span></button></form><a href="/" class="muted">Вернуться в казино</a></section><aside class="login-aside"><span>РОЯЛЬ / ФИНАНСЫ</span><div class="orbit"></div><h2>Каждая операция.<br>Каждый игрок.</h2><p>Реальные и тестовые средства.<br>Единая история движения денег.</p></aside></main>`;
  document.querySelector<HTMLFormElement>('#login')!.onsubmit=async event=>{
    event.preventDefault();const form=event.currentTarget as HTMLFormElement,button=form.querySelector('button')!;button.disabled=true;
    try{
      const values=new FormData(form),response=await fetch(apiUrl('/api/auth/login'),{method:'POST',credentials: API_CREDENTIALS,headers:{'Content-Type':'application/json'},body:JSON.stringify({email:values.get('email'),password:values.get('password')})});
      const data=await response.json();if(!response.ok)throw new Error(data.error??'Не удалось войти.');
      await start();
    }catch(error){form.querySelector('.form-error')!.textContent=(error as Error).message;button.disabled=false;}
  };
}
function shell(){
  root.innerHTML=`<div class="layout"><aside class="sidebar"><a class="brand" href="/">Р<span>Рояль<small>ФИНАНСОВЫЙ КАБИНЕТ</small></span></a><span class="nav-label">РАБОЧЕЕ МЕСТО</span><nav>${[['overview','◫','Сводка'],['gateway','⬡','Шлюз'],['operations','⇄','Операции'],['players','♙','Игроки'],['games','◇','Игры'],['audit','☷','Действия'],['promo','✦','Промокоды'],['risk','◎','Банк и лимиты'],['limits','⇕','Лимиты кассы'],['casino','◆','Деньги казино']].map(([id,icon,title])=>`<button data-tab="${id}"><i>${icon}</i>${title}${id==='gateway'?'<span class="nav-dot" role="img" aria-label="Шлюз требует внимания" hidden></span>':''}</button>`).join('')}</nav><div class="sidebar-note"><span class="lock-icon">◈</span><strong>Доступ владельца</strong><p>Денежные действия сохраняются в журнале.</p></div><div class="account"><span class="avatar">${h(account!.name.slice(0,1))}</span><div><strong>${h(account!.name)}</strong><small>${h(account!.email)}</small></div><button id="logout" aria-label="Выйти" title="Выйти">↗</button></div></aside>
  <main class="workspace"><header class="topbar"><div><span class="eyebrow">РОЯЛЬ / УПРАВЛЕНИЕ</span><h1>Финансы казино<span class="title-dot"></span></h1><p>Движение средств, игроки и результаты игр</p></div><div class="header-actions"><a href="/">Открыть казино ↗</a><button id="refresh" class="secondary">↻ Обновить</button><button id="mobile-logout" class="text-button mobile-only">Выйти</button></div></header>
  <section class="filters panel" aria-label="Фильтры"><div class="filter-top"><label class="source-label">Денежный контур<select id="source">${Object.entries(FINANCE_SOURCES).map(([id,name])=>`<option value="${id}">${h(name)}</option>`).join('')}</select></label><div class="range-buttons" aria-label="Быстрый период"><button data-range="1">Сегодня</button><button data-range="7">7 дней</button><button data-range="30">30 дней</button><button data-range="all" class="selected">Всё время</button></div><span class="timezone">Время: Москва</span></div>
  <form id="filters"><label>Игрок<input id="player-query" placeholder="Имя, почта или ID" maxlength="254" autocomplete="off"></label><label>Дата от<input id="from" type="date"></label><label>Дата до<input id="to" type="date"></label><label>Игра<input id="game" list="game-options" placeholder="Все игры" maxlength="80"><datalist id="game-options"></datalist></label><label>Противник<select id="mode"><option value="">Любой</option><option value="house">Казино</option><option value="pvp">Другой игрок</option></select></label><label>Операция<select id="kind"><option value="">Все операции</option>${Object.entries(FINANCE_KINDS).map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select></label><label>Статус<select id="status"><option value="">Любой статус</option>${Object.entries(FINANCE_STATUSES).map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select></label><label>Сумма от, USDT<input id="min" inputmode="decimal" placeholder="0,00"></label><label>Сумма до, USDT<input id="max" inputmode="decimal" placeholder="Без лимита"></label><div class="filter-actions"><button class="primary">Применить</button><button id="reset-filters" type="button" class="text-button">Сбросить</button></div></form></section>
  <div id="gateway-alert" class="gateway-alert" hidden></div><div id="source-state" role="status"></div><section id="content" aria-live="polite"></section><footer class="footer"><span id="updated"></span><span>Точный учёт USDT · Демо исключено</span></footer></main></div><dialog id="modal"></dialog><aside id="profile" class="profile" hidden aria-label="Карточка игрока"></aside><div id="shade" hidden></div>`;
  document.querySelector<HTMLSelectElement>('#source')!.value=source;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button=>button.onclick=()=>{tab=button.dataset.tab!;page=1;void load();});
  document.querySelector<HTMLButtonElement>('#refresh')!.onclick=()=>void load();
  document.querySelector<HTMLButtonElement>('#logout')!.onclick=async()=>{await fetch(apiUrl('/api/auth/logout'),{ credentials: API_CREDENTIALS,method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});account=undefined;profile=undefined;document.querySelector('#shade')?.setAttribute('hidden','');login();};
  document.querySelector<HTMLButtonElement>('#mobile-logout')!.onclick=()=>document.querySelector<HTMLButtonElement>('#logout')!.click();
  document.querySelector<HTMLSelectElement>('#source')!.onchange=event=>{source=(event.target as HTMLSelectElement).value as FinanceSource;page=1;closeProfile();void load();};
  document.querySelector<HTMLFormElement>('#filters')!.onsubmit=event=>{event.preventDefault();applyFilters();};
  document.querySelector<HTMLButtonElement>('#reset-filters')!.onclick=()=>{document.querySelector<HTMLFormElement>('#filters')!.reset();playerQuery='';filters={page:1,size:25};page=1;void load();};
  document.querySelectorAll<HTMLButtonElement>('[data-range]').forEach(button=>button.onclick=()=>{
    const now=new Date(),today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
    const end=document.querySelector<HTMLInputElement>('#to')!,start=document.querySelector<HTMLInputElement>('#from')!;
    if(button.dataset.range==='all'){end.value='';start.value='';}else{
      end.value=today;const startAt=new Date(Date.parse(today+'T00:00:00+03:00')-(Number(button.dataset.range)-1)*86400000);
      start.value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(startAt);
    }
    document.querySelectorAll('[data-range]').forEach(el=>el.classList.toggle('selected',el===button));applyFilters();
  });
  document.querySelector('#shade')!.addEventListener('click',closeProfile);
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.querySelector<HTMLDialogElement>('#modal')?.open)closeProfile();});
}
function applyFilters(){
  try{
    const value=(id:string)=>document.querySelector<HTMLInputElement>('#'+id)!.value.trim();
    const f:FinanceFilters={page:1,size:25};
    if(value('from'))f.from=Date.parse(value('from')+'T00:00:00+03:00');
    if(value('to'))f.to=Date.parse(value('to')+'T00:00:00+03:00')+86400000;
    if(f.from!==undefined&&f.to!==undefined&&f.from>=f.to)throw new Error('Проверь границы периода.');
    for(const key of ['game','mode','kind','status'] as const)if(value(key))(f as any)[key]=key==='game'?(Object.entries(gameNames).find(([,title])=>title.toLowerCase()===value(key).toLowerCase())?.[0]??value(key)):value(key);
    if(value('min'))f.minUnits=units(value('min'));if(value('max'))f.maxUnits=units(value('max'));
    if(f.minUnits&&f.maxUnits&&BigInt(f.minUnits)>BigInt(f.maxUnits))throw new Error('Минимальная сумма больше максимальной.');
    filters=f;playerQuery=value('player-query');page=1;void load();
  }catch(error){notice((error as Error).message,true);}
}
async function load(){
  const run=++sequence;busy=true;report=undefined;audit=undefined;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button=>button.classList.toggle('active',button.dataset.tab===tab));
  document.querySelector<HTMLElement>('.filters')!.hidden=tab==='promo'||tab==='risk'||tab==='casino';
  if(tab==='risk'){busy=false;document.querySelector('#source-state')!.innerHTML='';void refreshGateway();await riskTab.load(document.querySelector<HTMLElement>('#content')!);return;}
  if(tab==='casino'){busy=false;document.querySelector('#source-state')!.innerHTML='';void refreshGateway();await casinoTab.load(document.querySelector<HTMLElement>('#content')!);return;}
  if(tab==='promo'){busy=false;document.querySelector('#source-state')!.innerHTML='';void refreshGateway();await promoTab.load(document.querySelector<HTMLElement>('#content')!);return;}
  document.querySelector('#content')!.innerHTML='<div class="loading"><span></span>Загружаем подтверждённые данные…</div>';
  document.querySelector('#source-state')!.innerHTML='';
  document.querySelector<HTMLElement>('.filters')!.hidden=tab==='gateway'||tab==='limits';
  const chain=tab==='gateway'||tab==='limits';
  if(!chain)void refreshGateway();else gatewaySignals();
  try{
    if(chain){
      const result=await api('chain');if(run!==sequence)return;gatewaySequence++;gateway=result;gatewaySignals();
      if(gateway!.networks.some(n=>n.test))document.querySelector('#source-state')!.innerHTML='<div class="source-banner test"><span class="environment">ТЕСТОВАЯ СЕТЬ</span><span>Монеты здесь ничего не стоят. Настоящих денег в этом шлюзе нет.</span></div>';
    }else if(tab==='audit'){
      const ids=playerQuery?(await api('search',{query:playerQuery})).rows:[];
      if(playerQuery&&ids.length!==1)throw new Error('Для истории действий укажи точную почту или ID одного игрока.');
      const result=await api('audit',{page,from:filters.from,to:filters.to,...(ids.length?{playerId:ids[0].id}:{})});if(run!==sequence)return;audit=result;
    }else{
      if(!sources[source])throw new Error('Этот денежный контур сейчас не подключён. Выбери другой контур.');
      const result=await api('report',{source,filters:{...filters,page},playerQuery});if(run!==sequence)return;report=result;
    }
    busy=false;render();
  }catch(error){
    if(run!==sequence)return;busy=false;
    if(chain){gatewaySequence++;gateway=undefined;gatewaySignals();}
    document.querySelector('#content')!.innerHTML=`<div class="empty panel"><span class="empty-icon">◈</span><h2>Данные пока недоступны</h2><p>${h((error as Error).message)}</p><button id="retry" class="primary">Повторить проверку</button></div>`;
    document.querySelector<HTMLButtonElement>('#retry')!.onclick=()=>void load();
  }
}
/** The dot on the tab and the banner on other tabs follow the current gateway state. A failed check hides both. */
async function refreshGateway(){
  const run=++gatewaySequence;
  try{const result=await api('chain');if(run!==gatewaySequence)return;gateway=result;}catch{if(run!==gatewaySequence)return;gateway=undefined;}
  gatewaySignals();
}
function gatewaySignals(){
  const items=gateway?chainAttention(gateway,Date.now()):[],level=items[0]?.level??'';
  const dot=document.querySelector<HTMLElement>('.nav-dot'),banner=document.querySelector<HTMLElement>('#gateway-alert');
  if(!dot||!banner)return;
  dot.hidden=!items.length;dot.className='nav-dot '+level;
  banner.hidden=!items.length||tab==='gateway';banner.className='gateway-alert '+level;
  banner.innerHTML=items.length?`<span class="gateway-alert-icon" aria-hidden="true">◎</span><p><strong>Криптошлюз требует внимания.</strong> ${h(items[0].text)}${items.length>1?` <span class="more">и ещё ${items.length-1}</span>`:''}</p><button id="open-gateway" class="secondary">Открыть шлюз</button>`:'';
  banner.querySelector<HTMLButtonElement>('#open-gateway')?.addEventListener('click',()=>{tab='gateway';page=1;void load();});
}
const count=(n:number)=>n.toLocaleString('ru-RU');
const capital=(text:string)=>text.slice(0,1).toUpperCase()+text.slice(1);
const shortHash=(hash:string)=>hash.length>14?hash.slice(0,6)+'…'+hash.slice(-4):hash;
const USAGE_ORDER:ChainUsageKind[]=['search','safety','retry','receipt','head','chain','sweep','payout','again'];
const ALERT_LEVEL_TEXT={critical:['failed','Важно'],warning:['review','Предупреждение'],info:['finished','Сведения']} as const;
/** Russian noun form after a number: one, few (2-4) or many. */
const plural=(n:number,one:string,few:string,many:string)=>{const a=Math.abs(n)%100,b=a%10;return a>10&&a<20?many:b===1?one:b>=2&&b<=4?few:many;};
const SWEEP_BADGE:Record<ChainSweepWaitReason|'open',readonly[string,string]>={open:['pending','Собирает'],gas:['failed','Нужен газ'],factory:['failed','Не запускается'],
  sweeper:['failed','Не запускается'],signer:['failed','Не запускается'],rejected:['failed','Не запускается'],fee:['review','Ждёт цены газа'],budget:['review','Ждёт предела запросов'],
  reverted:['review','Пауза после отката'],estimate:['review','Пауза'],retry:['review','Повтор'],off:['off','Выключен'],amount:['finished','Ждёт суммы']};
// foreign: another transaction of the gas payer took the sweep's number, so the key may be used outside the service (alert sweep-key).
const SWEEP_STATE={open:['pending','Идёт'],final:['finished','Собран'],reverted:['failed','Откатился'],rejected:['failed','Отвергнут'],foreign:['failed','Перебит другой транзакцией']} as const;
/** How many sweeps the gas payer can pay: none below the reserve one sweep needs, then one more per average fee. Null when unknown. */
function sweepsLeft(balance:bigint|null,reserve:bigint|null,per:bigint|null){
  if(balance===null||reserve===null||per===null)return null;
  return balance<reserve?0:1+Number((balance-reserve)/per);
}
function providerUsage(n:ChainNetworkStatus,role:ChainProviderRole){
  const u=n.usage[role],label=role==='primary'?'Основной провайдер':'Второй провайдер',pct=u.budget>0?Math.floor(u.requests*100/u.budget):0;
  // The meter cannot pass its maximum; the exact count stays in the text. A report from before sweeping has no sweep count.
  return`<div class="usage"><p><strong>${label}:</strong> ${count(u.requests)} из ${count(u.budget)} запросов (${pct}%)</p><div class="meter ${pct>=100?'full':pct>=80?'high':''}" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="${u.budget}" aria-valuenow="${Math.min(u.requests,u.budget)}" aria-valuetext="${count(u.requests)} из ${count(u.budget)} запросов"><span style="width:${Math.min(pct,100)}%"></span></div><small>${USAGE_ORDER.map(k=>`${capital(CHAIN_USAGE_LABELS[k])} ${count(u.byKind[k]??0)}`).join(' · ')} · Отказы ${count(u.failed)}</small>${spareText(u.spare)}</div>`;
}
/** The spare behind a provider: whether it is there, checked, or working now. */
function spareText(s:ChainProviderSpare|undefined){
  if(!s)return'';
  const text=s.state==='works'?`Не отвечает, с ${date(s.since??0)} вместо него работает запасной узел`:s.state==='bad'?'Запасной узел не прошёл проверку, подменить нечем'
    :s.state==='ready'?'Запасной узел готов':'Запасного узла нет';
  return`<small class="spare ${s.state==='works'||s.state==='bad'?'warning':''}">${h(text)}</small>`;
}
/** The sweep to the casino wallet in a network card: why it waits, what lies on player addresses, the open transaction and the gas payer. */
function sweepBlock(w:ChainSweepNetworkStatus){
  // A reason of a newer payment service still gets a neutral badge and text, never the calm 'Ждёт суммы'.
  const [state,label]=(w.open?SWEEP_BADGE.open:w.wait?SWEEP_BADGE[w.wait.reason]??['review','Пауза']:SWEEP_BADGE.amount);
  // A balance shown next to its threshold is rounded down and the threshold up, so a balance below it never reads as the same figure.
  const coin=(wei:string|null,round?:'up'|'down')=>`${chainNativeAmount(wei,round)} ${h(w.symbol)}`;
  const reason=w.wait?.reason??(w.enabled?undefined:'off');
  // The budget wait ends at 03:00 Moscow, as its text says; a retry shows since when it repeats; the others their next try.
  const tail=w.wait?.reason==='retry'&&w.wait.since!==null?` Повторяется с ${h(date(w.wait.since))}.`
    :w.wait&&w.wait.until!==null&&!['amount','off','signer','budget','retry'].includes(w.wait.reason)?` Следующая попытка ${h(date(w.wait.until))}.`:'';
  const line=(title:string,value:string,level='')=>`<li class="${level}"><span>${title}:</span> <strong>${value}</strong></li>`;
  const wei=(value:string|null|undefined,positive=false)=>(positive?/^[1-9][0-9]{0,77}$/:/^[0-9]{1,78}$/).test(value??'')?BigInt(value!):null;
  const balance=wei(w.gas.balanceWei),o=w.open;
  // No count while the sweeper itself says the gas is short: the badge already says so.
  const left=w.wait?.reason==='gas'?null:sweepsLeft(balance,wei(w.gas.reserveWei,true),wei(w.gas.perSweepWei,true));
  const lowWei=wei(w.gas.lowWei),low=(w.enabled||!!o)&&balance!==null&&lowWei!==null&&balance<lowWei;
  return`<section class="network-sweep"><div class="sweep-title"><h4>Сбор в кошелёк казино</h4><span class="badge ${state}">${label}</span></div>`
    +(reason?`<p class="sweep-wait ${state}">${h(CHAIN_SWEEP_WAIT_TEXT[reason]??CHAIN_SWEEP_WAIT_FALLBACK)}${tail}</p>`:'')
    +(o?`<div class="sweep-open"><strong>Идёт сбор ${o.id}: ${money(o.expectedUnits)} ${h(o.token)} с ${count(o.addresses)} ${plural(o.addresses,'адреса','адресов','адресов')}</strong><span>Транзакция <code title="${h(o.txHash)}">${h(shortHash(o.txHash))}</code>: попытка ${count(o.attempts)}, ${o.minedBlock===null?`отправлена ${h(date(o.acceptedAt??o.createdAt))}, ждёт блока`:`в блоке ${count(o.minedBlock)}, ждёт окончательного подтверждения`}</span></div>`:'')
    +(w.enabled&&!o?`<p class="sweep-rule">${h(chainSweepRule(w,Date.now(),money,date))}</p>`:'')
    +`<ul class="network-stats sweep-stats">${w.waiting.length?w.waiting.map(t=>line('На адресах игроков',`${money(t.units)} ${h(t.token)} на ${count(t.addresses)} ${plural(t.addresses,'адресе','адресах','адресах')}${t.oldestAt!==null?', самый старый перевод '+h(date(t.oldestAt)):''}`)).join(''):line('На адресах игроков','несобранных пополнений нет')}`
    +w.tokenWaits.map(t=>`<li class="critical"><strong>Монета ${h(t.token)} не переводится, проверка до ${h(date(t.until))}</strong></li>`).join('')
    +`<li class="sweep-address ${low?'warning':''}"><span>Адрес оплаты комиссий:</span> <code class="full-address">${h(w.payer)}</code><small>${balance===null?'Остаток ещё не проверялся':`Остаток <strong>${coin(w.gas.balanceWei,'down')}</strong>, проверен ${h(date(w.gas.checkedAt))}`}, порог ${coin(w.gas.lowWei,'up')}${left===null?'':left===0?', не хватит на следующий сбор':`, хватит примерно на ${count(left)} ${plural(left,'сбор','сбора','сборов')}`}</small></li>`
    +`<li class="sweep-address"><span>Кошелёк казино:</span> <code class="full-address">${h(w.treasury)}</code></li>`
    +line('За 7 дней',`${count(w.week.sweeps)} ${plural(w.week.sweeps,'сбор','сбора','сборов')}, ${money(w.week.units)} USD, комиссия ${coin(w.week.feeWei)}`)
    +line('Заморожено адресов',count(w.frozen.count)+(w.frozen.recent?`, за 7 дней ${count(w.frozen.recent)}`:''),w.frozen.recent?'critical':w.frozen.count?'warning':'')+`</ul></section>`;
}
// Payouts to players: why a network takes no requests or sends nothing now, as a badge of the card block.
const PAYOUT_BADGE:Record<ChainPayoutWait|'open'|'sending'|'stopped'|'blocked'|'off'|'mainnet',readonly[string,string]>={open:['finished','Открыт'],sending:['pending','Отправляет'],
  stopped:['failed','Остановлен'],blocked:['failed','Выключен'],off:['off','Выключен'],mainnet:['off','Закрыт'],tokens:['failed','Нужны монеты'],gas:['failed','Нужен газ'],factory:['failed','Не запускается'],
  rejected:['failed','Отвергнут'],fee:['review','Ждёт цены газа'],estimate:['review','Пауза'],'gas-cap':['review','Пауза'],nonce:['review','Повтор'],check:['review','Повтор проверки'],
  budget:['review','Ждёт предела запросов'],retry:['review','Повтор'],limit:['review','Суточный лимит'],previous:['review','Ждёт прежнюю транзакцию'],
  payment:['review','Ждёт одобрения'],deposit:['review','Ждёт пополнение'],signer:['review','Ждёт подпись'],'signer-daily':['failed','Предел подписи'],safe:['review','Ждёт проверки Safe']};
const PAYOUT_STATE:Record<ChainPayoutState,readonly[string,string]>={checking:['pending','Проверка'],approval:['review','Ждёт решения'],queued:['pending','В очереди'],
  sending:['pending','Отправляется'],sent:['pending','В сети'],paid:['finished','Выплачен'],rejected:['failed','Отклонён'],cancelled:['off','Отменён'],failed:['failed','Откатился']};
const PAYOUT_END:Record<string,string>={player:'отменён игроком',owner:'отклонён владельцем','owner-mark':'отмечен выплаченным владельцем','owner-cancel':'зависший отменён владельцем',
  deposit:'отменён: пополнение пропало из сети и списано','check-blacklist':'адрес в чёрном списке эмитента','check-sanctions':'адрес в санкционном списке','check-address':'адрес нельзя использовать для вывода',
  reverted:'перевод откатился в сети, деньги вернулись игроку'};
const CHECK_TEXT:Record<ChainPayoutCheck,string>={clean:'чисто',listed:'адрес в списке',skipped:'пропущена (тестовая сеть)',failed:'не ответила, повторяется'};
/** A payout transaction signed this long ago and not in a block may be cancelled by the owner (PAYOUT_STUCK_ALERT_MS of the payment service). */
const stuckPayout=(p:ChainPayoutNetworkStatus,now:number)=>{const f=p.queue.inflight;return!!f&&f.seenBlock===null&&f.signedAt!==null&&now-f.signedAt>=CHAIN_SWEEP_STUCK_MS;};
/** One limit of the last 24 hours against its configured value, as a meter like the request budget of the card. */
function limitMeter(title:string,used:string,limit:string){
  const u=BigInt(used),l=BigInt(limit),pct=l>0n?Number(u*100n/l):0;
  return`<div class="usage payout-usage"><p><strong>${title}:</strong> ${money(used)} из ${money(limit)} USD (${pct}%)</p><div class="meter ${pct>=100?'full':pct>=80?'high':''}" role="meter" aria-label="${title}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(pct,100)}" aria-valuetext="${money(used)} из ${money(limit)} USD"><span style="width:${Math.min(pct,100)}%"></span></div></div>`;
}
/**
 * What still happens with started payouts in a network that takes no requests. A blocked network follows only a transfer already sent;
 * with the payment gateway switched off nothing is followed. Approved payouts wait in the queue with the money reserved.
 */
const blockedPayoutsText=(gatewayOn:boolean)=>gatewayOn
  ?'Новые заявки не принимаются, новые переводы не отправляются. Перевод, уже отправленный в сеть, сервис доводит до конца. Одобренные выводы ждут в очереди, деньги игроков в резерве, их можно отклонить.'
  :'Платёжный шлюз выключен: новые заявки не принимаются, переводы не отправляются, и даже уже отправленный перевод сервис не проверяет, пока шлюз не включён. Одобренные выводы ждут в очереди, деньги игроков в резерве.';
/** Block 'safe': what does not fit on chain and what the owner does about it. */
const safeBlockText=(cause:string|null)=>{const found=CHAIN_PAYOUT_SAFE_TEXT[cause as ChainPayoutSafeCause];return found?`Вывод остановлен: ${found.title} ${found.fix}`:CHAIN_PAYOUT_BLOCK_TEXT.safe;};
/** Safe mode: the Safe, the module, the payout key, the module's state and limits and the last on-chain check, as lines of the payout list. */
function safeLines(s:NonNullable<ChainPayoutNetworkStatus['safe']>){
  return chainSafeLines(s,money,date).map(l=>/^0x[0-9a-f]{40}$/.test(l.value)
    ?`<li class="sweep-address ${l.level}"><span>${h(l.title)}:</span> <code class="full-address">${h(l.value)}</code></li>`
    :`<li class="${l.level}"><span>${h(l.title)}:</span> <strong>${h(l.value)}</strong></li>`).join('');
}
/** Who signs payouts: for Turnkey its organization and the weekly probe signatures on every chain id (transactions that can never be mined). */
function signerText(p:ChainPayoutNetworkStatus,s:ChainPayoutSignerStatus|null|undefined){
  return h(chainSignerText(p.signer,s,date));
}
/** Payouts to players in a network card: whether the network takes requests, why the next one waits, the transaction in flight, the casino wallet and the limits. */
function payoutBlock(p:ChainPayoutNetworkStatus,gatewayOn:boolean,signerStatus?:ChainPayoutSignerStatus|null){
  const now=Date.now(),f=p.queue.inflight,stuck=stuckPayout(p,now);
  const [state,label]=p.stop?PAYOUT_BADGE.stopped:p.block?(p.block==='off'||p.block==='mainnet'?PAYOUT_BADGE[p.block]:PAYOUT_BADGE.blocked):p.wait?PAYOUT_BADGE[p.wait.reason]??['review','Пауза']:f?PAYOUT_BADGE.sending:PAYOUT_BADGE.open;
  const line=(title:string,value:string,level='')=>`<li class="${level}"><span>${title}:</span> <strong>${value}</strong></li>`;
  const wei=(value:string|null)=>/^[0-9]{1,78}$/.test(value??'')?BigInt(value!):null;
  // A balance shown next to its threshold is rounded down and the threshold up, as in the sweep block.
  const coin=(value:string|null,round?:'up'|'down')=>`${chainNativeAmount(value,round)} ${h(p.symbol)}`;
  const gas=wei(p.balances.gasWei),low=wei(p.balances.lowGasWei),gasLow=p.enabled&&gas!==null&&low!==null&&gas<low,l=p.limits;
  const signer=signerText(p,signerStatus),standby=p.safe?chainStandbyLine(signerStatus?.standby,p.id,date,wei=>`${chainNativeAmount(wei,'down')} ${p.symbol}`):null;
  const daily=p.safe?chainSignerDailyLine(signerStatus?.daily,p.id,date,(wei,round)=>`${chainNativeAmount(wei,round)} ${p.symbol}`):null;
  const risk=p.risk==='misttrack'?'MistTrack':p.risk==='testnet-skip'?'пропускается (тестовая сеть)':'не задана';
  const waitLevel=p.wait&&['tokens','gas','factory','rejected','signer-daily'].includes(p.wait.reason)?'failed':'review';
  return`<section class="network-payout" data-payout-network="${h(p.id)}"><div class="sweep-title"><h4>Вывод игрокам</h4><span class="badge ${state}">${label}</span></div>`
    +(p.stop?`<div class="payout-halt"><strong>Вывод в сети остановлен.</strong><span>${p.stop.at===null?'Время остановки не сохранено':'Остановлен '+h(date(p.stop.at))}</span><p>${h(chainPayoutStopText(p.stop,p.signer))}</p><details><summary>Подробнее</summary><code>${h(p.stop.reason)}</code></details><p>Новые заявки в этой сети не принимаются и выводы не подписываются, пока вывод не возобновлён. Деньги игроков в резерве.</p>${p.block&&p.block!=='stopped'?`<p class="sweep-wait ${p.block==='off'?'':'failed'}">Кроме остановки: ${h(chainPayoutBlockText(p.block,p.blockDetail))} После возобновления вывод останется выключенным, пока это не исправлено.</p>${p.blockDetail?`<details class="payout-detail"><summary>Подробнее</summary><code>${h(p.blockDetail)}</code></details>`:''}`:''}<button class="primary" data-payout-resume="${h(p.id)}">Возобновить вывод</button></div>`
      :p.block==='safe'?`<p class="sweep-wait failed">${h(safeBlockText(p.blockDetail))} ${blockedPayoutsText(gatewayOn)}</p>`
      :p.block?`<p class="sweep-wait ${p.block==='off'||p.block==='mainnet'?'':'failed'}">${h(chainPayoutBlockText(p.block,p.blockDetail))} ${blockedPayoutsText(gatewayOn)}</p>${p.blockDetail&&p.block!=='sanctions'?`<details class="payout-detail"><summary>Подробнее</summary><code>${h(p.blockDetail)}</code></details>`:''}`:'')
    +(p.wait&&!p.stop?`<p class="sweep-wait ${waitLevel}">${h(chainPayoutWaitText(p.wait.reason,p.signer)??'Следующий вывод пока не отправляется. Причина в уведомлениях шлюза ниже.')} Так с ${h(date(p.wait.since))}.</p>`:'')
    +(f?`<div class="sweep-open"><strong>Отправляется вывод ${h(shortPayout(f.id))}</strong><span>${f.txHash?`Транзакция <code title="${h(f.txHash)}">${h(shortHash(f.txHash))}</code>: `:''}попытка ${count(f.attempts)}, номер ${count(f.nonce)}, ${f.seenBlock===null?(f.signedAt===null?'ещё не подписана':`подписана ${h(date(f.signedAt))}, ждёт блока`):`в блоке ${count(f.seenBlock)}, ждёт окончательного подтверждения`}</span>${f.cancelRequestedAt!==null?`<span>Отмена запрошена ${h(date(f.cancelRequestedAt))}: деньги вернутся игроку, когда пустая транзакция кошелька казино станет окончательной.</span>`:stuck?'<span class="payout-stuck">Больше часа не в блоке. Отменить его можно в списке «Выводы ждут решения».</span>':''}</div>`:'')
    +`<ul class="network-stats sweep-stats">`
    +(p.treasury?`<li class="sweep-address"><span>${p.safe?'Кошелёк казино (Safe)':'Кошелёк казино'}:</span> <code class="full-address">${h(p.treasury)}</code><small>Подпись: ${signer}. Проверка риска: ${risk}.</small></li>`:'')
    +(p.safe?safeLines(p.safe):'')
    +(standby?`<li class="${standby.level}"><span>Запасной сервер подписи:</span> <strong>${h(standby.text)}</strong></li>`:'')
    +(daily?`<li class="${daily.level}"><span>Подписи запасного сервера за 24 часа:</span> <strong>${h(daily.text)}</strong></li>`:'')
    +line('Монеты в кошельке казино',p.balances.tokens.length?p.balances.tokens.map(t=>`${money(t.units)} ${h(t.token)}`).join(', '):'ещё не проверялись')
    +`<li class="sweep-address ${gasLow?'warning':''}"><span>Монета сети на комиссии:</span> <strong>${gas===null?'ещё не проверялась':coin(p.balances.gasWei,'down')}</strong><small>${p.balances.lowGasWei!==null?`Порог ${coin(p.balances.lowGasWei,'up')}`:'Порог не задан'}${p.balances.checkedAt!==null?`, проверено ${h(date(p.balances.checkedAt))}`:''}</small></li>`
    +line('Очередь',`проверка ${count(p.queue.checking)}, ждут решения ${count(p.queue.approval)}, к отправке ${count(p.queue.queued)} на ${money(p.queue.queuedUnits)} USD`,p.queue.approval?'warning':'')
    +(l?line('Автоматическое одобрение',l.autoApproveUnits==='0'?'выключено, каждый вывод проверяет владелец':`до ${money(l.autoApproveUnits)} USD после проверок`)
      +line('Лимит одной заявки',`от ${money(l.minUnits)} до ${money(l.maxUnits)} USD`)
      +line('Высокий риск',`от ${count(l.riskReviewScore)} баллов`)
      +line('Лимит игрока за 24 часа',`${money(l.playerDailyUnits)} USD`):line('Лимиты','не заданы: блок payout в настройках сети не принят'))
    +`</ul>`+(l?limitMeter('Заявлено за 24 часа',l.casinoUsedUnits,l.casinoDailyUnits)+limitMeter('Отправлено за 24 часа',l.casinoSentUnits,l.casinoDailyUnits):'')+`</section>`;
}
/** The three checks of a payout: the issuer's blacklist, the sanctions list and the risk score. */
function payoutChecks(c:ChainPayoutChecks,review:string[]){
  const word=(v?:ChainPayoutCheck)=>v===undefined?'ещё не было':CHECK_TEXT[v]??v,level=(v?:ChainPayoutCheck)=>v==='listed'?'critical':v==='failed'?'warning':'';
  const risk=c.risk===undefined?'ещё не было':c.risk==='skipped'?'пропущена (тестовая сеть)':c.risk==='failed'?'не получена'+(c.riskError?` (${c.riskError})`:'')
    :`оценка ${c.risk.score}${c.risk.level?', '+c.risk.level:''}`;
  const riskLevel=c.risk==='failed'||review.includes('risk')?'warning':'';
  return`<ul class="payout-checks"><li class="${level(c.blacklist)}"><span>1. Чёрный список эмитента:</span> <strong>${h(word(c.blacklist))}</strong></li><li class="${level(c.sanctions)}"><span>2. Санкционный список:</span> <strong>${h(word(c.sanctions))}</strong></li><li class="${riskLevel}"><span>3. Оценка риска:</span> <strong>${h(risk)}</strong></li></ul>`;
}
/** How much of the player's deposits came from the very address of the payout: another address can be the player's own or a thief's. */
function payoutSender(d?:ChainPayoutRow['deposited']){
  if(!d)return'';
  if(d.total==='0')return'<span class="warning">Пополнений переводом у игрока нет.</span>';
  if(d.from===d.total)return`<span>Все пополнения игрока пришли с этого адреса: ${money(d.total)} USD.</span>`;
  // Deposits without a known sender may have come from this very address: the owner must not read them as someone else's.
  if(d.unknown===d.total)return'<span class="warning">Отправитель пополнений неизвестен, сверить адрес нельзя.</span>';
  const known=d.unknown==='0';
  return`<span class="warning">${d.from==='0'?known?'С этого адреса игрок не пополнял.':'Среди пополнений с известным отправителем этого адреса нет.'
    :`С этого адреса пришло ${money(d.from)} из ${money(d.total)} USD пополнений.`}${known?'':` Из всей суммы у ${money(d.unknown)} USD отправитель неизвестен.`}</span>`;
}
/** Payouts the owner decides on: those waiting for approval, and transactions stuck over an hour that the owner may cancel. */
function payoutDecisions(s:ChainGatewayStatus){
  const p=s.payouts!,now=Date.now(),names=new Map([...s.networks.map(n=>[n.id,n.name] as const),...p.networks.map(n=>[n.id,n.name] as const)]);
  // A stuck transaction comes with its own row from the network, so it gets a card however many newer payouts the latest list holds.
  const stuck=p.networks.filter(n=>stuckPayout(n,now)).map(n=>n.queue.inflight!.payout).filter((r):r is ChainPayoutRow=>!!r&&r.state==='sending');
  const card=(r:ChainPayoutRow)=>{
    const waiting=r.state==='approval',[badgeClass,stateText]=waiting?PAYOUT_STATE.approval:['review','Зависла транзакция'];
    // A transfer of this payout found on the chain: the payout is paid, only «Отметить выплаченным» applies (approving or rejecting it is refused).
    const found=waiting&&r.evidence?.kind==='transfer';
    const markable=waiting&&(r.signed||!!r.evidence||r.review.some(x=>['foreign','log','transfer'].includes(x)));
    const why=waiting?[h(capital(chainPayoutReviewText(r.review.join(','))||'причина не указана'))+'.',
      ...(r.evidence?[`${r.evidence.kind==='log'?'Транзакция вывода без перевода на адрес':'Найден перевод на адрес'}: <code title="${h(r.evidence.txHash)}">${h(shortHash(r.evidence.txHash))}</code>, блок ${count(r.evidence.block)}.`]:[]),
      ...(r.signed&&!found?['Перевод уже подписывался: отклонение сначала проверит сеть.']:[]),
      ...(found?['Перевод на адрес игрока уже в сети, деньги до игрока дошли. Одобрить или отклонить такой вывод нельзя: проверь перевод и отметь вывод выплаченным.']:[])]
      :['Транзакция больше часа не попадает в блок. Отмена отправит пустую транзакцию кошелька казино с тем же номером, деньги вернутся игроку, когда она станет окончательной.'];
    const fact=(title:string,value:string)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`;
    const button=(action:string,text:string,kind='secondary')=>`<button class="${kind}" data-payout-action="${action}" data-payout-id="${h(r.id)}">${text}</button>`;
    const actions=found?button('mark-paid','Отметить выплаченным','primary')
      :waiting?button('approve','Одобрить','primary')+button('reject','Отклонить','secondary danger')+(markable?button('mark-paid','Отметить выплаченным'):'')
      :r.cancelRequestedAt===null?button('cancel-stuck','Отменить зависший вывод','secondary danger'):`<span class="muted">Отмена запрошена ${h(date(r.cancelRequestedAt))}</span>`;
    return`<article class="payout-decision ${waiting?'':'stuck'}" data-payout="${h(r.id)}"><div class="payout-head">${playerLink(r.playerId,r.playerName,r.playerEmail)}<span class="badge ${badgeClass}">${stateText}</span></div>`
      +`<div class="payout-amount"><strong>${money(r.units)} ${h(r.token)}</strong><small>${h(names.get(r.network)??r.network)} · вывод ${h(shortPayout(r.id))} · ${h(date(r.createdAt))}</small></div>`
      +`<dl class="payout-facts">${fact('Адрес',`<code class="full-address">${h(r.address)}</code>${waiting?payoutSender(r.deposited):''}`)}${fact('Почему ждёт',why.map(t=>`<span>${t}</span>`).join(''))}${fact('Проверки',payoutChecks(r.checks,r.review))}</dl><div class="payout-actions">${actions}</div></article>`;
  };
  const rows=[...p.approvals,...stuck],total=p.approvalTotal+stuck.length;
  const sanctions=chainSanctionsLines(p.sanctions,date).map(l=>`<li class="${l.failed?'failed':''}">${h(l.text)}</li>`).join('');
  return`<section class="panel gateway-payouts"><div class="section-head"><div><span class="eyebrow">ВЫВОД ИГРОКАМ</span><h2>Выводы ждут решения (${count(total)})</h2></div></div><p class="panel-copy">Одобренный вывод встаёт в очередь сети. Отклонение возвращает деньги на баланс игрока. «Отметить выплаченным» нужно, когда перевод вывода уже есть в сети, а база его не знает. Каждое действие подтверждается паролем и сохраняется в истории.${p.approvalTotal>p.approvals.length?` Показаны первые ${count(p.approvals.length)} из ${count(p.approvalTotal)}.`:''}</p><ul class="gateway-sanctions">${sanctions}</ul>`
    +(rows.length?`<div class="payout-list">${rows.map(card).join('')}</div>`:'<div class="table-empty">Выводов, ждущих решения, нет</div>')+`</section>`;
}
/** The latest payouts of all players with their state and transaction. */
function payoutRecent(s:ChainGatewayStatus){
  const p=s.payouts!,names=new Map([...s.networks.map(n=>[n.id,n.name] as const),...p.networks.map(n=>[n.id,n.name] as const)]);
  const rows=p.recent.length?p.recent.map(r=>{
    const [badgeClass,stateText]=PAYOUT_STATE[r.state]??['review',h(String(r.state))];
    const how=[r.approval==='auto'?'одобрен автоматически':r.approval==='owner'?'одобрен владельцем':'',r.endReason?PAYOUT_END[r.endReason]??r.endReason:'',r.cancelRequestedAt!==null&&!r.endReason?'отмена запрошена':'',
      r.depositWait?'ждёт окончательного подтверждения пополнения игрока':''].filter(Boolean).join(', ');
    return`<tr><td class="date-cell">${h(date(r.createdAt))}</td><td>${playerLink(r.playerId,r.playerName,r.playerEmail)}</td><td>${h(names.get(r.network)??r.network)}</td><td class="number" data-label="Сумма">${money(r.units)} ${h(r.token)}</td><td data-label="Адрес"><code title="${h(r.address)}">${h(shortHash(r.address))}</code></td><td><span class="badge ${badgeClass}">${stateText}</span></td><td data-label="Транзакция">${r.txHash?`<code title="${h(r.txHash)}">${h(shortHash(r.txHash))}</code>`:'<span class="muted">нет</span>'}</td><td class="payout-how" data-label="Решение">${how?h(capital(how)):'<span class="muted">ещё нет</span>'}</td></tr>`;
  }).join(''):'<tr><td colspan="8"><div class="table-empty">Выводов пока не было</div></td></tr>';
  return`<section class="panel gateway-payout-recent"><div class="section-head"><div><span class="eyebrow">ВЫВОД ИГРОКАМ</span><h2>Последние выводы</h2></div></div><p class="panel-copy">Последние 50 выводов всех игроков. Хеш появляется, когда перевод попал в блок.</p><div class="table-scroll"><table><thead><tr><th>Дата, МСК</th><th>Игрок</th><th>Сеть</th><th class="number">Сумма</th><th>Адрес</th><th>Состояние</th><th>Транзакция</th><th>Решение</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}
function networkCard(n:ChainNetworkStatus,s:ChainGatewayStatus){
  const halt=n.halt?CHAIN_HALT_TEXT[n.halt.kind]??CHAIN_HALT_TEXT.unknown:undefined,[state,label]=n.halt?['failed','Остановлена']:n.limited?['review','Поиск замедлен']:['finished','Работает'];
  const safety=n.safety.running&&n.safety.startedAt!==null?'идёт с '+date(n.safety.startedAt):n.safety.nextAt!==null?'следующая '+date(n.safety.nextAt):'ещё не проходила';
  const line=(title:string,value:string,level='')=>`<li class="${level}"><span>${title}:</span> <strong>${value}</strong></li>`;
  const payout=s.payouts?.networks.find(p=>p.id===n.id);
  return`<article class="panel network-card ${n.halt||payout?.stop?'halted':n.limited?'limited':''}"><div class="network-title"><div><h3>${h(n.name)}</h3><code>${h(n.id)}</code></div><span class="badge ${state}">${label}</span></div>`
    +(n.halt&&halt?`<div class="network-halt"><strong>${h(halt.title)}</strong><span>${n.halt.at===null?'Время остановки не сохранено':'Остановлена '+h(date(n.halt.at))}</span><p>${h(halt.advice)}</p><details><summary>Подробнее</summary><code>${h(n.halt.reason)}</code></details><p>Поиск, подтверждения и зачисления по этой сети стоят, пока сеть не возобновлена.</p><button class="primary" data-resume="${h(n.id)}">Возобновить сеть</button></div>`:'')
    +providerUsage(n,'primary')+providerUsage(n,'secondary')+`<p class="network-note">Счётчик обнулится ${h(date(s.resetAt))}.</p>`
    +(n.limited?'<p class="network-limited">Суточный предел исчерпан: поиск по нажатию идёт раз в 15 минут. Подтверждения, страховка и зачисления не замедляются.</p>':'')
    +`<ul class="network-stats">${line('Поиски игроков',`идут ${count(n.searches.active)}, ждут проверки ${count(n.searches.due)}`)}${line('Ждут подтверждения',count(n.pending.count)+(n.pending.oldestAt!==null?', самый старый с '+h(date(n.pending.oldestAt)):''))}${line('Не подтверждены после 10 попыток',count(n.pending.stuck),n.pending.stuck?'warning':'')}${line('Отложенные блоки',`${count(n.skipped.open)}, не читаются после 5 попыток: ${count(n.skipped.stuck)}`,n.skipped.stuck?'critical':'')}${line('На ручном разборе',`${count(n.review.count)} на ${money(n.review.units)} USD`,n.review.count?'warning':'')}${n.risk?line('Проверка отправителя',depositRiskText(n.risk),n.risk.review||n.risk.mode===null?'warning':''):''}${n.risk?.stranded&&(n.risk.stranded.addresses||n.risk.frozen)?line('Зачислено, но не соберётся',h(chainStrandedText(n.risk.stranded,money)),n.risk.stranded.addresses?'warning':''):''}${n.finality?line('Зачисление',h(finalityText(n.finality)),n.finality.rolledBack?'critical':n.finality.stuck?'warning':''):''}${line('Страховка',h(safety))}</ul>${n.sweep?sweepBlock(n.sweep):''}${payout?payoutBlock(payout,s.enabled,s.payouts?.signer):''}</article>`;
}
/** Where deposits of a network are credited and, for the safe block, what is not final yet or rolled back. */
function finalityText(f:NonNullable<ChainNetworkStatus['finality']>){
  const stage=f.creditAt==='safe'?'при безопасном блоке, до окончательного подтверждения':'после окончательного подтверждения';
  const open=[f.provisional?`не окончательны ${count(f.provisional)} на ${money(f.units)} USD${f.oldestAt!==null?', самое старое с '+date(f.oldestAt):''}`:'',
    f.stuck?`без ясного ответа после 10 проверок ${count(f.stuck)}`:'',f.rolledBack?`пропали из сети ${count(f.rolledBack)}`:''].filter(Boolean).join(', ');
  return stage+(open?'; '+open:'');
}
/** The deposit risk check of a network in one line: its settings and how many deposits it holds. */
function depositRiskText(r:NonNullable<ChainNetworkStatus['risk']>){
  const mode=r.mode==='misttrack'?`MistTrack, порог ${count(r.holdScore??0)}`:r.mode==='testnet-skip'?'выключена (тестовая сеть)':'настройки не позволяют проверку, пополнения ждут решения';
  const held=[r.checking?`проверяются ${count(r.checking)}`:'',r.review?`ждут решения ${count(r.review)} на ${money(r.units)} USD`:'',
    r.crediting?`зачисляются по твоему решению ${count(r.crediting)}`:'',r.frozen?`заморожено ${count(r.frozen)}`:'',
    r.addresses?`адресов без сбора ${count(r.addresses)}`:''].filter(Boolean).join(', ');
  return h(mode+(held?'; '+held:''));
}
const DEPOSIT_CHECK_STATE:Record<string,readonly[string,string]>={review:['review','Ждёт решения'],checking:['pending','Проверяется'],frozen:['failed','Заморожено']};
/**
 * Deposits the risk check holds: those waiting for the owner with «Зачислить» and «Заморозить», those still being checked, and the
 * owner's freezes of the last 7 days.
 */
function depositChecks(s:ChainGatewayStatus){
  const names=new Map(s.networks.map(n=>[n.id,n.name] as const));
  const card=(r:ChainDepositCheckRow)=>{
    const crediting=r.state==='review'&&r.decision==='credit';
    const [badgeClass,stateText]=crediting?['pending','Зачисляется']:DEPOSIT_CHECK_STATE[r.state]??['review',String(r.state)];
    // A code that says no request was left for the deposit (daily limit, queue) is explained, not shown as a response code.
    const unasked=r.error?CHAIN_DEPOSIT_NO_REQUEST_TEXT[r.error]:undefined,failed=r.error&&!unasked?` (код ${r.error})`:'';
    const risk=r.score!==null?`оценка ${r.score}${r.level?', '+r.level:''}`:r.attempts?`не получена, попыток ${count(r.attempts)}${failed}`:r.state==='checking'?'ещё не получена':'не получена'+failed;
    const old=chainDepositOldAddressText(r,date);
    const why=(crediting?'Ты решил зачислить пополнение. Зачисление завершится на следующем шаге сервиса.'
      :r.cause?(CHAIN_DEPOSIT_HOLD_TEXT[r.cause]??r.cause)+(r.cause==='no-answer'&&unasked?' '+unasked:'')
      :r.state==='checking'?'MistTrack проверяет отправителя. Без ответа за час пополнение перейдёт к тебе.'+(unasked?' '+unasked:''):'')+(old?' '+old:'');
    const fact=(title:string,value:string)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`;
    const button=(action:string,text:string,kind='secondary')=>`<button class="${kind}" data-deposit-action="${action}" data-deposit-id="${h(r.id)}">${text}</button>`;
    const actions=r.state==='review'&&r.decision===null?button('credit','Зачислить','primary')+button('freeze','Заморозить','secondary danger')
      :r.state==='frozen'?`<span class="muted">${h(chainDepositFrozenText(r,date,names.has(r.network)))}</span>`:'';
    return`<article class="deposit-check ${r.state==='review'?'':r.state}" data-deposit="${h(r.id)}"><div class="payout-head">${playerLink(r.playerId,r.playerName,r.playerEmail)}<span class="badge ${badgeClass}">${stateText}</span></div>`
      +`<div class="payout-amount"><strong>${money(r.units)} ${h(r.token)}</strong><small>${h(names.get(r.network)??r.network)} · найдено ${h(date(r.createdAt))}${r.heldAt!==null?' · ждёт с '+h(date(r.heldAt)):''}</small></div>`
      +`<dl class="payout-facts">${fact('Отправитель',`<code class="full-address">${h(r.sender)}</code>`)}${fact('Оценка риска',h(risk))}${fact('Почему ждёт',why?h(why):'<span class="muted">не ждёт</span>')}${fact('Транзакция',`<code title="${h(r.txHash)}">${h(shortHash(r.txHash))}</code>`)}</dl>`
      +(actions?`<div class="payout-actions">${actions}</div>`:'')+`</article>`;
  };
  const rows=s.depositChecks!,total=s.depositCheckTotal??rows.filter(r=>r.state==='review'&&r.decision===null).length;
  return`<section class="panel gateway-deposit-checks"><div class="section-head"><div><span class="eyebrow">ПРОВЕРКА ОТПРАВИТЕЛЯ</span><h2>Пополнения на проверке (${count(total)})</h2></div></div><p class="panel-copy">MistTrack проверяет отправителя каждого пополнения до зачисления. Пополнение с оценкой не ниже порога сети или без ответа MistTrack за час ждёт твоего решения. «Зачислить» отправляет его обычным путём: на баланс игрока или в накопление до минимума. «Заморозить» окончательно: пополнение не зачислится, а адрес игрока не будет собираться в кошелёк казино по этой монете. Игрок при этом получает новый адрес пополнения во всех сетях, где касса показывала этот адрес, а старый адрес по-прежнему принимает переводы. Пока пополнение проверяется или ждёт решения, сбор с этого адреса по этой монете тоже стоит. Каждое действие подтверждается паролем и сохраняется в истории.</p>`
    +(rows.length?`<div class="payout-list">${rows.map(card).join('')}</div>`:'<div class="table-empty">Пополнений на проверке нет</div>')+`</section>`;
}
/**
 * Deposits credited at the safe block whose transaction both providers no longer show, and credited ones still provisional on a network
 * no longer in the settings: those not closed first, then those closed in the last 7 days. A credited one is written off with «Списать и
 * закрыть» or, when its money did arrive, closed without a debit. The service debits nothing by itself. Shown only while there is one.
 */
function rollbackList(s:ChainGatewayStatus){
  const names=new Map(s.networks.map(n=>[n.id,n.name] as const)),rows=s.rollbacks!;
  const card=(r:ChainRollbackRow)=>{
    const open=r.state!=='resolved',fact=(title:string,value:string)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`;
    const when=r.cause==='settings'?(r.createdAt!==undefined?'зачислено '+h(date(r.createdAt))+', сети нет в настройках':'сети нет в настройках'):'пропало '+h(date(r.rolledBackAt??0));
    return`<article class="deposit-check ${open?'':'frozen'}" data-rollback="${h(r.id)}"><div class="payout-head">${playerLink(r.playerId,r.playerName,r.playerEmail)}<span class="badge ${open?'failed':'finished'}">${open?'Ждёт разбора':'Разбор завершён'}</span></div>`
      +`<div class="payout-amount"><strong>${money(r.units)} ${h(r.token)}</strong><small>${h(names.get(r.network)??r.network)} · ${when}${r.resolvedAt!==null?' · разбор '+h(date(r.resolvedAt)):''}</small></div>`
      +`<dl class="payout-facts">${fact('Что с пополнением',h(chainRollbackText(r)))}${fact('Транзакция',`<code title="${h(r.txHash)}">${h(shortHash(r.txHash))}</code>, последний блок ${count(r.block)}`)}${r.takenUnits!==undefined&&r.takenUnits!==null?fact('Списано с игрока',money(r.takenUnits)+' USD'):''}${r.returnedAt?fact('Возвращено игроку',`${money(r.takenUnits??'0')} USD, ${h(date(r.returnedAt))}`):''}${typeof r.autoAt==='number'?fact('Спишется само',h(date(r.autoAt))):''}${r.auto?fact('Кто списал','Автоматически'):''}${r.resolveReason?fact('Что проверено',h(r.resolveReason)):''}</dl>`
      +(open?`<div class="payout-actions">${r.deposit==='credited'?`<button class="primary" data-rollback-writeoff="${h(r.id)}">Списать и закрыть</button><button class="secondary" data-rollback-resolve="${h(r.id)}">Закрыть без списания</button>`:`<button class="primary" data-rollback-resolve="${h(r.id)}">Разбор завершён</button>`}</div>`:chainRollbackReturnable(r)?`<div class="payout-actions"><button class="secondary" data-rollback-return="${h(r.id)}">Вернуть игроку</button></div>`:'')+`</article>`;
  };
  return`<section class="panel gateway-rollbacks"><div class="section-head"><div><span class="eyebrow">ОТКАТ БЛОКА</span><h2>Пополнения, пропавшие из сети (${count(s.rollbackTotal??0)})</h2></div></div><p class="panel-copy">Пополнение зачислено при безопасном блоке, а потом оба провайдера перестали показывать его перевод. ${s.autoWriteOff?`Через ${AUTO_WRITE_OFF_AFTER_MS/60_000} минут сервис спишет такое пополнение сам: пополнение и выигрыш на нём, вывод этих денег отменится. Сам он не списывает, если у игрока есть свои деньги вперемешку с выигрышем или в одной сети пропало сразу больше ${AUTO_WRITE_OFF_BURST} пополнений: тогда решаешь ты. Проверь транзакцию в обозревателе блоков. Чтобы списать раньше или выбрать, что списать, нажми «Списать и закрыть».`:'Сервис ничего не списывает сам. Проверь транзакцию в обозревателе блоков. Если пополнение было зачислено, а перевода в сети нет, нажми «Списать и закрыть»: спишется пополнение и выигрыш на нём, вывод этих денег отменится.'} Если деньги дошли, нажми «Закрыть без списания»: выводы игрока пойдут дальше. Списанное по ошибке можно вернуть кнопкой «Вернуть игроку», она видна неделю после разбора. Действие подтверждается паролем и сохраняется в истории.${s.outsideTotal?` Здесь же зачисленные пополнения сетей, которых больше нет в настройках шлюза (${count(s.outsideTotal)}): их окончательное подтверждение больше никто не проверяет, поэтому разбор нужен и им.`:''}</p>`
    +`<div class="payout-list">${rows.map(card).join('')}</div></section>`;
}
/** A network with payouts that the receiving side does not list (receiving switched off there): only its payout block. */
function payoutCard(p:ChainPayoutNetworkStatus,gatewayOn:boolean,signer?:ChainPayoutSignerStatus|null){
  return`<article class="panel network-card ${p.stop?'halted':''}"><div class="network-title"><div><h3>${h(p.name)}</h3><code>${h(p.id)}</code></div><span class="badge off">Приём выключен</span></div>${payoutBlock(p,gatewayOn,signer)}</article>`;
}
function gatewayView(s:ChainGatewayStatus){
  const names=new Map([...(s.payouts?.networks??[]).map(n=>[n.id,n.name] as const),...s.networks.map(n=>[n.id,n.name] as const)]),items=chainAttention(s,Date.now()),network=(id:string)=>id?h(names.get(id)??id):'Шлюз';
  const reviews=s.reviews.length?s.reviews.map(r=>`<tr><td class="date-cell">${h(date(r.createdAt))}</td><td>${playerLink(r.playerId,r.playerName,r.playerEmail)}</td><td>${network(r.network)}</td><td class="number">${money(r.units)} ${h(r.token)}</td><td><code title="${h(r.txHash)}">${h(shortHash(r.txHash))}</code></td></tr>`).join('')
    :'<tr><td colspan="5"><div class="table-empty">Переводов на разборе нет</div></td></tr>';
  const alerts=s.alerts.length?s.alerts.map(a=>{
    const [badgeClass,levelText]=ALERT_LEVEL_TEXT[CHAIN_ALERT_LEVEL[a.code]??'warning'],text=chainAlertText(a,names.get(a.network)??a.network,money);
    const detail=a.params?.detail??(a.code==='halt'?a.params?.reason:undefined);
    return`<tr><td class="date-cell">${h(date(a.lastAt))}</td><td>${network(a.network)}</td><td><span class="badge ${badgeClass}">${levelText}</span></td><td class="alert-event"><strong>${h(text.title)}</strong><small>${h(text.advice)}</small>${detail!==undefined&&detail!==''?`<details><summary>Подробнее</summary><code>${h(detail)}</code></details>`:''}</td><td class="number" data-label="Раз за сутки">${count(a.repeats)}</td></tr>`;
  }).join(''):'<tr><td colspan="5"><div class="table-empty">Уведомлений нет</div></td></tr>';
  // Sweeps and frozen addresses come only from a payment service with the sweeper; an older report has neither list.
  const symbols=new Map(s.networks.map(n=>[n.id,n.sweep?.symbol??'']));
  const sweeps=s.sweeps?.length?s.sweeps.map(r=>{
    const [badgeClass,stateText]=SWEEP_STATE[r.state==='released'?r.endReason??'rejected':r.state]??['review',String(r.state)];
    const swept=r.sweptUnits!==null?money(r.sweptUnits):r.state==='open'?`<span class="muted">ожидается ${money(r.expectedUnits)}</span>`:'<span class="muted">не собрано</span>';
    const fee=r.feeWei!==null?`${chainNativeAmount(r.feeWei)} ${h(symbols.get(r.network)??'')}`.trim():`<span class="muted">${r.state==='open'?'ещё нет':'нет'}</span>`;
    return`<tr><td class="date-cell">${h(date(r.createdAt))}</td><td>${network(r.network)}</td><td>${h(r.token)}</td><td class="number" data-label="Адресов">${count(r.addresses)}</td><td class="number" data-label="Собрано">${swept}</td><td class="number" data-label="Комиссия">${fee}</td><td><span class="badge ${badgeClass}">${stateText}</span></td><td>${r.txHash?`<code title="${h(r.txHash)}">${h(shortHash(r.txHash))}</code>`:'<span class="muted">нет</span>'}</td></tr>`;
  }).join(''):'<tr><td colspan="8"><div class="table-empty">Сборов пока не было</div></td></tr>';
  const telegramLine=s.enabled?chainTelegramText(s.telegram,date):null;
  const payoutOnly=(s.payouts?.networks??[]).filter(p=>!s.networks.some(n=>n.id===p.id));
  const frozen=(s.frozen??[]).map(r=>`<tr><td>${playerLink(r.playerId,r.playerName,r.playerEmail)}</td><td>${network(r.network)}</td><td>${h(r.token)}</td><td><code title="${h(r.address)}">${h(shortHash(r.address))}</code></td><td class="number">${money(r.units)}${r.emptiedAt!==undefined?`<small class="emptied">расхождение ${h(date(r.emptiedAt))}</small>`:''}</td><td class="date-cell" data-label="Заморожен">${h(date(r.since))}</td><td class="date-cell" data-label="Проверка">${h(date(r.checkedAt))}</td></tr>`).join('');
  return`<section class="panel gateway-head"><span class="eyebrow">СОБСТВЕННЫЙ ПРИЁМ КРИПТОВАЛЮТЫ</span><h2>Состояние шлюза</h2><p>Здесь можно возобновить остановленную сеть или вывод в ней и решить, что делать с выводами игроков, которые ждут владельца. Сбор в кошелёк казино идёт сам, кнопок для него нет. Запросы к провайдерам считаются за сутки по UTC, счётчик обнуляется в 03:00 по Москве.</p>${s.enabled?'':'<p class="gateway-off">Шлюз выключен на платёжном сервисе. Ниже сохранённые уведомления и переводы на разборе.</p>'}${s.unsavedAlerts>0?`<p class="gateway-unsaved">Ещё не сохранено уведомлений: ${count(s.unsavedAlerts)}. База платёжного сервиса не принимала записи.</p>`:''}${s.depositRiskUsage?`<p class="gateway-risk-usage">Запросы к MistTrack на проверку пополнений за сутки по UTC: ${count(s.depositRiskUsage.requests)} из ${s.depositRiskUsage.budget===null?'лимит не задан':count(s.depositRiskUsage.budget)}.</p>`:''}</section>`
    +(items.length?`<section class="panel attention ${items[0].level}"><h2>Требует внимания</h2><ul>${items.map(i=>`<li class="${i.level}">${h(i.text)}</li>`).join('')}</ul></section>`:'')
    +(s.networks.length||payoutOnly.length?`<div class="network-grid">${s.networks.map(n=>networkCard(n,s)).join('')}${payoutOnly.map(p=>payoutCard(p,s.enabled,s.payouts?.signer)).join('')}</div>`:'')
    +(s.depositChecks?depositChecks(s):'')
    +(s.payouts?payoutDecisions(s)+payoutRecent(s):'')
    +(s.sweeps?`<section class="panel gateway-sweeps"><div class="section-head"><div><span class="eyebrow">СБОР В КОШЕЛЁК КАЗИНО</span><h2>Последние сборы</h2></div></div><p class="panel-copy">Сбор переносит деньги с адресов игроков в кошелёк казино. Зачисления игрокам от него не зависят. Комиссия указана в монете сети.</p><div class="table-scroll"><table><thead><tr><th>Дата, МСК</th><th>Сеть</th><th>Монета</th><th class="number">Адресов</th><th class="number">Собрано</th><th class="number">Комиссия</th><th>Состояние</th><th>Транзакция</th></tr></thead><tbody>${sweeps}</tbody></table></div></section>`:'')
    +(frozen?`<section class="panel gateway-frozen"><div class="section-head"><div><span class="eyebrow">ЗАМОРОЗКИ ЭМИТЕНТА</span><h2>Адреса, с которых сбор невозможен</h2></div></div><p class="panel-copy">Сервис проверяет эти адреса раз в сутки. Сбор возобновится, когда на адресе будут деньги и их снова можно будет перевести. Сбор с остальных адресов продолжается. Пометка «расхождение» означает, что на адресе меньше денег, чем указано в таблице. Проверь в обозревателе блоков, был ли сбор в кошелёк казино или списание эмитентом. Зачисления игроку не меняются.</p><div class="table-scroll"><table><thead><tr><th>Игрок</th><th>Сеть</th><th>Монета</th><th>Адрес</th><th class="number">Сумма</th><th>С какого времени, МСК</th><th>Последняя проверка, МСК</th></tr></thead><tbody>${frozen}</tbody></table></div></section>`:'')
    +(s.rollbacks?.length?rollbackList(s):'')
    +`<section class="panel gateway-reviews"><div class="section-head"><div><span class="eyebrow">РУЧНОЙ РАЗБОР</span><h2>Пополнения на разборе (${count(s.reviewTotal)})</h2></div></div><p class="panel-copy">Журнал не зачислил эти переводы автоматически. Проверь перевод и при необходимости начисли игроку корректировкой в его карточке. Запись остаётся в списке.</p><div class="table-scroll"><table><thead><tr><th>Дата, МСК</th><th>Игрок</th><th>Сеть</th><th class="number">Сумма</th><th>Транзакция</th></tr></thead><tbody>${reviews}</tbody></table></div></section>`
    +`<section class="panel gateway-alerts"><div class="section-head"><div><span class="eyebrow">УВЕДОМЛЕНИЯ</span><h2>Последние уведомления шлюза</h2></div></div><p class="panel-copy">Одно уведомление сохраняется не чаще раза в 10 минут; повторы за сутки по UTC собраны в одну строку.</p>${telegramLine===null?'':`<p class="gateway-telegram${s.telegram?.fault?' failed':''}">${h(telegramLine)}</p>`}<div class="table-scroll"><table><thead><tr><th>Последнее, МСК</th><th>Сеть</th><th>Важность</th><th>Событие</th><th class="number">Раз</th></tr></thead><tbody>${alerts}</tbody></table></div></section>`;
}
const badge=(r:FinanceOperation)=>`<span class="badge ${r.status}">${h(FINANCE_STATUSES[r.status])}</span>`;
/** Who made an action: the automatic write-off of lost deposits has no account. */
const actorName=(id:string)=>id===CHAIN_AUTO_ACTOR?'Автоматически':id;
const playerLink=(id:string,name?:string,email?:string)=>id?`<button class="player-link" data-player="${h(id)}"><span class="mini-avatar">${h((name??id).slice(0,1))}</span><span><strong>${h(name??id.slice(0,8))}</strong><small>${h(email??id.slice(0,8))}</small></span></button>`:'<span class="muted">Кошелёк резерва / без привязки</span>';
function rowsTable(rows:FinanceOperation[],compact=false){
  return `<div class="table-scroll"><table><thead><tr><th>Дата, МСК</th>${compact?'':'<th>Игрок</th>'}<th>Операция / игра</th><th class="number">Сумма, USDT</th><th class="number">Изменение баланса</th><th>Статус</th><th></th></tr></thead><tbody>${rows.length?rows.map(r=>`<tr><td class="date-cell">${h(date(r.createdAt))}</td>${compact?'':`<td>${playerLink(r.playerId,r.playerName,r.playerEmail)}</td>`}<td><strong>${h(FINANCE_KINDS[r.kind])}</strong><small>${h(gameTitle(r.game)||r.currency)}${r.mode?' · '+(r.mode==='pvp'?'против игрока':'против казино'):''}</small></td><td class="number">${money(r.amountUnits)}</td><td class="number ${BigInt(r.deltaUnits)>0n?'positive':BigInt(r.deltaUnits)<0n?'negative':''}">${BigInt(r.deltaUnits)>0n?'+':''}${money(r.deltaUnits)}</td><td>${badge(r)}</td><td><button class="row-button" data-operation="${h(r.id)}" aria-label="Открыть операцию">↗</button></td></tr>`).join(''):`<tr><td colspan="7"><div class="table-empty">Операций по этим фильтрам нет</div></td></tr>`}</tbody></table></div>`;
}
function pager(count:number){const pages=Math.max(1,Math.ceil(count/25));return`<div class="pagination"><span>Всего: ${count.toLocaleString('ru-RU')} · Страница ${page} из ${pages}</span><div><button data-page="${page-1}" ${page<=1?'disabled':''}>← Назад</button><button data-page="${page+1}" ${page>=pages?'disabled':''}>Далее →</button></div></div>`;}
function metric(title:string,value:string|null,note:string,color=''){return`<article class="metric ${color}"><span>${title}</span><strong>${money(value)}<small> USDT</small></strong><p>${note}</p></article>`;}
function chart(){
  const days=report!.days,max=days.reduce((n,d)=>[BigInt(d.deposits),BigInt(d.withdrawals),n].reduce((a,b)=>a>b?a:b),1n);
  return`<div class="chart-head"><div><span class="eyebrow">ДЕНЕЖНЫЙ ПОТОК</span><h2>Поступления и выводы</h2></div><span><i class="legend in"></i>Поступления <i class="legend out"></i>Выводы</span></div>${days.length?`<div class="chart" role="img" aria-label="Поступления и выводы по дням">${days.map(d=>`<div class="chart-day" tabindex="0" aria-label="${h(d.date)}, поступления ${money(d.deposits)}, выводы ${money(d.withdrawals)}"><div class="chart-tooltip">${h(d.date)}<br>Поступления ${money(d.deposits)}<br>Выводы ${money(d.withdrawals)}</div><i style="height:${Number(BigInt(d.deposits)*1000n/max)/10}%"></i><b style="height:${Number(BigInt(d.withdrawals)*1000n/max)/10}%"></b><small>${h(d.date.slice(5).split('-').reverse().join('.'))}</small></div>`).join('')}</div>`:'<div class="chart-empty">Пока нет операций с сохранённой датой</div>'}<p class="chart-caption">Последние 60 дней с операциями в выбранном периоде. Только фактически зачисленные поступления и завершённые выводы.</p>`;
}
function groupsTable(groups:FinanceGroup[],players:boolean){
  return`<div class="table-scroll"><table><thead><tr><th>${players?'Игрок':'Игра'}</th>${players?'<th>Доступно сейчас, USDT</th>':''}<th class="number">Партий</th><th class="number">Ставки, USDT</th><th class="number">Выплаты, USDT</th><th class="number">Результат казино</th>${players?'<th>Доступ</th>':''}</tr></thead><tbody>${groups.length?groups.map(g=>`<tr><td>${players?playerLink(g.id,g.name,g.email):`<button class="game-link" data-game="${h(g.id)}">${h(gameTitle(g.id))} ↗</button>`}</td>${players?`<td>${report!.wallets[g.id]?money(report!.wallets[g.id].available):'Нет кошелька'}</td>`:''}<td class="number">${g.rounds}</td><td class="number">${money(g.stakes)}</td><td class="number">${money(g.payouts)}</td><td class="number ${BigInt(g.ggr)<0n?'negative':'positive'}">${money(g.ggr)}</td>${players?`<td><span class="badge ${g.blocked?'review':'finished'}">${g.blocked?'Приостановлен':'Открыт'}</span></td>`:''}</tr>`).join(''):'<tr><td colspan="8"><div class="table-empty">Данных по этим фильтрам нет</div></td></tr>'}</tbody></table></div>`;
}
function render(){
  const content=document.querySelector('#content')!;
  if(tab==='gateway')content.innerHTML=gatewayView(gateway!);
  else if(tab==='limits')content.innerHTML=limitsView(gateway!,{h,date,money});
  else if(tab==='audit'){
    content.innerHTML=`<section class="panel"><div class="section-head"><div><span class="eyebrow">КОНТРОЛЬ ИЗМЕНЕНИЙ</span><h2>Действия администратора</h2></div></div><p class="panel-copy">Автор, игрок, причина и результат каждого действия. «Повторить» означает, что итог нужно проверить тем же номером действия.</p><div class="table-scroll"><table><thead><tr><th>Дата</th><th>Действие / контур</th><th>Игрок</th><th>Автор</th><th>Причина</th><th>Состояние</th></tr></thead><tbody>${audit!.rows.length?audit!.rows.map(r=>`<tr><td>${date(Number(r.created_at))}</td><td>${h(({adjust:'Корректировка',block:'Блокировка',unblock:'Разблокировка',refresh:'Проверка платежа','chain-resume':'Возобновление сети','chain-payout-approve':'Одобрение вывода','chain-payout-reject':'Отклонение вывода','chain-payout-mark-paid':'Вывод отмечен выплаченным','chain-payout-cancel-stuck':'Отмена зависшего вывода','chain-payout-resume':'Возобновление вывода','chain-deposit-credit':'Зачисление пополнения после проверки','chain-deposit-freeze':'Заморозка пополнения','chain-deposit-resolve':'Разбор пропавшего пополнения без списания','chain-deposit-writeoff':'Списание пропавшего пополнения','chain-deposit-return':'Возврат списанного пополнения','chain-limit-set':'Изменение лимита кассы','chain-casino-request':'Вывод денег казино'} as any)[r.action])}<small>${h(r.source==='chain'?'Собственный шлюз':FINANCE_SOURCES[r.source as FinanceSource])}</small></td><td>${r.action==='chain-resume'||r.action==='chain-payout-resume'||r.action==='chain-limit-set'||r.action==='chain-casino-request'?'<span class="muted">Без игрока, шлюз</span>':playerLink(r.player_id)}</td><td>${r.actor_id===CHAIN_AUTO_ACTOR?'Автоматически':`<code>${h(r.actor_id)}</code>`}</td><td class="reason">${h(r.reason)}<small>${h(r.command_id)}</small></td><td><span class="badge ${r.state==='completed'?'finished':'review'}">${h(({completed:'Выполнено',pending:'Начато',retry:'Нужна проверка',rejected:'Отклонено'} as any)[r.state])}</span></td></tr>`).join(''):'<tr><td colspan="6"><div class="table-empty">Действий пока нет</div></td></tr>'}</tbody></table></div>${pager(audit!.count)}</section>`;
  }else{
    const r=report!,t=r.totals;
    document.querySelector('#source-state')!.innerHTML=`<div class="source-banner ${r.environment==='test'?'test':''}"><span class="environment">${r.environment==='test'?'ТЕСТОВЫЕ СРЕДСТВА':'РЕАЛЬНЫЕ СРЕДСТВА'}</span><span>${h(r.balances.note??'Подтверждённый денежный журнал')}</span>${!r.enabled?'<b>Приём платежей отключён</b>':''}</div>${t.undated?`<div class="undated">У ${t.undated} исторических операций дата не сохранена. При выборе периода они исключаются. Их можно увидеть за всё время.</div>`:''}`;
    document.querySelector('#game-options')!.innerHTML=r.games.map(g=>`<option value="${h(g.id)}" label="${h(gameTitle(g.id))}">`).join('');
    const heading=tab==='overview'?'Последние операции':tab==='operations'?'Журнал операций':tab==='players'?'Игроки с денежными операциями':'Результаты по играм';
    const top=tab==='overview'?`<div class="section-label"><span>ОПЕРАЦИИ ПО ВЫБРАННЫМ ФИЛЬТРАМ</span><span>${t.count.toLocaleString('ru-RU')} операций</span></div><div class="metrics">${metric('Зачисленные пополнения',t.deposits,'Фактически получено на балансы','green')}${metric('Завершённые выводы',t.withdrawals,'Списано по завершённым выплатам')}${metric('Результат казино в играх',t.ggr,'Включая комиссию PvP: '+money(t.fees)+' USDT','violet')}${metric('Корректировки',t.adjustments,`${t.pending} операций требуют завершения`)}</div><div class="overview-grid"><section class="panel flow-panel">${chart()}</section><section class="panel balance-panel"><span class="eyebrow">ОСТАТКИ ВСЕГО КОНТУРА СЕЙЧАС</span><h2>Распределение средств</h2><p>Остатки не зависят от фильтра периода.</p><dl><div><dt>На балансах игроков</dt><dd>${money(r.balances.players)}</dd></div>${r.balances.games===undefined?'':`<div><dt>Из них в играх</dt><dd>${money(r.balances.games)}</dd></div>`}<div><dt>Зарезервировано</dt><dd>${money(r.balances.reserved)}</dd></div><div><dt>Свободный резерв казино</dt><dd>${money(r.balances.house)}</dd></div><div class="balance-total"><dt>Подтверждённые средства</dt><dd>${money(r.balances.treasury)}</dd></div>${r.balances.waiting===undefined?'':`<div><dt>Пополнения ждут подтверждения сети, в резерве их пока нет</dt><dd>${money(r.balances.waiting)}</dd></div>`}${r.balances.gamesResult===undefined?'':`<div><dt>Результат казино в играх на деньги кассы, за всё время</dt><dd>${money(r.balances.gamesResult)}</dd></div>`}</dl><small>Сверка: ${r.balances.checkedAt?date(r.balances.checkedAt):'время не подтверждено'}</small></section></div>`:'';
    content.innerHTML=top+`<section class="panel"><div class="section-head"><div><span class="eyebrow">${tab==='games'?'СТАВКИ И ВЫПЛАТЫ':'ДЕНЕЖНЫЙ УЧЁТ'}</span><h2>${heading}</h2></div><div class="section-actions">${tab==='players'?'<button id="find-player" class="primary">Найти игрока</button>':''}${tab==='overview'||tab==='operations'?'<button id="export" class="secondary">CSV страницы ↓</button>':''}</div></div>${tab==='players'?groupsTable(r.players,true):tab==='games'?groupsTable(r.games,false):rowsTable(tab==='overview'?r.rows.slice(0,8):r.rows)}${tab==='overview'?'<div class="panel-bottom"><button data-tab="operations" class="text-button">Весь журнал операций →</button></div>':pager(tab==='players'?r.playerCount:tab==='games'?r.gameCount:t.count)}</section><div class="coverage panel"><span>◈</span><div><strong>Покрытие денежных игр</strong><p>${h(coverage)}</p><p>Результат казино: ставки минус выплаты в играх против казино плюс комиссия PvP. Покупки учитываются отдельно. Расходы бизнеса не включены.</p>${r.balances.games===undefined?'':'<p>Ставки на деньги кассы в таблицы этой страницы пока не входят: их общий результат показан на «Сводке», за сегодня в разделе «Банк и лимиты».</p>'}</div></div>`;
  }
  if(pendingAction)content.insertAdjacentHTML('afterbegin',`<div class="pending-action">Есть действие без подтверждённого ответа: ${h(pendingAction.id)}. <button id="resume-action">Проверить тем же номером</button></div>`);
  document.querySelector<HTMLButtonElement>('#resume-action')?.addEventListener('click',()=>pendingAction!.action==='chain-resume'?resumeModal(pendingAction!)
    :String(pendingAction!.action).startsWith('chain-payout-')?payoutModal(pendingAction!)
    :pendingAction!.action==='chain-deposit-writeoff'?writeOffModal(pendingAction!)
    :String(pendingAction!.action).startsWith('chain-deposit-')?depositModal(pendingAction!)
    :pendingAction!.action==='chain-limit-set'?limitModal(pendingAction!):actionModal(pendingAction!));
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
      token:r.token,units:r.units,address:r.address,txHash:r.evidence?.kind==='transfer'?r.evidence.txHash:''});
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
  bindLinks(content);
  content.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab!;page=1;void load();});
  content.querySelectorAll<HTMLButtonElement>('[data-page]').forEach(b=>b.onclick=()=>{page=Number(b.dataset.page);void load();});
  content.querySelectorAll<HTMLButtonElement>('[data-game]').forEach(b=>b.onclick=()=>{document.querySelector<HTMLInputElement>('#game')!.value=b.dataset.game!;tab='operations';applyFilters();});
  document.querySelector<HTMLButtonElement>('#export')?.addEventListener('click',exportPage);
  document.querySelector<HTMLButtonElement>('#find-player')?.addEventListener('click',findPlayer);
  document.querySelector('#updated')!.textContent='Проверено: '+date((tab==='gateway'||tab==='limits'?gateway?.generatedAt:report?.generatedAt)??Date.now());
}
function bindLinks(container:Element){
  container.querySelectorAll<HTMLButtonElement>('[data-player]').forEach(b=>b.onclick=()=>void openProfile(b.dataset.player!));
  container.querySelectorAll<HTMLButtonElement>('[data-operation]').forEach(b=>b.onclick=()=>{
    const op=report?.rows.find(r=>r.id===b.dataset.operation)||(profile as any)?.report?.rows.find((r:FinanceOperation)=>r.id===b.dataset.operation);if(op)operationModal(op);
  });
}
async function openProfile(id:string){
  const el=document.querySelector<HTMLElement>('#profile')!;el.hidden=false;document.querySelector<HTMLElement>('#shade')!.hidden=false;el.innerHTML='<div class="loading">Загружаем карточку…</div>';
  try{
    const person=await api('players/'+encodeURIComponent(id));profile=person;
    const r:FinanceReport=await api('report',{source,filters:{...filters,playerIds:[id],page:1,size:25}});
    if(profile?.id!==id||el.hidden)return;(profile as any).report=r;
    const wallet=r.wallets[id];
    el.innerHTML=`<button id="close-profile" class="close" aria-label="Закрыть карточку">×</button><span class="eyebrow">КАРТОЧКА ИГРОКА</span><div class="profile-person"><span class="avatar">${h(person.name.slice(0,1))}</span><h2>${h(person.name)}</h2><p>${h(person.email)}</p><code>${h(person.id)}</code><small>В казино с ${date(Number(person.joinedAt))}</small></div><span class="badge ${person.blocked?'review':'finished'}">${person.blocked?'Денежные операции приостановлены':'Денежные операции открыты'}</span>${person.blocked?`<p class="block-reason">${h(person.blockReason)}</p>`:''}<div class="profile-balance"><span>${h(FINANCE_SOURCES[source])}</span><strong>${wallet?money(wallet.available):'Кошелёк не создан'}${wallet?' USDT':''}</strong>${BigInt(wallet?.games??0)>0n?`<small>Из них в играх: ${money(wallet!.games)} USDT</small>`:''}<small>Зарезервировано: ${wallet?money(wallet.reserved):'0,00'} USDT</small></div><div class="profile-actions"><button id="adjust-player" class="primary" ${wallet&&source==='payments'?'':'disabled'}>Корректировать баланс</button><button id="block-player" class="secondary">${person.blocked?'Открыть денежные операции':'Приостановить денежные операции'}</button></div><div class="profile-totals"><div><span>Пополнения</span><strong>${money(r.totals.deposits)}</strong></div><div><span>Выводы</span><strong>${money(r.totals.withdrawals)}</strong></div><div><span>Ставки</span><strong>${money(r.totals.stakes)}</strong></div><div><span>Выплаты в играх</span><strong>${money(r.totals.payouts)}</strong></div></div><h3>История по выбранным фильтрам</h3><p class="muted">Показаны последние 25 операций. Учитываются выбранные период, игра, тип и статус операции.</p>${rowsTable(r.rows,true)}<button id="all-player-ops" class="secondary">Все операции этого игрока →</button>`;
    el.querySelector<HTMLButtonElement>('#close-profile')!.onclick=closeProfile;
    el.querySelector<HTMLButtonElement>('#adjust-player')!.onclick=()=>actionModal({action:'adjust',playerId:id});
    el.querySelector<HTMLButtonElement>('#block-player')!.onclick=()=>actionModal({action:person.blocked?'unblock':'block',playerId:id});
    el.querySelector<HTMLButtonElement>('#all-player-ops')!.onclick=()=>{document.querySelector<HTMLInputElement>('#player-query')!.value=id;tab='operations';closeProfile();applyFilters();};bindLinks(el);
  }catch(error){el.innerHTML=`<button class="close" id="close-profile">×</button><h2>Карточка недоступна</h2><p>${h((error as Error).message)}</p>`;el.querySelector<HTMLButtonElement>('#close-profile')!.onclick=closeProfile;}
}
function closeProfile(){profile=undefined;const el=document.querySelector<HTMLElement>('#profile')!;el.hidden=true;el.innerHTML='';document.querySelector<HTMLElement>('#shade')!.hidden=true;}
function modal(html:string){const el=document.querySelector<HTMLDialogElement>('#modal')!;el.innerHTML='<button class="close" aria-label="Закрыть">×</button>'+html;el.querySelector<HTMLButtonElement>('.close')!.onclick=()=>el.close();if(!el.open)el.showModal();return el;}
function operationModal(op:FinanceOperation){
  const el=modal(`<span class="eyebrow">ОПЕРАЦИЯ</span><h2>${h(FINANCE_KINDS[op.kind])}</h2>${badge(op)}<strong class="operation-amount">${money(op.amountUnits)} USDT</strong><dl class="details">${[['Номер',op.id],['Игрок',op.playerName||op.playerId||'Без привязки'],['Контур',FINANCE_SOURCES[source]],['Дата',date(op.createdAt)],['Игра',gameTitle(op.game)],['Партия',op.roundId],['Противник',op.mode==='house'?'Казино':op.opponentName||op.opponentId],['Ставка, USDT',op.kind==='game'?money(op.stakeUnits):''],['Выплата, USDT',op.kind==='game'?money(op.payoutUnits):''],['Комиссия PvP, доля игрока',BigInt(op.feeUnits)>0n?money(op.feeUnits)+' USDT':''],['Изменение баланса, USDT',money(op.deltaUnits)],['Статус сервиса',op.providerStatus],['Транзакция',op.txId],['Валюта',op.currency],['Адрес',op.address],['Автор корректировки',op.actorId&&actorName(op.actorId)],['Причина',op.reason]].filter(([,v])=>v).map(([k,v])=>`<div><dt>${h(k)}</dt><dd>${h(v)}</dd></div>`).join('')}</dl>`);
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
  const op:Record<string,any>={id:crypto.randomUUID(),source,...data},isAdjust=op.action==='adjust',existing=!!data.id;
  const wallet:PlayerWallet|undefined=isAdjust&&!existing&&profile?.id===op.playerId?(profile as any)?.report?.wallets[op.playerId]:undefined;
  const balances:FinanceReport['balances']|undefined=wallet&&(profile as any)?.report?.balances;
  if(pendingAction&&!existing){notice('Сначала проверь действие, для которого ещё нет подтверждённого ответа.',true);return;}
  const title=({adjust:'Корректировка баланса',block:'Приостановить операции',unblock:'Открыть денежные операции'} as any)[op.action];
  const explanation=isAdjust?'Начисление перемещает средства из свободного резерва казино игроку. Списание берёт деньги игрока и в играх, и в кассе и возвращает их в резерв. Прежние записи сохраняются.':op.action==='block'?'Новые денежные запросы игрока будут закрыты во всех контурах. Уже принятые платежи и завершение начатых партий продолжат обрабатываться.':'Действие и его автор сохранятся в истории.';
  const el=modal(`<span class="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</span><h2>${h(title)}</h2><p>${h(FINANCE_SOURCES[op.source as FinanceSource])}</p><p class="action-explanation">${h(explanation)}</p><form id="action-form"><label>ID игрока<input name="playerId" value="${h(op.playerId)}" readonly></label>${isAdjust?`<label>Направление<select name="direction" ${existing?'disabled':''}><option value="credit" ${String(op.deltaUnits).startsWith('-')?'':'selected'}>Начислить из резерва казино</option><option value="debit" ${String(op.deltaUnits).startsWith('-')?'selected':''}>Списать в резерв казино</option></select></label><label>Сумма, USDT<input name="amount" inputmode="decimal" placeholder="0,00" required ${existing?'readonly':''} value="${existing?h(plain(String(op.deltaUnits).replace('-',''))):''}"></label>${balances?`<div class="credit-help"><p>${h(creditText(balances))}</p></div>`:''}${wallet?`<div class="debit-help" hidden><p>${h(debitText(wallet))}</p><button type="button" class="secondary" data-debit-all ${BigInt(wallet.available)>0n?'':'disabled'}>Списать всё доступное</button></div>`:''}`:''}<label>Причина<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><label>Твой пароль для подтверждения<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert"></p><button class="primary" type="submit">${existing?'Повторить то же действие':'Подтвердить действие'}</button></form><small class="muted">Номер: ${h(op.id)}</small>`);
  const form=el.querySelector<HTMLFormElement>('#action-form')!;
  // Not the first button of the form: that one fills in the whole amount of a debit.
  const send=form.querySelector<HTMLButtonElement>('button.primary')!;
  let submitted=existing;
  const help=form.querySelector<HTMLElement>('.debit-help'),way=form.querySelector<HTMLSelectElement>('[name="direction"]');
  if(help&&way){
    const gives=form.querySelector<HTMLElement>('.credit-help'),show=()=>{help.hidden=way.value!=='debit';if(gives)gives.hidden=way.value==='debit';};way.onchange=show;show();
    help.querySelector<HTMLButtonElement>('button')!.onclick=()=>{if(!submitted)form.querySelector<HTMLInputElement>('[name="amount"]')!.value=plain(wallet!.available);};
  }
  const lock=()=>{
    form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[name="amount"],[name="reason"]').forEach(input=>input.readOnly=true);
    const direction=form.querySelector<HTMLSelectElement>('[name="direction"]');if(direction)direction.disabled=true;
    send.textContent='Повторить то же действие';
  };
  form.onsubmit=async event=>{
    event.preventDefault();const values=new FormData(form);send.disabled=true;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Укажи причину от 5 до 500 символов в одной строке.');
        if(isAdjust){const amount=units(String(values.get('amount')));if(BigInt(amount)===0n||BigInt(amount)>1000000000000n)throw new Error('Сумма должна быть больше нуля и не превышать 1 000 000 USDT.');op.deltaUnits=(values.get('direction')==='debit'?'-':'')+amount;}
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      const password=String(values.get('password'));(form.elements.namedItem('password') as HTMLInputElement).value='';
      await api('actions',{...op,password});pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice('Действие выполнено и сохранено в истории.');
      if(profile?.id===op.playerId)void openProfile(op.playerId);void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
      form.querySelector('.form-error')!.textContent=(error as Error).message+(pendingAction?' Повтори действие с этим же номером.':'');send.disabled=false;
    }
  };
}
/**
 * For payout decisions: the server refused a confirmed action before saving it: a wrong password, a form error, no access, too many tries, a number used with other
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
  const el=modal(`<span class="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</span><h2>Возобновить сеть ${h(name)}</h2><p>Причина остановки: ${h(cause)}${op.haltedAt===null||op.haltedAt===undefined?'':' Остановлена '+h(date(Number(op.haltedAt)))+'.'}</p><p class="action-explanation">Поиск, страховка и подтверждения продолжатся с места остановки, пропущенные блоки будут прочитаны. Если причина не устранена, сеть остановится снова. Действие и его автор сохранятся в истории.</p><form id="resume-form"><label>Что проверено<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><label>Твой пароль для подтверждения<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert"></p><button class="primary" type="submit">${existing?'Повторить то же действие':'Возобновить сеть'}</button></form><small class="muted">Номер: ${h(op.id)}</small>`);
  const form=el.querySelector<HTMLFormElement>('#resume-form')!;
  let submitted=existing;
  const lock=()=>{form.querySelector<HTMLTextAreaElement>('[name="reason"]')!.readOnly=true;form.querySelector('button')!.textContent='Повторить то же действие';};
  form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector<HTMLButtonElement>('button')!,values=new FormData(form);button.disabled=true;
    try{
      if(!submitted){
        op.reason=String(values.get('reason')).trim();
        if(op.reason.length<5||op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Опиши, что проверено: от 5 до 500 символов в одной строке.');
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      const password=String(values.get('password'));(form.elements.namedItem('password') as HTMLInputElement).value='';
      await api('chain/resume',{id:op.id,network:op.network,haltSeq:op.haltSeq,reason:op.reason,password});
      pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice(`Сеть ${name} возобновлена. Действие сохранено в истории.`);void load();
    }catch(error){
      if((error as any).rejectedCommandId===op.id){
        pendingAction=undefined;localStorage.removeItem(actionKey());el.close();notice((error as Error).message,true);void load();return;
      }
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
  const other=resume&&op.block&&op.block!=='stopped'?chainPayoutBlockText(op.block,op.blockDetail??null):'';
  const explain=other?`Остановка снимется, но вывод в сети останется выключенным, пока не исправлено: ${other} До этого новые заявки не принимаются и выводы не подписываются.`
    :resume&&op.stopSigner?'Остановка снимется. Перед первой новой подписью сервис сделает пробную подпись'+(op.signer==='server'?' на запасном сервере подписи':' в Turnkey')+': если причина не исправлена, вывод во всех сетях снова остановится.'
    :info.explain;
  const facts=resume?`<p>Сеть ${h(name)}. ${h(chainPayoutStopText(op.stopSigner?{signer:op.stopSigner,signerKind:op.stopSignerKind}:null,op.signer??null))}${op.stoppedAt===null||op.stoppedAt===undefined?'':' Остановлен '+h(date(Number(op.stoppedAt)))+'.'}</p>`
    :`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Сумма</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Адрес</dt><dd><code class="full-address">${h(op.address)}</code></dd></div><div><dt>Вывод</dt><dd><code>${h(op.payoutId)}</code></dd></div></dl>`;
  const el=modal(`<span class="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</span><h2>${h(info.title)}${resume?' в сети '+h(name):''}</h2>${facts}<p class="action-explanation">${h(explain)} Действие и его автор сохранятся в истории.</p><form id="payout-form">${mark?`<label>Хеш транзакции<input name="txHash" required pattern="0x[0-9a-fA-F]{64}" maxlength="66" spellcheck="false" autocomplete="off" value="${h(op.txHash??'')}" ${existing?'readonly':''}></label>`:''}<label>${h(info.reason)}<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><label>Твой пароль для подтверждения<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert"></p><button class="primary ${op.action==='chain-payout-reject'||op.action==='chain-payout-cancel-stuck'?'danger':''}" type="submit">${existing?'Повторить то же действие':h(info.button)}</button></form>`);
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
        if(mark){op.txHash=String(values.get('txHash')).trim();if(!/^0x[0-9a-fA-F]{64}$/.test(op.txHash))throw new Error('Хеш транзакции: 0x и 64 символа 0-9, a-f.');}
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      const password=String(values.get('password'));(form.elements.namedItem('password') as HTMLInputElement).value='';
      const body=resume?{id:op.id,network:op.network,stopSeq:op.stopSeq,reason:op.reason,password}
        :{id:op.id,payoutId:op.payoutId,playerId:op.playerId,reason:op.reason,password,...mark?{txHash:op.txHash}:{}};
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
  const facts=back?`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Пополнение</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Вернётся игроку</dt><dd>${money(op.takenUnits??'0')} USD</dd></div><div><dt>Транзакция</dt><dd><code class="full-address">${h(op.txHash)}</code></dd></div></dl>`
    :resolve?`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Сумма</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Что с пополнением</dt><dd>${h(chainRollbackText({deposit:op.deposit??null,state:op.cause==='settings'?'provisional':'rolled_back',cause:op.cause}))}</dd></div><div><dt>Транзакция</dt><dd><code class="full-address">${h(op.txHash)}</code></dd></div></dl>`
    :`<dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Сумма</dt><dd>${money(op.units)} ${h(op.token)}, ${h(name)}</dd></div><div><dt>Отправитель</dt><dd><code class="full-address">${h(op.sender)}</code></dd></div><div><dt>Оценка риска</dt><dd>${h(risk)}</dd></div><div><dt>Пополнение</dt><dd><code>${h(op.depositId)}</code></dd></div></dl>`;
  // Each decision explains itself by the deposit: where a freeze leaves the money and what it costs the casino, a new address only from the
  // current one; a credit on an address another freeze keeps out of sweeps is covered by the casino.
  const explain=back?CHAIN_ROLLBACK_RETURN_TEXT:resolve?chainRollbackCloseText({deposit:op.deposit??null}):freeze?chainDepositFreezeText({swept:op.swept,sweeping:op.sweeping,addressReplacedAt:op.addressReplacedAt,uncollectedUnits:op.uncollectedUnits},date,money,op.configured!==false)
    :chainDepositCreditText({addressFrozen:op.addressFrozen,units:op.units,token:op.token},money);
  const el=modal(`<span class="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</span><h2>${h(info.title)}</h2>${facts}<p class="action-explanation">${h(explain)} Действие и его автор сохранятся в истории.</p><form id="deposit-form"><label>${h(info.reason)}<textarea name="reason" required minlength="5" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><label>Твой пароль для подтверждения<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert"></p><button class="primary ${freeze?'danger':''}" type="submit">${existing?'Повторить то же действие':h(info.button)}</button></form>`);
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
      const password=String(values.get('password'));(form.elements.namedItem('password') as HTMLInputElement).value='';
      sent=true;const result=await api('chain/deposits/'+info.path,{id:op.id,depositId:op.depositId,playerId:op.playerId,reason:op.reason,password});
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
/** The calculation of the write-off comes first: the owner sees what is taken and what is left before the password. */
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
  const el=modal(`<span class="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</span><h2>Списать пропавшее пополнение</h2><dl class="payout-modal-facts"><div><dt>Игрок</dt><dd>${h(op.playerName||op.playerId)}</dd></div><div><dt>Пополнение</dt><dd>${money(plan.units)} ${h(op.token)}, ${h(op.networkName)}</dd></div><div><dt>Транзакция</dt><dd><code class="full-address">${h(op.txHash)}</code></dd></div></dl><p class="action-explanation">${h(CHAIN_WRITE_OFF_TEXT)}</p><dl class="writeoff-sums">${sums}</dl><form id="writeoff-form">${what}<label>Что проверено<textarea name="reason" required minlength="5" maxlength="500" placeholder="Например: перевода нет в обозревателе блоков" ${existing?'readonly':''}>${h(op.reason)}</textarea></label><label>Твой пароль для подтверждения<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert"></p><button class="primary danger" type="submit">${existing?'Повторить то же действие':'Списать и закрыть разбор'}</button></form>`);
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
      const password=String(values.get('password'));(form.elements.namedItem('password') as HTMLInputElement).value='';
      sent=true;const answer=await api('chain/deposits/writeoff',{id:op.id,depositId:op.depositId,playerId:op.playerId,mode:op.mode,reason:op.reason,password});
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
  const name=op.name as ChainLimitName,range=lowest&&highest?chainLimitRange({lowest,highest},u=>money(u)):'';
  const el=modal(`<span class="eyebrow">ЛИМИТЫ КАССЫ</span><h2>${h(CHAIN_LIMIT_TITLE[name]??'Лимит')}${op.networkName?', '+h(op.networkName):''}</h2><p>Сейчас <strong>${money(op.fromUnits)} USD</strong>. ${h(CHAIN_LIMIT_HINT[name]??'')}</p><p class="action-explanation">${h(CHAIN_LIMIT_EFFECT[name]??'')} Изменение и его автор сохранятся в истории.</p><form id="limit-form"><label>Новая сумма, USD<input name="units" inputmode="decimal" required maxlength="14" autocomplete="off" value="${existing?h(money(op.units)):''}" ${existing?'readonly':''}>${range?`<small>${h(range)}</small>`:''}</label><label>Комментарий, если нужен<textarea name="reason" maxlength="500" ${existing?'readonly':''}>${h(op.reason??'')}</textarea></label><label>Твой пароль для подтверждения<input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label><p class="form-error" role="alert"></p><button class="primary" type="submit">${existing?'Повторить то же действие':'Изменить лимит'}</button></form>`);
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
        const fault=chainLimitFault({units:op.fromUnits,lowest,highest},BigInt(op.units),u=>money(u));if(fault)throw new Error(fault);
        if(op.reason.length>500||/[\x00-\x1f\x7f]/.test(op.reason))throw new Error('Комментарий до 500 символов в одной строке.');
      }
      localStorage.setItem(actionKey(),JSON.stringify(op));pendingAction=op;submitted=true;lock();
      const password=String(values.get('password'));(form.elements.namedItem('password') as HTMLInputElement).value='';
      sent=true;const result=await api('chain/limits',{id:op.id,name:op.name,network:op.network,fromUnits:op.fromUnits,units:op.units,reason:op.reason,password});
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
function findPlayer(){
  const el=modal('<span class="eyebrow">ПОИСК ИГРОКА</span><h2>Найти аккаунт</h2><form id="search-player"><label>Имя, почта или ID<input name="query" required minlength="2" maxlength="254" autofocus></label><button class="primary">Найти</button></form><div id="search-results"></div>');
  el.querySelector<HTMLFormElement>('form')!.onsubmit=async event=>{
    event.preventDefault();const values=new FormData(event.currentTarget as HTMLFormElement);
    try{const result=await api('search',{query:String(values.get('query'))});const box=el.querySelector('#search-results')!;
      box.innerHTML=result.rows.map((p:Account)=>`<div class="search-result">${playerLink(p.id,p.name,p.email)}</div>`).join('')+(result.more?'<p>Показаны первые 25 игроков. Уточни поиск.</p>':'')+(!result.rows.length?'<p>Игроки не найдены.</p>':'');
      box.querySelectorAll<HTMLButtonElement>('[data-player]').forEach(b=>b.onclick=()=>{el.close();void openProfile(b.dataset.player!);});
    }catch(error){notice((error as Error).message,true);}
  };
}
function exportPage(){
  if(!report||busy)return;
  const cell=(v:unknown)=>'"'+String(v??'').replace(/^[=+@\-]/,"'$&").replaceAll('"','""')+'"';
  const rows=[['Дата МСК','ID операции','ID игрока','Имя','Почта','Тип','Игра','ID партии','Противник','Статус','Сумма USDT','Изменение баланса USDT','Ставка USDT','Выплата USDT','Транзакция','Автор','Причина'],
    ...report.rows.map(r=>[date(r.createdAt),r.id,r.playerId,r.playerName,r.playerEmail,FINANCE_KINDS[r.kind],r.game,r.roundId,r.mode==='house'?'Казино':r.opponentId,FINANCE_STATUSES[r.status],money(r.amountUnits),money(r.deltaUnits),money(r.stakeUnits),money(r.payoutUnits),r.txId,r.actorId&&actorName(r.actorId),r.reason])];
  const url=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(r=>r.map(cell).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=`royal-${source}-page-${page}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function start(){
  try{
    const session=await api('session');account=session.account;sources=session.sources;coverage=session.coverage.pvp;
    try{
      const saved=JSON.parse(localStorage.getItem(actionKey())??'null');
      // An action of a removed payment method has no answer any more and would hold back every new one.
      if(saved?.action==='refresh'||saved?.source==='nile')localStorage.removeItem(actionKey());
      else if(saved&&saved.id&&(saved.playerId||saved.action==='chain-resume'||saved.action==='chain-payout-resume'||saved.action==='chain-limit-set'))pendingAction=saved;}catch{pendingAction=undefined;}
    shell();await load();
  }catch(error){login((error as any).status===401?'':(error as Error).message);}
}
void start();
