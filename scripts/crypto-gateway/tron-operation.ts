import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumAddress } from '../../server/chain-gateway/address';
import { ZERO_ADDRESS } from '../../server/chain-gateway/config';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { word } from '../../server/chain-gateway/transaction';
import { tronAddress } from '../../server/chain-gateway/tron';
import { orderHash, orderHashCall, orderTypedData, vaultOrderCall, type VaultOrder } from '../../server/chain-gateway/vault-owner';
import { limitLines, sameOwners, settingsText, TEST_ACCOUNTS } from './mainnet-launch';
import { settled } from './pair-reader';
import { selector, setPayerCall } from './safe-abi';
import { limitDiff, prepare, when, type Prepared } from './safe-operation';
import { checkChainId } from './safe-transaction';
import { keySigner, UsageError } from './testnet';
import { AGAIN, broadcast, dryRun, follow, signCall, sunOf, tronFee, tronProviders, tronReader, TronRefused, tronTime, trx, type TronPair, type TronReader } from './tron-chain';
import { both, harmless, ourContracts, ownerPlace, place, tronAddresses, tronSettings, VAULT_NAMES, vaultState, type TronAddresses, type TronSettings, type VaultState } from './tron-launch';
import { missing, phonePage, type Phone, type PhoneRequest } from './tron-phone';

// What the owner does with the casino wallet of TRON after the launch (tron-launch.ts): pause it, resume it, change its limits, apply or cancel a
// scheduled change, name another payout key, other owners, or another key that collects deposits. Run by the owner on their own computer, never by
// the server:
//   node --import tsx scripts/crypto-gateway/tron-operation.ts <settings.json> status                     looks and sends nothing
//   node --import tsx scripts/crypto-gateway/tron-operation.ts <settings.json> pause --key <file>
//   ... resume [casinoDay=3000 ...] | limits casinoDay=3000 ... | apply | cancel | payer <address>
//   ... owners <signatures> <address> ... | sweeper <address>                                             --rehearsal: on Nile
// Every one is an order the owners sign on their phones (tron-phone.ts) and the one-time key sends; that key pays the fee and has no right
// anywhere. Without --key a run only says what the order would do. The casino's own money goes out through the cabinet, not here.
// An order names the next number of the wallet and ends within the hour, so it works once or never, and nothing of it is kept in a file.

export const TRON_OPERATIONS = ['status', 'pause', 'resume', 'limits', 'apply', 'cancel', 'payer', 'owners', 'sweeper'] as const;
export type TronOperation = typeof TRON_OPERATIONS[number];
/** How long an order may be carried to the network, in seconds. */
const ORDER_SECONDS = 3600n;
/** Energy an order takes beside what it does, for the cost printed before there are signatures; the transaction itself is estimated when it is sent. */
const ORDER_ENERGY = 60_000n;

interface Known { s: TronSettings; at: TronAddresses; state: VaultState; read: TronReader }
type Order = Prepared<VaultState> & { target?: string; proof?: { who: string[]; count: number } };

