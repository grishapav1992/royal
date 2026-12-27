import express from 'express';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createServer } from 'vite';
import { accounts } from '../server/accounts';
import { AdminConfirmation } from '../server/admin/confirmation';
import { installAuth } from '../server/authRoutes';
import { installFinanceAdmin } from '../server/admin/routes';
import { installPromoCodes } from '../server/promo/routes';
import { SupportAssistant } from '../server/support/assistant';
import { SupportFacts } from '../server/support/facts';
import { installSupport } from '../server/support/routes';
import { SupportStore } from '../server/support/store';

/**
 * The cabinet with «Поддержка» on invented tickets and an isolated database; nothing here reaches production.
 *   node --import tsx scripts/database-test.ts --import tsx scripts/support-stand.ts
 * Sign in without a code: owner@support-stand.test (administrator), operator@support-stand.test (operator).
 */
if (process.env.NODE_ENV !== 'test') throw new Error('The support stand requires an isolated test database');
const apiPort = Number(process.env.SUPPORT_API_PORT || 2699), webPort = Number(process.env.SUPPORT_WEB_PORT || 5199);
await accounts.ready;
const enter = async (name: string, shown: string) => { const { account } = await accounts.login(`${name}@support-stand.test`); await accounts.rename(account.id, shown); return account.id; };
const owner = await enter('owner', 'Orion'), operator = await enter('operator', 'Olga');
Object.assign(process.env, { FINANCE_ADMIN_ACCOUNT_IDS: owner, SUPPORT_OPERATOR_ACCOUNT_IDS: operator });
const now = Date.now(), hour = 3_600_000;
const money = { snapshot: async () => ({ state: 'enabled', balanceUnits: '120500000', reservedUnits: '50000000', operations: [] }),
  chain: async () => ({ enabled: true, minDepositUnits: '10000000', pooledUnits: '0', networks: [{ id: 'base', name: 'Base', paused: false, tokens: [{ symbol: 'USDC' }] }], searches: [], deposits: [
    { network: 'base', networkName: 'Base', token: 'USDC', units: '100000000', state: 'credited', createdAt: now - 30 * hour },
    { network: 'base', networkName: 'Base', token: 'USDC', units: '25000000', takenUnits: '40000000', state: 'written_off', writtenOffAt: now - 5 * hour, createdAt: now - 9 * hour }] }),
  chainPayouts: async () => ({ enabled: true, networks: [], payouts: [{ networkName: 'Base', token: 'USDC', address: '0x0', units: '50000000', state: 'approval', text: 'Вывод ждёт подтверждения казино.', createdAt: now - 2 * hour }] }) };
const withCashier = Object.create(accounts, { cryptoWallet: { value: { config: { url: 'stand' } } } }) as typeof accounts;

