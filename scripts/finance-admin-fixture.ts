import express from 'express';
import { randomUUID } from 'node:crypto';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { installFinanceAdmin } from '../server/admin/routes';
import { installNilePlay } from '../server/nilePlayRoutes';
import { createNilePlayServer } from '../server/finance/nile-play-service';
import { playTestSetup } from '../server-tests/finance/helpers/nile-play-fixture';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { CryptoError } from '../server/crypto/config';
import { gameAccountId } from '../src/shared/nileWallet';
import { chainResetAt,chainUtcDay,type ChainAlertRow,type ChainGatewayStatus,type ChainNetworkStatus,type ChainProviderUsage,type ChainReviewRow,type ChainUsageKind } from '../src/shared/chainGatewayAdmin';

if(process.env.NODE_ENV!=='test')throw new Error('The admin browser fixture requires an isolated test database');
await accounts.ready;
const owner=await accounts.login('owner@admin-fixture.test','Fixture-admin-password-42!'),player=await accounts.login('player@admin-fixture.test','Fixture-player-password-42!');
await accounts.rename(owner.account.id,'Владелец');await accounts.rename(player.account.id,'Мария Волкова');
process.env.FINANCE_ADMIN_ACCOUNT_IDS=owner.account.id;
const nile=await playTestSetup(':memory:',()=>Math.floor(Math.random()*5));
await nile.ledger.claim(player.account.id,await nile.ledger.invite('player'));
for(let i=0;i<12;i++)await nile.ledger.spin(player.account.id,{id:randomUUID(),stakeUnits:i%3?'1000000':'2000000'});
const socket=process.platform==='win32'?'\\\\.\\pipe\\royal-admin-'+randomUUID():'/tmp/royal-admin-'+randomUUID()+'.sock';
process.env.NILE_PLAY_SOCKET_FILE=socket;
const financial=createNilePlayServer(nile.ledger);await new Promise<void>(resolve=>financial.listen(socket,resolve));
// A synthetic own crypto gateway in memory, only for the two gateway actions: Base Sepolia is halted by a receipt mismatch,
// Polygon Amoy is over its daily request budget, one deposit of the player waits on review, and three alerts are saved.
const started=Date.now(),hour=3600000,usage=(budget:number,byKind:Partial<Record<ChainUsageKind,number>>,failed=0):ChainProviderUsage=>{
  const kinds={chain:0,head:0,search:0,safety:0,retry:0,receipt:0,...byKind};return{budget,requests:Object.values(kinds).reduce((a,b)=>a+b,0),failed,byKind:kinds};
};
const disputed='base-sepolia:0x'+'7c4e9a1b'.repeat(8)+':3',reviewed='0x'+'3fa85f64'.repeat(8);
const network=(id:string,name:string,rest:Partial<ChainNetworkStatus>):ChainNetworkStatus=>({id,name,halt:null,limited:false,usage:{primary:usage(100000,{}),secondary:usage(100000,{})},
  searches:{active:0,due:0},pending:{count:0,stuck:0,oldestAt:null},skipped:{open:0,stuck:0,oldestAt:null},review:{count:0,units:'0',recent:0},
  safety:{running:false,startedAt:null,nextAt:started+20*hour},...rest});
