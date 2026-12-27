# Зеркало фронтенда

Зеркало отдаёт клиентский бандл из `main` и проксирует API, лобби и игровые
пакеты на боевой хост. Для игрока это один origin, поэтому сессионная cookie
боевого хоста остаётся first-party.

## Что где лежит

| Что | Где на сервере | Источник в репозитории |
| --- | --- | --- |
| Бандл | `/opt/royal-mirror/dist` | артефакт `release:prepare --scope frontend` |
| Конфигурация edge | `/opt/royal-mirror/Caddyfile` | `deployment/mirror-proxy/render-config.sh` |
| Список доменов | `/opt/royal-mirror/domains.txt` | `deployment/mirror-proxy/domains.txt` |
| Compose | `/opt/royal-mirror/compose.yaml` | `deployment/mirror-proxy/compose.yaml` |
| Опубликованный коммит | `/opt/royal-mirror/deployed-commit` | - |

## Что отдаёт зеркало

- Локально: `/`, `/index.html`, `/assets/*`, `/chat-media/*`, `/licenses/*`, `/mail.html`, `/legal.html`, `/favicon.svg`.
- На боевой хост через reverse_proxy: `/api/*`, `/colyseus` (WebSocket), `/matchmake/*`, `/game-modules/*` и прочие маршруты.
- Страница админки: только по адресу из `/opt/royal-mirror/admin-path.local`. Прежние `/admin` и `/admin.html` отвечают 404.

## Адрес админки

Репозиторий публичный, поэтому адрес страницы не пишется в код, документы, журналы и записи о выпусках. Он лежит на
зеркале в `/opt/royal-mirror/admin-path.local` (доступ только root): одна строка, `/` и от 5 до 64 знаков `a-z`, `0-9`, `-`.
Публикация этот файл не трогает. Без файла страница закрыта, неверный адрес останавливает пересборку до записи конфигурации.

Чтобы сменить адрес, изменить файл и выполнить на сервере ту же команду, что в разделе «Добавить домен». Бэкенд
(`deployment/Caddyfile`) страницу не отдаёт. Скрытый адрес не заменяет защиту: права проверяет `/api/admin`.

## Адрес игрока

Бэкенд считает лимиты входа и писем с кодом по адресу игрока. Без
передачи адреса все игроки зеркала выглядели бы для него одним адресом
135.126.63.35 и делили бы один лимит.

