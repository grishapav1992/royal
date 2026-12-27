import Phaser from 'phaser';
import {t} from '../i18n/index';
import {BAR_POSITION} from '../shared/furniture';
import {SEATS} from '../shared/world';
import {MIRA_ATLASES} from './miraAnimation';
import {ROYAL_BAR_DEPTH,ROYAL_BAR_PROPS} from './royalBarLayers';

export const ROYAL_BAR_ART={
  'royal-bar-assembly':'bar-assembly.webp','royal-bar-stool':'bar-stool.webp',
} as const;
export function preloadRoyalBarArt(scene:Phaser.Scene){
  for(const[key,file]of Object.entries(ROYAL_BAR_ART))scene.load.image(key,'/assets/royal-bar/v2/'+file);
  for(const[key,spec]of Object.entries(MIRA_ATLASES))scene.load.image('mira-painted-'+key,'/assets/royal-bar/v3/'+spec.file);
}
/** One picture per countertop object, cut along its outline. A mask would stop the batch and clear the stencil every frame. */
function opaqueCounterProp(scene:Phaser.Scene,name:string,outline:readonly(readonly number[])[]){
  const key='royal-bar-opaque-'+name,us=outline.map(([u])=>u!),vs=outline.map(([,v])=>v!);
  const left=Math.min(...us),top=Math.min(...vs),width=Math.max(...us)-left,height=Math.max(...vs)-top;
  if(!scene.textures.exists(key)){
    const texture=scene.textures.createCanvas(key,width,height)!,c=texture.context;
    c.drawImage(scene.textures.get('royal-bar-assembly').getSourceImage() as HTMLImageElement,left,top,width,height,0,0,width,height);
    const pixels=c.getImageData(0,0,width,height);
    // The assembly has alpha 252-253 even inside solid cups. Opaque props must fully hide staff.
    for(let i=3;i<pixels.data.length;i+=4)pixels.data[i]=255;
    c.putImageData(pixels,0,0);
    c.globalCompositeOperation='destination-in';c.beginPath();
    outline.forEach(([u,v],index)=>index?c.lineTo(u!-left,v!-top):c.moveTo(u!-left,v!-top));
    c.closePath();c.fill();texture.refresh();
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN,()=>{if(scene.textures.exists(key))scene.textures.remove(key);});
  }
  return {key,left,top,width,height};
}
export function drawRoyalBar(scene:Phaser.Scene,onSeat:(id:string)=>void,onOrder:()=>void){
  const{x,y}=BAR_POSITION;
  scene.add.image(x-22.6,y-24,'royal-bar-assembly').setOrigin(0).setDisplaySize(307.2,204.8).setDepth(ROYAL_BAR_DEPTH.back).setName('royal-bar-back');
  scene.add.image(x-22.6,y-24,'royal-bar-assembly').setOrigin(0).setDisplaySize(307.2,204.8).setCrop(0,650,1536,374).setDepth(ROYAL_BAR_DEPTH.counter).setName('royal-bar-front');
  // Complete countertop props occlude staff, rather than cutting them at the front crop.
  for(const [name,outline] of Object.entries(ROYAL_BAR_PROPS)){
    const {key,left,top,width,height}=opaqueCounterProp(scene,name,outline);
    scene.add.image(x-22.6+left*.2,y-24+top*.2,key).setOrigin(0).setDisplaySize(width*.2,height*.2).setDepth(ROYAL_BAR_DEPTH.props).setName('royal-bar-prop-'+name);
  }
  scene.add.text(x+131,y+143,t('ЛИМОНАД  ·  КОФЕ  ·  ЯГОДЫ'),{fontFamily:'Georgia, serif',fontSize:'6px',fontStyle:'bold',color:'#f2c77d'}).setOrigin(.5).setDepth(y+167);
  for(const object of scene.children.list)if(object instanceof Phaser.GameObjects.Text&&object.text===t('Роял Бар')){
    object.setStyle({fontFamily:'Georgia, serif',fontSize:'19px',fontStyle:'bold',color:'#ecc36f'}).setLetterSpacing(.7);
  }
  scene.add.zone(x+132,y+102,255,115).setDepth(y+168).setInteractive({useHandCursor:true}).on('pointerdown',onOrder);
  for(const seat of SEATS.filter(seat=>seat.kind==='bar')){
    scene.add.image(seat.x,seat.y-16.5,'royal-bar-stool').setOrigin(.5,0).setDisplaySize(70,50).setDepth(seat.y-6);
    scene.add.zone(seat.x,seat.y-22,48,48).setDepth(seat.y+2).setInteractive({useHandCursor:true}).on('pointerdown',()=>onSeat(seat.id));
  }
  // The permanent cat-water-mug is still drawn separately by drawCatCare.
}
