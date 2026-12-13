// Every animation of the painted house guard, with the same frame timing as SecurityGuard.draw.
import Phaser from 'phaser';
import { HOUSE_GUARD_ORIGIN_Y, HOUSE_GUARD_SCALE, HOUSE_GUARD_TEXTURE, houseGuardFrame, preloadHouseGuard } from '../../../src/game/securityGuardArt';
type Facing = 'down'|'left'|'right'|'up';
const ACTIONS: [string,(t:number)=>number][] = [
  ['стоит',t=>t%5100<130?22:6],
  ['идёт',t=>Math.floor(t/110)%6],
  ['поднимает',()=>8],
  ['несёт',t=>12+Math.floor(t/130)%6],
  ['бросает',t=>(t%1400)<500?10:11],
  ['говорит',t=>Math.floor(t/160)%2?18:19],
  ['смотрит в окно',()=>20],
  ['осматривает',t=>Math.floor(t/500)%2?21:6],
  ['следит',t=>{const p=(t%3000)/3000;return p>.7?25:Math.floor(p*9)%2?23:24;}],
  ['грозит',t=>26+Math.floor(t/180)%2],
];
const DIRS: Facing[] = ['down','left','right','up'];
const CW=118, CH=150;
class Preview extends Phaser.Scene {
  sprites: {s:Phaser.GameObjects.Sprite;f:Facing;a:number}[] = [];
  preload(){ preloadHouseGuard(this); }
  create(){
    this.add.rectangle(0,0,CW*ACTIONS.length+20,CH*DIRS.length+40,0x5a2a3a).setOrigin(0);
    ACTIONS.forEach(([name],a)=>this.add.text(10+a*CW+CW/2,8,name,{fontFamily:'Arial',fontSize:'12px',color:'#ffe9c4'}).setOrigin(.5,0));
    DIRS.forEach((f,d)=>ACTIONS.forEach((_,a)=>{
      const x=10+a*CW+CW/2, y=30+d*CH+CH-14;
      this.add.ellipse(x,y-2,54,17,0x151521,.35);
      const s=this.add.sprite(x,y,HOUSE_GUARD_TEXTURE,0).setOrigin(.5,HOUSE_GUARD_ORIGIN_Y).setScale(HOUSE_GUARD_SCALE);
      this.sprites.push({s,f,a});
    }));
  }
  update(time:number){ for(const {s,f,a} of this.sprites){ const c=houseGuardFrame(f,ACTIONS[a][1](time)); s.setFrame(c.index).setFlipX(c.flip); } }
}
new Phaser.Game({type:Phaser.WEBGL,parent:'game',width:CW*ACTIONS.length+20,height:CH*DIRS.length+40,backgroundColor:'#2a1c2a',scene:Preview,render:{preserveDrawingBuffer:true}});
