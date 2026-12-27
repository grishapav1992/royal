import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumAddress } from '../../server/chain-gateway/address';
import { ZERO_ADDRESS } from '../../server/chain-gateway/config';
import { addressAnswer, boolAnswer, MODULE_SELECTORS, moduleMatches, readSafeLimits, safeOwnersWithCode, uint64Answer, type SafeLimits } from '../../server/chain-gateway/safe';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { dearState, factoryBuild, setSweeperCall, sweeperAnswer, SWEEPER_SELECTOR } from '../../server/chain-gateway/transaction';
import {
  decimalUnits, launchPlan, standingPlan, launchProviders, launchSettings, limitLines, limitsFault, money, MODULE_NAMES, percent, rawLimits, release, sameLimits, sameOwners, settingsText,
  TEST_ACCOUNTS, type Coin, type LaunchPlan, type LaunchSettings, type Names,
} from './mainnet-launch';
import { isReleaseSafe, pairReader, type PairReader } from './pair-reader';
import { APPLY, CANCEL, PAUSE, scheduleCall, selector, setPayerCall } from './safe-abi';
import {
  AGAIN, checkChainId, execSize, mostFee, ownerSignatures, phoneSteps, safeCallHash, safeRights, safeService, sendSafeCall, standIn, type SafeCall, type SafeService,
} from './safe-transaction';
import { formatEth, keySigner, pause, READ_RETRY, RpcError, typedAddress, UsageError, type ProviderPair } from './testnet';

// What the owner does with the payout module after the launch (mainnet-launch.ts): pause it, resume it, change its limits, apply or cancel a
// scheduled change, name another payout key or another key of the sweeps. Run by the owner on their own computer, never by the server:
//   node --import tsx scripts/crypto-gateway/safe-operation.ts <settings.json> status                    looks and sends nothing
//   node --import tsx scripts/crypto-gateway/safe-operation.ts <settings.json> pause --key <file>
//   ... resume [casinoDay=3000 ...] | limits casinoDay=3000 ... | apply | cancel | payer <address> | sweeper <address>       --rehearsal: on the
//   test network of the file, where --owner-key <file> is a test key that signs instead of the phone
// The settings file is the one of the launch, unchanged: the addresses of the Safe and the module follow from it. Every operation is a Safe
// transaction the phone only signs on the site of Safe; the same command run again finds the signature in the services of Safe, checks it and
// sends it with the one-time key, which pays the gas and has no right anywhere. So nothing leaves the phone wallet, and it has no reason to
// connect a smart account (EIP-7702) to the owner of the Safe. No code to type as at the launch: the signature is of exactly this operation.
// Prints addresses, amounts and transaction hashes only, never a key or a provider address.

const label = (address: string) => checksumAddress(address);
/** Gas an operation reserves at most, for the cost printed before the signature; the transaction itself is estimated when it is sent. */
export const OPERATION_GAS = 250_000n;
/** The same where new state is dear (dearState): new limits write up to six slots there. */
const DEAR_OPERATION_GAS = 1_200_000n;
export const OPERATIONS = ['status', 'pause', 'resume', 'limits', 'apply', 'cancel', 'payer', 'sweeper'] as const;
export type OperationName = typeof OPERATIONS[number];

/** The limits by the names of the settings file: how each is typed, written and called ({of}, {in}: where the money lies, see Names). */
const LIMITS = {
  minimum: ['minimum', 'наименьший вывод', 6], maximum: ['maximum', 'наибольший вывод', 6], playerDay: ['playerDay', 'один игрок за 24 часа', 6],
  casinoDay: ['casinoDay', 'все игроки за 24 часа', 6], reserve: ['reserve', 'всегда остаётся в {in}', 6], withdrawals: ['withdrawals', 'выводов игрока за 24 часа', 0],
  singlePercent: ['singleBps', 'доля денег {of} на один вывод', 2], playerPercent: ['playerBps', 'доля денег {of} на игрока за 24 часа', 2],
  casinoPercent: ['casinoBps', 'доля денег {of} на всех за 24 часа', 2],
} as const satisfies Record<string, readonly [keyof SafeLimits, string, number]>;

