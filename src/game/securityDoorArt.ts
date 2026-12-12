import type Phaser from 'phaser';
import { t } from '../i18n';
import { SECURITY_DOOR, SECURITY_DOOR_HINT, SECURITY_DOOR_SIGN } from '../shared/securityRoom';
import type { GuardView } from '../shared/security';

const DEPTH = 225;
// How close the local player has to come before the door says it is staff only.
const HINT_RANGE = { x: 95, y: 150 };

/** The guard room door on the first floor: closed for players, it swings open while a backup steps through. */
export class SecurityDoor {
  private leaf: Phaser.GameObjects.Graphics;
  private lamp: Phaser.GameObjects.Ellipse;
  private glow: Phaser.GameObjects.Ellipse;
  private hint: Phaser.GameObjects.Text;
  private open = 0;
  constructor(private scene: Phaser.Scene) {
    const { x, top, height, width } = SECURITY_DOOR, half = width / 2;
    const frame = scene.add.graphics().setDepth(DEPTH);
    frame.fillStyle(0x30252d).fillRoundedRect(x - half - 9, top - 7, width + 18, height + 12, 6);
    frame.fillStyle(0x8a6a45).fillRoundedRect(x - half - 4, top - 2, width + 8, height + 4, 3);
    // The room behind: a warm lit corridor that shows only while the leaf is open.
    frame.fillStyle(0x1b1418).fillRect(x - half, top, width, height);
    frame.fillStyle(0xf2d28d, .35).fillRect(x - half + 8, top + 10, width - 16, height - 10);
    frame.fillStyle(0xe2c17c).fillRect(x - half - 6, top + height - 4, width + 12, 6);
    this.leaf = scene.add.graphics().setDepth(DEPTH + .1).setPosition(x - half, top);
    this.drawLeaf();
    this.glow = scene.add.ellipse(x, top - 26, 30, 30, 0xff5a4a, 0).setDepth(DEPTH + .3);
    this.lamp = scene.add.ellipse(x, top - 26, 11, 11, 0x6a2a2a).setStrokeStyle(1.5, 0x30252d).setDepth(DEPTH + .4);
    scene.add.text(x, top - 48, t(SECURITY_DOOR_SIGN), {
      fontFamily: 'Arial', fontSize: '15px', fontStyle: 'bold', letterSpacing: 2,
      color: '#f5dfb1', backgroundColor: '#4a2126', padding: { x: 10, y: 4 },
    }).setOrigin(.5).setDepth(DEPTH + 1);
    this.hint = scene.add.text(x, SECURITY_DOOR.entry.y + 24, t(SECURITY_DOOR_HINT), {
      fontFamily: 'Arial', fontSize: '12px', fontStyle: 'bold', color: '#ffe49b', backgroundColor: '#25212c', padding: { x: 10, y: 6 },
    }).setOrigin(.5, 0).setDepth(1500).setVisible(false);
    const mat = scene.add.graphics().setDepth(1);
    mat.fillStyle(0x30252d, .55).fillRoundedRect(x - 48, SECURITY_DOOR.entry.y - 14, 96, 30, 6);
    mat.lineStyle(1, 0x8a6a45, .7).strokeRoundedRect(x - 44, SECURITY_DOOR.entry.y - 10, 88, 22, 5);
  }
  private drawLeaf() {
    const { width, height } = SECURITY_DOOR, g = this.leaf;
    g.clear();
    g.fillStyle(0x47505a).fillRect(0, 0, width, height);
    g.fillStyle(0x5a6570).fillRect(6, 8, width - 12, height * .42);
    g.fillStyle(0x5a6570).fillRect(6, height * .5 + 4, width - 12, height * .42);
    g.lineStyle(1, 0x2b3038).strokeRect(6, 8, width - 12, height * .42).strokeRect(6, height * .5 + 4, width - 12, height * .42);
    g.fillStyle(0x8f9aa3, .45).fillRect(9, 10, 3, height * .42 - 4);
    for (const y of [5, height - 6]) for (let rx = 6; rx < width - 2; rx += 14) g.fillStyle(0x2b3038).fillCircle(rx, y, 1.3);
    // Peephole and a staff-only plate under it.
    g.fillStyle(0x1f2328).fillCircle(width / 2, 30, 4.5);
    g.fillStyle(0xb9c3c9).fillCircle(width / 2, 30, 2);
    g.fillStyle(0xd9c79a).fillRoundedRect(width / 2 - 20, 44, 40, 13, 2);
    g.fillStyle(0x8a2b2b).fillRect(width / 2 - 15, 49, 30, 3);
    // Handle on the side away from the hinge.
    g.fillStyle(0xe2c17c).fillRoundedRect(width - 17, height * .52, 9, 4, 2);
    g.fillStyle(0x2b3038).fillRect(width - 15, height * .52 + 6, 4, 9);
    g.lineStyle(2, 0x2b3038).strokeRect(0, 0, width, height);
  }
  /** `player` is the local player's floor position, when on this floor. */
  update(guards: GuardView[], dt: number /* seconds */, player?: { x: number; y: number }) {
    const { x, entry } = SECURITY_DOOR;
    const passing = guards.some(g => g.hall === SECURITY_DOOR.hall && (g.phase === 'enter' || g.phase === 'door' || g.phase === 'transit')
      && Math.abs(g.x - x) < 70 && g.y < entry.y + 70);
    const target = passing ? 1 : 0;
    this.open += Math.sign(target - this.open) * Math.min(Math.abs(target - this.open), dt / .26);
    // The leaf swings on its left hinge into the room: it narrows and darkens.
    this.leaf.setScale(1 - this.open * .82, 1).setAlpha(1 - this.open * .25);
    this.lamp.setFillStyle(this.open > .05 ? 0xff5a4a : 0x6a2a2a);
    this.glow.setFillStyle(0xff5a4a, this.open > .05 ? .25 + .15 * Math.sin(this.scene.time.now / 120) : 0);
    this.hint.setVisible(Boolean(player && Math.abs(player.x - x) < HINT_RANGE.x && player.y < entry.y + HINT_RANGE.y));
  }
}
