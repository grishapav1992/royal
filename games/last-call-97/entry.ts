import {readGameHost,type GameModuleV1} from '../../src/modules/GameHostContract';
import {createRoyalSlotServices} from '../../src/modules/RoyalSlotServices';
import {createSlotActions} from '../../templates/slot-primitive/src/actions';
import {syncStakeSelect,validStakeDraft} from '../../src/ui/stakeSelection';
import {LAST_CALL_GAME,DRIVE,wins,type LastCallRound,AWARDS} from '../../src/shared/lastCall97';
import {bindLastCallFeedback,lastCallEffects} from './reactions';
import {pictogram} from './art';
import './street.css';

export const gameId=LAST_CALL_GAME, apiVersion=1, rulesVersion=1, progressVersion=1;
export const mount:GameModuleV1['mount']=(host,context)=>{
 const runtime=readGameHost(), en=runtime.i18n.language==='en', text=(ru:string,english:string)=>en?english:ru;
 const title=text('Последний звонок ’97','Last Call ’97');context?.setTitle?.(title);
 const names=en?['Tape','Pager','Keys','Taxi','Van','Coupe','Payphone']:['Кассета','Пейджер','Ключи','Такси','Фургон','Купе','Таксофон'];
 const stops=en?['Fish market','Drawbridge','Docks']:['Рыбный рынок','Разводной мост','Доки'];
 const services=createRoyalSlotServices<LastCallRound>(runtime,{gameId,rulesVersion,ordinaryStart:()=>({}),freeMoves:()=>[{id:DRIVE}],project:s=>s.view.lastCall?{revision:s.view.lastCall.boards.length,view:s.view.lastCall}:undefined});
 const cmd=createSlotActions(services,{bigWinMultiplier:20}), money=(c:string)=>`${(Number(c)/100).toFixed(2)} USDT`;
 const root=document.createElement('section');root.className='lc97';host.replaceChildren(root);
 root.innerHTML=`<header><div><small>${text('Портовая диспетчерская','Harbour dispatch')} / FM 97.0</small><h2>${title}</h2></div><span class="lc-clock">02:17</span></header><div class="lc-stage"><div class="lc-grid"></div><svg class="lc-overlay" viewBox="0 0 500 300" preserveAspectRatio="none" aria-hidden="true"></svg></div><p class="lc-status" role="status"></p><div class="lc-ticket"></div><footer><label>${text('Ставка','Stake')} <select aria-label="${text('Общая ставка','Total stake')}">${services.stakes.presetsCents.map(s=>`<option value="${s}">${money(s)}</option>`).join('')}</select></label><span class="lc-balance"></span><button class="lc-go" type="button"></button></footer><details><summary>${text('Правила и выплаты','Rules and payouts')}</summary><p>${text('Одна ставка на 10 линий. От трёх символов подряд слева; на линии оплачивается старшая комбинация. Три таксофона в любом месте открывают ровно три бесплатных перегона. Только в них купе заменяет обычные символы и остаётся на месте.','One stake buys all 10 lines. Three or more from the left pay the best match on each line. Three payphones anywhere award three free drives. Only during drives, coupes substitute for ordinary symbols and stay in place.')}</p><p>${text('За 3 / 4 / 5 символов, в баллах','Points for 3 / 4 / 5 symbols')}: ${AWARDS.map((a,i)=>names[i]+' '+a.join('/')).join('; ')}. ${text('Баллы × 0,42946 × ставка. Округление один раз за раунд.','Points × 0.42946 × stake. Rounded once per round.')}</p></details>`;
 const q=<T extends HTMLElement=HTMLElement>(s:string)=>root.querySelector<T>(s)!;
 const select=q<HTMLSelectElement>('select'),go=q<HTMLButtonElement>('button'),status=q('.lc-status');let stake='10',paused=false,alive=true,run=0;
 const idle=[0,3,1,2,4,5,1,4,0,6,2,4,3,1,5];
 function render(){
  const s=services.read(),r=s.round, boards=r?.view.boards??[],board=boards.at(-1)??idle, bonus=boards.length>1, hit=wins(board,bonus), lit=new Set(r?hit.flatMap(w=>w.cells):[]);
  root.classList.toggle('lc-call',boards.length===1&&r?.state==='active');
  root.classList.toggle('lc-driving',boards.length>1||s.status==='continue');
  q('.lc-grid').innerHTML=board.map((v,i)=>`<div class="lc-cell${lit.has(i)?' lc-hit':''}${bonus&&v===5?' lc-held':''}${v===6?' lc-phone':''}" aria-label="${names[v]}">${pictogram(v)}<span>${names[v]}</span></div>`).join('');
  syncStakeSelect(select,s.status==='continue'&&r?r.stakeCents:stake,services.stakes.presetsCents,paused||s.status!=='spin',100,10000);
  q('.lc-balance').textContent=text('Баланс','Balance')+': '+(s.balanceLabel??'…');
  status.textContent=s.error||(s.status==='continue'?(boards.length===1?text('Входящий вызов. Вишнёвое купе у рынка.','Incoming call. Cherry coupe at the market.'):stops[boards.length-2])+` · ${text('Впереди','Remaining')}: ${4-boards.length}`:s.status==='busy'?text('Связь с диспетчером…','Calling dispatch…'):s.status==='signed-out'?text('Войдите в зал для игры','Sign in to play'):r?text('Смена закрыта. Выплата: ','Shift closed. Paid: ')+money(r.returnedCents):text('Ночная смена. Все десять дорог открыты.','Night shift. All ten routes open.'));
  const points=(b:number[],i:number)=>wins(b,i>0).reduce((sum,w)=>sum+w.points,0);
  // Show exact contributions; only the final wallet amount is rounded to cents.
  const slice=(b:number[],i:number)=>`${(points(b,i)*Number(r!.stakeCents)*42946/10000000).toFixed(7).replace(/0+$/,'').replace(/\.$/,'')||'0'} USDT`;
  q('.lc-ticket').innerHTML=boards.length===4&&r?`<b>${text('Гаражная квитанция','Garage receipt')}</b>`+boards.map((b,i)=>`<span>${i?stops[i-1]:text('Вращение','Spin')}: ${slice(b,i)}</span>`).join('')+`<strong>${text('Начислено','Paid')}: ${money(r.returnedCents)}</strong>`:'';
  go.disabled=paused||!['spin','continue','recover','sync-required'].includes(s.status);go.textContent=s.status==='continue'?text('Перегон: ','Drive: ')+stops[boards.length-1]:s.status==='recover'?text('Проверить ход','Recover'):s.status==='sync-required'?text('Обновить','Refresh'):text('Вращать','Spin');
 }
 select.onchange=()=>{stake=select.value;};go.onclick=async()=>{const s=services.read();try{if(s.status==='continue'&&s.round)await cmd.playFree(s.round,DRIVE);else if(s.status==='recover')await cmd.recover();else if(s.status==='sync-required')await cmd.refresh();else if(s.status==='spin'&&validStakeDraft(root,true))await cmd.bet((Number(select.value)/100).toFixed(2));}catch(e){if(alive)status.textContent=e instanceof Error?e.message:String(e);}};
 const overlay=root.querySelector('.lc-overlay')!;
 const stop=()=>{run++;overlay.replaceChildren();};
 const effects=lastCallEffects(async (event,signal)=>{
  const {boards}=event.round.view, seq=++run;
  if(event.type==='bet'&&event.round.state==='active'){
   const audio=runtime.gameAudio,c=audio.context;if(c?.state==='running'&&audio.output)for(const delay of [0,.17]){const o=c.createOscillator(),g=c.createGain(),at=c.currentTime+delay;o.frequency.value=948;g.gain.setValueAtTime(.001,at);g.gain.exponentialRampToValueAtTime(.055,at+.01);g.gain.exponentialRampToValueAtTime(.001,at+.12);o.connect(g);g.connect(audio.output);o.start(at);o.stop(at+.13);const silence=()=>g.disconnect();signal.addEventListener('abort',silence,{once:true});o.onended=()=>{signal.removeEventListener('abort',silence);o.disconnect();g.disconnect();};}
  }
  for(const w of wins(boards.at(-1)!,boards.length>1)){
   if(seq!==run||!alive||paused)break;
   const d=w.cells.map((i,j)=>`${j?'L':'M'}${(i%5)*100+50} ${Math.floor(i/5)*100+50}`).join(' ');
   overlay.innerHTML=`<path d="${d}"/>`+(matchMedia('(prefers-reduced-motion: reduce)').matches?'':`<g><rect x="-8" y="-4" width="16" height="8" rx="3" fill="#ffaf8c"/><animateMotion dur=".48s" fill="freeze" rotate="auto" path="${d}"/></g>`);
   await new Promise(r=>setTimeout(r,520));
  }
  if(seq===run)overlay.replaceChildren();
 },event=>{
  if(event.type==='bet'||event.type==='free')return;
  const labels={loss:text('Без выплаты','No payout'),partial:text('Частичный возврат','Partial return'),return:text('Ставка возвращена','Stake returned'),win:text('Выигрыш','Win'),bigwin:text('Крупный выигрыш','Big win')};
  status.textContent=labels[event.type]+': '+money(event.round.returnedCents);
  runtime.reactions.emitGameOutcome(root,event.round.spentCents,event.round.returnedCents);
 });
 const feedback=bindLastCallFeedback(cmd,effects,()=>services.read().round);
 const unsubscribe=services.subscribe(()=>{feedback.cancel();stop();render();});
 const visibility=()=>{if(paused||document.hidden){feedback.pause();stop();}else feedback.resume();};
 document.addEventListener('visibilitychange',visibility);visibility();render();void cmd.refresh().catch(()=>{if(alive)render();});
 return {getState:()=>services.read(),pause(){paused=true;visibility();render();},resume(){paused=false;visibility();render();},destroy(){alive=false;document.removeEventListener('visibilitychange',visibility);feedback.pause();stop();unsubscribe();root.remove();}};
};
