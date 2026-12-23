import type Phaser from 'phaser';
import { GAME_TABLES, gameTable, tableOfSeat, tableSeat, type GameTable, type TableSide } from '../shared/gameTables';
import type { Facing } from '../shared/movement';
import type { PvpTable } from '../shared/pvp';
import { hallObstacles } from '../shared/world';
import { findPath, walkable, type Point } from './navigation';
import { loadNpcTexture, npcFrame, NPC_SCALE } from './npcArt';

export type RefereeAct = 'idle' | 'whistle' | 'winner' | 'watch' | 'clock' | 'stop';
export type RefereeView = {
  rows: readonly PvpTable[]; /** Tables where the time of a move runs out. */ late: readonly string[];
  players: readonly { id: string; x: number; y: number; seat: string }[];
  now: number;
};
type Job = { key: string; act: RefereeAct; at: Point; facing: Facing };
type Call = Job & { until: number; hold: number };
const WALK = 95, HURRY = 210, ROUND_MS = 11_000, INTRUDER = 70, STOP_PAUSE_MS = 20_000, HURRY_ARRIVAL_MS = 45_000;
const HOLD = { whistle: 2600, winner: 3400, stop: 2600 } as const;

/** Where the referee stands to watch a table: beside it, turned to the board. */
export function watchSpot({ game, x, y }: GameTable): Point { return { x: x + (game === 'chess' ? 134 : game === 'pool' ? 168 : 82), y: y + 48 }; }
/** In front of the table, or beside the winner where the two stand one behind the other. The hand then points at the winner. */
export function resultSpot(table: GameTable, winner: TableSide | null): Point & { facing: Facing } {
  if (winner === null || table.game !== 'hockey') return { x: table.x + (table.game === 'pool' ? 36 : 0), y: table.y + 50, facing: winner === null ? 'down' : winner === 0 ? 'right' : 'left' };
  const seat = tableSeat(table, winner);
  return { x: seat.x + 68, y: seat.y + 6, facing: 'right' };
}

/**
 * The referee of the second floor. She is decoration: she reads what the server says about the tables
 * and never decides a result, a stake or who may play.
 */
