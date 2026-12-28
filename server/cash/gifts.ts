import { AsyncLocalStorage } from 'node:async_hooks';
import type { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { DemoWalletStore } from '../demoWallet';
import { NilePlayError } from '../finance/nile-play-error';
import { prepareGame } from '../games/core';
import type { PaymentClient } from '../payments/client';
import { LiveFreeSpinService } from '../progression/freeSpins';
import type { ProgressionStore } from '../progression/store';
import { UNITS_PER_CENT } from '../../src/shared/cashBalance';
import { CASH_DAY, CASH_GIFT_DAY } from '../../src/shared/cashClub';
import { REWARD_SPIN_POOLS, type RewardSpinRequest, type RewardSpinResult } from '../../src/shared/progression';
import { REWARD_SLOT_GAMES } from '../../src/shared/rewardSpinCatalog';
import type { CashGames } from './store';
import { cashView } from './view';

const names: Record<string, string> = { 'royal-coins': 'Royal Coins', 'royal-fruits': 'Royal Fruits' };
const refuse = (text: string): never => { throw new NilePlayError(text, 409); };
const TODAY = 'Подарки клуба на сегодня закончились. Вращения сохранены, возвращайся завтра.';
const TOO_LARGE = 'Выигрыш такого вращения может быть больше суточного предела подарков клуба. Вращения сохранены, напиши в поддержку.';
const OTHER_GAME = (game: string, other: string) => `Выигрыш в ${game} может не поместиться в суточный предел подарков клуба. Сыграй эти вращения в ${other}, они сохранены.`;

/**
 * Free spins of an account that plays with the money of the cashier (docs/crypto-gateway.md, «Подарки»). The right to a spin, its rules and
 * its draw are those of the test balance, and so is the code; the win goes to the cash balance in the transaction that uses the spin.
 * All players together win at most CASH_GIFT_DAY within 24 hours. A spin is drawn only while its largest win still fits: a win is never cut
 * and a drawn spin never refused. A refused spin stays with the player.
 */
export class CashFreeSpins {
  readonly ready: Promise<void>;
  private readonly view: PostgresDatabase;
  private readonly service: LiveFreeSpinService;
  private readonly asked = new AsyncLocalStorage<RewardSpinRequest>();
  private readonly now: () => number;
  constructor(options: { game: PostgresDatabase; cash: Pick<CashGames, 'db' | 'ready'>; progression: Pick<ProgressionStore, 'ready' | 'spinsEnabled'>;
    assertAllowed: (accountId: string) => Promise<void>; draw?: (max: number) => number; now?: () => number }) {
    const { game, cash, progression } = options;
    this.now = options.now ?? Date.now;
    this.view = cashView(game, cash.db.schema, cash.db);
    const wallet: DemoWalletStore = Object.create(DemoWalletStore.prototype, { db: { value: this.view }, ready: { value: cash.ready } });
    this.service = new LiveFreeSpinService(this.view, wallet, progression, options.draw, this.now, async accountId => {
      await options.assertAllowed(accountId);
      await this.fits(accountId);
    });
    // The sum of the day is asked before every spin; the journal of the games is long, the wins of free spins in it are few.
    this.ready = Promise.all([this.service.ready, cash.ready]).then(() => applySchemaMigration(cash.db, { id: 'cash-gifts-v1', statements: [
      "CREATE INDEX cash_gifts ON demo_ledger(created_at) WHERE source LIKE 'reward:%'",
    ] })).then(() => {});
    this.ready.catch(() => {});
  }

  async spin(accountId: string, value: unknown): Promise<RewardSpinResult> {
    await this.ready;
    return this.asked.run(value as RewardSpinRequest, () => this.service.spin(accountId, value));
  }

  /** In the transaction of the spin, after the check of a repeated request. What is wrong with the grant itself the service says. */
  private async fits(accountId: string) {
    const db = this.view, { grantId, gameId } = this.asked.getStore()!;
    const grant = await db.prepare("SELECT game_id,pool_id,nominal_units FROM progression_rewards WHERE id=? AND account_id=? AND type='free_spins' AND remaining>0").get(grantId, accountId);
    if (!grant) return;
    const pool = grant.pool_id ? REWARD_SPIN_POOLS[grant.pool_id as keyof typeof REWARD_SPIN_POOLS]?.map(row => String(row.gameId)) ?? [] : [String(grant.game_id)];
    const game = gameId ?? pool[0];
    if (!pool.includes(game) || !pool.every(id => (REWARD_SLOT_GAMES as readonly string[]).includes(id))) return;
    const largest = (id: string) => Number(BigInt(String(grant.nominal_units)) / UNITS_PER_CENT) * prepareGame(id, 1, {}).maxMultiplier;
    // The last lock of the transaction, so the spins of all players are counted one after another.
    await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(db.schema + ':key:gifts');
    const given = await db.prepare("SELECT coalesce(sum(amount_units),0) AS n FROM demo_ledger WHERE source LIKE 'reward:%' AND created_at>?").get(this.now() - CASH_DAY);
    const left = CASH_GIFT_DAY - Number(given!.n);
    if (largest(game) <= left) return;
    const other = pool.reduce((best, id) => largest(id) < largest(best) ? id : best);
    if (largest(other) > CASH_GIFT_DAY) refuse(TOO_LARGE);
    refuse(largest(other) <= left ? OTHER_GAME(names[game], names[other]) : TODAY);
  }
}

export type GiftDeposit = { id: string; cents: number; at: number };
/**
 * Deposits of a player through the cashier, for the promo codes that ask for one. The games know only that money arrived, which may be a
 * withdrawal that came back; the cashier knows what a deposit is. It is asked once for every arrival, not at every pass of the worker.
 */
export function giftDeposits(cash: Pick<CashGames, 'db' | 'active'>, payments: Pick<PaymentClient, 'snapshot'>) {
  const known = new Map<string, { at: number; deposits: GiftDeposit[] }>();
  return async (accountId: string, since: number): Promise<GiftDeposit[]> => {
    if (!cash.active(accountId)) return [];
    const last = await cash.db.prepare("SELECT max(created_at) AS at FROM cash_transfers WHERE account_id=? AND direction='in' AND created_at>=?").get(accountId, since);
    if (last?.at === null || last?.at === undefined) return [];
    const at = Number(last.at);
    let answer = known.get(accountId);
    if (answer?.at !== at) {
      const wallet = await payments.snapshot(accountId);
      if (wallet.state !== 'enabled') return [];
      answer = { at, deposits: wallet.operations.filter(op => op.kind === 'deposit' && BigInt(op.creditedUnits) > 0n)
        .map(op => ({ id: op.id, cents: Number(BigInt(op.creditedUnits) / UNITS_PER_CENT), at: op.createdAt })) };
      if (known.size > 1000) known.clear();
      known.set(accountId, answer);
    }
    return answer.deposits.filter(deposit => deposit.at >= since);
  };
}
