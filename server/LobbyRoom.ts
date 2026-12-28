import { advanceRoofStairStep,settleRoofStairLanding,nearRoofStairBase, ROOF_STAIR_ROUTE,STREET_ROOF_STAIRS } from '../src/shared/rooftop';
import { LOBBY_PLACE_HELD, LOBBY_PLACE_IN_MATCH, LOBBY_RECONNECT_GRACE_SECONDS, LOBBY_TAKEN_OVER } from '../src/shared/lobbyConnection';
import { CommonCombatWallet } from './commonCombatWallet';
import { assertDuelMoney, duels } from './cash';
import { virtualPvpCommand } from './pvp/virtual-service';
import type { PvpSnapshot } from '../src/shared/pvp';
import type { ShownMoney } from '../src/shared/cashClub';
import { serializeAppearance } from '../src/shared/appearance';
import { generatedAppearance, type CharacterAppearance } from '../src/shared/skinStudio';
import { matchMaker, Room, type Client, type AuthContext, ServerError } from '@colyseus/core';
import { Guards } from './guards';
import { Bartender } from './bartender';
import { AmbientGuests } from './ambientGuests';
import { RoomCat } from './cat';
import { chatSpam } from './chatSpam';
import { chatLanguageWindow } from './chatLanguageWindow';
import { chatQueue } from './chatQueue';
import { chatReceipts, type ChatReceipt } from './chatReceipts';
import { RoomChat, type ChatStamp } from './roomChat';
import { casinoChat, casinoRooms, casinoSummary } from './casinoChat';
import { filterChatLanguage } from '../src/shared/chatConduct';
import { guardBumps } from './guardBumps';
import { blockedByGuard } from '../src/shared/guardCollision';
import type { ClubCaptureDecision, ClubPursuit, ClubSanction, ClubViolation, SecurityDecision } from '../src/shared/security';
import { CASINO_CHAT_INTERVAL_MS, isChatChannel, isChatLocation, isChatProtocol, ROOM_CHAT_PROTOCOL, type ChatChannel, type ChatResult, type ChatVisit } from '../src/shared/chat';
import { randomUUID } from 'node:crypto';
import { accounts, allowedOrigin, type Account } from './accounts';
import { crossOriginEnabled } from './cors';
type RoomAuth = { account: Account; hash: string };
import { LobbyState, Player } from './state';
import { applyMovementInput,movementFacing, type Facing } from '../src/shared/movement';
import { MovementInputs } from './movementInputs';
import { Activities } from './activities';
import type { ActivitiesUpdate } from '../src/shared/activities';
import { PvpRoom } from './pvp/room';
import { isStandingSeat } from '../src/shared/gameTables';
import { cabinetHall, cabinetsInHall, type Cabinet } from '../src/shared/cabinets';
import { cabinetSeat } from '../src/shared/cabinetSeating';
import { playerRecoveryPoint } from '../src/shared/playerRecovery';
import { findPath, walkable, type Point } from '../src/game/navigation';
import { PLAYER_SPEED, PLAYER_SPRINT_SPEED, ROOM_CAPACITY, ROOM_OVERFLOW_CAPACITY, hallObstacles, hallLinkAt, stairWindowLink, playerHallArrival, inHallDoor, isCasinoFloor, SEATS, DRINKS, atBar, type ChatMessage, type HallId } from '../src/shared/world';
import { canTravelByElevator, elevatorDock } from '../src/shared/elevator';
import { intoxicatedMovement } from '../src/shared/intoxication';
import type { DrinkingState } from './intoxicationStore';
import { STREET } from '../src/shared/street';
import { atStreetKiosk, KIOSK_DRINK_IDS } from '../src/shared/streetPlay';
import { StreetSnow } from './streetSnow';
import { dropUnconfirmed } from './socketGuard';
import { EMOTE_COOLDOWN_MS, emoteDuration, isEmote } from '../src/shared/emotes';
import { DRYER_COOLDOWN_MS, TOILET_LINES, WASH_COOLDOWN_MS, WASH_SOBER_MS, nearDryer, nearSink, type ToiletActEvent } from '../src/shared/toiletPlay';

type Control = { dx: number; dy: number; at: number; path: Point[]; lastTarget: number; chatRevision: number; chatVersion?: number; inputs: MovementInputs; predicted: boolean; afterMovement?: () => void };
const CHAT_REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type ProfileRevision = { name: number; skin: number; appearance: number };
type DisguiseCheck = { usable?: boolean };
type Access = { active: boolean; drinking: DrinkingState; revision: number; profileRevision: ProfileRevision; pendingDrink: boolean; pendingEject: boolean;
  sanction?: ClubSanction | null; sanctionRevision?: number; closedSanctions?: Set<string>; capture?: ClubCaptureDecision; resumeHall?: string;
  equippedSkinId?: string; disguises?: Map<string, DisguiseCheck>; disguiseOfferVisit?: number };
