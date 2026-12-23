import { gameAccountId, nileUnits } from './nileWallet';
import type { NilePlayWallet } from './nilePlay';
import type { DemoWallet } from './demoWallet';
import type { TsuEFaMove, TsuEFaView } from './tsuEFa';
import { validTsuEFaTarget, type TsuEFaTarget } from './tsuEFa';
import {validTsuDuelStake} from './tsuDuel';
import { gameTable, isTableGame, tableSeat, type TableSide } from './gameTables';

export const VIRTUAL_PVP_SCOPE = 'virtual-usdt-v1' as const;
export type VirtualPvpWallet = { scope: typeof VIRTUAL_PVP_SCOPE; state:'assigned'; ready:true;
  balanceUnits:string; reservedUnits:string; wallet:DemoWallet };
export function validVirtualPvpWallet(value: unknown): value is VirtualPvpWallet {
  const row=value as VirtualPvpWallet;
  return !!row && row.scope===VIRTUAL_PVP_SCOPE && row.state==='assigned' && row.ready===true
    && nileUnits(row.balanceUnits) && nileUnits(row.reservedUnits) && !!row.wallet
    && !row.wallet.asset && Number.isFinite(row.wallet.balance) && row.wallet.balance>=0 && Array.isArray(row.wallet.entries)
    && BigInt(row.balanceUnits)===BigInt(Math.round(row.wallet.balance*100))*10000n;
}
export const validVirtualPvpStake = (value:unknown):value is string => validPvpStake(value) && BigInt(value)%100000n===0n;

export const PVP_GAMES = {
  hockey: 'Аэрохоккей', pool: 'Бильярд', chess: 'Шахматы',
  durak: 'Подкидной дурак', 'transfer-durak': 'Переводной дурак', 'crazy-eights': 'Восьмёрки',
  'tsu-e-fa': 'Цу-е-фа',
} as const;
export type PvpGameId = keyof typeof PVP_GAMES;
export type PvpCardGameId = Extract<PvpGameId, 'durak' | 'transfer-durak' | 'crazy-eights'>;
export const isPvpGame = (id: unknown): id is PvpGameId => typeof id === 'string' && Object.hasOwn(PVP_GAMES, id);
export const isPvpCardGame = (id: unknown): id is PvpCardGameId => ['durak', 'transfer-durak', 'crazy-eights'].includes(String(id));
export const isPvpSnapshotGame = (id: unknown) => isPvpCardGame(id) || id === 'tsu-e-fa';
export const PVP_RECONNECT_MS = 60_000;
export const PVP_INVITE_MS = 120_000;
/** An offer at a table takes no stake, so its author may wait for an opponent longer. */
export const PVP_TABLE_WAIT_MS = 600_000;
export const PVP_ARRIVAL_MS = 180_000;
export const PVP_MOVE_MS = 60_000;
export const PVP_MIN_STAKE = 100_000n;
/** After a refusal the same player cannot send another invitation for this long. */
export const PVP_DECLINE_PAUSE_MS = 180_000;
export const PVP_MAX_STAKE = 500_000_000n;
export const validPvpStake = (value: unknown): value is string => nileUnits(value)
  && BigInt(value) >= PVP_MIN_STAKE && BigInt(value) <= PVP_MAX_STAKE && BigInt(value) % 10_000n === 0n;

/** The commission is 5% of the whole pot, including the winner's stake. */
export function pvpPayout(stakeUnits: string) {
  if (!validPvpStake(stakeUnits)) throw Error('Недопустимая ставка.');
  const pot = BigInt(stakeUnits) * 2n, fee = pot * 5n / 100n;
  return { potUnits: String(pot), feeUnits: String(fee), payoutUnits: String(pot - fee) };
}
export type CardSuit = 0 | 1 | 2 | 3;
export type PvpCard = number;
export const cardSuit = (card: PvpCard): CardSuit => Math.floor(card / 13) as CardSuit;
export const cardRank = (card: PvpCard) => card % 13 + 2;
export const cardLabel = (card: PvpCard) => (({ 11: 'В', 12: 'Д', 13: 'К', 14: 'Т' } as Record<number, string>)[cardRank(card)] ?? String(cardRank(card))) + ['♠', '♥', '♦', '♣'][cardSuit(card)];
export type PvpCardMove = { kind: 'play' | 'attack' | 'defend' | 'transfer'; card: PvpCard; target?: number; suit?: CardSuit }
  | { kind: 'take' | 'done' | 'draw' | 'pass' };
