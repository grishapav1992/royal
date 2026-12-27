import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import { accounts } from '../server/accounts';
import { AdminConfirmation } from '../server/admin/confirmation';
import { recordDemoUnits } from '../server/demoWalletAmounts';
import { installFinanceAdmin } from '../server/admin/routes';
import { installPromoCodes } from '../server/promo/routes';
import { SupportAssistant, type AssistantReply, type Service } from '../server/support/assistant';
import { depositMeaning, payoutProblem, searchMeaning, SupportFacts } from '../server/support/facts';
import { installSupport } from '../server/support/routes';
import { KEEP_MS, SupportStore } from '../server/support/store';
import type { DeskList, DeskTicket, SupportState } from '../src/shared/support';

const ORIGIN = 'http://localhost:5173', DAY = 86_400_000, MINUTE = 60_000, ALL = Number.MAX_SAFE_INTEGER;
let now = Date.now(), url = '';
type Signed = { token: string; account: { id: string; name: string; email: string } };
const signIn = (name: string) => accounts.login(`support-${name}@example.test`) as unknown as Promise<Signed>;
const [owner, operator, anna, boris, vera, gleb, dina] = await Promise.all(['owner', 'operator', 'anna', 'boris', 'vera', 'gleb', 'dina'].map(signIn));
const env = { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id, SUPPORT_OPERATOR_ACCOUNT_IDS: operator.account.id };

/** The two services in memory: what each of them answers next and what it was sent. */
const said = (over: Partial<AssistantReply> = {}) => ({ reply: 'Ответ.', next: 'answer', reason: 'unknown', topic: 'Вопрос', why: '', operation: null, ...over });
let answers: { a6api: () => object | number; codex: () => object | number } = { a6api: () => said(), codex: () => said() };
const asked: { service: string; body: any }[] = [];
let gate: Promise<void> | undefined;
const services = (): Service[] => [{ name: 'a6api', key: 'one', model: 'm1', url: 'https://a.test/v1' }, { name: 'codex-sale', key: 'two', model: 'm2', url: 'https://c.test/v1' }];
const request = (async (target: string, init: RequestInit) => {
  const first = String(target).includes('a.test'); asked.push({ service: first ? 'a6api' : 'codex', body: JSON.parse(String(init.body)) });
  await gate;
  const answer = first ? answers.a6api() : answers.codex();
  if (typeof answer === 'number') return new Response('secret of the service', { status: answer });
  const text = JSON.stringify(answer);
  return Response.json(first ? { choices: [{ finish_reason: 'stop', message: { content: text } }] } : { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] });
}) as unknown as typeof fetch;

const at = Date.now();
const money = { snapshot: async () => ({ state: 'enabled', balanceUnits: '12500000', reservedUnits: '0', operations: [] }),
  chain: async () => ({ enabled: true, minDepositUnits: '10000000', pooledUnits: '0', networks: [{ id: 'base', name: 'Base', paused: false, tokens: [{ symbol: 'USDC' }] }], searches: [],
    deposits: [{ network: 'base', networkName: 'Base', token: 'USDC', units: '25000000', takenUnits: '100000000', state: 'written_off', writtenOffAt: at, createdAt: at - 1000, txHash: '0x' + 'ab'.repeat(32) }] }),
  chainPayouts: async () => ({ enabled: true, networks: [], payouts: [{ networkName: 'Base', token: 'USDC', address: '0x' + '12'.repeat(20), units: '30000000', state: 'approval', text: 'Вывод ждёт подтверждения.', createdAt: at }] }) } as any;
const store = Object.create(accounts, { cryptoWallet: { value: { config: { url: 'http://pay.test' } } } }) as typeof accounts;
const letters: { email: string; ticket: number }[] = []; let letterWorks = true;
const support = new SupportStore(accounts, { accountDaily: 6, globalDaily: 1000 }, () => now);
const app = express();
installPromoCodes(app, { env, worker: false, confirmation: new AdminConfirmation(accounts, undefined, true) });
const desk = installSupport(app, { store: accounts, support, env, worker: false, facts: new SupportFacts(store, money), confirmation: new AdminConfirmation(accounts, undefined, true),
  assistant: new SupportAssistant(request, services, () => now), letters: { replied: async (email, ticket) => { letters.push({ email, ticket }); return letterWorks; } } });
