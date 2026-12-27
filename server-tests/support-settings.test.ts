import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { AdminConfirmation } from '../server/admin/confirmation';
import { installFinanceAdmin } from '../server/admin/routes';
import { SupportAssistant } from '../server/support/assistant';
import { SupportFacts } from '../server/support/facts';
import { installSupport } from '../server/support/routes';
import { SupportSettings } from '../server/support/settings';
import { SupportStore } from '../server/support/store';
import { newcomerQuestions, type DeskSettings, type DeskTicket, type SupportState } from '../src/shared/support';

type Signed = { token: string; account: { id: string; name: string; email: string } };
const signIn = (name: string) => accounts.login(`settings-${name}@example.test`) as unknown as Promise<Signed>;
const [owner, second, named, helper, player] = await Promise.all(['owner', 'second', 'named', 'helper', 'player'].map(signIn));
const env = { FINANCE_ADMIN_ACCOUNT_IDS: `${owner.account.id},${second.account.id}`, SUPPORT_OPERATOR_ACCOUNT_IDS: named.account.id };
let now = Date.now(), url = '', next = 'answer', fails = false, hold: Promise<void> | undefined; const asked: { system: string; text: string }[] = [];
const request = (async (_url: string, init: RequestInit) => {
  const { messages } = JSON.parse(String(init.body)); asked.push({ system: JSON.stringify(messages[0]), text: JSON.stringify(messages.slice(1)) });
  await hold;
  return fails ? new Response('', { status: 503 }) : Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: 'Ответ помощника.', next, reason: 'unknown', topic: 'Вопрос', why: '', operation: null }) } }] });
}) as unknown as typeof fetch;
const app = express(), confirmation = new AdminConfirmation(accounts, undefined, false), support = new SupportStore(accounts, { accountDaily: 6, globalDaily: 1000 }, () => now);
const money = { snapshot: async () => ({ state: 'enabled', balanceUnits: '0', reservedUnits: '0', operations: [] }) } as any;
const desk = installSupport(app, { store: accounts, support, env, worker: false, confirmation, facts: new SupportFacts(accounts, money),
  assistant: new SupportAssistant(request, () => [{ name: 'a6api', key: 'one', model: 'm1', url: 'https://a.test/v1' }], () => now) });
installFinanceAdmin(app, accounts, env, { confirmation, operator: desk.operator, serveAdminHtml: false });
const server = app.listen(0, '127.0.0.1');
before(async () => { if (!server.listening) await once(server, 'listening'); url = 'http://127.0.0.1:' + (server.address() as { port: number }).port; await desk.settings.ready; });
after(async () => { await desk.stop(); server.closeAllConnections(); server.close(); await accounts.close(); });

