import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { AccountStore } from '../server/accounts';
import { PostgresDatabase } from '../server/database';
import { applySchemaMigration } from '../server/database-migrations';
import { playerNameMigration } from '../server/playerNameMigration';
import { playerNameError } from '../src/shared/playerName';

test('nickname rules agree in the editor, both writes and PostgreSQL', async () => {
  const store = new AccountStore(':memory:');
  const db = new PostgresDatabase(store.schema);
  try {
    const { account, token } = await store.login('name@example.test', 'Nick-Test-42!');
    assert.match(account.name, /^Player_[A-F0-9]{8}$/);
    for (const name of ['Fox', 'o7A', 'Knight-77', 'Blue_wolf-2', 'Z'.repeat(16), 'Badminton', 'Modern',
      'Admiral', 'GMoon', 'Devil', 'RoyalKnight', 'Mirage', 'Royal_Flush', 'Player_57AFF123']) {
      assert.equal(playerNameError(name), undefined);
      await store.select(account.id, 0, name);
      await store.rename(account.id, name.toLowerCase());
      assert.equal(await store.nameAvailable(account.id, name), true);
    }
    const before = await store.session(token);
    for (const name of ['aa', 'B'.repeat(17), '123', '1Ace', 'x-', 'ab_', '_abc', 'a--z', 'x_-x',
      'A B', 'Foo ', ' Foo', 'F.o', 'F@o', 'Боб', 'Fоx', 'aa🎲', 'F\u200box', 'Foo\n', 'ADMin', 'SuP-port', 'mira']) {
      const problem = playerNameError(name);
      assert.ok(problem, name);
      await assert.rejects(store.select(account.id, 4, name), { status: 400, code: problem.code });
      await assert.rejects(store.rename(account.id, name), { status: 400, code: problem.code });
      await assert.rejects(store.nameAvailable(account.id, name), { status: 400, code: problem.code });
      await assert.rejects(db.prepare('UPDATE accounts SET name=? WHERE id=?').run(name, account.id),
        { code: '23514', constraint: 'accounts_name_format_v1' });
    }
    assert.deepEqual(await store.session(token), before);
  } finally { await Promise.all([store.close(), db.close()]); }
});

test('staff aliases cannot pass availability, either write or the database constraint', async () => {
  const store = new AccountStore(':memory:');
  const db = new PostgresDatabase(store.schema);
  try {
    const { account, token } = await store.login('aliases@example.test', 'Nick-Test-42!');
    for (const name of [
      'Admin123', 'Support777', 'Moderator1', 'System99', 'SECURITY', 'Royal_01', 'Mira-7',
      'a_D-m_I_n-12', 'Adm1n', 'Admln', 'Adrn1n', 'A2dm3in', 'M0d3rat0r', 'Supp0rt_007',
      'SeCuR1Ty-2', 'RoyalAdm1n', 'RoyalSupport12', 'RoyalGM', 'Royal_Staff', 'RoyalTeam',
      'GM_Alex', 'Alice-M0D', 'Dev_77', 'Staff', 'Owner', 'Syst3m', 'Game_Master2', 'Official',
      'R00t_1', 'SystemMessage', 'System_Bot', 'RoyalB0t', 'MiraBot', 'SuperUser', 'HelpDesk',
      'xXAdminXx', 'AdminAlex', 'AlexAdmin', 'X_Adm1n_Fox', 'TechSupport', 'Ohrana', 'Podderzhka',
    ]) {
      assert.equal(playerNameError(name)?.code, 'name_reserved', name);
      const error = { status: 400, code: 'name_reserved' };
      await assert.rejects(store.nameAvailable(account.id, name), error, name);
      await assert.rejects(store.select(account.id, 4, name), error, name);
      await assert.rejects(store.rename(account.id, name), error, name);
      await assert.rejects(db.prepare('UPDATE accounts SET name=? WHERE id=?').run(name, account.id),
        { code: '23514', constraint: 'accounts_name_reserved_v2' }, name);
    }
    assert.deepEqual((await store.session(token))!.account, account);
  } finally { await Promise.all([store.close(), db.close()]); }
});

