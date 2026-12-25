import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createdAddress, creationRawData, readCreation, signCreation } from '../../scripts/crypto-gateway/tron-create';
import { TRON_WAIT } from '../../scripts/crypto-gateway/tron-chain';
import { tronAddresses, tronCode, tronSettings, turnkeyTronPolicy, vaultCode } from '../../scripts/crypto-gateway/tron-launch';
import { checksumAddress } from '../../server/chain-gateway/address';
import { paymentGatewayConfig } from '../../server/chain-gateway/config';
import { readTronAddress, tronAddress, TRON_NILE_CHAIN_ID } from '../../server/chain-gateway/tron';
import { selector } from './evm-node';
import { filled, KEYS, phones, stage, type File, type Stage } from './tron-launch-fixture';
import { TRX, vaultArguments, wallet } from './tron-fixture';

const text = (s: Stage) => s.lines.join('\n');
const refused = (edit: (file: File) => void, pattern: RegExp, rehearsal = false) => assert.throws(() => tronSettings(filled(edit), rehearsal), (error: Error) => pattern.test(error.message) || assert.fail(error.message));

test('a creation is packed as a node of the network packs it, and its address follows from its id', () => {
  // Built by a node on 25.12.2026 (wallet/deploycontract), never signed.
  const owner = '0xa614f803b6fd780986a42c78ec9c7f77e6ded13c';
  const c = { owner, code: '0x6001600c60003960016000f300', name: 'RoyalTronVault', feeLimit: 400_000_000n, refBytes: 'c260', refHash: '0d84a40f063515ad', expiration: 1798211298000n, timestamp: 1798211238579n };
  assert.equal(Buffer.from(creationRawData(c)).toString('hex'), '0a02c26022080d84a40f063515ad40d0c5fbedaa345a8e01081e1289010a30747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e437265617465536d617274436f6e74'
    + '7261637412550a1541a614f803b6fd780986a42c78ec9c7f77e6ded13c123c0a1541a614f803b6fd780986a42c78ec9c7f77e6ded13c1a00220d6001600c60003960016000f30030643a0e526f79616c54726f6e5661756c74400170b3f5f7edaa3490018088debe01');
  assert.equal(createdAddress('510651edb667a6db914fdf7870f8a88df6ab492d307a8f13f59498893d72e532', owner), '0xbbbc006be2fba46aff12f747e535d5caeb35a738');
  // One that lies in a block of the main network.
  assert.equal(createdAddress('a437cf130a9a860ef811e3b838305e830d3167ecfa9a38a61aab73fc90f68792', '0x7e8e6c2181f4b14c8c358e773c42ddd306fa69f9'), '0x2bd6b71b606fecf9f745ddf2b41106d764a005df');
  // Read back from the signed bytes, and refused when one of them is another.
  const made = signCreation({ ...c, owner: KEYS.deployer.address }, d => KEYS.deployer.signer.sign(d)), again = readCreation(made.signed)!;
  assert.deepEqual([again.id, again.creation], [made.id, { ...c, owner: KEYS.deployer.address }]);
  assert.equal(readCreation(made.signed.replace('6001600c', '6001600c00')), null);
  assert.throws(() => creationRawData({ ...c, expiration: c.timestamp }), /Invalid TRON creation/);
});

