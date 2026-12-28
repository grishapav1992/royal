import { guardLoading } from './loadGuard';
import { inTurns } from './inTurns';
import { language, t as translateText, tr } from '../i18n/index';
import { type StreetResidentId } from './streetDetails';
import { skipOffscreen } from './offscreen';
import { cabinetSeat, type GameReaction } from '../shared/cabinetSeating';
import { playerRecoveryPoint } from '../shared/playerRecovery';
import { drawCabinetStool } from './cabinetStoolArt';
import { drawClubFloor } from './clubArt';
import { LUELON_NEW_ZONE, ARCADE_OVERVIEW_SIZE } from '../shared/clubLayout';
import { CatRoutine, catApproachPoint, canHearCat, type CatAction, type CatView, type CatPerson } from '../shared/cat';
import { CAT_HOME } from '../shared/catHome';
import { CatRenderer, CAT_TEXTURE } from './CatRenderer';
import { CAT_HABITS_TEXTURE, CAT_CLIMB_TEXTURE, CAT_SCRATCH_TEXTURE, CAT_WALK_TEXTURE } from './CatRenderer';
import { drawCatCare } from './catCareArt';
import { FLOOR, BOUNDS, HALL_WALL, hallWidth } from '../shared/clubGeometry';
import { ATELIER } from '../shared/atelier';
import {drawCasinoStreetExit} from './CasinoStreetExit';
import { drawAtelier, ATELIER_TEXTURE, ATELIER_SPRITE } from './atelierArt';
import { TailorRenderer, ATELIER_EMPTY_TEXTURE, ATELIER_EMPTY_SPRITE, TAILOR_TEXTURE, TAILOR_SPRITE } from './TailorRenderer';
import { AmbientGuests, type AmbientGuestView } from '../shared/ambientGuests';
import { FloorLife, ARCADE_FIGURES, figureTexture } from './FloorLife';
import type { MiraAttention, MiraView } from '../shared/miraRoutine';
import { SecurityGuard } from './SecurityGuard';
import { preloadHouseGuard, preloadBackupGuards } from './securityGuardArt';
import { SecurityDoor } from './securityDoorArt';
import type { GuardView } from '../shared/security';
import { addDemoCabinetArt } from './demoCabinetArt';
import { gameAudio } from './GameAudio';
import { atElevator, canTravelByElevator, elevatorDock } from '../shared/elevator';
import { drawElevator } from './elevatorArt';
import Phaser from 'phaser';
import { COLORS } from './art';
import { ART_RESOLUTION, createDetailedArt } from './materials';
import { createHallArt } from './interiorArt';
import { preloadCabinetArtwork } from './cabinetArtwork';
import catImages from './catImages.json';
import { BackgroundImages } from './BackgroundImages';
import { CABINET_SCALE, CABINET_SIZE } from './cabinetArt';
import { plantTexture, drawHallIdentity } from './interiorArt';
import { PLANTS } from '../shared/furniture';
import { GAME_TABLES, gameTable, isStandingSeat, isTableGame, tableArea, tableEntry, tableOfSeat, tablesOf, type GameTable } from '../shared/gameTables';
import { TableStatus } from './tableStatus';
import { Referee } from './Referee';
import { createCharacterPortrait, characterTexture, characterScaleX, characterScaleY, pruneCharacterTextures, characterBaseTexture, characterCadence, characterMountTexture, drinkTexture, type Facing } from './characters';
import { parseGeneratedAppearance } from '../shared/skinStudio';
import { hasSkinSheet } from './generatedSkinArt';
import { advanceCharacterMotion, characterRestScale, createCharacterMotion, type CharacterMotion } from './characterAnimation';
import { Bar } from './Bar';
import { preloadRoyalBarArt } from './royalBarArt';
import { drawActivities, tableBounds } from './activityArt';
import { TableSigns, type TableSign } from './TableSigns';
import { ACTIVITIES, type ActivityId } from '../shared/activities';
import { applyMovementInput,movementFacing } from '../shared/movement';
import { CLIENT_LEAP_COOLDOWN_MS, leapDuration, type LeapKind } from '../shared/leap';
import { LeapControls } from './LeapControls';
import { addDrink, getIntoxication, intoxicatedMovement, MAX_SOBER_TIME_MS } from '../shared/intoxication';
import { MovementPrediction, advanceClickMovement } from '../network/MovementPrediction';
import { ClickTargetScheduler } from '../network/ClickTargetScheduler';
import { NpcMotion } from '../network/NpcMotion';
import { NpcTimeline } from '../network/NpcTimeline';
import { RoomDetails } from './roomDetails';
import { StreetView, streetDirection, type StreetSide } from './streetView';
import { StreetRenderer } from './StreetRenderer';
import { StreetPlay, FLAT_VIEW, type PlayView, type StreetPlayActor, type StreetPlayHooks, type SnowballFlight } from './StreetPlay';
import { RoofFireworks } from './RoofFireworks';
import { StreetAtmosphere } from './StreetAtmosphere';
import { isSnowHall, nearFireworks, ROOF_FIREWORKS, type FireworkEvent } from '../shared/streetPlay';
import { StreetPhoto } from './StreetPhoto';
import { ToiletPlay } from './ToiletPlay';
import { MatchBadges } from './MatchBadges';
import type { PvpGameId } from '../shared/pvp';
import { EmoteLayer, type EmoteActor, type EmoteNpc } from './EmoteLayer';
import { dealerForGame } from '../shared/cardTables';
import { cubicleOfSeat, type ToiletActEvent } from '../shared/toiletPlay';
import type { SnowmanView } from '../shared/streetPlay';
import { ROOF, STREET_ROOF_STAIRS, ROOF_STAIR_ROUTE, ROOF_STAIR_SPEED_SCALE,ROOF_STAIR_EPSILON,advanceRoofStairStep,moveRoofStairs,roofStairOptions,nearRoofStairBase } from '../shared/rooftop';
import { RooftopRenderer } from './RooftopRenderer';
import { STREET } from '../shared/street';
import { TOILET,TOILET_WINDOW,ROOF_TOILET,TOILET_HALL_DOOR,TOILET_MERCHANT } from '../shared/toilet';
import { ToiletRenderer,drawCardToiletDoor } from './ToiletRenderer';
import {preloadToiletResident,prepareToiletResident} from './toiletResidentArt';
import {preloadToiletMerchant} from './ToiletMerchant';
import {STAIR_WINDOW,atStairWindow,canApproachStairWindow,canWalkThroughStairWindow} from '../shared/stairWindow';
import {onRoofWindowPlatform,ROOF_WINDOW_PLATFORM,ROOF_STAIR_DRAW,roofWindowPlatformPosition,roofWindowPlatformPoint} from '../shared/rooftop';
import {drawCardStairWindow,stairWindowFrame} from './StairWindowRenderer';
import { CardTablesRenderer } from './CardTablesRenderer';
import { isCardGame, type DealerAction } from '../shared/cardTables';
import { DECOR_SEATS } from '../shared/floorDecor';
import { HolidayFoyer } from './HolidayFoyer';
import { CHESTS, HOLIDAY_FOYER, TREE_VIEW, nearbyChest, type HolidayChest } from './holidayLayout';
import { PLAYER_SPEED, PLAYER_SPRINT_SPEED, hallObstacles, HALLS, hallLinks, hallLinkAt, stairWindowLink, playerHallArrival, inHallDoor, isExteriorHall, isCasinoFloor, type HallLink, activityHall, type HallId, SEATS, BAR_APPROACH, DRINKS, atBar, type PlayerAction, type PlayerView, type NetworkCommands } from '../shared/world';
import { findPath, walkable, WORLD, type Point, type Obstacle } from './navigation';

import { playerLevelStatus } from '../ui/playerLevelStatus';
import { cutName } from '../ui/tableTexts';
import { CABINETS, cabinetsInHall, type Cabinet } from '../shared/cabinets';
import { parkTextures, savePhoneMemory } from './phoneTextures';
/** How high a jump lifts the drawn character above its shadow at the top of the arc. */
const JUMP_HEIGHT = 28;
export { CABINETS, type Cabinet };

function updatePlayerLabel(label: Phaser.GameObjects.Text | undefined, player: PlayerView, name: string, baseColor: string) {
  if (!label) return;
  const status = playerLevelStatus(player.level);
  const color = status?.legendary ? '#ffd575' : baseColor;
  if (label.style.backgroundColor !== color) label.setBackgroundColor(color);
  // Two names stand side by side at a table: only the short name fits, the sign above tells the rest.
  if (tableOfSeat(player.seat)) label.setText(cutName(player.name, 12) + (player.connected ? '' : translateText(' · нет связи')));
  else label.setText(status ? `${name} · ${translateText('ур.')} ${player.level}\n${status.symbol} ${status.title}` : name);
}

/** Armchairs and garden chairs: their seat point is the floor before the chair, the cushion is this much higher. */
const ARMCHAIR_SEATS=new Set(DECOR_SEATS.map(seat=>seat.id)),ARMCHAIR_SEAT_LIFT=12;
type Actor = { stairStep?:number;stairDirection?:number; hall: HallId; sprite: Phaser.GameObjects.Sprite; shadow: Phaser.GameObjects.Ellipse; blush: Phaser.GameObjects.Graphics; label?: Phaser.GameObjects.Text; x: number; y: number; path: Point[]; phase: number; nextMove: number; facing: Facing; skin: number; appearance: string; soberAt: number; moving: boolean; lastStep: number; motion: CharacterMotion; visualAt: number; visualX: number; visualY: number; seat: string; action: PlayerAction; drink: string; actionUntil: number; cabinet: string; gameReaction: string; gameReactionUntil: number; visualSeat: string; seatedAt: number;
  leapDebt?: number; leapSerial?: number; leapKind?: string; leapFromX?: number; leapFromY?: number; leapShown?: number;
  leap?: { kind: string; fromX: number; fromY: number; toX: number; toY: number; start: number; duration: number } };
