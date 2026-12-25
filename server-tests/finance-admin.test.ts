import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID,createECDH } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { AccountStore,cookieToken,accounts } from '../server/accounts';
import { PostgresDatabase } from '../server/database';
import { CryptoStore,type CasinoReserve } from '../server/crypto/store';
import { CryptoError } from '../server/crypto/config';
import { createPaymentApp } from '../server/payments/app';
import { PaymentOutbox } from '../server/payments/outbox';
import { PaymentClient } from '../server/payments/client';
import { installPaymentCredits } from '../server/payments/credits';
import { paymentFinanceReport } from '../server/admin/paymentFinance';
import { financeFilters } from '../server/admin/validation';
import { installFinanceAdmin } from '../server/admin/routes';
import {AdminConfirmation} from '../server/admin/confirmation';
import { playTestSetup } from './finance/helpers/nile-play-fixture';
import { MainnetLedger } from '../server/finance/mainnet-ledger';
import { MAINNET_GENESIS,MAINNET_USDT_TOKEN } from '../server/finance/mainnet-config';
import { nileBase58,nileHex,nilePublicKeyAddress } from '../server/finance/nile-address';
import { createNilePlayServer } from '../server/finance/nile-play-service';
import { pvpFixture } from './finance/helpers/nile-pvp-fixture';
import { NileGameRuntime } from '../server/finance/nile-game-runtime';
import { chainStatusDisabled } from '../src/shared/chainGatewayAdmin';

const listen=async(app:express.Application)=>{
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
  return{url:'http://127.0.0.1:'+(server.address() as any).port,close:()=>new Promise<void>((r,j)=>server.close(e=>e?j(e):r()))};
};
/** The casino wallet of the own gateway with this much in it (server/chain-gateway/reserve.ts). */
const reserve=(units:bigint):CasinoReserve=>({wallets:async()=>units,shown:async()=>({units,at:1}),recorded:async()=>({units:0n,waiting:0n}),test:false});

/** The cabinet as on production: money actions wait for the code of a letter. The code itself is checked in auth-codes.test.ts. */
const asking=(store:AccountStore)=>new AdminConfirmation(store,undefined,false);
const confirmed=async(store:AccountStore,{token}:{token:string})=>{await store.confirmAdmin((await store.session(token))!.hash);};
const unconfirmed=async(response:Response)=>{assert.equal(response.status,403);assert.equal((await response.json()).code,'confirm_required');};

test('filters reject injection, unsafe amounts, unknown fields and reversed periods',()=>{
  for(const value of [{game:"x' OR true --"},{page:-1},{size:10000},{playerIds:['alice']},{from:4,to:2},{minUnits:'1e9'},{mode:'demo'},{password:'secret'}])
    assert.throws(()=>financeFilters(value));
  assert.deepEqual(financeFilters({playerIds:[],from:0,to:100}),{page:1,size:25,from:0,to:100,playerIds:[]});
});

test('real adjustments conserve backing, reject overdraft, replay once and reach the signed credit outbox',async()=>{
  const db=new PostgresDatabase(':memory:'),actor=randomUUID(),id=randomUUID(),requestSecret='a'.repeat(64),eventSecret='b'.repeat(64);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');await db.prepare('INSERT INTO accounts VALUES(?)').run(id);
  const outbox=new PaymentOutbox(db,'http://unused/internal/payments/events',eventSecret);
  const store=new CryptoStore(db,outbox.ready,undefined,v=>outbox.record(v),true);store.reserve=reserve(100000000n);
  await store.ready;const allow=new Set([actor]),op={id:randomUUID(),actorId:actor,playerId:id,deltaUnits:'25000000',reason:'Проверка начисления из резерва'};
  try{
    await Promise.all([store.adminAdjust(op,allow),store.adminAdjust(op,allow)]);
    assert.equal((await store.snapshot(id) as any).balanceUnits,'25000000');
    assert.equal((await db.prepare('SELECT count(*)::int AS n FROM crypto_ledger').get())!.n,1);
    assert.equal((await db.prepare('SELECT count(*)::int AS n FROM payment_outbox').get())!.n,1);
    const event=JSON.parse((await db.prepare('SELECT body FROM payment_outbox').get())!.body);
    assert.equal(event.kind,'adjustment');assert.equal(event.available_delta_units,'25000000');assert.equal(event.deposit_amount,'0');
    await assert.rejects(()=>store.adminAdjust({...op,deltaUnits:'1'},allow),/номер действия/);
    await assert.rejects(()=>store.adminAdjust({...op,id:randomUUID(),deltaUnits:'100000000'},allow),/резерва/);
    await assert.rejects(()=>store.adminAdjust({...op,id:randomUUID(),deltaUnits:'-26000000'},allow),/Недостаточно/);
    await assert.rejects(()=>store.adminAdjust({...op,id:randomUUID()},new Set()),/закрыт/);
    await store.adminAdjust({...op,id:randomUUID(),deltaUnits:'-5000000'},allow);
    assert.equal((await store.snapshot(id) as any).balanceUnits,'20000000');assert.equal((await store.audit()).ok,true);
    await assert.rejects(()=>db.exec('DELETE FROM finance_adjustments'),/immutable/);
    // Money that moved into the games is still owed to the player: 20 of the 100 are not free.
    await store.moveToGames(()=>true);assert.equal((await store.snapshot(id) as any).balanceUnits,'0');
    await assert.rejects(()=>store.adminAdjust({...op,id:randomUUID(),deltaUnits:'81000000'},allow),/Выигрыши игроков/);const cover={gamesWonUnits:0n};
    await assert.rejects(()=>store.adminAdjust({...op,id:randomUUID(),deltaUnits:'81000000'},allow,0n,cover),/свободно 80,00/);
    const back=randomUUID();await store.adminAdjust({...op,id:back,deltaUnits:'80000000'},allow,0n,cover);await store.adminAdjust({...op,id:randomUUID(),deltaUnits:'-80000000'},allow);
    await store.chainPayoutLedger(ledger=>ledger.fromGames(id,randomUUID(),20000000n));
    const report=await paymentFinanceReport(store,{});assert.equal(report.totals.deposits,'0');assert.equal(report.totals.adjustments,'20000000');
    assert.equal(report.balances.house,'80000000');assert.equal(report.wallets[id].available,'20000000');
    assert(!JSON.stringify(report).includes('apiKey'));
  }finally{await db.close();}
});

