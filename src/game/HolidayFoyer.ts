import Phaser from 'phaser';
import { bakeDecor } from './floorDecorArt';
import { drawChest, drawHolidayTree, drawSpark, drawTreeSkirt } from './holidayArt';
import { CHESTS, TREE, TREE_VIEW, type HolidayChest } from './holidayLayout';
import type { Point } from './navigation';

export class HolidayFoyer {
  private lights: Phaser.GameObjects.Image[];
  private chests = new Map<HolidayChest, Phaser.GameObjects.Image>();
  private selected?: HolidayChest;
  private until = 0;

  constructor(scene: Phaser.Scene, approach: (chest?: HolidayChest) => void) {
    const { x, y } = TREE;
    const skirt = bakeDecor(scene, 'tree-skirt', 354, 154, drawTreeSkirt);
    scene.add.image(x, y, skirt).setDisplaySize(354, 154).setDepth(.03);
    const tree = bakeDecor(scene, 'holiday-tree', 320, 300, drawHolidayTree);
    scene.add.image(x, y - 143, tree).setDisplaySize(320, 300).setDepth(y).setName('holiday-tree');
    scene.add.zone(x, y - 146, 320, 280).setDepth(y)
      .setInteractive(new Phaser.Geom.Triangle(160, 0, 10, 265, 310, 265), Phaser.Geom.Triangle.Contains)
      .on('pointerdown', () => approach());
    const spark = bakeDecor(scene, 'holiday-light', 32, 32, drawSpark);
    this.lights = [[0, 39], [-26, 63], [19, 110], [-38, 147], [65, 131], [-76, 171], [12, 179], [78, 218], [-29, 220]].map(([dx, dy]) =>
      scene.add.image(x + dx, y - 293 + dy, spark).setDisplaySize(26, 26).setDepth(y + 1));
    for (const chest of CHESTS) {
      const key = bakeDecor(scene, 'gift-' + chest.color, 50, 44, c => drawChest(c, chest.color));
      const image = scene.add.image(chest.x, chest.y - 20, key).setName(chest.id).setDisplaySize(50, 44).setDepth(chest.y + 2)
        .setInteractive({ useHandCursor: true }).on('pointerdown', () => approach(chest));
      this.chests.set(chest, image);
    }
  }

  inspect(chest: HolidayChest, time: number) {
    this.selected = chest;
    this.until = time + 1800;
  }

  update(time: number, still: boolean) {
    this.lights.forEach((light, i) => light.setAlpha(still ? .7 : .57 + .43 * Math.sin(time / 570 + i * 2)));
    for (const [chest, image] of this.chests) {
      const active = time < this.until && this.selected === chest;
      image.setY(chest.y - 20 - (active && !still ? 5 : 0));
      if (active) image.setTint(0xffed9b); else image.clearTint();
    }
  }

  frame(camera: Phaser.Cameras.Scene2D.Camera, player: Point, zoom: number) {
    const distance = Math.hypot(player.x - TREE_VIEW.x, player.y - TREE_VIEW.y);
    const weight = Math.max(0, Math.min(1, (380 - distance) / 220));
    // Landscape needs enough space for both the star and the player's feet below the rope.
    const fit = Math.min(zoom, camera.height / 565);
    const scale = zoom + (fit - zoom) * weight;
    if (camera.zoom !== scale) camera.setZoom(scale);
    const lift = Math.max(0, 476 - camera.height / scale / 2);
    camera.setFollowOffset(0, weight * lift);
  }
}
