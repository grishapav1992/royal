import { listenHost } from '../listenHost';
import { createPaymentApp } from './app';
import { createChainCasino, createChainPayouts, createChainSweeper, createOfficialSanctions, createOwnerNotices, createPaymentRuntime, createRiskScorer } from './runtime';
import { startPaymentWorkers } from './workers';
import { ServicePulse } from './pulse';
import { repairTimes, ServiceLives, ServiceRepair, watchThread } from './repair';
import { startChainGatewayWorker } from '../chain-gateway/deposits';
import { chainGatewayAvailable } from '../chain-gateway/config';
import { ChainReserve } from '../chain-gateway/reserve';
import { checkSettings } from './check-settings';

// Asked by deployment/cashier-live/switch.py before it stops anything: the settings are read as at a start, and nothing else happens.
if (process.argv.includes('--check-settings')) {
  let answer: object, code = 0;
  try { answer = checkSettings(); } catch (error) { answer = { error: error instanceof Error ? error.message : 'Unknown error' }; code = 2; }
  await new Promise(resolve => process.stdout.write(JSON.stringify(answer) + '\n', resolve));
  process.exit(code);
}

const times = repairTimes();
const late = setTimeout(() => { console.error('The payment service did not start in time: it ends now and starts again'); process.exit(1); }, times.silenceMs);
const { db, store, outbox, requestSecret, chain } = createPaymentRuntime();
await Promise.all([store.ready, chain.ready]);
const role = (await db.prepare(`SELECT current_user AS role,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
  has_schema_privilege(current_user,'royal_game','USAGE') AS game_access FROM pg_roles WHERE rolname=current_user`).get())!;
if (process.env.NODE_ENV === 'production' && (role.role !== 'royal_payments_app' || role.rolsuper || role.rolcreatedb || role.rolcreaterole
  || role.rolreplication || role.rolbypassrls || role.game_access)) throw new Error('Payment database role must be isolated from the game');
// After the migrations: an error in the sweep settings, the gas key, the MistTrack key or the Telegram token file stops the start like any other settings error.
// One MistTrack scorer checks the sender of every deposit before it is credited and the destination of every payout.
const risk = createRiskScorer(chain.config);
chain.useRiskScorer(risk);
const sweeper = createChainSweeper(chain, db);
const sanctions = createOfficialSanctions(chain, db);
const payouts = createChainPayouts(chain, store, process.env, undefined, undefined, risk, undefined, sanctions);
const notices = createOwnerNotices(chain, db);
// What the owner's credits in the cabinet are checked against: the casino's own money in the own gateway.
const reserve = new ChainReserve(db, chain.config, (network, wallet) => payouts.walletUnits(network, wallet));
if (reserve.connected) store.reserve = reserve;
const casino = createChainCasino(chain, store, payouts);
const port = Number(process.env.PORT ?? 2570);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid payment service port');
const pulse = new ServicePulse();
const server = createPaymentApp(store, requestSecret, chain, sweeper, payouts, notices, casino, pulse, outbox).listen(port, listenHost());
const games = chain.config.games ? (id: string) => chainGatewayAvailable(chain.config, id) : undefined;
const moved = games && pulse.watch('games', () => store.moveToGames(games));
const stopWorkers = startPaymentWorkers({ moveToGames: () => moved!() }, { flush: pulse.watch('events', () => outbox.flush()) }, games);
// With the gateway off none of its loops run, so none is watched.
const stopChain = !chain.config.enabled ? async () => {} : startChainGatewayWorker({ config: chain.config, scan: pulse.watch('deposits', () => chain.scan()),
  checkStep: pulse.watch('checks', () => chain.checkStep()), flush: pulse.watch('journal', () => chain.flush()) }, 5000, 60_000,
pulse.loop('sweeps', sweeper), pulse.loop('payouts', payouts), pulse.loop('notices', notices), pulse.loop('sanctions', sanctions), pulse.loop('casino', casino));
clearTimeout(late);
// A hung service ends itself, and Docker starts it again. Without the record of its starts nothing would keep it from doing so for ever.
const lives = new ServiceLives(db, (alert, message) => chain.recordAlert(alert, message), times);
const recorded = await lives.begin().then(() => true, error => { console.error('The start of the payment service was not recorded, it will not repair itself: ' + (error as Error).message); return false; });
const repair = new ServiceRepair(pulse, lives, () => chain.flush(), () => process.exit(1), times);
const stopRepair = recorded ? repair.start() : () => {}, stopWatch = recorded ? watchThread(lives.mayEndAt, times) : () => {};
async function stop() {
  stopRepair(); stopWatch();
  // Not after the steps: one may take longer than the ten seconds Docker waits, and the next start would take this end for a bad one.
  const told = recorded ? lives.end('stop').catch(() => {}) : undefined;
  const pending = Promise.all([stopWorkers(), stopChain()]);
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pending; await told;
  await db.close();
}
process.once('SIGTERM', () => { void stop(); }); process.once('SIGINT', () => { void stop(); });
