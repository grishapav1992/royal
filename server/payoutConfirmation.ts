import { createHash } from 'node:crypto';
import { AuthError } from './accounts';
import { openSignIn } from './authRoutes';
import { CryptoError } from './crypto/config';
import type { AuthCodes } from './mail/authCodes';
import type { PaymentClient } from './payments/client';

type Player = { id: string; email: string };
type Wallet = { network: string; address: string };
const LETTERS_OFF = 'Письма временно недоступны. Попробуй позже.';
/** A code serves the wallet it was asked for and no other: a letter asked for one address never sends the money to another. */
const purpose = ({ network, address }: Wallet) => `payout:${createHash('sha256').update(network + '|' + address).digest('hex')}` as const;

/**
 * A withdrawal to a wallet the casino has not seen with this player needs a code from a letter, so a stolen session alone takes no money out.
 * The payment service knows the wallets (ChainPayouts.addressKnown): the one all deposits came from and those confirmed before.
 * Without the mail service a local or test server asks for nothing and a production server refuses such a withdrawal.
 */
export class PayoutConfirmation {
  constructor(private payments: Partial<Pick<PaymentClient, 'chainPayoutAddress' | 'chainPayoutAddressConfirm'>>, private codes?: AuthCodes,
    private open = !codes && openSignIn()) {}

  private known(player: Player, id: string, { network, address }: Wallet) {
    if (!this.payments.chainPayoutAddress) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    return this.payments.chainPayoutAddress(player.id, { id, network, address });
  }

  /** The letter for the withdrawal `id` to this wallet. A wrong address is refused by the payment service before a letter leaves. */
  async letter(player: Player, id: string, wallet: Wallet, challenge: unknown) {
    if (this.open || await this.known(player, id, wallet)) return { known: true };
    if (!this.codes) throw new AuthError(503, LETTERS_OFF, 'mail_unavailable');
    const sent = await this.codes.request({ purpose: purpose(wallet), email: player.email, challenge, allowance: 'payout' });
    return { known: false, challenge: sent.challenge, retryIn: Math.max(1, Math.ceil((sent.retryAt - Date.now()) / 1000)), kept: sent.kept };
  }

  /** Passes a withdrawal to a known wallet, or one whose code is right: the wallet is then known. Nothing is taken from the balance before. */
  async require(player: Player, id: string, wallet: Wallet, letter: { challenge?: unknown; code?: unknown }) {
    if (this.open || await this.known(player, id, wallet)) return;
    if (!this.codes) throw new AuthError(503, LETTERS_OFF, 'mail_unavailable');
    if (letter.code === undefined) {
      throw new AuthError(403, 'Это новый кошелёк: подтверди вывод кодом из письма. Если поля для кода нет, обнови страницу.', 'confirm_address');
    }
    // The code stays unused when the payment service does not answer.
    await this.codes.confirm({ purpose: purpose(wallet), email: player.email, challenge: letter.challenge, code: letter.code },
      () => this.payments.chainPayoutAddressConfirm!(player.id, { network: wallet.network, address: wallet.address }));
  }
}
