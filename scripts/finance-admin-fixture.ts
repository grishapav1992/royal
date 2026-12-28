import {ChainCasino} from '../server/chain-gateway/casino';
import {ChainReserve} from '../server/chain-gateway/reserve';
import {pad,selector} from './crypto-gateway/safe-abi';
import {safePayments} from '../server-tests/chain-gateway/safe-payments';
import {DESTINATION} from '../server-tests/chain-gateway/safe-fixture';
import {signHash} from '../server-tests/chain-gateway/launch-fixture';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { installFinanceAdmin } from '../server/admin/routes';
import { installPromoCodes } from '../server/promo/routes';
import { CryptoStore } from '../server/crypto/store';
import { paymentFinanceReport } from '../server/admin/paymentFinance';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { CryptoError } from '../server/crypto/config';
import { gameAccountId } from '../src/shared/nileWallet';
import { PostgresDatabase } from '../server/database';
import { applySchemaMigration } from '../server/database-migrations';
import { ChainLimits } from '../server/chain-gateway/limits';
import { LIMITS_MIGRATION,LIMITS_SHARE_MIGRATION } from '../server/chain-gateway/limits-schema';
import { chainResetAt,chainUtcDay,type ChainAlertRow,type ChainDepositCheckRow,type ChainFrozenRow,type ChainGatewayStatus,type ChainNetworkStatus,type ChainPayoutNetworkStatus,type ChainPayoutRow,type ChainPayoutStatus,type ChainProviderUsage,type ChainReviewRow,type ChainSweepNetworkStatus,type ChainSweepRow,type ChainUsageKind } from '../src/shared/chainGatewayAdmin';

if(process.env.NODE_ENV!=='test')throw new Error('The admin browser fixture requires an isolated test database');
await accounts.ready;
// Two owners: the server takes ten confirmed actions a minute from each, and the first test alone makes six.
const cashOwner=await accounts.login('cash-owner@admin-fixture.test');
const owner=await accounts.login('owner@admin-fixture.test'),player=await accounts.login('player@admin-fixture.test');
await accounts.rename(owner.account.id,'Orion');await accounts.rename(player.account.id,'Maria_Volkova');
process.env.FINANCE_ADMIN_ACCOUNT_IDS=owner.account.id+','+cashOwner.account.id;
// The cashier itself, on test coins: the player's deposit, twelve games of the released ledger format and 500 USDC in the casino wallet.
const cashDb=new PostgresDatabase(':memory:');await cashDb.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');await cashDb.prepare('INSERT INTO accounts VALUES(?)').run(player.account.id);
const cashier=new CryptoStore(cashDb,undefined,undefined,undefined,true);await cashier.ready;
cashier.reserve={wallets:async()=>500000000n,shown:async()=>({units:500000000n,at:Date.now()}),recorded:async()=>({units:0n,waiting:0n}),test:true};
await cashier.creditChainDeposit(player.account.id,randomUUID(),'base-sepolia:0x'+'5d'.repeat(32)+':0','100000000',{currency:'usdc',network:'base-sepolia',address:'0x'+'2f'.repeat(20),memo:'',txHash:'0x'+'5d'.repeat(32)},async()=>{});
for(let i=0;i<12;i++){
  const id=randomUUID(),stakeUnits=i%3?'1000000':'2000000',payoutUnits=i%4?'0':'5000000';
  await cashDb.prepare('INSERT INTO crypto_rounds(id,account_id,request_key,result,created_at) VALUES (?,?,?,?,?)').run(id,player.account.id,'fixture-'+i,JSON.stringify({gameId:'royal-coins',stakeUnits,payoutUnits}),Date.now()-i*60000);
}
Object.assign(accounts.cryptoWallet.config,{url:'http://127.0.0.1:9'});
// A synthetic own crypto gateway in memory, only for the two gateway actions: Base Sepolia is halted by a receipt mismatch,
// Polygon Amoy is over its daily request budget, one deposit of the player waits on review, and five alerts are saved.
// Sweeping: Base Sepolia has a sweep waiting for its block, an address the issuer froze and one it emptied, and a sweep another
// transaction of the gas payer took over; Polygon Amoy waits for gas; Arbitrum Sepolia has been retrying a failing step for 45 minutes.
// The 7-day counts (key.recent, frozen.emptied) are those the payment service reports; the lists below hold the same events.
const started=Date.now(),hour=3600000,usage=(budget:number,byKind:Partial<Record<ChainUsageKind,number>>,failed=0):ChainProviderUsage=>{
  const kinds={chain:0,head:0,search:0,safety:0,retry:0,receipt:0,sweep:0,payout:0,again:0,...byKind};return{budget,requests:Object.values(kinds).reduce((a,b)=>a+b,0),failed,byKind:kinds};
};
const disputed='base-sepolia:0x'+'7c4e9a1b'.repeat(8)+':3',reviewed='0x'+'3fa85f64'.repeat(8);
const payer='0x5b38da6a701c568545dcfcb03fcb875f56beddc4',treasury='0x9d7f74d0c41e726ec95884e0e97fa6129e3b5e99',frozenAddress='0x'+'4e2a91c7'.repeat(5),emptiedAddress='0x'+'8b1d07e3'.repeat(5);
const sweep=(rest:Partial<ChainSweepNetworkStatus>):ChainSweepNetworkStatus=>({enabled:true,payer,treasury,symbol:'ETH',batchUnits:'500000000',maxWaitHours:72,maxFeeGwei:'0.5',
  wait:null,tokenWaits:[],gas:{balanceWei:null,checkedAt:null,lowWei:'10000000000000000',perSweepWei:null,reserveWei:null},waiting:[],open:null,frozen:{count:0,recent:0,emptied:0},
  foreign:{recent:0},key:{recent:0},week:{sweeps:0,units:'0',feeWei:'0'},...rest});
