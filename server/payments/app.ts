import express from 'express';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import type { ChainPayoutView } from '../../src/shared/chainPayouts';
import { CryptoError } from '../crypto/config';
import type { CryptoStore } from '../crypto/store';
import { validateServiceSecret, verifyServiceSignature } from './protocol';
import { creditWonUnits, requireFinanceAdmin } from '../admin/validation';
import { installCors } from '../cors';
import { paymentFinanceReport } from '../admin/paymentFinance';
import type { TelegramStarsStore } from './telegram-stars';
import { validTelegramSecret } from './telegram-provider';
import type { ChainDepositStore } from '../chain-gateway/deposits';
import type { ChainSweeper } from '../chain-gateway/sweeps';
import type { ChainPayouts } from '../chain-gateway/payouts';
import type { OwnerNotices } from '../chain-gateway/notices';
import type { ChainCasino } from '../chain-gateway/casino';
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

export function createPaymentApp(store: CryptoStore, requestSecret: string, stars?: TelegramStarsStore, chain?: ChainDepositStore,
  sweeper?: Pick<ChainSweeper, 'decorate'>, payouts?: Pick<ChainPayouts, 'decorate' | 'player' | 'create' | 'funded' | 'cancel' | 'voidRequest' | 'decide' | 'resume' | 'markPaid' | 'cancelStuck' | 'returnable' | 'checkReturn' | 'returnForDeposit' | 'setLimit'>,
  notices?: Pick<OwnerNotices, 'decorate'>, casino?: Pick<ChainCasino, 'report' | 'request' | 'send' | 'cancel'>) {
  validateServiceSecret(requestSecret);
  const writeOff = chain ? new ChainWriteOff(chain, store, payouts) : undefined;
  if (chain) store.credited = credit => creditNotice(chain, credit);
  if (store.config.games) throw new Error('The payment service does not run games');
  const app = express(); app.disable('x-powered-by');
  // The browser reaches the payment service through the API domain, so the same origin contract applies.
  installCors(app);
  app.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.get('/healthz', async (_req, res) => {
    try { await store.ready; await store.db.prepare('SELECT 1').get(); res.json({ ok: true, service: 'royal-payments' }); }
    catch { res.status(503).json({ ok: false }); }
  });
  const fail = (error: unknown, res: express.Response) => res.status(error instanceof CryptoError ? error.status : 503)
    .json({ error: error instanceof CryptoError ? error.message : 'Платежный сервис не подтвердил операцию.' });
  app.get('/api/telegram-stars/terms', (_req, res) => {
    if (!stars?.config.trialAccountIds) { res.sendStatus(404); return; }
    res.type('text/plain').send([
      'Рояль: условия контрольного платежа Telegram Stars',
      'Версия 1, 29 октября 2026 года.',
      'Проверка доступна только владельцу проекта на заранее указанном аккаунте сайта.',
      'Один платёж: 100 Telegram Stars. После подтверждения Telegram на внутренний баланс зачисляется 1 USDT (1 000 000 расчётных единиц).',
      'Это внутренний учёт в USDT. Автоматического обмена Stars на криптовалюту нет. Ставки на этот баланс и вывод криптовалюты в этой проверке отключены.',
      'Списание реальных Stars происходит только после вашего подтверждения в Telegram. Создание счёта ничего не списывает.',
      'Если ответ потерян, проверьте тот же счёт и баланс. Повторять оплату не нужно.',
      'Вопросы, сверка и возврат согласуются в текущем рабочем чате настройки интеграции. Возврат производится в Stars на исходный Telegram-аккаунт после проверки и сверки внутреннего зачисления.',
      'Поддержка Telegram не обслуживает покупки в этом боте. Общедоступный приём платежей ещё не открыт.',
    ].join('\n\n'));
  });
  app.post('/api/telegram-stars/webhook', (req, res, next) => {
    if (!stars || !validTelegramSecret(req.get('x-telegram-bot-api-secret-token'), stars.config.webhookSecret)) {
      res.status(401).json({ ok: false }); return;
    }
    next();
  }, express.json({ limit: '32kb', inflate: false }), async (req, res) => {
    try { res.json(await stars!.receive(req.body)); } catch (error) { fail(error, res); }
  });
  app.post('/api/crypto-wallet/ipn', express.json({ limit: '32kb', inflate: false }), async (req, res) => {
    try { await store.receiveIpn(req.body, req.get('x-nowpayments-sig')); res.json({ ok: true }); }
    catch (error) { fail(error, res); }
  });
  app.use('/internal', express.raw({ type: 'application/json', limit: '4kb', inflate: false }), (req, res, next) => {
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (req.get('origin') || Object.keys(req.query).length || !verifyServiceSignature(requestSecret, 'request', req.get('x-royal-payments-timestamp'),
      req.get('x-royal-payments-signature'), req.method, req.originalUrl, body)) { res.status(401).json({ error: 'Нужна сервисная подпись.' }); return; }
    try { req.body = body ? JSON.parse(body) : undefined; next(); }
    catch { res.status(400).json({ error: 'Некорректный запрос.' }); }
  });
  app.post('/internal/ipn', async (req, res) => {
    try { await store.receiveIpn(req.body, req.get('x-nowpayments-sig')); res.json({ ok: true }); }
    catch (error) { fail(error, res); }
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
      } else if(req.params.action==='refresh'){
        const v=req.body.value;
        if(!v||Object.keys(v).sort().join(',')!=='operationId,playerId'||![v.operationId,v.playerId].every(gameAccountId))throw new CryptoError(400,'Некорректная операция.');
        res.json(await store.refresh(v.playerId,v.operationId));
      } else if(req.params.action==='chain-status'){
        const v=req.body.value;
        if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length) throw new CryptoError(400,'Некорректный запрос.');
        const status=chain?await chain.status():chainStatusDisabled(Date.now());
        const swept=sweeper?await sweeper.decorate(status):status;
        const paid=payouts?await payouts.decorate(swept):swept;
        res.json(notices?await notices.decorate(paid):paid);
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
        else if(keys!==(req.params.action==='chain-casino'?'':'id')) throw new CryptoError(400,'Некорректный запрос.');
        else res.json(req.params.action==='chain-casino'?await casino.report(won):req.params.action==='chain-casino-send'?await casino.send(request,won,req.body.actorId):await casino.cancel(request,req.body.actorId));
      } else throw new CryptoError(404,'Действие не найдено.');
    }catch(error){fail(error,res);}
  });
  const handle = (method: 'get' | 'post', action: string, fn: (id: string, body: unknown, req: express.Request) => Promise<unknown>, register = true) => {
    app[method]('/internal/users/:user/' + action, async (req, res) => {
      try {
        const id = String(req.params.user);
        if (!gameAccountId(id)) throw new CryptoError(400, 'Некорректный игрок.');
        if (register && (store.config.enabled || store.externalCreditsEnabled)) await store.db.prepare('INSERT INTO accounts(id) VALUES (?) ON CONFLICT DO NOTHING').run(id);
        res.json(await fn(id, req.body, req));
      } catch (error) { fail(error, res); }
    });
  };
  handle('get', 'snapshot', id => store.snapshot(id));
  handle('get', 'currencies', () => store.currencies(), false);
  handle('post', 'display-rate', (_id, body) => {
    if (!body || Object.keys(body).join(',') !== 'currency') throw new CryptoError(400, 'Некорректный запрос курса.');
    return store.displayRate((body as { currency: unknown }).currency);
  }, false);
  handle('post', 'deposits', (id, body) => store.deposit(id, body));
  handle('get', 'stars', async id => stars ? stars.snapshot(id) : { enabled: false, operations: [] });
  handle('post', 'stars', (id, body) => {
    if (!stars) throw new CryptoError(503, 'Оплата Telegram Stars пока не подключена.');
    return stars.create(id, body);
  });
  handle('get', 'chain', async id => chain ? chain.snapshot(id) : CHAIN_DISABLED);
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
  handle('post', 'quotes', (id, body) => store.quote(id, body));
  handle('post', 'withdrawals', (id, body) => store.withdraw(id, body));
  handle('post', 'operations/:operation/refresh', (id, body, req) => {
    if (!gameAccountId(req.params.operation) || !body || Object.keys(body).length) throw new CryptoError(400, 'Некорректный запрос проверки.');
    return store.refresh(id, String(req.params.operation));
  });
  app.use((_req, res) => res.status(404).json({ error: 'Метод платежного сервиса не найден.' }));
  app.use(((error, _req, res, _next) => {
    res.status(error?.type === 'entity.too.large' ? 413 : error?.type === 'entity.parse.failed' ? 400 : 503).json({ error: 'Некорректный запрос платежного сервиса.' });
  }) as express.ErrorRequestHandler);
  return app;
}
