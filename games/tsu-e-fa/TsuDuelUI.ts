import type {GameModuleContextV1} from '../../src/modules/GameHostContract';
import {TSU_E_FA_CHOICES,type TsuEFaChoice} from '../../src/shared/tsuEFa';
import {TSU_DUEL_STAKES,TSU_DUEL_CHANT,TSU_DUEL_BEAT_MS} from '../../src/shared/tsuDuel';
import {formatNileUnits} from '../../src/shared/nileWallet';
import {handScene,handIcon} from './HandArt';
import type {GameAudio} from '../../src/game/GameAudio';
import {TsuSounds} from './TsuSounds';
import {TsuFeedback} from './TsuFeedback';
import './tsu-duel.css';
import { t, tr } from './text';
type Context=NonNullable<GameModuleContextV1['pvp']>;
type Round={round:number;choices:[TsuEFaChoice,TsuEFaChoice];winner:0|1|null};
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const labels:Record<TsuEFaChoice,string>={rock:t('Камень'),scissors:t('Ножницы'),paper:t('Бумага')};
const lower:Record<TsuEFaChoice,string>={rock:t('камень'),scissors:t('ножницы'),paper:t('бумага')};
const beats:Record<TsuEFaChoice,string>={rock:t('Камень бьёт ножницы'),scissors:t('Ножницы режут бумагу'),paper:t('Бумага бьёт камень')};
const targetWords:Record<number,string>={2:t('до двух побед'),3:t('до трёх побед'),4:t('до четырёх побед'),5:t('до пяти побед')};
const money=(v:string)=>formatNileUnits(v)+' USDT';
const lock='<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const speaker=(muted:boolean)=>`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z"/>${muted?'<path d="m17 9 5 6M22 9l-5 6"/>':'<path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/>'}</svg>`;
const BEATS=TSU_DUEL_CHANT.length,LAST_COUNT=BEATS-2;

/** Rounds seen in this tab. The server keeps only the last result, so the strip survives a reload through session storage. */
function loadHistory(id:string):Round[]{try{const v=JSON.parse(sessionStorage.getItem('td-history:'+id)||'[]');return Array.isArray(v)?v:[];}catch{return [];}}
function saveHistory(id:string,rounds:Round[]){try{sessionStorage.setItem('td-history:'+id,JSON.stringify(rounds.slice(-12)));}catch{/* Private mode keeps the strip in memory only. */}}

