import assert from 'node:assert/strict';
import {startCaramel,moveCaramel} from '../../server/games/caramelCarnival.ts';
import {startConvoy,moveConvoy} from '../../server/games/lastConvoy.ts';
import {startNitro,moveNitro} from '../../server/games/nitroRun.ts';
import {startAfter,moveAfter} from '../../server/games/afterglow.ts';
import {startLuelonSlotGame,moveLuelonSlotGame} from '../../server/games/luelonSlots.ts';
import {startDracona,moveDracona} from '../../server/games/dracona.ts';
import {startNeopolis,moveNeopolis} from '../../server/games/neopolis.ts';
import {startForestHeart,moveForestHeart} from '../../server/games/forestHeart.ts';
import {forestHeartBestRotation} from '../../src/shared/forestHeartMath.ts';
import {startTempleCascade,moveTempleCascade} from '../../server/games/floodedTempleCascade.ts';
import {startCaribbean,moveCaribbean} from '../../server/games/caribbeanTreasures.ts';
import {startJackie,moveJackie} from '../../server/games/jackieChan.ts';
import {startPenalty,movePenalty} from '../../server/games/crLeo.ts';
import {startFlagBattle} from '../../server/games/flagBattle.ts';
import {flagPayout,flagViewMode} from '../../src/shared/flagBattle.ts';
import {prepareGame} from '../../server/games/core.ts';
import {startStarSpin,moveStarSpin} from '../../src/shared/wildNudgeStakes.ts';
import {expansionExactAward,coreExactAward,makeRoundPrecision} from '../../src/shared/roundPrecision.ts';
import {cascadeRandom} from './rtp-temple-cascade-model.mjs';
import { startDragonPath, moveDragonPath } from '../../server/games/dragonPath.ts';
import { DRAGON_PATH_CHOOSE_REWARD, DRAGON_PATH_FREE_SPIN, DRAGON_PATH_GAME, validDragonPathReward } from '../../src/shared/dragonPathProtocol.ts';
import { startHeatwave, moveHeatwave } from '../../server/games/heatwave.ts';
import { HEATWAVE_GAME, HW_MOVE_CONTINUE, HW_MOVE_CREW, HW_MOVE_LEAVE } from '../../src/shared/heatwaveRound.ts';
import { startMiraBar } from '../../server/games/miraBar.ts';
import { MIRA_BAR_GAME, MB_RULES_VERSION, readMiraBar } from '../../src/shared/miraBarRound.ts';
import { startDeadOrGold, moveDeadOrGold } from '../../server/games/deadOrGold.ts';
import { DEAD_OR_GOLD_GAME, DG_SHOOT, DG_RULES_VERSION } from '../../src/shared/deadOrGoldRound.ts';
import { startThunder } from '../../server/games/thunderHall.ts';
import { THUNDER_GAME } from '../../src/shared/thunderHallRound.ts';
// HEATWAVE choices are mode:crew:strategy, for example "heist:3:continue".
export const heatwaveChoice=choice=>{const m=/^(normal|hot|heist|bank):([0-5]):(leave|continue)$/.exec(choice);assert(m,'Invalid HEATWAVE choice '+choice);return {mode:m[1],crew:Number(m[2]),strategy:m[3]};};