test('the example is refused until it is filled in; then its numbers stand in the creation code of the vault', () => {
  assert.throws(() => tronSettings(readFileSync(new URL('../../docs/crypto-gateway-launch-tron.example.json', import.meta.url), 'utf8')), /ещё не заполнено deployer, vault\.owners\[0\]/);
  const s = tronSettings(filled());
  assert.deepEqual([s.network.id, s.deployer, s.owners, s.threshold, s.payer, s.gasPayer, s.reserve, s.delay], ['tron', KEYS.deployer.address, [KEYS.phone.address], 1, KEYS.payer.address, KEYS.gas.address,
    KEYS.reserve.address, 86_400]);
  assert.equal(vaultCode(s).slice(-vaultArguments('0x' + '0'.repeat(40), { payer: '0x', limits: { ...s.limits }, delay: 1, owners: s.owners, threshold: 1 }).length),
    vaultArguments(s.network.token.contract, { payer: s.payer, limits: { ...s.limits }, delay: s.delay, owners: s.owners, threshold: 1 }));
  // The code the owner types changes with every number of the file.
  const code = tronCode(s), codes = [tronCode(tronSettings(filled(f => { f.limits.casinoDay = '51'; f.gateway.networks[0].payout.casinoDailyUnits = '51000000'; }))),
    tronCode(tronSettings(filled(f => { f.gateway.mistTrackDailyRequests = 21; }))), tronCode(tronSettings(filled(), true))];
  assert.equal(new Set([code, ...codes]).size, 4);
});

test('what does not fit in the file is refused before anything is asked of the network', () => {
  refused(f => { f.vault.owners = [tronAddress(KEYS.phone.address)]; }, /vault\.owners\[0\]: нужен адрес, который начинается с 0x/);
  refused(f => { f.vault.owners = [KEYS.phone.address]; }, /с большими и маленькими буквами/);
  refused(f => { f.deployer = tronAddress(KEYS.deployer.address).slice(0, -1) + '1'; }, /deployer: это не адрес или в нём опечатка/);
  refused(f => { f.vault.threshold = 2; }, /vault\.threshold: нужно целое число от 1 до 1/);
  refused(f => { f.gateway.gasPayer = tronAddress(KEYS.payer.address); }, /gasPayer и ключ выводов это один адрес T/);
  refused(f => { f.gateway.gasPayer = '0xcbb340317715e9e8579b27b353129af9c1b8910d'; }, /ключ из тестовой сети/);
  refused(f => { f.gateway.networks[0].treasury = tronAddress(KEYS.phone.address); }, /убери treasury/);
  refused(f => { f.gateway.networks[0].payout.vaultDelay = 86_400; }, /убери payout\.vaultDelay/);
  refused(f => { f.gateway.networks[0].id = 'base'; }, /нужна сеть tron/);
  refused(f => { f.limits.casinoDay = '40'; }, /limits: playerDay не может быть больше casinoDay/);
  refused(f => { f.limits.casinoDay = '60'; }, /касса и кошелёк казино расходятся: всем игрокам за сутки в кассе 50.USDT, в кошельке казино 60.USDT/);
  refused(f => { f.gateway.networks[0].sweep.maxFeeGwei = '1'; }, /раздел gateway не принял платёжный сервис/);
  refused(f => { delete f.gateway.payoutSigner; }, /payoutSigner/);
  refused(f => { (f as Record<string, unknown>).safe = {}; }, /лишнее safe/);
});

test('the look sends nothing and says the numbers, the cost and the code', async t => {
  const s = await stage(t);
  assert.equal(await s.look(), 'look');
  assert.deepEqual([s.files(), s.node.sent, s.asked.some(a => a.path.includes('broadcast'))], [[], [], false]);
  assert.match(text(s), new RegExp('Владелец кошелька казино \\(телефон\\): ' + checksumAddress(KEYS.phone.address)));
  assert.match(text(s), new RegExp('Ключ выводов \\(Turnkey\\): ' + tronAddress(KEYS.payer.address)));
  assert.match(text(s), /Всегда остаётся в кошельке: 100.USDT/);
  assert.match(text(s), /Кошелёк казино: ещё нет\n  Фабрика адресов: ещё нет/);
  assert.match(text(s), /Разовый ключ развёртывания: 2000 TRX, на оставшиеся контракты нужно до \d{3},\d+ TRX/);
  assert.match(text(s), new RegExp('Код этого файла: ' + tronCode(s.settings)));
  // Neither the address of a node nor its key is ever printed.
  assert.doesNotMatch(text(s), /invalid|key-of-the-node/);
});

