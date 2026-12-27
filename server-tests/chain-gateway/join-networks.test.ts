import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { joinNetworks, nodeVariables, report, serviceConfig } from '../../scripts/crypto-gateway/join-networks';
import { complete, launchSettings, type Row } from '../../scripts/crypto-gateway/mainnet-launch';
import { completeTron, tronSettings } from '../../scripts/crypto-gateway/tron-launch';
import { filled, NETWORK_EXAMPLES, newKeys } from './launch-fixture';
import type { UsdtNetwork } from './safe-fixture';
import { filled as filledTron } from './tron-launch-fixture';

const at = (n: number) => '0x' + n.toString(16).padStart(40, '0'), keys = newKeys();
/** The files the launches write, as three runs with the same keys would. */
const base = (() => { const s = launchSettings(filled(keys)); return complete(s.gateway, { safe: at(0xa1), module: at(0xa2), factory: at(0xa3) } as never, s.delay); })();
const shared = Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'networks'));
const ethereum = (() => { const s = launchSettings(filled(keys, undefined, false, 'ethereum')); return { ...complete(s.gateway, { safe: at(0xb1), module: at(0xb2), factory: at(0xb3) } as never, s.delay), ...shared }; })();
const tron = (() => { const s = tronSettings(filledTron()); return { ...completeTron(s.gateway, { vault: at(0xc1), factory: at(0xc2) }, s.delay), ...shared }; })();
const file = (name: string, row: unknown) => ({ name, text: JSON.stringify(row) });
const edited = (row: Row, edit: (copy: any) => void) => { const copy = structuredClone(row); edit(copy); return copy; };

test('three launches become one file the service takes, with every network as it was', () => {
  const joined = joinNetworks([file('base', base), file('ethereum', ethereum), file('tron', tron)]), config = serviceConfig(joined), lines: string[] = [];
  assert.deepEqual(config.networks.map(n => n.id), ['base', 'ethereum', 'tron']);
  assert.deepEqual(joined.networks, [base, ethereum, tron].flatMap(row => row.networks as Row[]));
  assert.deepEqual(Object.keys(joined).sort(), Object.keys(base).sort());
  report(config, line => lines.push(line));
  const text = lines.join('\n').replace(/\u00a0/g, ' '), day = config.networks.reduce((sum, n) => sum + n.payout!.casinoDailyUnits, 0n) / 1_000_000n;
  assert.match(text, new RegExp(`Лимиты сетей складываются\\. За 24 часа из всех кошельков казино может уйти до ${day.toLocaleString('ru-RU').replace(/\u00a0/g, ' ')} \\$`));
  assert.match(text, /TRON, номер 728126428, USDT\n {2}Кошелёк казино: T\w{33}\n/);
  assert.match(text, /Монеты на комиссии нужны в каждой сети: ETH, TRX\./);
  for (const id of ['base', 'ethereum', 'tron']) for (const name of nodeVariables(id)) assert.ok(text.includes('  ' + name), name);
  assert.equal(nodeVariables('tron')[3], 'CHAIN_GATEWAY_RPC_TRON_SECONDARY_SPARE_FILE');
  // The chat of the owner and the identifiers of Turnkey are in the file and not on the screen.
  for (const hidden of [(base.telegram as Row).chatId, (base.turnkey as Row).organizationId]) assert.ok(hidden && !text.includes(String(hidden)));
});

test('the files of the rehearsals become one file for the server on test coins, and never together with a real network', () => {
  const s = launchSettings(filled(keys), true), v = tronSettings(filledTron(), true);
  const sepolia = { ...complete(s.gateway, { safe: at(0xa1), module: at(0xa2), factory: at(0xa3) } as never, s.delay), ...shared };
  const others = (Object.keys(NETWORK_EXAMPLES) as UsdtNetwork[]).map(id => { const o = launchSettings(filled(keys, undefined, false, id), true); return file(id, { ...complete(o.gateway, { safe: at(0xa1), module: at(0xa2), factory: at(0xa3) } as never, o.delay), ...shared }); });
  const nile = { ...completeTron(v.gateway, { vault: at(0xc1), factory: at(0xc2) }, v.delay), ...shared };
  assert.deepEqual(serviceConfig(joinNetworks([file('sepolia', sepolia), file('nile', nile)])).networks.map(n => n.id), ['base-sepolia', 'tron-nile']);
  assert.deepEqual(serviceConfig(joinNetworks([file('sepolia', sepolia), ...others, file('nile', nile)])).networks.map(n => n.id), ['base-sepolia', 'ethereum-sepolia', 'optimism-sepolia', 'bnb-testnet', 'polygon-amoy', 'arbitrum-sepolia', 'avalanche-fuji', 'tron-nile']);
  assert.throws(() => serviceConfig(joinNetworks([file('base', base), file('nile', nile)])), /Платёжный сервис не принял бы этот файл/);
});

