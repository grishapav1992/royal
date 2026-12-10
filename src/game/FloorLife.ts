import Phaser from 'phaser';
import { findPath, type Point } from './navigation';
import { characterScaleX, characterScaleY, characterTexture } from './characters';
import { drawFloorDecor, type DecorObjects } from './floorDecorArt';
import { createStaffTexture, type StaffProp } from './staffPropArt';
import { DEFAULT_APPEARANCE, serializeAppearance, type Appearance } from '../shared/appearance';
import { HOST_DESK, MUSIC_SALON, READING_CHAIR } from '../shared/floorDecor';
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
import { PIANIST_REST_MS, PIANIST_SET_MS, REPERTOIRE, pianistPieceAt } from './pianistRepertoire';

type Mode = 'walk' | 'idle' | 'sit' | 'work';
type Stop = { at: Point; wait: number; facing: Facing; mode?: Mode; tag?: string };
type Segment = { start: number; end: number; walk?: Point[]; lengths?: number[]; total?: number; stop?: Stop };
export type StaffPose = { x: number; y: number; facing: Facing; mode: Mode; tag: string; alpha: number };
export type PianistMood = 'play' | 'rest' | 'pushed' | 'sad' | 'back';
export type FloorLifeState = { pianist: { tune: number; piece: string; played: number; away: boolean; line: string; mood: PianistMood; caption: string }; hall: HallId; staff: Record<string, StaffPose>; held: Record<string, StaffProp>; notes: number; drops: number; decor: number; reducedMotion: boolean; evening: number; clock: string };
/** Wall clocks that keep Moscow time. */
const CLOCKS: Partial<Record<HallId, Point>> = { arcade: { x: 2180, y: 128 }, tables: { x: 1280, y: 40 }, github: { x: 1280, y: 40 } };
/** Verification override: ?floor-clock=<ms> starts the staff time-table at that moment. */
const clockShift = () => { const value = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('floor-clock'); return value !== null && Number.isFinite(Number(value)) ? Number(value) - Date.now() : 0; };