const network=(id:string,name:string,rest:Partial<ChainNetworkStatus>):ChainNetworkStatus=>({id,name,halt:null,limited:false,usage:{primary:usage(100000,{}),secondary:usage(100000,{})},
  searches:{active:0,due:0},pending:{count:0,stuck:0,oldestAt:null},skipped:{open:0,stuck:0,oldestAt:null},review:{count:0,units:'0',recent:0},
  safety:{running:false,startedAt:null,nextAt:started+20*hour},...rest});
const networks=[
  network('base-sepolia','Base Sepolia',{halt:{seq:1,kind:'receipt-mismatch',reason:'providers disagree on transfer '+disputed,at:started-2*hour},
    usage:{primary:usage(100000,{chain:4,head:9200,search:7400,retry:12,receipt:640,sweep:46},38),secondary:{...usage(100000,{chain:4,head:9200,safety:2100,receipt:85,sweep:12,again:21},3),spare:{state:'works',since:started-hour,failingSince:null}}},
    searches:{active:3,due:1},pending:{count:1,stuck:0,oldestAt:started-2*hour},review:{count:1,units:'25000000',recent:1},
    sweep:sweep({gas:{balanceWei:'18400000000000000',checkedAt:started-40*60000,lowWei:'10000000000000000',perSweepWei:'41000000000000',reserveWei:'98400000000000'},
      waiting:[{token:'USDC',units:'35000000',addresses:2,oldestAt:started-5*hour},{token:'USDT',units:'12750000',addresses:1,oldestAt:started-26*hour}],
      open:{id:12,token:'USDC',nonce:4,addresses:3,expectedUnits:'187500000',attempts:2,txHash:'0x'+'a1c3e5f7'.repeat(8),createdAt:started-25*60000,acceptedAt:started-24*60000,minedBlock:null},
      frozen:{count:2,recent:2,emptied:1},foreign:{recent:1},key:{recent:1},week:{sweeps:6,units:'1240500000',feeWei:'246000000000000'}})}),
  network('polygon-amoy','Polygon Amoy',{limited:true,usage:{primary:usage(100000,{chain:2,head:18400,search:80100,receipt:1498}),secondary:usage(100000,{chain:2,head:18400,safety:31000,receipt:2300,sweep:9},12)},
    searches:{active:14,due:9},pending:{count:2,stuck:0,oldestAt:started-20*60000},
    sweep:sweep({symbol:'POL',maxFeeGwei:'120',wait:{reason:'gas',since:started-50*60000,until:started+25*60000},
      gas:{balanceWei:'3500000000000000000',checkedAt:started-5*60000,lowWei:'20000000000000000000',perSweepWei:'640000000000000000',reserveWei:'4100000000000000000'},
      waiting:[{token:'USDT',units:'820000000',addresses:14,oldestAt:started-30*hour}],week:{sweeps:2,units:'410000000',feeWei:'1210000000000000000'}})}),
  network('arbitrum-sepolia','Arbitrum Sepolia',{risk:{mode:'misttrack',holdScore:71,checking:1,review:3,crediting:1,frozen:1,units:'48500000',addresses:3,stranded:{units:'52000000',addresses:1}},usage:{primary:usage(100000,{chain:2,head:6100,search:2300,receipt:210,sweep:180},64),secondary:usage(100000,{chain:2,head:6100,safety:900,receipt:40,sweep:22})},
    sweep:sweep({wait:{reason:'retry',since:started-45*60000,until:started+60000},
      gas:{balanceWei:'4000000000000000',checkedAt:started-2*hour,lowWei:'1000000000000000',perSweepWei:'360000000000',reserveWei:'1200000000000'},
      waiting:[{token:'USDC',units:'230000000',addresses:4,oldestAt:started-3*hour}],week:{sweeps:3,units:'96000000',feeWei:'1080000000000'}})}),
];
// Deposits the risk check holds on Arbitrum Sepolia: a sender scored at the threshold, MistTrack silent for an hour, one being checked,
// one the owner froze, one the owner credited that the service is still finishing, and a later transfer to the frozen address. The other
// networks skip the check (test networks); Polygon Amoy has a freeze whose address holds no credited money.
// The freeze gave the player a new address 28 hours ago; the USDT transfer silent for an hour went to the old address and a sweep had
// already moved it to the casino wallet. 52 USD credited to the player stays on the frozen address for good (stranded); a freeze of the
// first transfer would leave 15 USD credited on the player's current address.
for(const n of networks)n.risk??={mode:'testnet-skip',holdScore:71,checking:0,review:0,crediting:0,frozen:n.id==='polygon-amoy'?1:0,units:'0',addresses:0,stranded:{units:'0',addresses:0}};
const depositKey=(n:number)=>'arbitrum-sepolia:0x'+(n.toString(16).padStart(2,'0')+'d3e1f0a9').repeat(6)+'d3e1:2';
const depositCheck=(n:number,state:ChainDepositCheckRow['state'],units:string,ago:number,rest:Partial<ChainDepositCheckRow>={}):ChainDepositCheckRow=>({id:depositKey(n),
  network:'arbitrum-sepolia',playerId:player.account.id,token:'USDC',units,sender:'0x'+(n.toString(16).padStart(2,'0')+'7b0c5e1f').repeat(4),
  txHash:depositKey(n).split(':')[1],state,score:null,level:'',cause:null,error:null,attempts:1,createdAt:started-ago,heldAt:null,decision:null,decidedAt:null,
  swept:false,sweeping:false,addressReplacedAt:null,addressReplacedByThis:false,newAddressAt:null,foundAt:started-ago,uncollectedUnits:'0',addressFrozen:false,...rest});