/** "casinoDay=3000" and the like as a part of the limits. */
export function limitChanges(args: string[]): Partial<SafeLimits> {
  const changes: Partial<Record<keyof SafeLimits, bigint | number>> = {};
  for (const arg of args) {
    const [, name, text] = /^([a-zA-Z]+)=(.*)$/.exec(arg) ?? [], known = name && Object.hasOwn(LIMITS, name) ? LIMITS[name as keyof typeof LIMITS] : null;
    if (!known) throw new UsageError(`Лимит «${arg}» не понят. Пиши имя=число без пробелов, например casinoDay=3000. Имена: ${Object.keys(LIMITS).join(', ')}.`);
    // "1,500" and "1.500" are fifteen hundred to one reader and one and a half to another.
    if (/^[1-9][0-9]{0,2}([.,][0-9]{3})+$/.test(text)) throw new UsageError(`Лимит ${name}: «${text}» можно прочитать двояко. Тысячи пиши слитно (1500), дробь без лишних нулей (1.5).`);
    const [key, , decimals] = known, value = decimals ? decimalUnits(text.replace(',', '.'), decimals) : /^[1-9][0-9]{0,2}$/.test(text) ? BigInt(text) : null;
    if (value === null || (!decimals && value > 100n)) throw new UsageError(`Лимит ${name}: нужно ${decimals ? 'число, например 2000 или 12.5' : 'целое число от 1 до 100'}. Сейчас: «${text}».`);
    if (key in changes) throw new UsageError(`Лимит ${name} назван дважды.`);
    changes[key] = ['withdrawals', 'singleBps', 'playerBps', 'casinoBps'].includes(key) ? Number(value) : value;
  }
  return changes as Partial<SafeLimits>;
}
/** What another set of limits changes, a line each. */
export function limitDiff(from: SafeLimits, to: SafeLimits, network: Coin, names = MODULE_NAMES) {
  return Object.values(LIMITS).filter(([key]) => from[key] !== to[key]).map(([key, words, decimals]) => {
    const text = (l: SafeLimits) => decimals === 6 ? money(l[key] as bigint, network) : decimals === 2 ? percent(l[key] as number) : String(l[key]);
    return `  ${words.replace('{of}', names.moneyOf).replace('{in}', names.moneyIn)}: было ${text(from)}, станет ${text(to)}`;
  });
}
/** The numbers of `limits` that differ from `from`, as the arguments of this command. */
const asArguments = (from: SafeLimits, limits: SafeLimits) => Object.entries(LIMITS).filter(([, [key]]) => from[key] !== limits[key]).map(([name, [key, , decimals]]) => {
  const digits = String(limits[key]).padStart(decimals + 1, '0'), at = digits.length - decimals;
  return `${name}=${digits.slice(0, at)}${decimals ? '.' + digits.slice(at) : ''}`.replace(/[.]?0*$/, end => decimals ? '' : end);
});
/** A moment of the chain on the clock of this computer. */
export const when = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export interface ModuleState { limits: SafeLimits; paused: boolean; payer: string; applyAfter: bigint; pending: SafeLimits; resume: boolean }
/** What the module holds now, read alike at both providers. The vault of TRON answers the same views. */
export async function moduleState(read: PairReader, module: string, { token }: Coin): Promise<ModuleState> {
  const view = (data: string) => read.view(module, data);
  const limits = await view(MODULE_SELECTORS.limits), pending = await view(selector('pending()'));
  const paused = boolAnswer(await view(MODULE_SELECTORS.paused)), resume = boolAnswer(await view(selector('resumePending()')));
  const payer = addressAnswer(await view(MODULE_SELECTORS.payer)), applyAfter = uint64Answer(await view(selector('applyAfter()')));
  if (paused === null || resume === null || payer === null || applyAfter === null) throw new Error(`Модуль ${read.label(module)} не читается. Ничего не сделано. ${AGAIN}`);
  return { limits: readSafeLimits(limits, token.decimals), pending: readSafeLimits(pending, token.decimals), paused, resume, payer, applyAfter };
}
/** The module, and who sweeps the deposits: null where the factory does not say. */
interface SafeState extends ModuleState { sweeper: string | null }
async function safeState(read: PairReader, { safe, module, factory }: LaunchPlan['at'], network: Coin): Promise<SafeState> {
  const state = await moduleState(read, module, network);
  try {
    return { ...state, sweeper: factoryBuild(await read.code(factory), factory, safe) === 'current' ? sweeperAnswer(await read.view(factory, SWEEPER_SELECTOR)) : null };
  } catch { return { ...state, sweeper: null }; } // A pause must not wait for the factory.
}
/** The time of the chain: the earlier of the newest blocks of both providers. */
async function chainTime(rpc: ProviderPair) {
  for (let i = 0; i < READ_RETRY.attempts; i++) {
    if (i) await pause();
    try {
      const times = await Promise.all([rpc.primary, rpc.secondary].map(async p => String((await p.call<{ timestamp?: string } | null>('eth_getBlockByNumber', ['latest', false]))?.timestamp)));
      const [a, b] = times.map(t => /^0x[0-9a-f]{1,16}$/i.test(t) ? BigInt(t) : null);
      if (a !== null && b !== null) return a < b ? a : b;
    } catch (error) { if (!(error instanceof RpcError)) throw error; }
  }
  throw new Error('Время сети не читается. Ничего не сделано. ' + AGAIN);
}

