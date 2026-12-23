// Проверка лимита перед кошельком и раздел «Банк и лимиты» кабинета владельца.
// Подключается до installDemoWallet и до кабинета финансов (у того обработчик 404 для неизвестных путей /api/admin).
import express, { type Application, type ErrorRequestHandler, type RequestHandler } from 'express';
import { accounts, allowedOrigin, cookieToken, AuthError, type AccountStore } from '../accounts';
import { CryptoError } from '../crypto/config';
import { adminIds, requireFinanceAdmin } from '../admin/validation';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { GAME_MODULES } from '../../src/modules/GameModuleCatalog';
import { maxStakeUnits, riskRefusalText } from '../../src/shared/riskLimits';
import { expansionFactor, stakeExposure } from './maxPayout';
import { RiskError, RiskStore } from './store';
import { acceptedOperation, type CashGames } from '../cash/store';
import { onCash } from '../cash/routes';
import { CASH_LIMITS_PATH } from '../../src/shared/cashBalance';
import { createDemoWalletRequestLimit } from '../demoWalletRequestLimit';

const errorText = (error: unknown) => error instanceof RiskError || error instanceof CryptoError || error instanceof AuthError ? error.message : '';
const errorStatus = (error: unknown) => error instanceof RiskError || error instanceof CryptoError || error instanceof AuthError ? error.status : 503;

export function riskGameTable(capUnits: number) {
  const rows: { gameId: string; factor: number; maxStakeUnits: number; overCap: boolean }[] = [];
  for (const m of GAME_MODULES) {
    const factor = expansionFactor(m.gameId);
    if (factor !== null) rows.push({ gameId: m.gameId, factor, maxStakeUnits: maxStakeUnits(capUnits, factor), overCap: factor * 10 > capUnits });
  }
  return rows;
}

/** Ставки, которые кошелёк уже принял: ключ из пути, аккаунта, номера операции, игры и ставки. Память ограничена. */
export class AdmittedStakes {
  private entries = new Map<string, number>();
  constructor(private max = 100_000, private ttlMs = 24 * 3_600_000, private now = () => Date.now()) {}
  add(key: string) {
    this.entries.delete(key); this.entries.set(key, this.now() + this.ttlMs);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }
  has(key: string) {
    const until = this.entries.get(key);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.entries.delete(key); return false;
  }
}