export function settingsFor(game,choice){
 if(game===MIRA_BAR_GAME){assert.equal(choice,'normal');return {};}
 if(game===DEAD_OR_GOLD_GAME){assert(['normal','buy'].includes(choice));return {deadOrGold:{mode:choice}};}
 if(game===THUNDER_GAME){assert(['normal','double','buy'].includes(choice),'Invalid Thunder Hall choice '+choice);return {thunderHall:{mode:choice}};}
 if(game===HEATWAVE_GAME)return {heatwave:{mode:heatwaveChoice(choice).mode}};
 if(game==='studio-wild-nudge')return {wildNudge:{mode:'normal'}};
 if(game==='studio-caramel-carnival')return {caramel:{mode:choice}};
 if(game==='studio-last-convoy')return {convoy:{mode:'normal'}};
 if(game==='studio-nitro-run'||game==='studio-meme-overload')return {nitro:{mode:'normal'}};
 if(game==='studio-afterglow')return {afterglow:{mode:'normal'}};
 if(game==='studio-cosmic-escape'||game==='studio-velvet-reign')return {luelon:{mode:choice}};
 if(game==='studio-dracona')return {dracona:{mode:'normal'}};
 if(game==='studio-neopolis')return {neopolis:{hero:choice}};
 if(game==='studio-forest-heart')return {forestHeart:{mode:'normal'}};
 if(game==='studio-flooded-temple')return {temple:{mode:'cascades'}};
 if(game==='flag-battle')return {flags:{country:'RU',mode:choice}};
 if(game==='original-cr-vs-leo')return {penalty:{hero:'cr',risk:'safe'}};
 if(game==='original-jackie-chan')return {jackie:{risk:'safe',costume:'master',location:'restaurant'}};
 if(game==='studio-caribbean-treasures'){const m=/^lines-(1|5|10|20)-(normal|buy)-(raid|flagship)$/.exec(choice);assert(m);return {caribbean:{lines:Number(m[1]),mode:m[2]==='normal'?'normal':'buy-'+m[3],stakeBasis:'total'}};}
 return {};
}
// rulesVersion selects an older accepted version of a game that keeps one (only «Бар Миры» uses it); new rounds use the current rules.
export function runtimeRound(game,choice,stakeUnits,seed,rulesVersion){
 const rng=cascadeRandom(seed),tape=[];const draw=max=>{const value=rng(max);tape.push([max,value]);return value;};
 const settings=settingsFor(game,choice);let result,key,move;
 if(game===DEAD_OR_GOLD_GAME){
  assert(rulesVersion===undefined||rulesVersion===DG_RULES_VERSION);
  const started=startDeadOrGold(settings,stakeUnits,draw);
  let current=started.result;
  const closed=Array.from({length:12},(_,i)=>i);
  while(!current.ended){
   const index=closed.splice((seed+current.bank+current.revision)%closed.length,1)[0];
   current=moveDeadOrGold(current.round,started.engine,current.revision,DG_SHOOT,[index]);
  }
  const {round,baseCreditUnits:base}=current;
  assert.equal(BigInt(round.priceUnits),BigInt(stakeUnits)*(choice==='buy'?100n:1n));
  const exact=expansionExactAward({gameId:game,stakeUnits,returnedUnits:base,view:{deadOrGold:{round}}});
  const coin=cascadeRandom(seed+710107),precision=makeRoundPrecision(exact,base,coin);
  return {exact,base,precision,tape,spins:1+round.shots.length,view:{priceUnits:round.priceUnits,round},settings};
 }
 if(game===THUNDER_GAME){
  // The whole round, every free spin included, settles at its start.
  const result=startThunder(settings,stakeUnits,draw);assert(result.ended);
  const base=result.baseCreditUnits,exact=expansionExactAward({gameId:game,stakeUnits,returnedUnits:base,view:{thunderHall:{round:result.round}}});
  const coin=cascadeRandom(seed+710107),precision=makeRoundPrecision(exact,base,max=>Math.floor(coin(4294967296)/4294967296*max));
  return {exact,base,precision,tape,spins:result.play.spins.length,view:{priceUnits:result.round.priceUnits,round:result.round},settings};
 }
 // «Бар Миры»: one start plays the base spin and the whole bonus; the record is the draw tape.
 // An older rules version replays its accepted records with the same pure rules the server validates and settles them with.
 if(game===MIRA_BAR_GAME){
  const current=rulesVersion===undefined||rulesVersion===MB_RULES_VERSION;
  if(!current)assert.deepEqual(settings,{});
  const result=current?startMiraBar(settings,stakeUnits,draw):readMiraBar({version:rulesVersion,stakeUnits,draws:[]},draw);assert(result.ended);
  assert.equal(result.round.version,current?MB_RULES_VERSION:rulesVersion);
  const base=result.baseCreditUnits,exact=expansionExactAward({gameId:game,stakeUnits,returnedUnits:base,view:{miraBar:{round:result.round}}});
  const coin=cascadeRandom(seed+710107),precision=makeRoundPrecision(exact,base,max=>Math.floor(coin(4294967296)/4294967296*max));
  return {exact,base,precision,tape,spins:1+(result.play.bonus?.spinsPlayed??0),view:{round:result.round},settings};
 }
 if(game===HEATWAVE_GAME){
  const {crew,strategy}=heatwaveChoice(choice);
  let result=startHeatwave(settings,stakeUnits,draw),steps=0;
  while(!result.ended){
   assert(steps++<16,'Finite HEATWAVE round');
   result=result.phase==='crew'?moveHeatwave(result.round,result.revision,HW_MOVE_CREW,[crew],draw)
    :moveHeatwave(result.round,result.revision,strategy==='leave'?HW_MOVE_LEAVE:HW_MOVE_CONTINUE,undefined,draw);
  }
  const base=result.baseCreditUnits,exact=expansionExactAward({gameId:game,stakeUnits,returnedUnits:base,view:{heatwave:{round:result.round}}});
  const coin=cascadeRandom(seed+710107),precision=makeRoundPrecision(exact,base,max=>Math.floor(coin(4294967296)/4294967296*max));
  return {exact,base,precision,tape,spins:1+result.respins.length,view:{priceUnits:result.round.priceUnits,round:result.round},settings};
 }
 if(game===DRAGON_PATH_GAME){
  const reward=Number(choice);
  assert(validDragonPathReward(reward));
  let result=startDragonPath(stakeUnits,draw);
  if(!result.ended){
   result=moveDragonPath(result.round,result.round.revision,DRAGON_PATH_FREE_SPIN,undefined,draw);
   result=moveDragonPath(result.round,result.round.revision,DRAGON_PATH_CHOOSE_REWARD,[reward],draw);
  }
  assert(result.ended);
  const base=result.baseCreditUnits,exact=expansionExactAward({gameId:game,stakeUnits,returnedUnits:base,view:{dragonPath:{round:result.round}}});
  const coin=cascadeRandom(seed+710107),precision=makeRoundPrecision(exact,base,max=>Math.floor(coin(4294967296)/4294967296*max));
  return {exact,base,precision,tape,spins:result.round.free?2:1,view:result.round,settings};
 }
 if(game==='royal-plinko'||game==='royal-roulette'){
  const [rows,risk]=choice.split(':'),input=game==='royal-plinko'?{rows:Number(rows),risk}:{bet:'number',number:7};
  const round=prepareGame(game,1,input).play(BigInt(stakeUnits),draw),a=coreExactAward(round),precision=makeRoundPrecision(a,round.payoutUnits,max=>Math.floor((cascadeRandom(seed+710107)(4294967296)/4294967296)*max));
  return {exact:a,base:round.payoutUnits,precision,tape,spins:1,round,settings};
 }
 if(game==='studio-wild-nudge'){result=startStarSpin(settings,stakeUnits,draw);key='wildNudge';move=r=>moveStarSpin(r.view,stakeUnits,r.view.revision,'wild-nudge-spin',draw);}
 else if(game==='studio-caramel-carnival'){result=startCaramel(settings,stakeUnits,draw);key='caramel';move=r=>moveCaramel(r.view,stakeUnits,r.view.revision,draw);}
 else if(game==='studio-last-convoy'){result=startConvoy(settings,stakeUnits,draw);key='convoy';move=r=>moveConvoy(r.view,stakeUnits,r.view.revision,draw);}
 else if(game==='studio-nitro-run'||game==='studio-meme-overload'){result=startNitro(settings,stakeUnits,draw);key='nitro';move=r=>moveNitro(r.view,stakeUnits,r.view.revision,draw);}
 else if(game==='studio-afterglow'){result=startAfter(settings,stakeUnits,0,draw);key='afterglow';move=r=>moveAfter(r.view,stakeUnits,r.view.revision,draw);}
 else if(game==='studio-cosmic-escape'||game==='studio-velvet-reign'){result=startLuelonSlotGame(game,settings,stakeUnits,draw);key='luelon';move=r=>moveLuelonSlotGame(r.luelon,stakeUnits,r.luelon.revision,'luelon-spin',undefined,draw);}
 else if(game==='studio-dracona'){result=startDracona(settings,stakeUnits,draw);key='dracona';move=r=>moveDracona(r.view,stakeUnits,r.view.revision,draw);}
 else if(game==='studio-neopolis'){result=startNeopolis(settings,stakeUnits,undefined,draw);key='neopolis';move=r=>moveNeopolis(r.view,stakeUnits,r.view.revision,draw);}
 else if(game==='studio-forest-heart'){
  result=startForestHeart(settings,stakeUnits,draw);key='forestHeart';move=r=>{const v=r.view;let action='forest-spin';if(v.stage==='choice'){const best=choice==='optimal'?forestHeartBestRotation(v.base.bits).rotation:choice.startsWith('rotate-')?Number(choice.slice(7)):null;action=best===null?'forest-pass':'forest-turn-'+best;}return moveForestHeart(v,stakeUnits,v.revision,action,draw);};
 }else if(game==='studio-flooded-temple'){result=startTempleCascade(settings,stakeUnits,draw);key='templeCascade';move=r=>moveTempleCascade(r.view,stakeUnits,r.view.revision,'temple-cascade',draw);}
 else if(game==='studio-caribbean-treasures'){result=startCaribbean(settings.caribbean,stakeUnits,draw);key='caribbean';move=r=>moveCaribbean(r.view,r.view.revision,r.view.phase==='choice'?(choice.endsWith('-raid')?'choose-raid':'choose-flagship'):'spin',draw);}
 else if(game==='flag-battle'){
  const f=startFlagBattle(settings,stakeUnits,draw),base=f.order.at(-1)===f.country?flagPayout(stakeUnits,flagViewMode(f)):'0';result={view:f,ended:true,credit:Number(base)};key='flags';
 }else if(game==='original-cr-vs-leo'){
  const v=startPenalty(settings,stakeUnits,draw);result={view:v,ended:v.status!=='playing',credit:Number(v.availableUnits)};key='penalty';move=r=>{const v=movePenalty(r.view,stakeUnits,'cashout',r.view.revision,draw);return {view:v,ended:true,credit:Number(v.availableUnits)};};
 }else if(game==='original-jackie-chan'){
  const v=startJackie(settings,stakeUnits,0,draw);result={view:v,ended:v.combat.status!=='playing',credit:Number(v.combat.availableUnits)};key='jackie';move=r=>{const v=moveJackie(r.view,stakeUnits,'cashout',r.view.combat.revision,draw);return {view:v,ended:true,credit:Number(v.combat.availableUnits)};};
 }else if(game==='github-crash'){
  const multiplier=1.23,base=String(BigInt(stakeUnits)*123n/100n),s={gameId:game,stakeUnits,returnedUnits:base,multiplier,view:{}};
  const exact=expansionExactAward(s),coin=cascadeRandom(seed+710107);return {exact,base,precision:makeRoundPrecision(exact,base,max=>Math.floor(coin(4294967296)/4294967296*max)),tape,spins:1,settings};
 }else throw Error('Unsupported runtime '+game);
 let continuations=0;
 while(!result.ended){assert(continuations++<10000,'Finite paid round replay');result=move(result);}
 const v=result.luelon??result.view,base=String(result.creditUnits??result.credit??v.totalPayoutUnits),session={gameId:game,stakeUnits,returnedUnits:base,view:{[key]:v}};
 const exact=expansionExactAward(session),coin=cascadeRandom(seed+710107),precision=makeRoundPrecision(exact,base,max=>Math.floor(coin(4294967296)/4294967296*max));
 return {exact,base,precision,tape,spins:continuations+1,view:v,settings};
}
