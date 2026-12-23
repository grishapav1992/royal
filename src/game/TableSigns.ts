import type Phaser from 'phaser';
import type { ActivityId } from '../shared/activities';
import { tableBounds } from './activityArt';

/** Tells the hall who waits for an opponent at a table. A press walks to the table. */
export class TableSigns {
  private signs = new Map<ActivityId, Phaser.GameObjects.Text>();
  constructor(private scene: Phaser.Scene, private approach: (id: ActivityId) => void) {}
  update(offers: readonly (readonly [ActivityId, string])[], overview: boolean) {
    for (const [id, text] of offers) {
      let sign = this.signs.get(id);
      if (!sign) {
        const b = tableBounds(id);
        sign = this.scene.add.text(b.x + b.w / 2, b.y - 12, '', { fontFamily: "'Trebuchet MS',Arial,sans-serif", fontStyle: 'bold', fontSize: '15px', resolution: 2, backgroundColor: '#f2c745', color: '#342f2a', padding: { x: 10, y: 6 }, align: 'center', wordWrap: { width: 230 } })
          .setOrigin(.5, 1).setDepth(3085).setInteractive({ useHandCursor: true }).on('pointerdown', () => this.approach(id));
        this.signs.set(id, sign);
      }
      if (sign.text !== text) sign.setText(text);
      sign.setVisible(!overview);
    }
    for (const [id, sign] of this.signs) if (!offers.some(([other]) => other === id)) { sign.destroy(); this.signs.delete(id); }
  }
  getState() { return [...this.signs].map(([id, sign]) => ({ id, text: sign.text })); }
}