export class RoomScene extends Phaser.Scene {
  player!: Actor;
  hall: HallId = 'arcade';
  obstacles: Obstacle[] = hallObstacles('arcade');
  private hallObjects = new Map<HallId, Phaser.GameObjects.GameObject[]>();
  private hallDetails = new Map<HallId, RoomDetails>();
  private holiday?: HolidayFoyer;
  private floorLife = new Map<HallId, FloorLife>();
  private street?: StreetRenderer;
  private streetPlay?: StreetPlay;
  private roofPlay?: StreetPlay;
  private roofFireworks?: RoofFireworks;
  private roofAtmosphere?: StreetAtmosphere;
  private streetPhoto?: StreetPhoto;
  private toiletPlay?: ToiletPlay;
  private emotes?: EmoteLayer;
  private matchBadges?: MatchBadges;
  private tables?: TableSigns;
  private toiletSelfie?: StreetPhoto;
  private streetPlayArrival?: { point: Point; arrive: () => void };
  private streetSnowmen: SnowmanView[] = [];
  private streetView=new StreetView();
  private streetKeyboardSide?:StreetSide;
  private lastStreetKeys='';
  private movementTarget?:Point;
  private rooftop?: RooftopRenderer;
  private toilet?:ToiletRenderer;
  private windowArrival?:{from:Point;startedAt:number;duration:number;render?:boolean};
  private heldWindowKeys=new Set<number>();
  private stairWindowApproachAt=0;
  private roofClickTarget?:Point;
  private roofClickRetryAt=0;
  private cardTables?: CardTablesRenderer;
  private cabinetStools = new Map<string, ReturnType<typeof drawCabinetStool>>();
  private switching=false;
  private pianoEffects=new Set<Phaser.GameObjects.GameObject>();
  onHall: (hall: HallId) => void = () => {};
  onElevator: () => void = () => {};
  onElevatorCancel: () => void = () => {};
  private guestRoutine=new AmbientGuests();
  private catRoutine = new CatRoutine();
  private catView = this.catRoutine.snapshot();
  private catRenderer?: CatRenderer;
  private catArtwork?: BackgroundImages;
  private decorationResumeAt = 0;
  private catUiAt = 0;
  private approachingCat = false;
  private catApproachAt = 0;
  onCat: () => void = () => {};
  onCatOpen: () => void = () => {};
  private guestViews:AmbientGuestView[]=this.guestRoutine.snapshot();
  private guests=new Map<string,Actor>();
  private guestMotion=new Map<string,NpcMotion<AmbientGuestView>>();
  private npcTimeline=new NpcTimeline();
  private npcSimulationAt=0;
  private guestsAt=0;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private marker!: Phaser.GameObjects.Arc;
  private halo!: Phaser.GameObjects.Ellipse;
  private near: Cabinet | null = null;
  private pendingCabinet: Cabinet | null = null;
  // A walk started on a phone still needs confirmation if the screen rotates en route.
  private confirmOnArrival = false;
  private lastNear = '';
  private locked = false;
  private securityLocked = false;
  private guard!: SecurityGuard;
  private securityDoor?: SecurityDoor;
  private selfId = "";
  private typing = false;
  private network?: NetworkCommands;
  private networkSelf?: PlayerView;
  private remotePlayers = new Map<string, { actor: Actor; target: PlayerView }>();
  onPlayer: (id: string, keyboard?: boolean) => void = () => {};
  private lastInput = '0,0';
  private lastInputAt = 0;
  private prediction = new MovementPrediction();
  private clickTargets = new ClickTargetScheduler();
  private afterMovement?: () => void;
  private cancelCabinetAdmission?: () => void;
  private predictionClock = performance.now();
  private correction = { x: 0, y: 0 };
  private pendingLeap?: LeapKind;
  private leapReadyAt = 0;
  private details?: RoomDetails;
  private bar!: Bar;
  private atelier?: TailorRenderer;
  private pendingLounge: string | null = null;
  private streetApproach?:{id:StreetResidentId;point:Point};
  private streetApproachCompleting=false;
  private elevatorApproachAt = 0;
  private followZoom = 1;
  private overview=false;
  private phoneZoom?: number;
  onHolidayChest: (chest: HolidayChest) => void = () => this.onNotice(translateText('Войди в аккаунт, чтобы открыть сундук.'));
  onBar: () => void = () => {};
  onToiletMerchant:()=>void=()=>{this.onNotice('Войди в аккаунт, чтобы заказать образ у Жоры.');};
  onAtelier: () => void = () => { this.onNotice('Войди в аккаунт, чтобы заказать образ в ателье.'); };
  onActivity: (id:ActivityId,keyboard?:boolean,table?:GameTable) => void = () => {};
  onApproach: (id: string) => void = () => {};
  onNotice: (text: string) => void = () => {};
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private nextTextureCleanup = 0;
  private portraitFrames = new Map<string, string>();
  private sobrietyBadgeAt = 0;
  private onNear: (cabinet: Cabinet | null) => void;
  private onPlay: (cabinet: Cabinet) => void;
  private onReady: () => void;
  private onFailed: (error: unknown) => void;
  private onProgress: (share: number) => void;
  private onWeak: () => void;
  constructor(options: { onNear: (cabinet: Cabinet | null) => void; onPlay: (cabinet: Cabinet) => void; onReady: () => void; onFailed: (error: unknown) => void; onProgress: (share: number) => void; onWeak: () => void }) {
    super('room'); this.onNear = options.onNear; this.onPlay = options.onPlay; this.onReady = options.onReady;
    this.onFailed = options.onFailed; this.onProgress = options.onProgress; this.onWeak = options.onWeak;
  }
  preload() {
    savePhoneMemory(this.game);
    guardLoading(this, { onProgress: share => this.onProgress(share * .9), onWeak: this.onWeak, onFail: this.onFailed });
    preloadToiletResident(this);
    preloadToiletMerchant(this);
    preloadHouseGuard(this);
    preloadBackupGuards(this);
    preloadRoyalBarArt(this);
    this.load.image(ATELIER_TEXTURE, ATELIER_SPRITE);
    this.load.image(ATELIER_EMPTY_TEXTURE, ATELIER_EMPTY_SPRITE);
    this.load.spritesheet(TAILOR_TEXTURE, TAILOR_SPRITE, { frameWidth: 256, frameHeight: 384 });
    preloadCabinetArtwork(this);
  }
  private loadCatArtwork() {
    this.catArtwork = new BackgroundImages({ [CAT_TEXTURE]: catImages.body, [CAT_HABITS_TEXTURE]: catImages.habits,
      [CAT_CLIMB_TEXTURE]: catImages.climb, [CAT_SCRATCH_TEXTURE]: catImages.scratch, [CAT_WALK_TEXTURE]: catImages.walk },
      (key, image) => { this.textures.addImage(key, image); }, () => { this.catRenderer = new CatRenderer(this); });
    if (this.decorationResumeAt > performance.now()) this.catArtwork.pause(this.decorationResumeAt - performance.now());
    this.catArtwork.start();
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.catArtwork?.destroy());
  }
  deferDecorations(ms = 12000) { this.decorationResumeAt = Math.max(this.decorationResumeAt, performance.now() + ms); this.catArtwork?.pause(ms); }
  create() {
    skipOffscreen(this);
    prepareToiletResident(this);
    // The artwork is painted in small steps: all of it at once froze a phone for seconds. `update` waits for the player.
    let closed = false;
    this.events.once(Phaser.Scenes.Events.DESTROY, () => { closed = true; });
    const guests = new Set(this.guestViews.filter(view => view.hall === 'arcade').map(view => view.skin));
    void inTurns([
      () => createDetailedArt(this),
      () => createHallArt(this, 'arcade', ART_RESOLUTION),
      ...ARCADE_FIGURES.map(figure => () => { figureTexture(this, figure); }),
      ...[...guests].map(skin => () => { characterTexture(this, skin); }),
      () => { characterTexture(this, 0, '', true); },
      () => this.buildHall('arcade'),
      () => this.open(),
    ], () => !closed, share => this.onProgress(.9 + share * .1)).catch(this.onFailed);
  }
  /** Everything on the first floor is ready. */
  private open() {
    this.showHall('arcade');
    this.marker = this.add.circle(0, 0, 12, COLORS.lime, .08).setStrokeStyle(1.5, COLORS.lime, .8).setVisible(false).setDepth(1);
    this.halo = this.add.ellipse(540, 572, 48, 19, COLORS.lime, .11).setStrokeStyle(1, COLORS.lime, .7);
    this.player = this.actor(540, 570, 0, translateText('Вы'), true);
    this.cameras.main.setBounds(0,HALL_WALL.viewTop,WORLD.width,WORLD.height-HALL_WALL.viewTop).startFollow(this.player.sprite,false,1,1);
    this.scale.on(Phaser.Scale.Events.RESIZE,this.resizeView,this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN,()=>{this.onElevatorCancel();this.clickTargets.cancel();this.afterMovement=undefined;this.scale.off(Phaser.Scale.Events.RESIZE,this.resizeView,this);});
    this.resizeView();
    this.syncGuests(this.guestViews);
    this.keys = this.input.keyboard!.addKeys('W,A,S,D,UP,DOWN,LEFT,RIGHT,E,SPACE,SHIFT') as Record<string, Phaser.Input.Keyboard.Key>;
    this.input.keyboard!.on('keyup',(event:KeyboardEvent)=>this.heldWindowKeys.delete(event.keyCode));
    this.input.keyboard!.on('keydown',(event:KeyboardEvent)=>{if(!event.repeat)this.heldWindowKeys.delete(event.keyCode);});
    this.input.keyboard!.on('keydown-E', (event:KeyboardEvent) => {if(!event.repeat)this.interact();});
    this.input.keyboard!.on('keydown-F', (event:KeyboardEvent) => {if(!event.repeat&&!this.locked&&!this.typing&&!this.switching)this.snowPlay()?.throwForward();});
    // Space jumps and Shift + C slides; interaction stays on E and clicks.
    this.input.keyboard!.on('keydown-SPACE', (event:KeyboardEvent) => {if(!event.repeat)this.requestLeap('jump');});
    // Phaser keeps Space from pressing a focused page button only without modifiers; Shift+Space (run and jump) did press it.
    const spaceOnControl=(event:KeyboardEvent)=>{
      if(event.code!=='Space'||this.locked||this.typing||!this.input.keyboard?.manager.enabled)return;
      const target=event.target instanceof HTMLElement?event.target:null;
      if(!target||target.closest('dialog[open],input,textarea,select,[contenteditable="true"],[contenteditable=""]'))return;
      if(!target.closest('button,a[href],summary,[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="menuitem"]'))return;
      // Moving focus before keyup stops the button click; the event itself stays unhandled so Phaser still jumps.
      target.blur();document.querySelector<HTMLElement>('#game')?.focus({preventScroll:true});
    };
    window.addEventListener('keydown',spaceOnControl,true);
    this.events.once(Phaser.Scenes.Events.DESTROY,()=>window.removeEventListener('keydown',spaceOnControl,true));
    this.input.keyboard!.on('keydown-C', (event:KeyboardEvent) => {if(!event.repeat&&(event.shiftKey||this.keys.SHIFT!.isDown))this.requestLeap('slide');});
    new LeapControls(this, kind => this.requestLeap(kind));
    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer, objects: Phaser.GameObjects.GameObject[]) => {
      const aiming=this.snowPlay();
      if (aiming?.isAiming&&!this.locked&&!this.typing&&!pointer.rightButtonDown()) { aiming.aimAt(this.hall==='street'?this.streetView.world({x:pointer.worldX,y:pointer.worldY}):{x:pointer.worldX,y:pointer.worldY}); return; }
      if (this.locked || this.typing || objects.length || pointer.rightButtonDown()) return;
      this.pendingCabinet = null; this.pendingLounge = null;
      this.goTo(this.hall==='street'?this.streetView.world({x:pointer.worldX,y:pointer.worldY}):{x:pointer.worldX,y:pointer.worldY});
    });
    this.input.mouse?.disableContextMenu();
    this.game.events.on(Phaser.Core.Events.BLUR, () => { this.input.keyboard?.resetKeys(); this.player.path = []; this.marker.setVisible(false); this.endPrediction(); this.network?.stop(); });
    if (this.reducedMotion) this.tweens.pauseAll();
    const motionPreference=window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotion=()=>{this.reducedMotion=motionPreference.matches;if(this.reducedMotion)this.tweens.pauseAll();else this.tweens.resumeAll();};
    motionPreference.addEventListener('change',updateMotion);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN,()=>motionPreference.removeEventListener('change',updateMotion));
    this.guard = new SecurityGuard(this);
    this.onReady();
    this.time.delayedCall(0, () => this.loadCatArtwork());
  }
  /** The first character, for the picture in the page around the room. */
  portrait(){return this.textures.getBase64(characterTexture(this,0),'down-6');}
  /** Objects and artwork of a hall are made when it is first seen: all of them at once take over a gigabyte. */
  private buildHall(hall:HallId){
    if(this.hallObjects.has(hall))return;
    // The toilet window looks out on the roof.
    if(hall==='toilet')this.buildHall('roof');
    const shown=this.hall,before=new Set(this.children.list);
    this.hall=hall;
    this.drawHall(hall);
    this.hall=shown;
    const objects=this.children.list.filter(object=>!before.has(object));
    this.hallObjects.set(hall,objects);
    // Later objects cover earlier ones of equal depth, so people and marks stay above a new floor.
    const placed=new Set([...this.hallObjects.values()].flat());
    for(const object of this.children.list.filter(object=>!placed.has(object)))this.children.bringToTop(object);
    if(hall!==shown){this.showObjects(objects,false);this.floorLife.get(hall)?.setActive(false);}
    if(this.reducedMotion)this.tweens.pauseAll();
  }
  private showObjects(objects:Phaser.GameObjects.GameObject[],shown:boolean){
    for(const object of objects){
      (object as Phaser.GameObjects.Image).setVisible(shown);object.setActive(shown);
      if(object.input)object.input.enabled=shown;
    }
  }
  private drawHall(hall:HallId){
    if(hall==='street'){
      // While aiming a snowball, a click on a door, person, stair or bench is the target, not a walk.
      const unlessAiming=<T extends unknown[]>(action:(...args:T)=>void)=>(...args:T)=>{if(!this.streetPlay?.isAiming)action(...args);};
      this.street=new StreetRenderer(this,unlessAiming(()=>this.approachFloor('arcade')),unlessAiming((id:StreetResidentId)=>this.approachStreetResident(id)),unlessAiming((point:Point)=>this.useRoofStairs(point)),this.streetView,id=>{this.buildHall(id);return this.hallObjects.get(id);},unlessAiming(()=>this.useStairWindow(true)),unlessAiming((seats:readonly string[])=>this.approachStreetBench(seats)),()=>this.takeStreetPhoto());
      this.streetPhoto=new StreetPhoto(this,()=>this.takeStreetPhoto());
      this.streetPlay=new StreetPlay(this,this.snowHooks(point=>this.street?.snowLanded(point)));
      this.streetPlay.setSnowmen(this.streetSnowmen);
      return;
    }
    if(hall==='roof'){
      const unlessAimingOnRoof=<T extends unknown[]>(action:(...args:T)=>void)=>(...args:T)=>{if(!this.roofPlay?.isAiming)action(...args);};
      this.rooftop=new RooftopRenderer(this,unlessAimingOnRoof(()=>this.approachFloor('street')),unlessAimingOnRoof(()=>this.approachFloor('toilet')),unlessAimingOnRoof((seats:readonly string[])=>this.approachStreetBench(seats)));
      const launch=()=>{this.network?.street?.('firework');};
      this.roofPlay=new StreetPlay(this,this.snowHooks(()=>{}),{hall:'roof',kiosk:false,roll:false,extra:{id:'roof-firework',label:()=>translateText('Запустить фейерверк · E'),visible:self=>nearFireworks(self),run:launch}});
      this.roofAtmosphere=new StreetAtmosphere(this,{lights:false,pigeons:false});
      this.roofFireworks=new RoofFireworks(this,unlessAimingOnRoof(()=>{if(this.locked||this.typing||this.switching)return;this.pendingCabinet=null;this.pendingLounge='street-play';this.streetPlayArrival={point:ROOF_FIREWORKS.approach,arrive:launch};this.goTo(ROOF_FIREWORKS.approach);}));
      return;
    }
    if(hall==='toilet'){
      this.toilet=new ToiletRenderer(this,()=>this.approachFloor('roof'),this.rooftop?.mapCanvas,()=>this.approachFloor('github'),()=>this.approachToiletMerchant());
      const snow=this.snowHooks(()=>{});
      this.toiletPlay=new ToiletPlay(this,{send:type=>snow.send(type),approach:snow.approach,sit:seat=>this.approachSeat(seat),stand:()=>this.stand(),selfie:()=>this.takeMirrorSelfie(),online:snow.online});
      this.toiletSelfie=new StreetPhoto(this,()=>this.takeMirrorSelfie(),'mirror');
      return;
    }
    createHallArt(this,hall,ART_RESOLUTION);
    this.drawRoom();
    this.floorLife.set(hall,new FloorLife(this,hall,()=>this.reducedMotion,point=>{if(this.locked||this.typing||this.switching)return;this.pendingCabinet=null;this.pendingLounge=null;this.goTo(point);}));
    this.hallDetails.set(hall,new RoomDetails(this,cabinetsInHall(hall).filter(cabinet=>!isCardGame(cabinet.id)),hall));
    if(hall==='arcade'){this.bar=new Bar(this,id=>this.approachSeat(id),()=>this.approachBar());drawCatCare(this);this.atelier=drawAtelier(this,()=>this.approachAtelier());}
    drawActivities(this,(id,table)=>this.approachActivity(id,table),hall);
    if(hall==='tables')this.referee=new Referee(this,()=>this.reducedMotion);
    for (const link of hallLinks(hall)) this.drawDoor(link);
    if(hall==='github')drawCardStairWindow(this,()=>this.useStairWindow(true));
    drawElevator(this, hall, () => this.approachElevator());
    if(hall==='arcade')this.securityDoor=new SecurityDoor(this);
  }
  private changeHall(hall:HallId){
    if(this.network||this.locked||this.isHuggingCat()||this.switching||hall===this.hall||!inHallDoor(this.player))return;
    this.endPrediction();this.pendingCabinet=null;this.pendingLounge=null;this.player.path=[];this.marker.setVisible(false);
    const link=hallLinkAt(this.player);if(!link||link.target!==hall)return;
    if(this.hall==='street'&&link.target==='roof'&&this.player.stairStep!==ROOF_STAIR_ROUTE.length)return;
    const previousHall=this.hall;
    const arrival=playerHallArrival(this.hall,link);
    if(hall==='street')this.streetView.arrive(arrival);
    this.showHall(hall);Object.assign(this.player,arrival,{hall,seat:'',action:'idle',drink:'',actionUntil:0,moving:false});
    this.beginWindowArrival(previousHall,hall);
    this.syncGuests(this.guestViews);
  }
  private drawDoor(link:HallLink){
    if(link.target==='toilet'){
      drawCardToiletDoor(this,()=>this.approachFloor('toilet'));
      return;
    }
    if(link.target==='street'){
      drawCasinoStreetExit(this,link.door,()=>this.approachFloor('street'));
      return;
    }
    const destination=HALLS[link.target],doorLabel=destination.floor!==HALLS[this.hall].floor?translateText('ЭТАЖ ')+destination.floor:translateText('ЗАЛ ')+destination.number,g=this.add.graphics().setDepth(225);
    if(link.door.facing==='up') {
      // The near wall is cut away so the doorway stays readable from above.
      const offset=link.door.entry.y-640;g.setDepth(2).setPosition(0,offset);
      g.fillStyle(0x171a28).fillRect(844,635,112,48);
      g.fillStyle(0x315c64).fillRect(860,637,80,40);
      g.fillStyle(0x73d4ca,.14).fillTriangle(860,640,940,640,965,586).fillTriangle(860,640,965,586,835,586);
      g.lineStyle(2,0x68c7c1).lineBetween(860,641,940,641);
      g.fillStyle(0xb38a53).fillRect(839,632,12,49).fillRect(949,632,12,49);
      g.fillStyle(0xf5d369).fillRect(847,633,4,43).fillRect(949,633,4,43);
      g.fillStyle(0x65b8b2).fillRect(851,658,98,7);
      if(destination.floor!==HALLS[this.hall].floor)for(let y=643;y<=672;y+=7)g.lineStyle(2,0xb7cec0).lineBetween(862,y,938,y);
      this.add.text(900,612+offset,doorLabel,{fontFamily:'Arial',fontSize:'15px',fontStyle:'bold',color:'#342f2a',backgroundColor:'#f5d369',padding:{x:10,y:5}}).setOrigin(.5).setDepth(3);
      this.add.zone(link.door.click.x,link.door.click.y,122,70).setDepth(680).setInteractive({useHandCursor:true}).on('pointerdown',()=>{this.pendingCabinet=null;this.pendingLounge=null;this.goTo(link.door.entry);});
      return;
    }
    g.setPosition(link.door.entry.x-900,HALL_WALL.doorOffset);
    g.fillStyle(0x342f2a).fillRoundedRect(839,79,122,155,6);
    g.fillStyle(0xb38a53).fillRoundedRect(846,88,108,143,4);
    g.fillStyle(0x302637).fillRect(854,97,92,132);
    g.fillStyle(0x315c64).fillRect(860,105,80,118);
    g.lineStyle(2,0x68c7c1).strokeRect(865,110,70,107);
    g.fillStyle(0x6bc8c2).fillRect(858,98,4,127);g.fillRect(938,98,4,127);
    g.fillStyle(0xf5d369).fillRect(850,94,4,133);g.fillRect(946,94,4,133);g.fillRect(850,94,100,4);
    g.fillStyle(0x65b8b2).fillRect(846,227,108,7);
    if(destination.floor!==HALLS[this.hall].floor)for(let y=186;y<=220;y+=7)g.lineStyle(2,0xb7cec0).lineBetween(866,y,934,y);
    const floor=this.add.graphics().setDepth(1).setPosition(link.door.entry.x-900,HALL_WALL.doorOffset);
    floor.fillStyle(0x73d4ca,.12).fillTriangle(853,236,947,236,975,303);floor.fillTriangle(853,236,975,303,825,303);
    this.add.text(link.door.entry.x,68+HALL_WALL.doorOffset,doorLabel,{fontFamily:'Arial',fontSize:'19px',fontStyle:'bold',color:'#342f2a',backgroundColor:'#f5d369',padding:{x:12,y:6}}).setOrigin(.5).setDepth(226);
    this.add.text(link.door.entry.x,159+HALL_WALL.doorOffset,destination.name.replace(translateText(' и '),translateText('\nи ')).replace(translateText(' на '),translateText('\nна ')),{fontFamily:'Arial',fontSize:'13px',fontStyle:'bold',align:'center',color:'#ecf8dc',wordWrap:{width:80}}).setOrigin(.5).setDepth(226);
    this.add.zone(link.door.entry.x,166+HALL_WALL.doorOffset,116,158).setDepth(230).setInteractive({useHandCursor:true}).on('pointerdown',()=>{this.pendingCabinet=null;this.pendingLounge=null;this.goTo(link.door.entry);});
  }
  private showHall(hall:HallId){
    parkTextures(this,new Set([...this.hallObjects].filter(([id])=>id!==hall).flatMap(([,objects])=>objects)));
    this.buildHall(hall);
    this.roofClickTarget=undefined;
    this.clickTargets.reset();
    for(const effect of this.pianoEffects){this.tweens.killTweensOf(effect);effect.destroy();}this.pianoEffects.clear();
    this.hall=hall;this.obstacles=hallObstacles(hall);this.details=this.hallDetails.get(hall)!;
    document.querySelector<HTMLElement>('.room-panel')!.dataset.location=hall;
    for(const [id,objects] of this.hallObjects)this.showObjects(objects,id===hall);
    this.street?.setActive(hall==='street');
    this.streetPlay?.setActive(hall==='street');
    this.emotes?.setActive();
    for(const [id,life] of this.floorLife)life.setActive(id===hall);
    this.roofPlay?.setActive(hall==='roof');this.toiletPlay?.setActive(hall==='toilet');this.roofFireworks?.setActive(hall==='roof');
    this.near=null;this.lastNear='';this.onNear(null);gameAudio.setHall(hall);this.onHall(hall);
    if(this.player)this.resizeView();
  }
  getTailorState() { return this.atelier?.getState() ?? null; }
  getStreetMapArt() { return this.street?.mapCanvas; }
  getRoofMapArt() { return this.rooftop?.mapCanvas; }
  getToiletMapArt(){return this.toilet?.mapCanvas;}
  private beginWindowArrival(from:HallId,to:HallId){
    const roofToilet=from==='roof'&&to==='toilet'||from==='toilet'&&to==='roof';
    if(from==='github'&&to==='street'||roofToilet)this.releaseWindowMovement();
    if(this.reducedMotion)return;
    if(from==='street'&&to==='github'){
      this.windowArrival={from:{x:STAIR_WINDOW.interior.x,y:177},startedAt:this.time.now,duration:500};this.switching=true;return;
    }
    if(from==='github'&&to==='street'){
      const w=stairWindowFrame(this.streetView);
      this.windowArrival={from:{x:w.x+128,y:w.y+176},startedAt:this.time.now,duration:500,render:true};this.switching=true;return;
    }
    if(!roofToilet)return;
    this.windowArrival={from:to==='toilet'?{x:156,y:244}:{x:850,y:530},startedAt:this.time.now,duration:240};
    this.switching=true;
  }
  setOverview(value:boolean){this.overview=value;if(this.hall==='street')this.streetView.configure(this.player,value);document.querySelector<HTMLElement>('.room-panel')!.dataset.overview=String(value);this.resizeView();}
  setDealerAction(gameId: string, action: DealerAction) { this.cardTables?.setAction(gameId, action); }
  setPhoneZoom(zoom?: number) {
    const changed = Boolean(zoom) !== Boolean(this.phoneZoom);
    this.phoneZoom = zoom;
    if (changed && this.networkSelf) this.updateSelfLabel(this.networkSelf);
    this.resizeView();
  }
  private updateSelfLabel(self: PlayerView) {
    if (this.phoneZoom) this.player.label?.setText(language === 'en' ? 'You' : 'Вы');
    else updatePlayerLabel(this.player.label, self, tr`${self.name} · вы${self.ears?' 🙉':''}`, '#f5d369');
  }
  get pursued() {
    return !!this.selfId && this.guard.getState().some(g => g.target === this.selfId && g.hall === this.hall);
  }
  /** Where a character of this hall is on the page, from the top of the name to the feet. */
  playerAnchor(id: string): { x: number; top: number; bottom: number } | null {
    const actor = id === this.selfId ? this.player : this.remotePlayers.get(id)?.actor;
    if (!actor?.sprite.visible || this.overview) return null;
    const bounds = actor.sprite.getBounds(), label = actor.label?.visible ? actor.label.getBounds().top : bounds.top;
    return this.pageAnchor(actor.sprite.x, Math.min(label, bounds.top), bounds.bottom);
  }
  tableAnchor(id: ActivityId, at?: GameTable) { const b = at ? tableArea(at) : tableBounds(id); return this.overview || activityHall(id) !== this.hall ? null : this.pageAnchor(b.x + b.w / 2, b.y - 8, b.y + b.h + 34); }
  private pageAnchor(x: number, top: number, bottom: number) {
    const camera = this.cameras.main, canvas = this.game.canvas.getBoundingClientRect(), scale = canvas.width / this.scale.gameSize.width;
    const pageY = (y: number) => canvas.top + (camera.y + (y - camera.worldView.y) * camera.zoom) * scale;
    return { x: canvas.left + (camera.x + (x - camera.worldView.x) * camera.zoom) * scale, top: pageY(top), bottom: pageY(bottom) };
  }
  /** What the hall sees above a table where somebody waits for an opponent. */
  setTableSigns(signs: ReadonlyMap<string, TableSign>) { this.tableSigns = signs; }
  private tableSigns: ReadonlyMap<string, TableSign> = new Map();
  /** Which tables are held, by whom and for how long. */
  readonly tableStatus = new TableStatus();
  private referee?: Referee;
  private updateReferee(delta: number) {
    if (this.hall !== 'tables' || !this.referee) return;
    const players = [...(this.networkSelf ? [{ id: this.selfId, x: this.player.x, y: this.player.y, seat: this.player.seat }] : []),
      ...[...this.remotePlayers].filter(([, { target }]) => target.hall === 'tables' && target.connected).map(([id, { actor }]) => ({ id, x: actor.x, y: actor.y, seat: actor.seat }))];
    this.referee.update(delta, { rows: this.tableStatus.rows, late: this.tableStatus.late, players, now: Date.now() });
  }
  wave() { return this.emotes?.use('wave') ?? false; }
  setInviteMark(id: string, game?: PvpGameId) { this.inviteMark = { id, game }; }
  private inviteMark: { id: string; game?: PvpGameId } = { id: '' };
  phoneGuests() {
    return [...this.remotePlayers.values()].map(({ target }) => target)
      .filter(p => p.connected && p.hall === this.hall && !p.playing && !p.activity);
  }
  get phoneAction() {
    if (this.overview) return 'follow';
    if (this.player.path.length) return 'stop';
    if (this.player.seat) return 'stand';
    if (this.nearbyHolidayChest()) return 'chest';
    if (this.hall === 'arcade' && atBar(this.player)) return 'talk';
    if (this.near) return 'play';
    if (atElevator(this.player)) return 'lift';
    return this.hall === 'arcade' ? 'bar' : 'routes';
  }
  usePhoneAction() {
    if (!this.phoneZoom || this.locked || this.typing || this.switching) return;
    switch (this.phoneAction) {
      case 'stop':
        this.pendingCabinet = this.pendingLounge = null;
        this.finishMovement(() => this.network?.stop());
        break;
      case 'stand': this.stand(); break;
      case 'chest': this.interact(); break;
      case 'bar': case 'talk': this.approachBar(); break;
      case 'lift': this.openElevator(); break;
      case 'play':
        if (this.near && !this.cabinetOccupant(this.near.id)) {
          this.player.facing = 'up';
          this.onPlay(this.near);
        }
        break;
    }
  }
  private resizeView(){
    const width=this.scale.gameSize.width,height=this.scale.gameSize.height;
    const displayZoom=this.scale.zoom;
    const frame=this.hall==='toilet'?TOILET:this.hall==='roof'?ROOF:this.hall==='street'?this.streetView.size:this.overview&&this.hall==='arcade'?ARCADE_OVERVIEW_SIZE:{width:hallWidth(this.hall),height:WORLD.height};
    const viewTop=this.hall==='toilet'?TOILET.viewTop:HALL_WALL.viewTop;
    const fit=Math.min(width/(frame.width-40),height/(frame.height-viewTop-50));
    const followZoom=Phaser.Math.Clamp(Math.min(width*displayZoom/1000,height*displayZoom/760),.8,1.3)/displayZoom;
    this.followZoom = this.overview ? fit : Math.max(fit, this.phoneZoom ? this.phoneZoom / displayZoom : followZoom);
    const zoom = this.followZoom;
    const viewWidth=width/zoom,viewHeight=height/zoom;
    const top=this.hall==='street'&&!this.overview&&this.streetView.side==='rear'?Math.min(HALL_WALL.viewTop,this.streetView.roofEdge-320):viewTop;
    const camera=this.cameras.main.setSize(width,height).setZoom(zoom).setBounds(
      Math.min(0,(frame.width-viewWidth)/2),Math.min(top,(frame.height+top-viewHeight)/2),
      Math.max(frame.width,viewWidth),Math.max(frame.height-top,viewHeight));
    if(this.overview){camera.stopFollow();camera.centerOn(frame.width/2,(frame.height+viewTop)/2);}
    else if(this.player)camera.startFollow(this.player.sprite,false,1,1,0,this.hall==='street'?Math.min(140,Math.max(60,viewHeight*.18)):0);
  }
  private drawRoom() {
    const g = this.add.graphics();
    const r = (color: number, x: number, y: number, w: number, h: number, a = 1) => g.fillStyle(color, a).fillRect(x, y, w, h);
    // Night scenery and flat colored paper preserve the cartoon silhouette.
    // The card floor is narrower than the shared world; everything is framed by its own right wall.
    const W=hallWidth(this.hall);
    r(0x191d35, 0, HALL_WALL.viewTop, W, WORLD.height-HALL_WALL.viewTop);
    for(let n=0;n<31;n++){
      const x=25+(n*137)%1030,y=HALL_WALL.viewTop+9+(n*19)%46;
      r(n%3?0x8990b6:0xf2d69c,x,y,n%3?2:3,2);
    }
    g.fillStyle(0xf8df9e).fillCircle(1008,29,17);
    g.fillStyle(0x191d35).fillCircle(1016,23,15);
    g.fillStyle(0x35455a).fillTriangle(0,170,170,2,370,170);
    g.fillStyle(0x909eb6).fillTriangle(110,60,170,2,240,60);
    g.fillStyle(0x303e54).fillTriangle(700,175,895,0,1080,175);
    g.fillStyle(0x909eb6).fillTriangle(831,58,895,0,956,58);
    r(0x929bad,0,180,W,WORLD.height-180);
    for(const x of [15,W-18])for(const y of [120,370,600,950,1240]){
      r(0x503d40,x-3,y,6,34);
      g.fillStyle(0x294c4c).fillTriangle(x-22,y+18,x,y-43,x+22,y+18);
      g.fillStyle(0xbac1ce).fillTriangle(x-12,y-15,x,y-43,x+12,y-15);
    }
    r(0x211e2c,35,58,W-70,WORLD.height-108);
    r(0x78523f,39,62,W-78,WORLD.height-116);
    const floorImage=this.add.image(FLOOR.x,FLOOR.y,'club-floor-'+this.hall).setOrigin(0).setDisplaySize(FLOOR.width,FLOOR.height).setDepth(.01);
    const wallImage=this.add.image(55,HALL_WALL.top,'club-wall-'+this.hall).setOrigin(0).setDisplaySize(FLOOR.width,HALL_WALL.height).setDepth(.02);
    if(W<WORLD.width)for(const image of [floorImage,wallImage])image.setCrop(0,0,image.frame.width*(W-110)/FLOOR.width,image.frame.height);
    const casino=this.hall==='arcade';
    r(casino?0x3c1829:0x3a322a,40,HALL_WALL.top,14,WORLD.height-67-HALL_WALL.top);r(casino?0xf1c679:0x948269,49,HALL_WALL.top,3,WORLD.height-67-HALL_WALL.top);
    r(casino?0x3c1829:0x3a322a,W-53,HALL_WALL.top,15,WORLD.height-67-HALL_WALL.top);r(casino?0xf1c679:0x948269,W-50,HALL_WALL.top,3,WORLD.height-67-HALL_WALL.top);
    r(casino?0x271921:0x332e29,35,1320,W-69,17);r(casino?0xd7aa58:0x8f7958,35,1320,W-69,3);
    drawHallIdentity(this,this.hall);
    drawClubFloor(this,this.hall,id=>this.approachSeat(id),()=>this.approachLuelonZone());
    if (casino && HOLIDAY_FOYER) this.holiday = new HolidayFoyer(this, chest => this.approachTree(chest));
    const cardTables = cabinetsInHall(this.hall).filter(cabinet=>isCardGame(cabinet.id));
    if (cardTables.length) {
      this.cardTables = new CardTablesRenderer(this, cardTables, id=>this.approach(id), object=>{
        const hall=this.hallObjects.get('github');
        if(hall){hall.push(object);this.showObjects([object],this.hall==='github');}
      });
      for (const [id, stool] of this.cardTables.stools) this.cabinetStools.set(id, stool);
    }
    cabinetsInHall(this.hall).forEach(cabinet => {
      if (isCardGame(cabinet.id)) return;
      this.cabinetStools.set(cabinet.id, drawCabinetStool(this, cabinet, () => this.approach(cabinet.id)));
      const i = CABINETS.indexOf(cabinet);
      this.add.ellipse(cabinet.x, cabinet.y + 7, 121, 42, cabinet.color, .13);
      const glow = this.add.ellipse(cabinet.x, cabinet.y - 10, 72, 30, cabinet.color, .16);
      this.tweens.add({ targets: glow, alpha: .4, duration: 1600 + i * 210, yoyo: true, repeat: -1 });
      const machine = this.add.image(cabinet.x, cabinet.y, `cabinet-${i}`).setOrigin(.5, 1).setDisplaySize(CABINET_SIZE.width*CABINET_SCALE,CABINET_SIZE.height*CABINET_SCALE).setDepth(cabinet.y);
      if (cabinet.demo) addDemoCabinetArt(this, cabinet);
      machine.setInteractive({ useHandCursor: true }).on('pointerdown', () => this.approach(cabinet.id));
      const lamp = this.add.rectangle(cabinet.x + 21, cabinet.y - 19, 3, 2, cabinet.color).setDepth(cabinet.y + 1);
      this.tweens.add({ targets: lamp, alpha: .25, duration: 500 + i * 330, yoyo: true, repeat: -1 });

    });
    if(this.hall==='tables')PLANTS.forEach((p,i) => this.prop(plantTexture(this.hall,i),p.x,p.y,p.scale));
  }

  private prop(key: string, x: number, y: number, scale: number) {
    this.add.image(x, y, key).setOrigin(.5, 1).setDisplaySize(62*scale,95*scale).setDepth(y);
  }
  /** A short paper-dust puff when an outfit gets on or off its animal, vehicle or floating object. */
  private mountPuff(x: number, y: number, depth: number) {
    for (let i = 0; i < 5; i++) {
      const angle = Math.PI * (.15 + i * .175), puff = this.add.circle(x, y - 6, 4, 0xf4ead2, .8).setDepth(depth + .2);
      this.tweens.add({ targets: puff, x: x + Math.cos(angle) * 20, y: y - 6 - Math.sin(angle) * 8, scale: 2, alpha: 0, duration: 320, ease: 'Quad.Out', onComplete: () => puff.destroy() });
    }
  }
  private actor(x: number, y: number, skin: number, name?: string, isPlayer = false, appearance = ''): Actor {
    const shadow = this.add.ellipse(x, y - 1, 30, 11, 0x171624, .3);
    const sprite = this.add.sprite(x, y, characterTexture(this, skin, appearance, isPlayer), 'down-6').setOrigin(.5, 1);
    const scale = characterScaleX(sprite.frame);
    sprite.setScale(scale, characterScaleY(appearance, scale));
    const blush = this.add.graphics().setVisible(false);
    const label = name ? this.add.text(x, y - 83, name, { fontFamily: 'Arial, sans-serif', fontSize: '11px', resolution: 2, color: '#342f2a', backgroundColor: isPlayer ? '#f5d369' : '#fff4d9', padding: { x: 8, y: 4 } }).setOrigin(.5) : undefined;
    let soberAt = 0;
    if (isPlayer) try { soberAt = Math.min(Date.now() + MAX_SOBER_TIME_MS, Number(localStorage.getItem('royal-offline-sober-at')) || 0); } catch { /* The demo can run without browser storage. */ }
    return { hall:this.hall, x, y, sprite, shadow, blush, label, path: [], phase: (x * 7 + y * 11 + skin * 17 + Array.from(name ?? '').reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 997, 0)) % 100, nextMove: 0, facing: 'down', skin, appearance, soberAt, moving: false, lastStep: 0, motion: createCharacterMotion(), visualAt: 0, visualX: x, visualY: y, seat: '', action: 'idle', drink: '', actionUntil: 0, cabinet: '', gameReaction: '', gameReactionUntil: 0, visualSeat: '', seatedAt: 0 };
  }
  goTo(point: Point, obstacles=this.obstacles) {
    this.roofClickTarget=undefined;
    if(this.hall==='street'&&(this.player.stairStep??0)>0){this.player.path=[];this.marker.setVisible(false);this.endPrediction();return;}
    this.movementTarget={...point};
    this.approachingCat = false;
    if (this.locked || this.isHuggingCat() || this.typing || this.switching || this.player.cabinet || this.networkSelf?.playing) return;
    if (this.network) {
      this.clickTargets.cancel(); this.afterMovement=undefined; this.endPrediction();
      if (!this.networkSelf) return;
      const origin = SEATS.find(seat => seat.id === this.player.seat)?.entry ?? this.player;
      this.player.path = findPath(origin, point, obstacles);
      this.marker.setPosition(point.x, point.y).setVisible(this.player.path.length > 0);
      return;
    }
    this.stand();
    const path = findPath(this.player, point, obstacles);
    if (!path.length) return;
    this.player.path = path; this.marker.setPosition(point.x, point.y).setVisible(true);
  }
  approach(id: string) {
    if (this.locked || this.isHuggingCat()) return;
    const occupant = this.cabinetOccupant(id);
    if (occupant) { this.onNotice(translateText('Это место уже занято: ') + occupant + translateText('. Выбери другую игру.')); return; }
    this.pendingLounge = null;
    const cabinet = cabinetsInHall(this.hall).find(c => c.id === id); if (!cabinet) return;
    this.confirmOnArrival = Boolean(this.phoneZoom);
    if (this.phoneZoom && this.overview) document.querySelector<HTMLButtonElement>('#room-overview')?.click();
    this.onApproach(id);
    this.pendingCabinet = cabinet; this.goTo(cabinetSeat(cabinet).entry);
  }
  approachLuelonZone() {
    if(this.hall!=='arcade'||this.locked||this.typing||this.switching)return;
    this.pendingCabinet=null;this.pendingLounge=null;
    if(this.overview){
      this.setOverview(false);
      const overview=document.querySelector<HTMLButtonElement>('#room-overview');
      if(overview){overview.setAttribute('aria-pressed','false');overview.textContent=translateText('Весь этаж');}
    }
    this.goTo(LUELON_NEW_ZONE.entrance);
    this.onNotice(translateText('Идём к нашим игровым автоматам рядом с баром.'));
  }
  approachFloor(target: HallId) {
    if (this.locked || this.isHuggingCat() || this.typing || this.switching) return;
    const link = hallLinks(this.hall).find(candidate => candidate.target === target); if (!link) return;
    this.pendingCabinet = null; this.pendingLounge = null;
    if(this.hall==='street'&&target==='roof'){
      if((this.player.stairStep??0)>0)return;
      const stairs=STREET_ROOF_STAIRS;
      this.pendingLounge='roof-stairs';
      // Approach the bottom from either side before walking up the steps.
      this.goTo(stairs.foot);
      return;
    }
    if(link.door===ROOF_TOILET||link.door===TOILET_WINDOW)this.releaseWindowMovement();
    this.goTo(link.door.entry);
  }
  private useRoofStairs(point:Point){
    if(this.hall!=='street'||this.locked||this.typing||this.isHuggingCat())return;
    const step=this.player.stairStep??0;
    if(!step){this.approachFloor('roof');return;}
    this.releaseWindowMovement();
    this.pendingCabinet=null;this.pendingLounge=null;this.player.path=[];this.marker.setVisible(false);
    if(canApproachStairWindow(this.player)){
      const p=ROOF_WINDOW_PLATFORM,junction=this.streetView.point(p.junction,true),end=roofWindowPlatformPosition(p.length);
      const projectedEnd=this.streetView.point(end,true);
      const platform=point.x>=Math.min(junction.x,projectedEnd.x)-32&&point.x<=Math.max(junction.x,projectedEnd.x)+32&&point.y>=junction.y-18&&point.y<=junction.y+24;
      if(platform||onRoofWindowPlatform(this.player)){
        const target=platform?{x:Math.max(Math.min(p.junction.x,end.x),Math.min(Math.max(p.junction.x,end.x),p.junction.x+(junction.x-point.x)/ROOF_STAIR_DRAW.widthScale)),y:p.junction.y}:ROOF_STAIR_ROUTE[p.index+(point.y<junction.y?1:-1)];
        const path=platform&&onRoofWindowPlatform(this.player)?[target]:[{...p.junction},{...target}];
        this.roofClickTarget={...target};this.releaseWindowMovement();this.finishMovement(()=>{if(this.hall==='street')this.player.path=path;});return;
      }
    }
    const here=this.streetView.point(this.player,true);
    const choice=roofStairOptions(this.player).map(option=>{
      const next=this.streetView.point(option.target,true),dx=next.x-here.x,dy=next.y-here.y,length=dx*dx+dy*dy;
      const progress=length?((point.x-here.x)*dx+(point.y-here.y)*dy)/length:0;
      const t=Math.max(0,Math.min(1,progress));
      return {option,progress,distance:(point.x-here.x-dx*t)**2+(point.y-here.y-dy*t)**2};
    }).filter(p=>p.progress>.03).sort((a,b)=>a.distance-b.distance)[0];
    if(!choice){this.endPrediction();return;}
    const target=choice.option.target;
    this.roofClickTarget={...target};
    this.finishMovement(()=>{
      if(this.hall!=='street')return;
      this.player.path=[{...target}];
    });
  }
  private useStairWindow(approach=false){
    this.roofClickTarget=undefined;
    if(this.locked||this.typing||this.switching||this.isHuggingCat()||this.player.cabinet||this.networkSelf?.playing||this.player.seat||this.player.action==='drink')return;
    if(!stairWindowLink(this.player)){
      if(approach&&this.hall==='github'){this.releaseWindowMovement();this.pendingCabinet=null;this.pendingLounge='stair-window';this.goTo(STAIR_WINDOW.entry);}
      else if(approach&&canApproachStairWindow(this.player)){
        this.releaseWindowMovement();
        this.pendingCabinet=null;this.pendingLounge='stair-window';
        const path=onRoofWindowPlatform(this.player)?[{...STAIR_WINDOW.outside}]:[{...STAIR_WINDOW.landing},{...STAIR_WINDOW.outside}];
        this.finishMovement(()=>{if(this.hall==='street')this.player.path=path;});
      }
      return;
    }
    this.releaseWindowMovement();
    this.pendingCabinet=null;this.pendingLounge=null;this.marker.setVisible(false);
    this.finishMovement(()=>{
      if(this.network){this.network.stairWindow?.();return;}
      const link=stairWindowLink(this.player);if(!link)return;
      const previous=this.hall,arrival=playerHallArrival(previous,link);
      if(link.target==='street')this.streetView.arrive(arrival);
      this.showHall(link.target);Object.assign(this.player,arrival,{hall:link.target,moving:false});
      this.beginWindowArrival(previous,link.target);this.syncGuests(this.guestViews);
    });
  }
  private releaseWindowMovement(){
    for(const name of ['W','A','S','D','UP','DOWN','LEFT','RIGHT']){
      const key=this.keys?.[name];if(key?.isDown){this.heldWindowKeys.add(key.keyCode);key.reset();}
    }
  }
  approachStreetResident(id:StreetResidentId){
    if(this.hall!=='street'||(this.player.stairStep??0)>0||this.locked||this.typing||this.switching||this.isHuggingCat()||this.player.cabinet||this.networkSelf?.playing)return;
    const point=this.street?.prepareApproach(id,this.player);if(!point)return;
    this.streetApproach={id,point};this.streetApproachCompleting=false;
    this.pendingCabinet=null;this.pendingLounge='street:'+id;this.goTo(point);
  }
  approachElevator() {
    if(!isCasinoFloor(this.hall))return;
    if (this.locked || this.isHuggingCat() || this.typing || this.switching || this.player.cabinet || this.networkSelf?.playing || this.player.action === 'drink') return;
    this.pendingCabinet = null;
    this.pendingLounge = 'elevator';
    this.elevatorApproachAt = this.time.now + 800;
    this.goTo(elevatorDock(this.hall).entry);
  }
  private openElevator() {
    const hall = this.hall;
    this.pendingLounge = null; this.player.path = [];
    this.finishMovement(() => {
      if (this.hall !== hall || this.locked || this.isHuggingCat() || !atElevator(this.player)) return;
      this.player.facing = elevatorDock(hall).facing === 'down' ? 'up' : 'down';
      this.network?.stop();
      this.onElevator();
    });
  }
  async travelByElevator(target: HallId): Promise<boolean> {
    const player = this.networkSelf ?? this.player;
    if (this.securityLocked || this.isHuggingCat() || !canTravelByElevator(player, target)) return false;
    if (this.network) return await this.network.elevator?.(target) ?? false;
    this.cancelMovement();
    const dock = elevatorDock(target);
    this.showHall(target);
    Object.assign(this.player, dock.arrival, { hall: target, facing: dock.facing, moving: false });
    this.animateActor(this.player, this.time.now, false);
    this.syncGuests(this.guestViews);
    return true;
  }
  /** Queues a jump or slide for the next movement step. Returns false when the character cannot leap now. */
  requestLeap(kind: LeapKind) {
    if (this.locked || this.typing || this.switching || this.overview || this.isHuggingCat() || this.player.cabinet || this.networkSelf?.playing
      || this.player.seat || this.player.action === 'drink' || (this.player.stairStep ?? 0) > 0 || performance.now() < this.leapReadyAt) return false;
    this.pendingLeap = kind;
    return true;
  }
  private nearbyHolidayChest() {
    if (!this.holiday || this.hall !== 'arcade' || this.isHuggingCat() || this.securityLocked) return;
    return nearbyChest(this.player);
  }
  approachTree(chest?: HolidayChest) {
    if (!this.holiday || this.hall !== 'arcade' || this.locked || this.typing || this.switching || this.isHuggingCat() || this.securityLocked) return;
    if (this.overview) document.querySelector<HTMLButtonElement>('#room-overview')?.click();
    this.pendingCabinet = null;
    this.pendingLounge = chest?.id ?? null;
    if (chest && this.nearbyHolidayChest() === chest) this.inspectChest(chest);
    else this.goTo(chest?.entry ?? TREE_VIEW);
  }
  private inspectChest(chest: HolidayChest) {
    this.pendingLounge = null;
    this.marker.setVisible(false);
    this.finishMovement(() => {
      this.network?.stop();
      if (this.nearbyHolidayChest() !== chest || this.locked || this.switching) return;
      this.player.facing = 'up';
      this.holiday?.inspect(chest, this.time.now);
      this.onHolidayChest(chest);
    });
  }
  interact() {
    if (this.locked || this.typing || this.switching) return;
    const chest = this.nearbyHolidayChest();
    if (chest) { this.inspectChest(chest); return; }
    if(this.hall==='roof'&&Math.hypot(this.player.x-ROOF_TOILET.entry.x,this.player.y-ROOF_TOILET.entry.y)<110){this.approachFloor('toilet');return;}
    if(this.hall==='roof'&&!this.isHuggingCat()&&this.roofPlay?.interact()){this.pendingLounge=null;return;}
    if(this.hall==='toilet'&&Math.hypot(this.player.x-TOILET_WINDOW.entry.x,this.player.y-TOILET_WINDOW.entry.y)<110){this.approachFloor('roof');return;}
    if(this.hall==='toilet'&&Math.hypot(this.player.x-TOILET_HALL_DOOR.entry.x,this.player.y-TOILET_HALL_DOOR.entry.y)<80){this.approachFloor('github');return;}
    if(this.hall==='toilet'&&!this.isHuggingCat()&&Math.hypot(this.player.x-TOILET_MERCHANT.x,this.player.y-TOILET_MERCHANT.y)<=TOILET_MERCHANT.interactionRadius){this.approachToiletMerchant();return;}
    if(this.hall==='toilet'&&!this.isHuggingCat()&&this.toiletPlay?.interact()){this.pendingLounge=null;return;}
    if(this.hall==='street'&&(this.player.stairStep??0)>0)return;
    if(this.hall==='street'&&!this.isHuggingCat()&&Math.hypot(this.player.x-STREET_ROOF_STAIRS.foot.x,this.player.y-STREET_ROOF_STAIRS.foot.y)<55){this.approachFloor('roof');return;}
    if(this.hall==='street'&&!this.isHuggingCat()&&this.streetPlay?.interact()){this.pendingLounge=null;return;}
    if(this.hall==='street'&&!this.isHuggingCat()&&this.street?.interact(this.player)){this.pendingLounge=null;this.finishMovement(()=>this.network?.stop());return;}
    if (!this.isHuggingCat() && atElevator(this.player)) { this.openElevator(); return; }
    const nearbyPlayer=[...this.remotePlayers.values()].map(p=>p.target).filter(p=>p.connected&&p.hall===this.hall&&!p.playing&&!p.activity)
      .sort((a,b)=>Math.hypot(a.x-this.player.x,a.y-this.player.y)-Math.hypot(b.x-this.player.x,b.y-this.player.y))[0];
    // At the counter E means Mira, even when other guests stand next to the player.
    if(nearbyPlayer&&Math.hypot(nearbyPlayer.x-this.player.x,nearbyPlayer.y-this.player.y)<110&&!this.isHuggingCat()&&!(this.hall==='arcade'&&atBar(this.player))) {this.onPlayer(nearbyPlayer.id,true);return;}
    if (this.hall==='arcade' && Math.hypot(this.player.x-ATELIER.entry.x,this.player.y-ATELIER.entry.y)<ATELIER.interactionRadius) { this.atelierGuide=false;this.onAtelier(); return; }
    if (this.isHuggingCat()) { this.onCatOpen(); return; }
    const cat=this.catInfo();
    if (cat.near&&!cat.busy) { this.onCatOpen(); return; }
    const table=this.hall==='tables'?GAME_TABLES.find(at=>{const entry=tableEntry(at);return Math.hypot(this.player.x-entry.x,this.player.y-entry.y)<45;}):undefined;
    if(table){this.onActivity(table.game,true,table);return;}
    const activity=(Object.keys(ACTIVITIES) as ActivityId[]).find(id=>!isTableGame(id)&&activityHall(id)===this.hall&&Math.hypot(this.player.x-ACTIVITIES[id].entry.x,this.player.y-ACTIVITIES[id].entry.y)<45);
    if(activity){this.onActivity(activity,true);return;}
    if (this.near) { this.player.facing = 'up'; this.onPlay(this.near); }
    else if (this.hall==='arcade'&&atBar(this.player)) this.onBar();
    else if (this.player.seat) this.stand();
    else { const seat = SEATS.filter(s=>s.kind!=='table'&&(s.hall??'arcade')===this.hall).find(s=>Math.hypot(s.entry.x-this.player.x,s.entry.y-this.player.y)<50); if(seat)this.approachSeat(seat.id); }
  }
  approachBar() {
    if(this.hall!=='arcade')return;
    if (this.locked || this.isHuggingCat() || this.typing) return;
    if (atBar(this.player)) { this.onBar(); return; }
    this.confirmOnArrival = Boolean(this.phoneZoom);
    this.pendingCabinet = null; this.pendingLounge = 'bar'; this.goTo(BAR_APPROACH);
  }
  private approachToiletMerchant(){
    if(this.hall!=='toilet'||this.locked||this.typing||this.switching||this.isHuggingCat())return;
    if(Math.hypot(this.player.x-TOILET_MERCHANT.x,this.player.y-TOILET_MERCHANT.y)<=TOILET_MERCHANT.interactionRadius){
      this.pendingCabinet=null;this.pendingLounge=null;this.player.path=[];this.marker.setVisible(false);
      this.finishMovement(()=>{this.network?.stop();if(this.hall==='toilet'){this.player.facing=this.player.x<TOILET_MERCHANT.x?'right':'left';this.toilet?.merchant.interact(this.player);this.onToiletMerchant();}});
      return;
    }
    this.pendingCabinet=null;this.pendingLounge='toilet-merchant';this.goTo(TOILET_MERCHANT.approach);
  }
  /** Shown on the hall map until the player reaches the counter. */
  atelierGuide=false;
  guideToAtelier() {
    if (this.locked || this.typing || this.switching) return;
    this.atelierGuide = true;
    if (this.hall === 'arcade') { this.approachAtelier(); return; }
    this.onNotice(translateText('Ателье на 1 этаже. Дорога до нужной двери отмечена на карте.'));
  }
  approachAtelier() {
    if (this.hall!=='arcade' || this.locked || this.isHuggingCat() || this.typing || this.switching) return;
    if (Math.hypot(this.player.x-ATELIER.entry.x,this.player.y-ATELIER.entry.y)<ATELIER.interactionRadius) { this.atelierGuide=false;this.onAtelier(); return; }
    this.pendingCabinet=null; this.pendingLounge='atelier'; this.goTo(ATELIER.entry);
  }
  /** Walks to a table. Without one: the own table, then somebody who waits for an opponent, then a free table, then the nearest. */
  approachActivity(id:ActivityId,at?:GameTable){
    if(this.locked||this.isHuggingCat()||this.typing||this.switching||activityHall(id)!==this.hall)return;
    if(isTableGame(id)){
      const far=(table:GameTable)=>Math.hypot(this.player.x-table.x,this.player.y-table.y),near=(list:readonly GameTable[])=>[...list].sort((a,b)=>far(a)-far(b))[0];
      const own=tableOfSeat(this.player.seat)?.table,all=tablesOf(id);
      const table=at??(own?.game===id?own:near(all.filter(item=>this.tableStatus.match(item.id)?.status==='open'))??near(this.tableStatus.free(id))??near(all)!);
      // The player already sits here. Walking would mean standing up.
      if(own===table){this.onActivity(id,false,table);return;}
      this.pendingCabinet=null;this.pendingLounge='activity:'+id+':'+table.id;this.goTo(tableEntry(table));return;
    }
    this.pendingCabinet=null;this.pendingLounge='activity:'+id;this.goTo(ACTIVITIES[id].entry);
  }
  pianoNote(note:number){
    if(this.reducedMotion||this.hall!=='arcade')return;
    const {x,y}=ACTIVITIES.piano.bounds;
    const glow=this.add.rectangle(x+9+(note-60)*5.4,y+51,4,9,0xc9f56b,.85).setDepth(y+63);
    this.tweens.add({targets:glow,alpha:0,duration:350,onComplete:()=>{glow.destroy();this.pianoEffects.delete(glow);}});
    const music=this.add.text(x+50,y+12,'♪',{fontFamily:'serif',fontSize:'18px',color:'#d6efac'}).setDepth(y+90);
    this.pianoEffects.add(glow);this.pianoEffects.add(music);
    this.tweens.add({targets:music,y:y-15,x:x+60,alpha:0,duration:700,onComplete:()=>{music.destroy();this.pianoEffects.delete(music);}});
  }
  approachStreetBench(seats: readonly string[]) {
    if (!isSnowHall(this.hall)||this.player.seat) return;
    const occupied = new Set([...this.remotePlayers.values()].map(p=>p.target.seat));
    const id = seats.find(seat=>!occupied.has(seat));
    if (id) this.approachSeat(id); else this.onNotice(translateText('На этой скамейке все места заняты.'));
  }
  takeStreetPhoto() {
    if (this.hall!=='street'||this.overview||(this.player.stairStep??0)>0) return;
    const camera=this.cameras.main,sprite=this.player.sprite;
    const center={x:(sprite.x-camera.worldView.x)*camera.zoom+camera.x,y:(sprite.y-40-camera.worldView.y)*camera.zoom+camera.y};
    this.streetPhoto?.take(center,this.player.label?.text.split('\n')[0].split(' · ')[0]||translateText('Игрок'),this.reducedMotion);
  }
  setStreetSnowmen(list: SnowmanView[]) { this.streetSnowmen = list; this.streetPlay?.setSnowmen(list); }
  streetSnowball(event: SnowballFlight) { if (this.hall!==(event.hall??'street')) return; (this.hall==='roof'?this.roofPlay:this.streetPlay)?.snowball(event); }
  toiletAct(event: ToiletActEvent) { if (this.hall==='toilet') this.toiletPlay?.act(event); }
  takeMirrorSelfie() {
    if (this.hall!=='toilet'||this.overview) return;
    const camera=this.cameras.main,sprite=this.player.sprite;
    const center={x:(sprite.x-camera.worldView.x)*camera.zoom+camera.x,y:(sprite.y-40-camera.worldView.y)*camera.zoom+camera.y};
    this.toiletSelfie?.take(center,this.player.label?.text.split('\n')[0].split(' · ')[0]||translateText('Игрок'),this.reducedMotion);
  }
  roofFirework(event: FireworkEvent) { if (this.hall==='roof') this.roofFireworks?.show(event); }
  private snowPlay() { return this.hall==='street'?this.streetPlay:this.hall==='roof'?this.roofPlay:undefined; }
  private snowHooks(landed: (point: Point) => void): StreetPlayHooks {
    return {
      send:(type,value)=>this.network?.street?.(type,value)??false,
      approach:(point,arrive)=>{ if(this.locked||this.typing||this.switching||this.isHuggingCat())return; this.pendingCabinet=null;this.pendingLounge='street-play';this.streetPlayArrival={point,arrive};this.goTo(point); },
      landed,
      focus:()=>this.game.canvas.focus({preventScroll:true}),
      stand:()=>this.stand(),
      online:()=>Boolean(this.network),
      selfId:()=>this.selfId||'local-player',
      notice:text=>this.onNotice(text),
      sound:(kind,point)=>gameAudio.effect(kind,Math.max(.12,1-Math.hypot(point.x-this.player.x,point.y-this.player.y)/700)),
    };
  }
  private updateSnowPlay(play: StreetPlay, view: PlayView, delta: number) {
    const self = this.networkSelf, now = Date.now();
    const actors: StreetPlayActor[] = [];
    const add = (id: string, actor: { sprite: Phaser.GameObjects.Sprite; seat: string; facing: string }, view?: { snowballs?: number; snowRoll?: number; snowHitUntil?: number }) => {
      if (!view) return;
      actors.push({ id, x: actor.sprite.x, y: actor.sprite.y, depth: actor.sprite.depth, visible: actor.sprite.visible, facing: this.streetView.facing(actor.facing as Facing), seated: Boolean(actor.seat),
        snowballs: view.snowballs ?? 0, snowRoll: view.snowRoll ?? 0, snowHit: (view.snowHitUntil ?? 0) > now });
    };
    add(this.selfId || 'local-player', this.player, self);
    for (const [id, remote] of this.remotePlayers) if (remote.target.hall === this.hall) add(id, remote.actor, remote.target);
    const me = self ? { x: this.player.x, y: this.player.y, hall: this.hall, facing: this.player.facing, stairStep: this.player.stairStep, seat: this.player.seat, action: this.player.action, playing: self.playing,
      snowballs: self.snowballs ?? 0, snowRoll: self.snowRoll ?? 0, snowFight: Boolean(self.snowFight) } : undefined;
    play.update(view, this.overview, delta, this.reducedMotion, me, actors);
  }
  approachSeat(id: string) {
    if (this.locked || this.isHuggingCat() || this.typing) return;
    const seat = SEATS.find(s=>s.id===id&&(s.hall??'arcade')===this.hall); if(!seat)return;
    this.pendingCabinet = null; this.pendingLounge = id; this.goTo(seat.entry);
  }
  sitAnywhere(kind: 'bar' | 'sofa') {
    const occupied = new Set([...this.remotePlayers.values()].map(p=>p.target.seat));
    const seat = SEATS.find(s=>s.kind===kind && (s.hall??'arcade')===this.hall && !occupied.has(s.id));
    if(seat)this.approachSeat(seat.id);else this.onNotice(translateText('Все места заняты. Попробуй чуть позже.'));
  }
  cabinetOccupant(id: string): string | undefined {
    return [...this.remotePlayers.values()].find(remote => remote.target.cabinet === id)?.target.name;
  }
  async beginCabinet(cabinet: Cabinet): Promise<boolean> {
    if (this.isHuggingCat()) return false;
    const occupant = this.cabinetOccupant(cabinet.id);
    if (occupant) { this.onNotice(translateText('Это место уже занято: ') + occupant + translateText('. Выбери другую игру.')); return false; }
    if (this.securityLocked || this.player.cabinet) return false;
    this.setLocked(true);
    if (this.network) {
      const accepted = await new Promise<boolean>(resolve => {
        let settled = false;
        const finish = (value: boolean) => { if (settled) return; settled = true; this.cancelCabinetAdmission = undefined; resolve(value); };
        this.cancelCabinetAdmission = () => finish(false);
        this.finishMovement(() => {
          if (settled) return;
          void (this.network!.cabinetPlay?.(cabinet.id) ?? Promise.resolve(false)).then(value => {
            if (settled) { if (value) this.network?.cabinetLeave?.(); }
            else finish(value);
          }, () => finish(false));
        });
      });
      if (this.securityLocked) { if (accepted) this.network.cabinetLeave?.(); return false; }
      return accepted;
    }
    const seat = cabinetSeat(cabinet);
    Object.assign(this.player, { x: seat.x, y: seat.y, seat: 'cabinet:' + cabinet.id, action: 'sit', facing: 'up', cabinet: cabinet.id, gameReaction: '', gameReactionUntil: 0, moving: false });
    this.cabinetStools.get(cabinet.id)?.setOccupied(true);
    return true;
  }
  endCabinet() {
    if (this.network) { this.network.cabinetLeave?.(); return; }
    const cabinet = CABINETS.find(c => c.id === this.player.cabinet);
    if (cabinet) { Object.assign(this.player, cabinetSeat(cabinet).entry); this.cabinetStools.get(cabinet.id)?.setOccupied(false); }
    Object.assign(this.player, { cabinet: '', seat: '', action: 'idle', gameReaction: '', gameReactionUntil: 0 });
  }
  async recoverPlayer(): Promise<boolean> {
    if (this.securityLocked || this.switching) return false;
    if (this.network) { this.cancelCabinetAdmission?.(); return await this.network.recover?.() ?? false; }
    const point = playerRecoveryPoint(this.hall);
    if (!point) return false;
    this.cancelCabinetAdmission?.(); this.clickTargets.reset(); this.prediction.reset(); this.afterMovement = undefined;
    this.pendingCabinet = null; this.pendingLounge = null;
    this.catRoutine.interact('release', this.catPerson());
    this.endCabinet();
    Object.assign(this.player, point, { path: [], seat: '', action: 'idle', drink: '', actionUntil: 0, moving: false, facing: 'down' });
    return true;
  }
  reactToGame(reaction: GameReaction) {
    const id = this.networkSelf?.cabinet || this.player.cabinet;
    if (!id || this.securityLocked) return;
    if (this.network) this.network.cabinetReaction?.(id, reaction);
    else { this.player.gameReaction = reaction; this.player.gameReactionUntil = Date.now() + 2400; }
  }
  stand() {
    if (this.player.cabinet || this.isHuggingCat()) return;
    if(this.network) { this.endPrediction(); this.network.stand(); return; }
    const seat=SEATS.find(s=>s.id===this.player.seat);
    if(seat){this.player.x=seat.entry.x;this.player.y=seat.entry.y;}
    this.player.seat='';this.player.action='idle';this.player.drink='';this.player.actionUntil=0;
  }
  orderDrink(id: string): boolean {
    const drink = DRINKS.find(d=>d.id===id);
    if(!this.player || this.isHuggingCat() || !drink || this.hall!=='arcade' || !atBar(this.player) || this.player.action==='drink' || this.securityLocked)return false;
    if(this.network){
      if(!this.networkSelf?.connected || this.networkSelf.playing)return false;
      this.endPrediction();this.network.drink(id);return true;
    }
    this.player.path=[];this.player.action='drink';this.player.drink=id;this.player.actionUntil=Date.now()+3200;
    this.player.soberAt = addDrink(this.player.soberAt, drink.strength);
    try { localStorage.setItem('royal-offline-sober-at', String(this.player.soberAt)); } catch { /* Drinking does not require browser storage. */ }
    return true;
  }
  getDialoguePlayer() {
    return { skin: this.player?.skin ?? 0, appearance: this.player?.appearance ?? '', soberAt: this.player?.soberAt ?? 0, action: this.player?.action ?? 'idle', drink: this.player?.drink ?? '', name: this.networkSelf?.name ?? translateText('Ты') };
  }
  getPortraitFrame(action: 'idle' | 'drink', index: number) {
    if (!this.player) return '';
    const stage = getIntoxication(this.player.soberAt).stage;
    const frameIndex = action === 'drink' ? 11 + index % 6 : 6 + index % 4;
    const generated = parseGeneratedAppearance(this.player.appearance);
    const ready = !generated || hasSkinSheet(generated.skinId);
    const key = `${characterBaseTexture(this.player.sprite.texture.key)}:${stage}:${frameIndex}:${ready}`;
    const cached = this.portraitFrames.get(key); if (cached) return cached;
    const canvas = createCharacterPortrait(this.player.skin, this.player.appearance, frameIndex, stage);
    const result = canvas.toDataURL(); this.portraitFrames.set(key, result); return result;
  }
  syncGuests(views:AmbientGuestView[]){
    this.guestViews=views;
    const active=new Set(views.filter(v=>v.hall===this.hall).map(v=>v.id));
    const counter=document.querySelector<HTMLElement>('.npc-count');
    const count=active.size+(this.hall==='street'?(this.street?.pedestrianCount??0):this.hall==='toilet'?2:0);
    if(counter){const label=(this.network?translateText('Игроки: ')+(counter.dataset.players??'0')+' · ':'')+translateText('НПС: ')+count;if(counter.textContent!==label)counter.textContent=label;}
    for(const [id,actor] of this.guests)if(!active.has(id)){actor.sprite.destroy();actor.shadow.destroy();actor.blush.destroy();actor.label?.destroy();this.guests.delete(id);this.guestMotion.delete(id);}
    for(const view of views){
      if(!active.has(view.id))continue;
      let actor=this.guests.get(view.id);
      if(!actor){actor=this.actor(view.x,view.y,view.skin);this.guests.set(view.id,actor);}
      if(this.network){
        let motion=this.guestMotion.get(view.id);
        if(!motion){motion=new NpcMotion<AmbientGuestView>({delayMs:0,isMoving:view=>view.moving});this.guestMotion.set(view.id,motion);}
        motion.push(view,this.guestsAt||this.npcSimulationAt||performance.now());
      }
    }
  }
  syncNpcTime(simulationAt: number, guestsAt: number) {
    if(simulationAt===0&&guestsAt===0){this.resetNpcMotion();return;}
    if(Number.isFinite(simulationAt)&&simulationAt>0){this.npcSimulationAt=simulationAt;this.npcTimeline.receive(simulationAt);}
    if(Number.isFinite(guestsAt)&&guestsAt>0)this.guestsAt=guestsAt;
  }
  syncMira(mira: MiraView) { this.bar?.sync(mira,this.npcSimulationAt||performance.now()); }
  setMiraAttention(phase: MiraAttention) {
    this.bar?.setAttention(phase);
    this.network?.miraAttention?.(phase);
  }
  syncGuards(guards: GuardView[]) { this.guard.sync(guards,this.npcSimulationAt||performance.now()); }
  private resetNpcMotion() {
    this.npcTimeline.reset();this.npcSimulationAt=0;this.guestsAt=0;this.guestMotion.clear();this.bar?.resetMotion();this.guard?.resetMotion();
  }
  isHuggingCat() { return this.catView.carriedBy === (this.selfId || 'local-player'); }
  private stopForCatHug() {
    this.approachingCat=false;this.pendingCabinet=null;this.pendingLounge=null;this.afterMovement=undefined;
    this.clickTargets.cancel();this.player.path=[];this.marker.setVisible(false);
    this.prediction.reset();this.correction={x:0,y:0};this.lastInput='0,0';
    this.input.keyboard?.resetKeys();this.player.facing='down';
    this.animateActor(this.player,this.time.now,false);
  }
  syncCat(cat: CatView) {
    const wasHugging=this.isHuggingCat();this.catView = cat;
    if(this.isHuggingCat()&&!wasHugging) {
      this.stopForCatHug();this.player.x=cat.x;this.player.y=cat.y;
    }
  }
  catInfo() {
    const cat = this.catView, player = this.player;
    const anchor = catApproachPoint(cat);
    const sameHall = cat.hall === this.hall, selfId = this.selfId || 'local-player';
    const near = Boolean(player && sameHall && Math.hypot(player.x-anchor.x,player.y-anchor.y) <= 100);
    return { cat: { ...cat }, near, sameHall, selfId, busy: this.locked || this.securityLocked || Boolean(player?.cabinet) || Boolean(player?.seat) || player?.action==='drink' || Boolean(this.networkSelf?.playing) || Boolean(this.networkSelf?.activity) };
  }
  approachCat() {
    if(this.isHuggingCat())return;
    if (this.catView.hall !== this.hall) {
      const link = hallLinks(this.hall).find(link => link.target === this.catView.hall) ?? hallLinks(this.hall)[0];
      this.approachFloor(link.target); this.approachingCat=true; return;
    }
    const anchor = catApproachPoint(this.catView);
    for (const [dx,dy] of [[0,30],[30,0],[-30,0],[0,-30],[0,0]]) {
      const point = { x: anchor.x+dx, y: anchor.y+dy };
      if (walkable(point.x,point.y,this.obstacles,18)) { this.pendingCabinet=null;this.pendingLounge=null;this.goTo(point);this.approachingCat=true;return; }
    }
  }
  catAction(action: CatAction) {
    if(action==='release'&&this.isHuggingCat()) {
      if(this.network)this.network.cat?.(action);
      else { const message=this.catRoutine.interact(action,this.catPerson());this.catView=this.catRoutine.snapshot();if(message)this.onNotice(message);this.onCat(); }
      return;
    }
    if (this.catInfo().busy || this.isHuggingCat() || this.typing || this.switching) return;
    if (action === 'pet' || action === 'feed' || action === 'hug') {
      this.approachingCat=false;this.player.path=[];this.network?.stop();this.marker.setVisible(false);
    }
    if (this.network) { this.finishMovement(()=>this.network?.cat?.(action)); return; }
    const person = this.catPerson();
    const message = this.catRoutine.interact(action,person);
    this.catView = this.catRoutine.snapshot();
    if(this.isHuggingCat())this.stopForCatHug();
    if (message) this.onNotice(message);
    this.onCat();
  }
  private catPerson(): CatPerson { return {id:'local-player',hall:this.hall,x:this.player.x,y:this.player.y,connected:true,playing:Boolean(this.player.cabinet),cabinet:this.player.cabinet,security:this.securityLocked?'locked':'',seat:this.player.seat,action:this.player.action}; }
  catPortrait() { return catImages.portrait; }
  setSecurity(locked: boolean) { this.securityLocked = locked; if(locked)this.onElevatorCancel(); this.setLocked(locked || Boolean(document.querySelector('dialog[open]'))); }
  setLocked(locked: boolean) {
    locked ||= this.securityLocked;
    this.clickTargets.cancel();
    this.endPrediction();
    if(locked)this.switching=false;
    this.locked = locked; this.player.path = []; this.pendingCabinet = null; this.pendingLounge = null; this.marker.setVisible(false);
    this.input.keyboard?.resetKeys();
    this.network?.stop();
    if (this.input.keyboard) {
      this.input.keyboard.enabled = !locked && !this.typing;
      this.input.keyboard.manager.enabled = !locked && !this.typing;
    }
    this.animateActor(this.player, this.time.now, false);
  }
  setTyping(typing: boolean) {
    // A repeated value must not drop the keys the player is holding.
    if (typing === this.typing) return;
    if (typing) { this.clickTargets.cancel(); this.endPrediction(); }
    this.typing = typing;
    this.input.keyboard?.resetKeys();
    if (this.input.keyboard) {
      this.input.keyboard.enabled = !typing && !this.locked;
      this.input.keyboard.manager.enabled = !typing && !this.locked;
    }
    if (typing) { this.marker.setVisible(false); this.player.path = []; this.pendingCabinet = null; this.pendingLounge = null; this.network?.stop(); this.lastInput = '0,0'; }
  }
  enableOnline(commands: NetworkCommands) {
    this.onElevatorCancel();
    this.resetNpcMotion();
    this.clickTargets.reset();
    this.prediction = new MovementPrediction(); this.correction = { x: 0, y: 0 };
    this.afterMovement = undefined;
    this.network = {
      inputs: commands.inputs,
      move: (x,y) => { this.clickTargets.cancel(); this.finishMovement(() => commands.move(x,y)); },
      target: (x,y) => this.finishMovement(() => this.clickTargets.request(() => commands.target(x,y))),
      stop: () => { this.clickTargets.cancel(); this.finishMovement(commands.stop); },
      sit: seat => { this.clickTargets.cancel(); this.finishMovement(() => commands.sit(seat)); },
      stand: () => { this.clickTargets.cancel(); this.finishMovement(commands.stand); },
      drink: drink => { this.clickTargets.cancel(); this.finishMovement(() => commands.drink(drink)); },
      street: (type, value) => { if (!commands.street) return false; if (type === 'snow-throw' || type === 'snow-fight' || type === 'emote') return commands.street(type, value); this.clickTargets.cancel(); this.finishMovement(() => commands.street?.(type, value)); return true; },
      recover: commands.recover, stairWindow: commands.stairWindow, elevator: commands.elevator, cat: commands.cat, miraAttention: commands.miraAttention, cabinetPlay: commands.cabinetPlay, cabinetLeave: commands.cabinetLeave, cabinetReaction: commands.cabinetReaction,
    };
    this.networkSelf = undefined;
    this.player.path = []; this.lastInput = '0,0';

  }
  syncPlayers(players: PlayerView[], selfId: string) {
    this.selfId = selfId;
    const self = players.find(p => p.id === selfId);
    if (self) {
      if (Boolean(self.security) !== this.securityLocked) this.setSecurity(Boolean(self.security));
      if(self.hall==='street'&&(!this.networkSelf||self.hall!==this.hall||self.hallRevision!==this.networkSelf.hallRevision)){
        this.streetView.arrive(self);this.streetKeyboardSide=undefined;this.lastStreetKeys='';
      }
      if(self.hall!==this.hall||(this.networkSelf&&self.hallRevision!==this.networkSelf.hallRevision)){
        const previousHall=this.hall;
        this.clickTargets.reset();
        this.prediction.reset();this.afterMovement=undefined;this.correction={x:0,y:0};this.showHall(self.hall);this.switching=false;
        Object.assign(this.player,{x:self.x,y:self.y,hall:self.hall,seat:self.seat,action:self.action,drink:self.drink,actionUntil:self.actionUntil,leapDebt:self.leapDebt??0});
        this.player.path=[];this.pendingCabinet=null;this.pendingLounge=null;
        this.beginWindowArrival(previousHall,self.hall);
      }
      const firstState = !this.networkSelf;
      if (firstState) { this.player.x = self.x; this.player.y = self.y; }
      this.networkSelf = self;
      this.prediction.acknowledge(self.inputSeq);
      if(!this.prediction.active){this.player.stairStep=self.stairStep??0;this.player.stairDirection=self.stairDirection??1;this.player.leapDebt=self.leapDebt??0;}
      // The first snapshot and hall changes adopt the server leap count without replaying an old leap.
      if (firstState || this.player.leapShown === undefined) { this.player.leapSerial = self.leapSerial ?? 0; this.player.leapShown = this.player.leapSerial; }
      if (firstState && this.pendingLounge === 'bar') this.goTo(BAR_APPROACH);
      this.player.soberAt = self.soberAt;
      this.player.cabinet = self.cabinet ?? ''; this.player.gameReaction = self.gameReaction ?? ''; this.player.gameReactionUntil = self.gameReactionUntil ?? 0;
      if (this.prediction.active) {
        const next = this.prediction.reconcile(self, self.inputSeq, this.guard.getState());
        const errorX = this.player.x-next.x, errorY = this.player.y-next.y;
        if (Math.hypot(errorX, errorY) < 60) { this.correction.x += errorX; this.correction.y += errorY; }
        else this.correction = { x: 0, y: 0 };
        this.player.x = next.x; this.player.y = next.y; this.player.facing = next.facing; this.player.stairStep=next.stairStep??0;this.player.stairDirection=next.stairDirection??1;
        this.player.seat = next.seat; this.player.action = next.action; this.player.drink = next.drink; this.player.actionUntil = next.actionUntil;
        Object.assign(this.player, { leapDebt: next.leapDebt, leapSerial: next.leapSerial, leapKind: next.leapKind, leapFromX: next.leapFromX, leapFromY: next.leapFromY });
        // Refill the send window even when keys are released or a dialog has focus.
        this.flushPrediction();
        if (!this.prediction.active) {
          const action = this.afterMovement; this.afterMovement = undefined; action?.();
        }
      }
      if (this.player.skin !== self.skin || this.player.appearance !== (self.appearance ?? '')) {
        const sprite = this.player.sprite;
        sprite.anims.stop();
        sprite.setTexture(characterTexture(this, self.skin, self.appearance, true), `${self.facing}-6`);
        const scale = characterScaleX(sprite.frame);
        sprite.setScale(scale, characterScaleY(self.appearance, scale));
        this.portraitFrames.clear();
      }
      this.player.appearance = self.appearance ?? '';
      this.player.skin = self.skin;
      this.updateSelfLabel(self);
    }
    const occupied = new Set(players.map(p => p.cabinet).filter(Boolean));
    for (const [id, stool] of this.cabinetStools) stool.setOccupied(occupied.has(id));
    players=players.filter(p=>p.hall===this.hall);
    const active = new Set(players.map(p => p.id));
    for (const [id, remote] of this.remotePlayers) if (!active.has(id)) {
      remote.actor.sprite.destroy(); remote.actor.shadow.destroy(); remote.actor.blush.destroy(); remote.actor.label?.destroy(); this.remotePlayers.delete(id);
    }
    for (const p of players) if (p.id !== selfId) {
      const remote = this.remotePlayers.get(p.id);
      if (remote) remote.target = p;
      else {
        const actor=this.actor(p.x,p.y,p.skin,p.name,false,p.appearance);
        // Pixel-perfect: the transparent margins of a crowd at the bar must not cover Mira or the counter.
        actor.sprite.setInteractive({useHandCursor:true,pixelPerfect:true,alphaTolerance:16}).on('pointerdown',(_pointer:Phaser.Input.Pointer,_x:number,_y:number,event:Phaser.Types.Input.EventData)=>{
          // An aimed snowball flies at the person under the cursor instead of opening their menu.
          if(this.snowPlay()?.isAiming)return;
          event.stopPropagation();
          if(!this.locked&&!this.typing&&this.remotePlayers.get(p.id)?.target.connected)this.onPlayer(p.id);
        });
        this.remotePlayers.set(p.id,{actor,target:p});
      }
    }
  }
  private interpolate(actor: Actor, target: PlayerView, dt: number, time: number) {
    if (actor.skin !== target.skin || actor.appearance !== (target.appearance ?? '')) {
      actor.sprite.anims.stop();
      actor.sprite.setTexture(characterTexture(this, target.skin, target.appearance), `${target.facing}-6`);
      actor.appearance = target.appearance ?? '';
      actor.skin = target.skin;
    }
    const factor = Math.min(1, dt * 18);
    if ((target.leapSerial ?? 0) !== actor.leapSerial) {
      const seen = actor.leapSerial !== undefined;
      actor.leapSerial = target.leapSerial ?? 0;
      // The landing is authoritative: snap to it and let the leap animation carry the drawing.
      if (seen && target.leapKind) { this.startLeap(actor, target.leapKind, actor.x, actor.y, target.x, target.y, time); actor.x = target.x; actor.y = target.y; }
    }
    actor.x += (target.x - actor.x) * factor; actor.y += (target.y - actor.y) * factor;
    actor.stairStep=target.stairStep??0;actor.stairDirection=target.stairDirection??1;
    actor.facing = target.facing; actor.seat = target.seat; actor.action = target.action; actor.drink = target.drink; actor.actionUntil = target.actionUntil; actor.soberAt = target.soberAt;
    actor.cabinet = target.cabinet ?? ''; actor.gameReaction = target.gameReaction ?? ''; actor.gameReactionUntil = target.gameReactionUntil ?? 0;
    this.animateActor(actor, time, target.moving && target.connected);
    actor.sprite.setAlpha(target.connected ? 1 : .4);
    if (this.phoneZoom && actor !== this.player) {
      actor.label?.setText(target.name);
      if (!target.connected) actor.label?.setVisible(false);
      return;
    }
    if (actor !== this.player) updatePlayerLabel(actor.label, target, target.name + (target.ears?' 🙉':'') + (!target.connected ? translateText(' · нет связи') : target.activity==='piano' ? ' · ♫' : target.playing ? (target.gameReactionUntil && target.gameReactionUntil > Date.now() && target.gameReaction === 'win' ? translateText(' · радуется') : target.gameReactionUntil && target.gameReactionUntil > Date.now() && target.gameReaction === 'lose' ? translateText(' · негодует') : translateText(' · играет')) : target.action === 'drink' ? translateText(' · пьёт') : target.seat ? translateText(' · сидит') : ''), '#fff4d9');
  }
  private flushPrediction() { if (this.network) this.prediction.flush(inputs => this.network!.inputs(inputs)); }
  cancelMovement() {
    this.marker?.setVisible(false);
    this.cancelCabinetAdmission?.();
    this.clickTargets.cancel();
    this.player.path = []; this.marker?.setVisible(false);
    this.prediction.reset(); this.afterMovement = undefined; this.lastInput = '0,0'; this.correction = { x: 0, y: 0 };
  }
  private endPrediction() {
    if (this.player) this.player.path = [];
    if (this.securityLocked || !this.network) {
      this.cancelMovement();
    } else {
      this.prediction.finish(this.player); this.flushPrediction();
    }
    this.lastInput = '0,0';
  }
  finishMovement(action: () => void) {
    this.endPrediction();
    if (this.prediction.active) this.afterMovement = action;
    else { this.afterMovement = undefined; action(); }
  }
  getReducedMotion() { return this.reducedMotion; }
  getState() { const c=this.cameras.main;return { matchBadges:this.matchBadges?.getState()??[], tableSigns:this.tables?.getState()??[], referee:this.hall==='tables'?this.referee?.getState()??null:null, floorLife:this.floorLife.get(this.hall)?.getState()??null, atelierGuide:this.atelierGuide, stairNavigation:{path:this.player.path.map(p=>({...p})),pending:this.pendingLounge,waiting:!!this.afterMovement,heldKeys:[...this.heldWindowKeys]}, stairStep:this.networkSelf?.stairStep??this.player.stairStep??0,stairDirection:this.networkSelf?.stairDirection??this.player.stairDirection??1, cat: this.catView, emotes:this.emotes?.getState(), street:this.hall==='street'&&this.street?{...this.street.getState(),play:this.streetPlay?.getState(),photo:this.streetPhoto?.getState()}:null, roof:this.hall==='roof'?{play:this.roofPlay?.getState(),fireworks:this.roofFireworks?.getState()}:null, world:this.hall==='toilet'?{width:TOILET.width,height:TOILET.height,bounds:TOILET.bounds}:{...WORLD,bounds:BOUNDS},toilet:this.hall==='toilet'?{...this.toilet?.getState(),play:this.toiletPlay?.getState(),selfie:this.toiletSelfie?.getState()}:null,guests:this.guestViews.filter(v=>v.hall===this.hall).map(v=>({...v})), playing:this.networkSelf?.playing??Boolean(this.player.cabinet), cabinet:this.player.cabinet, gameReaction:this.player.gameReactionUntil>Date.now()?this.player.gameReaction:'', gameReactionUntil:this.player.gameReactionUntil, stools:[...this.cabinetStools.keys()], mira:this.bar?.getState(), guards:this.guard?.getState(), security:this.networkSelf?.security, hall:this.hall,switching:this.switching, view:{width:c.width*this.scale.zoom,height:c.height*this.scale.zoom,zoom:c.zoom*this.scale.zoom,x:c.worldView.x,y:c.worldView.y,overview:this.overview}, x: this.player.x, y: this.player.y, moving: this.player.moving, seat: this.player.seat, action: this.player.action, drink: this.player.drink, actionUntil: this.player.actionUntil, soberAt: this.player.soberAt, intoxication: getIntoxication(this.player.soberAt), near: this.near?.id ?? null, locked: this.locked, online: !!this.network, npcTiming:this.npcTimeline.getState(), guestRenderPositions:[...this.guests].map(([id,actor])=>({id,x:actor.x,y:actor.y,spriteX:actor.sprite.x,spriteY:actor.sprite.y,moving:actor.moving})), predicted: this.prediction.active, pendingInputs: this.prediction.pendingCount, serverX: this.networkSelf?.x, serverY: this.networkSelf?.y, buildingOccluded:this.hall==='street'&&(this.player.stairStep??0)===0&&this.streetView.occluded(this.player), labelVisible:this.player.label?.visible, renderVisible:this.player.sprite.visible, renderBounds:this.player.sprite.getBounds(), halo:{x:this.halo.x,y:this.halo.y,depth:this.halo.depth,visible:this.halo.visible}, renderDepth:this.player.sprite.depth, renderX: this.player.sprite.x, renderY: this.player.sprite.y, renderScaleX: this.player.sprite.scaleX, renderScaleY: this.player.sprite.scaleY, skin: this.player.skin, appearance: this.player.appearance, texture: this.player.sprite.texture.key, remotes: this.remotePlayers.size, remotePositions: [...this.remotePlayers].map(([id, { actor }]) => ({ id, label: actor.label?.text, skin: actor.skin, appearance: actor.appearance, texture: actor.sprite.texture.key, x: actor.x, y: actor.y, seat: actor.seat, cabinet: actor.cabinet, gameReaction:actor.gameReactionUntil>Date.now()?actor.gameReaction:'', gameReactionUntil:actor.gameReactionUntil, action: actor.action, soberAt: actor.soberAt, angle: actor.sprite.angle, frame: actor.sprite.frame.name })), facing: this.player.facing, animation: this.player.sprite.anims.currentAnim?.key, frame: this.player.sprite.frame.name, reducedMotion: this.reducedMotion }; }
  update(time: number, delta: number) {
    if (!this.player) return;
    if(this.hall==='street'&&this.streetView.configure(this.player,this.overview))this.resizeView();
    const npcRenderAt=this.npcTimeline.renderTime(performance.now(),this.guestsAt||this.npcSimulationAt||undefined)??performance.now()-300;
    this.atelier?.update(delta, this.hall==='arcade',
      this.hall==='arcade' && Math.hypot(this.player.x-ATELIER.entry.x,this.player.y-ATELIER.entry.y)<90,
      Boolean(document.getElementById('skin-studio-dialog')?.hasAttribute('open')));
    if (time >= this.sobrietyBadgeAt) {
      this.sobrietyBadgeAt = time + 1000;
      const badge = document.getElementById('room-intoxication'), drunk = getIntoxication(this.player.soberAt);
      if (badge) {
        badge.hidden = drunk.stage === 0; badge.dataset.stage = String(drunk.stage);
        const seconds = Math.ceil(drunk.remainingMs / 1000);
        badge.textContent = `${drunk.label} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
        badge.title = translateText('Время до полного отрезвления');
      }
    }
    if(!this.network&&!this.locked&&!this.isHuggingCat()&&!this.typing&&inHallDoor(this.player))this.changeHall(hallLinkAt(this.player)!.target);
    this.details?.update(time);
    if(this.hall==='toilet'){
      const locks=[this.player.seat,...[...this.remotePlayers.values()].filter(p=>p.target.hall==='toilet').map(p=>p.target.seat)].map(seat=>cubicleOfSeat(seat??'')).filter((id):id is number=>id!==undefined);
      this.toilet?.update([this.player,...[...this.remotePlayers.values()].map(p=>p.actor)],delta,this.reducedMotion,!this.locked&&!this.typing&&!this.switching&&!this.isHuggingCat(),locks);
      this.toiletPlay?.update(delta,this.overview,this.reducedMotion,this.networkSelf?{x:this.player.x,y:this.player.y,hall:this.hall,seat:this.player.seat,playing:this.networkSelf.playing,action:this.player.action}:undefined);
    }
    if(this.hall==='street'&&(this.player.stairStep??0)>0&&this.pendingLounge?.startsWith('street:'))this.pendingLounge=null;
    const streetTarget=this.hall==='street'&&this.pendingLounge?.startsWith('street:')?this.pendingLounge.slice(7) as StreetResidentId:undefined;
    if(this.streetApproach?.id!==streetTarget){this.streetApproach=undefined;this.streetApproachCompleting=false;}
    if(this.hall==='street')this.street?.update(this.player,this.overview,delta,this.reducedMotion,streetTarget);
    if(this.hall==='street'&&this.streetPlay)this.updateSnowPlay(this.streetPlay,this.streetView,delta);
    if(this.hall==='roof'&&this.roofPlay){this.updateSnowPlay(this.roofPlay,FLAT_VIEW,delta);this.roofAtmosphere?.update(FLAT_VIEW,this.overview,delta,this.reducedMotion,[]);this.roofFireworks?.update(delta,this.overview,this.reducedMotion,p=>Math.hypot(p.x-this.player.x,p.y-this.player.y)<220);}
    if(this.hall==='street'&&!this.overview)this.cameras.main.setFollowOffset(0,Math.min(140,Math.max(60,this.cameras.main.height/this.cameras.main.zoom*.18)));
    if (this.hall === 'github') this.cardTables?.update(time);
    if(this.hall==='arcade')this.bar.update(this.player.action==='drink'||[...this.remotePlayers.values()].some(p=>p.target.action==='drink'),this.reducedMotion,this.guard.barConversation(),delta/1000,Boolean(this.network),npcRenderAt);
    if(!this.network && this.player.action==='drink' && Date.now()>=this.player.actionUntil){this.player.action=this.player.seat?'sit':'idle';this.player.drink='';}
    const standButton = document.querySelector<HTMLButtonElement>('#stand-up'); if(standButton)standButton.hidden = Boolean(this.player.cabinet) || (!this.player.seat && this.player.action!=='drink');
    const dt = Math.min(delta, 40) / 1000;
    if (!this.network) { this.catRoutine.tick(dt,[this.catPerson()]); this.catView=this.catRoutine.snapshot(); }
    const carrier = this.catView.carriedBy === (this.selfId || 'local-player') ? this.player : this.remotePlayers.get(this.catView.carriedBy)?.actor;
    const inCabinet = Boolean(this.player.cabinet || this.networkSelf?.playing || document.getElementById('mini-dialog')?.hasAttribute('open'));
    const catAudible = !inCabinet && canHearCat(this.catView,{hall:this.hall,x:this.player.x,y:this.player.y});
    const streetCat=this.hall==='street'&&this.catView.hall==='street';
    const catDraw=streetCat?{...this.catView,...this.streetView.point(this.catView),facing:this.streetView.facing(this.catView.facing),hall:(this.streetView.visible(this.catView)?'street':'arcade') as HallId}:this.catView;
    const carrierDraw=carrier&&streetCat?{...carrier,...this.streetView.point(carrier)}:carrier;
    this.catRenderer?.update(catDraw,this.hall,time,dt,this.reducedMotion,carrierDraw,catAudible);
    if (time >= this.catUiAt) { this.catUiAt=time+200;this.onCat(); }
    const now = performance.now(), inputMs = Math.min(50, now-this.predictionClock); this.predictionClock = now;
    this.correction.x *= Math.exp(-dt*18); this.correction.y *= Math.exp(-dt*18);
    if (!this.locked && !this.isHuggingCat() && !this.typing && !this.switching && !this.player.cabinet && !this.networkSelf?.playing) {
      const pressed=(key:Phaser.Input.Keyboard.Key)=>key.isDown&&!this.heldWindowKeys.has(key.keyCode);
      let dx = Number(pressed(this.keys.D!) || pressed(this.keys.RIGHT!)) - Number(pressed(this.keys.A!) || pressed(this.keys.LEFT!));
      let dy = Number(pressed(this.keys.S!) || pressed(this.keys.DOWN!)) - Number(pressed(this.keys.W!) || pressed(this.keys.UP!));
      const onStairs=this.hall==='street'&&(this.player.stairStep??0)>0;
      if(onStairs){
        if(this.streetView.orientation==='rear')dx=-dx;
        this.streetKeyboardSide=undefined;this.lastStreetKeys='';
      }else if(this.hall==='street'){
        const signature=dx+','+dy;
        if(!dx&&!dy){this.streetKeyboardSide=undefined;this.lastStreetKeys='';}
        else{
          if(signature!==this.lastStreetKeys||!this.streetKeyboardSide)this.streetKeyboardSide=this.streetView.orientation;
          this.lastStreetKeys=signature;
          const direction=streetDirection({x:dx,y:dy},this.streetKeyboardSide,true);dx=direction.x;dy=direction.y;
        }
      }
      if(dy<0&&canWalkThroughStairWindow(this.player)){this.useStairWindow(true);dx=dy=0;}
      if(dx||dy)this.roofClickTarget=undefined;
      const sprint = this.keys.SHIFT!.isDown;
      if (this.pendingLeap) {
        const kind = this.pendingLeap, before = this.player.leapSerial ?? 0, destination = this.player.path.at(-1);
        this.pendingLeap = undefined;
        // A slide is a sprinting move, so the touch button implies the sprint.
        if (this.network && this.networkSelf) { this.prediction.step(this.player, dx, dy, 0, sprint || kind === 'slide', this.guard.getState(), false, kind); this.flushPrediction(); }
        else if (!this.network) applyMovementInput(this.player, { seq: 0, x: dx, y: dy, ms: 0, sprint: sprint || kind === 'slide', leap: kind });
        if ((this.player.leapSerial ?? 0) !== before) {
          this.leapReadyAt = now + CLIENT_LEAP_COOLDOWN_MS;
          // A click route continues from the landing instead of walking back over the obstacle.
          if (destination) this.player.path = findPath(this.player, destination, this.obstacles);
        }
      }
      if (dx || dy) this.approachingCat=false;
      if (this.approachingCat && time >= this.catApproachAt) {
        this.catApproachAt=time+750;
        const anchor=catApproachPoint(this.catView);
        if (this.catView.hall===this.hall && Math.hypot(this.player.x-anchor.x,this.player.y-anchor.y)<60) { this.approachingCat=false;this.player.path=[];this.network?.stop();this.marker.setVisible(false); }
        else this.approachCat();
      }
      let moving = false;
      if (this.network) {
        const input = String(dx) + ',' + String(dy) + (sprint && (dx || dy) ? ',sprint' : '');
        const previousInput = this.lastInput;
        if (this.networkSelf && !dx && !dy && this.player.path.length) {
          advanceClickMovement(this.player, this.player.path, inputMs, this.prediction, this.guard.getState(),sprint);
          this.lastInput = 'route';
          if (!this.player.path.length) this.endPrediction();
        } else if (this.networkSelf && (dx || dy || input !== this.lastInput)) {
          if (dx || dy) { this.clickTargets.cancel(); this.afterMovement = undefined; }
          this.prediction.step(this.player, dx, dy, dx || dy ? inputMs : 0, sprint, this.guard.getState());
          this.lastInput = input;
          if (dx || dy) { this.pendingCabinet = null; this.pendingLounge = null; this.player.path = []; this.marker.setVisible(false); }
        }
        if (this.prediction.active && (previousInput !== this.lastInput || now-this.lastInputAt >= 50)) { this.flushPrediction(); this.lastInputAt = now; }
        if (this.prediction.active) { if (!dx && !dy && !this.player.path.length) this.player.moving = false; this.animateActor(this.player, time, this.player.moving); }
      } else if (dx || dy) {
        this.stand(); this.pendingLounge = null;
        this.player.path = []; this.pendingCabinet = null; this.marker.setVisible(false);
        if(onStairs||this.hall==='street'&&nearRoofStairBase(this.player)){
          const before={x:this.player.x,y:this.player.y};
          applyMovementInput(this.player,{seq:0,x:dx,y:dy,ms:dt*1000,sprint});
          moving=Math.hypot(this.player.x-before.x,this.player.y-before.y)>.001;
        }else{
          const impaired = intoxicatedMovement(this.player.soberAt, { x: dx, y: dy, ms: dt * 1000 }, Math.floor(time / 50));
          const speed = (sprint ? PLAYER_SPRINT_SPEED : PLAYER_SPEED) * impaired.speedMultiplier * dt;
          moving = this.move(this.player, impaired.x * speed, impaired.y * speed);
        }
      } else if (!this.player.seat && this.player.action!=='drink') moving = this.follow(this.player, dt, onStairs?(sprint?PLAYER_SPRINT_SPEED:PLAYER_SPEED)*ROOF_STAIR_SPEED_SCALE:PLAYER_SPRINT_SPEED);
      if (!this.network) this.animateActor(this.player, time, moving);
      this.halo.setPosition(this.player.sprite.x,this.player.sprite.y).setDepth(this.player.sprite.depth-2);
      if(this.roofClickTarget){
        const target=this.roofClickTarget;
        const arrived=Math.hypot(this.player.x-target.x,this.player.y-target.y)<.2;
        const confirmed=!this.network||!!this.networkSelf&&!this.prediction.active&&Math.hypot(this.networkSelf.x-target.x,this.networkSelf.y-target.y)<.2;
        if(this.hall!=='street'||!this.player.stairStep||arrived&&confirmed)this.roofClickTarget=undefined;
        else if(!this.player.path.length&&!this.prediction.active&&!this.afterMovement&&time>=this.roofClickRetryAt){
          this.roofClickRetryAt=time+400;
          const throughJunction=roofWindowPlatformPoint(target)?!onRoofWindowPlatform(this.player):onRoofWindowPlatform(this.player);
          if(roofWindowPlatformPoint(target)&&!canApproachStairWindow(this.player))this.roofClickTarget=undefined;
          else this.player.path=throughJunction?[{...ROOF_WINDOW_PLATFORM.junction},{...target}]:[{...target}];
        }
      }
      if(this.pendingLounge) {
        if(this.pendingLounge==='stair-window'){
          if(this.hall==='street'){if(atStairWindow(this.player))this.useStairWindow();}
          else if(this.hall==='github'){if(Math.hypot(this.player.x-STAIR_WINDOW.entry.x,this.player.y-STAIR_WINDOW.entry.y)<10)this.useStairWindow();}
          else this.pendingLounge=null;
          // Resume the chosen approach if a movement handoff stopped the previous path.
          if(this.pendingLounge==='stair-window'&&!this.player.path.length&&!this.prediction.active&&!this.afterMovement&&time>=this.stairWindowApproachAt){
            this.stairWindowApproachAt=time+800;this.useStairWindow(true);
          }
        }
        else if(this.pendingLounge==='roof-stairs'){
          if(this.hall!=='street')this.pendingLounge=null;
          else if(Math.hypot(this.player.x-STREET_ROOF_STAIRS.foot.x,this.player.y-STREET_ROOF_STAIRS.foot.y)<5){
            this.pendingLounge=null;
            this.player.path=[];this.marker.setVisible(false);this.endPrediction();
          }
        }
        else if(this.pendingLounge==='toilet-merchant'){
          if(this.hall!=='toilet')this.pendingLounge=null;
          else if(Math.hypot(this.player.x-TOILET_MERCHANT.approach.x,this.player.y-TOILET_MERCHANT.approach.y)<9){
            this.approachToiletMerchant();
          }
        }
        else if(this.pendingLounge==='elevator') {
          const {entry}=elevatorDock(this.hall);
          if(Math.hypot(this.player.x-entry.x,this.player.y-entry.y)<18)this.openElevator();
          else if(!this.player.path.length&&!this.prediction.active&&time>=this.elevatorApproachAt) {
            this.elevatorApproachAt=time+800;
            const nearPatrol=this.guard.getState().some(guard=>guard.hall===this.hall&&guard.phase!=='door'&&Math.hypot(guard.x-this.player.x,guard.y-this.player.y)<110);
            if(!nearPatrol)this.goTo(entry);
          }
        }
        else if(this.pendingLounge.startsWith('street:')){
          const target=this.streetApproach;
          if(target&&!this.streetApproachCompleting&&Math.hypot(this.player.x-target.point.x,this.player.y-target.point.y)<7){
            this.streetApproachCompleting=true;
            this.finishMovement(()=>{this.pendingLounge=null;this.streetApproachCompleting=false;this.network?.stop();if(this.hall==='street')this.street?.interact(this.player,target.id);});
          }
        }
        else if(this.pendingLounge==='street-play'){
          const arrival=this.streetPlayArrival;
          if(!arrival||!(isSnowHall(this.hall)||this.hall==='toilet')){this.pendingLounge=null;this.streetPlayArrival=undefined;}
          else if(Math.hypot(this.player.x-arrival.point.x,this.player.y-arrival.point.y)<14){this.pendingLounge=null;this.streetPlayArrival=undefined;this.player.path=[];this.finishMovement(()=>{this.network?.stop();arrival.arrive();});}
        }
        else if(this.pendingLounge.startsWith('activity:')){
          const [,name,at]=this.pendingLounge.split(':'),id=name as ActivityId,table=gameTable(at),entry=table?tableEntry(table):ACTIVITIES[id].entry;
          if(Math.hypot(this.player.x-entry.x,this.player.y-entry.y)<20){this.pendingLounge=null;this.player.path=[];this.network?.stop();this.onActivity(id,false,table);}
        }
        else if (this.pendingLounge.startsWith('holiday-chest-')) {
          const chest = CHESTS.find(item => item.id === this.pendingLounge);
          if (!chest || this.hall !== 'arcade') this.pendingLounge = null;
          else if (Math.hypot(this.player.x - chest.entry.x, this.player.y - chest.entry.y) < 10) this.inspectChest(chest);
          else if (!this.player.path.length) this.pendingLounge = null;
        }
        else if(this.pendingLounge==='atelier') {
          if(Math.hypot(this.player.x-ATELIER.entry.x,this.player.y-ATELIER.entry.y)<20){this.pendingLounge=null;this.player.path=[];this.player.facing='up';this.network?.stop();this.atelierGuide=false;this.onAtelier();}
        }
        else if(this.pendingLounge==='bar' && atBar(this.player)) {
          this.pendingLounge=null;this.player.path=[];this.network?.stop();
          if (!this.confirmOnArrival && !this.phoneZoom) this.onBar();
        }
        else {
          const seat=SEATS.find(s=>s.id===this.pendingLounge);
          if(seat && Math.hypot(seat.entry.x-this.player.x,seat.entry.y-this.player.y)<22){
            this.pendingLounge=null;this.player.path=[];
            if(this.network)this.network.sit(seat.id);
            else {this.player.x=seat.x;this.player.y=seat.y;this.player.seat=seat.id;this.player.action='sit';this.player.facing=seat.facing;}
          }
        }
      }
      const near = cabinetsInHall(this.hall).find(c => Math.hypot(cabinetSeat(c).entry.x - this.player.x, cabinetSeat(c).entry.y - this.player.y) < 77) ?? null;
      this.near = near;
      const nearKey = near ? near.id + ':' + (this.cabinetOccupant(near.id) ?? '') : '';
      if (nearKey !== this.lastNear) { this.lastNear = nearKey; this.onNear(near); }
      if (!this.player.path.length) {
        this.marker.setVisible(false);
        if (this.pendingCabinet && near?.id === this.pendingCabinet.id) {
          this.pendingCabinet = null; this.player.facing = 'up';
          if (!this.confirmOnArrival && !this.phoneZoom) this.onPlay(near);
        }
      }
    }
    if (this.prediction.active && (this.locked || this.typing || this.switching)) this.animateActor(this.player, time, false);
    if (!this.network && (this.locked || this.isHuggingCat() || this.typing || this.switching)) this.animateActor(this.player, time, false);
    if (this.networkSelf && !this.prediction.active) this.interpolate(this.player, this.networkSelf, dt, time);
    for (const { actor, target } of this.remotePlayers.values()) this.interpolate(actor, target, dt, time);
    if (time >= this.nextTextureCleanup) {
      this.nextTextureCleanup = time + 1000;
      pruneCharacterTextures(this, new Set([this.player.sprite.texture.key, ...[...this.remotePlayers.values()].map(remote => remote.actor.sprite.texture.key),...[...this.guests.values()].map(guest=>guest.sprite.texture.key),...(this.street?.characterTextureKeys??[]),...[...this.floorLife.values()].flatMap(life=>life.characterTextureKeys)]));
    }
    this.halo.setPosition(this.player.sprite.x,this.player.sprite.y).setDepth(this.player.sprite.depth-2).setVisible(this.player.sprite.visible&&!(this.hall==='street'&&(this.player.stairStep??0)===0&&this.streetView.occluded(this.player)));
    if(this.marker.visible&&this.movementTarget&&this.hall==='street'){const marker=this.streetView.point(this.movementTarget);this.marker.setPosition(marker.x,marker.y);}
    this.guard.update(this.hall, time, dt, id => id===this.selfId ? this.player : this.remotePlayers.get(id)?.actor,npcRenderAt,this.hall==='street'?this.streetView:undefined);
    this.securityDoor?.update(this.guard.getState(),dt,this.hall==='arcade'?this.player:undefined);
    if(!this.network){this.guestRoutine.setOccupiedCabinets([this.player.cabinet]);this.guestRoutine.tick(dt);this.syncGuests(this.guestRoutine.snapshot());}
    for(const latest of this.guestViews){
      const actor=this.guests.get(latest.id);if(!actor||latest.hall!==this.hall)continue;
      const view=this.network?this.guestMotion.get(latest.id)?.sample(npcRenderAt)??latest:latest;
      const moved=Math.hypot(view.x-actor.x,view.y-actor.y)>.001;
      actor.x=view.x;actor.y=view.y;
      actor.facing=view.facing;actor.seat=view.seat;actor.action=view.mood==='drinking'?'drink':view.seat?'sit':'idle';actor.drink=view.drink;
      this.animateActor(actor,time,view.moving&&moved);
      if(view.mood==='playing'&&!view.moving&&!this.reducedMotion)actor.sprite.setAngle(Math.sin(time/400+actor.phase)*1.5);
    }
    const pianoBusy=this.networkSelf?.activity==='piano'||[...this.remotePlayers.values()].some(p=>p.target.hall==='arcade'&&p.target.activity==='piano');
    this.updateReferee(delta);
    this.floorLife.get(this.hall)?.update(time,Date.now(),pianoBusy,this.guestViews,this.player);
    if (this.hall === 'arcade' && this.holiday) {
      if (!this.overview) this.holiday.frame(this.cameras.main, this.player, this.followZoom);
      this.holiday.update(time, this.reducedMotion);
    }
    this.updateEmotes();
  }
  private updateEmotes() {
    if (!this.emotes) this.emotes = new EmoteLayer(this, id => this.network?.street?.('emote', id) ?? false, () => !this.locked && !this.typing && !this.switching && Boolean(this.network));
    const actors: EmoteActor[] = [];
    const self = this.networkSelf;
    if (self) actors.push({ id: this.selfId, sprite: this.player.sprite, label: this.player.label, seated: Boolean(this.player.seat), emote: self.emote ?? '', emoteUntil: self.emoteUntil ?? 0, visible: this.player.sprite.visible });
    for (const [id, { actor, target }] of this.remotePlayers) if (target.hall === this.hall) actors.push({ id, sprite: actor.sprite, label: actor.label, seated: Boolean(actor.seat), emote: target.emote ?? '', emoteUntil: target.emoteUntil ?? 0, visible: actor.sprite.visible });
    // Who answers on this floor: Mira at the bar, the salon dealers, and the floor-2 game tables.
    const npcs: EmoteNpc[] = [];
    if (this.hall === 'arcade') { const mira = this.bar?.getState(); if (mira) npcs.push({ id: 'mira', anchor: { x: mira.x, y: mira.y - 100 }, near: { x: mira.x, y: mira.y + 60 }, depth: mira.y }); }
    npcs.push(...(this.floorLife.get(this.hall)?.npcs() ?? []));
    if (this.hall === 'github') for (const c of cabinetsInHall('github')) if (dealerForGame(c.id)) npcs.push({ id: 'dealer-' + c.id, anchor: { x: c.x, y: c.y - 182 }, near: { x: c.x, y: c.y + 70 }, depth: c.y });
    const tables = this.hall === 'tables' ? (Object.keys(ACTIVITIES) as ActivityId[]).filter(id => activityHall(id) === 'tables' && !isTableGame(id)).map(id => { const a = ACTIVITIES[id] as { entry: Point; bounds?: { x: number; y: number; w: number; h: number } }; const b = a.bounds; return { id, anchor: b ? { x: b.x + b.w / 2, y: b.y } : { x: a.entry.x, y: a.entry.y - 120 }, near: a.entry }; }).concat(GAME_TABLES.map(table => { const b = tableArea(table); return { id: table.id as ActivityId, anchor: { x: table.x, y: b.y }, near: tableEntry(table) }; })) : [];
    this.matchBadges ??= new MatchBadges(this);
    this.matchBadges.setInvite(this.inviteMark.id, this.inviteMark.game);
    this.tables ??= new TableSigns(this, id => { const table = gameTable(id); this.approachActivity(table?.game ?? id as ActivityId, table); });
    this.tables.update([...this.tableSigns].filter(([id]) => (gameTable(id) ? 'tables' : activityHall(id as ActivityId)) === this.hall), this.overview, new Set([this.player.seat, ...[...this.remotePlayers.values()].map(({ target }) => target.seat)].map(tableOfSeat).filter(at => at?.side === 1 && at.table.game === 'hockey').map(at => at!.table.id)));
    const now = Date.now();
    this.matchBadges.update(actors.map(actor => {
      const view = actor.id === this.selfId ? self : this.remotePlayers.get(actor.id)?.target;
      // A seated pair already has the sign of its table right above.
      return { id: actor.id, sprite: actor.sprite, label: actor.label, visible: actor.visible, emoting: !!actor.emote && actor.emoteUntil > now, activity: !view || tableOfSeat(view.seat) ? '' : view.activity ?? '' };
    }), this.overview, this.reducedMotion);
    this.emotes.update(actors, this.overview, this.reducedMotion, Boolean(this.network), { selfId: this.selfId, npcs, tables });
  }
  private move(actor: Actor, dx: number, dy: number) {
    const before = { x: actor.x, y: actor.y };
    if(!(actor.hall==='street'&&moveRoofStairs(actor,{x:dx,y:dy,route:true},Math.hypot(dx,dy)))){
      if (walkable(actor.x + dx, actor.y, this.obstacles)) actor.x += dx;
      if (walkable(actor.x, actor.y + dy, this.obstacles)) actor.y += dy;
      const previous=actor.stairStep??0;actor.stairStep=actor.hall==='street'?advanceRoofStairStep(previous,actor):0;
      if(!previous&&actor.stairStep===1){actor.x=STREET_ROOF_STAIRS.foot.x;actor.y=STREET_ROOF_STAIRS.foot.y;actor.stairDirection=1;}
    }
    const movedX = actor.x - before.x, movedY = actor.y - before.y;
    const moved = Math.hypot(movedX, movedY) > .05;
    if (moved) actor.facing = movementFacing(movedX, movedY, actor.facing);
    return moved;
  }
  private follow(actor: Actor, dt: number, speed: number) {
    const impairment = intoxicatedMovement(actor.soberAt, { x: 1, y: 0, ms: dt * 1000 }, Math.floor(this.time.now / 50));
    let remaining = speed * impairment.speedMultiplier * dt, moved = false;
    while (actor.path.length && remaining > 0) {
      const target = actor.path[0];
      const dx = target.x - actor.x, dy = target.y - actor.y, distance = Math.hypot(dx, dy);
      const tolerance=actor.hall==='street'&&(actor.stairStep??0)>0?ROOF_STAIR_EPSILON:.05;
      if (distance <= tolerance) { actor.path.shift(); continue; }
      const step = Math.min(remaining, distance);
      const beforeX = actor.x, beforeY = actor.y;
      const wasOnStairs=actor.hall==='street'&&(actor.stairStep??0)>0;
      this.move(actor, dx / distance * step, dy / distance * step);
      if(wasOnStairs&&!actor.stairStep){actor.path=[];moved=true;break;}
      // A tiny remainder between path segments is still progress, even below the animation threshold.
      if (Math.hypot(actor.x-beforeX, actor.y-beforeY) < .000001) { actor.path = []; break; }
      moved = true; remaining -= step;
      if (Math.hypot(target.x - actor.x, target.y - actor.y) <= tolerance) actor.path.shift();
    }
    return moved;
  }
  private startLeap(actor: Actor, kind: string, fromX: number, fromY: number, toX: number, toY: number, time: number) {
    const near = Math.max(.1, 1 - Math.hypot(actor.x - this.player.x, actor.y - this.player.y) / 650);
    gameAudio.effect(kind === 'slide' ? 'slide' : 'jump', near);
    // The body is already at the landing; the drawing flies there in an arc for a jump and glides seated for a slide.
    const distance = Math.hypot(toX - fromX, toY - fromY);
    const duration = this.reducedMotion ? Math.min(160, leapDuration(distance)) : Math.max(140, leapDuration(distance));
    actor.leap = { kind, fromX, fromY, toX, toY, start: time, duration };
  }
  private animateActor(actor: Actor, time: number, moving: boolean) {
    if (actor === this.player) {
      const serial = actor.leapSerial ?? 0, shown = actor.leapShown ?? 0;
      if (serial > shown && actor.leapKind) this.startLeap(actor, actor.leapKind, actor.leapFromX ?? actor.x, actor.leapFromY ?? actor.y, actor.x, actor.y, time);
      actor.leapShown = serial;
    }
    const exterior=this.hall==='street';
    const verticalClimb=exterior&&(actor.stairStep??0)>0&&(actor.facing==='up'||actor.facing==='down')&&!this.overview;
    const facing=verticalClimb?actor.facing:exterior?this.streetView.facing(actor.facing):actor.facing;
    actor.sprite.setAngle(0); actor.label?.setVisible(true); actor.shadow.setScale(1);
    actor.moving = moving;
    const gameReaction = actor.gameReactionUntil > Date.now() ? actor.gameReaction : '';
    const gameMode = actor.cabinet ? gameReaction === 'win' ? 'win' : gameReaction === 'lose' ? 'lose' : 'game' : '';
    const mode = gameMode || (actor.action==='drink' ? (actor.seat?'sitdrink':'drink') : actor.seat && !isStandingSeat(actor.seat) ? 'sit' : moving ? 'walk' : 'idle');
    // While drinking the actor wears a small atlas whose cup holds that drink's colour.
    const baseTexture = characterBaseTexture(actor.sprite.texture.key);
    // A ride, drive or hover outfit travels and waits on its mount and gets off for every other action.
    const mountTexture = (mode === 'walk' || mode === 'idle') && actor.leap?.kind !== 'slide' ? characterMountTexture(this, baseTexture) : undefined;
    const wornTexture = (mode === 'drink' || mode === 'sitdrink') && actor.drink ? drinkTexture(this, baseTexture, actor.drink) : mountTexture ?? baseTexture;
    if (wornTexture !== actor.sprite.texture.key) {
      const wasMounted = actor.sprite.texture.key.includes('^');
      if (wasMounted !== Boolean(mountTexture) && !this.reducedMotion && actor.sprite.visible) this.mountPuff(actor.sprite.x, actor.sprite.y, actor.sprite.depth);
      actor.sprite.anims.stop(); actor.sprite.setTexture(wornTexture, `${facing}-${mode === 'sitdrink' ? 17 : mode === 'drink' ? 11 : 6}`);
    }
    const key = `${wornTexture}-${mode}-${facing}`;
    const world={x:actor.x+(actor===this.player?this.correction.x:0),y:actor.y+(actor===this.player?this.correction.y:0)};
    // A jump flies from its take-off to the landing in an arc; a slide glides there in the seated pose a chair uses.
    let sliding = false, slideStart = 0, air = 0;
    if (actor.leap) {
      const leap = actor.leap, t = Phaser.Math.Clamp((time - leap.start) / leap.duration, 0, 1);
      const jump = leap.kind !== 'slide', travel = jump ? t : Phaser.Math.Easing.Quadratic.Out(t);
      world.x += (leap.fromX - leap.toX) * (1 - travel); world.y += (leap.fromY - leap.toY) * (1 - travel);
      if (jump) air = this.reducedMotion ? 0 : Math.sin(t * Math.PI) * JUMP_HEIGHT;
      else { sliding = true; slideStart = leap.start; }
      if (t >= 1) {
        actor.leap = undefined;
        gameAudio.effect('land', Math.max(.1, 1 - Math.hypot(actor.x - this.player.x, actor.y - this.player.y) / 650));
      }
    }
    let windowProgress=1;
    if(actor===this.player&&this.windowArrival){
      windowProgress=Phaser.Math.Clamp((time-this.windowArrival.startedAt)/this.windowArrival.duration,0,1);
      const t=Phaser.Math.Easing.Cubic.Out(windowProgress),from=this.windowArrival.from;
      if(!this.windowArrival.render){world.x=Phaser.Math.Linear(from.x,world.x,t);world.y=Phaser.Math.Linear(from.y,world.y,t);}
      if(windowProgress===1){this.windowArrival=undefined;this.switching=false;}
    }
    const drawn=exterior?this.streetView.point(world,(actor.stairStep??0)>0,onRoofWindowPlatform(actor)):world;
    if(actor===this.player&&this.windowArrival?.render){
      const t=Phaser.Math.Easing.Cubic.Out(windowProgress),from=this.windowArrival.from;
      drawn.x=Phaser.Math.Linear(from.x,drawn.x,t);drawn.y=Phaser.Math.Linear(from.y,drawn.y,t);
    }
    const {x,y}=drawn;
    const visible=!exterior||actor===this.player||this.streetView.visible(actor);actor.sprite.setVisible(visible);actor.shadow.setVisible(visible);actor.label?.setVisible(visible&&(!exterior||(actor.stairStep??0)>0||!this.streetView.occluded(actor)));
    const distance = Math.hypot(x - actor.visualX, y - actor.visualY);
    const elapsed = time - actor.visualAt;
    const travel = distance < 24 && elapsed > 0 && elapsed < 150 ? distance : 0;
    // The gait sets how many steps cover the distance; the speed across the floor is the same for everyone.
    const cadence = mountTexture ? 1 : characterCadence(baseTexture);
    const motion = advanceCharacterMotion(actor.motion, { mode: mode === 'walk' ? 'walk' : mode === 'idle' || mode === 'sit' ? 'rest' : 'action', distance: travel, time, normalSpeed: PLAYER_SPEED / cadence });
    const rest = characterRestScale(actor.motion, time, actor.phase, this.reducedMotion);
    const scaleX = characterScaleX(actor.sprite.frame), scaleY = characterScaleY(actor.appearance, scaleX);
    actor.sprite.setScale(scaleX * rest.x, scaleY * rest.y);
    if(windowProgress<1)actor.sprite.setScale(scaleX,scaleY*(.72+.28*windowProgress));
    const anim = actor.sprite.anims;
    if (sliding) {
      anim.stop(); actor.sprite.setFrame(`${facing}-10`);
    } else if (mode === 'walk') {
      if (anim.currentAnim?.key !== key) actor.sprite.play({ key });
      anim.pause(); anim.timeScale = 1;
      if (motion.frame === 6) actor.sprite.setFrame(`${facing}-6`);
      else anim.setCurrentFrame(anim.currentAnim!.frames[motion.frame]);
    } else if (this.reducedMotion && !moving) {
      anim.stop(); actor.sprite.setFrame(`${facing}-${gameMode === 'win' ? 36 : gameMode === 'lose' ? 42 : gameMode ? 30 : actor.action==='drink'?(actor.seat?19:13):actor.seat&&!isStandingSeat(actor.seat)?10:6}`);
    } else {
      const changed = anim.currentAnim?.key !== key || !anim.isPlaying;
      if (changed) {
        actor.sprite.play({key, delay: mode === 'idle' ? actor.phase * 13 : 0});
        if (mode === 'idle') actor.sprite.setFrame(`${facing}-6`);
      }
      anim.timeScale = 1;
    }
    actor.visualX = x; actor.visualY = y; actor.visualAt = time;
    if (actor.visualSeat !== actor.seat) { actor.visualSeat = actor.seat; actor.seatedAt = time; }
    const sitting = this.reducedMotion ? 0 : sliding ? Math.max(0, 1 - (time - slideStart) / 360) : actor.cabinet ? Math.max(0, 1 - (time - actor.seatedAt) / 360) : 0;
    const onStairs=actor.hall==='street'&&(actor.stairStep??0)>0;
    const depth=exterior?this.streetView.depth(world,onStairs):y;
    // The seat point of an armchair lies in front of it; lifting the figure puts it on the cushion instead of squatting before the chair.
    const lift=!exterior&&actor.seat&&ARMCHAIR_SEATS.has(actor.seat)?ARMCHAIR_SEAT_LIFT:0;
    actor.sprite.setPosition(x, y - lift - air - Math.sin(sitting * Math.PI) * 5).setDepth(depth);
    const drunk = getIntoxication(actor.soberAt);
    const sway = this.reducedMotion ? 0 : Math.sin(time / (moving ? 190 : 650) + actor.phase) * drunk.level * (moving ? 7 : 3);
    actor.sprite.setAngle(sway);
    actor.blush.clear().setPosition(x, y - lift - air).setScale(rest.x, rest.y).setDepth(depth + .1).setAngle(sway).setVisible(visible&&drunk.stage > 0 && facing !== 'up' && !mountTexture);
    if (drunk.stage && actor.facing !== 'up') {
      actor.blush.fillStyle(0xd34140, .12 + drunk.stage * .1);
      for (const cheek of facing === 'down' ? [-9, 9] : facing === 'left' ? [-5] : [5]) actor.blush.fillEllipse(cheek, -38, 8, 4);
    }
    const shadowScale = mode === 'walk' && !this.reducedMotion && /-[1245]$/.test(String(actor.sprite.frame.name)) ? .94 : 1;
    const mountShadow = mountTexture ? facing === 'left' || facing === 'right' ? 1.7 : 1.15 : 1;
    // The shadow stays on the floor and shrinks while the character is in the air.
    const airborne = 1 - air / (JUMP_HEIGHT * 2.5);
    actor.shadow.setPosition(x, y - 1).setDepth(depth - 1).setScale(shadowScale * rest.x * mountShadow * airborne, shadowScale * airborne);
    if(lift)actor.shadow.setVisible(false);
    // A travelling frame is 16 native points taller than a body frame.
    actor.label?.setPosition(x, y - lift - air - (actor.seat&&!isStandingSeat(actor.seat)||sliding?72:mountTexture?112:83))
      .setDepth(Math.max(depth,tableOfSeat(actor.seat)?.table.y??0)+1);
    if (actor.label?.text.includes('\n')) actor.label.setY(actor.label.y - 6);
    if (this.phoneZoom && actor !== this.player && actor.label) {
      const dx = actor.x - this.player.x, dy = actor.y - this.player.y;
      if (this.overview || Math.hypot(dx, dy) > 180 || (Math.abs(dx) < 80 && Math.abs(dy) < 96)) actor.label.setVisible(false);
    }
    if(windowProgress<1){actor.label?.setVisible(false);actor.shadow.setVisible(false);}
    if (motion.landing) {
      actor.lastStep = time;gameAudio.effect('step',Math.max(.08,1-Math.hypot(actor.x-this.player.x,actor.y-this.player.y)/650));
      if(this.reducedMotion)return;
      const foot = this.add.ellipse(x + motion.landing * 6, y - 2, 6, 3, 0xb8c5b0, .13).setDepth(2);
      this.tweens.add({ targets: foot, alpha: 0, scaleX: 1.6, duration: 480, onComplete: () => foot.destroy() });
    }
  }
}
