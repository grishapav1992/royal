import { chainNativeAmount,type ChainGatewayStatus,type ChainPayoutNetworkStatus,type ChainPayoutRow } from '../shared/chainGatewayAdmin';
import { chainShareUnits } from '../shared/chainLimits';
import { count,h,moment,money,plural } from './format';

/** The service reads the wallets every ten minutes; an older figure means that the nodes do not answer. */
const STALE_MS=60*60_000;
const DOLLAR=1_000_000n;
/** A share of one hundred percent, as the limits write it (chainLimits.ts). */
const WHOLE=100_000_000n;
const min=(...values:bigint[])=>values.reduce((a,b)=>a<b?a:b),max=(...values:bigint[])=>values.reduce((a,b)=>a>b?a:b);
const wei=(value:string|null)=>/^[0-9]{1,78}$/.test(value??'')?BigInt(value!):null;

export type WalletLevel='good'|'warn'|'bad'|'off';
/** One casino wallet: money in ledger units, null while the service has not read it. */
/** address takes the money for the players, payer the coin for the fees: in Safe mode these are two. Null when nothing should be sent there. */
export type WalletLine={id:string;name:string;coins:string;address:string|null;payer:string|null;symbol:string;held:bigint|null;checkedAt:number|null;
  /** Requests of players not paid yet; exact is false when the report does not carry every one of them. */
  waiting:{count:number;units:bigint;exact:boolean};
  /** What may leave now: to everyone together and to one player. */
  today:bigint|null;one:bigint|null;
  gas:{wei:bigint|null;low:boolean};level:WalletLevel;label:string;notes:string[];closed:boolean};

function waitingOf(p:ChainPayoutNetworkStatus,s:ChainGatewayStatus){
  const rows=new Map<string,ChainPayoutRow>(),add=(r:ChainPayoutRow|undefined)=>{if(r&&r.network===p.id)rows.set(r.id,r);};
  s.payouts!.recent.forEach(add);s.payouts!.approvals.forEach(add);add(p.queue.inflight?.payout);
  const of=(state:ChainPayoutRow['state'])=>[...rows.values()].filter(r=>r.state===state).map(r=>BigInt(r.units)),sum=(list:bigint[])=>list.reduce((a,b)=>a+b,0n);
  const checking=of('checking'),approval=of('approval'),queued=of('queued'),sending=of('sending'),listed=[...checking,...approval,...queued];
  const exact=checking.length>=p.queue.checking&&approval.length>=p.queue.approval,unsigned=sum(checking)+sum(approval)+BigInt(p.queue.queuedUnits);
  return{count:p.queue.checking+p.queue.approval+p.queue.queued+sending.length,units:unsigned+sum(sending),exact,
    // A transfer already signed takes its money by itself; what is not signed yet has to fit into the limits.
    sending:sum(sending),unsigned,largest:max(0n,...listed)};
}

/**
 * How a wallet stands. The module of the wallet (RoyalSafePayoutModule.sol, capacity; RoyalTronVault.sol counts the same) pays a share of the
 * money of the day only, to one player and to everyone in 24 hours, and never touches the reserve; the owner's own share of the day is smaller
 * still. The money of the day is the balance with what was paid in 24 hours, so the sums hold for any order and any split of the payments. The
 * contracts of the test networks before 28.12.2026 count from the balance left and may pay a little less than said here.
 */
