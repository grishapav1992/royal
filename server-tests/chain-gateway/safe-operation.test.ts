import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { launchSettings, rawLimits, TEST_ACCOUNTS } from '../../scripts/crypto-gateway/mainnet-launch';
import { limitChanges, operate, OPERATION_GAS, operationArguments, when, type OperationName } from '../../scripts/crypto-gateway/safe-operation';
import { batchChecksum } from '../../scripts/crypto-gateway/safe-transaction';
import { APPLY, CANCEL, pad, PAUSE, safeExecWith, scheduleCall, selector, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { GUARD_SLOTS, safeTransactionHash, SAFE_VIEWS } from '../../scripts/crypto-gateway/safe-contracts';
import { sweepCalldata, SWEEPER_SELECTOR, word } from '../../server/chain-gateway/transaction';
import { RpcError, UsageError } from '../../scripts/crypto-gateway/testnet';
import { checksumAddress } from '../../server/chain-gateway/address';
import { BASE_USDC } from '../../server/chain-gateway/config';
import { MODULE_SELECTORS, readRawSafeLimits, safePayCall } from '../../server/chain-gateway/safe';
import { DESTINATION, LEGACY_MODULE, send, USD, type TestKey } from './safe-fixture';
import { filled, fixture, keyOf, signHash, START, type File } from './launch-fixture';
import { A, DEPLOYER, toBytes } from './evm-node';

// The operations of the Safe after the launch (scripts/crypto-gateway/safe-operation.ts) on a local chain with Base's number, the real Safe 1.5.0,
// the real USDC and the module as launched by mainnet-launch.ts. No network, no money; the phone is a key of the test and only ever signs.

const DAY = 86_400, PLAYER = '33333333-3333-4333-8333-333333333333';
const at = (key: TestKey) => checksumAddress(key.address);

/** The launch done, the module enabled by the phone's signature, 10 000 USDC in the Safe, and the operations on it. */
async function launched(t: TestContext, o: { rehearsal?: boolean; trial?: boolean; money?: bigint; edit?: (file: File) => void } = {}) {
  const f = await fixture(t, o), { node, keys, plan, service } = f;
  await f.run(plan.code);
  service.signatures = [signHash(keys.phone, service.asked[0])];
  assert.equal(await f.run(plan.code), 'done');
  const usdc = (data: string, from: string) => node.mine([{ to: node.usdc, from, data }]);
  await usdc(selector('configureMinter(address,uint256)') + pad(DEPLOYER) + pad(10n ** 15n), '0x' + (await node.simulate(DEPLOYER, node.usdc, selector('masterMinter()'))).value.slice(-40));
  const deposits = (amount: bigint) => usdc(selector('mint(address,uint256)') + pad(plan.at.safe) + pad(amount * USD), DEPLOYER);
  await deposits(o.money ?? 10_000n);
  service.signatures = [];
  let paid = 0;
  const lines: string[] = [], said = () => lines.join('\n'), sent = () => node.sent.length;
  const settings = f.settings();
  /** One run of the command, with the one-time key (or another) when `key` is given. */
  const op = async (name: OperationName, args: string[] = [], key?: TestKey, s = settings) => {
    lines.length = 0;
    return operate(s, name, args, { rpc: f.rpc, directory: f.directory, log: line => { lines.push(...line.split('\n')); },
      service: async hash => { service.asked.push(hash); return service.signatures; }, ...(key ? { signer: () => key } : {}) });
  };
  /** The phone signs what the last run asked for. */
  const sign = (key = keys.phone, eth = false) => { service.signatures.push(signHash(key, service.asked.at(-1)!, eth)); };
  /** The whole way of an operation: asked for, signed by the phone, sent with the one-time key. */
  const does = async (name: OperationName, args: string[] = []) => {
    assert.equal(await op(name, args), 'sign', said());
    sign();
    assert.equal(await op(name, args, keys.deployer), 'done', said());
    // The gas counted before each signature covers what was used, as estimated with the margin of the sending.
    assert.ok(BigInt(node.receipts.get(node.sent.at(-1)!)!.gasUsed as string) * 6n / 5n + 10_000n <= OPERATION_GAS, name);
  };
  const later = (seconds: number) => node.mine([], node.times.get(node.head)! + seconds);
  /** The payout key pays a new player, 50 USDC. */
  const pays = (key = keys.payer, amount = 50n) => send(node, key, plan.at.module, safePayCall('p' + ++paid, PLAYER + paid, DESTINATION, amount * USD, BigInt(node.times.get(node.head)! + 900)));
  const view = async (data: string, to = plan.at.module) => (await node.simulate(DEPLOYER, to, data)).value;
  const phoneSent = async () => BigInt(await node.rpc('eth_getTransactionCount', [keys.phone.address, 'latest']) as string);
  /** `act` happens right before the next transaction of a run reaches the network. */
  const before = (act: () => Promise<unknown>) => {
    const real = f.rpc.primary.call.bind(f.rpc.primary);
    f.rpc.primary.call = (async (method: string, params: unknown[]) => {
      if (method === 'eth_sendRawTransaction') { f.rpc.primary.call = real; await act(); }
      return real(method, params);
    }) as typeof f.rpc.primary.call;
  };
  /** The payout key pauses the module itself, as the payment service does in an emergency. */
  const payerPauses = async () => assert.ok(await send(node, keys.payer, plan.at.module, PAUSE));
  /** The phone signs a call of the Safe outside this script, as on the site of Safe. */
  const direct = async (data: string, to = plan.at.safe) => {
    const nonce = BigInt(await view(SAFE_VIEWS.nonce, plan.at.safe));
    assert.ok(await send(node, keys.gas, plan.at.safe, safeExecWith(to, data, signHash(keys.phone, safeTransactionHash(8453, plan.at.safe, to, data, nonce)))));
  };
  return { ...f, before, payerPauses, direct, deposits, op, sign, does, later, pays, view, lines, said, sent, phoneSent };
}
const limitsOf = (change: Partial<Record<'maximum' | 'playerDay' | 'casinoDay', bigint>> = {}): Limits =>
  [USD, change.maximum ?? 2000n * USD, change.playerDay ?? 2000n * USD, change.casinoDay ?? 2000n * USD, 100n * USD, 1n, 5000n, 5000n, 5000n];

test('bnb: new limits in a coin of 18 digits are asked, read back and applied as typed, and the fees are named in BNB', async t => {
  const f = await fixture(t, { usdt: 'bnb' }), { keys, node, plan, service } = f, lines: string[] = [], raw = 10n ** 18n;
  await f.run(plan.code);
  service.signatures = [signHash(keys.phone, service.asked[0])];
  assert.equal(await f.run(plan.code), 'done');
  const does = async (name: OperationName, args: string[] = []) => {
    service.signatures = [];
    const op = (key?: TestKey) => operate(f.settings(), name, args, { rpc: f.rpc, directory: f.directory, log: line => { lines.push(line); },
      service: async hash => { service.asked.push(hash); return service.signatures; }, ...(key ? { signer: () => key } : {}) });
    lines.length = 0;
    assert.equal(await op(), 'sign', lines.join('\n'));
    service.signatures = [signHash(keys.phone, service.asked.at(-1)!)];
    const asked = lines.join('\n');
    assert.equal(await op(keys.deployer), 'done', lines.join('\n'));
    return asked;
  };
  const held = async (data: string) => readRawSafeLimits((await node.simulate(DEPLOYER, plan.at.module, data)).value);
  const asked = await does('limits', ['casinoDay=3000', 'maximum=12.5', 'reserve=0.000001']);
  for (const line of ['все игроки за 24 часа: было 2 000 USDT, станет 3 000 USDT', 'наибольший вывод: было 2 000 USDT, станет 12,5 USDT', 'всегда остаётся в Safe: было 100 USDT, станет 0,000001 USDT', ' BNB, нужно до 0,']) {
    assert.ok(asked.includes(line), line + '\n' + asked);
  }
  assert.doesNotMatch(asked, /USDC|ETH/);
  const next = await held(selector('pending()'));
  assert.deepEqual([next.casinoDay, next.maximum, next.reserve, (await held(MODULE_SELECTORS.limits)).casinoDay], [3000n * raw, 125n * raw / 10n, raw / 1_000_000n, 2000n * raw]);
  await node.mine([], node.times.get(node.head)! + DAY);
  await does('apply');
  assert.deepEqual(await held(MODULE_SELECTORS.limits), next);
});

test('pause, resume and apply: the phone only signs, the one-time key sends, and the payouts stop and go on as said', async t => {
  const f = await launched(t), { module, safe } = f.plan.at, before = f.sent();
  assert.equal(await f.pays(), true);
  assert.equal(await f.op('status'), 'status');
  assert.match(f.said(), /Модуль работает\n +Ключ выводов: 0x.+\n +Собирает пополнения: 0x\w+\n +Один вывод: от 1 USDC до 2 000 USDC, не больше 50% денег Safe/);
  assert.doesNotMatch(f.said(), /ВНИМАНИЕ|Запланировано/);
  // Asked for: a file and the steps for the phone, nothing sent, even with the key at hand.
  assert.equal(await f.op('pause', [], f.keys.deployer), 'sign');
  const hash = safeTransactionHash(8453, safe, module, PAUSE, 1n);
  assert.equal(f.service.asked.at(-1), hash);
  for (const line of ['Модуль перестанет платить сразу', `номер операции (nonce) 1, хеш транзакции Safe ${hash}`, 'поставь 1: под другим номером скрипт подпись не найдёт', 'выбери «Sign» вместо «Execute»',
    `получатель ${checksumAddress(module)}, действие pause (данные 0x8456cb59)`, 'Запусти эту же команду с --key <файл разового ключа>: скрипт найдёт подпись']) assert.ok(f.said().includes(line), line + '\n' + f.said());
  const batch = JSON.parse(readFileSync(join(f.directory, 'base-safe-pause.json'), 'utf8')) as { chainId: string; meta: Record<string, unknown>; transactions: { to: string; value: string; data: string }[] };
  assert.deepEqual([batch.chainId, batch.meta.checksum, batch.transactions.map(x => [x.to, x.value, x.data])], ['8453', batchChecksum(batch), [[checksumAddress(module), '0', PAUSE]]]);
  // A signature of another key or of another operation is none.
  f.service.signatures = [signHash(f.keys.payer, hash), signHash(f.keys.phone, safeTransactionHash(8453, safe, module, CANCEL, 1n))];
  assert.equal(await f.op('pause', [], f.keys.deployer), 'sign');
  f.sign();
  assert.equal(await f.op('pause'), 'ready');
  assert.match(f.said(), /Подпись телефона найдена и проверена: хеш транзакции Safe 0x[0-9a-f]{64}\.\nНичего не отправлено\. Запусти эту же команду с --key/);
  assert.equal(f.sent(), before + 1, 'only the payout above');
  assert.equal(await f.op('pause', [], f.keys.deployer), 'done');
  assert.match(f.said(), /Пауза: в блоке \d+\nГотово, оба провайдера это показывают\.\nМодуль на паузе\. Снять её: команда resume\./);
  const receipt = f.node.receipts.get(f.node.sent.at(-1)!)!;
  assert.deepEqual([String(receipt.from).toLowerCase(), String(receipt.to).toLowerCase()], [f.keys.deployer.address.toLowerCase(), safe]);
  assert.equal(await f.pays(), false, 'paused');
  assert.equal(await f.op('pause', [], f.keys.deployer), 'nothing');
  assert.match(f.said(), /НА ПАУЗЕ, выводы стоят[^]+Модуль уже на паузе\.$/);

  // Resumed with the limits as they are; it takes effect after the delay and the second signature only.
  await f.does('resume');
  assert.ok(f.said().includes('Лимиты остаются прежними.') && f.said().includes('через 24 ч после отправки и второй подписи (команда apply)'), f.said());
  assert.equal(await f.view(selector('resumePending()')), '0x' + pad(1n));
  assert.equal(await f.pays(), false);
  assert.equal(await f.op('resume'), 'nothing');
  assert.match(f.said(), /Запланировано вместе со снятием паузы, применить можно с [^]+Это изменение уже запланировано/);
  assert.equal(await f.op('pause'), 'nothing');
  assert.match(f.said(), /Снятие паузы запланировано, убрать его: команда cancel/);
  await f.later(DAY - 10);
  assert.equal(await f.op('apply', [], f.keys.deployer), 'nothing');
  assert.ok(f.said().includes(`Применить изменение можно с ${when(BigInt(await f.view(selector('applyAfter()'))))}: раньше модуль откажет.`), f.said());
  await f.later(10);
  await f.does('apply');
  assert.match(f.said(), /Пауза снимается, модуль снова платит\.[^]+«Возобновить вывод»/);
  assert.equal(await f.pays(), true);
  assert.equal(await f.op('apply'), 'nothing');
  assert.match(f.said(), /Запланированного изменения нет\. Если его только что применили, оно уже действует/);
  assert.equal(await f.op('resume'), 'nothing');
  assert.match(f.said(), /Модуль не на паузе, снимать нечего/);
  assert.equal(await f.phoneSent(), 0n, 'nothing ever left the phone');
});

test('limits: what changes is said number by number, a bigger common limit asks for the server first, a scheduled change is replaced or cancelled', async t => {
  const f = await launched(t);
  assert.equal(await f.op('limits', ['casinoDay=3000', 'casinoPercent=62.5']), 'sign');
  assert.equal(f.service.asked.at(-1), safeTransactionHash(8453, f.plan.at.safe, f.plan.at.module, scheduleCall([USD, 2000n * USD, 2000n * USD, 3000n * USD, 100n * USD, 1n, 5000n, 5000n, 6250n]), 1n));
  for (const line of ['  все игроки за 24 часа: было 2 000 USDC, станет 3 000 USDC', '  доля денег Safe на всех за 24 часа: было 50%, станет 62,5%', 'Если ключ выводов украдут, за 24 часа из этого Safe уйдёт не больше 3 000 USDC.',
    'поставь на сервере в файле сетей payout.casinoDailyUnits "3000000000"']) assert.ok(f.said().includes(line), line + '\n' + f.said());
  assert.equal(f.lines.filter(l => l.includes(': было ')).length, 2);
  assert.equal(await f.op('limits', ['maximum=1500']), 'sign');
  assert.doesNotMatch(f.said(), /casinoDailyUnits/, 'the common limit stays');
  // Less for everybody needs nothing from the server.
  await f.does('limits', ['casinoDay=1000', 'playerDay=1000', 'maximum=1000']);
  assert.doesNotMatch(f.said(), /casinoDailyUnits/);
  assert.match(f.said(), /Через 24 ч запусти apply: без второй подписи ничего не изменится/);
  assert.equal(await f.view(MODULE_SELECTORS.limits), '0x' + limitsOf().map(pad).join(''), 'nothing changed yet');
  assert.equal(await f.op('limits', ['casinoDay=1000', 'playerDay=1000', 'maximum=1000']), 'nothing');
  assert.match(f.said(), /Это изменение уже запланировано\. Применить его можно с .+ командой apply/);
  assert.equal(await f.op('limits', ['casinoDay=2000']), 'nothing');
  assert.match(f.said(), /Эти лимиты уже действуют\. Запланированное изменение убирает команда cancel/);
  // Another change replaces it, the delay starts again.
  await f.later(DAY / 2);
  await f.does('limits', ['maximum=1500']);
  assert.match(f.said(), /Заменит изменение, запланированное раньше: отсчёт начнётся заново/);
  // What of the replaced change is lost is said, with the command that keeps it.
  assert.match(f.said(), /пропадут:\n +наибольший вывод: было 2 000 USDC, станет 1 000 USDC\n +один игрок за 24 часа: .+\n +все игроки за 24 часа: .+\n +Чтобы их сохранить, не подписывай, а запусти: limits maximum=1000 playerDay=1000 casinoDay=1000/);
  await f.later(DAY / 2);
  assert.equal(await f.op('apply'), 'nothing');
  await f.does('cancel');
  assert.equal(await f.view(selector('applyAfter()')), '0x' + pad(0n));
  assert.equal(await f.op('cancel'), 'nothing');
  assert.match(f.said(), /Запланированного изменения нет\.$/);
  assert.equal(await f.op('limits', ['casinoDay=2000']), 'nothing');
  assert.match(f.said(), /Эти лимиты уже действуют\.$/);
  await f.does('limits', ['casinoDay=3000', 'maximum=1500']);
  await f.later(DAY);
  await f.does('apply');
  assert.match(f.said(), /payout\.casinoDailyUnits "3000000000"/);
  assert.match(f.said(), /Действует сразу/);
  assert.equal(await f.view(MODULE_SELECTORS.limits), '0x' + limitsOf({ maximum: 1500n * USD, casinoDay: 3000n * USD }).map(pad).join(''));
});

test('from the trial to the start: the command of the documents, and at most half of the money of the day goes out, without money of the casino', async t => {
  const f = await launched(t, { trial: true, money: 250n }), pays = (amount: bigint) => f.pays(f.keys.payer, amount);
  assert.deepEqual([await pays(20n), await pays(20n), await pays(20n)], [true, true, false], 'no more than 50 USDC a day');
  const command = /safe-operation\.ts ~\/royal-launch\/launch\.json (limits [^\n]+)/.exec(readFileSync('docs/crypto-gateway-mainnet-limits.md', 'utf8'))![1];
  assert.equal(command, 'limits ' + Object.entries(START.module).map(([name, value]) => `${name}=${value}`).join(' '));
  await f.does('limits', command.split(' ').slice(1));
  assert.match(f.said(), new RegExp(`payout\\.casinoDailyUnits "${START.payout.casinoDailyUnits}"`));
  await f.later(DAY);
  await f.does('apply');
  assert.equal(await f.view(MODULE_SELECTORS.limits), '0x' + limitsOf().map(pad).join(''));
  // 210 USDC of deposits: half of them, however it is split. 100 USDC never leave.
  assert.deepEqual([await pays(106n), await pays(50n), await pays(55n), await pays(1n)], [false, true, true, false]);
  await f.later(DAY);
  await f.deposits(895n);
  assert.deepEqual([await pays(501n), await pays(200n), await pays(300n), await pays(1n)], [false, true, true, false], '1 000 USDC in the Safe');
});

test('a paused module: new limits leave it paused, resume takes them along, a pause drops what was scheduled', async t => {
  const f = await launched(t), paused = async () => BigInt(await f.view(MODULE_SELECTORS.paused)) === 1n;
  await f.does('limits', ['maximum=1500']);
  assert.equal(await f.op('pause'), 'sign');
  assert.match(f.said(), /Запланированное изменение лимитов пауза отменит/);
  f.sign();
  assert.equal(await f.op('pause', [], f.keys.deployer), 'done');
  assert.equal(await f.view(selector('applyAfter()')), '0x' + pad(0n));
  await f.does('limits', ['maximum=1200']);
  assert.match(f.said(), /Модуль останется на паузе\. Снять её тем же изменением: команда resume с теми же числами/);
  // The same numbers with the end of the pause are another change.
  assert.equal(await f.op('resume', ['maximum=1200']), 'sign');
  await f.later(DAY);
  await f.does('apply');
  assert.match(f.said(), /Модуль останется на паузе/);
  assert.equal(await paused(), true);
  await f.does('resume', ['casinoDay=1800', 'playerDay=1800']);
  assert.match(f.said(), /все игроки за 24 часа: было 2 000 USDC, станет 1 800 USDC/);
  assert.equal(await f.op('limits', ['maximum=1100']), 'sign');
  assert.match(f.said(), /запланированное раньше, вместе со снятием паузы: отсчёт/);
  await f.later(DAY);
  await f.does('apply');
  assert.equal(await paused(), false);
  assert.equal(await f.view(MODULE_SELECTORS.limits), '0x' + limitsOf({ maximum: 1200n * USD, playerDay: 1800n * USD, casinoDay: 1800n * USD }).map(pad).join(''));
});

test('another payout key: the old one stops at once, the new one pays, and an address that cannot be one is never signed', async t => {
  const f = await launched(t), { keys, plan } = f, next = keyOf(), asked = f.service.asked.length;
  const no = (address: string, error: RegExp) => assert.rejects(f.op('payer', [address]), error, address);
  await no(next.address.toLowerCase(), /с большими и маленькими буквами/);
  await no(at(next).slice(0, -1), /нужен целиком/);
  for (const [address, role] of [['0x' + '0'.repeat(40), 'нулевой адрес'], [plan.at.safe, 'сам Safe'], [plan.at.module, 'сам модуль'], [plan.at.factory, 'фабрика адресов'], [BASE_USDC, 'контракт USDC'],
    [keys.deployer.address, 'разовый ключ'], [keys.gas.address, 'ключ оплаты сбора'], [keys.phone.address, 'владелец Safe'], [TEST_ACCOUNTS[4], 'ключ из тестовой сети']]) {
    await no(checksumAddress(address), new RegExp(`это ${role}: ключом выводов он быть не может`));
  }
  await f.node.preinstall('0x' + '7'.repeat(40), '0xef0100' + '63'.repeat(20));
  await no('0x' + '7'.repeat(40), /контракт, а нужен обычный ключ/);
  assert.equal(await f.op('payer', [at(keys.payer)]), 'nothing');
  assert.equal(f.service.asked.length, asked, 'the services were not even asked');
  // A key of nobody's file is named as such; the reserve key of the file by its name.
  assert.equal(await f.op('payer', [at(next)]), 'sign');
  assert.match(f.said(), /в файле настроек его нет: сверь каждый знак/);
  assert.match(f.said(), /ETH на новом ключе: 0\. Без ETH он не отправит ни одного вывода/);
  assert.equal(await f.pays(), true);
  await f.does('payer', [at(keys.reserve)]);
  assert.match(f.said(), /Станет: 0x.+, запасной ключ выводов из файла настроек/);
  assert.match(f.said(), /На сервере поставь новый ключ в файл сетей \(turnkey\.signWith или payoutSigner\)/);
  assert.equal(await f.pays(), false, 'the old key');
  assert.equal(BigInt(await f.view(MODULE_SELECTORS.payer)), BigInt(keys.reserve.address));
  await f.does('payer', [at(keys.payer)]);
  assert.match(f.said(), /Станет: 0x.+, ключ выводов из файла настроек/);
  assert.equal(await f.pays(), true);
  await f.does('pause');
  await f.does('payer', [at(keys.reserve)]);
  assert.match(f.said(), /Модуль остаётся на паузе\. Снять её: команда resume/);
});

test('another key of the sweeps: the factory obeys it at once and the old one no more, and a pause does not wait for a silent factory', async t => {
  const f = await launched(t), { keys, plan, node } = f, next = keyOf(), asked = f.service.asked.length;
  const no = (address: string, error: RegExp) => assert.rejects(f.op('sweeper', [address]), error, address);
  await no(next.address.toLowerCase(), /Адрес нового ключа оплаты сбора: нужен целиком, с большими и маленькими буквами/);
  for (const [address, role] of [['0x' + '0'.repeat(40), 'нулевой адрес'], [plan.at.safe, 'сам Safe'], [plan.at.factory, 'фабрика адресов'], [keys.deployer.address, 'разовый ключ'],
    [keys.payer.address, 'ключ выводов'], [keys.reserve.address, 'запасной ключ выводов'], [keys.phone.address, 'владелец Safe'], [TEST_ACCOUNTS[4], 'ключ из тестовой сети']]) {
    await no(checksumAddress(address), new RegExp(`это ${role}: ключом оплаты сбора он быть не может`));
  }
  assert.equal(await f.op('sweeper', [at(keys.gas)]), 'nothing');
  assert.equal(f.service.asked.length, asked, 'the services were not even asked');
  const sweeps = async (key: TestKey) => { try { return (await node.simulate(key.address, plan.at.factory, sweepCalldata(['0x' + '1'.repeat(64)], BASE_USDC))).ok; } catch { return false; } };
  assert.deepEqual([await sweeps(keys.gas), await sweeps(next)], [true, false]);
  assert.equal(await f.op('sweeper', [at(next)]), 'sign');
  assert.match(f.said(), /ETH на новом ключе: 0\. Без ETH он ничего не соберёт/);
  assert.match(f.said(), new RegExp(`сверь: получатель ${checksumAddress(plan.at.factory)}, действие setSweeper, адрес ${at(next)}`));
  await f.does('sweeper', [at(next)]);
  assert.match(f.said(), /Смени его и в остальных: этой же командой[^]*новый адрес в gasPayer и новый файл ключа/);
  assert.equal(BigInt(await f.view(SWEEPER_SELECTOR, plan.at.factory)), BigInt(next.address));
  assert.deepEqual([await sweeps(keys.gas), await sweeps(next)], [false, true]);
  assert.equal(await f.pays(), true, 'the payouts go on');
  // The same settings file still finds the contracts, and the new key may not become the payout key.
  assert.equal(await f.op('status'), 'status');
  assert.match(f.said(), new RegExp(`Собирает пополнения: ${at(next)}, его сменили после развёртывания`));
  await assert.rejects(f.run(), new RegExp(`Собирать пополнения может ${at(next)}, а в файле настроек gasPayer ${at(keys.gas)}[^]*поставь новый gasPayer в нём`));
  await assert.rejects(f.op('payer', [at(next)]), /это ключ оплаты сбора: ключом выводов он быть не может/);
  f.fault.answer = (_role, method, params) => method === 'eth_call' && (params[0] as { data?: string }).data === SWEEPER_SELECTOR ? '0x' : undefined;
  await assert.rejects(f.op('sweeper', [at(keys.gas)]), /Фабрика адресов 0x.+ не читается\. Ничего не сделано/);
  assert.equal(await f.op('pause'), 'sign');
  assert.match(f.said(), /Собирает пополнения: фабрика адресов не читается/);
  f.fault.answer = null;
  await f.does('sweeper', [at(keys.gas)]);
  assert.deepEqual([await sweeps(keys.gas), await sweeps(next)], [true, false], 'and back');
  assert.equal(await f.run(), 'done', 'the launch knows its factory again');
});

test('nothing is signed or sent when something does not fit: another file, key or network, no ETH, an operation the module would refuse', async t => {
  const f = await launched(t), { keys } = f, sent = f.sent();
  await assert.rejects(f.op('status', [], undefined, launchSettings(filled(keys, x => { x.module.reserve = '1999'; }))), /нет Safe 0x.+ с модулем 0x.+ нужен тот же файл/);
  await f.op('pause');
  f.sign();
  await assert.rejects(f.op('pause', [], keys.phone), (e: unknown) => e instanceof UsageError && /Файл ключа не от адреса deployer/.test((e as Error).message));
  const call = (match: (tx: { from?: string; to?: string; data?: string }) => boolean, answer: unknown) => {
    f.fault.answer = (_role, method, params) => method === 'eth_call' && match(params[0] as object) ? answer : undefined;
  };
  // The Safe would not take it; the module would not; a provider that fails in the trial is no refusal.
  call(tx => tx.from === keys.deployer.address, '0x');
  await assert.rejects(f.op('pause', [], keys.deployer), /Пробная отправка, Пауза: Safe не принимает эту подпись\. Ничего не отправлено/);
  call(tx => tx.from === f.plan.at.safe, new RpcError('reverted', 3, true));
  await assert.rejects(f.op('pause', [], keys.deployer), /Модуль отказал бы в этой операции\. Подписывать нечего/);
  call(tx => tx.from === f.plan.at.safe, new RpcError('down'));
  await assert.rejects(f.op('pause', [], keys.deployer), /Провайдер не ответил: проба операции/);
  call(tx => tx.data?.startsWith(SAFE_VIEWS.transactionHash) === true, '0x' + '11'.repeat(32));
  await assert.rejects(f.op('pause'), /Хеш транзакции Safe не совпал с расчётным\. Ничего не подписывай/);
  call(tx => tx.data === MODULE_SELECTORS.paused, '0x');
  await assert.rejects(f.op('pause'), /Модуль 0x.+ не читается/);
  call(tx => tx.data === SAFE_VIEWS.owners, '0x');
  await assert.rejects(f.op('pause'), /Safe 0x.+ не читается/);
  const only = (wanted: string, answer: (role: string) => unknown) => { f.fault.answer = (role, method) => method === wanted ? answer(role) : undefined; };
  only('eth_chainId', () => '0x14a34');
  await assert.rejects(f.op('pause'), /номером сети 84532/);
  only('eth_getBalance', () => '0x0');
  assert.equal(await f.op('pause'), 'ready');
  assert.match(f.said(), /на нём 0 ETH, нужно до 0,\d+\. НЕ ХВАТАЕТ, пополни его/);
  await assert.rejects(f.op('pause', [], keys.deployer), /На разовом ключе .+ для паузы нужно до .+ Ничего не подписано/);
  f.fault.answer = null;
  assert.equal(f.sent(), sent);
  // The answer of the send is lost: the same command again finds it done and sends nothing.
  f.fault.dropAnswer = sent + 1;
  await assert.rejects(f.op('pause', [], keys.deployer), /Пауза: провайдер не подтвердил транзакцию 0x[0-9a-f]{64}\. Та же подпись не сработает дважды/);
  assert.equal(await f.op('pause', [], keys.deployer), 'nothing');
  assert.equal(f.sent(), sent + 1);
});

test('the delay is counted on the slower provider, and an operation is called done only once both providers show it', async t => {
  const f = await launched(t), { keys } = f;
  await f.does('limits', ['maximum=1500']);
  for (const bad of [{}, null, { timestamp: 'soon' }, new RpcError('429')]) {
    f.fault.answer = (role, method) => method === 'eth_getBlockByNumber' && role === 'secondary' ? bad : undefined;
    await assert.rejects(f.op('apply'), /Время сети не читается\. Ничего не сделано/);
  }
  const early = '0x' + (f.node.times.get(f.node.head)! + 10).toString(16);
  await f.later(DAY);
  f.fault.answer = (role, method) => method === 'eth_getBlockByNumber' && role === 'secondary' ? { timestamp: early } : undefined;
  assert.equal(await f.op('apply'), 'nothing');
  f.fault.answer = null;
  assert.equal(await f.op('apply'), 'sign');
  assert.equal(f.service.asked.at(-1), safeTransactionHash(8453, f.plan.at.safe, f.plan.at.module, APPLY, 2n));
  f.sign();
  // Both providers go on showing the old limits after the block: the run does not call it done.
  const old = '0x' + limitsOf().map(pad).join('');
  const stale = (data: string, answer: string, role?: string) => {
    f.fault.answer = (r, method, params) => method === 'eth_call' && (params[0] as { data?: string }).data === data && (!role || r === role) ? answer : undefined;
  };
  stale(MODULE_SELECTORS.limits, old);
  await assert.rejects(f.op('apply', [], keys.deployer), /Применение изменения: провайдеры ещё не показывают результат, хотя транзакция уже в блоке/);
  // The same for the others; one provider behind is not both.
  for (const [name, args, view] of [['payer', [at(keys.reserve)], MODULE_SELECTORS.payer], ['limits', ['maximum=1200'], selector('applyAfter()')], ['pause', [], MODULE_SELECTORS.paused]] as const) {
    f.fault.answer = null;
    const seen = await f.view(view);
    assert.equal(await f.op(name, [...args]), 'sign');
    f.sign();
    stale(view, seen);
    await assert.rejects(f.op(name, [...args], keys.deployer), /провайдеры ещё не показывают результат/, name);
  }
  f.fault.answer = null;
  assert.equal(await f.op('payer', [at(keys.payer)]), 'sign');
  f.sign();
  let sent = false;
  f.fault.answer = (role, method, params) => {
    sent ||= method === 'eth_sendRawTransaction';
    return sent && role === 'secondary' && method === 'eth_call' && (params[0] as { data?: string }).data === MODULE_SELECTORS.payer ? '0x' + pad(keys.reserve.address) : undefined;
  };
  await assert.rejects(f.op('payer', [at(keys.payer)], keys.deployer), /Провайдеры по-разному отвечают: чтение контракта/);
});

test('the payout key pauses a moment earlier: the pause is not said to be ours, and what stays scheduled is told', async t => {
  const f = await launched(t), { deployer } = f.keys, nonce = () => f.view(SAFE_VIEWS.nonce, f.plan.at.safe);
  await f.does('limits', ['maximum=1500']);
  assert.equal(await f.op('pause'), 'sign');
  f.sign();
  const was = await nonce();
  f.before(f.payerPauses);
  assert.equal(await f.op('pause', [], deployer), 'done');
  assert.match(f.said(), /Пауза: уже сделано без этой подписи, она не понадобилась\.[^]+Модуль на паузе\. Снять её: команда resume\. Запланированное изменение лимитов остаётся в силе\. Убрать его: команда cancel\.$/);
  assert.equal(await nonce(), was);
  assert.notEqual(BigInt(await f.view(selector('applyAfter()'))), 0n);
  assert.equal(await f.op('pause'), 'nothing');
  assert.match(f.said(), /Модуль уже на паузе\. Запланированное изменение лимитов остаётся в силе/);
  await f.does('cancel');
  // The same signature sent by somebody else is ours: the nonce of the Safe moved.
  await f.does('limits', ['maximum=1500']);
  assert.equal(await f.op('cancel'), 'sign');
  f.sign();
  f.before(() => f.direct(CANCEL, f.plan.at.module));
  assert.equal(await f.op('cancel', [], deployer), 'done');
  assert.match(f.said(), /Отмена изменения: уже сделано другой транзакцией с той же подписью/);
  // A pause of the payout key in between does not hide that the new limits were applied.
  await f.does('resume');
  await f.later(DAY);
  await f.does('apply');
  await f.does('limits', ['maximum=1500']);
  await f.later(DAY);
  assert.equal(await f.op('apply'), 'sign');
  f.sign();
  f.before(f.payerPauses);
  assert.equal(await f.op('apply', [], deployer), 'done');
  assert.equal(await f.view(MODULE_SELECTORS.limits), '0x' + limitsOf({ maximum: 1500n * USD }).map(pad).join(''));
});

test('a plain resume over a scheduled reduction says what is lost and how to keep it', async t => {
  const f = await launched(t);
  await f.does('pause');
  await f.does('limits', ['casinoDay=500', 'playerDay=500', 'maximum=499.5', 'singlePercent=12.25', 'withdrawals=2']);
  assert.equal(await f.op('resume'), 'sign');
  assert.ok(f.said().includes('ВНИМАНИЕ: запланированные раньше лимиты пропадут:\n    наибольший вывод: было 2 000 USDC, станет 499,5 USDC\n'), f.said());
  const kept = /не подписывай, а запусти: resume (.+)/.exec(f.said())![1];
  assert.equal(kept, 'maximum=499.5 playerDay=500 casinoDay=500 withdrawals=2 singlePercent=12.25');
  await f.does('resume', kept.split(' '));
  assert.doesNotMatch(f.said(), /пропадут/);
  // A number nobody had scheduled is new, not lost.
  assert.equal(await f.op('resume', [...kept.split(' '), 'reserve=1000']), 'sign');
  assert.doesNotMatch(f.said(), /пропадут/);
  // Only what is not named again is lost.
  assert.equal(await f.op('resume', ['casinoDay=600', 'playerDay=500', 'maximum=499.5', 'withdrawals=2']), 'sign');
  assert.match(f.said(), /пропадут:\n +все игроки за 24 часа: было 2 000 USDC, станет 500 USDC\n +доля денег Safe на один вывод: было 50%, станет 12,25%\n/);
});

test('a provider that fails for a moment, or does not say the price, does not stop a pause', async t => {
  const f = await launched(t);
  for (const role of ['primary', 'secondary']) {
    for (const method of ['eth_chainId', 'eth_getCode', 'eth_call', 'eth_getStorageAt', 'eth_getBalance', 'eth_getBlockByNumber']) {
      let seen = 0;
      f.fault.answer = (r, m) => r === role && m === method && !seen++ ? new RpcError('429') : undefined;
      assert.equal(await f.op('pause'), 'sign', role + ' ' + method);
    }
  }
  for (const method of ['eth_getBlockByNumber', 'eth_getBalance']) {
    f.fault.answer = (_role, m) => m === method ? new RpcError('429') : undefined;
    assert.equal(await f.op('pause'), 'sign', method);
    assert.match(f.said(), /Сколько на нём ETH, сейчас не узнать: провайдер не ответил/);
  }
  f.fault.answer = (_role, m) => m === 'eth_chainId' ? new RpcError('429') : undefined;
  await assert.rejects(f.op('pause'), /Провайдеры сети не отвечают/);
});

test('what is wrong about the Safe is told loudly and does not stand in the way of a pause', async t => {
  const f = await launched(t), { module, safe } = f.plan.at, second = keyOf(), stranger = '0x' + '8'.repeat(40), delegate = '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b';
  const { direct } = f;
  await f.node.preinstall(f.keys.phone.address, '0xef0100' + delegate.slice(2));
  assert.equal(await f.op('status'), 'status');
  assert.ok(f.said().includes(`ВНИМАНИЕ: к кошельку владельца Safe ${at(f.keys.phone)} подключён «умный аккаунт» (контракт ${checksumAddress(delegate)}). Отключи «Смарт-счет»`), f.said());
  await f.node.preinstall(f.keys.phone.address, '0x6001');
  await f.op('status');
  assert.match(f.said(), /ВНИМАНИЕ: владелец Safe 0x.+ не обычный кошелёк, а контракт/);
  await f.node.preinstall(f.keys.phone.address, '0x');
  await direct(selector('enableModule(address)') + pad(stranger));
  await f.op('status');
  assert.match(f.said(), /включён другой модуль: 0x8{40}\. Он может выводить деньги мимо/);
  assert.doesNotMatch(f.said(), /модуль не включён в Safe|другой обработчик/);
  // With a smart account at the owner, a module of a stranger and another handler of the Safe a pause goes through all the same.
  await direct(selector('setFallbackHandler(address)') + pad(stranger));
  await f.node.preinstall(f.keys.phone.address, '0xef0100' + delegate.slice(2));
  await f.does('pause');
  assert.match(f.said(), /ВНИМАНИЕ: к кошельку владельца[^]+ВНИМАНИЕ: Safe не такой, каким его ставили: другая версия или другой обработчик[^]+ВНИМАНИЕ: в Safe включён другой модуль/);
  await f.node.preinstall(f.keys.phone.address, '0x');
  await f.does('resume');
  await f.later(DAY);
  await f.does('apply');
  await direct(selector('disableModule(address,address)') + pad(stranger) + pad(module));
  await f.node.evm.stateManager.putStorage(A(safe), toBytes(GUARD_SLOTS[1].toString(16).padStart(64, '0')), toBytes(pad(stranger)));
  await f.op('status');
  assert.match(f.said(), /ВНИМАНИЕ: в Safe включён сторож[^]+ВНИМАНИЕ: модуль не включён в Safe: выводы не идут/);
  // A second owner added after the launch, both must sign now: the Safe on chain decides who signs, the file only tells the difference.
  await direct(selector('addOwnerWithThreshold(address,uint256)') + pad(second.address) + pad(2n));
  assert.equal(await f.op('pause', [], f.keys.deployer), 'sign');
  assert.match(f.said(), /ВНИМАНИЕ: владельцы Safe не те, что в файле настроек: .+ подписей нужно 2\. Если их менял не ты/);
  assert.match(f.said(), /Подписей телефона ещё нет \(нужно 2\)/);
  f.sign();
  assert.equal(await f.op('pause', [], f.keys.deployer), 'sign', 'one of two');
  f.sign(second, true);
  assert.equal(await f.op('pause', [], f.keys.deployer), 'done');
  assert.equal(BigInt(await f.view(MODULE_SELECTORS.paused)), 1n);
});

test('the rehearsal does the same on the test network with its own file, and its payout key may be a test key', async t => {
  const f = await launched(t, { rehearsal: true });
  await f.does('pause');
  assert.match(f.said(), /Сеть Base Sepolia/);
  assert.ok(f.files().includes('rehearsal-safe-pause.json'));
  assert.equal(await f.op('payer', [checksumAddress(TEST_ACCOUNTS[4])]), 'sign');
});

test('a rehearsal Safe with the module of the previous version is still found by the same file, and nothing is deployed over it', async t => {
  const f = await launched(t, { rehearsal: true }), { node, plan } = f, { safe } = plan.at, s = f.settings();
  // The Safe of the owner's test network: version 2 with the numbers of the same file, and no code at the address of the newer build.
  const code = LEGACY_MODULE.bytecode + [word(safe), word(s.network.token.contract), word(s.payer), word(BigInt(s.delay)), ...rawLimits(s.limits, s.network).map(v => word(v))].join('');
  const legacy = await node.deploy(code), own = (data: string) => node.mine([{ to: safe, from: safe, data }]);
  await own(selector('enableModule(address)') + pad(legacy));
  await own(selector('disableModule(address,address)') + pad(legacy) + pad(plan.at.module));
  await node.evm.stateManager.putCode(A(plan.at.module), new Uint8Array());
  await node.mine(); node.finalize();
  const sent = f.sent();
  rmSync(join(f.directory, 'rehearsal-networks.json'));
  assert.equal(await f.run(plan.code), 'done');
  assert.equal(f.sent(), sent);
  assert.equal(JSON.parse(readFileSync(join(f.directory, 'rehearsal-networks.json'), 'utf8')).networks[0].payout.safe.module, checksumAddress(legacy));
  assert.equal(await f.op('status'), 'status');
  assert.ok(f.said().includes(checksumAddress(legacy)), f.said());
  await f.does('pause');
  assert.equal(BigInt(await f.view(selector('paused()'), legacy)), 1n);
});

test('an edited rehearsal file does not take the module of the old numbers for its own', async t => {
  const f = await launched(t, { rehearsal: true }), edited = f.settings(file => { file.module.reserve = '250'; });
  await assert.rejects(f.op('status', [], undefined, edited), /нет Safe .* с модулем/);
});

test('the limits as typed: names of the settings file, one number each, nothing else', () => {
  assert.deepEqual(limitChanges(['minimum=1.5', 'casinoDay=3000', 'reserve=0,25', 'withdrawals=2', 'singlePercent=12.5', 'casinoPercent=100']),
    { minimum: 1_500_000n, casinoDay: 3000n * USD, reserve: 250_000n, withdrawals: 2, singleBps: 1250, casinoBps: 10_000 });
  for (const [args, error] of [[['casinoday=1'], /«casinoday=1» не понят/], [['casinoDay'], /не понят/], [['casinoDay', '3000'], /не понят/], [['delayHours=1'], /не понят/], [['toString=1'], /не понят/],
    [['casinoDay='], /Лимит casinoDay: нужно число/], [['casinoDay=3 000'], /нужно число/], [['casinoDay=-1'], /нужно число/], [['casinoDay=1e9'], /нужно число/], [['singlePercent=0.123'], /нужно число/],
    [['maximum=1,500'], /«1,500» можно прочитать двояко\. Тысячи пиши слитно/], [['reserve=2.000'], /двояко/], [['casinoDay=1,500,000'], /двояко/],
    [['withdrawals=0'], /целое число от 1 до 100/], [['withdrawals=101'], /целое число от 1 до 100/], [['withdrawals=1.5'], /целое число/], [['maximum=1', 'maximum=2'], /назван дважды/]] as const) {
    assert.throws(() => limitChanges([...args]), (e: unknown) => e instanceof UsageError && error.test((e as Error).message) || assert.fail(args.join() + ': ' + String(e)));
  }
});

test('limits the module would refuse are refused before the phone is asked', async t => {
  const f = await launched(t), asked = f.service.asked.length;
  for (const [change, error] of [['maximum=3000', /maximum не может быть больше playerDay/], ['minimum=2001', /не больше maximum/], ['casinoDay=1999', /playerDay не может быть больше casinoDay/],
    ['singlePercent=51', /не больше playerPercent/], ['casinoPercent=101', /а тот больше 100/], ['reserve=0', /reserve должен быть больше нуля/]] as const) {
    await assert.rejects(f.op('limits', [change]), (e: unknown) => e instanceof UsageError && error.test((e as Error).message) && /Ничего не подписывай/.test((e as Error).message));
  }
  assert.equal(f.service.asked.length, asked);
});

test('the command: its arguments, and no settings file inside a checkout', () => {
  const ok = operationArguments(['a.json', 'limits', 'casinoDay=1', '--rehearsal', 'maximum=1', '--key', 'k']);
  assert.deepEqual([ok.operation, ok.args, ok.rehearsal, ok.path.endsWith('/a.json'), ok.key!.endsWith('/k')], ['limits', ['casinoDay=1', 'maximum=1'], true, true, true]);
  assert.deepEqual([operationArguments(['a.json', 'resume']).args, operationArguments(['a.json', 'status']).key], [[], undefined]);
  assert.ok(operationArguments(['a.json', 'pause', '--owner-key', 'o', '--rehearsal']).ownerKey!.endsWith('/o'));
  for (const args of [['a.json', 'pause', '--owner-key', 'o'], ['a.json', 'pause', '--rehearsal', '--owner-key'], ['a.json', 'pause', '--key', ''], ['a.json', 'pause', '--rehearsal', '--owner-key', ''], [], ['a.json'], ['a.json', 'stop'], ['a.json', 'pause', 'now'], ['a.json', 'status', 'x'], ['a.json', 'apply', 'x'], ['a.json', 'cancel', 'x'], ['a.json', 'limits'], ['a.json', 'payer'],
    ['a.json', 'payer', 'x', 'y'], ['a.json', 'sweeper'], ['a.json', 'pause', '--key'], ['a.json', 'pause', '--key', '--rehearsal'], ['a.json', 'pause', '--send', 'x'], ['a.json', 'resume', '--force'], ['a.json', 'limits', 'casinoDay=1', '--force'], ['a.json', 'pause', '--key', 'a', '--key', 'b'],
    ['a.json', 'pause', '--rehearsal', '--rehearsal'], ['--rehearsal', 'pause']]) {
    assert.throws(() => operationArguments(args), (e: unknown) => e instanceof UsageError && /^Запуск: safe-operation\.ts/.test((e as Error).message), args.join(' '));
  }
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/crypto-gateway/safe-operation.ts', ...args], { encoding: 'utf8' });
  const inside = run('docs/crypto-gateway-launch.example.json', 'status');
  assert.deepEqual([inside.status, /вне репозитория/.test(inside.stderr)], [2, true], inside.stderr);
});