/** An address that gets a right: nobody who has another one, and a plain key. */
async function newKey({ s, at, state, read }: Known, next: string, what: string, ...except: string[]) {
  const roles: [string, string][] = [[ZERO_ADDRESS, 'нулевой адрес'], [at.vault, 'сам кошелёк казино'], [at.factory, 'фабрика адресов'], [s.network.token.contract, 'контракт ' + s.network.token.symbol],
    [s.deployer, 'разовый ключ'], [state.sweeper, 'ключ оплаты сбора'], [s.gasPayer, 'ключ оплаты сбора'], [state.payer, 'ключ выводов'], [s.payer, 'ключ выводов'], ...(s.reserve ? [[s.reserve, 'запасной ключ выводов'] as [string, string]] : []), ...state.owners.map((o): [string, string] => [o, 'владелец кошелька казино'])];
  const role = roles.find(([a, name]) => a === next && !except.includes(name))?.[1] ?? (!s.network.test && TEST_ACCOUNTS.includes(next) ? 'ключ из тестовой сети' : null);
  if (role) throw new UsageError(`Адрес ${both(next)} это ${role}: ${what} он быть не может. Ничего не подписывай.`);
  if (await read.code(next) !== '0x') throw new Error(`По адресу ${both(next)} контракт, а нужен обычный ключ. Ничего не подписывай.`);
}
/** An address typed after the operation: with its checksum, for one wrong letter would give the right to nobody or to a stranger. */
function typed(text: string, what: string) {
  let next = '';
  try { next = place(text, what); } catch { /* refused below */ }
  if (!next || ![tronAddress(next), checksumAddress(next)].includes(text)) throw new UsageError(`${what}: адрес нужен целиком, как его показывает кошелёк, с большими и маленькими буквами. Сейчас: «${text}».`);
  return next;
}

async function payer(known: Known, text: string): Promise<Order> {
  const { s, state, read } = known, next = typed(text, 'Новый ключ выводов');
  if (next === state.payer) return { nothing: `Ключ выводов уже ${both(next)}.` };
  await newKey(known, next, 'ключом выводов', 'ключ выводов', 'запасной ключ выводов');
  const from = next === s.payer ? 'ключ выводов из файла настроек' : next === s.reserve ? 'запасной ключ выводов из файла настроек' : null, has = await sunOf(read, next);
  return {
    title: 'Новый ключ выводов', purpose: 'смены ключа выводов', data: setPayerCall(next), check: 'действие setPayer',
    lines: [`  Было: ${both(state.payer)}`, `  Станет: ${both(next)}, ${from ?? 'в файле настроек его нет: сверь каждый знак там, где создан ключ'}`,
      '  Действует сразу: прежний ключ больше не платит и не ставит паузу.', `  TRX на новом ключе: ${trx(has)}${has ? '' : '. Без TRX он не отправит ни одного вывода'}`,
      '  Сначала дождись, пока в карточке сети не останется отправленного вывода, если ключ не украден.'],
    next: after => ['Если прежний ключ платил и в других сетях, смени его в каждой командой safe-operation.ts с её файлом настроек: до этого он там ещё платит.',
      'На сервере поставь новый ключ в файл сетей (turnkey.signWith или payoutSigner) и перезапусти платёжный сервис: до этого выводы стоят.',
      ...(after.paused ? ['Кошелёк казино остаётся на паузе. Снять её: команда resume.'] : [])],
    done: now => now.payer === next,
  };
}

/** setOwners(address[], uint256). */
export const setOwnersCall = (owners: readonly string[], threshold: number) => selector('setOwners(address[],uint256)') + word(64n) + word(BigInt(threshold)) + word(BigInt(owners.length)) + owners.map(o => word(o)).join('');
export const setSweeperCall = (sweeper: string) => selector('setSweeper(address)') + word(sweeper);