export function walletLine(p:ChainPayoutNetworkStatus,s:ChainGatewayStatus):WalletLine{
  const w=waitingOf(p,s),tokens=p.balances.tokens,held=tokens.length?tokens.reduce((sum,t)=>sum+BigInt(t.units),0n):null;
  const view=p.safe?.view??null,left=view?.left??null,rules=view?.limits??null,own=p.limits;
  const gas=wei(p.balances.gasWei),low=wei(p.balances.lowGasWei),gasLow=gas!==null&&low!==null&&gas<low;
  const line:WalletLine={id:p.id,name:p.name,coins:tokens.map(t=>t.token).join(', ')||(p.safe?.token??''),address:null,payer:null,symbol:p.symbol,held,checkedAt:p.balances.checkedAt,
    waiting:{count:w.count,units:w.units,exact:w.exact},today:null,one:null,gas:{wei:gas,low:gasLow},level:'good',label:'Хватает',notes:[],closed:!!(p.stop||p.block||view?.paused)};
  const set=(level:WalletLevel,label:string,...notes:string[])=>{line.level=level;line.label=label;line.notes.push(...notes);};
  // A closed wallet may be the wrong one (its check failed), so no address is offered; closed by the switch of the main networks it has passed.
  if(held!==null&&(!line.closed||p.block==='mainnet'&&!p.stop)){line.address=p.treasury;line.payer=p.safe?p.safe.sender:p.treasury;}
  if(line.closed){set('off','Выплаты закрыты',p.block==='mainnet'&&!p.stop?'Выплаты в этой сети ещё не открыты.':'Выплаты в этой сети сейчас не идут.');return line;}
  if(held===null||!own||(p.safe&&(!left||!rules))){set('off','Ещё не проверен','Касса пока не прочитала этот кошелёк. Обычно это несколько минут после запуска.');return line;}

  const balance=max(0n,held-w.sending),usd=(units:bigint)=>money(String(units));
  // Paid in 24 hours: the module tells it while something is left of its day, the service also counts what is signed and not in a block yet.
  const spent=max(left?BigInt(left.casinoDay)-BigInt(left.casinoLeft):0n,BigInt(own.casinoSentUnits)),room=max(0n,BigInt(own.casinoDailyUnits)-BigInt(own.casinoSentUnits));
  // What no top-up raises: the sums of 24 hours and of one payout.
  const ceiling=rules?min(room,max(0n,BigInt(rules.casinoDay)-spent)):room,top=rules?min(BigInt(rules.maximum),BigInt(rules.playerDay)):room;
  // The money of the day: what the wallet holds and what it paid in 24 hours. Every share is of it, so a payment changes none of them.
  const base=balance+spent,mine=own.casinoShareUnits?BigInt(own.casinoShareUnits):WHOLE,module=rules?chainShareUnits(rules.casinoBps):WHOLE,all=min(mine,module);
  const player=rules?chainShareUnits(Math.min(rules.singleBps,rules.playerBps)):WHOLE,share=(part:bigint)=>base*part/WHOLE,above=rules?max(0n,balance-BigInt(rules.reserve)):balance;
  const today=line.today=rules?min(max(0n,share(all)-spent),above,ceiling):min(balance,ceiling);
  const single=rules?min(share(player),top,today):today,one=line.one=min(single,BigInt(own.maxUnits));
  const whole=(units:bigint,part:bigint)=>(units*WHOLE+part-1n)/part;
  /** The balance that pays requests of `sum`, the largest of them of `largest`, by the share `part` of the day. */
  const needed=(sum:bigint,largest:bigint,part=all)=>rules?max(whole(sum+spent,part)-spent,whole(largest,player)-spent,sum+BigInt(rules.reserve)):sum;
  const missing=(sum:bigint,largest:bigint)=>{const lack=needed(sum,largest)-balance;return lack>0n?(lack+DOLLAR-1n)/DOLLAR*DOLLAR:0n;};
  // The owner's share alone stands in the way: a higher one pays without a top-up.
  const raise=(sum:bigint,largest:bigint)=>all<module&&needed(sum,largest,module)<=balance?' Или подними процент на сутки: «Настройки», вкладка «Лимиты».':'';
  const lack=w.unsigned?missing(w.unsigned,w.largest):0n,biggest=min(BigInt(own.maxUnits),top);

  if(lack>0n||w.unsigned>ceiling||w.largest>top||p.wait?.reason==='tokens'){
    const what=w.unsigned>today?`Игроки ждут ${usd(w.unsigned)}, а выплатить сейчас можно ${usd(today)}.`
      :w.largest>single?`Самая крупная заявка ${usd(w.largest)}, а одному игроку сейчас можно выплатить ${usd(single)}.`:`Игроки ждут ${usd(w.unsigned)}, всё сразу кошелёк не выплатит.`;
    set('bad','Не хватает',what+(w.largest>top?` Выплата больше ${usd(top)} не пройдёт, пока лимит сети не поднят.`:w.unsigned>ceiling?' Остальное уйдёт, когда освободится суточный лимит.'
      :lack>0n?` Пополни кошелёк примерно на ${usd(lack)}, и всё уйдёт.${raise(w.unsigned,w.largest)}`:' Пополни кошелёк, и выплаты уйдут сами.'));
  }else if(one<biggest){
    set('warn','Мало',biggest>ceiling?`Суточный лимит почти израсходован: одному игроку сейчас можно до ${usd(one)}.`
      :`На самый крупный вывод (${usd(biggest)}) не хватит: одному игроку сейчас можно до ${usd(one)}. Чтобы хватало, пополни кошелёк примерно на ${usd(missing(biggest,biggest))}.${raise(biggest,biggest)}`);
  }
  if(!w.exact){
    if(line.level==='good'){line.level='warn';line.label='Много заявок';}
    line.notes.push('Заявок больше, чем помещается в отчёт: настоящая сумма выше.');
  }
  if(gasLow||p.wait?.reason==='gas'){
    const empty=p.wait?.reason==='gas';
    if(empty)line.level='bad';else if(line.level==='good')line.level='warn';
    if(line.label==='Хватает'||empty)line.label='Мало на комиссии';
    line.notes.push(`${empty?'Выплаты ждут: не хватает':'Заканчивается'} ${p.symbol} на комиссию сети${low===null?'':`, нужно от ${chainNativeAmount(p.balances.lowGasWei,'up')}`}.`);
  }
  if(line.checkedAt===null||s.generatedAt-line.checkedAt>STALE_MS){
    if(line.level==='good'){line.level='warn';line.label='Старые данные';}
    line.notes.push('Касса давно не могла прочитать этот кошелёк, остаток мог измениться.');
  }
  return line;
}