let clock = now - 26 * hour; const support = new SupportStore(accounts, undefined, () => clock); await support.ready;
const picture = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="780" height="900"><rect width="100%" height="100%" fill="#eef1f4"/><rect x="40" y="60" width="700" height="520" rx="30" fill="#fff"/><text x="90" y="170" font-family="Arial" font-size="50" font-weight="700" fill="#1c7c54">Completed</text><text x="90" y="280" font-family="Arial" font-size="38">Amount: 100.00 USDC</text><text x="90" y="360" font-family="Arial" font-size="38">Network: Base</text><text x="90" y="440" font-family="Arial" font-size="38">Status: Success</text></svg>')).webp().toBuffer();
const say = async (id: string, text: string, files: string[] = []) => { clock += 60_000; await support.post(id, { id: randomUUID(), text, files }); };
const alex = await enter('alex', 'Alex');
await say(alex, 'Почему не зачислили деньги?', [(await support.saveFile(alex, picture)).id]);
clock += 9000; await support.answer(alex, (await support.history(alex)).upTo, { text: 'На скриншоте вижу перевод 100 USDC в сети Base, но среди твоих пополнений его нет. Передаю вопрос оператору.' }, { reason: 'money', topic: 'Не зачислено 100 USDC в сети Base', why: 'Перевода нет среди пополнений, поиск за сутки его не нашёл. На скриншоте: 100 USDC, Base, статус Success.' });
await say(alex, 'Отправлял вчера около часа дня');
const names = ['Marina', 'Gleb', 'Long_Name-Player', 'Vera', 'Timur'], topics = ['Не согласен со списанием после отмены перевода', 'Просит закрыть аккаунт', 'Вывод отклонён, хочет узнать причину и что делать дальше, чтобы получить деньги', 'Подозревает, что в аккаунт вошёл кто-то другой', 'Спрашивает о живом покере'], reasons = ['money', 'closing', 'money', 'access', 'unknown'] as const;
for (const [i, name] of names.entries()) {
  const id = await enter('player' + i, name); clock = now - (20 - i * 4) * hour;
  await say(id, topics[i] + '.'); await support.answer(id, (await support.history(id)).upTo, { text: 'Передаю вопрос оператору.' }, { reason: reasons[i], topic: topics[i], why: '' });
  const { ticket } = await support.view(id), number = ticket!.number; clock += 20 * 60_000;
  if (i > 0) await support.reply(operator, number, { id: randomUUID(), text: 'Здравствуй! Посмотрели, сейчас расскажем подробнее.', basis: Number.MAX_SAFE_INTEGER });
  if (i === 2) await say(id, 'Спасибо, жду.');
  if (i === 4) await support.setStatus(operator, number, 'solved', Number.MAX_SAFE_INTEGER);
}
clock = now;
setInterval(() => { clock = Date.now(); }, 1000);

const app = express(), confirmation = new AdminConfirmation(accounts, undefined, true);
installAuth(app); installPromoCodes(app, { worker: false, confirmation });
// The assistant of the stand asks no paid service: it repeats what it was told, so an edit of the hints is seen in the trial.
const said = (async (_url: string, init: RequestInit) => {
  const { messages } = JSON.parse(String(init.body)), hints = /ПОДСКАЗКИ АДМИНИСТРАТОРА КЛУБА\n([\s\S]*?)\n\nКак пользоваться/.exec(messages[0].content)?.[1], question = JSON.stringify(messages.at(-1));
  const reply = question.includes('ромокод не') ? 'Проверь срок кода и почту, с которой ты входишь. Если всё верно, могу передать вопрос оператору.' : hints ? 'По подсказке: ' + hints : 'Точного времени я не знаю. Ответ оператора появится здесь, в чате.';
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply, next: question.includes('ромокод не') ? 'offer' : 'answer', reason: 'unknown', topic: '', why: '', operation: null }) } }] });
}) as unknown as typeof fetch;
const assistant = new SupportAssistant(said, () => [{ name: 'a6api', key: 'stand', model: 'stand', url: 'http://stand.test' }]);
const desk = installSupport(app, { assistant, store: accounts, support, facts: new SupportFacts(withCashier, money as never), confirmation, worker: false, env: process.env });
installFinanceAdmin(app, accounts, process.env, { confirmation, operator: desk.operator, serveAdminHtml: false });
const server = app.listen(apiPort, '127.0.0.1');
const api = `http://127.0.0.1:${apiPort}`;
const vite = await createServer({ configFile: false, root: process.cwd(), optimizeDeps: { entries: ['admin.html'] }, server: { host: '127.0.0.1', port: webPort, strictPort: true, hmr: false, proxy: { '/api': api } } });
await vite.listen();
console.log(`Support stand ready: http://127.0.0.1:${webPort}/admin.html`);
const stop = async () => { await vite.close(); server.closeAllConnections(); server.close(); await accounts.close(); process.exit(0); };
process.once('SIGINT', () => void stop()); process.once('SIGTERM', () => void stop());