export function installRiskLimits(app: Application, options: { store?: AccountStore; risk?: RiskStore; env?: NodeJS.ProcessEnv; cash?: CashGames } = {}) {
  const store = options.store ?? accounts, env = options.env ?? process.env, db = store.progression.db;
  const risk = options.risk ?? new RiskStore(db, Promise.all([store.ready, store.progression.ready]));
  // Игры на деньги кассы: банк и доля те же, а итог дня и тормоз свои. Тестовые ставки не меняют лимиты настоящих и наоборот.
  const cash = options.cash, cashRisk = cash && new RiskStore(cash.db, cash.ready, undefined, risk);

  // ---- Лимит ставки перед общим игровым балансом ----
  const admitted = new AdmittedStakes(), overLimit = createDemoWalletRequestLimit();
  const admission: RequestHandler = async (req, res, next) => {
    try {
      // Express находит маршрут без учёта регистра и косой черты в конце: лимит обязан узнать тот же адрес.
      const exposure = stakeExposure(req.path.toLowerCase().replace(/\/+$/, ''), req.body);
      if (!exposure) { next(); return; }
      const key = [onCash() ? 'cash' : req.baseUrl.toLowerCase(), req.get(WALLET_ACCOUNT_HEADER) ?? '', String(req.body?.id ?? ''), exposure.gameId, exposure.stakeUnits.toString()].join('|');
      const state = await (onCash() ? cashRisk! : risk).state();
      const factor = Number(exposure.maxPayoutUnits) / Number(exposure.stakeUnits), allowed = maxStakeUnits(state.payoutCapUnits, factor);
      // Даже наименьшая ставка выше предела: игру не закрываем, минимальную ставку принимаем, кабинет это показывает.
      if (exposure.maxPayoutUnits <= BigInt(state.payoutCapUnits) || exposure.stakeUnits <= BigInt(allowed)) {
        // Кошелёк принял ставку: её повтор пройдёт и после снижения лимита.
        if (typeof req.body?.id === 'string') res.once('finish', () => { if (res.statusCode === 200) admitted.add(key); });
        next(); return;
      }
      if (admitted.has(key)) { next(); return; }
      // Отказ только игроку, вошедшему в аккаунт: остальные запросы кошелёк отклоняет сам, без работы с базой здесь.
      if (!allowedOrigin(req.get('origin'))) { next(); return; }
      const account = (await store.session(cookieToken(req.headers.cookie)).catch(() => undefined))?.account;
      if (!account || req.get(WALLET_ACCOUNT_HEADER) !== account.id) { next(); return; }
      res.locals.accountId = account.id;
      let counted = false;
      overLimit(req, res, () => { counted = true; });
      if (!counted) return;
      // Номер операции уже принят кошельком: повтор должен вернуть прежний результат даже после снижения лимита.
      if (req.baseUrl.toLowerCase() === '/api/demo-wallet' && await acceptedOperation(onCash() ? cash!.db : db, account.id, req.body?.id)) { next(); return; }
      res.status(409).json({ error: riskRefusalText(allowed), maxStakeUnits: allowed });
    } catch (error) { next(error); }
  };
  // Тело разбирается здесь только у POST; ошибки разбора отвечают теми же словами, что и кошелёк.
  const parse = express.json({ limit: '2kb', inflate: false });
  const bodyError: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.type === 'entity.too.large') res.status(413).json({ error: 'Запрос к кошельку слишком большой.' });
    else if (error?.type === 'entity.parse.failed') res.status(400).json({ error: 'Некорректный JSON запроса к кошельку.' });
    else if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) res.status(error.status).json({ error: 'Неподдерживаемый формат запроса к кошельку.' });
    else next(error);
  };
  // Тот же лимит для тестового USDT: его кошелёк принимает те же пути и тела запросов.
  app.use(['/api/demo-wallet', '/api/game-wallet'], ((req, res, next) => req.method === 'POST' ? parse(req, res, next) : next()) as RequestHandler, bodyError, admission);

  // ---- Лимиты для игр: наибольшая ставка по каждой игре, без сведений о банке ----
  const limits = (of: RiskStore): RequestHandler => async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const state = await of.state();
      res.json({ games: Object.fromEntries(riskGameTable(state.payoutCapUnits).map(g => [g.gameId, g.maxStakeUnits])) });
    } catch { res.status(503).json({ error: 'Лимиты ставок временно недоступны.' }); }
  };
  app.get('/api/risk/limits', limits(risk));
  if (cashRisk) app.get(CASH_LIMITS_PATH, limits(cashRisk));

  // ---- Кабинет владельца ----
  const ids = adminIds(env), attempts = new Map<string, number[]>();
  app.use('/api/admin/risk', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie'); res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!allowedOrigin(req.get('origin'))) throw new CryptoError(403, 'Источник запроса не разрешён.');
      const session = await store.session(cookieToken(req.headers.cookie));
      if (!session) throw new CryptoError(401, 'Войди в аккаунт владельца.');
      requireFinanceAdmin(session.account.id, ids);
      if (req.method !== 'GET' && (!req.get('origin') || req.get('x-royal-admin-account') !== session.account.id))
        throw new CryptoError(403, 'Обнови кабинет и повтори действие.');
      res.locals.actorId = session.account.id; next();
    } catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Кабинет временно недоступен.' }); }
  }, express.json({ limit: '4kb', inflate: false }));
  app.use('/api/admin/risk', ((error, _req, res, next) => {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) res.status(400).json({ error: 'Некорректный запрос кабинета.' });
    else next(error);
  }) as ErrorRequestHandler);
  const admin = (fn: (actorId: string, req: express.Request) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await fn(res.locals.actorId, req)); }
    catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Действие не подтверждено. Обнови раздел и проверь результат.' }); }
  };
  const view = async (fresh = false) => {
    const state = await risk.state(fresh);
    return { state, games: riskGameTable(state.payoutCapUnits), events: await risk.events(30), ...(cashRisk ? { cash: await cashRisk.state(fresh) } : {}) };
  };
  app.get('/api/admin/risk', admin(() => view(true)));
  app.post('/api/admin/risk', admin(async (actorId, req) => {
    const value = req.body as Record<string, unknown> | undefined;
    if (!value || typeof value !== 'object' || !('password' in value)) throw new RiskError(400, 'Подтверди изменение паролем.');
    // Неверный пароль можно ввести не больше десяти раз в минуту.
    const now = Date.now(), failures = (attempts.get(actorId) ?? []).filter(at => now - at < 60_000);
    if (failures.length >= 10) throw new RiskError(429, 'Слишком много неверных паролей. Подожди минуту.');
    try { await store.verifyPassword(actorId, value.password); }
    catch (error) { attempts.set(actorId, [...failures, now]); throw error; }
    attempts.delete(actorId);
    const { password: _p, ...update } = value;
    await risk.update(actorId, update);
    return view(true);
  }));
  return { risk, cashRisk };
}
