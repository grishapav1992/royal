@php
    $royalPage = 'https://royal-park.top/mail.html#';
    $signup = isset($verifyLink, $unsubLink) && str_starts_with($verifyLink, $royalPage.'signup=');
    $reset = isset($recoveryLink) && str_starts_with($recoveryLink, $royalPage.'reset=');
    $royal = $brandDomain === 'royal-park.top' && ($signup || $reset);
    $heading = $royal ? ($signup ? 'Подтверждение почты' : 'Восстановление пароля') : $title;
@endphp
<!doctype html>
<html lang="{{ $royal ? 'ru' : 'en' }}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{ $heading }}</title>
</head>
<body style="margin:0;background:#f4f1fb;color:#251846;font:16px/1.55 Arial,sans-serif;">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:24px 12px;">
        <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="max-width:528px;background:#ffffff;border-radius:16px;">
            <tr><td align="left" style="padding:28px 24px;">
                <p style="margin:0;color:#6240a2;font-weight:700;">{{ $royal ? 'РОЯЛЬ' : $brandName }}</p>
                <h1 style="font:700 25px/1.2 Arial,sans-serif;margin:12px 0 20px;">{{ $heading }}</h1>
                @if($royal && $signup)
                    <p>Чтобы создать аккаунт, откройте ссылку, введите адрес <strong style="word-break:break-all;">{{ $email }}</strong> и задайте пароль.</p>
                    <p>Ссылка действует 30 минут. Если вы запросили новое письмо, используйте ссылку из последнего письма.</p>
                    @include('emails.partials.button', ['url' => $verifyLink, 'label' => 'Подтвердить почту'])
                    <p style="font-size:14px;color:#514471;">Если вы не начинали регистрацию, проигнорируйте письмо или <a style="color:#503294;" href="{{ $unsubLink }}">отмените регистрацию</a>.</p>
                @elseif($royal && $reset)
                    <p>Мы получили запрос на смену пароля. Откройте ссылку, введите адрес этой почты и задайте новый пароль.</p>
                    <p>Ссылка действует 10 минут. После смены пароля войдите заново на всех устройствах.</p>
                    @include('emails.partials.button', ['url' => $recoveryLink, 'label' => 'Сменить пароль'])
                    <p style="font-size:14px;color:#514471;">Если вы не запрашивали смену пароля, проигнорируйте письмо. Пароль останется прежним.</p>
                @else
                    @yield('content')
                    <p style="font-size:14px;color:#514471;">@yield('note')</p>
                    @yield('links')
                @endif
            </td></tr>
        </table>
    </td></tr>
</table>
</body>
</html>
