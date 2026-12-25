import { accounts, AuthError, type AccountStore } from '../accounts';
import { openSignIn } from '../authRoutes';
import type { AuthCodes } from '../mail/authCodes';
import type { AdminAccess } from './access';

/**
 * Who may use the cabinet and its money actions. An owner with a key of a device enters and confirms by it (server/admin/access.ts);
 * the code from a letter only lets the first key in. One confirmation covers the actions of the next ten minutes in the same
 * session, so a cabinet left open or a copied access key alone moves no money.
 * Without the mail service a local or test server asks for nothing and a production server refuses.
 */
export class AdminConfirmation {
  constructor(private store: AccountStore = accounts, private codes?: AuthCodes, private open = !codes && openSignIn(),
    access?: AdminAccess) { this.access = open ? undefined : access; }
  readonly access?: AdminAccess;

  /** Every method of the cabinet passes here after the owner check; a session of the club alone does not open it. */
  async entered(session: string, quiet = false) {
    if (this.open) return;
    if (this.access) await this.access.require(session, quiet);
    else if (process.env.NODE_ENV === 'production') throw new AuthError(503, 'Вход в кабинет временно недоступен.');
  }

  async require(session: string) {
    if (this.open) return;
    if (await this.store.adminConfirmed(session)) return;
    if (this.access) throw new AuthError(403, 'Подтверди действие ключом.', 'confirm_key_required');
    throw new AuthError(403, 'Подтверди действие кодом из письма.', 'confirm_required');
  }
  /** Letters stop with the first key: a stranger in the mailbox must not get around it. */
  private async lettersAllowed(accountId?: string) {
    if (this.access && (!accountId || await this.access.hasKeys(accountId))) throw new AuthError(409, 'Кабинет открывается ключом. Обнови страницу.');
  }
  async letter(email: string, challenge: unknown, accountId?: string) {
    await this.lettersAllowed(accountId);
    if (!this.codes) throw new AuthError(503, 'Письма временно недоступны. Попробуй позже.', 'mail_unavailable');
    const sent = await this.codes.request({ purpose: 'admin', email, challenge, allowance: 'admin' });
    return { challenge: sent.challenge, retryIn: Math.max(1, Math.ceil((sent.retryAt - Date.now()) / 1000)), kept: sent.kept };
  }
  async confirm(session: string, email: string, body: { challenge?: unknown; code?: unknown } | undefined, accountId?: string) {
    await this.lettersAllowed(accountId);
    if (!this.codes) throw new AuthError(503, 'Письма временно недоступны. Попробуй позже.', 'mail_unavailable');
    const { access } = this, letter = { purpose: 'admin', email, challenge: body?.challenge, code: body?.code } as const;
    // Where keys are used, the letter serves the first of them and nothing else.
    return access ? { grant: await this.codes.confirm(letter, () => access.grant(session)) } : { until: await this.codes.confirm(letter, () => this.store.confirmAdmin(session)) };
  }
}