export type PvpMove = PvpCardMove | TsuEFaMove;
export type PvpCardView = {
  gameId: PvpCardGameId; revision: number; phase: 'playing' | 'finished';
  hand: PvpCard[]; opponentCount: number; stockCount: number; discardCount: number;
  trump: PvpCard | null; suit: CardSuit; table: { attack: PvpCard; defense?: PvpCard }[];
  actor: number; attacker: number; self: number; collecting: boolean;
  winner: number | null; message: string; moves: PvpCardMove[];
};
export type PvpChallenge = {
  /** Fixed terms accepted by sending and accepting the invitation. Absent on historical negotiated matches. */
  offeredStake?: true;
  /** The invited player said no. Distinguishes a refusal from a withdrawn or expired invitation. */
  declined?: true;
  /** The table held for this pair until the match ends. */
  table?: string;
  /** The author sits on the second side. */
  flip?: true;
  rulesVersion?: 1 | 2 | 3 | 4; mode?: 'free' | 'stake'; targetWins?: 2 | TsuEFaTarget; termsRevision?:number;
  id: string; gameId: PvpGameId; creatorId: string; creatorName: string;
  targetId: string | null; opponentId: string | null; opponentName: string;
  stakeUnits: string; potUnits: string; feeUnits: string; payoutUnits: string;
  status: 'open' | 'arriving' | 'playing' | 'finished' | 'cancelled';
  createdAt: number; expiresAt: number; ready: string[]; winnerId: string | null;
  reason: string; revision: number; disconnected: { accountId: string; until: number }[];
};
export type PvpRequest = ({ id: string; action: 'create'; gameId: PvpGameId; stakeUnits: string; targetId: string | null }
  | {id:string;action:'invite';gameId:PvpGameId;/** Null waits at the table for anyone. */targetId:string|null;stakeUnits?:string;/** The free table where the author waits. */table?:string}
  | {id:string;action:'terms';challengeId:string;stakeUnits:string;termsRevision:number}
  | {id:string;action:'duel-ready'|'unready';challengeId:string;termsRevision:number}
  | { id: string; action: 'accept' | 'cancel' | 'ready' | 'resign'; challengeId: string }
  | { id: string; action: 'move'; challengeId: string; revision: number; move: PvpMove }) & { walletScope?:typeof VIRTUAL_PVP_SCOPE; mode?:'free'|'stake'; targetWins?:TsuEFaTarget };
export const isDirectPvp = (match: Pick<PvpChallenge, 'gameId' | 'rulesVersion'>) => match.gameId === 'tsu-e-fa' && (match.rulesVersion === 2||match.rulesVersion===3||match.rulesVersion===4);
export const isNegotiatedPvp = (match: Pick<PvpChallenge, 'gameId' | 'rulesVersion'>) => match.gameId==='tsu-e-fa'&&(match.rulesVersion===3||match.rulesVersion===4);
/** The match opens at once wherever the players stand, without a table. */
export const isInstantPvp = (match: Pick<PvpChallenge, 'gameId' | 'rulesVersion' | 'offeredStake' | 'table'>) => isDirectPvp(match) || match.offeredStake === true && !match.table;
/** The match has a board of its own instead of the shared board of the hall. */
export const hasOwnBoard = (match: Pick<PvpChallenge, 'gameId' | 'rulesVersion' | 'offeredStake'>) => isDirectPvp(match) || match.offeredStake === true;
/** The place of a player at the table of the match. */
export function matchSeat(match: Pick<PvpChallenge, 'table' | 'flip' | 'creatorId'>, accountId: string) {
  const table = gameTable(match.table), side = ((match.creatorId === accountId ? 0 : 1) ^ (match.flip ? 1 : 0)) as TableSide;
  return table && tableSeat(table, side);
}
/** A table in use as everyone on the floor sees it. Names and the winner are listed by seat. */
export type PvpTable = { id: string; match: string; status: 'open' | 'arriving' | 'playing' | 'finished'; names: [string, string]; stakeUnits: string; winner: TableSide | null; until: number };
/** The referee announces a result for this long. */
export const PVP_RESULT_SHOWN_MS = 12_000;
/** An offer that waits at the table for any player. */
export const isTableOffer = (match: Pick<PvpChallenge, 'offeredStake' | 'targetId'>) => match.offeredStake === true && match.targetId === null;
/** No stake is taken until the game is loaded for both players. */
export const isDeferredPvp = (match: Pick<PvpChallenge, 'gameId' | 'rulesVersion' | 'offeredStake'>) => isNegotiatedPvp(match) || match.offeredStake === true;
export const isFreePvp = (match: Pick<PvpChallenge, 'gameId' | 'mode' | 'stakeUnits'>) => match.gameId === 'tsu-e-fa' && match.mode === 'free' && match.stakeUnits === '0';
export type PvpPerson = { accountId: string; name: string; available: boolean; sessionId?: string };
export type PvpSnapshot = { challenges: PvpChallenge[]; active: PvpChallenge | null; cards: PvpCardView | null;
  tsuEFa?: TsuEFaView | null;
  /** Absent on a server that does not limit the tables. */
  tables?: PvpTable[];
  people: PvpPerson[]; wallet: NilePlayWallet | VirtualPvpWallet; now: number; error?: string; requestId?: string };
