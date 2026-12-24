import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgresDatabase } from '../server/database';
import { ACCESS_AGE, AccountStore, displayName, SESSION_AGE } from '../server/accounts';
import { createHash } from 'node:crypto';
import { PLAYER_CHARACTERS } from '../src/shared/characters';

test('accounts and sessions survive reopening; keys are hashed and logout revokes access', async () => {
  const dir = mkdtempSync(join(tmpdir(),'royal-auth-')), file = join(dir,'accounts.sqlite');
  let store = new AccountStore(file);
  try {
    const first = await store.login('  Player@Example.test  ');
    (await store.select(first.account.id,4,'Moon_Cat7'));
    (await store.close()); store = new AccountStore(file);
    assert.equal((await store.session(first.token))?.account.skin,4);
    assert.equal((await store.session(first.token))?.account.name,'Moon_Cat7');
    const second = await store.login('player@example.test');
    assert.equal(second.account.id,first.account.id);
    await assert.rejects(store.login('player@example'), { status: 400 }); await assert.rejects(store.login(undefined), { status: 400 });
    (await assert.rejects(()=>store.select(first.account.id,6)));
    (await assert.rejects(()=>store.select(first.account.id,'1')));
    for (const name of ['', '   ', 'x'.repeat(25), null, '\u200b', 'a\u202eb']) (await assert.rejects(()=>store.select(first.account.id,2,name)));
    assert.equal((await store.session(first.token))?.account.skin,4);
    for (const name of ['<b>Игрок ★</b>', 'a"b', "O'Neil", 'x`y']) await assert.rejects(store.rename(first.account.id, name), { status: 400, code: 'name_characters' });
    (await store.rename(first.account.id,'Player-Star'));
    assert.equal((await store.session(second.token))?.account.name,'Player-Star');
    const db = new PostgresDatabase(file);
    assert.equal(displayName('<img src=x onerror=alert(1)>'), '‹img src=x onerror=alert(1)›');
    await assert.rejects(db.prepare('UPDATE accounts SET name=? WHERE id=?').run('<img src=x onerror=alert(1)>', first.account.id),
      { code: '23514', constraint: 'accounts_name_format_v1' });
    assert.equal((await store.session(second.token))?.account.name, 'Player-Star');
    assert.notEqual((await db.prepare('SELECT hash FROM sessions LIMIT 1').get())!.hash,first.token);
    (await store.logout(first.token)); assert.equal((await store.session(first.token)),undefined);
    assert((await store.session(second.token)));
    (await db.prepare('UPDATE sessions SET expires=0').run());
    assert.equal((await store.session(second.token)),undefined); (await db.close());
  } finally { (await store.close()); rmSync(dir,{recursive:true}); }
});

test('parallel first sign-ins retain one account and independent sessions', async () => {
  const store = new AccountStore(':memory:');
  try {
    const sessions = await Promise.all(Array.from({length: 4}, () => store.login('shared@example.test')));
    assert.equal(new Set(sessions.map(session => session.account.id)).size, 1);
    assert.equal(new Set(sessions.map(session => session.token)).size, 4);
    for (const session of sessions) assert.equal((await store.session(session.token))?.account.id, sessions[0].account.id);
    await store.logout(sessions[0].token);
    assert.equal(await store.session(sessions[0].token), undefined);
    for (const session of sessions.slice(1)) assert.ok(await store.session(session.token));
  } finally { await store.close(); }
});

