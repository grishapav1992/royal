import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tronAddresses, vaultState, type TronAddresses } from '../../scripts/crypto-gateway/tron-launch';
import { tronReader } from '../../scripts/crypto-gateway/tron-chain';
import { setOwnersCall, setSweeperCall, tronArguments } from '../../scripts/crypto-gateway/tron-operation';
import { UsageError } from '../../scripts/crypto-gateway/testnet';
import { checksumAddress } from '../../server/chain-gateway/address';
import { tronAddress } from '../../server/chain-gateway/tron';
import { orderHash, orderHashCall, orderTypedData, vaultOrderCall, type VaultOrder } from '../../server/chain-gateway/vault-owner';
import { pad, selector } from './evm-node';
import { KEYS, phones, signature, stage, type File, type Stage } from './tron-launch-fixture';
import { orderDigest, TRX, typedHash, USD, wallet } from './tron-fixture';

const DAY = 86_400, SECOND = wallet('operation second phone'), THIRD = wallet('operation third phone'), FRESH = wallet('operation new key');
const text = (s: Stage) => s.lines.join('\n');
type Launched = Stage & { at: TronAddresses; state(): ReturnType<typeof vaultState>; clear(): void };
/** A casino wallet launched by the launch itself, and what it holds. */
async function launched(t: TestContext, edit?: (file: File) => void, ...keys: (typeof SECOND)[]): Promise<Launched> {
  const s = await stage(t, { ...(edit ? { edit } : {}) });
  assert.equal(await s.send({ phone: phones(KEYS.phone, ...keys) }), 'done', text(s));
  s.lines.length = 0;
  const at = tronAddresses(s.settings.network, s.directory)!;
  return Object.assign(s, { at, state: () => vaultState(tronReader(s.rpc), s.settings.network, at), clear: () => { s.lines.length = 0; } });
}

test('our digest of an order, the wallet of a phone, the vault and a second count of our own agree', async t => {
  const s = await launched(t);
  for (const [target, data] of [[s.at.vault, selector('pause()')], [s.at.vault, setOwnersCall([KEYS.phone.address, SECOND.address], 2)], [s.at.factory, setSweeperCall(FRESH.address)], [FRESH.address, '0x']] as const) {
    const o: VaultOrder = { chainId: s.node.chainId, vault: s.at.vault, target, data, number: 0n, deadline: 1_800_000_000n }, hash = orderHash(o);
    assert.equal(hash, '0x' + Buffer.from(typedHash(JSON.parse(JSON.stringify(orderTypedData(o))))).toString('hex'));
    assert.equal(hash, '0x' + Buffer.from(orderDigest(s.node.chainId, s.at.vault, target, data, 0n, o.deadline)).toString('hex'));
    assert.equal(hash, (await s.node.simulate(FRESH.address, s.at.vault, orderHashCall(o))).value);
  }
});

test('status says what the wallet holds and asks nobody', async t => {
  const s = await launched(t);
  assert.equal(await s.operate('status', [], { look: true, phone: async () => assert.fail('no phone') }), 'status');
  assert.match(text(s), new RegExp(`кошелёк казино ${tronAddress(s.at.vault)} \\(${checksumAddress(s.at.vault)}\\)\n  Работает\n  Ключ выводов: ${tronAddress(KEYS.payer.address)}`));
  assert.match(text(s), /Владельцы, подписей 1 из 1/);
  assert.doesNotMatch(text(s), /ВНИМАНИЕ|Safe|Модуль|модул/);
  // Without the journal the settings written at the end of the launch tell where the wallet is; without both nothing does.
  unlinkSync(join(s.directory, 'tron-rehearsal-contracts.json'));
  assert.equal(await s.operate('status', [], { look: true }), 'status');
  unlinkSync(join(s.directory, 'tron-rehearsal-networks.json'));
  await assert.rejects(s.operate('status', [], { look: true }), /неизвестно, где кошелёк казино/);
});

