#!/usr/bin/env bash
# Принимает подготовленный бандл на зеркало и ставит его на место.
#
# Порядок работы:
#   1. бандл распаковывается во временный каталог рядом с рабочим, а файлы,
#      которых в архиве нет, берутся из рабочего бандла;
#   2. каждый файл сверяется с манифестом выпуска по SHA-256;
#   3. каталог бандла меняется местами с рабочим, поэтому игрок никогда не
#      видит наполовину обновлённый набор файлов;
#   4. конфигурация пересобирается, edge пересоздаётся;
#   5. маршруты проверяются, и только после этого старый бандл удаляется.
#
# Если что-то не сходится, рабочий бандл остаётся прежним.
set -euo pipefail

ROOT=${ROYAL_MIRROR_ROOT:-/opt/royal-mirror}
API_HOST=${ROYAL_API_HOST:?Set ROYAL_API_HOST to the public host of the backend}

archive=${1:?Usage: publish-mirror.sh <bundle.tar.gz> <manifest.json> <source-commit>}
manifest=${2:?Usage: publish-mirror.sh <bundle.tar.gz> <manifest.json> <source-commit>}
commit=${3:?Usage: publish-mirror.sh <bundle.tar.gz> <manifest.json> <source-commit>}

work=$(mktemp -d "$ROOT/.publish.XXXXXX")
cleanup() {
  find "$work" -mindepth 1 -delete 2>/dev/null || true
  rmdir "$work" 2>/dev/null || true
}
trap cleanup EXIT

printf 'распаковка бандла %s\n' "$commit"
tar xzf "$archive" -C "$work"

# Архив из workflow содержит только новые и изменённые файлы (pack-bundle.mjs).
# Остальные копируются из рабочего бандла. Полный архив тоже подходит.
# Верить копии не нужно: сверка ниже проверяет каждый файл.
python3 - "$manifest" "$ROOT" "$work" <<'PY'
import json, os, shutil, sys
manifest, root, work = sys.argv[1], sys.argv[2], sys.argv[3]
reused = 0
for name in sorted(json.load(open(manifest)).get('files') or {}):
    parts = name.split('/')
    if parts[0] != 'dist' or '..' in parts:
        continue
    src, dst = os.path.join(root, name), os.path.join(work, name)
    if os.path.lexists(dst) or os.path.islink(src) or not os.path.isfile(src):
        continue
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(src, dst)
    reused += 1
print(f'взято без загрузки: {reused}')
PY

# Сверка каждого файла с манифестом: несовпадение останавливает публикацию.
python3 - "$manifest" "$work" <<'PY'
import hashlib, json, os, sys
manifest, root = sys.argv[1], sys.argv[2]
data = json.load(open(manifest))
files = data.get('files') or {}
if not files:
    raise SystemExit('манифест не содержит файлов')
bad = []
for name, expected in sorted(files.items()):
    path = os.path.join(root, name)
    if not os.path.isfile(path):
        bad.append(name + ' (нет файла)')
        continue
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        bad.append(name + ' (хеш не совпал)')
if bad:
    print('файлы не совпали с манифестом:', file=sys.stderr)
    for item in bad[:20]:
        print('  ' + item, file=sys.stderr)
    raise SystemExit(1)
print(f'сверено файлов: {len(files)}')
PY

# Вкладки, открытые до публикации, работают на прежнем коде и догружают его
# части (скрипты и стили /assets/*.js, *.css) по прежним именам с хешем.
# Без этих файлов у таких игроков не открываются игры, пока они не обновят
# страницу. Поэтому собственные скрипты и стили уходящей сборки переносятся
# в новый бандл. Свои файлы сборки перечислены в её манифесте
# (live-manifest.json), поэтому переносится ровно одно поколение: файлы,
# унаследованные уходящей сборкой, при следующей публикации отпадают.
# Файлы нового бандла никогда не перезаписываются.
python3 - "$ROOT/live-manifest.json" "$ROOT/dist" "$work/dist" <<'PY'
import json, os, shutil, sys
live, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
if not os.path.isdir(old):
    print('прежнего бандла нет, переносить нечего')
    raise SystemExit(0)
if os.path.isfile(live):
    names = [name[len('dist/'):] for name in (json.load(open(live)).get('files') or {}) if name.startswith('dist/')]
    source = 'манифест прежней сборки'
else:
    # Первая публикация с переносом: на зеркале лежит одна сборка без унаследованных файлов.
    assets = os.path.join(old, 'assets')
    names = [os.path.relpath(os.path.join(base, file), old) for base, _, entries in os.walk(assets) for file in entries]
    source = 'каталог прежней сборки'