const depositChecks:ChainDepositCheckRow[]=[
  depositCheck(1,'review','30000000',50*60000,{score:85,level:'High',cause:'score',heldAt:started-49*60000,uncollectedUnits:'15000000'}),
  depositCheck(2,'review','12500000',2*hour,{token:'USDT',cause:'no-answer',error:'http-500',attempts:8,heldAt:started-hour,swept:true,addressReplacedAt:started-28*hour}),
  depositCheck(3,'checking','5000000',3*60000,{error:'unreachable'}),
  depositCheck(4,'frozen','40000000',30*hour,{score:96,level:'Severe',cause:'score',heldAt:started-30*hour,decision:'freeze',decidedAt:started-28*hour,
    addressReplacedAt:started-28*hour,addressReplacedByThis:true,newAddressAt:started-28*hour}),
  depositCheck(5,'review','8000000',3*hour,{cause:'no-answer',error:'budget',attempts:0,heldAt:started-2*hour,decision:'credit',decidedAt:started-10*60000}),
  depositCheck(6,'review','6000000',20*60000,{score:80,level:'High',cause:'score',heldAt:started-19*60000,addressReplacedAt:started-28*hour,
    uncollectedUnits:'52000000',addressFrozen:true}),
];
const reviews:ChainReviewRow[]=[{id:'base-sepolia:'+reviewed+':0',network:'base-sepolia',playerId:player.account.id,token:'USDC',units:'25000000',txHash:reviewed,createdAt:started-3*hour}];
const sweepRow=(id:number,network:string,token:string,addresses:number,state:ChainSweepRow['state'],rest:Partial<ChainSweepRow>):ChainSweepRow=>({id,network,token,addresses,
  expectedUnits:'0',sweptUnits:null,feeWei:null,state,endReason:null,txHash:'0x'+id.toString(16).padStart(2,'0').repeat(32),createdAt:started-(13-id)*3*hour,endedAt:null,...rest});
const sweeps:ChainSweepRow[]=[
  sweepRow(12,'base-sepolia','USDC',3,'open',{expectedUnits:'187500000',txHash:networks[0].sweep!.open!.txHash,createdAt:started-25*60000}),
  sweepRow(11,'base-sepolia','USDC',5,'final',{expectedUnits:'312000000',sweptUnits:'312000000',feeWei:'52000000000000',endedAt:started-6*hour}),
  sweepRow(10,'polygon-amoy','USDT',8,'reverted',{expectedUnits:'205000000',feeWei:'610000000000000000',endedAt:started-9*hour}),
  sweepRow(9,'polygon-amoy','USDT',8,'released',{expectedUnits:'205000000',endReason:'rejected',endedAt:started-12*hour}),
  sweepRow(8,'base-sepolia','USDT',2,'released',{expectedUnits:'40000000',endReason:'foreign',endedAt:started-15*hour}),
  sweepRow(7,'arbitrum-sepolia','USDC',4,'final',{expectedUnits:'96000000',sweptUnits:'96000000',feeWei:'360000000000',endedAt:started-17*hour}),
];
const frozen:ChainFrozenRow[]=[{network:'base-sepolia',token:'USDC',address:frozenAddress,playerId:player.account.id,units:'12500000',since:started-2*24*hour,checkedAt:started-3*hour},
  {network:'base-sepolia',token:'USDT',address:emptiedAddress,playerId:player.account.id,units:'40000000',since:started-4*24*hour,checkedAt:started-20*hour,emptiedAt:started-20*hour}];