test('without the key a run only tells; with it the phone signs, and the pause works at once', async t => {
  const s = await launched(t), phone = phones(KEYS.phone);
  assert.equal(await s.operate('pause', [], { look: true, phone }), 'look');
  assert.deepEqual([phone.seen.length, s.node.sent.length], [0, 2]);
  assert.match(text(s), /Кошелёк казино перестанет платить сразу\. Деньги остаются в кошельке/);
  assert.match(text(s), /Комиссию платит разовый ключ T\S+ \(0x\S+\): на нём [\d ]+(,\d+)? TRX, нужно до \d+(,\d+)? TRX/);
  s.clear();
  assert.equal(await s.operate('pause', [], { phone }), 'done', text(s));
  assert.equal((await s.state()).paused, true);
  const [asked] = phone.seen;
  assert.deepEqual([asked.typedData.message.target, asked.typedData.message.data, asked.typedData.message.number, asked.who, asked.count], [checksumAddress(s.at.vault), selector('pause()'), '0', [KEYS.phone.address], 1]);
  assert.match(asked.lines.at(-1)!, /Приказ действует до 25 декабря/);
  assert.match(text(s), /Пауза: в блоке \d+, уже действует\. Жду окончательный блок[^\n]*\nПауза: в окончательном блоке \d+, комиссия \d+(,\d+)? TRX\nГотово, оба узла это показывают\.\nКошелёк казино на паузе\. Снять её: команда resume\./);
  s.clear();
  assert.equal(await s.operate('pause', [], { phone }), 'nothing');
  assert.match(text(s), /НА ПАУЗЕ, выводы стоят[\s\S]*Кошелёк казино уже на паузе/);
});

test('resume with new limits waits for the delay, and works only with a second order', async t => {
  const s = await launched(t);
  await s.operate('pause');
  assert.equal(await s.operate('resume', ['casinoDay=80']), 'done', text(s));
  let now = await s.state();
  assert.deepEqual([now.paused, now.resume, now.pending.casinoDay, now.limits.casinoDay], [true, true, 80n * USD, 50n * USD]);
  assert.match(text(s), /все игроки за 24 часа: было 50.USDT, станет 80.USDT/);
  assert.match(text(s), /payout\.casinoDailyUnits "80000000" и перезапусти платёжный сервис: пока в кошельке казино больше/);
  s.clear();
  assert.equal(await s.operate('apply'), 'nothing');
  assert.match(text(s), /раньше кошелёк казино откажет/);
  await s.later(DAY);
  assert.equal(await s.operate('apply'), 'done', text(s));
  now = await s.state();
  assert.deepEqual([now.paused, now.limits.casinoDay, now.applyAfter, now.orders], [false, 80n * USD, 0n, 3n]);
});

test('a change of the limits can be taken back, and one that says nothing new is not signed', async t => {
  const s = await launched(t);
  assert.equal(await s.operate('limits', ['casinoDay=50']), 'nothing');
  assert.equal(await s.operate('cancel'), 'nothing');
  await assert.rejects(s.operate('limits', ['casinoDay=10']), /playerDay не может быть больше casinoDay/);
  assert.equal(await s.operate('limits', ['reserve=200', 'casinoPercent=30']), 'done', text(s));
  assert.match(text(s), /всегда остаётся в кошельке: было 100.USDT, станет 200.USDT\n  доля денег кошелька на всех за 24 часа: было 25%, станет 30%/);
  assert.equal(await s.operate('cancel'), 'done', text(s));
  assert.deepEqual([(await s.state()).applyAfter, (await s.state()).limits.reserve], [0n, 100n * USD]);
});

test('a new payout key: the old one stops at once, and an address that has another role is refused', async t => {
  const s = await launched(t);
  for (const [address, why] of [[KEYS.gas.address, /это ключ оплаты сбора/], [KEYS.phone.address, /это владелец кошелька казино/], [s.at.vault, /это сам кошелёк казино/], [s.at.factory, /это фабрика адресов/],
    [s.settings.network.token.contract, /это контракт USDT/], [KEYS.deployer.address, /это разовый ключ/]] as const) await assert.rejects(s.operate('payer', [tronAddress(address)]), why);
  await assert.rejects(s.operate('payer', [FRESH.address]), /адрес нужен целиком/);
  await assert.rejects(s.operate('payer', [tronAddress(FRESH.address).slice(0, -1) + '1']), /адрес нужен целиком/);
  assert.equal(await s.operate('payer', [tronAddress(KEYS.payer.address)]), 'nothing');
  s.clear();
  // The reserve key of the file, and then one the file does not know.
  assert.equal(await s.operate('payer', [checksumAddress(KEYS.reserve.address)]), 'done', text(s));
  assert.match(text(s), /запасной ключ выводов из файла настроек[\s\S]*Без TRX он не отправит ни одного вывода/);
  s.clear();
  assert.equal(await s.operate('payer', [tronAddress(FRESH.address)]), 'done', text(s));
  assert.match(text(s), /в файле настроек его нет: сверь каждый знак/);
  assert.equal((await s.state()).payer, FRESH.address);
  s.clear();
  await s.operate('status', [], { look: true });
  assert.match(text(s), /ВНИМАНИЕ: ключа выводов нет в файле настроек/);
});

