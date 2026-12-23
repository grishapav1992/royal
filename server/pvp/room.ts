import { ACTIVITIES, type ActivityId } from '../../src/shared/activities';
import { activityHall } from '../../src/shared/world';
import { isPvpSnapshotGame, isDeferredPvp, isFreePvp, isInstantPvp, isNegotiatedPvp, isTableOffer, validPvpRequest, type PvpChallenge, type PvpSnapshot } from '../../src/shared/pvp';
import { playCommand } from '../nilePlayRoutes';
import {pvpSeat} from '../../src/shared/pvpSeats';
import type { Activities } from '../activities';

type Person={sessionId:string;accountId:string;name:string;hall:string;x:number;y:number;connected:boolean;available:boolean;/** In another activity that cannot be interrupted by a match. */busy?:boolean};
type Host={roomId:()=>string;people:()=>Person[];send:(session:string,type:string,value:unknown)=>void;activities:Activities;allowMoney?:(id:string)=>Promise<void>};
const messages:Record<string,string>={play_wallet_unassigned:'Нажми «Пополнить USDT», чтобы подключить тестовый кошелёк.',
  play_insufficient_balance:'Недостаточно тестовых USDT для ставки.',play_source_not_ready:'Подтверждение баланса временно недоступно. Повтори то же действие позже.',
  play_idempotency_conflict:'Нельзя изменить отправленную операцию.',pvp_unavailable:'Этот вызов уже недоступен.'};
export class PvpRoom {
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
    host.activities.canJoin=(session,game)=>!this.matches.some(c=>!isInstantPvp(c)&&c.gameId===game&&['arriving','playing'].includes(c.status))
      ||this.matches.some(c=>c.gameId===game&&c.status==='playing'&&this.host.people().some(p=>p.sessionId===session&&(p.accountId===c.creatorId||p.accountId===c.opponentId)));
  }
  locked(session:string){return [...this.host.activities.wagers.values()].some(ids=>ids.includes(session));}
  pending(session:string){return this.outstanding.has(session);}
  dropped(session:string){
    const person=this.host.people().find(p=>p.sessionId===session);
    if(person&&!this.drops.has(person.accountId))this.drops.set(person.accountId,Date.now());
    this.tick();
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
        const targetId=value.action==='invite'||value.action==='create'&&value.gameId==='tsu-e-fa'?value.targetId:null;
        if(targetId){
          const target=this.host.people().find(p=>p.accountId===targetId&&p.connected);
          if(!target||target.hall!==person.hall)throw Error('Сначала зайди на этаж к игроку.');
        }
        if(value.action==='ready'){
          const match=this.matches.find(c=>c.id===value.challengeId),game=match?.gameId;
          if(!game)throw Error('Обнови список поединков.');
          const target=pvpSeat(game,match.creatorId===person.accountId?0:1);
          if(!isInstantPvp(match)&&(person.hall!==activityHall(game)||Math.hypot(person.x-target.x,person.y-target.y)>65))throw Error('Сначала подойди к своему столу.');
        }
        // The last tick may still list someone as busy right after a match.
        if(['create','invite','accept'].includes(value.action))await this.sync();
        const result=await this.call(person.accountId,'pvp-command',{roomId:this.host.roomId(),name:person.name,request:value});
        if(result.status!==200){
          this.host.send(session,'pvp-result',{requestId:value.id,error:messages[result.value?.code]??(/^[А-Яа-яЁё]/.test(result.value?.code??'')?result.value.code:'Не удалось подтвердить действие. Повтори проверку.'),rejected:[400,404,409,429].includes(result.status)});return;
        }
        const snapshot=result.value as PvpSnapshot;
        this.matches=snapshot.challenges.filter(c=>['open','arriving','playing'].includes(c.status));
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
    const result=await this.call(owner,'pvp-sync',{roomId:this.host.roomId(),refresh,people:people.map(({accountId,name,connected,available,hall,busy})=>({accountId,name,connected,available,
      ...(this.matches.some(c=>c.status==='open'&&isTableOffer(c)&&c.creatorId===accountId&&(busy||hall!==activityHall(c.gameId)))?{away:true}:{}),...(!connected&&this.drops.has(accountId)?{disconnectedAt:this.drops.get(accountId)}:{})}))});
    if(result.status!==200||!Array.isArray(result.value?.snapshots)||!Array.isArray(result.value?.matches))return;
    this.seated=seated;people=this.host.people();
    this.matches=result.value.matches;
    for(const id of this.drops.keys())if(people.some(p=>p.accountId===id&&p.connected)||!this.matches.some(c=>c.creatorId===id||c.opponentId===id))this.drops.delete(id);
    for(const [game,id] of this.running)if(!this.matches.some(c=>c.id===id&&c.status==='playing')){this.host.activities.finishWager(game);this.running.delete(game);this.poolTurns.delete(id);}
    for(const c of this.matches){
      if(c.status!=='playing')continue;
      const players=[c.creatorId,c.opponentId].map(id=>people.find(p=>p.accountId===id));
      const direct=isInstantPvp(c);
      if(players.some(p=>!p?.connected||(!direct&&p.hall!==activityHall(c.gameId)))){
        // Nobody can shoot while a player is away, so the shot clock waits too.
        const turn=this.poolTurns.get(c.id);if(turn)turn.seenAt=Date.now();
        continue;
      }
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
      }
      if(winner!==undefined){
        const settled=await this.call(c.creatorId,'pvp-result',{roomId:this.host.roomId(),matchId:c.id,winnerId:winner,reason:winner?'win':'draw'});
        if(settled.status===200)c.status='finished';
      }
    }
    for(const row of result.value.snapshots){const person=people.find(p=>p.accountId===row.accountId&&p.connected);if(person)this.host.send(person.sessionId,'pvp',this.publicSnapshot(row.snapshot));}
    clearTimeout(this.deadline);
    const deadline=Math.min(...this.matches.filter(c=>isNegotiatedPvp(c)&&c.status==='playing'&&!c.disconnected.length).map(c=>c.expiresAt));
    if(Number.isFinite(deadline))this.deadline=setTimeout(()=>{this.deadline=undefined;this.tick();},Math.max(20,deadline-Date.now()));
  }
  stop(){this.stopped=true;clearTimeout(this.deadline);}
}