installFinanceAdmin(app, accounts, env, { confirmation: new AdminConfirmation(accounts, undefined, true) });
const server = app.listen(0, '127.0.0.1');
before(async () => { if (!server.listening) await once(server, 'listening'); url = 'http://127.0.0.1:' + (server.address() as { port: number }).port; await support.ready; });
after(async () => { await desk.stop(); server.closeAllConnections(); server.close(); await accounts.close(); });

const call = async (who: Signed, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body),
    headers: { Cookie: 'royal_session=' + who.token, 'Content-Type': raw ? 'image/png' : 'application/json', Origin: ORIGIN, 'x-royal-account-id': who.account.id, 'x-royal-admin-account': who.account.id, ...headers } });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, type, body: type.includes('json') ? await res.json() as any : Buffer.from(await res.arrayBuffer()) as any };
};
const settled = async (who: Signed): Promise<SupportState> => { for (let i = 0; i < 200; i++) { const { body } = await call(who, '/api/support'); if (!body.thinking) return body; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error('still thinking'); };
const write = async (who: Signed, text: string, files: string[] = [], id = randomUUID()) => { const res = await call(who, '/api/support/messages', { id, text, files }); assert.equal(res.status, 200, JSON.stringify(res.body)); return settled(who); };
/** A ticket made at once, as with the assistant switched off. */
const handOver = async (who: Signed) => { await support.callOperator(who.account.id, (await support.history(who.account.id)).upTo); return (await support.view(who.account.id)).ticket!; };
const last = (state: SupportState) => state.messages.at(-1)!;
const picture = (width = 60) => sharp({ create: { width, height: 40, channels: 3, background: '#a03040' } }).withExif({ IFD0: { Copyright: 'home address' } }).png().toBuffer();

test('a question is answered by the first service and makes no ticket', async () => {
  answers.a6api = () => said({ reply: 'Перевод отменила сеть.', operation: 1 });
  const state = await write(anna, 'Где деньги? Пишите на me@mail.ru, кошелёк 0x' + '34'.repeat(20));
  assert.equal(state.ticket, null);
  assert.deepEqual(state.messages.map(m => m.author), ['player', 'assistant']);
  assert.deepEqual(last(state).operation, { kind: 'deposit', units: '25000000', network: 'Base', state: 'taken', at: at - 1000 });
  const sent = JSON.stringify(asked.at(-1)!.body);
  assert.match(sent, /с баланса списано 100\.00 USD: сам перевод и выигрыш на него 75\.00 USD/);
  for (const secret of ['me@mail.ru', '34'.repeat(20), 'ab'.repeat(32), '12'.repeat(20), anna.account.email, anna.account.id]) assert.ok(!sent.includes(secret), secret);
  assert.match(sent, /\[почта\]/); assert.match(sent, /\[адрес кошелька\]/);
});

test('the second service replaces the first; only a silence that lasts goes to a person', async () => {
  const before = asked.length;
  answers = { a6api: () => 500, codex: () => said({ reply: 'Запасной ответ.' }) };
  assert.equal(last(await write(boris, 'Первый вопрос')).text, 'Запасной ответ.');
  assert.deepEqual(asked.slice(before).map(a => a.service), ['a6api', 'codex']);
  // The one that has just failed is asked last for a minute.
  await write(boris, 'Второй вопрос');
  assert.deepEqual(asked.slice(before + 2).map(a => a.service), ['codex']);
  answers = { a6api: () => 503, codex: () => 429 };
  for (const text of ['Третий вопрос', 'Ещё раз', 'И ещё']) {
    const state = await write(boris, text); now += MINUTE;
    assert.deepEqual([last(state).note, state.ticket], ['unavailable', null], 'a short failure makes no ticket');
    assert.ok(!JSON.stringify(state).includes('secret of the service'));
  }
  now += 10 * MINUTE; const state = await write(boris, 'Вы где?');
  assert.deepEqual([state.ticket!.status, last(state).note], ['new', 'ticket']);
  const ticket = (await call(owner, '/api/admin/support/tickets/' + state.ticket!.number)).body as DeskTicket;
  assert.deepEqual([ticket.reason, ticket.topic], ['failed', 'Третий вопрос']);
  now += 2 * MINUTE; answers = { a6api: () => said(), codex: () => said() };
});

test('the player cannot make a ticket, and the assistant tries twice before a person is asked', async () => {
  const who = await signIn('tries') as Signed; answers.a6api = () => said({ reply: 'Передаю оператору.', next: 'operator', reason: 'person' });
  for (const text of ['Позови оператора', 'Живого человека!']) {
    now += MINUTE; const state = await write(who, text);
    assert.equal(state.ticket, null); assert.match(last(state).text, /Давай разберёмся здесь/, 'no promise of an operator who is not coming');
  }
  assert.match(asked.at(-1)!.body.messages[0].content, /уже ответил в этом разговоре: 1\. Поэтому "operator" сейчас возможен только/);
  assert.equal((await call(who, '/api/support/operator', {})).status, 405); assert.equal((await call(who, '/api/support')).body.ticket, null);
  now += MINUTE; assert.equal((await write(who, 'Ничего не помогло')).ticket!.status, 'new');
  assert.doesNotMatch(asked.at(-1)!.body.messages[0].content, /сейчас возможен только/);
  // A stranger in the account waits for nobody's tries, and an English speaker is asked in English.
  const urgent = await signIn('urgent') as Signed; answers.a6api = () => said({ next: 'operator', reason: 'access' });
  assert.ok((await write(urgent, 'В мой аккаунт вошёл чужой')).ticket);
  const english = await signIn('english') as Signed; answers.a6api = () => said({ next: 'operator', reason: 'unknown' });
  assert.match(last(await write(english, 'operator please')).text, /sort this out/);
  answers.a6api = () => said();
});

test('the assistant sees the last rounds, an unfinished one and why the balance changed', async () => {
  const who = await signIn('rounds') as Signed, id = who.account.id, db = accounts.financeAdmin.db; await accounts.wallet.ready;
  const record = (operation: string, kind: 'deposit' | 'bet' | 'win', amount: number, balance: number, source: string) => recordDemoUnits(db, id, operation, kind, amount, balance, source);
  await record('d', 'deposit', 2000, 2000, 'royal-coins');
  await db.prepare("INSERT INTO demo_casino_sessions(account_id,id,game_id,state,payload,reserved_units) VALUES(?,'s','studio-dracona','active','{}',0)").run(id);
  for (const step of ['s1', 's2']) await db.prepare("INSERT INTO demo_casino_requests(account_id,id,request_key,session_id,created_at) VALUES(?,?,'k','s',1)").run(id, step);
  await record('s1', 'bet', -500, 1500, 'studio-dracona'); await record('s2', 'win', 120, 1620, 'studio-dracona');
  await record('f', 'bet', -300, 1320, 'club-fine');
  const { games } = JSON.parse((await new SupportFacts(store, money).forAssistant(id)).text);
  assert.match(games.balanceKind, /тестовый/); assert.deepEqual(games.unfinishedRounds, ['Дракона']);
  assert.deepEqual(games.lastChanges.map((line: string) => line.replace(/^.*?\d\d:\d\d: /, '')), ['штраф клуба 3.00 USD, баланс после этого 13.20 USD',
    'игра «Дракона»: ставка 5.00 USD, выигрыш 1.20 USD, баланс после этого 16.20 USD', 'начисление 20.00 USD, баланс после этого 20.00 USD']);
  assert.match(games.lastDayByGame[0], /^«Дракона»: раундов 1, ставок на 5\.00 USD, выигрышей на 1\.20 USD, самый большой 1\.20 USD в /); assert.equal(games.lastDayByGame.length, 1, 'a fine is no game');
  // A round cut by the end of what is read would show a wrong stake, so it is left out.
  await record('long', 'bet', -100, 900, 'royal-plinko'); for (let i = 0; i < 160; i++) await record('long', 'win', 1, 900, 'royal-plinko');
  const later = JSON.parse((await new SupportFacts(store, money).forAssistant(id)).text).games;
  assert.deepEqual(later.lastChanges.map((line: string) => /штраф|начисление|игра/.exec(line)![0]), ['штраф', 'начисление'], 'a fine is still seen behind many rounds');
  assert.match(later.lastDayByGame[0], /раундов 1, ставок на 1\.00 USD, выигрышей на 1\.60 USD/);
  // Money of the cashier is read from its own ledger.
  const cash = { active: () => true, ready: Promise.resolve(), db } as never;
  assert.equal(JSON.parse((await new SupportFacts(store, money, undefined, cash).forAssistant(id)).text).games.balanceKind, 'деньги кассы');
});

test('the same message sent twice is one line and one paid question', async () => {
  let open!: () => void; gate = new Promise(resolve => { open = resolve; });
  const id = randomUUID(), before = asked.length;
  const first = await call(anna, '/api/support/messages', { id, text: 'Ещё вопрос', files: [] });
  assert.equal(first.body.thinking, true);
  await call(anna, '/api/support/messages', { id, text: 'Ещё вопрос', files: [] });
  open(); gate = undefined;
  const state = await settled(anna);
  assert.equal(state.messages.filter(m => m.text === 'Ещё вопрос').length, 1);
  assert.equal(asked.length - before, 1);
});

test('a line written during an answer gets its own, and an answer cut by a restart is taken up again', async () => {
  const who = await signIn('restart') as Signed;
  let open!: () => void; gate = new Promise(resolve => { open = resolve; }); const before = asked.length;
  await call(who, '/api/support/messages', { id: randomUUID(), text: 'Первый', files: [] });
  while (asked.length === before) await new Promise(resolve => setTimeout(resolve, 5));
  await call(who, '/api/support/messages', { id: randomUUID(), text: 'Второй', files: [] });
  open(); gate = undefined;
  assert.deepEqual((await settled(who)).messages.map(m => m.author), ['player', 'player', 'assistant', 'assistant']);
  assert.equal(asked.length - before, 2);
  assert.match(JSON.stringify(asked.at(-1)!.body.messages.at(-1)), /Второй/, 'the last thing the service reads is the question');
  // A line saved by a server that stopped before the answer.
  await support.post(who.account.id, { id: randomUUID(), text: 'Третий' });
  assert.equal((await call(who, '/api/support')).body.thinking, true);
  const state = await settled(who); assert.equal(last(state).author, 'assistant'); assert.equal(asked.length - before, 3);
});

test('an answer to a ticket the player has left is refused', async () => {
  const who = await signIn('left') as Signed; await write(who, 'Вопрос');
  const path = '/api/admin/support/tickets/' + (await handOver(who)).number;
  await call(operator, path + '/status', { status: 'solved', basis: ALL }); await call(who, '/api/support/new', {});
  const seen = (await call(operator, path)).body as DeskTicket; assert.equal(seen.shown, false);
  const sent = letters.length, refused = await call(operator, path + '/reply', { id: randomUUID(), text: 'Ответ', basis: seen.messages.at(-1)!.seq });
  assert.equal(refused.status, 409); assert.equal(letters.length, sent); assert.equal((await call(operator, path)).body.status, 'solved');
});

test('pictures that do not open are limited too, and a heavy one is made small', async () => {
  const who = await signIn('files') as Signed, broken = Buffer.concat([(await picture()).subarray(0, 60), Buffer.alloc(200)]), codes: number[] = [];
  const noise = await sharp(Buffer.from(Uint8Array.from({ length: 1800 * 1500 * 3 }, () => Math.random() * 256)), { raw: { width: 1800, height: 1500, channels: 3 } }).jpeg({ quality: 60 }).toBuffer();
  const heavy = await call(who, '/api/support/files', noise.subarray(0)); assert.equal(heavy.status, 200, JSON.stringify(heavy.body)); assert.ok(heavy.body.size < 1.5 * 1024 * 1024, String(heavy.body.size));
  for (let i = 0; i < 11; i++) codes.push((await call(who, '/api/support/files', broken)).status);
  assert.deepEqual([...new Set(codes)], [400, 429]);
});

test('pictures are redrawn, belong to their player and reach the assistant', async () => {
  const sent = await picture(), saved = await call(vera, '/api/support/files', sent);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await call(vera, '/api/support/files', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 400);
  assert.equal((await call(vera, '/api/support/files', Buffer.alloc(5 * 1024 * 1024 + 1, 1))).status, 413);
  assert.equal((await call(gleb, '/api/support/messages', { id: randomUUID(), text: 'чужой', files: [saved.body.id] })).status, 409);
  assert.equal((await call(gleb, '/api/support')).body.messages.length, 0, 'a refused message leaves nothing');
  const state = await write(vera, '', [saved.body.id]);
  assert.deepEqual(state.messages[0].files, [saved.body]);
  const user = asked.at(-1)!.body.messages.at(-1);
  assert.match(user.content[1].image_url.url, /^data:image\/jpeg;base64,/);
  const own = await call(vera, '/api/support/files/' + saved.body.id);
  assert.equal(own.type, 'image/webp'); assert.ok(!own.body.includes('home address'));
  assert.equal((await call(gleb, '/api/support/files/' + saved.body.id)).status, 404);
  // The desk sees pictures of tickets only.
  assert.equal((await call(operator, '/api/admin/support/files/' + saved.body.id)).status, 404);
  await handOver(vera);
  assert.equal((await call(operator, '/api/admin/support/files/' + saved.body.id)).status, 200);
});

test('a handover makes a ticket, a person answers, the player sees the badge and gets one letter', async () => {
  answers.a6api = () => said({ reply: 'Передаю оператору.', next: 'operator', reason: 'money', topic: 'Не зачислено 50 USDC', why: 'Перевода у клуба нет.' });
  const state = await write(gleb, 'Верните деньги'), number = state.ticket!.number, before = asked.length;
  assert.deepEqual(state.messages.map(m => m.note ?? m.author), ['player', 'assistant', 'ticket']);
  await write(gleb, 'И ещё вот что');
  assert.equal(asked.length, before, 'the assistant is silent in a ticket');
  const list = (await call(operator, '/api/admin/support/tickets?status=new')).body as DeskList;
  assert.ok(list.rows.some(row => row.number === number && row.unanswered && row.topic === 'Не зачислено 50 USDC'));
  let ticket = (await call(operator, '/api/admin/support/tickets/' + number)).body as DeskTicket;
  assert.deepEqual([ticket.reason, ticket.why, ticket.person.email, ticket.person.balanceUnits], ['money', 'Перевода у клуба нет.', undefined, '12500000']);
  assert.equal((await call(owner, '/api/admin/support/tickets/' + number)).body.person.email, gleb.account.email);
  const basis = ticket.messages.at(-1)!.seq, path = '/api/admin/support/tickets/' + number;
  await write(gleb, 'Успел дописать');
  const late = await call(operator, path + '/reply', { id: randomUUID(), text: 'Нашли', basis });
  assert.deepEqual([late.status, late.body.code], [409, 'support_newer']);
  const id = randomUUID(), fresh = async () => ((await call(operator, path)).body as DeskTicket).messages.at(-1)!.seq;
  const reply = { id, text: 'Нашли перевод, зачислен.', basis: await fresh() };
  ticket = (await call(operator, path + '/reply', reply)).body;
  assert.deepEqual([ticket.status, ticket.unanswered, ticket.messages.at(-1)!.operator], ['waiting', false, operator.account.name]);
  assert.equal((await call(operator, path + '/reply', reply)).body.messages.length, ticket.messages.length, 'a repeated press adds nothing');
  await call(operator, path + '/reply', { id: randomUUID(), text: 'Проверь баланс.', basis: await fresh() });
  assert.deepEqual(letters, [{ email: gleb.account.email, ticket: number }], 'one letter until the player reads');
  const seen = (await call(gleb, '/api/support')).body as SupportState;
  assert.deepEqual([seen.unread, (await call(gleb, '/api/support/unread')).body], [2, { ticket: true, unread: 2 }]);
  assert.ok(!JSON.stringify(seen).includes(operator.account.name), 'the player does not see who answered');
  await call(gleb, '/api/support/seen', { seq: Number.MAX_SAFE_INTEGER });
  assert.equal((await call(gleb, '/api/support/unread')).body.unread, 0);
  letterWorks = false;
  await call(operator, path + '/reply', { id: randomUUID(), text: 'Ещё ответ.', basis: await fresh() });
  await new Promise(resolve => setTimeout(resolve, 50)); letterWorks = true;
  await call(operator, path + '/reply', { id: randomUUID(), text: 'И ещё.', basis: await fresh() });
  assert.equal(letters.length, 3, 'a new letter after reading, and one more after a failed one');
});

test('solving, reopening by the player, and a new question', async () => {
  const number = (await call(gleb, '/api/support')).body.ticket.number, path = '/api/admin/support/tickets/' + number;
  assert.equal((await call(gleb, '/api/support/new', {})).status, 409);
  assert.equal((await call(operator, path + '/status', { status: 'solved', basis: ALL })).body.status, 'solved');
  assert.equal(last((await call(gleb, '/api/support')).body).note, 'solved');
  const again = await write(gleb, 'Не помогло');
  assert.deepEqual([again.ticket, again.messages.at(-2)!.text, last(again).note], [{ number, status: 'new' }, 'Не помогло', 'reopened']);
  await call(operator, path + '/status', { status: 'solved', basis: ALL });
  const fresh = (await call(gleb, '/api/support/new', {})).body as SupportState;
  assert.deepEqual([fresh.ticket, fresh.messages], [null, []]);
  assert.equal((await call(operator, path + '/status', { status: 'progress', basis: ALL })).status, 409);
});

test('only the staff opens the desk and an operator opens nothing else of the cabinet', async () => {
  for (const path of ['count', 'tickets', 'tickets/1001']) assert.equal((await call(anna, '/api/admin/support/' + path)).status, 403, path);
  assert.equal((await fetch(url + '/api/admin/support/count')).status, 401);
  assert.equal((await call(operator, '/api/admin/support/tickets/1001/status', { status: 'solved', basis: ALL }, { 'x-royal-admin-account': owner.account.id })).status, 403);
  assert.equal((await call(operator, '/api/admin/support/count', undefined, { Origin: 'https://evil.example' })).status, 403);
  assert.deepEqual([(await call(owner, '/api/admin/session')).body.role, (await call(operator, '/api/admin/session')).body.role], ['admin', 'operator']);
  for (const [path, body] of [['players/' + anna.account.id], ['chain'], ['promo/campaigns'], ['report', { source: 'payments', filters: {} }], ['search', { query: 'a' }], ['actions', {}], ['audit', {}]] as const)
    assert.equal((await call(operator, '/api/admin/' + path, body)).status, 403, path);
  assert.equal((await call(anna, '/api/admin/session')).status, 403);
});

test('the player sees only the own talk and is refused without an account or from another site', async () => {
  assert.equal((await fetch(url + '/api/support')).status, 401);
  assert.equal((await call(anna, '/api/support', undefined, { 'x-royal-account-id': boris.account.id })).status, 401);
  assert.equal((await call(anna, '/api/support/messages', { id: randomUUID(), text: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  for (const body of [{}, { id: 'x', text: 'x' }, { id: randomUUID(), text: '  ' }, { id: randomUUID(), text: 'x'.repeat(2001) }, { id: randomUUID(), text: 5 }, { id: randomUUID(), text: 'x', role: 'operator' }, { id: randomUUID(), text: 'x', files: [randomUUID(), randomUUID(), randomUUID(), randomUUID()] }])
    assert.equal((await call(anna, '/api/support/messages', body)).status, 400, JSON.stringify(body).slice(0, 80));
});

test('the questions of a day end with a word to write tomorrow and the paid service is not asked', async () => {
  answers.a6api = () => said();
  for (let i = 0; i < 6; i++) { now += 20_000; await write(dina, 'Вопрос ' + i); }
  const before = asked.length; now += 20_000;
  assert.equal(last(await write(dina, 'Седьмой')).note, 'limit');
  assert.equal(asked.length, before);
  now += 61_000;
  const hurry = await Promise.all(Array.from({ length: 12 }, (_, i) => call(dina, '/api/support/messages', { id: randomUUID(), text: 'быстро ' + i })));
  assert.equal(hurry.filter(res => res.status === 200).length, 8); assert.ok(hurry.every(res => [200, 429].includes(res.status)));
  await settled(dina);
});

test('pictures leave a month after the ticket is solved, talks without a ticket too', async () => {
  const number = (await call(vera, '/api/support')).body.ticket.number, path = '/api/admin/support/tickets/' + number;
  await support.setStatus(owner.account.id, number, 'solved', Number.MAX_SAFE_INTEGER);
  const file = (await support.ticket(number)).messages[0].files[0].id;
  now += KEEP_MS - DAY; await support.sweep(); assert.ok(await support.file(file));
  now += 2 * DAY; await support.sweep(); await assert.rejects(support.file(file), { status: 404 });
  const ticket = (await call(owner, path)).body as DeskTicket;
  assert.deepEqual([ticket.messages[0].files, ticket.messages[0].gone], [[], 1]);
  assert.equal(Number((await support.db.prepare('SELECT count(*)::int AS n FROM support_messages WHERE account_id=? AND ticket IS NULL').get(dina.account.id))!.n), 0);
});

test('every state of a transfer has its reason', () => {
  const deposit = (state: string, over = {}) => ({ network: 'base', networkName: 'Base', token: 'USDC', units: '5000000', state, createdAt: at, ...over });
  assert.match(depositMeaning(deposit('below_minimum'), '10000000'), /меньше минимума 10\.00 USD/);
  assert.match(depositMeaning(deposit('lost'), '10000000'), /вывод этих денег стоит/);
  assert.doesNotMatch(depositMeaning(deposit('written_off', { takenUnits: '5000000' }), '10000000'), /выигрыш/);
  assert.equal(new Set(['credited', 'below_minimum', 'checking', 'held', 'review', 'frozen', 'lost', 'written_off'].map(state => depositMeaning(deposit(state), '10000000'))).size, 8);
  const search = (over = {}) => [{ network: 'base', startedAt: at, expiresAt: at + DAY, found: false, active: true, ...over }], base = { id: 'base', paused: false };
  assert.match(searchMeaning(base, []), /не нажимал/); assert.match(searchMeaning(base, search()), /ищет перевод/);
  assert.match(searchMeaning(base, search({ active: false })), /не нашёл/); assert.match(searchMeaning({ ...base, paused: true }, search()), /Сеть на проверке/);
});

/** A ticket made without the network, for the limits that need many lines. */
const ticketOf = async (name: string) => { const who = await signIn(name) as Signed; await support.post(who.account.id, { id: randomUUID(), text: 'Вопрос ' + name }); return { id: who.account.id, who, number: (await handOver(who)).number }; };
const post = (id: string, text = 'ещё') => { now += MINUTE; return support.post(id, { id: randomUUID(), text }); };

test('a flood stops at ten lines without an answer, the operator can always answer, and a day has its own limit', async () => {
  const { id, number } = await ticketOf('flood'), refused = { status: 429 };
  for (let i = 0; i < 10; i++) await post(id);
  await assert.rejects(post(id), { ...refused, message: /10 сообщений подряд/ });
  assert.ok((await support.ticket(number)).messages.some(m => m.text === 'Вопрос flood'), 'the question stays in sight');
  await support.reply(operator.account.id, number, { id: randomUUID(), text: 'Смотрим.', basis: ALL });
  // Eleven lines are sent by now, so 49 are left of the sixty.
  let sent = 11;
  for (;; sent++) { if ((sent - 11) % 10 === 0) await support.reply(operator.account.id, number, { id: randomUUID(), text: 'Да.', basis: ALL }); if (await post(id).then(() => false, error => { assert.match(error.message, /60 сообщений/); return true; })) break; }
  assert.equal(sent, 60);
  now += DAY; await post(id);
});

test('an answer overtaken by the player can be sent all the same and the new line still waits', async () => {
  const { who, number } = await ticketOf('overtake'), path = '/api/admin/support/tickets/' + number, basis = (await support.ticket(number)).messages.at(-1)!.seq;
  await post(who.account.id, 'Успел дописать');
  // Neither an answer nor a status passes over a line the operator has not read.
  assert.deepEqual([(await call(operator, path + '/reply', { id: randomUUID(), text: 'Ответ', basis })).body.code, (await call(operator, path + '/status', { status: 'solved', basis })).body.code], ['support_newer', 'support_newer']);
  assert.equal((await call(operator, path + '/status', { status: 'solved' })).status, 400);
  let ticket = (await call(operator, path)).body as DeskTicket; assert.deepEqual([ticket.status, ticket.unanswered], ['new', true]);
  ticket = (await call(operator, path + '/reply', { id: randomUUID(), text: 'Ответ', basis, force: true })).body;
  assert.deepEqual([ticket.status, ticket.unanswered, ticket.messages.at(-1)!.text], ['progress', true, 'Ответ']);
  ticket = (await call(operator, path + '/status', { status: 'solved', basis: ticket.messages.at(-1)!.seq })).body; assert.deepEqual([ticket.status, ticket.unanswered], ['solved', false]);
});

test('an operator stops the lines of a player for a day and lets them through again', async () => {
  const { who, number } = await ticketOf('muted'), path = '/api/admin/support/tickets/' + number, write = () => call(who, '/api/support/messages', { id: randomUUID(), text: 'спам' });
  assert.equal((await call(who, path + '/mute', { muted: true })).status, 403);
  assert.ok((await call(operator, path + '/mute', { muted: true })).body.mutedUntil > now);
  for (const refused of [await write(), await call(who, '/api/support/files', await picture())]) assert.equal(refused.status, 403);
  await call(operator, path + '/reply', { id: randomUUID(), text: 'Ответ', basis: ALL });
  assert.equal(last((await call(who, '/api/support')).body).text, 'Ответ', 'the answer still arrives');
  assert.equal((await call(operator, path + '/mute', { muted: false })).body.mutedUntil, undefined); assert.equal((await write()).status, 200);
  await call(operator, path + '/mute', { muted: true }); now += DAY + 1; assert.equal((await write()).status, 200, 'the stop ends by itself');
});

test('whoever waits longer stands higher, however often the other one writes', async () => {
  const quiet = await ticketOf('quiet'); now += MINUTE; const loud = await ticketOf('loud');
  for (let i = 0; i < 5; i++) await post(loud.id);
  const order = (await support.list('all', 1)).rows.map(row => row.number);
  assert.ok(order.indexOf(quiet.number) < order.indexOf(loud.number));
});

test('accounts without money cannot use up the questions of the others', async () => {
  const own = new SupportStore(accounts, { accountDaily: 6, globalDaily: 20 }, () => now + 40 * DAY); await own.ready;
  const ids = await Promise.all(Array.from({ length: 12 }, async (_, i) => (await signIn('bot' + i)).account.id)), ask = async (id: string, address?: string) => own.consume(id, address);
  assert.deepEqual([await ask(ids[0]!, 'a'), await ask(ids[0]!, 'a'), await ask(ids[0]!, 'a')], ['ok', 'ok', 'account'], 'a third of the questions of a player');
  for (const i of [1, 2, 3, 4, 5]) for (let n = 0; n < 2; n++) assert.equal(await ask(ids[i]!, 'a'), 'ok');
  assert.equal(await ask(ids[6]!, 'a'), 'account', 'the address is used up');
  assert.equal(await ask(ids[6]!, 'b'), 'ok'); assert.equal(await ask(ids[6]!, 'b'), 'ok');
  assert.equal(await ask(ids[7]!, 'c'), 'global', 'newcomers stop at 70 per cent');
  for (let n = 0; n < 6; n++) assert.equal(await ask(anna.account.id), 'ok');
  assert.equal(await ask(boris.account.id), 'global');
  await own.release(anna.account.id); assert.equal(await ask(boris.account.id), 'ok', 'a returned question is free again');
});

test('a question no service answered is given back', async () => {
  const who = await signIn('outage') as Signed; answers = { a6api: () => 503, codex: () => 503 };
  for (let i = 0; i < 8; i++) { now += 10_000; assert.equal(last(await write(who, 'Вопрос ' + i)).note, 'unavailable'); }
  now += 2 * MINUTE; answers = { a6api: () => said(), codex: () => said() };
  assert.equal(last(await write(who, 'Снова')).text, 'Ответ.');
});

test('only real money through the cashier makes a player more than a newcomer', async () => {
  const paid = async (deposits: object[], networks = [{ id: 'base', name: 'Base', paused: false, tokens: [] }] as object[]) => (await new SupportFacts(store, { ...money, chain: async () => ({ minDepositUnits: '10000000', pooledUnits: '0', networks, searches: [], deposits }),
    chainPayouts: async () => ({ enabled: true, networks: [], payouts: [] }) }).forAssistant(anna.account.id)).paid;
  const row = (state: string) => ({ network: 'base', networkName: 'Base', token: 'USDC', units: '20000000', state, createdAt: at });
  assert.deepEqual([await paid([]), await paid([row('below_minimum')]), await paid([row('credited')], [{ id: 'base', name: 'Base', paused: false, tokens: [], test: true }]), await paid([row('credited')])], [false, false, false, true]);
});

test('a new account keeps few pictures, and those of a forgotten ticket leave after a month', async () => {
  const { id, number } = await ticketOf('pictures'), body = Buffer.from('picture');
  await support.db.prepare('UPDATE accounts SET created_at=? WHERE id=?').run(now, id);
  const saved = []; for (let i = 0; i < 9; i++) saved.push(await support.saveFile(id, body));
  await assert.rejects(support.saveFile(id, body), { status: 429 });
  await support.db.prepare('UPDATE accounts SET created_at=? WHERE id=?').run(now - 8 * DAY, id); await support.saveFile(id, body);
  now += MINUTE; await support.post(id, { id: randomUUID(), text: '', files: [saved[0]!.id] });
  now += KEEP_MS - DAY; await support.sweep(); assert.ok(await support.file(saved[0]!.id));
  now += 2 * DAY; await support.sweep(); await assert.rejects(support.file(saved[0]!.id), { status: 404 });
  assert.equal((await support.ticket(number)).status, 'new', 'the ticket itself stays');
});

test('the assistant gets the reason of the cashier when a network pays nothing', () => {
  assert.match(payoutProblem({ withdrawalsLeft: 0, leftUnits: '0' }).problem!, /максимальное количество выводов/);
  assert.match(payoutProblem({ withdrawalsLeft: 2, leftUnits: '0' }).problem!, /недоступен/);
  assert.deepEqual([payoutProblem({ withdrawalsLeft: 2, leftUnits: '5' }), payoutProblem({ leftUnits: '0' })], [{}, {}]);
});
