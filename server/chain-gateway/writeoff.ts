import { createHash } from 'node:crypto';
import { creditWonUnits } from '../admin/validation';
import { CryptoError } from '../crypto/config';
import { UNITS_PER_CENT } from '../../src/shared/cashBalance';
import { CHAIN_DEPOSIT_KEY } from '../../src/shared/chainGatewayAdmin';
import { writeOffPayouts, type WriteOffPayout, type WriteOffView } from '../../src/shared/chainWriteOff';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import type { CryptoStore } from '../crypto/store';
import type { DatabaseRow } from '../database';
import type { ChainDepositStore } from './deposits';
import { PROVISIONAL_UNITS_SQL } from './finality-schema';
import type { ChainPayouts, CheckedPayout } from './payouts';

// The write-off of a credited deposit that both providers no longer show (owner decision of 20.12.2026): a withdrawal of money that never
// arrived is not paid. One ledger transaction cancels the withdrawals whose money is needed, debits the player and closes the review, so
// no step of it can be left half done: there is no moment when the review is closed and the money still belongs to the player.
// The game server counts how much (src/shared/chainWriteOff.ts), because it alone knows what was won with the deposit in the games.

const MOVED = 'Деньги игрока изменились, пока шло списание. Ничего не списано и не отменено: открой расчёт ещё раз.';
const bad = () => new CryptoError(400, 'Некорректный запрос владельца.');
const payout = (row: DatabaseRow): WriteOffPayout => ({ id: String(row.id), units: String(row.amount_units), createdAt: Number(row.created_at) });
type Payouts = Pick<ChainPayouts, 'returnable' | 'checkReturn' | 'returnForDeposit'>;

const PAID_BACK = 'Деньги за это пополнение уже вернули игроку. Обнови список.';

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
   * The owner's write-off, as the game server counted it: { commandId, depositId, playerId, reason, goalUnits, takeUnits, fundUnits }.
   * fundUnits: the part the game server already took from the games. takeUnits below goalUnits means the player has no more than that, so
   * nothing may be left in the cashier afterwards; money that appeared meanwhile refuses the whole write-off. Once per command.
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
    const db = this.wallet.db, closing = { commandId, depositId, playerId, reason: v.reason };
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
    // The chain is searched for a transfer of each withdrawal outside the ledger lock, as for a rejection by the owner.
    const before = await this.wallet.chainPayoutLedger(ledger => ledger.available(playerId));
    const cancel = new Map<string, CheckedPayout>(), rows = await this.payouts?.returnable(playerId) ?? [];
    for (const { id } of writeOffPayouts(rows.map(payout), take - fund - before)) {
      cancel.set(id, await this.payouts!.checkReturn(rows.find(row => row.id === id)!));
    }
    const replayed = await this.wallet.chainPayoutLedger(async ledger => {
      if (await this.chain.closeRollback(actorId, closing, take)) return true;
      for (const [id, checked] of cancel) {
        if (await ledger.available(playerId) + fund >= take) break;
        if (!await this.payouts!.returnForDeposit(ledger, id, playerId, checked)) throw new CryptoError(409, MOVED);
      }
      if (await ledger.available(playerId) + fund < take) throw new CryptoError(409, MOVED);
      if (take) {
        await this.wallet.adminAdjust({ id: commandId, actorId, playerId, deltaUnits: String(-take), reason: String(v.reason).trim() }, undefined, fund);
      }
      // All the player has is less than the deposit and what was won with it: then nothing stays here, also not in a withdrawal.
      if (take < goal && (await ledger.available(playerId) >= UNITS_PER_CENT || (await this.payouts?.returnable(playerId) ?? []).length)) throw new CryptoError(409, MOVED);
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
