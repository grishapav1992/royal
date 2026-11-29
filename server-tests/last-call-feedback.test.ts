import assert from 'node:assert/strict';
import test from 'node:test';
import {createSlotActions} from '../templates/slot-primitive/src/actions';
import type {SlotServicesV1,SlotRound} from '../templates/slot-primitive/src/index';
import {bindLastCallFeedback,lastCallEffects} from '../games/last-call-97/reactions';
import type {LastCallRound} from '../src/shared/lastCall97';

test('реакции только на текущий подтверждённый ход, без повтора и восстановления',async()=>{
 let round:SlotRound<LastCallRound>={id:'a',revision:1,rulesVersion:1,stakeCents:'10',spentCents:'10',returnedCents:'0',state:'settled',view:{version:1,boards:[]}};
 const calls:string[]=[];let signal:AbortSignal|undefined,current='a';
 const services={spin:async()=>round,playFree:async()=>round,recover:async()=>{},refresh:async()=>{}} as SlotServicesV1<LastCallRound>;
 const cmd=createSlotActions(services,{bigWinMultiplier:20});
 const fx=bindLastCallFeedback(cmd,lastCallEffects((e,s)=>{calls.push(e.type);signal=s;},e=>{calls.push(e.type);}),()=>({id:current,revision:round.revision}));
 fx.resume();fx.resume();
 for(const [returnedCents,expected] of [['0','loss'],['1','partial'],['10','return'],['199','win'],['200','bigwin']]){round={...round,returnedCents};await cmd.bet('.10');assert.deepEqual(calls.splice(0),['bet',expected]);}
 round={...round,state:'active'};await cmd.playFree(round,'drive');assert.deepEqual(calls.splice(0),['free']);
 fx.pause();assert(signal?.aborted);await cmd.bet('.10');fx.resume();await cmd.refresh();await cmd.recover();current='b';await cmd.bet('.10');assert.deepEqual(calls,[]);fx.pause();
});
