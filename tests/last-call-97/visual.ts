import {GameHostV1,GAME_HOST_KEY} from '../../src/modules/GameHostContract';
import * as reactions from '../../src/ui/gameReactions';
import {mount,gameId} from '../../games/last-call-97/entry';
import {DRIVE} from '../../src/shared/lastCall97';
// Fixed presentation script. Never loaded by the game module or the wallet.
const boards=[[6,0,6,1,6,2,1,3,4,0,5,4,1,2,3],[0,5,0,2,1,3,2,1,4,3,1,2,0,2,4],[1,5,3,2,0,0,2,1,5,4,4,3,2,0,1],[1,5,1,0,4,3,2,1,5,2,4,0,3,1,2]];
let step=0, id='', stake='10';const wallet=Object.assign(new EventTarget(),{accountId:'fixture',wallet:{balance:50},hasExternalBusy:()=>false});
const client=Object.assign(new EventTarget(),{accountId:'fixture',wallet:wallet.wallet,sessions:[] as object[],pending:undefined as undefined|Record<string,unknown>,refresh:async()=>{},async act(action:Record<string,unknown>){
 if(action.action==='start'){step=0;id=crypto.randomUUID();stake=String(action.stakeUnits);}
 client.pending={...action,id:action.action==='start'?id:crypto.randomUUID()};await Promise.resolve();step++;
 client.sessions=[{id,gameId,rulesVersion:1,stakeUnits:stake,spentUnits:stake,returnedUnits:step===4?'56':'0',state:step===4?'settled':'active',view:{actions:step===4?[]:[{move:DRIVE,label:'Перегон',cost:0}],lastCall:{version:1,boards:boards.slice(0,step)}}}];client.pending=undefined;client.dispatchEvent(new Event('change'));
}});
Object.assign(globalThis,{[GAME_HOST_KEY]:{apiVersion:1,manualStakes:1,royalStakeLimit:1,expansionClient:client,demoWallet:wallet,i18n:{language:'ru'},walletCoins:String,gameAudio:{},reactions} as unknown as GameHostV1});mount(document.querySelector('main')!);
