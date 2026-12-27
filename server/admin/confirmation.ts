import { accounts, AuthError, type AccountStore } from '../accounts';
import { openSignIn } from '../authRoutes';
import type { AuthCodes } from '../mail/authCodes';
import type { AdminAccess } from './access';

type Letter = { challenge?: unknown; code?: unknown };

/**
 * Who may use the cabinet and its money actions. The owner enters by a code from a letter and confirms money by another one; a server
 * that asks for a key of a device takes the key for both (server/admin/access.ts). One confirmation covers the actions of the next ten
 * minutes in the same session, so a cabinet left open or a copied access key alone moves no money.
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
    if (this.access?.keysRequired) throw new AuthError(403, 'Подтверди действие ключом.', 'confirm_key_required');
    throw new AuthError(403, 'Подтверди действие кодом из письма.', 'confirm_required');
  }
  /** Where keys are used, letters stop with the first of them: a stranger in the mailbox must not get around it. */
  private async lettersAllowed(accountId?: string) {
    if (this.access?.keysRequired && (!accountId || await this.access.hasKeys(accountId))) throw new AuthError(409, 'Кабинет открывается ключом. Обнови страницу.');
  }
  /**
   * The letter says what its code is for, and the code serves nothing else. Where keys are used, letters only lead to the first of them.
   * A page of the previous release does not name the purpose: a closed cabinet can only be entered.
   */
  private async letterPurpose(session: string, named: unknown) {
    if (!this.access) return 'admin-money';
    if (this.access.keysRequired) return 'admin';
    return (named === undefined ? await this.access.entered(session) : named !== 'enter') ? 'admin-money' : 'admin';
  }
  async letter(email: string, challenge: unknown, session: string, accountId?: string, named?: unknown) {
    await this.lettersAllowed(accountId);
    if (!this.codes) throw new AuthError(503, 'Письма временно недоступны. Попробуй позже.', 'mail_unavailable');
    const purpose = await this.letterPurpose(session, named);
    const sent = await this.codes.request({ purpose, email, challenge, allowance: 'admin' });
    return { money: purpose === 'admin-money', challenge: sent.challenge, retryIn: Math.max(1, Math.ceil((sent.retryAt - Date.now()) / 1000)), kept: sent.kept };
  }
  /** Answers with what `done` gives once the code of the letter is right. */
  private async byLetter<T>(purpose: 'admin' | 'admin-money', email: string, body: Letter | undefined, done: () => Promise<T>) {
    if (!this.codes) throw new AuthError(503, 'Письма временно недоступны. Попробуй позже.', 'mail_unavailable');
    try { return await this.codes.confirm({ purpose, email, challenge: body?.challenge, code: body?.code }, done); }
    catch (error) {
      // Somebody may be guessing. Neither the code nor the address belongs in the log.
      if (error instanceof AuthError && error.code === 'signup_code_invalid')
        console.warn(JSON.stringify({ event: 'admin-access-refused', purpose: purpose === 'admin' ? 'enter' : 'confirm', by: 'letter' }));
      throw error;
    }
  }
  /** Opens the cabinet where no keys are used. An empty request asks whether the sign-in itself was recent enough. */
  async enter(account: { id: string; email: string }, session: string, body: Letter) {
    const access = this.access!, open = () => access.enterByLetter(account.id, session);
    if (body.code !== undefined) await this.byLetter('admin', account.email, body, open);
    else if (await access.justSignedIn(session)) await open();
    else throw new AuthError(403, 'Подтверди вход кодом из письма.', 'confirm_required');
    return {};
  }
  async confirm(session: string, email: string, body: Letter | undefined, accountId?: string) {
    await this.lettersAllowed(accountId);
    const { access } = this;
    // Where keys are used, the letter serves the first of them and nothing else.
    if (access?.keysRequired) return { grant: await this.byLetter('admin', email, body, () => access.grant(session)) };
    // A closed cabinet does not spend the code.
    if (access) { await access.require(session); return { until: await this.byLetter('admin-money', email, body, () => access.confirmByLetter(accountId!, session)) }; }
    return { until: await this.byLetter('admin-money', email, body, () => this.store.confirmAdmin(session)) };
  }
}
