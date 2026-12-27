/** The support chat of the site and the «Поддержка» section of the cabinet speak these types (docs/support-desk.md). */
export const SUPPORT_PATH = '/api/support';
export const SUPPORT_TEXT_MAX = 2000;
export const SUPPORT_FILES_MAX = 3;
/** The words of the owner for the assistant, and the highest daily numbers of questions the cabinet takes. */
export const SUPPORT_HINTS_MAX = 2000, SUPPORT_ACCOUNT_DAILY_MAX = 1000, SUPPORT_GLOBAL_DAILY_MAX = 100_000;
/** Players without a real deposit or withdrawal get a third of the questions and at most 70% of those of the club: such accounts cost nothing to make. */
export const newcomerQuestions = (accountDaily: number) => Math.ceil(accountDaily / 3);
export const newcomerQuestionsTogether = (globalDaily: number) => Math.floor(globalDaily * 0.7);
export const SUPPORT_FILE_BYTES = 5 * 1024 * 1024;
export const SUPPORT_FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const SUPPORT_STATUSES = ['new', 'progress', 'waiting', 'solved'] as const;
export type SupportStatus = typeof SUPPORT_STATUSES[number];
/** Names for the operator; the player reads «Ждёт твоего ответа» instead of «Ждёт игрока». */
export const SUPPORT_STATUS_NAMES: Record<SupportStatus, string> = { new: 'Новая', progress: 'В работе', waiting: 'Ждёт игрока', solved: 'Решена' };

/** Why a question went to a person. */
export const SUPPORT_REASONS = ['person', 'money', 'access', 'complaint', 'closing', 'unknown', 'failed', 'off'] as const;
export type SupportReason = typeof SUPPORT_REASONS[number];
export const SUPPORT_REASON_NAMES: Record<SupportReason, string> = {
  person: 'игрок попросил оператора', money: 'спор о деньгах', access: 'подозрение на вход чужого человека',
  complaint: 'жалоба', closing: 'просьба закрыть аккаунт', unknown: 'помощник не знает ответа', failed: 'помощник не смог ответить', off: 'помощник выключен',
};

/**
 * Lines the site writes itself; the page chooses the words. ticket: a ticket was created; unavailable: both services of the
 * assistant are silent; limit: the questions of the day are used up; solved and reopened: the state of the ticket changed.
 */
export type SupportNote = 'ticket' | 'unavailable' | 'limit' | 'solved' | 'reopened';
export type SupportOperationState = 'wait' | 'check' | 'sent' | 'done' | 'returned' | 'small' | 'refused' | 'lost' | 'taken';
export const SUPPORT_OPERATION_NAMES: Record<SupportOperationState, string> = {
  wait: 'В обработке', check: 'На проверке', sent: 'Отправлен', done: 'Выполнено', returned: 'Деньги вернулись на баланс',
  small: 'Меньше минимума', refused: 'Не принято', lost: 'Перевод пропал из сети, проверяем', taken: 'Сеть отменила перевод, сумма списана',
};
/** A deposit or a withdrawal of the player. units: six decimals of USD. */
export type SupportOperation = { kind: 'deposit' | 'withdrawal'; units: string; network: string; state: SupportOperationState; at: number };
export type SupportFile = { id: string; size: number };
export type SupportMessage = { seq: number; author: 'player' | 'assistant' | 'operator' | 'note'; text: string; at: number;
  note?: SupportNote; operation?: SupportOperation; files: SupportFile[]; /** The page offers to call an operator under this line. */ offer?: boolean };
export type SupportTicket = { number: number; status: SupportStatus };
export type SupportState = { ticket: SupportTicket | null; messages: SupportMessage[]; unread: number; /** The last question has no answer yet. */ thinking: boolean;
  /** A letter tells about the answer of the operator. */ letters: boolean;
  /** False: the owner has switched the assistant off, and a question becomes a ticket at once. */ assistant?: boolean };

export type DeskFilter = 'all' | SupportStatus;
export type DeskRow = { number: number; playerId: string; player: string; topic: string; status: SupportStatus; updatedAt: number; /** The last word is the player's. */ unanswered: boolean; /** Since when the player waits; it means something only while unanswered. */ waitingSince: number };
export type DeskList = { rows: DeskRow[]; count: number; unanswered: number; /** Per cent of the place for pictures in use. */ filesFull: number };
export type DeskMessage = SupportMessage & { operator?: string; /** Pictures deleted after their time. */ gone?: number };
/** email: for the owner only. balanceUnits null: the cashier did not answer; undefined: it is not connected. */
export type DeskPlayer = { id: string; name: string; email?: string; joinedAt: number; blocked: boolean; balanceUnits?: string | null; operations: SupportOperation[] };
export type DeskTicket = DeskRow & { reason: SupportReason; why: string; createdAt: number; messages: DeskMessage[]; seen: number; /** The player still has this ticket in the chat; otherwise an answer would reach nobody. */ shown: boolean; /** Until when an operator has stopped the lines of this player. */ mutedUntil?: number; person: DeskPlayer; letters: boolean };

/** «Настройки» of the section, for the owner only. fixed: named in the environment of the server and not removable here. */
export type DeskOperator = { id: string; name: string; email: string; fixed?: boolean };
export type DeskSettings = { assistant: boolean; /** A service with a key exists; without one the assistant is silent. */ connected: boolean; hints: string; accountDaily: number; globalDaily: number;
  /** Questions the assistant was asked since midnight UTC. */ usedToday: number; operators: DeskOperator[] };
/** A trial answer; null: no service answered. */
export type DeskTrialAnswer = { text: string; next: 'answer' | 'offer' | 'operator' } | null;
/** saved: with the hints the players have now; edited: with the ones being written, when they differ. */
export type DeskTrial = { saved: DeskTrialAnswer; edited?: DeskTrialAnswer };
