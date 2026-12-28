import { translateMessage as translateText } from '../i18n/index';
import type { CatView } from '../shared/cat';
import type { ClubCaptureDecision, GuardView } from '../shared/security';
import type { MiraView } from '../shared/miraRoutine';
import type { AmbientGuestView } from '../shared/ambientGuests';
import { Client, ErrorCode, type Room } from '@colyseus/sdk';
import type { LobbyState } from '../../server/state';
import type { PlayerView, ChatMessage, HallId } from '../shared/world';
import type { ElevatorResult } from '../shared/elevator';
import { mergeActivities, mergePianoNote, type ActivitiesMessage, type ActivitiesState, type PianoNote } from '../shared/activities';
import { savedSession, savedRoom, rememberSession, forgetSession } from './sessionRecovery';
import { configureReconnection, lobbyMatchmakingFetch } from './reconnection';
import { API_ORIGIN, cashGamesShown } from './apiBase';
import { LOBBY_PLACE_HELD, LOBBY_RECOVERY_WINDOW_MS, LOBBY_TAKEN_OVER } from '../shared/lobbyConnection';
import type { CabinetPlayResult } from '../shared/cabinetSeating';
import { parseSnowmanParts, type FireworkEvent, type SnowmanView } from '../shared/streetPlay';
import type { ToiletActEvent } from '../shared/toiletPlay';
import type { SnowballFlight } from '../game/StreetPlay';
import { isChatLocation, ROOM_CHAT_PROTOCOL, type CasinoSummary, type ChatRequest, type ChatResult, type ChatVisit } from '../shared/chat';
import type { PvpSnapshot } from '../shared/pvp';
import type { ClubSnapshot, ShownMoney } from '../shared/cashClub';
import type { PlayerRecoveryResult } from '../shared/playerRecovery';
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
/** Refusals in a row before a returning tab accepts that another device holds the place. */
const PLACE_HELD_ATTEMPTS = 4;
export class LobbyClient {
  private client = new Client(import.meta.env.VITE_SERVER_URL || API_ORIGIN || `${location.origin}${import.meta.env.DEV ? '/multiplayer' : ''}`, { fetchFn: lobbyMatchmakingFetch });
  private room?: Room<LobbyState>;
  private revision=0;
  private joining?: Promise<void>;
  private generation = 0;
  private recovery?: Promise<void>;
  private recoveryWait?: { timer: ReturnType<typeof setTimeout>; cancel: () => void };
  private lastCloseCode?: number;
  private recoveryAttempts = 0;
  private activities?:ActivitiesState;
  private cabinetRequest = 0;
  private elevatorRequest = 0;
  private recoveryRequest = 0;
  private pendingPlayerRecovery?: { requestId: number; hall?: HallId; revision?: number; finish: (accepted: boolean) => void; timer: ReturnType<typeof setTimeout> };
  private hall?: HallId;
  private pendingElevator?: { target: HallId; requestId: number; revision?: number; finish: (accepted: boolean) => void; timer: ReturnType<typeof setTimeout> };
  private releaseCabinetWhenConnected = false;
  private pendingCabinet?: { id: string; requestId: number; finish: (accepted: boolean) => void; timer: ReturnType<typeof setTimeout> };
  private capture?: { session: string; pursuitId: string; escorted: boolean };
  status: ConnectionStatus = 'disconnected';
  constructor(private events: {
    npcTime: (simulationAt: number, guestsAt: number) => void;
    guards: (guards: GuardView[]) => void;
    guests: (guests: AmbientGuestView[]) => void;
    cat?: (cat: CatView) => void;
    mira: (mira: MiraView) => void;
    clubCapture?: (decision: ClubCaptureDecision) => void;
    clubEjected?: () => void;
    clubSanctionChanged?: () => void;
    status: (status: ConnectionStatus) => void;
    joined: (roomId: string, sessionId: string, recovering?: boolean) => void;
    players: (players: PlayerView[], selfId: string) => void;
    chat: (message: ChatMessage) => void;
    chatVisit?: (visit: ChatVisit | null) => void;
    snowball?: (event: SnowballFlight) => void;
    firework?: (event: FireworkEvent) => void;
    toiletAct?: (event: ToiletActEvent) => void;
    snowmen?: (snowmen: SnowmanView[]) => void;
    delivery?: (result: ChatResult) => void;
    pvp?:(value:PvpSnapshot)=>void;
    tableLate?:(tables:string[])=>void;
    pvpResult?:(value:{requestId:string;error:string;rejected:boolean})=>void;
    history: (messages: ChatMessage[]) => void;
    casino?: (summary: CasinoSummary) => void;
    notice: (message: string) => void;
    activities: (state: ActivitiesState) => void;
    note: (note: PianoNote) => void;
  }) {}
  /** takeover: the player asked to enter here and to close the place this account holds elsewhere. */
  join(roomId?: string, returningToRoom = false, accountId?: string, takeover = false): Promise<void> {
    if (this.recovery) return this.recovery;
    if (this.joining) return this.joining;
    if (this.room) return Promise.resolve();
    const generation = ++this.generation;
    const joining = this.joinRoom(roomId, returningToRoom, accountId, generation, false, takeover).finally(() => {
      if (this.joining === joining) this.joining = undefined;
    });
    this.joining = joining;
    return joining;
  }
  private async joinRoom(roomId: string | undefined, returningToRoom: boolean, accountId: string | undefined, generation: number, recovering = false, takeover = false) {
    if (!recovering) this.releaseCabinetWhenConnected = false;
    this.activities=undefined;
    this.setStatus(recovering ? 'reconnecting' : 'connecting');
    try {
      const explicitRoom=!!roomId;roomId??=savedRoom(accountId);
      let room: Room<LobbyState> | undefined;
      // A network-error page or direct navigation can discard history.state while the account-bound reservation is still valid.
      // A takeover closes the saved place, so its token has nothing to return to.
      this.toldMoney = undefined; this.hallCounts = false;
      const token = takeover ? undefined : savedSession(accountId, roomId);
      if (token) {
        for(let attempt=0;attempt<5;attempt++){
        const attemptToken=savedSession(accountId,roomId)??token;
        try { room = await this.client.reconnect<LobbyState>(attemptToken);break; }
        catch (error) {
          if (generation !== this.generation) return;
          const code = (error as { code?: number }).code;
          // Only an expired reservation permits a fresh entry.
          if (code !== ErrorCode.MATCHMAKE_INVALID_ROOM_ID && code !== ErrorCode.MATCHMAKE_EXPIRED) throw error;
          // A prior socket can finish dropping or rotate its token while a replacement tab starts.
          if(code===ErrorCode.MATCHMAKE_EXPIRED&&attempt<4){await new Promise(resolve=>setTimeout(resolve,150*(attempt+1)));continue;}
          forgetSession(accountId,roomId,code===ErrorCode.MATCHMAKE_INVALID_ROOM_ID?undefined:attemptToken);
          if(!explicitRoom&&code===ErrorCode.MATCHMAKE_INVALID_ROOM_ID)roomId=undefined;
          break;
        }
        }
      }
      if (generation !== this.generation) { void room?.leave(); return; }
      const recovered = Boolean(room);
      if (!room) {
        const money = cashGamesShown() ? 'cash' : 'play', options = { activityProtocol: 1, money, ...(takeover ? { takeover: true } : {}) };
        this.toldMoney = money;
        try {
          // A new entry into this tab's previous room joins the fullest room instead. Invitations and recovery keep their room.
          const reuseRoom = roomId && !(returningToRoom && !recovering);
          room = reuseRoom ? await this.client.joinById<LobbyState>(roomId!, options) : await this.client.joinOrCreate<LobbyState>('lobby', options);
        } catch (error) {
          if (generation !== this.generation) return;
          // Empty rooms can disappear while this tab reloads. Explicit invitations still show an error.
          if (!returningToRoom || (error as { code?: number }).code !== ErrorCode.MATCHMAKE_INVALID_ROOM_ID) throw error;
          room = await this.client.joinOrCreate<LobbyState>('lobby', options);
        }
      }
      if (generation !== this.generation) { void room.leave(); return; }
      this.room = room;
      rememberSession(room, accountId);
      const current = () => this.room === room && generation === this.generation;
      const onMessage = <T>(type: string, callback: (message: T) => void) => room.onMessage<T>(type, message => {
        if (current()) callback(message);
      });
      // Recover even when the connection drops just after entering the room.
      configureReconnection(room.reconnection);
      let denied = false;
      const captureSession = room.roomId + ':' + room.sessionId;
      if (this.capture?.session !== captureSession) this.capture = undefined;
      onMessage('club-capture', (decision: ClubCaptureDecision) => {
        if (this.capture?.pursuitId === decision.pursuitId) return;
        this.capture = { session: captureSession, pursuitId: decision.pursuitId, escorted: false };
        this.finishElevator(false);
        this.finishPlayerRecovery(false);
        this.cancelCabinetAdmission();
        this.events.clubCapture?.(decision);
      });
      onMessage('club-ejected', (event: { pursuitId: string }) => {
        if (!this.capture || event.pursuitId !== this.capture.pursuitId || this.capture.escorted) return;
        this.capture.escorted = true;
        this.events.clubEjected?.();
      });
      onMessage('club-sanction-changed', () => this.events.clubSanctionChanged?.());
      // Older servers can still emit this packet during a host update.
      onMessage('chat-check', () => {});
      onMessage('chat-result', (result: ChatResult) => {
        if (result && typeof result.id === 'string' && ['queued', 'published', 'rejected', 'cancelled'].includes(result.status)) {
          this.events.delivery?.({ ...result, message: result.message ? translateText(result.message) : undefined });
        }
      });
      onMessage('chat', message => this.events.chat(message as ChatMessage));
      onMessage('snowball', (event: SnowballFlight) => {
        if (event && Number.isFinite(event.sx) && Number.isFinite(event.sy) && Number.isFinite(event.tx) && Number.isFinite(event.ty) && Number.isFinite(event.flightMs) && Array.isArray(event.hits)) this.events.snowball?.(event);
      });
      onMessage('toilet-act', (event: ToiletActEvent) => {
        if (event && (event.kind === 'wash' || event.kind === 'dry') && Number.isInteger(event.sink)) this.events.toiletAct?.(event);
      });
      onMessage('firework', (event: FireworkEvent) => {
        if (event && Number.isFinite(event.x) && Number.isFinite(event.y) && Number.isFinite(event.hue)) this.events.firework?.(event);
      });
      onMessage('chat-visit', (visit: ChatVisit | null) => {
        if (visit === null || (visit && Number.isSafeInteger(visit.id) && visit.id > 0 && isChatLocation(visit.hall))) {
          this.events.chatVisit?.(visit);
        }
      });
      onMessage('history', messages => { if (Array.isArray(messages)) this.events.history(messages as ChatMessage[]); });
      onMessage('casino', (summary: CasinoSummary) => {
        if (summary && Number.isSafeInteger(summary.room) && Number.isSafeInteger(summary.online) && Array.isArray(summary.rooms)
          && summary.rooms.every(item => typeof item?.id === 'string' && Number.isSafeInteger(item.number) && Number.isSafeInteger(item.players))) this.events.casino?.(summary);
      });
      onMessage('notice', message => this.events.notice(translateText(String(message))));
      onMessage('pvp',(value:ClubSnapshot)=>{if(value?.money){this.hallCounts=true;this.tellMoney();}this.events.pvp?.(value);});
      onMessage('table-late',(value:unknown)=>{if(Array.isArray(value)&&value.every(id=>typeof id==='string'))this.events.tableLate?.(value);});
      onMessage('pvp-result',(value:{requestId:string;error:string;rejected:boolean})=>this.events.pvpResult?.(value));
      onMessage('cabinet-play-result', (result: CabinetPlayResult) => {
        const pending = this.pendingCabinet;
        if (!pending || result.requestId !== pending.requestId || result.id !== pending.id) return;
        clearTimeout(pending.timer); this.pendingCabinet = undefined;
        if (!result.accepted && result.reason) this.events.notice(translateText(result.reason));
        pending.finish(result.accepted);
      });
      onMessage('elevator-result', (result: ElevatorResult) => {
        const pending = this.pendingElevator;
        if (!pending || result.requestId !== pending.requestId || result.target !== pending.target) return;
        if (!result.accepted) {
          if (result.reason) this.events.notice(translateText(result.reason));
          this.finishElevator(false);
        } else if (Number.isSafeInteger(result.revision)) {
          pending.revision = result.revision;
          this.confirmElevator();
        }
      });
      onMessage('unstuck-result', (result: PlayerRecoveryResult) => {
        const pending = this.pendingPlayerRecovery;
        if (!pending || result.requestId !== pending.requestId) return;
        if (!result.accepted) {
          if (result.reason) this.events.notice(translateText(result.reason));
          this.finishPlayerRecovery(false);
        } else if (Number.isSafeInteger(result.revision)) {
          pending.revision = result.revision;
          this.confirmPlayerRecovery();
        }
      });
      onMessage('activities', (message:ActivitiesMessage) => {
        // Patches received before the initial snapshot cannot establish a baseline.
        if('patch' in message&&!this.activities)return;
        this.activities=this.activities?mergeActivities(this.activities,message):message as ActivitiesState;
        this.events.activities(this.activities);
      });
      onMessage('piano-note', (note:PianoNote) => {
        // A snapshot can include a short note that never reaches the batched activities patch.
        if(this.activities){
          const next=mergePianoNote(this.activities,note);
          if(next!==this.activities){this.activities=next;this.events.activities(next);}
        }
        this.events.note(note);
      });
      room.onStateChange(state => {
        if (!current()) return;
        this.events.npcTime(state.serverNow, state.guestsAt);
        const players: PlayerView[] = [];
        const serverNow = state.serverNow || Date.now(), localNow = Date.now();
        state.players?.forEach((p, id) => players.push({ id, level: p.level, security: p.security, hall: p.hall as PlayerView['hall'], hallRevision: p.hallRevision, name: p.name, x: p.x, y: p.y, skin: p.skin, appearance: p.appearance, facing: p.facing as PlayerView['facing'], moving: p.moving, connected: p.connected, playing: p.playing, cabinet: p.cabinet, gameReaction: p.gameReaction, gameReactionUntil: p.gameReactionUntil > serverNow ? localNow + p.gameReactionUntil - serverNow : 0, activity: p.activity, ears: p.ears, seat: p.seat, action: p.action as PlayerView['action'], drink: p.drink, actionUntil: p.actionUntil, soberAt: p.soberAt > serverNow ? localNow + p.soberAt - serverNow : 0, inputSeq: p.inputSeq, leapDebt: p.leapDebt ?? 0, leapSerial: p.leapSerial ?? 0, leapKind: p.leapKind ?? '', leapFromX: p.leapFromX ?? 0, leapFromY: p.leapFromY ?? 0, stairStep:p.stairStep ?? 0,stairDirection:p.stairDirection ?? 1, snowballs: p.snowballs ?? 0, snowFight: Boolean(p.snowFight), snowHitUntil: (p.snowHitUntil ?? 0) > serverNow ? localNow + p.snowHitUntil - serverNow : 0, snowRoll: p.snowRoll ?? 0, emote: p.emote ?? '', emoteUntil: (p.emoteUntil ?? 0) > serverNow ? localNow + p.emoteUntil - serverNow : 0 }));
        const self=players.find(p=>p.id===room.sessionId);
        this.revision=self?.hallRevision??0;this.hall=self?.hall;
        const guards: GuardView[] = []; state.guards?.forEach((g, id) => guards.push({id,hall:g.hall as GuardView['hall'],x:g.x,y:g.y,facing:g.facing,phase:g.phase,target:g.target,progress:g.progress,speech:g.speech,routine:g.routine,reply:g.reply}));
        this.events.guards(guards);
        this.events.players(players, room.sessionId);
        this.confirmElevator();
        this.confirmPlayerRecovery();
        const guests:AmbientGuestView[]=[];
        state.guests?.forEach(guest=>guests.push({id:guest.id,name:guest.name,hall:guest.hall as AmbientGuestView['hall'],x:guest.x,y:guest.y,skin:guest.skin,facing:guest.facing as AmbientGuestView['facing'],moving:guest.moving,mood:guest.mood as AmbientGuestView['mood'],drink:guest.drink,seat:guest.seat,destination:guest.destination}));
        this.events.guests(guests);
        const snowmen: SnowmanView[] = []; state.snowmen?.forEach((s, id) => snowmen.push({ id, x: s.x, y: s.y, parts: parseSnowmanParts(s.parts), builder: s.builder, complete: s.complete, meltAt: s.meltAt }));
        this.events.snowmen?.(snowmen);
        if (state.cat) this.events.cat?.({ hall: state.cat.hall as CatView['hall'], x: state.cat.x, y: state.cat.y, facing: state.cat.facing as CatView['facing'], mood: state.cat.mood as CatView['mood'], moving: state.cat.moving, onPillow: state.cat.onPillow, onBar: state.cat.onBar, carriedBy: state.cat.carriedBy, targetId: state.cat.targetId, progress: state.cat.progress, hugCooldown:state.cat.hugCooldown, surfaceId:state.cat.surfaceId, jumpingDown:state.cat.jumpingDown });
        if (state.mira) this.events.mira({ x: state.mira.x, y: state.mira.y, facing: state.mira.facing as MiraView['facing'], action: state.mira.action as MiraView['action'], progress: state.mira.progress });
      });
      room.onDrop(() => { if (current()) this.setStatus('reconnecting'); });
      room.onReconnect(() => { if (!current()) return; queueMicrotask(() => { if (current()) rememberSession(room, accountId); }); this.events.npcTime(0,0);this.activities=undefined; this.setStatus('connected'); room.send('stop'); this.requestChatHistory(); room.send('activities'); });
      room.onLeave(code => {
        if (!current()) return;
        this.lastCloseCode = code;
        if (code === 4000 || code === LOBBY_TAKEN_OVER) forgetSession(accountId, room.roomId, room.reconnectionToken);
        this.room = undefined;
        // The SDK also uses 4003 when reconnection fails. Club sanctions never close the room.
        if (!denied && [1001, 1006, 4001, 4003].includes(code)) {
          this.recoverRoom(room.roomId, accountId);
        } else this.setStatus('disconnected');
      });
      room.onError((code, message) => {
        if (!current()) return;
        if (code === 401 || code === 403) denied = true;
        if (this.status !== 'reconnecting' || denied) this.events.notice(translateText(message || translateText('Ошибка подключения к залу.')));
      });
      if (recovered) { room.send('stop'); if (!recovering) room.send('playing', false); }
      this.events.joined(room.roomId, room.sessionId, recovering);
      this.setStatus('connected');
      this.requestChatHistory();
      room.send('activities');
    } catch (error) {
      if (generation !== this.generation) return;
      if (!recovering) this.setStatus('disconnected');
      throw error;
    }
  }
  private recoverRoom(roomId: string, accountId: string | undefined) {
    const generation = ++this.generation, deadline = Date.now() + LOBBY_RECOVERY_WINDOW_MS;
    let held = 0;
    this.setStatus('reconnecting');
    const recovery = (async () => {
      while (generation === this.generation && Date.now() < deadline) {
        try {
          this.recoveryAttempts++;
          await this.joinRoom(roomId, true, accountId, generation, true);
          return;
        } catch (error) {
          if (generation !== this.generation) return;
          const code = (error as { code?: unknown })?.code;
          if (code === 401 || code === 403) {
            this.events.notice(translateText(error instanceof Error ? error.message : 'Ошибка подключения к залу.'));
            break;
          }
          held = code === LOBBY_PLACE_HELD ? held + 1 : 0;
          if (held >= PLACE_HELD_ATTEMPTS) { this.lastCloseCode = LOBBY_TAKEN_OVER; break; }
        }
        await new Promise<void>(resolve => {
          const cancel = () => { this.recoveryWait = undefined; resolve(); };
          const timer = setTimeout(cancel, Math.min(1000 + Math.random() * 2000, Math.max(0, deadline - Date.now())));
          this.recoveryWait = { timer, cancel };
        });
      }
      if (generation === this.generation) this.setStatus('disconnected');
    })().finally(() => { if (this.recovery === recovery) this.recovery = undefined; });
    this.recovery = recovery;
  }
  /** The balance of the games on this page as the hall was last told; undefined when this page has not said it yet. */
  private toldMoney?: ShownMoney;
  /** This hall has said which balance it counts, so it knows the word below. */
  private hallCounts = false;
  /** The hall takes stakes of the money of the cashier only from a page that shows it. An older hall does not know this word and is never told. */
  tellMoney() {
    const shown = cashGamesShown() ? 'cash' : 'play';
    if (!this.hallCounts || shown === this.toldMoney) return;
    this.toldMoney = shown; this.room?.send('shown-money', shown);
  }
  private setStatus(status: ConnectionStatus) {
    this.status = status;
    if (status !== 'connected') this.finishElevator(false);
    if (status !== 'connected') this.finishPlayerRecovery(false);
    if (status !== 'connected' && this.pendingCabinet) {
      this.releaseCabinetWhenConnected = true;
      this.cancelCabinetAdmission();
    }
    if (status === 'connected' && this.releaseCabinetWhenConnected) this.releaseCabinet();
    this.events.status(status);
  }
  releaseCabinet() {
    this.releaseCabinetWhenConnected = this.status !== 'connected';
    if (!this.releaseCabinetWhenConnected) this.room?.send('playing', false);
  }
  private cancelCabinetAdmission() {
    const pending = this.pendingCabinet;
    if (!pending) return;
    this.pendingCabinet = undefined;
    clearTimeout(pending.timer);
    pending.finish(false);
  }
  private finishPlayerRecovery(accepted: boolean) {
    const pending = this.pendingPlayerRecovery;
    if (!pending) return;
    this.pendingPlayerRecovery = undefined; clearTimeout(pending.timer); pending.finish(accepted);
  }
  private confirmPlayerRecovery() {
    const pending = this.pendingPlayerRecovery;
    if (pending?.revision !== undefined && this.hall === pending.hall && this.revision >= pending.revision) this.finishPlayerRecovery(true);
  }
  recoverPlayer(): Promise<boolean> {
    if (this.status !== 'connected' || !this.room || this.pendingPlayerRecovery) return Promise.resolve(false);
    return new Promise(resolve => {
      const requestId = ++this.recoveryRequest;
      const timer = setTimeout(() => this.finishPlayerRecovery(false), 8000);
      this.pendingPlayerRecovery = { requestId, hall: this.hall, finish: resolve, timer };
      this.send('unstuck', { requestId, revision: this.revision });
    });
  }
  claimCabinet(id: string): Promise<boolean> {
    if (this.status !== 'connected' || !this.room || this.pendingCabinet) return Promise.resolve(false);
    return new Promise(resolve => {
      const requestId = ++this.cabinetRequest;
      const timer = setTimeout(() => {
        this.pendingCabinet = undefined;
        this.releaseCabinet();
        this.events.notice(translateText('Не удалось подтвердить место у игры. Попробуй ещё раз.'));
        resolve(false);
      }, 8000);
      this.pendingCabinet = { id, requestId, finish: resolve, timer };
      this.send('cabinet-play', { id, requestId });
    });
  }
  private finishElevator(accepted: boolean) {
    const pending = this.pendingElevator;
    if (!pending) return;
    this.pendingElevator = undefined;clearTimeout(pending.timer);pending.finish(accepted);
  }
  private confirmElevator() {
    const pending = this.pendingElevator;
    if (pending?.revision !== undefined && this.hall === pending.target && this.revision >= pending.revision) this.finishElevator(true);
  }
  travelByElevator(target: HallId): Promise<boolean> {
    if (this.status !== 'connected' || !this.room || this.pendingElevator) return Promise.resolve(false);
    return new Promise(resolve => {
      const requestId = ++this.elevatorRequest;
      const timer = setTimeout(() => {
        this.events.notice(translateText('Не удалось подтвердить поездку. Проверь подключение и попробуй ещё раз.'));
        this.finishElevator(false);
      }, 8000);
      this.pendingElevator = { target, requestId, finish: resolve, timer };
      this.send('elevator', { target, requestId, revision: this.revision });
    });
  }
  send(type: string, data?: unknown): boolean {
    if (this.status !== 'connected' || !this.room) return false;
    this.room.send(type, type==='inputs'?{revision:this.revision,inputs:data}:type==='target'||type==='move'||type==='stair-window'?{...data as object,revision:this.revision}:data);
    return true;
  }
  /** The last connection ended because this account holds its place elsewhere. */
  get takenOver() { return this.lastCloseCode === LOBBY_TAKEN_OVER; }
  sendChat(request: ChatRequest): boolean { return this.send('chat', request); }
  requestChatHistory(): boolean { return this.send('history', { version: ROOM_CHAT_PROTOCOL }); }
  getState() { return { status: this.status, roomId: this.room?.roomId, selfId: this.room?.sessionId, lastCloseCode: this.lastCloseCode, recoveryAttempts: this.recoveryAttempts }; }
  // Moves to another room by the player's choice. If that room is gone or full, returns to the previous one or the fullest room.
  switchRoom(roomId: string, accountId?: string): Promise<boolean> {
    const previous = this.room;
    if (!previous || this.recovery || this.joining || this.status !== 'connected' || previous.roomId === roomId) return Promise.resolve(false);
    const generation = ++this.generation;
    this.capture = undefined;
    this.room = undefined;
    this.setStatus('connecting');
    forgetSession(accountId, previous.roomId);
    const switching = (async () => {
      await previous.leave(true).catch(() => {});
      if (generation !== this.generation) return false;
      try { await this.joinRoom(roomId, false, accountId, generation); return true; }
      catch {
        if (generation !== this.generation) return false;
        this.events.notice(translateText('Не получилось перейти: в этой комнате уже нет мест.'));
        try { await this.joinRoom(previous.roomId, false, accountId, generation); }
        catch { if (generation === this.generation) await this.joinRoom(undefined, false, accountId, generation); }
        return false;
      }
    })();
    const joining = switching.then(() => undefined);
    this.joining = joining;
    void joining.finally(() => { if (this.joining === joining) this.joining = undefined; });
    return switching;
  }
  leave() {
    this.generation++;
    this.capture = undefined;
    this.joining = undefined;
    this.recovery = undefined;
    if (this.recoveryWait) { clearTimeout(this.recoveryWait.timer); this.recoveryWait.cancel(); }
    forgetSession();
    const room = this.room; this.room = undefined;
    this.setStatus('disconnected');
    void room?.leave();
  }
}
