import type Phaser from 'phaser';
import { GAME_TABLES, tableArea, type GameTable, type TableGameId } from '../shared/gameTables';
import { ACTIVITIES } from '../shared/activities';

/** Painted furniture of the second floor, packed by docs/game-layout/game-tables. Sizes are hall points. */
const ART = {
  'chess-table': [134, 96.3], chair: [46, 50.9], 'pool-table': [232, 137.4], 'hockey-table': [104, 155.7], 'tsu-table': [200, 110.8],
} as const;
type Art = keyof typeof ART;
const texture = (id: Art) => `hall-${id}-v1`;
const images = new Map<Art, HTMLImageElement>();
/** Loads a picture without holding the hall back. */
function whenReady(scene: Phaser.Scene, id: Art, draw: () => void) {
  if (scene.textures.exists(texture(id))) { draw(); return; }
  let image = images.get(id);
  if (!image) { image = new Image(); image.decoding = 'async'; image.src = `/assets/hall-tables/${id}-v1.webp`; images.set(id, image); }
  const done = () => { if (!scene.sys || !scene.textures) return; if (!scene.textures.exists(texture(id))) scene.textures.addImage(texture(id), image!); draw(); };
  if (image.complete && image.naturalWidth) done(); else image.addEventListener('load', done, { once: true });
}
/** A plain table stands at the place until its picture arrives, so nobody walks into an invisible one. */
function furniture(scene: Phaser.Scene, id: Art, x: number, y: number, depth = y, flip = false) {
  const [w, h] = ART[id], shadow = id === 'chair' ? { w: 50, h: 12 } : { w: w * .92, h: 18 };
  scene.add.ellipse(x, y - 3, shadow.w, shadow.h, 0x171624, .28).setDepth(3);
  const plain = scene.make.graphics({ x: 0, y: 0 }, false), key = `${texture(id)}-plain`;
  if (!scene.textures.exists(key)) { plain.fillStyle(0x4a3428).fillRoundedRect(0, 0, w, h, 12).fillStyle(id === 'chair' ? 0x7a3340 : 0x2d5c4b).fillRoundedRect(7, 7, w - 14, h * .6, 8).generateTexture(key, Math.ceil(w), Math.ceil(h)); }
  plain.destroy();
  // One image from the start, so the hall keeps it in the list of its own objects.
  const image = scene.add.image(x, y, key).setOrigin(.5, 1).setDisplaySize(w, h).setFlipX(flip).setDepth(depth);
  whenReady(scene, id, () => { if (image.scene) image.setTexture(texture(id)).setDisplaySize(w, h); });
}
const zone = (scene: Phaser.Scene, b: { x: number; y: number; w: number; h: number }, press: () => void) =>
  scene.add.zone(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h).setDepth(b.y + b.h + 2).setInteractive({ useHandCursor: true }).on('pointerdown', press);
export function drawGameTables(scene: Phaser.Scene, open: (game: TableGameId, table: GameTable) => void) {
  for (const table of GAME_TABLES) {
    const { x, y, game } = table;
    if (game === 'chess') for (const side of [-1, 1]) furniture(scene, 'chair', x + side * 96, y, y - 20, side > 0);
    furniture(scene, `${game}-table`, x, y);
    zone(scene, tableArea(table), () => open(game, table));
  }
  const b = ACTIVITIES['tsu-e-fa'].bounds;
  furniture(scene, 'tsu-table', b.x + b.w / 2, b.y + b.h + 3);
}
