import express, { type Application, type ErrorRequestHandler, type Request, type RequestHandler } from 'express';
import sharp from 'sharp';
import { accounts, allowedOrigin, AuthError, cookieToken, type AccountStore } from '../accounts';
import { AdminConfirmation } from '../admin/confirmation';
import { logFailure } from '../admin/failure';
import { adminIds, supportOperatorIds } from '../admin/validation';
import { CryptoError } from '../crypto/config';
import { signupAddress } from '../signupLimit';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { SUPPORT_FILE_BYTES, SUPPORT_FILES_MAX, SUPPORT_FILE_TYPES, SUPPORT_PATH, type DeskPlayer, type DeskSettings, type DeskTicket, type DeskTrial, type DeskTrialAnswer, type SupportState } from '../../src/shared/support';
import { SupportAssistant } from './assistant';
import type { SupportFacts } from './facts';
import type { SupportLetters } from './letter';
import { supportHints, SupportSettings } from './settings';
import { supportText, SupportStore } from './store';

const DESK = '/api/admin/support', SWEEP_MS = 3_600_000;
/** What the assistant knows about the player in a trial of the owner. */
const NOBODY = JSON.stringify({ note: 'Вопрос задаёт администратор клуба, чтобы проверить ответ. Сведений об игроке нет: ни баланса, ни операций, ни промокодов. Отвечай как игроку, по справке.' });
const known = (error: unknown): error is AuthError | CryptoError => error instanceof AuthError || error instanceof CryptoError;
const fields = (req: Request, ...names: string[]) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !names.includes(key))) throw new AuthError(400, 'Некорректный запрос.');
  return body as Record<string, unknown>;
};
const answered = (event: string, run: (req: Request, res: express.Response) => Promise<unknown>): RequestHandler => async (req, res) => {
  try { const value = await run(req, res); if (!res.headersSent) res.json(value); }
  catch (error) {
    if (!known(error)) logFailure(event, error, String(req.route?.path ?? ''));
    res.status(known(error) ? error.status : 503).json({ error: known(error) ? error.message : 'Поддержка сейчас не отвечает. Повтори через минуту.',
      ...(error instanceof AuthError && error.code ? { code: error.code } : {}) });
  }
};
/** A body that is too long or is not JSON. */
const badBody = ((error, _req, res, next) => {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500)
    res.status(error.status).json({ error: error.status === 413 ? 'Файл слишком большой: до 5 МБ.' : 'Некорректный запрос.' });
  else next(error);
}) as ErrorRequestHandler;

/** A fixed number of requests of one account in a minute (or another period), before any work of the database. */
function perMinute(limit: number, period = 60_000, text = 'Слишком много запросов. Подожди минуту.'): RequestHandler {
  const now = Date.now;
  const windows = new Map<string, { count: number; until: number }>(); let cleaned = 0;
  return (_req, res, next) => {
    const at = now(), id: string = res.locals.accountId;
    if (at > cleaned) { for (const [key, entry] of windows) if (entry.until <= at) windows.delete(key); cleaned = at + period; }
    let entry = windows.get(id);
    if (!entry || entry.until <= at) windows.set(id, entry = { count: 0, until: at + period });
    if (++entry.count > limit) { res.setHeader('Retry-After', Math.ceil((entry.until - at) / 1000)); res.status(429).json({ error: text }); return; }
    next();
  };
}

