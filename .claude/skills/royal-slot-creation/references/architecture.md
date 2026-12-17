# Устройство нового слота

Сверено с main f733c071. Три последних слота (`thunder-hall`, `mira-bar`, `heatwave`) устроены одинаково, и новый слот повторяет их, а не старые слоты на slotKit.

## Какой слот брать образцом

| Механика | Образец | Почему |
|---|---|---|
| Каскады, кластеры, «8+ где угодно» | `thunder-hall` | 6×5, каскады, множители, бесплатные вращения с повтором; весь раунд считается при старте; три платных режима с ценой; повтор раунда клиентом проверен на 1500 случайных раундах |
| Линии или пути | `mira-bar` (устройство) + линии из `src/shared/heatwaveMath.ts` (`HW_LINES`, `hwLineWins`) | один старт без ходов, автоигра уже подключена |
| Выбор игрока, бонус с решениями | `heatwave` | бесплатные ходы с `revision` и `picks`, фазы решения, четыре режима с ценой, `validHeatwaveReply` привязывает ход к записи |

Старые слоты на `src/ui/slotKit` (Cosmic, Caramel, Velvet, «Конвой», Nitro, GIRLHUB, Мемы) образцом не годятся: `SlotSessions.ts` жёстко знает протоколы `luelon|caramel|convoy|nitro|afterglow` и `rulesVersion === 2`. Из kit можно брать отдельные части: `SlotAutoplay.ts` (`AUTO_SPIN_COUNTS`, так сделано в mira-bar), `SlotCascadeBoard.ts` (только 6×5), `SlotDialog.ts`.

Phaser и iframe слоты не используют. Поле рисуется DOM в React; персонаж может быть WebGL (`games/thunder-hall/thor.ts`) или набором поз.

## Шаблон slot-primitive

`AGENTS.md`: визуал слота разрабатывается на моках через `SlotActionsV1` в `templates/slot-primitive/` (его `AGENTS.md`, `README.md`, бриф новой темы), затем в `games/<slug>/` переносятся только игровой код, локальные стили и картинки (`docs/slot-primitive.md`, «От копии до модуля Royal»). Моки, редактор линий и оболочка стенда остаются в шаблоне. Автономная проверка не заменяет проверку в хосте.

Подключение к деньгам: адаптер `src/modules/RoyalSlotServices.ts` (`createRoyalSlotServices`) знает цену обычного старта Caramel, «Пути дракона» и Карибских (`startCost`) и требует, чтобы обычный спин стоил ровно ставку. Покупки и платные режимы в нём «не подключены, платным действиям нужен отдельный контракт» (`docs/slot-primitive.md`, «Покрытие механик»). Поэтому:
- слот только с обычным спином и бесплатными продолжениями: добавить игру в `startCost` и собрать `mount` на `createRoyalSlotServices` (образец «Путь дракона», `games/panda-dragon/wallet-binding.ts`);
- слот с покупкой или усиленным режимом: либо новая платная возможность адаптера со своими тестами (общий код хоста), либо своя `wallet-binding.ts`, как у «Чертога грома», HEATWAVE и «Бара Миры». Это решение назови владельцу на этапе клиента.

Правило в `AGENTS.md` с 20.11, но три последних слота (декабрь) шаблон не использовали: у «Чертога грома» и HEATWAVE покупки и платные режимы, которых адаптер не умеет, а «Бар Миры» без покупок мог бы обойтись адаптером. Не повторяй это молча, а назови выбор.

## Файлы по слоям

Готовая опись: коммиты «Чертога грома» совпадают с этапами скила. `git show --stat 43b42024` (математика), `7c2a1765` (сервер, кошелёк, квалификация), `622f8975` (клиент), `d9c9271f` (открытие и пересчёт 24 доказательств). У HEATWAVE: `8ed59d50`, `7f1fcae4`, `6313d53c`, `b10b4fa3`, `494b7f17`; у «Бара Миры»: `41f2b1f9`, `cb2a03c9`, `b6d73c87`, `82cf953a`.

Имена: `<stem>` в camelCase (`thunderHall`) для `src/shared` и `server/games`, `<slug>` в kebab-case (`thunder-hall`) для модуля, тестов, скриптов и документов. Проверка: `scripts/slot-wiring.mjs --slug <slug>`.

