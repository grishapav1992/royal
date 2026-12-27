import Phaser from 'phaser';
import {BAR_POSITION} from '../shared/furniture';
import {MIRA_COUNTER_FRONT_Y,type MiraView} from '../shared/miraRoutine';
import {isMiraPouring,MIRA_ATLASES,MIRA_EXTRA_WORK_FRAMES,sampleMiraFrame,type MiraAtlas,type MiraFrame} from './miraAnimation';
import {ROYAL_BAR_DEPTH} from './royalBarLayers';

type Rect={x:number;y:number;width:number;height:number};
type PaintedFrame={texture:string;rect:Rect;anchorX:number;anchorY:number;contactOffset:number;scale:number};
/** The figure is cut at the edges of this box, so the counter hides the rest of her. */
const SIZE={width:128,height:180};

/** Register opaque artwork with a single scale for the complete sheet. */
function registerAtlas(scene:Phaser.Scene,atlas:MiraAtlas):PaintedFrame[]{
  const spec=MIRA_ATLASES[atlas],key='mira-painted-'+atlas,texture=scene.textures.get(key),image=texture.getSourceImage() as HTMLImageElement;
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const context=canvas.getContext('2d',{willReadFrequently:true})!;context.drawImage(image,0,0);
  // The wipe atlas packs matching body and hand-contact tiles in two halves.
  const contactGround='contactGround' in spec?spec.contactGround:undefined;
  const bodyHeight=contactGround===undefined?image.height:image.height/2;
  const anchorGround='anchorGround' in spec?spec.anchorGround:contactGround;
  const pixels=context.getImageData(0,0,image.width,bodyHeight).data,frames:PaintedFrame[]=[];
  for(let row=0;row<spec.rows;row++)for(let col=0;col<spec.columns;col++){
    const x0=Math.floor(col*image.width/spec.columns),x1=Math.floor((col+1)*image.width/spec.columns);
    const y0=Math.floor(row*bodyHeight/spec.rows),y1=Math.floor((row+1)*bodyHeight/spec.rows);
    let left=x1,top=y1,right=x0,bottom=y0;
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(pixels[(y*image.width+x)*4+3]>200){
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    if(right<=left||bottom<=top)throw new Error('Empty painted Mira frame: '+atlas+' '+frames.length);
    const ground=anchorGround===undefined?bottom+1:y0+anchorGround;
    const name=frames.length,width=right-left+1,height=bottom-top+1,contactOffset=image.height-bodyHeight;
    if(!texture.has('body-'+name))texture.add('body-'+name,0,left,top,width,height);
    if(contactOffset&&!texture.has('hands-'+name))texture.add('hands-'+name,0,left,top+contactOffset,width,height);
    frames.push({texture:key,rect:{x:left,y:top,width,height},anchorX:(x0+x1)/2-left,anchorY:ground-top,contactOffset,scale:1});
  }
  // Seven full sheets were only read here; an empty canvas gives its memory back at once.
  canvas.width=0;canvas.height=0;
  const heights=frames.map(f=>f.rect.height).sort((a,b)=>a-b),height='scaleHeight' in spec?spec.scaleHeight:heights[Math.floor(heights.length/2)];
  for(const frame of frames)frame.scale=(spec.fullBody?110:60)/height;
  return frames;
}

/**
 * Complete painted frames, with separate counter occlusion. Keeps the existing Bar adapter.
 * The frames are shown straight from the loaded sheets. Repainting two canvases for every frame sent tens of megabytes
 * a second to the graphics card: a phone fell to 12 frames a second and lost the picture of the club.
 */
export class MiraRig {
  private body:Phaser.GameObjects.Image;
  private foreground:Phaser.GameObjects.Image;
  private frames:Record<MiraAtlas,PaintedFrame[]>;
  private sample?:MiraFrame;
  private bounds:Rect={x:0,y:0,width:0,height:0};
  private at={x:0,y:0};
  constructor(private scene:Phaser.Scene,onOrder?:()=>void){
    this.frames=Object.fromEntries((Object.keys(MIRA_ATLASES) as MiraAtlas[]).map(key=>[key,registerAtlas(scene,key)])) as Record<MiraAtlas,PaintedFrame[]>;
    for(const frame of this.frames.wipe)frame.scale=this.frames.work[0].scale;
    // New frames were painted over work and reaction poses and keep the scale of their source sheet.
    this.frames.extra.forEach((frame,index)=>{frame.scale=(index<MIRA_EXTRA_WORK_FRAMES?this.frames.work:this.frames.react)[0].scale;});
    const first=this.frames.react[8];
    this.body=scene.add.image(0,0,first.texture,'body-8').setOrigin(0).setDepth(ROYAL_BAR_DEPTH.staff).setName('mira-painted-body');
    // Her own figure opens the conversation too, wherever it stands outside the counter zone.
    if(onOrder)this.body.setInteractive({useHandCursor:true,pixelPerfect:true,alphaTolerance:16}).on('pointerdown',onOrder);
    this.foreground=scene.add.image(0,0,first.texture,'body-8').setOrigin(0).setDepth(ROYAL_BAR_DEPTH.staffContact).setName('mira-painted-front').setAlpha(0);
  }
  reset(){this.sample=undefined;}
  render(view:MiraView,reducedMotion:boolean,_time:number,_delta:number){
    const sample=sampleMiraFrame(view,reducedMotion),frame=this.frames[sample.atlas][sample.frame];
    this.sample=sample;
    const fullBody=MIRA_ATLASES[sample.atlas].fullBody;
    const baseY=view.y+52-31*sample.seat,originY=baseY-SIZE.height;
    const depth=view.y>MIRA_COUNTER_FRONT_Y?ROYAL_BAR_DEPTH.props+.25:ROYAL_BAR_DEPTH.staff;
    if(this.body.depth!==depth)this.body.setDepth(depth);
    const width=frame.rect.width*frame.scale,height=frame.rect.height*frame.scale;
    const x=SIZE.width/2-frame.anchorX*frame.scale;
    const bottom=fullBody?SIZE.height:BAR_POSITION.y+114-originY;
    const y=bottom-frame.anchorY*frame.scale;
    this.bounds={x:view.x+(sample.flipped?SIZE.width-x-width:x)-SIZE.width/2,y:originY+y,width,height};
    this.place(this.body,'body-'+sample.frame,frame,sample.flipped,view.x,originY,x,y);
    // Visibility belongs to the floors; the empty layer of hands is only transparent.
    this.foreground.setAlpha(frame.contactOffset?1:0);
    if(frame.contactOffset)this.place(this.foreground,'hands-'+sample.frame,frame,sample.flipped,view.x,originY,x,y);
    this.at.x=view.x;this.at.y=baseY;
  }
  /** Mirrors with a negative scale: the hit test follows the scale of an image and ignores `flipX`. */
  private place(image:Phaser.GameObjects.Image,name:string,frame:PaintedFrame,flipped:boolean,centerX:number,originY:number,x:number,y:number){
    const {scale,rect}=frame,side=flipped?-1:1;
    if(image.texture.key!==frame.texture||image.frame.name!==name)image.setTexture(frame.texture,name);
    image.setPosition(centerX+side*(x-SIZE.width/2),originY+y).setScale(side*scale,scale);
    const left=Math.max(0,-x/scale),top=Math.max(0,-y/scale);
    const right=Math.min(rect.width,(SIZE.width-x)/scale),bottom=Math.min(rect.height,(SIZE.height-y)/scale);
    if(left>0||top>0||right<rect.width||bottom<rect.height)image.setCrop(left,top,Math.max(0,right-left),Math.max(0,bottom-top));
    else if(image.isCropped)image.setCrop();
  }
  getState(){
    return {artVersion:4,animationMethod:'painted-sequences',renderX:this.at.x,renderY:this.at.y,
      clip:this.sample?.clip,atlas:this.sample?.atlas,frame:this.sample?.frame,paintedBounds:{...this.bounds},bodyDepth:this.body.depth,foregroundDepth:this.foreground.depth,
      pouring:isMiraPouring(this.sample)};
  }
}
