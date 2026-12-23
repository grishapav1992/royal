import { CryptoError } from '../crypto/config';
import { gameAccountId } from '../../src/shared/nileWallet';
import { CHAIN_DEPOSIT_KEY } from '../../src/shared/chainGatewayAdmin';
import { NO_GAMES, WRITE_OFF_MODES, writeOffCalculation, writeOffPlan, type WriteOffMode, type WriteOffView } from '../../src/shared/chainWriteOff';
import type { PaymentClient } from '../payments/client';
import type { CashGames } from './store';

// The game server's part of the write-off of a deposit that disappeared from the chain: only it knows what the player won in the games with
// that money. The payment service then cancels the withdrawals, debits the player and closes the review in one transaction
// (server/chain-gateway/writeoff.ts). Without the games (CASH_GAMES_ENABLED off, or a player who never had money there) nothing was won.

/** auto: the automatic write-off (server/cash/autoWriteOff.ts), which never chooses for the owner: a plan with a choice refuses it. */
export type WriteOff = { id: string; actorId: string; playerId: string; depositId: string; mode: WriteOffMode; reason: string; auto?: boolean };
export type WriteOffResult = { takenUnits: string; replayed: boolean };
type Payments = Pick<PaymentClient, 'admin'>;

const MOVING = 'Деньги игрока сейчас переходят между кассой и играми. Повтори через минуту.';
const CLOSED = 'Разбор этого пополнения уже завершён. Обнови список.';
/** The refusal of an automatic write-off whose player has own money and winnings: the owner chooses. */
export const AUTO_CHOICE = 'У игрока есть свои деньги и выигрыш: что списать, выбирает владелец.';
/** The sum a write-off takes in its mode; the automatic one is refused where the owner would have to choose. */
export function writeOffSum(op: Pick<WriteOff, 'mode' | 'auto'>, plan: ReturnType<typeof writeOffPlan>) {
  if (op.auto && plan.choice) throw new CryptoError(409, AUTO_CHOICE);
  return plan[op.mode];
}

export async function writeOffView(payments: Payments, actorId: string, depositId: string, playerId: string) {
  return await payments.admin('chain-deposit-writeoff-view', actorId, { depositId, playerId }) as WriteOffView;
}
/** Whole sums only: money between the cashier and the games is in neither, and a write-off must not miss it. */
export function assertOpen(view: WriteOffView) {
  if (!view.open) throw new CryptoError(409, CLOSED);
  if (view.moving) throw new CryptoError(503, MOVING);
}
/** The same command again, after its answer was lost: the review says what it took. */
export function writtenOff(view: WriteOffView, id: string): WriteOffResult | null {
  return view.resolveId === id && view.takenUnits !== null ? { takenUnits: view.takenUnits, replayed: true } : null;
}
/** The request of the payment service for a counted write-off. */
export const writeOffRequest = (op: WriteOff, sum: { goal: bigint; take: bigint }, fundUnits: bigint) => ({ commandId: op.id, depositId: op.depositId,
  playerId: op.playerId, reason: op.reason, goalUnits: String(sum.goal), takeUnits: String(sum.take), fundUnits: String(fundUnits) });

const valid = (depositId: unknown, playerId: unknown) => gameAccountId(playerId) && typeof depositId === 'string' && CHAIN_DEPOSIT_KEY.test(depositId);

/** The calculation for the owner's form: what is lost, what was won on it, what would be taken and left. Changes nothing. */
export async function depositWriteOffPlan(payments: Payments, cash: CashGames | undefined, actorId: string, depositId: string, playerId: string) {
  if (!valid(depositId, playerId)) throw new CryptoError(400, 'Некорректный запрос владельца.');
  const view = await writeOffView(payments, actorId, depositId, playerId);
  assertOpen(view);
  return writeOffCalculation(view, cash?.active(playerId) ? await cash.sinceDeposit(playerId, view.gamesEvent) : NO_GAMES);
}

/** The owner's write-off, once per id. The sums are counted again when it is carried out: the player may have played since the form opened. */
export async function depositWriteOff(payments: Payments, cash: CashGames | undefined, op: WriteOff): Promise<WriteOffResult> {
  if (!valid(op.depositId, op.playerId) || !gameAccountId(op.id) || !WRITE_OFF_MODES.includes(op.mode)) throw new CryptoError(400, 'Некорректный запрос владельца.');
  if (cash?.active(op.playerId)) return cash.writeOff(op);
  const view = await writeOffView(payments, op.actorId, op.depositId, op.playerId), done = writtenOff(view, op.id);
  if (done) return done;
  assertOpen(view);
  const answer = await payments.admin('chain-deposit-writeoff', op.actorId, writeOffRequest(op, writeOffSum(op, writeOffPlan(view, NO_GAMES)), 0n)) as WriteOffResult;
  return { takenUnits: answer.takenUnits, replayed: answer.replayed };
}
