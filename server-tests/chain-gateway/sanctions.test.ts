import { tronAddress } from '../../server/chain-gateway/tron';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { createOfficialSanctions } from '../../server/payments/runtime';
import { sanctionsSettings, type ChainGatewayConfig, type ChainNetwork, type ChainSanctionsSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, startChainGatewayWorker, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { fetchSanctionsList, OfficialSanctions, SANCTIONS_CHECK_MS, SANCTIONS_FIRST_MS, SANCTIONS_MAX_ADDRESSES, SANCTIONS_MAX_BYTES, SANCTIONS_REMOVED_MS, SANCTIONS_RETRY_MAX_MS, SANCTIONS_SOURCES,
  SANCTIONS_UNMARKED_CHECK_MS, SanctionsDocumentReader, SanctionsFault, SanctionsScreen } from '../../server/chain-gateway/sanctions';
import { CHAIN_SANCTIONS_FROZEN_DAYS, chainAlertText, chainAttention, chainPayoutBlockText, chainSanctionsLines, type ChainAlertRow, type ChainGatewayStatus,
  type ChainSanctionsListId } from '../../src/shared/chainGatewayAdmin';

// The official sanctions lists: what a document is read into, which documents are refused, when payouts stop trusting a copy and what the
// owner hears. The documents are made here in the publishers' form; nothing reaches a publisher.

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, START = Date.UTC(2026, 11, 18, 9);
const address = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const directory = mkdtempSync(join(tmpdir(), 'royal-sanctions-'));
after(() => rmSync(directory, { recursive: true, force: true }));

/** The SDN list: every address in an id of its own, as «Digital Currency Address - ETH». */
function ofac(addresses: string[], { day = '12/17/2026', entries = 5000, total = entries }: { day?: string; entries?: number; total?: number } = {}) {
  const id = (a: string, i: number) => `<id><uid>${i}</uid><idType>Digital Currency Address - ${['ETH', 'USDT', 'ARB'][i % 3]}</idType><idNumber>${a}</idNumber></id>`;
  const list = Array.from({ length: entries }, (_, i) => `  <sdnEntry>\r\n    <uid>${i}</uid>\r\n    <lastName>ИМЯ ${i}</lastName>${addresses[i] ? `<idList>${id(addresses[i], i)}</idList>` : ''}\r\n  </sdnEntry>`);
  return `<?xml version="1.0" standalone="yes"?>\r\n<sdnList xmlns="https://sanctionslistservice.ofac.treas.gov/x">\r\n  <publshInformation>\r\n    <Publish_Date>${day}</Publish_Date>\r\n`
    + `    <Record_Count>${total}</Record_Count>\r\n  </publshInformation>\r\n${list.join('\r\n')}\r\n</sdnList>`;
}
/** The UK list: addresses stand in free text. */
function uk(addresses: string[], { day = '17/12/2026', entries = 1000 } = {}) {
  return `\ufeff<?xml version="1.0" encoding="utf-8"?>\n<Designations xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n  <DateGenerated>${day}</DateGenerated>\n`
    + Array.from({ length: entries }, (_, i) => `  <Designation>\n    <UniqueID>AFG${i}</UniqueID>\n${i === 7 ? `<OtherInformation>Crypto wallets: (1) ETH: ${addresses.join(' (2) BNB: ')}and others</OtherInformation>` : ''}  </Designation>\n`).join('')
    + '</Designations>\n';
}

const NETWORK: ChainNetwork = { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: '0xfac7000000000000000000000000000000000001', blockSeconds: 2, maxBlockRange: 500,
  lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: '0x0000000000000000000000000000000000c0ffee', decimals: 6, currency: 'USD' }], primaryRpc: 'https://a.example',
  secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 } };