const networks=[
  network('base-sepolia','Base Sepolia',{halt:{seq:1,kind:'receipt-mismatch',reason:'providers disagree on transfer '+disputed,at:started-2*hour},
    usage:{primary:usage(100000,{chain:4,head:9200,search:7400,retry:12,receipt:640},38),secondary:usage(100000,{chain:4,head:9200,safety:2100,receipt:85},3)},
    searches:{active:3,due:1},pending:{count:1,stuck:0,oldestAt:started-2*hour},review:{count:1,units:'25000000',recent:1}}),
  network('polygon-amoy','Polygon Amoy',{limited:true,usage:{primary:usage(100000,{chain:2,head:18400,search:80100,receipt:1498}),secondary:usage(100000,{chain:2,head:18400,safety:31000,receipt:2300},12)},
    searches:{active:14,due:9},pending:{count:2,stuck:0,oldestAt:started-20*60000}}),
];
const reviews:ChainReviewRow[]=[{id:'base-sepolia:'+reviewed+':0',network:'base-sepolia',playerId:player.account.id,token:'USDC',units:'25000000',txHash:reviewed,createdAt:started-3*hour}];
const alert=(id:number,network:string,key:string,code:ChainAlertRow['code'],params:ChainAlertRow['params'],at:number,repeats=1):ChainAlertRow=>({id,day:chainUtcDay(at),network,key,code,params,firstAt:at,lastAt:at,repeats});
const alerts:ChainAlertRow[]=[
  alert(1,'base-sepolia','review:'+reviews[0].id,'review',{deposit:reviews[0].id,units:'25000000',token:'USDC',cause:'ledger',detail:'Пополнение превышает лимит кошелька.'},started-3*hour),
  alert(2,'base-sepolia','halt:1','halt',{seq:1,kind:'receipt-mismatch',reason:'providers disagree on transfer '+disputed},started-2*hour),
  alert(3,'polygon-amoy','budget-100:primary','budget-100',{role:'primary',used:100000,budget:100000},started-40*60000),
];
const resumes=new Map<string,{network:string;haltSeq:number;actorId:string;reason:string}>();
const gatewayStatus=():ChainGatewayStatus=>{const now=Date.now();return structuredClone({enabled:true,generatedAt:now,day:chainUtcDay(now),resetAt:chainResetAt(now),networks,reviews,reviewTotal:reviews.length,
  alerts:[...alerts].sort((a,b)=>b.lastAt-a.lastAt||b.id-a.id),unsavedAlerts:0});};
// The same order of checks as ChainDepositStore.resumeHalt: the command first, then the halt it names.
const resumeHalt=(actorId:string,value:unknown)=>{
  const v=value as Record<string,any>;
  if(!v||Object.keys(v).sort().join(',')!=='commandId,haltSeq,network,reason'||!gameAccountId(v.commandId))throw new CryptoError(400,'Некорректный запрос возобновления сети.');
  const done=resumes.get(v.commandId);
  if(done){
    if(done.network===v.network&&done.haltSeq===v.haltSeq&&done.actorId===actorId&&done.reason===v.reason)return{network:v.network,haltSeq:v.haltSeq,resumed:true,replayed:true};
    throw new CryptoError(409,'Номер действия уже использован с другими параметрами.');
  }
  const n=networks.find(n=>n.id===v.network);if(!n)throw new CryptoError(400,'Неизвестная сеть.');
  if(!n.halt)throw new CryptoError(409,'Сеть уже работает. Обнови состояние шлюза.');
  if(n.halt.seq!==v.haltSeq)throw new CryptoError(409,'Сеть остановлена заново по другой причине. Обнови состояние шлюза и проверь новую причину.');
  n.halt=null;resumes.set(v.commandId,{network:n.id,haltSeq:v.haltSeq,actorId,reason:v.reason});
  alerts.push(alert(alerts.length+1,n.id,'resume:'+v.commandId,'resume',{seq:v.haltSeq,reason:v.reason},Date.now()));
  return{network:n.id,haltSeq:v.haltSeq,resumed:true,replayed:false};
};
const paymentAdmin=accounts.cryptoWallet.admin.bind(accounts.cryptoWallet);
accounts.cryptoWallet.admin=async(action,actorId,value)=>action==='chain-status'?gatewayStatus():action==='chain-resume'?resumeHalt(actorId,value):paymentAdmin(action,actorId,value);
const app=express();installAuth(app);installFinanceAdmin(app);installNilePlay(app,socket);
app.get('/healthz',(_req,res)=>res.json({ok:true}));
const server=app.listen(2594,'127.0.0.1');
const sync=setInterval(async()=>{try{await nile.ledger.sync(nile.source,await nile.reconciliation());}catch{}},20000);sync.unref();
console.log('Admin fixture ready on 2594 with synthetic accounts and isolated Nile funds.');
const stop=async()=>{clearInterval(sync);server.close();financial.close();await nile.close();await accounts.close();process.exit(0);};
process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
