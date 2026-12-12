import { Guard, type LobbyState, type Player as PlayerBody } from './state';
import { findPath, walkable, type Point } from '../src/game/navigation';
import { hallObstacles, HALL_DOORS, hallLinks, hallLinkToward, isCasinoFloor, otherHall, type ConnectedHallDoor, type HallId } from '../src/shared/world';
import { GUARD_EXIT, GUARD_HOME, type ClubPursuit, type SecurityDecision } from '../src/shared/security';
import { movementFacing, type Facing } from '../src/shared/movement';
import { guardLineClear, guardPath } from './guardNavigation';
import { GUARD_STOPS, GUARD_BAR_TALKS, type GuardStop } from './guardRoutine';
import { GUARD_CONTACT_RADIUS } from '../src/shared/guardCollision';
import { ROOF } from '../src/shared/rooftop';
import { TOILET } from '../src/shared/toilet';
import { STREET } from '../src/shared/street';
import { PLAYER_SPRINT_SPEED } from '../src/shared/world';
import { GUARD_TRAIL_LINES, pickRemark } from './guardRemarks';
import { BACKUP_GUARDS, BACKUP_LINES, SECURITY_DOOR, backupGuardId } from '../src/shared/securityRoom';

const SIGHT_RANGE = 260;
const LOST_AFTER_SECONDS = 2.5;
const SEARCH_AFTER_VIOLATION_SECONDS = 12;
const REPATH_SECONDS = .25;
const ESCORT_STALL_SECONDS = 2;
// A lost target is followed to the last sighting, where the guard looks around before giving up.
const TRAIL_SECONDS = 8;
const LOOK_AROUND_SECONDS = 3;
const LOOK_TURN_SECONDS = .75;
const LOOK_AROUND: Facing[] = ['left', 'up', 'right', 'down'];
const SPEECH_SECONDS = 3.5;
const REMARK_RANGE = 150;
const REMARK_COOLDOWN_SECONDS = 20;
const REMARK_PLAYER_SECONDS = 120;
// A chase is a contest: the guard shouts before running, a sprinting player slowly pulls away,
// the guard lunges when close and tires after a long run. Walking players are still caught.
export const GUARD_WARNING_SECONDS = .8;
export const GUARD_CHASE_SPEED = PLAYER_SPRINT_SPEED * .97;
export const GUARD_BURST_SPEED = PLAYER_SPRINT_SPEED * 1.12;
export const GUARD_TIRED_SPEED = PLAYER_SPRINT_SPEED * .8;
const BURST_RANGE = 150;
const BURST_SECONDS = 1.5;
const BURST_COOLDOWN_SECONDS = 3;
export const GUARD_TIRED_AFTER_SECONDS = 8;
const TIRED_SECONDS = 2;
// After a player shakes the guard off, patrols leave them alone for a while instead of restarting at once.
export const ESCAPE_GRACE_SECONDS = 75;
// A second guard answers a radio call only for mass trouble and goes off duty after twenty seconds without work.
// The backups take turns and live in the guard room behind the first floor's back wall.
const REINFORCEMENT_IDLE_SECONDS = 20;
const BACKUP_ESCAPES = 2;
const BACKUP_VIOLATIONS = 3;
const BACKUP_WINDOW_SECONDS = 300;
const VIEW_DIRECTION: Record<Facing, Point> = {
  down: { x: 0, y: 1 }, up: { x: 0, y: -1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
};
type Chase = {
  pursuit: ClubPursuit; hall: string; player: PlayerBody; lastKnown: Point;
  unseen: number; sighted: boolean; repath: number; pending: boolean; caught: boolean; escortStall: number;
  looking?: number; lostSaid?: boolean;
  /** Shout before running, current sight, seconds of running, lunge, lunge cooldown and rest. */
  hold?: number; warned?: boolean; inSight?: boolean; run?: number; burst?: number; cooldown?: number; tired?: number;
};
type Job = { id: string; decision: SecurityDecision; chase?: Chase };
type Enforcement = {
  marked: (id: string) => ClubPursuit | undefined;
  capture: (id: string, pursuit: ClubPursuit) => Promise<SecurityDecision | null>;
  disguised?: (id: string) => boolean;
};
type Resume = {elapsed:number;phase:string;progress:number;facing:string;target:string;speech:string;reply:string;routine:string};
type Duty = { id: string; reinforcement?: boolean; idleSince?: number; leaving?: boolean; guard: Guard; queue: Job[]; job?: Job; resume?:Resume; path: Point[]; elapsed: number; stops: Record<HallId, GuardStop[]>; remaining: number; transfer?: HallId; transferArrival?: ConnectedHallDoor; transferFrom?: HallId; visit?: GuardStop; duration: number; conversation: number; lastConversation: number;
  clock: number; spoken?: string; speechUntil: number; nextRemark: number; remarked: Map<string, number>; lastRemark?: string; remarkTarget?: string };
export class Guards {
  private duties: Duty[] = [];
  private backupTurn = 0;
  private touching=new Set<string>();
  private time = 0;
  private escaped = new Map<string, number>();
  private escapes = new Map<string, number>();
  private violations: number[] = [];
  constructor(private state: LobbyState, private finish: (id: string, decision: SecurityDecision) => void,
    private random = Math.random, private onBump:(id:string)=>number=()=>1, private enforcement?: Enforcement) {
    // The map key identifies the person, while hall changes only at a doorway.
    this.duties.push(this.duty('security', new Guard()));
  }
  private duty(id: string, guard: Guard, reinforcement = false): Duty {
    this.state.guards.set(id, guard);
    // Only the house guard chats with Mira at the bar.
    const stops = (hall: HallId) => GUARD_STOPS[hall].filter(stop => !reinforcement || stop.activity !== 'chat');
    return { id, reinforcement, guard, queue: [], path: [], elapsed: 0,
      stops:{arcade:stops('arcade'),tables:stops('tables'),github:stops('github'),street:stops('street'),roof:stops('roof'),toilet:stops('toilet')}, remaining:3,
      duration:0, conversation:0, lastConversation:-1, clock:0, speechUntil:0, nextRemark:0, remarked:new Map() };
  }
  private near(d: Duty, p: PlayerBody, margin: number) {
    const g = d.guard;
    return p.hall === g.hall && g.phase !== 'door' && Math.hypot(p.x - g.x, p.y - g.y) <= GUARD_CONTACT_RADIUS + margin;
  }

  contact(id:string) {
    const p=this.state.players.get(id);
    if(!p?.connected||p.security||this.touching.has(id))return;
    const d=this.duties.find(duty=>this.near(duty,p,12));
    if(!d)return;
    const g=d.guard;
    if (d.job?.chase && d.job.id === id) return;
    if (!guardLineClear(g, p, hallObstacles(g.hall))) return;
    this.touching.add(id);
    const count=this.onBump(id);
    if(count>=10||d.job)return;
    if(!d.resume)d.resume={elapsed:d.elapsed,phase:g.phase,progress:g.progress,facing:g.facing,target:g.target,speech:g.speech,reply:g.reply,routine:g.routine};
    this.phase(d,'bump');g.target=id;g.routine='';g.facing=movementFacing(p.x-g.x,p.y-g.y,g.facing as Facing);
    g.speech=count===9?'Ещё один толчок, и на выход.':'Не толкайся.';
  }

  // A heavy guard displaces a standing guest, but never pushes anyone into furniture.
  // Only player input calls contact(), so these passive contacts cannot earn a strike.
  private moveGuard(d:Duty,x:number,y:number) {
    const pushes:{p:PlayerBody;x:number;y:number}[]=[];
    for(const [id,p] of this.state.players){
      if(!p.connected||p.hall!==d.guard.hall||id===d.job?.id)continue;
      const dx=p.x-x,dy=p.y-y,length=Math.hypot(dx,dy);
      if(length>=GUARD_CONTACT_RADIUS)continue;
      if(p.seat||p.playing||p.activity)return false;
      const nx=length>.001?dx/length:1,ny=length>.001?dy/length:0;
      let px=x+nx*(GUARD_CONTACT_RADIUS+.1),py=y+ny*(GUARD_CONTACT_RADIUS+.1);
      const obstacles=hallObstacles(p.hall);
      if(!walkable(px,py,obstacles)){
        const mx=x-d.guard.x,my=y-d.guard.y,step=Math.hypot(mx,my);
        if(step<.001)return false;
        const radius=GUARD_CONTACT_RADIUS+.1;
        const sides=[{x:x-my/step*radius,y:y+mx/step*radius},{x:x+my/step*radius,y:y-mx/step*radius}];
        const safe=sides.sort((a,b)=>Math.hypot(a.x-p.x,a.y-p.y)-Math.hypot(b.x-p.x,b.y-p.y)).find(point=>{
          const steps=Math.ceil(Math.hypot(point.x-p.x,point.y-p.y)/3);
          for(let i=0;i<=steps;i++)if(!walkable(p.x+(point.x-p.x)*i/steps,p.y+(point.y-p.y)*i/steps,obstacles))return false;
          return true;
        });
        if(!safe)return false;
        px=safe.x;py=safe.y;
      }
      pushes.push({p,x:px,y:py});
    }
    for(const push of pushes){push.p.x=push.x;push.p.y=push.y;}
    d.guard.x=x;d.guard.y=y;return true;
  }

  // Escorts an already decided player without a pursuit. Live play starts with pursue().
  enqueue(id: string, decision: SecurityDecision) {
    const p = this.state.players.get(id);
    if (!p || p.security) return;
    p.security = decision.kind; p.moving = false;
    this.duties[0].queue.push({ id, decision });
  }
  /**
   * A free guard on the player's floor takes the pursuit, otherwise a free guard walks over from his floor.
   * The second guard is radioed only for mass trouble: another pursuit already running, a player who has
   * escaped twice in this sanction, or three fresh violations within five minutes. With both busy, the
   * shortest queue waits.
   */
  pursue(id: string, pursuit: ClubPursuit, preferred?: Duty): boolean {
    const p = this.state.players.get(id);
    if (!this.enforcement || !p?.connected || p.security || !isCasinoFloor(p.hall) || pursuit.until <= Date.now()
      || this.duties.some(duty => duty.job?.id === id || duty.queue.some(job => job.id === id))) return false;
    const free = (duty: Duty) => !duty.job && !duty.queue.length && !duty.leaving;
    if (pursuit.reason) this.violations.push(this.time);
    this.violations = this.violations.filter(at => this.time - at < BACKUP_WINDOW_SECONDS);
    const massTrouble = this.duties.some(duty => duty.job || duty.queue.length)
      || (this.escapes.get(pursuit.sanctionId) ?? 0) >= BACKUP_ESCAPES || this.violations.length >= BACKUP_VIOLATIONS;
    const d = (preferred && free(preferred) ? preferred : undefined)
      ?? this.duties.find(duty => free(duty) && duty.guard.hall === p.hall)
      ?? (massTrouble ? this.summon(p.hall as HallId) : undefined)
      ?? this.duties.find(free)
      ?? this.duties.filter(duty => !duty.leaving).reduce((best, duty) => duty.queue.length < best.queue.length ? duty : best);
    d.queue.push({
      id, decision: { kind: 'ejecting', until: pursuit.until, reason: pursuit.reason },
      chase: { pursuit, hall: p.hall, player: p, lastKnown: { x: p.x, y: p.y }, unseen: 0,
        sighted: !pursuit.reason, repath: 0, pending: false, caught: false, escortStall: 0 },
    });
    return true;
  }
  cancelPursuit(id: string, sanctionId?: string) {
    const matches = (job: Job) => job.id === id && job.chase && (sanctionId === undefined || job.chase.pursuit.sanctionId === sanctionId);
    for (const d of this.duties) {
      d.queue = d.queue.filter(job => !matches(job));
      if (d.job && matches(d.job) && d.job.chase && !d.job.chase.pending && !d.job.chase.caught) this.release(d);
    }
  }
  /** The exit a guard uses to leave a floor: the street from the first floor, the stairs elsewhere. */
  private exitHall(hall: HallId): HallId { return hall === 'arcade' ? 'street' : otherHall(hall); }
  private summon(hall: HallId): Duty | undefined {
    if (this.duties.some(duty => duty.reinforcement)) return;
    const look = BACKUP_GUARDS[this.backupTurn++ % BACKUP_GUARDS.length];
    const guard = new Guard();
    guard.hall = hall;
    // On the first floor the backup steps out of the guard room; upstairs he comes up the stairs from it.
    const fromRoom = hall === SECURITY_DOOR.hall;
    const arrival = fromRoom ? undefined : hallLinks(this.exitHall(hall)).find(link => link.target === hall)?.arrival;
    if (fromRoom) { guard.x = SECURITY_DOOR.entry.x; guard.y = SECURITY_DOOR.entry.y; guard.facing = 'down'; }
    else if (arrival) { guard.x = arrival.entry.x; guard.y = arrival.entry.y; guard.facing = arrival.facing; }
    const d = this.duty(backupGuardId(look), guard, true);
    this.duties.push(d);
    if (fromRoom) this.route(d, SECURITY_DOOR.arrival);
    else if (arrival) this.route(d, arrival.arrival);
    this.phase(d, 'enter');
    d.idleSince = d.clock;
    this.say(this.duties[0], GUARD_TRAIL_LINES.radio);
    this.say(d, BACKUP_LINES[look].arriving);
    return d;
  }
  /** A backup off duty on the first floor walks back into the guard room. */
  private toGuardRoom(d: Duty) {
    d.transfer = undefined; d.transferArrival = undefined; d.guard.routine = 'door'; d.guard.speech = '';
    this.route(d, SECURITY_DOOR.entry); this.phase(d, 'transit');
  }
  private retire(d: Duty) {
    this.duties = this.duties.filter(duty => duty !== d);
    this.state.guards.delete(d.id);
  }
  private release(d: Duty, unlock = true) {
    const job = d.job;
    const player = job && this.state.players.get(job.id);
    if (unlock && player && job && (!job.chase || (job.chase.player === player && job.chase.pending))) player.security = '';
    d.job = undefined;
    d.transfer = undefined;
    d.resume = undefined;
    d.guard.target = '';
    d.guard.speech = '';
    this.route(d, GUARD_HOME);
    this.phase(d, 'return');
  }
  private sees(guard: Guard, player: PlayerBody, facing: boolean): boolean {
    const dx = player.x - guard.x, dy = player.y - guard.y, distance = Math.hypot(dx, dy);
    if (distance > SIGHT_RANGE) return false;
    const view = VIEW_DIRECTION[guard.facing as Facing];
    if (facing && view && dx * view.x + dy * view.y < distance * .5) return false;
    return guardLineClear(guard, player, hallObstacles(guard.hall));
  }
  private look(d: Duty) {
    const g = d.guard;
    if (!this.enforcement || !isCasinoFloor(g.hall) || ['bump', 'door', 'transit', 'enter'].includes(g.phase)) return;
    for (const [id, player] of this.state.players) {
      if (!player.connected || player.security || player.hall !== g.hall) continue;
      if ((this.escaped.get(id) ?? -Infinity) > this.time) continue;
      const pursuit = this.enforcement.marked(id);
      if (pursuit && this.sees(g, player, true) && this.pursue(id, pursuit, d)) return;
    }
  }
  private validChase(job: Job, chase: Chase): boolean {
    const player = chase.player;
    return this.state.players.get(job.id) === player && player.connected && player.hall === chase.hall
      && chase.pursuit.until > Date.now();
  }
  private contactReached(guard: Guard, player: PlayerBody): boolean {
    return player.hall === guard.hall && Math.hypot(player.x - guard.x, player.y - guard.y) <= GUARD_CONTACT_RADIUS
      && guardLineClear(guard, player, hallObstacles(guard.hall));
  }
  private tryCapture(d: Duty, job: Job, chase: Chase): boolean {
    if (!this.contactReached(d.guard, chase.player)) return false;
    chase.pending = true;
    chase.player.security = 'ejecting';
    chase.player.moving = false;
    d.path = [];
    void this.enforcement!.capture(job.id, chase.pursuit).then(decision => {
      if (d.job !== job) return;
      if (!decision || this.state.players.get(job.id) !== chase.player) { this.release(d); return; }
      chase.pending = false;
      chase.caught = true;
      job.decision = decision;
      d.guard.facing = movementFacing(chase.player.x - d.guard.x, chase.player.y - d.guard.y, d.guard.facing as Facing);
      this.phase(d, 'grab');
    }, () => { if (d.job === job) this.release(d); });
    return true;
  }
  private follow(d: Duty, job: Job, chase: Chase, dt: number): boolean {
    if (this.tryCapture(d, job, chase)) return false;
    const g = d.guard;
    chase.inSight = this.sees(g, chase.player, false);
    if (chase.inSight) {
      if (chase.lostSaid || chase.looking !== undefined) this.say(d, GUARD_TRAIL_LINES.found);
      chase.lastKnown = { x: chase.player.x, y: chase.player.y };
      chase.unseen = 0;
      chase.sighted = true;
      chase.looking = undefined;
      chase.lostSaid = false;
    } else {
      chase.unseen += dt;
      if (Math.hypot(g.x - chase.lastKnown.x, g.y - chase.lastKnown.y) <= GUARD_CONTACT_RADIUS) {
        if (chase.looking === undefined) { chase.looking = 0; this.say(d, GUARD_TRAIL_LINES.search); }
        chase.looking += dt;
        g.facing = LOOK_AROUND[Math.floor(chase.looking / LOOK_TURN_SECONDS) % LOOK_AROUND.length];
        if (chase.looking >= LOOK_AROUND_SECONDS) { this.giveUp(d); return false; }
      } else if (chase.sighted && !chase.lostSaid && chase.unseen >= LOST_AFTER_SECONDS) {
        chase.lostSaid = true;
        this.say(d, GUARD_TRAIL_LINES.lost);
      }
      if (chase.unseen >= (chase.sighted ? TRAIL_SECONDS : SEARCH_AFTER_VIOLATION_SECONDS)) { this.giveUp(d); return false; }
    }
    chase.repath -= dt;
    if (chase.repath <= 0) {
      const obstacles = hallObstacles(d.guard.hall);
      const target = chase.lastKnown;
      d.path = walkable(target.x, target.y, obstacles) && guardLineClear(d.guard, target, obstacles, 12)
        ? [target] : guardPath(d.guard, target, obstacles);
      chase.repath = REPATH_SECONDS;
    }
    return true;
  }
  private giveUp(d: Duty) {
    const job = d.job;
    if (job?.chase?.sighted) {
      this.escaped.set(job.id, this.time + ESCAPE_GRACE_SECONDS);
      const sanction = job.chase.pursuit.sanctionId;
      this.escapes.set(sanction, (this.escapes.get(sanction) ?? 0) + 1);
    }
    this.release(d);
    this.say(d, GUARD_TRAIL_LINES.gone);
  }
  /** Speed for this step of a live chase: a lunge when close and in sight, a rest after a long run. */
  private chaseSpeed(d: Duty, chase: Chase, dt: number): number {
    if ((chase.tired ?? 0) > 0) {
      chase.tired! -= dt;
      if (chase.tired! <= 0) chase.run = 0;
      return GUARD_TIRED_SPEED;
    }
    chase.run = (chase.run ?? 0) + dt;
    if (chase.run >= GUARD_TIRED_AFTER_SECONDS) {
      chase.tired = TIRED_SECONDS; chase.burst = 0;
      this.say(d, GUARD_TRAIL_LINES.tired, TIRED_SECONDS);
      return GUARD_TIRED_SPEED;
    }
    if ((chase.cooldown ?? 0) > 0) chase.cooldown! -= dt;
    if ((chase.burst ?? 0) > 0) {
      chase.burst! -= dt;
      if (chase.burst! <= 0) chase.cooldown = BURST_COOLDOWN_SECONDS;
      return GUARD_BURST_SPEED;
    }
    const g = d.guard, p = chase.player;
    if ((chase.cooldown ?? 0) <= 0 && chase.inSight && p.hall === g.hall && Math.hypot(p.x - g.x, p.y - g.y) < BURST_RANGE) {
      chase.burst = BURST_SECONDS;
      return GUARD_BURST_SPEED;
    }
    return GUARD_CHASE_SPEED;
  }
  private say(d: Duty, text: string, seconds = SPEECH_SECONDS) {
    d.guard.speech = text; d.spoken = text; d.speechUntil = d.clock + seconds; d.remarkTarget = undefined;
  }
  // A short greeting turns the guard toward one nearby guest. Each guest hears at most one line per two minutes.
  private remark(d: Duty) {
    const g = d.guard;
    if (d.spoken) {
      const target = d.remarkTarget && this.state.players.get(d.remarkTarget);
      if (target && target.connected && target.hall === g.hall) g.facing = movementFacing(target.x - g.x, target.y - g.y, g.facing as Facing);
      else d.remarkTarget = undefined;
      return;
    }
    if (d.clock < d.nextRemark) return;
    for (const [id, at] of d.remarked) if (d.clock - at >= REMARK_PLAYER_SECONDS) d.remarked.delete(id);
    const obstacles = hallObstacles(g.hall);
    const [nearest] = [...this.state.players].filter(([id, p]) => p.connected && !p.security && p.hall === g.hall && !d.remarked.has(id)
      && Math.hypot(p.x - g.x, p.y - g.y) <= REMARK_RANGE && guardLineClear(g, p, obstacles))
      .sort(([, a], [, b]) => Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y));
    if (!nearest) return;
    const [id, player] = nearest;
    const kind = this.enforcement?.disguised?.(id) ? 'disguised' : player.soberAt > Date.now() ? 'drunk' : 'greeting';
    const line = pickRemark(kind, this.random, d.lastRemark);
    this.say(d, line);
    d.lastRemark = line; d.remarkTarget = id; d.remarked.set(id, d.clock); d.nextRemark = d.clock + REMARK_COOLDOWN_SECONDS;
    g.facing = movementFacing(player.x - g.x, player.y - g.y, g.facing as Facing);
  }
  private phase(d: Duty, phase: string) { d.guard.phase = phase; d.guard.progress = 0; d.guard.reply = ''; d.elapsed = 0; }
  private route(d: Duty, goal: Point) {
    if(d.guard.hall==='street'&&(goal===GUARD_EXIT||goal===GUARD_HOME))goal=STREET.spawn;
    if(d.guard.hall==='roof'&&(goal===GUARD_EXIT||goal===GUARD_HOME))goal=ROOF.spawn;
    if(d.guard.hall==='toilet'&&(goal===GUARD_EXIT||goal===GUARD_HOME))goal=TOILET.spawn;
    d.path = guardPath(d.guard, goal, hallObstacles(d.guard.hall));
  }
  private nextVisit(d: Duty) {
    if (!d.remaining) { this.transfer(d,d.guard.hall==='tables'&&d.transferFrom==='arcade'?'github':otherHall(d.guard.hall)); return; }
    const hall=d.guard.hall as HallId;
    if (!d.stops[hall].length) {
      const deck=GUARD_STOPS[hall].filter(stop=>!d.reinforcement||stop.activity!=='chat');
      for(let i=deck.length-1;i>0;i--){const j=Math.floor(this.random()*(i+1));[deck[i],deck[j]]=[deck[j],deck[i]];}
      if(deck[0].id===d.visit?.id)deck.push(deck.shift()!);
      d.stops[hall]=deck;
    }
    d.remaining--;
    d.visit=d.stops[hall].shift()!;
    d.guard.routine=d.visit.id;d.guard.speech='';d.guard.target='';
    this.route(d,d.visit);this.phase(d,'patrol');
  }
  private settle(d: Duty) {
    const visit=d.visit!;
    this.phase(d,visit.activity);d.guard.facing=visit.facing;
    d.duration=visit.activity==='chat'?12.8:6+this.random()*7;
    if(visit.activity==='chat'){
      const choices=GUARD_BAR_TALKS.map((_,i)=>i).filter(i=>i!==d.lastConversation);
      d.conversation=choices[Math.floor(this.random()*choices.length)];d.lastConversation=d.conversation;
    }
  }
  private leisure(d: Duty) {
    const g=d.guard,visit=d.visit!;
    g.progress=Math.min(1,d.elapsed/d.duration);
    if(g.phase==='chat'){
      const turn=Math.min(3,Math.floor(d.elapsed/3.2)),text=GUARD_BAR_TALKS[d.conversation][turn];
      g.speech=turn%2===0?text:'';g.reply=turn%2===1?text:'';
    } else if(g.phase==='watch'){
      const nearby=[...this.state.players.values()].filter(p=>p.connected&&p.hall===g.hall&&Math.hypot(p.x-g.x,p.y-g.y)<220)
        .sort((a,b)=>Math.hypot(a.x-g.x,a.y-g.y)-Math.hypot(b.x-g.x,b.y-g.y))[0];
      const scan=Math.floor(d.elapsed/3)%3;
      g.facing=scan===1&&nearby?movementFacing(nearby.x-g.x,nearby.y-g.y,visit.facing):scan===2?(visit.facing==='left'?'right':'left'):visit.facing;
    } else if(g.phase==='window')g.facing=d.elapsed>d.duration-2?'down':visit.facing;
    if(g.phase!=='chat')this.remark(d);
    if(d.elapsed>=d.duration)this.nextVisit(d);
  }
  private transfer(d: Duty, hall: HallId) {
    const links=hallLinks(d.guard.hall as HallId);const link=hallLinkToward(d.guard.hall as HallId,hall)??links[0];
    d.transferFrom=d.guard.hall as HallId;d.transfer=link.target;d.transferArrival=link.arrival;d.guard.routine='door';d.guard.speech='';
    this.route(d,link.door.entry);this.phase(d,'transit');
  }
  private approach(d: Duty) {
    const g=d.guard,p=this.state.players.get(d.job!.id)!;
    const chase = d.job!.chase;
    if (chase) {
      this.phase(d, 'approach');
      chase.repath = 0;
      g.speech = '';
      // The first approach starts with a shout and a short pause: the player gets a head start.
      if (!chase.warned) { chase.warned = true; chase.hold = GUARD_WARNING_SECONDS; this.say(d, GUARD_TRAIL_LINES.halt); }
      return;
    }
    const obstacles = hallObstacles(g.hall);
    const candidates = [32,48,64,96].flatMap(radius => Array.from({length:16},(_,i)=>({x:p.x+Math.cos(i*Math.PI/8)*radius,y:p.y+Math.sin(i*Math.PI/8)*radius})));
    // A clear point can still snap into furniture on the navigation grid. Try every side.
    d.path = [];
    for (const point of candidates) {
      if (!walkable(point.x, point.y, obstacles)) continue;
      const dx=p.x-point.x,dy=p.y-point.y,length=Math.hypot(dx,dy);
      const steps=Math.ceil(length/3);
      if (Array.from({length:steps+1},(_,i)=>i/steps).some(t=>!walkable(point.x+dx*t,point.y+dy*t,obstacles))) continue;
      const path = findPath(g, point, obstacles);
      if (path.length) {
        path.push({x:p.x-dx/length*24,y:p.y-dy/length*24});
        d.path = path; break;
      }
    }
    if (!d.path.length) {
      d.path = guardPath(g, p, obstacles);
      if (d.path.length) {
        const end=d.path[d.path.length-1],before=d.path.length>1?d.path[d.path.length-2]:g;
        const length=Math.hypot(end.x-before.x,end.y-before.y),stop=Math.min(24,length);
        if(length>0)d.path[d.path.length-1]={x:end.x+(before.x-end.x)/length*stop,y:end.y+(before.y-end.y)/length*stop};
      }
    }
    this.phase(d, 'approach');
    const { reason } = d.job!.decision;
    g.speech = reason === 'collision' ? 'Десятый толчок. На выход.'
      : reason === 'profanity' ? 'Слишком много грубых слов. На выход.'
      : 'Спам в чате. На выход.';
  }
  tick(dt: number) {
    this.time += dt;
    for (const [id, until] of this.escaped) if (until <= this.time) this.escaped.delete(id);
    for(const id of this.touching){const p=this.state.players.get(id);if(!p||!this.duties.some(d=>this.near(d,p,10)))this.touching.delete(id);}
    for (const d of [...this.duties]) {
      const g = d.guard;
      d.clock += dt;
      if (d.reinforcement) {
        if (d.job || d.queue.length) d.idleSince = d.clock;
        else if (!d.leaving && d.clock - (d.idleSince ?? d.clock) >= REINFORCEMENT_IDLE_SECONDS && !['door', 'transit', 'enter', 'bump'].includes(g.phase)) {
          d.leaving = true;
          if (g.hall === SECURITY_DOOR.hall) this.toGuardRoom(d); else this.transfer(d, this.exitHall(g.hall as HallId));
        }
      }
      if (d.spoken && d.clock >= d.speechUntil) {
        if (g.speech === d.spoken) g.speech = '';
        d.spoken = undefined; d.remarkTarget = undefined;
      }
      if (!d.job && !d.queue.length && !d.leaving) this.look(d);
      // A guard finishes walking in through a door before taking the next job.
      if (!d.job && d.queue.length && g.phase !== 'enter') {
        d.job = d.queue.shift()!;
        const p = this.state.players.get(d.job.id);
        if (!p || (d.job.chase && !this.validChase(d.job, d.job.chase))) { this.release(d); continue; }
        g.target = d.job.id;
        g.routine = ''; g.reply = '';
        d.resume=undefined;
        d.transfer=undefined;
        if(p.hall!==g.hall)this.transfer(d,p.hall as HallId);
        else this.approach(d);

      }
      if (d.job && !this.state.players.has(d.job.id)) {
        this.release(d);
      }
      const job = d.job, chase = job?.chase;
      if (job && chase && !chase.caught) {
        if (chase.pending) continue;
        if (!this.validChase(job, chase)) { this.release(d); continue; }
        if (g.phase === 'transit' && d.elapsed >= SEARCH_AFTER_VIOLATION_SECONDS) { this.release(d); continue; }
        if (g.phase === 'approach' && !this.follow(d, job, chase, dt)) continue;
        if (g.phase === 'approach' && (chase.hold ?? 0) > 0) {
          chase.hold! -= dt;
          if (chase.inSight) g.facing = movementFacing(chase.player.x - g.x, chase.player.y - g.y, g.facing as Facing);
          d.elapsed += dt; continue;
        }
      }
      d.elapsed += dt;
      if (['approach', 'carry', 'return', 'patrol', 'transit', 'enter'].includes(g.phase)) {
        const beforeX = g.x, beforeY = g.y;
        let distance = dt * (g.phase === 'carry' ? 150 : g.phase==='patrol'||g.phase==='return'||(['transit','enter'].includes(g.phase)&&!d.job)?85
          : g.phase === 'approach' && chase && !chase.caught ? this.chaseSpeed(d, chase, dt) : GUARD_CHASE_SPEED);
        while (distance > 0 && d.path.length) {
          const point = d.path[0], dx = point.x - g.x, dy = point.y - g.y, length = Math.hypot(dx, dy);
          if (length < .01) { d.path.shift(); continue; }
          const step = Math.min(distance, length);
          if(!this.moveGuard(d,g.x+dx/length*step,g.y+dy/length*step))break;
          g.facing = movementFacing(dx, dy, g.facing as Facing); distance -= step;
          if (step === length) d.path.shift();
        }
        if(g.phase==='enter')g.progress=Math.min(1,d.elapsed/.25);
        if (g.phase === 'carry' && d.job) {
          const p = this.state.players.get(d.job.id)!;
          p.x = g.x; p.y = g.y; p.facing = g.facing;
          if (chase) {
            chase.escortStall = g.x === beforeX && g.y === beforeY ? chase.escortStall + dt : 0;
            if (chase.escortStall >= ESCORT_STALL_SECONDS) d.path = [];
          }
        }
        if (g.phase === 'approach' && job && chase) {
          this.tryCapture(d, job, chase);
          continue;
        }
        if (!d.path.length) {
          if(g.phase==='transit'&&d.leaving&&!d.transfer) { g.facing='up';this.phase(d,'door'); }
          else if(g.phase==='transit') {
            const door=hallLinks(g.hall as HallId).find(link=>link.target===d.transfer)!.door;
            g.facing=door.facing==='up'?'down':'up';this.phase(d,'door');
          } else if(g.phase==='enter') {
            d.transfer=undefined;d.remaining=3;
            if(d.job){const player=this.state.players.get(d.job.id);if(player&&player.hall!==g.hall)this.transfer(d,player.hall as HallId);else this.approach(d);}else this.nextVisit(d);
          } else if (g.phase === 'approach') {
            if (!this.contactReached(g, this.state.players.get(d.job!.id)!)) { this.release(d); continue; }
            g.facing = 'down'; this.phase(d, 'grab');
            g.speech = 'Пора проветриться.';
          } else if (g.phase === 'patrol') { this.settle(d); }
          else if (g.phase === 'carry') { this.phase(d, 'throw'); g.facing = 'down'; g.speech = d.job?.decision.reason==='collision'?'Больше не толкайся.':'Соблюдай правила чата.'; }
          else { this.phase(d, 'idle'); g.facing = 'down'; }
        }
      } else if(g.phase==='bump') {
        g.progress=Math.min(1,d.elapsed/1.2);
        if(d.elapsed>=1.2&&d.resume){const {elapsed,...view}=d.resume;Object.assign(g,view);d.elapsed=elapsed;d.resume=undefined;}
      } else if(g.phase==='door') {
        g.progress=Math.min(1,d.elapsed/.45);
        if(d.elapsed>=.45) {
          if (d.leaving) { this.retire(d); continue; }
          g.hall=d.transfer!;const door=d.transferArrival??HALL_DOORS[d.transfer!];
          g.x=door.entry.x;g.y=door.entry.y;g.facing=door.facing;
          this.route(d,door.arrival);this.phase(d,'enter');
        }
      } else if (g.phase === 'grab' || g.phase === 'throw') {
        const duration = g.phase === 'grab' ? .7 : 1.2;
        g.progress = Math.min(1, d.elapsed / duration);
        if (d.elapsed >= duration) {
          if (g.phase === 'grab') { this.route(d, GUARD_EXIT); this.phase(d, 'carry'); g.speech = ''; }
          else {
            const job = d.job!;
            this.finish(job.id, job.decision);
            this.release(d, false);
          }
        }
      } else if(g.phase==='idle'&&d.elapsed>=1.2)this.nextVisit(d);
      else if(['chat','window','inspect','watch'].includes(g.phase))this.leisure(d);
    }
  }
}
