import type {SlotActionsV1, SlotFeedback, SlotPresentationActions} from '../../templates/slot-primitive/src/actions';
import type {LastCallRound} from '../../src/shared/lastCall97';

type Feedback = SlotFeedback<LastCallRound>;
type Effects = SlotPresentationActions<LastCallRound>;

/** Only live command confirmations arrive here. Refresh and recover do not emit feedback. */
export function lastCallEffects(showRoute: NonNullable<Effects['bet']>, present: (event:Feedback)=>void):Effects {
  return {bet:showRoute, free:showRoute, loss:present, partial:present, return:present, win:present, bigwin:present};
}

export function bindLastCallFeedback(commands: Pick<SlotActionsV1<LastCallRound>,'subscribeFeedback'>, effects:Effects, current:()=>{id:string;revision:number}|null){
  let off:(()=>void)|undefined, controller:AbortController|undefined;
  function cancel(){controller?.abort();controller=undefined;}
  function resume(){off??=commands.subscribeFeedback(event=>{
    const round=current();
    if(!round||event.round.id!==round.id||event.round.revision!==round.revision)return;
    if(event.type==='bet'||event.type==='free')cancel();
    controller??=new AbortController();
    return effects[event.type]?.(event,controller.signal);
  });}
  function pause(){off?.();off=undefined;cancel();}
  return {resume,pause,cancel};
}
