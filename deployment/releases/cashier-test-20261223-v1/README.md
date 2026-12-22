# Касса на тестовых монетах: порядок установки

Три выпуска, один за другим. Первые два ставят программы с выключенной кассой, третий её включает. Устанавливать только с согласия владельца.

| Шаг | Папка | Что меняется |
|---|---|---|
| 1 | `cashier-payments-20261223-v1` | программа платёжного сервиса, её исходники, из Caddy уходит адрес Trybit |
| 2 | `cashier-host-20261223-v1` | программа игрового сервера и 13 исходников |
| 3 | `cashier-test-20261223-v1` | настройки двух служб, тестовые ключи, программа резервных копий |

Порядок важен: у двух программ семь общих исходников, а обслуживание сервера сверяет исходники с последним выпуском игрового сервера.

## До установки

1. Ветка влита в `main` коммитом слияния (не склейкой): проекции ссылаются на коммиты ветки.
2. Проверки на `main` прошли.
3. На сервере больше 5 ГБ свободно, сделана свежая резервная копия: `systemctl start royal-finance-backup.service`.
4. Третья подпись репетиции сделана. Без неё пополнение и игра работают, а выводы ждут: модуль на паузе.

## Шаг 1. Платёжный сервис

1. Загрузить `install.py` и `runtime-inventory.cjs` в новую папку `/opt/royal-releases/cashier-payments-20261223-v1`, выполнить `python3 install.py snapshot`, сохранить ответ как `before.json`.
2. `node deployment/releases/cashier-payments-20261223-v1/prepare.mjs <before.json> <пустая папка>`.
3. Загрузить результат в ту же папку на сервере, выполнить `python3 install.py release`. Код 75 значит, что идёт другой выпуск: повторить позже.

Программа собирается из проверенной проекции, а не из `main`: в `main` есть чужие изменения, которых нет на бою. Библиотека подписи входит в саму программу, поэтому зависимости образа не меняются.

## Шаг 2. Игровой сервер

1. Снимок `snapshot.py` так же, как у `pvp-fair-20261222-v1`.
2. `npm run release:prepare -- --base <коммит на бою> --scope backend --backend-projection deployment/releases/cashier-host-20261223-v1/backend-projection.json`, затем `npm run release:verify -- --github`.
3. `node deployment/releases/cashier-host-20261223-v1/prepare.mjs <before.json> <пустая папка>`, загрузить, выполнить `python3 deploy.py release`.

Каталог игр не меняется: 23 игры до и после.

## Шаг 3. Включение

1. `node deployment/releases/cashier-test-20261223-v1/prepare.mjs <чат владельца> <пустая папка>`, загрузить в `/opt/royal-releases/cashier-test-20261223-v1` всё, кроме `networks.server.json`.
2. В `/opt/royal-payment-secrets` положить пять файлов, владелец 1000, права 0400: `cashier-networks.json` (это `networks.server.json`), `cashier-gas-key`, `cashier-payout-key`, `cashier-sender-key`, `cashier-telegram-token`. Все ключи тестовые и разные. Содержимое не печатать.
3. `python3 configure.py check <аккаунты через запятую>`, затем то же с `apply`. При любом сбое прежние настройки возвращаются сами.
4. `python3 configure.py backup`: делает полную копию, проверяет, что в ней есть деньги игр, и пробно восстанавливает её в закрытый контейнер.

`python3 configure.py rollback` выключает кассу. Данные в базе остаются, но игроки не видят деньги кассы в играх, пока она выключена.

## После установки

- Опубликовать зеркало (`mirror-publish.yml`), проверить вход, кассу и кабинет на сайте.
- Запустить обслуживание `royal-dev-app-retention.service`, убедиться, что оно завершилось успешно и свободно больше 5 ГБ.
- Записать коммиты, образы и результат в `deployment/SERVER.md`.

## Проверки комплектов

```bash
node --test deployment/releases/cashier-payments-20261223-v1/test-prepare.mjs
```

```bash
python3 deployment/releases/cashier-test-20261223-v1/test_configure.py
```

```bash
node --import tsx --test deployment/releases/cashier-test-20261223-v1/test-settings.test.ts
```
