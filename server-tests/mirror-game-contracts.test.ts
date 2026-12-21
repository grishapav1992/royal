import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_GAMES, checkMirrorGames, liveReader } from '../scripts/check-mirror-games';
import { gameModuleContract, type IndependentGameId } from '../src/modules/GameModuleCatalog';
import { ROYAL_PLATFORM_GAMES } from '../src/shared/arcadeCatalog';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
/** Бой, на котором у каждой игры клиента стоит подходящий пакет. */
function production(change: Partial<Record<string, object>> = {}) {
  const files = new Map<string, string>();
  for (const gameId of CLIENT_GAMES) {
    const { apiVersion, rulesVersion, progressVersion } = gameModuleContract(gameId)!, version = '1.0.0-' + 'a'.repeat(12);
    const entry = `entry-${'b'.repeat(16)}.js`, style = `style-${'c'.repeat(16)}.css`, path = `/game-modules/${gameId}/versions/${version}/manifest.json`;
    const manifest = JSON.stringify({ format: 1, gameId, version, apiVersion, rulesVersion, progressVersion, sourceSha256: sha('source'),
      entry, styles: [style], files: { [entry]: sha('entry'), [style]: sha('style') }, ...change[gameId] });
    files.set(path, manifest);
    files.set(`/game-modules/${gameId}/active.json`, JSON.stringify({ format: 1, gameId, manifest: path, sha256: sha(manifest) }));
  }
  const read = async (path: string) => ({ status: files.has(path) ? 200 : 404, bytes: new TextEncoder().encode(files.get(path) ?? '') });
  return { files, read };
}
const girlhub: IndependentGameId = 'studio-afterglow';

test('a client that matches every live package passes, and the whole catalogue is covered', async () => {
  assert.deepEqual(await checkMirrorGames(production().read), []);
  for (const id of [...ROYAL_PLATFORM_GAMES, 'mortal-kombat', 'tsu-e-fa']) assert.ok(CLIENT_GAMES.includes(id as IndependentGameId), id);
});

test('a different progress, rules or api version names the game and both versions', async () => {
  const { rulesVersion, progressVersion } = gameModuleContract(girlhub)!;
  const [text, ...rest] = await checkMirrorGames(production({ [girlhub]: { progressVersion: progressVersion - 1 } }).read);
  assert.deepEqual(rest, []);
  assert.match(text, new RegExp(`^studio-afterglow: клиент ждёт .*прогресс ${progressVersion}; на бою 1\\.0\\.0-a{12}: .*прогресс ${progressVersion - 1}$`));
  assert.equal((await checkMirrorGames(production({ [girlhub]: { rulesVersion: rulesVersion + 1 } }).read)).length, 1);
  assert.equal((await checkMirrorGames(production({ [girlhub]: { apiVersion: 2 } }).read)).length, 1);
});

test('a missing package, changed bytes and a broken answer stop the publication', async () => {
  const missing = production(); missing.files.delete(`/game-modules/${girlhub}/active.json`);
  assert.match((await checkMirrorGames(missing.read)).join(), /studio-afterglow: на бою нет файла/);
  const changed = production(), path = [...changed.files.keys()].find(name => name.includes(`${girlhub}/versions`))!;
  changed.files.set(path, changed.files.get(path) + ' ');
  assert.match((await checkMirrorGames(changed.read)).join(), /studio-afterglow: описание пакета не совпадает/);
  const page = production(); page.files.set(`/game-modules/${girlhub}/active.json`, '<!doctype html>');
  assert.match((await checkMirrorGames(page.read)).join(), /studio-afterglow: указатель/);
});

test('a network failure is retried and never counts as success', async t => {
  let calls = 0, healthyAfter = 2;
  const server = createServer((_request, response) => { response.writeHead(++calls > healthyAfter ? 200 : 503); response.end('{}'); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(() => server.close());
  assert.equal((await liveReader(origin, 3, 1)('/x')).status, 200); assert.equal(calls, 3);
  healthyAfter = Infinity;
  assert.match((await checkMirrorGames(liveReader(origin, 2, 1), [girlhub])).join(), /бой ответил 503/);
  await new Promise(done => { server.close(done); server.closeAllConnections(); });
  assert.match((await checkMirrorGames(liveReader(origin, 2, 1), [girlhub])).join(), /не удалось прочитать/);
});

test('the workflow checks before the build and again right before the bundle is sent', () => {
  const workflow = readFileSync(resolve('.github/workflows/mirror-publish.yml'), 'utf8'), command = 'npm run check:mirror-games -- "https://$ROYAL_API_HOST"';
  const at = (text: string, from = 0) => { const index = workflow.indexOf(text, from); assert.notEqual(index, -1, text); return index; };
  const publish = at('\n  publish:\n'), first = at(command), second = at(command, publish);
  assert.ok(first < at('release:prepare')); assert.ok(second < at('- name: Upload the bundle'));
});
