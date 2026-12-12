import type { StreetResidentId } from './streetDetails';
import type { Facing } from '../shared/movement';

type Action='walk'|'idle'|'greet'|'clear-snow'|'tap-shovel'|'rest'|'look-around'|'coffee'|'smoke'|'check-watch'|'frame-photo'|'take-photo'|'review-photo'|'wave'|'pose'
  |'brush'|'stomp'|'rub'|'warm'|'phone'|'stretch'|'selfie'|'dance'|'highfive';
export type StreetResidentAction=Action;
type Beat=readonly [Action,number];
const routines:Record<StreetResidentId,readonly Beat[]>={
  // Between greetings the doorman brushes snow off his coat, stamps the cold out of his feet and rubs his hands.
  doorman:[['greet',1300],['idle',2600],['brush',2400],['idle',2200],['stomp',2200],['rub',2000]],
  janitor:[['clear-snow',5600],['tap-shovel',2600],['rest',4200],['clear-snow',4800],['warm',2600],['look-around',3400]],
  'taxi-driver':[['coffee',4000],['smoke',6000],['check-watch',2500],['idle',3500],['smoke',5000],['phone',3600],['look-around',3000],['stretch',2200]],
  // A selfie closes each 12-second stop; in the code-drawn fallback the camera is already back on its strap.
  tourist:[['frame-photo',3400],['take-photo',2000],['review-photo',4000],['look-around',1400],['selfie',2400]],
  mascot:[['wave',4200],['pose',3200],['dance',3000],['rest',3400],['highfive',1800],['greet',2200]],
};
export type StreetResidentPose={action:Action;progress:number;frame:number;facing?:Facing};

/** Sample the street clock directly, without independent timers or catch-up effects. */
export function streetResidentPose(id:StreetResidentId,time:number,motion:boolean,talking=false):StreetResidentPose {
  if(!motion||talking)return {action:'idle',progress:0,frame:6};
  const beats=routines[id],duration=beats.reduce((sum,beat)=>sum+beat[1],0);
  let phase=((Number.isFinite(time)?Math.max(0,time):0)+(id==='mascot'?700:0))%duration;
  for(const [action,length] of beats){
    if(phase>=length){phase-=length;continue;}
    const progress=phase/length;
    const frame=action==='coffee'?11+Math.min(5,Math.floor(progress*6)):action==='look-around'||action==='greet'?7:action==='rest'||action==='warm'?9:6;
    const facing:Facing|undefined=id==='tourist'?(action==='review-photo'||action==='selfie'?'down':action==='look-around'?'right':'up'):undefined;
    return {action,progress,frame,facing};
  }
  return {action:'idle',progress:0,frame:6};
}