test('one run deploys both contracts, checks them in the final block and writes settings the payment service takes', async t => {
  const s = await stage(t), phone = phones(KEYS.phone);
  assert.equal(await s.send({ phone }), 'done', text(s));
  const journal = s.journal(), at = tronAddresses(s.settings.network, s.directory)!;
  assert.deepEqual([at, s.files(), s.node.sent.length], [{ vault: journal.vault.address, factory: journal.factory.address }, ['tron-rehearsal-contracts.json', 'tron-rehearsal-networks.json'], 2]);
  // The phone signed before anything was paid for: an order to nobody, with the code of the settings.
  assert.deepEqual([phone.seen.length, phone.seen[0].typedData.message.data, phone.seen[0].typedData.message.target], [1, '0x' + tronCode(s.settings), checksumAddress(KEYS.deployer.address)]);
  const networks = JSON.parse(s.read('tron-rehearsal-networks.json')), [chain] = networks.networks;
  assert.deepEqual([chain.factory, chain.treasury, chain.payout.vaultDelay, networks.gasPayer], [tronAddress(at.factory), tronAddress(at.vault), 86_400, checksumAddress(KEYS.gas.address)]);
  const config = paymentGatewayConfig({ NODE_ENV: 'test', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'f', CHAIN_GATEWAY_RPC_TRON_NILE_PRIMARY: 'https://one.invalid', CHAIN_GATEWAY_RPC_TRON_NILE_SECONDARY: 'https://two.invalid' },
    () => JSON.stringify(networks)).networks[0];
  assert.deepEqual([config.chainId, config.factory, config.treasury, config.payoutError, config.payout?.safe], [TRON_NILE_CHAIN_ID, at.factory, at.vault, undefined, { module: at.vault, delay: 86_400 }]);
  assert.match(text(s), /Условие политики Turnkey/);
  assert.match(text(s), /Вывод остаётся закрытым/);
  // Again: nothing is left to send, with the key or without it.
  s.lines.length = 0;
  assert.deepEqual([await s.send({ phone }), await s.look(), s.node.sent.length, phone.seen.length], ['done', 'done', 2, 1]);
  assert.match(text(s), /Всё уже развёрнуто, отправлять нечего/);
});

test('the same on the main network number, where the keys of the tests are refused and the coin is the real one', async t => {
  const s = await stage(t, { main: true });
  assert.equal(await s.send(), 'done', text(s));
  assert.deepEqual([s.files(), JSON.parse(s.read('tron-networks.json')).networks[0].id], [['tron-contracts.json', 'tron-networks.json'], 'tron']);
});

test('the wrong code, the wrong key, a phone that is not the owner and too little TRX send nothing', async t => {
  const s = await stage(t), nothing = () => assert.deepEqual([s.node.sent, s.files()], [[], []]);
  await assert.rejects(s.send({ code: '00000000' }), /Код 00000000 не от этого файла/);
  await assert.rejects(s.send({ key: KEYS.gas }), /Файл ключа не от адреса deployer/);
  await assert.rejects(s.send({ phone: async () => new Map() }), /Телефон не подтвердил/);
  nothing();
  const poor = await stage(t, { sun: 300n * TRX });
  await assert.rejects(poor.send(), /не хватает TRX/);
  assert.match(text(poor), /НЕ ХВАТАЕТ/);
  assert.deepEqual([poor.node.sent, poor.files()], [[], []]);
});

test('of several owners as many must sign as an order needs, and the rest are named as not checked', async t => {
  const second = wallet('launch second phone'), edit = (f: File) => { f.vault = { owners: [checksumAddress(KEYS.phone.address), checksumAddress(second.address), checksumAddress(wallet('third').address)], threshold: 2 }; };
  const s = await stage(t, { edit });
  await assert.rejects(s.send(), /Телефон не подтвердил/);
  assert.equal(await s.send({ phone: phones(KEYS.phone, second) }), 'done', text(s));
  assert.match(text(s), /Остальные владельцы не проверены/);
  assert.match(text(s), /Подписей для приказа: 2 из 3/);
});

