<?php
// Pipe to the official app image in a disposable container with networking disabled.
declare(strict_types=1);

use App\Dto\Email;
use App\Helpers\Html2Text;
use App\Mail\EmailContract;
use App\Mail\SendEmailSchema;
use App\Services\EmailDocumentation;
use App\Services\PromoMailService;
use App\Services\SystemMailService;

require 'vendor/autoload.php';
$app = require 'bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$examples = (new EmailDocumentation())->document()['methods'][0]['x-http']['requestExamples'];
if (count($examples) !== 8) throw new RuntimeException('Unexpected API version');
foreach ($examples as $type => $example) {
    $data = $example['templateData'];
    $domain = $data['senderDomain'];
    $page = 'https://'.$domain.'/mail.html#';
    if ($type === 'emailVerification') {
        $data['verificationUrl'] = $page.'signup='.str_repeat('a', 64);
        $data['unsubscribeUrl'] = $page.'cancel-signup='.str_repeat('b', 64);
    } elseif ($type === 'passwordRecovery') {
        $data['passwordResetUrl'] = $page.'reset='.str_repeat('c', 64);
    }
    $argument = EmailContract::createArgument($type, $data);
    $message = new Email('0d7211e9-509c-44e1-bc8f-05f047f60458', 'test@example.test',
        SendEmailSchema::brandsByDomain()[$domain], $argument::template(), $argument);
    $service = $app->make($type === 'promo' ? PromoMailService::class : SystemMailService::class);
    $html = $service->render($message);
    $plain = Html2Text::convert($html, ['ignore_errors' => true]);
    foreach ($data as $key => $value) {
        if ($key === 'senderDomain') continue;
        if (!str_contains($html, $value) || !str_contains($plain, $value)) {
            // The documented policy URLs are accepted but omitted by the stock promo view.
            if ($type === 'promo' && in_array($key, ['privacyPolicyUrl', 'termsOfUseUrl'], true)) {
                echo "Stock promo omits $key\n";
                continue;
            }
            throw new RuntimeException("Missing $type $key");
        }
    }
    foreach ($service->attachments($message) as $attachment) {
        if (!is_readable($attachment->filePath)) throw new RuntimeException('Missing attachment');
    }
    echo "$type OK\n";
}
