import { NilePlayError } from '../finance/nile-play-error';
import type { PvpStore } from './store';
import { VIRTUAL_PVP_SCOPE } from '../../src/shared/pvp';

/** Private in-process transport. Only authenticated room code can adjudicate a game. */
export function virtualPvpCommand(store:PvpStore,/** Takes the actions of the players in place of the store, on both balances, and drops offers made on another one (server/cash/duels.ts). */duels?:Pick<PvpStore,'command'>&{dropChanged(roomId:string):Promise<void>}){
  return async(accountId:string,action:string,v:any):Promise<{status:number;value:any}>=>{
    try{
      if(action==='pvp-command'){
        if(!v||v.request?.walletScope!==VIRTUAL_PVP_SCOPE)throw new NilePlayError('Обнови страницу, чтобы использовать общий игровой баланс.',409);
        return {status:200,value:await (duels??store).command({accountId,name:v.name,roomId:v.roomId},v.request,undefined,v.tables)};
      }
      if(action==='pvp-sync'){
        await duels?.dropChanged(v.roomId);
        return {status:200,value:{snapshots:await store.syncRoom(v.roomId,v.people,undefined,{changedOnly:true,refresh:v.refresh===true}),matches:await store.roomMatches(v.roomId)}};
      }
      if(action==='pvp-result'){
        if(!v||!['win','draw','server'].includes(v.reason))throw new NilePlayError('invalid_pvp_request',400);
        await store.adjudicate(v.roomId,v.matchId,v.winnerId,v.reason);return {status:200,value:{ok:true}};
      }
      throw new NilePlayError('invalid_pvp_request',400);
    }catch(error){return {status:error instanceof NilePlayError?error.status:503,value:{code:error instanceof NilePlayError?error.code:'play_unavailable'}};}
  };
}
