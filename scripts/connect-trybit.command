#!/bin/bash
# Ask for the Trybit keys without showing them and store them on the server through deployment/trybit-set-keys.py.
set +x
set -euo pipefail
royal_tb_api=''; royal_tb_shop=''; royal_tb_secret=''
trap 'unset royal_tb_api royal_tb_shop royal_tb_secret' EXIT
royal_tb_helper="$(cd "$(dirname "$0")/.." && pwd)/deployment/trybit-set-keys.py"
[[ -f "$royal_tb_helper" ]] || { printf '%s\n' 'Не найден deployment/trybit-set-keys.py рядом со скриптом.'; exit 1; }

trim() { local v="$1"; v="${v#"${v%%[![:space:]]*}"}"; printf '%s' "${v%"${v##*[![:space:]]}"}"; }

printf '%s\n' 'Подключение ключей Trybit к Роялю' \
  'Ключи вводятся скрыто и передаются на сервер по защищённому SSH.' \
  'Trybit для игроков остаётся выключенным. Перезапускается только платёжный сервис, игра не трогается.' ''
printf 'Вставьте API Key и нажмите Enter: '
IFS= read -r -s royal_tb_api < /dev/tty; printf '\n'
printf 'Вставьте Shop ID и нажмите Enter: '
IFS= read -r royal_tb_shop < /dev/tty
printf 'Вставьте Secret Key и нажмите Enter: '
IFS= read -r -s royal_tb_secret < /dev/tty; printf '\n'
royal_tb_api="$(trim "$royal_tb_api")"; royal_tb_shop="$(trim "$royal_tb_shop")"; royal_tb_secret="$(trim "$royal_tb_secret")"

royal_tb_key='^[A-Za-z0-9._:/+=-]{16,512}$'
if [[ ! "$royal_tb_api" =~ $royal_tb_key ]]; then printf '%s\n' 'API Key не похож на ключ: нужен только сам ключ, без пробелов и кавычек.'; exit 1; fi
if [[ ! "$royal_tb_shop" =~ ^[A-Za-z0-9_-]{1,128}$ ]]; then printf '%s\n' 'Shop ID не похож на идентификатор магазина.'; exit 1; fi
if [[ ! "$royal_tb_secret" =~ $royal_tb_key ]]; then printf '%s\n' 'Secret Key не похож на ключ: нужен только сам ключ, без пробелов и кавычек.'; exit 1; fi
if [[ "$royal_tb_api" == "$royal_tb_secret" ]]; then printf '%s\n' 'API Key и Secret Key совпадают: проверьте, что вставлены разные ключи.'; exit 1; fi

# The helper travels as a command argument (it holds no secret); the keys go only through stdin.
royal_tb_code="$(base64 < "$royal_tb_helper" | tr -d '\n')"
printf 'Сохраняю ключи и перезапускаю платёжный сервис, это до двух минут...\n'
printf '{"apiKey":"%s","shopId":"%s","secretKey":"%s"}' "$royal_tb_api" "$royal_tb_shop" "$royal_tb_secret" \
  | ssh -i "$HOME/.ssh/royal_server_ed25519" -o BatchMode=yes -o ConnectTimeout=15 root@45.192.12.242 \
    "python3 -c \"import base64;exec(compile(base64.b64decode('$royal_tb_code'),'trybit-set-keys.py','exec'))\""
unset royal_tb_api royal_tb_shop royal_tb_secret
printf '%s\n' 'Готово. Ключи не отображались и не записывались в историю команд. Это окно можно закрыть.'