test('an answer lost after the sending, or a run cut off, never deploys twice', async t => {
  const s = await stage(t);
  // Both nodes take the transaction and answer nothing; then the run dies while it waits.
  let taken = 0;
  s.trouble.lost = (_, path) => { if (path === 'wallet/broadcasthex') taken++; return false; };
  s.trouble.answer = (_, path, _body, own) => { if (path !== 'wallet/broadcasthex') return own; throw new TypeError('fetch failed'); };
  const die = new Error('cut off'), log = s.lines.push.bind(s.lines);
  s.lines.push = (...lines: string[]) => { if (/Жду окончательный блок/.test(lines[0])) throw die; return log(...lines); };
  await assert.rejects(s.send(), /cut off/);
  s.lines.push = log; s.trouble = Object.assign(s.trouble, { lost: undefined, answer: undefined });
  const first = s.journal().vault;
  assert.ok(first.id && taken === 2);
  // The next run needs no phone: it finds the same transaction and goes on with the factory.
  assert.equal(await s.send({ phone: async () => assert.fail('the phone has signed already') }), 'done', text(s));
  assert.deepEqual([s.journal().vault, s.node.sent.length, s.node.sent[0]], [first, 2, first.id]);
});

test('a run that finds its transaction in no block sends the same bytes again, and signs new ones only after their end', async t => {
  const s = await stage(t), release = s.node.hold();
  let lost = true;
  s.trouble.lost = (_, path) => lost && path === 'wallet/broadcasthex';
  s.lines.push = (...lines: string[]) => { if (/Жду окончательный блок/.test(lines[0])) throw new Error('cut off'); return Array.prototype.push.apply(s.lines, lines); };
  await assert.rejects(s.send(), /cut off/);
  const first = s.journal().vault;
  assert.equal(s.node.sent.length, 0);
  s.lines.push = Array.prototype.push;
  lost = false; release();
  assert.equal(await s.send(), 'done', text(s));
  assert.deepEqual([s.node.sent[0], s.node.sent.length], [first.id, 2]);

  // The blocks stay full until the transaction has ended: a new one is signed, the old one can never come.
  const full = await stage(t);
  const open = full.node.hold();
  full.clock.step = 60;
  const log = full.lines.push.bind(full.lines);
  full.lines.push = (...lines: string[]) => { if (/не попала в блок за свой срок/.test(lines[0])) { open(); full.clock.step = 3; } return log(...lines); };
  assert.equal(await full.send(), 'done', text(full));
  assert.equal(full.node.sent.length, 3);
  assert.notEqual(full.journal().vault.id, full.node.sent[0]);
  assert.match(text(full), /не попала в блок за свой срок и уже не попадёт, за неё ничего не списано/);
});

test('a creation the network fails is told with its cost, and the next run may start again', async t => {
  const s = await stage(t);
  // The energy gets dearer between the estimate and the block: the limit of the transaction is too small for it.
  s.trouble.answer = (_, path, _body, own) => { if (path === 'wallet/broadcasthex') s.node.energyPrice = 200n; return own; };
  await assert.rejects(s.send(), /Кошелёк казино: сеть отклонила транзакцию [0-9a-f]{64} \(OUT_OF_ENERGY\), списано \d+[,\d]* TRX, контракт не появился/);
  assert.equal(s.journal().vault, undefined);
  s.trouble.answer = undefined; s.node.energyPrice = 100n;
  await s.node.fund(KEYS.deployer.address, 1_000n * TRX);
  assert.equal(await s.send({ phone: async () => assert.fail('the phone has signed already') }), 'done', text(s));
});

/** Waits for blocks are short while `run` runs: the nodes will never agree. */
async function briefly(run: () => Promise<unknown>) {
  const { longestMs } = TRON_WAIT;
  TRON_WAIT.longestMs = 100;
  try { await run(); } finally { TRON_WAIT.longestMs = longestMs; }
}
const failed = (own: Record<string, unknown>) => own.id ? { ...own, result: 'FAILED', receipt: { result: 'REVERT' } } : own;