test('Nile adjustments keep the sealed journal auditable and tests never appear as real money',async()=>{
  const c=await playTestSetup(),actor=randomUUID(),player=randomUUID();
  try{
    await c.ledger.claim(player,await c.ledger.invite('player'));const allow=new Set([actor]);
    const op={id:randomUUID(),actorId:actor,playerId:player,deltaUnits:'10000000',reason:'Тестовое начисление из резерва'};
    await Promise.all([c.ledger.adminAdjust(op,allow),c.ledger.adminAdjust(op,allow)]);
    let audit=await c.ledger.audit();assert.equal(audit.totalUnits,'1000000000');assert.equal(audit.houseUnits,'790000000');
    assert.equal((await c.ledger.wallet(player) as any).balanceUnits,'210000000');
    const report=await c.ledger.adminReport({});assert.equal(report.environment,'test');assert.equal(report.totals.adjustments,'10000000');
    assert.equal(report.totals.deposits,'200000000');assert.equal(report.totals.undated,2);assert.equal(report.wallets[player].available,'210000000');
    const filtered=await c.ledger.adminReport({from:1,kind:'adjustment',playerIds:[player]});assert.equal(filtered.rows.length,1);
    assert.equal((await c.ledger.adminReport({mode:'pvp'})).totals.count,0);
    assert.equal((await c.ledger.adminReport({playerIds:[]})).totals.count,0);
    await assert.rejects(()=>c.ledger.adminAdjust({...op,id:randomUUID(),deltaUnits:'800000000'},allow));
    await assert.rejects(()=>c.ledger.adminAdjust({...op,id:randomUUID(),deltaUnits:'-211000000'},allow));
    audit=await c.ledger.audit();assert.equal(audit.totalUnits,'1000000000');
  }finally{await c.close();}
});

