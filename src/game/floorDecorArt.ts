import Phaser from 'phaser';
import { floorDecor, MUSIC_SALON, TROPHY_HALL, WALL_DECOR, WINTER_GARDEN, type DecorPiece } from '../shared/floorDecor';
import { HALL_WINDOWS, hallWindowXs } from './hallWindows';
import { HOLIDAY_FOYER } from './holidayLayout';
import { CARD_TOILET_DOOR } from '../shared/toilet';
import { STAIR_WINDOW } from '../shared/stairWindow';
import { cabinetsInHall } from '../shared/cabinets';
import { isCardGame } from '../shared/cardTables';
import { ACTIVITIES } from '../shared/activities';
import type { Point } from './navigation';
import { clubColumns } from '../shared/clubLayout';
import type { HallId } from '../shared/world';

type Paint = CanvasRenderingContext2D;
const RESOLUTION = 2;

/** Bakes one canvas drawing into a texture shared by every copy of the piece. */
export function bakeDecor(scene: Phaser.Scene, key: string, w: number, h: number, draw: (c: Paint) => void): string {
  const full = scene.sys.settings.key + '-decor-' + key;
  if (!scene.textures.exists(full)) {
    const texture = scene.textures.createCanvas(full, w * RESOLUTION, h * RESOLUTION)!;
    texture.context.save(); texture.context.scale(RESOLUTION, RESOLUTION); draw(texture.context); texture.context.restore();
    texture.refresh();
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => scene.textures.remove(full));
  }
  return full;
}
const ellipse = (c: Paint, x: number, y: number, rx: number, ry: number, fill: string) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill(); };
const rect = (c: Paint, x: number, y: number, w: number, h: number, fill: string) => { c.fillStyle = fill; c.fillRect(x, y, w, h); };
const round = (c: Paint, x: number, y: number, w: number, h: number, r: number, fill: string) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };

/** Size of each texture and where its foot stands, so the art and the footprint agree. */
const ART: Record<DecorPiece['kind'], { w: number; h: number; foot: number }> = {
  fountain: { w: 250, h: 200, foot: 34 },
  'high-table': { w: 48, h: 82, foot: 2 },
  palm: { w: 104, h: 156, foot: 2 },
  armchair: { w: 64, h: 66, foot: 2 },
  gramophone: { w: 54, h: 86, foot: 2 },
  'music-stand': { w: 34, h: 70, foot: 2 },
  rope: { w: 200, h: 50, foot: 4 },
  'cue-rack': { w: 46, h: 100, foot: 2 },
  bookcase: { w: 108, h: 156, foot: 2 },
  globe: { w: 46, h: 74, foot: 2 },
  'reading-lamp': { w: 40, h: 116, foot: 2 },
  jukebox: { w: 66, h: 110, foot: 2 },
  'coat-rack': { w: 46, h: 116, foot: 2 },
  flowerbed: { w: 116, h: 56, foot: 4 },
  'wicker-chair': { w: 64, h: 66, foot: 2 },
  'garden-table': { w: 62, h: 54, foot: 2 },
  'parrot-cage': { w: 60, h: 126, foot: 2 },
  'host-desk': { w: 140, h: 72, foot: 4 },
  'rules-board': { w: 54, h: 98, foot: 2 },
  'chip-table': { w: 48, h: 62, foot: 2 },
  vitrine: { w: 122, h: 112, foot: 4 },
  trophy: { w: 62, h: 96, foot: 2 },
  portrait: { w: 70, h: 90, foot: 0 },
  'card-painting': { w: 70, h: 90, foot: 0 },
  scoreboard: { w: 74, h: 48, foot: 0 },
  darts: { w: 50, h: 50, foot: 0 },
};

