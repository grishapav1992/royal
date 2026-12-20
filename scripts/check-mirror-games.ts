// Останавливает публикацию зеркала, если собираемый клиент не откроет игру, которая сейчас стоит на бою.
// Только читает пакеты игр: node --import tsx scripts/check-mirror-games.ts https://<бэкенд>
import { pathToFileURL } from 'node:url';
import { ACTIVITY_GAME_MODULES, PVP_GAME_MODULES, gameModuleContract, type IndependentGameId } from '../src/modules/GameModuleCatalog';
import { moduleDigest, validModuleManifest, validModulePointer } from '../src/modules/GameModuleManifest';
import { ROYAL_PLATFORM_GAMES } from '../src/shared/arcadeCatalog';

/** Игры, которые открывает этот клиент: каталог казино, столы и занятия в зале. */
export const CLIENT_GAMES = [...new Set<string>([...ROYAL_PLATFORM_GAMES,
  ...ACTIVITY_GAME_MODULES.map(game => game.gameId), ...PVP_GAME_MODULES.map(game => game.gameId)])] as IndependentGameId[];

type Read = (path: string) => Promise<{ status: number; bytes: Uint8Array }>;
const versions = (value: any) => `api ${value?.apiVersion}, правила ${value?.rulesVersion}, прогресс ${value?.progressVersion}`;
const json = (bytes: Uint8Array): any => { try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return undefined; } };

/** Пустая строка значит, что игра откроется. Решение принимают те же функции, что и в браузере игрока. */
async function problem(gameId: IndependentGameId, read: Read): Promise<string> {
  const contract = gameModuleContract(gameId);
  if (!contract) return 'игры нет в списке модулей клиента';
  const file = async (path: string) => {
    const { status, bytes } = await read(path);
    if (status !== 200) throw Error(status === 404 ? `на бою нет файла ${path}` : `бой ответил ${status} на ${path}`);
    return bytes;
  };
  try {
    const pointer = json(await file(`/game-modules/${gameId}/active.json`));
    if (!validModulePointer(pointer, gameId)) return 'указатель действующего пакета не читается';
    const bytes = await file(pointer.manifest), manifest = json(bytes);
    if (await moduleDigest(bytes as Uint8Array<ArrayBuffer>) !== pointer.sha256) return 'описание пакета не совпадает с указателем';
    if (validModuleManifest(manifest, pointer.manifest, gameId)) return '';
    const expected = versions(contract), live = versions(manifest);
    return expected === live ? `клиент не принимает описание пакета ${manifest?.version}` : `клиент ждёт ${expected}; на бою ${manifest?.version}: ${live}`;
  } catch (error) { return error instanceof Error ? error.message : String(error); }
}

export async function checkMirrorGames(read: Read, games: readonly IndependentGameId[] = CLIENT_GAMES): Promise<string[]> {
  const found = await Promise.all(games.map(async id => ({ id, text: await problem(id, read) })));
  return found.filter(item => item.text).map(item => `${item.id}: ${item.text}`);
}

/** Сбой сети повторяется, но никогда не считается успехом. */
export function liveReader(origin: string, attempts = 3, pause = 2000): Read {
  return async path => {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(new URL(path, origin), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000) });
        if (response.status < 500 || attempt >= attempts) return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
      } catch (error) {
        if (attempt >= attempts) throw Error(`не удалось прочитать ${path}: ${error instanceof Error ? error.message : error}`);
      }
      await new Promise(resolve => setTimeout(resolve, pause));
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = process.argv[2] ?? '';
  if (!/^https?:\/\/[^/]+\/?$/.test(origin)) { console.error('Укажи адрес бэкенда, например https://example.com'); process.exit(2); }
  const problems = await checkMirrorGames(liveReader(origin));
  if (problems.length) {
    console.error('Публикация зеркала остановлена: эти игры не откроются у игроков.\n- ' + problems.join('\n- ')
      + '\nСначала выпусти подходящие пакеты и сервер либо публикуй зеркало из ветки без этих изменений.');
    process.exit(1);
  }
  console.log(`Клиент совместим с боем, проверено игр: ${CLIENT_GAMES.length}`);
}