test('payment report filters across full history, excludes pending payouts from cash flow and does not sum demo tables',async()=>{
  const db=new PostgresDatabase(':memory:'),id=randomUUID();await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  await db.prepare('INSERT INTO accounts VALUES(?)').run(id);const store=new CryptoStore(db);await store.ready;
  try{
    for(let i=0;i<32;i++)await db.prepare('INSERT INTO crypto_operations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),id,'deposit','key-'+i,i%2?'waiting':'finished',1000000,i%2?0:900000,null,null,null,null,JSON.stringify({currency:'usdttrc20',address:'public'}),1000+i,1000+i);
    await db.prepare('INSERT INTO crypto_operations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),id,'withdrawal','w','queued',5000000,0,null,null,null,null,'{}',5000,5000);
    await db.exec('CREATE TABLE demo_wallets(balance_units BIGINT); INSERT INTO demo_wallets VALUES(999999999999)');
    const r=await paymentFinanceReport(store,{});assert.equal(r.rows.length,25);assert.equal(r.totals.count,33);
    assert.equal(r.totals.deposits,'14400000');assert.equal(r.totals.withdrawals,'0');assert.equal(r.totals.pending,17);
    assert.equal(r.balances.treasury,null);assert.equal(r.enabled,false);
    const f=await paymentFinanceReport(store,{kind:'deposit',status:'finished',from:1004,to:1010,minUnits:'1000000',maxUnits:'1000000'});
    assert.equal(f.totals.count,3);assert.equal(f.totals.deposits,'2700000');
    assert.equal((await paymentFinanceReport(store,{page:2})).rows.length,8);
  }finally{await db.close();}
});

test('Nile funding reports player and reserve legs once, with independent attribution and filters',async()=>{
  const c=await playTestSetup(':memory:',()=>0,undefined,'1000000000','300000000'),player=randomUUID();
  try{
    await c.ledger.claim(player,await c.ledger.invite('player'));
    const report=await c.ledger.adminReport({});
    assert.equal(report.totals.count,3);assert.equal(new Set(report.rows.map(r=>r.id)).size,3);
    assert.equal(report.totals.deposits,'200000000');assert.equal(report.totals.ggr,'0');
    const deposits=report.rows.filter(r=>r.kind==='deposit'),capital=report.rows.filter(r=>r.kind==='capital');
    assert.deepEqual(deposits.map(r=>[r.playerId,r.amountUnits,r.deltaUnits]),[[player,'200000000','200000000']]);
    assert.deepEqual(capital.map(r=>r.amountUnits).sort(),['300000000','800000000']);
    assert(capital.every(r=>r.playerId===''&&r.deltaUnits===r.amountUnits));
    assert.equal(report.rows.reduce((sum,r)=>sum+BigInt(r.amountUnits),0n),1300000000n);
    assert.equal(report.balances.house,'1100000000');
    const personal=await c.ledger.adminReport({playerIds:[player]});assert.equal(personal.totals.count,1);assert.equal(personal.totals.deposits,'200000000');
    const filtered=await c.ledger.adminReport({kind:'capital',minUnits:'500000000'});
    assert.equal(filtered.totals.count,1);assert.equal(filtered.rows[0].amountUnits,'800000000');assert.equal(filtered.totals.deposits,'0');
    assert.equal((await c.ledger.audit()).ok,true);
  }finally{await c.close();}
});

test('signed admin adjustment crosses payment service and reaches game credit mirror once',async()=>{
  const game=new AccountStore(':memory:'),db=new PostgresDatabase(':memory:');await game.ready;
  const owner=await game.login('signed-owner@example.test'),player=await game.login('signed-player@example.test');
  const old=process.env.FINANCE_ADMIN_ACCOUNT_IDS;process.env.FINANCE_ADMIN_ACCOUNT_IDS=owner.account.id;
  const secret='c'.repeat(64),eventSecret='d'.repeat(64),app=express();installPaymentCredits(app,game.paymentCredits,eventSecret);
  const gameServer=await listen(app);await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');await db.prepare('INSERT INTO accounts VALUES(?)').run(player.account.id);
  const outbox=new PaymentOutbox(db,gameServer.url+'/internal/payments/events',eventSecret),cash=new CryptoStore(db,outbox.ready,undefined,v=>outbox.record(v),true);cash.reserve=reserve(1000000000n);
  await cash.ready;const paymentServer=await listen(createPaymentApp(cash,secret)),client=new PaymentClient({url:paymentServer.url,requestSecret:secret,eventSecret},game.paymentCredits);
  const op={id:randomUUID(),actorId:owner.account.id,playerId:player.account.id,deltaUnits:'15000000',reason:'Начисление с проверкой доставки'};
  try{
    await Promise.all([client.admin('adjust',owner.account.id,op),client.admin('adjust',owner.account.id,op)]);
    await outbox.flush();assert.equal((await game.paymentCredits.snapshot(player.account.id)).balanceUnits,'15000000');
    assert.equal((await client.admin('report',owner.account.id,{})).totals.adjustments,'15000000');
    await assert.rejects(()=>client.admin('report',player.account.id,{}),(e:any)=>e.status===403);
    await assert.rejects(()=>client.admin('adjust',owner.account.id,{...op,actorId:player.account.id}),(e:any)=>e.status===403);
    assert.equal((await cash.audit()).ok,true);
  }finally{
    if(old===undefined)delete process.env.FINANCE_ADMIN_ACCOUNT_IDS;else process.env.FINANCE_ADMIN_ACCOUNT_IDS=old;
    await paymentServer.close();await gameServer.close();await game.close();await db.close();
  }
});

test('mainnet reports one logical progressive game, uses actual paid payout and reserves coverage during adjustments',async()=>{
  const address=(n:number)=>{const e=createECDH('secp256k1');e.setPrivateKey(Buffer.from(n.toString(16).padStart(64,'0'),'hex'));return nileBase58(nilePublicKeyAddress(e.getPublicKey('hex','uncompressed')));};
  const hash=(n:number)=>n.toString(16).padStart(16,'0')+'a'.repeat(48),player=randomUUID(),actor=randomUUID(),ranks=[0,0,6,0,12,0];
  const ledger=new MainnetLedger(':memory:',{version:1,network:'tron-mainnet',token:MAINNET_USDT_TOKEN,genesis:MAINNET_GENESIS,accountId:player,
    playerAddress:address(41),serviceAddress:address(42),anchorHeight:100,anchorHash:hash(100),openingReserveUnits:'500000000'},()=>ranks.shift()!);
  await ledger.ready;const tx='1'.repeat(64);
  try{
    await ledger.ingest({height:101,hash:hash(101),parentHash:hash(100),timestamp:Date.now(),txIds:[tx],outcomes:[{txId:tx,status:'SUCCESS'}],
      transfers:[{txId:tx,logIndex:0,contract:MAINNET_USDT_TOKEN,from:nileHex(address(41)),to:nileHex(address(42)),amountUnits:'10000000'}]});
    await ledger.reconcile(101,'510000000');
    const start={id:randomUUID(),action:'start' as const,gameId:'github-hilo' as const,stakeUnits:'1000000',settings:{}};
    await ledger.casinoPlay(player,start);
    let report=await ledger.adminReport({kind:'game'});assert.equal(report.totals.count,1);assert.equal(report.totals.ggr,'0');assert.equal(report.rows[0].status,'pending');
    await ledger.casinoPlay(player,{id:randomUUID(),action:'pick',gameId:start.gameId,sessionId:start.id,choice:'higher'});
    const paid=await ledger.casinoPlay(player,{id:randomUUID(),action:'cashout',gameId:start.gameId,sessionId:start.id});
    report=await ledger.adminReport({kind:'game'});assert.equal(report.totals.count,1);assert.equal(report.totals.stakes,'1000000');
    assert.equal(report.totals.payouts,paid.session.payoutUnits);assert.equal(report.totals.ggr,(1000000n-BigInt(paid.session.payoutUnits)).toString());
    const op={id:randomUUID(),actorId:actor,playerId:player,deltaUnits:'2000000',reason:'Корректировка прямого баланса'};
    await ledger.adminAdjust(op,new Set([actor]));await ledger.adminAdjust(op,new Set([actor]));assert.equal((await ledger.adminReport({kind:'adjustment'})).totals.count,1);
    const b=await ledger.audit();assert.equal(b.external,-510000000n);assert.equal(b.house+b.player,510000000n);
  }finally{await ledger.close();}
});

test('Nile reports both PvP participants, escrow, exact 5% fee, cancellations and player attribution',async()=>{
  const c=await pvpFixture();const matchId=randomUUID();
  try{
    const request={matchId,gameId:'chess',stakeUnits:'50000000'};
    await c.ledger.pvpHold(c.a,request);
    assert.equal((await c.ledger.adminReport({mode:'pvp'})).rows[0].opponentId,'');
    await c.ledger.pvpHold(c.b,request);
    let report=await c.ledger.adminReport({mode:'pvp'});assert.equal(report.totals.pending,2);assert.equal(report.balances.reserved,'100000000');
    assert.equal(report.rows.find(r=>r.playerId===c.a)!.opponentId,c.b);
    assert.equal(report.rows.find(r=>r.playerId===c.b)!.opponentId,c.a);
    const activePersonal=await c.ledger.adminReport({mode:'pvp',playerIds:[c.a]});
    assert.equal(activePersonal.rows.length,1);assert.equal(activePersonal.rows[0].opponentId,c.b);
    assert.equal(report.balances.players,'300000000');assert.equal(report.totals.ggr,'0');
    await c.ledger.pvpFinish(c.a,{matchId,winnerId:c.a,reason:'win'});
    report=await c.ledger.adminReport({mode:'pvp'});assert.equal(report.rows.length,2);assert.equal(report.totals.stakes,'100000000');
    assert.equal(report.totals.payouts,'95000000');assert.equal(report.totals.ggr,'5000000');assert.equal(report.totals.fees,'5000000');
    assert.equal(report.rows.find(r=>r.playerId===c.a)!.opponentId,c.b);
    const personal=await c.ledger.adminReport({playerIds:[c.b]});
    assert.equal(personal.rows.filter(r=>r.mode==='pvp').length,1);assert.equal(personal.totals.fees,'2500000');
    const cancelled=randomUUID();await c.ledger.pvpHold(c.a,{...request,matchId:cancelled});await c.ledger.pvpFinish(c.a,{matchId:cancelled,winnerId:null,reason:'cancel'});
    report=await c.ledger.adminReport({mode:'pvp'});assert.equal(report.totals.ggr,'5000000');assert.equal(report.rows.filter(r=>r.status==='failed').length,1);
    assert.equal(report.rows.find(r=>r.roundId===cancelled)!.opponentId,'');
    assert.equal((await c.ledger.audit()).houseUnits,'5000000');
  }finally{await c.close();}
});

test('admin API identifies only durably rejected commands, keeping unconfirmed ones and conflicts ambiguous',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('reject-owner@example.test'),player=await store.login('reject-player@example.test');
  let attempts=0;store.cryptoWallet.admin=async()=>{attempts++;throw new CryptoError(400,'Недостаточно свободного резерва.');};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const op={id:randomUUID(),source:'payments',action:'adjust',playerId:player.account.id,deltaUnits:'1000000',reason:'Проверка отказа резерва'};
  const call=(body:unknown)=>fetch(server.url+'/api/admin/actions',{method:'POST',headers:{Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id},body:JSON.stringify(body)});
  try{
    let response=await call(op);assert.equal(response.status,403);assert.equal((await response.json()).rejectedCommandId,undefined);assert.equal(attempts,0);
    await confirmed(store,owner);
    response=await call(op);assert.equal(response.status,400);assert.equal((await response.json()).rejectedCommandId,op.id);
    response=await call({...op,deltaUnits:'2000000'});assert.equal(response.status,409);assert.equal((await response.json()).rejectedCommandId,undefined);
    response=await call(op);assert.equal(response.status,409);assert.equal((await response.json()).rejectedCommandId,op.id);assert.equal(attempts,1);
    const uncertain={...op,id:randomUUID()};let offline=true;
    store.cryptoWallet.admin=async()=>{attempts++;if(offline)throw new CryptoError(503,'Ответ финансового сервиса не получен.');return{ok:true};};
    response=await call(uncertain);assert.equal(response.status,503);assert.equal((await response.json()).rejectedCommandId,undefined);
    assert.equal((await store.financeAdmin.db.prepare('SELECT state FROM finance_admin_commands WHERE id=?').get(uncertain.id))!.state,'pending');
    offline=false;response=await call(uncertain);assert.equal(response.status,200);
    response=await call(uncertain);assert.equal(response.status,200);assert.equal(attempts,3);
  }finally{await server.close();await store.close();}
});

test('with the games on the money of the cashier a debit asks them first, a credit and a server without them go to the payment service',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('debit-owner@example.test'),player=await store.login('debit-player@example.test');
  const asked:string[]=[];store.cryptoWallet.admin=async(action,_actor,value:any)=>{asked.push(action+value.deltaUnits+(value.gamesWonUnits?' won '+value.gamesWonUnits:''));return{};};
  const app=express(),plain=express(),env={FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id};installFinanceAdmin(plain,store,env);
  installFinanceAdmin(app,store,env,{cash:{debit:async(op:any)=>{asked.push('games'+op.deltaUnits);return{};},totals:async()=>({wonUnits:'-70000'})} as any});const server=await listen(app),without=await listen(plain);
  const adjust=async(url:string,deltaUnits:string)=>(await(await fetch(url+'/api/admin/actions',{method:'POST',headers:{Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id},
    body:JSON.stringify({id:randomUUID(),source:'payments',action:'adjust',playerId:player.account.id,deltaUnits,reason:'Откат пополнения'})})).json()).ok;
  try{
    for(const [url,delta] of [[server.url,'-1000000'],[server.url,'2000000'],[without.url,'-3000000'],[without.url,'4000000']])assert.equal(await adjust(url,delta),true);
    assert.deepEqual(asked,['games-1000000','adjust2000000 won -70000','adjust-3000000','adjust4000000']);
  }finally{await server.close();await without.close();await store.close();}
});