function drawFountain(c: Paint) {
  ellipse(c, 125, 172, 122, 26, 'rgba(23,14,26,.35)');
  ellipse(c, 125, 160, 116, 36, '#6f5f50');
  ellipse(c, 125, 152, 116, 34, '#a8927a');
  ellipse(c, 125, 150, 106, 28, '#d7b785');
  ellipse(c, 125, 151, 98, 24, '#3f7d94');
  ellipse(c, 125, 149, 84, 18, '#4f8fa6');
  c.strokeStyle = 'rgba(169,220,234,.55)'; c.lineWidth = 1.5;
  c.beginPath(); c.ellipse(125, 150, 60, 12, 0, 0, Math.PI * 2); c.stroke();
  // Pedestal and the upper bowl.
  round(c, 113, 92, 24, 60, 4, '#a8927a');
  rect(c, 117, 96, 4, 50, '#c9b394');
  ellipse(c, 125, 96, 50, 13, '#8d7a66');
  ellipse(c, 125, 92, 50, 12, '#d7b785');
  ellipse(c, 125, 92, 41, 8, '#4f8fa6');
  round(c, 120, 60, 10, 34, 3, '#c2a06a');
  ellipse(c, 125, 60, 13, 5, '#d7b785');
  ellipse(c, 125, 54, 6, 6, '#e6cc95');
  // Gold trim along the basin rim.
  c.strokeStyle = '#f1c679'; c.lineWidth = 2;
  c.beginPath(); c.ellipse(125, 150, 106, 28, 0, Math.PI * .05, Math.PI * .95); c.stroke();
}
function drawHighTable(c: Paint) {
  ellipse(c, 24, 79, 17, 4, 'rgba(23,14,26,.35)');
  ellipse(c, 24, 77, 14, 4, '#3d2a22');
  rect(c, 22, 28, 4, 50, '#5a3a2c');
  rect(c, 22, 28, 1.5, 50, '#8a6448');
  ellipse(c, 24, 26, 22, 8, '#3d2a22');
  ellipse(c, 24, 24, 22, 8, '#6b4a3a');
  c.strokeStyle = '#d7b785'; c.lineWidth = 1.5; c.beginPath(); c.ellipse(24, 24, 22, 8, 0, 0, Math.PI * 2); c.stroke();
  // A tall glass and a small candle.
  c.fillStyle = 'rgba(214,237,136,.85)'; c.beginPath(); c.moveTo(13, 9); c.lineTo(21, 9); c.lineTo(17, 17); c.closePath(); c.fill();
  rect(c, 16.3, 17, 1.4, 6, '#e8e2d0');
  rect(c, 30, 14, 5, 8, '#efe3c2');
  ellipse(c, 32.5, 12, 2, 3, '#f6c95a');
}
function drawPalm(c: Paint) {
  ellipse(c, 52, 152, 26, 5, 'rgba(23,14,26,.35)');
  round(c, 32, 122, 40, 32, 5, '#443a32');
  rect(c, 32, 128, 40, 3, '#b29463');
  for (let i = 0; i < 6; i++) { round(c, 46 + (i % 2), 66 + i * 10, 11, 11, 3, i % 2 ? '#7a5a3a' : '#8a6a46'); }
  const frond = (angle: number, length: number, color: string) => {
    c.save(); c.translate(52, 66); c.rotate(angle);
    c.fillStyle = color; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(length * .5, -14, length, 6); c.quadraticCurveTo(length * .5, -2, 0, 4); c.closePath(); c.fill();
    c.restore();
  };
  for (const [a, l, col] of [[-2.7, 48, '#456e57'], [-.45, 48, '#456e57'], [-2.2, 44, '#5f9a68'], [-.95, 44, '#5f9a68'], [-1.6, 40, '#729777'], [-3.05, 38, '#4f8a5a'], [-.1, 38, '#4f8a5a']] as const) frond(a, l, col);
  ellipse(c, 52, 64, 6, 5, '#7a5a3a');
}
type Upholstery = { base: string; seat: string; back: string; light: string; trim: string; legs: string };
const VELVET: Upholstery = { base: '#6e2a40', seat: '#8a3550', back: '#7a2f47', light: '#93405b', trim: '#d7b785', legs: '#3d2a22' };
const LEATHER: Upholstery = { base: '#7a4e30', seat: '#a8703f', back: '#8e5c36', light: '#b8804e', trim: '#e0c48a', legs: '#3d2a1c' };
const WICKER: Upholstery = { base: '#a8814e', seat: '#e9dcc0', back: '#c9a26a', light: '#dcbd86', trim: '#8a6a3a', legs: '#8a6a3a' };
/** `front` paints only the base and legs, drawn over a seated figure so its legs disappear into the chair. */
function drawArmchair(c: Paint, right: boolean, u: Upholstery = VELVET, weave = false, front = false) {
  c.save(); if (!right) { c.translate(64, 0); c.scale(-1, 1); }
  if (front) {
    rect(c, 14, 52, 4, 11, u.legs); rect(c, 48, 52, 4, 11, u.legs);
    round(c, 10, 40, 46, 14, 6, u.base);
    c.strokeStyle = u.trim; c.lineWidth = 1; c.beginPath(); c.moveTo(12, 50); c.lineTo(54, 50); c.stroke();
    c.restore(); return;
  }
  ellipse(c, 32, 63, 26, 5, 'rgba(23,14,26,.35)');
  rect(c, 14, 52, 4, 11, u.legs); rect(c, 48, 52, 4, 11, u.legs);
  round(c, 10, 36, 46, 18, 6, u.base);
  round(c, 14, 32, 40, 12, 5, u.seat);
  // The tall back on the far side, an arm on the near side.
  round(c, 6, 6, 16, 48, 7, u.back);
  round(c, 9, 10, 9, 38, 4, u.light);
  round(c, 40, 26, 18, 12, 5, u.back);
  if (weave) { c.strokeStyle = 'rgba(110,80,40,.55)'; c.lineWidth = 1; for (let y = 12; y < 52; y += 5) { c.beginPath(); c.moveTo(7, y); c.lineTo(21, y); c.stroke(); } for (let x = 14; x < 56; x += 5) { c.beginPath(); c.moveTo(x, 38); c.lineTo(x, 53); c.stroke(); } }
  c.strokeStyle = u.trim; c.lineWidth = 1; c.beginPath(); c.moveTo(12, 50); c.lineTo(54, 50); c.stroke();
  c.restore();
}
function drawGramophone(c: Paint) {
  ellipse(c, 27, 83, 20, 4, 'rgba(23,14,26,.35)');
  rect(c, 12, 50, 4, 33, '#5a3a2c'); rect(c, 38, 50, 4, 33, '#5a3a2c');
  round(c, 6, 44, 42, 9, 3, '#6b4a3a');
  rect(c, 6, 44, 42, 2, '#d7b785');
  round(c, 13, 30, 28, 15, 2, '#5a3a2c');
  ellipse(c, 27, 31, 13, 3, '#1d1a1a');
  rect(c, 26, 18, 2.5, 13, '#c2a06a');
  // Brass horn.
  c.fillStyle = '#d7aa58'; c.beginPath(); c.moveTo(27, 20); c.lineTo(6, 4); c.quadraticCurveTo(2, 14, 10, 24); c.closePath(); c.fill();
  c.fillStyle = '#f1c679'; c.beginPath(); c.ellipse(8, 14, 4, 10, -.5, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#8a6a3a'; c.beginPath(); c.ellipse(8, 14, 2, 6, -.5, 0, Math.PI * 2); c.fill();
}
function drawMusicStand(c: Paint) {
  ellipse(c, 17, 67, 12, 3, 'rgba(23,14,26,.35)');
  c.strokeStyle = '#3d3434'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(17, 28); c.lineTo(17, 64); c.moveTo(8, 67); c.lineTo(17, 58); c.lineTo(26, 67); c.stroke();
  round(c, 3, 6, 28, 22, 2, '#2c2626');
  rect(c, 5, 8, 24, 18, '#efe7d2');
  c.strokeStyle = '#8a7a66'; c.lineWidth = .8;
  for (let y = 11; y < 26; y += 4) { c.beginPath(); c.moveTo(7, y); c.lineTo(27, y); c.stroke(); }
  ellipse(c, 12, 13, 1.4, 1, '#3d3434'); ellipse(c, 20, 17, 1.4, 1, '#3d3434');
}
function drawRope(c: Paint) {
  for (const x of [8, 192]) {
    ellipse(c, x, 47, 9, 3, 'rgba(23,14,26,.35)');
    ellipse(c, x, 46, 7, 3, '#a8822f');
    rect(c, x - 2, 12, 4, 34, '#d7aa58');
    ellipse(c, x, 11, 4.5, 4.5, '#f1c679');
  }
  c.strokeStyle = '#7a1f3a'; c.lineWidth = 4; c.lineCap = 'round';
  c.beginPath(); c.moveTo(10, 18); c.quadraticCurveTo(100, 44, 190, 18); c.stroke();
  c.strokeStyle = 'rgba(255,170,190,.35)'; c.lineWidth = 1.2;
  c.beginPath(); c.moveTo(12, 16); c.quadraticCurveTo(100, 41, 188, 16); c.stroke();
}
function drawRug(c: Paint, w: number, h: number) {
  ellipse(c, w / 2, h / 2, w / 2, h / 2, '#5b2238');
  ellipse(c, w / 2, h / 2, w / 2 - 8, h / 2 - 6, '#6d2b44');
  c.strokeStyle = '#c2a06a'; c.lineWidth = 2;
  c.beginPath(); c.ellipse(w / 2, h / 2, w / 2 - 14, h / 2 - 11, 0, 0, Math.PI * 2); c.stroke();
  c.lineWidth = 1; c.strokeStyle = 'rgba(194,160,106,.6)';
  c.beginPath(); c.ellipse(w / 2, h / 2, w / 2 - 34, h / 2 - 24, 0, 0, Math.PI * 2); c.stroke();
  c.fillStyle = 'rgba(194,160,106,.7)';
  for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2; c.beginPath(); c.arc(w / 2 + Math.cos(a) * (w / 2 - 24), h / 2 + Math.sin(a) * (h / 2 - 17), 2, 0, Math.PI * 2); c.fill(); }
}
/** A column with a base, flutes, a capital and a small sconce, standing on the old footprint. */
export function drawColumn(c: Paint) {
  ellipse(c, 27, 150, 26, 6, 'rgba(23,14,26,.35)');
  rect(c, 3, 132, 48, 18, '#d7b785'); rect(c, 3, 132, 48, 3, '#efd9a8'); rect(c, 3, 147, 48, 3, '#a8895c');
  rect(c, 8, 26, 38, 106, '#775d48');
  for (const x of [14, 22, 30, 38]) { rect(c, x, 30, 3, 100, '#8b6e55'); rect(c, x + 3, 30, 1, 100, '#5f4a3a'); }
  rect(c, 8, 26, 38, 4, '#5f4a3a');
  rect(c, 2, 14, 50, 13, '#d7b785'); rect(c, 0, 8, 54, 7, '#c2a06a'); rect(c, 2, 14, 50, 2, '#efd9a8');
  ellipse(c, 6, 21, 5, 5, '#c2a06a'); ellipse(c, 48, 21, 5, 5, '#c2a06a');
  // Sconce on the front face.
  rect(c, 24, 62, 6, 4, '#c2a06a');
  c.fillStyle = '#f1c679'; c.beginPath(); c.moveTo(21, 66); c.lineTo(33, 66); c.lineTo(30, 78); c.lineTo(24, 78); c.closePath(); c.fill();
  ellipse(c, 27, 64, 3, 4, '#fff1c4');
}