/** A new picture made of the pixels of the sent one: whatever else the file held (place, camera, foreign code) stays out. */
export async function cleanPicture(body: unknown): Promise<Buffer> {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.alloc(0), head = bytes.subarray(0, 12).toString('latin1');
  if (!head.startsWith('\x89PNG\r\n\x1a\n') && !head.startsWith('\xff\xd8\xff') && !(head.startsWith('RIFF') && head.endsWith('WEBP')))
    throw new AuthError(400, 'Подойдут картинки PNG, JPEG или WebP.');
  try {
    let made: Buffer;
    // A screenshot fits at the first try; a photograph of a screen gives way in size, so the database does not grow by megabytes.
    for (const [side, quality] of [[2200, 84], [1600, 70], [1200, 50]]) {
      made = await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
      if (made.length <= 1024 * 1024) break;
    }
    return made!;
  }
  catch { throw new AuthError(400, 'Картинку не удалось открыть. Сохрани скриншот ещё раз и приложи его снова.'); }
}
/** One picture is redrawn at a time, whoever sent it: the server also runs the games. */
function oneByOne(waiting: number) {
  let tail: Promise<unknown> = Promise.resolve(), size = 0;
  return <T>(run: () => Promise<T>): Promise<T> => {
    if (size >= waiting) throw new AuthError(503, 'Сейчас много скриншотов сразу. Повтори через минуту.');
    size++; const work = tail.then(run); tail = work.catch(() => {}).then(() => { size--; }); return work;
  };
}
const sendPicture = (res: express.Response, body: Buffer) => {
  res.setHeader('Content-Type', 'image/webp'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "default-src 'none'"); res.end(body);
};

export type SupportOptions = { store?: AccountStore; support?: SupportStore; settings?: SupportSettings; assistant?: SupportAssistant; facts: SupportFacts; confirmation?: AdminConfirmation;
  letters?: SupportLetters; env?: NodeJS.ProcessEnv; worker?: boolean };

