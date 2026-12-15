import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {PostgresDatabase} from '../server/database';
import {DemoWalletStore} from '../server/demoWallet';
import {prepareGame, verifyGameRound} from '../server/games/core';
import {casinoActionKey} from '../src/shared/casinoSessions';

const receipts = [
  ['royal-coins', {}, {symbols:[1,1,1]}, 12],
  ['royal-fruits', {}, {symbols:[3,3,3]}, 140],
  ['royal-wheel', {risk:'high'}, {segment:24}, 49],
  ['royal-limbo', {targetMultiplier:2}, {rolledMultiplier:3,won:true}, 2],
  ['royal-dice', {gameMode:'rollUnder',sliderValue:50}, {rolledValue:5,won:true}, 1.96],
  ['royal-keno', {picks:[2],risk:'classic'}, {drawnNumbers:[1,2,3,4,5,6,7,8,9,10],hits:[2]}, 3.96],
] as const;

async function fixture() {
  const db = new PostgresDatabase(':memory:');
  await db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('a'),('b')");
  const wallet = new DemoWalletStore(db, () => assert.fail('Unexpected draw'));
  await wallet.ready;
  await wallet.operate('a',{id:randomUUID(),kind:'deposit',amount:1000});
  return {db,wallet};
}

test('retired instant games can only verify and replay saved receipts',async()=>{
  const {db,wallet}=await fixture();
  try {
    const before = await wallet.snapshot('a');
    for (const [gameId,input,outcome,multiplier] of receipts) {
      const prepared = prepareGame(gameId,1,input);
      assert.throws(()=>prepared.play(1000n,()=>assert.fail('Unexpected draw')), /Retired game/);
      const gameRound={gameId,input,outcome,multiplier,rulesVersion:1,stakeUnits:'1000',payoutUnits:String(multiplier*1000)};
      assert(verifyGameRound(gameRound),gameId);
      assert(!verifyGameRound({...gameRound,payoutUnits:'0'}));
      assert(!verifyGameRound({...gameRound,outcome:{...outcome,extra:true}}));
      const op = {id:randomUUID(),kind:'play',gameId,input,rulesVersion:1,amount:10};
      await assert.rejects(wallet.operate('a',op), /Retired game/);
      const key = JSON.stringify(['play',10,gameId,1,input]);
      await db.prepare(`INSERT INTO demo_operations(account_id,operation_id,kind,amount,result,request_key,amount_units)
          VALUES ('a',?,'play',10,?,?,1000)`).run(op.id,JSON.stringify({gameRound}),key);
      assert.deepEqual((await wallet.operate('a',op)).gameRound,gameRound);
      await assert.rejects(wallet.operate('a',{...op,amount:50}),{status:409});
      await assert.rejects(wallet.operate('b',op));
    }
    await assert.rejects(wallet.operate('a',{id:randomUUID(),kind:'spin',amount:10}),/Retired game/);
    assert.deepEqual(await wallet.snapshot('a'),before);
  } finally {await db.close();}
});

test('completed Hi-Lo receipts remain account-bound, without creating new sessions or moves',async()=>{
  const {db,wallet}=await fixture();
  try {
    const op={id:randomUUID(),gameId:'github-hilo',action:'start',stakeUnits:'1000',settings:{}} as const;
    const saved={id:op.id,gameId:op.gameId,rulesVersion:1,state:'lost',stakeUnits:'1000',
      settings:{},choices:['higher'],cards:[{rank:6,suit:0},{rank:3,suit:0}]};
    const before=await wallet.snapshot('a');
    await assert.rejects(wallet.casino.operate('a',op),{status:410});
    await db.prepare("INSERT INTO demo_casino_sessions VALUES('a',?,'github-hilo','lost',?,0)").run(op.id,JSON.stringify(saved));
    await db.prepare("INSERT INTO demo_casino_requests VALUES('a',?,?,?,1)").run(op.id,casinoActionKey(op),op.id);
    assert.equal((await wallet.casino.operate('a',op)).session.state,'lost');
    assert.deepEqual((await wallet.casino.active('a')).sessions,[]);
    await assert.rejects(wallet.casino.operate('b',op),{status:410});
    await assert.rejects(wallet.casino.operate('a',{...op,stakeUnits:'5000'}),{status:409});
    await assert.rejects(wallet.casino.operate('a',{id:randomUUID(),gameId:op.gameId,sessionId:op.id,action:'cashout'}),{status:410});
    assert.deepEqual(await wallet.snapshot('a'),before);
  } finally {await db.close();}
});

test('retired random draws stay out of the server bundle', async()=>{
  const bundle=await build({entryPoints:['server/index.ts'],bundle:true,metafile:true,write:false,
    platform:'node',packages:'external',format:'esm',logLevel:'silent'});
  for(const name of ['coins','fruits','wheel']) assert(!(`server/games/${name}.ts` in bundle.metafile.inputs));
  assert('server/games/roulette.ts' in bundle.metafile.inputs);
  assert('server/games/originals.ts' in bundle.metafile.inputs);
});

