import { identifier, type PostgresDatabase } from '../database';

/** Tables that both balances have (server/demoWalletAmounts.ts and the games), and the transfers of the cash balance. */
const MONEY = /\b(?:demo_|virtual_pvp_|skin_purchases|flag_tote_|cash_transfers)/;
type Method = 'get' | 'all' | 'run' | 'iterate';

/**
 * The cash balance inside a transaction of the game database: the money tables of the cash schema, every other table of the game schema.
 * Matches, rewards and fines change both at once (a stake and its match, a win and the used spin), and two databases with a connection
 * each could keep one half after a crash. Here both halves are one transaction of one connection. The code of the test balance runs on it
 * as it is: it only names its tables.
 * The account lock of the cash balance is taken with that of the game database, always in this order, so a transaction of the cash
 * balance itself (server/cash/store.ts) must never wait for a lock of the game database.
 * direct: the database of the cash balance, for reads outside a transaction; without it (cash games switched off) there are none.
 */
export function cashView(game: PostgresDatabase, schema: string, direct?: PostgresDatabase): PostgresDatabase {
  const both = `SET LOCAL search_path TO ${identifier(schema)},${identifier(game.schema)},public`;
  const back = `SET LOCAL search_path TO ${identifier(game.schema)},public`;
  /** The three statements are queued at once, so nothing else of the transaction runs between them; all are over before the answer. */
  const inside = async <T>(run: () => Promise<T>): Promise<T> => {
    const [before, result, after] = await Promise.allSettled([game.prepare(both).run(), run(), game.prepare(back).run()]);
    if (result.status === 'rejected') throw result.reason;
    for (const step of [before, after]) if (step.status === 'rejected') throw step.reason;
    return result.value;
  };
  const outside = () => {
    if (!direct) throw new Error('The cash balance is read in a transaction only while the cash games are switched off');
    return direct;
  };
  const lock = (key: string) => game.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(schema + ':key:' + key);
  const view = {
    schema, ready: direct ? Promise.all([game.ready, direct.ready]).then(() => {}) : game.ready,
    get inTransaction() { return game.inTransaction; },
    prepare(sql: string) {
      if (!MONEY.test(sql)) return game.prepare(sql);
      const call = (method: Method) => (...values: unknown[]) => game.inTransaction
        ? inside(() => (game.prepare(sql)[method] as (...values: unknown[]) => Promise<unknown>)(...values))
        : (outside().prepare(sql)[method] as (...values: unknown[]) => Promise<unknown>)(...values);
      return { get: call('get'), all: call('all'), run: call('run'), iterate: call('iterate') };
    },
    async exec(sql: string) {
      if (!MONEY.test(sql)) return game.exec(sql);
      return game.inTransaction ? inside(() => game.exec(sql)) : outside().exec(sql);
    },
    /** Without a key of its own a new transaction must not take the lock of the whole game database, as the database itself would. */
    transaction<T>(callback: () => Promise<T>, options: { readOnly?: boolean; lockKey?: string } = {}): Promise<T> {
      const key = options.lockKey;
      return game.transaction(async () => {
        if (key?.startsWith('account:') && !options.readOnly) await lock(key);
        return callback();
      }, key === undefined && !game.inTransaction ? { ...options, lockKey: 'cash-balance' } : options);
    },
  };
  return view as unknown as PostgresDatabase;
}