### A. Математика
- `src/shared/<stem>Math.ts`: сетка, таблица выплат, ленты или веса, `export const <NAME>_GAME = '<id>' as const`, версия правил. Без импортов.
- `docs/game-math/<slug>.md`, `scripts/game-math/<slug>-model.mjs`, `<slug>-sim.mjs`, `server-tests/<slug>-math.test.mjs`, скрипт `test:<slug>-math` в `package.json`.

### B. Раунд, сервер, кошелёк
- `src/shared/<stem>Round.ts`: запись раунда (`{version, stakeUnits, mode, priceUnits, draws[]}` и выбор игрока), `replay*`, `start*`, цена режима `*Price(mode, stake)` с округлением вверх, `*AwardParts` (выигрыш как дробь), `*_CLIENT_HEADER` (например `X-Royal-Thunder-Hall`).
- `src/shared/<stem>Transport.ts`: представление сессии и проверка ответа сервера.
- `server/games/<stem>.ts`: обёртка 10-14 строк, подставляет `randomInt` из `node:crypto`.
- `server/demoExpansion.ts`: резерв в `EXPANSION_MAX`, проверка сохранённой сессии рядом с `validThunderBaseSession` (около строки 120), ворота заголовка (409 «Обнови страницу…», если клиент старый), проверка `stakePolicyVersion === 1`, цена, применение и проверка раунда, новый булев параметр в конце `sessions()`, `active()`, `operate()`. Параметры позиционные и в длинных строках: легко перепутать порядок, сверяй с соседними играми.
- `server/demoWalletRoutes.ts`: `req.get(HEADER) === '1'` в GET и POST.
- `src/shared/casinoExpansion.ts`: `EXPANSION_GAMES`, название, текст правил, тип `settings`, ключ `ExpansionView`, проверка действий; `move` отвечает false, если у игры нет ходов.
- `src/shared/gameStakes.ts`: id в `royalCasinoGames`.
- `src/shared/roundPrecision.ts`: ветка в `expansionExactAward`.
- `src/wallet/ExpansionClient.ts`: поле версии правил, заголовок в `refresh()` и `send()`, проверки сессии и ответа.
- `src/modules/GameModuleCatalog.ts`: `{gameId, slug, apiVersion: 1, rulesVersion, progressVersion: 1, title}` и добавление в `GAME_MODULES`.
- `src/shared/arcadeCatalog.ts`: до открытия id в `isUnpublishedArcadeGame` (HTTP и денежный маршрут отвечают 410 до розыгрыша и списания).

### C. RTP и ставки
`scripts/game-math/rtp-policy.json`, ветка `kind` в `rtp-stakes.mjs` (`models`, `validateStakeProof`, `qualifyStakes`), `stake-runtime.mjs` (`runtimeRound`), `stakes-wallet.ts` (`qualifyStakeWallet`), список `added` в `scripts/qualify-game-rtp.mjs`, `manual-stake-case.mjs` (если у режима своя цена), при своей выборке `<slug>-qualify.mjs`. Доказательство `docs/game-math/qualifications/shared-stakes-<id>.json`. Подробности в `math.md`.

### D. Модуль
- `package.json`: `gameId`, `version`, `apiVersion`, `rulesVersion`, `progressVersion`, `entry`, `assetRoots`, скрипт `node ../../scripts/build-game-module.mjs --game <slug>`, при желании `preload` (до 16 картинок).
- `tsconfig.json` одной строкой: расширяет корневой и включает `entry.ts`.
- `entry.ts`: читает хост и показывает «обнови страницу» (`mountGameHostRefresh`), если хост не объявляет `manualStakes === 1` и нужную версию правил.
- `mount<Game>.tsx`: React, пауза, продолжение, уничтожение, уменьшенное движение, пересоздание при смене аккаунта.
- `wallet-binding.ts`: состояния `signed-out|busy|blocked|recover|sync-required|unsupported|ready`, `start`, `recover`, `refresh`.
- `story.ts`: клиентский повтор записи раунда (всё, что видно, строится из подтверждённой записи).
- `<Game>Game.tsx`, `sound.ts`, `en.ts`, `i18n.ts`, `<slug>.css`, `README.md` с карточкой событий, загрузчик.
- Картинки в `public/assets/<slug>/*.webp`.
- Мост хоста: сборщик подменяет `ExpansionClient`, `WalletClient`, `GameAudio`, `i18n` и другие модули из списка `bridgeModules` в `scripts/build-game-module.mjs` на объекты хоста. Чистый общий код и slotKit входят в пакет модуля.