export class Referee {
  private readonly sprite: Phaser.GameObjects.Sprite;
  private readonly shadow: Phaser.GameObjects.Ellipse;
  private readonly obstacles = hallObstacles('tables');
  private at: Point = { ...watchSpot(GAME_TABLES[1]!) };
  private path: Point[] = []; private facing: Facing = 'left'; private act: RefereeAct = 'idle';
  private job?: Job; private calls: Call[] = []; private arrivedAt = 0; private moving = false; private painted = false;
  private seen = new Map<string, PvpTable['status']>(); private stoppedAt = -Infinity; private first = true;
  constructor(scene: Phaser.Scene, private reduced: () => boolean) {
    this.shadow = scene.add.ellipse(this.at.x, this.at.y - 1, 30, 11, 0x171624, .3).setDepth(.05);
    this.sprite = scene.add.sprite(this.at.x, this.at.y, '__DEFAULT').setOrigin(.5, 1).setAlpha(0);
    loadNpcTexture(scene, 'judge', key => { if (!this.sprite.scene) return; this.sprite.setTexture(key, 'down-stand').setScale(NPC_SCALE).setAlpha(1); this.painted = true; });
  }
  /** Starts and results seen for the first time. What happened before the player came to the floor is not replayed. */
  private listen({ rows, now }: RefereeView) {
    for (const row of rows) {
      const before = this.seen.get(row.match), table = gameTable(row.id);
      if (before === row.status || !table) continue;
      this.seen.set(row.match, row.status);
      if (this.first) continue;
      if (row.status === 'playing') this.calls.push({ key: 'start:' + row.match, act: 'whistle', ...resultSpot(table, null), at: resultSpot(table, null), facing: 'down', until: now + 15_000, hold: HOLD.whistle });
      if (row.status === 'finished' && before) {
        const { facing, ...at } = resultSpot(table, row.winner);
        this.calls.push({ key: 'result:' + row.match, act: row.winner === null ? 'whistle' : 'winner', at, facing, until: now + 20_000, hold: HOLD.winner });
      }
    }
    for (const id of this.seen.keys()) if (!rows.some(row => row.match === id)) this.seen.delete(id);
    this.first = false;
  }
  /** Somebody stands too close to a player of a running match. */
  private intruder({ rows, players, now }: RefereeView): Call | undefined {
    if (now - this.stoppedAt < STOP_PAUSE_MS || this.calls.some(call => call.act === 'stop')) return;
    for (const row of rows) {
      const table = row.status === 'playing' && gameTable(row.id); if (!table) continue;
      const seats = [tableSeat(table, 0), tableSeat(table, 1)];
      const person = players.find(p => !tableOfSeat(p.seat) && seats.some(seat => Math.hypot(p.x - seat.x, p.y - seat.y) < INTRUDER));
      if (!person) continue;
      const side = [52, -52].find(dx => walkable(person.x + dx, person.y + 4, this.obstacles)); if (!side) continue;
      this.stoppedAt = now;
      return { key: 'stop:' + person.id + now, act: 'stop', at: { x: person.x + side, y: person.y + 4 }, facing: side > 0 ? 'left' : 'right', until: now + 12_000, hold: HOLD.stop };
    }
  }
  private round({ rows, late, now }: RefereeView): Job {
    const watch = (table: GameTable, act: RefereeAct): Job => ({ key: act + ':' + table.id, act, at: watchSpot(table), facing: act === 'clock' ? 'down' : 'left' });
    const pick = <T>(list: readonly T[]) => list[Math.floor(now / ROUND_MS) % list.length];
    const hurry = pick([...rows.filter(row => row.status === 'arriving' && row.until - now < HURRY_ARRIVAL_MS).map(row => row.id), ...late.filter(id => rows.some(row => row.id === id && row.status === 'playing'))]), table = hurry && gameTable(hurry);
    if (table) return watch(table, 'clock');
    const playing = pick(rows.filter(row => row.status === 'playing')), board = playing && gameTable(playing.id);
    return board ? watch(board, 'watch') : { ...watch(pick(GAME_TABLES)!, 'watch'), act: 'idle' };
  }
  private go(job: Job) {
    if (this.job?.key === job.key) return;
    this.job = job; this.arrivedAt = 0;
    const found = findPath(this.at, job.at, this.obstacles);
    // Without a way, or with reduced motion, she simply is there.
    if (this.reduced() || !found.length) { this.at = { ...job.at }; this.path = []; } else this.path = found;
  }
  update(delta: number, view: RefereeView) {
    this.listen(view);
    const stop = this.intruder(view); if (stop) this.calls.push(stop);
    const { now } = view, call = this.calls[0];
    if (call && (this.job?.key === call.key && this.arrivedAt && now - this.arrivedAt >= call.hold || this.job?.key !== call.key && now > call.until)) this.calls.shift();
    this.go(this.calls[0] ?? this.round(view));
    let left = (this.calls.length ? HURRY : WALK) * Math.min(delta, 100) / 1000;
    this.moving = this.path.length > 0;
    while (left > 0 && this.path.length) {
      const next = this.path[0]!, dx = next.x - this.at.x, dy = next.y - this.at.y, distance = Math.hypot(dx, dy);
      if (distance > .5) this.facing = Math.abs(dx) > Math.abs(dy) ? dx > 0 ? 'right' : 'left' : dy > 0 ? 'down' : 'up';
      if (distance <= left) { this.at = { ...next }; this.path.shift(); left -= distance; }
      else { this.at = { x: this.at.x + dx / distance * left, y: this.at.y + dy / distance * left }; left = 0; }
    }
    const job = this.job!;
    if (!this.path.length) { if (!this.arrivedAt) this.arrivedAt = now; this.facing = job.facing; }
    // She straightens up between two looks at the board.
    this.act = this.path.length ? 'idle' : job.act === 'watch' && (now - this.arrivedAt) % 7000 > 5000 ? 'idle' : job.act;
    if (this.painted) this.sprite.setFrame(npcFrame('judge', this.moving ? 'walk' : this.act, this.facing, now));
    this.sprite.setPosition(this.at.x, this.at.y).setDepth(this.at.y); this.shadow.setPosition(this.at.x, this.at.y - 1);
  }
  getState() { return { ...this.at, facing: this.facing, act: this.act, moving: this.moving, job: this.job?.key ?? '', painted: this.painted }; }
}
