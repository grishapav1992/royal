import { t as translateText, tr } from '../i18n/index';
import './floor2En';
import type { ChessState } from '../shared/activities';
import { chessPiece } from './ChessPieces';
import './chess-club.css';
type Color='w'|'b';
type Piece=ChessState['board'][number];
const names:Record<string,string>={k:translateText('Король'),q:translateText('Ферзь'),r:translateText('Ладья'),b:translateText('Слон'),n:translateText('Конь'),p:translateText('Пешка')};
const START:Record<string,number>={p:8,n:2,b:2,r:2,q:1};
const VALUE:Record<string,number>={p:1,n:3,b:3,r:5,q:9,k:0};
const SHELF_ORDER=['q','r','b','n','p'];
const PROMOTION=['q','r','b','n'];
/** Pointer travel in CSS px before a press on a piece becomes a drag. */
const DRAG_START=6;
const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const other=(color:Color):Color=>color==='w'?'b':'w';

/** Pieces of `color` missing from the board. Extra queens, rooks, bishops or knights mean promoted pawns. */
export function capturedPieces(board:Piece[],color:Color){
  const count:Record<string,number>={p:0,n:0,b:0,r:0,q:0};
  for(const p of board)if(p.color===color&&p.type in count)count[p.type]++;
  const taken:Record<string,number>={};let promoted=0;
  for(const type of ['n','b','r','q']){promoted+=Math.max(0,count[type]-START[type]);taken[type]=Math.max(0,START[type]-count[type]);}
  taken.p=Math.max(0,START.p-count.p-promoted);
  return taken;
}
export function material(board:Piece[],color:Color){return board.reduce((sum,p)=>sum+(p.color===color?VALUE[p.type]??0:0),0);}

