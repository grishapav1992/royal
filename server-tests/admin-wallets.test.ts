import assert from 'node:assert/strict';
import test from 'node:test';
import { walletLine,walletsView } from '../src/admin/wallets';
import type { ChainGatewayStatus,ChainPayoutNetworkStatus,ChainPayoutRow } from '../src/shared/chainGatewayAdmin';

const NOW=Date.UTC(2026,11,28,16),usd=(n:number)=>String(Math.round(n*1e6));
const spaces=(text:string)=>text.replace(/\s/g,' ');
let next=0;
const payout=(units:number,state:ChainPayoutRow['state'],network='base')=>({id:'p'+ ++next,network,token:'USDC',units:usd(units),state}) as unknown as ChainPayoutRow;
/** share: the owner's percent of the day in the cabinet; without it the shares of the module alone hold. */
type Rules={share?:number;singleBps:number;playerBps:number;casinoBps:number;reserve:number;maximum:number;casinoDay:number};
const RULES:Rules={singleBps:2000,playerBps:2000,casinoBps:2500,reserve:100,maximum:500,casinoDay:2000};
/** What the module allows now, written from the contract and not from the panel (RoyalSafePayoutModule.sol, capacity), in cents. */
function capacity(balance:number,sent:number,r:Rules){
  const cap=(bps:number,top:number)=>Math.min(Math.floor((balance+sent)*bps/10_000),top*100);
  const casinoDay=cap(r.casinoBps,r.casinoDay);
  return{maximum:cap(r.singleBps,r.maximum),playerDay:cap(r.playerBps,r.maximum),casinoDay,casinoLeft:Math.max(0,casinoDay-sent),surplus:Math.max(0,balance-r.reserve*100)};
}
/** Pays the requests one after another, each by another player, as the contract would; false when one of them is refused. */
function pays(held:number,sent:number,amounts:number[],r:Rules=RULES){
  let balance=held*100,spent=sent*100;
  for(const amount of amounts.map(a=>Math.round(a*100))){
    const q=capacity(balance,spent,r);
    // The service refuses above the owner's share, the contract above its own limits.
    if(r.share!==undefined&&spent+amount>(balance+spent)*r.share/100)return false;
    if(amount>q.maximum||amount>q.playerDay||amount>q.casinoLeft||amount>q.surplus)return false;
    balance-=amount;spent+=amount;
  }
  return true;
}
const orders=(list:number[]):number[][]=>list.length<2?[list]:list.flatMap((a,i)=>orders([...list.slice(0,i),...list.slice(i+1)]).map(rest=>[a,...rest]));
const paysAnyOrder=(held:number,sent:number,amounts:number[],r:Rules=RULES)=>orders(amounts).every(o=>pays(held,sent,o,r));
function wallet(held:number,sent=0,rest:Partial<ChainPayoutNetworkStatus>={},r:Rules=RULES):ChainPayoutNetworkStatus{
  const q=capacity(held*100,sent*100,r),cents=(n:number)=>String(n*10_000);
  return{id:'base',name:'Base',enabled:true,block:null,blockDetail:null,treasury:'0x'+'5'.repeat(40),signer:'turnkey',risk:'misttrack',symbol:'ETH',stop:null,wait:null,
    balances:{tokens:[{token:'USDC',units:usd(held)}],gasWei:'50000000000000000',lowGasWei:'10000000000000000',checkedAt:NOW-60_000},
    queue:{checking:0,approval:0,queued:0,queuedUnits:'0',inflight:null},
    limits:{minUnits:usd(50),maxUnits:usd(500),playerDailyUnits:usd(500),casinoDailyUnits:usd(2000),autoApproveUnits:'0',riskReviewScore:75,casinoUsedUnits:usd(sent),casinoSentUnits:usd(sent),...(r.share===undefined?{}:{casinoShareUnits:usd(r.share)})},
    safe:{token:'USDC',safe:'0x'+'5'.repeat(40),module:'0x'+'a'.repeat(40),sender:'0x'+'7'.repeat(40),check:{status:'ok',cause:null,at:NOW,nextAt:null},view:{payer:null,paused:false,at:NOW,
      limits:{minimum:usd(50),maximum:usd(r.maximum),playerDay:usd(r.maximum),casinoDay:usd(r.casinoDay),reserve:usd(r.reserve),withdrawals:1,singleBps:r.singleBps,playerBps:r.playerBps,casinoBps:r.casinoBps},
      left:{maximum:cents(q.maximum),casinoDay:cents(q.casinoDay),casinoLeft:cents(q.casinoLeft),surplus:cents(q.surplus)}}},...rest};
}
function report(networks:ChainPayoutNetworkStatus[],rows:ChainPayoutRow[]=[]):ChainGatewayStatus{
  for(const n of networks){const own=(state:string)=>rows.filter(r=>r.network===n.id&&r.state===state);
    n.queue={...n.queue,checking:own('checking').length,approval:own('approval').length,queued:own('queued').length,queuedUnits:String(own('queued').reduce((a,r)=>a+Number(r.units),0))};}
  return{enabled:true,generatedAt:NOW,networks:[],payouts:{networks,approvals:rows.filter(r=>r.state==='approval'),approvalTotal:0,recent:rows,sanctions:{} as never,signer:null}} as unknown as ChainGatewayStatus;
}
const read=(n:ChainPayoutNetworkStatus,rows:ChainPayoutRow[]=[])=>walletLine(n,report([n],rows));