function drawCueRack(c: Paint) {
  ellipse(c, 23, 97, 18, 4, 'rgba(23,14,26,.35)');
  round(c, 6, 84, 34, 12, 3, '#5a3a2c'); rect(c, 6, 84, 34, 2, '#c2a06a');
  rect(c, 6, 14, 4, 72, '#6b4a3a'); rect(c, 36, 14, 4, 72, '#6b4a3a'); round(c, 4, 10, 38, 7, 2, '#6b4a3a');
  for (const [x, color] of [[14, '#e0c48a'], [20, '#c9a26a'], [26, '#e0c48a'], [32, '#b08a5a']] as const) {
    rect(c, x - 1.5, 4, 3, 82, color); rect(c, x - 1.5, 60, 3, 26, '#3d2a22'); rect(c, x - 1.5, 4, 3, 3, '#f2ead8');
  }
  rect(c, 9, 76, 7, 6, '#5aa0d8');
}
function drawScoreboard(c: Paint) {
  round(c, 0, 0, 74, 48, 4, '#c2a06a'); round(c, 4, 4, 66, 40, 3, '#2a3a32');
  c.strokeStyle = '#d7b785'; c.lineWidth = 1;
  for (const y of [16, 32]) { c.beginPath(); c.moveTo(7, y); c.lineTo(67, y); c.stroke(); }
  for (let i = 0; i < 10; i++) { ellipse(c, 10 + i * 5.5 + (i > 2 ? 22 : 0), 16, 2.6, 3.2, i < 3 ? '#f1c679' : '#7a4a3a'); ellipse(c, 10 + i * 5.5 + (i > 4 ? 14 : 0), 32, 2.6, 3.2, i < 5 ? '#e9e2d0' : '#7a4a3a'); }
}
function drawBookcase(c: Paint, ladder: boolean) {
  ellipse(c, 54, 153, 50, 5, 'rgba(23,14,26,.35)');
  rect(c, 4, 6, 100, 148, '#4f3828'); rect(c, 4, 6, 100, 6, '#c2a06a'); rect(c, 8, 12, 92, 138, '#2c2018');
  const colors = ['#8a3a3a', '#3a6a5a', '#c9a55a', '#4a5a8a', '#7a4a6a', '#b07a4a'];
  for (let shelf = 0; shelf < 4; shelf++) {
    const base = 44 + shelf * 34;
    let x = 10;
    for (let n = 0; x < 96; n++) {
      const w = 5 + (n * 7 + shelf * 3) % 5, h = 20 + (n * 5 + shelf * 11) % 10;
      rect(c, x, base - h, w, h, colors[(n + shelf * 2) % colors.length]!);
      rect(c, x + 1, base - h + 3, w - 2, 1.5, 'rgba(241,214,150,.6)');
      x += w + 1;
    }
    rect(c, 8, base, 92, 4, '#5a3f2c');
  }
  if (ladder) {
    c.strokeStyle = '#a8825a'; c.lineWidth = 3;
    c.beginPath(); c.moveTo(70, 2); c.lineTo(86, 154); c.moveTo(88, 2); c.lineTo(104, 154); c.stroke();
    c.lineWidth = 2; for (let i = 1; i < 8; i++) { const t = i / 8; c.beginPath(); c.moveTo(70 + 16 * t, 2 + 152 * t); c.lineTo(88 + 16 * t, 2 + 152 * t); c.stroke(); }
  }
}
function drawGlobe(c: Paint) {
  ellipse(c, 23, 71, 16, 4, 'rgba(23,14,26,.35)');
  rect(c, 21, 44, 4, 26, '#6b4a3a'); ellipse(c, 23, 70, 13, 3, '#5a3a2c');
  ellipse(c, 23, 24, 18, 18, '#3f7a8a');
  c.fillStyle = '#9fc07a'; c.beginPath(); c.moveTo(12, 16); c.quadraticCurveTo(22, 8, 28, 18); c.quadraticCurveTo(22, 26, 14, 24); c.closePath(); c.fill();
  c.beginPath(); c.moveTo(26, 28); c.quadraticCurveTo(34, 26, 34, 36); c.quadraticCurveTo(28, 38, 26, 28); c.fill();
  c.strokeStyle = '#c9a55a'; c.lineWidth = 2.5; c.beginPath(); c.arc(23, 24, 21, Math.PI * .75, Math.PI * 2.25); c.stroke();
}
function drawReadingLamp(c: Paint) {
  ellipse(c, 20, 113, 14, 3.5, 'rgba(23,14,26,.35)');
  ellipse(c, 20, 112, 11, 3, '#3d3434'); rect(c, 18.5, 30, 3, 82, '#3d3434');
  c.fillStyle = '#355b42'; c.beginPath(); c.moveTo(6, 34); c.lineTo(12, 12); c.lineTo(28, 12); c.lineTo(34, 34); c.closePath(); c.fill();
  rect(c, 6, 33, 28, 3, '#c4b580'); ellipse(c, 20, 36, 8, 2.5, '#fff1c4');
}
function drawJukebox(c: Paint) {
  ellipse(c, 33, 107, 30, 5, 'rgba(23,14,26,.35)');
  c.fillStyle = '#6b2a3a'; c.beginPath(); c.moveTo(4, 106); c.lineTo(4, 34); c.quadraticCurveTo(33, -8, 62, 34); c.lineTo(62, 106); c.closePath(); c.fill();
  c.fillStyle = '#f1c679'; c.beginPath(); c.moveTo(10, 100); c.lineTo(10, 36); c.quadraticCurveTo(33, 2, 56, 36); c.lineTo(56, 100); c.closePath(); c.fill();
  c.fillStyle = '#2a1a2e'; c.beginPath(); c.moveTo(14, 60); c.lineTo(14, 38); c.quadraticCurveTo(33, 10, 52, 38); c.lineTo(52, 60); c.closePath(); c.fill();
  for (const [i, color] of ['#e05a5a', '#f1c34a', '#5ac08a', '#5a9ad8'].entries()) { c.strokeStyle = color; c.lineWidth = 2; c.beginPath(); c.arc(33, 46, 6 + i * 3.5, Math.PI * 1.1, Math.PI * 1.9); c.stroke(); }
  round(c, 16, 64, 34, 14, 2, '#e9e2d0');
  for (let i = 0; i < 4; i++) rect(c, 19 + i * 8, 67, 5, 8, i % 2 ? '#c94a4a' : '#3a6ab0');
  round(c, 16, 82, 34, 14, 2, '#3a2230');
  for (let x = 19; x < 48; x += 4) rect(c, x, 84, 2, 10, '#8a6a3a');
}
function drawCoatRack(c: Paint) {
  ellipse(c, 23, 113, 16, 4, 'rgba(23,14,26,.35)');
  c.strokeStyle = '#5a3a2c'; c.lineWidth = 3; c.beginPath(); c.moveTo(10, 114); c.lineTo(23, 100); c.lineTo(36, 114); c.stroke();
  rect(c, 21.5, 8, 3, 94, '#6b4a3a');
  c.lineWidth = 2; c.beginPath(); c.moveTo(23, 14); c.lineTo(9, 8); c.moveTo(23, 14); c.lineTo(37, 8); c.stroke();
  // A coat on one hook and a hat on the other.
  c.fillStyle = '#3a4a6a'; c.beginPath(); c.moveTo(10, 10); c.lineTo(4, 58); c.lineTo(20, 60); c.lineTo(22, 18); c.closePath(); c.fill();
  ellipse(c, 37, 9, 9, 3, '#4a3a2e'); round(c, 32, 1, 10, 8, 3, '#4a3a2e'); rect(c, 32, 6, 10, 2, '#8a2f3a');
}
function drawDarts(c: Paint) {
  ellipse(c, 25, 25, 24, 24, '#2a2020');
  for (let i = 0; i < 20; i++) { c.fillStyle = i % 2 ? '#e9e2c8' : '#2a2020'; c.beginPath(); c.moveTo(25, 25); c.arc(25, 25, 20, i / 20 * Math.PI * 2, (i + 1) / 20 * Math.PI * 2); c.closePath(); c.fill(); }
  c.strokeStyle = '#c94a4a'; c.lineWidth = 2.2; c.beginPath(); c.arc(25, 25, 19, 0, Math.PI * 2); c.stroke(); c.beginPath(); c.arc(25, 25, 11, 0, Math.PI * 2); c.stroke();
  ellipse(c, 25, 25, 3.5, 3.5, '#3a8a5a'); ellipse(c, 25, 25, 1.6, 1.6, '#c94a4a');
  for (const [x, y] of [[30, 19], [19, 30]] as const) { c.strokeStyle = '#c2a06a'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 7, y - 7); c.stroke(); c.fillStyle = '#5a9ad8'; c.fillRect(x + 6, y - 9, 3, 3); }
}
function drawFlowerbed(c: Paint) {
  ellipse(c, 58, 52, 54, 5, 'rgba(23,14,26,.35)');
  round(c, 4, 26, 108, 26, 5, '#7a5a3a'); rect(c, 4, 26, 108, 4, '#a8825a');
  round(c, 8, 22, 100, 10, 4, '#4a3a2a');
  for (let i = 0; i < 11; i++) {
    const x = 12 + i * 9, y = 18 - (i % 3) * 3;
    c.fillStyle = '#4f8a5a'; c.beginPath(); c.ellipse(x - 3, y + 6, 4, 2, -.6, 0, Math.PI * 2); c.ellipse(x + 3, y + 6, 4, 2, .6, 0, Math.PI * 2); c.fill();
    rect(c, x - .7, y, 1.4, 10, '#4f8a5a');
    const color = ['#e05a6a', '#f1c34a', '#e9a0c8', '#f6f0e0'][i % 4]!;
    for (let k = 0; k < 5; k++) ellipse(c, x + Math.cos(k * 1.26) * 3, y + Math.sin(k * 1.26) * 3, 2.4, 2.4, color);
    ellipse(c, x, y, 1.5, 1.5, '#c9862a');
  }
}
function drawGardenTable(c: Paint) {
  ellipse(c, 31, 51, 22, 4, 'rgba(23,14,26,.35)');
  rect(c, 29, 22, 4, 28, '#a8814e'); ellipse(c, 31, 50, 13, 3, '#8a6a3a');
  ellipse(c, 31, 22, 28, 9, '#c9a26a'); ellipse(c, 31, 20, 28, 9, '#e9dcc0');
  c.strokeStyle = '#a8814e'; c.lineWidth = 1.5; c.beginPath(); c.ellipse(31, 20, 28, 9, 0, 0, Math.PI * 2); c.stroke();
  // A teapot and two cups.
  ellipse(c, 28, 13, 7, 6, '#f6f0e0'); rect(c, 26, 5, 4, 3, '#c94a4a'); c.strokeStyle = '#f6f0e0'; c.lineWidth = 2; c.beginPath(); c.moveTo(35, 12); c.lineTo(40, 8); c.stroke();
  ellipse(c, 16, 19, 4, 2.5, '#f6f0e0'); ellipse(c, 45, 21, 4, 2.5, '#f6f0e0');
}
function drawParrotCage(c: Paint) {
  ellipse(c, 30, 123, 20, 4, 'rgba(23,14,26,.35)');
  c.strokeStyle = '#a8822f'; c.lineWidth = 3; c.beginPath(); c.moveTo(14, 124); c.lineTo(30, 108); c.lineTo(46, 124); c.stroke();
  rect(c, 28.5, 62, 3, 48, '#c2a06a');
  ellipse(c, 30, 62, 24, 5, '#c2a06a');
  c.strokeStyle = '#d7aa58'; c.lineWidth = 1.6;
  for (let i = 0; i <= 8; i++) { const x = 8 + i * 5.5; c.beginPath(); c.moveTo(x, 60); c.quadraticCurveTo(x + (30 - x) * .35, 8, 30, 6); c.stroke(); }
  c.beginPath(); c.moveTo(8, 60); c.lineTo(52, 60); c.moveTo(10, 40); c.lineTo(50, 40); c.stroke();
  rect(c, 14, 48, 32, 2.5, '#8a6a3a');
  ellipse(c, 30, 4, 4, 4, '#f1c679');
}
function drawHostDesk(c: Paint) {
  ellipse(c, 70, 68, 66, 5, 'rgba(23,14,26,.35)');
  round(c, 4, 24, 132, 44, 4, '#5a3424'); rect(c, 4, 24, 132, 5, '#d7aa58');
  for (const x of [22, 70, 118]) round(c, x - 14, 36, 28, 24, 2, '#6b402c');
  for (const x of [22, 70, 118]) { c.strokeStyle = '#c2a06a'; c.lineWidth = 1; c.strokeRect(x - 11, 39, 22, 18); }
  round(c, 0, 18, 140, 8, 3, '#7a4a32'); rect(c, 0, 18, 140, 2, '#f1c679');
  // A brass bell, a guest book and a small lamp on the counter.
  ellipse(c, 112, 16, 7, 2, '#a8822f'); c.fillStyle = '#f1c679'; c.beginPath(); c.arc(112, 15, 6, Math.PI, 0); c.fill(); ellipse(c, 112, 8, 1.6, 1.6, '#f1c679');
  rect(c, 50, 10, 26, 8, '#f2ead8'); rect(c, 62.5, 10, 1, 8, '#8a6a3a'); rect(c, 50, 17, 26, 2, '#6b2a3a');
  rect(c, 22, 2, 3, 16, '#c2a06a'); c.fillStyle = '#355b42'; c.beginPath(); c.moveTo(14, 6); c.lineTo(18, -2); c.lineTo(30, -2); c.lineTo(34, 6); c.closePath(); c.fill();
}
function drawRulesBoard(c: Paint) {
  ellipse(c, 27, 95, 20, 4, 'rgba(23,14,26,.35)');
  c.strokeStyle = '#6b4a3a'; c.lineWidth = 3; c.beginPath(); c.moveTo(10, 96); c.lineTo(20, 20); c.moveTo(44, 96); c.lineTo(34, 20); c.moveTo(27, 96); c.lineTo(27, 30); c.stroke();
  round(c, 3, 6, 48, 58, 3, '#c2a06a'); round(c, 6, 9, 42, 52, 2, '#1d3a30');
  for (const [i, color] of ['#e5d5b0', '#c17c83', '#e5d5b0', '#c17c83'].entries()) {
    const y = 17 + i * 11; ellipse(c, 12, y, 2.4, 2.4, color);
    rect(c, 17, y - 1.2, 24 - (i % 2) * 7, 2.4, 'rgba(229,213,176,.8)');
  }
}
function drawChipTable(c: Paint) {
  ellipse(c, 24, 59, 16, 3.5, 'rgba(23,14,26,.35)');
  rect(c, 22, 22, 4, 36, '#5a3a2c'); ellipse(c, 24, 58, 11, 3, '#3d2a22');
  ellipse(c, 24, 22, 22, 8, '#3d2a22'); ellipse(c, 24, 20, 22, 8, '#2e6a4e');
  c.strokeStyle = '#d7aa58'; c.lineWidth = 1.5; c.beginPath(); c.ellipse(24, 20, 22, 8, 0, 0, Math.PI * 2); c.stroke();
  for (const [x, colors] of [[14, ['#c94a4a', '#e9e2d0', '#c94a4a', '#e9e2d0']], [26, ['#3a6ab0', '#d7aa58', '#3a6ab0']], [20, ['#2a2a2a', '#d7aa58']]] as const)
    colors.forEach((color, i) => { ellipse(c, x, 20 - i * 2.4 + (x === 20 ? 4 : 0), 5, 2, '#1d1a1a'); ellipse(c, x, 19.4 - i * 2.4 + (x === 20 ? 4 : 0), 5, 2, color); });
  rect(c, 34, 8, 4, 10, '#efe3c2'); ellipse(c, 36, 6, 2, 3, '#f6c95a');
}
function drawVitrine(c: Paint) {
  ellipse(c, 61, 108, 58, 5, 'rgba(23,14,26,.35)');
  round(c, 4, 70, 114, 38, 3, '#4a2a32'); rect(c, 4, 70, 114, 4, '#d7aa58');
  rect(c, 8, 10, 106, 62, 'rgba(170,215,220,.22)');
  c.strokeStyle = '#d7aa58'; c.lineWidth = 3; c.strokeRect(8, 10, 106, 62);
  c.lineWidth = 1.5; c.beginPath(); c.moveTo(61, 10); c.lineTo(61, 72); c.stroke();
  rect(c, 4, 4, 114, 8, '#c2a06a');
  // Old cards fanned on one side, chips and a medal on the other.
  for (let i = 0; i < 4; i++) { c.save(); c.translate(32, 60); c.rotate(-.5 + i * .3); round(c, -7, -26, 14, 20, 2, '#efe3c2'); c.fillStyle = i % 2 ? '#c17c83' : '#315365'; c.beginPath(); c.arc(0, -16, 3, 0, Math.PI * 2); c.fill(); c.restore(); }
  for (let i = 0; i < 4; i++) { ellipse(c, 84, 62 - i * 3, 9, 3, '#1d1a1a'); ellipse(c, 84, 61 - i * 3, 9, 3, ['#c94a4a', '#d7aa58', '#3a6ab0', '#e9e2d0'][i]!); }
  ellipse(c, 102, 40, 7, 7, '#f1c679'); c.fillStyle = '#c94a4a'; c.beginPath(); c.moveTo(98, 24); c.lineTo(102, 34); c.lineTo(106, 24); c.closePath(); c.fill();
  c.fillStyle = 'rgba(255,255,255,.25)'; c.beginPath(); c.moveTo(14, 14); c.lineTo(26, 14); c.lineTo(14, 40); c.closePath(); c.fill();
}
function drawTrophy(c: Paint) {
  ellipse(c, 31, 93, 26, 5, 'rgba(23,14,26,.35)');
  round(c, 8, 58, 46, 36, 3, '#3a2a3a'); rect(c, 8, 58, 46, 4, '#d7aa58'); rect(c, 14, 70, 34, 12, '#2a1a2a');
  c.fillStyle = '#d7aa58'; c.font = 'bold 8px Georgia, serif'; c.textAlign = 'center'; c.fillText('R', 31, 80);
  round(c, 20, 50, 22, 8, 2, '#c29a4a');
  rect(c, 28, 34, 6, 18, '#d7aa58');
  c.fillStyle = '#f1c679'; c.beginPath(); c.moveTo(12, 6); c.lineTo(50, 6); c.quadraticCurveTo(48, 34, 31, 36); c.quadraticCurveTo(14, 34, 12, 6); c.closePath(); c.fill();
  c.strokeStyle = '#d7aa58'; c.lineWidth = 3; c.beginPath(); c.arc(12, 16, 7, Math.PI * .5, Math.PI * 1.5); c.stroke(); c.beginPath(); c.arc(50, 16, 7, -Math.PI * .5, Math.PI * .5); c.stroke();
  c.fillStyle = 'rgba(255,248,220,.6)'; c.beginPath(); c.moveTo(18, 9); c.lineTo(24, 9); c.lineTo(22, 26); c.closePath(); c.fill();
}
function drawPortrait(c: Paint, variant: number) {
  rect(c, 0, 0, 70, 90, '#c2a06a'); rect(c, 4, 4, 62, 82, '#8a6a3a'); rect(c, 7, 7, 56, 76, ['#2a3a4a', '#3a2a3a', '#2a3a32'][variant % 3]!);
  const skin = ['#e9c39b', '#c48a64', '#f0d0b0'][variant % 3]!, cloth = ['#2d3145', '#6b2a3a', '#1f3a2c'][variant % 3]!;
  c.fillStyle = cloth; c.beginPath(); c.moveTo(12, 83); c.quadraticCurveTo(35, 46, 58, 83); c.closePath(); c.fill();
  ellipse(c, 35, 38, 13, 15, skin);
  c.fillStyle = ['#3b2a22', '#a8a8a0', '#6b3a22'][variant % 3]!; c.beginPath(); c.ellipse(35, 28, 14, 8, 0, Math.PI, 0); c.fill();
  ellipse(c, 30, 38, 1.5, 1.5, '#1d1a1a'); ellipse(c, 40, 38, 1.5, 1.5, '#1d1a1a');
  rect(c, 31, 46, 8, 1.5, '#8a4a3a');
  if (variant === 1) { c.strokeStyle = '#3a2a22'; c.lineWidth = 2; c.beginPath(); c.moveTo(28, 44); c.quadraticCurveTo(35, 40, 42, 44); c.stroke(); }
  rect(c, 28, 60, 14, 4, '#f1c679');
}
function drawCardPainting(c: Paint, variant: number) {
  rect(c, 0, 0, 70, 90, '#c2a06a'); rect(c, 4, 4, 62, 82, '#6b4a3a'); rect(c, 7, 7, 56, 76, '#efe3c2');
  // A big playing card: a suit in the middle and corner marks.
  const red = variant % 2 === 1, color = red ? '#b84a5a' : '#263a44';
  c.fillStyle = color; const cx = 35, cy = 45;
  if (variant % 4 === 0) { c.beginPath(); c.moveTo(cx, cy - 18); c.bezierCurveTo(cx + 22, cy - 2, cx + 10, cy + 14, cx, cy + 4); c.bezierCurveTo(cx - 10, cy + 14, cx - 22, cy - 2, cx, cy - 18); c.fill(); rect(c, cx - 2, cy + 2, 4, 12, color); }
  else if (variant % 4 === 1) { c.beginPath(); c.moveTo(cx, cy + 16); c.bezierCurveTo(cx - 26, cy - 4, cx - 10, cy - 20, cx, cy - 8); c.bezierCurveTo(cx + 10, cy - 20, cx + 26, cy - 4, cx, cy + 16); c.fill(); }
  else if (variant % 4 === 2) { for (const [dx, dy] of [[0, -9], [-9, 3], [9, 3]]) ellipse(c, cx + dx, cy + dy, 8, 8, color); rect(c, cx - 2, cy, 4, 14, color); }
  else { c.beginPath(); c.moveTo(cx, cy - 18); c.lineTo(cx + 13, cy); c.lineTo(cx, cy + 18); c.lineTo(cx - 13, cy); c.closePath(); c.fill(); }
  c.font = 'bold 11px Georgia, serif'; c.textAlign = 'center'; c.fillText(['A', 'K', 'Q', 'J'][variant % 4]!, 15, 21); c.fillText(['A', 'K', 'Q', 'J'][variant % 4]!, 55, 79);
}
function drawCurtains(c: Paint) {
  const drape = (x: number, flip: number) => {
    c.save(); c.translate(x, 0); c.scale(flip, 1);
    c.fillStyle = '#6b1f36'; c.beginPath(); c.moveTo(0, 10); c.lineTo(34, 10); c.quadraticCurveTo(20, 70, 30, 132); c.lineTo(0, 136); c.closePath(); c.fill();
    c.strokeStyle = 'rgba(160,60,90,.7)'; c.lineWidth = 2; for (const fx of [8, 18]) { c.beginPath(); c.moveTo(fx, 12); c.quadraticCurveTo(fx - 2, 70, fx + 4, 132); c.stroke(); }
    rect(c, 20, 76, 14, 5, '#d7aa58');
    c.restore();
  };
  drape(0, 1); drape(236, -1);
  round(c, 0, 0, 236, 14, 3, '#7a2440'); rect(c, 0, 12, 236, 3, '#d7aa58');
  for (let x = 8; x < 230; x += 16) { c.fillStyle = '#d7aa58'; c.beginPath(); c.arc(x, 16, 3, 0, Math.PI); c.fill(); }
}
function drawChandelier(c: Paint) {
  rect(c, 59, 0, 2, 22, '#a8822f');
  ellipse(c, 60, 30, 10, 8, '#d7aa58');
  c.strokeStyle = '#d7aa58'; c.lineWidth = 2.5;
  for (const dx of [-44, -24, 24, 44]) { c.beginPath(); c.moveTo(60, 32); c.quadraticCurveTo(60 + dx * .6, 56, 60 + dx, 44); c.stroke(); }
  for (const dx of [-44, -24, 0, 24, 44]) {
    rect(c, 58 + dx, 34 + (dx ? 4 : 18), 4, 8, '#efe3c2'); ellipse(c, 60 + dx, 32 + (dx ? 4 : 18), 2.5, 4, '#fff1b8');
    ellipse(c, 60 + dx, 32 + (dx ? 4 : 18), 7, 7, 'rgba(255,241,184,.25)');
  }
  for (const dx of [-30, -10, 10, 30]) ellipse(c, 60 + dx, 62, 2.2, 3.2, 'rgba(220,240,255,.85)');
  ellipse(c, 60, 70, 3, 4, 'rgba(220,240,255,.9)');
}
function drawTableLamp(c: Paint) {
  rect(c, 29, 0, 2, 26, '#8f7958');
  c.fillStyle = '#2f5a46'; c.beginPath(); c.moveTo(4, 46); c.lineTo(16, 24); c.lineTo(44, 24); c.lineTo(56, 46); c.closePath(); c.fill();
  rect(c, 2, 44, 56, 4, '#d7b785'); ellipse(c, 30, 48, 18, 3, '#fff1c4');
}
function drawGardenPath(scene: Phaser.Scene) {
  const { x, y, w, h } = WINTER_GARDEN;
  // Drawn in strips, so the camera takes only the part of the garden it sees. All the grass stays under the stones.
  const strips = () => {
    const made = Array.from({ length: Math.ceil(w / 320) }, () => scene.add.graphics().setDepth(.03));
    return (at: number) => made[Math.max(0, Math.min(made.length - 1, Math.floor((at - x) / 320)))]!;
  };
  const grass = strips(), stones = strips();
  // Tufts of grass scattered over the lawn, the same on every visit.
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
  for (let i = 0; i < 260; i++) {
    const tx = x + 20 + next() * (w - 40), ty = y + 20 + next() * (h - 60), shade = next() < .5 ? 0x4a7a52 : 0x5e8f5e;
    const g = grass(tx).lineStyle(1.6, shade, .75);
    for (const lean of [-4, 0, 4]) g.lineBetween(tx, ty, tx + lean, ty - 7 - Math.abs(lean) * .3);
  }
  for (let px = x + 30; px < x + w - 20; px += 34) {
    const py = y + h * .48 + Math.sin(px / 260) * 70, g = stones(px);
    g.fillStyle(0x6b6656, .55).fillEllipse(px, py + 3, 30, 14);
    g.fillStyle(0xb9b09a, .7).fillEllipse(px, py, 28, 12);
    g.fillStyle(0xd6cdb4, .35).fillEllipse(px - 4, py - 2, 12, 4);
  }
}