carried = 0
for name in sorted(set(names)):
    parts = name.split('/')
    if parts[0] != 'assets' or '..' in parts or not name.endswith(('.js', '.mjs', '.css')):
        continue
    src, dst = os.path.join(old, name), os.path.join(new, name)
    if os.path.islink(src) or not os.path.isfile(src) or os.path.lexists(dst):
        continue
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(src, dst)
    carried += 1
print(f'перенесено файлов прежней сборки: {carried} ({source})')
PY

# Меняем каталоги местами: игрок видит либо прежний, либо новый набор файлов.
previous="$ROOT/dist.previous"
find "$previous" -mindepth 1 -delete 2>/dev/null || true
rmdir "$previous" 2>/dev/null || true
if [ -d "$ROOT/dist" ]; then
  mv "$ROOT/dist" "$previous"
fi
mv "$work/dist" "$ROOT/dist"

printf 'пересборка конфигурации\n'
ROYAL_API_HOST="$API_HOST" "$ROOT/render-config.sh"

# Контейнер пересоздан, поэтому порт какое-то время не принимает соединения.
printf 'ожидание готовности edge\n'
ready=0
for _ in $(seq 1 30); do
  if [ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1/healthz 2>/dev/null || echo 000)" = "200" ]; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  printf 'edge не поднялся после пересборки\n' >&2
  exit 1
fi

printf 'проверка маршрутов\n'
fail=0
check() {
  local path=$1 expected=$2
  local code
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "http://127.0.0.1$path" 2>/dev/null || true)
  if [ "$code" != "$expected" ]; then
    printf '  %-46s ожидалось %s, получено %s\n' "$path" "$expected" "${code:-000}" >&2
    fail=1
  else
    printf '  %-46s %s\n' "$path" "$code"
  fi
}
check / 200
check /index.html 200
check /api/auth/me 200
check /healthz 200
check /game-modules/breaker/active.json 200
check /admin.html 404
check /admin 404
# Адрес админки не печатается: журнал публикации открыт всем.
if [ -f "$ROOT/admin-path.local" ]; then
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "http://127.0.0.1$(tr -d '[:space:]' < "$ROOT/admin-path.local")" 2>/dev/null || true)
  printf '  %-46s %s\n' 'страница админки' "${code:-000}"
  [ "$code" = "200" ] || { printf 'страница админки не открывается (%s)\n' "${code:-000}" >&2; fail=1; }
fi

# Первый домен списка без комментариев: с ним приходит игрок.
# sed работает построчно, поэтому переводы строк между доменами сохраняются.
domain=$(sed 's/[[:space:]]//g' "$ROOT/domains.txt" | grep -v '^#' | grep -v '^$' | head -n 1)

# Вход с origin зеркала должен доходить до маршрута, а чужой origin - отвергаться.
own=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -X POST http://127.0.0.1/api/auth/login \
  -H "Origin: https://$domain" -H 'Content-Type: application/json' -d '{}' 2>/dev/null || true)
foreign=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -X POST http://127.0.0.1/api/auth/login \
  -H 'Origin: https://evil.example.com' -H 'Content-Type: application/json' -d '{}' 2>/dev/null || true)
printf '  %-46s %s\n' "вход с origin зеркала ($domain)" "${own:-000}"
printf '  %-46s %s\n' 'вход с чужим origin' "${foreign:-000}"
[ "$own" = "400" ] || { printf 'вход с origin зеркала отвергнут (%s)\n' "${own:-000}" >&2; fail=1; }
[ "$foreign" = "403" ] || { printf 'чужой origin не отвергнут (%s)\n' "${foreign:-000}" >&2; fail=1; }

if [ "$fail" -ne 0 ]; then
  printf 'проверка не пройдена, прежний бандл возвращается\n' >&2
  find "$ROOT/dist" -mindepth 1 -delete 2>/dev/null || true
  rmdir "$ROOT/dist" 2>/dev/null || true
  if [ -d "$previous" ]; then mv "$previous" "$ROOT/dist"; fi
  ROYAL_API_HOST="$API_HOST" "$ROOT/render-config.sh" >/dev/null 2>&1 || true
  exit 1
fi

find "$previous" -mindepth 1 -delete 2>/dev/null || true
rmdir "$previous" 2>/dev/null || true

# Манифест опубликованной сборки нужен следующей публикации: по нему она
# отличит собственные файлы этой сборки от перенесённых.
cp "$manifest" "$ROOT/live-manifest.json.tmp"
mv "$ROOT/live-manifest.json.tmp" "$ROOT/live-manifest.json"

# Принятый архив и манифест больше не нужны: следующая публикация привезёт свои.
find "$ROOT/.incoming" -mindepth 1 -delete 2>/dev/null || true

printf '%s\n' "$commit" > "$ROOT/deployed-commit"
printf 'бандл %s опубликован\n' "$commit"