const alert=(id:number,network:string,key:string,code:ChainAlertRow['code'],params:ChainAlertRow['params'],at:number,repeats=1):ChainAlertRow=>({id,day:chainUtcDay(at),network,key,code,params,firstAt:at,lastAt:at,repeats});
const alerts:ChainAlertRow[]=[
  alert(1,'base-sepolia','review:'+reviews[0].id,'review',{deposit:reviews[0].id,units:'25000000',token:'USDC',cause:'ledger',detail:'Пополнение превышает лимит кошелька.'},started-3*hour),
  alert(2,'base-sepolia','halt:1','halt',{seq:1,kind:'receipt-mismatch',reason:'providers disagree on transfer '+disputed},started-2*hour),
  alert(3,'polygon-amoy','budget-100:primary','budget-100',{role:'primary',used:100000,budget:100000},started-40*60000),
  alert(4,'base-sepolia','sweep-frozen:USDC:'+frozenAddress,'sweep-frozen',{token:'USDC',address:frozenAddress,units:'12500000'},started-2*24*hour),
  alert(5,'polygon-amoy','sweep-gas-empty','sweep-gas-empty',{needed:'4100000000000000000',balance:'3500000000000000000',symbol:'POL'},started-50*60000,5),
  alert(6,'base-sepolia','sweep-key:3','sweep-key',{nonce:'3'},started-15*hour),
  alert(7,'base-sepolia','sweep-emptied:USDT:'+emptiedAddress,'sweep-emptied',{token:'USDT',address:emptiedAddress,units:'40000000'},started-20*hour),
];
// Payouts to players: Base Sepolia is stopped by a foreign transaction of the casino wallet and holds two payouts for a decision
// (amount above the automatic limit, a high risk score); Polygon Amoy lacks coins for the next payout, its gas is below the threshold,
// a transaction has been out of a block for two hours and a transfer of a payout was found on the chain without a record;
// Arbitrum Sepolia refused its payout settings. Decisions follow the checks of server/chain-gateway/payouts.ts.
const casino='0x2f1a8c0e6b3d4957a8c1e0f2d3b4a5968778695a',payoutAddress='0x71c7656ec7ab88b098defb751b7401b5f6d8976f';
const payoutId=(n:number)=>`7a${n}b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4${n}`;
const payoutTx=(n:number)=>'0x'+(n.toString(16).padStart(2,'0')+'5e7d9c1b').repeat(6)+'5e7d';
const payoutRow=(n:number,network:string,token:string,units:string,state:ChainPayoutRow['state'],ago:number,rest:Partial<ChainPayoutRow>={}):ChainPayoutRow=>({id:payoutId(n),network,
  playerId:player.account.id,token,address:payoutAddress,units,state,approval:null,review:[],checks:{blacklist:'clean',sanctions:'clean',risk:'skipped',checkedAt:started-ago+60000},
  txHash:null,endReason:null,createdAt:started-ago,endedAt:null,signed:false,evidence:null,cancelRequestedAt:null,...rest});