test('upgrading a v1 database replaces only newly reserved names and handles fallback collisions once', async () => {
  const db = new PostgresDatabase(':memory:');
  let store: AccountStore | undefined;
  try {
    await db.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,
      password TEXT NOT NULL,skin INTEGER,created_at INTEGER NOT NULL)`);
    await applySchemaMigration(db, playerNameMigration);
    const taken = 'Player_' + createHash('md5').update('old:0').digest('hex').slice(0, 9).toUpperCase();
    const insert = db.prepare("INSERT INTO accounts(id,email,name,password,skin,created_at) VALUES (?,?,?,'hash',4,1)");
    for (const [id, name] of [['old', 'Admin_77'], ['guard', 'SECURITY'], ['other', taken], ['auto', 'Player_57AFF123']]) {
      await insert.run(id, id + '@example.test', name);
    }
    store = new AccountStore(db.schema);
    await store.ready;
    for (const id of ['old', 'guard']) {
      const account = (await store.currentAccount(id))!;
      assert.equal(account.nameReview, true);
      assert.equal(account.skin, 4);
      assert.match(account.name, /^Player_[A-F0-9]{9}$/);
      assert.notEqual(account.name, taken);
      assert.equal(playerNameError(account.name), undefined);
    }
    assert.equal((await store.currentAccount('other'))!.name, taken);
    assert.equal((await store.currentAccount('auto'))!.name, 'Player_57AFF123');
    assert.equal((await store.currentAccount('auto'))!.nameReview, undefined);
    await assert.rejects(insert.run('new', 'new@example.test', 'Admin_77'), { code: '23514', constraint: 'accounts_name_reserved_v2' });
    await store.rename('old', 'Badminton');
    const guard = await store.currentAccount('guard');
    await store.close();
    store = new AccountStore(db.schema);
    assert.deepEqual(await store.currentAccount('guard'), guard);
    assert.equal((await store.currentAccount('old'))!.name, 'Badminton');
    assert.equal((await store.currentAccount('old'))!.nameReview, undefined);
  } finally { await store?.close(); await db.close(); }
});

test('two servers racing to select and rename get one winner, no partial updates or false events', async () => {
  const first = new AccountStore(':memory:');
  const second = new AccountStore(first.schema);
  try {
    const a = await first.login('alpha@example.test', 'Nick-Test-42!');
    const b = await second.login('bravo@example.test', 'Nick-Test-42!');
    await first.select(a.account.id, 0);
    const changed: string[] = [];
    for (const store of [first, second]) store.events.on('name', id => changed.push(id));
    const results = await Promise.allSettled([
      first.select(a.account.id, 4, 'Night_Wolf7'),
      second.rename(b.account.id, 'NIGHT_wolf7'),
    ]);
    const lost = results.filter(r => r.status === 'rejected');
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.status, 409);
    assert.equal(lost[0].reason.code, 'name_taken');
    const [winner, loser] = results[0].status === 'fulfilled' ? [a, b] : [b, a];
    assert.deepEqual(changed, [winner.account.id]);
    assert.equal(await first.nameAvailable(loser.account.id, 'Night_wolf7'), false);
    await assert.rejects(second.select(loser.account.id, 1, 'Night_Wolf7'), { status: 409, code: 'name_taken' });
    await assert.rejects(first.rename(loser.account.id, 'NIGHT_WOLF7'), { status: 409, code: 'name_taken' });
    const after = (await first.session(loser.token))!.account;
    assert.equal(after.name, loser.account.name);
    assert.equal(after.skin, loser === a ? 0 : null);
    assert.deepEqual(changed, [winner.account.id]);
    await second.rename(winner.account.id, 'night_wolf7');
    assert.equal((await first.session(winner.token))!.account.name, 'night_wolf7');
  } finally { await Promise.all([first.close(), second.close()]); }
});

test('migration protects existing names, resolves duplicates and flags only changed custom names once', async () => {
  const db = new PostgresDatabase(':memory:');
  let store: AccountStore | undefined;
  try {
    await db.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,
      password TEXT NOT NULL,skin INTEGER,created_at INTEGER NOT NULL)`);
    const original = [
      ['late', 'wOlF', 2], ['early', 'Wolf', 1], ['suffix', 'Wolf_2', 3],
      ['abcdef-1', 'Игрок ABCDEF', 4], ['abcdef-2', 'Игрок ABCDEF', 5],
      ['other', 'Player_ABCDEF', 6], ['fox', 'Лиса', 7], ['staff', 'Admin', 8],
      ['fedcba-1', 'Игрок FEDCBA', 9], ['long1', 'FifteenLetters_X', 10],
      ['long2', 'FifteenLetters_X', 11], ['legacy', '<Player>', 12],
    ] as const;
    const insert = db.prepare("INSERT INTO accounts VALUES (?,?,?,'hash',4,?)");
    for (const [id, name, created] of original) await insert.run(id, id + '@example.test', name, created);
    const token = 'f'.repeat(64);
    await db.exec('CREATE TABLE sessions(hash TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),expires BIGINT NOT NULL)');
    await db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('hex'), 'fox', Date.now() + 600000);
    store = new AccountStore(db.schema);
    await store.ready;
    const rows = await db.prepare('SELECT id,name,name_review FROM accounts ORDER BY id').all();
    assert.equal(new Set(rows.map(r => r.name.toLowerCase())).size, original.length);
    for (const row of rows) assert.equal(playerNameError(row.name), undefined);
    assert.deepEqual(rows.filter(r => r.name_review).map(r => r.id).sort(), ['fox','late','legacy','long2','staff']);
    assert.equal((await store.currentAccount('early'))!.name, 'Wolf');
    assert.equal((await store.currentAccount('late'))!.name, 'wOlF_3');
    assert.equal((await store.currentAccount('other'))!.name, 'Player_ABCDEF');
    assert.equal((await store.currentAccount('fedcba-1'))!.name, 'Player_FEDCBA');
    assert.equal((await store.currentAccount('fox'))!.nameReview, true);
    assert.equal((await store.session(token))?.account.nameReview, true);
    await assert.rejects(store.rename('fox', 'wolf'), { status: 409 });
    assert.equal((await store.currentAccount('fox'))!.nameReview, true);
    await store.rename('fox', 'Fox_9');
    await store.close();
    store = new AccountStore(db.schema);
    assert.equal((await store.currentAccount('fox'))!.name, 'Fox_9');
    assert.ok(!(await store.currentAccount('fox'))!.nameReview);
    assert.equal((await store.session(token))?.account.name, 'Fox_9');
    assert.equal((await store.session(token))?.account.nameReview, undefined);
    assert.deepEqual(await db.prepare("SELECT id,name,name_review FROM accounts WHERE id<>'fox' ORDER BY id").all(), rows.filter(r => r.id !== 'fox'));
    await db.prepare("INSERT INTO accounts(id,email,name,password,created_at) VALUES ('aabbee','old@example.test','Игрок AABBEE','hash',1)").run();
    assert.match((await store.currentAccount('aabbee'))!.name, /^Player_[A-F0-9]{9}$/);
  } finally { await store?.close(); await db.close(); }
});
