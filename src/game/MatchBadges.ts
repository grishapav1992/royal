import type Phaser from 'phaser';
import { isPvpGame, type PvpGameId } from '../shared/pvp';

const ICONS: Record<PvpGameId, string> = { 'tsu-e-fa': '✂️', chess: '♟️', pool: '🎱', hockey: '🏒', durak: '🃏', 'transfer-durak': '🃏', 'crazy-eights': '🃏' };
export type BadgeActor = { id: string; sprite: Phaser.GameObjects.Sprite; label?: Phaser.GameObjects.Text; visible: boolean; activity: string; emoting: boolean };

/** Shows above a character which match they play now, or which game they invite this player to. */
export class MatchBadges {
  private badges = new Map<string, Phaser.GameObjects.Text>();
  private invite: { id: string; game: PvpGameId } | null = null;
  constructor(private scene: Phaser.Scene) {}
  setInvite(id: string, game?: PvpGameId) { this.invite = id && game ? { id, game } : null; }
  update(actors: readonly BadgeActor[], overview: boolean, reducedMotion: boolean) {
    const seen = new Set<string>();
    for (const actor of actors) {
      const invited = this.invite?.id === actor.id, game = invited ? this.invite!.game : isPvpGame(actor.activity) ? actor.activity : null;
      if (!game || !actor.visible || actor.emoting && !invited) continue;
      seen.add(actor.id);
      let badge = this.badges.get(actor.id);
      if (!badge) {
        badge = this.scene.add.text(0, 0, '', { fontFamily: 'Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif', fontSize: '20px', resolution: 2, backgroundColor: '#fff4d9', color: '#342f2a', padding: { x: 7, y: 5 } }).setOrigin(.5, 1);
        this.badges.set(actor.id, badge);
      }
      const top = actor.label?.visible ? actor.label.getBounds().top - 4 : actor.sprite.y - 96;
      badge.setText(ICONS[game]).setPosition(actor.sprite.x, top - (invited && !reducedMotion ? Math.abs(Math.sin(this.scene.time.now / 320)) * 5 : 0)).setDepth(3090).setVisible(!overview);
    }
    for (const [id, badge] of this.badges) if (!seen.has(id)) { badge.destroy(); this.badges.delete(id); }
  }
  getState() { return [...this.badges].map(([id, badge]) => ({ id, icon: badge.text })); }
}
