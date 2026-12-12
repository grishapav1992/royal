// The guard room door in its first-floor bay: closed, then open while a backup steps out, with every backup in turn.
import Phaser from 'phaser';
import { SecurityDoor } from '../../../src/game/securityDoorArt';
import { BACKUP_ART, backupGuardFrame, preloadBackupGuards } from '../../../src/game/securityGuardArt';
import { BACKUP_GUARDS, SECURITY_DOOR } from '../../../src/shared/securityRoom';
const X0 = SECURITY_DOOR.x - 330, Y0 = -110;
class Door extends Phaser.Scene {
  door!: SecurityDoor; backups: Phaser.GameObjects.Sprite[] = [];
  preload() { preloadBackupGuards(this); }
  create() {
    this.cameras.main.setScroll(X0, Y0);
    this.add.rectangle(X0, -100, 660, 275, 0x3a1d2b).setOrigin(0);
    for (let x = X0; x < X0 + 660; x += 22) this.add.rectangle(x, -100, 8, 275, 0x4a2636).setOrigin(0);
    this.add.rectangle(X0, 175, 660, 300, 0x5a2a3a).setOrigin(0);
    this.add.rectangle(X0, 170, 660, 8, 0xb99057).setOrigin(0);
    this.door = new SecurityDoor(this);
    BACKUP_GUARDS.forEach((look, i) => {
      const art = BACKUP_ART[look];
      if (!this.textures.exists(art.texture)) return;
      this.backups.push(this.add.sprite(SECURITY_DOOR.x - 200 + i * 200, 330, art.texture, backupGuardFrame('down', 6).index).setOrigin(.5, art.originY).setScale(art.scale).setDepth(400));
    });
  }
  update(time: number, delta: number) {
    const open = (time % 4000) > 2000;
    this.door.update(open ? [{ id: 'x', hall: 'arcade', x: SECURITY_DOOR.x, y: SECURITY_DOOR.entry.y, facing: 'down', phase: 'enter' } as never] : [], delta / 1000,
      { x: SECURITY_DOOR.x, y: 300 });
    this.backups.forEach((s, i) => { const c = backupGuardFrame(i === 1 ? 'right' : 'down', Math.floor(time / 110) % 6); s.setFrame(c.index).setFlipX(c.flip); });
  }
}
new Phaser.Game({ type: Phaser.WEBGL, parent: 'game', width: 660, height: 470, backgroundColor: '#2a1c2a', scene: Door, render: { preserveDrawingBuffer: true } });