test('all native paid games and atelier purchases are read only from their Nile projection, with full cents conversion',async()=>{
  const c=await playTestSetup(),player=randomUUID(),runtime=new NileGameRuntime(c.ledger,()=>0);await runtime.ready;
  await c.ledger.claim(player,await c.ledger.invite('player'));
  const run=(path:string,body:any)=>runtime.run(player,{path,method:'POST',body,flags:Array(9).fill(true),rules:1,query:{},legacy:null});
  try{
    const instant={id:randomUUID(),kind:'play',amount:10,gameId:'royal-coins',rulesVersion:1,input:{}};await run('/operations',instant);await run('/operations',instant);
    let report=await c.ledger.adminReport({kind:'game'});assert.equal(report.rows.length,1);assert.equal(report.totals.stakes,'10000000');assert.equal(report.totals.payouts,'120000000');
    const start={id:randomUUID(),action:'start',gameId:'original-cr-vs-leo',stakeUnits:'1000',settings:{penalty:{hero:'cr',risk:'safe'}}};
    await run('/expansion',start);report=await c.ledger.adminReport({game:start.gameId});assert.equal(report.rows[0].status,'pending');
    await run('/expansion',{id:randomUUID(),action:'move',gameId:start.gameId,sessionId:start.id,move:'penalty-kick',revision:1});
    const cashout={id:randomUUID(),action:'move',gameId:start.gameId,sessionId:start.id,move:'cashout',revision:2};
    await run('/expansion',cashout);await run('/expansion',cashout);
    report=await c.ledger.adminReport({game:start.gameId});assert.equal(report.rows.length,2);assert.equal(report.totals.rounds,1);assert.equal(report.totals.stakes,'10000000');assert.equal(report.totals.payouts,'17600000');
    const purchase=randomUUID();await runtime.skinPurchase(player,{id:purchase,action:'reserve'});await runtime.skinPurchase(player,{id:purchase,action:'capture'});
    report=await c.ledger.adminReport({kind:'purchase'});assert.equal(report.rows.length,1);assert.equal(report.totals.purchases,'10000000');assert.equal(report.totals.ggr,'0');
    assert.equal((await c.ledger.audit()).ok,true);
  }finally{await c.close();}
});

test('players who only played follow the players of the payment service page after page, each once',async()=>{
  const {onlyPlayed,paidPlayers,withCashPlay}=await import('../server/cash/play');
  const row=(id:string,rounds=0)=>({id,count:rounds,rounds,deposits:'0',withdrawals:'0',stakes:String(rounds),payouts:'0',ggr:String(rounds),adjustments:'0',fees:'0',purchases:'0'});
  const paid=Array.from({length:30},(_,i)=>row('paid-'+i)),played=[row('paid-3',5),...Array.from({length:30},(_,i)=>row('played-'+String(i).padStart(2,'0'),2))];
  const play={totals:row('',65),games:[],players:played};let asked=0;
  const report=(page:number,size:number)=>({page,size,players:paid.slice((page-1)*size,page*size),playerCount:paid.length,games:[],gameCount:0,totals:row('')}) as any;
  const read=async(page:number)=>{asked++;return report(page,100);};
  const pages=[];for(const page of [1,2,3]){const first=report(page,25);pages.push(withCashPlay(first,play,await paidPlayers(first,true,read)));}
  assert.deepEqual(pages.map(p=>[p.players.length,p.playerCount]),[[25,60],[25,60],[10,60]]);assert.equal(asked,3);
  const ids=pages.flatMap(p=>p.players.map(r=>r.id));assert.equal(new Set(ids).size,60);
  assert.equal(pages[0].players[3].rounds,5,'one who paid and played is one row');
  // The first page of the cabinet needs no such list and asks for nothing more.
  assert.equal(await paidPlayers(report(1,25),false,read),undefined);assert.deepEqual(onlyPlayed(report(1,25),play,undefined),{rows:[],count:0});assert.equal(asked,3);
});

test('the journal names its authors, the casino money leaves one line for each result, a whole address finds one player',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('anna@example.test'),longer=await store.login('joanna@example.test'),app=express();
  installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id});const server=await listen(app),withdrawal=randomUUID(),address='0x'+'ab'.repeat(20);let state='signing',tron=false;
  store.cryptoWallet.admin=async action=>{if(state==='broken')throw new TypeError('no socket');if(state==='signing'&&action==='chain-casino-send')throw new CryptoError(409,'Подписи пока нет.');return tron?{id:onTron,state,units:'7000000',token:'USDT',address:vaulted}:{id:withdrawal,state,units:'12500000',address};};
  const onTron=randomUUID(),vaulted='TLkH2u9nEG2uTvuJ8S68en6jhoqpUusbEJ',signature='0x'+'1b'.repeat(65);
  const call=async(path:string,body:unknown)=>{const response=await fetch(server.url+'/api/admin/'+path,{method:'POST',headers:{Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id},body:JSON.stringify(body)});
    return{status:response.status,body:await response.json() as any};};
  try{
    assert.equal((await call('chain/casino/send',{id:withdrawal})).status,409);assert.equal((await call('audit',{page:1})).body.count,0,'looking for a signature is not an action');
    state='sending';for(let i=0;i<2;i++)assert.equal((await call('chain/casino/send',{id:withdrawal})).body.state,'sending');
    state='cancelled';assert.equal((await call('chain/casino/cancel',{id:withdrawal})).status,200);
    const {rows}=(await call('audit',{page:1})).body;
    assert.deepEqual(rows.filter((r:any)=>r.state==='completed').map((r:any)=>[r.action,r.reason,r.actor_name]),['chain-casino-cancel','chain-casino-send'].map(a=>[a,'12,50 USDC на '+address,owner.account.name]));
    tron=true;state='sending';assert.equal((await call('chain/casino/send',{id:onTron,signature:'0x1b'})).status,400);
    assert.equal((await call('chain/casino/send',{id:onTron,signature})).body.state,'sending');assert.equal((await call('chain/casino/cancel',{id:onTron,signature})).status,400);
    assert.equal((await call('audit',{page:1})).body.rows[0].reason,'7,00 USDT на '+vaulted,'the coin and the address of its network');tron=false;
    const found=(await call('search',{query:'ANNA@example.test'})).body.rows;assert.deepEqual(found.map((r:any)=>r.id),[owner.account.id,longer.account.id]);
    state='broken';const lines:string[]=[],log=console.error;console.error=(line:string)=>{lines.push(line);};
    try{assert.equal((await call('chain/casino/send',{id:withdrawal})).status,503);}finally{console.error=log;}
    assert.deepEqual(JSON.parse(lines[0]),{event:'admin-request',at:'/api/admin/chain/casino/send',name:'TypeError',message:'no socket'});
  }finally{await server.close();await store.close();}
});

