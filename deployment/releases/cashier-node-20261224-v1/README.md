# Другой публичный узел тестовой кассы, 24.12.2026

Первый вывод на боевом сервере (10 тестовых USDC, Base Sepolia) остался в очереди после одобрения. Перед подписью касса просматривает сеть, чтобы не заплатить дважды. Узел `https://sepolia.base.org` отдаёт в `eth_getLogs` не больше 200 блоков за запрос, блоки выходят раз в 0,2 секунды, поэтому нужно около 50 запросов подряд. Узел отвечал HTTP 429, и просмотр каждый раз начинался заново.

Меняются два значения платёжного сервиса. Программы, база и остальные настройки остаются.

| Файл на сервере | Было | Стало |
| --- | --- | --- |
| `/opt/royal/compose.cashier-test.yaml`, `CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY` | `https://sepolia.base.org` | `https://base-sepolia-rpc.publicnode.com` |
| `/opt/royal-payment-secrets/cashier-networks.json`, `maxBlockRange` сети `base-sepolia` | `200` | `2000` |

Второй узел прежний: `https://base-sepolia.gateway.tenderly.co`. Проверка с сервера до замены: 45 запросов подряд по 200 блоков первый узел принял без отказов, второй отказал в 9; запросы по 2000 блоков приняли оба.

Замена: `python3 switch.py check`, затем `python3 switch.py apply` в `/opt/royal-releases/cashier-node-20261224-v1`. Программа берёт замки публикации, сохраняет прежние файлы в `/opt/royal-backups/cashier-node-20261224-v1`, перезапускает только `royal-payments-1` и сама возвращает прежние файлы, если сервис не поднялся или изменилось что-то ещё. Откат: `python3 switch.py rollback`.

Для настоящих денег нужны два платных узла (`docs/crypto-gateway-mainnet-launch.md`).
