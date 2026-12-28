import Phaser from 'phaser';
import { findPath, type Point } from './navigation';
import { characterScaleX, characterScaleY, characterTexture } from './characters';
import { drawFloorDecor, type DecorObjects } from './floorDecorArt';
import { createStaffTexture, type StaffProp } from './staffPropArt';
import { DEFAULT_APPEARANCE, serializeAppearance, type Appearance } from '../shared/appearance';
import { FOYER, HOST_DESK, MUSIC_SALON, READING_CHAIR } from '../shared/floorDecor';
import { LOUNGES } from '../shared/clubLayout';
import type { AmbientGuestView } from '../shared/ambientGuests';
import { CASINO_EXIT } from '../shared/street';
import { hallObstacles, type HallId } from '../shared/world';
import type { Facing } from '../shared/movement';
import { streetEvening } from '../shared/streetPlay';
import { forcedEvening } from './StreetAtmosphere';
import { HALL_WINDOWS, hallWindowXs } from './hallWindows';
import { CAT_HOME } from '../shared/catHome';
import { language, t } from '../i18n';
import { PianistMusic } from './pianistMusic';
import { loadPianistTexture, PIANIST_SCALE, PIANIST_TEXTURE, type PianistMode } from './pianistArt';
import { loadNpcTexture, npcFrame, NPC_SCALE, type NpcId } from './npcArt';
import { DANCE_PIECES, PIANIST_REST_MS, PIANIST_SET_MS, REPERTOIRE } from './pianistRepertoire';
import { BLACKOUT_DRINKS, blackoutPhaseAt, homeWalkMs, pianistNight, playedBowAt, playedPieceAt, sickRoute, SORRY_STAND_MS, wakePhases, type BlackoutPhase, type PianistBreak } from './pianistNight';
import { GramophoneMusic, playApplause, playCoin, playFlush, playHiccup, playRetch, playSnore } from './floorSounds';
import { FLOOR_LINES, drawCoin, drawGlass, drawNewspaper, drawWetSign, pick, type GlassKind } from './floorLifeArt';

type Mode = 'walk' | 'idle' | 'sit' | 'work' | 'game' | 'drink' | PianistMode;
/** A code-drawn figure has no painted pianist poses: each falls back to its nearest ordinary animation. */
const PLAIN_MODE: Partial<Record<Mode, Mode>> = { play: 'game', dplay: 'game', fall: 'sit', sleep: 'sit', stagger: 'walk', smokewalk: 'walk' };
type Stop = { at: Point; wait: number; facing: Facing; mode?: Mode; tag?: string };
type Anchor = { x: number; y: number; depth: number };
type Bubble = { text: Phaser.GameObjects.Text; until: number; at: () => Anchor | undefined };
/** The local player as the floor sees them: position and the seat they sit on, if any. */
export type FloorListener = Point & { seat?: string };
type Segment = { start: number; end: number; walk?: Point[]; lengths?: number[]; total?: number; stop?: Stop };
export type StaffPose = { x: number; y: number; facing: Facing; mode: Mode; tag: string; alpha: number; act?: string };
/** Staff drawn from painted sheets; the pianist has his own. */
const STAFF_NPC: Record<string, NpcId> = { waiter: 'waiter', cleaner: 'cleaner', doorman: 'hall-doorman', 'dancer-0': 'dancer', 'dancer-1': 'dancer-lady', hostess: 'hostess', sommelier: 'sommelier', gardener: 'gardener' };
export type PianistMood = 'play' | 'rest' | 'pushed' | 'sad' | 'back' | 'bow' | 'cheered';
/** First-floor scenes, counted for checks: applause, tips, the gramophone, service, the doorman, the dancers and the foyer. */
export type ArcadeScenesState = { hiccups: number; snores: number; sick: number; drinks: number; flushes: number; smokes: number; puddle: boolean; period: number; periods: Record<string, number>; bows: number; claps: number; clappers: number; tips: number; gramophone: string; glasses: number; sign: boolean; dancers: number; wishes: number; greetings: number; grumbles: number; served: number; reading: number; dozing: number; lines: Record<string, string> };
/** What the pianist is doing in his evening: playing (sober or drunk), the break he takes, or the blackout scene. */
export type PianistActivity = 'play' | 'rest' | 'walk' | 'stretch' | 'bar' | 'street' | 'smoke' | 'toilet' | BlackoutPhase;
export type FloorLifeState = { pianist: { tune: number; piece: string; played: number; away: boolean; line: string; mood: PianistMood; caption: string; activity: PianistActivity; drunk: number; set: number; alpha: number; painted: boolean }; scenes: ArcadeScenesState | null; hall: HallId; staff: Record<string, StaffPose>; held: Record<string, StaffProp>; notes: number; drops: number; decor: number; reducedMotion: boolean; evening: number; clock: string };
/** Wall clocks that keep Moscow time. */
const CLOCKS: Partial<Record<HallId, Point>> = { arcade: { x: 2180, y: 128 }, tables: { x: 1280, y: 40 }, github: { x: 1280, y: 40 } };
/** Verification override: ?floor-clock=<ms> starts the staff time-table at that moment. */
const clockShift = () => { const value = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('floor-clock'); return value !== null && Number.isFinite(Number(value)) ? Number(value) - Date.now() : 0; };

const outfit = (patch: Partial<Appearance>) => serializeAppearance({ ...DEFAULT_APPEARANCE, ...patch });
const PIANIST = outfit({ hair: 3, hairColor: 0, top: 5, topColor: 9, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 0 });
const WAITER = outfit({ skinTone: 2, hair: 0, hairColor: 1, top: 0, topColor: 8, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 9 });
const GARDENER = outfit({ skinTone: 1, hair: 0, hairColor: 5, facialHair: 1, top: 0, topColor: 3, bottom: 0, bottomColor: 10, shoes: 1, shoeColor: 10, hat: 3, accessoryColor: 3 });
const HOSTESS = outfit({ gender: 1, skinTone: 1, hair: 6, hairColor: 3, top: 5, topColor: 11, bottom: 2, bottomColor: 9, shoes: 1, shoeColor: 11, earrings: 1, accessoryColor: 2, makeup: 2, makeupColor: 1 });
const SOMMELIER = outfit({ skinTone: 4, hair: 7, facialHair: 1, hairColor: 0, top: 0, topColor: 8, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 11 });
const DOORMAN = outfit({ skinTone: 2, hair: 0, hairColor: 1, facialHair: 1, top: 5, topColor: 11, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, hat: 3, accessoryColor: 11 });
const DANCER = outfit({ skinTone: 1, hair: 3, hairColor: 2, top: 5, topColor: 9, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 8 });
const DANCER_LADY = outfit({ gender: 1, skinTone: 0, hair: 6, hairColor: 4, top: 5, topColor: 7, bottom: 2, bottomColor: 7, shoes: 1, shoeColor: 7, earrings: 1, accessoryColor: 2, makeup: 2, makeupColor: 1 });
/** Where the doorman stands, beside the street door, and where the couple dances, in the warm light below the salon. */
const DOOR_POST = { x: 95, y: 1250 }, DANCE_FLOOR = { x: 560, y: 720 };
/** Where the waiter leaves a glass at each of his stops: the lounge tables and the foyer's high tables. */
const GLASS_SPOTS: Record<string, { x: number; y: number; depth: number; kind: GlassKind }> = {
  '420,1050': { x: 372, y: 1012, depth: 1064.6, kind: 'cocktail' },
  '685,1050': { x: 730, y: 1012, depth: 1064.6, kind: 'wine' },
  '2000,650': { x: 2034, y: 584, depth: 640.6, kind: 'flute' },
  '2520,1040': { x: 2556, y: 974, depth: 1030.6, kind: 'cocktail' },
};
const GLASS_MS = 70000;
/** Where the pianist goes in his breaks: a stroll below the salon, the end of the bar, the street door and the stairs up to the toilet. */
const STRETCH_SPOT = { x: 900, y: 600 }, BAR_SPOT = { x: 400, y: 598 }, STREET_OUT = { x: CASINO_EXIT.arrival.x, y: CASINO_EXIT.arrival.y + 40 }, STAIRS_OUT = { x: 900, y: 290 };
/** A point the given distance along a route of straight legs, and which way that leg goes. */
function alongRoute(points: readonly Point[], distance: number): { x: number; y: number; facing: Facing } {
  let left = Math.max(0, distance);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, leg = Math.hypot(b.x - a.x, b.y - a.y), dx = b.x - a.x, dy = b.y - a.y;
    const facing: Facing = Math.abs(dx) >= Math.abs(dy) * .8 ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
    if (left <= leg || i === points.length - 1) { const k = leg ? Math.min(1, left / leg) : 1; return { x: a.x + dx * k, y: a.y + dy * k, facing }; }
    left -= leg;
  }
  return { ...points[0]!, facing: 'down' };
}
const routeLength = (points: readonly Point[]) => points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y), 0);
/** The longest he stays out of sight; the rest of the break he spends by the piano. */
const OUT_MAX_MS = 30000;
const CLEANER = outfit({ skinTone: 3, hair: 6, hairColor: 2, gender: 1, top: 0, topColor: 4, bottom: 0, bottomColor: 5, shoes: 0, shoeColor: 8, hat: 3, accessoryColor: 4 });

/**
 * A time-table route: everyone who opens the floor sees the staff at about the
 * same place, because the position comes from the clock, not from the server.
 */
class Route {
  readonly segments: Segment[] = [];
  readonly period: number;
  constructor(stops: Stop[], speed: number, hall: HallId) {
    let time = 0;
    const obstacles = hallObstacles(hall);
    stops.forEach((stop, i) => {
      this.segments.push({ start: time, end: time + stop.wait, stop }); time += stop.wait;
      const next = stops[(i + 1) % stops.length]!;
      if (next === stop || (next.at.x === stop.at.x && next.at.y === stop.at.y)) return;
      const found = findPath(stop.at, next.at, obstacles);
      const walk = [stop.at, ...(found.length ? found : [next.at])];
      const lengths = walk.slice(1).map((p, j) => Math.hypot(p.x - walk[j]!.x, p.y - walk[j]!.y));
      const total = lengths.reduce((a, b) => a + b, 0), duration = total / speed * 1000;
      this.segments.push({ start: time, end: time + duration, walk, lengths, total });
      time += duration;
    });
    this.period = Math.max(1, time);
  }
  sample(now: number, offset: number): { x: number; y: number; facing: Facing; mode: Mode; tag: string; progress: number; stop?: Stop } {
    const t = ((now + offset) % this.period + this.period) % this.period;
    const segment = this.segments.find(s => t >= s.start && t < s.end) ?? this.segments[0]!;
    if (segment.stop) { const s = segment.stop; return { ...s.at, facing: s.facing, mode: s.mode ?? 'idle', tag: s.tag ?? '', progress: (t - segment.start) / Math.max(1, segment.end - segment.start), stop: s }; }
    const walk = segment.walk!, lengths = segment.lengths!;
    let distance = (t - segment.start) / (segment.end - segment.start) * segment.total!;
    for (let i = 0; i < lengths.length; i++) {
      const length = lengths[i]!, a = walk[i]!, b = walk[i + 1]!;
      if (distance <= length || i === lengths.length - 1) {
        const k = length ? Math.min(1, distance / length) : 1, dx = b.x - a.x, dy = b.y - a.y;
        const facing: Facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
        return { x: a.x + dx * k, y: a.y + dy * k, facing, mode: 'walk', tag: 'walk', progress: k };
      }
      distance -= length;
    }
    const last = walk[walk.length - 1]!;
    return { ...last, facing: 'down', mode: 'idle', tag: '', progress: 1 };
  }
}