/** The chat of the players and the desk of the operator. The desk is mounted before the finance cabinet, which answers 404 for unknown paths. */
export function installSupport(app: Application, options: SupportOptions) {
  const store = options.store ?? accounts, support = options.support ?? new SupportStore(store), assistant = options.assistant ?? new SupportAssistant();
  const { facts, letters, env = process.env, confirmation = new AdminConfirmation(store) } = options;

  const owners = adminIds(env), settings = options.settings ?? new SupportSettings(store, support.limits, supportOperatorIds(env));

  // ---- The assistant ----
  const handing = new Map<string, Promise<void>>();
  /** The message itself and the news asked for beside it share one answer. */
  const handOver = (accountId: string) => {
    const work = handing.get(accountId) ?? makeTicket(accountId).finally(() => handing.delete(accountId));
    handing.set(accountId, work); return work;
  };
  /** The assistant is switched off: the question becomes a ticket. When the tickets of the day are used up, the button under the line says so. */
  const makeTicket = async (accountId: string) => {
    if (!await support.owed(accountId)) return;
    try { await support.callOperator(accountId, true); }
    catch (error) {
      if (!(error instanceof AuthError)) throw error;
      await support.answer(accountId, (await support.history(accountId)).upTo, { text: '', note: 'unavailable', offer: true });
    }
  };
  const thinking = new Set<string>(), running = new Set<Promise<void>>(); let stopped = false;
  const answer = async (accountId: string, address: string) => {
    const [{ talk, upTo }, data] = await Promise.all([support.history(accountId), facts.forAssistant(accountId)]), question = talk.filter(line => line.player).at(-1);
    if (!question) return;
    const { assistant: on, hints, limits } = await settings.read();
    if (!on) return handOver(accountId);
    if (!assistant.available) return support.answer(accountId, upTo, { text: '', note: 'unavailable', offer: true });
    // An account that has brought no money costs nothing to make, so such accounts are also counted by their address.
    const newcomer = data.paid ? undefined : address, allowed = await support.consume(accountId, newcomer, limits);
    const reply = allowed === 'ok' ? await assistant.ask(data.text, talk, hints) : undefined;
    if (!reply && allowed === 'ok') await support.release(accountId, newcomer);
    if (!reply) return support.answer(accountId, upTo, { text: '', note: allowed === 'account' ? 'limit' : 'unavailable', offer: true });
    return support.answer(accountId, upTo, { text: reply.reply, offer: reply.next === 'offer', operation: reply.operation === null ? undefined : data.operations[reply.operation] },
      reply.next === 'operator' ? { reason: reply.reason, topic: reply.topic || question.text, why: reply.why } : undefined);
  };
  /** The page does not wait for the answer in one long request: it asks for the state again. */
  const think = (accountId: string, address: string) => {
    if (stopped || thinking.has(accountId)) return;
    thinking.add(accountId);
    const work = (async () => {
      // A line that came while the first was being answered gets an answer of its own.
      try { while (!stopped && await support.owed(accountId)) await answer(accountId, address); }
      catch (error) {
        logFailure('support-answer', error);
        await support.history(accountId).then(({ upTo }) => support.answer(accountId, upTo, { text: '', note: 'unavailable', offer: true })).catch(() => {});
      } finally { thinking.delete(accountId); }
    })();
    running.add(work); void work.finally(() => running.delete(work));
  };

  // ---- Player ----
  app.use(SUPPORT_PATH, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin')) || req.method !== 'GET' && !req.get('origin') && req.get('sec-fetch-site') === 'cross-site') { res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return; }
    const account = (await store.session(cookieToken(req.headers.cookie)).catch(() => undefined))?.account;
    if (!account || req.get(WALLET_ACCOUNT_HEADER) !== account.id) { res.status(401).json({ error: 'Войди в аккаунт, чтобы написать в поддержку.' }); return; }
    res.locals.accountId = account.id; next();
  }, perMinute(120));
  const player = (run: (accountId: string, req: Request, res: express.Response) => Promise<unknown>) => answered('support', (req, res) => run(res.locals.accountId, req, res));
  /** An answer owed since before a restart is taken up again as soon as the page asks. */
  const state = async (accountId: string, req: Request): Promise<SupportState> => {
    const { assistant: on } = await settings.read(); let owed = await support.owed(accountId);
    if (owed && !on) { await handOver(accountId); owed = false; }
    const view = await support.view(accountId);
    if (owed) think(accountId, signupAddress(req.ip));
    return { ...view, thinking: owed && !view.ticket, letters: !!letters, assistant: on };
  };
  app.get(SUPPORT_PATH, player(state));
  app.get(SUPPORT_PATH + '/unread', player(accountId => support.unread(accountId)));
  app.get(SUPPORT_PATH + '/files/:id', player(async (accountId, req, res) => sendPicture(res, await support.file(req.params.id, accountId))));
  const redraw = oneByOne(12), uploading = new Map<string, number>();
  /** The three pictures of one message at a time; their bodies wait in memory. */
  const fewAtOnce: RequestHandler = (_req, res, next) => {
    const id: string = res.locals.accountId, count = uploading.get(id) ?? 0;
    if (count >= SUPPORT_FILES_MAX) { res.status(429).json({ error: 'Слишком много запросов. Подожди минуту.' }); return; }
    uploading.set(id, count + 1);
    res.once('close', () => { const left = uploading.get(id)! - 1; if (left) uploading.set(id, left); else uploading.delete(id); });
    next();
  };
  // Pictures that do not open are counted here too; the store counts only the saved ones.
  app.post(SUPPORT_PATH + '/files', perMinute(10), perMinute(60, 86_400_000, 'Сегодня уже приложено много скриншотов. Остальные можно добавить завтра.'), fewAtOnce, async (_req, res, next) => {
    try { await support.mayUpload(res.locals.accountId); next(); }
    catch (error) { res.status(known(error) ? error.status : 503).json({ error: known(error) ? error.message : 'Поддержка сейчас не отвечает. Повтори через минуту.' }); }
  }, express.raw({ type: [...SUPPORT_FILE_TYPES], limit: SUPPORT_FILE_BYTES, inflate: false }), player(async (accountId, req) => support.saveFile(accountId, await redraw(() => cleanPicture(req.body)))));
  const json = express.json({ limit: '16kb', inflate: false });
  app.post(SUPPORT_PATH + '/messages', json, player(async (accountId, req) => {
    await support.post(accountId, fields(req, 'id', 'text', 'files'));
    return state(accountId, req);
  }));
  app.post(SUPPORT_PATH + '/operator', json, player(async (accountId, req) => { fields(req); await support.callOperator(accountId); return state(accountId, req); }));
  app.post(SUPPORT_PATH + '/seen', json, player(async (accountId, req) => { await support.markSeen(accountId, fields(req, 'seq').seq); return support.unread(accountId); }));
  app.post(SUPPORT_PATH + '/new', json, player(async (accountId, req) => { fields(req); await support.startOver(accountId); return state(accountId, req); }));
  app.use(SUPPORT_PATH, badBody);
  app.use(SUPPORT_PATH, (_req, res) => { res.status(405).json({ error: 'Операция не поддерживается.' }); });

  // ---- The desk ----
  const operator = async (accountId: string) => owners.has(accountId) || settings.isOperator(accountId);
  app.use(DESK, async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie'); res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!allowedOrigin(req.get('origin'))) throw new AuthError(403, 'Источник запроса не разрешён.');
      const session = await store.session(cookieToken(req.headers.cookie));
      if (!session) throw new AuthError(401, 'Войди в аккаунт оператора.');
      if (!await operator(session.account.id)) throw new AuthError(403, 'Доступ к заявкам закрыт.');
      if (req.method !== 'GET' && (!req.get('origin') || req.get('x-royal-admin-account') !== session.account.id)) throw new AuthError(403, 'Обнови кабинет и повтори действие.');
      await confirmation.entered(session.hash, req.query.watch === '1');
      res.locals.actorId = res.locals.accountId = session.account.id; res.locals.session = session.hash; next();
    } catch (error) {
      res.status(known(error) ? error.status : 503).json({ error: known(error) ? error.message : 'Кабинет временно недоступен.', ...(error instanceof AuthError && error.code ? { code: error.code } : {}) });
    }
  }, json);
  const desk = (run: (actorId: string, req: Request, res: express.Response) => Promise<unknown>) => answered('admin-support', (req, res) => run(res.locals.actorId, req, res));
  const number = (req: Request) => Number(req.params.number);
  const ticket = async (actorId: string, id: number): Promise<DeskTicket> => {
    const found = await support.ticket(id), [person, money] = await Promise.all([store.financeAdmin.player(found.playerId), facts.card(found.playerId)]);
    const card: DeskPlayer = { id: person.id, name: person.name, joinedAt: Number(person.joinedAt), blocked: !!person.blocked, ...money,
      // An employee answers inside the ticket; the mailbox of the player is for the owner only.
      ...(owners.has(actorId) ? { email: person.email } : {}) };
    return { ...found, person: card, letters: !!letters };
  };
  app.get(DESK + '/count', desk(async () => ({ unanswered: await support.unanswered() })));
  app.get(DESK + '/tickets', desk((_actor, req) => support.list(req.query.status ?? 'all', Number(req.query.page ?? 1))));
  app.get(DESK + '/tickets/:number', desk((actor, req) => ticket(actor, number(req))));
  app.get(DESK + '/files/:id', desk(async (_actor, req, res) => sendPicture(res, await support.file(req.params.id))));
  app.post(DESK + '/tickets/:number/reply', desk(async (actor, req) => {
    const id = number(req), { accountId, letter } = await support.reply(actor, id, fields(req, 'id', 'text', 'basis', 'force'));
    // The answer is saved whatever happens to the letter.
    if (letter && letters) void store.financeAdmin.player(accountId).then(person => letters.replied(person.email, id)).catch(() => false)
      .then(sent => sent ? undefined : support.letterFailed(id)).catch(error => logFailure('support-letter', error));
    return ticket(actor, id);
  }));
  app.post(DESK + '/tickets/:number/status', desk(async (actor, req) => { const id = number(req), { status, basis } = fields(req, 'status', 'basis'); await support.setStatus(actor, id, status, basis); return ticket(actor, id); }));
  app.post(DESK + '/tickets/:number/mute', desk(async (actor, req) => { const id = number(req); await support.mute(actor, id, fields(req, 'muted').muted); return ticket(actor, id); }));

  // ---- «Настройки», for the owner only ----
  app.use(DESK + '/settings', (_req, res, next) => { if (owners.has(res.locals.actorId)) next(); else res.status(403).json({ error: 'Настройки поддержки меняет только администратор.' }); });
  const shown = async (): Promise<DeskSettings> => {
    const [{ assistant: on, hints, limits }, usedToday, operators] = await Promise.all([settings.read(), support.usedToday(), settings.operators()]);
    return { assistant: on, connected: assistant.available, hints, ...limits, usedToday, operators };
  };
  app.get(DESK + '/settings', desk(shown));
  app.post(DESK + '/settings/assistant', desk(async (actor, req) => { await settings.setAssistant(actor, fields(req, 'on').on); return shown(); }));
  app.post(DESK + '/settings/hints', desk(async (actor, req) => { const { hints, basis } = fields(req, 'hints', 'basis'); await settings.setHints(actor, hints, basis); return shown(); }));
  app.post(DESK + '/settings/limits', desk(async (actor, req) => { const { accountDaily, globalDaily } = fields(req, 'accountDaily', 'globalDaily'); await settings.setLimits(actor, accountDaily, globalDaily); return shown(); }));
  // A new operator reads the letters of the players, so it takes the same code as money does.
  app.post(DESK + '/settings/operators', desk(async (actor, req, res) => { const { email } = fields(req, 'email'); await confirmation.require(res.locals.session); await settings.addOperator(actor, email, owners); return shown(); }));
  app.post(DESK + '/settings/operators/remove', desk(async (actor, req) => { await settings.removeOperator(actor, fields(req, 'id').id); return shown(); }));
  /** Paid like a question of a player, but outside the questions of the day; so it has limits of its own. */
  app.post(DESK + '/settings/try', perMinute(10), perMinute(100, 86_400_000, 'Сегодня уже много проверок. Остальные можно сделать завтра.'), desk(async (_actor, req): Promise<DeskTrial> => {
    const body = fields(req, 'question', 'hints'), question = supportText(body.question, true), draft = supportHints(body.hints), { hints } = await settings.read();
    if (!assistant.available) throw new AuthError(503, 'Нейросеть не подключена, проверить ответ нельзя.');
    const ask = async (words: string): Promise<DeskTrialAnswer> => {
      const reply = await assistant.ask(NOBODY, [{ player: true, text: question, files: 0, pictures: [] }], words);
      return reply ? { text: reply.reply, next: reply.next } : null;
    };
    const [saved, edited] = await Promise.all([ask(hints), draft === hints ? undefined : ask(draft)]);
    if (!saved && !edited) throw new AuthError(503, 'Помощник не ответил: оба сервиса молчат. Повтори через минуту.');
    return { saved, ...(edited === undefined ? {} : { edited }) };
  }));
  app.use(DESK, badBody);
  app.use(DESK, (_req, res) => { res.status(404).json({ error: 'Действие не найдено.' }); });

  const sweep = () => support.sweep().catch(error => logFailure('support-sweep', error));
  const timer = options.worker === false ? undefined : setInterval(sweep, SWEEP_MS); timer?.unref();
  return { support, settings, /** Who answers the tickets: the owners and the employees. */ operator, /** Waits a little for the answers already paid for. */
    stop: async () => { stopped = true; clearInterval(timer); await Promise.race([Promise.allSettled([...running]), new Promise(resolve => setTimeout(resolve, 5000).unref())]); } };
}
