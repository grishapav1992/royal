import type { StreetView } from './streetView';
import type Phaser from 'phaser';
import { t } from '../i18n';
import { CHARACTER_SCALE, characterTexture } from './characters';
import { STREET_RESIDENTS, STREET_SNOW_REACTIONS, StreetConversations,canTalkToStreetResidents, type StreetResidentId, type StreetVisitor } from './streetDetails';
import './street-residents.css';
import { streetResidentPose, type StreetResidentPose } from './StreetResidentActions';
import { createStreetMascotTexture, drawMascotArms, drawResidentShovel, drawTaxiHabit } from './streetResidentArt';
import { createTouristTexture } from './touristCameraArt';
import { touristCameraFrame,touristFramePose } from './touristCameraPose';
import { StreetResidentPatrols, STREET_WORK_PATCHES } from './StreetResidentPatrols';
import { advanceCharacterMotion, createCharacterMotion } from './characterAnimation';
import type { Point } from './navigation';
import { loadNpcTexture, npcFrame, npcScale, streetClip, STREET_NPC } from './npcArt';

export class StreetResidents {
  private conversations=new StreetConversations();
  private patrols=new StreetResidentPatrols();
  private locations=this.patrols.snapshot();
  private actors:{sprite:Phaser.GameObjects.Sprite;shadow:Phaser.GameObjects.Ellipse;zone:Phaser.GameObjects.Zone;tool:Phaser.GameObjects.Graphics;label:Phaser.GameObjects.Text;greeting?:Phaser.GameObjects.Text;motion:ReturnType<typeof createCharacterMotion>;x:number;y:number;painted:boolean}[]=[];
  private lastTime=0;
  private prepared:StreetResidentId|null=null;
  private snow:Phaser.GameObjects.Graphics;
  private cleared=new Map<number,number>();
  private root=document.createElement('aside');
  private name=document.createElement('strong');
  private role=document.createElement('span');
  private line=document.createElement('p');
  private talkButton=document.createElement('button');
  private nextButton=document.createElement('button');
  private closeButton=document.createElement('button');
  private photoButton=document.createElement('button');
  private renderKey='';
  private dismissed:StreetResidentId|null=null;
  private returnFocus:()=>void;
  private poses=new Map<StreetResidentId,StreetResidentPose>();
  private reactions=new Map<StreetResidentId,{text:Phaser.GameObjects.Text;until:number;count:number}>();
  private scene:Phaser.Scene;
  private escape=(event:KeyboardEvent)=>{
    if(event.key==='Escape'&&this.conversations.snapshot().conversation){this.dismiss();event.preventDefault();}
  };
  constructor(scene:Phaser.Scene,approach:(id:StreetResidentId)=>void,photo:()=>void=()=>{}){
    this.scene=scene;
    this.returnFocus=()=>scene.game.canvas.focus({preventScroll:true});
    this.snow=scene.add.graphics().setDepth(.02);
    for(const person of STREET_RESIDENTS){
      const mascot=person.id==='mascot';
      const position=this.locations.find(p=>p.id===person.id)!;
      const shadow=scene.add.ellipse(position.x,position.y-1,mascot?46:29,10,0x27202c,.15).setDepth(position.y-1);
      const sprite=scene.add.sprite(position.x,position.y,mascot?createStreetMascotTexture(scene):person.id==='tourist'?createTouristTexture(scene,person.appearance):characterTexture(scene,0,person.appearance),mascot?6:person.facing+'-6')
        .setOrigin(.5,1).setScale(mascot ? 0.5 : CHARACTER_SCALE).setDepth(position.y);
      const tool=scene.add.graphics().setPosition(position.x,position.y).setDepth(position.y+.1);
      const label=scene.add.text(position.x,position.y-(mascot?113:91),t(person.name),{fontFamily:'Arial',fontSize:'10px',color:'#f5dfaa',backgroundColor:'#302832e8',padding:{x:6,y:4}}).setOrigin(.5,1).setDepth(3000);
      const zone=scene.add.zone(position.x,position.y-(mascot?53:40),mascot?104:62,mascot?110:86).setDepth(position.y+3).setInteractive({useHandCursor:true}).on('pointerdown',()=>approach(person.id));
      const greeting=mascot?scene.add.text(position.x,position.y-131,t('Добро пожаловать!'),{fontFamily:'Arial',fontSize:'11px',color:'#5c3b25',backgroundColor:'#fff0c9',padding:{x:6,y:4}}).setOrigin(.5,1).setDepth(3001).setVisible(false):undefined;
      const actor={sprite,shadow,zone,tool,label,greeting,motion:createCharacterMotion(),x:position.x,y:position.y,painted:false};
      this.actors.push(actor);
      // The painted figure takes over once its sheet arrives; it holds its own shovel, cigarette or camera.
      const npc=STREET_NPC[person.id];
      loadNpcTexture(scene,npc,key=>{if(!sprite.scene)return;actor.painted=true;sprite.setTexture(key,npc==='mascot'?'stand':'down-stand').setScale(npcScale(npc));});
    }
    this.root.className='street-conversation';this.root.hidden=true;
    this.root.setAttribute('aria-label',t('Персонажи улицы'));
    this.line.setAttribute('aria-live','polite');
    const heading=document.createElement('div');heading.className='street-conversation-heading';heading.append(this.name,this.role);
    const actions=document.createElement('div');actions.className='street-conversation-actions';
    for(const button of [this.talkButton,this.nextButton,this.photoButton,this.closeButton])button.type='button';
    this.photoButton.id='street-photo-request';this.photoButton.textContent=t('Сфотографируй меня');this.photoButton.hidden=true;
    this.photoButton.onclick=()=>{this.conversations.close();this.render();photo();};
    this.talkButton.textContent=t('Поговорить');this.nextButton.textContent=t('Ещё');this.closeButton.textContent=t('Закрыть');
    this.talkButton.onclick=()=>{const id=this.conversations.snapshot().nearby;if(id)approach(id);};
    this.nextButton.onclick=()=>{this.conversations.next();this.render();};
    this.closeButton.onclick=()=>this.dismiss();
    actions.append(this.talkButton,this.nextButton,this.photoButton,this.closeButton);this.root.append(heading,this.line,actions);
    document.querySelector('.room-panel')!.append(this.root);
    document.addEventListener('keydown',this.escape);
    scene.events.once('shutdown',()=>{document.removeEventListener('keydown',this.escape);this.root.remove();});
  }
  setActive(active:boolean){if(!active)this.prepared=null;this.conversations.update({x:0,y:0},active,this.locations);this.render();}
  update(player:StreetVisitor,time:number,motion:boolean,overview:boolean,passers:readonly Point[],approaching:StreetResidentId|undefined,view:StreetView){
    const canTalk=canTalkToStreetResidents(player);
    this.prepared=canTalk?approaching??null:null;
    this.conversations.update(player,true,this.locations);
    const talkingId=this.conversations.snapshot().conversation;
    const frozen=[this.prepared,talkingId].filter((id):id is StreetResidentId=>Boolean(id));
    this.locations=this.patrols.advance(time-this.lastTime,{motion,frozen,passers});this.lastTime=time;
    this.conversations.update(player,true,this.locations);
    STREET_RESIDENTS.forEach((person,index)=>{
      const actor=this.actors[index],position=this.locations[index],mascot=person.id==='mascot';
      const talking=this.conversations.snapshot().conversation===person.id;
      const walking=advanceCharacterMotion(actor.motion,{mode:position.moving?'walk':'rest',distance:Math.hypot(position.x-actor.x,position.y-actor.y),time,normalSpeed:155});
      const canAct=motion&&!talking&&this.prepared!==person.id;
      let pose=streetResidentPose(person.id,position.workTime,canAct,talking);
      const routine=pose;
      if(position.moving)pose={action:'walk',progress:actor.motion.distance/77.5,frame:walking.frame,facing:position.facing};
      if(position.greeting)pose={action:'greet',progress:position.greetingProgress,frame:6};
      else if(mascot&&canAct&&!position.moving)pose={action:'pose',progress:pose.progress,frame:6};
      if(person.id==='tourist'&&(pose.action==='frame-photo'||pose.action==='take-photo'))pose.facing=position.facing;
      this.poses.set(person.id,pose);
      const p=view.point(position),visible=view.visible(position),depth=view.depth(position);
      const facing=view.facing(talking?'down':pose.facing??position.facing);
      // The painted mascot keeps its routine at a stop, where the code-drawn one only holds its photo pose.
      const clip=streetClip(person.id,mascot&&pose.action==='pose'?routine.action:pose.action,mascot?routine.progress:pose.progress);
      if(actor.painted)actor.sprite.setPosition(p.x,p.y).setDepth(depth).setFrame(npcFrame(STREET_NPC[person.id],clip,facing,motion?time:0)).setVisible(visible);
      else actor.sprite.setPosition(p.x,p.y).setDepth(depth).setFrame(mascot?position.moving?walking.frame:6:facing+'-'+(person.id==='tourist'?touristCameraFrame(pose):pose.frame)).setVisible(visible);
      actor.shadow.setPosition(p.x,p.y-1).setDepth(depth-1).setVisible(visible);
      actor.tool.setPosition(p.x,p.y).setDepth(depth+.1).setVisible(visible);
      const exposed=visible&&!view.occluded(position,mascot?50:30);
      actor.zone.setPosition(p.x,p.y-(mascot?53:40)).setDepth(depth+3).setVisible(exposed);
      if(actor.zone.input)actor.zone.input.enabled=exposed&&canTalk;
      actor.label.setPosition(p.x,p.y-(mascot?113:91)).setDepth(depth+2).setVisible(exposed&&!overview&&Math.hypot(player.x-position.x,player.y-position.y)<195);
      const reaction=this.reactions.get(person.id);
      if(reaction){const show=exposed&&!overview&&reaction.until>performance.now();reaction.text.setPosition(p.x,p.y-(mascot?131:109)).setDepth(depth+4).setVisible(show);}
      actor.greeting?.setPosition(p.x,p.y-131).setDepth(depth+3).setVisible(exposed&&!overview&&position.greeting&&Math.hypot(player.x-position.x,player.y-position.y)<500);
      pose={...pose,facing};
      actor.x=position.x;actor.y=position.y;
      actor.tool.clear();
      // The painted figures carry their own braid, shovel, cigarette and arms.
      if(!actor.painted){
        if(person.id==='doorman'){
          actor.tool.fillStyle(0xf6cf58).fillRect(-14,-71,28,2).fillCircle(8,-35,2);
          for(const y of [-32,-23])for(const x of [-5,5])actor.tool.fillCircle(x,y,1.3);
        }
        if(person.id==='janitor')drawResidentShovel(actor.tool,pose);
        if(person.id==='taxi-driver')drawTaxiHabit(actor.tool,pose);
        if(person.id==='mascot')drawMascotArms(actor.tool,pose);
      }
    });
    const worker=this.locations.find(p=>p.id==='janitor')!;
    if(motion&&!worker.moving)this.cleared.set(worker.stop,Math.max(this.cleared.get(worker.stop)??0,Math.min(1,worker.workTime/9000)));
    this.snow.clear();
    STREET_WORK_PATCHES.forEach((patch,index)=>{
      if(!view.visible(patch))return;
      const p=view.point(patch),cleared=this.cleared.get(index)??0;
      this.snow.fillStyle(0xf8fbff).fillEllipse(p.x,p.y,48-cleared*36,15-cleared*7).fillEllipse(p.x-10,p.y-4,22-cleared*16,10-cleared*5);
    });
    this.render();
  }
  /** A snowball that lands within reach of a resident gets one short spoken reaction. */
  snowLanded(point:Point){
    const index=this.locations.findIndex(p=>Math.hypot(p.x-point.x,p.y-36-point.y)<70);
    if(index<0)return;
    const id=this.locations[index].id,lines=STREET_SNOW_REACTIONS[id];
    let reaction=this.reactions.get(id);
    if(!reaction){
      reaction={text:this.scene.add.text(0,0,'',{fontFamily:'Arial',fontSize:'11px',color:'#5c3b25',backgroundColor:'#fff0c9',padding:{x:6,y:4}}).setOrigin(.5,1).setDepth(3001).setVisible(false),until:0,count:0};
      this.reactions.set(id,reaction);
    }
    reaction.text.setText(t(lines[reaction.count++%lines.length]));reaction.until=performance.now()+2600;
  }
  prepareApproach(id:StreetResidentId,player:StreetVisitor){
    if(!canTalkToStreetResidents(player)){
      this.prepared=null;this.conversations.update(player,true,this.locations);this.render();return null;
    }
    const point=this.patrols.approach(id,player);
    if(point){this.conversations.close();this.prepared=id;this.render();}
    return point;
  }
  interact(player:StreetVisitor,id?:StreetResidentId){
    this.conversations.update(player,true,this.locations);
    const target=id??this.conversations.snapshot().nearby;
    const accepted=target?this.conversations.talk(target):false;
    if(accepted)this.dismissed=null;this.render();return accepted;
  }
  private dismiss(){this.dismissed=this.conversations.snapshot().nearby;this.conversations.close();this.render();this.returnFocus();}
  private render(){
    const state=this.conversations.snapshot(),id=state.conversation??state.nearby;
    if(state.nearby!==this.dismissed)this.dismissed=null;
    const key=JSON.stringify([state,this.dismissed]);if(key===this.renderKey)return;this.renderKey=key;
    this.root.hidden=!state.active||!id||(!state.conversation&&id===this.dismissed);
    this.root.dataset.resident=id??'';this.root.dataset.speaking=String(Boolean(state.conversation));
    if(!id)return;
    const person=STREET_RESIDENTS.find(p=>p.id===id)!;
    this.name.textContent=t(person.name);this.role.textContent=t(person.role);
    this.line.hidden=!state.conversation;this.line.textContent=state.conversation?t(person.lines[state.line]):'';
    this.talkButton.hidden=Boolean(state.conversation);this.nextButton.hidden=!state.conversation;
    this.photoButton.hidden=!(state.conversation==='tourist');
  }
  get count(){return STREET_RESIDENTS.length;}
  get characterBounds(){return this.actors.map(({sprite})=>{const b=sprite.getBounds();return {x:sprite.x,y:sprite.y,depth:sprite.depth,visible:sprite.visible,left:b.left,right:b.right,top:b.top,bottom:b.bottom};});}
  get textureKeys(){return this.actors.map(actor=>actor.sprite.texture.key);}
  getState(){return {...this.conversations.snapshot(),approaching:this.prepared,people:this.locations.map((p,index)=>{
    const pose=this.poses.get(p.id)??{action:'idle' as const,progress:0,frame:6},frame=touristCameraFrame(pose),sprite=this.actors[index].sprite;
    return {...p,activity:pose.action,progress:pose.progress,...(p.id==='tourist'?{camera:{...touristFramePose(frame),frame,texture:sprite.texture.key,renderFrame:sprite.frame.name}}:{})};
  })};}
}