type Figure = { skin?: number; appearance?: string; prop?: StaffProp };
export const figureTexture = (scene: Phaser.Scene, { skin = 0, appearance = '', prop }: Figure) =>
  prop ? createStaffTexture(scene, appearance, prop) : characterTexture(scene, skin, appearance);
/** Everyone `buildArcade` puts on the first floor, so that the scene can paint them one by one before it. */
export const ARCADE_FIGURES: readonly Figure[] = [
  { appearance: PIANIST }, { appearance: WAITER, prop: 'tray-drinks' }, { appearance: CLEANER, prop: 'mop' }, { appearance: DOORMAN },
  { skin: 7 }, { skin: 9 }, { appearance: DANCER }, { appearance: DANCER_LADY },
];

class Staff {
  readonly sprite: Phaser.GameObjects.Sprite;
  readonly shadow: Phaser.GameObjects.Ellipse;
  pose: StaffPose;
  key: string;
  private animation = '';
  /** Set once a painted sheet has replaced the code-drawn atlas: frames then follow `act` on the floor clock. */
  npc?: NpcId;
  private clock = 0;
  private scaleX = 1;
  private scaleY = 1;
  /** A worker with a held item gets an atlas where the item is drawn in the hand, in every turn. */
  constructor(private scene: Phaser.Scene, readonly id: string, skin: number, appearance: string, readonly route: Route, readonly offset: number, readonly prop?: StaffProp) {
    this.key = figureTexture(scene, { skin, appearance, prop });
    const start = route.sample(0, offset);
    this.shadow = scene.add.ellipse(start.x, start.y - 1, 30, 11, 0x171624, .3).setDepth(.05);
    this.sprite = scene.add.sprite(start.x, start.y, this.key, 'down-6').setOrigin(.5, 1);
    const scale = characterScaleX(this.sprite.frame);
    this.scaleX = scale; this.scaleY = characterScaleY(appearance, scale);
    this.sprite.setScale(this.scaleX, this.scaleY);
    this.pose = { ...start, alpha: 1 };
  }
  place(pose: StaffPose, clock = this.clock) {
    this.pose = pose; this.clock = clock;
    if (this.npc) this.sprite.setFrame(npcFrame(this.npc, pose.act ?? pose.mode, pose.facing, clock));
    else this.animate(pose);
    this.sprite.setPosition(pose.x, pose.y).setDepth(pose.y).setAlpha(pose.alpha).setVisible(pose.alpha > .02);
    this.shadow.setPosition(pose.x, pose.y - 1).setAlpha(pose.alpha).setVisible(pose.alpha > .02 && pose.mode !== 'sit');
  }
  private animate(pose: StaffPose) {
    let animation = `${this.key}-${pose.mode}-${pose.facing}`;
    if (!this.scene.anims.exists(animation)) animation = `${this.key}-${PLAIN_MODE[pose.mode] ?? 'idle'}-${pose.facing}`;
    if (!this.scene.anims.exists(animation)) animation = `${this.key}-idle-${pose.facing}`;
    if (animation !== this.animation && this.scene.anims.exists(animation)) { this.sprite.play(animation, true); this.animation = animation; }
  }
  /** Tilts the figure about the feet and lowers it a little: a stumble or slumped shoulders. */
  lean(angle: number, slump = 1) { this.sprite.setAngle(angle).setScale(this.scaleX, this.scaleY * slump); }
  /** Swaps in a painted atlas with the same frame names; the scale follows its cell size. */
  retexture(key: string, scale: number) {
    this.key = key; this.animation = '';
    this.sprite.setTexture(key, `${this.pose.facing}-stand`);
    this.scaleX = this.scaleY = scale;
    this.sprite.setScale(this.scaleX, this.scaleY);
    this.place(this.pose);
  }
  /** Swaps the code-drawn atlas for a painted sheet, which carries its own tray, mop or can. */
  paint(key: string, npc: NpcId) { this.sprite.stop(); this.npc = npc; this.retexture(key, NPC_SCALE); }
  get painted() { return this.key === PIANIST_TEXTURE; }
}