test('new owners sign too before they get the money; then the old phone alone orders nothing', async t => {
  const s = await launched(t), next = [KEYS.phone, SECOND].map(k => checksumAddress(k.address));
  for (const args of [['3', ...next], ['1', next[0], next[0]], ['0', ...next], ['x', ...next]]) await assert.rejects(s.operate('owners', args), /сначала число подписей для приказа/);
  await assert.rejects(s.operate('owners', ['1', tronAddress(SECOND.address)]), /нужен адрес, который начинается с 0x/);
  await assert.rejects(s.operate('owners', ['1', checksumAddress(KEYS.payer.address)]), /это ключ выводов: владельцем кошелька казино он быть не может/);
  await assert.rejects(s.operate('owners', ['1', checksumAddress(KEYS.reserve.address)]), /это запасной ключ выводов/);
  assert.equal(await s.operate('owners', ['1', next[0]]), 'nothing');
  // Only the phone of now signs: the new one has not shown that it can.
  const alone = phones(KEYS.phone);
  await assert.rejects(s.operate('owners', ['2', ...next], { phone: alone }), /Новые владельцы не подтвердили, что могут подписывать\. Приказ не подписан/);
  // What the present owner has signed until then is an order to a wallet that does not exist, so nobody can carry it.
  assert.deepEqual([alone.seen.length, alone.seen[0].typedData.domain, s.node.sent.length], [1, { ...alone.seen[0].typedData.domain as object, verifyingContract: checksumAddress(KEYS.deployer.address) }, 2]);
  s.clear();
  const pair = phones(KEYS.phone, SECOND);
  assert.equal(await s.operate('owners', ['2', ...next], { phone: pair }), 'done', text(s));
  assert.deepEqual(pair.seen.map(r => [r.title, r.who.length, r.count]), [['Проверка новых владельцев', 2, 2], ['Новые владельцы', 1, 1]]);
  assert.match(text(s), new RegExp(`Станет, подписей 2 из 2:\n    ${next[0]}\n    ${next[1]}, новый`));
  assert.deepEqual([(await s.state()).threshold, (await s.state()).owners.sort()], [2, [KEYS.phone.address, SECOND.address].sort()]);
  s.clear();
  await assert.rejects(s.operate('pause'), /Подписей не хватает/);
  assert.match(text(s), /ВНИМАНИЕ: владельцы кошелька казино или число подписей не те/);
  assert.equal(await s.operate('pause', [], { phone: phones(SECOND, KEYS.phone) }), 'done', text(s));
});

test('another order carried while the new owners prove themselves only moves the number', async t => {
  const s = await launched(t), both = phones(KEYS.phone, SECOND);
  let proofs = 0;
  assert.equal(await s.operate('owners', ['1', checksumAddress(SECOND.address)], { phone: async r => { if (!proofs++) await s.operate('limits', ['reserve=150']); return both(r); } }), 'done', text(s));
  assert.deepEqual([(await s.state()).owners, both.seen.at(-1)!.typedData.message.number], [[SECOND.address], '1']);
  // And when the owners themselves have changed, nothing is signed.
  const again = await launched(t);
  await assert.rejects(again.operate('owners', ['1', checksumAddress(THIRD.address)], { phone: async r => {
    if (r.title === 'Проверка новых владельцев') await again.operate('owners', ['1', checksumAddress(SECOND.address)], { phone: both });
    return phones(KEYS.phone, THIRD)(r);
  } }), /владельцы кошелька казино сменились\. Приказ не подписан/);
});

test('a silent node: the way around it is named at once', async t => {
  const s = await launched(t);
  s.trouble.lost = who => who === 'two';
  await assert.rejects(s.operate('pause'), /Провайдеры сети не отвечают[\s\S]*CHAIN_GATEWAY_RPC_TRON_SECONDARY/);
});