export class ChessBoard {
  readonly element=document.createElement('div');
  /** The host view moves its rematch button here so it appears on the result plate. */
  readonly resultActions=document.createElement('div');
  private layout=document.createElement('div');
  private surface=document.createElement('div');
  private board=document.createElement('div');
  private ranks=document.createElement('div');
  private files=document.createElement('div');
  private promotion=document.createElement('div');
  private result=document.createElement('div');
  private leave=document.createElement('button');
  private title=document.createElement('strong');
  private check=document.createElement('b');
  private detail=document.createElement('p');
  private lastLine=document.createElement('p');
  private resign=document.createElement('button');
  private confirm=document.createElement('div');
  private cards:Record<Color,HTMLElement>;
  private receivedAt=0;
  private selected='';
  private pending:{from:string;to:string}|null=null;
  private confirming=false;
  private state?:ChessState;
  private self='';
  private name:(id:string)=>string=id=>id;
  private shelves:Record<Color,string>={w:'',b:''};
  private drag:{from:string;id:number;x:number;y:number;ghost?:HTMLElement;piece?:Element}|null=null;
  private suppressClick=false;
  constructor(private send:(value:unknown)=>void){
    this.element.id='chess-game';this.layout.className='chess-layout';
    this.cards={w:this.card('w'),b:this.card('b')};
    const table=document.createElement('div');table.className='chess-table';
    const frame=document.createElement('div');frame.className='chess-frame';
    this.ranks.className='chess-ranks';this.files.className='chess-files';this.ranks.setAttribute('aria-hidden','true');this.files.setAttribute('aria-hidden','true');
    this.surface.className='chess-surface';
    this.board.className='chess-board';this.board.setAttribute('aria-label',translateText('Шахматная доска'));
    this.promotion.className='chess-promotion';this.promotion.hidden=true;this.promotion.setAttribute('role','group');this.promotion.setAttribute('aria-label',translateText('Превратить пешку'));
    this.promotion.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();this.clear();}});
    this.surface.append(this.board,this.promotion);frame.append(this.ranks,this.surface,this.files);
    this.result.className='chess-result';this.result.hidden=true;this.result.setAttribute('role','status');
    this.result.innerHTML='<small></small><strong></strong><span></span>';
    this.resultActions.className='chess-result-actions';
    this.leave.type='button';this.leave.className='chess-gold-button';this.leave.textContent=translateText('Вернуться в зал');this.leave.onclick=()=>this.element.closest('dialog')?.close();
    this.resultActions.append(this.leave);this.result.append(this.resultActions);
    table.append(frame,this.result);
    const info=document.createElement('div');info.className='chess-info';
    const head=document.createElement('div');head.className='chess-info-head';this.check.className='chess-check';this.check.textContent=translateText('Шах');this.check.hidden=true;head.append(this.title,this.check);
    this.detail.className='chess-detail';this.lastLine.className='chess-last';
    this.resign.type='button';this.resign.className='chess-resign';this.resign.textContent=translateText('Сдаться');this.resign.onclick=()=>{this.confirming=true;this.renderPanel();this.confirm.querySelector<HTMLButtonElement>('.chess-resign-yes')?.focus();};
    this.confirm.className='chess-confirm';this.confirm.hidden=true;this.confirm.setAttribute('role','alertdialog');this.confirm.setAttribute('aria-label',translateText('Сдаться?'));
    this.confirm.innerHTML='<strong></strong><p></p><div><button type="button" class="chess-resign-yes"></button><button type="button" class="chess-resign-no"></button></div>';
    this.confirm.querySelector('strong')!.textContent=translateText('Сдаться?');
    const yes=this.confirm.querySelector<HTMLButtonElement>('.chess-resign-yes')!,no=this.confirm.querySelector<HTMLButtonElement>('.chess-resign-no')!;
    yes.textContent=translateText('Да, сдаюсь');no.textContent=translateText('Отмена');
    yes.onclick=()=>{this.confirming=false;this.send({type:'chess-resign'});this.renderPanel();};
    no.onclick=()=>{this.confirming=false;this.renderPanel();this.resign.focus();};
    this.confirm.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();no.click();}});
    info.append(head,this.detail,this.lastLine,this.resign,this.confirm);
    this.layout.append(this.cards.b,table,this.cards.w,info);this.element.append(this.layout);
    // A press anywhere else in the game cancels a started surrender.
    this.element.addEventListener('pointerdown',e=>{if(this.confirming&&!(e.target as HTMLElement).closest('.chess-confirm,.chess-resign')){this.confirming=false;this.renderPanel();}});
    this.board.addEventListener('pointerdown',e=>this.pressPiece(e));
    this.board.addEventListener('pointermove',e=>this.movePiece(e));
    this.board.addEventListener('pointerup',e=>this.dropPiece(e));
    for(const type of ['pointercancel','lostpointercapture'] as const)this.board.addEventListener(type,()=>this.cancelDrag());
  }
  clear(){this.selected='';this.pending=null;this.cancelDrag();this.renderBoard(null);this.renderPanel();}
  update(state:ChessState,self:string,name:(id:string)=>string=this.name){
    const previous=this.state,changed=previous?.revision!==state.revision||this.self!==self;
    const moved=!!previous&&previous.revision!==state.revision&&!!state.last&&(previous.last?.from!==state.last.from||previous.last?.to!==state.last.to);
    if(previous?.clock!==state.clock)this.receivedAt=performance.now();
    if(previous?.phase!==state.phase||this.self!==self)this.confirming=false;
    this.state=state;this.self=self;this.name=name;
    if(changed){this.selected='';this.pending=null;this.cancelDrag();this.renderBoard(moved?state.last:null);}
    this.renderPanel();this.drawClocks(performance.now());
  }
  drawClocks(time:number){
    const s=this.state;if(!s)return;
    this.element.querySelectorAll<HTMLElement>('.chess-clock').forEach(el=>{
      const color=el.dataset.color as Color,i=color==='w'?0:1,running=s.phase==='playing'&&s.clock.running===color;
      const ms=Math.max(0,s.clock.remainingMs[i]-(running?Math.max(0,time-this.receivedAt):0)),seconds=Math.ceil(ms/1000);
      // The last ten seconds show tenths so a player sees the clock still moving.
      const text=ms>0&&ms<10000?'0:0'+Math.floor(ms/1000)+'.'+Math.floor(ms%1000/100):Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
      const strong=el.querySelector('strong')!;if(strong.textContent!==text)strong.textContent=text;
      el.classList.toggle('running',running);el.classList.toggle('low-time',ms<=60000);el.classList.toggle('critical',ms>0&&ms<10000);
      this.cards[color].classList.toggle('active',running);
      const state=s.phase!=='playing'?'':running?(ms<10000?translateText('меньше 10 секунд'):translateText('идёт')):translateText('ждёт'),span=el.querySelector('span')!;
      if(span.textContent!==state)span.textContent=state;
      const label=(color==='w'?translateText('Белые'):translateText('Чёрные'))+': '+Math.floor(seconds/60)+translateText(' мин ')+seconds%60+translateText(' сек')+(running?translateText(', время идёт'):'');
      if(el.getAttribute('aria-label')!==label)el.setAttribute('aria-label',label);
    });
  }
  private card(color:Color){
    const card=document.createElement('section');card.className='chess-card';card.dataset.color=color;
    card.innerHTML='<div class="chess-card-head"><i aria-hidden="true"></i><div class="chess-who"><strong></strong><small></small></div><b class="chess-chip" hidden></b></div><div class="chess-clock"><span></span><strong>15:00</strong></div><div class="chess-shelf"><small></small><span class="chess-shelf-pieces"></span><b class="chess-advantage" hidden></b></div>';
    card.querySelector<HTMLElement>('.chess-clock')!.dataset.color=color;
    card.querySelector('.chess-shelf small')!.textContent=translateText('Взятые');
    return card;
  }
  private side(){return this.state?this.state.players.indexOf(this.self):-1;}
  private own(){const s=this.state;return !!s&&s.phase==='playing'&&s.players[s.turn==='w'?0:1]===this.self;}
  private pieceAt(square:string){return this.state?.board.find(p=>p.square===square);}
  private orientation(){const black=this.side()===1;return {files:black?'hgfedcba':'abcdefgh',ranks:black?'12345678':'87654321'};}
  private renderPanel(){
    const s=this.state;if(!s)return;
    const side=this.side(),bottom:Color=side===1?'b':'w',playing=s.phase==='playing';
    for(const color of ['w','b'] as Color[]){
      const card=this.cards[color],id=s.players[color==='w'?0:1]||'',who=id?this.name(id):translateText('Свободно');
      card.classList.toggle('bottom',color===bottom);card.classList.toggle('top',color!==bottom);card.classList.toggle('own',!!id&&id===this.self);card.classList.toggle('gold',side>=0?color===bottom:color==='w');
      card.querySelector('.chess-who strong')!.textContent=who;
      card.querySelector('i')!.textContent=id?(who.trim().charAt(0).toUpperCase()||'?'):'?';
      const colorName=color==='w'?translateText('белые'):translateText('чёрные');
      card.querySelector('.chess-who small')!.textContent=id&&id===this.self?translateText('Ты')+' · '+colorName:side>=0&&id?translateText('Соперник')+' · '+colorName:(color==='w'?translateText('Белые'):translateText('Чёрные'));
      const chip=card.querySelector<HTMLElement>('.chess-chip')!;chip.hidden=!playing||s.turn!==color||!id;chip.textContent=id===this.self?translateText('ТВОЙ ХОД'):translateText('ХОДИТ');
      this.renderShelf(color);
    }
    const mover=s.players[s.turn==='w'?0:1],[resultHead,resultRest]=this.resultTitle();
    this.check.hidden=!playing||!s.check;
    this.title.textContent=s.phase==='finished'?resultHead:s.phase==='waiting'?(translateText(s.message)||translateText('Ждём второго игрока')):this.own()?translateText('Твой ход'):side>=0?translateText('Ход соперника'):tr`Ход: ${mover?this.name(mover):translateText('Свободно')}`;
    const selected=this.selected?this.pieceAt(this.selected):undefined;
    this.detail.textContent=s.phase==='finished'?resultRest:s.phase==='waiting'?translateText('Партия начнётся, когда сядет второй игрок.')
      :this.pending?translateText('Пешка дошла до последней горизонтали. Выбери фигуру: ферзь, ладья, слон или конь.')
      :this.own()?(selected?tr`Выбрано: ${names[selected.type].toLowerCase()} ${this.selected}. Нажми на подсвеченное поле или перетащи фигуру.`:translateText('Выбери фигуру и подсвеченное поле или перетащи фигуру.'))
      :side>=0?translateText('Соперник думает, его часы идут.'):translateText('Ты наблюдаешь за партией.');
    this.detail.hidden=!this.detail.textContent;
    const last=s.last?this.pieceAt(s.last.to):undefined;
    this.lastLine.hidden=!s.last||!last;
    if(s.last&&last)this.lastLine.textContent=tr`Последний ход: ${names[last.type].toLowerCase()} ${s.last.from} на ${s.last.to}`;
    const canResign=side>=0&&playing;if(!canResign)this.confirming=false;
    this.resign.hidden=!canResign||this.confirming;this.confirm.hidden=!this.confirming;
    const opponent=s.players[side===0?1:0];
    this.confirm.querySelector('p')!.textContent=tr`Партия закончится сразу, победителем станет ${opponent?this.name(opponent):translateText('соперник')}.`;
    this.result.hidden=s.phase!=='finished';
    if(s.phase==='finished'){
      this.result.querySelector('small')!.textContent=resultHead;
      this.result.querySelector('strong')!.textContent=s.winner?tr`Победитель: ${this.name(s.winner)}`:translateText('Ничья');
      this.result.querySelector('span')!.textContent=resultRest;
      this.leave.hidden=this.element.closest('dialog')?.dataset.wager!=='true';
    }
  }
  /** "Ничья: пат" becomes a short plate title and its reason. */
  private resultTitle():[string,string]{
    const s=this.state;
    // The server words a surrender for the winner; the player who resigned and spectators see a neutral title.
    const resigned=s?.message==='Соперник сдался'&&s.winner!==this.self;
    const message=translateText(resigned?'Партия сдана':s?.message||''),cut=message.indexOf(':');
    return cut>0?[message.slice(0,cut),message.slice(cut+1).trim()]:[message,''];
  }
  private renderShelf(color:Color){
    const s=this.state!,taken=capturedPieces(s.board,other(color)),key=SHELF_ORDER.map(t=>taken[t]).join(',');
    const shelf=this.cards[color].querySelector<HTMLElement>('.chess-shelf')!,pieces=shelf.querySelector('.chess-shelf-pieces')!;
    if(this.shelves[color]!==key){
      const before=this.shelves[color]?this.shelves[color].split(',').map(Number):null;this.shelves[color]=key;pieces.replaceChildren();
      SHELF_ORDER.forEach((type,i)=>{
        if(!taken[type])return;
        const group=document.createElement('span');group.className='chess-shelf-group'+(before&&taken[type]>before[i]?' new':'');
        group.append(chessPiece(type,other(color),'shelf-'+color+'-'+type));
        if(taken[type]>1){const n=document.createElement('small');n.textContent='×'+taken[type];group.append(n);}
        pieces.append(group);
      });
    }
    const lead=material(s.board,color)-material(s.board,other(color)),advantage=shelf.querySelector<HTMLElement>('.chess-advantage')!;
    advantage.hidden=lead<=0;advantage.textContent='+'+lead;
    const list=SHELF_ORDER.filter(t=>taken[t]).map(t=>names[t].toLowerCase()+(taken[t]>1?' ×'+taken[t]:'')).join(', ');
    shelf.setAttribute('aria-label',(list?translateText('Взятые фигуры:')+' '+list:translateText('Взятых фигур нет'))+(lead>0?', '+tr`перевес +${lead}`:''));
  }
  private renderBoard(animate:{from:string;to:string}|null){
    const s=this.state;if(!s)return;
    const own=this.own(),{files,ranks}=this.orientation();
    const focus=this.board.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.square:undefined;
    this.files.replaceChildren(...Array.from(files,f=>Object.assign(document.createElement('span'),{textContent:f})));
    this.ranks.replaceChildren(...Array.from(ranks,r=>Object.assign(document.createElement('span'),{textContent:r})));
    this.board.replaceChildren();this.board.classList.toggle('can-move',own);
    for(const rank of ranks)for(const file of files){
      const square=file+rank,p=this.pieceAt(square);
      const b=document.createElement('button');b.type='button';b.dataset.square=square;
      b.className='chess-square '+((file.charCodeAt(0)+Number(rank))%2?'light':'dark')+(p?' piece-'+p.color:'')+(s.last&&(square===s.last.from||square===s.last.to)?' last-move':'')+(s.check&&p?.type==='k'&&p.color===s.turn?' in-check':'')+(own&&p?.color===s.turn?' mine':'');
      b.setAttribute('aria-label',square+(p?` ${p.color==='w'?translateText('Белые'):translateText('Чёрные')} ${names[p.type]}`:translateText(' пусто')));b.disabled=!own;
      if(p)b.append(chessPiece(p.type,p.color,square));
      b.onclick=()=>this.pick(square);
      this.board.append(b);
    }
    this.paintMarks();this.renderPromotion();
    if(focus)this.board.querySelector<HTMLButtonElement>(`[data-square="${focus}"]`)?.focus({preventScroll:true});
    if(animate&&!reduceMotion.matches){
      const from=this.board.querySelector(`[data-square="${animate.from}"]`),to=this.board.querySelector(`[data-square="${animate.to}"]`),piece=to?.querySelector('.chess-piece');
      if(from&&to&&piece&&typeof piece.animate==='function'){
        const a=from.getBoundingClientRect(),b=to.getBoundingClientRect();
        if(a.width)piece.animate([{transform:`translate(${a.left-b.left}px,${a.top-b.top}px)`},{transform:'translate(0,0)'}],{duration:220,easing:'cubic-bezier(.2,.75,.25,1)'});
      }
    }
  }
  /** Selection and move hints change without rebuilding the squares, so a click or a drag keeps its element. */
  private paintMarks(){
    const s=this.state;if(!s)return;
    const from=this.pending?.from??this.selected;
    this.board.querySelectorAll<HTMLButtonElement>('.chess-square').forEach(b=>{
      const square=b.dataset.square!,target=!!from&&s.moves.some(m=>m.from===from&&m.to===square);
      b.classList.toggle('selected',square===from);b.classList.toggle('legal',target);b.classList.toggle('capture',target&&!!this.pieceAt(square));
      b.setAttribute('aria-pressed',String(square===from));
    });
  }
  private pick(square:string){
    if(this.suppressClick||!this.own()||this.pending)return;
    if(this.tryMove(this.selected,square))return;
    const p=this.pieceAt(square);this.selected=p?.color===this.state!.turn&&this.selected!==square?square:'';
    this.paintMarks();this.renderPanel();
  }
  private tryMove(from:string,to:string){
    const moves=from?this.state!.moves.filter(m=>m.from===from&&m.to===to):[];
    if(!moves.length)return false;
    if(moves.some(m=>m.promotion)){this.pending={from,to};this.paintMarks();this.renderPromotion();this.renderPanel();this.promotion.querySelector<HTMLButtonElement>('[data-piece="q"]')?.focus();}
    else{this.send({type:'chess-move',from,to});this.selected='';this.paintMarks();this.renderPanel();}
    return true;
  }
  /** The four promotion pieces stand in a column over the target square, the queen on it, growing toward the middle. */
  private renderPromotion(){
    const s=this.state,pending=this.pending;this.promotion.hidden=!pending||!s;this.surface.classList.toggle('promoting',!!pending);
    if(!pending||!s)return;
    const {files,ranks}=this.orientation(),col=files.indexOf(pending.to[0]),row=ranks.indexOf(pending.to[1]),down=row<4;
    this.promotion.style.left=col*12.5+'%';this.promotion.style.top=down?row*12.5+'%':'';this.promotion.style.bottom=down?'':(7-row)*12.5+'%';this.promotion.classList.toggle('up',!down);
    const buttons=PROMOTION.map(type=>{
      const b=document.createElement('button');b.type='button';b.dataset.piece=type;b.append(chessPiece(type,s.turn,'promotion-'+type));b.setAttribute('aria-label',names[type]);
      b.onclick=()=>{if(this.pending)this.send({type:'chess-move',...this.pending,promotion:type});this.clear();};return b;
    });
    const cancel=document.createElement('button');cancel.type='button';cancel.className='chess-promotion-cancel';cancel.setAttribute('aria-label',translateText('Отменить ход'));cancel.textContent='×';cancel.onclick=()=>this.clear();
    this.promotion.replaceChildren(...(down?[...buttons,cancel]:[cancel,...buttons.reverse()]));
  }
  private pressPiece(e:PointerEvent){
    if(e.button!==0||!this.own()||this.pending)return;
    const square=(e.target as HTMLElement).closest<HTMLElement>('.chess-square')?.dataset.square,p=square?this.pieceAt(square):undefined;
    if(!square||!p||p.color!==this.state!.turn)return;
    this.drag={from:square,id:e.pointerId,x:e.clientX,y:e.clientY};
  }
  private movePiece(e:PointerEvent){
    const d=this.drag;if(!d||d.id!==e.pointerId)return;
    if(!d.ghost){
      if(Math.hypot(e.clientX-d.x,e.clientY-d.y)<DRAG_START)return;
      const piece=this.board.querySelector(`[data-square="${d.from}"] .chess-piece`);if(!piece)return;
      this.board.setPointerCapture(e.pointerId);
      this.selected=d.from;this.paintMarks();this.renderPanel();
      const ghost=document.createElement('div');ghost.className='chess-ghost';ghost.setAttribute('aria-hidden','true');ghost.append(piece.cloneNode(true));this.surface.append(ghost);
      d.ghost=ghost;d.piece=piece;piece.classList.add('lifted');
    }
    const r=this.surface.getBoundingClientRect(),size=r.width/8;
    d.ghost.style.width=d.ghost.style.height=size+'px';
    d.ghost.style.transform=`translate(${e.clientX-r.left-size/2}px,${e.clientY-r.top-size*.6}px)`;
  }
  private dropPiece(e:PointerEvent){
    const d=this.drag;if(!d||d.id!==e.pointerId)return;
    if(!d.ghost){this.drag=null;return;}
    const target=document.elementsFromPoint(e.clientX,e.clientY).map(el=>el.closest<HTMLElement>('.chess-square')).find(Boolean)?.dataset.square;
    this.cancelDrag();
    // The click that follows a drop must not reselect or deselect the piece.
    this.suppressClick=true;setTimeout(()=>{this.suppressClick=false;});
    if(target&&target!==d.from&&this.tryMove(d.from,target))return;
    this.paintMarks();this.renderPanel();
  }
  private cancelDrag(){
    const d=this.drag;this.drag=null;if(!d)return;
    d.ghost?.remove();d.piece?.classList.remove('lifted');
    if(this.board.hasPointerCapture?.(d.id))this.board.releasePointerCapture(d.id);
  }
}
