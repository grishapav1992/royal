# Второй публичный узел тестовой кассы, 24.12.2026

Первый вывод на боевом сервере (10 тестовых USDC, Base Sepolia) остался в очереди после одобрения. Каждый шаг вывода сверяет ответы двух узлов, а второй узел `https://base-sepolia.gateway.tenderly.co` отвечал HTTP 429 на часть запросов. Одного отказа достаточно, чтобы шаг начался заново через минуту.

Меняется одна строка `/opt/royal/compose.cashier-test.yaml`. Программы, база и остальные настройки остаются.

| Настройка | Было | Стало |
| --- | --- | --- |
| `CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY` | `https://base-sepolia.gateway.tenderly.co` | `https://base-sepolia-rpc.publicnode.com` |

Первый узел прежний: `https://sepolia.base.org`, `maxBlockRange` 200 (больше он не принимает).

Замена: `python3 switch.py check`, затем `python3 switch.py apply` в `/opt/royal-releases/cashier-node-20261224-v2`. Программа берёт замки публикации, сохраняет прежний файл в `/opt/royal-backups/cashier-node-20261224-v2`, перезапускает только `royal-payments-1` и сама возвращает прежний файл, если сервис не поднялся или изменилось что-то ещё. Откат: `python3 switch.py rollback`.

Для настоящих денег нужны два платных узла (`docs/crypto-gateway-mainnet-launch.md`).
