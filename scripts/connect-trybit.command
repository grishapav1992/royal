#!/bin/bash
# Take the Trybit keys from the clipboard one by one (never shown, never typed into the shell)
# and store them on the server through deployment/trybit-set-keys.py.
set +x
set -euo pipefail
royal_tb_api=''; royal_tb_shop=''; royal_tb_secret=''
trap 'unset royal_tb_api royal_tb_shop royal_tb_secret' EXIT
royal_tb_helper="$(cd "$(dirname "$0")/.." && pwd)/deployment/trybit-set-keys.py"
[[ -f "$royal_tb_helper" ]] || { printf '%s\n' 'Не найден deployment/trybit-set-keys.py рядом со скриптом.'; exit 1; }

trim() { local v="$1"; v="${v//$'\r'/}"; v="${v//$'\n'/}"; v="${v#"${v%%[![:space:]]*}"}"; printf '%s' "${v%"${v##*[![:space:]]}"}"; }
# Waits for Enter, then reads the clipboard and clears it.
take() {
  printf '\nСкопируйте %s кнопкой копирования в кабинете Trybit, вернитесь сюда и нажмите Enter. ' "$1" >&2
  IFS= read -r _ < /dev/tty
  local v; v="$(trim "$(pbpaste)")"; printf '' | pbcopy
  printf 'Получено из буфера: %s знаков.\n' "${#v}" >&2
  printf '%s' "$v"
}

printf '%s\n' 'Подключение ключей Trybit к Роялю' \
  'Ключи берутся из буфера обмена, на экран не выводятся, буфер очищается после каждого ключа.' \
  'Ничего не вставляйте в это окно: только копируйте в кабинете и нажимайте Enter.' \
  'Trybit для игроков остаётся выключенным. Перезапускается только платёжный сервис, игра не трогается.'
royal_tb_api="$(take 'API Key')"
royal_tb_shop="$(take 'Shop ID')"
royal_tb_secret="$(take 'Secret Key')"

check_key() {
  local name="$1" value="$2"
  if (( ${#value} < 16 || ${#value} > 512 )); then
    printf '%s: %s знаков, допустимо от 16 до 512. Ключ не отправлен.\n' "$name" "${#value}"; exit 1
  fi
  if [[ ! "$value" =~ ^[A-Za-z0-9._:/+=-]+$ ]]; then
    printf '%s: в ключе есть пробел, кавычка или другой необычный знак. Ключ не отправлен.\n' "$name"; exit 1
  fi
}
check_key 'API Key' "$royal_tb_api"
if [[ ! "$royal_tb_shop" =~ ^[A-Za-z0-9_-]{1,128}$ ]]; then printf '%s\n' 'Shop ID не похож на идентификатор магазина.'; exit 1; fi
check_key 'Secret Key' "$royal_tb_secret"
if [[ "$royal_tb_api" == "$royal_tb_secret" ]]; then printf '%s\n' 'API Key и Secret Key совпадают: проверьте, что скопированы разные ключи.'; exit 1; fi

# The helper travels as a command argument (it holds no secret); the keys go only through stdin.
royal_tb_code="$(base64 < "$royal_tb_helper" | tr -d '\n')"
printf '\nСохраняю ключи и перезапускаю платёжный сервис, это до двух минут...\n'
printf '{"apiKey":"%s","shopId":"%s","secretKey":"%s"}' "$royal_tb_api" "$royal_tb_shop" "$royal_tb_secret" \
  | ssh -i "$HOME/.ssh/royal_server_ed25519" -o BatchMode=yes -o ConnectTimeout=15 root@45.192.12.242 \
    "python3 -c \"import base64;exec(compile(base64.b64decode('$royal_tb_code'),'trybit-set-keys.py','exec'))\""
unset royal_tb_api royal_tb_shop royal_tb_secret
printf '%s\n' 'Готово. Ключи не отображались и не записывались в историю команд. Это окно можно закрыть.'