test('expired sessions cannot authenticate between bounded cleanup runs and are eventually purged', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'royal-expiry-')), file = join(dir, 'accounts');
  const store = new AccountStore(file), db = new PostgresDatabase(file);
  let now = Date.now(); context.mock.method(Date, 'now', () => now);
  try {
    const first = await store.login('expiry@example.test');
    const id = (await store.session(first.token))!.hash;
    await db.prepare('UPDATE sessions SET expires=? WHERE family=?').run(now-1, id);
    await db.prepare('UPDATE session_families SET expires=? WHERE id=?').run(now-1, id);
    const second = await store.login('expiry@example.test');
    assert.equal(await store.session(first.token), undefined);
    assert.equal(await store.refresh(first.refresh), undefined);
    assert.equal(await store.active(id), false);
    assert.ok(await db.prepare('SELECT id FROM session_families WHERE id=?').get(id), 'expiration is enforced before the next physical cleanup');
    now += 60000;
    const third = await store.login('expiry@example.test');
    assert.equal(await db.prepare('SELECT id FROM session_families WHERE id=?').get(id), undefined);
    assert.equal(await db.prepare('SELECT hash FROM sessions WHERE family=?').get(id), undefined);
    assert.ok(await store.session(second.token)); assert.ok(await store.session(third.token));
  } finally { await store.close(); await db.close(); rmSync(dir, {recursive: true}); }
});

test('character profiles and active sessions retain integrity through PostgreSQL reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(),'royal-profile-')), file = join(dir,'accounts');
  let store = new AccountStore(file);
  const first = await store.login('profile@example.test');
  await store.select(first.account.id,4,'Old_Profile'); await store.close();
  store = new AccountStore(file);
  try {
    assert.equal((await store.session(first.token))?.account.name,'Old_Profile');
    assert.equal((await store.session(first.token))?.account.skin,4);
    assert.equal((await store.login('profile@example.test')).account.id,first.account.id);
    for (const skin of PLAYER_CHARACTERS.map(character => character.id)) {
      await store.select(first.account.id,skin);
      assert.equal((await store.session(first.token))?.account.skin,skin);
    }
    for (const invalid of [6,13,14,15,16,17,-1,1.5,'16',null]) await assert.rejects(()=>store.select(first.account.id,invalid));
    await store.close(); store = new AccountStore(file);
    assert.equal((await store.session(first.token))?.account.skin,PLAYER_CHARACTERS.at(-1)!.id);
    assert.equal((await store.session(first.token))?.account.name,'Old_Profile');
    const check = new PostgresDatabase(file);
    try { assert.equal(await check.integrityCheck(),true); }
    finally { await check.close(); }
  } finally { await store.close(); rmSync(dir,{recursive:true}); }
});