/** An operation ready for the phone, or the reason there is nothing to do. */
export type Prepared<S = ModuleState> = { nothing: string } | {
  title: string; purpose: string; data: string; check: string;
  /** What it does, in plain words, before the owner signs. */
  lines: string[];
  /** What the owner does after it, by what the module holds then. */
  next(now: S): string[];
  done(now: S): boolean;
};
/** What the operations with the limits and the pause need to know; the vault of TRON has the same ones (tron-operation.ts). */
export interface Held { network: Coin; delay: number; state: ModuleState; time: () => Promise<bigint>; label: (address: string) => string; names: Names }
/** `target`: the contract the Safe calls, the module when it is not named. */
type Order = Prepared<SafeState> & { target?: string };
interface Known { s: LaunchSettings; plan: LaunchPlan; state: SafeState; owners: string[]; read: PairReader }

const hours = ({ delay }: Held) => delay / 3600 + ' ч';
export const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** The payment service refuses to pay while the module lets out more in a day than its own settings say (payout-safe, cause limits). */
const serverFirst = (from: SafeLimits, to: SafeLimits, names: Names) => to.casinoDay <= from.casinoDay ? [] : [
  `  Общий предел растёт. До команды apply поставь на сервере в файле сетей payout.casinoDailyUnits "${to.casinoDay}" и перезапусти платёжный сервис: пока ${names.in} больше, чем в файле, выводы стоят.`];
/** What a new schedule would lose of the one it replaces: nobody finds a dropped reduction in "the limits stay as they are". */
function dropped(name: 'resume' | 'limits', { network, state, names }: Held, next: SafeLimits) {
  const lost = Object.values(LIMITS).filter(([key]) => state.pending[key] !== state.limits[key] && next[key] !== state.pending[key]).map(([key]) => key);
  if (!lost.length) return [];
  const kept = { ...next };
  for (const key of lost) Object.assign(kept, { [key]: state.pending[key] });
  return ['  ВНИМАНИЕ: запланированные раньше лимиты пропадут:', ...limitDiff(state.limits, { ...state.limits, ...Object.fromEntries(lost.map(key => [key, state.pending[key]])) }, network, names).map(line => '  ' + line),
    `  Чтобы их сохранить, не подписывай, а запусти: ${[name, ...asArguments(state.limits, kept)].join(' ')}`];
}