test('one node that calls a creation failed is not believed: nothing is forgotten and nothing is sent twice', async t => {
  const s = await stage(t);
  s.trouble.answer = (who, path, _body, own) => who === 'one' && path.endsWith('gettransactioninfobyid') ? failed(own) : own;
  await briefly(() => assert.rejects(s.send(), /узлы не показывают транзакцию [0-9a-f]{64} или говорят о ней разное/));
  const { vault } = s.journal();
  assert.ok(vault.id);
  s.trouble.answer = undefined;
  assert.equal(await s.send(), 'done', text(s));
  assert.deepEqual([s.journal().vault.id, s.node.sent.length], [vault.id, 2]);
  // The same after the deployment is finished: the run stops, and the orders still find the wallet.
  const at = tronAddresses(s.settings.network, s.directory);
  s.trouble.answer = (who, path, _body, own) => who === 'one' && path.endsWith('gettransactioninfobyid') ? failed(own) : own;
  await assert.rejects(s.send(), /Развёртывание уже закончено[\s\S]*Второй раз ничего не отправлено/);
  assert.deepEqual([tronAddresses(s.settings.network, s.directory), s.node.sent.length], [at, 2]);
});

test('nodes that forgot the old transactions, or both call them failed, do not make a second deployment', async t => {
  const s = await stage(t);
  await s.send();
  await s.later(3600);
  for (const answer of [() => ({}), failed]) {
    s.trouble.answer = (_, path, body, own) => path.endsWith('gettransactioninfobyid') ? answer(own) : own;
    assert.equal(await s.send(), 'done', text(s));
    // Without the code too nothing says where the contracts are, but the settings beside do say that they were there.
    s.trouble.answer = (_, path, body, own) => path.endsWith('gettransactioninfobyid') ? answer(own) : path === 'wallet/getcontractinfo' && body.value !== '41' + s.settings.network.token.contract.slice(2) ? {} : own;
    await assert.rejects(s.send(), /Развёртывание уже закончено/);
  }
  assert.equal(s.node.sent.length, 2);
});

test('one node without the old history does not stop a run whose contracts stand', async t => {
  const s = await stage(t);
  await s.send();
  s.trouble.answer = (who, path, _body, own) => who === 'one' && path.endsWith('gettransactioninfobyid') ? {} : own;
  // Not while the transaction could still be on its way.
  await assert.rejects(s.look(), /Развёртывание уже закончено/);
  await s.later(3600);
  assert.deepEqual([await s.look(), await s.send(), s.node.sent.length], ['done', 'done', 2]);
});

test('of two runs at once only one deploys', async t => {
  const s = await stage(t), phone = phones(KEYS.phone);
  await assert.rejects(s.send({ phone: async r => { assert.equal(await s.send(), 'done', text(s)); return phone(r); } }), /идёт ещё один запуск\. Ничего не отправлено/);
  assert.equal(s.node.sent.length, 2);
  assert.equal(await s.look(), 'done');
});

test('a node whose clock runs ahead cannot make a transaction that never ends', async t => {
  const s = await stage(t);
  s.trouble.answer = (who, path, _body, own) => {
    if (who !== 'one' || path !== 'walletsolidity/getnowblock') return own;
    const header = structuredClone(own) as { block_header: { raw_data: { timestamp: number } } };
    header.block_header.raw_data.timestamp += 365 * 86_400_000;
    return header;
  };
  await assert.rejects(s.send(), /окончательные блоки разошлись больше чем на пять минут\. Ничего не отправлено/);
  assert.deepEqual([s.journal().vault, s.node.sent.length], [undefined, 0]);
  s.trouble.answer = undefined;
  assert.equal(await s.send(), 'done', text(s));
});

