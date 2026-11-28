import Phaser from 'phaser';
import { floorDecor, MUSIC_SALON, type DecorPiece } from '../shared/floorDecor';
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
function drawArmchair(c: Paint, right: boolean) {
  c.save(); if (!right) { c.translate(64, 0); c.scale(-1, 1); }
  ellipse(c, 32, 63, 26, 5, 'rgba(23,14,26,.35)');
  rect(c, 14, 52, 4, 11, '#3d2a22'); rect(c, 48, 52, 4, 11, '#3d2a22');
  round(c, 10, 36, 46, 18, 6, '#6e2a40');
  round(c, 14, 32, 40, 12, 5, '#8a3550');
  // The tall back on the far side, an arm on the near side.
  round(c, 6, 6, 16, 48, 7, '#7a2f47');
  round(c, 9, 10, 9, 38, 4, '#93405b');
  round(c, 40, 26, 18, 12, 5, '#7a2f47');
  c.strokeStyle = '#d7b785'; c.lineWidth = 1; c.beginPath(); c.moveTo(12, 50); c.lineTo(54, 50); c.stroke();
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

export type DecorObjects = { fountain?: Phaser.GameObjects.Image; lights: Phaser.GameObjects.Ellipse[]; columns: Phaser.GameObjects.Image[] };

/** Static furniture, rugs, columns and light pools of one club floor. */
export function drawFloorDecor(scene: Phaser.Scene, hall: HallId): DecorObjects {
  const objects: DecorObjects = { lights: [], columns: [] };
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
  for (const piece of floorDecor(hall)) {
    const art = ART[piece.kind];
    const key = piece.kind === 'armchair' ? bakeDecor(scene, 'armchair-' + (piece.facing === 'left' ? 'left' : 'right'), art.w, art.h, c => drawArmchair(c, piece.facing !== 'left'))
      : bakeDecor(scene, piece.kind, art.w, art.h, piece.kind === 'fountain' ? drawFountain : piece.kind === 'high-table' ? drawHighTable : piece.kind === 'palm' ? drawPalm : piece.kind === 'gramophone' ? drawGramophone : piece.kind === 'music-stand' ? drawMusicStand : drawRope);
    const image = scene.add.image(piece.x, piece.y + art.foot, key).setOrigin(.5, 1).setDisplaySize(art.w, art.h).setDepth(piece.y).setName('decor-' + piece.id);
    if (piece.kind === 'fountain') objects.fountain = image.setDepth(piece.y + 28);
  }
  return objects;
}