function schedule(known: Held, name: 'resume' | 'limits', changes: Partial<SafeLimits>): Prepared {
  const { network, state, label, names } = known, It = capital(names.it);
  const resume = name === 'resume', next = { ...state.limits, ...changes }, diff = limitDiff(state.limits, next, network, names), waiting = state.applyAfter !== 0n;
  const fault = limitsFault(next);
  if (fault) throw new UsageError(`Новые лимиты: ${fault}. Ничего не подписывай.`);
  if (resume && !state.paused) return { nothing: `${It} не на паузе, снимать нечего. Лимиты меняет команда limits.` };
  if (waiting && state.resume === resume && sameLimits(state.pending, next)) return { nothing: `Это изменение уже запланировано. Применить его можно с ${when(state.applyAfter)} командой apply.` };
  if (!resume && !diff.length) return { nothing: 'Эти лимиты уже действуют.' + (waiting ? ' Запланированное изменение убирает команда cancel.' : '') };
  return {
    title: resume ? 'Снятие паузы' : 'Новые лимиты', purpose: resume ? 'снятия паузы' : 'новых лимитов', data: scheduleCall(rawLimits(next, network), resume),
    check: `действие schedule (данные начинаются с ${MODULE_SELECTORS.schedule})`,
    lines: [resume ? `  ${It} снова начнёт платить.` : `  Меняются лимиты ${names.of}.`, ...diff, ...(resume && !diff.length ? ['  Лимиты остаются прежними.'] : []),
      ...(diff.length ? [`  Если ключ выводов украдут, за 24 часа из этого ${names.moneyOf} уйдёт не больше ${money(next.casinoDay, network)}.`] : []),
      `  Подействует не сразу: через ${hours(known)} после отправки и второй подписи (команда apply).`,
      ...(resume ? [`  Сначала пойми, почему ${names.it} стоит на паузе. Если ключ выводов ${label(state.payer)} мог утечь, сначала смени его командой payer.`] : []),
      ...(!resume && state.paused ? [`  ${It} останется на паузе. Снять её тем же изменением: команда resume с теми же числами.`] : []),
      ...(waiting ? [`  Заменит изменение, запланированное раньше${state.resume && !resume ? ', вместе со снятием паузы' : ''}: отсчёт начнётся заново.`, ...dropped(name, known, next)] : []), ...serverFirst(state.limits, next, names)],
    next: () => [`Через ${hours(known)} запусти apply: без второй подписи ничего не изменится. Передумал: cancel.`],
    done: now => now.applyAfter !== 0n && now.resume === resume && sameLimits(now.pending, next),
  };
}

/** An address typed after the operation. The new key works at once: one wrong letter must show, as for the owner of the Safe. */
function typed(text: string, what: string, shown: string) {
  let next = '';
  try { next = typedAddress(text); } catch { /* refused below */ }
  if (!next || text !== label(next)) throw new UsageError(`Адрес ${what}: нужен целиком, с большими и маленькими буквами, как его ${shown}.`);
  return next;
}
/** A key that gets a right has no other one, and is a plain key. */
async function newKey({ s, plan, state, owners, read }: Known, next: string, what: string, ...except: string[]) {
  const roles: [string, string][] = [[ZERO_ADDRESS, 'нулевой адрес'], [plan.at.safe, 'сам Safe'], [plan.at.module, 'сам модуль'], [plan.at.factory, 'фабрика адресов'], [s.network.token.contract, 'контракт ' + s.network.token.symbol],
    [s.deployer, 'разовый ключ'], ...(state.sweeper ? [[state.sweeper, 'ключ оплаты сбора'] as [string, string]] : []), [s.gasPayer, 'ключ оплаты сбора'], [state.payer, 'ключ выводов'], [s.payer, 'ключ выводов'],
    ...(s.reserve ? [[s.reserve, 'запасной ключ выводов'] as [string, string]] : []), ...owners.map((o): [string, string] => [o, 'владелец Safe'])];
  const role = roles.find(([a, name]) => a === next && !except.includes(name))?.[1] ?? (!s.network.test && TEST_ACCOUNTS.includes(next) ? 'ключ из тестовой сети' : null);
  if (role) throw new UsageError(`Адрес ${label(next)} это ${role}: ${what} он быть не может. Ничего не подписывай.`);
  if (await read.code(next) !== '0x') throw new Error(`По адресу ${label(next)} контракт, а нужен обычный ключ. Ничего не подписывай.`);
}