const found=payoutTx(3);
const payoutRows:ChainPayoutRow[]=[
  payoutRow(1,'base-sepolia','USDC','120000000','approval',40*60000,{review:['manual'],deposited:{from:'300000000',total:'300000000',unknown:'0'}}),
  payoutRow(2,'base-sepolia','USDT','75500000','approval',70*60000,{deposited:{from:'11000000',total:'311000000',unknown:'0'},review:['manual','risk'],checks:{blacklist:'clean',sanctions:'clean',risk:{score:82,level:'High'},checkedAt:started-69*60000}}),
  // Back with the owner the approval is cleared, as payouts.ts does when it hands a payout to the owner.
  payoutRow(3,'polygon-amoy','USDT','40000000','approval',5*hour,{deposited:{from:'0',total:'45000000',unknown:'5000000'},review:['transfer'],signed:true,evidence:{kind:'transfer',txHash:found,block:18234567}}),
  payoutRow(4,'polygon-amoy','USDT','60000000','sending',3*hour,{approval:'auto',signed:true}),
  payoutRow(5,'base-sepolia','USDC','30000000','queued',2*hour,{approval:'owner'}),
  payoutRow(6,'base-sepolia','USDC','25000000','paid',8*hour,{approval:'auto',signed:true,txHash:payoutTx(6),endedAt:started-7*hour}),
  payoutRow(7,'base-sepolia','USDT','300000000','rejected',10*hour,{checks:{blacklist:'clean',sanctions:'listed',checkedAt:started-10*hour},endReason:'check-sanctions',endedAt:started-10*hour}),
  payoutRow(8,'polygon-amoy','USDT','15000000','cancelled',12*hour,{endReason:'player',endedAt:started-11*hour}),
];
const payoutNetwork=(id:string,name:string,rest:Partial<ChainPayoutNetworkStatus>):ChainPayoutNetworkStatus=>({id,name,enabled:true,block:null,blockDetail:null,treasury:casino,
  signer:'key-file',risk:'testnet-skip',symbol:'ETH',stop:null,wait:null,balances:{tokens:[],gasWei:null,lowGasWei:null,checkedAt:null},
  queue:{checking:0,approval:0,queued:0,queuedUnits:'0',inflight:null},
  limits:{minUnits:'5000000',maxUnits:'1000000000',playerDailyUnits:'2000000000',casinoDailyUnits:'10000000000',autoApproveUnits:'0',riskReviewScore:75,
    casinoUsedUnits:'2450000000',casinoSentUnits:'1830000000'},...rest});
const payoutNetworks:ChainPayoutNetworkStatus[]=[
  payoutNetwork('base-sepolia','Base Sepolia',{block:'stopped',stop:{seq:1,reason:'foreign transaction 0x'+'d4c3b2a1'.repeat(8)+' at nonce 7',at:started-90*60000},
    balances:{tokens:[{token:'USDC',units:'1500000000'},{token:'USDT',units:'820500000'}],gasWei:'18400000000000000',lowGasWei:'10000000000000000',checkedAt:started-10*60000},
    queue:{checking:0,approval:2,queued:1,queuedUnits:'30000000',inflight:null},
    // 30 % of the 2 320,50 in the wallet and the 200 it paid today.
    limits:{minUnits:'5000000',maxUnits:'1000000000',playerDailyUnits:'2000000000',casinoDailyUnits:'10000000000',autoApproveUnits:'0',riskReviewScore:75,
      casinoUsedUnits:'185000000',casinoSentUnits:'200000000',casinoShareUnits:'30000000',casinoDayUnits:'756150000'}}),
  payoutNetwork('polygon-amoy','Polygon Amoy',{symbol:'POL',wait:{reason:'tokens',since:started-35*60000},
    balances:{tokens:[{token:'USDT',units:'12400000'}],gasWei:'3500000000000000000',lowGasWei:'20000000000000000000',checkedAt:started-5*60000},
    // Not seen in a block yet: no hash, as the payment service reports it. The in-flight payout comes with its own row.
    queue:{checking:1,approval:1,queued:0,queuedUnits:'0',inflight:{id:payoutId(4),nonce:18,attempts:3,txHash:null,signedAt:started-2*hour,seenBlock:null,cancelRequestedAt:null,
      payout:payoutRows[3]}},
    limits:{minUnits:'5000000',maxUnits:'500000000',playerDailyUnits:'1000000000',casinoDailyUnits:'2000000000',autoApproveUnits:'100000000',riskReviewScore:75,
      casinoUsedUnits:'1720000000',casinoSentUnits:'2000000000'}}),
  payoutNetwork('arbitrum-sepolia','Arbitrum Sepolia',{enabled:false,block:'settings',blockDetail:'payout.maxUnits must not be below payout.minUnits',treasury:null,signer:null,risk:null,limits:null}),
];
alerts.push(
  alert(8,'base-sepolia','payout-key:7','payout-key',{nonce:'7'},started-90*60000),
  alert(9,'base-sepolia','payout-approval:'+payoutId(1),'payout-approval',{payout:payoutId(1),units:'120000000',token:'USDC',reasons:'manual'},started-39*60000),
  alert(10,'polygon-amoy','payout-tokens','payout-tokens',{payout:payoutId(5),token:'USDT',needed:'30000000',balance:'12400000'},started-35*60000,4),
  alert(11,'polygon-amoy','payout-stuck:'+payoutId(4),'payout-stuck',{payout:payoutId(4)},started-hour),
  alert(12,'arbitrum-sepolia','payout-settings','payout-settings',{cause:'settings',detail:'payout.maxUnits must not be below payout.minUnits'},started-6*hour),
  alert(13,'polygon-amoy','payout-found:'+payoutId(3),'payout-found',{payout:payoutId(3),units:'40000000',token:'USDT'},started-4*hour),
  alert(14,'arbitrum-sepolia','deposit-held:'+depositKey(1),'deposit-held',{deposit:depositKey(1),units:'30000000',token:'USDC',cause:'score',score:85,level:'High'},started-49*60000));
