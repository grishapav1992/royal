import express,{type Application,type RequestHandler} from 'express';
import { resolve } from 'node:path';
import { accounts,allowedOrigin,cookieToken,AuthError,type AccountStore } from '../accounts';
import { CryptoError } from '../crypto/config';
import { playCommand } from '../nilePlayRoutes';
import { adminIds,financeFilters,requireFinanceAdmin,adjustmentRequest,supportOperatorIds } from './validation';
import type { FinanceAdjustment,FinanceFilters,FinanceReport,FinanceSource } from '../../src/shared/financeAdmin';
import type { CashGames } from '../cash/store';
import { onlyPlayed,paidPlayers,withCashPlay } from '../cash/play';
import { depositWriteOff,depositWriteOffPlan } from '../cash/writeoff';
import { WRITE_OFF_MODES } from '../../src/shared/chainWriteOff';
import { oneSidedWinner } from '../../src/shared/cashClub';
import { gameAccountId } from '../../src/shared/nileWallet';
import { CHAIN_DEPOSIT_KEY } from '../../src/shared/chainGatewayAdmin';
import { CHAIN_LIMIT_NAMES,chainLimitChangeText,chainUsd } from '../../src/shared/chainLimits';
import { FinanceCommandRejected } from './store';
import { logFailure } from './failure';
import { AdminConfirmation } from './confirmation';
import { installAdminAccess } from './accessRoutes';