async function payer(held: Known, text: string): Promise<Order> {
  const { s, state, read } = held, next = typed(text, 'нового ключа выводов', 'показывают Turnkey или запасной сервер');
  if (next === state.payer) return { nothing: `Ключ выводов уже ${label(next)}.` };
  await newKey(held, next, 'ключом выводов', 'ключ выводов', 'запасной ключ выводов');
  const known = next === s.payer ? 'ключ выводов из файла настроек' : next === s.reserve ? 'запасной ключ выводов из файла настроек' : null;
  const has = await read.eth(next);
  return {
    title: 'Новый ключ выводов', purpose: 'смены ключа выводов', data: setPayerCall(next), check: `действие setPayer, адрес ${label(next)}`,
    lines: [`  Было: ${label(state.payer)}`, `  Станет: ${label(next)}, ${known ?? 'в файле настроек его нет: сверь каждый знак там, где создан ключ'}`,
      '  Действует сразу: прежний ключ больше не платит и не ставит паузу.', `  ${s.network.coin} на новом ключе: ${formatEth(has)}${has ? '' : `. Без ${s.network.coin} он не отправит ни одного вывода`}`,
      '  Сначала дождись, пока в карточке сети не останется отправленного вывода, если ключ не украден.'],
    next: after => ['Если прежний ключ платил и в других сетях, смени его в каждой этой же командой с её файлом настроек: до этого он там ещё платит.',
      'На сервере поставь новый ключ в файл сетей (turnkey.signWith или payoutSigner) и перезапусти платёжный сервис: до этого выводы стоят.',
      'Для ключа Turnkey заранее нужна политика с его адресом, для запасного сервера его адрес в signingServer.',
      ...(after.paused ? ['Модуль остаётся на паузе. Снять её: команда resume.'] : [])],
    done: now => now.payer === next,
  };
}

async function sweeper(held: Known, text: string): Promise<Order> {
  const { s, plan, state, read } = held, next = typed(text, 'нового ключа оплаты сбора', 'показала команда, которая создала ключ');
  if (!state.sweeper) throw new Error(`Фабрика адресов ${label(plan.at.factory)} не читается. Ничего не сделано. ${AGAIN}`);
  if (next === state.sweeper) return { nothing: `Собирает пополнения уже ${label(next)}.` };
  await newKey(held, next, 'ключом оплаты сбора', 'ключ оплаты сбора');
  const has = await read.eth(next);
  return {
    title: 'Новый ключ оплаты сбора', purpose: 'смены ключа сбора', data: setSweeperCall(next), check: `действие setSweeper, адрес ${label(next)}`, target: plan.at.factory,
    lines: [`  Было: ${label(state.sweeper)}`, `  Станет: ${label(next)}`, '  Действует сразу. Собранные пополнения приходят только в Safe, кто бы их ни собирал.',
      `  ${s.network.coin} на новом ключе: ${formatEth(has)}${has ? '' : `. Без ${s.network.coin} он ничего не соберёт`}`,
      '  Сначала дождись, пока в карточке сети не останется отправленного сбора, если ключ не украден.'],
    next: () => ['Ключ сбора один на все сети. Смени его и в остальных: этой же командой с их файлами настроек, в TRON командой tron-operation.ts.',
      'На сервере поставь новый адрес в gasPayer и новый файл ключа, перезапусти платёжный сервис: до этого пополнения не собираются.',
      'Файл настроек запуска не исправляй: по прежнему gasPayer скрипт находит контракты.'],
    done: now => now.sweeper === next,
  };
}