async function owners(known: Known, [count, ...texts]: string[]): Promise<Order> {
  const { state } = known, next = texts.map((text, i) => ownerPlace(text, `владелец ${i + 1}`)), threshold = /^[1-9]\d?$/.test(count) ? Number(count) : 0;
  if (!threshold || threshold > next.length || next.length > 10 || new Set(next).size !== next.length) {
    throw new UsageError('Владельцы: сначала число подписей для приказа, потом все владельцы, и новые, и прежние, от 1 до 10 разных адресов. Например: owners 2 0x… 0x… 0x…');
  }
  if (sameOwners(next, state.owners) && threshold === state.threshold) return { nothing: 'Эти владельцы уже действуют.' };
  for (const owner of next) await newKey(known, owner, 'владельцем кошелька казино', 'владелец кошелька казино');
  const mark = (owner: string, others: string[], text: string) => `    ${checksumAddress(owner)}${others.includes(owner) ? '' : text}`;
  return {
    title: 'Новые владельцы', purpose: 'смены владельцев', data: setOwnersCall(next, threshold), check: 'действие setOwners', proof: { who: next, count: threshold },
    lines: [`  Было, подписей ${state.threshold} из ${state.owners.length}:`, ...state.owners.map(o => mark(o, next, ', больше не владелец')),
      `  Станет, подписей ${threshold} из ${next.length}:`, ...next.map(o => mark(o, state.owners, ', новый')),
      '  Действует сразу. Владельцы распоряжаются всеми деньгами кошелька казино.',
      '  Сначала новые владельцы подписывают проверку, столько, сколько подписей будет нужно: ошибка в адресе закрыла бы деньги навсегда. Только потом прежние подписывают приказ.'],
    next: () => ['Впиши новых владельцев в файл настроек, раздел vault: до этого команды будут предупреждать, что владельцы другие.'],
    done: now => sameOwners(now.owners, next) && now.threshold === threshold,
  };
}

async function sweeper(known: Known, text: string): Promise<Order> {
  const { at, state, read } = known, next = typed(text, 'Новый ключ оплаты сбора');
  if (next === state.sweeper) return { nothing: `Собирает пополнения уже ${both(next)}.` };
  await newKey(known, next, 'ключом оплаты сбора', 'ключ оплаты сбора');
  const has = await sunOf(read, next);
  return {
    title: 'Новый ключ оплаты сбора', purpose: 'смены ключа сбора', data: setSweeperCall(next), check: 'действие setSweeper', target: at.factory,
    lines: [`  Было: ${both(state.sweeper)}`, `  Станет: ${both(next)}`, '  Действует сразу. Собранные пополнения приходят только в кошелёк казино, кто бы их ни собирал.',
      `  TRX на новом ключе: ${trx(has)}${has ? '' : '. Без TRX он ничего не соберёт'}`,
      '  gasPayer один на все сети. Если работают и другие, сначала смени ключ сбора в них: фабрика каждой сети слушается своего Safe (команда sweeper в safe-operation.ts), иначе пополнения там перестанут собираться.'],
    next: () => ['На сервере поставь новый адрес в gasPayer и новый файл ключа, перезапусти платёжный сервис: до этого пополнения TRON не собираются.'],
    done: now => now.sweeper === next,
  };
}

/** signer: the one-time key, only asked for to send. phone: who signs (phonePage, or a stand-in of the tests). */
export interface TronOperateOptions { rpc: TronPair; directory: string; signer?: () => GasSigner; phone?: Phone; log?: (line: string) => void }
export type TronStage = 'status' | 'nothing' | 'look' | 'done';