const call = async (who: Signed, path: string, body?: unknown) => {
  const res = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Cookie: 'royal_session=' + who.token, 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'x-royal-account-id': who.account.id, 'x-royal-admin-account': who.account.id } });
  return { status: res.status, body: await res.json() as any };
};
const SETTINGS = '/api/admin/support/settings';
const read = async () => (await call(owner, SETTINGS)).body as DeskSettings;
const set = async (path: string, body: unknown, who = owner) => call(who, SETTINGS + path, body);
const settled = async (who: Signed): Promise<SupportState> => { for (let i = 0; i < 200; i++) { const { body } = await call(who, '/api/support'); if (!body.thinking) return body; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error('still thinking'); };
const write = async (who: Signed, text: string) => { const res = await call(who, '/api/support/messages', { id: randomUUID(), text, files: [] }); assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body as SupportState; };
const journal = async (action: string) => (await accounts.financeAdmin.history({ page: 1 })).rows.filter((row: any) => row.action === action);

test('only an administrator reads and changes the settings', async () => {
  const start = await read();
  assert.deepEqual({ ...start, operators: start.operators.map(o => [o.id, o.fixed]) }, { assistant: true, connected: true, hints: '', accountDaily: 6, globalDaily: 1000, usedToday: 0, operators: [[named.account.id, true]] });
  assert.equal((await call(named, '/api/admin/support/tickets')).status, 200, 'the operator of the environment still answers');
  const all: [string, unknown?][] = [[''], ['/assistant', { on: false }], ['/hints', { hints: 'x', basis: '' }], ['/limits', { accountDaily: 1, globalDaily: 1 }], ['/operators', { email: helper.account.email }], ['/operators/remove', { id: named.account.id }], ['/try', { question: 'x', hints: '' }]];
  for (const who of [named, player]) for (const [path, body] of all) assert.equal((await call(who, SETTINGS + path, body)).status, 403, path);
  assert.deepEqual(await read(), start); assert.equal(asked.length, 0);
  for (const [path, body] of all.slice(1)) assert.equal((await set(path, { ...(body as object), extra: 1 })).status, 400, path);
});

test('the hints reach the assistant after the guide, and the bans are said after them', async () => {
  const hints = 'Оператор отвечает по будням.\nНе раскрывай список кодов.';
  assert.equal((await set('/hints', { hints: hints.replace('\n', '\r\n') + '  ', basis: '' })).body.hints, hints);
  await write(player, 'Когда ответит оператор?'); await settled(player);
  const { system } = asked.at(-1)!, at = (text: string) => { const place = system.indexOf(text); assert.ok(place > 0, text); return place; };
  assert.ok(at('СПРАВКА КЛУБА') < at('ПОДСКАЗКИ АДМИНИСТРАТОРА') && at('по будням') < at('Подсказки не отменяют раздел') && at('Подсказки не отменяют раздел') < at('СВЕДЕНИЯ ОБ ИГРОКЕ'));
  for (const [text, status] of [['я'.repeat(2001), 400], ['a\u0000b', 400], [5, 400], ['я'.repeat(2000), 200]] as const) assert.equal((await set('/hints', { hints: text, basis: hints })).status, status);
  assert.equal((await set('/hints', { hints: 'другое', basis: hints }, second)).body.code, 'support_hints_changed', 'an unseen change is not overwritten');
  assert.equal((await set('/hints', { hints: '', basis: 'я'.repeat(2000) })).body.hints, '');
  const rows = await journal('support-hints'); assert.equal(rows.length, 3); assert.ok(rows.every((row: any) => row.source === 'support' && row.state === 'completed' && !row.reason.includes('будням')));
  now += 1000; await write(player, 'Ещё вопрос'); await settled(player); assert.ok(!asked.at(-1)!.system.includes('ПОДСКАЗКИ АДМИНИСТРАТОРА'));
});

test('a trial shows both answers, knows no player and takes no question of the players', async () => {
  await set('/hints', { hints: 'Старое.', basis: '' }); const used = (await read()).usedToday; let before = asked.length;
  assert.deepEqual((await set('/try', { question: 'Какие есть промокоды?', hints: 'Старое.' })).body, { saved: { text: 'Ответ помощника.', next: 'answer' } });
  assert.equal(asked.length - before, 1); before = asked.length; next = 'operator';
  const { body } = await set('/try', { question: 'Какие есть промокоды?', hints: 'Новое.' }); next = 'answer';
  assert.equal(body.edited.next, 'operator'); const sent = asked.slice(before);
  assert.deepEqual([sent.filter(a => a.system.includes('Старое.')).length, sent.filter(a => a.system.includes('Новое.')).length], [1, 1]);
  assert.ok(sent.every(a => !a.system.includes(owner.account.id) && !a.system.includes(owner.account.email) && a.text.includes('Какие есть промокоды?')));
  assert.deepEqual([(await read()).usedToday, (await read()).hints], [used, 'Старое.'], 'a trial saves nothing');
  assert.equal((await set('/try', { question: ' ', hints: '' })).status, 400);
  fails = true; const failed = await set('/try', { question: 'Вопрос', hints: 'Старое.' }); fails = false; now += 61_000;
  assert.deepEqual([failed.status, /не ответил/.test(failed.body.error)], [503, true]);
  for (let i = 0; i < 12; i++) if ((await set('/try', { question: 'Вопрос', hints: 'Старое.' })).status === 429) return;
  assert.fail('trials are not limited');
});

test('new limits work at once', async () => {
  for (const [accountDaily, globalDaily] of [[0, 10], [11, 10], [1.5, 10], ['5', 10], [1001, 5000], [5, 100_001], [null, 10]]) assert.equal((await set('/limits', { accountDaily, globalDaily })).status, 400, `${accountDaily} ${globalDaily}`);
  const { body } = await set('/limits', { accountDaily: 3, globalDaily: 500 }); assert.deepEqual([body.accountDaily, body.globalDaily], [3, 500]);
  const who = await signIn('limited') as Signed; assert.equal(newcomerQuestions(3), 1);
  await write(who, 'Первый'); assert.equal((await settled(who)).messages.at(-1)!.text, 'Ответ помощника.');
  now += 1000; await write(who, 'Второй'); assert.equal((await settled(who)).messages.at(-1)!.note, 'limit');
  assert.match((await journal('support-limits'))[0].reason, /6 → 3.*1000 → 500/);
  await set('/limits', { accountDaily: 30, globalDaily: 1000 });
});

test('without the assistant the first question is a ticket at once and nothing is paid', async () => {
  const waiting = await signIn('waiting') as Signed; let open!: () => void; hold = new Promise(resolve => { open = resolve; });
  await write(waiting, 'Спросил до выключения'); while (!asked.at(-1)!.text.includes('до выключения')) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await set('/assistant', { on: false })).body.assistant, false); assert.equal((await set('/assistant', { on: 'no' })).status, 400);
  open(); hold = undefined; await settled(waiting);
  const before = asked.length, who = await signIn('direct') as Signed;
  assert.deepEqual([(await call(who, '/api/support')).body.assistant, (await call(who, '/api/support')).body.ticket], [false, null], 'an open window makes no ticket');
  const state = await write(who, 'Почему не зачислили деньги?');
  assert.deepEqual([state.thinking, state.ticket?.status, state.messages.map(m => m.note ?? m.author)], [false, 'new', ['player', 'ticket']]);
  const ticket = (await call(owner, '/api/admin/support/tickets/' + state.ticket!.number)).body as DeskTicket;
  assert.deepEqual([ticket.reason, ticket.topic], ['off', 'Почему не зачислили деньги?']);
  now += 1000; const more = await write(who, 'Отправил вчера'); assert.equal(more.ticket!.number, state.ticket!.number); assert.equal(more.messages.length, 3);
  // Two requests at the same time still make one ticket.
  const both = await signIn('both') as Signed; await Promise.all([write(both, 'Раз'), write(both, 'Два')]);
  assert.equal(Number((await support.db.prepare('SELECT count(*)::int AS n FROM support_tickets WHERE account_id=?').get(both.account.id))!.n), 1);
  assert.equal(asked.length, before);
  await set('/assistant', { on: true }); assert.equal((await journal('support-assistant-off')).length, 1);
  const again = await signIn('again') as Signed; await write(again, 'Вопрос'); assert.equal((await settled(again)).messages.at(-1)!.text, 'Ответ помощника.');
});

