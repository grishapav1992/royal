import type { AccountStore } from '../accounts';
import type { PaymentClient } from '../payments/client';
import type { PromoStore } from '../promo/store';
import type { CashGames } from '../cash/store';
import { changeText, dayText, gameChanges } from './games';
import { PROMO_STATUS_NAMES, type PlayerPromo } from '../../src/shared/promoContract';
import type { ChainPayoutsSnapshot, ChainPayoutPlayerState } from '../../src/shared/chainPayouts';
import { SUPPORT_OPERATION_NAMES, type SupportOperation, type SupportOperationState } from '../../src/shared/support';

// What the support may read about one player. Reading only: nothing here changes money, codes or the account. Addresses of wallets,
// transaction numbers and the mailbox never leave this file towards the assistant.

const WAIT_MS = 5000, MONTH = 30 * 86_400_000;
type Money = Pick<PaymentClient, 'snapshot' | 'chain' | 'chainPayouts'>;
type Promos = Pick<PromoStore, 'list'>;
/** The answer of the payment service to «chain» (server/chain-gateway/deposits.ts). */
type Deposit = { network: string; networkName: string; token: string; units: string; state: string; createdAt: number; takenUnits?: string; writtenOffAt?: number };
type Search = { network: string; startedAt: number; expiresAt: number; found: boolean; active: boolean };
type Network = { id: string; name: string; paused: boolean; tokens: { symbol: string }[]; creditAt?: string; test?: boolean };
type Chain = { minDepositUnits: string; pooledUnits: string; networks: Network[]; searches: Search[]; deposits: Deposit[] };

const DEPOSIT: Record<string, SupportOperationState> = { credited: 'done', below_minimum: 'small', review: 'check', checking: 'check', held: 'check', frozen: 'refused', lost: 'lost', written_off: 'taken' };
const PAYOUT: Record<ChainPayoutPlayerState, SupportOperationState> = { checking: 'wait', approval: 'check', processing: 'wait', sending: 'sent', sent: 'sent', done: 'done', rejected: 'returned', cancelled: 'returned', failed: 'returned' };