const source=(value:unknown):FinanceSource=>{
  if(!['payments','mainnet'].includes(value as string))throw new CryptoError(400,'Выбери денежный контур.');return value as FinanceSource;
};
export function installFinanceAdmin(app:Application,store:AccountStore=accounts,env:NodeJS.ProcessEnv=process.env,{serveAdminHtml=true,cash,confirmation=new AdminConfirmation(store),operator}:{serveAdminHtml?:boolean;cash?:CashGames;confirmation?:AdminConfirmation;/** Whether an account only answers the tickets of the support. */operator?:(accountId:string)=>Promise<boolean>}={}){
  const ids=adminIds(env),named=supportOperatorIds(env),answers=operator??(async(id:string)=>named.has(id));
  const error=(err:unknown,res:express.Response)=>{
    if(!(err instanceof CryptoError||err instanceof AuthError))logFailure('admin-request',err,String(res.req.route?.path??'admin'));
    return res.status(err instanceof CryptoError||err instanceof AuthError?err.status:503)
    .json({error:err instanceof CryptoError||err instanceof AuthError?err.message:'Финансовый сервис временно недоступен. Повтори то же действие позже.',
      ...(err instanceof AuthError&&err.code?{code:err.code}:{}),
      ...(err instanceof FinanceCommandRejected?{rejectedCommandId:err.commandId}:{})});
  };
  const handle=(fn:(req:express.Request,res:express.Response)=>Promise<unknown>):RequestHandler=>async(req,res)=>{
    try{res.json(await fn(req,res));}catch(err){error(err,res);}
  };
  // The frontend host serves the administration client in the split topology.
  if(serveAdminHtml)app.get(['/admin','/admin/'],(_req,res)=>{res.setHeader('Cache-Control','no-store');res.sendFile(resolve('dist/admin.html'));});
  app.use('/api/admin',async(req,res,next)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('Vary','Cookie');res.setHeader('X-Content-Type-Options','nosniff');
    if(!allowedOrigin(req.get('origin'))){res.status(403).json({error:'Источник запроса не разрешён.'});return;}
    try{
      const session=await store.session(cookieToken(req.headers.cookie));
      if(!session){res.status(401).json({error:'Войди в аккаунт владельца.'});return;}
      // An operator of the support enters the same way and learns the role; the money and the settings stay for the owner.
      if(!/^\/(?:access|confirm|session)(?:\/|$)/.test(req.path)||!ids.has(session.account.id)&&!await answers(session.account.id))requireFinanceAdmin(session.account.id,ids);
      if(req.method!=='GET'&&(!req.get('origin')||req.get('x-royal-admin-account')!==session.account.id))throw new CryptoError(403,'Обнови финансовый кабинет и повтори действие.');
      // The way in is open to an owner who has not entered yet; everything else is not.
      if(!/^\/(?:access|confirm)(?:\/|$)/.test(req.path))await confirmation.entered(session.hash,req.query.watch==='1');
      res.locals.account=session.account;res.locals.session=session.hash;next();
    }catch(err){error(err,res);}
  },express.json({limit:'8kb',inflate:false}));
  // A credit is covered by what the casino owes nobody. What the players won in the casino games is owed to them, and only this server knows it.
  const withWon=async<T extends object>(value:T)=>cash?{...value,gamesWonUnits:(await cash.totals()).wonUnits}:value;
  const call=async(which:FinanceSource,action:'report'|'adjust',actorId:string,value:unknown,acceptedReplay=false)=>{
    if(which==='payments'){
      // The money of a player may be in the casino games: a debit takes it from there first (server/cash/store.ts).
      const op=value as Omit<FinanceAdjustment,'createdAt'>;
      if(action==='adjust'&&cash)return op.deltaUnits.startsWith('-')?cash.debit(op):store.cryptoWallet.admin('adjust',actorId,await withWon(op));
      return store.cryptoWallet.admin(action,actorId,value);
    }
    if(action!=='report'&&!acceptedReplay)throw new CryptoError(410,'Этот платёжный контур закрыт. Доступен только архив операций.');
    const socket=env.USDT_MAINNET_SOCKET_FILE;
    if(!socket)throw new CryptoError(503,'Этот денежный контур не подключён.');
    const result=await playCommand(socket,actorId,'finance-'+action,value,1048576);
    if(result.status!==200)throw new CryptoError([400,403,404,409,429].includes(result.status)?result.status:503,
      typeof result.value?.error==='string'?result.value.error:'Контур не подтвердил действие. Проверь сверку и доступный баланс.');
    return result.value;
  };
  const confirm=(res:express.Response)=>confirmation.require(res.locals.session);
  app.post('/api/admin/confirm/code',handle((req,res)=>confirmation.letter(res.locals.account.email,req.body?.challenge,res.locals.session,res.locals.account.id,req.body?.purpose)));
  app.post('/api/admin/confirm',handle((req,res)=>confirmation.confirm(res.locals.session,res.locals.account.email,req.body,res.locals.account.id)));
  if(confirmation.access)installAdminAccess(app,confirmation,handle);
  app.get('/api/admin/session',handle(async(_req,res)=>({account:res.locals.account,role:ids.has(res.locals.account.id)?'admin':'operator',keys:!!confirmation.access?.keysRequired,sources:{payments:!!store.cryptoWallet.config.url,mainnet:!!env.USDT_MAINNET_SOCKET_FILE},
    coverage:{house:'Своя платёжная система. Старый журнал прямого USDT доступен только для просмотра.',pvp:'Общий USDT: игры казино, оплаченные действия внутри партий, покупки ателье и PvP. Для PvP видны оба игрока, ставка, выплата и комиссия казино; отменённые ставки и незавершённые партии отмечены отдельно.'}})));
  app.post('/api/admin/report',handle(async(req,res)=>{
    if(!req.body||Object.keys(req.body).some(k=>!['source','filters','playerQuery','everyone'].includes(k))||![undefined,true].includes(req.body.everyone))throw new CryptoError(400,'Некорректный отчёт.');
    const filters=financeFilters(req.body.filters??{});
    if(req.body.playerQuery){
      if(typeof req.body.playerQuery!=='string')throw new CryptoError(400,'Некорректный поиск.');
      const rows=await store.financeAdmin.search(req.body.playerQuery);
      if(rows.length>100)throw new CryptoError(400,'Найдено больше 100 игроков. Уточни имя, почту или ID.');
      const found=rows.map(r=>String(r.id));filters.playerIds=filters.playerIds?filters.playerIds.filter(id=>found.includes(id)):found;
    }
    const which=source(req.body.source),ask=(f:FinanceFilters)=>call(which,'report',res.locals.account.id,f) as Promise<FinanceReport>;
    let report=await ask(filters);
    if(cash&&which==='payments'){
      const play=await cash.play(filters);
      if(play){
        const seen=await paidPlayers(report,req.body.everyone===true,page=>ask({...filters,page,size:100}));
        const added=onlyPlayed(report,play,seen).rows.map(p=>p.id);report=withCashPlay(report,play,seen);
        if(added.length)report.wallets={...report.wallets,...(await ask({playerIds:added,page:1,size:25})).wallets};
      }
      report=await cash.report(report);
    }
    return store.financeAdmin.enrich(report);
  }));
  app.post('/api/admin/search',handle(async req=>{
    if(!req.body||Object.keys(req.body).join(',')!=='query'||typeof req.body.query!=='string')throw new CryptoError(400,'Некорректный поиск.');
    const rows=await store.financeAdmin.search(req.body.query);return{rows:rows.slice(0,25),more:rows.length>25};
  }));
  app.get('/api/admin/players/:id',handle(req=>store.financeAdmin.player(String(req.params.id))));
  app.post('/api/admin/actions',handle(async(req,res)=>{
    const v=req.body;
    if(!v||Object.keys(v).some(k=>!['id','source','action','playerId','deltaUnits','reason'].includes(k))||![v.id,v.playerId].every(gameAccountId)
      ||!['adjust','block','unblock'].includes(v.action)||typeof v.reason!=='string'||v.reason.trim().length<5||v.reason.length>500||/[\x00-\x1f\x7f]/.test(v.reason))
      throw new CryptoError(400,'Выбери действие, игрока и укажи причину от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const which=source(v.source),op={id:v.id,actorId,playerId:v.playerId,source:which,action:String(v.action),reason:v.reason.trim(),
      ...(v.action==='adjust'?{deltaUnits:adjustmentRequest({id:v.id,actorId,playerId:v.playerId,deltaUnits:v.deltaUnits,reason:v.reason.trim()}).deltaUnits}:{})};
    const archivedAction=which!=='payments'&&v.action==='adjust';
    const acceptedReplay=archivedAction&&await store.financeAdmin.hasAcceptedCommand(op.id);
    if(archivedAction&&!acceptedReplay)throw new CryptoError(410,'Этот платёжный контур закрыт. Новые корректировки недоступны.');
    return store.financeAdmin.command(op,()=>call(which,'adjust',actorId,{id:op.id,actorId,playerId:op.playerId,deltaUnits:op.deltaUnits,reason:op.reason},acceptedReplay));
  }));
  app.post('/api/admin/audit',handle(req=>{
    if(!req.body||Object.keys(req.body).some(k=>!['playerId','from','to','page'].includes(k))||req.body.playerId!==undefined&&!gameAccountId(req.body.playerId))throw new CryptoError(400,'Некорректный фильтр истории.');
    const f=financeFilters({from:req.body.from,to:req.body.to,page:req.body.page});return store.financeAdmin.history({playerId:req.body.playerId,from:f.from,to:f.to,page:f.page});
  }));
  // The own crypto gateway: the payment service builds the report, this server adds player names.
  const namedPairs=async(players?:string[])=>{
    const pairs=await cash!.pairs(players),names=await store.financeAdmin.names(pairs.flatMap(p=>[p.a.id,p.b.id]));
    return pairs.map(p=>({...p,a:{...p.a,...names.get(p.a.id)},b:{...p.b,...names.get(p.b.id)}}));
  };
  // Without cash games there is no such list, and the page does not show it.
  if(cash)app.get('/api/admin/duels',handle(async()=>({pairs:await namedPairs()})));
  app.get('/api/admin/chain',handle(async(_req,res)=>{
    const s=await store.cryptoWallet.admin('chain-status',res.locals.account.id,{});
    if(!s||!Array.isArray(s.networks)||!Array.isArray(s.reviews)||!Array.isArray(s.alerts)
      ||s.sweeps!==undefined&&!Array.isArray(s.sweeps)||s.frozen!==undefined&&!Array.isArray(s.frozen)
      ||s.depositChecks!==undefined&&!Array.isArray(s.depositChecks)||s.rollbacks!==undefined&&!Array.isArray(s.rollbacks))
      throw new CryptoError(503,'Платёжный сервис не подтвердил состояние шлюза.');
    const names=await store.financeAdmin.names(s.reviews.map((r:any)=>r?.playerId));
    s.reviews=s.reviews.map((r:any)=>({...r,playerName:names.get(r?.playerId)?.name,playerEmail:names.get(r?.playerId)?.email}));
    // Payouts waiting for a decision and the latest payouts, each list named by a call of its own (at most 50 accounts per call).
    if(s.payouts!==undefined){
      if(!s.payouts||!Array.isArray(s.payouts.networks)||!Array.isArray(s.payouts.approvals)||!Array.isArray(s.payouts.recent))throw new CryptoError(503,'Платёжный сервис не подтвердил состояние шлюза.');
      for(const list of ['approvals','recent'] as const){
        const named=await store.financeAdmin.names(s.payouts[list].map((r:any)=>r?.playerId));
        s.payouts[list]=s.payouts[list].map((r:any)=>({...r,playerName:named.get(r?.playerId)?.name,playerEmail:named.get(r?.playerId)?.email}));
      }
      // An opponent the player keeps winning from is named beside the withdrawal. Without this word the decision is still possible.
      if(cash&&s.payouts.approvals.length)try{
        const pairs=(await namedPairs(s.payouts.approvals.map((r:any)=>String(r?.playerId)))).filter(oneSidedWinner);
        s.payouts.approvals=s.payouts.approvals.map((r:any)=>{const duels=pairs.find(p=>oneSidedWinner(p)!.id===r?.playerId);return duels?{...r,duels}:r;});
      }catch(err){logFailure('admin-duels',err);}
      // The payout in flight of each network: the owner cancels a stuck one from its own row, whatever the latest list holds.
      const flying=s.payouts.networks.filter((n:any)=>n?.queue?.inflight?.payout);
      if(flying.length){
        const named=await store.financeAdmin.names(flying.map((n:any)=>n.queue.inflight.payout.playerId));
        for(const n of flying){const r=n.queue.inflight.payout;n.queue.inflight.payout={...r,playerName:named.get(r?.playerId)?.name,playerEmail:named.get(r?.playerId)?.email};}
      }
    }
    // Deposits that rolled back after the safe block, named by a call of their own: one call names at most 50 accounts.
    if(s.rollbacks){
      const lost=await store.financeAdmin.names(s.rollbacks.map((r:any)=>r?.playerId));
      s.rollbacks=s.rollbacks.map((r:any)=>({...r,playerName:lost.get(r?.playerId)?.name,playerEmail:lost.get(r?.playerId)?.email}));
    }
    // Deposits the risk check holds, named by a call of their own: one call names at most 50 accounts.
    if(s.depositChecks){
      const held=await store.financeAdmin.names(s.depositChecks.map((r:any)=>r?.playerId));
      s.depositChecks=s.depositChecks.map((r:any)=>({...r,playerName:held.get(r?.playerId)?.name,playerEmail:held.get(r?.playerId)?.email}));
    }
    // Addresses the sweeper cannot empty, named by a second call: one call names at most 50 accounts.
    if(s.frozen){
      const frozen=await store.financeAdmin.names(s.frozen.map((r:any)=>r?.playerId));
      s.frozen=s.frozen.map((r:any)=>({...r,playerName:frozen.get(r?.playerId)?.name,playerEmail:frozen.get(r?.playerId)?.email}));
    }
    // Who changed the limits: at most 25 rows, named by a call of their own.
    if(s.limits!==undefined){
      if(!s.limits||!Array.isArray(s.limits.values)||!Array.isArray(s.limits.changes))throw new CryptoError(503,'Платёжный сервис не подтвердил состояние шлюза.');
      const actors=await store.financeAdmin.names(s.limits.changes.map((r:any)=>r?.actorId));
      s.limits.changes=s.limits.changes.map((r:any)=>({...r,actorName:actors.get(r?.actorId)?.name}));
    }
    return s;
  }));
  // The owner is the subject of the audit row: the action has no player, and the audit schema requires an existing account.
  app.post('/api/admin/chain/resume',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='haltSeq,id,network,reason'||!gameAccountId(v.id)
      ||typeof v.network!=='string'||!/^[a-z][a-z0-9-]{1,31}$/.test(v.network)||!Number.isSafeInteger(v.haltSeq)||v.haltSeq<1
      ||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Укажи сеть, номер остановки и что проверено: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const reason=v.reason.trim();
    // The key order is part of the stored body that a repeated command is compared with.
    const op={id:v.id,actorId,playerId:actorId,source:'chain',action:'chain-resume',reason:`Сеть ${v.network}: ${reason}`,network:v.network,haltSeq:v.haltSeq};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin('chain-resume',actorId,{commandId:v.id,network:v.network,haltSeq:v.haltSeq,reason}));
  }));
  // Deposits the risk check holds for the owner: «Зачислить» sends one the normal way (credited, or pooled under the minimum),
  // «Заморозить» is final (never credited, its address never swept for that token). The player is the subject of the audit row.
  for(const action of ['credit','freeze'] as const)app.post('/api/admin/chain/deposits/'+action,handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='depositId,id,playerId,reason'||![v.id,v.playerId].every(gameAccountId)
      ||typeof v.depositId!=='string'||!CHAIN_DEPOSIT_KEY.test(v.depositId)||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери пополнение и укажи причину решения: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-deposit-'+action,reason:`Пополнение ${v.depositId}: ${trimmed}`,depositId:v.depositId};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin(action==='credit'?'chain-deposit-credit':'chain-deposit-freeze',actorId,
      {commandId:v.id,depositId:v.depositId,playerId:v.playerId,reason:trimmed}));
  }));
  // «Закрыть без списания»: the owner closes a deposit whose transaction left the chain after the safe block without a debit: it was never
  // credited, or a block explorer shows that the money did arrive. The player's payouts stop waiting for it. The player is the subject of
  // the audit row.
  app.post('/api/admin/chain/deposits/resolve',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='depositId,id,playerId,reason'||![v.id,v.playerId].every(gameAccountId)
      ||typeof v.depositId!=='string'||!CHAIN_DEPOSIT_KEY.test(v.depositId)||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери пополнение и укажи, что проверено: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-deposit-resolve',reason:`Пополнение ${v.depositId}: ${trimmed}`,depositId:v.depositId};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin('chain-deposit-resolve',actorId,
      {commandId:v.id,depositId:v.depositId,playerId:v.playerId,reason:trimmed}));
  }));
  // «Списать и закрыть»: a credited deposit whose transfer never arrived. The first address counts what the player has of it and changes
  // nothing; the second cancels the withdrawals that need the money, debits it with what was won on it and closes the review, all or nothing.
  app.post('/api/admin/chain/deposits/writeoff-plan',handle(async(req,res)=>{
    const v=req.body;
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='depositId,playerId')throw new CryptoError(400,'Выбери пополнение.');
    return depositWriteOffPlan(store.cryptoWallet,cash,res.locals.account.id,v.depositId,v.playerId);
  }));
  app.post('/api/admin/chain/deposits/writeoff',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='depositId,id,mode,playerId,reason'||![v.id,v.playerId].every(gameAccountId)
      ||!WRITE_OFF_MODES.includes(v.mode)||typeof v.depositId!=='string'||!CHAIN_DEPOSIT_KEY.test(v.depositId)||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери пополнение, что списать, и укажи, что проверено: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-deposit-writeoff',reason:`Пополнение ${v.depositId}: ${trimmed}`,depositId:v.depositId,mode:v.mode};
    return store.financeAdmin.command(op,()=>depositWriteOff(store.cryptoWallet,cash,{id:v.id,actorId,playerId:v.playerId,depositId:v.depositId,mode:v.mode,reason:trimmed}));
  }));
  // «Вернуть игроку»: what the write-off took comes back, once, from the free reserve of the casino. The audit row says whose deposit it was.
  app.post('/api/admin/chain/deposits/return',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='depositId,id,playerId,reason'||![v.id,v.playerId].every(gameAccountId)
      ||typeof v.depositId!=='string'||!CHAIN_DEPOSIT_KEY.test(v.depositId)||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери пополнение и укажи, почему деньги возвращаются: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-deposit-return',reason:`Пополнение ${v.depositId}: ${trimmed}`,depositId:v.depositId};
    return store.financeAdmin.command(op,async()=>store.cryptoWallet.admin('chain-deposit-return',actorId,
      await withWon({commandId:v.id,depositId:v.depositId,playerId:v.playerId,reason:trimmed})));
  }));
  // Payouts of the own gateway: the owner approves one waiting for a decision or rejects one not yet signed (the money returns).
  // The player is the subject of the audit row; the payment service checks that the payout is that player's.
  for(const action of ['approve','reject'] as const)app.post('/api/admin/chain/payouts/'+action,handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='id,payoutId,playerId,reason'||![v.id,v.payoutId,v.playerId].every(gameAccountId)
      ||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери вывод и укажи причину решения: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-payout-'+action,reason:`Вывод ${v.payoutId}: ${trimmed}`,payoutId:v.payoutId};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin(action==='approve'?'chain-payout-approve':'chain-payout-reject',actorId,
      {commandId:v.id,payoutId:v.payoutId,playerId:v.playerId,reason:trimmed}));
  }));
  // «Отметить выплаченным»: the payout is paid by a transaction on the chain; the payment service accepts it only after checking both providers.
  app.post('/api/admin/chain/payouts/mark-paid',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='id,payoutId,playerId,reason,txHash'||![v.id,v.payoutId,v.playerId].every(gameAccountId)
      ||typeof v.txHash!=='string'||!/^0x[0-9a-fA-F]{64}$/.test(v.txHash)||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери вывод, укажи хеш транзакции (0x и 64 символа) и причину: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const txHash=v.txHash.toLowerCase();
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-payout-mark-paid',reason:`Вывод ${v.payoutId}, транзакция ${txHash}: ${trimmed}`,payoutId:v.payoutId,txHash};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin('chain-payout-mark-paid',actorId,
      {commandId:v.id,payoutId:v.payoutId,playerId:v.playerId,txHash,reason:trimmed}));
  }));
  // «Отменить зависший вывод»: the casino wallet sends nothing to itself at the payout's number; the money returns once that is final.
  app.post('/api/admin/chain/payouts/cancel-stuck',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='id,payoutId,playerId,reason'||![v.id,v.payoutId,v.playerId].every(gameAccountId)
      ||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери вывод и укажи причину отмены: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:v.playerId,source:'chain',action:'chain-payout-cancel-stuck',reason:`Вывод ${v.payoutId}: ${trimmed}`,payoutId:v.payoutId};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin('chain-payout-cancel-stuck',actorId,
      {commandId:v.id,payoutId:v.payoutId,playerId:v.playerId,reason:trimmed}));
  }));
  app.post('/api/admin/chain/payouts/resume',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='id,network,reason,stopSeq'||!gameAccountId(v.id)
      ||typeof v.network!=='string'||!/^[a-z][a-z0-9-]{1,31}$/.test(v.network)||!Number.isSafeInteger(v.stopSeq)||v.stopSeq<1
      ||trimmed.length<5||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Укажи сеть, номер остановки вывода и что проверено: от 5 до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const op={id:v.id,actorId,playerId:actorId,source:'chain',action:'chain-payout-resume',reason:`Вывод в сети ${v.network}: ${trimmed}`,network:v.network,stopSeq:v.stopSeq};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin('chain-payout-resume',actorId,{commandId:v.id,network:v.network,stopSeq:v.stopSeq,reason:trimmed}));
  }));
  // «Лимиты кассы»: one number per command, with the number the owner saw; the payment service decides whether it may hold. The comment is optional.
  app.post('/api/admin/chain/limits',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'',amount=(raw:unknown)=>typeof raw==='string'&&/^[1-9]\d{0,12}$/.test(raw);
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='fromUnits,id,name,network,reason,units'||!gameAccountId(v.id)
      ||!CHAIN_LIMIT_NAMES.includes(v.name)||typeof v.network!=='string'||!(v.name==='deposit-min'?v.network==='':/^[a-z][a-z0-9-]{1,31}$/.test(v.network))
      ||!amount(v.fromUnits)||!amount(v.units)||typeof v.reason!=='string'||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Выбери лимит и укажи новую сумму. Комментарий до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const said=chainLimitChangeText({name:v.name,networkName:v.network,beforeUnits:v.fromUnits,units:v.units},chainUsd);
    const op={id:v.id,actorId,playerId:actorId,source:'chain',action:'chain-limit-set',reason:trimmed?`${said}. ${trimmed}`:said,name:v.name,network:v.network,fromUnits:v.fromUnits,units:v.units};
    return store.financeAdmin.command(op,()=>store.cryptoWallet.admin('chain-limit-set',actorId,
      {commandId:v.id,name:v.name,network:v.network,fromUnits:v.fromUnits,units:v.units,reason:trimmed}));
  }));
  // «Деньги казино»: the owner takes the casino's own money out of the Safe. The payment service counts what is free, the phone signs on the
  // site of Safe, and «Проверить подпись и отправить» sends what it signed. Asking needs the confirmation; sending needs the phone instead.
  const casinoMoney=(action:'chain-casino'|'chain-casino-request'|'chain-casino-send'|'chain-casino-cancel',actorId:string,value:object)=>
    withWon(value).then(v=>store.cryptoWallet.admin(action,actorId,v));
  app.get('/api/admin/chain/casino',handle(async(_req,res)=>{
    const view=await casinoMoney('chain-casino',res.locals.account.id,{});
    if(!view||!Array.isArray(view.networks)||!Array.isArray(view.recent))throw new CryptoError(503,'Платёжный сервис не подтвердил деньги казино.');
    const names=await store.financeAdmin.names([...view.networks.map((n:any)=>n?.open?.actorId),...view.recent.map((r:any)=>r?.actorId)]);
    const named=(r:any)=>({...r,actorName:names.get(r?.actorId)?.name});
    view.networks=view.networks.map((n:any)=>n?.open?{...n,open:named(n.open)}:n);view.recent=view.recent.map(named);
    return view;
  }));
  app.post('/api/admin/chain/casino/request',handle(async(req,res)=>{
    const v=req.body,trimmed=typeof v?.reason==='string'?v.reason.trim():'';
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='address,id,network,reason,units'||!gameAccountId(v.id)
      ||typeof v.network!=='string'||!/^[a-z][a-z0-9-]{1,31}$/.test(v.network)||typeof v.address!=='string'||!/^(0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33})$/.test(v.address)
      ||typeof v.units!=='string'||!/^[1-9]\d{0,14}$/.test(v.units)||typeof v.reason!=='string'||trimmed.length>500||/[\x00-\x1f\x7f]/.test(trimmed))
      throw new CryptoError(400,'Укажи сумму и адрес кошелька: 0x и 40 символов, в сети TRON T и ещё 33. Комментарий до 500 символов.');
    const actorId=res.locals.account.id;await confirm(res);
    const said=`Вывод денег казино: ${chainUsd(v.units)} $ в сети ${v.network} на ${v.address}`;
    const op={id:v.id,actorId,playerId:actorId,source:'chain',action:'chain-casino-request',reason:trimmed?`${said}. ${trimmed}`:said,network:v.network,address:v.address,units:v.units};
    return store.financeAdmin.command(op,()=>casinoMoney('chain-casino-request',actorId,{commandId:v.id,network:v.network,address:v.address,units:v.units,reason:trimmed}));
  }));
  for(const action of ['send','cancel'] as const)app.post('/api/admin/chain/casino/'+action,handle(async(req,res)=>{
    const keys=req.body&&typeof req.body==='object'?Object.keys(req.body).sort().join(','):'';
    // On TRON the wallet of the owner signs in the cabinet, and the signature comes with the button.
    const signed=action==='send'&&keys==='id,signature'&&typeof req.body.signature==='string'&&/^0x[0-9a-fA-F]{130}$/.test(req.body.signature);
    if((keys!=='id'&&!signed)||!gameAccountId(req.body.id))throw new CryptoError(400,'Выбери вывод.');
    const actorId=res.locals.account.id,name=`chain-casino-${action}` as const,done=await casinoMoney(name,actorId,{id:req.body.id,...(signed?{signature:req.body.signature}:{})});
    // «Проверить подпись» is pressed again and again, so the journal keeps what came of it, once: the money left or the request was cancelled.
    const command=`${name}:${req.body.id}`;
    if(done?.state===(action==='send'?'sending':'cancelled')&&!await store.financeAdmin.hasAcceptedCommand(command).catch(()=>false))
      await store.financeAdmin.note(actorId,'chain',name,`${chainUsd(String(done.units))} ${done.token??'USDC'} на ${done.address}`,command);
    return done;
  }));
  app.use('/api/admin',(_req,res)=>res.status(404).json({error:'Метод кабинета не найден.'}));
  app.use('/api/admin',((err,_req,res,_next)=>{
    res.status(err?.type==='entity.too.large'?413:400).json({error:'Некорректный запрос кабинета.'});
  }) as express.ErrorRequestHandler);
  // This stops new requests. Settlements, provider callbacks and recovery of accepted payments continue.
  app.use(['/api/crypto-wallet','/api/nile-play','/api/usdt-wallet','/api/skin-studio'],async(req,res,next)=>{
    if(req.method!=='POST'||!/^\/(deposits|deposit|quotes|withdrawals|rounds|claim|generations|chain\/payouts)$/.test(req.path.toLowerCase().replace(/\/+$/,''))){next();return;}
    try{const session=await store.session(cookieToken(req.headers.cookie));if(session)await store.financeAdmin.assertAllowed(session.account.id);next();}catch(err){error(err,res);}
  });
}