const resumes=new Map<string,{network:string;haltSeq:number;actorId:string;reason:string}>();
const payoutStatus=():ChainPayoutStatus=>{const approvals=payoutRows.filter(r=>r.state==='approval').sort((a,b)=>a.createdAt-b.createdAt);
  // The stuck payout 4 is left out of the latest list, as if fifty newer payouts came after it: its card comes from the network's in-flight row.
  return{networks:payoutNetworks,approvals,approvalTotal:approvals.length,recent:payoutRows.filter(r=>r.id!==payoutId(4)).sort((a,b)=>b.createdAt-a.createdAt),
    // The UK list has not been confirmed for a day and a half: a warning on the way to a stop.
    sanctions:{configured:true,count:1284,fileAt:started-30*hour,loadedAt:started-hour,error:null,lists:[
      {list:'ofac',state:'fresh',count:127,published:'2026-12-17',checkedAt:started-hour,staleAt:started+71*hour,fault:null},
      {list:'uk',state:'unconfirmed',count:6,published:'2026-12-16',checkedAt:started-36*hour,staleAt:started+36*hour,fault:'timeout'}]}};};
const gatewayStatus=():ChainGatewayStatus=>{const now=Date.now();return structuredClone({enabled:true,generatedAt:now,day:chainUtcDay(now),resetAt:chainResetAt(now),networks,reviews,reviewTotal:reviews.length,
  alerts:[...alerts].sort((a,b)=>b.lastAt-a.lastAt||b.id-a.id),unsavedAlerts:0,sweeps,frozen,payouts:payoutStatus(),
  depositChecks:depositChecks.filter(r=>r.state!=='frozen'||now-r.decidedAt!<7*24*hour),depositCheckTotal:depositChecks.filter(r=>r.state==='review'&&r.decision===null).length,
  // Telegram has been silent for a minute: the line under the alerts says so, the attention list does not yet.
  telegram:{lastSentAt:started-3*hour,waiting:2,fault:{cause:'timeout',since:now-60000,retryAt:now+60000}},depositRiskUsage:{requests:4120,budget:5000}});};