test('account schema upgrades retain imported credentials, profile and active session identifiers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'royal-account-upgrade-')), file = join(dir, 'accounts');
  const db = new PostgresDatabase(file);
  let store: AccountStore | undefined;
  const token = 'b'.repeat(64), salt = '17'.repeat(16), now = Date.now();
  const password = salt+':'+'5e'.repeat(64);
  const account = {id: 'imported-account', email: 'upgrade@example.test', name: 'Imported_Account', password, skin: 7, created_at: now-86400000};
  const session = {hash: createHash('sha256').update(token).digest('hex'), account_id: account.id, expires: now+86400000};
  try {
    await db.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL,skin INTEGER CHECK(skin>=0),created_at INTEGER NOT NULL);
      CREATE TABLE sessions(hash TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,expires INTEGER NOT NULL);`);
    await db.prepare('INSERT INTO accounts(id,email,name,password,skin,created_at) VALUES(?,?,?,?,?,?)').run(...Object.values(account));
    await db.prepare('INSERT INTO sessions(hash,account_id,expires) VALUES(?,?,?)').run(...Object.values(session));
    store = new AccountStore(file); await store.ready;
    assert.deepEqual(await db.prepare('SELECT * FROM accounts').get(), { ...account, appearance: null, failed_logins: 0, locked_until: null, name_review: false });
    assert.deepEqual(await db.prepare('SELECT * FROM sessions').get(), { ...session, family: null });
    assert.equal((await store.session(token))?.account.name, account.name);
    assert.equal((await store.login(account.email)).account.id, account.id);
    const indexes = await db.prepare("SELECT indexdef FROM pg_indexes WHERE schemaname=? AND tablename='sessions'").all(db.schema);
    assert.ok(indexes.some(index => /\(account_id\)/.test(String(index.indexdef))));
    await store.close(); store = new AccountStore(file); await store.ready;
    assert.equal((await store.session(token))?.account.skin, account.skin);
    assert.deepEqual(await db.prepare('SELECT * FROM accounts').get(), { ...account, appearance: null, failed_logins: 0, locked_until: null, name_review: false });
    assert.deepEqual(await db.prepare('SELECT * FROM sessions WHERE hash=?').get(session.hash), { ...session, family: null });
  } finally { if (store) await store.close(); await db.close(); rmSync(dir, {recursive: true}); }
});

test('a session keeps its id while the hourly access key and the refresh key change', async context => {
  const store = new AccountStore(':memory:');
  let now = Date.now(); context.mock.method(Date, 'now', () => now);
  try {
    const first = await store.login('hourly@example.test'), id = (await store.session(first.token))!.hash;
    now += ACCESS_AGE + 6 * 60_000;
    assert.equal(await store.session(first.token), undefined, 'the access key lives an hour and a small reserve');
    assert.equal(await store.active(id), true, 'the player in the room stays in the room');
    assert.equal((await store.sessionOf('royal_refresh=' + first.refresh))?.hash, id, 'a handshake recognises the refresh key');
    // Requests sent together and a repeat after a lost answer receive the same next key.
    const pairs = await Promise.all([1, 2, 3].map(() => store.refresh(first.refresh)));
    assert.equal(new Set(pairs.map(pair => pair!.refresh)).size, 1);
    assert.notEqual(pairs[0]!.refresh, first.refresh);
    for (const pair of pairs) assert.equal((await store.session(pair!.access))?.hash, id);
    now += 24 * 60 * 60_000;
    assert.equal((await store.refresh(first.refresh))?.refresh, pairs[0]!.refresh, 'the browser never saw the answer, so the old key still works');
    // Every visit prolongs the session; without one it ends after thirty days.
    let refresh = (await store.refresh(pairs[0]!.refresh))!.refresh;
    for (let month = 0; month < 3; month++) { now += SESSION_AGE - 1000; refresh = (await store.refresh(refresh))!.refresh; }
    now += SESSION_AGE + 1000;
    assert.equal(await store.refresh(refresh), undefined); assert.equal(await store.active(id), false);
  } finally { await store.close(); }
});

test('a copied refresh key ends the whole session, however many times the thief renewed it', async context => {
  const store = new AccountStore(':memory:'), warn = context.mock.method(console, 'warn', () => {});
  let now = Date.now(); context.mock.method(Date, 'now', () => now);
  const ended: string[] = []; store.events.on('logout', (id: string) => ended.push(id));
  try {
    for (const renewals of [1, 2, 5]) {
      const owner = await store.login('copied@example.test'), id = (await store.session(owner.token))!.hash;
      const other = await store.login('copied@example.test');
      let stolen = owner.refresh, access = '';
      for (let i = 0; i < renewals; i++) {
        const pair = (await store.refresh(stolen))!; stolen = pair.refresh; access = pair.access;
        await store.acknowledge(stolen); now += 3 * 60_000;
      }
      assert.ok(await store.session(access));
      assert.equal(await store.refresh(owner.refresh), undefined);
      assert.equal(await store.refresh(stolen), undefined, 'the thief is out as well'); assert.equal(await store.session(access), undefined);
      assert.equal(ended.at(-1), id); assert.ok(await store.session(other.token), 'other sessions of the account stay');
    }
    assert.equal(warn.mock.callCount(), 3);
    assert.equal(await store.refresh('0'.repeat(64)), undefined); assert.equal(await store.refresh('junk'), undefined);
    assert.equal(warn.mock.callCount(), 3, 'an unknown key ends nothing');
  } finally { await store.close(); }
});

test('a replaced key is refused after a restart of the server too', async context => {
  const name = 'auth_restart_' + crypto.randomUUID().replaceAll('-', '');
  let store = new AccountStore(name), now = Date.now(); context.mock.method(Date, 'now', () => now); context.mock.method(console, 'warn', () => {});
  try {
    const owner = await store.login('restart@example.test'), next = (await store.refresh(owner.refresh))!;
    await store.close(); store = new AccountStore(name);
    await store.acknowledge(next.refresh); now += 3 * 60_000;
    assert.equal(await store.refresh(owner.refresh), undefined);
    assert.equal(await store.session(next.access), undefined);
  } finally { await store.close(); }
});

test('a session opened before the hourly keys moves to them once and keeps its id', async context => {
  const name = 'auth_adopt_' + crypto.randomUUID().replaceAll('-', ''), store = new AccountStore(name), db = new PostgresDatabase(name);
  let now = Date.now(); context.mock.method(Date, 'now', () => now);
  try {
    const { account } = await store.login('adopt@example.test'), token = 'c'.repeat(64), hash = createHash('sha256').update(token).digest('hex');
    await db.prepare('INSERT INTO sessions(hash,account_id,expires) VALUES(?,?,?)').run(hash, account.id, now + 20 * 86400000);
    assert.equal((await store.session(token))?.hash, hash);
    const pairs = await Promise.all([store.adopt(token), store.adopt(token)]);
    assert.equal(pairs.filter(Boolean).length, 1);
    const keys = pairs.find(Boolean)!;
    assert.equal((await store.session(keys.access))?.hash, hash); assert.equal(await store.active(hash), true);
    assert.equal((await store.session(token))?.hash, hash, 'requests already on their way still pass');
    now += 2 * ACCESS_AGE;
    assert.equal(await store.session(token), undefined, 'the month-long key does not outlive the move');
    let next = (await store.refresh(keys.refresh))!;
    now += 17 * 86400000; next = (await store.refresh(next.refresh))!;
    assert.ok(next, 'the visits do not prolong an adopted session');
    const ends = await db.prepare('SELECT ends,expires FROM session_families WHERE id=?').get(hash); assert.equal(ends!.expires, ends!.ends);
    await store.logout(undefined, next.refresh);
    assert.equal(await store.active(hash), false); assert.equal(await store.session(next.access), undefined);
  } finally { await store.close(); await db.close(); }
});

test('the confirmation of money actions belongs to one session and lasts ten minutes', async context => {
  const store = new AccountStore(':memory:');
  let now = Date.now(); context.mock.method(Date, 'now', () => now);
  try {
    const [one, two] = [await store.login('owner@example.test'), await store.login('owner@example.test')];
    const id = (await store.session(one.token))!.hash, other = (await store.session(two.token))!.hash;
    assert.equal(await store.adminConfirmed(id), false);
    assert.equal(await store.confirmAdmin(id), now + 10 * 60_000);
    assert.equal(await store.adminConfirmed(id), true); assert.equal(await store.adminConfirmed(other), false);
    now += 10 * 60_000; assert.equal(await store.adminConfirmed(id), false);
    await assert.rejects(store.confirmAdmin('unknown'), { status: 401 });
  } finally { await store.close(); }
});

test('a browser is known only on the account it signed in to', async () => {
  const store = new AccountStore('auth_devices_' + crypto.randomUUID().replaceAll('-', ''));
  try {
    const owner = await store.login('devices@example.test'), other = await store.login('devices-other@example.test');
    assert.match(owner.device ?? '', /^[a-f0-9]{64}$/);
    assert.equal((await store.login('devices@example.test', owner.device)).device, undefined, 'a known browser keeps its token');
    assert.equal(await store.knownDevice('Devices@example.test', owner.device), true);
    assert.equal(await store.knownDevice('devices@example.test', other.device), false);
    assert.equal(await store.knownDevice('missing@example.test', owner.device), false);
  } finally { await store.close(); }
});
