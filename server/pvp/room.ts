import { ACTIVITIES, type ActivityId } from '../../src/shared/activities';
import { activityHall } from '../../src/shared/world';
import { hasOwnBoard, isPvpSnapshotGame, isDeferredPvp, isFreePvp, isInstantPvp, isNegotiatedPvp, isTableOffer, matchSeat, validPvpRequest, type PvpChallenge, type PvpSnapshot } from '../../src/shared/pvp';
import { playCommand } from '../nilePlayRoutes';
import {pvpSeat} from '../../src/shared/pvpSeats';
import { gameTable, isTableGame, tableEntry, tableOfSeat, tablesOf } from '../../src/shared/gameTables';
import type { TableChoice } from './store';
import type { Activities } from '../activities';

type Person={sessionId:string;accountId:string;name:string;hall:string;x:number;y:number;connected:boolean;available:boolean;/** In another activity that cannot be interrupted by a match. */busy?:boolean;seat?:string};
type Host={/** Puts a player on a place at a game table. */seat?:(session:string,seat:string)=>void;stand?:(session:string)=>void;roomId:()=>string;people:()=>Person[];send:(session:string,type:string,value:unknown)=>void;activities:Activities;allowMoney?:(id:string)=>Promise<void>};
const messages:Record<string,string>={play_wallet_unassigned:'Нажми «Пополнить USDT», чтобы подключить тестовый кошелёк.',
  play_insufficient_balance:'Недостаточно тестовых USDT для ставки.',play_source_not_ready:'Подтверждение баланса временно недоступно. Повтори то же действие позже.',
  play_idempotency_conflict:'Нельзя изменить отправленную операцию.',pvp_unavailable:'Этот вызов уже недоступен.'};