/** One run: says what the wallet holds, prepares the order, has it signed and carries it to the network. */
export async function operateTron(s: TronSettings, name: TronOperation, args: string[], o: TronOperateOptions): Promise<TronStage> {
  const log = o.log ?? console.log, { rpc } = o, read = tronReader(rpc), at = tronAddresses(s.network, o.directory);
  if (!at) throw new Error('Рядом с файлом настроек нет ни журнала развёртывания, ни готовых настроек сети: неизвестно, где кошелёк казино. Нужна та же папка, что при развёртывании. Ничего не сделано.');
  await checkChainId(rpc, s.network, AGAIN);
  if (!await ourContracts(read, s.network, s.delay, at)) {
    throw new Error(`В сети ${s.network.title} по адресу ${tronAddress(at.vault)} нет кошелька казино с задержкой ${s.delay / 3600} ч и его фабрики. Нужны тот же файл и та же версия кода, что при развёртывании. Ничего не сделано.`);
  }
  const state = await vaultState(read, s.network, at);
  describe(s, at, state).forEach(line => log(line));
  if (name === 'status') return 'status';

  log('');
  const known: Known = { s, at, state, read };
  const operation: Order = name === 'payer' ? await payer(known, args[0]) : name === 'owners' ? await owners(known, args) : name === 'sweeper' ? await sweeper(known, args[0])
    : await prepare(name, args, { network: s.network, delay: s.delay, state, time: () => tronTime(rpc), label: tronAddress, names: VAULT_NAMES });
  if ('nothing' in operation) {
    log(operation.nothing);
    return 'nothing';
  }
  log(operation.title);
  operation.lines.forEach(line => log(line));
  // Tried as the wallet before anybody signs: what it would refuse is never signed.
  const target = operation.target ?? at.vault, trial = await dryRun(read, at.vault, target, operation.data, 'проба приказа');
  if (!trial.ok) throw new Error('Сеть отказала бы в этом приказе. Подписывать нечего, ничего не отправлено.');
  // Only said here and checked again before the sending: a node that does not answer this must not stand in the way of a pause.
  try {
    const { most } = await tronFee(read, trial.energy + ORDER_ENERGY, operation.data.length / 2 + 600), has = await sunOf(read, s.deployer);
    log(`  Комиссию платит разовый ключ ${both(s.deployer)}: на нём ${trx(has)}, нужно до ${trx(most)}${has < most ? '. НЕ ХВАТАЕТ, пополни его' : ''}`);
  } catch { log(`  Комиссию платит разовый ключ ${both(s.deployer)}. Сколько нужно TRX, сейчас не узнать: узел не ответил.`); }
  if (!o.signer) {
    log('');
    log('Ничего не отправлено. Запусти эту же команду с --key <файл разового ключа>: она откроет страницу для подписи с телефона и отправит приказ.');
    return 'look';
  }
  const signer = o.signer();
  if (signer.address !== s.deployer) throw new UsageError(`Файл ключа не от адреса deployer ${both(s.deployer)}. Ничего не отправлено.`);

  const phone = o.phone ?? phonePage({ log });
  let held = state;
  if (operation.proof) {
    // Before the order itself: once the owners of now have signed it, anybody who has their signatures can carry it.
    const wanted = harmless(s, { ...operation.proof, data: operation.data, deadline: await tronTime(rpc) + ORDER_SECONDS, title: 'Проверка новых владельцев',
      lines: ['Эта подпись ничего не меняет. Она показывает, что новые владельцы могут подписывать.'] });
    log('');
    log('Сначала проверка новых владельцев. Эта подпись ничего не меняет.');
    if (missing(wanted, await phone(wanted))) throw new Error('Новые владельцы не подтвердили, что могут подписывать. Приказ не подписан, ничего не отправлено.');
    // The proof takes minutes, and another order may have been carried meanwhile.
    held = await vaultState(read, s.network, at);
    if (!sameOwners(held.owners, state.owners) || held.threshold !== state.threshold) throw new Error('За это время владельцы кошелька казино сменились. Приказ не подписан, ничего не отправлено. Запусти status и посмотри, кто они.');
    log('');
    log('Новые владельцы подписывают, как нужно. Теперь сам приказ, его подписывают прежние владельцы.');
  }
  const order: VaultOrder = { chainId: s.network.chainId, vault: at.vault, target, data: operation.data, number: held.orders, deadline: await tronTime(rpc) + ORDER_SECONDS };
  const hash = orderHash(order);
  if (await read.view(at.vault, orderHashCall(order)) !== hash) {
    throw new Error('Кошелёк казино считает подпись этого приказа иначе, чем эта программа. Ничего не подписывай. Возможно, прямо сейчас прошёл другой приказ: запусти эту же команду снова.');
  }
  const request: PhoneRequest = { title: operation.title, lines: [...operation.lines.map(line => line.trim()), `Приказ действует до ${when(order.deadline)}.`], typedData: orderTypedData(order), hash, who: state.owners, count: state.threshold };
  const given = await phone(request);
  if (missing(request, given)) throw new Error('Подписей не хватает. Ничего не отправлено.');
  // The wallet takes exactly as many signatures as it needs, of its owners of now, in the order of their addresses.
  const signatures = '0x' + state.owners.filter(a => given.has(a)).sort().slice(0, state.threshold).map(a => given.get(a)!.slice(2)).join('');
  let after = held;
  const done = async () => operation.done(after = await vaultState(read, s.network, at));
  /** Why the order does not work any more, once something says so; null when it still may. */
  const dead = async () => after.orders !== order.number ? 'кошелёк казино за это время выполнил другое распоряжение, и этот приказ больше не действует'
    : await tronTime(rpc) >= order.deadline ? 'срок этого приказа вышел' : null;
  log('');
  log(`Приказ подписан. Он сработает не больше одного раза и только до ${when(order.deadline)}. Передумал: подпиши и отправь любой другой приказ, и этот перестанет действовать.`);
  await carry({ s, rpc, read, signer, order, signatures, title: operation.title, done, dead, log });
  log('Готово, оба узла это показывают.');
  operation.next(after).forEach(line => log(line));
  return 'done';
}

