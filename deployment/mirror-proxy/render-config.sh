#!/usr/bin/env bash
# Собирает конфигурацию зеркала из списка доменов и пересоздаёт edge.
#
# Схема: бандл из main лежит на этом сервере и отдаётся зеркалом, а всё
# остальное (API, лобби по WebSocket, игровые пакеты) проксируется на боевой
# хост. Для игрока это один origin, поэтому сессионная cookie боевого хоста
# остаётся first-party и вход работает без правок на проде.
#
# Домены берутся из domains.txt, который приезжает из репозитория вместе с
# публикацией. Проверки DNS здесь нет намеренно: домен в конфиге и сертификат
# Let's Encrypt связаны между собой, и проверка одного через другой зациклилась
# бы. Факт того, что домен обслуживает этот сервер, проверяется публикацией
# по телу ответа и по адресу боевого хоста.
set -euo pipefail

ROOT=${ROYAL_MIRROR_ROOT:-/opt/royal-mirror}
API_HOST=${ROYAL_API_HOST:?Set ROYAL_API_HOST to the public host of the backend}
API_ORIGIN=${ROYAL_API_ORIGIN:-https://$API_HOST}
LIST="$ROOT/domains.txt"
CADDYFILE="$ROOT/Caddyfile"

# Адрес игрока. Домены зеркала стоят за Cloudflare, поэтому соединение приходит
# с адреса Cloudflare, а настоящий адрес лежит в заголовке CF-Connecting-IP.
# Заголовку верим только от адресов Cloudflare (https://www.cloudflare.com/ips),
# от любого другого соединения адресом игрока считается само соединение.
# Бэкенду адрес передаётся одним значением в X-Forwarded-For: его лимиты входа
# считаются по игроку, а не по адресу зеркала.
CDN_PROXIES=${ROYAL_CDN_PROXIES:-173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32}

# Адрес страницы админки. Репозиторий публичный, поэтому адрес хранится только
# на этом сервере, в файле с одной строкой вида /some-name, и никогда не
# печатается: вывод скрипта попадает в открытый журнал GitHub Actions.
# Прежние адреса (/admin, /admin.html) закрыты всегда. Без файла страница
# не открывается нигде. Это не защита входа: права проверяет бэкенд.
ADMIN_PATH_FILE="$ROOT/admin-path.local"
admin_path=""
if [ -f "$ADMIN_PATH_FILE" ]; then
  admin_path=$(tr -d '[:space:]' < "$ADMIN_PATH_FILE")
  if ! printf '%s' "$admin_path" | LC_ALL=C grep -Eq '^/[a-z0-9][a-z0-9-]{4,63}$'; then
    printf 'адрес админки в %s записан неверно: нужны / и от 5 до 64 знаков a-z, 0-9, -\n' "$ADMIN_PATH_FILE" >&2
    exit 1
  fi
  case "$admin_path" in
    /admin|/assets|/chat-media|/licenses|/game-modules|/matchmake|/colyseus|/healthz|/multiplayer)
      printf 'адрес админки в %s занят другим маршрутом\n' "$ADMIN_PATH_FILE" >&2
      exit 1 ;;
  esac
else
  printf 'файла %s нет, страница админки закрыта\n' "$ADMIN_PATH_FILE" >&2
fi

