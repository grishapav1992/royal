import Phaser from 'phaser';
import { findPath, type Point } from './navigation';
import { characterScaleX, characterScaleY, characterTexture } from './characters';
import { drawFloorDecor, type DecorObjects } from './floorDecorArt';
import { DEFAULT_APPEARANCE, serializeAppearance, type Appearance } from '../shared/appearance';
import { HOST_DESK, MUSIC_SALON, READING_CHAIR } from '../shared/floorDecor';
import type { AmbientGuestView } from '../shared/ambientGuests';
import { CASINO_EXIT } from '../shared/street';
import { hallObstacles, type HallId } from '../shared/world';
import type { Facing } from '../shared/movement';
import { streetEvening } from '../shared/streetPlay';
import { forcedEvening } from './StreetAtmosphere';
import { HALL_WINDOWS, HALL_WINDOW_XS } from './hallWindows';
import { CAT_HOME } from '../shared/catHome';

type Mode = 'walk' | 'idle' | 'sit';
type Stop = { at: Point; wait: number; facing: Facing; mode?: Mode; tag?: string };
type Segment = { start: number; end: number; walk?: Point[]; lengths?: number[]; total?: number; stop?: Stop };
export type StaffPose = { x: number; y: number; facing: Facing; mode: Mode; tag: string; alpha: number };
export type FloorLifeState = { hall: HallId; staff: Record<string, StaffPose>; notes: number; drops: number; decor: number; reducedMotion: boolean; evening: number; clock: string };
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
  readonly prop: Phaser.GameObjects.Graphics;
  pose: StaffPose;
  readonly key: string;
  private animation = '';
  constructor(private scene: Phaser.Scene, readonly id: string, skin: number, appearance: string, readonly route: Route, readonly offset: number, private drawProp?: (g: Phaser.GameObjects.Graphics, pose: StaffPose, time: number) => void) {
    this.key = characterTexture(scene, skin, appearance);
    const start = route.sample(0, offset);
    this.shadow = scene.add.ellipse(start.x, start.y - 1, 30, 11, 0x171624, .3).setDepth(.05);
    this.sprite = scene.add.sprite(start.x, start.y, this.key, 'down-6').setOrigin(.5, 1);
    const scale = characterScaleX(this.sprite.frame);
    this.sprite.setScale(scale, characterScaleY(appearance, scale));
    this.prop = scene.add.graphics();
    this.pose = { ...start, alpha: 1 };
  }
  place(pose: StaffPose, time: number) {
    this.pose = pose;
    const animation = `${this.key}-${pose.mode}-${pose.facing}`;
    if (animation !== this.animation && this.scene.anims.exists(animation)) { this.sprite.play(animation, true); this.animation = animation; }
    this.sprite.setPosition(pose.x, pose.y).setDepth(pose.y).setAlpha(pose.alpha).setVisible(pose.alpha > .02);
    this.shadow.setPosition(pose.x, pose.y - 1).setAlpha(pose.alpha).setVisible(pose.alpha > .02 && pose.mode !== 'sit');
    this.prop.clear().setDepth(pose.y + .3).setAlpha(pose.alpha).setVisible(pose.alpha > .02);
    this.drawProp?.(this.prop, pose, time);
  }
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
  constructor(private scene: Phaser.Scene, readonly hall: HallId, private reduced: () => boolean) {
    this.decor = drawFloorDecor(scene, hall);
    // Daytime views over the night windows, faded by the Moscow evening like the street.
    const day = hall === 'arcade' ? 'window-city-day' : 'window-garden-day';
    if (scene.textures.exists(day)) for (const x of HALL_WINDOW_XS) {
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
    // The pianist plays for three minutes, then rests a minute beside the piano.
    const pianist = new Route([
      { at: seat, wait: 180000, facing: 'up', mode: 'sit', tag: 'play' },
      { at: aside, wait: 60000, facing: 'right', tag: 'rest' },
    ], 60, 'arcade');
    this.staff.push(new Staff(s, 'pianist', 0, PIANIST, pianist, 0));
    const waiter = new Route([
      { at: { x: 430, y: 610 }, wait: 7000, facing: 'left', tag: 'bar' },
      { at: { x: 420, y: 1050 }, wait: 5000, facing: 'left', tag: 'serve' },
      { at: { x: 685, y: 1050 }, wait: 5000, facing: 'right', tag: 'serve' },
      { at: { x: 2000, y: 650 }, wait: 6000, facing: 'right', tag: 'serve' },
      { at: { x: 2520, y: 1040 }, wait: 6000, facing: 'right', tag: 'serve' },
    ], 72, 'arcade');
    this.staff.push(new Staff(s, 'waiter', 0, WAITER, waiter, 0, (g, pose) => {
      // A round tray with two glasses, held at shoulder height on the walking side.
      const side = pose.facing === 'left' ? -1 : 1, x = pose.x + side * 15, y = pose.y - 47;
      g.fillStyle(0x5a5a62).fillEllipse(x, y + 1.5, 24, 6);
      g.fillStyle(0xd8d6cf).fillEllipse(x, y, 24, 6);
      g.fillStyle(0xd6ed88, .9).fillTriangle(x - 7, y - 10, x - 1, y - 10, x - 4, y - 4);
      g.fillStyle(0xe7bb5b, .9).fillRect(x + 2, y - 9, 4, 7);
      g.fillStyle(0xffffff, .6).fillRect(x + 2, y - 9, 1, 7);
    }));
    const cleaner = new Route([
      { at: { x: 300, y: 1236 }, wait: 9000, facing: 'right', tag: 'mop' },
      { at: { x: 1060, y: 1236 }, wait: 7000, facing: 'right', tag: 'mop' },
      { at: { x: 1880, y: 1236 }, wait: 9000, facing: 'left', tag: 'mop' },
      { at: { x: 2450, y: 1180 }, wait: 8000, facing: 'left', tag: 'mop' },
    ], 34, 'arcade');
    this.staff.push(new Staff(s, 'cleaner', 0, CLEANER, cleaner, 0, (g, pose, time) => {
      // The mop swings while mopping and trails behind while walking.
      const side = pose.facing === 'left' ? -1 : 1;
      const swing = pose.tag === 'mop' && !this.reduced() ? Math.sin(time / 260) * 10 : 0;
      const hand = { x: pose.x + side * 10, y: pose.y - 34 }, head = { x: pose.x + side * 22 + swing, y: pose.y - 2 };
      g.lineStyle(2.5, 0x9a7a52).lineBetween(hand.x, hand.y, head.x, head.y - 4);
      g.fillStyle(0xdedad0).fillEllipse(head.x, head.y, 18, 6);
      g.fillStyle(0xb9b4a8).fillRect(head.x - 8, head.y - 1, 16, 2);
      g.fillStyle(0x3a6a8a).fillRoundedRect(pose.x - side * 26 - 8, pose.y - 16, 16, 15, 3);
      g.fillStyle(0x7fb3cc).fillEllipse(pose.x - side * 26, pose.y - 16, 14, 4);
    }));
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
      { at: { x: 1350, y: 610 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 2350, y: 520 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 3000, y: 610 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 3880, y: 570 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 3650, y: 1130 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 2730, y: 1110 }, wait: 6000, facing: 'down', tag: 'serve' },
      { at: { x: 2200, y: 1110 }, wait: 5000, facing: 'up', tag: 'serve' },
      { at: { x: 4625, y: 820 }, wait: 6000, facing: 'up', tag: 'serve' },
    ], 70, 'github');
    this.staff.push(new Staff(this.scene, 'sommelier', 0, SOMMELIER, sommelier, 0, (g, pose) => {
      // A tray of champagne flutes.
      const side = pose.facing === 'left' ? -1 : 1, x = pose.x + side * 15, y = pose.y - 47;
      g.fillStyle(0x5a5a62).fillEllipse(x, y + 1.5, 24, 6);
      g.fillStyle(0xd8d6cf).fillEllipse(x, y, 24, 6);
      for (const dx of [-7, 0, 7]) { g.fillStyle(0xf3dc8a, .9).fillRect(x + dx - 1.5, y - 12, 3, 8); g.fillStyle(0xffffff, .7).fillRect(x + dx - .5, y - 4, 1, 3); }
    }));
  }
  private buildTables() {
    const gardener = new Route([
      { at: { x: 2300, y: 700 }, wait: 5000, facing: 'right', tag: 'look' },
      { at: { x: 2340, y: 1010 }, wait: 8000, facing: 'up', tag: 'water' },
      { at: { x: 2580, y: 1010 }, wait: 8000, facing: 'up', tag: 'water' },
      { at: { x: 3060, y: 925 }, wait: 7000, facing: 'up', tag: 'water' },
      { at: { x: 3560, y: 540 }, wait: 7000, facing: 'up', tag: 'parrot' },
      { at: { x: 4380, y: 605 }, wait: 7000, facing: 'up', tag: 'water' },
      { at: { x: 4830, y: 572 }, wait: 8000, facing: 'up', tag: 'water' },
      { at: { x: 4720, y: 945 }, wait: 7000, facing: 'up', tag: 'water' },
    ], 40, 'tables');
    this.staff.push(new Staff(this.scene, 'gardener', 0, GARDENER, gardener, 0, (g, pose, time) => {
      // A green watering can; it tips forward and drips while watering.
      const side = pose.facing === 'left' ? -1 : 1, watering = pose.tag === 'water';
      const x = pose.x + (pose.facing === 'up' ? 16 : side * 16), y = pose.y - (watering ? 40 : 30);
      g.fillStyle(0x4f8a5a).fillRoundedRect(x - 7, y - 6, 14, 12, 3);
      g.lineStyle(2, 0x3f6e48).strokeCircle(x, y - 8, 4);
      g.lineStyle(2.5, 0x4f8a5a).lineBetween(x + 6, y, x + 14, y - (watering ? -4 : 6));
      if (watering && !this.reduced()) for (let i = 0; i < 4; i++) { const t = ((time / 500) + i / 4) % 1; g.fillStyle(0xa9dcea, .8 - t * .6).fillCircle(x + 15 + t * 3, y - 2 + t * 26, 1.6); }
    }));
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
    if (!active) { for (const note of this.notes) { this.scene.tweens.killTweensOf(note); note.destroy(); } this.notes.clear(); }
  }
  update(time: number, wallNow: number, pianoBusy: boolean, guests: readonly AmbientGuestView[] = []) {
    if (!this.active) return;
    const now = wallNow + this.shift;
    this.updateSky(wallNow, time);
    const still = this.reduced();
    for (const member of this.staff) {
      let pose = member.route.sample(still ? 0 : now, member.offset);
      let alpha = 1;
      if (member.id === 'pianist' && pianoBusy) pose = { ...MUSIC_SALON.pianistAside, facing: 'right', mode: 'idle', tag: 'listen', progress: 0 };
      if (member.id.startsWith('visitor')) {
        // Visitors fade in at the street door and out again when they leave.
        const door = CASINO_EXIT.arrival, d = Math.hypot(pose.x - door.x, pose.y - (door.y + 40));
        alpha = pose.tag === 'outside' ? 0 : Math.min(1, d / 60);
      }
      member.place({ x: pose.x, y: pose.y, facing: pose.facing, mode: pose.mode, tag: pose.tag, alpha }, time);
      if (member.id === 'pianist' && pose.tag === 'play' && !still && time >= this.nextNote) this.note(pose, time);
      if (member.id === 'cleaner' && pose.mode === 'walk' && !still) {
        const last = this.trail[this.trail.length - 1];
        if (!last || Math.hypot(last.x - pose.x, last.y - pose.y) > 26) this.trail.push({ x: pose.x - (pose.facing === 'left' ? -18 : 18), y: pose.y, at: now });
      }
    }
    this.reading = guests.some(guest => guest.hall === this.hall && guest.destination === 'library-reading' && !guest.moving && guest.seat !== '');
    this.drawBook(time);
    this.drawParrot(time);
    if (this.decor.jukebox && !still && time >= this.nextNote) this.note({ x: this.decor.jukebox.x - 14, y: this.decor.jukebox.y + 4 }, time, 1600);
    this.drawShine(now);
    this.drawWater(time);
    if (!still) for (const [i, light] of this.decor.lights.entries()) light.setAlpha(.82 + Math.sin(time / (900 + i * 170) + i) * .18);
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
    return { hall: this.hall, staff: Object.fromEntries(this.staff.map(member => [member.id, { ...member.pose }])), notes: this.notes.size, drops: this.drops, decor: this.decor.lights.length + this.decor.columns.length, reducedMotion: this.reduced(), evening: this.evening, clock: this.clockMinute < 0 ? '' : String(Math.floor(this.clockMinute / 60)).padStart(2, '0') + ':' + String(this.clockMinute % 60).padStart(2, '0') };
  }
}