function describe(s: TronSettings, at: TronAddresses, state: VaultState) {
  const lines = [`Сеть ${s.network.title}, кошелёк казино ${both(at.vault)}`, `  ${state.paused ? 'НА ПАУЗЕ, выводы стоят' : 'Работает'}`, `  Ключ выводов: ${both(state.payer)}`,
    `  Собирает пополнения: ${both(state.sweeper)}`, `  Владельцы, подписей ${state.threshold} из ${state.owners.length}: ${state.owners.map(checksumAddress).join(', ')}`, ...limitLines(state.limits, s.network, VAULT_NAMES)];
  if (state.applyAfter) {
    const diff = limitDiff(state.limits, state.pending, s.network, VAULT_NAMES);
    lines.push(`Запланировано${state.resume ? ' вместе со снятием паузы' : ''}, применить можно с ${when(state.applyAfter)}`, ...(diff.length ? diff : ['  Лимиты остаются прежними.']));
  }
  // Told and not refused: a pause must work also when something about the wallet is not as in the file.
  if (!sameOwners(state.owners, s.owners) || state.threshold !== s.threshold) {
    lines.push('ВНИМАНИЕ: владельцы кошелька казино или число подписей не те, что в файле настроек. Если их менял не ты, деньги кошелька в опасности.');
  }
  if (state.payer !== s.payer && state.payer !== s.reserve) lines.push('ВНИМАНИЕ: ключа выводов нет в файле настроек. Если его менял не ты, поставь паузу и смени ключ.');
  if (state.sweeper !== s.gasPayer) lines.push('ВНИМАНИЕ: собирает пополнения не gasPayer из файла настроек. Пока они разные, пополнения не собираются.');
  return lines;
}

interface Carry { s: TronSettings; rpc: TronPair; read: TronReader; signer: GasSigner; order: VaultOrder; signatures: string; title: string; done: () => Promise<boolean>;
  dead: () => Promise<string | null>; log: (line: string) => void }
