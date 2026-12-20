# Письма Рояля в sender-mail

Сервис на сервере зеркала обрабатывает запросы асинхронно. HTTP 202 подтверждает постановку задания в очередь. Версия sender-mail `1def390baaa73834f4b3671d6e0f1935cdaf273d` не содержит `emails.partials.button` и `emails.layouts.message`. Первый выпуск добавил эти два файла. Второй выпуск оформляет письма Рояля в стиле входа в клуб. Режим доставки и ключи провайдеров остаются в sender-mail.

Для `royal-park` и ссылок `https://royal-park.top/mail.html#signup=` или `#reset=` два обработчика добавляют одну встроенную JPEG-иллюстрацию. Она передаётся по Content-ID. Важные сведения и кнопки остаются текстом. Подтверждение почты действует 30 минут, восстановление пароля 10 минут. Для других ссылок сохраняются исходные секции без картинок клуба. При обновлении sender-mail сверить оба обработчика, их интерфейсы, домены и встроенные шаблоны, прежде чем сохранять монтирования.

## Проверка без отправки писем

На сервере зеркала разместить проверенные файлы этого каталога из коммита выпуска в новом `/opt/royal-mail-views/v2`. Проверить фактический образ сервиса, не подключая сеть, очереди, данные и ключи. Для вывода HTML тестовых писем в base64 добавить переменную `ROYAL_PREVIEW=1` только в одноразовый контейнер.

```sh
cd /opt/sender-mail
views=/opt/royal-mail-views/v2
image=$(docker inspect sender-mail-app-1 --format '{{.Image}}')
docker run --rm --network none --entrypoint php \
  -e APP_ENV=testing -e APP_KEY=01234567890123456789012345678901 -e LOG_CHANNEL=stderr \
  -e SENDER_MODE=disabled -e CACHE_STORE=array -e SESSION_DRIVER=array \
  -v "$views/button.blade.php:/var/www/html/resources/views/emails/partials/button.blade.php:ro" \
  -v "$views/message.blade.php:/var/www/html/resources/views/emails/layouts/message.blade.php:ro" \
  -v "$views/RegistrationMailService.php:/var/www/html/app/Services/SystemMail/RegistrationMailService.php:ro" \
  -v "$views/PasswordRecoveryMailService.php:/var/www/html/app/Services/SystemMail/PasswordRecoveryMailService.php:ro" \
  -v "$views/club-envelope.jpg:/var/www/html/resources/images/mail/club-envelope.jpg:ro" \
  -v "$views/club-key.jpg:/var/www/html/resources/images/mail/club-key.jpg:ro" \
  -v "$views/check.php:/tmp/check.php:ro" "$image" /tmp/check.php
```

## Обновление и откат

Сравнить действующий `compose.override.yml` с сохранённым v1. Сделать резервную копию v1 и исходных обработчиков, сохранить тег текущего образа. Сверить текущую и будущую конфигурации Compose без вывода секретов. Допустимо заменить только монтирования двух шаблонов и добавить обработчики и иллюстрации для этих двух писем в app. Все шесть файлов подключаются только для чтения.

Атомарно заменить `/opt/sender-mail/compose.override.yml` проверенной версией v2 и выполнить `docker compose up -d --no-deps --no-build --wait app` в этом каталоге. Проверить образ, состояние app, обработчик очереди, доступность API, содержимое и режим монтирования файлов, сохранение переменных окружения, тома состояния и остальных служб. Проверять доставку только на разрешённый адрес. Не запускать повтор всей очереди.

Для отката сначала сверить образ, источники и отсутствие последующих изменений. Вернуть сохранённый `compose.override.yml` от v1 и пересоздать app той же командой. Проверить прежние два шаблона и состояние служб. Полное удаление файла переопределений вернёт ошибку сборки писем.
