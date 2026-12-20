<?php

declare(strict_types=1);

namespace App\Services\SystemMail;

use App\Dto\Email;
use App\Dto\Mail\AttachmentDTO;
use App\Services\EmailRenderer;

final class PasswordRecoveryMailService extends EmailRenderer
{
    private function banner(Email $email): ?string
    {
        return $email->brand === 'royal-park' && str_starts_with(
            $email->templateData()['recoveryLink'] ?? '', 'https://royal-park.top/mail.html#reset='
        ) ? 'club-key.jpg' : null;
    }

    public function render(Email $email): string
    {
        return $this->renderView('emails.password-recovery-mail', $email, ['clubBanner' => $this->banner($email)]);
    }

    public function attachments(Email $email): array
    {
        $file = $this->banner($email);
        return $file === null ? [] : [new AttachmentDTO(resource_path('images/mail/'.$file), $file,
            'image/jpeg', ['disposition' => 'inline', 'contentId' => $file])];
    }
}