/** Sends the signed order from the one-time key until it is in a final block. A transaction that ended without one is signed again: the number of the order lets only one of them work. */
async function carry({ s, rpc, read, signer, order, signatures, title, done, dead, log }: Carry) {
  const data = vaultOrderCall(order, signatures), anew = 'Запусти эту же команду снова и подпиши заново.';
  for (;;) {
    const trial = await dryRun(read, signer.address, order.vault, data, 'пробная отправка, ' + title);
    if (!trial.ok) {
      // Done by the last transaction of this run, or without the order: the payout key pauses the wallet too.
      if (await done()) return log(`${title}: уже сделано.`);
      throw new Error(`${title}: ${await dead() ?? 'кошелёк казино не принимает этот приказ'}. ${anew}`);
    }
    const { feeLimit, most } = await tronFee(read, trial.energy, data.length / 2 + 300), has = await sunOf(read, signer.address);
    if (has < most) throw new Error(`На разовом ключе ${both(signer.address)} ${trx(has)}, нужно до ${trx(most)}. Пополни его и запусти снова. Ничего не отправлено.`);
    const sent = await signCall(rpc, signer, order.vault, data, feeLimit), id = sent.id.slice(2);
    log(`${title}: отправляю ${id}`);
    try { await broadcast(rpc, sent); } catch (error) {
      if (error instanceof TronRefused) throw new Error(`${title}: сеть не приняла транзакцию, ${error.message}. ${anew}`);
      throw error;
    }
    // First in the newest block, where the order works already; then in the final one, which nothing takes back.
    let outcome = await follow(rpc, sent, false);
    if (typeof outcome === 'object' && outcome.ok) {
      log(`${title}: в блоке ${outcome.block}, уже действует. Жду окончательный блок, обычно около минуты.`);
      outcome = await follow(rpc, sent, true);
    }
    if (outcome === 'gone') { log(`${title}: транзакция не попала в блок за свой срок, подписываю новую.`); continue; }
    if (typeof outcome === 'string') throw new Error(`${title}: узлы не показывают транзакцию ${id} или говорят о ней разное. Запусти status через минуту: он покажет, сработал ли приказ. ${AGAIN}`);
    if (!outcome.ok && !await settled(done, value => value)) {
      const why = await dead();
      throw new Error(`${title}: сеть отклонила транзакцию ${id} (${outcome.reason}), списано ${trx(outcome.fee)}, ничего не изменилось. `
        + (why ? `Причина: ${why}. ${anew}` : 'Не запускай отправку снова, пока причина не найдена.'));
    }
    if (!outcome.ok) return log(`${title}: уже сделано без этой транзакции.`);
    log(`${title}: в окончательном блоке ${outcome.block}, комиссия ${trx(outcome.fee)}`);
    if (!await settled(done, value => value)) throw new Error(`${title}: узлы ещё не показывают результат, хотя транзакция уже в блоке. ${AGAIN}`);
    return;
  }
}

export function tronArguments(argv: string[]) {
  const usage = new UsageError(`Запуск: tron-operation.ts <файл настроек> <операция> [--rehearsal] [--key <файл разового ключа>]
  status                     показать кошелёк казино, ничего не делать
  pause                      остановить выводы сразу
  resume [casinoDay=3000 …]  снять паузу, можно вместе с новыми лимитами
  limits casinoDay=3000 …    сменить лимиты
  apply                      применить запланированное, когда вышла задержка
  cancel                     убрать запланированное
  payer <адрес>              сменить ключ выводов
  owners <подписей> <адрес…> назвать всех владельцев заново
  sweeper <адрес>            сменить ключ оплаты сбора`);
  const rest = [...argv], at = rest.indexOf('--key'), key = at < 0 ? null : rest.splice(at, 2)[1], rehearsal = rest.includes('--rehearsal');
  if (rehearsal) rest.splice(rest.indexOf('--rehearsal'), 1);
  const [path, name, ...args] = rest, operation = TRON_OPERATIONS.find(n => n === name);
  const count = { status: args.length === 0, pause: args.length === 0, resume: true, limits: args.length > 0, apply: args.length === 0, cancel: args.length === 0, payer: args.length === 1,
    owners: args.length > 1, sweeper: args.length === 1 };
  if (!path || !operation || !count[operation] || key === undefined || key?.startsWith('--') || rest.some(a => a.startsWith('--'))) throw usage;
  return { path: resolve(path), operation, args, rehearsal, key: key === null ? undefined : resolve(key) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { path, operation, args, rehearsal, key } = tronArguments(process.argv.slice(2)), settings = tronSettings(settingsText(path), rehearsal);
    await operateTron(settings, operation, args, { rpc: tronProviders(settings.network), directory: dirname(path), ...(key ? { signer: () => keySigner(key) } : {}) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Операция не удалась.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