test('admin API requires owner, current account header, same origin and a confirmation; controls and audit are durable',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('owner@example.test'),other=await store.login('other@example.test');
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});
  app.post('/api/nile-play/rounds',(_req,res)=>res.json({ok:true}));const server=await listen(app);
  const call=(path:string,body?:unknown,token=owner.token,headers:Record<string,string>={})=>fetch(server.url+'/api/admin/'+path,{method:body===undefined?'GET':'POST',
    headers:{Cookie:'royal_session='+token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id,...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  try{
    assert.equal((await call('session')).status,200);assert.equal((await call('session',undefined,other.token)).status,403);
    assert.equal((await call('session',undefined,'')).status,401);assert.equal((await call('search',{query:'other'},owner.token,{'x-royal-admin-account':other.account.id})).status,403);
    assert.equal((await call('search',{query:'other'},owner.token,{Origin:'https://evil.example'})).status,403);
    const op={id:randomUUID(),source:'payments',action:'block',playerId:other.account.id,reason:'Проверка денежных операций'};
    await unconfirmed(await call('actions',op));await confirmed(store,owner);
    assert.equal((await call('actions',{...op,password:'Correct-password-42!'})).status,400,'the password has left the contract');
    assert.equal((await call('actions',op)).status,200);assert.equal((await call('actions',op)).status,200);
    assert.equal((await store.financeAdmin.player(other.account.id))!.blocked,true);
    const response=await fetch(server.url+'/api/nile-play/rounds',{method:'POST',headers:{Cookie:'royal_session='+other.token}});assert.equal(response.status,403);
    for(const path of ['/api/nile-play/ROUNDS','/api/nile-play/rounds/'])assert.equal((await fetch(server.url+path,{method:'POST',headers:{Cookie:'royal_session='+other.token}})).status,403);
    const history=await(await call('audit',{page:1,playerId:other.account.id})).json();assert.equal(history.count,2);
    await assert.rejects(()=>store.financeAdmin.db.exec('DELETE FROM finance_admin_audit'),/immutable/);
    assert.equal((await call('actions',{...op,id:randomUUID(),action:'unblock'})).status,200);
    assert.equal((await store.financeAdmin.player(other.account.id))!.blocked,false);
    assert.equal((await call('actions',{...op,reason:'Изменённая причина'})).status,409);
  }finally{await server.close();await store.close();}
});

test('owner reads the own gateway state with player names from the game database; others are refused',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('chain-owner@example.test'),player=await store.login('chain-player@example.test');
  const other=await store.login('chain-other@example.test');await store.rename(player.account.id,'Maria_Volkova');
  const review=(playerId:string)=>({id:'base-sepolia:0x'+'ab'.repeat(32)+':1',network:'base-sepolia',playerId,token:'USDC',units:'25000000',txHash:'0x'+'ab'.repeat(32),createdAt:900});
  const calls:unknown[][]=[];let status:any={...chainStatusDisabled(1000),enabled:true,reviews:[review(player.account.id),review('not-a-game-account')],reviewTotal:2};
  store.cryptoWallet.admin=async(...args)=>{calls.push(args);return structuredClone(status);};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const get=(token:string)=>fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+token,Origin:'http://localhost:5173'}});
  try{
    assert.equal((await get('')).status,401);assert.equal((await get(other.token)).status,403);assert.equal(calls.length,0);
    const response=await get(owner.token);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    const body=await response.json();assert.deepEqual(calls,[['chain-status',owner.account.id,{}]]);
    assert.equal(body.reviews[0].playerName,'Maria_Volkova');assert.equal(body.reviews[0].playerEmail,'chain-player@example.test');
    assert.equal(body.reviews[1].playerName,undefined);assert.equal(body.reviewTotal,2);assert.equal(body.enabled,true);
    const many=[...Array(50)].map(()=>randomUUID());
    assert.equal((await store.financeAdmin.names([...many,player.account.id])).size,0);
    assert.equal((await store.financeAdmin.names([player.account.id,player.account.id,'x',7])).get(player.account.id)?.name,'Maria_Volkova');
    assert.equal('frozen' in body,false,'an older payment service without the sweeper is shown as it is');
    // The sweeper adds the latest sweeps and the frozen addresses; frozen rows are named by their own call with its own limit of 50.
    const frozen=(playerId:string)=>({network:'base-sepolia',token:'USDC',address:'0x'+'cd'.repeat(20),playerId,units:'7000000',since:800,checkedAt:950});
    const sweep={id:7,network:'base-sepolia',token:'USDC',addresses:3,expectedUnits:'42000000',sweptUnits:null,feeWei:null,state:'open',endReason:null,txHash:'0x'+'ef'.repeat(32),createdAt:990,endedAt:null};
    status={...status,reviews:[...many.map(review),review(player.account.id)],reviewTotal:51,sweeps:[sweep],frozen:[frozen(player.account.id),frozen(randomUUID())]};
    const swept=await(await get(owner.token)).json();
    assert.equal(swept.reviews.length,51);assert.equal(swept.reviews[50].playerName,undefined,'the review list keeps its own limit');
    assert.deepEqual(swept.frozen[0],{...frozen(player.account.id),playerName:'Maria_Volkova',playerEmail:'chain-player@example.test'});
    assert.equal(swept.frozen[1].playerName,undefined);assert.equal(swept.frozen[1].playerEmail,undefined);
    assert.deepEqual(swept.sweeps,[sweep]);
    status={...status,frozen:[...many.map(frozen),frozen(player.account.id)]};
    const crowded=await(await get(owner.token)).json();assert.equal(crowded.frozen.length,51);assert.equal(crowded.frozen[50].playerName,undefined,'at most 50 frozen rows are named');
    for(const broken of [{frozen:{}},{sweeps:'x'}]){
      status={...status,frozen:[],sweeps:[],...broken};
      const refused=await get(owner.token);assert.equal(refused.status,503,JSON.stringify(broken));
    }
    status={...status,sweeps:undefined,frozen:undefined,alerts:undefined};
    const broken=await get(owner.token);assert.equal(broken.status,503);assert.match((await broken.json()).error,/не подтвердил состояние шлюза/);
  }finally{await server.close();await store.close();}
});