test('with three owners and two signatures the wallet gets exactly two, in the order it wants', async t => {
  const s = await launched(t, f => { f.vault = { owners: [KEYS.phone, SECOND, THIRD].map(k => checksumAddress(k.address)), threshold: 2 }; }, SECOND);
  assert.equal(await s.operate('pause', [], { phone: phones(THIRD, KEYS.phone, SECOND) }), 'done', text(s));
  assert.equal(await s.operate('resume', [], { phone: phones(THIRD, SECOND) }), 'done', text(s));
});

test('another key that collects the deposits is named to the factory', async t => {
  const s = await launched(t);
  await assert.rejects(s.operate('sweeper', [tronAddress(KEYS.payer.address)]), /это ключ выводов: ключом оплаты сбора он быть не может/);
  assert.equal(await s.operate('sweeper', [tronAddress(KEYS.gas.address)]), 'nothing');
  assert.equal(await s.operate('sweeper', [tronAddress(FRESH.address)]), 'done', text(s));
  assert.equal((await s.state()).sweeper, FRESH.address);
  s.clear();
  await s.operate('status', [], { look: true });
  assert.match(text(s), /ВНИМАНИЕ: собирает пополнения не gasPayer/);
  // Back to the key of the file.
  assert.equal(await s.operate('sweeper', [tronAddress(KEYS.gas.address)]), 'done', text(s));
});

test('an order done meanwhile without this signature is told, not repeated', async t => {
  const s = await launched(t), phone = phones(KEYS.phone);
  // The same order from another run while this phone is signing.
  assert.equal(await s.operate('pause', [], { phone: async r => { await s.operate('pause'); return phone(r); } }), 'done', text(s));
  assert.match(text(s), /Пауза: уже сделано\./);
  assert.equal(s.node.sent.length, 3);
  // Another order takes the number: this signature is worth nothing now.
  await assert.rejects(s.operate('payer', [tronAddress(FRESH.address)], { phone: async r => { await s.operate('limits', ['reserve=150']); return phone(r); } }), /Новый ключ выводов: кошелёк казино за это время выполнил другое распоряжение, и этот приказ больше не действует\. Запусти эту же команду снова и подпиши заново/);
  assert.equal((await s.state()).payer, KEYS.payer.address);
});

test('the payout key pauses while the owner signs a pause: the order still goes, so a scheduled change disappears', async t => {
  const s = await launched(t), phone = phones(KEYS.phone);
  assert.equal(await s.operate('limits', ['reserve=150']), 'done', text(s));
  assert.notEqual((await s.state()).applyAfter, 0n);
  assert.equal(await s.operate('pause', [], { phone: async r => { await s.node.mine([{ to: s.at.vault, data: selector('pause()'), from: KEYS.payer.address }]); return phone(r); } }), 'done', text(s));
  assert.deepEqual([(await s.state()).paused, (await s.state()).applyAfter], [true, 0n]);
});

test('an order whose number is taken, or whose hour has passed, says so and may be given again at once', async t => {
  const s = await launched(t);
  // Another order of the owner gets into the block between our trial and our transaction.
  let once = true;
  s.trouble.lost = async (_, path) => {
    if (path === 'wallet/broadcasthex' && once) {
      once = false;
      const other: VaultOrder = { chainId: s.node.chainId, vault: s.at.vault, target: s.at.factory, data: setSweeperCall(FRESH.address), number: 0n, deadline: BigInt(s.node.times.get(s.node.head)!) + 600n };
      await s.node.mine([{ to: s.at.vault, data: vaultOrderCall(other, signature(KEYS.phone, orderTypedData(other))), from: KEYS.gas.address }]);
    }
    return false;
  };
  await assert.rejects(s.operate('pause'), /Пауза: сеть отклонила транзакцию [0-9a-f]{64} \(REVERT\), списано [\d,]+ TRX, ничего не изменилось\. Причина: кошелёк казино за это время выполнил другое распоряжение, и этот приказ больше не действует\. Запусти эту же команду снова/);
  s.trouble.lost = undefined;
  assert.deepEqual([(await s.state()).paused, (await s.state()).sweeper], [false, FRESH.address]);
  // The phone lies in a pocket for longer than the order lives.
  await assert.rejects(s.operate('pause', [], { phone: async r => { await s.later(3700); return phones(KEYS.phone)(r); } }), /Пауза: срок этого приказа вышел\. Запусти эту же команду снова/);
  assert.equal(await s.operate('pause'), 'done', text(s));
});

