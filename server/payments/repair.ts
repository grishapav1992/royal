import { Worker } from 'node:worker_threads';
import pg from 'pg';
import { databaseConfig, identifier, type PostgresDatabase } from '../database';
import type { ChainDepositStore } from '../chain-gateway/deposits';
import type { ServicePulse } from './pulse';

// The payment service that hangs ends itself, and Docker starts it again (restart: unless-stopped): a container that only looks unhealthy is
// never restarted. It may end between any two of its steps: everything is saved before it is sent, so nothing is sent twice and nothing is
// forgotten (server-tests/chain-gateway/restart-points.test.ts kills it at each of them).

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export interface RepairTimes {
  /**
   * A loop that finished no step for this long does not work: its step never ends, or every one fails, as when all connections to the
   * database are lost to steps that hang. Twice PULSE_SILENCE_MS: slow providers may keep an honest step busy for many minutes.
   */
  silenceMs: number;
  /** How often it looks; a loop must hang at two looks in a row, so one that only waited for the database gets a minute to go on. */
  checkMs: number;
  /** The whole program stands still for this long: not one timer of it runs. */
  blockedMs: number;
  /** After SERVICE_REPAIRS bad ends within a day it ends itself no sooner than this after the last one: a restart that does not help costs signatures of Turnkey. */
  restMs: number;
  /** How long its own connection to the database and the last alerts may take. */
  answerMs: number;
}
export const REPAIR_TIMES: RepairTimes = { silenceMs: 30 * MINUTE, checkMs: MINUTE, blockedMs: 2 * MINUTE, restMs: 6 * HOUR, answerMs: 10 * SECOND };
export const SERVICE_REPAIRS = 3;
const KEEP_MS = 30 * DAY;
/** The tests of the whole program run faster, though not faster than its loops; nowhere else can the times be changed. */
export function repairTimes(env: NodeJS.ProcessEnv = process.env): RepairTimes {
  const faster = env.NODE_ENV === 'test' ? Number(env.PAYMENTS_TEST_REPAIR_FASTER ?? 1) : 1;
  return faster === 1 ? REPAIR_TIMES : { ...REPAIR_TIMES, silenceMs: REPAIR_TIMES.silenceMs / faster, checkMs: Math.max(REPAIR_TIMES.checkMs / faster, 1.5 * SECOND), blockedMs: Math.max(REPAIR_TIMES.blockedMs / faster, 3 * SECOND) };
}

/** Resolves when `work` ends, however it ends, or after `ms`. */
const within = (work: Promise<unknown>, ms: number) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms), done = () => { clearTimeout(timer); resolve(); };
  work.then(done, done);
});

/** The starts and ends of the service, kept in the database: how often it ended badly is known to the next start, and the owner hears of it there. */
export class ServiceLives {
  private id: number | null = null;
  /** Before this time the service does not end itself. */
  mayEndAt = Infinity;
  constructor(private db: PostgresDatabase, private record: ChainDepositStore['recordAlert'], private times: RepairTimes = REPAIR_TIMES, private now = Date.now,
    private config: pg.ClientConfig = databaseConfig()) {}

  /** Once, at the start. A life that has no end by now was lost: killed for a blocked thread or for its memory, or the server went down. */
  async begin() {
    await this.db.transaction(async () => {
      const now = this.now();
      await this.db.prepare("UPDATE chain_service_lives SET ended_at=?,ending='lost' WHERE ended_at IS NULL").run(now);
      await this.db.prepare('DELETE FROM chain_service_lives WHERE ended_at<?').run(now - KEEP_MS);
      const last = await this.db.prepare('SELECT ending,parts,ended_at FROM chain_service_lives ORDER BY id DESC LIMIT 1').get();
      const bad = (await this.db.prepare("SELECT count(*) AS n,max(ended_at) AS at FROM chain_service_lives WHERE ending<>'stop' AND ended_at>?").get(now - DAY))!;
      const times = Number(bad.n), often = times >= SERVICE_REPAIRS;
      if (last && last.ending !== 'stop') {
        await this.record({ network: '', code: often ? 'service-failing' : 'service-restarted', params: { ending: String(last.ending), parts: String(last.parts ?? ''), times } },
          `The payment service started again after it ${last.ending === 'repair' ? `hung (${last.parts})` : 'was lost'}; ${times} times within a day`);
      }
      this.id = Number((await this.db.prepare('INSERT INTO chain_service_lives(started_at) VALUES (?) RETURNING id').get(now))!.id);
      this.mayEndAt = often ? Number(bad.at) + this.times.restMs : now;
    });
  }

