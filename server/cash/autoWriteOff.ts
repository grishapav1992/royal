import { createHash } from 'node:crypto';
import { CryptoError } from '../crypto/config';
import { FinanceCommandRejected, type FinanceAdminStore } from '../admin/store';
import { AUTO_WRITE_OFF_REASON, AUTO_WRITE_OFF_TRIES, CHAIN_AUTO_ACTOR, type AutoWriteOffDue, type AutoWriteOffLeft } from '../../src/shared/chainWriteOff';
import type { PaymentClient } from '../payments/client';
import type { CashGames } from './store';
import { AUTO_CHOICE, depositWriteOff, depositWriteOffPlan } from './writeoff';

// The automatic write-off of lost deposits (owner decision of 20.12.2026, src/shared/chainWriteOff.ts). Every minute the game server asks the
// payment service which lost deposits are due and writes each off as the owner's «Списать и закрыть» would, the deposit with its winnings
// (mode all), through the same journal of commands: the history of the cabinet shows it with the author «Автоматически». It never chooses
// for the owner: a player with own money and winnings, a deposit refused AUTO_WRITE_OFF_TRIES times, or one still not written off
// AUTO_WRITE_OFF_LATE_MS after it was due is left to him with an alert.

type Payments = Pick<PaymentClient, 'admin'>;
type Journal = Pick<FinanceAdminStore, 'command' | 'commandStates' | 'openCommands'>;
type Cash = Pick<CashGames, 'active' | 'openRound' | 'sinceDeposit' | 'writeOff'>;

/** The number of the n-th automatic attempt on a deposit: the same after a restart, so an attempt left open is resumed and never made twice. */
export function autoWriteOffId(depositId: string, attempt: number) {
  const hex = createHash('sha256').update(`chain-auto-writeoff:${depositId}:${attempt}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${'89ab'[parseInt(hex[16], 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const why = (error: unknown) => error instanceof Error ? error.message : String(error);
const leave = (payments: Payments, due: Pick<AutoWriteOffDue, 'depositId' | 'playerId'>, cause: AutoWriteOffLeft) =>
  payments.admin('chain-deposit-writeoff-leave', CHAIN_AUTO_ACTOR, { depositId: due.depositId, playerId: due.playerId, cause });
const prefix = (depositId: string) => `Пополнение ${depositId}: `;
/** The journal command of an attempt, as the cabinet writes the owner's «Списать и закрыть». */
const command = (id: string, due: AutoWriteOffDue) => ({ id, actorId: CHAIN_AUTO_ACTOR, playerId: due.playerId, source: 'chain', action: 'chain-deposit-writeoff',
  reason: prefix(due.depositId) + AUTO_WRITE_OFF_REASON, depositId: due.depositId, mode: 'all' });
type Command = ReturnType<typeof command>;

/** Carries out one attempt, a new one or one left open: the deposit with its winnings, never what the owner would have to choose. */
async function attempt(payments: Payments, cash: Cash | undefined, journal: Journal, op: Command) {
  const due = { depositId: op.depositId, playerId: op.playerId };
  try {
    await journal.command(op, () => depositWriteOff(payments, cash as CashGames | undefined, { id: op.id, actorId: CHAIN_AUTO_ACTOR, playerId: op.playerId,
      depositId: op.depositId, mode: 'all', reason: op.reason.slice(prefix(op.depositId).length), auto: true }));
  } catch (error) {
    // Own money and winnings appeared meanwhile: the owner chooses. Any other refusal counts as an attempt, also a round started in the
    // moment after the check; without an answer the same command is resumed by the next pass.
    if (error instanceof FinanceCommandRejected && error.message === AUTO_CHOICE) { await leave(payments, due, 'choice'); return; }
    if (!(error instanceof FinanceCommandRejected)) throw error;
  }
}

/** A due lost deposit without an open attempt: left to the owner, or the next attempt when nothing stands in the way. */
async function writeOffOne(payments: Payments, cash: Cash | undefined, journal: Journal, due: AutoWriteOffDue) {
  const ids = Array.from({ length: AUTO_WRITE_OFF_TRIES }, (_, n) => autoWriteOffId(due.depositId, n)), states = await journal.commandStates(ids);
  // Not done in time: the owner decides. An attempt still open is refused by the payment service from now on and settled by the next pass.
  if (due.late) { await leave(payments, due, 'late'); return; }
  // Open: resumed at the start of the pass.
  if (ids.some(id => states.get(id) === 'pending')) return;
  const refused = ids.filter(id => states.get(id) === 'rejected').length;
  if (refused >= AUTO_WRITE_OFF_TRIES) { await leave(payments, due, 'failed'); return; }
  // Read only, before a command is written: a choice goes to the owner; a player in a round or with money on its way, or a review the
  // owner closes meanwhile, waits for the next pass and uses up no attempt.
  let plan;
  try { plan = await depositWriteOffPlan(payments, cash as CashGames | undefined, CHAIN_AUTO_ACTOR, due.depositId, due.playerId); }
  catch (error) { if (error instanceof CryptoError && (error.status === 409 || error.status === 503)) return; throw error; }
  if (plan.choice) { await leave(payments, due, 'choice'); return; }
  if (cash?.active(due.playerId) && await cash.openRound(due.playerId)) return;
  await attempt(payments, cash, journal, command(ids[refused], due));
}

/**
 * One pass: asks the payment service first (without it nothing is tried, and the history gets no repeat), resumes attempts left open by a
 * lost answer or a restart, then takes the due lost deposits one after another. One that fails does not stop the others.
 */
export async function autoWriteOffPass(payments: Payments, cash: Cash | undefined, journal: Journal, log = (message: string) => console.error(message)) {
  const { deposits } = await payments.admin('chain-deposit-writeoff-due', CHAIN_AUTO_ACTOR, {}) as { deposits: AutoWriteOffDue[] };
  for (const op of await journal.openCommands(CHAIN_AUTO_ACTOR) as Command[]) {
    try { await attempt(payments, cash, journal, op); }
    catch (error) { log(`The automatic write-off of lost deposit ${op.depositId} waits for the next pass: ${why(error)}`); }
  }
  for (const due of deposits) {
    try { await writeOffOne(payments, cash, journal, due); }
    catch (error) { log(`The automatic write-off of lost deposit ${due.depositId} waits for the next pass: ${why(error)}`); }
  }
}

/** Every minute, one pass at a time. Only a game server with a payment service starts it (server/index.ts). */
export function startAutoWriteOff(payments: Payments, cash: Cash | undefined, journal: Journal, every = 60_000) {
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    running ??= autoWriteOffPass(payments, cash, journal)
      .catch(error => console.error(`Lost deposits were not checked for the automatic write-off; the next pass tries again: ${why(error)}`))
      .finally(() => { running = undefined; });
  }, every);
  timer.unref();
  return async () => { clearInterval(timer); await running; };
}