// The owner's decision on a held deposit with the payment service's checks and texts (ChainDepositStore.decideDeposit): credit sends it the
// normal way (here it leaves the list), freeze is final.
const depositCommands=new Map<string,{key:string;result:Record<string,unknown>}>();
const depositAction=(action:string,actorId:string,value:unknown)=>{
  // No deposit of the fixture rolled back after the safe block, so «Разбор завершён» finds none (ChainDepositStore.resolveRollback).
  if(action==='chain-deposit-resolve')throw new CryptoError(404,'Пополнение не найдено. Обнови список.');
  const v=value as Record<string,any>,decision=action==='chain-deposit-credit'?'credit':'freeze';
  if(!v||Object.keys(v).sort().join(',')!=='commandId,depositId,playerId,reason'||!gameAccountId(v.commandId))throw new CryptoError(400,'Некорректный запрос владельца.');
  const key=JSON.stringify([decision,actorId,v.depositId,v.playerId,v.reason]),done=depositCommands.get(v.commandId);
  if(done){if(done.key===key)return{...done.result,replayed:true};throw new CryptoError(409,'Номер действия уже использован с другими параметрами.');}
  const r=depositChecks.find(r=>r.id===v.depositId&&r.playerId===v.playerId);if(!r)throw new CryptoError(404,'Пополнение не найдено. Обнови список.');
  if(r.state==='checking')throw new CryptoError(409,'Пополнение ещё проверяется. Обнови список.');
  if(r.state!=='review'||r.decision!==null)throw new CryptoError(409,'Решение по этому пополнению уже принято. Обнови список.');
  const n=networks.find(n=>n.id===r.network)!.risk!;n.review--;n.units=String(BigInt(n.units)-BigInt(r.units));
  // A freeze on the player's current address gives a new one (ChainDepositStore.retireAddress); on an old address nothing changes.
  if(decision==='freeze'){r.state='frozen';r.decision='freeze';r.decidedAt=Date.now();n.frozen++;if(r.addressReplacedAt===null){r.addressReplacedAt=r.decidedAt;r.addressReplacedByThis=true;}}
  else{depositChecks.splice(depositChecks.indexOf(r),1);n.addresses--;}
  const result={id:r.id,decision,state:decision==='freeze'?'frozen':'released',deposit:decision==='freeze'?null:'credited'};
  depositCommands.set(v.commandId,{key,result});return{...result,replayed:false};
};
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
// The owner's payout actions with the payment service's checks and texts: the command number first, then the payout or the stop it names.
const payoutCommands=new Map<string,{key:string;result:Record<string,unknown>}>();
const payoutAction=(action:string,actorId:string,value:unknown)=>{
  const v=value as Record<string,any>,resume=action==='chain-payout-resume',mark=action==='chain-payout-mark-paid';
  const keys=resume?'commandId,network,reason,stopSeq':mark?'commandId,payoutId,playerId,reason,txHash':'commandId,payoutId,playerId,reason';
  if(!v||Object.keys(v).sort().join(',')!==keys||!gameAccountId(v.commandId))throw new CryptoError(400,'Некорректное действие с выводом.');
  const key=JSON.stringify([action,actorId,v.network,v.stopSeq,v.payoutId,v.playerId,v.txHash,v.reason]),done=payoutCommands.get(v.commandId);
  if(done){if(done.key===key)return{...done.result,replayed:true};throw new CryptoError(409,'Номер действия уже использован с другими параметрами.');}
  const now=Date.now();let result:Record<string,unknown>;
  if(resume){
    const n=payoutNetworks.find(n=>n.id===v.network);if(!n)throw new CryptoError(400,'Неизвестная сеть.');
    if(!n.stop)throw new CryptoError(409,'Вывод в сети уже работает. Обнови состояние шлюза.');
    if(n.stop.seq!==v.stopSeq)throw new CryptoError(409,'Вывод остановлен заново. Обнови состояние шлюза и проверь новую причину.');
    n.stop=null;n.block=null;alerts.push(alert(alerts.length+1,n.id,'payout-resume:'+v.commandId,'payout-resume',{seq:v.stopSeq,reason:v.reason},now));
    result={network:n.id,stopSeq:v.stopSeq,resumed:true};
  }else{
    const r=payoutRows.find(r=>r.id===v.payoutId&&r.playerId===v.playerId);if(!r)throw new CryptoError(404,'Вывод не найден.');
    const n=payoutNetworks.find(n=>n.id===r.network)!,open=['checking','approval','queued'].includes(r.state);
    if(action==='chain-payout-approve'){
      if(r.state!=='approval')throw new CryptoError(409,'Вывод уже обработан или ещё проверяется. Обнови список.');
      r.state='queued';r.approval='owner';n.queue.approval--;n.queue.queued++;n.queue.queuedUnits=String(BigInt(n.queue.queuedUnits)+BigInt(r.units));
    }else if(action==='chain-payout-reject'){
      if(!open)throw new CryptoError(409,'Вывод уже отправляется или завершён, отклонить его нельзя.');
      if(r.state==='approval')n.queue.approval--;r.state='rejected';r.endReason='owner';r.endedAt=now;
    }else if(mark){
      if(!open)throw new CryptoError(409,'Отметить выплаченным можно только вывод, который не отправляется и не завершён.');
      if(r.evidence?.kind!=='transfer'||r.evidence.txHash!==String(v.txHash).toLowerCase())
        throw new CryptoError(409,'В этой транзакции нет перевода из кошелька казино на адрес вывода ровно на сумму вывода.');
      if(r.state==='approval')n.queue.approval--;r.state='paid';r.txHash=r.evidence.txHash;r.endReason='owner-mark';r.endedAt=now;
    }else if(action==='chain-payout-cancel-stuck'){
      const f=n.queue.inflight;
      if(r.state!=='sending'||!f||f.id!==r.id)throw new CryptoError(409,'Отменить можно только вывод, который сейчас отправляется.');
      if(f.signedAt===null||now-f.signedAt<hour)throw new CryptoError(409,'Вывод отправлен меньше часа назад. Подожди: он может пройти сам.');
      if(r.cancelRequestedAt!==null)throw new CryptoError(409,'Отмена этого вывода уже запрошена.');
      r.cancelRequestedAt=f.cancelRequestedAt=now;
    }else throw new CryptoError(400,'Некорректное действие с выводом.');
    result={payout:structuredClone(r)};
  }
  payoutCommands.set(v.commandId,{key,result});return{...result,replayed:false};
};
// «Лимиты кассы»: the payment service's own class on a database of its own, with a Safe that lets 1 500 USD a day through for one player on
// Base Sepolia and one not read yet on Polygon Amoy.
const limitsDb=new PostgresDatabase(':memory:');await applySchemaMigration(limitsDb,LIMITS_MIGRATION);await applySchemaMigration(limitsDb,LIMITS_SHARE_MIGRATION);
const limitNetwork=(id:string,name:string)=>({id,name,payout:{minUnits:10000000n,maxUnits:500000000n,playerDailyUnits:500000000n,casinoDailyUnits:2000000000n,safe:{module:casino,delay:86400}}});
const chainLimits=new ChainLimits(limitsDb,{enabled:true,minDepositUnits:5000000n,playerDailyWithdrawals:1,networks:[limitNetwork('base-sepolia','Base Sepolia'),limitNetwork('polygon-amoy','Polygon Amoy')]} as any,Date.now);
const limitsModule=(n:{id:string})=>n.id!=='base-sepolia'?null:{minimum:1000000n,maximum:1500000000n,playerDay:1500000000n,casinoDay:2000000000n,reserve:1n,withdrawals:1,singleBps:5000,playerBps:5000,casinoBps:5000};
// «Деньги казино»: the payment service's own class on a real Safe in a local network. The test plays the phone and the network: it signs on the
// site of Safe, makes the block and makes it final (POST /fixture/casino).
const casinoStand=await safePayments(undefined,undefined,{settings:n=>{n.name='Base Sepolia';}});
const signedByPhone=new Map<string,string[]>();let casinoClock=0;
const casinoNow=()=>casinoStand.clock()+casinoClock;
casinoStand.wallet.reserve=new ChainReserve(casinoStand.db,casinoStand.config,(n,w)=>casinoStand.payouts.walletUnits(n,w),casinoNow);
const casinoMoney=new ChainCasino(casinoStand.store,casinoStand.wallet,casinoStand.payouts,casinoStand.spare,
  ()=>({prefix:'basesep',look:async hash=>({signatures:signedByPhone.get(hash)??[],executed:null})}),casinoNow,()=>{});