  /** Through a connection of its own: those of the service may be what hangs. Rejects when the database does not answer it either. */
  async end(ending: 'stop' | 'repair', parts: string[] = []) {
    if (this.id === null) throw new Error('The start of the payment service was not recorded');
    const client = new pg.Client({ ...this.config, connectionTimeoutMillis: this.times.answerMs / 2, query_timeout: this.times.answerMs / 2 });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query(`UPDATE ${identifier(this.db.schema)}.chain_service_lives SET ended_at=$1,ending=$2,parts=$3 WHERE id=$4 AND ended_at IS NULL`,
        [this.now(), ending, parts.length ? parts.join(',') : null, this.id]);
    } finally { void client.end().catch(() => {}); }
  }
}

/** Ends the service when one of its loops hangs, unless the database is what does not answer: a restart does not bring that back. */
export class ServiceRepair {
  private suspects: string[] = [];
  private looking = false;
  constructor(private pulse: Pick<ServicePulse, 'silent' | 'why'>, private lives: Pick<ServiceLives, 'end' | 'mayEndAt'>, private flush: () => Promise<unknown>, private exit: () => void,
    private times: RepairTimes = REPAIR_TIMES, private now = Date.now, private log: (line: string) => void = line => console.error(line)) {}

  async check() {
    const silent = this.pulse.silent(this.times.silenceMs), hung = silent.filter(part => this.suspects.includes(part));
    this.suspects = silent;
    if (!hung.length || this.now() < this.lives.mayEndAt) return;
    const parts = hung.map(part => `${part}: ${this.pulse.why(part)}`).join('; ');
    try { await this.lives.end('repair', hung); } catch {
      // Its loops wait for the same database: once it is back they get a minute again to go on by themselves.
      this.suspects = [];
      this.log(`The payment service hangs (${parts}), and the database does not answer: a restart would not help`);
      return;
    }
    this.log(`The payment service hangs (${parts}): it ends now and starts again`);
    // What the owner has to know and is still in memory; the journal itself may be what hangs.
    await within(this.flush(), this.times.answerMs / 2);
    this.exit();
  }
  start() {
    const timer = setInterval(() => {
      if (this.looking) return;
      this.looking = true;
      void this.check().catch(() => {}).finally(() => { this.looking = false; });
    }, this.times.checkMs);
    return () => clearInterval(timer);
  }
}

// Runs beside the program, in a thread of its own. It counts its own turns, not the time: when the whole server stood still, both threads did.
const WATCH = `
const { workerData: { beat, from, everyMs, turns } } = require('node:worker_threads');
let last = Atomics.load(beat, 0), same = 0;
setInterval(() => {
  const now = Atomics.load(beat, 0);
  if (now !== last) { last = now; same = 0; return; }
  if (++same < turns || Date.now() < from) return;
  require('node:fs').writeSync(2, 'The payment service stands still: it is ended now and starts again\\n');
  process.kill(process.pid, 'SIGKILL');
}, everyMs);`;
/** Ends the program when nothing in it runs any more, not even the check above; before `from` it only looks. */
export function watchThread(from: number, times: RepairTimes = REPAIR_TIMES) {
  const beat = new Int32Array(new SharedArrayBuffer(4)), turns = 24, everyMs = times.blockedMs / turns;
  const timer = setInterval(() => { Atomics.add(beat, 0, 1); }, everyMs / 2);
  const worker = new Worker(WATCH, { eval: true, workerData: { beat, from, everyMs, turns } });
  worker.on('error', () => console.error('Nothing watches whether the payment service stands still'));
  worker.unref();
  return () => { clearInterval(timer); void worker.terminate(); };
}

/**
 * Everything above, from the moment the start of the service is recorded: without the record nothing would keep it from ending itself for ever.
 * A record that fails is tried again; one that hangs is a start that hangs, and `late` ends it. Returns what tells the stop.
 */
export function guardService(lives: ServiceLives, repair: ServiceRepair, late: NodeJS.Timeout, times: RepairTimes = REPAIR_TIMES) {
  let over = false, again: NodeJS.Timeout | undefined, stops: (() => void)[] = [], begun: Promise<void>;
  const begin = () => {
    begun = lives.begin().then(() => {
      clearTimeout(late);
      if (!over) stops = [repair.start(), watchThread(lives.mayEndAt, times)];
    }, error => {
      console.error('The start of the payment service was not recorded, it is tried again: ' + (error as Error).message);
      if (over) return;
      late.refresh(); again = setTimeout(begin, times.checkMs);
    });
  };
  begin();
  return async () => {
    over = true; clearTimeout(late); clearTimeout(again);
    for (const stop of stops) stop();
    await begun; await lives.end('stop').catch(() => {});
  };
}
