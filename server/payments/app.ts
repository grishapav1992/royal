import express from 'express';
import { PULSE_SILENCE_MS, type ServicePulse } from './pulse';
import type { PaymentOutbox } from './outbox';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import type { ChainPayoutView } from '../../src/shared/chainPayouts';
import { CryptoError } from '../crypto/config';
import type { CryptoStore } from '../crypto/store';
import { validateServiceSecret, verifyServiceSignature } from './protocol';
import { creditWonUnits, requireFinanceAdmin } from '../admin/validation';
import { installCors } from '../cors';
import { paymentFinanceReport } from '../admin/paymentFinance';
import type { ChainDepositStore } from '../chain-gateway/deposits';
import type { ChainSweeper } from '../chain-gateway/sweeps';
import type { ChainPayouts } from '../chain-gateway/payouts';
import type { OwnerNotices } from '../chain-gateway/notices';
import type { ChainCasino } from '../chain-gateway/casino';
import { withShownAddresses } from '../chain-gateway/family';
import { ChainWriteOff } from '../chain-gateway/writeoff';
import { creditNotice } from '../chain-gateway/reserve';
import { chainStatusDisabled } from '../../src/shared/chainGatewayAdmin';
import { CHAIN_AUTO_ACTOR } from '../../src/shared/chainWriteOff';

/** What the game server may ask as the author of the automatic write-off (src/shared/chainWriteOff.ts); the last two for it alone. */
const AUTO_ACTIONS = ['chain-deposit-writeoff-view', 'chain-deposit-writeoff', 'chain-deposit-writeoff-due', 'chain-deposit-writeoff-leave'];

/** The casino's own money (server/chain-gateway/casino.ts). */
const CASINO_ACTIONS = ['chain-casino', 'chain-casino-request', 'chain-casino-send', 'chain-casino-cancel'];

/** What the cashier sees when the own gateway is not part of this service. */
export const CHAIN_DISABLED = { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] };
/** What the wallet sees when player payouts of the own gateway are not part of this service. */
export const CHAIN_PAYOUTS_DISABLED = { enabled: false, networks: [], payouts: [] };
const PAYOUTS_OFF = 'Вывод криптовалютой пока не подключён.';