/** A publisher: the current document of each list, what it answers with, and what it was asked. */
class Publisher {
  documents: Record<ChainSanctionsListId, string> = { ofac: ofac([address(1), address(2)]), uk: uk([address(3)]) };
  failing: Partial<Record<ChainSanctionsListId, Error | number>> = {};
  /** Where OFAC's own address leads, hop by hop; every place asked, in order. */
  hops: string[] = ['https://storage.publisher.example/sdn?signature=1']; places: string[] = [];
  marks = true; asked: { id: string; etag: string | null; status: number }[] = [];
  fetch = (async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'manual');
    this.places.push(url);
    const hop = url === SANCTIONS_SOURCES.ofac.url ? 0 : this.hops.indexOf(url) + 1;
    if (url !== SANCTIONS_SOURCES.uk.url && hop < this.hops.length) return new Response('moved', { status: 302, headers: { location: this.hops[hop] } });
    const id = url === SANCTIONS_SOURCES.uk.url ? 'uk' : 'ofac', etag = new Headers(init.headers).get('if-none-match');
    const fail = this.failing[id], text = this.documents[id], mark = `"${text.length}-${text.slice(100, 400).length}-${Buffer.from(text).reduce((a, b) => (a * 31 + b) >>> 0, 7)}"`;
    if (fail instanceof Error) { this.asked.push({ id, etag, status: 0 }); throw fail; }
    const status = fail ?? (etag === mark ? 304 : 200);
    this.asked.push({ id, etag, status });
    // Chunks of odd sizes cut tags, addresses and letters anywhere.
    const bytes = Buffer.from(text), body = status === 304 ? null : new ReadableStream<Uint8Array>({ start(c) {
      for (let at = 0, size = 1; at < bytes.length; at += size, size = (size * 7 + 13) % 9973 + 1) c.enqueue(bytes.subarray(at, at + size));
      c.close();
    } });
    return new Response(body, { status, headers: this.marks ? { etag: mark } : {} });
  }) as unknown as typeof fetch;
}

async function fixture(settings: ChainSanctionsSettings = { lists: ['ofac', 'uk'], maxAgeHours: 72 }, config: Partial<ChainGatewayConfig> = {}) {
  const db = new PostgresDatabase(':memory:');
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = START;
  const wallet = new CryptoStore(db, outbox.ready, () => clock,
    change => outbox.record(change), true);
  const store = new ChainDepositStore(wallet, { enabled: true, minDepositUnits: 1_000_000n, networks: [NETWORK], sanctions: settings, ...config },
    () => { throw new Error('no provider here'); }, () => clock, () => {});
  const alerts: ChainAlertInput[] = [], report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
  await store.ready;
  const publisher = new Publisher(), log: string[] = [];
  const open = () => new OfficialSanctions(store, db, settings, publisher.fetch, () => clock, line => log.push(line));
  const f = { db, store, wallet, publisher, log, alerts, open, lists: open(), get now() { return clock; },
    async step(ms = 0) { clock += ms; alerts.length = 0; await f.lists.step(); return alerts.map(a => [a.code, a.subject]); },
    states: () => Object.fromEntries(f.lists.status().map(l => [l.list, l.state])), close: () => db.close() };
  return f;
}
const text = (alert: ChainAlertInput) => chainAlertText({ id: 1, day: '', network: alert.network, key: '', code: alert.code, params: alert.params ?? {}, firstAt: 0, lastAt: 0,
  repeats: 1 } as ChainAlertRow, '', String);

test('every 0x address of a list counts, in any field, currency and case, however the document is cut on its way', async () => {
  const publisher = new Publisher(), mixed = '0x7FF9cFad3877F21d41Da833E2F775dB0569eE3D9';
  publisher.documents.ofac = ofac([address(1), mixed, address(1), address(2) + 'ff']);
  const us = (await fetchSanctionsList('ofac', null, undefined, publisher.fetch))!;
  assert.deepEqual(us.document, { addresses: [address(1), address(2), mixed.toLowerCase()], entries: 5000, published: '2026-12-17' });
  publisher.documents.uk = uk([mixed, '0X' + 'AB'.repeat(20)], { day: '09/11/2026' });
  const gb = (await fetchSanctionsList('uk', null, undefined, publisher.fetch))!;
  assert.deepEqual(gb.document, { addresses: [mixed.toLowerCase(), '0x' + 'ab'.repeat(20)], entries: 1000, published: '2026-11-09' }, 'day first, also when an address runs into the next word');
  assert.equal(await fetchSanctionsList('uk', gb.etag, undefined, publisher.fetch), null, 'the same document is not sent again');
  for (const size of [1, 7, 4095, 4096]) {
    const reader = new SanctionsDocumentReader(SANCTIONS_SOURCES.uk), bytes = Buffer.from(publisher.documents.uk);
    for (let at = 0; at < bytes.length; at += size) reader.push(bytes.subarray(at, at + size));
    assert.deepEqual(reader.end(), gb.document, 'cut by ' + size);
  }
});