test('one network alone is a file too and says nothing of sums', () => {
  const lines: string[] = [];
  report(serviceConfig(joinNetworks([file('tron', tron)])), line => lines.push(line));
  assert.doesNotMatch(lines.join('\n'), /складываются/);
});

test('what is common to all networks must be the same, and the difference is named without its value', () => {
  const other = edited(ethereum, row => { row.telegram.chatId = '777000222'; row.gasPayer = at(0xdd); delete row.payoutSigner; });
  assert.throws(() => joinNetworks([file('base', base), file('ethereum', other)]), (error: Error) => {
    assert.match(error.message, /^ethereum и base расходятся в общих разделах: /);
    for (const key of ['telegram', 'gasPayer', 'payoutSigner']) assert.ok(error.message.includes(key), key);
    return !error.message.includes('777000222');
  });
  // The order of the keys means nothing.
  const turned = Object.fromEntries(Object.entries(ethereum).reverse());
  assert.equal((joinNetworks([file('base', base), file('ethereum', turned)]).networks as Row[]).length, 2);
});

test('a network twice, the wrong file and a file the service would refuse are named', () => {
  assert.throws(() => joinNetworks([file('one', base), file('two', base)]), /Сеть Base есть и в one, и в two\./);
  assert.throws(() => joinNetworks([file('launch', { deployer: at(1), safe: {}, module: {}, gateway: base })]), /launch: это не файл сетей/);
  assert.throws(() => joinNetworks([file('draft', launchSettings(filled(keys)).gateway)]), /draft: у сети нет адреса фабрики/);
  assert.throws(() => joinNetworks([{ name: 'broken', text: '{' }]), /broken: .*не читается как JSON/);
  assert.throws(() => serviceConfig(edited(base, row => { row.networks[0].tokens[0].contract = at(5); })), /Платёжный сервис не принял бы этот файл: Only the approved coin/);
  assert.throws(() => serviceConfig(edited(base, row => { delete row.playerDailyWithdrawals; })), /playerDailyWithdrawals is required/);
  assert.throws(() => serviceConfig(edited(base, row => { delete row.networks[0].payout; })), /Base: вывод был бы выключен/);
  assert.throws(() => serviceConfig(edited(base, row => { row.networks[0].payout.maxUnits = '0'; })), /Base: вывод был бы выключен/);
});

test('the command writes a closed new file outside the repository and never over another one', t => {
  const folder = mkdtempSync(join(tmpdir(), 'royal-join-')), root = fileURLToPath(new URL('../../', import.meta.url));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/crypto-gateway/join-networks.ts', ...args], { cwd: root, encoding: 'utf8' });
  writeFileSync(join(folder, 'base.json'), JSON.stringify(base));
  writeFileSync(join(folder, 'tron.json'), JSON.stringify(tron));
  const out = join(folder, 'networks.json'), done = run(out, join(folder, 'base.json'), join(folder, 'tron.json'));
  assert.equal(done.status, 0, done.stderr);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).networks.length, 2);
  const again = run(out, join(folder, 'base.json'));
  assert.deepEqual([again.status, /уже есть, он не тронут/.test(again.stderr)], [2, true]);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).networks.length, 2);
  assert.equal(run(join(root, 'networks.json'), join(folder, 'base.json')).status, 2);
  assert.equal(run(out).status, 2);
  assert.match(run(join(folder, 'new.json'), join(folder, 'none.json')).stderr, /none\.json не читается/);
});
