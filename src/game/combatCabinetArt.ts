import type Phaser from 'phaser';

// Floor 2 arcade cabinet of the Mortal Kombat duel, 104 x 143 hall units. The screen shows the game's own
// arena and fighter frames; until they load it shows a dark attract screen.
export const COMBAT_CABINET = {width:104,height:143} as const;
const SCREEN = {x:12,y:31,width:80,height:56} as const;
const ART = '/assets/mortal-kombat/';
const FRAMES = {
  arena:ART+'arenas/0/arena.png',
  subzero:ART+'fighters/subzero/right/high-kick/3.png',
  kano:ART+'fighters/kano/right/stand/0.png',
} as const;

function panel(c:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,fill:string|CanvasGradient,radius=2,stroke='#0c0b10'){
  c.beginPath();c.roundRect(x,y,w,h,radius);c.fillStyle=fill;c.fill();c.strokeStyle=stroke;c.lineWidth=1.4;c.stroke();
}

export function paintCombatCabinet(c:CanvasRenderingContext2D){
  const {width:w,height:h}=COMBAT_CABINET;
  // Body with a brass frame like the club's casino cabinets, blue and red side art for the two fighters.
  panel(c,2,1,w-4,h-2,'#19171e',7);
  const side=(x:number,color:string)=>{const g=c.createLinearGradient(0,28,0,118);g.addColorStop(0,color);g.addColorStop(1,'#19171e');c.fillStyle=g;c.fillRect(x,28,4,90);};
  side(4,'#2f7fd0');side(w-8,'#c8302a');
  c.strokeStyle='#ca9f52';c.lineWidth=1.2;for(const x of [8.5,w-8.5]){c.beginPath();c.moveTo(x,28);c.lineTo(x,118);c.stroke();}
  // Lit marquee.
  const glow=c.createLinearGradient(0,4,0,25);glow.addColorStop(0,'#2a0c08');glow.addColorStop(.5,'#5c140b');glow.addColorStop(1,'#1a0806');
  panel(c,6,4,w-12,21,glow,3,'#ca9f52');
  c.font='900 10.5px Arial, sans-serif';c.textAlign='center';c.textBaseline='middle';
  c.lineJoin='round';c.lineWidth=2.4;c.strokeStyle='#160403';c.strokeText('MORTAL KOMBAT',w/2,15,w-22);
  const gold=c.createLinearGradient(0,10,0,20);gold.addColorStop(0,'#fff1a8');gold.addColorStop(.55,'#f2b83a');gold.addColorStop(1,'#b8611a');
  c.fillStyle=gold;c.fillText('MORTAL KOMBAT',w/2,15,w-22);
  // Screen bezel; the screen itself is painted by paintCombatScreen.
  panel(c,9,28,w-18,62,'#07070a',3,'#2c2a33');
  paintCombatScreen(c);
  // Control panel: one joystick and three buttons per player.
  c.beginPath();c.moveTo(6,93);c.lineTo(w-6,93);c.lineTo(w-3,113);c.lineTo(3,113);c.closePath();
  const deck=c.createLinearGradient(0,93,0,113);deck.addColorStop(0,'#3a3540');deck.addColorStop(1,'#25212a');
  c.fillStyle=deck;c.fill();c.strokeStyle='#0c0b10';c.lineWidth=1.4;c.stroke();
  c.strokeStyle='#ca9f52';c.lineWidth=1.2;c.beginPath();c.moveTo(4,113);c.lineTo(w-4,113);c.stroke();
  for(const [x,ball] of [[20,'#3d8fe0'],[62,'#d8342b']] as const){
    c.fillStyle='#0b0a0e';c.beginPath();c.ellipse(x,105,4.5,2,0,0,7);c.fill();
    c.fillStyle='#111';c.fillRect(x-.9,98,1.8,7);
    c.fillStyle=ball;c.beginPath();c.arc(x,97.5,3.4,0,7);c.fill();
    c.fillStyle='#ffffff99';c.beginPath();c.arc(x-1.1,96.4,1.1,0,7);c.fill();
    ([['#f4c430',0],['#e53b2f',1],['#3d8fe0',2]] as const).forEach(([color,i])=>{
      const bx=x+10+i*6.5,by=104-(i===1?2:0);
      c.fillStyle='#0b0a0e';c.beginPath();c.arc(bx,by+.8,2.6,0,7);c.fill();
      c.fillStyle=color;c.beginPath();c.arc(bx,by,2.4,0,7);c.fill();
    });
  }
  // Coin door and the fee plaque.
  panel(c,10,116,w-20,24,'#121016',2,'#2c2a33');
  for(const x of [40,58]){panel(c,x,119,7,10,'#26222b',1.5,'#0c0b10');c.fillStyle='#ff9b2f';c.fillRect(x+3,121,1,6);}
  c.font='bold 6px Arial, sans-serif';c.textAlign='center';c.textBaseline='alphabetic';c.fillStyle='#e8cb7d';c.fillText('PVP · 5%',w/2,137);
  c.textAlign='left';
}