test('an address of TRON is the same key in other letters: it is kept as 0x and refused on every network; a mistyped one is no address', async () => {
  const publisher = new Publisher(), one = '0x7ff9cfad3877f21d41da833e2f775db0569ee3d9', two = '0x' + 'ab'.repeat(20), text = tronAddress(two);
  publisher.documents.ofac = ofac([address(1), tronAddress(one), 'T' + text + '9', text.slice(0, -1) + (text.endsWith('a') ? 'b' : 'a')]);
  assert.deepEqual((await fetchSanctionsList('ofac', null, undefined, publisher.fetch))!.document.addresses, [address(1), one, two]);
});

test('a document that is not the whole list is refused with a fixed code', async () => {
  const publisher = new Publisher(), good = ofac([address(1)]);
  const fault = async (id: ChainSanctionsListId = 'ofac') => {
    try { await fetchSanctionsList(id, null, undefined, publisher.fetch, 200); return 'accepted'; } catch (error) { assert.ok(error instanceof SanctionsFault); return error.fault; }
  };
  assert.equal(await fault(), 'accepted');
  for (const [name, document, expected] of [
    ['cut in the middle', good.slice(0, good.length / 2), 'invalid'], ['cut after an entry', good.replace('\r\n</sdnList>', ''), 'invalid'],
    ['an entry missing', ofac([address(1)], { total: 5001 }), 'invalid'], ['no record count', good.replace('<Record_Count>5000</Record_Count>', ''), 'invalid'],
    ['a stub', ofac([address(1)], { entries: 4999 }), 'invalid'], ['a short page', ofac([address(1)], { entries: 3 }), 'invalid'], ['a web page', '<!DOCTYPE html>' + '<p>sdnList</p>'.repeat(9000) + '</sdnList>', 'invalid'],
    ['another list', uk([address(1)]), 'invalid'], ['no date', good.replace('12/17/2026', ''), 'invalid'], ['an impossible date', good.replace('12/17/2026', '17/12/2026'), 'invalid'],
    ['two lists', good + good, 'invalid'], ['no tags', 'a'.repeat(2 * 1024 * 1024), 'invalid'], ['nothing', '', 'invalid'], ['no addresses', ofac([]), 'empty'],
  ] as const) { publisher.documents.ofac = document; assert.equal(await fault(), expected, name); }
  publisher.documents.uk = uk([]);
  assert.equal(await fault('uk'), 'accepted', 'the UK list names few addresses and may name none');
  publisher.documents.ofac = good;
  publisher.failing.ofac = new TypeError('fetch failed https://secret.example'); assert.equal(await fault(), 'unreachable');
  for (const status of [403, 404, 500, 206]) { publisher.failing.ofac = status; assert.equal(await fault(), 'refused', String(status)); }
  delete publisher.failing.ofac;
  const ends = Array.from({ length: SANCTIONS_MAX_ADDRESSES - 1 }, (_, i) => address(i + 10)), long = ofac(Array.from({ length: 5000 }, (_, i) => address(i + 1)));
  publisher.documents.ofac = long.replace('</sdnList>', ends.join(' ') + '</sdnList>');
  assert.equal(await fault(), 'too-large', 'a document of addresses');
  publisher.documents.ofac = good.replaceAll('12/17/2026', '02/31/2026'); assert.equal(await fault(), 'invalid', 'a day that does not exist');
  const reader = new SanctionsDocumentReader(SANCTIONS_SOURCES.ofac);
  reader.push(Buffer.from(good.slice(0, 5000)));
  assert.throws(() => reader.push(new Uint8Array(SANCTIONS_MAX_BYTES)), { fault: 'too-large' });
  const silent = ((_: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch;
  await assert.rejects(fetchSanctionsList('ofac', null, undefined, silent, 20), { fault: 'timeout' });
});

test('a redirect is followed only to a public name over https, and is not asked otherwise', async () => {
  const publisher = new Publisher(), run = async (...hops: string[]) => {
    publisher.hops = hops; publisher.places = [];
    try { await fetchSanctionsList('ofac', null, undefined, publisher.fetch); return 'accepted'; } catch (error) { assert.ok(error instanceof SanctionsFault); return error.fault; }
  };
  assert.equal(await run('https://a.example/1', 'https://b.example/2', 'https://c.example/3'), 'accepted');
  assert.equal(await run('https://a.example/1', 'https://b.example/2', 'https://c.example/3', 'https://d.example/4'), 'refused');
  for (const bad of ['http://storage.example/x', 'https://database/x', 'https://127.0.0.1/x', 'https://2130706433/x', 'https://[::1]/x', 'https://royal.payment_bridge/x', 'https://storage.example:5432/x',
    'file:///etc/hosts']) {
    assert.equal(await run(bad), 'refused', bad);
    assert.deepEqual(publisher.places, [SANCTIONS_SOURCES.ofac.url], bad);
  }
});

test('the lists are read at the start, asked again every hour and read again only when they changed', async () => {
  const f = await fixture();
  assert.deepEqual(f.states(), { ofac: 'none', uk: 'none' });
  assert.equal(f.lists.check(address(9)), 'failed', 'before the first download nothing passes');
  assert.deepEqual(await f.step(), []);
  assert.deepEqual([address(1), address(3), address(1).toUpperCase().replace('0X', '0x'), address(9)].map(a => f.lists.check(a)), [true, true, true, false]);
  await f.step(SANCTIONS_CHECK_MS - 1);
  assert.equal(f.publisher.asked.length, 2);
  await f.step(1);
  assert.deepEqual(f.publisher.asked.slice(2).map(a => a.status), [304, 304]);
  assert.deepEqual(f.lists.status().map(l => l.checkedAt), [f.now, f.now], 'a confirmed copy is as good as a new one');
  f.publisher.documents.ofac = ofac([address(1), address(9)], { day: '12/18/2026' });
  await f.step(SANCTIONS_CHECK_MS);
  assert.deepEqual([address(9), address(7)].map(a => f.lists.check(a)), [true, false]);
  assert.equal(f.lists.status()[0].published, '2026-12-18');
  // A server without marks sends the whole list each time: it is asked less often.
  f.publisher.marks = false; f.publisher.documents.ofac = ofac([address(1), address(8)], { day: '12/18/2026' });
  await f.step(SANCTIONS_CHECK_MS);
  f.publisher.asked.length = 0;
  await f.step(SANCTIONS_UNMARKED_CHECK_MS - 1);
  assert.deepEqual(f.publisher.asked.map(a => a.id), ['uk']);
  await f.step(1);
  assert.deepEqual(f.publisher.asked.filter(a => a.id === 'ofac'), [{ id: 'ofac', etag: null, status: 200 }]);
  await f.close();
});

test('a restart goes on with the saved copy, and a damaged or older reading of it is done again', async () => {
  const f = await fixture();
  await f.step();
  f.publisher.failing = { ofac: new TypeError('down'), uk: 503 };
  f.lists = f.open();
  await f.step(MINUTE);
  assert.deepEqual(f.states(), { ofac: 'fresh', uk: 'fresh' });
  assert.deepEqual([f.lists.check(address(1)), f.lists.check(address(9)), f.publisher.asked.length], [true, false, 2], 'nothing was asked');
  assert.equal(f.lists.status()[0].checkedAt, START, 'the age goes on from the last confirmation');
  f.publisher.failing = {};
  await f.step(SANCTIONS_CHECK_MS);
  const confirmed = f.now;
  f.lists = f.open();
  await f.step(MINUTE);
  assert.deepEqual(f.lists.status().map(l => l.checkedAt), [confirmed, confirmed], 'also when the publisher only said that nothing changed');
  await f.db.prepare(`UPDATE chain_sanctions_lists SET reader=0 WHERE list='ofac'`).run();
  await f.db.prepare(`UPDATE chain_sanctions_lists SET addresses='0x1' WHERE list='uk'`).run();
  f.lists = f.open();
  await f.step();
  assert.deepEqual(f.publisher.asked.slice(4).map(a => [a.id, a.etag, a.status]).sort(), [['ofac', null, 200], ['uk', null, 200]]);
  await f.close();
});

test('a restart neither reads a list without a mark again at once nor trusts a damaged record of removed addresses', async () => {
  const f = await fixture({ lists: ['ofac'], maxAgeHours: 72 });
  f.publisher.marks = false;
  await f.step();
  f.lists = f.open();
  await f.step(SANCTIONS_CHECK_MS);
  assert.equal(f.publisher.asked.length, 1);
  await f.db.prepare(`UPDATE chain_sanctions_lists SET removed='0x1 soon'`).run();
  f.publisher.failing.ofac = 503;
  f.lists = f.open();
  await f.step(MINUTE);
  assert.deepEqual([f.publisher.asked.length, f.states().ofac], [2, 'none']);
  await f.close();
});

test('a list that is not confirmed warns after a third of its allowed age and then holds every payout, but still refuses its own addresses', async () => {
  const f = await fixture();
  await f.step();
  f.publisher.failing = { ofac: new TypeError('down') };
  await f.step(SANCTIONS_CHECK_MS);
  const waits: number[] = [];
  for (let i = 0; i < 9; i++) { waits.push(Date.parse(/next try at (\S+)/.exec(f.log.at(-1)!)![1]) - f.now); await f.step(waits.at(-1)!); }
  assert.deepEqual(waits.map(ms => ms / MINUTE), [1, 2, 4, 8, 16, 32, 60, 60, 60]);
  assert.equal(SANCTIONS_RETRY_MAX_MS, 60 * MINUTE);
  assert.deepEqual([f.states(), await f.step()], [{ ofac: 'fresh', uk: 'fresh' }, []], 'a few hours are no news');
  assert.deepEqual(await f.step(START + 24 * HOUR - f.now), [['sanctions-late', 'ofac']]);
  assert.match(text(f.alerts[0]).title, /^Санкционный список OFAC \(США\) не обновляется с 18\.12, 12:00 по Москве: сайт издателя недоступен\.$/);
  assert.match(text(f.alerts[0]).advice, /Если список не обновится до 21\.12, 12:00 по Москве, выводы остановятся/);
  assert.equal(f.lists.check(address(9)), false, 'the copy still works');
  assert.deepEqual(await f.step(START + 72 * HOUR - 1 - f.now), [['sanctions-late', 'ofac']]);
  assert.equal(f.lists.check(address(9)), false);
  assert.deepEqual(await f.step(1), [['sanctions-stale', 'ofac']]);
  assert.match(text(f.alerts[0]).title, /устарел, последнее обновление 18\.12, 12:00 по Москве: сайт издателя недоступен\.$/);
  assert.deepEqual([f.lists.check(address(9)), f.lists.check(address(1)), f.lists.check(address(3))], ['failed', true, true]);
  f.publisher.failing = {};
  assert.deepEqual(await f.step(HOUR), []);
  assert.equal(f.lists.check(address(9)), false, 'one good answer is enough');
  assert.equal(f.lists.status()[0].fault, null);
  await f.close();
});

test('an older document, a date of the future and a broken one keep the copy', async () => {
  const f = await fixture({ lists: ['ofac'], maxAgeHours: 72 });
  await f.step();
  for (const [document, fault] of [[ofac([address(5)], { day: '12/16/2026' }), 'older'], [ofac([address(5)], { day: '12/19/2026' }), 'invalid'],
    [ofac([address(5)]).slice(0, -20), 'invalid'], [ofac([]), 'empty']] as const) {
    f.publisher.documents.ofac = document;
    await f.step(2 * HOUR);
    const [list] = f.lists.status();
    assert.deepEqual([list.fault, list.published, list.count, list.checkedAt, f.lists.check(address(1)), f.lists.check(address(5))], [fault, '2026-12-17', 2, START, true, false], fault);
  }
  await f.close();
});

test('the owner hears of a list that was never read, one without new publications and every address taken off, which stays refused for a week', async () => {
  const many = Array.from({ length: 40 }, (_, i) => address(i + 1)), f = await fixture({ lists: ['ofac'], maxAgeHours: 72 });
  f.publisher.failing.ofac = 403;
  assert.deepEqual(await f.step(), []);
  assert.deepEqual(await f.step(SANCTIONS_FIRST_MS), [['sanctions-stale', 'ofac']]);
  assert.match(text(f.alerts[0]).title, /не загружен: сайт издателя отказал в файле\.$/);
  f.publisher.failing = {}; f.publisher.documents.ofac = ofac(many);
  assert.deepEqual(await f.step(HOUR), []);
  f.publisher.documents.ofac = ofac(many.slice(1), { day: '12/18/2026' });
  assert.deepEqual(await f.step(HOUR), [['sanctions-removed', 'ofac']]);
  assert.match(text(f.alerts[0]).title, /убрали 1 из 40 адресов, осталось 39\.$/);
  assert.match(text(f.alerts[0]).advice, /До 25\.12, 14:30 по Москве выводы на эти адреса ещё отклоняются/);
  const first = f.now;
  f.publisher.documents.ofac = ofac([...many.slice(3), address(100)], { day: '12/18/2026' });
  assert.deepEqual(await f.step(HOUR), [['sanctions-removed', 'ofac']]);
  assert.match(text(f.alerts[0]).title, /убрали 2 из 39 адресов, осталось 38\.$/);
  // One of them comes back, and a restart forgets neither of the others.
  f.publisher.documents.ofac = ofac([...many.slice(2), address(100)], { day: '12/18/2026' });
  assert.deepEqual(await f.step(HOUR), []);
  f.lists = f.open();
  await f.step(first + SANCTIONS_REMOVED_MS - 1 - f.now);
  assert.deepEqual(many.slice(0, 3).map(a => f.lists.check(a)), [true, true, true]);
  await f.step(1);
  assert.deepEqual(many.slice(0, 3).map(a => f.lists.check(a)), [false, true, true]);
  f.publisher.documents.ofac = ofac([...many.slice(2), address(101)], { day: '12/18/2026' });
  await f.step(HOUR);
  assert.deepEqual([many[0], many[1], many[2], address(100)].map(a => f.lists.check(a)), [false, false, true, true]);
  assert.equal((await f.db.prepare('SELECT removed FROM chain_sanctions_lists').get())!.removed, address(100) + ' ' + f.now, 'the old ones are forgotten');
  const quiet = Date.parse('2026-12-18') + CHAIN_SANCTIONS_FROZEN_DAYS * DAY;
  assert.deepEqual(await f.step(quiet - HOUR - f.now), []);
  assert.deepEqual(await f.step(HOUR), [['sanctions-late', 'ofac']]);
  assert.match(text(f.alerts[0]).title, /нет новых публикаций с 18\.12\.2026\.$/);
  assert.equal(f.lists.check(address(200)), false);
  await f.close();
});

test('the official lists and the owner\'s own file work together: a hit in either counts, a fault of either holds', async () => {
  const f = await fixture(), path = join(directory, 'own');
  writeFileSync(path, address(50) + '\n');
  const own = new SanctionsList(path, () => f.now), screen = new SanctionsScreen(own, f.lists), alone = new SanctionsScreen(new SanctionsList(undefined), f.lists);
  assert.deepEqual([screen.check(address(50)), screen.check(address(9)), screen.fault(), alone.check(address(9))], [true, 'failed', 'stale', 'failed']);
  await f.step();
  assert.deepEqual([screen.check(address(50)), screen.check(address(1)), screen.check(address(9)), screen.fault()], [true, true, false, null]);
  assert.deepEqual([alone.check(address(50)), alone.check(address(1)), alone.fault()], [false, true, null]);
  assert.deepEqual([own.fault(), new SanctionsList(undefined).fault()], ['lists', 'lists'], 'a file nobody updates never opens a production network');
  writeFileSync(path, 'broken\n');
  await f.step(2 * MINUTE);
  assert.deepEqual([screen.check(address(1)), screen.check(address(9)), screen.fault(), own.fault()], [true, 'failed', 'file', 'file']);
  assert.deepEqual([screen.status().lists!.length, screen.status().configured], [2, true]);
  await f.close();
});

test('the cabinet shows each list, its age and what holds payouts', async () => {
  const f = await fixture();
  const lines = () => chainSanctionsLines({ configured: false, count: null, fileAt: null, loadedAt: null, error: null, lists: f.lists.status() }, at => new Date(at).toISOString().slice(0, 16));
  const attention = () => chainAttention({ enabled: true, networks: [], reviews: [], alerts: [], payouts: { networks: [], approvals: [], approvalTotal: 0, recent: [],
    sanctions: { configured: false, count: null, fileAt: null, loadedAt: null, error: null, lists: f.lists.status() } } } as unknown as ChainGatewayStatus, f.now).map(i => [i.level, i.text]);
  assert.deepEqual([lines()[0], attention()], [{ failed: false, text: 'Санкционный список OFAC (США): загружается.' }, []]);
  await f.step();
  assert.deepEqual(lines(), [{ failed: false, text: 'Санкционный список OFAC (США): адресов 2, публикация 17.12.2026, сверен 2026-12-18T09:00.' },
    { failed: false, text: 'Санкционный список Великобритании: адресов 1, публикация 17.12.2026, сверен 2026-12-18T09:00.' }]);
  f.publisher.failing.uk = new TypeError('down');
  await f.step(30 * HOUR);
  assert.match(lines()[1].text, /Не обновляется, сайт издателя недоступен: с 2026-12-21T09:00 выводы остановятся\.$/);
  assert.deepEqual(attention(), [['warning', 'Санкционный список Великобритании давно не обновлялся.']]);
  await f.step(50 * HOUR);
  assert.match(lines()[1].text, /Устарел, сайт издателя недоступен: выводы ждут\.$/);
  assert.deepEqual(attention(), [['critical', 'Санкционный список Великобритании устарел, выводы ждут.']]);
  assert.deepEqual(chainSanctionsLines({ configured: false, count: null, fileAt: null, loadedAt: null, error: null }, String), [{ failed: false, text: 'Санкционные списки не заданы.' }]);
  assert.deepEqual(chainSanctionsLines({ configured: true, count: 3, fileAt: 5, loadedAt: 5, error: null }, String), [{ failed: false, text: 'Свой санкционный список: адресов 3, файл от 5.' }]);
  for (const detail of ['lists', 'file', 'stale', 'odd', null]) assert.match(chainPayoutBlockText('sanctions', detail), /анкционн/);
  await f.close();
});

test('the settings block is exact, and the service keeps lists only with it and an enabled gateway', async () => {
  assert.deepEqual(sanctionsSettings({ lists: ['uk', 'ofac'], maxAgeHours: 24 }), { lists: ['uk', 'ofac'], maxAgeHours: 24 });
  assert.deepEqual(sanctionsSettings({ lists: ['ofac'], maxAgeHours: 336 }), { lists: ['ofac'], maxAgeHours: 336 });
  for (const raw of [null, [], 'ofac', {}, { lists: ['ofac'] }, { maxAgeHours: 72 }, { lists: [], maxAgeHours: 72 }, { lists: ['ofac', 'ofac'], maxAgeHours: 72 }, { lists: ['ofac', 'eu'], maxAgeHours: 72 }, { lists: ['uk'], maxAgeHours: 72 },
    { lists: 'ofac', maxAgeHours: 72 }, { lists: ['ofac'], maxAgeHours: '72' }, { lists: ['ofac'], maxAgeHours: 23 }, { lists: ['ofac'], maxAgeHours: 337 }, { lists: ['ofac'], maxAgeHours: 72.5 },
    { lists: ['ofac'], maxAgeHours: 72, url: 'https://x.example' }]) assert.throws(() => sanctionsSettings(raw), /Invalid sanctions settings/, JSON.stringify(raw));
  const f = await fixture();
  assert.ok(createOfficialSanctions(f.store, f.db) instanceof OfficialSanctions);
  const made = (config: Partial<ChainGatewayConfig>) => createOfficialSanctions(Object.create(f.store, { config: { value: { ...f.store.config, ...config } } }) as ChainDepositStore, f.db);
  assert.equal(made({ sanctions: undefined }), undefined);
  assert.equal(made({ enabled: false }), undefined);
  await f.close();
});

test('the worker runs the lists beside everything else, and a stop ends a download without counting it as a failure', async () => {
  const f = await fixture();
  let asked = 0;
  const hanging = ((_: string, init: RequestInit) => { asked++; return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason))); }) as unknown as typeof fetch;
  const lists = new OfficialSanctions(f.store, f.db, f.store.config.sanctions!, hanging, () => f.now, line => f.log.push(line));
  let scans = 0;
  const worker = { config: f.store.config, scan: async () => { scans++; }, checkStep: async () => {}, flush: async () => {} };
  const stop = startChainGatewayWorker(worker, 5, 60_000, undefined, undefined, undefined, lists);
  while (scans < 5 || asked < 2) await new Promise(resolve => setTimeout(resolve, 5));
  await stop();
  assert.deepEqual([asked, f.log, f.alerts, lists.status().map(l => l.fault)], [2, [], [], [null, null]]);
  await f.close();
});

