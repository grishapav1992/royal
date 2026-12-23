import type Phaser from 'phaser';
import { gameTable, tableArea } from '../shared/gameTables';
import type { ActivityId } from '../shared/activities';
import { tableBounds } from './activityArt';

/** A table of a limited game goes by its table id, any other table by its game. */
export type TableSign = { text: string; tone: 'free' | 'waiting' | 'playing' };
const TONES = { free: ['#d9ecc9', '#2d4a26'], waiting: ['#f2c745', '#342f2a'], playing: ['#342f2a', '#fff4d9'] } as const;
/** Tells the hall what happens at a table. A press walks to the table. */
export class TableSigns {
  private signs = new Map<string, Phaser.GameObjects.Text>();
  constructor(private scene: Phaser.Scene, private approach: (id: string) => void) {}
  /** `taken` lists hockey tables with a player behind them, whose head would hide a low sign. */
  update(rows: readonly (readonly [string, TableSign])[], overview: boolean, taken: ReadonlySet<string>) {
    for (const [id, { text, tone }] of rows) {
      const table = gameTable(id), b = table ? tableArea(table) : tableBounds(id as ActivityId);
      let sign = this.signs.get(id);
      if (!sign) {
        sign = this.scene.add.text(b.x + b.w / 2, 0, '', { fontFamily: "'Trebuchet MS',Arial,sans-serif", fontStyle: 'bold', fontSize: table ? '14px' : '15px', resolution: 2, padding: { x: 9, y: 5 }, align: 'center', wordWrap: { width: table ? 210 : 230 } })
          .setOrigin(.5, 1).setDepth(3085).setInteractive({ useHandCursor: true }).on('pointerdown', () => this.approach(id));
        this.signs.set(id, sign);
      }
      if (sign.text !== text) sign.setText(text);
      const [background, color] = TONES[tone];
      if (sign.style.color !== color) sign.setBackgroundColor(background).setColor(color);
      sign.setY(table && taken.has(id) ? table.y - 224 : b.y - (table ? 8 : 12)).setVisible(!overview);
    }
    for (const [id, sign] of this.signs) if (!rows.some(([other]) => other === id)) { sign.destroy(); this.signs.delete(id); }
  }
  getState() { return [...this.signs].map(([id, sign]) => ({ id, text: sign.text })); }
}