test('owner resumes a halted network once per command, audited with the owner as subject',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('resume-owner@example.test');
  const calls:unknown[][]=[];let answer:()=>unknown=()=>({network:'base-sepolia',haltSeq:1,resumed:true,replayed:false});
  store.cryptoWallet.admin=async(...args)=>{calls.push(args);return answer();};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const headers:Record<string,string>={Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id};
  const post=(path:string,body:unknown,without?:string)=>fetch(server.url+'/api/admin/'+path,{method:'POST',
    headers:Object.fromEntries(Object.entries(headers).filter(([key])=>key!==without)),body:JSON.stringify(body)});
  const audit=async(id:string)=>(await store.financeAdmin.db.prepare('SELECT state,reason,player_id,source,action FROM finance_admin_audit WHERE command_id=? ORDER BY seq').all(id));
  const state=async(id:string)=>(await store.financeAdmin.db.prepare('SELECT state FROM finance_admin_commands WHERE id=?').get(id))?.state;
  const resume={id:randomUUID(),network:'base-sepolia',haltSeq:1,reason:'  Провайдер заменён, перевод сверен в обозревателе блоков '};
  const reason='Провайдер заменён, перевод сверен в обозревателе блоков';
  try{
    assert.equal((await post('chain/resume',resume,'Origin')).status,403);assert.equal((await post('chain/resume',resume,'x-royal-admin-account')).status,403);
    const {haltSeq:_seq,...noSeq}=resume;
    for(const body of [noSeq,{...resume,playerId:owner.account.id},{...resume,reason:'abcd'},{...resume,reason:'Проверено\nвсё'},{...resume,haltSeq:0},{...resume,haltSeq:'1'},{...resume,network:'Base'},{...resume,id:'1'}]){
      const response=await post('chain/resume',body);assert.equal(response.status,400);assert.match((await response.json()).error,/от 5 до 500 символов/);
    }
    await unconfirmed(await post('chain/resume',resume));await confirmed(store,owner);assert.equal(calls.length,0);assert.equal(await state(resume.id),undefined);
    let response=await post('chain/resume',resume);assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ok:true,result:{network:'base-sepolia',haltSeq:1,resumed:true,replayed:false}});
    assert.deepEqual(calls,[['chain-resume',owner.account.id,{commandId:resume.id,network:'base-sepolia',haltSeq:1,reason}]]);
    const command=(await store.financeAdmin.db.prepare('SELECT * FROM finance_admin_commands WHERE id=?').get(resume.id))!;
    assert.equal(command.player_id,owner.account.id);assert.equal(command.actor_id,owner.account.id);assert.equal(command.source,'chain');assert.equal(command.action,'chain-resume');assert.equal(command.state,'completed');
    assert.equal(command.body,JSON.stringify({id:resume.id,actorId:owner.account.id,playerId:owner.account.id,source:'chain',action:'chain-resume',reason:'Сеть base-sepolia: '+reason,network:'base-sepolia',haltSeq:1}));
    assert.deepEqual((await audit(resume.id)).map(r=>[r.state,r.reason,r.player_id,r.source,r.action]),
      ['pending','completed'].map(s=>[s,'Сеть base-sepolia: '+reason,owner.account.id,'chain','chain-resume']));
    response=await post('chain/resume',{...resume,reason});assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,replayed:true});assert.equal(calls.length,1);
    response=await post('chain/resume',{...resume,reason:'Другая проверка перед возобновлением'});assert.equal(response.status,409);
    assert.equal((await response.json()).rejectedCommandId,undefined);assert.equal(calls.length,1);assert.equal(await state(resume.id),'completed');
    const refused={...resume,id:randomUUID()};answer=()=>{throw new CryptoError(409,'Сеть уже работает. Обнови состояние шлюза.');};
    response=await post('chain/resume',refused);assert.equal(response.status,409);
    assert.deepEqual(await response.json(),{error:'Сеть уже работает. Обнови состояние шлюза.',rejectedCommandId:refused.id});
    assert.deepEqual((await audit(refused.id)).map(r=>r.state),['pending','rejected']);assert.equal(await state(refused.id),'rejected');
    const uncertain={...resume,id:randomUUID()};let offline=true;
    answer=()=>{if(offline)throw new CryptoError(503,'Платежный сервис временно недоступен. Проверь ту же операцию позже.');return{network:'base-sepolia',haltSeq:1,resumed:true,replayed:true};};
    response=await post('chain/resume',uncertain);assert.equal(response.status,503);assert.equal((await response.json()).rejectedCommandId,undefined);
    assert.equal(await state(uncertain.id),'pending');assert.deepEqual((await audit(uncertain.id)).map(r=>r.state),['pending','retry']);
    offline=false;response=await post('chain/resume',uncertain);assert.equal(response.status,200);assert.equal((await response.json()).result.replayed,true);
    assert.equal(await state(uncertain.id),'completed');assert.deepEqual((await audit(uncertain.id)).map(r=>r.state),['pending','retry','completed']);
    const callsBefore=calls.length;
    response=await post('actions',{id:randomUUID(),source:'payments',action:'chain-resume',playerId:owner.account.id,reason:'Проверка белого списка действий'});
    assert.equal(response.status,400);assert.equal(calls.length,callsBefore);
    await assert.rejects(()=>store.financeAdmin.db.exec('DELETE FROM finance_admin_audit'),/immutable/);
  }finally{await server.close();await store.close();}
});

test('owner credits or freezes a deposit the risk check holds, with a confirmation and a reason, audited with the player as subject; the list is named',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('deposit-owner@example.test'),player=await store.login('deposit-player@example.test');
  await store.rename(player.account.id,'Oleg_Sokolov');
  const depositId='base-sepolia:0x'+'ab'.repeat(32)+':3',calls:unknown[][]=[];
  const row={id:depositId,network:'base-sepolia',playerId:player.account.id,token:'USDC',units:'30000000',sender:'0x'+'5e'.repeat(20),txHash:'0x'+'ab'.repeat(32),
    state:'review',score:85,level:'High',cause:'score',error:null,attempts:1,createdAt:900,heldAt:950,decision:null,decidedAt:null};
  let status:any={...chainStatusDisabled(1000),enabled:true,depositChecks:[row],depositCheckTotal:1};
  store.cryptoWallet.admin=async(...args)=>{calls.push(args);return args[0]==='chain-status'?status:{id:depositId,decision:'credit',state:'released',deposit:'credited',replayed:false};};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const headers:Record<string,string>={Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id};
  const post=(path:string,body:unknown)=>fetch(server.url+'/api/admin/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  const read=()=>fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+owner.token,Origin:'http://localhost:5173'}});
  try{
    const listed=await(await read()).json();
    assert.deepEqual(listed.depositChecks[0],{...row,playerName:'Oleg_Sokolov',playerEmail:'deposit-player@example.test'});
    status={...status,depositChecks:'x'};assert.equal((await read()).status,503);
    const reason='Отправитель проверен вручную';
    const credit={id:randomUUID(),depositId,playerId:player.account.id,reason:' '+reason+' '};
    for(const body of [{...credit,depositId:'base-sepolia:0x12:3'},{...credit,reason:'abcd'},{...credit,extra:1},{...credit,playerId:'x'}]){
      const response=await post('chain/deposits/credit',body);assert.equal(response.status,400);assert.match((await response.json()).error,/Выбери пополнение и укажи причину/);
    }
    await unconfirmed(await post('chain/deposits/credit',credit));await confirmed(store,owner);
    calls.length=0;
    let response=await post('chain/deposits/credit',credit);assert.equal(response.status,200);
    assert.deepEqual(calls,[['chain-deposit-credit',owner.account.id,{commandId:credit.id,depositId,playerId:player.account.id,reason}]]);
    const command=(await store.financeAdmin.db.prepare('SELECT * FROM finance_admin_commands WHERE id=?').get(credit.id))!;
    assert.deepEqual([command.player_id,command.actor_id,command.source,command.action,command.state],[player.account.id,owner.account.id,'chain','chain-deposit-credit','completed']);
    assert.ok(String(command.body).includes(`Пополнение ${depositId}: ${reason}`),'the audit names the deposit');
    response=await post('chain/deposits/credit',credit);assert.deepEqual(await response.json(),{ok:true,replayed:true});assert.equal(calls.length,1);
    const freeze={...credit,id:randomUUID(),reason:'Отправитель под санкциями'};
    response=await post('chain/deposits/freeze',freeze);assert.equal(response.status,200);
    assert.deepEqual(calls[1],['chain-deposit-freeze',owner.account.id,{commandId:freeze.id,depositId,playerId:player.account.id,reason:freeze.reason}]);
    // A refusal of the payment service is saved as rejected, so the same number never repeats another decision.
    store.cryptoWallet.admin=async()=>{throw new CryptoError(409,'Решение по этому пополнению уже принято. Обнови список.');};
    const late={...credit,id:randomUUID()};
    response=await post('chain/deposits/credit',late);assert.equal(response.status,409);
    assert.equal((await store.financeAdmin.db.prepare('SELECT state FROM finance_admin_commands WHERE id=?').get(late.id))!.state,'rejected');
  }finally{await server.close();await store.close();}
});

