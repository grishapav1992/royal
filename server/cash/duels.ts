import { randomUUID } from 'node:crypto';
import type { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { DemoWalletStore } from '../demoWallet';
import { demoBalanceUnits } from '../demoWalletAmounts';
import { NilePlayError } from '../finance/nile-play-error';
import { NileCombatEscrow } from '../finance/combat-escrow';
import { instrumentProgressionPvpLedger, type ProgressionSourceSink } from '../progression/sources';
import { watchOtherBalance } from '../pvp/balance-watch';
import { PvpStore, type PvpLedger, type TableChoice } from '../pvp/store';
import { VirtualPvpLedger } from '../pvp/virtual-wallet';
import { UNITS_PER_CENT } from '../../src/shared/cashBalance';
import { CASH_DAY, CASH_DUEL_LOSS, CASH_DUEL_STAKE, DUEL_MONEY_CHANGED, MIXED_BALANCES, type ClubSnapshot, type ShownMoney } from '../../src/shared/cashClub';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { isDeferredPvp, isFreePvp, type PvpSnapshot } from '../../src/shared/pvp';
import { cashView } from './view';

/** What the matches need of the cash balance (server/cash/store.ts). */
export interface CashSide { active(accountId: string | undefined): boolean; db: PostgresDatabase }
type Ledger = PvpLedger & { hasPvpMatch(id: string): Promise<boolean> };
type Kind = 'cash' | 'play';
type Challenge = PvpSnapshot['challenges'][number];

/** The question of the store for offers of others in the room. */
const SAME_OFFER = /FROM pvp_matches WHERE room_id=\? AND creator_id<>\? AND status='open'/;
/** The answer of the cashier about deposits is good for this long: the stake follows it at once. */
const CHECK_MS = 60_000;
/** One action asks at several steps: a fresh answer serves them all, and after no answer nobody waits for the next one either. */
const FRESH_MS = 5_000;

/** A stake of the money of the cashier that is not taken. own: for the player it belongs to, shared: for the opponent or for both. */
class DuelRefusal extends NilePlayError {
  constructor(readonly accountId: string, readonly own: string, readonly shared = own) { super(own, 409); }
}
const refusals = {
  stake: ['На деньги кассы ставка в игре с соперником до 50 $. Выбери меньше.'],
  loss: ['Проиграть соперникам можно до 200 $ за сутки, эта ставка больше остатка. Выбери меньше или вернись позже.',
    'Один из игроков дошёл до суточного предела проигрыша. Деньги не списаны.'],
  balance: ['На балансе не хватает денег для этой ставки.', 'У одного из игроков не хватает денег для ставки. Деньги не списаны.'],
  settling: ['Пополнение ещё подтверждается сетью. Сыграть на него с соперником можно примерно через полчаса, игры казино открыты уже сейчас.',
    'Пополнение одного из игроков ещё подтверждается сетью. Деньги не списаны, сыграйте чуть позже.'],
  unchecked: ['Касса не успела подтвердить деньги для ставки. Деньги не списаны, повтори.'],
  mixed: [MIXED_BALANCES],
  changed: [DUEL_MONEY_CHANGED],
  held: ['Сначала заверши текущую ставку.', 'Один из игроков ещё не закончил другую игру. Деньги не списаны.'],
} as const satisfies Record<string, readonly [string] | readonly [string, string]>;
const challenge = (row: { payload?: unknown }) => (JSON.parse(String(row.payload)) as { challenge: Challenge }).challenge;
/** Everybody a match is for: also the invited player before the answer. */
const players = (c: Challenge) => [...new Set([c.creatorId, c.opponentId, c.targetId].filter((id): id is string => !!id))];
const refuse = (accountId: string, reason: keyof typeof refusals): never => { const [own, shared] = refusals[reason] as readonly [string, string?]; throw new DuelRefusal(accountId, own, shared); };

/**
 * Games against other players on the money of the cashier (docs/crypto-gateway.md, «Игры с соперником»). The rules, the stakes, the 5 % of the
 * casino and the referee are those of the test balance, and so is the code; only the money is taken from the cash balance and paid into it.
 * - One match has one balance. The first stake chooses it and is written down beside the match in the same transaction, so the end of the match
 *   and every repeat of it find the same money, also after a restart or with the cash games switched off. A player with the other balance is
 *   refused: test money must never be won against real money.
 * - An offer is for the balance it was made on, and that is written down with it. The first deposit of a player changes their balance: what they
 *   offered or agreed to before it is taken back, and never becomes a stake of the money that has just arrived.
 * - A stake is at most CASH_DUEL_STAKE, and the losses to other players within 24 hours at most CASH_DUEL_LOSS.
 * - Money of a deposit that is not final on its network yet cannot be staked: it could disappear after another player won it. The casino's
 *   own games take that risk themselves.
 */
export class CashDuels {
  readonly ready: Promise<void>;
  /** The matches are ready for players. */
  readonly started: Promise<unknown>;
  readonly pvp: PvpStore;
  readonly combat: NileCombatEscrow;
  private readonly money: Ledger;
  private readonly view: PostgresDatabase;
  private readonly checks = new Map<string, { units: bigint; at: number }>();
  private silent?: { until: number; error: unknown };
  private readonly now: () => number;
  constructor(private options: { game: PostgresDatabase; ready: Promise<unknown>; /** Matches on the test balance. */ play: Ledger;
    progression: ProgressionSourceSink; schema: string; cash?: CashSide;
    /** Money credited from deposits that are not final yet, in units of the cashier. */ unsettled?: (accountId: string) => Promise<bigint>; now?: () => number }) {
    const { game, cash } = options;
    this.now = options.now ?? Date.now;
    this.ready = Promise.all([options.ready, options.play.ready, cash?.db.ready]).then(() => applySchemaMigration(game, { id: 'cash-pvp-matches-v1', statements: [
      'CREATE TABLE cash_pvp_matches(match_id TEXT PRIMARY KEY,created_at BIGINT NOT NULL)',
    ] })).then(() => applySchemaMigration(game, { id: 'cash-pvp-offers-v1', statements: [
      "CREATE TABLE cash_pvp_offers(match_id TEXT PRIMARY KEY,money TEXT NOT NULL CHECK(money IN ('cash','play')),created_at BIGINT NOT NULL)",
    ] })).then(() => {});
    this.ready.catch(() => {});
    this.view = cashView(game, options.schema, cash?.db);
    // Reads the balance as the wallet of the games does, but inside the transaction of the match.
    const wallet: DemoWalletStore = Object.create(DemoWalletStore.prototype, { db: { value: this.view }, ready: { value: this.ready } });
    this.money = instrumentProgressionPvpLedger(this.view, new VirtualPvpLedger(this.view, wallet), options.progression);
    const ledger: Ledger = { ready: this.ready, db: game,
      wallet: (accountId, now) => (this.active(accountId) ? this.money : options.play).wallet(accountId, now),
      pvpHold: (accountId, value, now) => this.hold(accountId, value, now),
      pvpFinish: (accountId, value, now) => game.transaction(async () =>
        (await this.kind((value as { matchId: string })?.matchId) === 'cash' ? this.money : options.play).pvpFinish(accountId, value, now)),
      hasPvpMatch: id => game.transaction(async () => await this.kind(id) !== undefined) };
    const matches = this.offers(game);
    this.pvp = new PvpStore({ ...ledger, db: matches });
    this.combat = new SharedCombat(ledger, this.now);
    this.started = Promise.all([this.money.ready, this.pvp.ready, this.combat.ready]);
    this.started.catch(() => {});
    if (cash) watchOtherBalance(matches, async accounts => {
      const own = accounts.filter(id => cash.active(id));
      const rows = own.length ? await cash.db.prepare('SELECT account_id,balance,fraction_units FROM demo_wallets WHERE account_id=ANY(?::text[])').all(own) : [];
      return new Map(rows.map(row => [String(row.account_id), 'cash:' + row.balance + ':' + row.fraction_units]));
    });
  }
  private active(accountId: string) { return !!this.options.cash?.active(accountId); }
  private balance(accountId: string): Kind { return this.active(accountId) ? 'cash' : 'play'; }

  /**
   * The store of the matches turns a new offer into an answer when the same game and stake already waits at a table (server/pvp/store.ts,
   * command). An offer of the other balance is not the same: its players cannot meet, and it would keep this one from being made.
   */
  private offers(game: PostgresDatabase): PostgresDatabase {
    const prepare = (sql: string) => {
      const statement = game.prepare(sql);
      if (!this.options.cash || !SAME_OFFER.test(sql)) return statement;
      return { ...statement, all: async (roomId: string, accountId: string) => (await statement.all(roomId, accountId)).filter(row => {
        const c = challenge(row);
        return isFreePvp(c) || this.active(c.creatorId) === this.active(accountId);
      }) };
    };
    // Everything else is the database itself, which knows its own transaction only by itself.
    return new Proxy(game, { get: (target, key) => {
      const value: unknown = key === 'prepare' ? prepare : Reflect.get(target, key, target);
      return typeof value === 'function' && key !== 'prepare' ? value.bind(target) : value;
    } });
  }

  /** The balance of a match that has a stake; undefined before the first one. */
  private async kind(matchId: string): Promise<Kind | undefined> {
    if (!gameAccountId(matchId)) return undefined;
    if (await this.options.game.prepare('SELECT 1 FROM cash_pvp_matches WHERE match_id=?').get(matchId)) return 'cash';
    return await this.options.play.hasPvpMatch(matchId) ? 'play' : undefined;
  }

  /** The balance an offer was made on; undefined for a match without an offer, as a fight. */
  private async offered(matchId: string): Promise<Kind | undefined> {
    const row = gameAccountId(matchId) && await this.options.game.prepare('SELECT money FROM cash_pvp_offers WHERE match_id=?').get(matchId);
    return row ? row.money as Kind : undefined;
  }

  /**
   * Takes back the offers and the agreed games of a room that a player's first deposit has moved to another balance. No stake was taken for them.
   * The hall calls it before every look at its matches, so they are gone before anybody can answer.
   */
  async dropChanged(roomId: string, now?: number) {
    if (!this.options.cash) return;
    await this.pvp.ready;
    const rows = await this.options.game.prepare(`SELECT m.payload,o.money FROM pvp_matches m JOIN cash_pvp_offers o ON o.match_id=m.id
      WHERE m.room_id=? AND m.status IN ('open','arriving')`).all(roomId);
    for (const row of rows) {
      const c = challenge(row);
      if (players(c).every(id => this.balance(id) === row.money)) continue;
      // A match that has ended or begun in the meantime refuses this, and there is nothing to take back.
      await this.pvp.command({ accountId: c.creatorId, name: c.creatorName, roomId }, { id: randomUUID(), action: 'cancel', challengeId: c.id }, now)
        .catch(error => { if (!(error instanceof NilePlayError)) throw error; });
    }
  }

  /** Asks the cashier how much of the player's money is not final yet. Called right before a stake, outside the transaction of the match. */
  async check(accountId: string) {
    if (!this.active(accountId)) return;
    const at = this.now(), last = this.checks.get(accountId);
    // Money that came into the games after the answer is counted as not final anyway.
    if (!this.options.unsettled || last && at - last.at < FRESH_MS) return;
    if (this.silent && at < this.silent.until) throw this.silent.error;
    const units = await this.options.unsettled(accountId).catch(error => { this.silent = { until: this.now() + FRESH_MS, error }; throw error; });
    if (this.checks.size > 5000) for (const [id, check] of this.checks) if (at - check.at > CHECK_MS) this.checks.delete(id);
    this.checks.set(accountId, { units, at });
  }

  /** A stake chosen in the fighting game that the money of the cashier cannot pay is refused at the choice, not after both players are ready. */
  tooDear(accountId: string, coins: unknown) {
    return this.active(accountId) && typeof coins === 'number' && coins * 100 > CASH_DUEL_STAKE ? refusals.stake[0] : undefined;
  }

  private hold(accountId: string, value: unknown, now = this.now()) {
    const { game, play } = this.options, v = value as { matchId: string; stakeUnits: string };
    return game.transaction(async () => {
      const kind = await this.kind(v?.matchId), cash = this.active(accountId), other = cash ? game : this.view;
      const held = async (db: PostgresDatabase, match: string) => !!await db.prepare('SELECT 1 FROM virtual_pvp_holds WHERE account_id=? AND match_id=?').get(accountId, match);
      // A stake sent again keeps its balance, also when the first deposit of the player arrived in between.
      if (kind && await held(kind === 'cash' ? this.view : game, v.matchId)) return (kind === 'cash' ? this.money : play).pvpHold(accountId, value, now);
      if (kind && kind !== this.balance(accountId)) refuse(accountId, 'mixed');
      const offered = kind ? undefined : await this.offered(v?.matchId);
      if (offered && offered !== this.balance(accountId)) refuse(accountId, 'changed');
      // Each balance checks only its own stakes.
      if (this.options.cash && await other.prepare("SELECT 1 FROM virtual_pvp_holds WHERE account_id=? AND state='held' LIMIT 1").get(accountId)) refuse(accountId, 'held');
      if (!cash) return play.pvpHold(accountId, value, now);
      await this.limits(accountId, v?.stakeUnits, now);
      if (!kind && gameAccountId(v.matchId)) await game.prepare('INSERT INTO cash_pvp_matches(match_id,created_at) VALUES(?,?)').run(v.matchId, now);
      return this.money.pvpHold(accountId, value, now);
    });
  }

  /** Whether the player may stake this sum of the money of the cashier now. In the transaction of the match, under the lock of the balance. */
  private async limits(accountId: string, stakeUnits: unknown, now: number) {
    if (!nileUnits(stakeUnits)) throw new NilePlayError('invalid_pvp_request', 400);
    const db = this.view, stake = Number(BigInt(stakeUnits) / UNITS_PER_CENT);
    if (stake > CASH_DUEL_STAKE) refuse(accountId, 'stake');
    await db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(db.schema + ':key:account:' + accountId);
    const balance = await demoBalanceUnits(db, accountId);
    if (balance < stake) refuse(accountId, 'balance');
    const lost = await db.prepare("SELECT coalesce(-sum(amount_units),0) AS n FROM demo_ledger WHERE account_id=? AND created_at>? AND source LIKE 'pvp:%'").get(accountId, now - CASH_DAY);
    if (Math.max(0, Number(lost!.n)) + stake > CASH_DUEL_LOSS) refuse(accountId, 'loss');
    const check = this.checks.get(accountId);
    if (!check || this.now() - check.at > CHECK_MS) return refuse(accountId, 'unchecked');
    // What arrived in the games after the question counts as not final.
    const since = await db.prepare("SELECT coalesce(sum(cents),0) AS n FROM cash_transfers WHERE account_id=? AND direction='in' AND created_at>=?").get(accountId, check.at);
    const unsettled = Number((check.units + UNITS_PER_CENT - 1n) / UNITS_PER_CENT) + Number(since!.n);
    if (balance - unsettled < stake) refuse(accountId, 'settling');
  }

  /**
   * An action of a player. An offer or an answer that could not be paid later is refused at once: nobody walks to a table for nothing.
   * The checks look at the match the action made, in its own transaction, so a refusal leaves no trace of it.
   * shown: the balance the player's page shows. An offer from a page that still shows the other one is not what the player meant.
   */
  async command(actor: { accountId: string; name: string; roomId: string }, value: unknown, now?: number, tables?: readonly TableChoice[], shown?: ShownMoney): Promise<PvpSnapshot> {
    const cash = this.active(actor.accountId), offers = ['invite', 'create', 'accept', 'terms'].includes((value as { action: string })?.action);
    // Without an answer of the cashier a paid match is refused below; a free one needs none.
    if (cash && offers) await this.check(actor.accountId).catch(() => {});
    try {
      return await this.options.game.transaction(async () => {
        const snapshot = await this.pvp.command(actor, value, now, tables), c = snapshot.active;
        if (!offers || !c || isFreePvp(c) || !['open', 'arriving'].includes(c.status)) return snapshot;
        const own = this.balance(actor.accountId);
        if (this.options.cash && shown && shown !== own) refuse(actor.accountId, 'changed');
        if (players(c).some(id => this.balance(id) !== own)) refuse(actor.accountId, 'mixed');
        if (this.options.cash && isDeferredPvp(c)) {
          await this.options.game.prepare('INSERT INTO cash_pvp_offers(match_id,money,created_at) VALUES(?,?,?) ON CONFLICT(match_id) DO NOTHING').run(c.id, own, now ?? this.now());
          if (await this.offered(c.id) !== own) refuse(actor.accountId, 'changed');
        }
        // Without a waiting period the stake is already taken, and was checked then.
        if (cash && isDeferredPvp(c)) await this.limits(actor.accountId, c.stakeUnits, now ?? this.now());
        return snapshot;
      });
    } catch (error) {
      if (error instanceof DuelRefusal) throw new NilePlayError(error.accountId === actor.accountId ? error.own : error.shared, error.status);
      if (cash && error instanceof NilePlayError && error.code === 'play_insufficient_balance') throw new NilePlayError(refusals.balance[0]);
      throw error;
    }
  }

  /** The hall as this player sees it, with the balance the matches use for them. */
  shown(accountId: string | undefined, snapshot: PvpSnapshot): ClubSnapshot {
    if (!this.options.cash || !accountId) return snapshot;
    const cash = this.active(accountId);
    const other = snapshot.challenges.filter(c => c.status === 'open' && c.creatorId !== accountId && !isFreePvp(c) && this.active(c.creatorId) !== cash);
    return { ...snapshot, money: cash ? 'cash' : 'play', ...(other.length ? { otherBalance: other.map(c => c.id) } : {}) };
  }
}

/** Both players of a fight read the same line, so it never speaks of one of them as «you». */
class SharedCombat extends NileCombatEscrow {
  override async fund(actor: string, value: unknown) {
    try { return await super.fund(actor, value); }
    catch (error) { throw error instanceof DuelRefusal ? new NilePlayError(error.shared, error.status) : error; }
  }
}