const casinoAction=(action:string,actorId:string,value:any)=>{casinoClock+=20000;
  return action==='chain-casino'?casinoMoney.report(undefined):action==='chain-casino-request'?casinoMoney.request(actorId,value,undefined)
    :action==='chain-casino-send'?casinoMoney.send(value,undefined,actorId):casinoMoney.cancel(value,actorId);};
const paymentAdmin=accounts.cryptoWallet.admin.bind(accounts.cryptoWallet);
accounts.cryptoWallet.admin=async(action,actorId,value)=>action==='chain-status'?{...gatewayStatus() as any,limits:await chainLimits.status(limitsModule)}:action==='chain-limit-set'?chainLimits.set(actorId,value,limitsModule):action==='chain-resume'?resumeHalt(actorId,value)
  :action==='report'?paymentFinanceReport(cashier,value):action==='adjust'?cashier.adminAdjust(value)
  :String(action).startsWith('chain-casino')?casinoAction(action,actorId,value)
  :String(action).startsWith('chain-payout-')?payoutAction(action,actorId,value)
  :String(action).startsWith('chain-deposit-')?depositAction(action,actorId,value):paymentAdmin(action,actorId,value);
const app=express();installAuth(app);
const { promo } = installPromoCodes(app, { worker: false });
const campaign = await promo.createCampaign(owner.account.id, { id: randomUUID(), code: 'ROYAL50', type: 'freespin_instant',
  title: 'Подарок клуба', description: '', freeSpinCount: 50, freeSpinStakeUnits: '100000', bonusPercent: null,
  maxBonusCents: null, minDepositCents: 0, maxDepositCents: null, depositWindowHours: null, validUntil: Date.now() + 86400000 });
const progress = accounts.progression;
const setLevel = (id: string, level: number) => promo.db.prepare('INSERT INTO progression_players VALUES(?,?,?,?,?,?)')
  .run(id, progress.environment + ':' + progress.locationId, progress.policy.version, progress.policy.levels[level - 1].xp, '0', level);
await setLevel(player.account.id, 12);
for (let i = 1; i <= 27; i++) {
  const id = randomUUID();
  await promo.db.prepare('INSERT INTO accounts(id,email,name,password,created_at) VALUES(?,?,?,?,?)')
    .run(id, `guest${i}@example.test`, `Guest_${i}`, 'test', Date.now());
  await setLevel(id, i + 12);
  if (i === 1) await promo.issue(owner.account.id, { id: randomUUID(), campaignId: campaign.id, players: [id] });
  if (i === 2) await promo.db.prepare('INSERT INTO finance_player_controls VALUES(?,true,?,?,?)').run(id, 'test', Date.now(), owner.account.id);
}
installFinanceAdmin(app);
app.get('/healthz',(_req,res)=>res.json({ok:true}));
app.post('/fixture/casino',express.json(),(req,res)=>{void(async()=>{
  const {sign,mine,final}=req.body;
  if(sign)signedByPhone.set(sign,[signHash(casinoStand.device,sign)]);
  if(mine)await casinoStand.node.mine();
  if(final)casinoStand.node.finalize();
  casinoClock+=61000;await casinoMoney.step();
  res.json({received:String(await casinoStand.view(selector('balanceOf(address)')+pad(DESTINATION),casinoStand.node.usdc))});
})().catch(error=>res.status(500).json({error:String(error)}));});
const server=app.listen(2594,'127.0.0.1');
console.log('Admin fixture ready on 2594 with synthetic accounts and an isolated cashier.');
const stop=async()=>{server.close();await cashDb.close();await casinoStand.close();await limitsDb.dropSchema();await limitsDb.close();await accounts.close();process.exit(0);};
process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