test('a change that was applied meanwhile is not called cancelled', async t => {
  const s = await launched(t);
  await s.operate('limits', ['casinoDay=80']);
  await s.later(DAY);
  await assert.rejects(s.operate('cancel', [], { phone: async r => { assert.equal(await s.operate('apply'), 'done'); return phones(KEYS.phone)(r); } }), /Отмена изменения: кошелёк казино за это время выполнил другое распоряжение/);
  assert.equal((await s.state()).limits.casinoDay, 80n * USD);
});

test('no price of energy stands in the way of a pause', async t => {
  const s = await launched(t);
  s.node.energyPrice = 420n;
  assert.equal(await s.operate('pause'), 'done', text(s));
  assert.doesNotMatch(text(s), /сейчас не узнать/);
});

test('a lost answer and a transaction that gets into no block end in one order', async t => {
  const s = await launched(t), before = s.node.sent.length;
  s.trouble.answer = (_, path, _body, own) => { if (path === 'wallet/broadcasthex') throw new TypeError('fetch failed'); return own; };
  assert.equal(await s.operate('pause'), 'done', text(s));
  s.trouble.answer = undefined;
  assert.deepEqual([s.node.sent.length - before, (await s.state()).orders], [1, 1n]);
  // Ten minutes of full blocks: the same order goes out in a new transaction, without the phone.
  const release = s.node.hold(), phone = phones(KEYS.phone), log = s.lines.push.bind(s.lines);
  s.clock.step = 60;
  s.lines.push = (...lines: string[]) => { if (/подписываю новую/.test(lines[0])) { release(); s.clock.step = 3; } return log(...lines); };
  assert.equal(await s.operate('resume', [], { phone }), 'done', text(s));
  assert.deepEqual([phone.seen.length, s.node.sent.length - before, (await s.state()).orders], [1, 3, 2n]);
});

test('an order the wallet would refuse is not signed, and another build is no casino wallet', async t => {
  const s = await launched(t), phone = phones(KEYS.phone);
  s.trouble.answer = (_, path, body, own) => path === 'wallet/triggerconstantcontract' && body.owner_address === '41' + s.at.vault.slice(2) ? { result: { result: true, message: Buffer.from('REVERT opcode executed').toString('hex') }, constant_result: [''] } : own;
  await assert.rejects(s.operate('pause', [], { phone }), /Сеть отказала бы в этом приказе/);
  s.trouble.answer = undefined;
  assert.equal(phone.seen.length, 0);
  await assert.rejects(s.operate('status', [], { settings: s.text(f => { f.limits.delayHours = 48; }), look: true }), /нет кошелька казино с задержкой 48 ч/);
  await s.node.evm.stateManager.putCode((await import('./evm-node')).A(s.at.vault), Uint8Array.of(0));
  await assert.rejects(s.operate('pause', [], { phone }), /нет кошелька казино/);
});

test('too little TRX on the one-time key is said before the phone and stops the sending', async t => {
  const s = await launched(t), has = await s.node.balance(KEYS.deployer.address);
  await s.node.fund(KEYS.deployer.address, 1n * TRX - has);
  await assert.rejects(s.operate('pause'), /На разовом ключе T\S+ \(0x\S+\) 1 TRX, нужно до/);
  assert.match(text(s), /НЕ ХВАТАЕТ, пополни его/);
  assert.equal((await s.state()).paused, false);
});

test('the arguments of the command', () => {
  const ok = (...argv: string[]) => { const { path: _, ...rest } = tronArguments(['launch.json', ...argv]); return rest; };
  assert.deepEqual(ok('status'), { operation: 'status', args: [], rehearsal: false, key: undefined });
  assert.deepEqual(ok('owners', '2', 'a', 'b', '--rehearsal'), { operation: 'owners', args: ['2', 'a', 'b'], rehearsal: true, key: undefined });
  assert.match(ok('pause', '--key', 'k').key!, /\/k$/);
  for (const argv of [[], ['stop'], ['pause', 'now'], ['limits'], ['payer'], ['owners', '1'], ['sweeper'], ['pause', '--key'], ['pause', '--key', '--rehearsal'], ['pause', '--force']]) assert.throws(() => ok(...argv), UsageError);
  assert.equal(setOwnersCall(['0x' + '11'.repeat(20)], 1), selector('setOwners(address[],uint256)') + pad(64n) + pad(1n) + pad(1n) + pad('0x' + '11'.repeat(20)));
});