const DRAW: Partial<Record<DecorPiece['kind'], (c: Paint) => void>> = {
  fountain: drawFountain, 'high-table': drawHighTable, palm: drawPalm, gramophone: drawGramophone, 'music-stand': drawMusicStand, rope: drawRope,
  'cue-rack': drawCueRack, scoreboard: drawScoreboard, globe: drawGlobe, 'reading-lamp': drawReadingLamp, jukebox: drawJukebox, 'coat-rack': drawCoatRack,
  darts: drawDarts, flowerbed: drawFlowerbed, 'garden-table': drawGardenTable, 'parrot-cage': drawParrotCage,
  'host-desk': drawHostDesk, 'rules-board': drawRulesBoard, 'chip-table': drawChipTable, vitrine: drawVitrine, trophy: drawTrophy,
};
export type DecorObjects = { fountains: { x: number; y: number; k: number }[]; lights: Phaser.GameObjects.Ellipse[]; columns: Phaser.GameObjects.Image[]; parrot?: Point; jukebox?: Point };

/** Static furniture, rugs, columns and light pools of one club floor. */
export function drawFloorDecor(scene: Phaser.Scene, hall: HallId): DecorObjects {
  const objects: DecorObjects = { fountains: [], lights: [], columns: [] };
  if (hall !== 'arcade' && hall !== 'tables' && hall !== 'github') return objects;
  const columnKey = bakeDecor(scene, 'column', 54, 152, drawColumn);
  for (const x of clubColumns(hall)) {
    const column = scene.add.image(x, 737, columnKey).setOrigin(.5, 1).setDisplaySize(54, 152).setDepth(733);
    objects.columns.push(column);
  }
  if (hall === 'arcade') {
    const { rug } = MUSIC_SALON;
    scene.add.image(rug.x, rug.y, bakeDecor(scene, 'salon-rug', rug.w, rug.h, c => drawRug(c, rug.w, rug.h))).setDisplaySize(rug.w, rug.h).setDepth(.03);
    // Warm pools under the hall's lights; the life layer makes them breathe.
    for (const [x, y, w, h] of [[2300, 820, 420, 230], [1460, 1180, 520, 150], [560, 740, 420, 150], [2050, 640, 160, 70], [2560, 640, 160, 70], [2050, 1030, 160, 70], [2560, 1030, 160, 70]] as const)
      objects.lights.push(scene.add.ellipse(x, y, w, h, 0xf6e3ab, .045).setDepth(.035));
  }
  if (hall === 'tables') {
    drawGardenPath(scene);
    for (const [x, y, w, h] of [[2460, 560, 300, 150], [3300, 520, 260, 120], [4450, 1000, 260, 120], [562, 420, 300, 160]] as const)
      objects.lights.push(scene.add.ellipse(x, y, w, h, 0xf6e3ab, .045).setDepth(.035));
  }
  if (hall === 'github') {
    // Velvet curtains on the salon windows, a chandelier over the trophies, lamps over the dealers' tables.
    const curtains = bakeDecor(scene, 'curtains', 236, 140, drawCurtains);
    for (const x of hallWindowXs(hall)) if (Math.abs(x - CARD_TOILET_DOOR.entry.x) > 120 && Math.abs(x - STAIR_WINDOW.interior.x) > 120)
      scene.add.image(x, HALL_WINDOWS.top - 8, curtains).setOrigin(.5, 0).setDisplaySize(236, 140).setDepth(2.006);
    const { chandelier } = TROPHY_HALL;
    scene.add.image(chandelier.x, chandelier.y + 10, bakeDecor(scene, 'trophy-rug', 460, 230, c => drawRug(c, 460, 230))).setDisplaySize(460, 230).setDepth(.03);
    scene.add.image(chandelier.x, chandelier.y - 250, bakeDecor(scene, 'chandelier', 120, 80, drawChandelier)).setOrigin(.5, 0).setDisplaySize(120, 80).setDepth(3);
    objects.lights.push(scene.add.ellipse(chandelier.x, chandelier.y - 20, 560, 300, 0xf6e3ab, .06).setDepth(.035));
    const lamp = bakeDecor(scene, 'table-lamp', 60, 50, drawTableLamp);
    for (const cabinet of cabinetsInHall('github').filter(c => isCardGame(c.id))) {
      scene.add.image(cabinet.x, cabinet.y - 230, lamp).setOrigin(.5, 0).setDisplaySize(60, 50).setDepth(3);
      const cone = scene.add.graphics().setDepth(.036);
      cone.fillStyle(0xf6e3ab, .05).fillPoints([{ x: cabinet.x - 26, y: cabinet.y - 182 }, { x: cabinet.x + 26, y: cabinet.y - 182 }, { x: cabinet.x + 120, y: cabinet.y - 30 }, { x: cabinet.x - 120, y: cabinet.y - 30 }], true);
      objects.lights.push(scene.add.ellipse(cabinet.x, cabinet.y - 50, 280, 110, 0xf6e3ab, .06).setDepth(.035));
    }
    for (const id of ['durak', 'transfer-durak', 'crazy-eights'] as const) { const b = ACTIVITIES[id].bounds; objects.lights.push(scene.add.ellipse(b.x + b.w / 2, b.y + b.h / 2, 300, 130, 0xf6e3ab, .05).setDepth(.035)); }
  }
  for (const piece of floorDecor(hall)) {
    if (HOLIDAY_FOYER && piece.id === 'foyer-fountain') continue;
    const art = ART[piece.kind], k = piece.scale ?? 1, side = piece.facing === 'left' ? 'left' : 'right';
    const key = piece.kind === 'armchair' ? bakeDecor(scene, (hall === 'tables' ? 'leather-' : 'armchair-') + side, art.w, art.h, c => drawArmchair(c, side === 'right', hall === 'tables' ? LEATHER : VELVET))
      : piece.kind === 'wicker-chair' ? bakeDecor(scene, 'wicker-' + side, art.w, art.h, c => drawArmchair(c, side === 'right', WICKER, true))
      : piece.kind === 'portrait' || piece.kind === 'card-painting' ? bakeDecor(scene, piece.kind + '-' + piece.id.slice(-1), art.w, art.h, c => (piece.kind === 'portrait' ? drawPortrait : drawCardPainting)(c, Number(piece.id.slice(-1))))
      : piece.kind === 'bookcase' ? bakeDecor(scene, 'bookcase-' + (piece.id.endsWith('1') ? 'ladder' : 'plain'), art.w, art.h, c => drawBookcase(c, piece.id.endsWith('1')))
      : bakeDecor(scene, piece.kind, art.w, art.h, DRAW[piece.kind] ?? (() => {}));
    const wall = WALL_DECOR.has(piece.kind);
    const image = scene.add.image(piece.x, piece.y + art.foot * k, key).setOrigin(.5, wall ? .5 : 1).setDisplaySize(art.w * k, art.h * k).setDepth(wall ? 2.01 : piece.y).setName('decor-' + piece.id);
    if (piece.kind === 'fountain') { image.setDepth(piece.y + 28 * k); objects.fountains.push({ x: piece.x, y: piece.y, k }); }
    // Seats get a front layer just above the seated figure (seat point piece.y + 14), so the legs disappear into the chair.
    if ((piece.kind === 'armchair' || piece.kind === 'wicker-chair') && piece.seat !== false) {
      const wicker = piece.kind === 'wicker-chair', u = wicker ? WICKER : hall === 'tables' ? LEATHER : VELVET;
      const front = bakeDecor(scene, (wicker ? 'wicker-front-' : hall === 'tables' ? 'leather-front-' : 'armchair-front-') + side, art.w, art.h, c => drawArmchair(c, side === 'right', u, wicker, true));
      scene.add.image(piece.x, piece.y + art.foot * k, front).setOrigin(.5, 1).setDisplaySize(art.w * k, art.h * k).setDepth(piece.y + 15).setName('decor-front-' + piece.id);
    }
    if (piece.kind === 'parrot-cage') objects.parrot = { x: piece.x, y: piece.y };
    if (piece.kind === 'jukebox') objects.jukebox = { x: piece.x, y: piece.y };
  }
  return objects;
}
