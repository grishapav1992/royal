import { createHash } from 'node:crypto';
import { creditWonUnits } from '../admin/validation';
import { CryptoError } from '../crypto/config';
import { UNITS_PER_CENT } from '../../src/shared/cashBalance';
import { CHAIN_DEPOSIT_KEY } from '../../src/shared/chainGatewayAdmin';
import { AUTO_WRITE_OFF_AFTER_MS, AUTO_WRITE_OFF_BURST, AUTO_WRITE_OFF_LATE_MS, AUTO_WRITE_OFF_LEFT, CHAIN_AUTO_ACTOR, writeOffPayouts, type AutoWriteOffDue, type AutoWriteOffLeft,
  type WriteOffPayout, type WriteOffView } from '../../src/shared/chainWriteOff';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import type { CryptoStore } from '../crypto/store';
import type { DatabaseRow } from '../database';
import type { ChainDepositStore } from './deposits';
import { PROVISIONAL_UNITS_SQL } from './finality-schema';
import type { ChainPayouts, CheckedPayout } from './payouts';
import { LOST_NEARBY_SQL } from './writeoff-schema';

// The write-off of a credited deposit that both providers no longer show (owner decision of 20.12.2026): a withdrawal of money that never
// arrived is not paid. One ledger transaction cancels the withdrawals whose money is needed, debits the player and closes the review, so
// no step of it can be left half done: there is no moment when the review is closed and the money still belongs to the player.
// The game server counts how much (src/shared/chainWriteOff.ts), because it alone knows what was won with the deposit in the games.

const MOVED = 'Деньги игрока изменились, пока шло списание. Ничего не списано и не отменено: открой расчёт ещё раз.';
const bad = () => new CryptoError(400, 'Некорректный запрос владельца.');
const payout = (row: DatabaseRow): WriteOffPayout => ({ id: String(row.id), units: String(row.amount_units), createdAt: Number(row.created_at) });
type Payouts = Pick<ChainPayouts, 'returnable' | 'checkReturn' | 'returnForDeposit'>;

const PAID_BACK = 'Деньги за это пополнение уже вернули игроку. Обнови список.';
const LEFT = 'Это пополнение ждёт решения владельца, само оно не списывается.';
/** The automatic write-off debits as its own author, never as the owner. */
const AUTO_ADMINS = new Set([CHAIN_AUTO_ACTOR]);
/** Lost deposits offered to the automatic write-off at once; the next pass of the game server takes the rest. */
const DUE_ROWS = 20;
const OPEN_LOST = "f.state='rolled_back' AND d.state='credited' AND f.owner_needed IS NULL";

export class ChainWriteOff {
  constructor(private chain: ChainDepositStore, private wallet: CryptoStore, private payouts?: Payouts) {}