const PUSHED_LINES = ['Эй! Я же играл!', 'Ну вот, опять без работы…', 'Эх… А я так хорошо начал.', 'Аккуратнее, это мой рояль…'];
const TAKEN_LINES = ['Играй, маэстро. Я подожду.', 'Ну вот, опять без работы…'];
const SAD_LINES = ['Эх…', 'Двадцать лет за этим роялем…', 'Хоть бы монетку бросили…', 'Это была моя лучшая пьеса…', 'Мимо нот… но с душой.'];
const BACK_LINES = ['Наконец-то! Продолжим.'];
const outfit = (patch: Partial<Appearance>) => serializeAppearance({ ...DEFAULT_APPEARANCE, ...patch });
const PIANIST = outfit({ hair: 3, hairColor: 0, top: 5, topColor: 9, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 0 });
const WAITER = outfit({ skinTone: 2, hair: 0, hairColor: 1, top: 0, topColor: 8, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 9 });
const GARDENER = outfit({ skinTone: 1, hair: 0, hairColor: 5, facialHair: 1, top: 0, topColor: 3, bottom: 0, bottomColor: 10, shoes: 1, shoeColor: 10, hat: 3, accessoryColor: 3 });
const HOSTESS = outfit({ gender: 1, skinTone: 1, hair: 6, hairColor: 3, top: 5, topColor: 11, bottom: 2, bottomColor: 9, shoes: 1, shoeColor: 11, earrings: 1, accessoryColor: 2, makeup: 2, makeupColor: 1 });
const SOMMELIER = outfit({ skinTone: 4, hair: 7, facialHair: 1, hairColor: 0, top: 0, topColor: 8, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 11 });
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
  sample(now: number, offset: number): { x: number; y: number; facing: Facing; mode: Mode; tag: string; progress: number } {
    const t = ((now + offset) % this.period + this.period) % this.period;
    const segment = this.segments.find(s => t >= s.start && t < s.end) ?? this.segments[0]!;
    if (segment.stop) { const s = segment.stop; return { ...s.at, facing: s.facing, mode: s.mode ?? 'idle', tag: s.tag ?? '', progress: (t - segment.start) / Math.max(1, segment.end - segment.start) }; }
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

class Staff {
  readonly sprite: Phaser.GameObjects.Sprite;
  readonly shadow: Phaser.GameObjects.Ellipse;
  pose: StaffPose;
  readonly key: string;
  private animation = '';
  private scaleX = 1;
  private scaleY = 1;
  /** A worker with a held item gets an atlas where the item is drawn in the hand, in every turn. */
  constructor(private scene: Phaser.Scene, readonly id: string, skin: number, appearance: string, readonly route: Route, readonly offset: number, readonly prop?: StaffProp) {
    this.key = prop ? createStaffTexture(scene, appearance, prop) : characterTexture(scene, skin, appearance);
    const start = route.sample(0, offset);
    this.shadow = scene.add.ellipse(start.x, start.y - 1, 30, 11, 0x171624, .3).setDepth(.05);
    this.sprite = scene.add.sprite(start.x, start.y, this.key, 'down-6').setOrigin(.5, 1);
    const scale = characterScaleX(this.sprite.frame);
    this.scaleX = scale; this.scaleY = characterScaleY(appearance, scale);
    this.sprite.setScale(this.scaleX, this.scaleY);
    this.pose = { ...start, alpha: 1 };
  }
  place(pose: StaffPose) {
    this.pose = pose;
    let animation = `${this.key}-${pose.mode}-${pose.facing}`;
    if (!this.scene.anims.exists(animation)) animation = `${this.key}-idle-${pose.facing}`;
    if (animation !== this.animation && this.scene.anims.exists(animation)) { this.sprite.play(animation, true); this.animation = animation; }
    this.sprite.setPosition(pose.x, pose.y).setDepth(pose.y).setAlpha(pose.alpha).setVisible(pose.alpha > .02);
    this.shadow.setPosition(pose.x, pose.y - 1).setAlpha(pose.alpha).setVisible(pose.alpha > .02 && pose.mode !== 'sit');
  }
  /** Tilts the figure about the feet and lowers it a little: a stumble or slumped shoulders. */
  lean(angle: number, slump = 1) { this.sprite.setAngle(angle).setScale(this.scaleX, this.scaleY * slump); }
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
  private pianistPeriod = 1;
  /** The pianist gives up the bench to a guest who sits down to play, and comes back after. */
  private pianistAway = false;
  private pianistMood: PianistMood = 'play';
  /** A guest who sits down while he plays shoves him off the bench: a short stumble before he walks aside. */
  private pianistShove?: { from: Point; start: number };
  private pianistWalk?: { from: Point; to: Point; start: number };
  private pianistLean = { angle: 0, slump: 1 };
  private nextSigh = 0;
  private sadCloud?: Phaser.GameObjects.Graphics;
  private pieceCaption?: Phaser.GameObjects.Text;
  private pieceCaptionUntil = 0;
  private captionedStart = -1;
  private pianistLine?: Phaser.GameObjects.Text;
  private pianistLineUntil = 0;
  private hat?: Phaser.GameObjects.Graphics;
  constructor(private scene: Phaser.Scene, readonly hall: HallId, private reduced: () => boolean) {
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
    if (this.decor.fountains.length) this.water = scene.add.graphics().setDepth(Math.max(...this.decor.fountains.map(f => f.y + 28 * f.k)) + .5);
    if (this.decor.parrot) this.parrot = scene.add.graphics().setDepth(this.decor.parrot.y - .2);
    if (hall === 'tables') this.book = scene.add.graphics().setDepth(READING_CHAIR.y + 16);
  }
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
    this.staff.push(new Staff(s, 'pianist', 0, PIANIST, pianist, 0));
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
    // Two visitors walk in from the street, look at the fountain and the machines, then leave.
    const door = { x: CASINO_EXIT.arrival.x, y: CASINO_EXIT.arrival.y + 40 };
    for (const [i, skin] of [[0, 7], [1, 9]] as const) {
      const visitor = new Route([
        { at: door, wait: 24000, facing: 'up', tag: 'outside' },
        { at: { x: 2250 + i * 100, y: 905 }, wait: 12000, facing: 'up', tag: 'fountain' },
        { at: { x: 1380 + i * 160, y: 1150 }, wait: 8000, facing: 'up', tag: 'machines' },
        { at: { x: 900 + i * 60, y: 760 }, wait: 5000, facing: 'up', tag: 'look' },
      ], 64, 'arcade');
      this.staff.push(new Staff(s, 'visitor-' + i, skin, '', visitor, i * visitor.period / 2));
    }
    this.shine = s.add.graphics().setDepth(.045);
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
    return this.staff.filter(member => member.pose.alpha > .5 && !member.id.startsWith('visitor')).map(member => ({
      id: 'staff-' + member.id, anchor: { x: member.pose.x, y: member.pose.y - 100 }, near: { x: member.pose.x, y: member.pose.y + 40 }, depth: member.pose.y,
    }));
  }
  setActive(active: boolean) {
    this.active = active;
    if (!active) this.music?.silence();
    if (!active) { for (const note of this.notes) { this.scene.tweens.killTweensOf(note); note.destroy(); } this.notes.clear(); }
  }
  update(time: number, wallNow: number, pianoBusy: boolean, guests: readonly AmbientGuestView[] = [], listener?: Point) {
    if (!this.active) return;
    const now = wallNow + this.shift;
    this.updateSky(wallNow, time);
    const still = this.reduced();
    for (const member of this.staff) {
      let pose = member.route.sample(still ? 0 : now, member.offset);
      let alpha = 1;
      if (member.id === 'pianist') pose = this.pianistPose(member, pose, pianoBusy, time, still);
      if (member.id.startsWith('visitor')) {
        // Visitors fade in at the street door and out again when they leave.
        const door = CASINO_EXIT.arrival, d = Math.hypot(pose.x - door.x, pose.y - (door.y + 40));
        alpha = pose.tag === 'outside' ? 0 : Math.min(1, d / 60);
      }
      // With reduced motion the watering and mopping loops hold their standing frame.
      member.place({ x: pose.x, y: pose.y, facing: pose.facing, mode: still && pose.mode === 'work' ? 'idle' : pose.mode, tag: pose.tag, alpha });
      if (member.id === 'pianist') {
        member.lean(this.pianistLean.angle, this.pianistLean.slump);
        // Notes rise from the keys only while a piece sounds, not in the pause between pieces.
        const piece = pose.tag === 'play' ? pianistPieceAt(now, this.pianistPeriod) : null;
        if (piece && !still && time >= this.nextNote) this.note(pose, time);
        this.captionPiece(piece, time);
      }
      if (member.id === 'cleaner' && pose.mode === 'work' && !still && time >= this.nextShine) {
        // The wet patch grows where the mop sweeps, in front of her, and dries after she moves on.
        this.nextShine = time + 350;
        const side = pose.facing === 'left' ? -1 : 1;
        this.trail.push({ x: pose.x + side * (17 + Math.sin(time / 170) * 5), y: pose.y + 1, at: now });
      }
    }
    // The pianist is heard only while he sits at the piano, louder the closer the listener stands.
    const pianist = this.staff.find(member => member.id === 'pianist');
    const distance = listener ? Math.hypot(listener.x - MUSIC_SALON.pianistSeat.x, listener.y - MUSIC_SALON.pianistSeat.y) : Infinity;
    this.music?.update(now, !!pianist && pianist.pose.tag === 'play' && !pianoBusy, 1 - (distance - 180) / 720);
    this.reading = guests.some(guest => guest.hall === this.hall && guest.destination === 'library-reading' && !guest.moving && guest.seat !== '');
    this.drawBook(time);
    this.drawParrot(time);
    if (this.decor.jukebox && !still && time >= this.nextNote) this.note({ x: this.decor.jukebox.x - 14, y: this.decor.jukebox.y + 4 }, time, 1600);
    this.drawShine(now);
    this.drawWater(time);
    if (!still) for (const [i, light] of this.decor.lights.entries()) light.setAlpha(.82 + Math.sin(time / (900 + i * 170) + i) * .18);
  }
  private pianistPose(member: Staff, pose: ReturnType<Route['sample']>, busy: boolean, time: number, still: boolean): ReturnType<Route['sample']> {
    const aside = MUSIC_SALON.pianistAside, here = { x: member.pose.x, y: member.pose.y };
    if (busy && !this.pianistAway) {
      this.pianistAway = true;
      this.pianistWalk = undefined;
      if (pose.tag === 'play') {
        // Shoved off the bench in the middle of a piece.
        this.pianistMood = 'pushed';
        if (!still) this.pianistShove = { from: here, start: time };
        this.pianistSays(time, PUSHED_LINES);
      } else {
        this.pianistMood = 'sad';
        if (!still && Math.hypot(here.x - aside.x, here.y - aside.y) > 2) this.pianistWalk = { from: here, to: aside, start: time };
        this.pianistSays(time, TAKEN_LINES);
      }
      this.nextSigh = time + 9000 + Math.random() * 5000;
    } else if (!busy && this.pianistAway) {
      this.pianistAway = false;
      this.pianistShove = undefined;
      this.pianistMood = 'back';
      if (!still) this.pianistWalk = { from: here, to: { x: pose.x, y: pose.y }, start: time };
      if (pose.tag === 'play') this.pianistSays(time, BACK_LINES);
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
    if (standing) {
      // He stands by the piano with his shoulders down, looking at the guest who took his place.
      this.pianistMood = 'sad';
      pose = { ...aside, facing: 'right', mode: 'idle', tag: 'sad', progress: 0 };
      this.pianistLean = { angle: -5 + (still ? 0 : Math.sin(time / 1500) * 1.2), slump: .955 };
      if (time >= this.nextSigh && !this.pianistLine) { this.pianistSays(time, SAD_LINES); this.nextSigh = time + 12000 + Math.random() * 9000; }
    } else if (!this.pianistAway && !this.pianistWalk) this.pianistMood = pose.tag === 'play' ? 'play' : 'rest';
    this.drawSadCloud(standing ? pose : undefined, time, still);
    // A poor pianist: his hat lies on the floor for tips while a guest has the piano.
    const hatShown = standing;
    if (hatShown && !this.hat) {
      const hat = this.hat = this.scene.add.graphics().setDepth(aside.y - .5);
      hat.fillStyle(0x171624, .3).fillEllipse(aside.x + 26, aside.y + 2, 22, 6);
      hat.fillStyle(0x24202a).fillEllipse(aside.x + 26, aside.y, 20, 6);
      hat.fillStyle(0x3b3440).fillEllipse(aside.x + 26, aside.y - 1, 12, 3.5);
      hat.fillStyle(0xe6c46a).fillCircle(aside.x + 24, aside.y - 1, 1.4).fillCircle(aside.x + 28, aside.y - .5, 1.2);
    }
    this.hat?.setVisible(hatShown);
    if (this.pianistLine) {
      if (time >= this.pianistLineUntil) { this.pianistLine.destroy(); this.pianistLine = undefined; }
      else this.pianistLine.setPosition(pose.x, pose.y - (standing ? 116 : 92)).setDepth(pose.y + 97);
    }
    return pose;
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
  private pianistSays(time: number, lines: readonly string[]) {
    this.pianistLine?.destroy();
    this.pianistLine = this.scene.add.text(0, 0, t(lines[Math.floor(Math.random() * lines.length)]!), {
      fontFamily: 'Arial', fontSize: '11px', color: '#342f2a', backgroundColor: '#fff4d9', padding: { x: 7, y: 4 }, align: 'center', wordWrap: { width: 170 },
    }).setOrigin(.5, 1);
    this.pianistLineUntil = time + 3800;
  }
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
  private note(pose: { x: number; y: number }, time: number, gap = 650) {
    this.nextNote = time + gap + Math.random() * 700;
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
    return { pianist: { ...(this.music?.getState() ?? { tune: -1, piece: '', played: 0 }), away: this.pianistAway, line: this.pianistLine?.text ?? '', mood: this.pianistMood, caption: this.pieceCaption?.text ?? '' }, hall: this.hall, staff: Object.fromEntries(this.staff.map(member => [member.id, { ...member.pose }])), held: Object.fromEntries(this.staff.filter(member => member.prop).map(member => [member.id, member.prop!])), notes: this.notes.size, drops: this.drops, decor: this.decor.lights.length + this.decor.columns.length, reducedMotion: this.reduced(), evening: this.evening, clock: this.clockMinute < 0 ? '' : String(Math.floor(this.clockMinute / 60)).padStart(2, '0') + ':' + String(this.clockMinute % 60).padStart(2, '0') };
  }
}