/** The sum the panel tells the owner to add, or null. */
const advice=(l:ReturnType<typeof read>)=>{const m=/Пополни кошелёк примерно на ([\d\s]+),00|пополни кошелёк примерно на ([\d\s]+),00/.exec(l.notes.join(' '));return m?Number((m[1]??m[2]).replace(/\s/g,'')):null;};

test('a wallet that pays the largest withdrawal is fine; the figures are the limits of its module, not the balance',()=>{
  const l=read(wallet(4000));
  assert.deepEqual([l.level,l.label,l.notes],['good','Хватает',[]]);
  assert.deepEqual([l.held,l.today,l.one],[4_000_000_000n,1_000_000_000n,500_000_000n]);
});
test('a wallet too small for the largest withdrawal says how much is missing, and with that sum it is fine',()=>{
  const l=read(wallet(1090));
  assert.equal(l.label,'Мало');assert.equal(l.one,218_000_000n);assert.equal(l.today,272_500_000n);
  assert.match(spaces(l.notes[0]),/самый крупный вывод \(500,00\) не хватит: одному игроку сейчас можно до 218,00\. Чтобы хватало, пополни кошелёк примерно на 1 410,00\./);
  assert.equal(read(wallet(2500)).label,'Хватает');assert.equal(read(wallet(2499)).label,'Мало');
});
test('several requests: the share is of the money of the day, so together they take the same as one would',()=>{
  const two=[payout(300,'queued'),payout(300,'queued')];
  assert.equal(pays(2500,0,[300,300]),true);assert.equal(read(wallet(2500),two).label,'Хватает');
  const l=read(wallet(1090),[payout(200,'approval'),payout(200,'queued')]);
  assert.deepEqual([l.level,l.label],['bad','Не хватает']);assert.deepEqual(l.waiting,{count:2,units:400_000_000n,exact:true});
  assert.match(spaces(l.notes[0]),/^Игроки ждут 400,00, а выплатить сейчас можно 272,50\. Пополни кошелёк примерно на 510,00, и всё уйдёт\.$/);
});
test('the owner\'s share holds below the limits of the module, and a higher one is offered only where it helps',()=>{
  const half={...RULES,singleBps:5000,playerBps:5000,casinoBps:5000,maximum:2000,share:30};
  assert.deepEqual([read(wallet(1000,0,{},half)).today,read(wallet(2000,0,{},half)).today,read(wallet(700,300,{},half)).today],[300_000_000n,600_000_000n,0n]);
  // 400 is above 30 % of 1000 and below half of it; 600 is above both.
  assert.match(read(wallet(1000,0,{},half),[payout(400,'queued')]).notes[0],/Пополни кошелёк примерно на 334,00.*Или подними процент на сутки/);
  assert.doesNotMatch(read(wallet(1000,0,{},half),[payout(600,'queued')]).notes[0],/подними процент/);
});
test('against the contract, in any order: «Хватает» and «Мало» always pay what waits, «Не хватает» names the smallest whole sum that does',()=>{
  let seed=7,checked={short:0,fits:0};const random=(n:number)=>(seed=seed*48271%2147483647)%n;
  const rules=[RULES,{...RULES,singleBps:2000,playerBps:1000},{...RULES,singleBps:1000,playerBps:3000,casinoBps:6000},{...RULES,singleBps:10000,playerBps:10000,casinoBps:10000,reserve:0},{...RULES,singleBps:5000,playerBps:5000,casinoBps:5000,share:30}];
  for(let i=0;i<4000;i++){
    const r=rules[i%rules.length],held=100+random(9000),sent=i%3?0:random(1200),amounts=Array.from({length:1+random(4)},()=>50+random(300));
    const l=read(wallet(held,sent,{},r),amounts.map(a=>payout(a,random(2)?'queued':'approval'))),name=JSON.stringify({r,held,sent,amounts,notes:l.notes});
    const works=paysAnyOrder(held,sent,amounts,r);
    assert.equal(l.label!=='Не хватает',works,name);
    if(works){checked.fits++;continue;}
    const add=advice(l);
    if(add===null){assert.ok(!paysAnyOrder(1e6,sent,amounts,r),name);continue;}
    checked.short++;assert.ok(paysAnyOrder(held+add,sent,amounts,r),name);assert.ok(!paysAnyOrder(held+add-1,sent,amounts,r),name);
  }
  assert.ok(checked.short>300&&checked.fits>300,JSON.stringify(checked));
});
test('against the contract: what the panel says may be paid does leave, to one player and split among several',()=>{
  for(const r of [RULES,{...RULES,singleBps:2000,playerBps:1000},{...RULES,singleBps:1000,playerBps:3000,casinoBps:6000},{...RULES,singleBps:5000,playerBps:5000,casinoBps:5000,share:30}])for(let held=300;held<12000;held+=97)for(const sent of [0,40,700]){
    const l=read(wallet(held,sent,{},r)),one=Number(l.one)/1e6,today=Number(l.today)/1e6,cent=(n:number)=>Math.floor(n*100+1e-6)/100,name=JSON.stringify({r,held,sent,one,today});
    if(one>=1){assert.ok(pays(held,sent,[cent(one)],r),name);assert.ok(one===500||!pays(held,sent,[Math.ceil(one)+1],r),name);}
    if(today>one&&today>=20)assert.ok(pays(held,sent,Array(20).fill(cent(today/20)),r),name);
  }
});
test('one request larger than one payment of the wallet is a shortage although everyone together fits',()=>{
  const l=read(wallet(1200),[payout(260,'approval')]);
  assert.equal(l.label,'Не хватает');assert.match(spaces(l.notes[0]),/^Самая крупная заявка 260,00, а одному игроку сейчас можно выплатить 240,00\. Пополни кошелёк примерно на 100,00/);
  assert.match(read(wallet(9000,0,{},{...RULES,maximum:200}),[payout(260,'approval')]).notes[0],/Выплата больше 200,00 не пройдёт, пока лимит сети не поднят\./);
});
test('money paid today counts also above the share of the day, and above the ceiling of 24 hours no sum is named',()=>{
  const l=read(wallet(3000,1000),[payout(200,'queued')]);
  assert.equal(l.one,0n);assert.equal(advice(l),800);
  const spent=read(wallet(20000,1900),[payout(200,'queued')]);
  assert.equal(spent.label,'Не хватает');assert.match(spent.notes[0],/Остальное уйдёт, когда освободится суточный лимит\./);assert.equal(advice(spent),null);
  for(const held of [1090,20000]){
    const tired=read(wallet(held,1900));
    assert.equal(tired.label,'Мало');assert.match(spaces(tired.notes[0]),/^Суточный лимит почти израсходован: одному игроку сейчас можно до /);assert.equal(advice(tired),null);
  }
});
test('a transfer already signed is owed and its money is not counted twice; requests missing from the lists never look fine',()=>{
  const n=wallet(4000,300),sending=payout(300,'sending');n.queue.inflight={payout:sending} as never;
  const l=read(n,[sending]);assert.deepEqual([l.label,l.waiting],['Хватает',{count:1,units:300_000_000n,exact:true}]);assert.equal(l.today,700_000_000n);
  const cut=wallet(4000),s=report([cut]);cut.queue.approval=3;const partial=walletLine(cut,s);
  assert.deepEqual([partial.waiting,partial.label],[{count:3,units:0n,exact:false},'Много заявок']);assert.match(walletsView(s),/от 0,00/);
});
test('the money goes to the wallet and the coin for the fees to the key that pays them; a closed wallet offers no address',()=>{
  const safe='0x'+'5'.repeat(40),key='0x'+'7'.repeat(40),shown=(n:ChainPayoutNetworkStatus)=>walletsView(report([n]));
  const l=read(wallet(4000));assert.deepEqual([l.address,l.payer],[safe,key]);
  assert.match(shown(wallet(4000)),new RegExp(`USDC на выплаты</span> <code class="full-address">${safe}.*ETH на комиссии</span> <code class="full-address">${key}`));
  for(const rest of [{block:'safe'},{stop:{seq:1,reason:'foreign',at:NOW}},{block:'mainnet',stop:{seq:1,reason:'foreign',at:NOW}}] as Partial<ChainPayoutNetworkStatus>[]){
    const html=shown(wallet(4000,0,rest));assert.ok(!html.includes(safe)&&!html.includes(key));assert.match(html,/Сейчас пополнять нечего/);
  }
  assert.ok(shown(wallet(4000,0,{block:'mainnet'})).includes(safe));
  // Without a Safe the wallet pays its fees itself.
  assert.match(shown(wallet(4000,0,{safe:null})),/USDC и ETH<\/span>/);
});
test('a closed, an unread and a silent wallet never look fine',()=>{
  assert.deepEqual([read(wallet(4000,0,{block:'mainnet'})).label,read(wallet(4000,0,{block:'mainnet'})).today],['Выплаты закрыты',null]);
  const unread=wallet(4000);unread.safe!.view=null;assert.equal(read(unread).label,'Ещё не проверен');
  const empty=wallet(4000);empty.balances.tokens=[];assert.equal(read(empty).label,'Ещё не проверен');
  const paused=wallet(4000);paused.safe!.view!.paused=true;assert.equal(read(paused).label,'Выплаты закрыты');
  const old=wallet(4000);old.balances.checkedAt=NOW-2*3600_000;assert.deepEqual([read(old).level,read(old).label],['warn','Старые данные']);
});
test('the coin for the fees is watched beside the money',()=>{
  const low=wallet(4000);low.balances.gasWei='9000000000000000';
  assert.deepEqual([read(low).level,read(low).label],['warn','Мало на комиссии']);assert.match(read(low).notes[0],/^Заканчивается ETH на комиссию сети, нужно от 0,01\.$/);
  const stuck=wallet(4000);stuck.balances.gasWei='0';stuck.wait={reason:'gas',since:NOW};assert.equal(read(stuck).level,'bad');
});
test('the panel: every network with its address, the total of several, texts of the server as text, no em dash',()=>{
  const other=wallet(300);Object.assign(other,{id:'polygon',name:'<b>Polygon</b>',symbol:'POL',treasury:'0x'+'6'.repeat(40)});
  const html=walletsView(report([wallet(4000),other]));
  assert.match(spaces(html),/Всего 4 300,00 \$/);assert.ok(html.includes('0x'+'5'.repeat(40))&&html.includes('0x'+'6'.repeat(40)));
  assert.ok(!html.includes('<b>Polygon')&&html.includes('&lt;b&gt;Polygon'));assert.ok(!html.includes(String.fromCharCode(0x2014)));
  assert.doesNotMatch(walletsView(report([wallet(4000)])),/Всего/);
  assert.match(walletsView(undefined,'Нет связи'),/Остатки не загрузились\. Нет связи/);
  assert.match(walletsView(report([])),/не настроены/);
});
