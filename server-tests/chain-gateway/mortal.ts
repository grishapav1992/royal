import type { Socket } from 'node:net';
import type { PoolClient } from 'pg';
import { databaseConfig, PostgresDatabase } from '../../server/database';
import { TRON_SEND } from '../../server/chain-gateway/tron-rpc';

// One life of the payment service that can end at any point, as a killed process ends: what is saved, sent or signed up to then stays, open
// transactions of the database are gone, and not one line of the service runs after it. Not a test file itself.

/** Asked before and after everything the service does to the world: a saved write, a sent transaction or event, a signature. True: it dies there. */
export type Doom = (point: string, moment: 'before' | 'after') => boolean;
const WRITE = /^\s*(?:INSERT|UPDATE|DELETE)\b|^\s*WITH\b[\s\S]*\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i;
const never = new Promise<never>(() => {});

export class Life {
  dead = false;
  readonly db: PostgresDatabase;
  /** Resolves when this life ends. */
  readonly death: Promise<void>;
  private end!: () => void;
  private clients = new Set<PoolClient & { processID?: number; connection?: { stream: Socket } }>();
  private sockets = new Set<Socket>();

  /** `where` names the network an id belongs to, so the same line of the service is a point of its own on every network. */
  constructor(private world: PostgresDatabase, private doom: Doom, private where: (value: unknown) => string | undefined) {
    this.death = new Promise(resolve => { this.end = resolve; });
    // As many connections as the service has on the server.
    this.db = new PostgresDatabase(world.schema, { existingSchema: true, config: { ...databaseConfig(), max: 4 } });
    const pool = this.db.pool, connect = pool.connect.bind(pool) as () => Promise<PoolClient>;
    pool.on('connect', client => this.adopt(client));
    pool.connect = (() => this.alive(connect)) as typeof pool.connect;
    pool.query = (async (text: string, values?: unknown[]) => {
      const client = await pool.connect();
      try { return await client.query(text, values); } finally { client.release(); }
    }) as typeof pool.query;
  }

  private adopt(client: Life['clients'] extends Set<infer C> ? C : never) {
    this.clients.add(client);
    client.on('error', () => {});
    if (this.dead) client.connection?.stream.destroy();
    const query = client.query.bind(client) as (text: unknown, values?: unknown[], done?: unknown) => Promise<unknown>;
    let writes: string[] | null = null;
    client.query = ((text: string, values?: unknown[], done?: unknown) => {
      // The pool's own first look at the schema.
      if (done) return query(text, values, done);
      const run = () => query(text, values);
      if (/^\s*BEGIN\b/i.test(text)) { writes = []; return this.alive(run); }
      if (/^\s*ROLLBACK\b/i.test(text)) { writes = null; return this.alive(run); }
      if (/^\s*COMMIT\b/i.test(text)) {
        const made = writes ?? [];
        writes = null;
        return made.length ? this.effect('save ' + [...new Set(made)].join(' + '), run) : this.alive(run);
      }
      if (!WRITE.test(text)) return this.alive(run);
      const network = values?.map(this.where).find(Boolean), name = text.trim().replace(/\s+/g, ' ').slice(0, 72) + (network ? ` [${network}]` : '');
      if (!writes) return this.effect('save ' + name, run);
      writes.push(name);
      return this.alive(run);
    }) as typeof client.query;
  }

  /** The answer, unless the service is dead by then: its code waits for it for ever. */
  async alive<T>(run: () => Promise<T>): Promise<T> {
    if (this.dead) return never;
    try { const value = await run(); return this.dead ? never : value; } catch (error) { if (this.dead) return never; throw error; }
  }
  async effect<T>(point: string, run: () => Promise<T>): Promise<T> {
    if (this.dead) return never;
    if (this.doom(point, 'before')) { this.die(); return never; }
    const value = await this.alive(run);
    if (this.doom(point, 'after')) { this.die(); return never; }
    return value;
  }
  /** Requests of the service to the nodes and to the game server. */
  fetch(inner: typeof fetch, network?: string): typeof fetch {
    return (url, init) => {
      const run = () => inner(url, init), body = String(init?.body ?? '');
      if (!network) return this.effect('tell the game server ' + (JSON.parse(body) as { type?: string }).type, run);
      return String(url).endsWith(TRON_SEND) || body.includes('eth_sendRawTransaction') ? this.effect(`send [${network}]`, run) : this.alive(run);
    };
  }
  /** A key of the service: a signature made and lost with the life is a point too. */
  key<T extends { sign(digest: Uint8Array): unknown }>(signer: T, name: string): T {
    return { ...signer, sign: (digest: Uint8Array) => {
      const signature = this.dead ? null : signer.sign(digest);
      if (!this.dead && this.doom('sign by ' + name, 'after')) this.die();
      // A signer that answers at once cannot be left waiting; whatever follows its error meets the dead database.
      if (this.dead) throw new Error('The service is dead');
      return signature;
    } };
  }
  serves(socket: Socket) { if (this.dead) socket.destroy(); else this.sockets.add(socket); }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.end();
    for (const client of this.clients) client.connection?.stream.destroy();
    for (const socket of this.sockets) socket.destroy();
  }
  /** The database has noticed the death: nothing of this life can still be saved. */
  async gone() {
    const pids = [...this.clients].map(client => client.processID).filter((pid): pid is number => typeof pid === 'number');
    await this.world.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = ANY($1::int[])', [pids]);
    while ((await this.world.pool.query('SELECT 1 FROM pg_stat_activity WHERE pid = ANY($1::int[])', [pids])).rowCount) await new Promise(resolve => setTimeout(resolve, 2));
  }
}