### E. Проверки и стенды
- `tests/fixtures/<slug>-preview.html` и `.ts`: настоящий модуль, настоящие правила, `LocalClient` в памяти, колонка чата, кнопки «потерять ответ», «бонус», «переоткрыть», «пауза». Для запуска добавь запись в `.claude/launch.json` (файл не в Git, на каждом ПК свой) со свободным портом.
- `server-tests/<slug>-round.test.mjs`, `<slug>-wallet.test.ts`, `<slug>-client.test.mjs`, скрипты `test:<slug>-wallet` (через `scripts/database-test.ts`) и `test:<slug>-client`.
- Однострочные правки: в `server-tests/game-stakes-http.test.ts` новую игру **исключить** из общего цикла (как HEATWAVE, «Бар Миры», «Чертог грома»), в `server-tests/game-stakes-admission.test.mjs` добавить id в ожидаемое множество, в `server-tests/independent-modules.test.ts` увеличить число пакетов (тест падает до появления модуля), селектор поля в `tests/layout-sweep.spec.ts`. Скрипты `test:<slug>-math`, `test:<slug>-wallet`, `test:<slug>-client` в корневом `package.json`.
- `server/finance/nile-game-runtime.ts` в `sources` политики не правится, но входит в денежную цепочку: держи его в списке, как у соседей.

### F. Открытие (только по решению владельца)
`src/ui/RoyalPlatformCatalog.ts` (карточка, подпись, место в `featured()`, обложка), `src/ui/royal-platform.css`, `src/ui/GameChat.ts` (`virtualStakes`), `src/i18n/en.ts`, `server-tests/royal-platform.test.ts`; id в `ROYAL_PLATFORM_GAMES` и убрать из `isUnpublishedArcadeGame`; денежный маршрут Nile должен отвечать 409, а не 410 (`stakes-wallet.ts`). Затем снова пересчёт доказательств.

## Жизненный цикл раунда

- **Старт.** `ExpansionClient.act()` добавляет `stakePolicyVersion: 1` и новый `id: crypto.randomUUID()`. Сервер списывает полную цену один раз и проверяет `round.priceUnits === cost`.
- **Раунд целиком при старте.** Thunder Hall и «Бар Миры» считают все бесплатные вращения внутри `start` (`state = 'settled'`), ходов нет. Это самый простой для кошелька и квалификации вариант: выбирай его, если у игрока нет решений.
- **Бесплатные продолжения.** Если решения есть (HEATWAVE), ходы стоят 0, сервер проверяет `revision` и падает при ненулевой цене продолжения.
- **Восстановление.** Незавершённая операция сохраняется в `sessionStorage` до запроса, повтор идёт с тем же UUID; сервер повторяет ответ по `request_key` или отвечает 409 при другом теле. Модуль принимает раунд только при `round.id === operation.id`.
- **Переоткрытие.** Экран восстанавливается из записи, без повторного праздника.
- **Расчёт.** Точный выигрыш раунда `n/d` рассчитывается один раз: игрок получает `floor(n/d)` и ещё цент с вероятностью остатка (`roundPrecision.ts`). Поэтому показанный выигрыш может быть на цент больше повторённого: модуль сравнивает с `precisionBaseSession`, иначе блокирует игру (ошибка «Бара Миры» 10.12).
- **Новая версия правил.** Записи старой версии остаются читаемыми, новые старты требуют нового клиента (`supportsMiraBar`, заголовок `'2'`); старая политика остаётся в `versionProfiles`.
- **Автоигра.** Каждое вращение обычный платный старт; следующее ждёт полного показа предыдущего плюс 0,9 с; остановка на паузе, скрытом окне, выходе, неподтверждённом раунде, ошибке, неверной ставке и кнопке «Стоп» (`games/mira-bar/MiraBarGame.tsx`).
- **Скорость.** «Быстро» как ×2 с сохранением в `localStorage` (`royal.thunder-hall.fast`, `stage.setSpeed(2)`); пауза и уменьшенное движение сразу показывают итог.