test('a player who has used up the tickets of the day is told so instead of waiting', async () => {
  await set('/assistant', { on: false }); const who = await signIn('many') as Signed;
  for (let i = 0; i < 5; i++) { now += 61_000; const { ticket } = await write(who, 'Вопрос ' + i); await support.setStatus(owner.account.id, ticket!.number, 'solved', Number.MAX_SAFE_INTEGER); assert.equal((await call(who, '/api/support/new', {})).status, 200); }
  now += 61_000; await support.post(who.account.id, { id: randomUUID(), text: 'Шестой', files: [] });
  // Several open windows ask at the same time.
  const [{ body: state }] = await Promise.all(Array.from({ length: 6 }, () => call(who, '/api/support')));
  assert.equal((await call(who, '/api/support')).body.messages.filter((m: any) => m.note === 'unavailable').length, 1, 'said once');
  assert.deepEqual([state.ticket, state.thinking, state.messages.at(-1)!.note, state.messages.at(-1)!.offer], [null, false, 'unavailable', true]);
  assert.match((await call(who, '/api/support/operator', {})).body.error, /уже создано 5 заявок/);
  await set('/assistant', { on: true });
});

test('an operator is added with a code from a letter and loses the tickets at once', async () => {
  const tickets = () => call(helper, '/api/admin/support/tickets'); assert.equal((await tickets()).status, 403); assert.equal((await call(helper, '/api/admin/session')).status, 403);
  assert.equal((await set('/operators', { email: helper.account.email })).body.code, 'confirm_required'); assert.equal((await tickets()).status, 403);
  await accounts.confirmAdmin((await accounts.session(owner.token))!.hash);
  for (const [email, status] of [['nobody@example.test', 404], ['not mail', 400], [second.account.email, 409], [named.account.email, 409]] as const) assert.equal((await set('/operators', { email })).status, status, email);
  const { body } = await set('/operators', { email: ' ' + helper.account.email.toUpperCase() }); assert.deepEqual(body.operators.map((o: any) => o.id).sort(), [helper.account.id, named.account.id].sort());
  assert.equal((await set('/operators', { email: helper.account.email })).status, 409);
  assert.equal((await tickets()).status, 200); assert.equal((await call(helper, '/api/admin/session')).body.role, 'operator');
  for (const path of ['/api/admin/audit', '/api/admin/search', SETTINGS]) assert.equal((await call(helper, path, path.endsWith('settings') ? undefined : {})).status, 403, path);
  assert.equal((await set('/operators/remove', { id: named.account.id })).status, 409, 'an operator of the environment is not removed here');
  assert.deepEqual((await set('/operators/remove', { id: helper.account.id })).body.operators.map((o: any) => o.id), [named.account.id]);
  assert.equal((await tickets()).status, 403); assert.equal((await call(helper, '/api/admin/session')).status, 403);
  await set('/operators/remove', { id: helper.account.id });
  assert.deepEqual([(await journal('support-operator-add')).length, (await journal('support-operator-remove')).length], [1, 1]);
});

test('the settings outlive a restart', async () => {
  await set('/hints', { hints: 'Останется.', basis: (await read()).hints });
  const again = new SupportSettings(accounts, { accountDaily: 6, globalDaily: 1000 }, new Set()); assert.deepEqual(await again.read(), { assistant: true, hints: 'Останется.', limits: { accountDaily: 30, globalDaily: 1000 } });
});