- Зеркало берёт адрес из `CF-Connecting-IP`, только если соединение пришло с
  адреса Cloudflare (`CDN_PROXIES` в `render-config.sh`, список с
  https://www.cloudflare.com/ips). От любого другого соединения адресом
  игрока считается само соединение. Бэкенду адрес уходит одним значением
  в `X-Forwarded-For`.
- Бэкенд (`deployment/Caddyfile`) верит `X-Forwarded-For` только от
  135.126.63.35 и 2a14:6e40:6:758::1 и передаёт игре, платежам и ИИ одно
  значение. Подделанный заголовок от игрока, пришедшего напрямую, не
  учитывается. `X-Forwarded-Proto` и `X-Forwarded-Host` бэкенд ставит сам
  (`{scheme}`, `{host}`): иначе проверки `publish-mirror.sh` по
  `http://127.0.0.1` получали бы от игры переадресацию 308 на HTTPS.
- При смене адреса зеркала или при новом зеркале адрес нужно добавить в
  `trusted_proxies` бэкенда. Если Cloudflare обновит список, обновить
  `CDN_PROXIES`. Оба списка сверяет `server-tests/client-ip-forwarding.test.mjs`.

Порядок выкладки: сначала зеркало (бэкенд пока не верит его заголовку,
поведение не меняется), затем `deployment/Caddyfile` на бэкенде и
`caddy reload`. Откат в обратном порядке.

## Публикация из GitHub Actions

Workflow `Publish the mirror bundle` запускается вручную (`workflow_dispatch`).
Автоматической публикации по push в `main` нет.

Входные данные:

- `base` - необязательно. Коммит, который сейчас в бою на зеркале. Если поле
  оставить пустым, workflow сам прочитает `/opt/royal-mirror/deployed-commit`
  на зеркале. Если указать значение, оно должно совпадать с живым коммитом,
  иначе публикация останавливается. Поле `base` - это база подготовки:
  `release:prepare` требует production-коммит, а `origin/main` маркером
  выпуска не является.
- `reason` - причина публикации, попадает в запись о выпуске.

Шаги:

1. Основной коммит читается с зеркала, `release:prepare -- --scope frontend
   --base <base>` собирает бандл и манифест, `release:verify -- --github
   --scope frontend` сверяет манифест с `origin/main`.
2. Зеркало сообщает SHA-256 своих файлов, `pack-bundle.mjs` кладёт в архив
   только новые и изменённые. Остальные `publish-mirror.sh` берёт из рабочего
   бандла. После этого он сверяет каждый файл, загруженный и взятый на месте,
   с манифестом по SHA-256, меняет каталоги местами и пересоздаёт edge.
3. Проверяются маршруты, вход с origin зеркала и отказ чужого origin. При
   неудаче прежний бандл возвращается.
4. Запись о публикации добавляется в `deployment/SERVER.md` и отправляется в
   `main`.

## Вкладки, открытые до публикации

Открытая вкладка работает на той сборке, с которой загрузилась, и догружает
её части (игровое окно, клуб) по именам с хешем из `/assets`. Если после
публикации этих файлов нет, у игрока не открывается ни одна игра, пока он не
обновит страницу. Поэтому защита двойная:

- `publish-mirror.sh` переносит в новый бандл скрипты и стили уходящей сборки
  (`assets/**/*.js`, `*.mjs`, `*.css`), которых нет в новом бандле. Какие файлы
  свои у уходящей сборки, скрипт берёт из `/opt/royal-mirror/live-manifest.json`,
  манифеста прошлой публикации. Поэтому хранится ровно одно прежнее поколение,
  а файлы нового бандла никогда не перезаписываются. Если манифеста ещё нет,
  переносится всё из `dist/assets` с этими расширениями.
- Клиент (`src/network/buildRefresh.ts`) при сбое догрузки части сборки
  (`vite:preloadError`) читает главную страницу. Если она ссылается на другой
  входной скрипт, вышла новая сборка, и вкладка перезагружается сама, не чаще
  раза в минуту. При той же сборке (обрыв связи) ничего не происходит.

Проверка: `server-tests/mirror-previous-assets.test.mjs` в `npm run test:split`.

Ключ доступа и отпечаток хоста лежат в secrets `MIRROR_DEPLOY_KEY` и
`MIRROR_KNOWN_HOSTS`. Ключ `royal_mirror_ci` на сервере добавлен в
`/root/.ssh/authorized_keys`.

## Как запустить вручную

Вкладка Actions, workflow `Publish the mirror bundle`, кнопка `Run workflow`.
Достаточно указать `reason`. Поле `base` можно оставить пустым: workflow сам
прочитает живой коммит с зеркала.

Из командной строки:

```
gh workflow run mirror-publish.yml -f reason="<причина>"
```

Workflow пишет в `main` от имени `github-actions[bot]`. Права на запись в
ветку выдаются самим workflow (`contents: write` в job `record`), отдельные
настройки репозитория для этого не нужны. Автоматической публикации по push
в `main` нет: публикация идёт только из этого workflow.

## Что ещё нужно владельцу репозитория

Токен, который используется сейчас, не имеет прав администратора, поэтому
environments и защита ветки `main` настроить не удалось. Если ветку нужно
защитить required checks, это делается в настройках репозитория вручную:

Settings -> Branches -> Add rule -> `main` -> Require status checks to pass,
отметить `Release build and game RTP gate` и `Prepare the frontend bundle`.

## Добавить домен

1. Прописать A-запись домена на 135.126.63.35.
2. Дописать домен в `deployment/mirror-proxy/domains.txt`.
3. Выполнить публикацию из GitHub Actions или вручную на сервере:

```
cd /opt/royal-mirror
ROYAL_API_HOST=stealth-spark-gokmxooi.expresshost.cloud ./render-config.sh
```

Caddy сам берёт сертификат Let's Encrypt. Если домен стоит за CDN-прокси,
сертификат выпускается через HTTP-01 сквозь прокси.

## Обновить бандл вручную

Здесь загружается полный архив, `publish-mirror.sh` принимает и такой. На машине
со сборкой:

```
npm run release:prepare -- --scope frontend --base <production-commit>
npm run release:verify -- --github --scope frontend
tar czf /tmp/bundle.tar.gz -C . dist
scp /tmp/bundle.tar.gz module-build/release-manifest.frontend.json \
  root@135.126.63.35:/opt/royal-mirror/.incoming/
ssh root@135.126.63.35 'cd /opt/royal-mirror && ROYAL_API_HOST=stealth-spark-gokmxooi.expresshost.cloud \
  ./publish-mirror.sh .incoming/bundle.tar.gz .incoming/release-manifest.frontend.json <commit>'
```

## Схема

Прод не меняется: сессионная cookie боевого хоста остаётся first-party для зеркала.