test('owner closes a deposit that rolled back after the safe block, with a confirmation and a reason, audited with the player as subject; the list is named',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('rollback-owner@example.test'),player=await store.login('rollback-player@example.test');
  await store.rename(player.account.id,'Oleg_Sokolov');
  const depositId='base-sepolia:0x'+'cd'.repeat(32)+':3',calls:unknown[][]=[];
  const row={id:depositId,network:'base-sepolia',playerId:player.account.id,token:'USDC',units:'30000000',txHash:'0x'+'cd'.repeat(32),block:950,
    state:'rolled_back',deposit:'credited',rolledBackAt:900,resolvedAt:null,resolveReason:null};
  let status:any={...chainStatusDisabled(1000),enabled:true,rollbacks:[row],rollbackTotal:1};
  store.cryptoWallet.admin=async(...args)=>{calls.push(args);return args[0]==='chain-status'?status:{id:depositId,state:'resolved',replayed:false};};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const headers:Record<string,string>={Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id};
  const post=(path:string,body:unknown)=>fetch(server.url+'/api/admin/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  const read=()=>fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+owner.token,Origin:'http://localhost:5173'}});
  try{
    const listed=await(await read()).json();
    assert.deepEqual(listed.rollbacks[0],{...row,playerName:'Oleg_Sokolov',playerEmail:'rollback-player@example.test'});
    status={...status,rollbacks:'x'};assert.equal((await read()).status,503);
    const reason='Транзакции нет в обозревателе, списано корректировкой';
    const resolve={id:randomUUID(),depositId,playerId:player.account.id,reason:' '+reason+' '};
    for(const body of [{...resolve,depositId:'base-sepolia:0x12:3'},{...resolve,reason:'abcd'},{...resolve,extra:1},{...resolve,playerId:'x'}]){
      const response=await post('chain/deposits/resolve',body);assert.equal(response.status,400);assert.match((await response.json()).error,/Выбери пополнение и укажи, что проверено/);
    }
    await unconfirmed(await post('chain/deposits/resolve',resolve));await confirmed(store,owner);
    calls.length=0;
    let response=await post('chain/deposits/resolve',resolve);assert.equal(response.status,200);
    assert.deepEqual(calls,[['chain-deposit-resolve',owner.account.id,{commandId:resolve.id,depositId,playerId:player.account.id,reason}]]);
    const command=(await store.financeAdmin.db.prepare('SELECT * FROM finance_admin_commands WHERE id=?').get(resolve.id))!;
    assert.deepEqual([command.player_id,command.actor_id,command.source,command.action,command.state],[player.account.id,owner.account.id,'chain','chain-deposit-resolve','completed']);
    assert.ok(String(command.body).includes(`Пополнение ${depositId}: ${reason}`),'the audit names the deposit');
    response=await post('chain/deposits/resolve',resolve);assert.deepEqual(await response.json(),{ok:true,replayed:true});assert.equal(calls.length,1);
  }finally{await server.close();await store.close();}
});

