@php
    $club = isset($clubBanner) && $brandDomain === 'royal-park.top';
    $signup = isset($verifyLink, $unsubLink);
    $heading = $club ? ($signup ? 'Подтверждение почты' : 'Восстановление пароля') : $title;
@endphp
<!doctype html>
<html lang="{{ $club ? 'ru' : 'en' }}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{ $heading }}</title>
    @if($club)
    <style>
        @media only screen and (max-width: 560px) {
            .club-outer { padding: 10px 6px !important; }
            .club-brand { font-size: 28px !important; line-height: 34px !important; padding: 14px 0 !important; }
            .club-copy { padding: 19px 15px 20px !important; }
            .club-copy h1 { font-size: 25px !important; line-height: 30px !important; }
            .club-intro { font-size: 17px !important; line-height: 24px !important; }
            .club-time { font-size: 16px !important; padding: 18px 0 !important; }
            .club-action { font-size: 19px !important; line-height: 24px !important; padding: 15px 6px !important; }
            .club-footer { font-size: 15px !important; line-height: 21px !important; }
        }
    </style>
    @endif
</head>
@if($club)
<body style="margin:0;padding:0;background:#f5ebdc;color:#46232d;font-family:Arial,sans-serif;">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#f5ebdc">
    <tr><td class="club-outer" align="center" style="padding:24px 12px;">
        <!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#fffaf1"
               style="max-width:600px;background:#fffaf1;border:1px solid #c9ab7f;border-radius:17px;border-spacing:0;">
            <tr><td class="club-brand" align="center" style="padding:15px 0;color:#34232e;font:bold 40px/46px Georgia,serif;letter-spacing:2px;">
                <span aria-hidden="true" style="color:#a46b10;">♛</span> РОЯЛЬ
            </td></tr>
            <tr><td align="center" style="line-height:0;font-size:0;">
                <img src="cid:{{ $clubBanner }}" alt="" width="598" border="0" style="display:block;width:100%;max-width:598px;height:auto;">
            </td></tr>
            <tr><td class="club-copy" align="center" style="padding:22px 30px 26px;color:#46232d;">
                <h1 style="margin:0 0 14px;color:#44232d;font:bold 38px/44px Georgia,serif;">{{ $heading }}</h1>
                <p class="club-intro" style="max-width:450px;margin:0 auto;color:#46232d;font:23px/30px Arial,sans-serif;">{{ $signup
                    ? 'Чтобы создать аккаунт, подтвердите почту и задайте пароль.'
                    : 'Чтобы вернуть доступ к аккаунту, задайте новый пароль.' }}</p>
                <p class="club-time" style="margin:0;padding:23px 0;color:#46232d;font:bold 22px/28px Arial,sans-serif;">
                    <span aria-hidden="true" style="color:#996511;font:30px/28px Georgia,serif;vertical-align:-1px;">◷</span>&nbsp;
                    Ссылка действует {{ $signup ? '30 минут' : '10 минут' }}
                </p>
                <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
                    <tr><td align="center" bgcolor="#244832" style="border-radius:13px;mso-padding-alt:18px 12px;">
                        <a class="club-action" href="{{ $signup ? $verifyLink : $recoveryLink }}"
                           style="display:block;padding:18px 12px;color:#fffaf1;font:bold 27px/33px Arial,sans-serif;text-decoration:none;">{{ $signup ? 'Подтвердить почту' : 'Сменить пароль' }}</a>
                    </td></tr>
                </table>
                <table role="presentation" aria-hidden="true" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin:18px 0 14px;">
                    <tr>
                        <td width="47%"><div style="font-size:1px;line-height:1px;background:#bf9143;">&nbsp;</div></td>
                        <td align="center" style="color:#ac701a;font:16px/20px Georgia,serif;">◆</td>
                        <td width="47%"><div style="font-size:1px;line-height:1px;background:#bf9143;">&nbsp;</div></td>
                    </tr>
                </table>
                <p class="club-footer" style="margin:0;color:#58333a;font:19px/26px Arial,sans-serif;">
                    @if($signup)
                        Не вы начали регистрацию?<br>
                        <a href="{{ $unsubLink }}" style="color:#58333a;text-decoration:underline;">Отменить регистрацию</a>
                    @else
                        Не запрашивали смену пароля?<br>
                        Просто проигнорируйте это письмо.
                    @endif
                </p>
            </td></tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
</table>
</body>
@else
<body style="margin:0;background:#f4f1fb;color:#251846;font:16px/1.55 Arial,sans-serif;">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:24px 12px;">
        <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="max-width:528px;background:#ffffff;border-radius:16px;">
            <tr><td align="left" style="padding:28px 24px;">
                <p style="margin:0;color:#6240a2;font-weight:700;">{{ $brandName }}</p>
                <h1 style="font:700 25px/1.2 Arial,sans-serif;margin:12px 0 20px;">{{ $heading }}</h1>
                @yield('content')
                <p style="font-size:14px;color:#514471;">@yield('note')</p>
                @yield('links')
            </td></tr>
        </table>
    </td></tr>
</table>
</body>
@endif
</html>
