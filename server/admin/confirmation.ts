import { accounts, AuthError, type AccountStore } from '../accounts';
import { openSignIn } from '../authRoutes';
import type { AuthCodes } from '../mail/authCodes';

/**
 * Money actions of the cabinet need a code from a letter to the owner. One code covers the actions of the next ten minutes
 * in the same session, so a cabinet left open or a copied access key alone moves no money.
 * Without the mail service a local or test server asks for nothing and a production server refuses.
 */
export class AdminConfirmation {
  constructor(private store: AccountStore = accounts, private codes?: AuthCodes, private open = !codes && openSignIn()) {}

  async require(session: string) {
    if (this.open) return;
    if (!await this.store.adminConfirmed(session)) throw new AuthError(403, 'Подтверди действие кодом из письма.', 'confirm_required');
  }
  async letter(email: string, challenge: unknown) {
    if (!this.codes) throw new AuthError(503, 'Письма временно недоступны. Попробуй позже.', 'mail_unavailable');
    const sent = await this.codes.request({ purpose: 'admin', email, challenge, allowance: 'admin' });
    return { challenge: sent.challenge, retryIn: Math.max(1, Math.ceil((sent.retryAt - Date.now()) / 1000)), kept: sent.kept };
  }
  async confirm(session: string, email: string, body: { challenge?: unknown; code?: unknown } | undefined) {
    if (!this.codes) throw new AuthError(503, 'Письма временно недоступны. Попробуй позже.', 'mail_unavailable');
    return { until: await this.codes.confirm({ purpose: 'admin', email, challenge: body?.challenge, code: body?.code }, () => this.store.confirmAdmin(session)) };
  }
}
