// Собирает архив публикации только из тех файлов бандла, которых на зеркале ещё нет или которые изменились.
// Остальные publish-mirror.sh берёт из рабочего бандла и сверяет с тем же манифестом.
// Запуск: node pack-bundle.mjs <каталог с dist> <манифест> <вывод sha256sum с зеркала> <архив>
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [folder, manifest, listing, archive] = process.argv.slice(2);
if (!archive) throw Error('Usage: pack-bundle.mjs <folder> <manifest> <live.sha256> <archive>');
const files = Object.entries(JSON.parse(readFileSync(manifest, 'utf8')).files ?? {});
if (!files.length) throw Error('манифест не содержит файлов');

// Строку, которую не удалось разобрать, пропускаем: такой файл просто загрузится ещё раз.
const live = new Map();
for (const line of readFileSync(listing, 'utf8').split('\n')) {
  const row = line.match(/^([a-f0-9]{64}) [ *](.+)$/);
  if (row) live.set(row[2], row[1]);
}

const size = names => (names.reduce((sum, [name]) => sum + statSync(join(folder, name)).size, 0) / 1e6).toFixed(1);
const changed = files.filter(([name, sha]) => live.get(name) !== sha);
execFileSync('tar', ['czf', resolve(archive), '-C', folder, '--null', '-T', '-'], { input: changed.map(([name]) => name + '\0').join('') });
console.log(`загружается файлов: ${changed.length} из ${files.length}, ${size(changed)} МБ из ${size(files)} МБ`);