domains=()
if [ -f "$LIST" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    domain=$(printf '%s' "$line" | tr -d '\r' | tr -d '[:space:]')
    if [ -z "$domain" ]; then continue; fi
    case "$domain" in \#*) continue ;; esac
    domains+=("$domain")
  done < "$LIST"
fi

if [ ${#domains[@]} -eq 0 ]; then
  printf 'нет ни одного домена в %s\n' "$LIST" >&2
  exit 1
fi

# Origin'ы зеркала: игрок приходит с origin домена зеркала, а бэкенд должен
# получить запрос от своего собственного домена, иначе он его отвергнет.
origin_pattern=""
for domain in "${domains[@]}"; do
  escaped=$(printf '%s' "$domain" | sed 's/\./\\./g')
  for scheme in https http; do
    if [ -z "$origin_pattern" ]; then
      origin_pattern="$scheme://$escaped"
    else
      origin_pattern="$origin_pattern|$scheme://$escaped"
    fi
  done
done

# Защитные заголовки браузера. Политика совпадает с server/securityHeaders.ts,
# это проверяет тест server-tests/security-headers.test.ts.
CONTENT_SECURITY_POLICY="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' data: blob: https: wss:; worker-src 'self' blob:; frame-src 'self' https:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"

emit_site() {
  printf '{\n'
  printf '\troot * /srv\n'
  printf '\tencode zstd gzip\n\n'

  printf '\t# Скрипты только с этого origin; запрет встраивания сайта в чужие страницы.\n'
  printf '\theader {\n\t\tContent-Security-Policy "%s"\n\t\tX-Content-Type-Options "nosniff"\n\t\tX-Frame-Options "SAMEORIGIN"\n\t\tReferrer-Policy "strict-origin-when-cross-origin"\n\t}\n\n' "$CONTENT_SECURITY_POLICY"

  printf '\t# Боевой хост проверяет Origin и отклоняет чужой (403 на /api/auth и в лобби).\n'
  printf '\t@mirrorOrigin header_regexp Origin ^(%s)$\n' "$origin_pattern"
  printf '\trequest_header @mirrorOrigin Origin %s\n\n' "$API_ORIGIN"

  printf '\t# Запрос с сессионной cookie (royal_session или royal_refresh), но без Origin, строгий бэкенд тоже\n'
  printf '\t# отвергает: такой запрос нельзя приписать зеркалу. Origin подставляется и здесь.\n'
  printf '\t@noOrigin {\n'
  printf '\t\tnot header Origin *\n'
  printf '\t\theader Cookie *royal_*\n'
  printf '\t}\n'
  printf '\trequest_header @noOrigin Origin %s\n\n' "$API_ORIGIN"

  printf '\t# Лобби и комнаты: WebSocket боевого хоста.\n'
  printf '\t@ws header Connection *Upgrade*\n'
  printf '\thandle @ws {\n\t\treverse_proxy https://%s {\n\t\t\theader_up Host %s\n\t\t\theader_up X-Forwarded-For {client_ip}\n\t\t}\n\t}\n\n' "$API_HOST" "$API_HOST"

  printf '\t# Локальный бандл из main.\n'
  # /index.html тоже отсюда: боевой хост отвечает на него переходом на сайт.
  for page in / /index.html; do
    printf '\thandle %s {\n\t\trewrite * /index.html\n\t\theader Cache-Control "no-store"\n\t\theader -Server\n\t\tfile_server\n\t}\n' "$page"
  done
  for dir in /assets /chat-media /licenses; do
    printf '\thandle %s/* {\n\t\theader Cache-Control "public, max-age=3600"\n\t\theader -Server\n\t\tfile_server\n\t}\n' "$dir"
  done
  printf '\n\t# Прежние адреса админки закрыты и не уходят на боевой хост.\n'
  for path in /admin '/admin/*' /admin.html; do
    printf '\thandle %s {\n\t\theader Cache-Control "no-store"\n\t\trespond 404\n\t}\n' "$path"
  done
  if [ -n "$admin_path" ]; then
    printf '\thandle %s {\n\t\trewrite * /admin.html\n\t\theader Cache-Control "no-store"\n\t\theader -Server\n\t\tfile_server\n\t}\n' "$admin_path"
  fi
  for file in /mail.html /legal.html /favicon.svg; do
    printf '\thandle %s {\n\t\theader Cache-Control "no-store"\n\t\theader -Server\n\t\tfile_server\n\t}\n' "$file"
  done

  printf '\n\t# Всё остальное: /api, /matchmake, /game-modules и прочие маршруты боевого хоста.\n'
  printf '\thandle {\n\t\treverse_proxy https://%s {\n\t\t\theader_up Host %s\n\t\t\theader_up X-Forwarded-For {client_ip}\n\t\t}\n\t}\n' "$API_HOST" "$API_HOST"
  printf '}\n\n'
}

{
  printf '{\n\tadmin off\n\tpersist_config off\n'
  printf '\tservers {\n\t\ttrusted_proxies static %s\n\t\tclient_ip_headers CF-Connecting-IP\n\t\ttrusted_proxies_strict\n\t}\n}\n\n' "$CDN_PROXIES"

  for domain in "${domains[@]}"; do
    printf '%s ' "$domain"
    emit_site
  done

  printf ':80 '
  emit_site
} > "$CADDYFILE"

cd "$ROOT"
docker compose up -d --force-recreate --remove-orphans >/dev/null

printf 'домены в конфиге: %s\n' "${domains[*]}"
