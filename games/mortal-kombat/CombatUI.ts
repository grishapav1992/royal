import './combat.css';
import { COMBAT_STAKES, freshCombatState, neutralCombatInput, type CombatInput } from '../../src/shared/combat';
import type { CombatView } from '../../src/shared/combatView';
import type { ActivitiesState } from '../../src/shared/activities';
import type { ActivityHostContext } from '../../src/modules/ActivityHostContract';
import type { PlayerView } from '../../src/shared/world';
import { coins, demoWallet } from '../../src/wallet/WalletClient';
import { gameAudio } from '../../src/game/GameAudio';
import { language } from '../../src/i18n/index';
const en=language==='en';
const text=(ru:string,english:string)=>en?english:ru;
const counts={"kano":{"blocking":3,"endure":3,"fall":7,"high-kick":7,"high-punch":8,"jumping":6,"stand":9,"walking":9},"subzero":{"blocking":3,"endure":3,"fall":7,"high-kick":7,"high-punch":8,"jumping":6,"stand":9,"walking":9}};
type Character=keyof typeof counts;
// A d-pad: one finger slides between cells, so stepping, jumping and jumping forward never need a second touch.
const PAD:[string,string,(keyof CombatInput)[]][]=[
 ['up-left','↖',['left','jump']],['up','↑',['jump']],['up-right','↗',['right','jump']],
 ['left','←',['left']],['none','',[]],['right','→',['right']],
];
type Burst={x:number;y:number;text:string;color:string;born:number};
const imageRoot='/assets/mortal-kombat/';
export class CombatUI {
 private state:CombatView=freshCombatState();
 private root=document.createElement('section');
 private events=new AbortController();
 private input=neutralCombatInput();
 private images=new Map<string,HTMLImageElement>();
 private canvas!:HTMLCanvasElement;
 private frame=0;
 private heartbeat:ReturnType<typeof setInterval>;
 private self:string;
 private lastHit=-1;
 private settlement='';
 private assetFailed=false;
 private failed=new Set<string>();
 private inputSequence=0;
 private disposed=false;
 private walletTimer?:ReturnType<typeof setTimeout>;
 // mk.js frames under right/ face left, so Sub-Zero on the left is mirrored to face Kano. In mk.js right/walking is
 // the mirrored left/walking-backward: in file order it steps away from the opponent, reversed it steps towards them.
 private stepX=[NaN,NaN];
 private freezeUntil=0;private frozenAt=0;
 private shake={until:0,power:0};
 private flash=[0,0];
 private bursts:Burst[]=[];
 private callout={text:'',until:0};
 private fallAt=[0,0];private lastPhase='';
 private padCell='none';
 private stepDirection=[0,0];
 constructor(host:HTMLElement,private context:ActivityHostContext){
  this.self=context.self;this.root.className='mk-game';this.root.dataset.combat='';this.root.dataset.assets='loading';
  this.root.innerHTML=`<header class="mk-heading"><div><small>ROYAL / PVP / 02</small><h2>MORTAL KOMBAT</h2></div><button id="shared-close" type="button" aria-label="${text('Вернуться в зал','Return to hall')}">×</button></header>
   <div class="mk-load" data-load role="status" aria-live="polite"><div class="mk-load-card"><small>ROYAL / PVP / 02</small><strong data-load-title>${text('ГОТОВИМ АРЕНУ','PREPARING THE ARENA')}</strong><progress data-load-bar max="1" value="0" aria-label="${text('Загрузка игры','Game loading')}"></progress><p data-load-note></p><button type="button" data-load-retry hidden>${text('Повторить загрузку','Retry loading')}</button></div></div>
   <div class="mk-bank"><span>${text('ОБЩИЙ БАНК','PRIZE POOL')} <strong data-pot>0</strong></span><span>${text('ПОБЕДИТЕЛЮ','WINNER GETS')} <strong data-prize>0</strong></span><span>${text('КОМИССИЯ','CASINO FEE')} <strong>5%</strong></span></div>
   <div class="mk-fighters"><div><strong data-name="0"></strong><progress data-health="0" max="100" value="100" aria-label="${text('Здоровье первого игрока','Player one health')}"></progress></div><span class="mk-versus">VS</span><div><strong data-name="1"></strong><progress data-health="1" max="100" value="100" aria-label="${text('Здоровье второго игрока','Player two health')}"></progress></div></div>
   <div class="mk-arena"><canvas width="720" height="400" tabindex="0" aria-label="${text('Арена Mortal Kombat','Mortal Kombat arena')}"></canvas><div data-overlay></div><span class="mk-timer" data-timer>90</span></div>
   <p class="mk-status" data-status role="status" aria-live="polite"></p>
   <div class="mk-wager"><label>${text('Твоя ставка','Your stake')} <select data-stake aria-label="${text('Ставка на свою победу','Stake on your victory')}">${COMBAT_STAKES.map(stake=>`<option value="${stake}">${stake}</option>`).join('')}</select></label><button data-wallet-open type="button">${text('Пополнить USDT','Top up USDT')}</button><button data-ready type="button">${text('Готов: подтвердить ставку','Ready: confirm stake')}</button><button data-rematch type="button" hidden>${text('Новый бой','New fight')}</button></div>
   <div class="mk-controls" aria-label="${text('Управление боем','Fight controls')}"><div class="mk-pad" data-pad aria-label="${text('Движение: проведи пальцем, чтобы шагнуть и прыгнуть','Movement: slide to step and jump')}">${PAD.map(([cell,label,keys])=>keys.length?`<button type="button" data-pad-cell="${cell}" ${keys.length===1?`data-key="${keys[0]}"`:''} aria-label="${label}">${label}</button>`:'<span aria-hidden="true"></span>').join('')}</div><div class="mk-actions">${[['block',text('Блок','Block'),'L'],['punch',text('Рука','Punch'),'J'],['kick',text('Нога','Kick'),'K']].map(([key,label,hint])=>`<button type="button" data-key="${key}" aria-label="${label} ${hint}">${label}<small>${hint}</small></button>`).join('')}</div></div>
   <p class="mk-rules">${text('Равные ставки из общего кошелька бесплатных виртуальных USDT. Пополнение доступно в кошельке, без перевода криптовалюты. Старт после готовности обоих. Один бой, 90 секунд. Ничья: полный возврат. Выход после старта: сдача. Обрыв связи: 20 секунд на возврат.','Equal stakes from the shared free virtual USDT wallet. Top up in the wallet without a cryptocurrency transfer. Both players must be ready. One 90-second fight. Draw: full refund. Leaving after the start forfeits the fight. Reconnect within 20 seconds.')}</p>
   <footer class="mk-footer">mk.js / Minko Gechev <span>WASD / ← ↑ → · J K L</span></footer>`;
  host.replaceChildren(this.root);
  this.root.querySelector('[data-ready]')!.parentElement!.before(this.root.querySelector('.mk-rules')!);this.canvas=this.root.querySelector('canvas')!;
  const signal=this.events.signal;
  this.root.querySelector('#shared-close')!.addEventListener('click',()=>context.onClose(),{signal});
  this.root.querySelector('[data-load-retry]')!.addEventListener('click',()=>this.retryImages(),{signal});
  this.root.querySelector('[data-wallet-open]')!.addEventListener('click',()=>window.dispatchEvent(new Event('royal-open-wallet')),{signal});
  this.root.querySelector('[data-ready]')!.addEventListener('click',()=>{void gameAudio.unlock();this.send('combat-ready',{stake:this.state.stake});this.canvas.focus();},{signal});
  this.root.querySelector('[data-rematch]')!.addEventListener('click',()=>this.send('combat-rematch'),{signal});
  this.root.querySelector('[data-stake]')!.addEventListener('change',event=>this.send('combat-stake',{stake:Number((event.target as HTMLSelectElement).value)}),{signal});
  const keys:Record<string,keyof CombatInput>={KeyA:'left',ArrowLeft:'left',KeyD:'right',ArrowRight:'right',KeyW:'jump',ArrowUp:'jump',KeyJ:'punch',KeyK:'kick',KeyL:'block'};
  const held=new Set<string>();
  for(const type of ['keydown','keyup'] as const)window.addEventListener(type,event=>{
   if(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable="true"]'))return;
   const key=keys[event.code];if(!key||event.repeat)return;
   // Browser and system shortcuts (Ctrl+D, Ctrl+L, Cmd+R…) stay with the browser.
   if(type==='keydown'&&(event.ctrlKey||event.metaKey||event.altKey))return;
   event.preventDefault();
   if(type==='keydown')held.add(event.code);else held.delete(event.code);
   this.input[key]=[...held].some(code=>keys[code]===key);this.pushInput();
  },{signal});
  window.addEventListener('blur',()=>{held.clear();this.release();},{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){held.clear();this.release();}},{signal});
  const pad=this.root.querySelector<HTMLElement>('[data-pad]')!;
  const padAt=(event:PointerEvent)=>{
   const box=pad.getBoundingClientRect(),column=Math.max(0,Math.min(2,Math.floor((event.clientX-box.left)/box.width*3))),row=(event.clientY-box.top)<box.height*.45?0:1;
   return PAD[row*3+column][0];
  };
  const setPad=(cell:string)=>{
   if(cell===this.padCell)return;this.padCell=cell;const keys=PAD.find(([id])=>id===cell)?.[2]??[];
   for(const key of ['left','right','jump'] as const)this.input[key]=keys.includes(key);
   pad.querySelectorAll<HTMLElement>('[data-pad-cell]').forEach(button=>button.classList.toggle('pressed',button.dataset.padCell===cell));
   this.pushInput();
  };
  pad.addEventListener('pointerdown',event=>{event.preventDefault();pad.setPointerCapture(event.pointerId);setPad(padAt(event));},{signal});
  pad.addEventListener('pointermove',event=>{if(pad.hasPointerCapture(event.pointerId))setPad(padAt(event));},{signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])pad.addEventListener(type,()=>setPad('none'),{signal});
  this.root.querySelectorAll<HTMLButtonElement>('.mk-actions [data-key]').forEach(button=>{
   const key=button.dataset.key as keyof CombatInput;
   button.addEventListener('pointerdown',event=>{event.preventDefault();button.setPointerCapture(event.pointerId);this.input[key]=true;button.classList.add('pressed');this.pushInput();},{signal});
   for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,()=>{this.input[key]=false;button.classList.remove('pressed');this.pushInput();},{signal});
  });
  this.loadImage('arenas/0/arena.png');
  for(const character of ['subzero','kano'] as const)for(const [action,total] of Object.entries(counts[character]))for(let i=0;i<total;i++)this.loadImage(`fighters/${character}/right/${action}/${i}.png`);
  this.paintLoad();
  demoWallet.addEventListener('change',()=>this.render(),{signal});void demoWallet.refresh();
  this.update(context.state);this.heartbeat=setInterval(()=>this.pushInput(),100);
  context.send({type:'join',id:'mortal-kombat'});this.draw(0);
 }
 private async refreshWallet(attempts=10){
  if(this.walletTimer)clearTimeout(this.walletTimer);
  await demoWallet.refresh();
  if(!this.disposed&&(!demoWallet.wallet||demoWallet.error)&&attempts>0)this.walletTimer=setTimeout(()=>{void this.refreshWallet(attempts-1);},500);
 }
 private send(type:string,extra:Record<string,unknown>={}){this.context.send({type,match:this.state.id,...extra});}
 private pushInput(){if(this.state.phase==='playing'||this.state.phase==='countdown')this.send('combat-input',{seq:++this.inputSequence,input:{...this.input}});}
 private release(){this.input=neutralCombatInput();this.padCell='none';this.root.querySelectorAll('.pressed').forEach(button=>button.classList.remove('pressed'));this.pushInput();}
 private loadImage(path:string){const img=new Image();img.onload=()=>{this.paintLoad();this.render();};img.src=imageRoot+path;img.onerror=()=>{this.failed.add(path);this.assetFailed=true;this.paintLoad();this.render();};this.images.set(path,img);}
 /** The arena and both fighters appear only when every frame has loaded; a failed frame offers a retry of the failed ones. */
 private paintLoad(){
  if(this.disposed)return;
  const total=this.images.size,done=[...this.images.values()].filter(img=>img.complete&&img.naturalWidth>0).length,failed=this.failed.size;
  const state=done===total?'ready':failed&&done+failed>=total?'error':'loading',previous=this.root.dataset.assets;
  this.root.dataset.assets=state;
  const q=(selector:string)=>this.root.querySelector<HTMLElement>(selector)!,bar=q('[data-load-bar]') as HTMLProgressElement;
  bar.max=Math.max(1,total);bar.value=done;
  q('[data-load-title]').textContent=state==='error'?text('АРЕНА НЕ ЗАГРУЗИЛАСЬ','THE ARENA DID NOT LOAD'):text('ГОТОВИМ АРЕНУ','PREPARING THE ARENA');
  q('[data-load-note]').textContent=state==='error'?text('Проверь соединение и повтори загрузку. Ставка не списывается.','Check your connection and retry. No stake is taken.'):text('Кадры бойцов: ','Fighter frames: ')+done+text(' из ',' of ')+total;
  const retry=q('[data-load-retry]') as HTMLButtonElement;retry.hidden=state!=='error';// The retry never takes focus from a text field, such as the chat beside the game.
  const typing=document.activeElement?.matches('input,textarea,select,[contenteditable="true"]');if(state==='error'&&previous!=='error'&&!typing)retry.focus({preventScroll:true});
 }
 private retryImages(){const paths=[...this.failed];this.failed.clear();this.assetFailed=false;for(const path of paths)this.loadImage(path);this.paintLoad();}
 update(state:ActivitiesState){
  const old=this.state;this.state=state.combat??this.state;const s=this.state;
  if(s.id!==old.id)this.inputSequence=0;
  this.inputSequence=Math.max(this.inputSequence,s.fighters[s.players.indexOf(this.self)]?.inputSequence??0);
  const settlement=s.id+':'+s.phase;
  if(settlement!==this.settlement&&(s.phase==='countdown'||s.phase==='finished')){this.settlement=settlement;void this.refreshWallet();}
  if(this.lastHit>=0&&s.id===old.id&&s.hitSeq!==this.lastHit&&s.hit)this.strike(s);
  this.lastHit=s.hitSeq;
  if(s.phase!==this.lastPhase){
   if(s.phase==='playing'&&this.lastPhase==='countdown')this.say(text('БОЙ!','FIGHT!'),900);
   if(s.phase==='settling'&&s.fighters.some(f=>f.health<=0)){this.say(text('НОКАУТ!','KNOCKOUT!'),1600);if(!document.hidden)gameAudio.effect('crash',.6);this.shake={until:performance.now()+320,power:10};}
   this.lastPhase=s.phase;
  }
  this.render();
 }
 /** Hit stop, a shake, a flash on the struck fighter, a damage number and a sound for every exchange. */
 private strike(s:CombatView){
  const hit=s.hit!,target=s.fighters[1-hit.side],now=performance.now();if(!target)return;
  const heavy=hit.knockdown?3:hit.kind==='kick'?2:1;
  if(!hit.blocked){this.frozenAt=now;this.freezeUntil=now+(hit.knockdown?150:hit.kind==='kick'?95:65);this.flash[1-hit.side]=now+90;}
  this.shake={until:now+(hit.blocked?90:120+heavy*50),power:hit.blocked?1.5:heavy*3};
  this.bursts.push({x:target.x+(Math.random()-.5)*20,y:373-target.y-170,text:hit.blocked?text('БЛОК','BLOCK'):'-'+hit.damage,color:hit.blocked?'#9fd3ff':hit.knockdown?'#ffcf5a':'#ff7a6b',born:now});
  if(hit.knockdown)this.say(text('СЕРИЯ ×3 · СБИТ С НОГ','3-HIT COMBO · KNOCKDOWN'),1100);
  else if(hit.combo===2&&!hit.blocked)this.say(text('СЕРИЯ ×2','2-HIT COMBO'),650);
  if(document.hidden)return;
  if(hit.blocked)gameAudio.effect('block',.5);
  else{gameAudio.effect('hit',hit.kind==='kick'?.75:.5);if(hit.kind==='kick'||hit.knockdown)gameAudio.effect('land',hit.knockdown?.7:.35);}
 }
 private say(message:string,ms:number){this.callout={text:message,until:performance.now()+ms};}
 updatePlayers(_players:PlayerView[],self:string){this.self=self;this.render();}
 private render(){
  const s=this.state,side=s.players.indexOf(this.self),ownReady=s.ready.includes(this.self),q=(selector:string)=>this.root.querySelector<HTMLElement>(selector)!;
  q('[data-pot]').textContent=coins(s.pot||s.stake*2)+' USDT · '+text('Демо','Demo');
  q('[data-prize]').textContent=coins(s.phase==='finished'?s.payout:s.stake*1.9)+' USDT · '+text('Демо','Demo');
  for(let i=0;i<2;i++){
   q('[data-name="'+i+'"]').textContent=(s.names[i]??text('Свободное место','Open seat'))+(s.players[i]===this.self?text(' · ты',' · you'):'')+(s.ready.includes(s.players[i])?' ✓':'');
   (q('[data-health="'+i+'"]') as HTMLProgressElement).value=s.fighters[i]?.health??100;
  }
  const stake=q('[data-stake]') as HTMLSelectElement;stake.value=String(s.stake);stake.disabled=s.phase!=='waiting'||side<0;
  const ready=q('[data-ready]') as HTMLButtonElement;const wallet=demoWallet.wallet,available=!!wallet&&!demoWallet.busy&&!demoWallet.pending&&!demoWallet.externalBusy&&wallet.balance>=s.stake;
  ready.disabled=!available||this.assetFailed||![...this.images.values()].every(img=>img.complete&&img.naturalWidth>0)||side<0||s.players.length<2||s.phase!=='waiting'||ownReady;
  ready.textContent=ownReady?text('Ты готов','You are ready'):text('Готов: поставить ','Ready: stake ')+coins(s.stake)+' USDT · '+text('Демо','Demo');
  q('[data-rematch]').hidden=s.phase!=='finished'||side<0;
  const status=s.phase==='finished'?(s.winner?text('Победил ','Winner: ')+s.winnerName+text('. Выплата: ','. Payout: ')+coins(s.payout)+text(' · Комиссия: ',' · Fee: ')+coins(s.fee):text('Ничья или отмена. Ставки возвращены.','Draw or cancelled. Stakes refunded.')):s.phase==='waiting'?(s.message||(s.players.length<2?text('Ждём второго игрока','Waiting for the second player'):text('Подтвердите одинаковые ставки и готовность','Confirm equal stakes and readiness'))):s.phase==='funding'?text('Проверяем ставки','Checking stakes'):s.phase==='settling'?text('Подтверждаем выплату','Confirming payout'):text('Снизь здоровье соперника до нуля.','Reduce your opponent’s health to zero.');
  q('[data-status]').textContent=s.phase==='waiting'&&!available?(demoWallet.pending||demoWallet.externalBusy?text('Сначала проверь предыдущую операцию в кошельке.','Check the previous wallet operation first.'):wallet&&wallet.balance<s.stake?text('Пополни бесплатные виртуальные USDT, чтобы подтвердить ставку.','Top up free virtual USDT to confirm your stake.'):text('Проверяем общий игровой баланс USDT.','Checking the shared game USDT balance.')):this.assetFailed?text('Не удалось загрузить графику. Переоткрой автомат.','Graphics failed to load. Reopen the cabinet.'):status;
  q('[data-overlay]').textContent=this.callout.until>performance.now()?this.callout.text:s.phase==='countdown'?String(Math.ceil(s.countdown)):s.phase==='waiting'?text('ВЫЗОВ ПРИНЯТ?','ACCEPT THE CHALLENGE?'):s.phase==='finished'?(s.winner?text('ПОБЕДА','VICTORY'):text('НИЧЬЯ','DRAW')):s.phase==='settling'?text('РАСЧЁТ','SETTLING'):'';
  q('[data-timer]').textContent=String(Math.ceil(s.remaining));
 }
 private draw(time:number){
  this.frame=requestAnimationFrame(t=>this.draw(t));const c=this.canvas.getContext('2d')!,s=this.state,now=performance.now(),reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Hit stop holds every fighter's frame for a few dozen milliseconds; the shake decays with it.
  const clock=now<this.freezeUntil?this.frozenAt:time;
  if(this.callout.until&&this.callout.until<=now){this.callout.until=0;this.render();}
  c.save();
  if(!reduce&&now<this.shake.until){const k=(this.shake.until-now)/320,p=this.shake.power*Math.min(1,k*2);c.translate((Math.random()-.5)*p*2,(Math.random()-.5)*p*1.4);}
  c.fillStyle='#121a23';c.fillRect(-20,-20,760,440);
  const background=this.images.get('arenas/0/arena.png');if(background?.complete&&background.naturalWidth)c.drawImage(background,0,0,720,400);
  c.fillStyle='#07091255';c.fillRect(0,0,720,400);
  const fs=s.fighters.length?s.fighters:[{x:240,y:0,action:'stand'},{x:480,y:0,action:'stand'}];
  fs.forEach((f,index)=>{
   const character:Character=index?'kano':'subzero',action=f.action as keyof typeof counts[Character];
   const total=counts[character][action]??1;
   if(f.x!==this.stepX[index]){if(Number.isFinite(this.stepX[index]))this.stepDirection[index]=Math.sign(f.x-this.stepX[index]);this.stepX[index]=f.x;}
   const facing=index?-1:1,towards=action==='walking'&&this.stepDirection[index]*facing>=0;
   let step=reduce?0:Math.floor(clock/95)%total;
   // A fall plays once and stays down; after a knockdown the same frames run back as the fighter rises.
   if(action==='fall'){
    if(!this.fallAt[index])this.fallAt[index]=now;
    const knock=Number(('knock' in f&&f.knock)||0),down=Math.min(total-1,Math.floor((now-this.fallAt[index])/90));
    step=reduce?total-1:knock>0&&knock<.3?Math.min(down,Math.floor(knock/.3*(total-1))):down;
   }else this.fallAt[index]=0;
   const n=towards?total-1-step:step,img=this.images.get(`fighters/${character}/right/${action}/${n}.png`);
   c.fillStyle='#0007';c.beginPath();c.ellipse(f.x,375,45,8,0,0,Math.PI*2);c.fill();
   if(img?.complete&&img.naturalWidth){
    c.save();c.translate(f.x,373-f.y);if(!index)c.scale(-1,1);const scale=1.65;c.drawImage(img,-img.naturalWidth*scale/2,-img.naturalHeight*scale,img.naturalWidth*scale,img.naturalHeight*scale);
    if(now<this.flash[index]){c.globalCompositeOperation='lighter';c.globalAlpha=.55;c.drawImage(img,-img.naturalWidth*scale/2,-img.naturalHeight*scale,img.naturalWidth*scale,img.naturalHeight*scale);}
    c.restore();
   }
  });
  // Damage numbers rise from the struck fighter and fade.
  this.bursts=this.bursts.filter(b=>now-b.born<800);
  for(const b of this.bursts){const k=(now-b.born)/800;c.globalAlpha=1-k;c.font='900 26px Arial';c.textAlign='center';c.lineWidth=4;c.strokeStyle='#000';c.fillStyle=b.color;const y=b.y-(reduce?0:k*36);c.strokeText(b.text,b.x,y);c.fillText(b.text,b.x,y);}
  c.globalAlpha=1;c.restore();
 }
 getState(){return{feedback:{callout:this.callout.until>performance.now()?this.callout.text:'',bursts:this.bursts.map(b=>b.text),pad:this.padCell},combat:this.state,charge:{charging:false,power:550},hockey:{local:null,rendered:[],puck:null,radius:0},frames:0};}
 hallChanged(){this.context.onClose();}
 destroy(){this.disposed=true;if(this.walletTimer)clearTimeout(this.walletTimer);for(const img of this.images.values()){img.onload=null;img.onerror=null;}this.release();clearInterval(this.heartbeat);cancelAnimationFrame(this.frame);this.events.abort();this.root.remove();}
}