export class TsuDuelUI{
  private root=document.createElement('section');private unsubscribe:()=>void;private frame=0;private stopPreferences:()=>void;
  private sounds:TsuSounds;private feedback:TsuFeedback;private paused=false;private dead=false;
  private key='';private confirm=false;private freshRound=-1;private showThree=false;
  private menu=false;private rules=false;private historyId='';private history:Round[]=[];
  constructor(host:HTMLElement,private context:Context,private sharedAudio:GameAudio){
    this.root.className='td-game';host.replaceChildren(this.root);
    this.sounds=new TsuSounds(sharedAudio,this.root.ownerDocument);this.feedback=new TsuFeedback(this.sounds);
    this.unsubscribe=context.subscribe(()=>this.render());this.stopPreferences=sharedAudio.onPreferences(()=>this.render());
    this.root.addEventListener('pointerdown',this.gesture);this.root.addEventListener('keydown',this.gesture);
    document.addEventListener('visibilitychange',this.visibility);this.render();this.frame=requestAnimationFrame(this.tick);
  }
  private gesture=(e:Event)=>{void this.sounds.unlock();
    if(this.menu&&e.type==='pointerdown'&&!(e.target as HTMLElement).closest('.td-menu,[data-more]')){this.menu=false;this.render();}
    if(this.menu&&e instanceof KeyboardEvent&&e.key==='Escape'){this.menu=false;this.render();this.root.querySelector<HTMLButtonElement>('[data-more]')?.focus();}};
  private visibility=()=>{if(document.hidden)this.sounds.cancel();this.render();};
  private tick=()=>{if(this.dead)return;this.clock();this.frame=requestAnimationFrame(this.tick);};
  private feedbackFrame(){const snapshot=this.context.get(),c=snapshot?.active,s=snapshot?.tsuEFa;return c&&s?this.feedback.update(c,s,this.context.now?.()??Date.now(),performance.now(),!this.paused&&!document.hidden):false;}
  /** Adds the last revealed round once its result may be shown. */
  private remember(id:string,last:{round:number;choices:[TsuEFaChoice,TsuEFaChoice];winner:0|1|null}|null,hidden:boolean){
    if(this.historyId!==id){this.historyId=id;this.history=loadHistory(id);}
    if(!last||hidden||this.history.some(r=>r.round===last.round))return;
    this.history=[...this.history,{round:last.round,choices:[last.choices[0],last.choices[1]] as [TsuEFaChoice,TsuEFaChoice],winner:last.winner}].sort((a,b)=>a.round-b.round);saveHistory(id,this.history);
  }
  private render(){
    const snapshot=this.context.get(),c=snapshot?.active,s=snapshot?.tsuEFa;if(!c||!s)return;
    if(c.status!=='playing'){this.confirm=false;this.menu=false;}
    const waiting=this.feedbackFrame(),muted=this.sharedAudio.getPreferences().muted;
    const busy=this.context.busy(),key=JSON.stringify([c,s,busy,this.confirm,waiting,muted,this.menu,this.rules]);if(key===this.key)return;this.key=key;
    const wasWaiting=this.root.dataset.waiting==='true';this.root.dataset.waiting=String(waiting);
    const self=s.self,other=self===0?1:0,ownId=self===0?c.creatorId:c.opponentId!,peerId=self===0?c.opponentId!:c.creatorId;
    const terms=c.status==='arriving',playing=c.status==='playing',finished=c.status==='finished'||c.status==='cancelled';
    const paused=!!c.disconnected.length,stage=s.duel?.stage??'select',revealed=(stage==='reveal'||finished)&&!waiting;
    this.remember(c.id,s.last as Round|null,waiting);
    const score=this.feedback.score(s.score,performance.now());
    const left=revealed?s.last?.choices[self]??'rock':'rock',right=revealed?s.last?.choices[other]??'rock':'rock';
    const names=[self===0?c.creatorName:c.opponentName,self===0?c.opponentName:c.creatorName];
    const ready=c.ready.includes(ownId),peerReady=c.ready.includes(peerId);
    const disabled=busy||paused||!playing||stage!=='select'||s.locked[self];
    const fresh=this.freshRound>=0&&!!s.last&&s.last.round>this.freshRound&&document.visibilityState==='visible';
    this.freshRound=s.last?.round??Math.max(0,this.freshRound);this.showThree=stage==='reveal'&&(this.showThree||fresh);
    const won=c.winnerId===ownId;
    const result=waiting?t('Оба знака закрыты. Раскрываем на «три».'):finished?c.winnerId===null?c.reason==='cancel'?t('Подготовка отменена. Деньги не списаны.'):t('Матч отменён. Ставки возвращены.'):won?tr`Ты победил! Начислено ${money(c.payoutUnits)}.`:t('Соперник выиграл матч.')
      :terms?t('Согласуйте ставку и оба нажмите «Готово».'):stage==='reveal'?(s.last?.winner===null?t('Ничья. Повторяем раунд.'):s.last?.winner===self?t('Твоё очко!'):t('Очко соперника.'))
      :stage==='countdown'?t('Оба знака закрыты. Раскрываем на «три».'):s.locked[self]?t('Твой знак закрыт. Ждём выбор соперника.'):t('Выбери знак втайне от соперника.');
    const focus=(this.root.querySelector(':focus')as HTMLElement|null)?.dataset.choice;
    const beatDelay=s.duel?Math.max(0,(this.context.now?.()??Date.now())-s.duel.startsAt)%TSU_DUEL_BEAT_MS:0;
    const target=targetWords[s.target]??tr`до ${s.target} побед`,round=stage==='reveal'&&s.last?s.last.round:s.round;
    // Card state: readiness before the match, the hidden choice during a round, the sign after it is shown.
    const meta=(side:0|1,own:boolean)=>{
      if(terms)return own?t('Ты · бордовый рукав'):t('Соперник · синий рукав');
      if(revealed&&s.last)return (own?t('Ты · '):t('Соперник · '))+lower[s.last.choices[side]];
      if(playing&&stage==='select')return own?(s.locked[side]?t('Ты · знак закрыт'):t('Ты · выбираешь')):(s.locked[side]?t('Соперник · выбрал'):t('Соперник · выбирает…'));
      return own?t('Ты · знак закрыт'):t('Соперник · знак закрыт');
    };
    const chip=(side:0|1,own:boolean)=>{
      if(terms){const r=own?ready:peerReady;return `<b class="td-ready" data-on="${r}" ${own?'':'data-peer-ready'}><i></i>${r?t('Готов'):t('Ещё не готов')}</b>`;}
      if(finished&&c.winnerId!==null&&(c.winnerId===(own?ownId:peerId)))return t('<b class="td-chip win">ПОБЕДА</b>');
      if(playing&&own&&s.locked[side]&&!revealed)return tr`<b class="td-chip">${lock}ЗНАК ЗАКРЫТ</b>`;
      return '';
    };
    const wins=(side:0|1,own:boolean)=>tr`<span class="td-wins" role="img" aria-label="${esc(names[own?0:1])}: побед ${score[side]} из ${s.target}">${Array.from({length:s.target},(_,i)=>`<i class="${i<score[side]?'on':''}"></i>`).join('')}</span>`;
    const card=(side:0|1,own:boolean)=>`<div class="td-card ${own?'own':'peer'}"><i class="td-avatar" aria-hidden="true">${esc((names[own?0:1]||'?').trim().charAt(0).toUpperCase()||'?')}</i><div class="td-who"><strong>${esc(names[own?0:1])}</strong><small>${esc(meta(side,own))}</small></div>${chip(side,own)}${wins(side,own)}</div>`;
    const winnerName=c.winnerId===ownId?names[0]:names[1];
    // A match can also end by surrender, selection timeout or a lost connection; only a played win shows the beating sign.
    const why=c.reason==='resign'?t('Сдача'):c.reason==='timeout'?t('Время на выбор вышло'):c.reason==='disconnect'?t('Связь не восстановилась'):s.last?(s.last.winner===null?t('Ничья'):beats[s.last.choices[s.last.winner]]):t('Матч окончен');
    const verdict=c.reason==='resign'?t('Победа: ')+winnerName:c.reason==='timeout'||c.reason==='disconnect'?t('Техническая победа: ')+winnerName:`${winnerName} ${won?t('побеждает'):t('выигрывает')} ${score[c.winnerId===ownId?self:other]} : ${score[c.winnerId===ownId?other:self]}`;
    const plate=finished?tr`<div class="td-plate" role="status"><small>${c.winnerId===null?(c.reason==='cancel'?t('Матч не состоялся'):c.reason==='draw'?t('Никто не выбрал знак вовремя'):t('Связь с залом прервалась')):esc(why)}</small><strong>${c.winnerId===null?esc(c.reason==='cancel'?t('Подготовка отменена'):t('Матч отменён')):esc(verdict)}</strong><span>${c.winnerId===null?(c.reason==='cancel'?t('Деньги не списаны'):t('Ставки возвращены на баланс')):won?tr`Начислено ${money(c.payoutUnits)}`:tr`Победителю ${money(c.payoutUnits)}`}</span><button type="button" class="td-gold" data-leave>Вернуться в зал</button></div>`
      :playing&&revealed&&stage==='reveal'&&s.last?`<div class="td-plate round"><small>${esc(s.last.winner===null?t('Ничья'):beats[s.last.choices[s.last.winner]])}</small><strong>${s.last.winner===null?t('Переигрываем раунд'):s.last.winner===self?t('Твоё очко'):tr`Очко: ${esc(names[1])}`}</strong></div>`:'';
    const history=this.history.length?tr`<div class="td-history" aria-label="Сыгранные раунды"><span>Раунды</span>${this.history.map(r=>tr`<span class="td-round ${r.winner===null?'tie':r.winner===self?'own':'peer'}" aria-label="Раунд ${r.round}: ${lower[r.choices[self]]} против ${lower[r.choices[other]]}, ${r.winner===null?t('ничья'):r.winner===self?t('твоё очко'):t('очко соперника')}">${handIcon(r.choices[self])}<small>против</small><span class="td-mirror">${handIcon(r.choices[other])}</span><b>${r.winner===null?t('ничья'):esc(names[r.winner===self?0:1])}</b></span>`).join('')}</div>`:'';
    this.root.dataset.phase=terms?'terms':finished?'finished':stage;
    this.root.innerHTML=tr`<div class="td-bar"><div class="td-bank">Банк <b>${money(c.potUnits)}</b><i></i>Победителю <b>${money(c.payoutUnits)}</b><i></i>Комиссия <b>${money(c.feeUnits)}</b></div>
      <div class="td-tools"><button type="button" class="td-tool" data-rules aria-expanded="${this.rules}" aria-controls="td-rules" aria-label="Правила">?</button><button type="button" class="td-tool" data-sound aria-label="${muted?t('Включить звук'):t('Выключить звук')}" aria-pressed="${!muted}" title="Общий звук Royal">${speaker(muted)}</button>${playing?tr`<button type="button" class="td-tool" data-more aria-expanded="${this.menu}" aria-controls="td-menu" aria-label="Ещё">•••</button><div class="td-menu" id="td-menu" ${this.menu?'':'hidden'}><button type="button" data-exit>Сдаться</button></div>`:''}</div></div>
      <p class="td-rules" id="td-rules" ${this.rules?'':'hidden'}>Матч ${esc(target)}, ничья очко не даёт. На выбор знака 30 секунд, знак видишь только ты. Знаки раскрываются вместе на слове «три». Одна ставка на весь матч, победителю банк за вычетом 5% комиссии.</p>
      <header class="td-heading">${card(self,true)}<div class="td-center"><strong class="td-score">${score[self]} : ${score[other]}</strong><small>${terms?esc(target):finished?t('Матч окончен'):tr`Раунд ${round} · ${esc(target)}`}</small></div>${card(other,false)}</header>
      <div class="td-stage ${(fresh&&!waiting||wasWaiting&&!waiting)?'td-new-result':''}" style="--td-beat-delay:-${beatDelay}ms" data-stage="${terms?'terms':stage}" data-paused="${paused}">${handScene(left,right)}
        ${playing&&stage==='select'?tr`<span class="td-hidden-signs">${lock}Знаки скрыты до «три»</span>`:''}
        <div class="td-count"><div class="td-chant" aria-live="polite" data-chant></div><span class="td-beats" data-beats aria-hidden="true">${'<i></i>'.repeat(BEATS)}</span></div>
        ${plate}
        ${paused?t('<div class="td-pause" role="status"><strong>Пауза · игрок потерял связь</strong><span data-reconnect></span><small>Счёт и закрытые знаки сохранены.</small></div>'):''}
        ${this.confirm?t('<div class="td-confirm" role="alertdialog" aria-label="Подтвердить сдачу"><strong>Сдаться в этом матче?</strong><p>Победа и банк за вычетом комиссии достанутся сопернику.</p><div><button type="button" data-confirm-exit>Да, сдаться</button><button type="button" data-continue>Продолжить играть</button></div></div>'):''}
      </div>
      ${playing?tr`<div class="td-timer" data-timer><span>На выбор</span><span class="td-timer-bar"><i data-select-bar></i></span><strong data-select-clock></strong></div>`:''}
      ${terms?tr`<div class="td-terms"><div class="td-stakes"><span>Ставка с каждого</span><div role="group" aria-label="Ставка с каждого игрока">${TSU_DUEL_STAKES.map(v=>`<button type="button" data-stake="${v}" aria-pressed="${v===c.stakeUnits}" ${busy||paused?'disabled':''}>${formatNileUnits(v)}</button>`).join('')}</div><small>USDT</small></div>
        <div class="td-terms-foot"><div class="td-pot">Банк <b>${money(c.potUnits)}</b> · Победителю <b>${money(c.payoutUnits)}</b> · Комиссия <b>${money(c.feeUnits)}</b> (5%)<small class="td-consent">${ready?t('Ты подтвердил эту ставку. Изменение суммы снимает готовность у обоих.'):t('Одна ставка на весь матч. Списание произойдёт после двух подтверждений «Готово».')}</small></div>
        <div class="td-readiness"><button type="button" data-ready class="${ready?'on':''}" ${busy||paused?'disabled':''}>${ready?t('Снять готовность'):t('Готово')}</button><button type="button" data-exit>Отказаться</button></div></div></div>`:''}
      ${playing?tr`<div class="td-choices" role="group" aria-label="Выбери знак">${TSU_E_FA_CHOICES.map(choice=>`<button type="button" data-choice="${choice}" aria-pressed="${s.choice===choice}" ${disabled?'disabled':''}>${handIcon(choice)}<span>${labels[choice]}${s.choice===choice&&s.locked[self]?tr`<small>${lock}Знак закрыт</small>`:''}</span></button>`).join('')}</div>`:''}
      <div class="td-foot">${history}<p class="td-status" role="status">${esc(result)}</p></div>`;
    this.root.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach(b=>b.onclick=()=>this.context.move({kind:'choose',round:s.round,choice:b.dataset.choice as TsuEFaChoice}));
    this.root.querySelectorAll<HTMLButtonElement>('[data-stake]').forEach(b=>b.onclick=()=>{if(b.dataset.stake!==c.stakeUnits)this.context.terms?.(b.dataset.stake!,c.termsRevision??0);});
    const readyButton=this.root.querySelector<HTMLButtonElement>('[data-ready]');if(readyButton)readyButton.onclick=()=>this.context.ready?.(c.termsRevision??0,!ready);
    const exit=this.root.querySelector<HTMLButtonElement>('[data-exit]');if(exit)exit.onclick=()=>{if(playing){this.menu=false;this.confirm=true;this.render();this.root.querySelector<HTMLButtonElement>('[data-continue]')?.focus();}else this.context.cancel?.();};
    const more=this.root.querySelector<HTMLButtonElement>('[data-more]');if(more)more.onclick=()=>{this.menu=!this.menu;this.render();if(this.menu)this.root.querySelector<HTMLButtonElement>('[data-exit]')?.focus();};
    const rules=this.root.querySelector<HTMLButtonElement>('[data-rules]')!;rules.onclick=()=>{this.rules=!this.rules;this.render();};
    const confirm=this.root.querySelector<HTMLButtonElement>('[data-confirm-exit]');if(confirm)confirm.onclick=()=>{this.confirm=false;this.context.cancel?.();this.render();};
    const back=this.root.querySelector<HTMLButtonElement>('[data-continue]');if(back)back.onclick=()=>{this.confirm=false;this.render();};
    const leave=this.root.querySelector<HTMLButtonElement>('[data-leave]');if(leave)leave.onclick=()=>{const dialog=this.root.closest('dialog');const close=dialog?.querySelector<HTMLButtonElement>('[data-close]');if(close)close.click();else dialog?.close();};
    this.root.querySelector<HTMLButtonElement>('[data-sound]')!.onclick=()=>{this.sharedAudio.setMuted(!this.sharedAudio.getPreferences().muted);void this.sounds.unlock();};
    if(focus)this.root.querySelector<HTMLButtonElement>(`[data-choice="${focus}"]:not(:disabled)`)?.focus({preventScroll:true});
    this.clock();
  }
  private clock(){
    const waiting=this.feedbackFrame();if(String(waiting)!==this.root.dataset.waiting){this.render();return;}
    const snapshot=this.context.get(),c=snapshot?.active,s=snapshot?.tsuEFa;if(!c||!s)return;const now=this.context.now?.()??Date.now();
    const counting=c.status==='playing'&&!s.duel?.paused&&s.duel?.stage==='countdown';
    const beat=counting?Math.min(LAST_COUNT,Math.max(0,Math.floor((now-s.duel!.startsAt)/TSU_DUEL_BEAT_MS))):this.showThree&&!s.duel?.paused&&!waiting?BEATS-1:-1;
    const chant=this.root.querySelector('[data-chant]');if(chant){
      const text=counting?t(TSU_DUEL_CHANT[beat]!):beat===BEATS-1?t('Три!'):'';
      if(chant.textContent!==text)chant.textContent=text;
    }
    const dots=this.root.querySelector<HTMLElement>('[data-beats]');if(dots){dots.hidden=beat<0;dots.querySelectorAll('i').forEach((dot,i)=>dot.classList.toggle('on',i<=beat));}
    const reconnect=this.root.querySelector('[data-reconnect]');if(reconnect)reconnect.textContent=t('На возвращение: ')+Math.max(0,Math.ceil((Math.min(...c.disconnected.map(p=>p.until))-now)/1000))+t(' сек.');
    const select=this.root.querySelector('[data-select-clock]'),bar=this.root.querySelector<HTMLElement>('[data-select-bar]'),timer=this.root.querySelector<HTMLElement>('[data-timer]');
    const selecting=s.duel?.stage==='select'&&!s.duel.paused,left=selecting?Math.max(0,s.duel!.endsAt-now):0,total=s.duel?Math.max(1,s.duel.endsAt-s.duel.startsAt):1;
    if(select)select.textContent=selecting?Math.ceil(left/1000)+t(' сек'):'';
    if(bar)bar.style.width=(selecting?Math.min(100,left/total*100):0)+'%';
    if(timer){timer.dataset.active=String(selecting);timer.classList.toggle('low',selecting&&left<8000);}
  }
  pause(){this.paused=true;this.sounds.setAllowed(false);this.render();}
  resume(){this.paused=false;this.sounds.setAllowed(true);this.render();}
  getState(){return {gameId:'tsu-e-fa',audio:this.sounds.getState(),paused:this.paused,disposed:this.dead};}
  destroy(){this.dead=true;cancelAnimationFrame(this.frame);this.unsubscribe();this.stopPreferences();this.sounds.destroy();document.removeEventListener('visibilitychange',this.visibility);this.root.removeEventListener('pointerdown',this.gesture);this.root.removeEventListener('keydown',this.gesture);this.root.remove();}
}
