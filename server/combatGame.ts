import { freshCombatState, neutralCombatInput, type CombatState, type Fighter, type CombatInput } from '../src/shared/combat';

// A clean hit stuns a little shorter than the striker needs to recover: a target who reacts in that gap
// blocks or steps away, one who does not takes the next hit. The third hit within a second knocks the
// target down, and a rising fighter is briefly protected. Blocking stops the chain.
// Payouts do not depend on these values: the server only decides the winner.
const STRIKES={punch:{damage:8,reach:85,action:.32,cooldown:.42,stun:.34,push:16},kick:{damage:12,reach:115,action:.5,cooldown:.65,stun:.62,push:30}} as const;
const COMBO_WINDOW=1,COMBO_FINISH_BONUS=4,KNOCKDOWN_SECONDS=1.1,RISE_GUARD_SECONDS=.5,BLOCK_DAMAGE=2,BLOCK_PUSH=8;

const fighter=(x:number):Fighter=>({x,y:0,vy:0,health:100,action:'stand',actionTime:0,cooldown:0,stun:0,input:neutralCombatInput(),inputAt:0,inputSequence:0,knock:0,guard:0,combo:0,comboAt:-Infinity});
/** Server simulation accepts buttons only. Health, positions and victory never come from a client. */
export class CombatGame {
 readonly state:CombatState;
 private accumulator=0;
 private clock=0;
 constructor(id:string){this.state=freshCombatState(id);}
 start(){const s=this.state;this.clock=0;s.hit=undefined;s.fighters=[fighter(240),fighter(480)];s.phase='countdown';s.countdown=3;s.remaining=90;s.winner='';s.message='';}
 input(id:string,input:unknown,now:number){
  const index=this.state.players.indexOf(id);
  if(index<0||!input||typeof input!=='object'||Array.isArray(input))return;
  const v=input as Record<string,unknown>,keys=Object.keys(neutralCombatInput());
  if(Object.keys(v).length!==keys.length||!keys.every(key=>typeof v[key]==='boolean'))return;
  if(this.state.phase!=='playing'&&this.state.phase!=='countdown')return;
  this.state.fighters[index].input={...v} as CombatInput;this.state.fighters[index].inputAt=now;
 }
 tick(dt:number,now:number){
  const s=this.state;
  if(!Number.isFinite(dt)||dt<=0||!Number.isFinite(now))return;
  if(s.phase==='countdown'){s.countdown=Math.max(0,s.countdown-dt);if(!s.countdown)s.phase='playing';return;}
  if(s.phase!=='playing')return;
  this.accumulator+=Math.min(.1,Math.max(0,dt));
  while(this.accumulator>=1/60&&s.phase==='playing'){this.accumulator-=1/60;this.step(1/60,now);}
 }
 private step(dt:number,now:number){
  const s=this.state;s.remaining=Math.max(0,s.remaining-dt);this.clock+=dt;
  const attacks:{side:number;kind:keyof typeof STRIKES}[]=[];
  s.fighters.forEach((f,i)=>{
   if(now-f.inputAt>350)f.input=neutralCombatInput();
   f.cooldown=Math.max(0,f.cooldown-dt);f.stun=Math.max(0,f.stun-dt);f.actionTime=Math.max(0,f.actionTime-dt);f.guard=Math.max(0,(f.guard??0)-dt);
   f.vy-=1100*dt;f.y=Math.max(0,f.y+f.vy*dt);if(!f.y)f.vy=0;
   if(f.health<=0){f.action='fall';return;}
   if(f.knock){f.knock=Math.max(0,f.knock-dt);f.action='fall';if(!f.knock){f.guard=RISE_GUARD_SECONDS;f.action='stand';}return;}
   if(f.stun){f.action='endure';return;}
   const input=f.input;
   if(input.jump&&!f.y){f.vy=470;f.y=1;}
   const blocking=input.block&&!f.y&&!f.actionTime;
   if(!blocking&&!f.actionTime)f.x=Math.max(45,Math.min(675,f.x+(Number(input.right)-Number(input.left))*210*dt));
   if(!blocking&&!f.cooldown&&(input.punch||input.kick)){
    const kind=input.kick?'kick':'punch',strike=STRIKES[kind];f.action=kind==='kick'?'high-kick':'high-punch';f.actionTime=strike.action;f.cooldown=strike.cooldown;
    attacks.push({side:i,kind});
   }else if(!f.actionTime)f.action=blocking?'blocking':f.y?'jumping':input.left!==input.right?'walking':'stand';
  });
  const [a,b]=s.fighters;
  if(a.x>b.x-48){const mid=(a.x+b.x)/2;a.x=Math.max(45,mid-24);b.x=Math.min(675,mid+24);}
  for(const {side,kind} of attacks){
   const f=s.fighters[side],target=s.fighters[1-side],strike=STRIKES[kind];
   // A striker floored by the other blow of the same instant loses his own; a mutual knockout stays a draw.
   if(f.knock&&f.health>0)continue;
   if(Math.abs(f.x-target.x)>strike.reach||Math.abs(f.y-target.y)>80||target.knock||target.guard||target.health<=0)continue;
   const away=Math.sign(target.x-f.x)||(side?-1:1),shove=(distance:number)=>{target.x=Math.max(45,Math.min(675,target.x+away*distance));};
   const blocked=target.action==='blocking'&&!target.y&&!target.stun&&!target.actionTime;
   if(blocked){target.health=Math.max(0,target.health-BLOCK_DAMAGE);target.combo=0;shove(BLOCK_PUSH);s.hit={side,kind,blocked:true,combo:0,knockdown:false,damage:BLOCK_DAMAGE};s.hitSeq++;continue;}
   target.combo=this.clock-(target.comboAt??-Infinity)<=COMBO_WINDOW?(target.combo??0)+1:1;target.comboAt=this.clock;
   const knockdown=target.combo>=3,damage=strike.damage+(knockdown?COMBO_FINISH_BONUS:0);
   target.health=Math.max(0,target.health-damage);
   if(knockdown){target.knock=KNOCKDOWN_SECONDS;target.combo=0;target.stun=0;target.actionTime=0;target.action='fall';shove(strike.push*1.8);}
   else{target.stun=strike.stun;target.action='endure';target.actionTime=strike.stun;shove(strike.push);}
   s.hit={side,kind,blocked:false,combo:knockdown?3:target.combo,knockdown,damage};
   s.hitSeq++;
  }
  if(a.health<=0||b.health<=0||!s.remaining){
   s.winner=a.health===b.health?'':s.players[a.health>b.health?0:1];s.phase='settling';
   s.message=s.winner?'Бой завершён':'Ничья: возврат ставок';
  }
 }
}