export function paintCombatScreen(c:CanvasRenderingContext2D,images?:Record<keyof typeof FRAMES,HTMLImageElement>){
  const {x,y,width,height}=SCREEN;
  c.save();c.beginPath();c.rect(x,y,width,height);c.clip();
  if(!images){
    const g=c.createLinearGradient(0,y,0,y+height);g.addColorStop(0,'#14060a');g.addColorStop(1,'#3a0c0a');
    c.fillStyle=g;c.fillRect(x,y,width,height);
    c.font='bold 6px Arial, sans-serif';c.textAlign='center';c.fillStyle='#f2b83a';c.fillText('INSERT COIN',x+width/2,y+height/2+2);c.textAlign='left';
  }else{
    // Cover the screen with the arena, keeping its proportions and the floor line near the bottom.
    const arena=images.arena,scale=Math.max(width/arena.width,height/arena.height);
    c.drawImage(arena,x+(width-arena.width*scale)/2,y+height-arena.height*scale,arena.width*scale,arena.height*scale);
    const fighter=(image:HTMLImageElement,left:number,flip:boolean)=>{
      const fh=40,fw=image.width*fh/image.height,top=y+height-fh-3;
      c.save();
      if(flip){c.translate(left+fw,top);c.scale(-1,1);c.drawImage(image,0,0,fw,fh);}else c.drawImage(image,left,top,fw,fh);
      c.restore();
    };
    // mk.js frames under right/ face left: Sub-Zero on the left is mirrored so both fighters face each other.
    fighter(images.subzero,x+12,true);fighter(images.kano,x+width-32,false);
    // Health bars of the arcade screen.
    for(const [bx,fill] of [[x+3,'#f4d03f'],[x+width/2+3,'#f4d03f']] as const){
      c.fillStyle='#7a0f0a';c.fillRect(bx,y+3,width/2-6,3.4);c.fillStyle=fill;c.fillRect(bx,y+3,(width/2-6)*(bx===x+3?.8:.55),3.4);
      c.strokeStyle='#000';c.lineWidth=.6;c.strokeRect(bx,y+3,width/2-6,3.4);
    }
  }
  // Glass: faint scanlines and a reflection.
  c.fillStyle='#00000026';for(let line=y;line<y+height;line+=2)c.fillRect(x,line,width,.6);
  const glass=c.createLinearGradient(x,y,x+width,y+height);glass.addColorStop(0,'#ffffff1c');glass.addColorStop(.4,'#ffffff00');
  c.fillStyle=glass;c.fillRect(x,y,width,height);
  c.restore();
}

/** Paints the screen with the game's frames once they load; the hall keeps the attract screen on failure. */
export function loadCombatScreen(scene:Phaser.Scene,key:string){
  const entries=Object.entries(FRAMES) as [keyof typeof FRAMES,string][];
  Promise.all(entries.map(([name,url])=>new Promise<[keyof typeof FRAMES,HTMLImageElement]>((resolve,reject)=>{
    const image=new Image();image.onload=()=>resolve([name,image]);image.onerror=reject;image.src=url;
  }))).then(loaded=>{
    if(!scene.textures.exists(key))return;
    const texture=scene.textures.get(key) as Phaser.Textures.CanvasTexture;
    paintCombatScreen(texture.context,Object.fromEntries(loaded) as Record<keyof typeof FRAMES,HTMLImageElement>);
    texture.refresh();
  }).catch(()=>undefined);
}