export function validPvpRequest(value: unknown): value is PvpRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as PvpRequest;
  if (!gameAccountId(row.id)) return false;
  if(row.walletScope!==undefined && row.walletScope!==VIRTUAL_PVP_SCOPE)return false;
  const custom = row.action === 'create' && row.gameId === 'tsu-e-fa';
  if (!custom && (row.mode !== undefined || row.targetWins !== undefined)) return false;
  if (custom && (row.mode !== undefined && !['free','stake'].includes(row.mode) || row.targetWins !== undefined && !validTsuEFaTarget(row.targetWins))) return false;
  const keys = Object.keys(row).filter(k=>k!=='walletScope' && (!custom || !['mode','targetWins'].includes(k))).sort().join(',');
  if(row.action==='invite'){
    if(row.table!==undefined){
      if(row.targetId!==null||!isTableGame(row.gameId)||gameTable(row.table)?.game!==row.gameId)return false;
      return keys==='action,gameId,id,stakeUnits,table,targetId'&&validVirtualPvpStake(row.stakeUnits);
    }
    if(row.targetId!==null&&!gameAccountId(row.targetId)||!isPvpGame(row.gameId))return false;
    if(row.gameId==='tsu-e-fa'&&row.targetId!==null)return keys==='action,gameId,id,targetId'||keys==='action,gameId,id,stakeUnits,targetId'&&validTsuDuelStake(row.stakeUnits);
    return keys==='action,gameId,id,stakeUnits,targetId'&&(row.gameId==='tsu-e-fa'?validTsuDuelStake(row.stakeUnits):validVirtualPvpStake(row.stakeUnits));
  }
  if (row.action === 'create') return keys === 'action,gameId,id,stakeUnits,targetId' && isPvpGame(row.gameId)
    && (custom && row.mode === 'free' ? row.stakeUnits === '0' : validPvpStake(row.stakeUnits)) && (row.targetId === null || gameAccountId(row.targetId));
  if (!('challengeId' in row) || !gameAccountId(row.challengeId)) return false;
  if(row.action==='terms')return keys==='action,challengeId,id,stakeUnits,termsRevision'&&validTsuDuelStake(row.stakeUnits)&&Number.isSafeInteger(row.termsRevision)&&row.termsRevision>=0;
  if(row.action==='duel-ready'||row.action==='unready')return keys==='action,challengeId,id,termsRevision'&&Number.isSafeInteger(row.termsRevision)&&row.termsRevision>=0;
  if (row.action === 'move') return keys === 'action,challengeId,id,move,revision' && Number.isSafeInteger(row.revision)
    && row.revision >= 0 && !!row.move && typeof row.move === 'object' && !Array.isArray(row.move);
  return keys === 'action,challengeId,id' && ['accept', 'cancel', 'ready', 'resign'].includes(row.action);
}