/** The casino wallets above the withdrawals of the players: what each network holds, owes now and may pay. */
export function walletsView(s:ChainGatewayStatus|undefined,fault=''){
  const head=(right='')=>`<div class="section-head"><h2>Кошельки казино</h2><span class="muted">${right}</span></div>`;
  const panel=(body:string)=>`<section class="panel wallets">${body}</section>`;
  if(!s)return panel(head()+`<p class="panel-copy">Остатки не загрузились. ${h(fault)}</p>`);
  const lines=(s.payouts?.networks??[]).map(p=>walletLine(p,s));
  if(!lines.length)return panel(head()+'<p class="panel-copy">Ни в одной сети выплаты не настроены.</p>');
  const known=lines.filter(l=>l.held!==null),total=known.reduce((sum,l)=>sum+l.held!,0n);
  const usd=(units:bigint|null)=>units===null?'<span class="muted">нет данных</span>':money(String(units));
  const cell=(title:string,value:string,hint='')=>`<td class="number" data-label="${title}">${value}${hint?`<small>${hint}</small>`:''}</td>`;
  const rows=lines.map(l=>`<tr data-wallet="${h(l.id)}"><td><strong>${h(l.name)}</strong> <span class="badge ${l.level}">${h(l.label)}</span></td>`
    +cell('В кошельке',l.held===null?usd(null):`<span><strong>${usd(l.held)}</strong> ${h(l.coins)}</span>`,l.checkedAt===null?'':'проверено '+h(moment(l.checkedAt,s.generatedAt)))
    +cell('Ждут выплаты',l.waiting.count?`${l.waiting.exact?'':'от '}${usd(l.waiting.units)}`:'0,00',l.waiting.count?`${count(l.waiting.count)} ${plural(l.waiting.count,'заявка','заявки','заявок')}`:'')
    +cell('Можно выплатить',l.closed?'<span class="muted">закрыто</span>':usd(l.today),l.one===null?'':`одному игроку до ${usd(l.one)}`)
    +cell('На комиссии',l.gas.wei===null?usd(null):`<span class="${l.gas.low?'warning':''}">${chainNativeAmount(String(l.gas.wei),'down')} ${h(l.symbol)}</span>`)+'</tr>'
    +(l.notes.length?`<tr class="wallet-note ${l.level}"><td colspan="5">${l.notes.map(h).join(' ')}${l.closed?` <button class="text-button" data-open-network="${h(l.id)}">Открыть сеть</button>`:''}</td></tr>`:'')).join('');
  const target=(name:string,what:string,address:string)=>`<p><span>${h(name)}, ${h(what)}</span> <code class="full-address">${h(address)}</code> <button type="button" class="secondary casino-copy" data-wallet-copy="${h(address)}" aria-label="Скопировать адрес: ${h(name)}, ${h(what)}">Копировать</button></p>`;
  const targets=lines.map(l=>(l.address?target(l.name,l.payer===l.address?`${l.coins} и ${l.symbol}`:l.coins+' на выплаты',l.address):'')+(l.payer&&l.payer!==l.address?target(l.name,l.symbol+' на комиссии',l.payer):'')).join('');
  return panel(head(known.length>1?`Всего ${money(String(total))} $`:'')
    +`<div class="table-scroll"><table class="cards"><thead><tr><th>Сеть</th><th class="number">В кошельке</th><th class="number">Ждут выплаты</th><th class="number">Можно выплатить</th><th class="number">На комиссии</th></tr></thead><tbody>${rows}</tbody></table></div>`
    +`<details class="wallets-help"><summary>Как пополнить кошелёк</summary>${targets?'<p>Отправляй только ту монету и в той сети, которые названы у адреса: другую касса не учтёт. Остаток обновится в течение десяти минут.</p>'+targets:'<p>Сейчас пополнять нечего: открытых кошельков нет.</p>'}`
    +'<p>«Можно выплатить» меньше остатка: кошелёк за сутки отдаёт только часть денег и всегда оставляет запас. Так задано лимитами на случай кражи ключа.</p></details>');
}
/** Buttons of the panel; the network buttons are handled by the page itself. */
export function bindWallets(el:HTMLElement,notice:(message:string,error?:boolean)=>void){
  el.querySelectorAll<HTMLButtonElement>('[data-wallet-copy]').forEach(b=>b.onclick=()=>void navigator.clipboard.writeText(b.dataset.walletCopy!)
    .then(()=>{b.textContent='Скопировано';},()=>notice('Скопируй вручную: браузер не дал доступ.',true)));
}
