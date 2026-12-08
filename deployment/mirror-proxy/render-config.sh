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

  printf '\t# Запрос с сессионной cookie, но без Origin, строгий бэкенд тоже\n'
  printf '\t# отвергает: такой запрос нельзя приписать зеркалу. Origin подставляется и здесь.\n'
  printf '\t@noOrigin {\n'
  printf '\t\tnot header Origin *\n'
  printf '\t\theader Cookie *royal_session=*\n'
  printf '\t}\n'
  printf '\trequest_header @noOrigin Origin %s\n\n' "$API_ORIGIN"

  printf '\t# Лобби и комнаты: WebSocket боевого хоста.\n'
  printf '\t@ws header Connection *Upgrade*\n'
  printf '\thandle @ws {\n\t\treverse_proxy https://%s {\n\t\t\theader_up Host %s\n\t\t}\n\t}\n\n' "$API_HOST" "$API_HOST"

  printf '\t# Локальный бандл из main.\n'
  printf '\thandle / {\n\t\trewrite * /index.html\n\t\theader Cache-Control "no-store"\n\t\theader -Server\n\t\tfile_server\n\t}\n'
  for dir in /assets /chat-media /licenses; do
    printf '\thandle %s/* {\n\t\theader Cache-Control "public, max-age=3600"\n\t\theader -Server\n\t\tfile_server\n\t}\n' "$dir"
  done
  for file in /admin.html /favicon.svg; do
    printf '\thandle %s {\n\t\theader Cache-Control "no-store"\n\t\theader -Server\n\t\tfile_server\n\t}\n' "$file"
  done

  printf '\n\t# Всё остальное: /api, /matchmake, /game-modules и прочие маршруты боевого хоста.\n'
  printf '\thandle {\n\t\treverse_proxy https://%s {\n\t\t\theader_up Host %s\n\t\t}\n\t}\n' "$API_HOST" "$API_HOST"
  printf '}\n\n'
}

{
  printf '{\n\tadmin off\n\tpersist_config off\n}\n\n'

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
