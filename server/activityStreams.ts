import type { ChessState, TableUpdate } from '../src/shared/activities';
import { ActivityChanges } from './activityChanges';
import type { ChessGame } from './chessGame';
import type { TableGame } from './tableGames';

/** Runs one hockey or pool table and paces its updates. */
export class TableStream {
  private changes;
  private elapsed=0;
  private pending=false;
  constructor(readonly game:TableGame){this.changes=new ActivityChanges(game.state);}
  take():TableUpdate|undefined{
    const changes=this.changes.take(this.game.state);
    return Object.keys(changes).length?{...changes,id:this.game.state.id}:undefined;
  }
  tick(dt:number,ready:boolean):TableUpdate|undefined{
    // Keep the final frame pending even if the game finishes before the next send.
    this.pending ||= this.game.state.phase==='playing';
    if(ready)this.game.tick(dt);
    this.elapsed+=dt;
    const interval=this.game.state.id==='hockey'?1/30:1/20;
    if(!this.pending||this.elapsed+1e-9<interval)return;
    this.elapsed=Math.max(0,(this.elapsed+1e-9)%interval-1e-9);this.pending=false;
    return this.take();
  }
}
/** Runs one chess board. Moves are sent at once, clock corrections once a second. */
export class ChessStream {
  private changes:ActivityChanges<ChessState>;
  private revision:number;
  private elapsed=0;
  constructor(readonly game:ChessGame){this.changes=new ActivityChanges(game.state);this.revision=game.state.revision;}
  take(clockDue=false):Partial<ChessState>|undefined{
    const state=this.game.state;
    const changes=this.changes.take(state,(Object.keys(state) as (keyof ChessState)[]).filter(key=>key!=='clock'));
    if(clockDue||Object.keys(changes).length){Object.assign(changes,this.changes.take(state,['clock']));this.elapsed=0;}
    this.revision=state.revision;
    return Object.keys(changes).length?changes:undefined;
  }
  tick(dt:number,ready:boolean):Partial<ChessState>|undefined{
    const running=this.game.state.clock.running;
    this.game.tick(!ready);
    this.elapsed+=dt;
    const clockDue=running!==this.game.state.clock.running||this.elapsed+1e-9>=1;
    return this.game.state.revision!==this.revision||clockDue?this.take(clockDue):undefined;
  }
}
