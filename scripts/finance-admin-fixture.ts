import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { PostgresDatabase } from '../server/database';
import { CryptoStore } from '../server/crypto/store';
import { cryptoConfig } from '../server/crypto/config';
import type { CryptoProvider } from '../server/crypto/nowpayments';
import { createPaymentApp } from '../server/payments/app';
import { PROMO_SPIN_POLICY } from '../src/shared/cryptoWallet';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { installFinanceAdmin } from '../server/admin/routes';
import { installNilePlay } from '../server/nilePlayRoutes';
import { NileGameRuntime } from '../server/finance/nile-game-runtime';
import { createNilePlayServer } from '../server/finance/nile-play-service';
import { playTestSetup } from '../server-tests/finance/helpers/nile-play-fixture';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';

if(process.env.NODE_ENV!=='test')throw new Error('The admin browser fixture requires an isolated test database');
await accounts.ready;
const owner=await accounts.login('owner@admin-fixture.test','Fixture-admin-password-42!'),player=await accounts.login('player@admin-fixture.test','Fixture-player-password-42!');
await accounts.rename(owner.account.id,'Владелец');await accounts.rename(player.account.id,'Мария Волкова');
process.env.FINANCE_ADMIN_ACCOUNT_IDS=owner.account.id;
// Exercise the real report and adjustment paths with an isolated synthetic wallet.
// The payment HTTP service stays game-free and has no external provider credentials.
const cashDb = new PostgresDatabase(':memory:');
await cashDb.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
await cashDb.prepare('INSERT INTO accounts VALUES(?)').run(player.account.id);
const provider = { balance: async () => ({usdttrc20:{amount:'10000'}}) } as unknown as CryptoProvider;
const config = {...cryptoConfig({}),enabled:true};
const seed = new CryptoStore(cashDb,{...config,games:true},provider,undefined,Date.now,()=>0);
await seed.creditStarsDeposit(player.account.id,randomUUID(),'100000000',randomUUID(),100);
for (const payoutUnits of ['1000000','75000000']) {
  await seed.completePromoSpins(player.account.id,{packageId:randomUUID(),policy:PROMO_SPIN_POLICY,
    source:'freespin_instant',currency:'USDT',count:1,remaining:0,spins:[{id:randomUUID(),payoutUnits}]});
}
await seed.play(player.account.id,{id:randomUUID(),gameId:'royal-roulette',stakeUnits:'5000000',input:{bet:'red'}});
const cash = new CryptoStore(cashDb,config,provider);
await cash.ready;
const requestSecret = randomBytes(32).toString('hex');
const payments = createPaymentApp(cash,requestSecret).listen(0,'127.0.0.1');
await once(payments,'listening');
const address = payments.address();
if (!address || typeof address==='string') throw Error('Missing local payment fixture');
Object.assign(accounts.cryptoWallet.config,{url:'http://127.0.0.1:'+address.port,requestSecret});
const nile=await playTestSetup();
await nile.ledger.claim(player.account.id,await nile.ledger.invite('player'));
const games = new NileGameRuntime(nile.ledger, () => 1);
await games.ready;
for (let i=0; i<12; i++) {
  await games.run(player.account.id, {path:'/operations', method:'POST', flags:Array(9).fill(true), rules:2, query:{},
    body:{id:randomUUID(),kind:'play',gameId:'royal-roulette',rulesVersion:1,stakePolicyVersion:1,
      input:{bet:i%2?'even':'odd'},amount:i%3?1:2}});
}
const socket=process.platform==='win32'?'\\\\.\\pipe\\royal-admin-'+randomUUID():'/tmp/royal-admin-'+randomUUID()+'.sock';
process.env.NILE_PLAY_SOCKET_FILE=socket;
const financial=createNilePlayServer(nile.ledger);await new Promise<void>(resolve=>financial.listen(socket,resolve));
const app=express();installAuth(app);installFinanceAdmin(app);installNilePlay(app,socket);
app.get('/healthz',(_req,res)=>res.json({ok:true}));
const server=app.listen(2594,'127.0.0.1');
const sync=setInterval(async()=>{try{await nile.ledger.sync(nile.source,await nile.reconciliation());}catch{}},20000);sync.unref();
console.log('Admin fixture ready on 2594 with synthetic accounts and isolated Nile funds.');
const stop=async()=>{clearInterval(sync);server.close();financial.close();payments.close();await cashDb.close();await nile.close();await accounts.close();process.exit(0);};
process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