test('energy dearer than the ceiling signs nothing', async t => {
  const s = await stage(t);
  s.node.energyPrice = 211n;
  await assert.rejects(s.look(), /Энергия в TRON подорожала: 211 sun/);
});

test('a node that refuses the transaction is named by its reason, and the same transaction goes out later', async t => {
  const s = await stage(t);
  s.node.refusal = { code: 'BANDWITH_ERROR' };
  await assert.rejects(s.send(), /сеть не приняла транзакцию, на ключе не хватает TRX/);
  const { id } = s.journal().vault;
  s.node.refusal = null;
  assert.equal(await s.send(), 'done', text(s));
  assert.equal(s.node.sent[0], id);
});

test('other numbers after the deployment, a lost journal and a broken one stop the run', async t => {
  const s = await stage(t);
  await s.send();
  const other = s.text(f => { f.limits.casinoDay = '60'; f.gateway.networks[0].payout.casinoDailyUnits = '60000000'; });
  await assert.rejects(s.send({ settings: other }), /с другими числами, чем сейчас в файле настроек/);
  // The settings of the cashier may change: the contracts stay, and the file already written is not touched.
  const cashier = s.text(f => { f.gateway.mistTrackDailyRequests = 50; });
  await assert.rejects(s.look(cashier), /уже есть, и в нём другие настройки/);
  const file = join(s.directory, 'tron-rehearsal-contracts.json'), kept = readFileSync(file, 'utf8');
  writeFileSync(file, kept.replace('"signed": "0x0a', '"signed": "0x0b'));
  await assert.rejects(s.look(), /Журнал развёртывания .* не читается/);
  const { unlinkSync } = await import('node:fs');
  unlinkSync(file);
  await assert.rejects(s.send(), /а журнала развёртывания нет: контракты уже стоят/);
  assert.equal(s.node.sent.length, 2);
});

test('settings are written only for a wallet that is as in the file, in the final block', async t => {
  const s = await stage(t);
  // The run dies before the last check; meanwhile the payout key pauses the wallet.
  s.trouble.answer = (_, path, body, own) => path === 'walletsolidity/triggerconstantcontract' && body.data === selector('orders()').slice(2) ? { Error: 'busy' } : own;
  await assert.rejects(s.send(), /Провайдер не ответил/);
  assert.equal(s.files().length, 1);
  s.trouble.answer = undefined;
  const { vault } = tronAddresses(s.settings.network, s.directory)!;
  await s.node.mine([{ to: vault, data: selector('pause()'), from: KEYS.payer.address }]);
  await assert.rejects(s.look(), /Кошелёк казино стоит на паузе\. Настройки не записаны/);
  assert.equal(s.files().length, 1);
});

test('two nodes of different networks, or of another one, stop everything', async t => {
  const s = await stage(t);
  s.trouble.answer = (who, path, _, own) => path === 'wallet/getblockbynum' && who === 'two' ? { blockID: '0'.repeat(56) + '2b6653dc' } : own;
  await assert.rejects(s.look(), /Провайдер отвечает номером сети 3448148188 и 728126428 вместо 3448148188/);
});

test('the condition for Turnkey names the vault, the three calls and the highest fee', () => {
  const vault = '0x7000000000000000000000000000000000000007', policy = turnkeyTronPolicy(vault, 84_000_000n);
  assert.equal(policy, `tron.tx.contract[0].type == 'TriggerSmartContract' && tron.tx.contract[0].contract_address == '${tronAddress(vault)}' && tron.tx.contract[0].call_value == 0 && tron.tx.fee_limit <= 84000000`
    + ` && (tron.tx.contract[0].data[0..8] == '${selector('pay(uint64,bytes32,bytes32,address,uint128,uint64)').slice(2)}' || tron.tx.contract[0].data[0..8] == '${selector('skip(uint64)').slice(2)}'`
    + ` || tron.tx.contract[0].data == '${selector('pause()').slice(2)}')`);
  assert.equal(readTronAddress(tronAddress(vault)), vault);
});
