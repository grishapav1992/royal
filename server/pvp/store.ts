import { randomUUID } from 'node:crypto';
import { gameAccountId } from '../../src/shared/nileWallet';
import { PVP_ARRIVAL_MS, PVP_DECLINE_PAUSE_MS, PVP_INVITE_MS, PVP_MOVE_MS, PVP_RECONNECT_MS, PVP_TABLE_WAIT_MS, PVP_RESULT_SHOWN_MS, isPvpCardGame, pvpPayout, validPvpRequest,
  isPvpSnapshotGame, isDeferredPvp, isDirectPvp, isFreePvp, isNegotiatedPvp, isTableOffer, type PvpChallenge, type PvpRequest, type PvpSnapshot, type PvpTable } from '../../src/shared/pvp';
import {TSU_DUEL_DEFAULT_STAKE,tsuDuelPayout} from '../../src/shared/tsuDuel';
import {createTsuDuel,lockTsuDuel,advanceTsuDuel,publicTsuDuel,type TsuDuelState} from './tsu-duel';
import { createCardGame, playCardMove, publicCardGame, type CardState } from './cards';
import { createTsuEFa, playTsuEFa, publicTsuEFa, type TsuEFaState } from './tsu-e-fa';
import type { NilePlayLedger } from '../finance/nile-play-ledger';
import {NilePlayError} from '../finance/nile-play-error';
import { balanceMarks } from './balance-watch';
import { isTableGame, tablesOf } from '../../src/shared/gameTables';

export type PvpLedger = Pick<NilePlayLedger,'ready'|'db'> & {
  wallet(accountId:string,now?:number):Promise<PvpSnapshot['wallet']>;
  pvpHold(accountId:string,value:unknown,now?:number):Promise<unknown>;
  pvpFinish(accountId:string,value:unknown,now?:number):Promise<unknown>;
};

export type PvpPresence = { accountId: string; name: string; connected: boolean; available: boolean; disconnectedAt?:number; /** Not at the table where the own offer or match waits. */ away?: boolean };
/** A table the room allows for this command, the best one first. */
export type TableChoice = { id: string; flip?: boolean };
type Actor = { accountId: string; name: string; roomId: string };
type StoredMatch = { challenge: PvpChallenge; cards: CardState | null; tsuEFa?: TsuEFaState; duel?:TsuDuelState; funded?:boolean; pausedAt?:number; reconnectSpent?:Record<string,number>; roomId: string; lastMoveAt: number; roomSeenAt: number };
const participant = (c: PvpChallenge, id: string) => c.creatorId === id || c.opponentId === id;
const members = (c: PvpChallenge) => [c.creatorId, ...(c.opponentId ? [c.opponentId] : [])];
const live = (c: PvpChallenge) => ['open', 'arriving', 'playing'].includes(c.status);
const fail = (message: string, status = 409): never => { throw new NilePlayError(message, status); };
const cleanName = (name: string) => name.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 64);
const stable = (value: unknown): string => value !== null && typeof value === 'object'
  ? Array.isArray(value) ? '[' + value.map(stable).join(',') + ']' : '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key])).join(',') + '}'
  : JSON.stringify(value);
