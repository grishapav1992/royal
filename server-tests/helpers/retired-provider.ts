import type {PostgresDatabase} from '../../server/database';
import {demoBalanceUnits,recordDemoUnits,saveDemoUnits} from '../../server/demoWalletAmounts';
import {providerDecimal,providerPendingUnits,saveProviderPendingUnits} from '../../server/providerPending';

// Seed an already accepted debit. Tests must never reopen the provider's debit endpoint.
export async function historicalBet(db:PostgresDatabase, body:{transactionId:string;playerId:string;amount:string;roundId?:string}, before?:number) {
  const amount=Math.round(Number(body.amount)*100);
  return db.transaction(async()=>{
    const pending=await providerPendingUnits(db,'alice');
    const spent=pending<BigInt(amount)?pending:BigInt(amount);
    const balance=(before??await demoBalanceUnits(db,'alice'))-amount+Number(spent);
    if (balance<0) throw Error('Unfunded historical debit');
    const result={balance:providerDecimal(BigInt(balance)+pending-spent),currency:'USD',reference:'capro:'+body.transactionId,duplicate:false};
    if (spent) await saveProviderPendingUnits(db,'alice',result.reference,-spent,pending-spent,'debit');
    if (BigInt(amount)>spent) {
      await saveDemoUnits(db,'alice',balance);
      await recordDemoUnits(db,'alice',result.reference,'bet',Number(spent)-amount,balance,'casinoapipro');
    }
    await db.prepare('INSERT INTO capro_transactions(transaction_id,player_id,operation,amount_units,currency,fingerprint,response,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(body.transactionId,body.playerId,'debit',amount,'USD',JSON.stringify(['debit',body.playerId,amount,'USD','',body.roundId??null,null]),JSON.stringify(result),Date.now());
    return result;
  },{lockKey:'account:alice'});
}
