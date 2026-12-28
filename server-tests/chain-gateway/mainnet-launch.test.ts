import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvmNode } from '../../scripts/crypto-gateway/evm-node';
import {
  complete, describe, ENABLE_GAS, launch, launchArguments, launchPlan, launchProviders, launchSettings, PLANNED_GAS, plannedGas, TEST_ACCOUNTS, turnkeyPolicy, type Row,
} from '../../scripts/crypto-gateway/mainnet-launch';
import { LAUNCH_NETWORKS, REHEARSAL, REHEARSAL_USDC, REHEARSAL_USDT, REHEARSALS } from '../../scripts/crypto-gateway/launch-networks';
import { compileGatewayContracts } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import { serviceConfig } from '../../scripts/crypto-gateway/join-networks';
import { batchChecksum, safeService, safeServiceUrls, standIn } from '../../scripts/crypto-gateway/safe-transaction';
import { APPLY, pad, safeExecCall, safeExecWith, scheduleCall, selector, setPayerCall, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { GUARD_SLOTS, keccakText, safeRelease, safeTransactionHash, SAFE_VIEWS, SINGLETON_FACTORY, storageCall } from '../../scripts/crypto-gateway/safe-contracts';
import { roomyGas, RpcError, sendAndWait, UsageError } from '../../scripts/crypto-gateway/testnet';
import { checksumAddress, depositAddressForAccount, depositSalt } from '../../server/chain-gateway/address';
import { BASE_USDC, SAFE_NETWORKS, paymentGatewayConfig } from '../../server/chain-gateway/config';
import { MODULE_SELECTORS, readRawSafeLimits, safePayCall, SAFE_SELECTORS } from '../../server/chain-gateway/safe';
import { SWEEPER_SELECTOR, word } from '../../server/chain-gateway/transaction';
import { DESTINATION, send, USD, USDT_STATE, type UsdtNetwork } from './safe-fixture';
import { EXAMPLE, filled, fixture, keyOf, NETWORK_EXAMPLES, newKeys, signHash, type File, type Keys } from './launch-fixture';
import { DEPLOYER } from './evm-node';

/** The test networks of docs/crypto-gateway.md, and where the coin of the rehearsal stands on each: the addresses the owner sees there. */
const CHAIN_IDS: Record<UsdtNetwork, number> = { ethereum: 11155111, optimism: 11155420, bnb: 97, polygon: 80002, arbitrum: 421614, avalanche: 43113 };
const COIN = '0xd987c274894b69e25b412991a7fabc5b4347fba8';
const COINS = { base: REHEARSAL_USDC, ethereum: '0x220ec59dade6f8cb98f03fdbb50202960a62668e', optimism: COIN, bnb: '0xdede7e42028b32709f52c8e983941d61ed85cfcf', polygon: COIN, arbitrum: COIN, avalanche: COIN };

const refused = (edit: (file: File) => void, error: RegExp, keys = newKeys()) =>
  assert.throws(() => launchSettings(filled(keys, edit)), (e: unknown) => e instanceof UsageError && error.test((e as Error).message) || assert.fail(String(e)));

test('the example of the documents: refused while a place is empty, accepted filled in, with the numbers of the owner in the contracts', () => {
  assert.throws(() => launchSettings(EXAMPLE), /ещё не заполнено deployer, safe\.owners\[0\], gateway\.gasPayer, .*gateway\.signingServer\.url\.$/);
  // The numbers of the trial, as the owner approved them: 50 USDC a day at worst, payouts from 1 to 20 USDC, 100 USDC never leave.
  const keys = newKeys(), trial = launchSettings(filled(keys, undefined, true));
  assert.deepEqual([trial.limits, trial.delay], [{ minimum: USD, maximum: 50n * USD, playerDay: 50n * USD, casinoDay: 50n * USD, reserve: 100n * USD, withdrawals: 1,
    singleBps: 5000, playerBps: 5000, casinoBps: 5000 }, 86_400]);
  const cashier = (JSON.parse(EXAMPLE) as File).gateway.networks[0].payout;
  assert.deepEqual([cashier.minUnits, cashier.maxUnits, cashier.playerDailyUnits, cashier.casinoDailyUnits], ['1000000', '20000000', '20000000', '50000000']);
  // The numbers of the start.
  const s = launchSettings(filled(keys));
  assert.deepEqual(s.limits, { minimum: USD, maximum: 2000n * USD, playerDay: 2000n * USD, casinoDay: 2000n * USD, reserve: 100n * USD, withdrawals: 1,
    singleBps: 5000, playerBps: 5000, casinoBps: 5000 });
  assert.deepEqual([s.delay, s.payer, s.payerIs, s.reserve, s.gasPayer], [86_400, keys.payer.address, 'turnkey', keys.reserve.address, keys.gas.address]);
  // The reserve server pays instead of Turnkey: it is then the payer of the module.
  const reserve = launchSettings(filled(keys, f => { f.gateway.payoutSigner = 'server'; }));
  assert.deepEqual([reserve.payer, reserve.payerIs, reserve.reserve], [keys.reserve.address, 'server', keys.payer.address]);
  // Without a reserve server yet: its two places are left out, the contracts stay the same.
  const alone = launchSettings(filled(keys, f => { delete f.gateway.signingServer; delete f.gateway.payoutSigner; }));
  assert.deepEqual([alone.payer, alone.reserve, launchPlan(alone).at], [keys.payer.address, null, launchPlan(s).at]);
  assert.ok(describe(alone, launchPlan(alone)).includes('  Запасной ключ выводов: не указан'));
});

test('a settings file that would cost money is refused before the chain is asked', () => {
  const keys = newKeys(), at = (k: keyof Keys) => checksumAddress(keys[k].address);
  // The owner of the Safe: the money belongs to this address for good.
  refused(f => { f.safe.owners = [keys.phone.address]; }, /safe\.owners\[0\]: адрес нужен с большими и маленькими буквами/, keys);
  refused(f => { const a = at('phone'), i = [...a].findIndex((c, n) => n > 1 && /[a-f]/i.test(c)); f.safe.owners = [a.slice(0, i) + (a[i] === a[i].toUpperCase() ? a[i].toLowerCase() : a[i].toUpperCase()) + a.slice(i + 1)]; },
    /safe\.owners\[0\]: это не адрес или в нём опечатка/, keys);
  refused(f => { f.safe.owners = ['0x' + '0'.repeat(40)]; }, /safe\.owners\[0\]/, keys);
  refused(f => { f.safe.owners = []; }, /safe\.owners: нужен список/, keys);
  refused(f => { f.safe.threshold = 2; }, /safe\.threshold: нужно целое число от 1 до 1/, keys);
  // One key in two roles.
  for (const [edit, names] of [
    [(f: File) => { f.deployer = at('phone'); }, /владелец Safe 1 и deployer это один адрес/], [(f: File) => { f.gateway.gasPayer = at('phone'); }, /владелец Safe 1 и gasPayer/],
    [(f: File) => { f.gateway.turnkey!.signWith = at('phone'); }, /владелец Safe 1 и ключ выводов/], [(f: File) => { f.gateway.signingServer!.address = at('phone'); }, /владелец Safe 1 и запасной ключ/],
    [(f: File) => { f.gateway.turnkey!.signWith = at('deployer'); }, /deployer и ключ выводов/], [(f: File) => { f.gateway.turnkey!.signWith = at('gas'); }, /gasPayer и ключ выводов/],
    [(f: File) => { f.safe.owners.push(at('phone')); }, /владелец Safe 1 и владелец Safe 2/],
  ] as const) refused(edit, names, keys);
  // Keys of the test networks: every one of them, in every role.
  for (const a of TEST_ACCOUNTS) refused(f => { f.gateway.turnkey!.signWith = checksumAddress(a); }, /это ключ из тестовой сети/, keys);
  refused(f => { f.safe.owners = [checksumAddress(TEST_ACCOUNTS[3])]; }, /владелец Safe 1 .* это ключ из тестовой сети/, keys);
  // The limits of the module, by the rules of its constructor.
  for (const [change, error] of [
    [{ minimum: '0' }, /minimum должен быть больше нуля/], [{ minimum: '3000' }, /не больше maximum/], [{ maximum: '3000' }, /maximum не может быть больше playerDay/],
    [{ playerDay: '3000' }, /playerDay не может быть больше casinoDay/], [{ reserve: '0' }, /reserve должен быть больше нуля/], [{ singlePercent: '0' }, /singlePercent должен быть больше нуля/],
    [{ singlePercent: '51' }, /не больше playerPercent/], [{ playerPercent: '51' }, /playerPercent не может быть больше casinoPercent/], [{ casinoPercent: '101' }, /а тот больше 100/],
    [{ maximum: 2000 }, /module\.maximum: нужно число в кавычках/], [{ maximum: '2 000' }, /module\.maximum/], [{ maximum: '2000,5' }, /module\.maximum/], [{ withdrawals: 0 }, /module\.withdrawals/],
    [{ delayHours: 0 }, /module\.delayHours: нужно целое число от 1 до 720/], [{ delayHours: 1.5 }, /module\.delayHours/], [{ spare: '1' }, /раздел module: лишнее spare/],
  ] as const) refused(f => { Object.assign(f.module, change); }, error, keys);
  refused(f => { delete f.module.reserve; }, /раздел module: нет reserve/, keys);
  // The cashier and the module must tell the same story.
  const payout = (change: object) => (f: File) => { Object.assign(f.gateway.networks[0].payout, change); };
  refused(payout({ casinoDailyUnits: '20000000000' }), /всем игрокам за сутки в кассе 20 000 USDC, в модуле 2 000 USDC/, keys);
  refused(payout({ casinoDailyUnits: '1000000000' }), /в кассе 1 000 USDC, в модуле 2 000 USDC/, keys);
  refused(f => { Object.assign(f.module, { maximum: '400' }); }, /касса выводит до 500 USDC, модуль до 400 USDC/, keys);
  refused(f => { Object.assign(f.module, { maximum: '400', playerDay: '400' }); payout({ maxUnits: '400000000' })(f); }, /игроку за сутки в кассе 500 USDC, в модуле 400 USDC/, keys);
  refused(f => { f.module.minimum = '60'; }, /касса выводит от 50 USDC, модуль от 60 USDC/, keys);
  refused(f => { f.gateway.playerDailyWithdrawals = 2; }, /выводов игрока за сутки в кассе 2, в модуле 1/, keys);
  // What the payment service itself refuses on Base.
  refused(payout({ risk: 'testnet-skip' }), /не принял платёжный сервис: Invalid payout\.risk/, keys);
  refused(payout({ autoApproveUnits: '1000000' }), /autoApproveUnits must be "0"/, keys);
  refused(f => { f.gateway.networks[0].tokens[0].contract = '0x' + 'c'.repeat(40); }, /Only the approved coin of a production network/, keys);
  refused(f => { delete f.gateway.turnkey; delete f.gateway.signingServer; delete f.gateway.payoutSigner; }, /нужен turnkey или signingServer/, keys);
  // The four places the script fills, and the network.
  refused(f => { f.gateway.networks[0].factory = '0x' + 'f'.repeat(40); f.gateway.networks[0].payout.safe = {}; }, /убери factory, payout\.safe/, keys);
  refused(f => { f.gateway.networks[0].sweep.treasury = '0x' + 'f'.repeat(40); f.gateway.networks[0].payout.treasury = '0x' + 'f'.repeat(40); }, /убери sweep\.treasury, payout\.treasury/, keys);
  refused(f => { f.gateway.networks[0].chainId = 1; }, /у сети base номер 8453, а в файле 1\.$/, keys);
  refused(f => { f.gateway.networks[0].id = 'tron'; }, /сеть должна быть одной из base, ethereum, optimism, bnb, polygon, arbitrum, avalanche\.$/, keys);
  refused(f => { f.gateway.networks.push(f.gateway.networks[0]); }, /ровно одна сеть/, keys);
  refused(f => { delete (f.gateway as Record<string, unknown>).gasPayer; }, /gasPayer is required when a network has sweep settings/, keys);
  refused(f => { delete (f.gateway.networks[0] as Record<string, unknown>).sweep; }, /нужны разделы sweep и payout/, keys);
  assert.throws(() => launchSettings('{'), /не читается как JSON/);
});

test('from the look to the settings: nothing is sent without the code, three contracts, the phone enables the module, then the settings are written', async t => {
  const f = await fixture(t), { at } = f.plan;
  assert.equal(await f.run(), 'deploy');
  assert.deepEqual([f.node.sent.length, f.signers.loaded, f.files()], [0, 0, []], 'a look sends nothing, opens no key and writes nothing');
  for (const line of ['Один вывод: от 1 USDC до 2 000 USDC, не больше 50% денег Safe', 'Если ключ выводов украдут, за 24 часа из этого Safe уйдёт не больше 2 000 USDC',
    `Модуль вывода: ${checksumAddress(at.module)}, ещё нет`, 'Код этого файла: ' + f.plan.code]) assert.ok(f.said().includes(line), line + '\n' + f.said());

  assert.equal(await f.run(f.plan.code), 'enable');
  assert.equal(f.node.sent.length, 3);
  assert.deepEqual(f.files(), ['base-enable-module.json'], 'no settings before the phone has signed');
  assert.match(f.said(), /До этого деньги на Safe не отправляй/);
  // The gas of the look covers what was really used, with the fifth the sender adds.
  for (const [i, name] of (['safe', 'module', 'factory'] as const).entries()) {
    const used = BigInt([...f.node.receipts.values()].slice(-3)[i].gasUsed as string);
    assert.ok(used * 6n / 5n + 10_000n <= PLANNED_GAS[name], `${name}: ${used}`);
  }
  // The deployer holds no right: not in the Safe, not in the module, not in the factory.
  assert.equal(BigInt((await f.node.simulate(DEPLOYER, at.safe, selector('isOwner(address)') + pad(f.keys.deployer.address))).value), 0n);
  assert.equal(await f.run(), 'enable', 'looking again only says what is left');
  assert.equal(f.node.sent.length, 3);

  // The file for the phone is exactly the call that enables this module.
  const batch = JSON.parse(readFileSync(join(f.directory, 'base-enable-module.json'), 'utf8')) as { chainId: string; meta: Record<string, unknown>; transactions: { to: string; value: string; data: string }[] };
  assert.equal(batch.meta.checksum, batchChecksum(batch), 'the site of Safe would call the file modified');
  assert.deepEqual([batch.chainId, batch.transactions.length, batch.transactions[0].to, batch.transactions[0].value], ['8453', 1, checksumAddress(at.safe), '0']);
  assert.ok(await f.phone(batch.transactions[0].to, batch.transactions[0].data));
  f.fault.final = false;
  assert.equal(await f.run(), 'final-block');
  assert.deepEqual(f.files(), ['base-enable-module.json'], 'a block that may still be replaced writes no settings');
  f.fault.final = true;
  assert.equal(await f.run(), 'done');

  // The written file starts the payment service on production, with this Safe, module and factory, and the payout switch closed.
  const text = readFileSync(join(f.directory, 'base-networks.json'), 'utf8');
  const config = paymentGatewayConfig({ NODE_ENV: 'production', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'f', CHAIN_GATEWAY_RPC_BASE_PRIMARY: 'https://one.invalid',
    CHAIN_GATEWAY_RPC_BASE_SECONDARY: 'https://two.invalid' }, () => text);
  const [n] = config.networks;
  assert.deepEqual([n.factory, n.sweep?.treasury, n.payout?.treasury, n.payout?.safe, n.payoutError, config.mainnetPayouts], [at.factory, at.safe, at.safe, { module: at.module, delay: 86_400 }, undefined, false]);
  assert.equal(n.tokens[0].contract, BASE_USDC);
  // The policy the owner pastes into Turnkey is the one of the documents, with this network, module and key.
  const documented = /eth\.tx\.chain_id == 84532 .*/.exec(readFileSync(new URL('../../docs/crypto-gateway.md', import.meta.url), 'utf8'))![0];
  assert.equal(turnkeyPolicy(8453, at.module, f.keys.payer.address), documented.replace('84532', '8453').replaceAll('<адрес модуля>', at.module)
    .replace('<адрес ключа выводов>', f.keys.payer.address));
  assert.ok(f.said().includes('eth.tx.chain_id == 8453'));
  assert.equal(await f.run(), 'done', 'the same file again is no conflict');
  writeFileSync(join(f.directory, 'base-networks.json'), text.replace('"batchUsd": 10', '"batchUsd": 50'));
  await assert.rejects(f.run(), /уже есть, и в нём другие настройки/);
  assert.equal(await f.run(f.plan.code).catch(() => 'kept'), 'kept');
  assert.equal(f.node.sent.length, 4, 'nothing is deployed twice (three contracts and the phone)');
});

test('what was launched works: a deposit is swept to the Safe by the gas payer alone, the payout key pays a player, over the limit it does not', async t => {
  const f = await fixture(t), { at } = f.plan, { node, keys } = f;
  await f.run(f.plan.code);
  assert.ok(await f.phone(at.safe, f.plan.enable));
  const minter = '0x' + (await node.simulate(DEPLOYER, node.usdc, selector('masterMinter()'))).value.slice(-40);
  await node.mine([{ to: node.usdc, from: minter, data: selector('configureMinter(address,uint256)') + pad(DEPLOYER) + pad(10n ** 15n) }]);
  const mint = (to: string, units: bigint) => node.mine([{ to: node.usdc, data: selector('mint(address,uint256)') + pad(to) + pad(units) }]);
  const coins = async (a: string) => BigInt((await node.simulate(DEPLOYER, node.usdc, selector('balanceOf(address)') + pad(a))).value);
  const player = '33333333-3333-4333-8333-333333333333';
  await mint(depositAddressForAccount(at.factory, player), 10_000n * USD);
  const sweep = selector('sweep(bytes32[],address)') + pad(64n) + pad(node.usdc) + pad(1n) + depositSalt(player).replace(/^0x/, '');
  assert.equal(await send(node, keys.phone, at.factory, sweep), false);
  assert.equal(await send(node, keys.gas, at.factory, sweep), true);
  assert.equal(await coins(at.safe), 10_000n * USD);
  const pay = (id: string, amount: bigint) => safePayCall(id, player + id, DESTINATION, amount, BigInt(node.times.get(node.head)! + 900));
  assert.equal(await send(node, keys.payer, at.module, pay('1', 2001n * USD)), false);
  assert.equal(await send(node, keys.payer, at.module, pay('2', 500n * USD)), true);
  assert.equal(await send(node, keys.deployer, at.module, pay('3', 50n * USD)), false, 'the one-time key pays nobody');
  assert.equal(await coins(DESTINATION), 500n * USD);
});

test('a cut run goes on without a second deployment; a lost answer, a fee spike and an empty wallet stop it before anything is paid twice', async t => {
  const f = await fixture(t);
  f.fault.dropAnswer = 1;
  await assert.rejects(f.run(f.plan.code), /Safe: провайдер не подтвердил транзакцию 0x[0-9a-f]{64}\. Второй раз тот же контракт развернуть нельзя/);
  assert.equal(f.node.sent.length, 1);
  f.node.baseFee = 600_000_000n; // 1.2 gwei with the doubling: above the ceiling
  await assert.rejects(f.run(f.plan.code), /слишком дорогой газ .*предел 1 gwei и 0,004 ETH/);
  assert.equal(f.node.sent.length, 1);
  f.node.baseFee = 5_000_000n;
  f.fault.dropAnswer = 2;
  await assert.rejects(f.run(f.plan.code), /Модуль вывода: провайдер не подтвердил/);
  assert.equal(await f.run(f.plan.code), 'enable');
  assert.equal(f.node.sent.length, 3);
  assert.equal(await f.run(f.plan.code), 'enable');
  assert.match(f.said(), /Осталось включить модуль: телефон только подписывает, отправит этот скрипт/);
  assert.equal(f.node.sent.length, 3);

  const poor = await fixture(t, { deployerEth: 1000n });
  assert.equal(await poor.run(), 'deploy');
  assert.match(poor.said(), /НЕ ХВАТАЕТ, пополни его/);
  await assert.rejects(poor.run(poor.plan.code), /На разовом ключе .* Пополни его и запусти снова/);
  assert.equal(poor.node.sent.length, 0);
});

test('the phone only signs: the script finds its signature in the services of Safe, checks it and sends it with the one-time key', async t => {
  const f = await fixture(t), { at } = f.plan;
  assert.equal(await f.run(f.plan.code), 'enable');
  const hash = safeTransactionHash(8453, at.safe, at.safe, f.plan.enable, 0n);
  assert.deepEqual(f.service.asked, [hash]);
  assert.match(f.said(), /Осталось включить модуль: телефон только подписывает, отправит этот скрипт\./);
  assert.match(f.said(), /выбери «Sign» вместо «Execute»\. Подтверди подпись на телефоне, комиссии там быть не должно\.\n +Кнопку Execute не нажимай, и после подписи тоже/);
  assert.ok(f.said().includes(`с --send ${f.plan.code} --key <файл разового ключа>: скрипт найдёт подпись в службе Safe`), f.said());
  // What the services hold is never trusted: a signature of another key or of another hash, a broken or a prevalidated one is left out.
  const other = safeTransactionHash(8453, at.safe, at.safe, f.plan.enable, 1n);
  f.service.signatures = [signHash(f.keys.payer, hash), signHash(f.keys.phone, other), '0x1234', '0x' + pad(f.keys.phone.address) + word(0n) + '01', 'not hex'];
  assert.equal(await f.run(f.plan.code), 'enable');
  assert.equal(f.node.sent.length, 3);
  assert.match(f.said(), /телефон только подписывает/);
  // The phone signs: a look finds the signature and sends nothing.
  f.service.signatures.push(signHash(f.keys.phone, hash));
  assert.equal(await f.run(), 'enable');
  assert.ok(f.said().includes(`Подпись телефона для включения модуля ${checksumAddress(at.module)} найдена и проверена: хеш транзакции Safe ${hash}.`), f.said());
  assert.match(f.said(), /Ничего не отправлено\. Запусти эту же команду с --send/);
  const need = /Разовый ключ развёртывания: .+, на включение модуля нужно до ([0-9,]+)/.exec(f.said())![1], [whole, fraction] = need.split(',');
  assert.equal(f.node.sent.length, 3);
  // With the code the one-time key sends it, within the gas the look counted; the phone sends nothing.
  assert.equal(await f.run(f.plan.code), 'done');
  assert.equal(f.node.sent.length, 4);
  const receipt = f.node.receipts.get(f.node.sent[3])!;
  assert.deepEqual([String(receipt.from).toLowerCase(), String(receipt.to).toLowerCase()], [f.keys.deployer.address.toLowerCase(), at.safe]);
  assert.ok(BigInt(receipt.gasUsed as string) * 6n / 5n + 10_000n <= ENABLE_GAS, String(receipt.gasUsed));
  const paid = BigInt(receipt.gasUsed as string) * BigInt(receipt.effectiveGasPrice as string) + BigInt(receipt.l1Fee as string);
  assert.ok(paid > 0n && paid <= BigInt(whole + fraction.padEnd(18, '0')), `the look counted ${need} ETH, the enabling cost ${paid} wei`);
  assert.equal(BigInt(await f.node.rpc('eth_getTransactionCount', [f.keys.phone.address, 'latest']) as string), 0n);
  assert.deepEqual(f.files(), ['base-enable-module.json', 'base-networks.json']);
  assert.equal(await f.run(f.plan.code), 'done');
  assert.match(f.said(), /Всё уже развёрнуто, модуль включён, отправлять нечего/);
  assert.equal(f.node.sent.length, 4);
});

test('the enabling is tried before it is signed, only by the one-time key, and a lost answer is not sent again', async t => {
  const f = await fixture(t), { at } = f.plan;
  await f.run(f.plan.code);
  f.service.signatures = [signHash(f.keys.phone, f.service.asked[0])];
  // A Safe that would not take the signature: nothing is signed.
  f.fault.answer = (_r, method, params) => method === 'eth_call' && (params[0] as { to?: string }).to === at.safe
    && (params[0] as { from?: string }).from === f.keys.deployer.address ? '0x' : undefined;
  await assert.rejects(f.run(f.plan.code), /Пробная отправка, Включение модуля: Safe не принимает эту подпись\. Ничего не отправлено\./);
  f.fault.answer = null;
  await assert.rejects(f.run(f.plan.code, f.settings(), f.keys.phone), /Файл ключа не от адреса deployer/);
  // A one-time key without the ETH for it.
  f.fault.answer = (_r, method, params) => method === 'eth_getBalance' && String(params[0]).toLowerCase() === f.keys.deployer.address.toLowerCase() ? '0x0' : undefined;
  await assert.rejects(f.run(f.plan.code), /На разовом ключе .+ для включения модуля нужно до .+ Пополни его и запусти снова\. Ничего не подписано\./);
  f.fault.answer = null;
  assert.equal(f.node.sent.length, 3);
  // The answer of the send is lost: the run stops; the next one finds the module enabled and sends nothing.
  f.fault.dropAnswer = 4;
  await assert.rejects(f.run(f.plan.code), /Включение модуля: провайдер не подтвердил транзакцию 0x[0-9a-f]{64}\. Та же подпись не сработает дважды/);
  assert.equal(await f.run(f.plan.code), 'done');
  assert.equal(f.node.sent.length, 4);
});

test('a refused enabling stops the launch; the same signature sent by somebody else first goes on; a module the providers do not show yet waits', async t => {
  const refusedAt = async (how: 'theirs' | 'refused' | 'unseen') => {
    const f = await fixture(t), { at } = f.plan;
    await f.run(f.plan.code);
    const signature = signHash(f.keys.phone, f.service.asked[0]);
    f.service.signatures = [signature];
    const enabledView = SAFE_SELECTORS.isModuleEnabled + pad(at.module);
    const { rpc } = f.node;
    f.node.rpc = async function (this: EvmNode, method: string, params: unknown[], lag?: bigint) {
      if (method === 'eth_sendRawTransaction' && this.sent.length === 3) {
        if (how === 'theirs') await this.mine([{ to: at.safe, data: safeExecWith(at.safe, f.plan.enable, signature) }]);
        const hash = await rpc.call(this, method, params, lag);
        await this.mine();
        if (how === 'refused') this.receipts.get(String(hash))!.status = '0x0';
        return hash;
      }
      if (how !== 'theirs' && method === 'eth_call' && (params[0] as { data?: string }).data === enabledView) return '0x' + pad(0n);
      return rpc.call(this, method, params, lag);
    } as typeof f.node.rpc;
    return f;
  };
  const theirs = await refusedAt('theirs');
  assert.equal(await theirs.run(theirs.plan.code), 'done');
  assert.match(theirs.said(), /Включение модуля: уже сделано другой транзакцией с той же подписью/);
  const refused = await refusedAt('refused');
  await assert.rejects(refused.run(refused.plan.code), /Включение модуля: сеть отклонила транзакцию 0x[0-9a-f]{64}, она ничего не изменила\. Не запускай отправку снова/);
  const unseen = await refusedAt('unseen');
  await assert.rejects(unseen.run(unseen.plan.code), /Включение модуля: провайдеры ещё не показывают результат, хотя транзакция уже в блоке/);
  assert.equal(unseen.node.sent.length, 4);
});

test('two owners sign on the site: their signatures go in the order the Safe wants, each owner counts once, one is not enough', async t => {
  const second = keyOf();
  const f = await fixture(t, { edit: x => { x.safe.owners.push(checksumAddress(second.address)); x.safe.threshold = 2; } });
  await f.run(f.plan.code);
  const hash = f.service.asked[0], [low, high] = [f.keys.phone, second].sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
  f.service.signatures = [signHash(high, hash, true), signHash(high, hash, true)];
  assert.equal(await f.run(f.plan.code), 'enable');
  assert.equal(f.node.sent.length, 3);
  // The higher address first and in the eth_sign form, the lower one in EIP-712: the Safe takes them only sorted.
  f.service.signatures.push(signHash(low, hash));
  assert.equal(await f.run(f.plan.code), 'done');
  assert.equal(f.node.sent.length, 4);
});

test('the services of Safe: the queue, then the Transaction Service; only signatures are taken from them, and none answering stops the run', async () => {
  const hash = '0x' + 'ab'.repeat(32), urls = safeServiceUrls(LAUNCH_NETWORKS.base, hash);
  assert.deepEqual(urls, [`https://api.safe.global/queue/api/v1/multisig-transactions/${hash}`, `https://api.safe.global/tx-service/base/api/v1/multisig-transactions/${hash}/`]);
  assert.match(safeServiceUrls(REHEARSAL, hash)[1], /\/tx-service\/basesep\//);
  const asked: string[] = [];
  const answers = (list: (Response | Error)[]) => {
    asked.length = 0;
    return safeService(LAUNCH_NETWORKS.base, (async (url: string) => { asked.push(url); const a = list.shift()!; if (a instanceof Error) throw a; return a; }) as unknown as typeof fetch);
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  assert.deepEqual(await answers([json({}, 404), json({ confirmations: [{ owner: 'x', signature: '0x01' }, { signature: 5 }, null] })])(hash), ['0x01']);
  assert.deepEqual(asked, urls);
  assert.deepEqual(await answers([json({ confirmations: [{ signature: '0x01' }] }), json({ confirmations: [{ signature: '0x02' }] })])(hash), ['0x01', '0x02']);
  assert.deepEqual(await answers([json({}, 404), json({}, 404)])(hash), [], 'a transaction they do not know');
  // A service that failed may hold the signature: the owner runs again rather than signs again. One that holds it is enough.
  await assert.rejects(answers([json({ confirmations: [{ signature: '0x01' }] }, 503), json({}, 404)])(hash), /Служба Safe не ответила/);
  await assert.rejects(answers([json({}, 404), new Error('offline')])(hash), /Служба Safe не ответила/);
  await assert.rejects(answers([json({}, 404), json({ confirmations: 'no' })])(hash), /Служба Safe не ответила/, 'an answer without a list');
  assert.deepEqual(await answers([new Error('offline'), json({ confirmations: [{ signature: '0x02' }] })])(hash), ['0x02']);
  await assert.rejects(answers([json({}, 429), new Error('offline')])(hash), /Служба Safe просит подождать/);
  await assert.rejects(answers([new Error('offline'), json({ confirmations: 'no' })])(hash), /Служба Safe не ответила/);
  await assert.rejects(answers([json({}, 500), new Response('<html>', { status: 200 })])(hash), /Служба Safe не ответила/);
});

test('the checksum of the file for the Transaction Builder: sorted keys, the name does not count, everything else does', () => {
  const batch = { version: '1.0', chainId: '84532', createdAt: 1, meta: { name: 'a', description: 'd' }, transactions: [{ to: '0x1', value: '0', contractMethod: null }] };
  // The text the site hashes, written out by hand after its open code (apps/tx-builder/src/lib/checksum.ts).
  const text = '{["chainId","createdAt","meta","transactions","version"]"84532",1,{["description","name"]"d",null,},'
    + '[{["contractMethod","to","value"]null,"0x1","0",}],"1.0",}';
  assert.equal(batchChecksum(batch), keccakText(text));
  assert.equal(batchChecksum({ ...batch, meta: { ...batch.meta, name: 'b', checksum: '0x2' } }), batchChecksum(batch));
  assert.notEqual(batchChecksum({ ...batch, transactions: [{ ...batch.transactions[0], to: '0x2' }] }), batchChecksum(batch));
});

test('a refused transaction stops the launch instead of paying again; the same contract from somebody else goes on', async t => {
  const refusedAt = async (theirs: boolean) => {
    const f = await fixture(t), step = f.plan.steps[0];
    // Between the simulation and our block the same Safe appears (theirs), or the chain refuses for another reason.
    const { rpc } = f.node;
    f.node.rpc = async function (this: EvmNode, method: string, params: unknown[], lag?: bigint) {
      if (method === 'eth_sendRawTransaction' && this.sent.length === 0) {
        if (theirs) await this.mine([{ to: step.to, data: step.data }]);
        const hash = await rpc.call(this, method, params, lag);
        await this.mine();
        const receipt = this.receipts.get(String(hash))!;
        if (!theirs) receipt.status = '0x0';
        return hash;
      }
      if (!theirs && method === 'eth_getCode' && params[0] === step.address) return '0x';
      return rpc.call(this, method, params, lag);
    } as typeof f.node.rpc;
    return f;
  };
  const f = await refusedAt(true);
  assert.equal(await f.run(f.plan.code), 'enable');
  assert.match(f.said(), /Safe: уже развёрнут другой такой же транзакцией/);
  const g = await refusedAt(false);
  await assert.rejects(g.run(g.plan.code), /Safe: сеть отклонила транзакцию 0x[0-9a-f]{64}, контракт не появился\. Не запускай отправку снова/);
  assert.equal(g.node.sent.length, 1);
});

test('the numbers in words: thousands are grouped before the comma only, and the ETH of the look is enough for the run', async t => {
  const s = launchSettings(filled(newKeys(), x => { Object.assign(x.module, { minimum: '1.234567', reserve: '1234567.1234' }); }));
  const words = describe(s, launchPlan(s)).join('\n');
  assert.match(words, /Один вывод: от 1,234567 USDC до 2 000 USDC/);
  assert.match(words, /Всегда остаётся в Safe: 1 234 567,1234 USDC/);
  const look = await fixture(t);
  await look.run();
  const need = /нужно до ([0-9,]+)/.exec(look.said())![1], [whole, fraction] = need.split(',');
  const exact = await fixture(t, { deployerEth: BigInt(whole + fraction.padEnd(18, '0')) });
  assert.equal(await exact.run(exact.plan.code), 'enable', 'exactly the printed sum pays for all three contracts');
  exact.service.signatures = [signHash(exact.keys.phone, exact.service.asked[0])];
  assert.equal(await exact.run(exact.plan.code), 'done', 'and for the enabling of the module');
});

test('the code binds the run to the file the owner read: other numbers, another file or another key send nothing', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run('00000000'), /Код 00000000 не от этого файла/);
  for (const edit of [(x: File) => { x.module.reserve = '3000'; }, (x: File) => { x.gateway.networks[0].payout.minUnits = '40000000'; }, (x: File) => { x.gateway.gasPayer = checksumAddress('0x' + '9'.repeat(40)); }]) {
    await assert.rejects(f.run(f.plan.code, f.settings(edit)), /не от этого файла/);
  }
  await assert.rejects(f.run(f.plan.code, f.settings(), f.keys.phone), /Файл ключа не от адреса deployer/);
  assert.equal(f.node.sent.length, 0);
});

test('the chain is not what it should be: another number, providers that differ, other contracts, a contract instead of a key', async t => {
  const f = await fixture(t), { at } = f.plan, { phone, payer } = f.keys;
  const wrong = async (answer: typeof f.fault.answer, error: RegExp) => {
    f.fault.answer = answer;
    await assert.rejects(f.run(f.plan.code), error);
    assert.equal(f.node.sent.length, 0);
  };
  const code = (address: string, value: string, role?: string) => (r: string, method: string, params: unknown[]) =>
    method === 'eth_getCode' && params[0] === address && (!role || r === role) ? value : undefined;
  await wrong((_r, method) => method === 'eth_chainId' ? '0x14a34' : undefined, /отвечает номером сети 84532 и 84532 вместо 8453/);
  await wrong((r, method) => method === 'eth_chainId' && r === 'secondary' ? '0x1' : undefined, /отвечает номером сети 8453 и 1/);
  await wrong((_r, method) => method === 'eth_chainId' ? new RpcError('down') : undefined, /Провайдеры сети не отвечают/);
  await wrong(code(at.safe, '0x01', 'primary'), /Провайдеры по-разному отвечают: код по адресу/);
  // A node that keeps the latest blocks alone is told before a contract is paid for: the settings come from the finalized block.
  const blind = (role?: string) => (r: string, _m: string, params: unknown[]) => params.at(-1) === 'finalized' && (!role || r === role) ? new RpcError('historical state is not available') : undefined;
  await wrong(blind('secondary'), /Второй узел не отвечает про окончательный блок .* другой узел: CHAIN_GATEWAY_RPC_BASE_SECONDARY\.$/);
  await wrong(blind('primary'), /Первый узел не отвечает .* CHAIN_GATEWAY_RPC_BASE_PRIMARY\.$/);
  await wrong(blind(), /Оба узла не отвечают .* CHAIN_GATEWAY_RPC_BASE_PRIMARY и CHAIN_GATEWAY_RPC_BASE_SECONDARY\.$/);
  await wrong(code(at.module, '0x60'), /стоит не Модуль вывода из этого файла/);
  await wrong(code(at.factory, '0x60'), /стоит не Фабрика адресов из этого файла/);
  await wrong(code(at.safe, '0x60'), /стоит не Safe из этого файла/);
  await wrong(code(safeRelease().singleton.address, '0x60'), /нет SafeL2 выпуска Safe 1\.5\.0/);
  await wrong(code(SINGLETON_FACTORY, '0x'), /нет Safe singleton factory/);
  await wrong(code(BASE_USDC, '0x'), /нет USDC/);
  await wrong(code(phone.address, '0x6001'), /\(владелец Safe\) контракт, а нужен обычный кошелёк/);
  // The Safe would also take a "signature" of the code a phone wallet is delegated to (EIP-7702), without the phone.
  await wrong(code(phone.address, '0xef0100' + '1'.repeat(40)), /подключён код «умного аккаунта» \(EIP-7702, контракт 0x1{40}\)/);
  await wrong(code(payer.address, '0xef0100' + '1'.repeat(40)), /\(ключ выводов\) контракт/);
  // The simulated deployment answers another address: nothing is signed.
  await wrong((_r, method, params) => method === 'eth_call' && (params[0] as { from?: string }).from === f.keys.deployer.address ? '0x' + pad('0x' + '7'.repeat(40)) : undefined, /сеть отвечает не адресом/);
  assert.equal(f.signers.loaded, 1, 'the key is opened only for a chain that passed every check');
});

test('between the runs the Safe was changed: another module, another owner, other limits or a pause write no settings', async t => {
  const f = await fixture(t), { at } = f.plan;
  await f.run(f.plan.code);
  const enable = (module: string) => selector('enableModule(address)') + pad(module), stranger = '0x' + '8'.repeat(40);
  assert.ok(await f.phone(at.safe, enable(stranger)));
  await assert.rejects(f.run(), /включён другой модуль: 0x8{40}/);
  assert.ok(await f.phone(at.safe, enable(at.module)));
  await assert.rejects(f.run(), /включён другой модуль: 0x8{40}/, 'beside ours too');
  assert.ok(await f.phone(at.safe, selector('disableModule(address,address)') + pad(at.module) + pad(stranger)));
  assert.equal(await f.run(), 'done');
  rmSync(join(f.directory, 'base-networks.json'));

  const l = f.settings().limits, limits = (casinoDay: bigint): Limits => [l.minimum, l.maximum, l.playerDay, casinoDay, l.reserve, 1n, BigInt(l.singleBps), BigInt(l.playerBps), BigInt(l.casinoBps)];
  const change = async (casinoDay: bigint) => {
    assert.ok(await f.phone(at.module, scheduleCall(limits(casinoDay))));
    await f.node.mine([], f.node.times.get(f.node.head)! + 86_401);
    assert.ok(await f.phone(at.module, APPLY));
  };
  await change(20_000n * USD);
  await assert.rejects(f.run(), /Лимиты модуля .* уже не те/);
  await change(2000n * USD);
  assert.ok(await f.phone(at.module, setPayerCall(stranger)));
  await assert.rejects(f.run(), /Проверка платёжного сервиса не прошла/);
  assert.ok(await f.phone(at.module, setPayerCall(f.keys.payer.address)));
  assert.ok(await f.phone(at.module, scheduleCall(limits(20_000n * USD))));
  await assert.rejects(f.run(), /ждут своего часа другие лимиты/);
  assert.ok(await f.phone(at.module, selector('cancel()')));
  assert.equal(await f.run(), 'done');
  rmSync(join(f.directory, 'base-networks.json'));
  assert.ok(await f.phone(at.module, selector('pause()')));
  await assert.rejects(f.run(), /стоит на паузе/);
  assert.equal(existsSync(join(f.directory, 'base-networks.json')), false);
});

test('an owner added to the Safe before the module is enabled is named and stops the launch', async t => {
  const f = await fixture(t), { at } = f.plan;
  await f.run(f.plan.code);
  assert.ok(await f.phone(at.safe, selector('addOwnerWithThreshold(address,uint256)') + pad('0x' + '8'.repeat(40)) + pad(1n)));
  await assert.rejects(f.run(), /другие владельцы или другое число подписей, чем в файле настроек: .*0x8{40}/);
  assert.deepEqual(f.files(), ['base-enable-module.json']);
});

test('two owners: both sign, and a Safe that now needs one signature less stops the launch', async t => {
  const second = keyOf();
  const f = await fixture(t, { edit: x => { x.safe.owners.push(checksumAddress(second.address)); x.safe.threshold = 2; } }), { at } = f.plan;
  await f.run(f.plan.code);
  assert.match(f.said(), /Подписей для Safe: 2 из 2/);
  const both = async (to: string, data: string) => {
    // The second owner approves the hash of the Safe transaction, the first sends it.
    const nonce = BigInt((await f.node.simulate(DEPLOYER, at.safe, SAFE_VIEWS.nonce)).value);
    await f.node.mine([{ to: at.safe, from: second.address, data: selector('approveHash(bytes32)') + safeTransactionHash(8453, at.safe, to, data, nonce).slice(2) }]);
    return send(f.node, f.keys.phone, at.safe, safeExecCall(to, data, [f.keys.phone.address, second.address]));
  };
  assert.equal(await f.phone(at.safe, f.plan.enable), false, 'one signature is not enough');
  assert.ok(await both(at.safe, f.plan.enable));
  assert.equal(await f.run(), 'done');
  rmSync(join(f.directory, 'base-networks.json'));
  assert.ok(await both(at.safe, selector('changeThreshold(uint256)') + pad(1n)));
  await assert.rejects(f.run(), /другие владельцы или другое число подписей/);
});

test('what stands on chain is compared after the deployment too: the Safe build, the factory code, who may sweep, the hash the phone signs', async t => {
  const f = await fixture(t), { at } = f.plan;
  await f.run(f.plan.code);
  const wrong = async (answer: NonNullable<typeof f.fault.answer>, error: RegExp) => { f.fault.answer = answer; await assert.rejects(f.run(), error); };
  const code = (address: string) => (_r: string, method: string, params: unknown[]) => method === 'eth_getCode' && params[0] === address ? '0x6001' : undefined;
  const call = (to: string, data: string, value: string) => (_r: string, method: string, params: unknown[]) => {
    const q = params[0] as { to?: string; data?: string };
    return method === 'eth_call' && q.to === to && q.data?.startsWith(data) ? value : undefined;
  };
  await wrong(code(at.safe), /стоит не Safe из этого файла/);
  await wrong(call(at.safe, SAFE_VIEWS.masterCopy, '0x' + pad(safeRelease().l1Singleton.address)), /стоит не Safe из этого файла/);
  await wrong(code(at.factory), /стоит не Фабрика адресов из этого файла/);
  await wrong(call(at.factory, SWEEPER_SELECTOR, '0x' + pad(f.keys.phone.address)), /Собирать пополнения может 0x.+: ключ сбора сменили после развёртывания/);
  await wrong(call(at.factory, SWEEPER_SELECTOR, '0x'), /стоит не Фабрика адресов из этого файла/);
  await wrong(call(at.safe, SAFE_VIEWS.transactionHash, '0x' + '1'.repeat(64)), /Хеш транзакции Safe не совпал с расчётным. Ничего не подписывай/);
  f.fault.answer = null;
  for (const slot of GUARD_SLOTS) {
    await wrong(call(at.safe, storageCall(slot), '0x' + pad(32n) + pad(32n) + pad('0x' + '8'.repeat(40))), /включён сторож \(guard\)/);
  }
  // A delegation that only the final block shows, after the phone has enabled the module.
  f.fault.answer = null;
  assert.ok(await f.phone(at.safe, f.plan.enable));
  await wrong((_r, method, params) => method === 'eth_getCode' && params[0] === f.keys.phone.address && params[1] === 'finalized' ? '0xef0100' + '1'.repeat(40) : undefined, /«умного аккаунта»/);
  assert.equal(existsSync(join(f.directory, 'base-networks.json')), false);
  // The provider changes to another chain after the look: the transaction is not signed for it.
  const late = await fixture(t);
  let asked = 0;
  late.fault.answer = (role, method) => method === 'eth_chainId' && role === 'primary' && ++asked > 1 ? '0x1' : undefined;
  await assert.rejects(late.run(late.plan.code), /Провайдер отвечает номером другой сети\. Ничего не подписано/);
  assert.equal(late.node.sent.length, 0);
});

test('the rehearsal takes the same file to the test network and never to Base; the test tools never send to Base', async t => {
  const f = await fixture(t, { rehearsal: true });
  const s = f.settings();
  assert.deepEqual([s.network, s.network.token.contract], [REHEARSAL, REHEARSAL_USDC]);
  assert.equal(await f.run(), 'deploy');
  assert.match(f.said(), /Сеть Base Sepolia \(репетиция, тестовые деньги\), номер 84532/);
  assert.equal(await f.run(f.plan.code), 'enable');
  assert.ok(await f.phone(f.plan.at.safe, f.plan.enable));
  assert.equal(await f.run(), 'done');
  assert.deepEqual(f.files(), ['rehearsal-enable-module.json', 'rehearsal-networks.json']);
  // The code of a rehearsal opens nothing on Base, and the settings differ in the network alone.
  const base = launchPlan(launchSettings(filled(f.keys)));
  assert.notEqual(base.code, f.plan.code);
  assert.equal(base.at.safe, f.plan.at.safe);
  assert.notEqual(base.at.module, f.plan.at.module);
  const real = await fixture(t);
  await assert.rejects(sendAndWait(real.rpc, 8453, real.keys.deployer, { to: DESTINATION, value: 1n }, 'x'), /Неверный номер тестовой сети/);
  assert.equal(real.node.sent.length, 0);
  assert.equal(JSON.stringify(complete(s.gateway, f.plan.at, s.delay)).includes('misttrack'), false);
});

for (const id of Object.keys(NETWORK_EXAMPLES) as UsdtNetwork[]) test(`${id}: the same launch with its own USDT, fee coin and limits, and settings the payment service starts with`, async t => {
  const f = await fixture(t, { usdt: id }), { at } = f.plan, n = LAUNCH_NETWORKS[id], raw = 10n ** BigInt(n.token.decimals), rpc = 'CHAIN_GATEWAY_RPC_' + id.toUpperCase();
  assert.equal(n.chainId, USDT_STATE[id].chainId);
  assert.equal(await f.run(), 'deploy');
  for (const line of [`Сеть ${n.title}, номер ${n.chainId}, монета USDT ${checksumAddress(n.token.contract)}`, 'Один вывод: от 1 USDT до 2 000 USDT', `\n${n.coin} на комиссии\n`]) assert.ok(f.said().includes(line), line + '\n' + f.said());
  assert.doesNotMatch(f.said(), /USDC/);
  assert.equal(await f.run(f.plan.code), 'enable');
  // The module holds the limits in the units of its coin: 18 digits on BNB Chain.
  const limits = readRawSafeLimits((await f.node.simulate(DEPLOYER, at.module, MODULE_SELECTORS.limits)).value);
  assert.deepEqual([limits.minimum, limits.maximum, limits.playerDay, limits.casinoDay, limits.reserve], [raw, 2000n * raw, 2000n * raw, 2000n * raw, 100n * raw]);
  const batch = JSON.parse(readFileSync(join(f.directory, id + '-enable-module.json'), 'utf8')) as { chainId: string };
  assert.equal(batch.chainId, String(n.chainId));
  f.service.signatures = [signHash(f.keys.phone, f.service.asked[0])];
  assert.equal(await f.run(f.plan.code), 'done', f.said());
  assert.ok(f.said().includes(turnkeyPolicy(n.chainId, at.module, f.keys.payer.address)));
  const text = readFileSync(join(f.directory, id + '-networks.json'), 'utf8');
  const [chain] = paymentGatewayConfig({ NODE_ENV: 'production', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'f', [rpc + '_PRIMARY']: 'https://one.invalid', [rpc + '_SECONDARY']: 'https://two.invalid' }, () => text).networks;
  assert.deepEqual([chain.id, chain.payoutError, chain.payout?.safe, chain.payout?.symbol, chain.tokens[0].contract, chain.creditAt],
    [id, undefined, { module: at.module, delay: 86_400 }, n.coin, n.token.contract, ['optimism', 'arbitrum'].includes(id) ? 'safe' : 'finalized']);
});

for (const id of Object.keys(NETWORK_EXAMPLES) as UsdtNetwork[]) test(`${id}: the same file rehearsed on its test network, with a coin the launch deploys itself and a test key in place of the phone`, async t => {
  const f = await fixture(t, { rehearsal: true, usdt: id }), { at } = f.plan, n = REHEARSALS[id], { node, keys } = f, coin = n.token.contract, unit = 10n ** BigInt(n.token.decimals);
  assert.deepEqual([n.chainId, n.token.decimals, n.token.symbol, n.coin, n.opStack], [CHAIN_IDS[id], LAUNCH_NETWORKS[id].token.decimals, 'USDT', LAUNCH_NETWORKS[id].coin, LAUNCH_NETWORKS[id].opStack]);
  assert.equal(await f.run(), 'deploy');
  assert.ok(f.said().includes(`Сеть ${n.title}, номер ${n.chainId}, монета USDT ${checksumAddress(coin)}`), f.said());
  assert.ok(f.said().includes(`Тестовая монета: ${checksumAddress(coin)}, ещё нет`), f.said());
  assert.equal(node.sent.length, 0);
  assert.equal(await f.run(f.plan.code), 'enable');
  f.service.signatures = await standIn(f.settings(), '/owner.key', () => keys.phone)!(f.service.asked[0]);
  assert.equal(await f.run(f.plan.code), 'done', f.said());
  // The code of the file of the rehearsal opens nothing on the production network.
  assert.notEqual(launchPlan(launchSettings(filled(keys, undefined, false, id))).code, f.plan.code);
  // The payment service takes the file on the server with the switch of the test coins, together with the prices and the final block of the network itself.
  const file = JSON.parse(readFileSync(join(f.directory, `rehearsal-${id}-networks.json`), 'utf8')) as Row, [chain] = serviceConfig(file).networks;
  assert.deepEqual([chain.id, chain.chainId, chain.payout?.safe?.module, chain.payout?.risk, chain.depositRisk.mode, chain.tokens[0].contract, chain.creditAt],
    [n.id, n.chainId, at.module, 'testnet-skip', 'testnet-skip', coin, ['optimism', 'arbitrum'].includes(id) ? 'safe' : 'finalized']);
  assert.equal(JSON.stringify(file).includes('misttrack'), false);
  // The coin: minted by anyone, paid by the module, answering as the USDT of the network does, and refused by whoever blocked themselves.
  const [mint, transfer] = ['mint(address,uint256)', 'transfer(address,uint256)'].map(name => (to: string, amount: bigint) => selector(name) + word(to) + word(amount * unit));
  const view = async (data: string, from = DEPLOYER) => node.simulate(from, coin, data), held = async (who: string) => BigInt((await view(selector('balanceOf(address)') + word(who))).value) / unit;
  assert.ok(await send(node, keys.phone, coin, mint(at.safe, 1000n)));
  assert.ok(await send(node, keys.payer, at.module, safePayCall('rehearsal-1', '33333333-3333-4333-8333-333333333333', DESTINATION, 50n * unit, BigInt(node.times.get(node.head)! + 900))));
  assert.deepEqual([await held(DESTINATION), await held(at.safe)], [50n, 950n]);
  assert.equal((await view(transfer(DESTINATION, 1n), at.safe)).value, id === 'ethereum' ? '0x' : '0x' + word(1n));
  assert.ok(await send(node, keys.phone, coin, selector('blockMyself(bool)') + word(1n)));
  for (const name of ['isBlackListed(address)', 'isBlocked(address)']) assert.deepEqual([BigInt((await view(selector(name) + word(keys.phone.address))).value), BigInt((await view(selector(name) + word(at.safe))).value)], [1n, 0n]);
});

test('the test key signs for the owner in a rehearsal alone, and nothing is deployed where nobody could sign', async t => {
  const f = await fixture(t, { rehearsal: true, usdt: 'polygon' }), hash = '0x' + 'ab'.repeat(32), { polygon, ethereum } = REHEARSALS;
  const s = f.settings(), real = launchSettings(filled(f.keys, undefined, false, 'polygon')), phone = () => f.keys.phone;
  assert.deepEqual(await standIn(s, '/k', phone)!(hash), [signHash(f.keys.phone, hash)]);
  assert.deepEqual([standIn(s, undefined), standIn(real, undefined)], [undefined, undefined]);
  assert.throws(() => standIn(real, '/k', phone), /подписывает только в тестовой сети/);
  // Before anything is deployed: a key that is not the owner's, one key where two must sign, a file that is not there.
  assert.throws(() => standIn(s, '/k', () => f.keys.gas), /не от адреса из safe\.owners.*Ничего не отправлено/);
  assert.throws(() => standIn({ ...s, owners: [...s.owners, f.keys.gas.address], threshold: 2 }, '/k', phone), /safe\.threshold больше 1/);
  assert.throws(() => standIn(s, join(f.directory, 'absent.key')));
  assert.throws(() => safeService(polygon), /нет сайта для сети Polygon Amoy .*--owner-key/);
  assert.doesNotThrow(() => safeService(ethereum));
  await assert.rejects(launch(f.settings(), { rpc: f.rpc, directory: f.directory, log: () => {}, send: { code: f.plan.code, signer: () => f.keys.deployer } }), /--owner-key/);
  assert.equal(f.node.sent.length, 0);
  // Something else at the address of the coin is never taken for it.
  await f.node.preinstall(polygon.token.contract, '0x6001');
  await assert.rejects(f.run(f.plan.code), /стоит не Тестовая монета из этого файла\. Ничего не отправлено/);
});

test('the coin of the rehearsals is the build of its source, at the addresses the test networks have it', () => {
  const { bytecode, deployedBytecode } = compileGatewayContracts({ includeTests: true }).contracts.RehearsalUsdt;
  assert.deepEqual([bytecode, deployedBytecode], [REHEARSAL_USDT.bytecode, REHEARSAL_USDT.code]);
  assert.deepEqual(Object.fromEntries(Object.entries(REHEARSALS).map(([id, n]) => [id, n.token.contract])), COINS);
});

test('the networks of the launch: the coin of each, two public providers, and a poor one-time key told in the coin of the network', async t => {
  assert.deepEqual(Object.keys(LAUNCH_NETWORKS), SAFE_NETWORKS);
  assert.deepEqual(Object.keys(NETWORK_EXAMPLES).sort(), SAFE_NETWORKS.filter(id => id !== 'base').sort());
  for (const n of [...Object.values(LAUNCH_NETWORKS), ...Object.values(REHEARSALS)]) assert.doesNotThrow(() => launchProviders(n, {}), n.id);
  assert.deepEqual(Object.keys(REHEARSALS), Object.keys(LAUNCH_NETWORKS));
  for (const key of ['id', 'chainId', 'prefix'] as const) assert.equal(new Set([...Object.values(LAUNCH_NETWORKS), ...Object.values(REHEARSALS)].map(n => n[key])).size, 14);
  const f = await fixture(t, { usdt: 'bnb', deployerEth: 1000n });
  assert.equal(await f.run(), 'deploy');
  assert.match(f.said(), /Разовый ключ развёртывания: 0,\d+, на оставшиеся контракты и включение модуля нужно до 0,\d+\. НЕ ХВАТАЕТ, пополни его/);
  await assert.rejects(f.run(f.plan.code), /BNB, для «Safe» нужно до 0,\d+ BNB\. Пополни его/);
  assert.equal(f.node.sent.length, 0);
});

test('where new state is dear the launch asks for the gas Ethereum Sepolia took, and no transaction asks for more than one may', () => {
  // The gas limits of the real launch of 27.12.2026.
  const took = { safe: 1_467_768n, module: 16_767_665n, factory: 8_491_054n, enable: 356_803n };
  for (const n of [LAUNCH_NETWORKS.ethereum, REHEARSALS.ethereum]) {
    const gas = plannedGas(n);
    for (const [name, value] of Object.entries(took)) assert.ok(gas[name as keyof typeof took] >= value, name);
  }
  assert.deepEqual(plannedGas(LAUNCH_NETWORKS.base), { ...PLANNED_GAS, enable: ENABLE_GAS });
  assert.deepEqual([100_000n, 13_964_721n, 13_990_000n, 20_000_000n].map(roomyGas), [130_000n, 16_767_665n, 16_777_216n, 24_010_000n]);
});

test('the command: its arguments, two different https providers, and no settings file inside a checkout', () => {
  const path = '/x/launch.json';
  assert.deepEqual(launchArguments([path]), { path, rehearsal: false, send: undefined });
  assert.deepEqual(launchArguments([path, '--rehearsal', '--owner-key', '/x/owner']), { path, rehearsal: true, send: undefined, ownerKey: '/x/owner' });
  assert.deepEqual(launchArguments([path, '--rehearsal', '--send', 'abcd', '--key', '/x/key']), { path, rehearsal: true, send: { code: 'abcd', key: '/x/key' } });
  for (const argv of [[], ['--send'], [path, '--send', 'abcd'], [path, '--key', 'k'], [path, '--send', '--key', 'k'], [path, '--force'], [path, 'more'], [path, '--rehearsal', '--rehearsal'], [path, '--owner-key', '/x/owner'], [path, '--rehearsal', '--owner-key']]) {
    assert.throws(() => launchArguments(argv), UsageError, argv.join(' '));
  }
  const { base } = LAUNCH_NETWORKS;
  assert.doesNotThrow(() => launchProviders(base, {}));
  assert.throws(() => launchProviders(base, { CHAIN_GATEWAY_RPC_BASE_SECONDARY: base.providers[0] + '/key' }), /двумя разными сервисами/);
  assert.throws(() => launchProviders(base, { CHAIN_GATEWAY_RPC_BASE_PRIMARY: 'http://127.0.0.1:8545' }), /с https/);
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/crypto-gateway/mainnet-launch.ts', ...args], { encoding: 'utf8' });
  const inside = run('docs/crypto-gateway-launch.example.json');
  assert.deepEqual([inside.status, inside.stdout], [2, '']);
  assert.match(inside.stderr, /вне репозитория/);
});
