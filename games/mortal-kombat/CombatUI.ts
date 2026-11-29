import './combat.css';
import { COMBAT_STAKES, freshCombatState, neutralCombatInput, type CombatInput } from '../../src/shared/combat';
import type { CombatView } from '../../src/shared/combatView';
import type { ActivitiesState } from '../../src/shared/activities';
import type { ActivityHostContext } from '../../src/modules/ActivityHostContract';
import type { PlayerView } from '../../src/shared/world';
import { coins, demoWallet } from '../../src/wallet/WalletClient';
import { gameAudio } from '../../src/game/GameAudio';
import { language } from '../../src/i18n/index';
import { Arena } from './arena';
const en=language==='en';
const text=(ru:string,english:string)=>en?english:ru;
const icon=(path:string,size=22,width=2.6)=>`<svg width="${size}" height="${size}" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"></path></svg>`;
const CHECK=icon('M4 11.5l4.5 4.5 9.5-11',14,2.6);
const kbd=(keys:string[],label:string)=>`<span>${keys.map(key=>`<kbd>${key}</kbd>`).join('')}${label}</span>`;
export class CombatUI {
 private state:CombatView=freshCombatState();
 private root=document.createElement('section');
 private events=new AbortController();
 private input=neutralCombatInput();
 private canvas!:HTMLCanvasElement;
 private arena:Arena;
 private frame=0;
 private heartbeat:ReturnType<typeof setInterval>;
 private self:string;
 private lastHit=-1;
 private settlement='';
 private inputSequence=0;
 private disposed=false;
 private playingSince=0;
 private walletTimer?:ReturnType<typeof setTimeout>;
 private flashTimers=new Map<number,ReturnType<typeof setTimeout>>();
 // The last full line-up of a match: the server drops a player who closes the finished fight, the result screen keeps showing both.
 private roster?:{id:string;players:string[];names:string[];fighters:CombatView['fighters']};
 constructor(host:HTMLElement,private context:ActivityHostContext){
  this.self=context.self;this.root.className='nb-game';this.root.dataset.combat='';
  const card=(side:0|1)=>`<div class="nb-card" data-side="${side}"><span class="nb-avatar" data-avatar="${side}"></span><div class="nb-card-body"><div class="nb-card-top"><strong data-name="${side}"></strong><b data-hp="${side}">100</b></div><div class="nb-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" data-health="${side}" aria-label="${side?text('Здоровье второго игрока','Player two health'):text('Здоровье первого игрока','Player one health')}"><span class="nb-trail" data-trail="${side}"></span><span class="nb-fill" data-fill="${side}"></span></div><small data-note="${side}"></small></div></div>`;
  this.root.innerHTML=`<header class="nb-head"><div class="nb-title"><span class="nb-floor">${text('Балкон · этаж 2','Balcony · floor 2')}</span><h2>${text('Ночной бой','Night Fight')}</h2></div>
   <div class="nb-tools"><span class="nb-bank" data-bank></span><button class="nb-tool" type="button" data-rules-toggle aria-expanded="false" aria-label="${text('Правила','Rules')}">?</button><button id="shared-close" class="nb-close" type="button" aria-label="${text('Вернуться в зал','Return to hall')}">${icon('M5 5l12 12M17 5L5 17',16,2.4)}</button></div></header>
   <div class="nb-board">${card(0)}<div class="nb-clock"><span data-timer>90</span><small data-clock-label>${text('секунд','seconds')}</small></div>${card(1)}</div>
   <p class="nb-status" data-status role="status" aria-live="polite"></p>
   <div class="nb-stage"><div class="nb-arena">
    <canvas tabindex="0" aria-label="${text('Арена: крыша клуба ночью','Arena: the club rooftop at night')}"></canvas>
    <div class="nb-stake" data-stake-card>
     <div class="nb-stake-head"><strong>${text('Ставка на бой','Fight stake')}</strong><span>${text('Одинаковая у обоих. Смена ставки снимает готовность.','The same for both players. Changing it clears readiness.')}</span></div>
     <div class="nb-chips" role="group" aria-label="${text('Ставка на свою победу','Stake on your victory')}">${COMBAT_STAKES.map(stake=>`<button type="button" data-stake="${stake}" aria-pressed="false">${stake}</button>`).join('')}</div>
     <div class="nb-sums"><div><span>${text('Банк','Pool')}</span><strong data-sum="pot"></strong></div><div><span>${text('Победителю','Winner gets')}</span><strong data-sum="prize"></strong></div><div><span>${text('Комиссия 5%','Fee 5%')}</span><strong data-sum="fee"></strong></div></div>
     <div class="nb-ready-list">${[0,1].map(i=>`<div class="nb-ready-row" data-ready-row="${i}"><span class="nb-who"><i></i><span data-ready-name="${i}"></span></span><span class="nb-ready-state" data-ready-state="${i}"></span></div>`).join('')}</div>
     <button data-ready type="button" class="nb-primary"></button>
     <div class="nb-balance"><span data-balance></span><button data-wallet-open type="button">${text('Пополнить','Top up')}</button></div>
    </div>
    <div class="nb-count" data-count aria-hidden="true"></div>
    <div class="nb-pill" data-pill></div>
    <div class="nb-banner" data-banner aria-hidden="true"></div>
    <div class="nb-rules" data-rules hidden><strong>${text('Правила','Rules')}</strong><p>${text('Равные ставки из общего кошелька бесплатных виртуальных USDT. Пополнение доступно в кошельке, без перевода криптовалюты. Бой начинается, когда оба подтвердили одинаковую ставку. Один бой, 90 секунд. Удар рукой снимает 8, удар ногой 12, блок пропускает только 2. Победителю 95% банка, комиссия клуба 5%. Ничья: полный возврат. Выход после старта: сдача. Обрыв связи: 20 секунд на возврат.','Equal stakes from the shared free virtual USDT wallet. Top up in the wallet without a cryptocurrency transfer. The fight starts when both players confirm the same stake. One 90-second fight. A punch takes 8, a kick 12, a block lets only 2 through. The winner gets 95% of the pool, the club fee is 5%. Draw: full refund. Leaving after the start forfeits the fight. Reconnect within 20 seconds.')}</p><button type="button" class="nb-ghost" data-rules-close>${text('Понятно','Got it')}</button></div>
   </div></div>
   <div class="nb-result" data-result><div class="nb-result-text"><strong data-result-title></strong><span data-result-money></span><span class="nb-confirmed">${CHECK}${text('Расчёт подтверждён','Settlement confirmed')}</span></div><div class="nb-result-actions"><button data-rematch type="button" class="nb-primary">${text('Новый бой','New fight')}</button><button data-leave type="button" class="nb-ghost">${text('В зал','To the hall')}</button></div></div>
   <div class="nb-keys" aria-label="${text('Клавиши','Keys')}">${kbd(['A','D'],text('шаг','move'))}${kbd(['W'],text('прыжок','jump'))}${kbd(['J'],text('удар','punch'))}${kbd(['K'],text('нога','kick'))}${kbd(['L'],text('блок','block'))}<span class="nb-keys-note">${text('Стрелки тоже работают','Arrow keys work too')}</span></div>
   <div class="nb-controls" aria-label="${text('Управление боем','Fight controls')}">
    <div class="nb-pad"><span></span><button type="button" data-key="jump" aria-label="${text('Прыжок','Jump')}">${icon('M5 14l6-6 6 6')}</button><span></span><button type="button" data-key="left" aria-label="${text('Шаг влево','Move left')}">${icon('M14 5l-6 6 6 6')}</button><span class="nb-hub"></span><button type="button" data-key="right" aria-label="${text('Шаг вправо','Move right')}">${icon('M8 5l6 6-6 6')}</button></div>
    <div class="nb-hits"><span></span><button type="button" data-key="block" class="nb-block">${text('Блок','Block')}</button><button type="button" data-key="punch" class="nb-punch">${text('Удар','Punch')}</button><button type="button" data-key="kick" class="nb-kick">${text('Нога','Kick')}</button></div>
   </div>`;
  host.replaceChildren(this.root);
  this.canvas=this.root.querySelector('canvas')!;
  this.arena=new Arena(this.canvas);
  const motion=matchMedia('(prefers-reduced-motion: reduce)');this.arena.reduceMotion=motion.matches;
  const signal=this.events.signal;
  motion.addEventListener('change',()=>{this.arena.reduceMotion=motion.matches;},{signal});
  this.root.querySelector('#shared-close')!.addEventListener('click',()=>context.onClose(),{signal});
  this.root.querySelector('[data-leave]')!.addEventListener('click',()=>context.onClose(),{signal});
  this.root.querySelector('[data-wallet-open]')!.addEventListener('click',()=>window.dispatchEvent(new Event('royal-open-wallet')),{signal});
  this.root.querySelector('[data-ready]')!.addEventListener('click',()=>{void gameAudio.unlock();this.send('combat-ready',{stake:this.state.stake});this.canvas.focus();},{signal});
  this.root.querySelector('[data-rematch]')!.addEventListener('click',()=>this.send('combat-rematch'),{signal});
  this.root.querySelector('.nb-chips')!.addEventListener('click',event=>{
   const button=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-stake]');
   if(!button||button.disabled)return;const stake=Number(button.dataset.stake);
   if(stake!==this.state.stake)this.send('combat-stake',{stake});
  },{signal});
  const rules=this.root.querySelector<HTMLElement>('[data-rules]')!,toggle=this.root.querySelector<HTMLButtonElement>('[data-rules-toggle]')!;
  const showRules=(open:boolean)=>{rules.hidden=!open;toggle.setAttribute('aria-expanded',String(open));};
  toggle.addEventListener('click',()=>showRules(rules.hidden),{signal});
  this.root.querySelector('[data-rules-close]')!.addEventListener('click',()=>{showRules(false);toggle.focus();},{signal});
  const keys:Record<string,keyof CombatInput>={KeyA:'left',ArrowLeft:'left',KeyD:'right',ArrowRight:'right',KeyW:'jump',ArrowUp:'jump',KeyJ:'punch',KeyK:'kick',KeyL:'block'};
  const held=new Set<string>();
  for(const type of ['keydown','keyup'] as const)window.addEventListener(type,event=>{
   if((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]'))return;
   const key=keys[event.code];if(!key||event.repeat)return;event.preventDefault();
   if(type==='keydown')held.add(event.code);else held.delete(event.code);
   this.input[key]=[...held].some(code=>keys[code]===key);this.pushInput();
  },{signal});
  window.addEventListener('blur',()=>{held.clear();this.release();},{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){held.clear();this.release();}},{signal});
  this.root.querySelectorAll<HTMLButtonElement>('[data-key]').forEach(button=>{
   const key=button.dataset.key as keyof CombatInput;
   button.addEventListener('pointerdown',event=>{event.preventDefault();button.setPointerCapture(event.pointerId);this.input[key]=true;button.classList.add('pressed');this.pushInput();},{signal});
   for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,()=>{this.input[key]=false;button.classList.remove('pressed');this.pushInput();},{signal});
   button.addEventListener('contextmenu',event=>event.preventDefault(),{signal});
  });
  demoWallet.addEventListener('change',()=>this.render(),{signal});void demoWallet.refresh();
  this.update(context.state);this.heartbeat=setInterval(()=>this.pushInput(),100);
  context.send({type:'join',id:'mortal-kombat'});this.draw(performance.now());
 }
 private async refreshWallet(attempts=10){
  if(this.walletTimer)clearTimeout(this.walletTimer);
  await demoWallet.refresh();
  if(!this.disposed&&(!demoWallet.wallet||demoWallet.error)&&attempts>0)this.walletTimer=setTimeout(()=>{void this.refreshWallet(attempts-1);},500);
 }
 private send(type:string,extra:Record<string,unknown>={}){this.context.send({type,match:this.state.id,...extra});}
 private pushInput(){if(this.state.phase==='playing'||this.state.phase==='countdown')this.send('combat-input',{seq:++this.inputSequence,input:{...this.input}});}
 private release(){this.input=neutralCombatInput();this.root.querySelectorAll('.pressed').forEach(button=>button.classList.remove('pressed'));this.pushInput();}
 update(state:ActivitiesState){
  const old=this.state;this.state=state.combat??this.state;const s=this.state;
  if(s.id!==old.id)this.inputSequence=0;
  this.inputSequence=Math.max(this.inputSequence,s.fighters[s.players.indexOf(this.self)]?.inputSequence??0);
  const settlement=s.id+':'+s.phase;
  if(settlement!==this.settlement&&(s.phase==='countdown'||s.phase==='finished')){this.settlement=settlement;void this.refreshWallet();}
  if(s.phase==='playing'&&old.phase==='countdown'&&s.id===old.id)this.playingSince=performance.now();
  if(this.lastHit>=0&&s.id===old.id&&s.hitSeq!==this.lastHit&&!document.hidden){
   let strongest=0;
   s.fighters.forEach((fighter,index)=>{
    const before=old.fighters[index]?.health;if(before===undefined||fighter.health>=before)return;
    const damage=before-fighter.health,other=1-index;strongest=Math.max(strongest,damage);
    const kick=old.fighters[other]?.action==='high-kick'||s.fighters[other]?.action==='high-kick';
    this.arena.hit(index as 0|1,damage,kick,performance.now());
    if(damage>2)this.flashCard(index);
   });
   gameAudio.effect('hit',strongest&&strongest<=2?.2:.45);
  }
  this.lastHit=s.hitSeq;
  if(s.players.length===2&&s.fighters.length===2)this.roster={id:s.id,players:[...s.players],names:[...s.names],fighters:s.fighters.map(f=>({...f}))};
  this.render();
 }
 /** What the cards and arena show: after the fight a departed opponent stays on screen with the final health. */
 private shown():CombatView{
  const s=this.state,r=this.roster;
  if(s.phase!=='finished'||!r||r.id!==s.id||(s.players.length===2&&s.fighters.length===2))return s;
  return {...s,players:r.players,names:r.names,fighters:s.fighters.length===2?s.fighters:r.fighters};
 }
 updatePlayers(_players:PlayerView[],self:string){this.self=self;this.render();}
 private flashCard(index:number){
  const card=this.root.querySelector<HTMLElement>(`.nb-card[data-side="${index}"]`);if(!card)return;
  card.classList.remove('hit');void card.offsetWidth;card.classList.add('hit');
  clearTimeout(this.flashTimers.get(index));
  this.flashTimers.set(index,setTimeout(()=>{card.classList.remove('hit');this.flashTimers.delete(index);},420));
 }
 private render(){
  const s=this.state,v=this.shown(),side=s.players.indexOf(this.self),ownReady=s.ready.includes(this.self),q=(selector:string)=>this.root.querySelector<HTMLElement>(selector)!;
  this.root.dataset.phase=s.phase;
  const settled=s.phase==='finished'&&!!s.winner,fee=settled?s.fee:s.stake/10,prize=settled?s.payout:s.stake*1.9,pot=s.pot||s.stake*2;
  q('[data-bank]').innerHTML=`<span>${text('Банк','Pool')} ${coins(pot)}<i> USDT</i> · ${text('Победителю','Winner')} ${coins(prize)}<i> USDT</i> · ${text('Комиссия','Fee')} ${coins(fee)} USDT · ${text('Демо','Demo')}</span>`;
  q('[data-sum="pot"]').textContent=coins(s.stake*2)+' USDT';q('[data-sum="prize"]').textContent=coins(s.stake*1.9)+' USDT';q('[data-sum="fee"]').textContent=coins(s.stake/10)+' USDT';
  const winnerSide=s.winner?v.players.indexOf(s.winner):-1;
  for(let i=0;i<2;i++){
   const pid=v.players[i],health=v.fighters[i]?.health??100,name=v.names[i]??text('Свободное место','Open seat');
   const card=q(`.nb-card[data-side="${i}"]`);card.classList.toggle('own',!!pid&&pid===this.self);card.classList.toggle('winner',s.phase==='finished'&&winnerSide===i);card.classList.toggle('beaten',s.phase==='finished'&&winnerSide>=0&&winnerSide!==i);
   q(`[data-avatar="${i}"]`).textContent=(v.names[i]??'?').trim().charAt(0).toUpperCase()||'?';
   q(`[data-name="${i}"]`).textContent=name;
   q(`[data-hp="${i}"]`).textContent=String(Math.round(health));
   q(`[data-fill="${i}"]`).style.width=health+'%';q(`[data-trail="${i}"]`).style.width=health+'%';
   q(`[data-health="${i}"]`).setAttribute('aria-valuenow',String(Math.round(health)));
   const place=i?text('справа','right'):text('слева','left');
   q(`[data-note="${i}"]`).textContent=s.phase==='finished'&&winnerSide>=0?(winnerSide===i?text('Победа','Victory'):health<=0?text('Нокаут','Knockout'):text('Поражение','Defeat')):pid&&pid===this.self?text('Ты · ','You · ')+place:place.charAt(0).toUpperCase()+place.slice(1);
   q(`[data-ready-name="${i}"]`).textContent=name+(pid&&pid===this.self?text(' · ты',' · you'):'');
   const state=q(`[data-ready-state="${i}"]`),confirmed=!!pid&&s.players.includes(pid)&&s.ready.includes(pid);
   state.classList.toggle('done',confirmed);
   state.innerHTML=!pid?text('Ждём игрока','Waiting for a player'):confirmed?CHECK+text('Ставка подтверждена','Stake confirmed'):text('Выбирает ставку','Choosing a stake');
  }
  const stakeLocked=s.phase!=='waiting'||side<0;
  this.root.querySelectorAll<HTMLButtonElement>('[data-stake]').forEach(button=>{button.setAttribute('aria-pressed',String(Number(button.dataset.stake)===s.stake));button.disabled=stakeLocked;});
  const ready=q('[data-ready]') as HTMLButtonElement;const wallet=demoWallet.wallet,available=!!wallet&&!demoWallet.busy&&!demoWallet.pending&&!demoWallet.externalBusy&&wallet.balance>=s.stake;
  ready.disabled=!available||side<0||s.players.length<2||s.phase!=='waiting'||ownReady;
  ready.textContent=ownReady?text('Ты готов · ждём соперника','You are ready · waiting'):text('Готов: поставить ','Ready: stake ')+coins(s.stake)+' USDT';
  q('[data-balance]').textContent=wallet?text('Баланс ','Balance ')+coins(wallet.balance)+' USDT · '+text('Демо','Demo'):text('Проверяем баланс','Checking balance');
  q('[data-rematch]').hidden=side<0;
  const status=s.phase==='finished'?(s.winner?text('Победа: ','Winner: ')+s.winnerName+text('. Выплата: ','. Payout: ')+coins(s.payout)+text(' · Комиссия: ',' · Fee: ')+coins(s.fee):text('Ничья или отмена. Ставки возвращены.','Draw or cancelled. Stakes refunded.')):s.phase==='waiting'?(s.message||(s.players.length<2?text('Ждём второго игрока','Waiting for the second player'):text('Подтвердите одинаковые ставки и готовность','Confirm equal stakes and readiness'))):s.phase==='funding'?text('Проверяем ставки','Checking stakes'):s.phase==='settling'?text('Подтверждаем выплату','Confirming payout'):s.phase==='countdown'?text('Ставки зарезервированы. Приготовься!','Stakes reserved. Get ready!'):text('Снизь здоровье соперника до нуля. Блок пропускает только 2.','Reduce your opponent’s health to zero. A block lets only 2 through.');
  q('[data-status]').textContent=s.phase==='waiting'&&!available?(demoWallet.pending||demoWallet.externalBusy?text('Сначала проверь предыдущую операцию в кошельке.','Check the previous wallet operation first.'):wallet&&wallet.balance<s.stake?text('Пополни бесплатные виртуальные USDT, чтобы подтвердить ставку.','Top up free virtual USDT to confirm your stake.'):text('Проверяем общий игровой баланс USDT.','Checking the shared game USDT balance.')):status;
  q('[data-timer]').textContent=String(Math.ceil(s.remaining));
  q('[data-clock-label]').textContent=s.phase==='finished'||s.phase==='settling'?text('стоп','stop'):text('секунд','seconds');
  q('[data-pill]').textContent=s.phase==='funding'?text('Проверяем ставки','Checking stakes'):s.phase==='settling'?text('Подтверждаем выплату','Confirming payout'):'';
  const loser=winnerSide>=0?v.fighters[1-winnerSide]:undefined;
  q('[data-banner]').textContent=s.phase!=='finished'?'':s.winner?(loser&&loser.health<=0?text('Нокаут','Knockout'):s.remaining<=0?text('Время','Time'):text('Победа','Victory')):v.fighters.length?text('Ничья','Draw'):text('Отмена','Cancelled');
  q('[data-result-title]').textContent=s.winner?text('Победа: ','Winner: ')+s.winnerName:v.fighters.length?text('Ничья','Draw'):text('Бой отменён','Fight cancelled');
  q('[data-result-money]').innerHTML=s.winner?text('Выплата ','Payout ')+`<b>${coins(s.payout)} USDT</b> · `+text('Комиссия ','Fee ')+coins(s.fee)+' USDT · '+text('Демо','Demo'):text('Ставки возвращены полностью, без комиссии · Демо','Stakes refunded in full, no fee · Demo');
  this.renderCount();
 }
 private renderCount(){
  const s=this.state,count=this.root.querySelector<HTMLElement>('[data-count]')!;
  const value=s.phase==='countdown'?String(Math.max(1,Math.ceil(s.countdown))):s.phase==='playing'&&performance.now()-this.playingSince<800?text('Бой!','Fight!'):'';
  if(count.textContent!==value){count.textContent=value;count.classList.remove('pop');if(value){void count.offsetWidth;count.classList.add('pop');}}
 }
 private draw(time:number){
  this.frame=requestAnimationFrame(t=>this.draw(t));
  const s=this.state,v=this.shown();
  this.arena.frame(time,v.fighters,s.phase,s.winner?v.players.indexOf(s.winner):-1);
  if(s.phase==='playing')this.renderCount();
 }
 getState(){return{combat:this.state,charge:{charging:false,power:550},hockey:{local:null,rendered:[],puck:null,radius:0},frames:0};}
 hallChanged(){this.context.onClose();}
 destroy(){this.disposed=true;if(this.walletTimer)clearTimeout(this.walletTimer);this.flashTimers.forEach(timer=>clearTimeout(timer));this.flashTimers.clear();this.release();clearInterval(this.heartbeat);cancelAnimationFrame(this.frame);this.arena.destroy();this.events.abort();this.root.remove();}
}
