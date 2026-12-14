import Phaser from 'phaser';
import { HALL_WINDOW_DIVIDERS } from './hallWindows';
import type { Cabinet } from '../shared/cabinets';
import type { HallId } from '../shared/world';
import { CABINET_SCALE, CABINET_SIZE, cabinetScreen, paintGirlhubLogo } from './cabinetArt';
import { isStudioGame, STUDIO_INFO } from '../shared/studioGames';
import { isCardGame } from '../shared/cardTables';
import { cabinetArtworkReady } from './cabinetArtwork';

const PREVIEW_WIDTH = 46;
const PREVIEW_HEIGHT = 42;
const PREVIEW_RESOLUTION = 2;
const ATLAS_COLUMNS = 8;
const PREVIEWS_PER_UPDATE = 8;

/** Decorative layers share the scene's existing floor coordinates. */
export class RoomDetails {
  private screens: Phaser.GameObjects.Image[] = [];
  private atlas?: Phaser.Textures.CanvasTexture;
  private painter?: Phaser.GameObjects.Graphics;
  private scratch?: HTMLCanvasElement;
  private uploadBytes?: Uint8Array;
  private screenFrames: number[] = [];
  private nextScreen = 0;
  private lastFrame = -1;
  private reducedMotion: boolean;
  constructor(private scene: Phaser.Scene, private cabinets: Cabinet[], private hall: HallId) {
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.cabinets = cabinets.filter(cabinet => !isCardGame(cabinet.id) && !cabinetArtworkReady(scene,cabinet.id));
    this.walls();
    if (!this.cabinets.length) return;
    const cellWidth = PREVIEW_WIDTH * PREVIEW_RESOLUTION;
    const cellHeight = PREVIEW_HEIGHT * PREVIEW_RESOLUTION;
    const textureKey = `${scene.sys.settings.key}-cabinet-previews-${hall}`;
    this.atlas = scene.textures.createCanvas(textureKey, ATLAS_COLUMNS * cellWidth, Math.ceil(this.cabinets.length / ATLAS_COLUMNS) * cellHeight)!;
    this.painter = scene.make.graphics({ x: 0, y: 0 }, false).setScale(PREVIEW_RESOLUTION);
    this.scratch = document.createElement('canvas');
    this.scratch.width = cellWidth;
    this.scratch.height = cellHeight;
    if (scene.game.renderer.type===Phaser.WEBGL) this.uploadBytes=new Uint8Array(this.atlas.width*this.atlas.height*4);
    this.cabinets.forEach((c, i) => {
      const bounds = cabinetScreen(c);
      this.atlas!.add(i, 0, i % ATLAS_COLUMNS * cellWidth, Math.floor(i / ATLAS_COLUMNS) * cellHeight, cellWidth, cellHeight);
      const screen = scene.add.image(
        c.x + (bounds.x - CABINET_SIZE.width / 2) * CABINET_SCALE,
        c.y + (bounds.y - CABINET_SIZE.height) * CABINET_SCALE,
        textureKey, i,
      ).setOrigin(0).setDisplaySize(CABINET_SCALE * bounds.width, CABINET_SCALE * bounds.height).setDepth(c.y + .2);
      this.screens.push(screen);
    });
    // Fill every frame before the camera is positioned, including reduced-motion previews.
    this.update(0, true);
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.painter?.destroy();
      scene.textures.remove(textureKey);
    });
  }
  private walls() {
    const s = this.scene, g = s.add.graphics().setDepth(2);
    const art = (key: string, x: number, y: number, w: number, h: number) =>
      s.add.image(x, y, key).setOrigin(0).setDisplaySize(w, h).setDepth(2);
    if (this.hall === 'arcade' || this.hall === 'github') {
      if(this.hall==='github') {
        art('casino-suits', 710, 24, 110, 90);
        art('casino-chips', 266, 27, 70, 82);
      }
      art('casino-sevens', 975, 25, 36, 76);
      g.fillStyle(0x1e3039).fillRoundedRect(79, 99, 26, 53, 3);
      g.lineStyle(1, 0xa68e67).strokeRoundedRect(79, 99, 26, 53, 3);
      for (const [y, radius] of [[112, 6], [135, 8]]) {
        g.fillStyle(0x63716e).fillCircle(92, y, radius);
        g.fillStyle(0x293c45).fillCircle(92, y, radius / 2);
      }
      art('club-sconce', 816, 80, 22, 76);
    } else {
      art('club-books', 132, 74, 110, 90);
      art('billiard-cues', 258, 79, 80, 78);
      art('club-clock', 76, 79, 42, 76);
      g.fillStyle(0x2e3035).fillRoundedRect(972, 87, 35, 66, 2);
      for (const x of [981, 991, 1001]) {
        g.lineStyle(2, 0xd4bc86).lineBetween(x, 94, x, 144);
        g.lineStyle(2, 0x6f927e).lineBetween(x, 94, x, 107);
      }
      g.fillStyle(0xb0956b).fillRect(975, 145, 29, 3);
      // The club uses practical reading lamps, instead of the casino's brass fixtures.
      g.fillStyle(0x5a674c).fillRect(860, 110, 4, 32);
      g.fillStyle(0x355b42).fillTriangle(849, 116, 862, 96, 875, 116);
      g.fillStyle(0xc4b580).fillRect(849, 116, 26, 3);
      g.fillStyle(0x806c46).fillRect(854, 140, 16, 3);
    }
    if(this.hall==='arcade') {
      for(const x of [401,723,...HALL_WINDOW_DIVIDERS.map(x=>x-7)])art('club-sconce',x,-8,26,76);
    }
    else if(this.hall==='github')art('club-sconce', 336, 80, 36, 76);
    else{
      g.fillStyle(0x5a674c).fillRect(348, 110, 4, 32);
      g.fillStyle(0x355b42).fillTriangle(337, 116, 350, 96, 363, 116);
      g.fillStyle(0xc4b580).fillRect(337, 116, 26, 3);
      g.fillStyle(0x806c46).fillRect(342, 140, 16, 3);
    }
  }
  update(time:number, force = false) {
    if (!this.atlas || !this.painter || !this.scratch) return;
    const frame=this.reducedMotion?0:Math.floor(time/110);
    if(!force && this.reducedMotion && frame===this.lastFrame)return;
    this.lastFrame=frame;
    const view = this.scene.cameras.main.worldView;
    let painted = 0;
    for(let visited=0;visited<this.screens.length && (force || painted<PREVIEWS_PER_UPDATE);visited++){
      const i=force?visited:this.nextScreen;
      if(!force)this.nextScreen=(i+1)%this.screens.length;
      const screen=this.screens[i];
      if (!force && (this.screenFrames[i]===frame || screen.x + screen.displayWidth < view.left || screen.x > view.right || screen.y + screen.displayHeight < view.top || screen.y > view.bottom)) continue;
      this.screenFrames[i]=frame;
      const g = this.painter!;
      g.clear().fillStyle(0x081420).fillRect(0,0,46,42);
      const color=this.cabinets[i]!.color;
      const cabinetId=this.cabinets[i]!.id;
      g.fillStyle(color,.08).fillRect(2,2,42,37);
      if(isStudioGame(cabinetId)){
        const info=STUDIO_INFO[cabinetId];
        if(info.kind==='slot'){
          const cols=info.cols,rows=Math.min(info.rows,5),w=38/cols,h=29/rows;
          for(let col=0;col<cols;col++)for(let row=0;row<rows;row++){
            const x=4+col*w,y=5+row*h,symbol=(col*3+row+Math.floor(frame/20))%6;
            g.fillStyle(0x254053).fillRoundedRect(x,y,w-1,h-1,1);
            g.fillStyle(symbol===3?0xf1d58a:symbol===4?0xe3acdd:color,.85);
            if(info.features.includes('hold')&&symbol>=4)g.fillCircle(x+w/2,y+h/2,Math.min(w,h)*.28);
            else if(info.features.includes('cluster')||info.features.includes('tumble'))g.fillTriangle(x+w/2,y+1,x+1,y+h-2,x+w-2,y+h-2);
            else g.fillRect(x+w*.28,y+h*.26,w*.38,h*.42);
          }
          g.lineStyle(1.2,0xf1d58a,.8);
          if(info.paylines.length)g.lineBetween(4,5+Math.floor(rows/2)*h+h/2,42,5+Math.floor(rows/2)*h+h/2);
          else g.lineBetween(4,37,42,37);
          for(let n=0;n<Math.min(info.features.length+1,4);n++)g.fillStyle(color,.7).fillCircle(17+n*4,39,1.1);
        }else if(info.kind==='wheel'){
          g.lineStyle(2,color).strokeCircle(23,23,15);
          for(let n=0;n<12;n++){const angle=n*Math.PI/6+frame*.024;g.fillStyle(n%3===0?0xf1d58a:color,.8).fillCircle(23+Math.cos(angle)*11,23+Math.sin(angle)*11,2);}
          g.fillStyle(0xf6e3b1).fillTriangle(20,3,26,3,23,9);
        }else if(info.kind==='plinko'){
          for(let row=0;row<7;row++)for(let col=0;col<=row;col++)g.fillStyle(0xaac7d1).fillCircle(23+(col-row/2)*5,5+row*4,.8);
          const progress=frame%28;g.fillStyle(color).fillCircle(23+Math.sin(progress*.7)*progress*.18,5+progress,2);
          g.fillStyle(0xf1d58a).fillRect(3,35,40,3);
        }else if(info.kind==='mines'||info.kind==='keno'){
          for(let cell=0;cell<(info.kind==='mines'?16:20);cell++){const x=6+cell%4*9,y=3+Math.floor(cell/4)*7;g.fillStyle((cell+Math.floor(frame/14))%7===0?color:0x29485a).fillRoundedRect(x,y,7,5,1);}
        }else if(info.kind==='dice'){
          g.fillStyle(0x345c68).fillRoundedRect(5,13,36,10,2);g.fillStyle(color).fillRoundedRect(5+frame%26,13,10,10,2);g.lineStyle(1,0xf1d58a).lineBetween(23,7,23,31);
        }else{
          g.lineStyle(1,color,.6).lineBetween(4,35,12,29).lineBetween(12,29,21,22).lineBetween(21,22,37,10);
          const progress=frame%30,x=5+progress,y=34-progress*.75;
          g.fillStyle(0xf1d58a).fillTriangle(x+5,y,x-3,y-3,x-3,y+3);
          for(let n=0;n<4;n++)g.fillStyle(color,.6).fillCircle(8+n*9,7,1.1);
        }
      }else if(this.cabinets[i]!.github){
        const count=2,width=14,gap=4,start=(46-count*width-(count-1)*gap)/2;
        for(let card=0;card<count;card++){
          const x=start+card*(width+gap),y=9+card*4;
          g.fillStyle(0xebddbc).fillRoundedRect(x,y,width,23,1);
          g.fillStyle(card%2?0xc17c83:0x315365).fillCircle(x+width/2,y+10,width/4);
          g.fillStyle(color).fillRect(x+2,y+3,2,3);
        }
      }else if(this.cabinets[i]!.id === 'variant-triple-poker'){
        for(let card=0;card<3;card++){
          const x=5+card*13,y=10+Math.abs(card-1)*3;
          g.fillStyle(0xebddbc).fillRoundedRect(x,y,11,25,1);
          g.fillStyle(card===2?0x315365:0xc17c83).fillCircle(x+5.5,y+12,2.3);
          g.fillStyle(color).fillRect(x+2,y+3,2,3);
        }
        g.lineStyle(1.5,color).lineBetween(6,38,28,38);
        g.fillStyle(color).fillCircle(17,5,2).fillCircle(23,5,2);
      }else if(this.cabinets[i]!.id === 'variant-blackjack-target'){
        for(let card=0;card<3;card++){
          const x=6+card*12,y=14+card*2;
          g.fillStyle(0xebddbc).fillRoundedRect(x,y,10,22,1);
          g.fillStyle(card%2?0xc17c83:0x315365).fillCircle(x+5,y+10,2);
          g.fillStyle(color).fillRect(x+2,y+3,2,3);
        }
        g.lineStyle(1.5,color).lineBetween(15,4,22,4).lineBetween(22,4,22,8).lineBetween(22,8,15,8).lineBetween(15,8,15,12).lineBetween(15,12,22,12);
        g.lineBetween(27,4,29,4).lineBetween(29,4,29,12);
      }else if(this.cabinets[i]!.id === 'royal-plinko'){
        for(let row=0;row<7;row++)for(let col=0;col<=row;col++)g.fillStyle(0xaac7d1).fillCircle(23+(col-row/2)*5,5+row*4,0.8);
        const progress=frame%28;
        g.fillStyle(color).fillCircle(23+Math.sin(progress*.7)*progress*.18,5+progress,2);
        for(let slot=0;slot<8;slot++)g.fillStyle(slot<2||slot>5?color:0x59758d).fillRect(3+slot*5,35,4,4);
      }else if(this.cabinets[i]!.wallet){
        for(let reel=0;reel<3;reel++){
          g.fillStyle(0x243145).fillRoundedRect(5+reel*13,9,10,23,2);
          g.fillStyle(color).fillCircle(10+reel*13,16+(frame+reel*4)%11,3);
        }
      }else if(i===0){
        for(let row=0;row<3;row++)for(let col=0;col<5;col++){
          if((row*5+col+Math.floor(frame/14))%17===0)continue;
          g.fillStyle([0xc9f56b,0x7edba8,0x69adba][row]!).fillRect(5+col*7,5+row*5,5,3);
        }
        const ballX=23+Math.sin(frame*.23)*16,ballY=25+Math.cos(frame*.31)*10;
        g.fillStyle(0xe8ffd3).fillRect(ballX,ballY,2,2);
        g.fillStyle(color).fillRect(16+Math.sin(frame*.23)*12,35,14,2);
      }else if(i===1){
        for(let n=0;n<17;n++)g.fillStyle(n%3?0x7984aa:0xe0d0ff).fillRect(3+(n*13%40),3+(n*7+frame)%33,1,1);
        const x=22+Math.sin(frame*.12)*9;
        g.fillStyle(color).fillTriangle(x,26,x-4,33,x+4,33);
        g.fillStyle(0xf4c889).fillRect(x-1,34,2,frame%2?3:1);
        g.fillStyle(0xedbfe0).fillRect(8+frame*2%30,8,4,2);
      }else if(i===2){
        g.fillStyle(0x3c5e70).fillTriangle(20,3,3,39,44,39);
        g.lineStyle(1,color,.6).lineBetween(20,4,6,38);g.lineBetween(26,4,42,38);
        for(let n=0;n<4;n++)g.fillStyle(0xbbddd6).fillRect(22,5+(n*9+frame*2)%32,2,4);
        const x=20+Math.round(Math.sin(frame*.15)*5);
        g.fillStyle(0x050a15).fillRect(x-1,27,8,10);g.fillStyle(color).fillRect(x,26,6,10);
        g.fillStyle(0xd2eeec).fillRect(x+1,28,4,2);g.fillStyle(0xf591ae).fillRect(x,34,2,1);
      }else{
        for(let n=0;n<6;n++)g.fillStyle(0x49506b).fillRect(n*8,33-(n%3)*8,7,2);
        g.fillStyle(color).fillRect(5+frame*2%33,24-Math.round(Math.abs(Math.sin(frame*.2))*12),5,7);
        g.fillStyle(0xf6d891).fillRect(32,9,3,4);g.fillStyle(color,.5).fillRect(31,11,5,1);
      }

      const cellWidth = this.scratch!.width, cellHeight = this.scratch!.height;
      this.scratch!.getContext('2d',{willReadFrequently:true})!.clearRect(0, 0, cellWidth, cellHeight);
      g.generateTexture(this.scratch!, cellWidth, cellHeight);
      if (cabinetId === 'studio-afterglow') {
        paintGirlhubLogo(this.scratch!.getContext('2d', { willReadFrequently: true })!,
          2 * PREVIEW_RESOLUTION, PREVIEW_RESOLUTION, 42 * PREVIEW_RESOLUTION, 11 * PREVIEW_RESOLUTION);
      }
      // The shared texture camera has no render loop to clear its temporary render list.
      Phaser.GameObjects.Graphics.TargetCamera.renderList.length = 0;
      if(this.uploadBytes){
        const image=this.scratch!.getContext('2d',{willReadFrequently:true})!.getImageData(0,0,cellWidth,cellHeight);
        this.atlas!.context.putImageData(image,i%ATLAS_COLUMNS*cellWidth,Math.floor(i/ATLAS_COLUMNS)*cellHeight);
        const bytes=image.data;
        const rowBytes=cellWidth*4,column=i%ATLAS_COLUMNS*rowBytes,row=Math.floor(i/ATLAS_COLUMNS)*cellHeight;
        for(let y=0;y<cellHeight;y++)this.uploadBytes.set(bytes.subarray(y*rowBytes,(y+1)*rowBytes),((row+y)*this.atlas!.width*4)+column);
      }else this.atlas!.context.drawImage(this.scratch!,i%ATLAS_COLUMNS*cellWidth,Math.floor(i/ATLAS_COLUMNS)*cellHeight);
      painted++;
    }
    if (painted) {
      const texture=this.atlas.source[0].glTexture;
      if (this.uploadBytes && texture) {
        // Upload pixel bytes directly to avoid synchronous canvas conversion in WebKit.
        texture.update(this.uploadBytes,this.atlas.width,this.atlas.height,false,texture.wrapS,texture.wrapT,texture.minFilter,texture.magFilter,texture.format);
      } else this.atlas.refresh();
    }
  }
}