test('owner changes a limit of the cashier: one confirmed number, kept in the journal in plain words; the history names who did it',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('limit-owner@example.test');await store.rename(owner.account.id,'Anna_Orlova');
  const calls:unknown[][]=[];let status:any={...chainStatusDisabled(1000),enabled:true};
  store.cryptoWallet.admin=async(...args)=>{if(args[0]==='chain-status')return status;calls.push(args);return{replayed:false};};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const headers:Record<string,string>={Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id};
  const post=(path:string,body:unknown)=>fetch(server.url+'/api/admin/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  try{
    // «Лимиты кассы»: one number per command; the journal says what became of it in the cabinet's words, the comment is optional.
    const limit={id:randomUUID(),name:'player-day',network:'base-sepolia',fromUnits:'500000000',units:'800000000',reason:' Крупный турнир '};
    for(const body of [{...limit,name:'casino-day'},{...limit,network:''},{...limit,name:'deposit-min'},{...limit,network:'Base'},{...limit,units:800000000},{...limit,units:'0'},{...limit,fromUnits:'x'},
      {...limit,reason:'а\nб'},{...limit,reason:undefined},{...limit,extra:1}]){
      const bad=await post('chain/limits',body);assert.equal(bad.status,400,JSON.stringify(body));assert.match((await bad.json()).error,/Выбери лимит/);
    }
    await unconfirmed(await post('chain/limits',limit));await confirmed(store,owner);
    assert.deepEqual(calls,[]);
    let response=await post('chain/limits',limit);assert.equal(response.status,200);
    assert.deepEqual(calls,[['chain-limit-set',owner.account.id,{commandId:limit.id,name:'player-day',network:'base-sepolia',fromUnits:'500000000',units:'800000000',reason:'Крупный турнир'}]]);
    const changed=(await store.financeAdmin.db.prepare('SELECT player_id,action,reason,state FROM finance_admin_audit WHERE command_id=? ORDER BY seq DESC LIMIT 1').get(limit.id))!;
    assert.deepEqual([changed.player_id,changed.action,String(changed.reason).replace(/\s/g,' '),changed.state],[owner.account.id,'chain-limit-set','Игрок за 24 часа (base-sepolia): 500,00 → 800,00 USD. Крупный турнир','completed']);
    response=await post('chain/limits',{...limit,id:randomUUID(),name:'deposit-min',network:'',fromUnits:'5000000',units:'2500000',reason:''});assert.equal(response.status,200);
    assert.deepEqual([calls[1][0],(calls[1][2] as any).network,(calls[1][2] as any).reason],['chain-limit-set','','']);
    status={...status,limits:{values:[],totals:[],changes:[{id:limit.id,actorId:owner.account.id},{id:randomUUID(),actorId:randomUUID()}],changeTotal:2}};
    const shown=await(await fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+owner.token,Origin:'http://localhost:5173'}})).json();
    assert.deepEqual([shown.limits.changes[0].actorName,shown.limits.changes[1].actorName],['Anna_Orlova',undefined]);
    status={...status,limits:{values:[],changes:'x'}};
    assert.equal((await fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+owner.token,Origin:'http://localhost:5173'}})).status,503);
  }finally{await server.close();await store.close();}
});
test('owner approves and rejects payouts of the own gateway and resumes payouts, audited with the player as subject; approvals are named',async()=>{
  const store=new AccountStore(':memory:');await store.ready;
  const owner=await store.login('payout-owner@example.test'),player=await store.login('payout-player@example.test');
  await store.rename(player.account.id,'Oleg_Sokolov');
  const calls:unknown[][]=[];let answer:(action:string)=>unknown=action=>action==='chain-status'?status:{payout:{id:payoutId,state:'queued'},replayed:false};
  const payoutId=randomUUID(),row=(playerId:string)=>({id:payoutId,network:'base-sepolia',playerId,token:'USDC',address:'0x'+'ab'.repeat(20),units:'150000000',state:'approval',
    approval:null,review:['amount'],checks:{blacklist:'clean',sanctions:'skipped',risk:'skipped'},txHash:null,endReason:null,createdAt:900,endedAt:null});
  // The payout in flight of a network carries its own row: the owner acts on it whatever the latest list holds, so it is named too.
  const flying={...row(player.account.id),id:randomUUID(),state:'sending'};
  let status:any={...chainStatusDisabled(1000),enabled:true,payouts:{networks:[{id:'polygon-amoy',queue:{inflight:{id:flying.id,payout:flying}}},{id:'base-sepolia',queue:{inflight:null}}],
    approvals:[row(player.account.id)],approvalTotal:1,recent:[row(player.account.id),row(randomUUID())],sanctions:null}};
  store.cryptoWallet.admin=async(...args)=>{calls.push(args);return answer(args[0] as string);};
  const app=express();installFinanceAdmin(app,store,{FINANCE_ADMIN_ACCOUNT_IDS:owner.account.id},{confirmation:asking(store)});const server=await listen(app);
  const headers:Record<string,string>={Cookie:'royal_session='+owner.token,'Content-Type':'application/json',Origin:'http://localhost:5173','x-royal-admin-account':owner.account.id};
  const post=(path:string,body:unknown)=>fetch(server.url+'/api/admin/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  try{
    const read=await(await fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+owner.token,Origin:'http://localhost:5173'}})).json();
    assert.equal(read.payouts.approvals[0].playerName,'Oleg_Sokolov');assert.equal(read.payouts.recent[1].playerName,undefined);
    assert.deepEqual(read.payouts.networks[0].queue.inflight.payout,{...flying,playerName:'Oleg_Sokolov',playerEmail:'payout-player@example.test'});
    assert.equal(read.payouts.networks[1].queue.inflight,null);
    status={...status,payouts:{...status.payouts,approvals:'x'}};
    assert.equal((await fetch(server.url+'/api/admin/chain',{headers:{Cookie:'royal_session='+owner.token,Origin:'http://localhost:5173'}})).status,503);
    const reason='Игрок известен, сумма сверена';
    const approve={id:randomUUID(),payoutId,playerId:player.account.id,reason:' '+reason+' '};
    for(const body of [{...approve,payoutId:'x'},{...approve,reason:'abcd'},{...approve,extra:1}]){
      const response=await post('chain/payouts/approve',body);assert.equal(response.status,400);assert.match((await response.json()).error,/от 5 до 500 символов/);
    }
    await unconfirmed(await post('chain/payouts/approve',approve));await confirmed(store,owner);
    calls.length=0;
    let response=await post('chain/payouts/approve',approve);assert.equal(response.status,200);
    assert.deepEqual(calls,[['chain-payout-approve',owner.account.id,{commandId:approve.id,payoutId,playerId:player.account.id,reason}]]);
    const command=(await store.financeAdmin.db.prepare('SELECT * FROM finance_admin_commands WHERE id=?').get(approve.id))!;
    assert.deepEqual([command.player_id,command.actor_id,command.source,command.action,command.state],[player.account.id,owner.account.id,'chain','chain-payout-approve','completed']);
    response=await post('chain/payouts/approve',approve);assert.deepEqual(await response.json(),{ok:true,replayed:true});assert.equal(calls.length,1);
    const reject={...approve,id:randomUUID(),reason:'Адрес не принадлежит игроку'};
    response=await post('chain/payouts/reject',reject);assert.equal(response.status,200);assert.equal(calls[1][0],'chain-payout-reject');
    const resume={id:randomUUID(),network:'base-sepolia',stopSeq:2,reason:'Ключ перенесён на новый кошелёк'};
    assert.equal((await post('chain/payouts/resume',{...resume,stopSeq:0})).status,400);
    response=await post('chain/payouts/resume',resume);assert.equal(response.status,200);
    assert.deepEqual(calls[2],['chain-payout-resume',owner.account.id,{commandId:resume.id,network:'base-sepolia',stopSeq:2,reason:resume.reason}]);
    const resumed=(await store.financeAdmin.db.prepare('SELECT player_id,action FROM finance_admin_commands WHERE id=?').get(resume.id))!;
    assert.deepEqual([resumed.player_id,resumed.action],[owner.account.id,'chain-payout-resume']);
    // «Отметить выплаченным»: the hash travels in lower case, the audit names the payout and the transaction.
    const txHash='0x'+'AB'.repeat(32),mark={id:randomUUID(),payoutId,playerId:player.account.id,txHash,reason:'Перевод найден в обозревателе'};
    for(const body of [{...mark,txHash:'0x12'},{...mark,txHash:undefined},{...mark,reason:'abcd'}]){
      const bad=await post('chain/payouts/mark-paid',body);assert.equal(bad.status,400);assert.match((await bad.json()).error,/хеш транзакции/);
    }
    
    response=await post('chain/payouts/mark-paid',mark);assert.equal(response.status,200);
    assert.deepEqual(calls[3],['chain-payout-mark-paid',owner.account.id,{commandId:mark.id,payoutId,playerId:player.account.id,txHash:txHash.toLowerCase(),reason:mark.reason}]);
    const marked=(await store.financeAdmin.db.prepare('SELECT player_id,action,body FROM finance_admin_commands WHERE id=?').get(mark.id))!;
    assert.deepEqual([marked.player_id,marked.action],[player.account.id,'chain-payout-mark-paid']);
    assert.match(String(marked.body),new RegExp(txHash.toLowerCase()));
    // «Отменить зависший вывод».
    const cancel={id:randomUUID(),payoutId,playerId:player.account.id,reason:'Вывод не попадает в блок'};
    assert.equal((await post('chain/payouts/cancel-stuck',{...cancel,txHash})).status,400);
    response=await post('chain/payouts/cancel-stuck',cancel);assert.equal(response.status,200);
    assert.deepEqual(calls[4],['chain-payout-cancel-stuck',owner.account.id,{commandId:cancel.id,payoutId,playerId:player.account.id,reason:cancel.reason}]);
    const cancelled=(await store.financeAdmin.db.prepare('SELECT action FROM finance_admin_commands WHERE id=?').get(cancel.id))!;
    assert.equal(cancelled.action,'chain-payout-cancel-stuck');
  }finally{await server.close();await store.close();}
});
