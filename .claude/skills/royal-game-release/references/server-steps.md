# Шаги на сервере

Бэкенд `root@45.192.12.242`, ключ `~/.ssh/royal_server_ed25519` (правила доступа в `AGENTS.md` и `deployment/SERVER.md`). Ключ и `.env` не печатать и не копировать.

```bash
SSH='ssh -i $HOME/.ssh/royal_server_ed25519 -o BatchMode=yes root@45.192.12.242'
SCP='scp -i $HOME/.ssh/royal_server_ed25519 -o BatchMode=yes'
```

Ниже `<H>` это папка выпуска с помощниками снимка (из `find-kit.mjs --live`), `<N>` имя нового выпуска, `<W>` рабочая папка задачи `artifacts/work/<задача>/` в рабочей копии.

## Снимок боя и прежний манифест

Снимок пиши в файл на сервере и забирай `scp`: через вывод SSH большой JSON обрезается.

```bash
$SSH "cd /opt/royal-releases/<H> && python3 -B snapshot.py > /tmp/<N>-before.json && sha256sum snapshot.py snapshot-base.py image_metadata.py"
$SCP root@45.192.12.242:/tmp/<N>-before.json <W>/before.json
```

Из вывода `sha256sum` составь `<W>/helpers.json` ровно с тремя ключами: `{"snapshot.py": "...", "snapshot-base.py": "...", "image_metadata.py": "..."}`.

Сверь `sourceCommit` в `before.json` с `--base`, с которым шла подготовка. Если другой выпуск хоста успел сменить основу, пакет нужно готовить заново от новой основы и новой проекции хоста: `prepare.mjs` откажет «Release targets another production baseline».

Прежний манифест игры (версия из `find-kit.mjs --live`):

```bash
$SCP root@45.192.12.242:/opt/royal-game-modules/<gameId>/versions/<прежняя-версия>/manifest.json <W>/prior-manifest.json
```

`snapshot.py` падает с «Prepared image changed», если в эту минуту другой чат ставит свой выпуск. Подожди и сними снимок снова.

## Упаковка

```bash
node deployment/releases/<N>/prepare.mjs <W>/before.json <W>/prior-manifest.json <W>/helpers.json <W>/browser-report.json <W>/out <коммит-с-publish.py>
```

`<W>/out` не должна существовать. Скрипт сверяет HEAD с манифестом подготовки, основу со снимком, контракты с реестром установленного хоста, квитанцию исходников с входами сборки и прежний манифест с боевым.

## Загрузка и установка

Архив с Mac только так, иначе на сервер попадут файлы `._*`, и установщик отклонит пакет:

```bash
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf <W>/<N>.tgz -C <W>/out .
$SCP <W>/<N>.tgz root@45.192.12.242:/tmp/
$SSH "mkdir /opt/royal-releases/<N> && tar -xzf /tmp/<N>.tgz -C /opt/royal-releases/<N> && rm /tmp/<N>.tgz"
$SSH "cd /opt/royal-releases/<N> && python3 publish.py"
```

`publish.py` под тремя замками сверяет бой со снимком, сохраняет исходники, прежний пакет и тег образа в `/opt/royal-backups/<N>`, заменяет исходники игры в `/opt/royal`, ставит пакет через `scripts/game-module-release.py` и сверяет бой после. При ошибке он сам возвращает указатель и исходники. Результат в `/opt/royal-releases/<N>/published.json`.

Повтор после отказа:
- код 75: занят замок, тот же комплект повторить позже;
- «Unexpected production inventory changes» до изменений: снять новый `before.json`, заново `prepare.mjs` в новую папку `out`, заменить на сервере `before.json` и `operator.json` (папку `/opt/royal-releases/<N>` можно пересоздать, пока нет `published.json` и `/opt/royal-backups/<N>`);
- «Publication already attempted»: установка уже начиналась, сначала разобраться по `published.json`, `backup.json` и указателю, ничего не удалять.

## Обслуживание

```bash
$SSH "systemctl start royal-dev-app-retention.service; systemctl is-enabled royal-dev-app-retention.timer; systemctl is-active royal-dev-app-retention.timer; cat /opt/royal-maintenance/last-result.json"
```

Нужно `status: completed`, таймер enabled и active, приложение healthy, свободно не меньше 5 GiB. Если служба в состоянии auto-restart после чужой ошибки, установщик обслуживания отказывает: смотри `journalctl -u royal-dev-app-retention.service -n 50` и `deployment/maintenance/README.md`.

## Публичные проверки

```bash
$SSH "docker inspect -f '{{.State.Health.Status}}' royal-game-1; docker exec royal-game-1 node -e \"fetch('http://127.0.0.1:2567/healthz').then(r=>r.text()).then(console.log)\""
for d in royal-park.top royal-club.online fresh-royal.xyz; do curl -fsS "https://$d/game-modules/<gameId>/active.json" | shasum -a 256; done
```

Порт 2567 и проверка здоровья заданы в `compose.yaml` (сервис `game`); если команда не ответила, сверь там. Хеш указателя должен совпасть с `module-dist/<gameId>/active.json`, скрипт пакета по пути из указателя с локальным файлом. Новые адреса `/assets/*` не запрашивай через домены до публикации: Cloudflare хранит ответы 4 часа вместе с 404.