/** Two drops closer than this are one shared outage, so nobody is blamed for it. */
const SHARED_OUTAGE_MS = 15_000;
/** An unchanged snapshot is still repeated this often, in case a message was lost. */
const SNAPSHOT_REPEAT_MS = 30_000;
type SentSnapshot = { mark: string; walletMark: string; wallet: PvpSnapshot['wallet']; at: number };
const LIVE = "status IN ('open','arriving','playing')";
const roomValid = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
/** A held or just finished table without anything private: no cards, choices or accounts. */
function hallTable(c: PvpChallenge, now: number): PvpTable[] {
  const status = c.status;
  if (!c.table || status === 'cancelled' || status === 'finished' && now - c.expiresAt >= PVP_RESULT_SHOWN_MS) return [];
  const names: [string, string] = c.flip ? [c.opponentName, c.creatorName] : [c.creatorName, c.opponentName];
  const winner = status !== 'finished' || !c.winnerId ? null : (c.winnerId === c.creatorId) === !c.flip ? 0 : 1;
  return [{ id: c.table, match: c.id, status, names, stakeUnits: c.stakeUnits, winner, until: status === 'finished' ? c.expiresAt + PVP_RESULT_SHOWN_MS : c.expiresAt }];
}
/** One row for each table: a held table first, else its latest result. */
function hallTables(challenges: readonly PvpChallenge[], now: number): PvpTable[] {
  const rows = new Map<string, PvpTable>();
  for (const row of challenges.flatMap(c => hallTable(c, now))) {
    const other = rows.get(row.id);
    if (!other || other.status === 'finished' && (row.status !== 'finished' || row.until > other.until)) rows.set(row.id, row);
  }
  return [...rows.values()];
}
export class PvpStore {
  readonly ready: Promise<void>;
  private rooms = new Map<string, { people: PvpPresence[]; at: number }>();
  private sent = new Map<string, Map<string, SentSnapshot>>();
  constructor(private ledger: PvpLedger) {
    this.ready = ledger.ready.then(() => ledger.db.transaction(async () => ledger.db.exec(`
      CREATE TABLE IF NOT EXISTS pvp_matches(id TEXT PRIMARY KEY,room_id TEXT NOT NULL,creator_id TEXT NOT NULL,
        opponent_id TEXT,status TEXT NOT NULL,payload TEXT NOT NULL,updated_at BIGINT NOT NULL);
      CREATE INDEX IF NOT EXISTS pvp_room_live ON pvp_matches(room_id,status,updated_at DESC);
      CREATE TABLE IF NOT EXISTS pvp_requests(account_id TEXT NOT NULL,id TEXT NOT NULL,request_key TEXT NOT NULL,
        match_id TEXT NOT NULL REFERENCES pvp_matches(id),created_at BIGINT NOT NULL,PRIMARY KEY(account_id,id));`)));
  }
  private async saved(id: string): Promise<StoredMatch> {
    const row = await this.ledger.db.prepare('SELECT payload FROM pvp_matches WHERE id=?').get(id);
    if (!row) return fail('Поединок не найден.', 404);
    return JSON.parse(String(row.payload));
  }
  private async save(s: StoredMatch, now: number) {
    const c = s.challenge;
    await this.ledger.db.prepare(`INSERT INTO pvp_matches(id,room_id,creator_id,opponent_id,status,payload,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET opponent_id=excluded.opponent_id,status=excluded.status,payload=excluded.payload,updated_at=excluded.updated_at`)
      .run(c.id, s.roomId, c.creatorId, c.opponentId, c.status, JSON.stringify(s), now);
  }
  private async current(id: string) {
    const row = await this.ledger.db.prepare(`SELECT room_id,status FROM pvp_matches WHERE (creator_id=? OR opponent_id=?) AND ${LIVE} LIMIT 1`).get(id, id);
    return row && { roomId: String(row.room_id), playing: row.status === 'playing' };
  }
  /** The participant who still had time to return when the opponent's time ran out. A shared outage has no winner. */
  private stayed(s: StoredMatch): string | null {
    const c = s.challenge, since = (row: PvpChallenge['disconnected'][number]) => row.until - PVP_RECONNECT_MS + (s.reconnectSpent?.[row.accountId] ?? 0);
    const [first, second] = [...c.disconnected].sort((a, b) => a.until - b.until);
    return !second || since(second) - since(first) >= SHARED_OUTAGE_MS ? members(c).find(id => id !== first.accountId) ?? null : null;
  }
  private async finish(s: StoredMatch, winnerId: string | null, reason: string, now: number) {
    if (!isFreePvp(s.challenge)&&(!isDeferredPvp(s.challenge)||s.funded)) await this.ledger.pvpFinish(s.challenge.creatorId, { matchId: s.challenge.id, winnerId, reason }, now);
    const c = s.challenge;
    c.status = winnerId || reason === 'draw' ? 'finished' : 'cancelled'; c.winnerId = winnerId; c.reason = reason;
    c.expiresAt = now; c.revision++; c.disconnected = [];
    await this.save(s, now);
  }
  /** Accepting someone else's offer takes back the player's own unanswered one. A new offer replaces only the one waiting at a table. No stake was taken for either. */
  private async withdrawOffer(accountId: string, now: number, tableOnly = false) {
    const row = await this.ledger.db.prepare("SELECT payload FROM pvp_matches WHERE creator_id=? AND status='open' LIMIT 1").get(accountId);
    const own: StoredMatch | undefined = row && JSON.parse(String(row.payload));
    if (own && (tableOnly ? isTableOffer(own.challenge) : isDeferredPvp(own.challenge))) await this.finish(own, null, 'cancel', now);
  }
  private async expire(s: StoredMatch, now: number, freshPresence = true) {
    const c = s.challenge;
    if (!live(c)) return;
    if (c.status === 'open' && now >= c.expiresAt || c.status === 'arriving' && now >= c.expiresAt) return this.finish(s, null, 'expired', now);
    if (c.status === 'playing' && now - s.roomSeenAt > 15_000) return this.finish(s, null, 'server', now);
    if (now - s.roomSeenAt > 15_000) for (const id of members(c)) if (!c.disconnected.some(row => row.accountId === id)) c.disconnected.push({ accountId: id, until: s.roomSeenAt + 15_000 + PVP_RECONNECT_MS });
    const expired = c.disconnected.filter(row => now >= row.until);
    if (expired.length) {
      const winner = c.status === 'playing' ? this.stayed(s) : null;
      return this.finish(s, winner, winner ? 'disconnect' : 'server', now);
    }
    // Every clock waits for an absent participant. Only room synchronization has fresh presence for deadline adjudication.
    if(c.disconnected.length||!freshPresence)return;
    if(isNegotiatedPvp(c)){
      if(c.status==='playing'&&s.duel){
        if(s.duel.stage==='select'&&now>=s.duel.endsAt){
          const [a,b]=s.duel.choices;
          return this.finish(s,a!==null&&b===null?c.creatorId:b!==null&&a===null?c.opponentId:null,a===null&&b===null?'draw':'timeout',now);
        }
        const next=advanceTsuDuel(s.duel,now);
        if(next!==s.duel){s.duel=next;c.expiresAt=next.endsAt;c.revision++;
          if(next.phase==='finished')return this.finish(s,members(c)[next.winner!],'win',now);
          await this.save(s,now);
        }
      }
      return;
    }
    if (c.status === 'playing' && s.cards?.phase === 'playing' && now - s.lastMoveAt >= PVP_MOVE_MS) {
      return this.finish(s, members(c)[1 - s.cards.actor], 'timeout', now);
    }
    if (c.status === 'playing' && s.tsuEFa?.phase === 'playing' && now >= c.expiresAt) {
      const [a, b] = s.tsuEFa.choices;
      return this.finish(s, a !== null && b === null ? c.creatorId : b !== null && a === null ? c.opponentId : null,
        a === null && b === null ? 'draw' : 'timeout', now);
    }
  }
  async sweep(now = Date.now()) {
    await this.ready;
    for (const [id, room] of this.rooms) if (now - room.at > 60_000) { this.rooms.delete(id); this.sent.delete(id); }
    if (!await this.ledger.db.prepare(`SELECT 1 FROM pvp_matches WHERE ${LIVE} LIMIT 1`).get()) return;
    await this.ledger.db.transaction(async () => {
      for (const row of await this.ledger.db.prepare(`SELECT payload FROM pvp_matches WHERE ${LIVE}`).all()) await this.expire(JSON.parse(String(row.payload)), now, false);
    });
  }
  /** With changedOnly, players whose view did not change are left out. refresh repeats the views after someone joined or reconnected. */
  async syncRoom(roomId: string, people: PvpPresence[], now = Date.now(), options: { changedOnly?: boolean; refresh?: boolean } = {}) {
    if (!roomValid(roomId) || !Array.isArray(people) || people.length > 100 || !people.every(p => gameAccountId(p.accountId)
      && typeof p.name === 'string' && typeof p.connected === 'boolean' && typeof p.available === 'boolean'
      && (p.away===undefined||typeof p.away==='boolean')
      && (p.disconnectedAt===undefined||Number.isSafeInteger(p.disconnectedAt)&&p.disconnectedAt>=0&&p.disconnectedAt<=now))
      || new Set(people.map(p => p.accountId)).size !== people.length) return fail('Некорректный состав комнаты.', 400);
    await this.ready;
    this.rooms.set(roomId, { people: people.map(p => ({ ...p, name: cleanName(p.name) })), at: now });
    const here = people.filter(p => p.connected).map(p => p.accountId);
    const find = () => this.ledger.db.prepare(`SELECT payload FROM pvp_matches WHERE ${LIVE} AND (room_id=? OR creator_id=ANY(?::text[]) OR opponent_id=ANY(?::text[]))`).all(roomId, here, here);
    let matches: StoredMatch[] = [];
    // The common lock is taken only while somebody actually has a match.
    if ((await find()).length) matches = await this.ledger.db.transaction(async () => {
      const own: StoredMatch[] = [];
      for (const row of await find()) {
        const s: StoredMatch = JSON.parse(String(row.payload));
        if (s.roomId === roomId) { await this.syncMatch(s, people, now); if (live(s.challenge)) own.push(s); }
        else await this.releaseLeft(s, here, now);
      }
      return own;
    });
    const actors = people.filter(p => p.connected).map(p => ({ accountId: p.accountId, name: p.name, roomId }));
    if (!options.changedOnly) return Promise.all(actors.map(async actor => ({ accountId: actor.accountId, snapshot: await this.snapshot(actor, now) })));
    return this.changedSnapshots(roomId, actors, matches, now, !!options.refresh);
  }
  /** A player who entered another room cannot reach the old table. Return an unstarted stake at once instead of holding it for a minute. */
  private async releaseLeft(s: StoredMatch, here: string[], now: number) {
    if (s.challenge.status === 'playing') return;
    const room = this.rooms.get(s.roomId), fresh = !!room && now - room.at < 3_000;
    if (members(s.challenge).some(id => here.includes(id) && !(fresh && room.people.some(p => p.accountId === id && p.connected)))) await this.finish(s, null, 'cancel', now);
  }
  private async syncMatch(s: StoredMatch, people: PvpPresence[], now: number) {
    const c = s.challenge;
    // Expire an old lease before refreshing it, so a server restart cannot restart a lost physics game.
    if(c.disconnected.some(p=>now>=p.until)||now-s.roomSeenAt>15_000)await this.expire(s, now);
    if (!live(c)) return;
    if (c.status === 'open' && isTableOffer(c) && people.some(p => p.accountId === c.creatorId && p.connected && p.away)) return this.finish(s, null, 'left', now);
    const previousSeenAt=s.roomSeenAt;let pausedAt=now;
    s.roomSeenAt = now;
    const priorPresence=JSON.stringify([c.ready,c.disconnected]);
    for (const id of members(c)) {
      const online = people.some(person => person.accountId === id && person.connected), index = c.disconnected.findIndex(p => p.accountId === id);
      if (online && index >= 0){
        // Absence is counted for the whole match, so repeated drops cannot stall it.
        s.reconnectSpent??={};s.reconnectSpent[id]=Math.max(0,PVP_RECONNECT_MS-(c.disconnected[index].until-now));
        c.disconnected.splice(index, 1);
      }
      if (!online && index < 0) {
        const observedAt=Math.max(previousSeenAt,people.find(p=>p.accountId===id)?.disconnectedAt??now);
        pausedAt=Math.min(pausedAt,observedAt);
        c.disconnected.push({ accountId: id, until: observedAt + Math.max(0,PVP_RECONNECT_MS-(s.reconnectSpent?.[id]??0)) });
      }
      // Standing up from the table takes the readiness back, so no stake is taken from an empty chair.
      if(c.status==='arriving'&&(!online||c.table&&people.some(p=>p.accountId===id&&p.away)))c.ready=c.ready.filter(ready=>ready!==id);
    }
    if(c.status==='playing'||isDeferredPvp(c)){
      if(c.disconnected.length&&s.pausedAt===undefined)s.pausedAt=pausedAt;
      if(!c.disconnected.length&&s.pausedAt!==undefined){
        const paused=now-s.pausedAt;c.expiresAt+=paused;s.lastMoveAt+=paused;
        if(s.duel){s.duel.startsAt+=paused;s.duel.endsAt+=paused;}
        s.pausedAt=undefined;
      }
    }
    if(JSON.stringify([c.ready,c.disconnected])!==priorPresence)c.revision++;
    await this.expire(s, now); if (live(c)) await this.save(s, now);
  }
  private async changedSnapshots(roomId: string, actors: Actor[], matches: StoredMatch[], now: number, refresh: boolean) {
    const before = this.sent.get(roomId), next = new Map<string, SentSnapshot>(), balances = await balanceMarks(this.ledger.db, actors.map(actor => actor.accountId));
    const people = JSON.stringify((this.rooms.get(roomId)?.people ?? []).map(p => [p.accountId, p.name, p.connected, p.available]));
    const changed: { accountId: string; snapshot: PvpSnapshot }[] = [];
    // One at a time: a busy hall must not occupy the whole connection pool.
    for (const actor of actors) {
      const id = actor.accountId, last = before?.get(id), due = !last || now - last.at >= SNAPSHOT_REPEAT_MS;
      const own = matches.find(s => participant(s.challenge, id))?.challenge;
      const walletMark = JSON.stringify([balances.get(id), own?.id, own?.status]);
      const mark = JSON.stringify([people, walletMark, matches.map(({ challenge: c }) => [c.id, c.status, participant(c, id) || c.status === 'open' ? c.revision : 0])]);
      if (!due && !refresh && last.mark === mark) { next.set(id, last); continue; }
      const snapshot = await this.snapshot(actor, now, !due && last.walletMark === walletMark ? last.wallet : undefined);
      next.set(id, { mark, walletMark, wallet: snapshot.wallet, at: due ? now : last.at });
      changed.push({ accountId: id, snapshot });
    }
    this.sent.set(roomId, next);
    return changed;
  }
  /** A refusal pauses further invitations from the same player, unless the two have played since. */
  private async refusedUntil(creatorId: string, targetId: string, now: number) {
    const recent = await this.ledger.db.prepare('SELECT payload,updated_at FROM pvp_matches WHERE (creator_id=? OR opponent_id=?) AND updated_at>? ORDER BY updated_at DESC')
      .all(creatorId, creatorId, now - PVP_DECLINE_PAUSE_MS);
    for (const row of recent) {
      const c = (JSON.parse(String(row.payload)) as StoredMatch).challenge;
      if (participant(c, targetId) && c.opponentId) return 0;
      if (c.creatorId === creatorId && c.targetId === targetId && c.declined) return Number(row.updated_at) + PVP_DECLINE_PAUSE_MS;
    }
    return 0;
  }
  /** The first allowed table that no other pair holds. One table never serves two pairs. */
  private async freeTable(roomId: string, gameId: PvpChallenge['gameId'], choices: readonly TableChoice[] = tablesOf(gameId)) {
    const held = new Set((await this.ledger.db.prepare(`SELECT payload FROM pvp_matches WHERE room_id=? AND ${LIVE}`).all(roomId))
      .map(row => (JSON.parse(String(row.payload)) as StoredMatch).challenge.table));
    return choices.find(choice => !held.has(choice.id));
  }
  private async affords(accountId: string, stakeUnits: string, now: number) {
    const wallet = await this.ledger.wallet(accountId, now);
    return wallet.state === 'assigned' && BigInt(wallet.balanceUnits) >= BigInt(stakeUnits);
  }
  /** Takes both stakes and starts a match whose terms the players have accepted. */
  private async fund(s: StoredMatch, now: number) {
    const c = s.challenge;
    // Both holds and the phase transition share one outer transaction. A failed second hold rolls back everything.
    for(const id of [...members(c)].sort())await this.ledger.pvpHold(id,{matchId:c.id,gameId:c.gameId,stakeUnits:c.stakeUnits},now);
    s.funded=true;c.status='playing';
    if(isNegotiatedPvp(c)){s.duel=createTsuDuel(now,c.rulesVersion===4?4:3);c.expiresAt=s.duel.endsAt;return;}
    c.expiresAt=now+PVP_MOVE_MS;s.lastMoveAt=now;s.reconnectSpent={};s.pausedAt=undefined;
    if(isPvpCardGame(c.gameId))s.cards=createCardGame(c.gameId);
  }
  async command(actor: Actor, value: unknown, now = Date.now(), tables?: readonly TableChoice[]): Promise<PvpSnapshot> {
    if (!gameAccountId(actor.accountId) || !roomValid(actor.roomId) || typeof actor.name !== 'string' || !validPvpRequest(value)) return fail('Некорректный запрос поединка.', 400);
    await this.ready;
    return this.ledger.db.transaction(async () => {
      const op: PvpRequest = value, key = stable(op);
      const previous = await this.ledger.db.prepare('SELECT * FROM pvp_requests WHERE account_id=? AND id=?').get(actor.accountId, op.id);
      if (previous) {
        if (previous.request_key !== key) return fail('Нельзя изменить отправленное действие.');
        return { ...await this.snapshot(actor, now), requestId: op.id };
      }
      const rate = await this.ledger.db.prepare('SELECT count(*) AS n FROM pvp_requests WHERE account_id=? AND created_at>?').get(actor.accountId, now - 60_000);
      if (Number(rate!.n) >= 120) return fail('Слишком много действий. Подожди немного.', 429);
      let s: StoredMatch, step: PvpRequest = op;
      if (op.action === 'invite') {
        // The same offer is already waiting for this player, for example a rematch or an opponent at the table: accept it instead.
        const here = this.rooms.get(actor.roomId)?.people ?? [];
        const same = (await this.ledger.db.prepare("SELECT payload FROM pvp_matches WHERE room_id=? AND creator_id<>? AND status='open'").all(actor.roomId, actor.accountId))
          .map(row => (JSON.parse(String(row.payload)) as StoredMatch).challenge)
          .filter(c => c.offeredStake && c.gameId === op.gameId && c.stakeUnits === op.stakeUnits && now < c.expiresAt
            && (op.targetId ? c.creatorId === op.targetId && (c.targetId === actor.accountId || isTableOffer(c)) : isTableOffer(c) && here.some(p => p.accountId === c.creatorId && p.connected && p.available && !p.away)))
          .sort((a, b) => a.createdAt - b.createdAt)[0];
        if (same) step = { id: op.id, action: 'accept', challengeId: same.id };
      }
      if (step.action === 'create'||step.action==='invite') {
        const invited=step.action==='invite',negotiated=invited&&step.gameId==='tsu-e-fa',offered=invited&&step.stakeUnits!==undefined;
        const stakeUnits=step.stakeUnits??TSU_DUEL_DEFAULT_STAKE;
        if(step.action==='create'&&step.gameId==='tsu-e-fa')return fail('Для новой дуэли сначала пригласи игрока.');
        if (invited) await this.withdrawOffer(actor.accountId, now, true);
        const current = await this.current(actor.accountId);
        if (current) return fail(current.playing && current.roomId !== actor.roomId ? 'Твоя партия осталась в другой комнате. Она закончится в течение минуты.' : 'Сначала заверши текущий вызов или поединок.');
        if (step.targetId === actor.accountId) return fail('Нельзя вызвать самого себя.');
        const room = this.rooms.get(actor.roomId);
        if (!room || now - room.at > 10_000 || !room.people.some(p => p.accountId === actor.accountId && p.connected && p.available)) return fail('Сначала вернись в зал и заверши текущую игру.');
        if (step.targetId && !room.people.some(p => p.accountId === step.targetId && p.connected && p.available)) return fail('Соперник сейчас недоступен.');
        if (step.targetId) {
          const wait = await this.refusedUntil(actor.accountId, step.targetId, now) - now;
          if (wait > 0) return fail(`Игрок пока не хочет играть. Позвать снова можно через ${Math.ceil(wait / 60_000)} мин.`);
        }
        if (offered && !await this.affords(actor.accountId, stakeUnits, now)) return fail('play_insufficient_balance');
        const table = offered && isTableGame(step.gameId) ? await this.freeTable(actor.roomId, step.gameId, tables) : undefined;
        if (offered && isTableGame(step.gameId) && !table) return fail(step.targetId ? 'Все столы заняты. Попробуй, когда стол освободится.' : 'Этот стол уже заняли. Выбери другой.');
        const challenge: PvpChallenge = { id: randomUUID(), gameId: step.gameId, creatorId: actor.accountId, creatorName: cleanName(actor.name),
          targetId: step.targetId, opponentId: null, opponentName: '', stakeUnits,
          ...(negotiated?tsuDuelPayout(stakeUnits):pvpPayout(stakeUnits)),
          ...(offered?{offeredStake:true as const,termsRevision:0}:{}),
          // A personal invitation takes its table only when it is accepted.
          ...(table&&!step.targetId?{table:table.id}:{}),
          ...(negotiated?{rulesVersion:4 as const,mode:'stake' as const,targetWins:2 as const,termsRevision:0}:{}),
          status: 'open', createdAt: now, expiresAt: now + (offered && !step.targetId ? PVP_TABLE_WAIT_MS : PVP_INVITE_MS), ready: [], winnerId: null, reason: '', revision: 0, disconnected: [] };
        s = { challenge, cards: null, roomId: actor.roomId, lastMoveAt: now, roomSeenAt: now };
        if (!invited) await this.ledger.pvpHold(actor.accountId, { matchId: challenge.id, gameId: step.gameId, stakeUnits }, now);
      } else {
        s = await this.saved(step.challengeId); const c = s.challenge;
        if (s.roomId !== actor.roomId || !participant(c, actor.accountId) && c.targetId !== actor.accountId && !(step.action === 'accept' && c.targetId === null)) return fail('Этот вызов недоступен.');
        await this.expire(s, now, false); if (!live(c)) return { ...await this.snapshot(actor, now), requestId: op.id };
        if (step.action === 'accept') {
          if (c.status !== 'open' || c.creatorId === actor.accountId || c.targetId && c.targetId !== actor.accountId) return fail('Этот вызов уже занят или недоступен.');
          if (isDeferredPvp(c)) await this.withdrawOffer(actor.accountId, now);
          if (await this.current(actor.accountId)) return fail('Этот вызов уже занят или недоступен.');
          if (!this.rooms.get(actor.roomId)?.people.some(p => p.accountId === actor.accountId && p.connected && p.available)) return fail('Сначала заверши текущую игру.');
          if (!this.rooms.get(actor.roomId)?.people.some(p => p.accountId === c.creatorId && p.connected && p.available)) return fail('Автор вызова сейчас недоступен.');
          if (c.offeredStake && !await this.affords(actor.accountId, c.stakeUnits, now)) return fail('play_insufficient_balance');
          if (c.offeredStake && isTableGame(c.gameId) && !c.table) {
            const table = await this.freeTable(actor.roomId, c.gameId, tables);
            if (!table) return fail('Все столы заняты. Деньги не списаны.');
            c.table = table.id; if (table.flip) c.flip = true;
          }
          if (!isFreePvp(c)&&!isDeferredPvp(c)) await this.ledger.pvpHold(actor.accountId, { matchId: c.id, gameId: c.gameId, stakeUnits: c.stakeUnits }, now);
          c.opponentId = actor.accountId; c.opponentName = cleanName(actor.name); c.status = 'arriving'; c.expiresAt = now + PVP_ARRIVAL_MS;
          if(isNegotiatedPvp(c))s.duel=createTsuDuel(now,c.rulesVersion===4?4:3);
        } else if (step.action === 'cancel') {
          if (c.status === 'playing' || !participant(c, actor.accountId) && c.targetId !== actor.accountId) return fail('Партию можно завершить только сдачей.');
          if (c.status === 'open' && c.targetId === actor.accountId) c.declined = true;
          await this.finish(s, null, 'cancel', now);
        } else if(step.action==='terms'||step.action==='duel-ready'||step.action==='unready'){
          if(!isDeferredPvp(c)||c.status!=='arriving'||!participant(c,actor.accountId)||c.disconnected.length)return fail('Условия сейчас недоступны.');
          if(step.termsRevision!==c.termsRevision)return fail('Условия изменились. Проверь ставку и нажми «Готово» ещё раз.');
          if(c.offeredStake&&step.action==='terms')return fail('Ставка уже указана в приглашении. Для другой суммы отправь новое предложение.');
          if(step.action==='terms'){
            if(c.stakeUnits!==step.stakeUnits){c.stakeUnits=step.stakeUnits;Object.assign(c,tsuDuelPayout(step.stakeUnits));c.termsRevision!++;c.ready=[];}
          }else if(step.action==='unready')c.ready=c.ready.filter(id=>id!==actor.accountId);
          else{
            if(!c.ready.includes(actor.accountId))c.ready.push(actor.accountId);
            if(c.ready.length===2){
              if(!members(c).every(id=>this.rooms.get(actor.roomId)?.people.some(p=>p.accountId===id&&p.connected)))return fail('Соперник временно не в сети.');
              await this.fund(s,now);
            }
          }
        } else if (step.action === 'ready') {
          if(isDeferredPvp(c))return fail('Подтверди текущие условия кнопкой «Готово».');
          if (c.status !== 'arriving' || !participant(c, actor.accountId)) return fail('Подтверждение сейчас недоступно.');
          if (!c.ready.includes(actor.accountId)) c.ready.push(actor.accountId);
          if (c.ready.length === 2) {
            c.status = 'playing'; c.expiresAt = now + PVP_MOVE_MS; s.lastMoveAt = now; s.reconnectSpent = {}; s.pausedAt = undefined;
            if (isPvpCardGame(c.gameId)) s.cards = createCardGame(c.gameId);
            if (c.gameId === 'tsu-e-fa') s.tsuEFa = isDirectPvp(c) ? createTsuEFa(c.targetWins ?? 3) : createTsuEFa(2, 1);
          }
        } else if (step.action === 'resign') {
          if (c.status !== 'playing' || !participant(c, actor.accountId)) return fail('Партия ещё не началась.');
          await this.finish(s, members(c).find(id => id !== actor.accountId)!, 'resign', now);
        } else if (step.action === 'move') {
          if (c.status !== 'playing' || !participant(c, actor.accountId)) return fail('Состояние партии изменилось. Обнови стол.');
          if(c.disconnected.length)return fail('Партия приостановлена. Ждём возвращения игрока.');
          const side = c.creatorId === actor.accountId ? 0 : 1;
          if(isNegotiatedPvp(c)&&s.duel){
            try{s.duel=lockTsuDuel(s.duel,side,step.move,now);}catch{return fail('Этот выбор недоступен.');}
            c.expiresAt=s.duel.endsAt;
          }else if (c.gameId === 'tsu-e-fa' && s.tsuEFa) {
            const round = s.tsuEFa.round;
            // Choices share a round token: the first player's revision must not reject a simultaneous second choice.
            try { s.tsuEFa = playTsuEFa(s.tsuEFa, side, step.move); } catch { return fail('Этот выбор недоступен.'); }
            if (s.tsuEFa.round !== round) { s.lastMoveAt = now; c.expiresAt = now + PVP_MOVE_MS; }
            if (s.tsuEFa.phase === 'finished') await this.finish(s, members(c)[s.tsuEFa.winner!], 'win', now);
          } else {
            if (now - s.lastMoveAt >= PVP_MOVE_MS) return fail('Время на ход вышло.');
            if (!s.cards || step.revision !== s.cards.revision || step.move.kind === 'choose') return fail('Состояние партии изменилось. Обнови стол.');
            try { s.cards = playCardMove(s.cards, side, step.move); } catch { return fail('Этот ход недоступен.'); }
            s.lastMoveAt = now; c.expiresAt = now + PVP_MOVE_MS;
            if (s.cards.phase === 'finished') await this.finish(s, s.cards.winner === null ? null : members(c)[s.cards.winner], s.cards.winner === null ? 'draw' : 'win', now);
          }
        }
        c.revision++;
      }
      await this.save(s, now);
      await this.ledger.db.prepare('INSERT INTO pvp_requests(account_id,id,request_key,match_id,created_at) VALUES(?,?,?,?,?)').run(actor.accountId, op.id, key, s.challenge.id, now);
      return { ...await this.snapshot(actor, now), requestId: op.id };
    });
  }
  async adjudicate(roomId: string, matchId: string, winnerId: string | null, reason: 'win' | 'draw' | 'server', now = Date.now()) {
    await this.ready;
    return this.ledger.db.transaction(async () => {
      const s = await this.saved(matchId);
      if (s.roomId !== roomId || isPvpSnapshotGame(s.challenge.gameId)) return fail('Неверный игровой стол.');
      if (s.challenge.status === 'playing') await this.finish(s, winnerId, reason, now);
    });
  }
  async roomMatches(roomId: string) {
    await this.ready;
    return (await this.ledger.db.prepare("SELECT payload FROM pvp_matches WHERE room_id=? AND status IN ('open','arriving','playing')").all(roomId)).map(row => (JSON.parse(String(row.payload)) as StoredMatch).challenge);
  }
  async snapshot(actor: Actor, now = Date.now(), wallet?: PvpSnapshot['wallet']): Promise<PvpSnapshot> {
    await this.ready;
    const all = (await this.ledger.db.prepare(`SELECT payload FROM pvp_matches WHERE room_id=? AND
      (status IN ('open','arriving','playing') OR creator_id=? OR opponent_id=? OR status='finished' AND updated_at>?) ORDER BY updated_at DESC LIMIT 100`).all(actor.roomId, actor.accountId, actor.accountId, now - PVP_RESULT_SHOWN_MS))
      .map(row => JSON.parse(String(row.payload)) as StoredMatch);
    const available = all.filter(s => participant(s.challenge, actor.accountId) || s.challenge.status === 'open' && (!s.challenge.targetId || s.challenge.targetId === actor.accountId));
    const own = available.find(s => participant(s.challenge, actor.accountId) && live(s.challenge)) ?? available.find(s => participant(s.challenge, actor.accountId));
    const cards=own?.cards?publicCardGame(own.cards,own.challenge.creatorId===actor.accountId?0:1):null;
    if(cards&&own?.challenge.status!=='playing'){cards.phase='finished';cards.moves=[];}
    const side=own?.challenge.creatorId===actor.accountId?0:1;
    const tsuEFa = own?.duel?publicTsuDuel(own.duel,side,!!own.challenge.disconnected.length):own?.tsuEFa ? publicTsuEFa(own.tsuEFa, side) : null;
    if (tsuEFa && own?.challenge.status !== 'playing'&&own?.challenge.status!=='arriving') { tsuEFa.phase = 'finished'; tsuEFa.winner = own?.challenge.winnerId === null ? null : own?.challenge.winnerId === own?.challenge.creatorId ? 0 : 1; }
    return { challenges: available.map(s => s.challenge), active: own?.challenge ?? null,
      cards, tsuEFa, tables: hallTables(all.map(s => s.challenge), now),
      people: (this.rooms.get(actor.roomId)?.people ?? []).filter(p => p.connected && p.accountId !== actor.accountId)
        .map(p => ({ accountId: p.accountId, name: p.name, available: p.available && !all.some(s => participant(s.challenge, p.accountId) && live(s.challenge) && !(s.challenge.status === 'open' && isTableOffer(s.challenge))) })),
      wallet: wallet ?? await this.ledger.wallet(actor.accountId, now), now };
  }
}