/** A slow cashier must not hold the answer: after five seconds the question goes on without it. */
function soon<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work.catch(() => null), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), WAIT_MS); })]).finally(() => clearTimeout(timer));
}
export const dollars = (units: string) => {
  const value = BigInt(units), cents = (value < 0n ? -value : value) / 10_000n;
  return `${value < 0n ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
};
const moscow = (at: number) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' }).format(at);

/**
 * Why a transfer is not on the balance, or no longer there, in the words of the cashier (src/ui/CryptoWalletUI.ts) and with what
 * follows from them. Players ask this most, so the assistant gets the reason and does not have to guess it from a status.
 */
export function depositMeaning(deposit: Deposit, minimum: string): string {
  const sum = `${dollars(deposit.units)} ${deposit.token}`;
  switch (deposit.state) {
    case 'credited': return 'Зачислено на баланс.';
    case 'below_minimum': return `Перевод найден, но он меньше минимума ${dollars(minimum)} USD. Сумма копится и зачислится вместе со следующими переводами, когда наберётся минимум.`;
    case 'checking': return 'Касса проверяет, откуда пришли деньги. Обычно это несколько минут, потом сумма зачислится сама.';
    case 'held': return 'Администратор проверяет, откуда пришли деньги, и решит, зачислить ли перевод. До решения суммы на балансе нет.';
    case 'review': return 'Перевод найден, его проверяют вручную. До конца проверки суммы на балансе нет.';
    case 'frozen': return 'Администратор не принял перевод после проверки. Сумма не зачислена на баланс.';
    case 'lost': return `Сеть больше не показывает перевод ${sum}, хотя он уже был зачислен. Администратор это проверяет. Пока идёт проверка, вывод этих денег стоит. Если перевод отменён, сумма и выигрыш на неё будут списаны.`;
    case 'written_off': {
      const taken = deposit.takenUnits ?? deposit.units, won = BigInt(taken) - BigInt(deposit.units);
      return `Сеть отменила перевод ${sum} уже после зачисления: до клуба деньги не дошли и остались в кошельке игрока. Поэтому ${moscow(deposit.writtenOffAt ?? deposit.createdAt)} с баланса списано ${dollars(taken)} USD`
        + (won > 0n ? `: сам перевод и выигрыш на него ${dollars(String(won))} USD. Ставки на эти деньги не засчитаны.` : '.') + ' Чтобы играть дальше, нужно пополнить ещё раз.';
    }
    default: return 'Перевод проверяется.';
  }
}
/** Whether the cashier is looking for a transfer the player says was sent. */
export function searchMeaning(network: Pick<Network, 'id' | 'paused'>, searches: Search[]) {
  const search = searches.find(row => row.network === network.id);
  if (network.paused) return 'Сеть на проверке: зачисление задержится, отправленные переводы не потеряются.';
  if (!search) return 'Игрок не нажимал «Я отправил перевод» в последние сутки. Без нажатия перевод найдётся позже, при ежедневной проверке.';
  if (search.active) return `Касса ищет перевод с ${moscow(search.startedAt)} до ${moscow(search.expiresAt)}.`;
  return search.found ? 'Последний поиск нашёл перевод.' : 'Последний поиск шёл сутки и перевода не нашёл: нужно сверить сеть, монету и адрес там, откуда отправляли.';
}
/** Why the network pays nothing now, in the words of the cashier (payoutProblem in src/ui/CryptoWalletUI.ts). */
export function payoutProblem(network: Pick<ChainPayoutsSnapshot['networks'][number], 'withdrawalsLeft' | 'leftUnits'>): { problem?: string } {
  if (network.withdrawalsLeft === 0) return { problem: 'Достигнуто максимальное количество выводов за 24 часа.' };
  if (network.withdrawalsLeft !== undefined && network.leftUnits === '0') return { problem: 'Вывод в этой сети сейчас недоступен. Это не предел игрока.' };
  return {};
}
/** The newest operations, and always those the network took back within a month: they explain a balance that got smaller. */
function chosen<T extends SupportOperation>(rows: T[], limit: number) {
  const dropped = rows.filter(row => (row.state === 'lost' || row.state === 'taken') && row.at > Date.now() - MONTH).slice(0, 3);
  return [...new Set([...dropped, ...rows])].slice(0, limit).sort((a, b) => b.at - a.at);
}
const bare = ({ kind, units, network, state, at }: SupportOperation): SupportOperation => ({ kind, units, network, state, at });

export class SupportFacts {
  constructor(private store: AccountStore, private money: Money, private promos?: Promos, /** The games played with the money of the cashier. */ private cash?: Pick<CashGames, 'active' | 'db' | 'ready'>) {}

  /** The balance the player plays with now: the money of the cashier or the test one. */
  private async games(accountId: string) {
    const cash = this.cash?.active(accountId) ? this.cash : undefined;
    await (cash ?? this.store.wallet).ready;
    const { balance, unfinished, changes, day } = await gameChanges(cash?.db ?? this.store.financeAdmin.db, accountId);
    return { balanceKind: cash ? 'деньги кассы' : 'тестовый баланс, не настоящие деньги', usd: balance, unfinishedRounds: unfinished, lastDayByGame: day.map(game => dayText(game, moscow(game.bestAt))), lastChanges: changes.map(change => `${moscow(change.at)}: ${changeText(change)}`) };
  }

  private async cashier(accountId: string) {
    if (!this.store.cryptoWallet.config.url) return undefined;
    const [wallet, chain, payouts] = await Promise.all([soon(this.money.snapshot(accountId)), soon(this.money.chain(accountId) as Promise<Chain>),
      soon(this.money.chainPayouts(accountId) as Promise<ChainPayoutsSnapshot>)]);
    const operations: (SupportOperation & { meaning: string })[] = [
      ...(chain?.deposits ?? []).map(row => ({ kind: 'deposit' as const, units: row.units, network: row.networkName, state: DEPOSIT[row.state] ?? 'check', at: row.createdAt, meaning: depositMeaning(row, chain!.minDepositUnits) })),
      ...(payouts?.payouts ?? []).map(row => ({ kind: 'withdrawal' as const, units: row.units, network: row.networkName, state: PAYOUT[row.state] ?? 'check', at: row.createdAt, meaning: row.text })),
    ].sort((a, b) => b.at - a.at);
    return { balance: wallet?.state === 'enabled' ? { units: wallet.balanceUnits, reserved: wallet.reservedUnits } : null, chain, payouts, operations };
  }
  /** For the card beside a ticket. */
  async card(accountId: string): Promise<{ balanceUnits?: string | null; operations: SupportOperation[] }> {
    const cashier = await this.cashier(accountId);
    return cashier ? { balanceUnits: cashier.balance?.units ?? null, operations: chosen(cashier.operations, 5).map(bare) } : { operations: [] };
  }
  /** For the assistant: plain words and numbers, and the operations it may show as a card. */
  async forAssistant(accountId: string): Promise<{ text: string; operations: SupportOperation[]; /** The player has moved real money through the cashier. */ paid: boolean }> {
    const [cashier, promos, blocked, games] = await Promise.all([this.cashier(accountId), this.promos ? soon(this.promos.list(accountId)) : [],
      this.store.financeAdmin.assertAllowed(accountId).then(() => false, () => true), soon(this.games(accountId))]);
    const operations = chosen(cashier?.operations ?? [], 10), chain = cashier?.chain;
    const facts = {
      now: moscow(Date.now()) + ' по Москве',
      cashier: cashier === undefined ? 'касса не подключена, пополнить её пока нельзя' : {
        balance: cashier.balance ? { usd: dollars(cashier.balance.units), reservedForWithdrawalUsd: dollars(cashier.balance.reserved) } : 'касса сейчас не отвечает, баланс неизвестен',
        moneyOperationsPausedByAdministrator: blocked,
        deposits: chain ? { minimumUsd: dollars(chain.minDepositUnits), collectedBelowMinimumUsd: dollars(chain.pooledUnits),
          networks: chain.networks.map(n => ({ name: n.name, coins: n.tokens.map(t => t.symbol), search: searchMeaning(n, chain.searches),
            creditedWhen: n.creditAt === 'safe' ? 'обычно несколько минут после подтверждения сетью, иногда до часа' : 'после окончательного подтверждения сетью, от нескольких минут до часа',
            ...(n.test ? { testCoinsOnly: true } : {}) })) } : 'список пополнений сейчас не отвечает',
        withdrawals: cashier.payouts ? { networks: cashier.payouts.networks.filter(n => n.offered !== false).map(n => ({ name: n.name, coins: n.tokens, minUsd: dollars(n.minUnits), maxUsd: dollars(n.maxUnits), leftTodayUsd: dollars(n.leftUnits),
          ...(n.withdrawalsLeft === undefined ? {} : { withdrawalsLeftToday: n.withdrawalsLeft }), ...payoutProblem(n) })) }
          : 'список выводов сейчас не отвечает',
        lastOperations: operations.map((row, index) => ({ index, type: row.kind === 'deposit' ? 'пополнение' : 'вывод', usd: dollars(row.units), network: row.network,
          status: SUPPORT_OPERATION_NAMES[row.state], meaning: row.meaning, at: moscow(row.at) })),
      },
      games: games ?? 'список игр сейчас не отвечает',
      promoCodes: promos === null ? 'список промокодов сейчас не отвечает' : promos.slice(0, 5).map((promo: PlayerPromo) => ({ code: promo.code, title: promo.title, status: PROMO_STATUS_NAMES[promo.status],
        enterBefore: moscow(promo.validUntil), ...(promo.depositDeadline ? { depositBefore: moscow(promo.depositDeadline) } : {}), minimumDepositUsd: (promo.minDepositCents / 100).toFixed(2),
        ...(promo.freeSpinCount ? { freeSpins: promo.freeSpinCount } : {}), ...(promo.bonusPercent ? { bonusPercent: promo.bonusPercent } : {}) })),
    };
    // Test coins and dust cost nothing, so they do not tell a player from a made-up account.
    const test = new Set(chain?.networks.filter(n => n.test).map(n => n.id)), testPayout = new Set(cashier?.payouts?.networks.filter(n => n.test).map(n => n.id));
    const paid = !!chain?.deposits.some(row => row.state !== 'below_minimum' && !test.has(row.network)) || !!cashier?.payouts?.payouts.some(row => !testPayout.has(row.network));
    return { text: JSON.stringify(facts), operations: operations.map(bare), paid };
  }
}