/** Players who only sit at a table after their match or offer free it after this long. */
const IDLE_SEAT_MS=60_000;
/** From this far a player may take a place at a table. */
const TABLE_REACH=170;
export class PvpRoom {
  private idleSeats=new Map<string,number>();
  private late='';
  private matches:PvpChallenge[]=[];
  private running=new Map<string,string>();
  private poolTurns=new Map<string,{turn:number;spent:number;seenAt:number}>();
  private seated='';
  private busy=false;
  private queue:Promise<unknown>=Promise.resolve();
  private stopped=false;
  private deadline?:ReturnType<typeof setTimeout>;
  private outstanding=new Map<string,string>();
  private attempts=new Map<string,{at:number;n:number}>();
  private drops=new Map<string,number>();
  constructor(private host:Host,private socket:string|((account:string,action:string,value:unknown)=>Promise<{status:number;value:any}>)|undefined=process.env.NILE_PLAY_SOCKET_FILE){
    host.activities.canJoin=(session,game)=>!this.matches.some(c=>!hasOwnBoard(c)&&c.gameId===game&&['arriving','playing'].includes(c.status))
      ||this.matches.some(c=>c.gameId===game&&c.status==='playing'&&this.host.people().some(p=>p.sessionId===session&&(p.accountId===c.creatorId||p.accountId===c.opponentId)));
  }
  locked(session:string){return [...this.host.activities.wagers.values()].some(ids=>ids.includes(session));}
  pending(session:string){return this.outstanding.has(session);}
  dropped(session:string){
    const person=this.host.people().find(p=>p.sessionId===session);
    if(person&&!this.drops.has(person.accountId))this.drops.set(person.accountId,Date.now());
    this.tick();
  }
  /** Tables where nobody else sits, for the store to take the first one that is not held. */
  private tableChoices(person:Person,request:{action:string;gameId?:string;targetId?:string|null;table?:string},match?:PvpChallenge):TableChoice[]|undefined{
    const game=match?.gameId??request.gameId;
    if(!isTableGame(game)||!['invite','accept'].includes(request.action))return;
    const people=this.host.people(),other=match?.creatorId??request.targetId,pair=[person.accountId,other];
    // Whoever waits with an open offer does not block the table: an equal offer there accepts theirs, another one is refused by the store.
    const waits=(id:string,table:string)=>request.table===table&&this.matches.some(c=>c.status==='open'&&c.table===table&&c.creatorId===id);
    const free=tablesOf(game).filter(table=>!people.some(p=>!pair.includes(p.accountId)&&tableOfSeat(p.seat)?.table===table&&!waits(p.accountId,table.id)));
    const far=(id:string)=>{const entry=tableEntry(gameTable(id)!);return person.hall===activityHall(game)?Math.hypot(person.x-entry.x,person.y-entry.y):0;};
    if(request.action==='invite'&&request.targetId===null){
      const near=free.filter(table=>(!request.table||table.id===request.table)&&far(table.id)<=TABLE_REACH).sort((a,b)=>far(a.id)-far(b.id));
      if(!near.length)throw Error(request.table&&far(request.table)<=TABLE_REACH?'Сначала выбери другой стол: за этим ещё сидят.':'Сначала подойди к свободному столу.');
      return near;
    }
    // A rematch stays at the table where the two already sit, each on the same side.
    const side=(id:string|null|undefined,table:string)=>{const at=tableOfSeat(people.find(p=>p.accountId===id)?.seat);return at?.table.id===table?at.side:undefined;};
    return free.map(({id})=>{const author=side(other,id),guest=side(person.accountId,id);return{id,flip:author===1||author===undefined&&guest===0,seated:+(author!==undefined)+ +(guest!==undefined)};})
      .sort((a,b)=>b.seated-a.seated||far(a.id)-far(b.id)).map(({id,flip})=>({id,flip}));
  }
  private publicSnapshot(snapshot:PvpSnapshot):PvpSnapshot{
    const people=this.host.people();
    return {...snapshot,people:snapshot.people.map(person=>({...person,sessionId:people.find(p=>p.accountId===person.accountId&&p.connected)?.sessionId}))};
  }
  private async call(account:string,action:string,value:unknown){
    if(!this.socket)throw Error('Тестовый USDT пока не подключён.');
    if(typeof this.socket==='function')return this.socket(account,action,value);
    return playCommand(this.socket,account,action,value);
  }
  async command(session:string,value:unknown){
    if(!validPvpRequest(value))return;
    if(this.outstanding.get(session)===value.id)return;
    const reject=(error:string)=>this.host.send(session,'pvp-result',{requestId:value.id,error,rejected:true});
    if(this.outstanding.has(session)||this.outstanding.size>=16){reject('Дождись завершения предыдущего действия.');return;}
    const now=Date.now();for(const[id,row]of this.attempts)if(now-row.at>=60_000)this.attempts.delete(id);
    const attempt=this.attempts.get(session)??{at:now,n:0};this.attempts.set(session,attempt);
    if(++attempt.n>120){reject('Слишком много действий. Подожди минуту.');return;}
    this.outstanding.set(session,value.id);
    const run=async()=>{
      const person=this.host.people().find(p=>p.sessionId===session&&p.connected);
      if(!person||!validPvpRequest(value))return;
      try{
        const match='challengeId'in value?this.matches.find(c=>c.id===value.challengeId):undefined;
        if(value.action==='create'&&!isFreePvp(value)||value.action==='accept'&&(!match||!isFreePvp(match)&&!isDeferredPvp(match)))await this.host.allowMoney?.(person.accountId);
        if(value.action==='duel-ready'&&match)for(const id of [match.creatorId,match.opponentId].filter((id):id is string=>!!id))await this.host.allowMoney?.(id);
        if(value.action==='invite'&&value.targetId===null&&person.hall!==activityHall(value.gameId))throw Error('Открытый вызов ждёт за столом. Сначала приди на этаж, где стоит этот стол.');
        // Only pages from before the table limit send this. Their matches would need no table.
        if(value.action==='create'&&isTableGame(value.gameId))throw Error('Обнови страницу, чтобы сесть за стол.');
        const targetId=value.action==='invite'||value.action==='create'&&value.gameId==='tsu-e-fa'?value.targetId:null;
        if(targetId){
          const target=this.host.people().find(p=>p.accountId===targetId&&p.connected);
          if(!target||target.hall!==person.hall)throw Error('Сначала зайди на этаж к игроку.');
        }
        const tables=this.tableChoices(person,value as {action:string},match);
        // Only the pair itself has places here. The match id is visible to the whole floor.
        const place=value.action==='duel-ready'&&match&&[match.creatorId,match.opponentId].includes(person.accountId)&&['open','arriving','playing'].includes(match.status)?matchSeat(match,person.accountId):undefined;
        if(place){
          if(person.seat!==place.id&&(person.hall!=='tables'||Math.hypot(person.x-place.entry.x,person.y-place.entry.y)>65))throw Error('Сначала подойди к своему столу.');
          this.host.seat?.(session,place.id);
          // The opponent may have stood up since the last tick.
          await this.sync();
        }
        if(value.action==='ready'){
          const match=this.matches.find(c=>c.id===value.challengeId),game=match?.gameId;
          if(!game)throw Error('Обнови список поединков.');
          const target=pvpSeat(game,match.creatorId===person.accountId?0:1);
          if(!isInstantPvp(match)&&(person.hall!==activityHall(game)||Math.hypot(person.x-target.x,person.y-target.y)>65))throw Error('Сначала подойди к своему столу.');
        }
        // The last tick may still list someone as busy right after a match.
        if(['create','invite','accept'].includes(value.action))await this.sync();
        const result=await this.call(person.accountId,'pvp-command',{roomId:this.host.roomId(),name:person.name,request:value,tables});
        if(result.status!==200){
          this.host.send(session,'pvp-result',{requestId:value.id,error:messages[result.value?.code]??(/^[А-Яа-яЁё]/.test(result.value?.code??'')?result.value.code:'Не удалось подтвердить действие. Повтори проверку.'),rejected:[400,404,409,429].includes(result.status)});return;
        }
        const snapshot=result.value as PvpSnapshot;
        this.matches=snapshot.challenges.filter(c=>['open','arriving','playing'].includes(c.status));
        const own=snapshot.active;
        if(value.action==='invite'&&own?.status==='open'&&own.table)this.host.seat?.(session,matchSeat(own,person.accountId)!.id);
        await this.sync();
        this.host.send(session,'pvp',this.publicSnapshot(snapshot));
      }catch(error){this.host.send(session,'pvp-result',{requestId:value.id,error:error instanceof Error&&/[а-я]/i.test(error.message)?error.message:'Связь с кошельком прервалась. Повтори то же действие.',rejected:error instanceof Error&&((error as any).status===403||/Сначала|Обнови|другая партия/.test(error.message))});}
    };
    const task=async()=>{try{await run();}finally{this.outstanding.delete(session);}};
    this.queue=this.queue.then(task,task);return this.queue;
  }
  tick(){
    if(this.stopped||this.busy||!this.socket)return;
    this.busy=true;const run=()=>this.sync();
    this.queue=this.queue.then(run,run).catch(()=>{}).finally(()=>{this.busy=false;});
  }
  private async sync(){
    if(this.stopped)return;
    let people=this.host.people();
    const owner=people[0]?.accountId;if(!owner)return;
    // Someone new, back or dropped may have missed earlier messages.
    const seated=people.map(p=>p.sessionId+':'+p.connected).join(),refresh=seated!==this.seated;
    const result=await this.call(owner,'pvp-sync',{roomId:this.host.roomId(),refresh,people:people.map(({accountId,name,connected,available,hall,busy,seat})=>({accountId,name,connected,available,
      ...(this.matches.some(c=>c.table?(c.status==='open'&&c.creatorId===accountId||c.status==='arriving'&&c.ready.includes(accountId))&&(hall!=='tables'||seat!==matchSeat(c,accountId)!.id)
        :c.status==='open'&&isTableOffer(c)&&c.creatorId===accountId&&(busy||hall!==activityHall(c.gameId)))?{away:true}:{}),...(!connected&&this.drops.has(accountId)?{disconnectedAt:this.drops.get(accountId)}:{})}))});
    if(result.status!==200||!Array.isArray(result.value?.snapshots)||!Array.isArray(result.value?.matches))return;
    this.seated=seated;people=this.host.people();
    this.matches=result.value.matches;
    for(const id of this.drops.keys())if(people.some(p=>p.accountId===id&&p.connected)||!this.matches.some(c=>c.creatorId===id||c.opponentId===id))this.drops.delete(id);
    for(const [game,id] of this.running)if(!this.matches.some(c=>c.id===id&&c.status==='playing')){this.host.activities.finishWager(game);this.running.delete(game);this.poolTurns.delete(id);}
    const late:string[]=[];
    for(const c of this.matches){
      if(c.status!=='playing')continue;
      const players=[c.creatorId,c.opponentId].map(id=>people.find(p=>p.accountId===id));
      const direct=hasOwnBoard(c);
      if(players.some(p=>!p?.connected||(!direct&&p.hall!==activityHall(c.gameId)))){
        // Nobody can shoot while a player is away, so the shot clock waits too.
        const turn=this.poolTurns.get(c.id);if(turn)turn.seenAt=Date.now();
        continue;
      }
      if(c.table)for(const p of players)this.host.seat?.(p!.sessionId,matchSeat(c,p!.accountId)!.id);
      const key=[...this.running].find(([,id])=>id===c.id)?.[0]??(direct||isPvpSnapshotGame(c.gameId)?c.gameId+':'+c.id:this.host.activities.wagerKey(c.gameId,c.id));
      this.host.activities.startWager(key,players.map(p=>p!.sessionId),c.gameId);this.running.set(key,c.id);
      if(isPvpSnapshotGame(c.gameId))continue;
      const state=this.host.activities.wagerState(key,c.gameId)!;
      let winner:string|null|undefined;
      if(state.phase==='finished')winner=state.winner?people.find(p=>p.sessionId===state.winner)?.accountId??null:null;
      if(c.gameId==='pool'&&state.phase==='playing'&&'turn'in state){
        const turn=Number(state.turn),moving='moving'in state&&state.moving,now=Date.now(),clock=this.poolTurns.get(c.id);
        if(!clock||clock.turn!==turn||moving)this.poolTurns.set(c.id,{turn,spent:0,seenAt:now});
        else{clock.spent+=now-clock.seenAt;clock.seenAt=now;if(clock.spent>60_000)winner=[c.creatorId,c.opponentId][1-turn]!;}
        if(c.table&&(this.poolTurns.get(c.id)?.spent??0)>40_000)late.push(c.table);
      }
      if(c.table&&'clock'in state&&state.phase==='playing'&&state.clock.running&&state.clock.remainingMs[state.clock.running==='w'?0:1]<60_000)late.push(c.table);
      if(winner!==undefined){
        const settled=await this.call(c.creatorId,'pvp-result',{roomId:this.host.roomId(),matchId:c.id,winnerId:winner,reason:winner?'win':'draw'});
        if(settled.status===200)c.status='finished';
      }
    }
    this.freeIdleSeats(people);
    // Only for the referee, who looks at the stopwatch beside these tables.
    if(late.join()!==this.late){this.late=late.join();for(const p of people)if(p.connected)this.host.send(p.sessionId,'table-late',late);}
    for(const row of result.value.snapshots){const person=people.find(p=>p.accountId===row.accountId&&p.connected);if(person)this.host.send(person.sessionId,'pvp',this.publicSnapshot(row.snapshot));}
    clearTimeout(this.deadline);
    const deadline=Math.min(...this.matches.filter(c=>isNegotiatedPvp(c)&&c.status==='playing'&&!c.disconnected.length).map(c=>c.expiresAt));
    if(Number.isFinite(deadline))this.deadline=setTimeout(()=>{this.deadline=undefined;this.tick();},Math.max(20,deadline-Date.now()));
  }
  private freeIdleSeats(people:Person[]){
    const now=Date.now(),idle=people.filter(p=>tableOfSeat(p.seat)&&!this.matches.some(c=>c.table===tableOfSeat(p.seat)!.table.id&&(c.creatorId===p.accountId||c.opponentId===p.accountId)));
    for(const id of this.idleSeats.keys())if(!idle.some(p=>p.sessionId===id))this.idleSeats.delete(id);
    for(const {sessionId} of idle){
      const since=this.idleSeats.get(sessionId)??now;this.idleSeats.set(sessionId,since);
      if(now-since>=IDLE_SEAT_MS){this.idleSeats.delete(sessionId);this.host.stand?.(sessionId);}
    }
  }
  stop(){this.stopped=true;clearTimeout(this.deadline);}
}