const STILL_SCHEDULED = ' Запланированное изменение лимитов остаётся в силе. Убрать его: команда cancel.';
export async function prepare(name: Exclude<OperationName, 'status' | 'payer' | 'sweeper'>, args: string[], known: Held): Promise<Prepared> {
  const { state, time, names } = known, waiting = state.applyAfter !== 0n, It = capital(names.it);
  if (name === 'resume' || name === 'limits') return schedule(known, name, limitChanges(args));
  if (name === 'pause') {
    return state.paused ? { nothing: It + ' уже на паузе.' + (waiting && state.resume ? ' Снятие паузы запланировано, убрать его: команда cancel.' : waiting ? STILL_SCHEDULED : '') } : {
      title: 'Пауза', purpose: 'паузы', data: PAUSE, check: `действие pause (данные ${MODULE_SELECTORS.pause})`,
      lines: [`  ${It} перестанет платить сразу. Деньги остаются в ${names.moneyIn}, заявки игроков ждут.`, '  Другие сети пауза не трогает: у каждой своя, с её файлом настроек.', `  Снять паузу потом: команда resume, через ${hours(known)} команда apply.`,
        ...(waiting ? ['  Запланированное изменение лимитов пауза отменит.'] : [])],
      // Paused by the payout key a moment earlier, the module refuses the pause of the Safe and keeps what is scheduled.
      next: after => [It + ' на паузе. Снять её: команда resume.' + (after.applyAfter ? STILL_SCHEDULED : '')], done: after => after.paused,
    };
  }
  if (!waiting) return { nothing: 'Запланированного изменения нет.' + (name === 'apply' ? ' Если его только что применили, оно уже действует: сверь лимиты выше.' : '') };
  if (name === 'cancel') {
    return { title: 'Отмена изменения', purpose: 'отмены изменения', data: CANCEL, check: `действие cancel (данные ${MODULE_SELECTORS.cancel})`,
      lines: ['  Запланированное изменение исчезнет, действующие лимиты останутся.', ...(state.paused ? [`  ${It} останется на паузе.`] : [])], next: () => [],
      // Not when it was applied instead.
      done: after => after.applyAfter === 0n && sameLimits(after.limits, state.limits) && (after.paused || !state.paused) };
  }
  if (await time() < state.applyAfter) return { nothing: `Применить изменение можно с ${when(state.applyAfter)}: раньше ${names.it} откажет.` };
  const diff = limitDiff(state.limits, state.pending, known.network, names);
  return { title: 'Применение изменения', purpose: 'применения изменения', data: APPLY, check: `действие applyPending (данные ${MODULE_SELECTORS.applyPending})`,
    lines: [...diff, ...(diff.length ? [] : ['  Лимиты остаются прежними.']), state.resume ? `  Пауза снимается, ${names.it} снова платит.` : state.paused ? `  ${It} останется на паузе.` : '  Действует сразу.',
      ...serverFirst(state.limits, state.pending, names)],
    next: () => state.resume ? ['Платёжный сервис увидит это сам в течение 10 минут. Если он остановил вывод в этой сети, нажми «Возобновить вывод» в карточке сети.'] : [],
    done: after => after.applyAfter === 0n && sameLimits(after.limits, state.pending) && !(state.resume && after.paused) };
}

/** service: where the signatures of the phone are looked for (safeService, or a stand-in of the tests). signer: the one-time key, only asked for to send. */
export interface OperateOptions { rpc: ProviderPair; directory: string; signer?: () => GasSigner; log?: (line: string) => void; service?: SafeService }
/** sign: the phone signs next. ready: signed, not sent without the key. */
export type OperationStage = 'status' | 'nothing' | 'sign' | 'ready' | 'done';