const DISGUISE_CACHE_LIMIT = 200;
/** A phone that lost its network never answers the close, so its socket is cut after this long. */
const TAKEOVER_CLOSE_MS = 1000;
const TAKEOVER_WAIT_MS = 4000;
const pendingDrinks = new Set<string>();
const pendingChatDiscipline = new Set<string>();
const CHAT_REJECTIONS = {
  spam: 'Сообщение отклонено за спам.',
  profanity: 'Сообщение отклонено из-за избытка грубых слов.',
};
const CABINET_REACTION_MS = 2400;
const CABINET_REACTION_INTERVAL_MS = 450;
const CABINET_PLAY_DISTANCE = 90;
export class LobbyRoom extends Room<{ state: LobbyState }> {
  state = new LobbyState();
  private snow = new StreetSnow(this.state, event => this.sendToHall(event.hall, 'snowball', event), event => this.sendToHall('roof', 'firework', event));
  private washedAt = new Map<string, number>();
  private emotedAt = new Map<string, number>();
  private driedAt = new Map<string, number>();
  private sendToHall(hall: string, type: string, value: unknown) {
    for (const client of this.clients) { const p = this.state.players.get(client.sessionId); if (p?.connected && p.hall === hall) client.send(type, value); }
  }
  maxClients = ROOM_OVERFLOW_CAPACITY;
  private roomNumber = 0;
  private listedOpen?: number;
  private stopCasino?: () => void;
  maxMessagesPerSecond = 80;
  private activities = new Activities(id => this.state.players.get(id), id => this.stop(id), (type,value,hall) => this.broadcastActivity(type,value,hall), (id,text) => this.clients.find(c=>c.sessionId===id)?.send('notice',text),undefined,{escrow:new CommonCombatWallet(accounts.combat,id=>this.allowDuelMoney(id)),account:id=>this.playerAccounts.get(id),name:id=>this.state.players.get(id)?.name??'Игрок'},id=>!this.state.players.get(id)?.security&&this.wagerPresent(id),
    (id,type,value)=>this.sendActivity(id,type,value));
  private pvp=new PvpRoom({roomId:()=>this.roomId,activities:this.activities,allowMoney:id=>this.allowDuelMoney(id),
    people:()=>[...this.state.players].flatMap(([sessionId,p])=>{
      const accountId=this.playerAccounts.get(sessionId);
      return accountId?[{sessionId,accountId,name:p.name,hall:p.hall,x:p.x,y:p.y,connected:this.wagerPresent(sessionId),
        available:!p.security&&!p.playing&&!p.activity&&p.action!=='drink',busy:p.playing||!!p.activity,seat:p.seat}]:[];
    }),
    seat:(id,seat)=>this.sitAtTable(id,seat),stand:id=>this.stand(id),
    send:(id,type,value)=>this.clients.find(c=>c.sessionId===id)?.send(type,type==='pvp'?duels.shown(this.playerAccounts.get(id),value as PvpSnapshot):value)},virtualPvpCommand(accounts.pvp,{dropChanged:roomId=>duels.dropChanged(roomId),
      command:(actor,value,now,tables)=>duels.command(actor,value,now,tables,this.shownTo(actor.accountId))}));
  /** The balance a player's page shows, told by the page itself at its entry and after each change; without a word it is the test balance. */
  private shownMoney = new Map<string, ShownMoney>();
  private allowDuelMoney(accountId: string) {
    return assertDuelMoney(accountId, this.shownTo(accountId));
  }
  private shownTo(accountId: string): ShownMoney {
    const session = [...this.playerAccounts].find(([, account]) => account === accountId)?.[0];
    return session !== undefined && this.shownMoney.get(session) || 'play';
  }
  /** Who was ready for a fight on the other balance confirms the stake again: it is other money now. */
  private changeShownMoney(id: string, money: ShownMoney) {
    const changed = (this.shownMoney.get(id) ?? 'play') !== money, fight = this.activities.combat?.state;
    this.shownMoney.set(id, money);
    if (!changed || fight?.phase !== 'waiting' || !fight.ready.includes(id)) return;
    // Choosing the stake takes the readiness back, also when it is the same one.
    this.activities.handle(id, { type: 'combat-stake', match: fight.id, stake: fight.stake });
    this.clients.find(c => c.sessionId === id)?.send('notice', 'Баланс для игр сменился. Проверь ставку и подтверди готовность ещё раз.');
  }
  private guards = new Guards(this.state, (id, decision) => {
    if (decision.kind === 'ejecting') this.finishEscort(id);
  },Math.random,id=>{
    const client=this.clients.find(c=>c.sessionId===id);if(!client)return 0;
    const account=(client.auth as RoomAuth).account.id,count=guardBumps.record(account);
    if(count>=10)void this.ejectForCollision(client);
    return count;
  }, {
    marked: id => {
      const access = this.access.get(id), sanction = access?.sanction;
      if (!access?.active || this.hasPendingOrUsableDisguise(access)) return;
      if (sanction && sanction.until > Date.now()) return { id: randomUUID(), sanctionId: sanction.id, until: sanction.until };
    },
    capture: (id, pursuit) => this.confirmCapture(id, pursuit),
    disguised: id => {
      const access = this.access.get(id), check = access?.equippedSkinId && access.disguises?.get(access.equippedSkinId);
      return !!access?.active && !!access.sanction && access.sanction.until > Date.now() && !!check && check.usable === true;
    },
  });
  private dispatchViolation(client: Client, player: Player, pursuit: ClubPursuit, reason: ClubViolation) {
    const access = this.access.get(client.sessionId);
    if (!access?.active || player.security || !isChatLocation(player.hall)) return;
    if (!this.guards.pursue(client.sessionId, pursuit)) return;
    const announcement = reason === 'collision' ? ', десять толчков охранника. Охрана на подходе.'
      : reason === 'profanity' ? ', слишком много грубых слов в чате. Охрана на подходе.'
      : ', спам в чате. Охрана на подходе.';
    this.publish(this.roomChat.stamp(player.hall), {
      id: randomUUID(), senderId: 'security', name: 'ОХРАНА', time: Date.now(), text: player.name + announcement,
    });
  }
  private async confirmCapture(id: string, pursuit: ClubPursuit): Promise<SecurityDecision | null> {
    const client = this.clients.find(c => c.sessionId === id);
    const access = this.access.get(id), player = this.state.players.get(id);
    if (!client || !access?.active || !player?.connected) return null;
    const accountId = (client.auth as RoomAuth).account.id;
    const { outcome, replayed } = await accounts.clubSanctions.recordCapture(accountId, { sanctionId: pursuit.sanctionId, pursuitId: pursuit.id });
    if (this.disposed || this.state.players.get(id) !== player || this.access.get(id) !== access) return null;
    if (!outcome) {
      if (access.sanction?.id === pursuit.sanctionId) {
        this.closeSanction(client, access, pursuit.sanctionId);
        if (player.connected) client.send('club-sanction-changed', {});
      }
      return null;
    }
    if (replayed) return null;
    accounts.events.emit('club-sanction', accountId, outcome.sanction);
    const decision: ClubCaptureDecision = { kind: 'ejecting', until: outcome.sanction.until, reason: pursuit.reason, pursuitId: pursuit.id };
    access.capture = decision;
    if (this.hasRecoverableActivity(id)) access.resumeHall = player.hall;
    this.pvp.dropped(id);
    const position = { x: player.x, y: player.y, facing: player.facing };
    const control = this.controls.get(id); if (control) control.chatRevision++;
    this.cancelChat(client);
    if (player.connected) this.activities.disconnect(id);
    this.cat.handle(id, 'release');
    this.releaseCabinet(id);
    player.activity = '';
    this.stand(id);
    this.stop(id);
    Object.assign(player, position, { playing: false });
    if (player.connected) this.clients.find(c => c.sessionId === id)?.send('club-capture', decision);
    return decision;
  }
  private hasRecoverableActivity(id: string): boolean {
    return this.pvp.locked(id) || this.pvp.pending(id) || this.activities.combat?.state.players.includes(id) === true;
  }
  private wagerPresent(id: string): boolean {
    const player = this.state.players.get(id), access = this.access.get(id);
    return !!player?.connected && !access?.capture && !(access?.resumeHall && this.hasRecoverableActivity(id));
  }
  private finishEscort(id: string) {
    const player = this.state.players.get(id);
    if (!player) return;
    this.stop(id);
    Object.assign(player, STREET.spawn, { hall: 'street', facing: 'down', stairStep: 0, stairDirection: 1, security: '' });
    player.hallRevision++;player.leapDebt=0;
    this.updateChatVisit(id, player.hall);
    const capture = this.access.get(id)?.capture;
    if (player.connected && capture) this.clients.find(c => c.sessionId === id)?.send('club-ejected', { pursuitId: capture.pursuitId });
  }
  private controls = new Map<string, Control>();
  private chatResults = new Map<Control, Map<string, ChatResult>>();
  private cabinetReactionAt = new Map<string, number>();
  private activityProtocols = new Set<string>();
  private access = new Map<string, Access>();
  /** Shared by all rooms, so that two entries of one account cannot pass each other. */
  private static joiningAccounts = new Set<string>();
  private playerAccounts = new Map<string, string>();
  /** Every open room of this process: an account may hold its place in another one. */
  private static open = new Set<LobbyRoom>();
  /** Places kept for dropped connections. Rejecting one frees the place at once. */
  private keptPlaces = new Map<string, ReturnType<LobbyRoom['allowReconnection']>>();
  private placeFreed = new Map<string, () => void>();
  private refreshingAccess = false;
  private disposed = false;
  private bartender = new Bartender(this.state);
  private guests=new AmbientGuests(this.state);
  private cat=new RoomCat(this.state);
  private readonly roomChat = new RoomChat();
  private nextSpawn = 0;
  private logoutListener = (hash: string) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.hash === hash) {
      this.closeAccess(client, 4001);
    }
  };
  private closeAccess(client: Client, code: number) {
    const access = this.access.get(client.sessionId);
    if (access) { access.active = false; access.revision++; }
    this.cancelChat(client);
    const player = this.state.players.get(client.sessionId); if (player) player.connected = false;
    this.releaseCabinet(client.sessionId); this.stop(client.sessionId); client.leave(code);
  }
  private inMatch(id: string): boolean {
    const combat = this.activities.combat?.state;
    return this.pvp.locked(id) || this.pvp.pending(id)
      || !!combat?.players.includes(id) && combat.phase !== 'waiting' && combat.phase !== 'finished';
  }
  private async freePlace(id: string) {
    const freed = new Promise<void>(resolve => this.placeFreed.set(id, resolve));
    const client = this.clients.find(c => c.sessionId === id);
    const timers: ReturnType<typeof setTimeout>[] = [];
    try {
      if (client) {
        this.closeAccess(client, LOBBY_TAKEN_OVER);
        timers.push(setTimeout(() => (client.ref as { terminate?: () => void } | undefined)?.terminate?.(), TAKEOVER_CLOSE_MS));
      } else {
        const access = this.access.get(id); if (access) access.active = false;
        this.keptPlaces.get(id)?.reject?.(false);
      }
      await Promise.race([freed, new Promise<void>(resolve => timers.push(setTimeout(resolve, TAKEOVER_WAIT_MS)))]);
    } finally { timers.forEach(clearTimeout); this.placeFreed.delete(id); }
  }
  /** The same account asked to enter here instead: its earlier places close, unless a match would be broken. */
  private static async takeOver(accountId: string) {
    const held = [...LobbyRoom.open].flatMap(room => [...room.playerAccounts].filter(([, account]) => account === accountId).map(([id]) => ({ room, id })));
    if (held.some(({ room, id }) => room.inMatch(id))) {
      throw new ServerError(LOBBY_PLACE_IN_MATCH, 'Сейчас идёт партия. Закончи её там, где она открыта. Если связь там пропала, попробуй через минуту.');
    }
    await Promise.all(held.map(({ room, id }) => room.freePlace(id)));
  }
  private drinkingListener = (id: string, state: DrinkingState) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.account.id === id) {
      const access = this.access.get(client.sessionId); if (access) { access.drinking = state; access.revision++; }
      const player = this.state.players.get(client.sessionId);
      if (player) player.soberAt = state.soberAt;
    }
  };
  private nameListener = (id: string, name: string) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.account.id === id) {
      const access = this.access.get(client.sessionId); if (access) access.profileRevision.name++;
      (client.auth as RoomAuth).account.name = name;
      const player = this.state.players.get(client.sessionId); if (player) player.name = name;
    }
  };
  private levelListener = (accountId: string, level: number) => {
    for (const [id, account] of this.playerAccounts) {
      const player = this.state.players.get(id);
      if (account === accountId && player && player.level < level) player.level = level;
    }
  };
  private skinListener = (id: string, skin: number) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.account.id === id) {
      const access = this.access.get(client.sessionId); if (access) access.profileRevision.skin++;
      (client.auth as RoomAuth).account.skin = skin;
      const player = this.state.players.get(client.sessionId); if (player) player.skin = skin;
    }
  };
  private appearanceListener = (id: string, appearance: CharacterAppearance | null) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.account.id === id) {
      const access = this.access.get(client.sessionId), auth = client.auth as RoomAuth;
      if (access) access.profileRevision.appearance++;
      auth.account.appearance = appearance;
      const player = this.state.players.get(client.sessionId); if (player) player.appearance = serializeAppearance(appearance);
      if (access) {
        access.equippedSkinId = generatedAppearance(appearance)?.skinId;
        void this.refreshDisguise(client, access);
      }
    }
  };
  private sanctionListener = (accountId: string, sanction: ClubSanction, revealedSkinId?: string) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.account.id === accountId) {
      this.applySanction(client, sanction, revealedSkinId);
    }
  };
  private finePaidListener = (accountId: string, sanctionId: string) => {
    for (const client of this.clients) if ((client.auth as RoomAuth)?.account.id === accountId) {
      const access = this.access.get(client.sessionId);
      if (!access?.active || access.closedSanctions?.has(sanctionId)) continue;
      this.closeSanction(client, access, sanctionId);
      client.send('club-sanction-changed', {});
    }
  };
  private closeSanction(client: Client, access: Access, sanctionId: string) {
    const closed = access.closedSanctions ??= new Set();
    closed.add(sanctionId);
    if (closed.size > 32) closed.delete(closed.values().next().value!);
    if (access.sanction?.id === sanctionId) {
      access.sanctionRevision = (access.sanctionRevision ?? 0) + 1;
      access.sanction = null;
    }
    this.guards.cancelPursuit(client.sessionId, sanctionId);
  }
  private applySanction(client: Client, sanction: ClubSanction, revealedSkinId?: string) {
    const access = this.access.get(client.sessionId);
    if (!access?.active) return;
    const previous = access.sanction;
    const newEpisode = !access.closedSanctions?.has(sanction.id) && previous?.id !== sanction.id;
    access.sanctionRevision = (access.sanctionRevision ?? 0) + 1;
    if (newEpisode || (previous?.id === sanction.id && previous.revision < sanction.revision)) {
      access.sanction = sanction;
      client.send('club-sanction-changed', {});
    }
    if (revealedSkinId) {
      this.cacheDisguise(access, revealedSkinId, { usable: false });
      client.send('notice', 'Охрана раскрыла маскировку. Образ остался в гардеробе.');
    }
    if (newEpisode) void this.refreshDisguise(client, access);
    else this.offerDisguise(client.sessionId);
  }
  private cacheDisguise(access: Access, skinId: string, check: DisguiseCheck) {
    const cache = access.disguises ??= new Map();
    cache.delete(skinId);
    cache.set(skinId, check);
    if (cache.size > DISGUISE_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  }
  private hasPendingOrUsableDisguise(access: Access): boolean {
    const check = access.equippedSkinId && access.disguises?.get(access.equippedSkinId);
    return !!check && check.usable !== false;
  }
  private async refreshDisguise(client: Client, access: Access) {
    const skinId = access.equippedSkinId;
    if (skinId && access.sanction && access.sanction.until > Date.now() && !access.disguises?.has(skinId)) {
      // Hold fresh patrol recognition while checking this particular outfit. Re-equipping it shares the check.
      const check: DisguiseCheck = {};
      this.cacheDisguise(access, skinId, check);
      try { check.usable = await accounts.clubSanctions.isUsableDisguise((client.auth as RoomAuth).account.id, skinId); }
      catch { check.usable = false; console.error('Room disguise refresh failed'); }
      // A committed exposure or a newer authoritative snapshot can replace this check while it runs.
      if (this.disposed || this.access.get(client.sessionId) !== access || access.disguises?.get(skinId) !== check) return;
    }
    this.offerDisguise(client.sessionId);
  }
  private offerDisguise(sessionId: string) {
    const access = this.access.get(sessionId), visit = this.roomChat.visit(sessionId);
    if (!access?.active || !access.sanction || access.sanction.until <= Date.now() || this.hasPendingOrUsableDisguise(access)
      || visit?.hall !== 'toilet' || access.disguiseOfferVisit === visit.id) return;
    const client = this.clients.find(other => other.sessionId === sessionId);
    if (!client || !this.state.players.get(sessionId)?.connected) return;
    access.disguiseOfferVisit = visit.id;
    client.send('notice', 'Жора: Охрана тебя ищет? Могу подобрать маскировку.');
  }
  onCreate() {
    LobbyRoom.open.add(this);
    this.state.serverNow = Date.now();
    this.roomNumber = casinoChat.claimNumber();
    this.syncListing();
    // The shared feed must survive disposal of the first room and its subscriptions.
    casinoChat.connect(matchMaker.presence);
    this.stopCasino = casinoChat.listen(message => this.deliverCasino(message));
    this.clock.setInterval(() => { void this.sendCasinoSummary(); }, 5000);
    accounts.events.on('logout', this.logoutListener);
    accounts.events.on('name', this.nameListener);
    accounts.events.on('skin', this.skinListener);
    accounts.events.on('appearance', this.appearanceListener);
    accounts.events.on('club-sanction', this.sanctionListener);
    accounts.events.on('club-fine-paid', this.finePaidListener);
    accounts.events.on('drinking', this.drinkingListener);
    accounts.events.on('progression-level', this.levelListener);
    this.clock.setInterval(() => { void this.refreshAccess().catch(() => console.error('Room access refresh failed')); }, 60000);
    this.clock.setInterval(()=>this.pvp.tick(),1000);
    this.clock.setInterval(() => dropUnconfirmed([...this.clients]), 1000);
    this.setPatchRate(50);
    let hallElapsed=0;
    this.setSimulationInterval(delta => {
      this.state.serverNow = Date.now();
      const dt=Math.min(delta,100)/1000;
      this.activities.tick(dt);this.guards.tick(dt);this.bartender.tick(dt);this.guests.tick(dt);this.cat.tick(dt);this.snow.tick();hallElapsed+=dt;
      while(hallElapsed>=.05){this.tick(.05);hallElapsed-=.05;}
    }, 1000/60);
    const movementActions = new Set(['move', 'target', 'stop', 'playing', 'cabinet-play', 'stand', 'sit', 'drink', 'activity', 'cat', 'elevator','stair-window','snow-pick','snow-roll','snow-drop','firework','wash','dry']);
    const hugBlockedActions = new Set([...movementActions,'inputs','cabinet-reaction']);
    const listen = (type: string, handler: (client: Client, value: any) => void | Promise<void>) => this.onMessage(type, (client, value) => {
      const apply = () => {
        const p = this.state.players.get(client.sessionId);
        if (!p?.connected || p.security || !this.accessAllowed(client)) return;
        if (this.cat.isHugging(client.sessionId) && hugBlockedActions.has(type) && type!=='cat' && type!=='stop') {
          if(type==='cabinet-play') {
            const request=value as {id?:unknown;requestId?:unknown};
            if(typeof request?.id==='string'&&request.id.length<=100&&Number.isSafeInteger(request.requestId)&&(request.requestId as number)>=0)
              client.send('cabinet-play-result',{id:request.id,requestId:request.requestId,accepted:false,reason:'Сначала отпусти Кошку.'});
          }
          if(type==='elevator')client.send('elevator-result',{requestId:value?.requestId,target:value?.target,accepted:false,reason:'Сначала отпусти Кошку.'});
          return;
        }
        const result = handler(client, value);
        if (result) return result.catch(() => client.send('notice', 'Не удалось подтвердить действие. Попробуй ещё раз.'));
      };
      const control = this.controls.get(client.sessionId);
      // UI actions must start at the end of already accepted movement, not discard it.
      if (movementActions.has(type) && control?.inputs.pendingCount) control.afterMovement = () => { void apply(); };
      else return apply();
    });
    listen('mira-attention',(client,value:unknown)=>this.bartender.attend(client.sessionId,value));
    listen('activity', (client,value:unknown)=>{
      const chosen = value as { type?: unknown; stake?: unknown } | null;
      const refusal = chosen?.type === 'combat-stake' ? duels.tooDear(this.playerAccounts.get(client.sessionId) ?? '', chosen.stake) : undefined;
      if (refusal) { client.send('notice', refusal); client.send('activities', this.activities.snapshot(client.sessionId)); return; }
      this.activities.handle(client.sessionId,value);
    });
    listen('shown-money', (client, value: unknown) => { if (value === 'cash' || value === 'play') this.changeShownMoney(client.sessionId, value); });
    listen('pvp',async(client,value:unknown)=>{await this.pvp.command(client.sessionId,value);});
    listen('cat', (client, value: unknown) => {
      const message = this.cat.handle(client.sessionId, value);
      if(this.cat.isHugging(client.sessionId)) {
        this.stop(client.sessionId);
        const player=this.state.players.get(client.sessionId);if(player)player.facing='down';
      }
      if (message) client.send('notice', message);
    });
    this.onMessage('activities', client=>client.send('activities',this.activities.snapshot(client.sessionId)));
    listen('inputs', (client, data: unknown) => {
      const p = this.state.players.get(client.sessionId), c = this.controls.get(client.sessionId);
      if (!p || !c || !p.connected || p.playing) return;
      const packet=data as {revision?:number;inputs?:unknown};
      if(!packet||packet.revision!==p.hallRevision)return;
      if (c.inputs.accept(p, packet.inputs,Date.now(),[...this.state.guards.values()],()=>this.guards.contact(client.sessionId))) {
        p.inputSeq = c.inputs.sequence;
        if (p.security) return;
        c.afterMovement = undefined;
        c.predicted = true; c.path = []; c.dx = c.dy = 0; c.at = Date.now();
        this.enterDoor(client.sessionId);
      }
    });
    listen('move', (client, data: unknown) => {
      const control = this.controls.get(client.sessionId);
      if (!control || (data as {revision?:number})?.revision!==this.state.players.get(client.sessionId)?.hallRevision || this.state.players.get(client.sessionId)?.playing || !data || typeof data !== 'object') return;
      const { x, y } = data as { x?: unknown; y?: unknown };
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;
      this.stop(client.sessionId);
      if (x || y) this.stand(client.sessionId);
      control.predicted = false;
      control.dx = Math.max(-1, Math.min(1, x)); control.dy = Math.max(-1, Math.min(1, y));
      control.at = Date.now(); control.path = [];
    });
    listen('target', (client, data: unknown) => {
      const p = this.state.players.get(client.sessionId), control = this.controls.get(client.sessionId);
      if (!p || (data as {revision?:number})?.revision!==p.hallRevision || !control || !data || typeof data !== 'object' || p.playing || Date.now() - control.lastTarget < 150) return;
      const { x, y } = data as { x?: unknown; y?: unknown };
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;
      if(p.hall==='street'&&p.stairStep>0){this.stop(client.sessionId);return;}
      this.stop(client.sessionId);
      this.stand(client.sessionId);
      control.predicted = false;
      control.lastTarget = Date.now(); control.dx = control.dy = 0;
      control.path = findPath(p, { x, y }, hallObstacles(p.hall));
    });
    listen('stop', client => this.stop(client.sessionId));
    listen('stair-window',(client,value:unknown)=>{
      const p=this.state.players.get(client.sessionId),c=this.controls.get(client.sessionId);
      if(!p||!c||(value as {revision?:number})?.revision!==p.hallRevision||p.playing||p.seat||p.action==='drink')return;
      const link=stairWindowLink(p);if(!link)return;
      this.activities.leave(client.sessionId);this.releaseCabinet(client.sessionId);this.stop(client.sessionId);this.stand(client.sessionId);
      const arrival=playerHallArrival(p.hall,link);p.hall=link.target;p.hallRevision++;p.leapDebt=0;Object.assign(p,arrival);c.lastTarget=0;
      this.updateChatVisit(client.sessionId, p.hall);
      client.send('activities',this.activities.snapshot(client.sessionId));
    });
    // Recovery bypasses queued movement, but never an access restriction or a live shared game.
    this.onMessage('unstuck', (client, value: unknown) => {
      const request = value as { requestId?: number; revision?: number };
      if (!request || !Number.isSafeInteger(request.requestId) || request.requestId! < 0) return;
      const p = this.state.players.get(client.sessionId);
      let reason: string | undefined;
      if (!p?.connected || !this.accessAllowed(client) || p.security) reason = 'Сейчас возврат недоступен. Проверь подключение и дождись окончания текущего действия.';
      else if (request.revision !== p.hallRevision) reason = 'Положение персонажа изменилось. Попробуй ещё раз.';
      else if (p.activity) reason = 'Сначала выйди из совместной игры через её меню.';
      else if (this.access.get(client.sessionId)?.pendingDrink) reason = 'Дождись завершения заказа и попробуй ещё раз.';
      else if (!this.recoverPlayer(client.sessionId)) reason = 'Не удалось найти свободное место у входа. Попробуй ещё раз.';
      client.send('unstuck-result', { requestId: request.requestId, accepted: !reason, ...(reason ? { reason } : { revision: p!.hallRevision }) });
    });
    listen('elevator', (client, value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const { target, requestId, revision } = value as { target?: unknown; requestId?: unknown; revision?: unknown };
      if (!Number.isSafeInteger(requestId) || (requestId as number) < 0) return;
      const p = this.state.players.get(client.sessionId), control = this.controls.get(client.sessionId);
      if (!p || !control || revision !== p.hallRevision || !canTravelByElevator(p, target)) {
        client.send('elevator-result', { requestId, target, accepted: false, reason: 'Подойди к лифту и заверши текущее занятие.' });
        return;
      }
      this.activities.leave(client.sessionId); this.releaseCabinet(client.sessionId); this.stop(client.sessionId);
      const dock = elevatorDock(target);
      p.hall = target; p.hallRevision++;p.leapDebt=0; p.x = dock.arrival.x; p.y = dock.arrival.y; p.facing = dock.facing;
      this.updateChatVisit(client.sessionId, p.hall);
      control.lastTarget = 0;
      client.send('elevator-result', { requestId, target, accepted: true, revision: p.hallRevision });
      client.send('activities', this.activities.snapshot(client.sessionId));
    });
    listen('playing', (client, value: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || p.activity || typeof value !== 'boolean') return;
      if (value) {
        const cabinet = p.cabinet ? cabinetsInHall(p.hall).find(c => c.id === p.cabinet)
          : cabinetsInHall(p.hall).filter(c => c.playable).sort((a, b) => this.cabinetDistance(p, a) - this.cabinetDistance(p, b))[0];
        if (!cabinet) return;
        const reason = this.claimCabinet(client.sessionId, cabinet.id);
        if (reason) client.send('notice', reason);
      } else {
        this.releaseCabinet(client.sessionId); p.playing = false; this.stop(client.sessionId);
      }
    });
    listen('cabinet-play', (client, value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const { id, requestId } = value as { id?: unknown; requestId?: unknown };
      if (typeof id !== 'string' || id.length > 100 || !Number.isSafeInteger(requestId) || (requestId as number) < 0) return;
      const reason = this.claimCabinet(client.sessionId, id);
      client.send('cabinet-play-result', { id, requestId, accepted: !reason, ...(reason ? { reason } : {}) });
    });
    listen('cabinet-reaction', (client, value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const { id, reaction } = value as { id?: unknown; reaction?: unknown };
      const p = this.state.players.get(client.sessionId), now = Date.now();
      if (!p?.playing || !p.cabinet || id !== p.cabinet || (reaction !== 'win' && reaction !== 'lose')) return;
      const last = this.cabinetReactionAt.get(client.sessionId);
      if (last !== undefined && now - last < CABINET_REACTION_INTERVAL_MS) return;
      this.cabinetReactionAt.set(client.sessionId, now);
      p.gameReaction = reaction; p.gameReactionUntil = now + CABINET_REACTION_MS;
    });
    listen('stand', client => this.stand(client.sessionId));
    const snowNotice = (client: Client, message: string | void) => { if (message) client.send('notice', message); };
    listen('snow-fight', (client, value: unknown) => { const p = this.state.players.get(client.sessionId); if (p) this.snow.fight(p, value); });
    listen('snow-pick', client => { const p = this.state.players.get(client.sessionId); if (p) snowNotice(client, this.snow.pick(client.sessionId, p)); });
    listen('snow-throw', (client, value: unknown) => { const p = this.state.players.get(client.sessionId); if (p) this.snow.throw(client.sessionId, p, value); });
    listen('snow-roll', client => { const p = this.state.players.get(client.sessionId); if (p) { this.stop(client.sessionId); snowNotice(client, this.snow.roll(client.sessionId, p)); } });
    listen('firework', client => { const p = this.state.players.get(client.sessionId); if (!p) return; const result = this.snow.firework(client.sessionId, p); if (typeof result === 'string') client.send('notice', result); });
    listen('emote', (client, id: unknown) => {
      const p = this.state.players.get(client.sessionId), now = Date.now();
      if (!p || !isEmote(id) || p.playing || (p.hall === 'street' && p.stairStep) || now < (this.emotedAt.get(client.sessionId) ?? -Infinity) + EMOTE_COOLDOWN_MS) return;
      this.emotedAt.set(client.sessionId, now);
      p.emote = id; p.emoteUntil = now + emoteDuration(id);
    });
    listen('dry', client => {
      const p = this.state.players.get(client.sessionId), now = Date.now();
      if (!p || p.seat || p.playing || p.action === 'drink' || !nearDryer(p) || now < (this.driedAt.get(client.sessionId) ?? -Infinity) + DRYER_COOLDOWN_MS) return;
      this.driedAt.set(client.sessionId, now);
      this.sendToHall('toilet', 'toilet-act', { kind: 'dry', sink: -1, by: client.sessionId } satisfies ToiletActEvent);
    });
    listen('wash', async client => {
      const p = this.state.players.get(client.sessionId), now = Date.now(), sink = p ? nearSink(p) : -1;
      if (!p || sink < 0 || p.seat || p.playing || p.action === 'drink') return;
      if (now < (this.washedAt.get(client.sessionId) ?? -Infinity) + WASH_COOLDOWN_MS) { client.send('notice', TOILET_LINES.wait); return; }
      this.washedAt.set(client.sessionId, now);
      this.stop(client.sessionId); p.facing = 'up';
      this.sendToHall('toilet', 'toilet-act', { kind: 'wash', sink, by: client.sessionId } satisfies ToiletActEvent);
      const accountId = (client.auth as RoomAuth).account.id, before = p.soberAt > now;
      const drinking = await accounts.drinking.sober(accountId, WASH_SOBER_MS, now);
      if (this.state.players.get(client.sessionId) === p) { p.soberAt = drinking.soberAt; const access = this.access.get(client.sessionId); if (access) access.drinking = drinking; }
      client.send('notice', before ? TOILET_LINES.washed : TOILET_LINES.fresh);
    });
    listen('snow-drop', client => { const p = this.state.players.get(client.sessionId); if (p) { this.stop(client.sessionId); snowNotice(client, this.snow.drop(client.sessionId, p)); } });
    listen('sit', (client, id: unknown) => {
      const p = this.state.players.get(client.sessionId), seat = SEATS.find(s => s.id === id);
      if (!p || !seat || seat.kind === 'table' || p.hall!==(seat.hall??'arcade') || p.playing || p.action === 'drink') return;
      if (Math.hypot(p.x-seat.entry.x,p.y-seat.entry.y)>60) return;
      if ([...this.state.players.values()].some(other => other !== p && other.seat === id)) { client.send('notice','Это место уже занято. Выбери соседнее.'); return; }
      this.stop(client.sessionId); p.seat = seat.id; p.action = 'sit'; p.x = seat.x; p.y = seat.y; p.facing = seat.facing;
    });
    listen('drink', async (client, id: unknown) => {
      const p = this.state.players.get(client.sessionId), control = this.controls.get(client.sessionId), access = this.access.get(client.sessionId);
      if (!p || !control || !access || access.pendingDrink || !this.canDrink(p, id)) return;
      const accountId = (client.auth as RoomAuth).account.id, chatRevision = control.chatRevision, hallRevision = p.hallRevision;
      if (pendingDrinks.has(accountId) || Date.now() < access.drinking.lastDrinkAt + 3200) return;
      pendingDrinks.add(accountId); access.pendingDrink = true;
      const valid = () => !this.cat.isHugging(client.sessionId) && this.currentAction(client, p, control, chatRevision, hallRevision) && this.canDrink(p, id);
      try {
        const active = await accounts.active((client.auth as RoomAuth).hash);
        if (!active) { this.logoutListener((client.auth as RoomAuth).hash); return; }
        if (!valid()) return;
        const current = await accounts.drinking.read(accountId);
        if (!valid() || Date.now() < current.lastDrinkAt + 3200) return;
        // Reserve the command, then publish sip and dose together after persistence.
        this.stop(client.sessionId);
        const drinking = await accounts.drinking.consume(accountId, id as string, Date.now());
        if (!valid()) return;
        this.stop(client.sessionId);
        access.drinking = drinking; p.soberAt = drinking.soberAt;
        p.action = 'drink'; p.drink = id as string; p.actionUntil = Date.now()+3200;
        if (!p.seat) p.facing = 'down';
      } catch (error) {
        if (this.currentAction(client, p, control, chatRevision, hallRevision) && p.action === 'drink' && p.drink === id) {
          p.action = p.seat ? 'sit' : 'idle'; p.drink = ''; p.actionUntil = 0;
        }
        throw error;
      } finally { access.pendingDrink = false; pendingDrinks.delete(accountId); }
    });
    this.onMessage('chat', async (client, value: unknown) => {
      const object = value && typeof value === 'object' && !Array.isArray(value) ? value as { id?: unknown; text?: unknown; visitId?: unknown; channel?: unknown } : undefined;
      const requestId = object && typeof object.id === 'string' && object.id.length === 36 && CHAT_REQUEST_ID.test(object.id) ? object.id : undefined;
      if (typeof value !== 'string' && !requestId) { client.send('notice', 'Неверный формат сообщения.'); return; }
      const player = this.state.players.get(client.sessionId), control = this.controls.get(client.sessionId);
      if (!isChatProtocol(control?.chatVersion)) {
        const message = 'Обнови страницу, чтобы снова пользоваться чатом.';
        if (requestId) client.send('chat-result', { id: requestId, status: 'cancelled', message });
        client.send('notice', message);
        return;
      }
      const records = control ? this.chatResults.get(control) ?? new Map<string, ChatResult>() : undefined;
      if (control && records) this.chatResults.set(control, records);
      const previous = requestId && records?.get(requestId);
      if (previous) { client.send('chat-result', previous); return; }
      let finished = false;
      let receipt: ChatReceipt | undefined;
      const result = (status: ChatResult['status'], message?: string) => {
        if (!requestId) return;
        const value: ChatResult = { id: requestId, status, ...(message ? { message } : {}) };
        records?.set(requestId, value);
        if (records && records.size > 32) for (const [id, item] of records) {
          if (records.size <= 32) break;
          if (item.status !== 'queued') records.delete(id);
        }
        client.send('chat-result', value);
      };
      const finish = (status: Exclude<ChatResult['status'], 'queued'>, message?: string) => {
        if (finished) return;
        finished = true;
        receipt?.settle({ status, message });
        result(status, message);
        if (message) client.send('notice', message);
      };
      const raw = typeof value === 'string' ? value : object?.text;
      const text = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      if (!text || text.length > 300) { finish('rejected', 'Сообщение должно содержать от 1 до 300 символов.'); return; }
      if (!player || !control || !player.connected || !this.access.get(client.sessionId)?.active) {
        finish('cancelled', 'Сообщение не отправлено. Дождись подключения к залу.'); return;
      }
      const { account: { id }, hash } = client.auth as RoomAuth, chatRevision = control.chatRevision;
      const receivedAt = Date.now();
      const previousReceipt = requestId && chatReceipts.find(id, requestId, receivedAt);
      if (previousReceipt) {
        const outcome = await previousReceipt.outcome;
        finish(outcome.status, outcome.message);
        return;
      }
      if (player.security || !this.accessAllowed(client)) {
        finish('cancelled', 'Сообщение не отправлено. Дождись подключения к залу.'); return;
      }
      const visit = this.roomChat.visit(client.sessionId);
      if (!visit || visit.hall !== player.hall) {
        finish('rejected', 'Чат доступен на игровых этажах и в туалете.'); return;
      }
      if (object?.visitId !== undefined && object.visitId !== visit.id) {
        finish('cancelled', 'Локация изменилась. Отправь сообщение снова.'); return;
      }
      if (object?.channel !== undefined && !isChatChannel(object.channel)) { finish('rejected', 'Неверный формат сообщения.'); return; }
      const channel: ChatChannel = isChatChannel(object?.channel) ? object.channel : 'room';
      if (channel === 'casino' && control?.chatVersion !== ROOM_CHAT_PROTOCOL) { finish('rejected', 'Обнови страницу, чтобы писать в общий чат.'); return; }
      const casinoWait = channel === 'casino' ? casinoChat.wait(id, receivedAt) : 0;
      if (casinoWait > 0) {
        finish('rejected', `В общий чат можно писать раз в ${CASINO_CHAT_INTERVAL_MS / 1000} секунд. Подожди ещё ${Math.ceil(casinoWait / 1000)} с.`); return;
      }
      if (requestId) receipt = chatReceipts.create(id, requestId, receivedAt);
      if (pendingChatDiscipline.has(id)) {
        finish('cancelled', 'Дождись решения охраны перед отправкой сообщения.');
        return;
      }
      const stamp = this.roomChat.stamp(visit.hall);
      // Movement changes recipients, while the accepted message keeps its source location.
      const current = () => !this.disposed && this.state.players.get(client.sessionId) === player
        && this.controls.get(client.sessionId) === control && control.chatRevision === chatRevision
        && player.connected && !player.security && this.accessAllowed(client);
      const filtered = filterChatLanguage(text);
      const countLanguage = () => chatLanguageWindow.check(id, filtered.count, receivedAt, requestId);
      const moderate = async (violation: keyof typeof CHAT_REJECTIONS, verified: boolean) => {
        pendingChatDiscipline.add(id);
        try {
          if (!verified) {
            result('queued');
            chatQueue.cancel(id);
            if (!await accounts.active(hash)) { this.logoutListener(hash); return; }
            if (!current()) return;
          }
          control.chatRevision++;
          finish('rejected', CHAT_REJECTIONS[violation]);
          chatQueue.cancel(id);
          await this.recordClubViolation(client, player, visit, violation, requestId ? 'chat:' + requestId.toLowerCase() : randomUUID());
          chatSpam.clear(id);
          chatLanguageWindow.clear(id);
        } catch {
          const message = 'Не удалось подтвердить действие. Попробуй ещё раз.';
          if (finished) client.send('notice', message);
          else finish('rejected', message);
        } finally {
          pendingChatDiscipline.delete(id);
          if (!finished) finish('cancelled', 'Отправка сообщения отменена.');
        }
      };
      const spam = chatSpam.check(id, text, receivedAt);
      if (spam === 'spam') { await moderate('spam', false); return; }
      if (spam === 'slow') { finish('rejected', 'Слишком быстро. Продолжение спама вызовет охранника.'); return; }
      if (channel === 'casino') casinoChat.post(id, receivedAt);
      const queued = chatQueue.enqueue(id, async cancelled => {
        const valid = () => !cancelled() && current();
        try {
          if (!valid()) return;
          if (!await accounts.active(hash)) { this.logoutListener(hash); return; }
          if (!valid()) return;
          if (countLanguage()) { await moderate('profanity', true); return; }
          const message: ChatMessage = { id: randomUUID(), senderId: client.sessionId, name: player.name, text: filtered.text, time: Date.now(), ...(requestId ? { requestId } : {}) };
          if (channel === 'casino') casinoChat.publish({ ...message, channel, place: { roomId: this.roomId, room: this.roomNumber, hall: visit.hall } });
          else this.publish(stamp, message);
          finish('published');
        } catch {
          finish('rejected', 'Не удалось подтвердить сообщение. Оно не отправлено. Попробуй ещё раз.');
        } finally { if (!finished) finish('cancelled', 'Отправка сообщения отменена.'); }
      }, () => finish('cancelled', 'Отправка сообщения отменена.'), control);
      if (!queued) {
        if (channel === 'casino') casinoChat.forget(id);
        finish('rejected', 'Очередь отправки заполнена. Повтори сообщение через несколько секунд.'); return;
      }
      result('queued');
      await queued;
    });
    this.onMessage('history', (client, value: unknown) => {
      const control = this.controls.get(client.sessionId);
      const version = (value as { version?: unknown } | undefined)?.version;
      if (!control || !this.accessAllowed(client) || !isChatProtocol(version)) {
        client.send('history', []);
        return;
      }
      control.chatVersion = version;
      if (this.state.players.get(client.sessionId)?.connected) { this.sendChatHistory(client); void this.sendCasinoSummary(client); }
    });
  }
  async onAuth(_client: Client, _options: unknown, context: AuthContext) {
    const origin = context.headers.get('origin') || undefined;
    // A cross-origin session cookie travels with every handshake, so the handshake must name a declared origin.
    if (crossOriginEnabled() && !origin) throw new ServerError(403, 'Недопустимый источник подключения.');
    if (!allowedOrigin(origin)) throw new ServerError(403, 'Недопустимый источник подключения.');
    const auth = await accounts.sessionOf(context.headers.get('cookie') || undefined);
    if (!auth) throw new ServerError(401, 'Сначала войди в аккаунт.');
    if (auth.account.skin === null) throw new ServerError(400, 'Сначала выбери персонажа.');
    return auth;
  }
  async onJoin(client: Client, options: unknown, auth: RoomAuth) {
    const duplicate = () => new ServerError(LOBBY_PLACE_HELD, 'Этот аккаунт уже находится в зале. Закрой другую вкладку и попробуй снова.');
    // Dropped clients leave this.clients before their reserved player is removed.
    const holdsPlace = () => [this, ...LobbyRoom.open].some(room => [...room.playerAccounts.values()].includes(auth.account.id));
    const takeover = (options as { takeover?: unknown } | null)?.takeover === true;
    if (LobbyRoom.joiningAccounts.has(auth.account.id) || holdsPlace() && !takeover) throw duplicate();
    LobbyRoom.joiningAccounts.add(auth.account.id);
    const access: Access = { active: true, drinking: { soberAt: 0, lastDrink: '', lastDrinkAt: 0 }, revision: 0, profileRevision: { name: 0, skin: 0, appearance: 0 }, pendingDrink: false, pendingEject: false };
    this.access.set(client.sessionId, access);
    try {
      const revision = access.revision, sanctionRevision = access.sanctionRevision, profileRevision = { ...access.profileRevision };
      const [active, drinking, profile, enforcement] = await Promise.all([
        accounts.active(auth.hash), accounts.drinking.read(auth.account.id), accounts.currentAccount(auth.account.id),
        accounts.clubSanctions.enforcement(auth.account.id),
      ]);
      if (this.disposed || this.access.get(client.sessionId) !== access || !active || !access.active) throw new ServerError(401, 'Войди в аккаунт ещё раз.');
      if (revision === access.revision) access.drinking = drinking;
      this.applyProfile(auth, access, profile, profileRevision);
      this.applyEnforcementSnapshot(client, access, enforcement, sanctionRevision, profileRevision.appearance);
      void this.refreshDisguise(client, access);
      if (auth.account.skin === null) throw new ServerError(401, 'Выбери персонажа и войди в зал ещё раз.');
      if (takeover) {
        await LobbyRoom.takeOver(auth.account.id);
        if (holdsPlace()) throw duplicate();
      }
      const others = this.clients.filter(other => other !== client && (other.auth as RoomAuth)?.account.id === auth.account.id);
      const [activeOthers, level] = await Promise.all([
        Promise.all(others.map(other => accounts.active((other.auth as RoomAuth).hash))),
        accounts.progression.publicLevel(auth.account.id).catch(() => { console.error('Room progression level lookup failed'); return 0; }),
      ]);
      if (this.disposed || this.access.get(client.sessionId) !== access || !access.active) throw new ServerError(401, 'Войди в аккаунт ещё раз.');
      if (activeOthers.some(Boolean)) throw duplicate();
      const p = new Player(); p.name = auth.account.name; p.soberAt = access.drinking.soberAt; p.level = level;
      const index = this.nextSpawn++;
      p.x = 420 + index % 8 * 40; p.y = 570 + Math.floor(index % 24 / 8) * 25; p.skin = auth.account.skin!; p.appearance = serializeAppearance(auth.account.appearance);
      if (access.sanction && access.sanction.until > Date.now()) Object.assign(p, STREET.spawn, { hall: 'street' });
      this.playerAccounts.set(client.sessionId, auth.account.id);
      if ((options as { money?: unknown } | null)?.money === 'cash') this.shownMoney.set(client.sessionId, 'cash');
      this.state.players.set(client.sessionId, p);
      this.controls.set(client.sessionId, { dx: 0, dy: 0, at: 0, path: [], lastTarget: 0, chatRevision: 0, inputs: new MovementInputs(), predicted: false });
      if((options as {activityProtocol?:unknown}|null)?.activityProtocol===1)this.activityProtocols.add(client.sessionId);
      this.updateChatVisit(client.sessionId, p.hall);
      this.syncListing();
      this.system(p.hall, p.name+' заходит в зал');
    } catch (error) { if (this.access.get(client.sessionId) === access) this.access.delete(client.sessionId); throw error; }
    finally { LobbyRoom.joiningAccounts.delete(auth.account.id); }
  }
  onDrop(client: Client, code?: number) {
    this.bartender.forget(client.sessionId);
    console.info(JSON.stringify({ event: 'lobby-connection', phase: 'drop', code, uptimeSeconds: Math.floor(process.uptime()), connectedClients: this.clients.length }));
    this.cancelChat(client);
    this.activities.disconnect(client.sessionId);
    this.stop(client.sessionId);
    const control = this.controls.get(client.sessionId);
    if (control) { control.chatRevision++; control.chatVersion = undefined; }
    const p = this.state.players.get(client.sessionId); if (p) p.connected = false;
    this.guards.cancelPursuit(client.sessionId);
    this.pvp.dropped(client.sessionId);
    if (!p || !this.accessAllowed(client)) return;
    // Refused joins, expired reservations and shutdown must not reject outside the room lifecycle.
    const kept = this.allowReconnection(client, this.pvp.locked(client.sessionId)?60:LOBBY_RECONNECT_GRACE_SECONDS);
    const forget = () => { if (this.keptPlaces.get(client.sessionId) === kept) this.keptPlaces.delete(client.sessionId); };
    this.keptPlaces.set(client.sessionId, kept);
    void kept.then(forget, forget);
  }
  onDispose() {
    LobbyRoom.open.delete(this);
    this.stopCasino?.(); this.stopCasino = undefined;
    if (this.roomNumber) { casinoChat.releaseNumber(this.roomNumber); this.roomNumber = 0; }
    this.pvp.stop();
    for (const client of this.clients) this.cancelChat(client);
    this.chatResults.clear();
    for (const id of this.state.players.keys()) this.releaseCabinet(id);
    this.disposed = true;
    accounts.events.off('logout', this.logoutListener);
    accounts.events.off('name', this.nameListener); accounts.events.off('skin', this.skinListener); accounts.events.off('appearance', this.appearanceListener); accounts.events.off('drinking', this.drinkingListener);
    accounts.events.off('progression-level', this.levelListener);
    accounts.events.off('club-sanction', this.sanctionListener);
    accounts.events.off('club-fine-paid', this.finePaidListener);
  }
  async onReconnect(client: Client) {
    const p = this.state.players.get(client.sessionId), access = this.access.get(client.sessionId);
    if (!p || !access) { client.leave(4001); return; }
    const auth = client.auth as RoomAuth;
    try {
      const revision = access.revision, sanctionRevision = access.sanctionRevision, profileRevision = { ...access.profileRevision };
      const [active, drinking, profile, enforcement] = await Promise.all([
        accounts.active(auth.hash), accounts.drinking.read(auth.account.id), accounts.currentAccount(auth.account.id),
        accounts.clubSanctions.enforcement(auth.account.id),
      ]);
      if (this.disposed || this.access.get(client.sessionId) !== access || this.state.players.get(client.sessionId) !== p || !active || !access.active) { client.leave(4001); return; }
      if (revision === access.revision) { access.drinking = drinking; p.soberAt = drinking.soberAt; }
      this.applyProfile(auth, access, profile, profileRevision);
      this.applyEnforcementSnapshot(client, access, enforcement, sanctionRevision, profileRevision.appearance);
      if (auth.account.skin === null) { client.leave(4001); return; }
      p.name = auth.account.name; p.skin = auth.account.skin; p.appearance = serializeAppearance(auth.account.appearance);
      p.connected = true;
      void this.refreshDisguise(client, access);
      if (!access.resumeHall) this.activities.reconnect(client.sessionId);
      if (access.capture) {
        client.send('club-capture', access.capture);
        if (p.hall === 'street' && !p.security) client.send('club-ejected', { pursuitId: access.capture.pursuitId });
      }
      console.info(JSON.stringify({ event: 'lobby-connection', phase: 'reconnected', uptimeSeconds: Math.floor(process.uptime()), connectedClients: this.clients.length }));
      const control = this.controls.get(client.sessionId);
      if (isChatProtocol(control?.chatVersion)) this.sendChatHistory(client);
      if (control) for (const result of this.chatResults.get(control)?.values() ?? []) if (result.status !== 'queued') client.send('chat-result', result);
    } catch { client.leave(4001); }
  }
  private applyProfile(auth: RoomAuth, access: Access, profile: Account | undefined, captured: ProfileRevision) {
    if (!profile) throw new ServerError(401, 'Войди в аккаунт ещё раз.');
    auth.account = { ...profile,
      name: captured.name === access.profileRevision.name ? profile.name : auth.account.name,
      skin: captured.skin === access.profileRevision.skin ? profile.skin : auth.account.skin,
      appearance: captured.appearance === access.profileRevision.appearance ? profile.appearance : auth.account.appearance,
    };
    access.equippedSkinId = generatedAppearance(auth.account.appearance)?.skinId;
  }
  private applyEnforcementSnapshot(client: Client, access: Access, snapshot: { sanction: ClubSanction | null; disguiseSkinId: string | null },
    sanctionRevision: number | undefined, appearanceRevision: number) {
    if (sanctionRevision !== access.sanctionRevision || (snapshot.sanction && access.closedSanctions?.has(snapshot.sanction.id))) return;
    const previous = access.sanction;
    if (previous && previous.id !== snapshot.sanction?.id) this.closeSanction(client, access, previous.id);
    access.sanction = snapshot.sanction;
    if (previous !== undefined && (previous?.id !== snapshot.sanction?.id || previous?.revision !== snapshot.sanction?.revision)) {
      client.send('club-sanction-changed', {});
    }
    if (appearanceRevision !== access.profileRevision.appearance) return;
    if (access.equippedSkinId && access.sanction) {
      this.cacheDisguise(access, access.equippedSkinId, { usable: snapshot.disguiseSkinId === access.equippedSkinId });
    }
  }
  onLeave(client: Client, code?: number) {
    this.bartender.forget(client.sessionId);
    console.info(JSON.stringify({ event: 'lobby-connection', phase: 'left', code, uptimeSeconds: Math.floor(process.uptime()), connectedClients: this.clients.length }));
    this.cancelChat(client);
    this.guards.cancelPursuit(client.sessionId);
    const chatControl = this.controls.get(client.sessionId);
    if (chatControl) this.chatResults.delete(chatControl);
    this.activities.leave(client.sessionId);
    this.playerAccounts.delete(client.sessionId); this.shownMoney.delete(client.sessionId);
    this.roomChat.leave(client.sessionId);
    this.releaseCabinet(client.sessionId);
    const p = this.state.players.get(client.sessionId);
    this.snow.leave(client.sessionId); this.washedAt.delete(client.sessionId); this.emotedAt.delete(client.sessionId); this.driedAt.delete(client.sessionId); this.state.players.delete(client.sessionId); this.controls.delete(client.sessionId); this.access.delete(client.sessionId);this.activityProtocols.delete(client.sessionId);
    this.syncListing();
    this.placeFreed.get(client.sessionId)?.();
    if (p) this.system(p.hall, p.name+' покидает зал');
  }
  private cancelChat(client: Client) {
    const control = this.controls.get(client.sessionId), account = (client.auth as RoomAuth)?.account.id;
    if (control && account) chatQueue.cancel(account, control);
  }
  private accessAllowed(client: Client) {
    return this.access.get(client.sessionId)?.active === true;
  }
  private currentAction(client: Client, player: Player, control: Control, chatRevision: number, hallRevision: number) {
    return !this.disposed && this.state.players.get(client.sessionId) === player && this.controls.get(client.sessionId) === control
      && control.chatRevision === chatRevision && player.hallRevision === hallRevision && player.connected && !player.security && this.accessAllowed(client);
  }
  private canDrink(player: Player, id: unknown) {
    if (player.playing || player.action === 'drink' || player.snowRoll > 0) return false;
    if (player.hall === 'street') return atStreetKiosk(player) && !player.stairStep && (KIOSK_DRINK_IDS as readonly unknown[]).includes(id);
    return player.hall === 'arcade' && atBar(player) && DRINKS.some(drink => drink.id === id);
  }
  private async recordClubViolation(client: Client, player: Player, visit: ChatVisit | undefined, reason: ClubViolation, id: string) {
    const { account } = client.auth as RoomAuth;
    const equippedSkinId = generatedAppearance(account.appearance)?.skinId ?? null;
    const currentGamingVisit = () => !this.disposed && !!visit && isCasinoFloor(visit.hall) && player.hall === visit.hall
      && player.connected && this.state.players.get(client.sessionId) === player && this.roomChat.visit(client.sessionId) === visit;
    const pursuitId = currentGamingVisit() ? randomUUID() : undefined;
    const { outcome, replayed } = await accounts.clubSanctions.recordViolation(account.id, { id, reason, pursuitId, equippedSkinId });
    if (replayed) return;
    accounts.events.emit('club-sanction', account.id, outcome.sanction, outcome.revealedSkinId);
    const access = this.access.get(client.sessionId);
    if (!access?.active || access.sanction?.id !== outcome.sanction.id || this.state.players.get(client.sessionId) !== player) return;
    if (pursuitId && currentGamingVisit()) {
      this.dispatchViolation(client, player, { id: pursuitId, sanctionId: outcome.sanction.id, until: outcome.sanction.until, reason }, reason);
    }
  }
  private async ejectForCollision(client: Client) {
    const player = this.state.players.get(client.sessionId), control = this.controls.get(client.sessionId), access = this.access.get(client.sessionId);
    if (!player || !control || !access || access.pendingEject || !this.accessAllowed(client)) return;
    const chatRevision = control.chatRevision, hallRevision = player.hallRevision;
    access.pendingEject = true;
    try {
      const active = await accounts.active((client.auth as RoomAuth).hash);
      if (!active) { this.logoutListener((client.auth as RoomAuth).hash); return; }
      if (!this.currentAction(client, player, control, chatRevision, hallRevision)) return;
      await this.recordClubViolation(client, player, this.roomChat.visit(client.sessionId), 'collision', randomUUID());
    } catch { if (this.state.players.get(client.sessionId) === player) client.send('notice', 'Не удалось подтвердить действие. Попробуй ещё раз.'); }
    finally { access.pendingEject = false; }
  }
  private async refreshAccess() {
    if (this.refreshingAccess || this.disposed) return;
    this.refreshingAccess = true;
    try {
      await Promise.all(this.clients.map(async client => {
        const access = this.access.get(client.sessionId), player = this.state.players.get(client.sessionId);
        if (!access || !player) return;
        const revision = access.revision, sanctionRevision = access.sanctionRevision, auth = client.auth as RoomAuth;
        const appearanceRevision = access.profileRevision.appearance;
        const [active, drinking, enforcement] = await Promise.all([accounts.active(auth.hash),
          accounts.drinking.read(auth.account.id), accounts.clubSanctions.enforcement(auth.account.id)]);
        if (this.disposed || this.access.get(client.sessionId) !== access || this.state.players.get(client.sessionId) !== player) return;
        if (revision === access.revision) {
          access.active = active; access.drinking = drinking; player.soberAt = drinking.soberAt;
          if (!active) { player.connected = false; this.releaseCabinet(client.sessionId); this.stop(client.sessionId); client.leave(4001); return; }
        }
        if (access.active) {
          this.applyEnforcementSnapshot(client, access, enforcement, sanctionRevision, appearanceRevision);
          void this.refreshDisguise(client, access);
        }
      }));
    } finally { this.refreshingAccess = false; }
  }
  private updateChatVisit(sessionId: string, hall: string) {
    const previous = this.roomChat.visit(sessionId);
    const current = this.roomChat.enter(sessionId, hall);
    if (previous !== current) {
      this.guards.cancelPursuit(sessionId);
      if (isChatProtocol(this.controls.get(sessionId)?.chatVersion)) {
        this.clients.find(client => client.sessionId === sessionId)?.send('chat-visit', current ?? null);
      }
    }
    const access = this.access.get(sessionId), player = this.state.players.get(sessionId);
    if (!access || !player || player.security) return;
    this.offerDisguise(sessionId);
    if (hall !== 'street') access.capture = undefined;
    if (access.resumeHall && (access.resumeHall === hall || !this.hasRecoverableActivity(sessionId))) {
      access.resumeHall = undefined;
      if (this.activities.combat?.state.players.includes(sessionId)) {
        player.activity = 'mortal-kombat'; player.playing = true;
        this.activities.reconnect(sessionId);
      }
      this.pvp.tick();
    }
  }
  private sendChatHistory(client: Client) {
    const visit = this.roomChat.visit(client.sessionId);
    const player = this.state.players.get(client.sessionId);
    const current = player?.connected && this.accessAllowed(client) && visit?.hall === player.hall ? visit : undefined;
    client.send('chat-visit', current ?? null);
    // Clients of the room-only protocol keep their floor history without casino-wide messages.
    const casino = this.controls.get(client.sessionId)?.chatVersion === ROOM_CHAT_PROTOCOL ? casinoChat.read() : [];
    client.send('history', current ? [...this.roomChat.read(current), ...casino.map(message => ({ ...message, visitId: current.id }))] : []);
  }
  private deliverCasino(message: ChatMessage) {
    if (this.disposed) return;
    for (const client of this.clients) {
      const player = this.state.players.get(client.sessionId), visit = this.roomChat.visit(client.sessionId);
      if (!player?.connected || !visit || visit.hall !== player.hall || !this.accessAllowed(client)
        || this.controls.get(client.sessionId)?.chatVersion !== ROOM_CHAT_PROTOCOL) continue;
      client.send('chat', { ...message, visitId: visit.id });
    }
  }
  // Matchmaking sorts open rooms (below the normal capacity) first, then the fullest one.
  private syncListing() {
    if (this.disposed || !this.roomNumber) return;
    const open = this.state.players.size < ROOM_CAPACITY ? 1 : 0;
    if (open === this.listedOpen) return;
    this.listedOpen = open;
    this.setMetadata({ number: this.roomNumber, open }).catch(() => { this.listedOpen = undefined; });
  }
  private async sendCasinoSummary(target?: Client) {
    let rooms;
    try { rooms = await casinoRooms(); } catch { return; }
    if (this.disposed) return;
    const summary = casinoSummary(rooms, this.roomNumber);
    for (const client of target ? [target] : this.clients) {
      if (this.state.players.get(client.sessionId)?.connected && this.accessAllowed(client)
        && this.controls.get(client.sessionId)?.chatVersion === ROOM_CHAT_PROTOCOL) client.send('casino', summary);
    }
  }
  private system(hall: string, text: string) {
    if (isChatLocation(hall)) this.publish(this.roomChat.stamp(hall), { id: randomUUID(), senderId: '', name: '', text, time: Date.now(), system: true });
  }
  private publish(stamp: ChatStamp, message: ChatMessage) {
    this.roomChat.append(stamp, message);
    for (const client of this.clients) {
      const player = this.state.players.get(client.sessionId);
      if (!player?.connected || player.hall !== stamp.hall || !this.accessAllowed(client)
        || !isChatProtocol(this.controls.get(client.sessionId)?.chatVersion)) continue;
      const visit = this.roomChat.visit(client.sessionId);
      const payload = visit && this.roomChat.deliver(visit, stamp, message);
      if (payload) client.send('chat', payload);
    }
  }
  private stop(id: string) {
    const c = this.controls.get(id); if (c) { c.dx = c.dy = 0; c.path = []; c.predicted = false; c.afterMovement = undefined; c.inputs.cancel(); }
    const p = this.state.players.get(id); if (p) { p.moving = false; if(p.hall==='street'&&p.stairStep>0)applyMovementInput(p,{seq:0,x:0,y:0,ms:0}); if (c) p.inputSeq = c.inputs.sequence; }
  }
  private cabinetDistance(player: Player, cabinet: Cabinet) {
    const { entry } = cabinetSeat(cabinet);
    return Math.hypot(player.x - entry.x, player.y - entry.y);
  }
  private claimCabinet(id: string, cabinetId: string): string | undefined {
    if(this.cat.isHugging(id))return 'Сначала отпусти Кошку.';
    const p = this.state.players.get(id);
    const cabinet = p && cabinetsInHall(p.hall).find(c => c.id === cabinetId && c.playable);
    if (!p || !cabinet) return 'Этот автомат недоступен в этом зале.';
    if (p.activity || p.action === 'drink' || (p.playing && p.cabinet !== cabinetId)) return 'Сначала заверши текущее занятие.';
    if (p.cabinet === cabinetId && p.playing) return;
    if (this.cabinetDistance(p, cabinet) > CABINET_PLAY_DISTANCE) return 'Сначала подойди ближе к автомату.';
    // Disconnected avatars keep their claim until their reconnection reservation expires.
    if ([...this.state.players.values()].some(other => other !== p && other.cabinet === cabinetId)) return 'Этот автомат уже занят. Выбери другой или подожди.';
    this.stop(id); this.stand(id);
    const seat = cabinetSeat(cabinet);
    p.playing = true; p.cabinet = cabinetId; p.seat = 'cabinet:' + cabinetId;
    p.action = 'sit'; p.x = seat.x; p.y = seat.y; p.facing = 'up';
    p.gameReaction = ''; p.gameReactionUntil = 0; this.cabinetReactionAt.delete(id);
  }
  private releaseCabinet(id: string) {
    const p = this.state.players.get(id);
    this.cabinetReactionAt.delete(id);
    if (!p) return;
    if (p.cabinet) {
      const cabinet = cabinetsInHall(p.hall).find(c => c.id === p.cabinet && cabinetHall(c) === p.hall);
      if (cabinet) { const { entry } = cabinetSeat(cabinet); p.x = entry.x; p.y = entry.y; }
      p.cabinet = ''; p.playing = false;
      if (p.seat.startsWith('cabinet:')) { p.seat = ''; p.action = 'idle'; p.drink = ''; p.actionUntil = 0; }
    }
    p.gameReaction = ''; p.gameReactionUntil = 0;
  }
  private stand(id: string) {
    const p = this.state.players.get(id); if (!p || p.activity || p.cabinet) return;
    const seat = SEATS.find(s => s.id === p.seat);
    if (seat) { p.x = seat.entry.x; p.y = seat.entry.y; }
    p.seat = ''; p.action = 'idle'; p.drink = ''; p.actionUntil = 0;
  }
  /** Only a match takes a place at a game table. A player who came back in a new tab is brought to it as well. */
  private sitAtTable(id: string, seatId: string) {
    const p = this.state.players.get(id), seat = SEATS.find(s => s.id === seatId && s.kind === 'table');
    if (!p || !seat || p.security || p.cabinet || p.seat === seatId) return;
    if (p.hall !== seat.hall) {
      if (!isCasinoFloor(p.hall)) return;
      this.cat.handle(id, 'release'); this.stand(id);
      p.hall = seat.hall!; p.hallRevision++; p.leapDebt = 0;
      this.updateChatVisit(id, p.hall);
      this.clients.find(client => client.sessionId === id)?.send('activities', this.activities.snapshot(id));
    }
    this.stop(id);
    p.seat = seat.id; p.action = isStandingSeat(seat.id) ? 'idle' : 'sit'; p.drink = ''; p.actionUntil = 0; p.x = seat.x; p.y = seat.y; p.facing = seat.facing;
  }
  private recoverPlayer(id: string): boolean {
    const p = this.state.players.get(id);
    if (!p) return false;
    const occupied: Point[] = [...this.state.players].filter(([other, player]) => other !== id && player.hall === p.hall).map(([, player]) => player);
    occupied.push(...[...this.state.guards.values()].filter(guard => guard.hall === p.hall));
    const point = playerRecoveryPoint(p.hall as HallId, occupied);
    if (!point) return false;
    this.cat.handle(id, 'release');
    this.releaseCabinet(id); this.stop(id);
    Object.assign(p, point, { playing: false, cabinet: '', seat: '', action: 'idle', drink: '', actionUntil: 0, facing: 'down', moving: false });
    p.hallRevision++;p.leapDebt=0;
    const control = this.controls.get(id); if (control) control.lastTarget = 0;
    return true;
  }
  private sendActivity(id:string,type:string,value:unknown){
    const client=this.clients.find(c=>c.sessionId===id);if(!client||!this.state.players.get(id)?.connected)return;
    client.send(type,this.activityProtocols.has(id)?value:this.activities.snapshot(id));
  }
  private broadcastActivity(type:string,value:unknown,hall:HallId){
    const listeners=this.clients.filter(client=>{
      const player=this.state.players.get(client.sessionId);
      return player?.connected&&player.hall===hall;
    });
    const modern=listeners.filter(client=>type!=='activities'||this.activityProtocols.has(client.sessionId));
    if(type==='activities'&&(value as {combat?:unknown}).combat){
      for(const client of modern)client.send(type,{...value as object,combat:this.activities.combatSnapshot(client.sessionId)});
    }else if(type==='activities'&&this.activities.hasPrivateMatches){
      for(const client of modern){const update=this.activities.updateFor(client.sessionId,value as ActivitiesUpdate);if(update)client.send(type,update);}
    }else if(modern.length)this.broadcast(type,value,{except:this.clients.filter(client=>!modern.includes(client))});
    const legacy=type==='activities'?listeners.filter(client=>!this.activityProtocols.has(client.sessionId)):[];
    // Already open pages can keep using full snapshots during a rollout.
    for(const client of legacy)client.send(type,this.activities.snapshot(client.sessionId));
  }
  private enterDoor(id:string){
    const p=this.state.players.get(id),c=this.controls.get(id);
    if(!p?.connected||!c)return false;
    if(p.security||this.cat.isHugging(id)||p.playing||p.seat||p.action==='drink'){p.stairStep=0;return false;}
    if(p.hall==='street'&&p.stairStep>0&&!p.moving)settleRoofStairLanding(p);
    const previous=p.stairStep;
    p.stairStep=p.hall==='street'?advanceRoofStairStep(p.stairStep,p):0;
    if(!previous&&p.stairStep===1){p.x=STREET_ROOF_STAIRS.foot.x;p.y=STREET_ROOF_STAIRS.foot.y;p.stairDirection=1;}
    const link=hallLinkAt(p);if(!link)return false;
    if(p.hall==='street'&&link.target==='roof'&&p.stairStep!==ROOF_STAIR_ROUTE.length)return false;
    this.activities.leave(id);this.releaseCabinet(id);this.stop(id);this.stand(id);
    const hall=link.target,arrival=playerHallArrival(p.hall,link);
    p.hall=hall;p.hallRevision++;p.leapDebt=0;Object.assign(p,arrival);c.lastTarget=0;
    this.updateChatVisit(id, hall);
    this.clients.find(client=>client.sessionId===id)?.send('activities',this.activities.snapshot(id));
    return true;
  }
  private tick(dt: number) {
    for (const [id, p] of this.state.players) {
      if(this.enterDoor(id))continue;
      const c = this.controls.get(id)!;
      if (p.gameReaction && Date.now() >= p.gameReactionUntil) { p.gameReaction = ''; p.gameReactionUntil = 0; }
      if (p.emote && (Date.now() >= p.emoteUntil || (p.emote === 'dance' && p.moving))) { p.emote = ''; p.emoteUntil = 0; }
      if (p.action === 'drink' && Date.now() >= p.actionUntil) { p.action = p.seat ? 'sit' : 'idle'; p.drink = ''; p.actionUntil = 0; }
      if (p.security || !p.connected || p.playing || this.cat.isHugging(id)) { p.moving = false; continue; }
      if (!p.seat && !p.activity && !walkable(p.x, p.y, hallObstacles(p.hall)) && this.recoverPlayer(id)) continue;
      if (c.predicted) {
        c.inputs.advance(p, Date.now(), [...this.state.guards.values()], () => this.guards.contact(id));
        p.inputSeq = c.inputs.sequence;
        if (this.enterDoor(id)) continue;
        if (!c.inputs.pendingCount) {
          const action = c.afterMovement; c.afterMovement = undefined; action?.();
          if (Date.now()-c.at > 250) p.moving = false;
        }
        continue;
      }
      if (p.seat || p.action === 'drink') { p.moving = false; continue; }
      let dx = c.dx, dy = c.dy;
      if (Date.now() - c.at > 450) dx = dy = 0;
      if (!dx && !dy && !c.path.length) { p.moving = false; continue; }
      if(p.hall==='street'&&(p.stairStep>0||!c.path.length&&nearRoofStairBase(p))){
        c.path=[];
        if(applyMovementInput(p,{seq:0,x:dx,y:dy,ms:c.inputs.sequence?c.inputs.takeDuration(dt*1000):dt*1000},[...this.state.guards.values()]))this.guards.contact(id);
        this.enterDoor(id);continue;
      }
      let remaining = (c.path.length ? PLAYER_SPRINT_SPEED : PLAYER_SPEED) * (c.inputs.sequence ? c.inputs.takeDuration(dt*1000)/1000 : dt)
        * intoxicatedMovement(p.soberAt, { x: dx, y: dy, ms: dt * 1000 }, Date.now() / 50).speedMultiplier;
      const beforeX = p.x, beforeY = p.y;
      while (remaining > 0) {
        const target = c.path[0];
        if (target) {
          dx = target.x - p.x; dy = target.y - p.y;
          if (Math.hypot(dx, dy) < .1) { c.path.shift(); if (!c.path.length) break; continue; }
        }
        const length = Math.hypot(dx, dy);
        if (!length) break;
        const distance = target ? Math.min(remaining, length) : remaining;
        // Keep click routes on their collision-checked path so every approach stays reachable.
        const steering = target ? { x: dx / length, y: dy / length }
          : intoxicatedMovement(p.soberAt, { x: dx, y: dy, ms: dt * 1000 }, Date.now() / 50);
        const segmentX = p.x, segmentY = p.y;
        let guardBlocked = false;
        // Small substeps prevent crossing a thin obstacle between ticks.
        for (let step = 0; step < 3; step++) {
          const mx = steering.x * distance / 3, my = steering.y * distance / 3;
          const guards=[...this.state.guards.values()];
          if (walkable(p.x + mx, p.y, hallObstacles(p.hall))) {if(blockedByGuard(p,p.x+mx,p.y,guards)){guardBlocked=true;this.guards.contact(id);}else p.x+=mx;}
          if(p.security)break;
          if (walkable(p.x, p.y + my, hallObstacles(p.hall))) {if(blockedByGuard(p,p.x,p.y+my,guards)){guardBlocked=true;this.guards.contact(id);}else p.y+=my;}
          if(p.security)break;
        }
        remaining -= distance;
        if (!target) break;
        if (Math.hypot(p.x-segmentX, p.y-segmentY) < .01) {
          // A passing patrol or a tiny time budget must not erase the destination.
          if (distance >= .01 && !guardBlocked) c.path = [];
          break;
        }
        if (Math.hypot(target.x-p.x, target.y-p.y) < .1) c.path.shift();
        if (!c.path.length) break;
      }
      const mx = p.x - beforeX, my = p.y - beforeY;
      p.moving = !p.security && Math.hypot(mx, my) > .01;
      if (p.moving) p.facing = movementFacing(mx, my, p.facing as Facing);
    }
  }
}
