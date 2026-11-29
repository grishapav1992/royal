import { activityHall, type HallId } from '../shared/world';
import Phaser from 'phaser';
import { ACTIVITIES, type ActivityId } from '../shared/activities';
export function drawActivities(scene:Phaser.Scene,open:(id:ActivityId)=>void,hall:HallId){
  const make=(key:string,w:number,h:number,paint:(c:CanvasRenderingContext2D)=>void)=>{
    if(scene.textures.exists(key))return key;
    const t=scene.textures.createCanvas(key,w*3,h*3)!;t.context.scale(3,3);paint(t.context);t.refresh();return key;
  };
  const hockey=make('social-hockey',100,116,c=>{
    c.fillStyle='#080f1c';c.fillRect(8,85,8,31);c.fillRect(84,85,8,31);
    const g='#d95244';
    c.fillStyle=g;c.beginPath();c.roundRect(0,0,100,103,8);c.fill();
    c.fillStyle='#f7efd8';c.beginPath();c.roundRect(8,7,84,85,5);c.fill();
    c.strokeStyle='#37869b';c.lineWidth=2;c.strokeRect(13,11,74,76);c.beginPath();c.moveTo(9,49);c.lineTo(91,49);c.stroke();c.beginPath();c.arc(50,49,14,0,7);c.stroke();
    for(let x=17;x<87;x+=7)for(let y=14;y<87;y+=7){c.fillStyle='#48738955';c.fillRect(x,y,.6,.6);}
    c.fillStyle='#0f283e';c.fillRect(35,4,30,4);c.fillRect(35,88,30,4);
    for(const [x,y,color] of [[35,24,'#bb5f79'],[65,70,'#55b9d3']] as const){c.fillStyle='#20394766';c.beginPath();c.ellipse(x,y+4,10,6,0,0,7);c.fill();c.fillStyle=color;c.beginPath();c.ellipse(x,y,9,6,0,0,7);c.fill();c.fillStyle='#e4faff';c.beginPath();c.ellipse(x,y-3,4,3,0,0,7);c.fill();}
    c.fillStyle='#22364a';c.beginPath();c.ellipse(52,46,4,3,0,0,7);c.fill();c.fillStyle='#fff2cb';c.font='5px sans-serif';c.fillText('AIR HOCKEY',30,100);
  });
  if(hall==='tables')scene.add.image(ACTIVITIES.hockey.bounds.x-5,ACTIVITIES.hockey.bounds.y-7,hockey).setOrigin(0).setDisplaySize(100,116).setDepth(ACTIVITIES.hockey.bounds.y+103);
  const piano=make('social-piano',120,91,c=>{
    c.fillStyle='#131722';for(const x of [14,96])c.fillRect(x,56,6,20);
    const g='#363c3a';
    c.fillStyle=g;c.beginPath();c.moveTo(7,59);c.lineTo(7,27);c.bezierCurveTo(7,0,59,-4,69,11);c.bezierCurveTo(80,28,112,12,112,41);c.lineTo(112,63);c.closePath();c.fill();
    c.strokeStyle='#292c29';c.lineWidth=2;c.stroke();c.fillStyle='#0b101a';c.fillRect(8,48,103,21);
    for(let i=0;i<21;i++){c.fillStyle='#ede8da';c.fillRect(11+i*4.6,53,4,12);if(![2,6].includes(i%7)){c.fillStyle='#141a26';c.fillRect(14+i*4.6,53,2.6,7);}}
    c.fillStyle='#d4b783';c.font='5px serif';c.fillText('ROYAL',47,45);
    c.strokeStyle='#d8cba733';c.beginPath();c.moveTo(18,30);c.bezierCurveTo(21,8,52,10,57,15);c.stroke();
    c.fillStyle='#86694e';c.fillRect(42,76,38,11);c.fillStyle='#342b29';c.fillRect(46,85,4,6);c.fillRect(72,85,4,6);
  });
  if(hall==='arcade')scene.add.image(ACTIVITIES.piano.bounds.x-5,ACTIVITIES.piano.bounds.y-9,piano).setOrigin(0).setDisplaySize(120,91).setDepth(ACTIVITIES.piano.bounds.y+62);
  const chess=make('social-chess',108,64,c=>{
    c.fillStyle='#433127';c.beginPath();c.roundRect(0,0,108,64,7);c.fill();
    c.fillStyle='#ad855b';c.fillRect(5,4,98,54);
    for(let row=0;row<8;row++)for(let col=0;col<8;col++){
      const x=19+col*8.5,y=7+row*6;c.fillStyle=(row+col)%2?'#6a5241':'#e6d6ae';c.fillRect(x,y,8.5,6);
      if(row<2||row>5){c.fillStyle='#0006';c.beginPath();c.ellipse(x+4.5,y+4.5,3,1.5,0,0,7);c.fill();c.fillStyle=row<2?'#20232b':'#fff1d6';c.beginPath();c.ellipse(x+4,y+3,2.6,1.7,0,0,7);c.fill();c.fillRect(x+2.8,y,2.4,3);c.beginPath();c.arc(x+4,y,1.7,0,7);c.fill();}
    }
  });
  if(hall==='tables')scene.add.image(ACTIVITIES.chess.bounds.x-1,ACTIVITIES.chess.bounds.y-2,chess).setOrigin(0).setDisplaySize(108,64).setDepth(ACTIVITIES.chess.bounds.y+64);
  const combat=make('social-mortal-kombat',104,143,c=>{
    // Night Fight cabinet: a gold marquee, the rooftop at night on screen and one joystick per fighter colour.
    c.fillStyle='#1e1615';c.beginPath();c.roundRect(0,0,104,143,8);c.fill();
    c.strokeStyle='#6d5d3e';c.lineWidth=1.5;c.stroke();
    const marquee=c.createLinearGradient(0,4,0,26);marquee.addColorStop(0,'#f3dca0');marquee.addColorStop(1,'#b99b56');
    c.fillStyle=marquee;c.beginPath();c.roundRect(4,4,96,22,4);c.fill();
    c.fillStyle='#1d1610';c.font='bold 10px sans-serif';c.textAlign='center';c.fillText(ACTIVITIES['mortal-kombat'].name.toUpperCase(),52,19);c.textAlign='left';
    const sky=c.createLinearGradient(0,32,0,94);sky.addColorStop(0,'#0a1214');sky.addColorStop(.6,'#4a1f17');sky.addColorStop(.75,'#7a3418');sky.addColorStop(1,'#2a1a15');
    c.fillStyle='#0d0908';c.fillRect(8,31,88,64);c.fillStyle=sky;c.fillRect(10,33,84,60);
    c.fillStyle='#fff6dc';c.beginPath();c.arc(80,42,4,0,7);c.fill();
    c.fillStyle='#130f12';for(const [x,h] of [[10,14],[20,20],[31,11],[40,17],[52,9],[61,22],[72,13],[83,18]] as const)c.fillRect(x,72-h,11,h);
    c.fillStyle='#2a1f1b';c.fillRect(10,78,84,15);
    for(const [x,color] of [[38,'#58d3ea'],[66,'#f08a7c']] as const){c.fillStyle=color;c.beginPath();c.arc(x,58,3.5,0,7);c.fill();c.fillRect(x-3,62,6,11);c.fillRect(x-3,73,2.4,7);c.fillRect(x+0.6,73,2.4,7);}
    c.fillStyle='#ff7a2e';for(const x of [16,88]){c.beginPath();c.moveTo(x-3,80);c.quadraticCurveTo(x,70,x+3,80);c.fill();}
    c.fillStyle='#3a2e29';c.fillRect(5,101,94,20);c.fillStyle='#4b3a30';c.fillRect(5,101,94,3);
    for(const [x,color] of [[27,'#58d3ea'],[69,'#f08a7c']] as const){c.fillStyle='#120d0c';c.fillRect(x,97,3,13);c.fillStyle=color;c.beginPath();c.arc(x+1.5,96,5,0,7);c.fill();}
    c.fillStyle='#e8cb7d';c.font='8px sans-serif';c.textAlign='center';c.fillText('PVP · 5%',52,134);c.textAlign='left';
  });
  if(hall==='tables')scene.add.image(1408,332,combat).setOrigin(0).setDepth(475);
  for(const id of ['durak','transfer-durak','crazy-eights','tsu-e-fa'] as const){
    if(activityHall(id)!==hall)continue;
    const b=ACTIVITIES[id].bounds;
    const texture=make('pvp-table-'+id,232,152,c=>{
      c.fillStyle='#49352b';c.beginPath();c.roundRect(0,0,232,120,35);c.fill();
      c.fillStyle='#275c4b';c.beginPath();c.roundRect(9,8,214,103,29);c.fill();
      c.strokeStyle='#cbae79';c.lineWidth=2;c.stroke();
      c.fillStyle='#e8d7ad';c.textAlign='center';c.font='bold 14px sans-serif';c.fillText(ACTIVITIES[id].name,116,55);
      c.font='11px sans-serif';c.fillText(id==='tsu-e-fa'?'Камень · Ножницы · Бумага':'1 на 1 · USDT',116,78);
      for(const x of [42,157]){c.fillStyle='#342522';c.beginPath();c.roundRect(x,125,38,25,8);c.fill();c.strokeStyle='#b9945f';c.stroke();}
    });
    scene.add.image(b.x,b.y,texture).setOrigin(0).setDisplaySize(232,152).setDepth(b.y+b.h);
  }
  for(const id of Object.keys(ACTIVITIES) as ActivityId[]){
    if(activityHall(id)!==hall)continue;
    const bounds=id==='pool'?{x:454,y:344,w:216,h:140}:ACTIVITIES[id].bounds;
    scene.add.zone(bounds.x+bounds.w/2,bounds.y+bounds.h/2,bounds.w,bounds.h).setDepth(bounds.y+bounds.h+2).setInteractive({useHandCursor:true}).on('pointerdown',()=>open(id));
  }
}
