import { activityHall, type HallId } from '../shared/world';
import Phaser from 'phaser';
import { ACTIVITIES, type ActivityId } from '../shared/activities';
import { t as translateText } from '../i18n/index';
import { drawGameTables } from './gameTableArt';
import { gameTable, isTableGame, tableArea, type GameTable } from '../shared/gameTables';
import { COMBAT_CABINET, loadCombatScreen, paintCombatCabinet } from './combatCabinetArt';
/** The place of a table in the hall, for presses and signs. */
export const tableBounds=(id:ActivityId):{x:number;y:number;w:number;h:number}=>isTableGame(id)?tableArea(gameTable(id+'-1')!):ACTIVITIES[id].bounds;
export function drawActivities(scene:Phaser.Scene,open:(id:ActivityId,table?:GameTable)=>void,hall:HallId){
  const make=(key:string,w:number,h:number,paint:(c:CanvasRenderingContext2D)=>void)=>{
    if(scene.textures.exists(key))return key;
    const t=scene.textures.createCanvas(key,w*3,h*3)!;t.context.scale(3,3);paint(t.context);t.refresh();return key;
  };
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
  if(hall==='tables')drawGameTables(scene,open);
  // The texture is drawn at three times the hall size, so the image needs its display size like the other activities.
  const combat=make('social-mortal-kombat',COMBAT_CABINET.width,COMBAT_CABINET.height,paintCombatCabinet);
  if(hall==='tables'){loadCombatScreen(scene,combat);scene.add.image(1408,332,combat).setOrigin(0).setDisplaySize(COMBAT_CABINET.width,COMBAT_CABINET.height).setDepth(475);}
  for(const id of ['durak','transfer-durak','crazy-eights'] as const){
    if(activityHall(id)!==hall)continue;
    const b=ACTIVITIES[id].bounds;
    const texture=make('pvp-table-'+id,232,152,c=>{
      c.fillStyle='#49352b';c.beginPath();c.roundRect(0,0,232,120,35);c.fill();
      c.fillStyle='#275c4b';c.beginPath();c.roundRect(9,8,214,103,29);c.fill();
      c.strokeStyle='#cbae79';c.lineWidth=2;c.stroke();
      c.fillStyle='#e8d7ad';c.textAlign='center';c.font='bold 14px sans-serif';c.fillText(translateText(ACTIVITIES[id].name),116,55);
      c.font='11px sans-serif';c.fillText(translateText('1 на 1 · USDT'),116,78);
      for(const x of [42,157]){c.fillStyle='#342522';c.beginPath();c.roundRect(x,125,38,25,8);c.fill();c.strokeStyle='#b9945f';c.stroke();}
    });
    scene.add.image(b.x,b.y,texture).setOrigin(0).setDisplaySize(232,152).setDepth(b.y+b.h);
  }
  for(const id of Object.keys(ACTIVITIES) as ActivityId[]){
    if(activityHall(id)!==hall||isTableGame(id))continue;
    const bounds=tableBounds(id);
    scene.add.zone(bounds.x+bounds.w/2,bounds.y+bounds.h/2,bounds.w,bounds.h).setDepth(bounds.y+bounds.h+2).setInteractive({useHandCursor:true}).on('pointerdown',()=>open(id));
  }
}