/** Staff, visitors and small moving details that make a club floor feel lived in. */
export class FloorLife {
  private staff: Staff[] = [];
  private decor: DecorObjects;
  private water?: Phaser.GameObjects.Graphics;
  private shine?: Phaser.GameObjects.Graphics;
  private trail: { x: number; y: number; at: number }[] = [];
  private notes = new Set<Phaser.GameObjects.Text>();
  private nextNote = 0;
  private nextRecordNote = 0;
  private active = false;
  private drops = 0;
  private shift = clockShift();
  private windows: Phaser.GameObjects.Image[] = [];
  private parrot?: Phaser.GameObjects.Graphics;
  private book?: Phaser.GameObjects.Graphics;
  private reading = false;
  private clock?: Phaser.GameObjects.Graphics;
  private clockMinute = -1;
  private evening = -1;
  private nextSky = 0;
  private nextShine = 0;
  private music?: PianistMusic;
  private gramophone?: GramophoneMusic;
  private record?: Phaser.GameObjects.Graphics;
  private pianistPeriod = 1;
  /** The pianist gives up the bench to a guest who sits down to play, and comes back after. */
  private pianistAway = false;
  private pianistMood: PianistMood = 'play';
  /** A guest who sits down while he plays shoves him off the bench: a short stumble before he walks aside. */
  private pianistShove?: { from: Point; start: number };
  private pianistWalk?: { from: Point; to: Point; start: number };
  private pianistLean = { angle: 0, slump: 1 };
  private pianistLift = 92;
  private nextSigh = 0;
  private sadCloud?: Phaser.GameObjects.Graphics;
  private pieceCaption?: Phaser.GameObjects.Text;
  private pieceCaptionUntil = 0;
  private captionedStart = -1;
  private hat?: Phaser.GameObjects.Graphics;
  private hatZone?: Phaser.GameObjects.Zone;
  private hatCoins = -1;
  /** A tip lifts his mood for a while: no cloud, no sighs. */
  private cheeredUntil = 0;
  private bowedEnd = -1;
  private applause?: Phaser.GameObjects.Graphics;
  private applauseUntil = 0;
  private clapAt: Point[] = [];
  /** Speech over staff and guests, kept above whoever speaks until it fades. */
  private bubbles = new Map<string, Bubble>();
  private later: { at: number; run: () => void }[] = [];
  private guests: readonly AmbientGuestView[] = [];
  private listener?: FloorListener;
  private lastListener?: Point;
  private listenerMoving = false;
  private enteredAt = -1;
  private nearDoor = false;
  private doorQuietUntil = 0;
  private wasOutside = new Map<string, boolean>();
  private waiterAt?: Stop;
  private glasses = new Map<string, Phaser.GameObjects.Graphics>();
  private served = new Map<string, { x: number; y: number; depth: number; kind: GlassKind; until: number }>();
  private servedArt?: Phaser.GameObjects.Graphics;
  private sign?: Phaser.GameObjects.Graphics;
  private signAt?: { x: number; y: number; until: number };
  private cleanerQuietUntil = 0;
  private cleanerScoldUntil = 0;
  /** The painted doorman opens the door for an arrival and bows to whoever leaves. */
  private doormanAct = { act: '', until: 0 };
  private danceActs = ['dance', 'dance'];
  private fountainVisits = new Map<string, number>();
  private ripples: { x: number; y: number; start: number }[] = [];
  private splash?: Phaser.GameObjects.Graphics;
  private flights = new Set<Phaser.GameObjects.Graphics>();
  private lounge?: Phaser.GameObjects.Graphics;
  private zees = new Set<Phaser.GameObjects.Text>();
  private nextZee = 0;
  private loungeCount = { reading: 0, dozing: 0 };
  private dancerAlpha = 0;
  /** The pianist's evening: the route of each kind of break, its timings, and what he is doing now. */
  private trips = new Map<PianistBreak, { route: Route; walkStart: number; start: number; end: number; home: number }>();
  private pianistAlpha = 1;
  private pianistActivity: PianistActivity = 'play';
  private pianistDrunk = 0;
  private pianistSet = 0;
  private eveningKey = '';
  private nextHiccup = 0;
  private nextDrunkLine = 0;
  private nextSnore = 0;
  private nextSleepZee = 0;
  private smokeUntil = 0;
  private hiccupUntil = 0;
  private pianistPainted = false;
  /** The frame the pianist's sprite shows, for effects tied to one drawn pose. */
  private pianistFrame = '';
  private doormanToldSet = -1;
  private nightArt?: Phaser.GameObjects.Graphics;
  private puddle?: Phaser.GameObjects.Graphics;
  private puddleShown = false;
  private night = { hiccups: 0, snores: 0, sick: 0, drinks: 0, flushes: 0, smokes: 0 };
  private stats = { bows: 0, claps: 0, clappers: 0, tips: 0, wishes: 0, greetings: 0, grumbles: 0, served: 0 };
  /** `walkTo` sends the player toward a spot, used when a tip is tossed from too far away. */
  constructor(private scene: Phaser.Scene, readonly hall: HallId, private reduced: () => boolean, private walkTo?: (point: Point) => void) {
    this.decor = drawFloorDecor(scene, hall);
    // Daytime views over the night windows, faded by the Moscow evening like the street.
    const day = hall === 'arcade' ? 'window-city-day' : 'window-garden-day';
    if (scene.textures.exists(day)) for (const x of hallWindowXs(hall)) {
      if (hall === CAT_HOME.hall && x === CAT_HOME.window.x) continue;
      this.windows.push(scene.add.image(x, HALL_WINDOWS.top, day).setOrigin(.5, 0).setDisplaySize(HALL_WINDOWS.width, HALL_WINDOWS.height).setDepth(2.005).setName('hall-window-day-' + hall + '-' + x));
    }
    if (CLOCKS[hall]) this.clock = scene.add.graphics().setDepth(2.02);
    if (hall === 'arcade') this.buildArcade();
    if (hall === 'tables') this.buildTables();
    if (hall === 'github') this.buildSalon();
    for (const member of this.staff) {
      const npc = STAFF_NPC[member.id];
      // Staff of the floors not in view are inactive, not destroyed: they still take their sheet.
      if (npc) loadNpcTexture(scene, npc, key => { if (member.sprite.scene) { member.paint(key, npc); this.keepHidden(member); } });
    }
    if (this.decor.fountains.length) this.water = scene.add.graphics().setDepth(Math.max(...this.decor.fountains.map(f => f.y + 28 * f.k)) + .5);
    if (this.decor.parrot) this.parrot = scene.add.graphics().setDepth(this.decor.parrot.y - .2);
    if (hall === 'tables') this.book = scene.add.graphics().setDepth(READING_CHAIR.y + 16);
  }
  /** A sheet can arrive while another hall is in view: its worker must not appear there. */
  private keepHidden(member: Staff) { if (!this.active) { member.sprite.setVisible(false); member.shadow.setVisible(false); } }
  private buildArcade() {
    const s = this.scene;
    const seat = MUSIC_SALON.pianistSeat, aside = MUSIC_SALON.pianistAside;
    // The pianist plays a five-minute set of pieces, then rests beside the piano.
    const pianist = new Route([
      { at: seat, wait: PIANIST_SET_MS, facing: 'up', mode: 'sit', tag: 'play' },
      { at: aside, wait: PIANIST_REST_MS, facing: 'right', tag: 'rest' },
    ], 60, 'arcade');
    this.pianistPeriod = pianist.period;
    this.music = new PianistMusic(pianist.period);
    this.gramophone = new GramophoneMusic(pianist.period);
    const pianistStaff = new Staff(s, 'pianist', 0, PIANIST, pianist, 0);
    this.staff.push(pianistStaff);
    // The painted pianist replaces the code-drawn one as soon as his sheet arrives.
    loadPianistTexture(s, key => { if (pianistStaff.sprite.scene) { pianistStaff.retexture(key, PIANIST_SCALE); this.keepHidden(pianistStaff); } });
    const waiter = new Route([
      { at: { x: 430, y: 610 }, wait: 7000, facing: 'left', tag: 'bar' },
      { at: { x: 420, y: 1050 }, wait: 5000, facing: 'left', tag: 'serve' },
      { at: { x: 685, y: 1050 }, wait: 5000, facing: 'right', tag: 'serve' },
      { at: { x: 2000, y: 650 }, wait: 6000, facing: 'right', tag: 'serve' },
      { at: { x: 2520, y: 1040 }, wait: 6000, facing: 'right', tag: 'serve' },
    ], 72, 'arcade');
    // The tray rests on the palm of the bent arm; the other hand stays behind the back.
    this.staff.push(new Staff(s, 'waiter', 0, WAITER, waiter, 0, 'tray-drinks'));
    const cleaner = new Route([
      { at: { x: 300, y: 1236 }, wait: 9000, facing: 'right', mode: 'work', tag: 'mop' },
      { at: { x: 1060, y: 1236 }, wait: 7000, facing: 'right', mode: 'work', tag: 'mop' },
      { at: { x: 1880, y: 1236 }, wait: 9000, facing: 'left', mode: 'work', tag: 'mop' },
      { at: { x: 2450, y: 1180 }, wait: 8000, facing: 'left', mode: 'work', tag: 'mop' },
    ], 34, 'arcade');
    // She pushes a mop bucket on castors by the mop in its wringer, then mops with both hands at each stop.
    this.staff.push(new Staff(s, 'cleaner', 0, CLEANER, cleaner, 0, 'mop'));
    // The doorman keeps the street door and greets whoever comes in.
    this.staff.push(new Staff(s, 'doorman', 0, DOORMAN, new Route([{ at: DOOR_POST, wait: 60000, facing: 'right', tag: 'door' }], 60, 'arcade'), 0));
    // Two visitors walk in from the street, look at the fountain and the machines, then leave.
    const door = { x: CASINO_EXIT.arrival.x, y: CASINO_EXIT.arrival.y + 40 };
    for (const [i, skin] of [[0, 7], [1, 9]] as const) {
      const visitor = new Route([
        { at: door, wait: 24000, facing: 'up', tag: 'outside' },
        { at: { x: FOYER.fountain.x + (i ? 1 : -1) * (this.decor.fountains.length ? 50 : 145), y: 905 }, wait: 12000, facing: 'up', tag: 'fountain' },
        { at: { x: 1380 + i * 160, y: 1150 }, wait: 8000, facing: 'up', tag: 'machines' },
        { at: { x: 900 + i * 60, y: 760 }, wait: 5000, facing: 'up', tag: 'look' },
      ], 64, 'arcade');
      this.staff.push(new Staff(s, 'visitor-' + i, skin, '', visitor, i * visitor.period / 2));
    }
    // A couple who dance in the warm light below the salon when the pianist plays something in three.
    for (const [i, look] of [[0, DANCER], [1, DANCER_LADY]] as const) this.staff.push(new Staff(s, 'dancer-' + i, 0, look, new Route([{ at: DANCE_FLOOR, wait: 60000, facing: 'down', tag: 'dance' }], 60, 'arcade'), 0));
    this.shine = s.add.graphics().setDepth(.045);
    this.sign = s.add.graphics();
    this.servedArt = s.add.graphics().setDepth(1064.7);
    for (const key of Object.keys(GLASS_SPOTS)) this.glasses.set(key, s.add.graphics().setDepth(GLASS_SPOTS[key]!.depth));
    this.record = s.add.graphics().setDepth(380.5);
    this.nightArt = s.add.graphics().setName('pianist-night-art');
    this.puddle = s.add.graphics().setDepth(.06).setName('pianist-puddle');
    this.applause = s.add.graphics().setDepth(2000);
    this.splash = s.add.graphics().setDepth(FOYER.fountain.y + 28.7);
    this.lounge = s.add.graphics().setDepth(Math.max(...LOUNGES.filter(lounge => lounge.hall === 'arcade').map(lounge => lounge.y)) + 8);
    // The pianist's hat takes a tip: a click on it while it lies on the floor.
    this.hatZone = s.add.zone(aside.x + 26, aside.y - 4, 50, 34).setDepth(aside.y + 1).setInteractive({ useHandCursor: true }).setName('pianist-hat');
    this.hatZone.on('pointerdown', () => this.tip());
    this.hatZone.disableInteractive();
  }
  private buildSalon() {
    // The hostess greets guests from behind her desk and checks the rules board now and then.
    const host = { x: HOST_DESK.x, y: HOST_DESK.y - 40 };
    const hostess = new Route([
      { at: host, wait: 50000, facing: 'down', tag: 'greet' },
      { at: { x: 470, y: 360 }, wait: 6000, facing: 'right', tag: 'rules' },
    ], 50, 'github');
    this.staff.push(new Staff(this.scene, 'hostess', 0, HOSTESS, hostess, 0));
    const sommelier = new Route([
      { at: { x: 900, y: 560 }, wait: 6000, facing: 'right', tag: 'serve' },
      { at: { x: 1230, y: 640 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 2110, y: 640 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 2560, y: 640 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 3250, y: 1010 }, wait: 6000, facing: 'up', tag: 'serve' },
      { at: { x: 2330, y: 1160 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 1450, y: 1160 }, wait: 5000, facing: 'up', tag: 'serve' },
    ], 70, 'github');
    this.staff.push(new Staff(this.scene, 'sommelier', 0, SOMMELIER, sommelier, 0, 'tray-flutes'));
  }
  private buildTables() {
    const gardener = new Route([
      { at: { x: 2300, y: 700 }, wait: 5000, facing: 'right', tag: 'look' },
      // He waters standing side-on to each bed or palm, so the can and the water stay in view.
      { at: { x: 2410, y: 960 }, wait: 8000, facing: 'left', mode: 'work', tag: 'water' },
      { at: { x: 2650, y: 960 }, wait: 8000, facing: 'left', mode: 'work', tag: 'water' },
      { at: { x: 3020, y: 878 }, wait: 7000, facing: 'right', mode: 'work', tag: 'water' },
      { at: { x: 3560, y: 540 }, wait: 7000, facing: 'up', tag: 'parrot' },
      { at: { x: 4340, y: 558 }, wait: 7000, facing: 'right', mode: 'work', tag: 'water' },
      { at: { x: 4760, y: 520 }, wait: 8000, facing: 'right', mode: 'work', tag: 'water' },
      { at: { x: 4760, y: 898 }, wait: 7000, facing: 'left', mode: 'work', tag: 'water' },
    ], 40, 'tables');
    this.staff.push(new Staff(this.scene, 'gardener', 0, GARDENER, gardener, 0, 'can'));
  }
  /** Outfit atlases in use, so the scene does not prune them as abandoned. */
  get characterTextureKeys() { return this.staff.map(member => member.key); }
  /** Staff who wave back at emotes, like Mira and the dealers. */
  npcs() {
    return this.staff.filter(member => member.pose.alpha > .5 && !member.id.startsWith('visitor') && !member.id.startsWith('dancer')).map(member => ({
      id: 'staff-' + member.id, anchor: { x: member.pose.x, y: member.pose.y - 100 }, near: { x: member.pose.x, y: member.pose.y + 40 }, depth: member.pose.y,
    }));
  }
  setActive(active: boolean) {
    this.active = active;
    // Coming back in through the street door counts as an arrival, so the doorman greets again.
    this.enteredAt = -1; this.nearDoor = false;
    if (!active) { this.music?.silence(); this.gramophone?.silence(); }
    if (!active) {
      for (const note of [...this.notes, ...this.zees]) { this.scene.tweens.killTweensOf(note); note.destroy(); }
      for (const flight of this.flights) { this.scene.tweens.killTweensOf(flight); flight.destroy(); }
      this.notes.clear(); this.zees.clear(); this.flights.clear();
    }
  }
  update(time: number, wallNow: number, pianoBusy: boolean, guests: readonly AmbientGuestView[] = [], listener?: FloorListener) {
    if (!this.active) return;
    const now = wallNow + this.shift;
    if (this.enteredAt < 0) this.enteredAt = time;
    this.guests = guests;
    this.listener = listener;
    this.listenerMoving = !!listener && !!this.lastListener && Math.hypot(listener.x - this.lastListener.x, listener.y - this.lastListener.y) > .5;
    this.lastListener = listener ? { x: listener.x, y: listener.y } : undefined;
    this.updateSky(wallNow, time);
    const still = this.reduced();
    for (const member of this.staff) {
      let pose = member.route.sample(still ? 0 : now, member.offset);
      let alpha = 1;
      if (member.id === 'pianist') { pose = this.pianistPose(member, pose, pianoBusy, time, now, still); alpha = this.pianistAlpha; }
      if (member.id.startsWith('dancer')) { const dance = this.dancePose(member.id === 'dancer-0' ? 0 : 1, now, pianoBusy, still); pose = dance.pose; alpha = dance.alpha; }
      if (member.id.startsWith('visitor')) {
        // Visitors fade in at the street door and out again when they leave.
        const door = CASINO_EXIT.arrival, d = Math.hypot(pose.x - door.x, pose.y - (door.y + 40));
        alpha = pose.tag === 'outside' ? 0 : Math.min(1, d / 60);
        this.visitorScenes(member.id, pose, time, still);
      }
      // With reduced motion the watering and mopping loops hold their standing frame.
      member.place({ x: pose.x, y: pose.y, facing: pose.facing, mode: still && pose.mode === 'work' ? 'idle' : pose.mode, tag: pose.tag, alpha, act: this.staffAct(member, pose, still ? 0 : now, time) }, still ? 0 : now);
      if (member.id === 'pianist') {
        member.lean(this.pianistLean.angle, this.pianistLean.slump);
        // Notes rise from the keys only while a piece sounds, not in the pause between pieces.
        const piece = pose.tag === 'play' ? playedPieceAt(now, this.pianistPeriod) : null;
        if (piece && !still && time >= this.nextNote) this.note(pose, time);
        this.captionPiece(piece, time);
      }
      if (member.id === 'pianist') { this.pianistFrame = String(member.sprite.frame.name); this.drawNight(pose, now, time, still); }
      if (member.id === 'waiter') this.waiterScenes(member, pose, now, time);
      if (member.id === 'cleaner') this.cleanerScenes(pose, now, time, still);
    }
    if (this.hall === 'arcade') this.doorScenes(time);
    // The pianist is heard only while he sits at the piano, louder the closer the listener stands.
    const pianist = this.staff.find(member => member.id === 'pianist');
    const distance = listener ? Math.hypot(listener.x - MUSIC_SALON.pianistSeat.x, listener.y - MUSIC_SALON.pianistSeat.y) : Infinity;
    this.music?.update(now, !!pianist && pianist.pose.tag === 'play' && !pianoBusy, 1 - (distance - 180) / 720);
    // While he rests, the gramophone beside the piano plays a record instead.
    this.gramophone?.update(now, !!pianist && !this.pianistAway && pianist.pose.tag !== 'play' && pianist.pose.tag !== 'bow' && !pianoBusy, 1 - (distance - 180) / 720);
    this.drawRecord(time, still);
    this.reading = guests.some(guest => guest.hall === this.hall && guest.destination === 'library-reading' && !guest.moving && guest.seat !== '');
    this.drawBook(time);
    this.drawParrot(time);
    if (this.decor.jukebox && !still && time >= this.nextNote) this.note({ x: this.decor.jukebox.x - 14, y: this.decor.jukebox.y + 4 }, time, 1600);
    this.drawShine(now);
    this.drawWater(time);
    if (this.hall === 'arcade') { this.fountainScenes(time, still); this.drawSplash(time); this.loungeScenes(time, still); this.drawApplause(time, still); }
    if (!still) for (const [i, light] of this.decor.lights.entries()) light.setAlpha(.82 + Math.sin(time / (900 + i * 170) + i) * .18);
    for (const job of this.later.filter(job => time >= job.at)) job.run();
    this.later = this.later.filter(job => time < job.at);
    this.drawBubbles(time);
  }
  private pianistPose(member: Staff, base: ReturnType<Route['sample']>, busy: boolean, time: number, now: number, still: boolean): ReturnType<Route['sample']> {
    const aside = MUSIC_SALON.pianistAside, seat = MUSIC_SALON.pianistSeat, here = { x: member.pose.x, y: member.pose.y };
    const period = this.pianistPeriod, set = Math.floor(now / period), inSet = now - set * period;
    // With reduced motion he keeps the plain time-table: play, then rest beside the piano.
    const night = still ? undefined : pianistNight(set);
    const blackout = still ? null : blackoutPhaseAt(now, period);
    let pose = base, drunk = night ? (night.blackout ? BLACKOUT_DRINKS : night.drunk) : 0;
    let activity: PianistActivity = base.tag === 'play' ? 'play' : base.tag === 'rest' ? 'rest' : 'walk';
    let trip: { kind: PianistBreak; phase: 'start' | 'go' | 'there' | 'back' | 'home'; exit?: Point } | undefined;
    this.pianistAlpha = 1;
    if (night && base.tag === 'rest') {
      // The break: rest by the piano, stretch, a drink at the bar, a smoke outside, or upstairs to the toilet.
      const kind = night.break, plan = this.trip(kind), t = Math.min(plan.route.period - 1, base.progress * PIANIST_REST_MS);
      pose = { ...plan.route.sample(t, 0), progress: base.progress };
      const phase = t < plan.walkStart ? 'start' : t < plan.start ? 'go' : t < plan.end ? 'there' : t < plan.home ? 'back' : 'home';
      const exit = kind === 'street' ? STREET_OUT : kind === 'smoke' || kind === 'toilet' ? STAIRS_OUT : undefined;
      trip = { kind, phase, exit };
      if (kind === 'bar' && phase !== 'start' && phase !== 'go' && !night.blackout) drunk = Math.min(BLACKOUT_DRINKS, drunk + 1);
      if (exit) this.pianistAlpha = phase === 'there' ? 0 : Math.min(1, Math.hypot(pose.x - exit.x, pose.y - exit.y) / 50);
      activity = phase === 'start' ? (kind === 'stretch' ? 'stretch' : 'rest') : phase === 'home' ? 'rest' : kind;
    } else if (night?.blackout && base.tag === 'walk' && inSet >= PIANIST_SET_MS) {
      // After being sick he is already beside the piano when the set ends.
      pose = { ...aside, facing: 'right', mode: 'idle', tag: 'rest', progress: 0 };
      activity = 'rest';
    }
    // A guest can only take the bench from him while he is at the piano or beside it.
    const reachable = !trip || trip.phase === 'start' || trip.phase === 'home';
    if (busy && !this.pianistAway && reachable) {
      this.pianistAway = true;
      this.pianistWalk = undefined;
      if (pose.tag === 'play') {
        // Shoved off the bench in the middle of a piece.
        this.pianistMood = 'pushed';
        if (!still) this.pianistShove = { from: here, start: time };
        this.pianistSays(time, FLOOR_LINES.pushed);
      } else {
        this.pianistMood = 'sad';
        if (!still && Math.hypot(here.x - aside.x, here.y - aside.y) > 2) this.pianistWalk = { from: here, to: aside, start: time };
        this.pianistSays(time, FLOOR_LINES.taken);
      }
      this.nextSigh = time + 9000 + Math.random() * 5000;
    } else if (!busy && this.pianistAway) {
      this.pianistAway = false;
      this.pianistShove = undefined;
      this.pianistMood = 'back';
      if (!still) this.pianistWalk = { from: here, to: { x: pose.x, y: pose.y }, start: time };
      if (pose.tag === 'play' && !blackout) this.pianistSays(time, FLOOR_LINES.back);
    }
    this.pianistLean = { angle: 0, slump: 1 };
    const shove = this.pianistShove;
    if (shove) {
      const k = (time - shove.start) / 520;
      if (k >= 1) {
        this.pianistShove = undefined;
        this.pianistWalk = { from: { x: shove.from.x - 46, y: shove.from.y + 10 }, to: aside, start: time };
      } else {
        // Knocked sideways off the bench: a small hop, the body tipping and catching itself.
        const eased = 1 - (1 - k) ** 3;
        pose = { x: shove.from.x - 46 * eased, y: shove.from.y + 10 * eased - Math.sin(k * Math.PI) * 9, facing: 'left', mode: 'walk', tag: 'pushed', progress: k };
        this.pianistLean = { angle: -16 * Math.sin(k * Math.PI) * (1 - k * .4), slump: 1 };
      }
    }
    const walk = this.pianistWalk;
    if (walk && !this.pianistShove) {
      const k = (time - walk.start) / 1400, dx = walk.to.x - walk.from.x, dy = walk.to.y - walk.from.y;
      if (k >= 1 || Math.hypot(dx, dy) < 2) this.pianistWalk = undefined;
      else {
        const facing: Facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
        pose = { x: walk.from.x + dx * k, y: walk.from.y + dy * k, facing, mode: 'walk', tag: 'walk', progress: k };
        if (this.pianistAway) this.pianistLean = { angle: -3, slump: .97 };
      }
    }
    const standing = this.pianistAway && !this.pianistWalk && !this.pianistShove;
    const cheered = standing && time < this.cheeredUntil;
    if (standing) {
      // He stands by the piano with his shoulders down, looking at the guest who took his place.
      this.pianistMood = cheered ? 'cheered' : 'sad';
      pose = { ...aside, facing: 'right', mode: cheered ? 'idle' : 'sad', tag: 'sad', progress: 0 };
      this.pianistLean = cheered ? { angle: -1, slump: .99 } : { angle: -5 + (still ? 0 : Math.sin(time / 1500) * 1.2), slump: .955 };
      if (!cheered && time >= this.nextSigh && !this.bubbles.has('pianist')) { this.pianistSays(time, FLOOR_LINES.sad); this.nextSigh = time + 12000 + Math.random() * 9000; }
      activity = 'rest';
    } else if (!this.pianistAway && !this.pianistWalk) {
      this.pianistMood = pose.tag === 'play' ? 'play' : 'rest';
      if (blackout) { pose = this.blackoutPose(blackout, time); activity = blackout.phase; }
      else if (pose.tag === 'play') {
        // After each piece he stands up beside the bench and bows to the hall; a drunk bow overbalances.
        const bow = playedBowAt(now, period);
        const due = bow ? null : playedPieceAt(now, period);
        if (bow) {
          this.pianistMood = 'bow';
          pose = { x: seat.x + 34, y: seat.y + 18, facing: 'down', mode: 'bow', tag: 'bow', progress: bow.k };
          this.pianistLean = { angle: drunk * 3.2 * Math.sin(bow.k * Math.PI * 2), slump: still ? .95 : 1 - (.085 + drunk * .03) * Math.sin(Math.min(1, bow.k * 1.6) * Math.PI) };
          if (bow.end !== this.bowedEnd) { this.bowedEnd = bow.end; this.applaud(time); }
        } else if (due && !still) {
          // Hands on the keys, the body leaning into the beat; drunk, he sways far off it.
          const piece = REPERTOIRE[due.piece]!, beat = 60000 / piece.bpm;
          pose = { ...pose, mode: drunk >= 2 ? 'dplay' : 'play' };
          this.pianistLean = drunk ? { angle: Math.sin(time / 640) * (1.4 + drunk * 1.5), slump: 1 - drunk * .01 } : { angle: Math.sin(due.offset / beat * Math.PI) * 1.1, slump: 1 };
          if (drunk >= 2 && time >= this.nextDrunkLine && !this.bubbles.has('pianist')) { this.nextDrunkLine = time + 26000 + Math.random() * 18000; this.pianistSays(time, FLOOR_LINES.drunkPlaying); }
        }
      } else if (!still && drunk) {
        // Drunk on his feet: a sway standing, a zigzag and a tilt walking.
        if (pose.mode === 'walk') {
          const across = pose.facing === 'left' || pose.facing === 'right', wobble = Math.sin(time / 330) * 3 * drunk;
          pose = { ...pose, x: pose.x + (across ? 0 : wobble), y: pose.y + (across ? wobble * .6 : 0) };
          this.pianistLean = { angle: Math.sin(time / 330 + .8) * 3.5 * drunk, slump: .985 };
        } else this.pianistLean = { angle: Math.sin(time / 1100) * 1.6 * drunk, slump: .99 };
      }
      if (trip?.phase === 'start' && trip.kind === 'stretch' && !still) {
        // Standing up from the bench he stretches: taller for a moment, arms and back loosening.
        const k = Math.min(1, base.progress * PIANIST_REST_MS / 4500);
        this.pianistLean = { angle: Math.sin(k * Math.PI * 2) * 4, slump: 1 + Math.sin(k * Math.PI) * .045 };
        pose = { ...pose, mode: 'stretch', facing: 'down' };
      }
      if (!still && !blackout && pose.tag !== 'play') {
        // On his feet: the cigarette he came back with, a drunk stagger, a hiccup, or a tipsy sway.
        const walking = pose.mode === 'walk', idle = pose.mode === 'idle';
        if (time < this.smokeUntil && (walking || idle)) pose = { ...pose, mode: walking ? 'smokewalk' : 'smoke' };
        else if (walking && drunk >= 2) pose = { ...pose, mode: 'stagger' };
        else if (idle && time < this.hiccupUntil) pose = { ...pose, mode: 'hiccup', facing: 'down' };
        else if (idle && drunk) pose = { ...pose, mode: 'dstand', facing: 'down' };
      }
    }
    // Painted frames already bend, sway and slump: the tilt of the whole figure stays a hint.
    if (member.painted && !this.pianistShove) this.pianistLean = { angle: this.pianistLean.angle * .4, slump: 1 };
    this.pianistPainted = member.painted;
    this.pianistLift = standing ? 116 : (['sit', 'game', 'play', 'dplay', 'fall', 'sleep'] as Mode[]).includes(pose.mode) ? 92 : 112;
    this.drawSadCloud(standing && !cheered ? pose : undefined, time, still);
    // A poor pianist: his hat lies on the floor for tips while a guest has the piano, and while he is on his break.
    const hatShown = standing || (!this.pianistAway && !this.pianistWalk && base.tag === 'rest');
    if (hatShown && this.hatCoins !== Math.min(6, this.stats.tips)) this.drawHat();
    this.hat?.setVisible(hatShown);
    if (this.hatZone && hatShown !== !!this.hatZone.input?.enabled) { if (hatShown) this.hatZone.setInteractive({ useHandCursor: true }); else this.hatZone.disableInteractive(); }
    this.pianistActivity = activity; this.pianistDrunk = drunk; this.pianistSet = set;
    if (!still && !this.pianistAway) this.eveningEvents(set, activity, trip, drunk, pose, time);
    return pose;
  }
  /** The route of a break: out from beside the piano, a stop away, and back in time for the next set. */
  private trip(kind: PianistBreak) {
    const cached = this.trips.get(kind);
    if (cached) return cached;
    const aside = MUSIC_SALON.pianistAside, home: Stop = { at: aside, wait: 0, facing: 'right', tag: 'rest' };
    const away: Record<PianistBreak, Stop | undefined> = {
      rest: undefined,
      stretch: { at: STRETCH_SPOT, wait: 0, facing: 'down', tag: 'look' },
      bar: { at: BAR_SPOT, wait: 0, facing: 'left', mode: 'drink', tag: 'bar' },
      street: { at: STREET_OUT, wait: 0, facing: 'down', tag: 'out' },
      smoke: { at: STAIRS_OUT, wait: 0, facing: 'up', tag: 'out' },
      toilet: { at: STAIRS_OUT, wait: 0, facing: 'up', tag: 'out' },
    };
    const target = away[kind], first: Stop = { ...home, wait: kind === 'stretch' ? 5000 : 1500, tag: kind === 'stretch' ? 'stretch' : 'rest' };
    let plan: { route: Route; walkStart: number; start: number; end: number; home: number };
    if (!target) plan = { route: new Route([{ ...home, wait: PIANIST_REST_MS }], 60, 'arcade'), walkStart: Infinity, start: Infinity, end: Infinity, home: Infinity };
    else {
      const walking = new Route([first, target, home], 60, 'arcade').period - first.wait;
      const stay = Math.max(3000, Math.min(target.tag === 'out' ? OUT_MAX_MS : 26000, PIANIST_REST_MS - first.wait - walking - 4000));
      const route = new Route([first, { ...target, wait: stay }, { ...home, wait: PIANIST_REST_MS - first.wait - walking - stay }], 60, 'arcade');
      const there = route.segments.find(segment => segment.stop?.tag === target.tag)!;
      plan = { route, walkStart: first.wait, start: there.start, end: there.end, home: there.end + walking / 2 };
    }
    this.trips.set(kind, plan);
    return plan;
  }
  /** Lines and sounds as his evening moves on: leaving, ordering, coming back, waking up and being sick. */
  private eveningEvents(set: number, activity: PianistActivity, trip: { kind: PianistBreak; phase: string; exit?: Point } | undefined, drunk: number, pose: { x: number; y: number }, time: number) {
    const me = this.listener, volume = me ? 1 - (Math.hypot(me.x - pose.x, me.y - pose.y) - 180) / 720 : 0;
    const key = `${set}:${activity}:${trip?.phase ?? ''}`;
    if (key !== this.eveningKey) {
      this.eveningKey = key;
      if (trip?.phase === 'start' && trip.kind === 'stretch') this.pianistSays(time, FLOOR_LINES.stretch);
      if (trip?.phase === 'go' && trip.kind === 'street') this.pianistSays(time, FLOOR_LINES.leaveStreet);
      if (trip?.phase === 'go' && (trip.kind === 'smoke' || trip.kind === 'toilet')) this.pianistSays(time, FLOOR_LINES.leaveToilet);
      if (trip?.phase === 'there' && trip.kind === 'bar') { this.night.drinks++; this.pianistSays(time, drunk > 1 ? FLOOR_LINES.barOrderDrunk : FLOOR_LINES.barOrder); }
      if (trip?.phase === 'back' && trip.kind === 'street') { this.night.smokes++; this.smokeUntil = time + 17000; this.later.push({ at: time + 1800, run: () => this.pianistSays(this.scene.time.now, FLOOR_LINES.backStreet) }); }
      if (trip?.phase === 'back' && trip.kind === 'smoke') { this.night.smokes++; this.smokeUntil = time + 9000; this.later.push({ at: time + 1800, run: () => this.pianistSays(this.scene.time.now, FLOOR_LINES.backSmoke) }); }
      if (trip?.phase === 'back' && trip.kind === 'toilet') { if (playFlush(volume)) this.night.flushes++; this.later.push({ at: time + 1800, run: () => this.pianistSays(this.scene.time.now, FLOOR_LINES.backToilet) }); }
      if (activity === 'rise') this.pianistSays(time, FLOOR_LINES.wake);
      if (activity === 'sick') { this.night.sick++; playRetch(volume); }
      if (activity === 'sorry') this.pianistSays(time, FLOOR_LINES.sorry);
    }
    // The doorman sees him out to the street.
    if (trip?.kind === 'street' && trip.phase === 'go' && this.doormanToldSet !== set && Math.hypot(pose.x - DOOR_POST.x, pose.y - DOOR_POST.y) < 170) {
      this.doormanToldSet = set; this.say('doorman', time, FLOOR_LINES.doormanSmoke, this.staffAnchor('doorman'));
    }
    if (activity === 'sleep') {
      if (time >= this.nextSnore) { this.nextSnore = time + 3400; if (playSnore(volume)) this.night.snores++; }
      if (time >= this.nextSleepZee) { this.nextSleepZee = time + 1500; this.zee({ x: MUSIC_SALON.pianistSeat.x - 14, y: MUSIC_SALON.pianistSeat.y + 6 }, time); }
    } else if (drunk >= 2 && this.pianistAlpha > .5 && activity !== 'fall' && time >= this.nextHiccup) {
      this.nextHiccup = time + 7000 + Math.random() * 7000;
      this.night.hiccups++; playHiccup(volume); this.hiccupUntil = time + 800;
      if (!this.bubbles.has('pianist')) this.say('pianist', time, FLOOR_LINES.hiccup, this.staffAnchor('pianist'), 1500);
    }
  }
  /** The blackout: head on the keys, asleep, up and swaying, off to this evening's spot, sick, then sorry. */
  private blackoutPose(at: NonNullable<ReturnType<typeof blackoutPhaseAt>>, time: number): ReturnType<Route['sample']> {
    const { phase, k } = at, seat = MUSIC_SALON.pianistSeat, route = sickRoute(at.blackout.spot), up = route.there[0]!;
    if (phase === 'fall' || phase === 'sleep') {
      // Slumped forward over the keyboard, breathing slowly.
      const drop = phase === 'fall' ? 1 - (1 - k) ** 3 : 1;
      this.pianistLean = { angle: -5 * drop, slump: 1 - .16 * drop + (phase === 'sleep' ? Math.sin(time / 900) * .014 : 0) };
      return { ...seat, y: seat.y - 3 * drop, facing: 'up', mode: phase === 'fall' && k < .7 ? 'fall' : 'sleep', tag: 'play', progress: k };
    }
    if (phase === 'rise') {
      this.pianistLean = { angle: Math.sin(time / 240) * 9 * (1 - k * .5), slump: .93 };
      return { ...up, facing: 'down', mode: 'wake', tag: 'play', progress: k };
    }
    if (phase === 'stagger') {
      // Weaving along the route; the sway fades as he reaches the spot so he stops right on it.
      const step = alongRoute(route.there, routeLength(route.there) * k), wobble = Math.sin(time / 210) * 7 * Math.min(1, (1 - k) * 6);
      this.pianistLean = { angle: Math.sin(time / 230) * 11, slump: .95 };
      return { x: step.x + wobble * .4, y: step.y + wobble * .3, facing: step.facing, mode: 'stagger', tag: 'play', progress: k };
    }
    if (phase === 'sick') {
      // Two heaves, bent over toward the side the spot leaves open.
      const heave = Math.max(0, Math.sin(k * Math.PI * 4)) * (k < .8 ? 1 : 0);
      this.pianistLean = { angle: (route.facing === 'left' ? -2 : 2) + Math.sin(time / 600) * 2, slump: .9 - heave * .07 };
      return { ...route.at, facing: route.facing, mode: 'sick', tag: 'play', progress: k };
    }
    // Sorry: a step back from the mess, a moment standing, then back to the place beside the piano.
    const elapsed = k * at.ms, walkMs = homeWalkMs(at.blackout.spot);
    this.pianistLean = { angle: Math.sin(time / 700) * 4, slump: .95 };
    if (elapsed < SORRY_STAND_MS) {
      const s = Math.min(1, elapsed / 700);
      return { x: route.at.x + (route.back.x - route.at.x) * s, y: route.at.y + (route.back.y - route.at.y) * s, facing: 'down', mode: 'sorry', tag: 'play', progress: k };
    }
    const walked = (elapsed - SORRY_STAND_MS) / Math.max(1, walkMs);
    if (walked < 1) return { ...alongRoute(route.home, routeLength(route.home) * walked), mode: 'walk', tag: 'play', progress: k };
    return { ...MUSIC_SALON.pianistAside, facing: 'right', mode: 'idle', tag: 'play', progress: k };
  }
  /** The cigarette after a smoke, the spew and the puddle, and smoke drifting down the stairs while he smokes up there. */
  private drawNight(pose: { x: number; y: number; facing: Facing }, now: number, time: number, still: boolean) {
    const g = this.nightArt; if (!g) return;
    g.clear().setDepth(pose.y + 2);
    if (still) { this.puddle?.clear(); this.puddleShown = false; return; }
    const period = this.pianistPeriod, set = Math.floor(now / period), night = pianistNight(set);
    if (time < this.smokeUntil && this.pianistAlpha > .5) {
      const side = pose.facing === 'left' ? -1 : 1, cx = pose.x + side * (this.pianistPainted ? 6 : 9), cy = pose.y - (this.pianistPainted ? 50 : 62);
      // Seen from behind, only the smoke shows over his shoulder.
      if (pose.facing !== 'up' && !this.pianistPainted) {
        g.lineStyle(2, 0xf3efe6).lineBetween(cx, cy, cx + side * 7, cy + 1);
        g.fillStyle(0xff7a3c, .6 + Math.sin(time / 180) * .3).fillCircle(cx + side * 7.5, cy + 1, 1.4);
      }
      for (let i = 0; i < 5; i++) {
        const age = (time / 1100 + i / 5) % 1;
        g.fillStyle(0xd9d6e0, .32 * (1 - age)).fillCircle(cx + side * (8 + age * 16), cy - age * 34, 2 + age * 6);
      }
    }
    if (night.break === 'smoke' && this.pianistActivity === 'smoke' && this.pianistAlpha < .05) {
      for (let i = 0; i < 4; i++) {
        const age = (time / 1800 + i / 4) % 1;
        g.setDepth(STAIRS_OUT.y + 2).fillStyle(0xcfcbd6, .22 * (1 - age)).fillCircle(STAIRS_OUT.x - 18 + i * 12 + Math.sin(time / 700 + i) * 6, STAIRS_OUT.y - 46 + age * 24, 5 + age * 9);
      }
    }
    // The painted pianist bends over toward the open side: his open mouth is low and ahead of his feet.
    const painted = this.pianistPainted, blackout = night.blackout, route = sickRoute(blackout?.spot ?? 0), spot = route.at;
    const ahead = route.facing === 'left' ? -1 : 1;
    const mouth = painted ? { x: spot.x + ahead * 10, y: spot.y - 30 } : { x: spot.x, y: spot.y - 56 };
    const floor = painted ? { x: spot.x + ahead * 18, y: spot.y + 6 } : { x: spot.x - ahead * 2, y: spot.y + 14 };
    if (blackout && this.pianistActivity === 'sick') {
      const phase = blackoutPhaseAt(now, period);
      const k = phase?.phase === 'sick' ? phase.k : 0, heave = Math.max(0, Math.sin(k * Math.PI * 4)) * (k < .8 ? 1 : 0);
      // Drawn, the stream comes with the open-mouthed frame; code-drawn, with each heave.
      const retching = painted ? this.pianistFrame.startsWith('sick-2') : heave > .3;
      if (retching) for (let i = 0; i < 7; i++) {
        const f = (time / 260 + i / 7) % 1;
        g.fillStyle(i % 2 ? 0xa7b65a : 0xc9c37a, .85).fillCircle(mouth.x + Math.sin(i * 2.1) * 3 + (floor.x - mouth.x) * f, mouth.y + (floor.y - mouth.y) * f * f, 3.4 - f * 1.4);
      }
    }
    // The puddle stays from the first heave until the end of his break, fading out at the last.
    const sickFrom = blackout ? set * period + blackout.wakeAt + wakePhases(blackout).stagger + 1200 : Infinity, until = set * period + period - 3000;
    const shown = now >= sickFrom && now < until;
    if (shown !== this.puddleShown || shown) {
      const p = this.puddle!; p.clear();
      if (shown) {
        const grow = Math.min(1, (now - sickFrom) / 4000), fade = Math.min(1, (until - now) / 6000), w = 58 * grow;
        p.fillStyle(0x8e9a4a, .75 * fade).fillEllipse(floor.x, floor.y, w, w * .34);
        p.fillStyle(0xb7b765, .8 * fade).fillEllipse(floor.x - 6 * grow, floor.y - 1, w * .42, w * .16).fillEllipse(floor.x + 9 * grow, floor.y + 2, w * .3, w * .12);
        p.fillStyle(0xe4dca0, .6 * fade).fillCircle(floor.x - 3 * grow, floor.y - 2, 1.4 * grow).fillCircle(floor.x + 7 * grow, floor.y, 1.1 * grow);
      }
      this.puddleShown = shown;
    }
  }
  private drawHat() {
    const aside = MUSIC_SALON.pianistAside, x = aside.x + 26, y = aside.y;
    const hat = this.hat ??= this.scene.add.graphics().setDepth(aside.y - .5).setName('pianist-hat-art');
    this.hatCoins = Math.min(6, this.stats.tips);
    hat.clear();
    hat.fillStyle(0x171624, .3).fillEllipse(x, y + 2, 22, 6);
    hat.fillStyle(0x24202a).fillEllipse(x, y, 20, 6);
    hat.fillStyle(0x3b3440).fillEllipse(x, y - 1, 12, 3.5);
    drawCoin(hat, x - 2, y - 1, .5); drawCoin(hat, x + 2, y - .5, .45);
    for (let i = 0; i < this.hatCoins; i++) drawCoin(hat, x - 4 + (i % 3) * 4, y - 1.6 - Math.floor(i / 3) * 1.2, .55);
  }
  /** A tip in the hat: the coin flies from the player, clinks, and he thanks them. */
  private tip() {
    const me = this.listener, aside = MUSIC_SALON.pianistAside, hat = { x: aside.x + 26, y: aside.y - 2 };
    if (!me || Math.hypot(me.x - hat.x, me.y - hat.y) > 280) { this.walkTo?.({ x: aside.x + 40, y: aside.y + 48 }); return; }
    this.stats.tips++;
    const land = () => {
      playCoin(.8); this.drawHat();
      if (this.pianistAway) this.cheeredUntil = this.scene.time.now + 20000;
      this.pianistSays(this.scene.time.now, FLOOR_LINES.thanks);
    };
    if (this.reduced()) { land(); return; }
    this.throwCoin({ x: me.x, y: me.y - 58 }, hat, aside.y + 2, 520, land);
  }
  /** A coin thrown in an arc; `land` runs when it arrives. */
  private throwCoin(from: Point, to: Point, depth: number, ms: number, land: () => void) {
    const coin = this.scene.add.graphics().setDepth(Math.max(depth, from.y + 60));
    this.flights.add(coin);
    const lift = 46 + Math.hypot(to.x - from.x, to.y - from.y) * .12;
    this.scene.tweens.addCounter({ from: 0, to: 1, duration: ms, onUpdate: tween => {
      const k = tween.getValue() ?? 0;
      coin.clear(); drawCoin(coin, from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k - Math.sin(k * Math.PI) * lift, .9 + Math.sin(k * Math.PI * 6) * .2);
    }, onComplete: () => { coin.destroy(); this.flights.delete(coin); land(); } });
  }
  /** Applause from the listeners near the salon when a piece ends. */
  private applaud(time: number) {
    const seat = MUSIC_SALON.pianistSeat, near = (p: Point) => Math.hypot(p.x - seat.x, p.y - seat.y) < 330;
    const clappers: Point[] = this.guests.filter(guest => guest.hall === this.hall && !guest.moving && near(guest)).map(guest => ({ x: guest.x, y: guest.y }));
    if (this.listener && !this.listenerMoving && near(this.listener)) clappers.push({ x: this.listener.x, y: this.listener.y });
    const me = this.listener, distance = me ? Math.hypot(me.x - seat.x, me.y - seat.y) : Infinity;
    this.stats.bows++;
    this.stats.clappers = clappers.length;
    this.stats.claps += playApplause(1 - (distance - 180) / 720, clappers.length);
    this.clapAt = clappers;
    this.applauseUntil = time + 2300;
  }
  private drawApplause(time: number, still: boolean) {
    const g = this.applause; if (!g) return;
    g.clear();
    if (time >= this.applauseUntil) return;
    // Small bursts over each listener's hands, flickering with the claps.
    for (const [i, at] of this.clapAt.entries()) {
      const beat = still ? 1 : Math.abs(Math.sin(time / 70 + i * 1.7)), x = at.x, y = at.y - 66;
      g.lineStyle(1.6, 0xf6e3ab, .4 + beat * .6);
      for (const a of [-2.4, -1.57, -.74]) g.lineBetween(x + Math.cos(a) * 6, y + Math.sin(a) * 6, x + Math.cos(a) * (9 + beat * 4), y + Math.sin(a) * (9 + beat * 4));
    }
  }
  /** A spinning record and notes from the horn while the gramophone plays. */
  private drawRecord(time: number, still: boolean) {
    const g = this.record; if (!g) return;
    g.clear();
    if (!this.gramophone?.piece) return;
    const x = 965, y = 327, a = still ? 0 : time / 260;
    g.fillStyle(0x121014).fillEllipse(x, y, 26, 6);
    g.fillStyle(0xb8423a).fillEllipse(x, y, 7, 2);
    g.fillStyle(0xfff4d9, .55).fillCircle(x + Math.cos(a) * 9, y + Math.sin(a) * 2, 1.2);
    if (!still && time >= this.nextRecordNote) { this.nextRecordNote = time + 1300 + Math.random() * 600; this.note({ x: 950 - 14, y: 310 + 86 }, time, 0, true); }
  }
  /** A couple dancing while a piece in three plays; they fade in and out with the piece. */
  /**
   * What a painted worker is doing right now, from the stop and how far into it they are:
   * the clock alone decides, so every open floor shows the same beat. With reduced motion the clock stands at zero.
   */
  private staffAct(member: Staff, pose: ReturnType<Route['sample']>, now: number, time: number): string | undefined {
    if (!member.npc) return undefined;
    const p = pose.progress, beat = (period: number) => (now / 1000) % period;
    switch (member.id) {
      case 'waiter':
        if (pose.mode === 'walk') return 'walk';
        // At the bar he polishes a glass, yawns and wipes a table; at a table he sets the drinks down and bows.
        if (pose.tag === 'bar') return p < .45 ? 'polish' : p < .6 ? 'yawn' : 'wipe';
        return p < .3 ? 'place' : p < .45 ? 'bow' : 'hold';
      case 'cleaner':
        if (time < this.cleanerScoldUntil) return 'scold';
        if (pose.mode === 'walk') return 'walk';
        return p < .5 ? 'mop' : p < .66 ? 'wring' : p < .88 ? 'mop' : 'sweat';
      case 'doorman': {
        if (time < this.doormanAct.until) return this.doormanAct.act;
        const b = beat(26);
        return b < 10 ? 'idle' : b < 17 ? 'watch' : b < 19.5 ? 'yawn' : 'idle';
      }
      case 'dancer-0': case 'dancer-1': return this.danceActs[member.id === 'dancer-0' ? 0 : 1];
      case 'hostess': {
        if (pose.mode === 'walk') return 'walk';
        if (pose.tag === 'rules') return 'point';
        const b = beat(22);
        return b < 8 ? 'greet' : b < 13 ? 'write' : b < 17 ? 'phone' : 'greet';
      }
      case 'sommelier':
        if (pose.mode === 'walk') return 'walk';
        return p < .4 ? 'pour' : p < .7 ? 'swirl' : 'nod';
      case 'gardener':
        if (pose.mode === 'walk') return 'walk';
        if (pose.tag === 'parrot') return 'parrot';
        if (pose.tag === 'look') return 'trim';
        return p < .72 ? 'water' : 'wipe';
    }
    return undefined;
  }
  private dancePose(index: number, now: number, busy: boolean, still: boolean): { pose: ReturnType<Route['sample']>; alpha: number } {
    const due = !busy && !this.pianistAway && this.pianistMood === 'play' ? playedPieceAt(now, this.pianistPeriod) : null;
    const piece = due ? REPERTOIRE[due.piece]! : undefined;
    const side = index ? -1 : 1, r = 20;
    if (!due || !piece || !DANCE_PIECES.has(piece.id)) {
      if (index === 0) this.dancerAlpha = 0;
      return { pose: { ...DANCE_FLOOR, x: DANCE_FLOOR.x + side * r, facing: index ? 'right' : 'left', mode: 'idle', tag: 'dance', progress: 0 }, alpha: 0 };
    }
    const alpha = Math.max(0, Math.min(1, due.offset / 1500, (piece.ms - due.offset) / 1500));
    if (index === 0) this.dancerAlpha = alpha;
    // They bow to each other as the waltz starts; at the end he applauds the pianist and she curtsies.
    // Every nine seconds she twirls under his arm and dips back.
    const left = piece.ms - due.offset, figure = due.offset % 9000;
    this.danceActs[index] = still ? 'idle' : due.offset < 1600 ? 'bow' : left < 2600 ? (index ? 'bow' : 'clap') : index && figure > 6200 ? (figure < 7500 ? 'twirl' : 'dip') : 'dance';
    const turn = still ? 0 : due.offset / 3400 * Math.PI;
    const x = DANCE_FLOOR.x + Math.cos(turn) * r * side, y = DANCE_FLOOR.y + Math.sin(turn) * r * .45 * side;
    // Each partner faces the other across the turn.
    const dx = -Math.cos(turn) * side, dy = -Math.sin(turn) * .45 * side;
    const facing: Facing = Math.abs(dx) > Math.abs(dy) * 1.6 ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    return { pose: { x, y, facing, mode: still ? 'idle' : 'walk', tag: 'dance', progress: 0 }, alpha };
  }
  /** Glasses the waiter leaves at each stop, and service for a guest or the player sitting nearby. */
  private waiterScenes(member: Staff, pose: ReturnType<Route['sample']>, now: number, time: number) {
    const route = member.route, t = ((now + member.offset) % route.period + route.period) % route.period;
    for (const segment of route.segments) {
      const stop = segment.stop; if (!stop || stop.tag !== 'serve') continue;
      const key = stop.at.x + ',' + stop.at.y, spot = GLASS_SPOTS[key], g = this.glasses.get(key);
      if (!spot || !g) continue;
      const since = ((t - segment.start - 1500) % route.period + route.period) % route.period;
      g.clear();
      if (since < GLASS_MS) drawGlass(g, spot.x, spot.y, spot.kind, Math.min(1, (GLASS_MS - since) / 3000));
    }
    const arrived = pose.stop && pose.stop !== this.waiterAt ? pose.stop : undefined;
    this.waiterAt = pose.stop;
    if (arrived?.tag === 'serve') {
      const spot = GLASS_SPOTS[arrived.at.x + ',' + arrived.at.y], near = (p: Point) => Math.hypot(p.x - arrived.at.x, p.y - arrived.at.y) < 300;
      const me = this.listener;
      if (spot && me?.seat?.startsWith('arcade-lounge') && near(me)) {
        this.say('waiter', time, FLOOR_LINES.served, this.staffAnchor('waiter'));
        this.served.set('self', { x: spot.x - 20, y: spot.y + 2, depth: spot.depth, kind: 'cocktail', until: time + GLASS_MS });
        this.stats.served++;
      } else {
        const guest = this.guests.find(guest => guest.hall === this.hall && guest.destination.startsWith('lounge-guest') && guest.seat && !guest.moving && near(guest));
        if (spot && guest) {
          this.say(guest.id, time, FLOOR_LINES.tea, this.guestAnchor(guest.id));
          this.later.push({ at: time + 1500, run: () => {
            this.say('waiter', this.scene.time.now, FLOOR_LINES.coming, this.staffAnchor('waiter'));
            this.served.set(guest.id, { x: spot.x + 18, y: spot.y + 1, depth: spot.depth, kind: 'tea', until: this.scene.time.now + GLASS_MS });
            this.stats.served++;
          } });
        }
      }
    }
    const art = this.servedArt;
    if (art) {
      art.clear();
      for (const [id, cup] of this.served) { if (time >= cup.until) this.served.delete(id); else drawGlass(art, cup.x, cup.y, cup.kind); }
    }
  }
  /** The wet-floor sign beside the cleaner, and her grumble when someone runs across the wet patch. */
  private cleanerScenes(pose: ReturnType<Route['sample']>, now: number, time: number, still: boolean) {
    if (pose.mode === 'work') this.signAt = { x: pose.x + (pose.facing === 'left' ? 48 : -48), y: pose.y + 8, until: time + 5000 };
    if (pose.mode === 'work' && !still && time >= this.nextShine) {
      // The wet patch grows where the mop sweeps, in front of her, and dries after she moves on.
      this.nextShine = time + 350;
      const side = pose.facing === 'left' ? -1 : 1;
      this.trail.push({ x: pose.x + side * (17 + Math.sin(time / 170) * 5), y: pose.y + 1, at: now });
    }
    const sign = this.sign;
    if (sign) {
      sign.clear();
      if (this.signAt && time < this.signAt.until) { drawWetSign(sign, this.signAt.x, this.signAt.y); sign.setDepth(this.signAt.y); }
    }
    const me = this.listener;
    if (still || !me || !this.listenerMoving || time < this.cleanerQuietUntil) return;
    if (this.trail.some(point => now - point.at < 3500 && Math.hypot(point.x - me.x, point.y - me.y) < 24)) {
      this.cleanerQuietUntil = time + 12000;
      this.stats.grumbles++;
      this.say('cleaner', time, FLOOR_LINES.wet, this.staffAnchor('cleaner'));
      this.cleanerScoldUntil = time + 2600;
    }
  }
  /** The doorman greets visitors and the player coming in from the street, and sees the player off. */
  private doorScenes(time: number) {
    const me = this.listener, door = CASINO_EXIT.arrival;
    const near = !!me && Math.hypot(me.x - door.x, me.y - door.y) < 140;
    if (near && !this.nearDoor && time >= this.doorQuietUntil) this.doorman(time, time - this.enteredAt < 2500 ? 'welcome' : 'farewell');
    this.nearDoor = near;
  }
  private doorman(time: number, kind: 'welcome' | 'farewell') {
    this.doorQuietUntil = time + 6000;
    this.doormanAct = { act: kind === 'welcome' ? 'open' : 'greet', until: time + 2600 };
    this.stats.greetings++;
    this.say('doorman', time, kind === 'farewell' ? FLOOR_LINES.farewell : this.evening > .5 ? FLOOR_LINES.welcomeEvening : FLOOR_LINES.welcomeDay, this.staffAnchor('doorman'));
  }
  /** Visitors are greeted at the door and toss a coin into the fountain for luck. */
  private visitorScenes(id: string, pose: ReturnType<Route['sample']>, time: number, still: boolean) {
    const outside = pose.tag === 'outside';
    if (this.wasOutside.get(id) && !outside && time >= this.doorQuietUntil) this.doorman(time, 'welcome');
    this.wasOutside.set(id, outside);
    if (pose.tag !== 'fountain') { this.fountainVisits.delete(id); return; }
    if (pose.progress > .2 && !this.fountainVisits.has(id)) { this.fountainVisits.set(id, -1); this.wish(id, pose, this.staffAnchor(id), time, still); }
  }
  private fountainScenes(time: number, still: boolean) {
    const here = new Set<string>();
    for (const guest of this.guests) {
      if (guest.hall !== this.hall || guest.moving || !guest.destination.startsWith('foyer-fountain')) continue;
      here.add(guest.id);
      const since = this.fountainVisits.get(guest.id);
      if (since === undefined) this.fountainVisits.set(guest.id, time);
      else if (since >= 0 && time - since > 1500) { this.fountainVisits.set(guest.id, -1); this.wish(guest.id, guest, this.guestAnchor(guest.id), time, still); }
    }
    for (const id of this.fountainVisits.keys()) if (id.startsWith('guest-') && !here.has(id)) this.fountainVisits.delete(id);
  }
  private wish(id: string, from: Point, anchor: () => Anchor | undefined, time: number, still: boolean) {
    this.stats.wishes++;
    this.say(id, time, FLOOR_LINES.wish, anchor);
    if (!this.decor.fountains.length) return;
    const f = FOYER.fountain, to = { x: f.x + (from.x - f.x) * .4 + (Math.random() - .5) * 16, y: f.y - 12 + (Math.random() - .5) * 8 };
    if (still) return;
    this.throwCoin({ x: from.x, y: from.y - 58 }, to, f.y + 29, 620, () => this.ripples.push({ ...to, start: this.scene.time.now }));
  }
  private drawSplash(time: number) {
    const g = this.splash; if (!g) return;
    g.clear();
    this.ripples = this.ripples.filter(r => time - r.start < 1400);
    for (const r of this.ripples) {
      const k = (time - r.start) / 1400;
      g.lineStyle(1.3, 0xd6f0f6, .8 * (1 - k)).strokeEllipse(r.x, r.y, 6 + k * 30, 2 + k * 9);
      if (k < .3) g.fillStyle(0xe8f8fb, .8 * (1 - k / .3)).fillCircle(r.x - 3, r.y - 6 - k * 20, 1.4).fillCircle(r.x + 3, r.y - 8 - k * 16, 1.2);
    }
  }
  /** Guests on the lounge sofas read the paper, and one of them dozes off. */
  private loungeScenes(time: number, still: boolean) {
    const g = this.lounge; if (!g) return;
    g.clear();
    this.loungeCount = { reading: 0, dozing: 0 };
    for (const guest of this.guests) {
      if (guest.hall !== this.hall || guest.moving || !guest.seat || !guest.destination.startsWith('lounge-guest')) continue;
      const dozing = [...guest.id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 3 === 0;
      if (dozing) {
        this.loungeCount.dozing++;
        if (!still && time >= this.nextZee) this.zee(guest, time);
      } else {
        this.loungeCount.reading++;
        drawNewspaper(g, guest.x, guest.y - 40, still ? 0 : (time + guest.x * 7) % 7000 / 800);
      }
    }
  }
  private zee(at: Point, time: number) {
    this.nextZee = time + 1100;
    const z = this.scene.add.text(at.x + 8, at.y - 78, 'z', { fontFamily: 'Georgia, serif', fontSize: '13px', fontStyle: 'italic', color: '#dfe6f5' }).setDepth(at.y + 98);
    this.zees.add(z);
    this.scene.tweens.add({ targets: z, y: z.y - 30, x: z.x + 12, scale: 1.5, alpha: 0, duration: 2400, onComplete: () => { z.destroy(); this.zees.delete(z); } });
  }
  private staffAnchor(id: string, lift = 96) {
    return (): Anchor | undefined => {
      const member = this.staff.find(m => m.id === id);
      if (!member || member.pose.alpha < .5) return undefined;
      return { x: member.pose.x, y: member.pose.y - (id === 'pianist' ? this.pianistLift : lift), depth: member.pose.y + 97 };
    };
  }
  private guestAnchor(id: string) {
    return (): Anchor | undefined => { const guest = this.guests.find(g => g.id === id && g.hall === this.hall); return guest ? { x: guest.x, y: guest.y - 96, depth: guest.y + 97 } : undefined; };
  }
  private say(id: string, time: number, lines: readonly string[], at: () => Anchor | undefined, ms = 3800) {
    this.bubbles.get(id)?.text.destroy();
    const text = this.scene.add.text(0, 0, t(pick(lines)), {
      fontFamily: 'Arial', fontSize: '11px', color: '#342f2a', backgroundColor: '#fff4d9', padding: { x: 7, y: 4 }, align: 'center', wordWrap: { width: 170 },
    }).setOrigin(.5, 1).setName('floor-line-' + id);
    this.bubbles.set(id, { text, until: time + ms, at });
    this.drawBubbles(time);
  }
  private drawBubbles(time: number) {
    for (const [id, bubble] of this.bubbles) {
      const at = time < bubble.until ? bubble.at() : undefined;
      if (!at) { bubble.text.destroy(); this.bubbles.delete(id); continue; }
      bubble.text.setPosition(at.x, at.y).setDepth(at.depth);
    }
  }
  /** A small grey cloud over the displaced pianist, with a few drops when motion is allowed. */
  private drawSadCloud(at: { x: number; y: number } | undefined, time: number, still: boolean) {
    if (!at) { this.sadCloud?.setVisible(false); return; }
    const g = this.sadCloud ??= this.scene.add.graphics();
    g.clear().setVisible(true).setDepth(at.y + 96);
    const x = at.x - 4, y = at.y - 99 + (still ? 0 : Math.sin(time / 900) * 1.5);
    g.fillStyle(0x7b8494, .9).fillCircle(x - 9, y + 2, 7).fillCircle(x, y - 3, 9).fillCircle(x + 10, y + 1, 7).fillRect(x - 9, y + 1, 19, 8);
    g.fillStyle(0x9aa3b2, .9).fillCircle(x - 2, y - 5, 5);
    if (still) return;
    for (let i = 0; i < 3; i++) {
      const phase = (time / 900 + i / 3) % 1;
      g.fillStyle(0x8fc3ea, .85 * (1 - phase)).fillEllipse(x - 7 + i * 7, y + 11 + phase * 16, 2.2, 4);
    }
  }
  /** The title of each piece over the piano for a few seconds after it begins. */
  private captionPiece(due: { piece: number; start: number } | null, time: number) {
    if (due && due.start !== this.captionedStart) {
      this.captionedStart = due.start;
      const piece = REPERTOIRE[due.piece]!, en = language === 'en';
      this.pieceCaption?.destroy();
      this.pieceCaption = this.scene.add.text(MUSIC_SALON.pianistSeat.x, 384, `♪ ${en ? piece.composer.en : piece.composer.ru} · ${en ? piece.title.en : '«' + piece.title.ru + '»'}`, {
        fontFamily: 'Georgia, serif', fontSize: '12px', fontStyle: 'italic', color: '#f6e7bf', backgroundColor: '#2a1f1acc', padding: { x: 8, y: 4 },
      }).setOrigin(.5, 1).setDepth(MUSIC_SALON.pianistSeat.y + 99).setName('pianist-piece-caption');
      this.pieceCaptionUntil = time + 6000;
    }
    const caption = this.pieceCaption;
    if (!caption) return;
    if (!due || time >= this.pieceCaptionUntil) { caption.destroy(); this.pieceCaption = undefined; return; }
    caption.setAlpha(Math.min(1, (this.pieceCaptionUntil - time) / 800));
  }
  private pianistSays(time: number, lines: readonly string[]) { this.say('pianist', time, lines, this.staffAnchor('pianist')); }
  private updateSky(now: number, time: number) {
    if (time < this.nextSky) return;
    this.nextSky = time + 2000;
    const evening = forcedEvening() ?? streetEvening(now);
    if (evening !== this.evening) { this.evening = evening; for (const window of this.windows) window.setAlpha(1 - evening); }
    const clock = this.clock, at = CLOCKS[this.hall];
    const moscow = new Date(now + 3 * 60 * 60 * 1000), minute = moscow.getUTCHours() * 60 + moscow.getUTCMinutes();
    if (!clock || !at || minute === this.clockMinute) return;
    this.clockMinute = minute;
    const { x, y } = at, hour = (minute / 60) % 12;
    clock.clear();
    clock.fillStyle(0x3a2a22, .5).fillCircle(x + 1, y + 2, 17);
    clock.fillStyle(0xc2a06a).fillCircle(x, y, 17);
    clock.fillStyle(0xf1e4c4).fillCircle(x, y, 13.5);
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; clock.fillStyle(0x6b4a3a).fillCircle(x + Math.sin(a) * 11, y - Math.cos(a) * 11, i % 3 ? .8 : 1.5); }
    const hand = (turn: number, length: number, width: number) => clock.lineStyle(width, 0x2d211b).lineBetween(x, y, x + Math.sin(turn * Math.PI * 2) * length, y - Math.cos(turn * Math.PI * 2) * length);
    hand(hour / 12, 7, 2.2); hand((minute % 60) / 60, 10.5, 1.4);
    clock.fillStyle(0xc2a06a).fillCircle(x, y, 1.8);
  }
  private note(pose: { x: number; y: number }, time: number, gap = 650, record = false) {
    if (!record) this.nextNote = time + gap + Math.random() * 700;
    const note = this.scene.add.text(pose.x - 10 + Math.random() * 40, pose.y - 92, Math.random() < .5 ? '♪' : '♫', { fontFamily: 'serif', fontSize: '18px', color: '#f1d89a' }).setDepth(pose.y + 90);
    this.notes.add(note);
    this.scene.tweens.add({ targets: note, y: note.y - 46, x: note.x + 18 - Math.random() * 36, alpha: 0, duration: 2200, onComplete: () => { note.destroy(); this.notes.delete(note); } });
  }
  private drawShine(now: number) {
    if (!this.shine) return;
    this.trail = this.trail.filter(point => now - point.at < 4000);
    this.shine.clear();
    for (const point of this.trail) this.shine.fillStyle(0xcfe7ef, .12 * (1 - (now - point.at) / 4000)).fillEllipse(point.x, point.y, 18, 5);
  }
  private drawBook(time: number) {
    const g = this.book; if (!g) return;
    g.clear(); if (!this.reading) return;
    // An open book in the reader's hands; a page turns now and then.
    const x = READING_CHAIR.x + 16, y = READING_CHAIR.y - 20;
    g.fillStyle(0x6b2a3a).fillRect(x - 11, y - 1, 22, 9);
    g.fillStyle(0xf2ead8).fillRect(x - 10, y - 2, 9.5, 8).fillRect(x + .5, y - 2, 9.5, 8);
    const turn = this.reduced() ? 0 : (time % 5200) / 700;
    if (turn < 1) { const w = Math.cos(turn * Math.PI) * 9.5; g.fillStyle(0xfff8e6).fillRect(x + Math.min(0, w), y - 3, Math.abs(w), 8); }
  }
  private drawParrot(time: number) {
    const g = this.parrot, at = this.decor.parrot; if (!g || !at) return;
    g.clear();
    const still = this.reduced(), bob = still ? 0 : Math.sin(time / 380) * 1.2, flap = !still && time % 6400 < 600 ? Math.sin(time / 50) : 0;
    const x = at.x, y = at.y - 82 + bob;
    g.fillStyle(0xd84b3a).fillEllipse(x, y, 13, 19);
    g.fillStyle(0x3a6ab0).fillEllipse(x - 5 - flap * 3, y + 2 - Math.abs(flap) * 5, 6, 13);
    g.fillStyle(0x4fb06a).fillTriangle(x - 3, y + 8, x + 3, y + 8, x + 1, y + 20);
    const look = still ? 1 : Math.sin(time / 2300) > 0 ? 1 : -1;
    g.fillStyle(0xd84b3a).fillCircle(x + look, y - 10, 6);
    g.fillStyle(0xffffff).fillCircle(x + look * 3, y - 11, 2).fillStyle(0x1d1a1a).fillCircle(x + look * 3.5, y - 11, 1);
    g.fillStyle(0xf1c34a).fillTriangle(x + look * 5, y - 10, x + look * 10, y - 8, x + look * 5, y - 6);
  }
  private drawWater(time: number) {
    const g = this.water; if (!g) return;
    g.clear(); this.drops = 0;
    if (this.reduced()) return;
    for (const fountain of this.decor.fountains) this.drawFountainWater(g, fountain, time);
  }
  private drawFountainWater(g: Phaser.GameObjects.Graphics, fountain: { x: number; y: number; k: number }, time: number) {
    const { x, k } = fountain, y = fountain.y;
    const top = { x, y: y - 112 * k }, bowl = y - 72 * k, basin = y - 16 * k;
    // Jets from the finial into the upper bowl and from the bowl into the basin.
    for (let i = 0; i < 18; i++) {
      const lower = i >= 8, side = i % 2 ? 1 : -1, phase = ((time / (lower ? 900 : 700)) + i * .37) % 1;
      const from = lower ? { x: x + side * (42 + (i % 3) * 4) * k, y: bowl + 2 * k } : top;
      const reach = (lower ? 30 + (i % 3) * 6 : 40) * k, drop = lower ? basin - bowl : bowl - top.y;
      const px = from.x + side * reach * phase, py = from.y - (lower ? 6 : 18) * k * Math.sin(phase * Math.PI) + drop * phase * phase;
      g.fillStyle(0xd6f0f6, .75 - phase * .4).fillCircle(px, py, (lower ? 1.8 : 2.2) * Math.max(.7, k));
      this.drops++;
    }
    g.lineStyle(2.5 * k, 0xd6f0f6, .7).lineBetween(x, top.y, x, top.y - 16 * k);
    for (let i = 0; i < 3; i++) {
      const phase = ((time / 2400) + i / 3) % 1;
      g.lineStyle(1.2, 0xa9dcea, .5 * (1 - phase)).strokeEllipse(x + (i - 1) * 46 * k, basin + 4 * k, (14 + phase * 40) * k, (4 + phase * 9) * k);
    }
  }
  getState(): FloorLifeState {
    const lines = Object.fromEntries([...this.bubbles].map(([id, bubble]) => [id, bubble.text.text]));
    const scenes: ArcadeScenesState | null = this.hall !== 'arcade' ? null : { ...this.stats, ...this.night, puddle: this.puddleShown, period: this.pianistPeriod, periods: Object.fromEntries(this.staff.map(member => [member.id, member.route.period])), gramophone: this.gramophone?.piece ?? '', glasses: [...this.glasses.values()].filter(g => g.commandBuffer.length > 0).length + this.served.size, sign: !!this.signAt && this.scene.time.now < this.signAt.until, dancers: this.dancerAlpha, ...this.loungeCount, lines };
    return { pianist: { ...(this.music?.getState() ?? { tune: -1, piece: '', played: 0 }), away: this.pianistAway, line: lines.pianist ?? '', mood: this.pianistMood, caption: this.pieceCaption?.text ?? '', activity: this.pianistActivity, drunk: this.pianistDrunk, set: this.pianistSet, alpha: this.pianistAlpha, painted: this.pianistPainted }, scenes, hall: this.hall, staff: Object.fromEntries(this.staff.map(member => [member.id, { ...member.pose }])), held: Object.fromEntries(this.staff.filter(member => member.prop).map(member => [member.id, member.prop!])), notes: this.notes.size, drops: this.drops, decor: this.decor.lights.length + this.decor.columns.length, reducedMotion: this.reduced(), evening: this.evening, clock: this.clockMinute < 0 ? '' : String(Math.floor(this.clockMinute / 60)).padStart(2, '0') + ':' + String(this.clockMinute % 60).padStart(2, '0') };
  }
}