test('an upgrade must stop before dropping support for an outstanding session or reserve',async()=>{
  const {db,wallet}=await fixture();
  try {
    const {DemoCasinoStore}=await import('../server/demoCasino');
    const {DemoMinesStore}=await import('../server/demoMines');
    const {DemoFlightStore}=await import('../server/demoFlight');
    const snapshot=(id:string)=>wallet.snapshot(id);
    await db.prepare(`INSERT INTO demo_casino_sessions VALUES ('a',?,'github-hilo','active','{}',0)`).run(randomUUID());
    await db.prepare(`INSERT INTO demo_mines_sessions(id,account_id,state,amount,mine_count,mine_cells,revealed,payout_units,reserved_units,created_at)
      VALUES (?,'a','active',10,1,'[0]','[]',0,1000,1)`).run(randomUUID());
    await db.prepare(`INSERT INTO demo_flight_sessions(id,account_id,state,amount,auto_cashout_cents,started_at,crash_cents,reserved_units)
      VALUES (?,'b','active',10,200,1000,250,1000)`).run(randomUUID());
    await assert.rejects(new DemoMinesStore(db,snapshot).ready,/Unsettled mines/);
    await assert.rejects(new DemoFlightStore(db,snapshot).ready,/Unsettled flight/);
    await assert.rejects(new DemoCasinoStore(db,snapshot).ready,/Unsettled Hi-Lo/);
    assert.equal(await wallet.mines.reservedUnits('a'),1000);
    assert.equal(await wallet.flight.reservedUnits('b'),1000);
  } finally {await db.close();}
});

test('other archived sessions can finish once, only for the owner, with no second stake',async()=>{
  const {db,wallet}=await fixture();
  try {
    const {saveDemoUnits,recordDemoUnits,demoReservedUnits}=await import('../server/demoWalletAmounts');
    const {expansionMax}=await import('../server/demoExpansion');
    for (const gameId of ['variant-dice-streak','studio-dune-hopper'] as const) {
      const sessionId=randomUUID(), variant=gameId==='variant-dice-streak';
      const settings=variant?{variant:{}}:{studio:{}};
      const engine=variant?{kind:'dice-streak',dice:[1,1,1,1,1],history:[]}:
        {kind:'studio-risk',dice:[1,1,1,1,1],history:[],ended:false};
      const move=variant?'roll':'studio-advance';
      const action={move,label:'Продолжить',cost:0,...(variant?{minPicks:1,maxPicks:1}:{})};
      const field={kind:variant?'dice-streak':'crash',history:[],steps:0,maxSteps:5,multiplier:0,cashoutUnits:'0'};
      const saved={id:sessionId,gameId,rulesVersion:1,state:'active',stakeUnits:'1000',spentUnits:'1000',returnedUnits:'0',
        createdAt:1,settings,engine,view:{player:[],dealer:[],community:[],actions:[action],ended:false,
          message:'',phase:1,[variant?'variant':'studio']:field}};
      await assert.rejects(wallet.expansion.operate('a',{id:randomUUID(),action:'start',gameId,settings,stakeUnits:'1000'}),{status:409});
      const balance=Math.round((await wallet.snapshot('a')).balance*100)-1000;
      await db.transaction(async()=>{
        await db.prepare('INSERT INTO demo_casino_sessions VALUES(?,?,?,?,?,?)')
          .run('a',sessionId,gameId,'active',JSON.stringify(saved),1000*expansionMax(gameId,1,settings));
        await saveDemoUnits(db,'a',balance);
        await recordDemoUnits(db,'a',sessionId,'bet',-1000,balance,gameId);
      },{lockKey:'account:a'});
      const reopened=new DemoWalletStore(db,()=>assert.fail('Cannot redraw the session'));
      await reopened.ready;
      assert((await reopened.expansion.active('a')).sessions.some(s=>s.id===sessionId && s.state==='active'));
      const op={id:randomUUID(),action:'move',gameId,sessionId,move,...(variant?{picks:[2]}:{})};
      await assert.rejects(reopened.expansion.operate('b',op),{status:404});
      const result=await reopened.expansion.operate('a',op);
      assert.equal(result.session.state,'settled');
      assert.equal(result.session.spentUnits,'1000');
      assert.equal(await demoReservedUnits(db,'a'),0);
      const replay=await reopened.expansion.operate('a',op);
      assert(replay.replayed);
      assert.deepEqual(replay.wallet,result.wallet);
      assert.equal(result.wallet.entries.filter(entry=>entry.kind==='bet' && entry.operationId===sessionId).length,1);
    }
  } finally {await db.close();}
});