test('a clock set back neither keeps a copy fresh for longer nor stops the updates', async () => {
  const f = await fixture({ lists: ['ofac'], maxAgeHours: 72 });
  await f.step(); await f.step(DAY);
  f.publisher.failing = { ofac: new TypeError('down') };
  f.publisher.asked.length = 0;
  assert.deepEqual(await f.step(-4 * MINUTE), [], 'a small correction');
  assert.deepEqual([f.publisher.asked.length, f.states().ofac, f.lists.check(address(9))], [1, 'fresh', false], 'asks early and goes on');
  await f.step(-10 * HOUR);
  assert.deepEqual([f.publisher.asked.length, f.states().ofac, f.lists.check(address(9)), f.lists.check(address(1))], [2, 'stale', 'failed', true]);
  await f.step(MINUTE);
  assert.equal(f.publisher.asked.length, 2, 'the pauses after a failure hold');
  f.publisher.failing = {};
  await f.step(MINUTE);
  assert.deepEqual([f.states().ofac, f.lists.status()[0].checkedAt], ['fresh', f.now]);
  await f.close();
});

test('a failed write keeps the old copy, is tried again with growing pauses and has a cause of its own', async () => {
  const f = await fixture({ lists: ['ofac'], maxAgeHours: 72 });
  await f.step();
  f.publisher.documents.ofac = ofac([address(7)], { day: '12/18/2026' });
  await f.db.exec('ALTER TABLE chain_sanctions_lists RENAME TO moved');
  f.publisher.asked.length = 0;
  for (const ms of [HOUR, MINUTE, MINUTE, MINUTE]) await f.step(ms);
  assert.equal(f.publisher.asked.length, 3, 'after one and then two minutes');
  assert.match(f.log.at(-1)!, /not updated \(storage: .*chain_sanctions_lists.*\)/);
  assert.deepEqual([f.lists.status()[0].fault, f.lists.check(address(1)), f.lists.check(address(7))], ['storage', true, false]);
  await f.step(DAY);
  assert.match(text(f.alerts[0]).title, /не обновляется с .*: база платёжного сервиса не сохранила новую копию\.$/);
  await f.db.exec('ALTER TABLE moved RENAME TO chain_sanctions_lists');
  await f.step(HOUR);
  assert.deepEqual([f.lists.check(address(7)), f.lists.status()[0].fault], [true, null]);
  await f.close();
});

test('addresses taken off and put on without end do not fill the memory', async () => {
  const f = await fixture({ lists: ['ofac'], maxAgeHours: 72 }), faults = [];
  for (let i = 0; i < 5; i++) {
    f.publisher.documents.ofac = ofac(Array.from({ length: 4900 }, (_, n) => address(i * 10_000 + n + 1)));
    await f.step(HOUR); faults.push(f.lists.status()[0].fault);
  }
  assert.deepEqual(faults, [null, null, null, null, 'too-large']);
  await f.close();
});
