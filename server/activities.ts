import { CombatRoom, type CombatDependencies } from './combatRoom';
import { combatView } from '../src/shared/combatView';
import { activityHall, type HallId } from '../src/shared/world';
import { ACTIVITIES, isActivity, type ActivitiesState, type ActivitiesUpdate, type ChessState, type PianoNote, type TableState, type TableUpdate } from '../src/shared/activities';
import { TableGame } from './tableGames';
import { ChessGame } from './chessGame';
import { ActivityChanges } from './activityChanges';
import { ChessStream, TableStream } from './activityStreams';
type Visitor={hall?:string;x:number;y:number;playing:boolean;connected:boolean;activity:string;ears:boolean;seat:string;action:string;facing:string;moving:boolean};
/** A further match of a game whose hall table is taken. Only its two players see it. */
type PrivateMatch={game:string;table?:TableStream;chess?:ChessStream};
export class Activities {
  readonly tables=[new TableGame('hockey'),new TableGame('pool')];
  readonly chess:ChessGame;
  readonly combat?:CombatRoom;
  private combatElapsed=0;
  private combatRevision=0;
  pianist='';
  private notes=new Map<number,number>();
  private noteTimes:number[]=[];
  private tableStreams=this.tables.map(table=>new TableStream(table));
  private chessStream:ChessStream;
  private privateMatches=new Map<string,PrivateMatch>();
  private pianoChanges=new ActivityChanges({pianist:'',notes:[] as number[]});
  private pianoElapsed=0;
  readonly wagers=new Map<string,string[]>();
  private now:()=>number;
  canJoin:(id:string,game:string)=>boolean=()=>true;
  constructor(private player:(id:string)=>Visitor|undefined,private stop:(id:string)=>void,private broadcast:(type:string,value:unknown,hall:HallId)=>void,private notice:(id:string,text:string)=>void,now:()=>number=()=>performance.now(),combat?:CombatDependencies,
    private wagerPresent:(id:string)=>boolean=id=>player(id)?.connected===true,
    private direct:(id:string,type:string,value:unknown)=>void=()=>{}){
    if(combat)this.combat=new CombatRoom(combat,notice);
    this.chess=new ChessGame(undefined,now);this.chessStream=new ChessStream(this.chess);this.now=now;
  }
  combatSnapshot(viewer?:string){return this.combat?combatView(this.combat.state,viewer):undefined;}
  snapshot(viewer?:string):ActivitiesState{
    const own=this.privateMatch(viewer)?.match;
    return{...(this.combat?{combat:this.combatSnapshot(viewer)}:{}),tables:this.tables.map(t=>own?.table&&own.game===t.state.id?own.table.game.state:t.state),
      pianist:this.pianist,notes:[...this.notes.keys()],chess:own?.chess?.game.state??this.chess.state};
  }
  private privateMatch(viewer?:string){
    if(viewer)for(const [key,match] of this.privateMatches)if(this.wagers.get(key)?.includes(viewer))return{key,match};
  }
  /** Players of a private match keep seeing their own board instead of the hall table. */
  updateFor(viewer:string,update:ActivitiesUpdate):ActivitiesUpdate|undefined{
    const own=this.privateMatch(viewer)?.match;if(!own)return update;
    const {tables,chess,...rest}=update,visible=tables?.filter(table=>table.id!==own.game);
    const result:ActivitiesUpdate={...rest,...(visible?.length?{tables:visible}:{}),...(chess&&!own.chess?{chess}:{})};
    return Object.keys(result).length>1?result:undefined;
  }
  get hasPrivateMatches(){return this.privateMatches.size>0;}
  private table(id:string,game:'hockey'|'pool'){
    const own=this.privateMatch(id);
    return own?.match.table&&own.match.game===game?{game:own.match.table.game,ready:this.wagerReady(own.key)}
      :{game:this.tables.find(t=>t.state.id===game)!,ready:this.wagerReady(game)};
  }
  private board(id:string){
    const own=this.privateMatch(id);
    return own?.match.chess?{game:own.match.chess.game,ready:this.wagerReady(own.key)}:{game:this.chess,ready:this.wagerReady('chess')};
  }
  /** The hall table shows the first match. Later pairs get a table of their own, so nobody waits for it. */
  wagerKey(game:string,matchId:string){
    const hall=game==='chess'?this.chess.state:this.tables.find(t=>t.state.id===game)?.state;
    return hall&&!hall.players.length&&!this.wagers.has(game)?game:game+':'+matchId;
  }
  wagerState(key:string,game:string):TableState|ChessState|undefined{
    const own=this.privateMatches.get(key);
    return own?own.table?.game.state??own.chess?.game.state:game==='chess'?this.chess.state:this.tables.find(t=>t.state.id===game)?.state;
  }
  handle(id:string,value:unknown){
    const p=this.player(id);if(!p?.connected||!value||typeof value!=='object')return;
    const v=value as Record<string,unknown>;
    if(typeof v.type==='string'&&v.type.startsWith('combat-')){if(p.activity==='mortal-kombat')this.combat?.handle(id,v);return;}
    if(v.type==='ears'&&typeof v.muted==='boolean'){p.ears=v.muted;return;}
    if(v.type==='leave'){this.leave(id);return;}
    if(v.type==='join'&&isActivity(v.id)){
      if(!this.canJoin(id,v.id))return;
      if(['durak','transfer-durak','crazy-eights','tsu-e-fa'].includes(v.id)){this.notice(id,'Открой вызов на поединок.');return;}
      if(p.hall && p.hall!==activityHall(v.id)){this.notice(id,'Эта игра находится в другом зале.');return;}
      if(p.activity===v.id)return;
      if(p.playing||p.seat||p.action==='drink'){this.notice(id,'Сначала заверши текущее занятие.');return;}
      const activity=ACTIVITIES[v.id];if(Math.hypot(p.x-activity.entry.x,p.y-activity.entry.y)>65){this.notice(id,'Сначала подойди ближе.');return;}
      if(v.id==='piano'){
        if(this.pianist){this.notice(id,'За роялем уже играют. Можно послушать и подождать.');return;}
        this.pianist=id;p.x=ACTIVITIES.piano.seat.x;p.y=ACTIVITIES.piano.seat.y;p.seat='piano';p.action='sit';p.facing='up';
      }else if(!(v.id==='mortal-kombat'?this.combat?.join(id):v.id==='chess'?this.chess.join(id):this.tables.find(t=>t.state.id===v.id)!.join(id))){this.notice(id,'Оба места заняты. Можно наблюдать за партией.');return;}
      this.stop(id);p.activity=v.id;p.playing=true;this.changed();return;
    }
    if(v.type==='paddle'){const table=this.table(id,'hockey');if(table.ready)table.game.move(id,v.x,v.y);}
    if(v.type==='shot'){const table=this.table(id,'pool');if(table.ready){table.game.shoot(id,v.angle,v.power,v.pocket);this.changed();}}
    if(v.type==='place'&&this.table(id,'pool').ready){
      const table=this.table(id,'pool').game;
      if(!table.place(id,v.x,v.y)&&table.state.phase==='playing'&&table.state.players[table.state.turn]===id&&table.state.ballInHand!=='none')this.notice(id,'Выбери свободное место для белого шара'+(table.state.ballInHand==='kitchen'?' слева от линии.':'.'));
      this.changed();
    }
    if(v.type==='chess-move'){const board=this.board(id);if(board.ready&&board.game.move(id,v.from,v.to,v.promotion))this.changed();}
    if(v.type==='chess-resign'){const board=this.board(id);if(board.ready&&board.game.resign(id))this.changed();}
    if(v.type==='rematch'){if([...this.wagers.values()].some(ids=>ids.includes(id)))return;this.tables.forEach(t=>t.rematch(id));this.chess.rematch(id);this.changed();}
    if(v.type==='note'&&id===this.pianist&&typeof v.note==='number'&&Number.isInteger(v.note)&&v.note>=60&&v.note<=76&&typeof v.down==='boolean'){
      const now=Date.now();
      if(v.down){
        this.noteTimes=this.noteTimes.filter(t=>now-t<1000);
        if(this.notes.has(v.note)||this.notes.size>=8||this.noteTimes.length>=24)return;
        this.noteTimes.push(now);this.notes.set(v.note,now);
      }else if(!this.notes.delete(v.note))return;
      this.broadcast('piano-note',{note:v.note,down:v.down,player:id} satisfies PianoNote,'arcade');
    }
  }
  leave(id:string,force=false){
    if(!force&&[...this.wagers.values()].some(ids=>ids.includes(id)))return;
    const p=this.player(id);this.combat?.leave(id);this.tables.forEach(t=>t.leave(id));this.chess.leave(id);
    if(this.pianist===id){for(const note of this.notes.keys())this.broadcast('piano-note',{note,down:false,player:id},'arcade');this.notes.clear();this.noteTimes=[];this.pianist='';if(p){p.x=ACTIVITIES.piano.entry.x;p.y=ACTIVITIES.piano.entry.y;p.seat='';p.action='idle';}}
    if(p?.activity){p.activity='';p.playing=false;}this.changed();
  }
  disconnect(id:string){if(this.player(id)?.activity==='mortal-kombat')this.combat?.disconnect(id);else this.leave(id);}
  reconnect(id:string){this.combat?.reconnect(id);}
  tick(dt:number){
    this.combat?.tick(dt);this.combatElapsed+=dt;
    if(this.combat&&this.combatElapsed>=.05){this.combatElapsed=0;if(this.combat.state.phase!=='waiting'&&this.combat.state.phase!=='finished'||this.combat.state.revision!==this.combatRevision)this.sendCombat();}
    this.sendTables(this.tableStreams.flatMap(stream=>stream.tick(dt,this.wagerReady(stream.game.state.id))??[]));
    this.sendChess(this.chessStream.tick(dt,this.wagerReady('chess')));
    for(const [key,match] of this.privateMatches){
      const ready=this.wagerReady(key);
      this.sendPrivate(key,match.table?.tick(dt,ready),match.chess?.tick(dt,ready));
    }
    for(const [note,at] of this.notes)if(Date.now()-at>4000){this.notes.delete(note);this.broadcast('piano-note',{note,down:false,player:this.pianist},'arcade');}
    this.pianoElapsed+=dt;
    if(this.pianoElapsed+1e-9>=.05){this.pianoElapsed=Math.max(0,(this.pianoElapsed+1e-9)%.05-1e-9);this.sendPiano();}
  }
  private wagerReady(game:string) {
    return this.wagers.get(game)?.every(id=>this.wagerPresent(id)) ?? true;
  }
  startWager(game:string,ids:string[],activity=game){
    const previous=this.wagers.get(game);
    if(previous){
      if(previous.join(',')!==ids.join(',')){
        const state=this.wagerState(game,game);
        if(state)state.players=[...ids];
        this.wagers.set(game,[...ids]);
        if(this.privateMatches.has(game))for(const id of ids)this.direct(id,'activities',this.snapshot(id));
        for(const old of previous)if(!ids.includes(old)){const p=this.player(old);if(p){p.activity='';p.playing=false;}}
      }
    }else{
      for(const id of ids)this.leave(id,true);
      const own=game!==activity&&(activity==='hockey'||activity==='pool'||activity==='chess');
      const match:PrivateMatch={game:activity,...(!own?{}:activity==='chess'?{chess:new ChessStream(new ChessGame(undefined,this.now))}:{table:new TableStream(new TableGame(activity as 'hockey'|'pool'))})};
      const engine=match.table?.game??match.chess?.game??(game==='chess'?this.chess:this.tables.find(t=>t.state.id===game));
      if(engine){for(const id of [...engine.state.players])engine.leave(id);for(const id of ids)engine.join(id);}
      this.wagers.set(game,[...ids]);
      if(own){this.privateMatches.set(game,match);for(const id of ids)this.direct(id,'activities',this.snapshot(id));}
    }
    for(const id of ids){const p=this.player(id);if(p){this.stop(id);p.activity=activity;p.playing=true;}}
    this.changed();
  }
  finishWager(game:string){
    const ids=this.wagers.get(game),own=this.privateMatches.delete(game);this.wagers.delete(game);
    for(const id of ids??[]){this.leave(id,true);if(own)this.direct(id,'activities',this.snapshot(id));}
  }
  private sendTables(tables:TableUpdate[]){if(tables.length)this.broadcast('activities',{patch:true,tables},'tables');}
  private sendChess(chess?:Partial<ChessState>){if(chess)this.broadcast('activities',{patch:true,chess},'tables');}
  private sendPrivate(key:string,table?:TableUpdate,chess?:Partial<ChessState>){
    if(table||chess)for(const id of this.wagers.get(key)??[])this.direct(id,'activities',{patch:true,...(table?{tables:[table]}:{}),...(chess?{chess}:{})});
  }
  private sendPiano(){
    const changes=this.pianoChanges.take({pianist:this.pianist,notes:[...this.notes.keys()]});
    if(Object.keys(changes).length)this.broadcast('activities',{patch:true,...changes},'arcade');
  }
  private sendCombat(){if(!this.combat)return;this.combatRevision=this.combat.state.revision;this.broadcast('activities',{patch:true,combat:this.combatSnapshot()},'tables');}
  private changed(){
    this.sendTables(this.tableStreams.flatMap(stream=>stream.take()??[]));this.sendChess(this.chessStream.take());this.sendPiano();
    for(const [key,match] of this.privateMatches)this.sendPrivate(key,match.table?.take(),match.chess?.take());
    if(this.combat&&this.combat.state.revision!==this.combatRevision)this.sendCombat();
  }
}
