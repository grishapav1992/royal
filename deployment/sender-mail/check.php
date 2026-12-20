<?php
// Render synthetic mail in a disposable, offline sender-mail container. No queue or provider calls.
declare(strict_types=1);

use App\Dto\Email;
use App\Dto\Mail\Arguments\PasswordRecoveryArgumentDTO;
use App\Dto\Mail\Arguments\VerifyArgumentDTO;
use App\Helpers\Html2Text;
use App\Mail\Template;
use App\Services\SystemMail\PasswordRecoveryMailService;
use App\Services\SystemMail\RegistrationMailService;

require 'vendor/autoload.php';
$app = require 'bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

function checkMail(bool $ok, string $reason): void
{
    if (!$ok) throw new RuntimeException($reason);
}

foreach (['royal-park' => 'royal-park.top', 'royal-club' => 'royal-club.online'] as $brand => $domain) {
    $royal = $brand === 'royal-park';
    $base = 'https://'.$domain.'/mail.html#';
    $signup = $base.'signup='.str_repeat('a',64);
    $cancel = $base.'cancel-signup='.str_repeat('b',64);
    $reset = $base.'reset='.str_repeat('c',64);
    foreach ([true, false] as $verify) {
        $message = new Email('0d7211e9-509c-44e1-bc8f-05f047f60458', 'test@example.test', $brand,
            $verify ? Template::Verify : Template::PasswordRecovery,
            $verify ? new VerifyArgumentDTO($domain, $signup, $cancel) : new PasswordRecoveryArgumentDTO($domain, $reset));
        $renderer = $verify ? new RegistrationMailService() : new PasswordRecoveryMailService();
        $html = $renderer->render($message);
        $plain = Html2Text::convert($html, ['ignore_errors' => true]);
        $links = $verify ? [$signup, $cancel] : [$reset];
        checkMail(substr_count($html, 'href="') === count($links), 'Unexpected link count');
        foreach ($links as $link) {
            checkMail(str_contains($html, 'href="'.$link.'"') && str_contains($plain, $link), 'Lost a link');
        }
        foreach ([$html, $plain] as $body) {
            if ($royal) {
                checkMail(str_contains($body, $verify ? '30 минут' : '10 минут') && !str_contains($body, '12 hours'), 'Wrong expiry');
            } else {
                checkMail(str_contains($body, $verify ? 'Verify email' : 'Recover password'), 'Original content missing');
            }
        }
        echo $brand.' '.($verify ? 'signup' : 'reset')." OK\n";
    }
}