  /** What the cashier knows of the player's money and of the deposit: { depositId, playerId }. Changes nothing. */
  async view(value: unknown): Promise<WriteOffView> {
    await this.chain.ready;
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'depositId,playerId' || !gameAccountId(v.playerId)
      || typeof v.depositId !== 'string' || !CHAIN_DEPOSIT_KEY.test(v.depositId)) throw bad();
    const id = v.depositId as string, playerId = v.playerId as string, db = this.wallet.db;
    // One snapshot of the ledger: the same lock as every move of money in the cashier.
    return this.wallet.chainPayoutLedger(async ledger => {
      const row = await db.prepare(`SELECT f.*,d.state AS deposit_state,d.operation_id FROM chain_deposit_finality f LEFT JOIN chain_deposits d ON d.id=f.id
        WHERE f.id=?`).get(id);
      if (!row || row.account_id !== playerId) throw new CryptoError(404, 'Пополнение не найдено. Обнови список.');
      if (row.deposit_state !== 'credited') throw new CryptoError(409, 'Это пополнение не зачислено, списывать нечего. Нажми «Разбор завершён».');
      const open = row.state !== 'resolved' && this.chain.reviewOpen(row);
      if (!open && row.state !== 'resolved') throw new CryptoError(409, 'Это пополнение не ждёт разбора. Обнови список.');
      // The first move into the games after the credit took the deposit along.
      const credited = await db.prepare("SELECT id FROM crypto_ledger WHERE account_id=? AND operation_id=? AND entry_key LIKE 'deposit:%' ORDER BY id LIMIT 1")
        .get(playerId, row.operation_id);
      if (!credited) throw new Error(`Credited chain deposit ${id} has no ledger entry`);
      const moved = await db.prepare("SELECT entry_key FROM crypto_ledger WHERE account_id=? AND id>? AND entry_key LIKE 'to-games:%' ORDER BY id LIMIT 1")
        .get(playerId, credited.id);
      const signed = await db.prepare("SELECT coalesce(sum(amount_units),0)::text AS units FROM chain_payouts WHERE account_id=? AND state IN ('sending','sent')").get(playerId);
      const unconfirmed = await db.prepare(`SELECT ${PROVISIONAL_UNITS_SQL('?')}::text AS units`).get(playerId);
      return { depositId: id, playerId, network: String(row.network), token: String(row.token), units: String(row.units), open,
        resolveId: row.resolve_id === null ? null : String(row.resolve_id), takenUnits: row.taken_units === null ? null : String(row.taken_units),
        gamesEvent: moved ? createHash('sha256').update(String(moved.entry_key)).digest('hex') : null,
        availableUnits: String(await ledger.available(playerId)), payouts: (await this.payouts?.returnable(playerId) ?? []).map(payout), signedUnits: String(signed!.units),
        otherUnits: String(BigInt(String(unconfirmed!.units)) - (open ? BigInt(row.units) : 0n)), moving: await this.moving(playerId) };
    });
  }
  /** Events of the player the game server has not confirmed: money on its way into the games is in neither balance. */
  private async moving(playerId: string) {
    const outbox = await this.wallet.db.prepare("SELECT to_regclass('payment_outbox') IS NOT NULL AS known").get();
    return outbox!.known === true && !!await this.wallet.db.prepare('SELECT 1 FROM payment_outbox WHERE user_id=? AND delivered_at IS NULL LIMIT 1').get(playerId);
  }

  /**
   * The lost deposits the automatic write-off takes now, for the game server (server/cash/autoWriteOff.ts): credited, lost at both providers
   * AUTO_WRITE_OFF_AFTER_MS ago or more, not left to the owner and not one of a burst on their network, the oldest first; late when it is
   * still here AUTO_WRITE_OFF_LATE_MS after it was due, and then the game server leaves it to the owner. Nothing when it is switched off.
   * Changes nothing; a burst is told to the owner.
   */
  async due(): Promise<{ deposits: AutoWriteOffDue[] }> {
    await this.chain.ready;
    if (this.chain.config.autoWriteOff === false) return { deposits: [] };
    const db = this.wallet.db, since = this.chain.now() - AUTO_WRITE_OFF_AFTER_MS;
    const rows = await db.prepare(`SELECT f.id,f.account_id,f.rolled_back_at FROM chain_deposit_finality f JOIN chain_deposits d ON d.id=f.id WHERE ${OPEN_LOST} AND f.rolled_back_at<=?
      AND ${LOST_NEARBY_SQL('f')}<=${AUTO_WRITE_OFF_BURST} ORDER BY f.rolled_back_at,f.id LIMIT ${DUE_ROWS}`).all(since);
    for (const burst of await db.prepare(`SELECT f.network,count(*) AS n FROM chain_deposit_finality f JOIN chain_deposits d ON d.id=f.id WHERE ${OPEN_LOST}
      AND ${LOST_NEARBY_SQL('f')}>${AUTO_WRITE_OFF_BURST} GROUP BY f.network ORDER BY f.network`).all()) {
      this.chain.report({ network: String(burst.network), code: 'writeoff-burst', params: { count: Number(burst.n), limit: AUTO_WRITE_OFF_BURST } },
        `Chain gateway on ${burst.network} lost more than ${AUTO_WRITE_OFF_BURST} deposits at once; ${burst.n} of them wait for the owner`, true);
    }
    return { deposits: rows.map(row => ({ depositId: String(row.id), playerId: String(row.account_id), late: Number(row.rolled_back_at) <= since - AUTO_WRITE_OFF_LATE_MS })) };
  }

  /**
   * The automatic write-off leaves a lost deposit to the owner: { depositId, playerId, cause }. Saved together with the owner's alert, once;
   * a review closed meanwhile has nothing to leave.
   */
  async leave(value: unknown) {
    await this.chain.ready;
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'cause,depositId,playerId' || !gameAccountId(v.playerId)
      || typeof v.depositId !== 'string' || !CHAIN_DEPOSIT_KEY.test(v.depositId) || !AUTO_WRITE_OFF_LEFT.includes(v.cause as AutoWriteOffLeft)) throw bad();
    const id = v.depositId, cause = v.cause as AutoWriteOffLeft, db = this.wallet.db;
    return this.wallet.chainPayoutLedger(async () => {
      const row = await db.prepare('SELECT * FROM chain_deposit_finality WHERE id=? FOR UPDATE').get(id);
      if (!row || row.account_id !== v.playerId) throw new CryptoError(404, 'Пополнение не найдено. Обнови список.');
      if (row.state !== 'rolled_back') return { left: false, replayed: false };
      if (row.owner_needed !== null) return { left: true, replayed: true };
      const now = this.chain.now();
      await db.prepare('UPDATE chain_deposit_finality SET owner_needed=?,owner_needed_at=?,updated_at=? WHERE id=?').run(cause, now, now, id);
      await this.chain.recordAlert({ network: String(row.network), code: 'writeoff-owner', subject: id,
        params: { deposit: id, player: String(row.account_id), units: String(row.units), token: String(row.token), cause } },
      `Lost chain deposit ${id} is not written off by itself (${cause}); it waits for the owner`);
      return { left: true, replayed: false };
    });
  }

  /** What an automatic write-off may take is only what due() offers, checked again under the ledger lock; its own repeat passes. */
  private async autoRow(depositId: string, commandId: string) {
    const row = await this.wallet.db.prepare(`SELECT f.*,${LOST_NEARBY_SQL('f')} AS nearby FROM chain_deposit_finality f WHERE f.id=?`).get(depositId);
    if (row && row.resolve_id !== commandId && (this.chain.config.autoWriteOff === false || row.state !== 'rolled_back' || row.owner_needed !== null
      || Number(row.rolled_back_at) > this.chain.now() - AUTO_WRITE_OFF_AFTER_MS || Number(row.nearby) > AUTO_WRITE_OFF_BURST)) throw new CryptoError(409, LEFT);
    return row;
  }

  /**
   * The owner's write-off, as the game server counted it: { commandId, depositId, playerId, reason, goalUnits, takeUnits, fundUnits }.
   * fundUnits: the part the game server already took from the games. takeUnits below goalUnits means the player has no more than that, so
   * nothing may be left in the cashier afterwards; money that appeared meanwhile refuses the whole write-off. Once per command.
   * The automatic write-off is the same with CHAIN_AUTO_ACTOR, for a deposit due() offers; the owner hears of each.
   */
  async run(actorId: string, value: unknown) {
    await this.chain.ready;
    const v = value as Record<string, unknown>;
    if (!gameAccountId(actorId) || !v || typeof v !== 'object' || Array.isArray(v)
      || Object.keys(v).sort().join(',') !== 'commandId,depositId,fundUnits,goalUnits,playerId,reason,takeUnits'
      || !gameAccountId(v.commandId) || !gameAccountId(v.playerId) || ![v.goalUnits, v.takeUnits, v.fundUnits].every(nileUnits)) throw bad();
    const commandId = v.commandId as string, playerId = v.playerId as string, depositId = v.depositId as string;
    const goal = BigInt(v.goalUnits as string), take = BigInt(v.takeUnits as string), fund = BigInt(v.fundUnits as string);
    if (take > goal || goal <= 0n || fund % UNITS_PER_CENT || fund && fund >= take + UNITS_PER_CENT) throw bad();
    const db = this.wallet.db, closing = { commandId, depositId, playerId, reason: v.reason }, auto = actorId === CHAIN_AUTO_ACTOR;
    const done = async (replayed: boolean) => {
      const taken = (await db.prepare('SELECT taken_units FROM chain_deposit_finality WHERE id=?').get(depositId))?.taken_units;
      if (taken === null || taken === undefined) throw new CryptoError(409, 'Номер действия уже использован с другими параметрами.');
      const made = await this.wallet.adjustment(commandId);
      return { adjustment: made?.adjustment ?? null, fundUnits: made?.fundUnits ?? '0', takenUnits: String(taken), replayed };
    };
    // Done already: answered without searching the chain again.
    if ((await db.prepare('SELECT resolve_id FROM chain_deposit_finality WHERE id=?').get(depositId))?.resolve_id === commandId) {
      return done(await this.wallet.chainPayoutLedger(() => this.chain.closeRollback(actorId, closing, take)));
    }
    if (auto) await this.autoRow(depositId, commandId);
    // The chain is searched for a transfer of each withdrawal outside the ledger lock, as for a rejection by the owner.
    const before = await this.wallet.chainPayoutLedger(ledger => ledger.available(playerId));
    const cancel = new Map<string, CheckedPayout>(), rows = await this.payouts?.returnable(playerId) ?? [];
    for (const { id } of writeOffPayouts(rows.map(payout), take - fund - before)) {
      cancel.set(id, await this.payouts!.checkReturn(rows.find(row => row.id === id)!));
    }
    const replayed = await this.wallet.chainPayoutLedger(async ledger => {
      const row = auto ? await this.autoRow(depositId, commandId) : null;
      if (await this.chain.closeRollback(actorId, closing, take)) return true;
      let cancelled = 0;
      for (const [id, checked] of cancel) {
        if (await ledger.available(playerId) + fund >= take) break;
        if (!await this.payouts!.returnForDeposit(ledger, id, playerId, checked)) throw new CryptoError(409, MOVED);
        cancelled++;
      }
      if (await ledger.available(playerId) + fund < take) throw new CryptoError(409, MOVED);
      if (take) {
        await this.wallet.adminAdjust({ id: commandId, actorId, playerId, deltaUnits: String(-take), reason: String(v.reason).trim() }, auto ? AUTO_ADMINS : undefined, fund);
      }
      // All the player has is less than the deposit and what was won with it: then nothing stays here, also not in a withdrawal.
      if (take < goal && (await ledger.available(playerId) >= UNITS_PER_CENT || (await this.payouts?.returnable(playerId) ?? []).length)) throw new CryptoError(409, MOVED);
      // The owner hears of every automatic write-off, in the same transaction: a mistake is given back with «Вернуть игроку».
      if (row) {
        await this.chain.recordAlert({ network: String(row.network), code: 'writeoff-auto', subject: depositId, params: { deposit: depositId, player: playerId,
          units: String(row.units), token: String(row.token), taken: String(take), cancelled } }, `Lost chain deposit ${depositId} was written off by itself`);
      }
      return false;
    });
    return done(replayed);
  }

  /**
   * «Вернуть игроку»: the owner gives back what the write-off of a deposit took, because its transfer did arrive after all or the write-off
   * was a mistake: { commandId, depositId, playerId, reason } and gamesWonUnits from a game server with the games of the cashier. Exactly the
   * sum that was taken, at most once per deposit, and only from the free reserve, like any credit (CryptoStore.adminAdjust). Withdrawals the
   * write-off cancelled stay cancelled: the player asks for a new one.
   */
  async giveBack(actorId: string, value: unknown) {
    await this.chain.ready;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
    const { gamesWonUnits, ...v } = value as Record<string, unknown>;
    if (!gameAccountId(actorId) || Object.keys(v).sort().join(',') !== 'commandId,depositId,playerId,reason' || !gameAccountId(v.commandId) || !gameAccountId(v.playerId)
      || typeof v.depositId !== 'string' || !CHAIN_DEPOSIT_KEY.test(v.depositId) || typeof v.reason !== 'string') throw bad();
    const commandId = v.commandId as string, playerId = v.playerId as string, depositId = v.depositId, reason = v.reason, won = creditWonUnits(gamesWonUnits);
    const db = this.wallet.db, find = (lock = '') => db.prepare('SELECT account_id,state,taken_units,return_id FROM chain_deposit_finality WHERE id=?' + lock).get(depositId);
    // The casino's money is asked before the ledger lock, and not for a repeat of what is done already.
    const held = (await find())?.return_id === commandId ? 0n : await this.wallet.casinoHeld();
    return this.wallet.chainPayoutLedger(async () => {
      const row = await find(' FOR UPDATE');
      if (!row || row.account_id !== playerId) throw new CryptoError(404, 'Пополнение не найдено. Обнови список.');
      if (row.return_id !== null && row.return_id !== commandId) throw new CryptoError(409, PAID_BACK);
      const taken = BigInt(String(row.taken_units ?? 0));
      if (row.state !== 'resolved' || taken <= 0n) throw new CryptoError(409, 'За это пополнение с игрока ничего не списано, возвращать нечего. Обнови список.');
      const answer = await this.wallet.adminAdjust({ id: commandId, actorId, playerId, deltaUnits: String(taken), reason }, undefined, 0n, { held, gamesWonUnits: won, kind: 'return' });
      if (row.return_id === null) {
        if (answer.replayed) throw new CryptoError(409, 'Номер действия уже использован с другими параметрами.');
        await db.prepare('UPDATE chain_deposit_finality SET return_id=?,returned_at=?,updated_at=? WHERE id=?').run(commandId, answer.adjustment.createdAt, answer.adjustment.createdAt, depositId);
      }
      return { adjustment: answer.adjustment, returnedUnits: String(taken), replayed: answer.replayed };
    });
  }
}