export function createPaymentApp(store: CryptoStore, requestSecret: string, chain?: ChainDepositStore,
  sweeper?: Pick<ChainSweeper, 'decorate'>, payouts?: Pick<ChainPayouts, 'decorate' | 'player' | 'create' | 'addressKnown' | 'confirmAddress' | 'funded' | 'cancel' | 'voidRequest' | 'decide' | 'resume' | 'markPaid' | 'cancelStuck' | 'returnable' | 'checkReturn' | 'returnForDeposit' | 'setLimit'>,
  notices?: Pick<OwnerNotices, 'decorate' | 'silentFor'>, casino?: Pick<ChainCasino, 'report' | 'request' | 'send' | 'cancel'>, pulse?: Pick<ServicePulse, 'silent'>,
  outbox?: Pick<PaymentOutbox, 'stuck'>) {
  validateServiceSecret(requestSecret);
  const writeOff = chain ? new ChainWriteOff(chain, store, payouts) : undefined;
  if (chain) store.credited = credit => creditNotice(chain, credit);
  const app = express(); app.disable('x-powered-by');
  // The browser reaches the payment service through the API domain, so the same origin contract applies.
  installCors(app);
  app.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.get('/healthz', async (_req, res) => {
    try { await store.ready; await store.db.prepare('SELECT 1').get(); res.json({ ok: true, service: 'royal-payments' }); }
    catch { res.status(503).json({ ok: false }); }
  });
  // Whether the loops work and the owner can be written to. /healthz tells only that the service answers; a loop that hangs is ended with the
  // whole service by repair.ts.
  app.get('/healthz/loops', async (_req, res) => {
    try {
      await store.ready; await store.db.prepare('SELECT 1').get();
      const silent = [...pulse?.silent() ?? []];
      if (await outbox?.stuck(PULSE_SILENCE_MS)) silent.push('delivery');
      // mute: the cashier works, only its messages to the owner do not arrive.
      const mute = (notices?.silentFor() ?? 0) > PULSE_SILENCE_MS;
      res.status(silent.length || mute ? 503 : 200).json({ ok: !silent.length && !mute, silent, mute });
    } catch { res.status(503).json({ ok: false, silent: ['database'], mute: false }); }
  });
  const fail = (error: unknown, res: express.Response) => res.status(error instanceof CryptoError ? error.status : 503)
    .json({ error: error instanceof CryptoError ? error.message : 'Платежный сервис не подтвердил операцию.' });
  app.use('/internal', express.raw({ type: 'application/json', limit: '4kb', inflate: false }), (req, res, next) => {
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (req.get('origin') || Object.keys(req.query).length || !verifyServiceSignature(requestSecret, 'request', req.get('x-royal-payments-timestamp'),
      req.get('x-royal-payments-signature'), req.method, req.originalUrl, body)) { res.status(401).json({ error: 'Нужна сервисная подпись.' }); return; }
    try { req.body = body ? JSON.parse(body) : undefined; next(); }
    catch { res.status(400).json({ error: 'Некорректный запрос.' }); }
  });
  app.post('/internal/admin/:action',async(req,res)=>{
    try{
      if(!req.body||Object.keys(req.body).sort().join(',')!=='actorId,value') throw new CryptoError(400,'Некорректный запрос.');
      const auto=req.body.actorId===CHAIN_AUTO_ACTOR;
      if(auto?!AUTO_ACTIONS.includes(req.params.action):AUTO_ACTIONS.slice(2).includes(req.params.action)) throw new CryptoError(403,'Доступ к финансовому кабинету закрыт.');
      if(!auto) requireFinanceAdmin(req.body.actorId);
      if(req.params.action==='report') res.json(await paymentFinanceReport(store,req.body.value));
      else if(req.params.action==='adjust'){
        if(req.body.value?.actorId!==req.body.actorId) throw new CryptoError(403,'Неверный автор действия.');
        // The game server adds fundUnits to a debit of a player whose money is in the games (server/cash), and to a credit what the players
        // won there: the casino owes it to them.
        const {fundUnits,gamesWonUnits,...request}=req.body.value as Record<string,unknown>;
        if(fundUnits!==undefined&&(!nileUnits(fundUnits)||fundUnits==='0')) throw new CryptoError(400,'Некорректная корректировка.');
        await chain?.ready;
        res.json(await store.adminAdjust(request,undefined,fundUnits===undefined?0n:BigInt(fundUnits as string),{gamesWonUnits:creditWonUnits(gamesWonUnits)}));
      } else if(req.params.action==='chain-status'){
        const v=req.body.value;
        if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length) throw new CryptoError(400,'Некорректный запрос.');
        const status=chain?await chain.status():chainStatusDisabled(Date.now());
        const swept=sweeper?await sweeper.decorate(status):status;
        const paid=payouts?await payouts.decorate(swept):swept;
        res.json(withShownAddresses(notices?await notices.decorate(paid):paid));
      } else if(req.params.action==='chain-resume'){
        if(!chain) throw new CryptoError(503,'Приём переводов на адрес не подключён.');
        res.json(await chain.resumeHalt(req.body.actorId,req.body.value));
      } else if(req.params.action==='chain-deposit-credit'||req.params.action==='chain-deposit-freeze'){
        // The owner's decision on a deposit the risk check holds: credit it the normal way, or freeze it for good.
        if(!chain) throw new CryptoError(503,'Приём переводов на адрес не подключён.');
        res.json(await chain.decideDeposit(req.body.actorId,req.params.action==='chain-deposit-credit'?'credit':'freeze',req.body.value));
      } else if(req.params.action==='chain-deposit-resolve'){
        // The owner closes a deposit that rolled back after the safe block: its payouts wait no longer; no money moves here.
        if(!chain) throw new CryptoError(503,'Приём переводов на адрес не подключён.');
        res.json(await chain.resolveRollback(req.body.actorId,req.body.value));
      } else if(req.params.action==='chain-deposit-writeoff-view'||req.params.action==='chain-deposit-writeoff'){
        // The write-off of a deposit that disappeared: the game server counts it (server/cash/writeoff.ts) and asks here twice.
        if(!writeOff) throw new CryptoError(503,'Приём переводов на адрес не подключён.');
        res.json(req.params.action==='chain-deposit-writeoff'?await writeOff.run(req.body.actorId,req.body.value):await writeOff.view(req.body.value));
      } else if(req.params.action==='chain-deposit-writeoff-due'){
        // The game server asks every minute which lost deposits to write off by itself; without the gateway there are none.
        const v=req.body.value;
        if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length) throw new CryptoError(400,'Некорректный запрос.');
        res.json(writeOff?await writeOff.due():{deposits:[]});
      } else if(req.params.action==='chain-deposit-writeoff-leave'){
        // A lost deposit the automatic write-off may not take: the owner chooses, or it was refused too often.
        if(!writeOff) throw new CryptoError(503,'Приём переводов на адрес не подключён.');
        res.json(await writeOff.leave(req.body.value));
      } else if(req.params.action==='chain-deposit-return'){
        // The owner gives a written-off deposit back: its transfer did arrive, or the write-off was a mistake.
        if(!writeOff) throw new CryptoError(503,'Приём переводов на адрес не подключён.');
        res.json(await writeOff.giveBack(req.body.actorId,req.body.value));
      } else if(req.params.action==='chain-payout-approve'||req.params.action==='chain-payout-reject'){
        if(!payouts) throw new CryptoError(503,PAYOUTS_OFF);
        res.json(await payouts.decide(req.body.actorId,req.params.action==='chain-payout-approve'?'approve':'reject',req.body.value));
      } else if(req.params.action==='chain-payout-resume'){
        if(!payouts) throw new CryptoError(503,PAYOUTS_OFF);
        res.json(await payouts.resume(req.body.actorId,req.body.value));
      } else if(req.params.action==='chain-payout-mark-paid'){
        if(!payouts) throw new CryptoError(503,PAYOUTS_OFF);
        res.json(await payouts.markPaid(req.body.actorId,req.body.value));
      } else if(req.params.action==='chain-payout-cancel-stuck'){
        if(!payouts) throw new CryptoError(503,PAYOUTS_OFF);
        res.json(await payouts.cancelStuck(req.body.actorId,req.body.value));
      } else if(req.params.action==='chain-limit-set'){
        // The owner changes a limit of the cashier: it holds from the next request on.
        if(!payouts) throw new CryptoError(503,'Платёжный шлюз не подключён.');
        res.json(await payouts.setLimit(req.body.actorId,req.body.value));
      } else if(CASINO_ACTIONS.includes(req.params.action)){
        // «Деньги казино»: the owner takes the casino's own money out of the Safe. The game server adds what the players won in the games.
        if(!casino) throw new CryptoError(503,'Платёжный шлюз не подключён.');
        const v=req.body.value;
        if(!v||typeof v!=='object'||Array.isArray(v)) throw new CryptoError(400,'Некорректный запрос.');
        const {gamesWonUnits,...request}=v as Record<string,unknown>,won=creditWonUnits(gamesWonUnits),keys=Object.keys(request).join(',');
        if(req.params.action==='chain-casino-request') res.json(await casino.request(req.body.actorId,request,won));
        // On TRON the signature of the owner comes with the button.
        else if(keys!==(req.params.action==='chain-casino'?'':'id')&&!(req.params.action==='chain-casino-send'&&Object.keys(request).sort().join(',')==='id,signature')) throw new CryptoError(400,'Некорректный запрос.');
        else res.json(req.params.action==='chain-casino'?await casino.report(won):req.params.action==='chain-casino-send'?await casino.send(request,won,req.body.actorId):await casino.cancel(request,req.body.actorId));
      } else throw new CryptoError(404,'Действие не найдено.');
    }catch(error){fail(error,res);}
  });
  const handle = (method: 'get' | 'post', action: string, fn: (id: string, body: unknown, req: express.Request) => Promise<unknown>, register = true) => {
    app[method]('/internal/users/:user/' + action, async (req, res) => {
      try {
        const id = String(req.params.user);
        if (!gameAccountId(id)) throw new CryptoError(400, 'Некорректный игрок.');
        if (register && store.open) await store.db.prepare('INSERT INTO accounts(id) VALUES (?) ON CONFLICT DO NOTHING').run(id);
        res.json(await fn(id, req.body, req));
      } catch (error) { fail(error, res); }
    });
  };
  handle('get', 'snapshot', id => store.snapshot(id));
  handle('get', 'chain', async id => chain ? chain.snapshot(id) : CHAIN_DISABLED);
  // The game server asks before a stake against another player: money of a deposit that may still disappear is not staked.
  handle('get', 'chain/unsettled', async id => {
    if (!chain) throw new CryptoError(503, 'Приём переводов на адрес не подключён.');
    return { units: String(await chain.provisionalUnits(id)) };
  });
  // «Я отправил перевод»: only the network id comes from the player; the address is derived from the account on this side.
  handle('post', 'chain/search', (id, body) => {
    if (!chain) throw new CryptoError(503, 'Пополнение криптовалютой пока не подключено для этого аккаунта.');
    if (!body || typeof body !== 'object' || Object.keys(body).join(',') !== 'network' || typeof (body as { network: unknown }).network !== 'string') {
      throw new CryptoError(400, 'Некорректный запрос проверки перевода.');
    }
    return chain.requestSearch(id, (body as { network: string }).network);
  });
  // Player payouts of the own gateway: the payout list, a new payout { id, network, token, address, amountUnits }, a cancel before signing,
  // and the void of a request whose answer was lost.
  const funded = async (answer: ChainPayoutView | Promise<ChainPayoutView>) => {
    const payout = await answer;
    return { ...payout, fundUnits: String(await payouts!.funded(payout.id)) };
  };
  handle('get', 'chain/payouts', async id => payouts ? payouts.player(id) : CHAIN_PAYOUTS_DISABLED);
  handle('post', 'chain/payouts', (id, body) => {
    if (!payouts) throw new CryptoError(503, PAYOUTS_OFF);
    // The game server adds fundUnits for a player whose money is in the games; the public address refuses any unknown field.
    const { fundUnits, ...request } = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {} as Record<string, unknown>;
    if (fundUnits !== undefined && (!nileUnits(fundUnits) || fundUnits === '0')) throw new CryptoError(400, 'Некорректная заявка на вывод.');
    return funded(payouts.create(id, request, fundUnits === undefined ? 0n : BigInt(fundUnits as string)));
  });
  // Whether the wallet of a withdrawal is known, and the word of the game server that the player confirmed it with a code from a letter.
  handle('post', 'chain/payouts/address', (id, body) => {
    if (!payouts) throw new CryptoError(503, PAYOUTS_OFF);
    return payouts.addressKnown(id, body);
  });
  handle('post', 'chain/payouts/address/confirm', (id, body) => {
    if (!payouts) throw new CryptoError(503, PAYOUTS_OFF);
    return payouts.confirmAddress(id, body);
  });
  handle('post', 'chain/payouts/:payout/cancel', (id, body, req) => {
    if (!payouts) throw new CryptoError(503, PAYOUTS_OFF);
    if (!gameAccountId(req.params.payout) || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
      throw new CryptoError(400, 'Некорректный запрос отмены вывода.');
    }
    return payouts.cancel(id, String(req.params.payout));
  });
  // «Не отправлять заявку»: the request id of a request without an answer becomes void, or the payout it made is returned.
  handle('post', 'chain/payouts/:payout/void', async (id, body, req) => {
    if (!payouts) throw new CryptoError(503, PAYOUTS_OFF);
    if (!gameAccountId(req.params.payout) || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
      throw new CryptoError(400, 'Некорректная заявка на вывод.');
    }
    const answer = await payouts.voidRequest(id, String(req.params.payout));
    return answer.payout ? { ...answer, payout: await funded(answer.payout) } : answer;
  });
  // A debit of the owner that was refused or lost its answer: the game server asks before it returns the money to the games.
  handle('post', 'adjustments/:adjustment/void', (id, body, req) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new CryptoError(400, 'Некорректная корректировка.');
    return store.voidAdjustment(id, req.params.adjustment);
  });
  app.use((_req, res) => res.status(404).json({ error: 'Метод платежного сервиса не найден.' }));
  app.use(((error, _req, res, _next) => {
    res.status(error?.type === 'entity.too.large' ? 413 : error?.type === 'entity.parse.failed' ? 400 : 503).json({ error: 'Некорректный запрос платежного сервиса.' });
  }) as express.ErrorRequestHandler);
  return app;
}