/** One run: says what the module holds, prepares the operation, and sends it once the phone has signed it. */
export async function operate(s: LaunchSettings, name: OperationName, args: string[], o: OperateOptions): Promise<OperationStage> {
  const log = o.log ?? console.log, { rpc } = o, read = pairReader(rpc, AGAIN);
  await checkChainId(rpc, s.network);
  const plan = await standingPlan(read, s, launchPlan(s)), { safe, module } = plan.at;
  if (await read.code(safe) !== release.proxy.code || !moduleMatches(await read.code(module), safe, s.network.token.contract, BigInt(s.delay), s.network.test)) {
    throw new Error(`В сети ${s.network.title} нет Safe ${label(safe)} с модулем ${label(module)}. Адреса следуют из файла настроек: нужен тот же файл и та же версия кода, с которыми запускали развёртывание. Ничего не сделано.`);
  }
  const rights = await safeRights(read, safe);
  if (!rights.owners?.length || !rights.threshold || !rights.modules) throw new Error(`Safe ${label(safe)} не читается. Ничего не сделано. ${AGAIN}`);
  const { owners, threshold } = rights, state = await safeState(read, plan.at, s.network);
  log(`Сеть ${s.network.title}, Safe ${label(safe)}, модуль ${label(module)}`);
  log(`  Модуль ${state.paused ? 'НА ПАУЗЕ, выводы стоят' : 'работает'}`);
  log(`  Ключ выводов: ${label(state.payer)}`);
  log(`  Собирает пополнения: ${state.sweeper ? label(state.sweeper) + (state.sweeper === s.gasPayer ? '' : ', его сменили после развёртывания') : 'фабрика адресов не читается'}`);
  limitLines(state.limits, s.network).forEach(line => log(line));
  if (state.applyAfter) {
    log(`Запланировано${state.resume ? ' вместе со снятием паузы' : ''}, применить можно с ${when(state.applyAfter)}`);
    const diff = limitDiff(state.limits, state.pending, s.network);
    (diff.length ? diff : ['  Лимиты остаются прежними.']).forEach(line => log(line));
  }
  // Told and not refused: a pause must work also when something about the Safe is wrong.
  for (const line of await warnings(s, plan, read, rights)) log('ВНИМАНИЕ: ' + line);
  if (name === 'status') return 'status';

  log('');
  const known: Known = { s, plan, state, owners, read };
  const operation: Order = name === 'payer' ? await payer(known, args[0]) : name === 'sweeper' ? await sweeper(known, args[0]) : await prepare(name, args, { network: s.network, delay: s.delay, state, time: () => chainTime(rpc), label, names: MODULE_NAMES });
  if ('nothing' in operation) {
    log(operation.nothing);
    return 'nothing';
  }
  log(operation.title);
  operation.lines.forEach(line => log(line));
  const to = operation.target ?? module;
  // Tried as the Safe before anybody signs: what the contract would refuse is never signed.
  if (!await read.both(async p => {
    try { await p.call('eth_call', [{ from: safe, to, data: operation.data }, 'latest']); return true; } catch (error) { if (error instanceof RpcError && error.reverted) return false; throw error; }
  }, 'проба операции')) throw new Error(`${to === module ? 'Модуль отказал' : 'Фабрика адресов отказала'} бы в этой операции. Подписывать нечего, ничего не отправлено.`);
  const call: SafeCall = { safe, to, data: operation.data, title: operation.title, purpose: operation.purpose, file: 'safe-' + name, name: 'Royal: ' + operation.title.toLowerCase(),
    description: operation.check };
  // Only said here and checked again before the sending: a provider that does not answer this must not stand in the way of a pause.
  try {
    const need = await mostFee(s.network, rpc, [[dearState(s.network) ? DEAR_OPERATION_GAS : OPERATION_GAS, execSize(call.data, threshold)]]), has = await read.eth(s.deployer);
    log(`  Комиссию платит разовый ключ ${label(s.deployer)}: на нём ${formatEth(has)} ${s.network.coin}, нужно до ${formatEth(need)}${has < need ? '. НЕ ХВАТАЕТ, пополни его' : ''}`);
  } catch { log(`  Комиссию платит разовый ключ ${label(s.deployer)}. Сколько на нём ${s.network.coin}, сейчас не узнать: провайдер не ответил.`); }
  const at = await safeCallHash(s.network, read, call), signatures = ownerSignatures(await (o.service ?? safeService(s.network))(at.hash), owners, threshold, at.hash);
  log('');
  if (!signatures) {
    log(`Подписей телефона ещё нет${threshold > 1 ? ` (нужно ${threshold})` : ''}. Телефон только подписывает, отправит этот скрипт.`);
    phoneSteps(s.network, call, at, { check: `получатель ${label(to)}, ${operation.check}`, send: 'Запусти эту же команду с --key <файл разового ключа>' }, o.directory, log);
    return 'sign';
  }
  log(`Подпись телефона найдена и проверена: хеш транзакции Safe ${at.hash}.`);
  if (!o.signer) {
    log('Ничего не отправлено. Запусти эту же команду с --key <файл разового ключа>: скрипт отправит операцию сам.');
    return 'ready';
  }
  const signer = o.signer();
  if (signer.address !== s.deployer) throw new UsageError(`Файл ключа не от адреса deployer ${label(s.deployer)}. Ничего не отправлено.`);
  let after = state;
  await sendSafeCall({ network: s.network, rpc, read, signer, call, nonce: at.nonce, signatures, log, done: async () => operation.done(after = await safeState(read, plan.at, s.network)) });
  log('Готово, оба провайдера это показывают.');
  operation.next(after).forEach(line => log(line));
  return 'done';
}

/** What about the Safe the owner must know, whatever the operation. */
async function warnings(s: LaunchSettings, plan: LaunchPlan, read: PairReader, rights: Awaited<ReturnType<typeof safeRights>>) {
  const { safe, module } = plan.at, owners = rights.owners!, lines: string[] = [];
  if (!sameOwners(owners, s.owners) || rights.threshold !== s.threshold) {
    lines.push(`владельцы Safe не те, что в файле настроек: ${owners.map(label).join(', ')}, подписей нужно ${rights.threshold}. Если их менял не ты, деньги Safe в опасности.`);
  }
  for (const { owner, delegate } of await safeOwnersWithCode({ code: read.code, call: (to, data) => read.view(to, data) }, safe) ?? []) {
    lines.push(delegate ? `к кошельку владельца Safe ${label(owner)} подключён «умный аккаунт» (контракт ${label(delegate)}). Отключи «Смарт-счет» в кошельке телефона.`
      : `владелец Safe ${label(owner)} не обычный кошелёк, а контракт.`);
  }
  if (!await isReleaseSafe(read, release, safe)) lines.push('Safe не такой, каким его ставили: другая версия или другой обработчик (fallback handler). Если это сделал не ты на сайте Safe, деньги в опасности.');
  if (rights.guard) lines.push('в Safe включён сторож (guard): чужой контракт, который может запретить выводы и операции. Отключи его на сайте Safe.');
  if (!rights.modules!.includes(module)) lines.push('модуль не включён в Safe: выводы не идут.');
  const strangers = rights.modules!.filter(m => m !== module);
  if (strangers.length) lines.push(`в Safe включён другой модуль: ${strangers.map(label).join(', ')}. Он может выводить деньги мимо этих лимитов.`);
  return lines;
}

export function operationArguments(argv: string[]) {
  const usage = new UsageError(`Запуск: safe-operation.ts <файл настроек> <операция> [--rehearsal [--owner-key <файл тестового ключа владельца>]] [--key <файл разового ключа>]
  status                     показать модуль, ничего не делать
  pause                      остановить выводы сразу
  resume [casinoDay=3000 …]  снять паузу, можно вместе с новыми лимитами
  limits casinoDay=3000 …    сменить лимиты
  apply                      применить запланированное, когда вышла задержка
  cancel                     убрать запланированное
  payer <адрес>              сменить ключ выводов
  sweeper <адрес>            сменить ключ оплаты сбора`);
  const rest = [...argv], value = (flag: string) => { const at = rest.indexOf(flag); return at < 0 ? null : rest.splice(at, 2)[1]; }, key = value('--key'), ownerKey = value('--owner-key');
  const rehearsal = rest.includes('--rehearsal');
  if (rehearsal) rest.splice(rest.indexOf('--rehearsal'), 1);
  const [path, name, ...args] = rest, operation = OPERATIONS.find(n => n === name);
  const count = { status: args.length === 0, pause: args.length === 0, resume: true, limits: args.length > 0, apply: args.length === 0, cancel: args.length === 0, payer: args.length === 1, sweeper: args.length === 1 };
  if (!path || !operation || !count[operation] || [key, ownerKey].some(file => file !== null && (!file || file.startsWith('--'))) || (ownerKey && !rehearsal) || rest.some(a => a.startsWith('--'))) throw usage;
  return { path: resolve(path), operation, args, rehearsal, key: key ? resolve(key) : undefined, ownerKey: ownerKey ? resolve(ownerKey) : undefined };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { path, operation, args, rehearsal, key, ownerKey } = operationArguments(process.argv.slice(2));
    const settings = launchSettings(settingsText(path), rehearsal);
    await operate(settings, operation, args, { rpc: launchProviders(settings.network), directory: dirname(path), service: standIn(settings, ownerKey), ...(key ? { signer: () => keySigner(key) } : {}) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Операция не удалась.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}
