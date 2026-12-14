import type { PostgresDatabase } from './database';
import type { DemoWallet } from '../src/shared/demoWallet';

// The version-pinned wallet still constructs this dependency during schema setup.
// There are no tables to open, timers, endpoints or stake operations.
export class FlagToteStore {
  constructor(_db: PostgresDatabase, _wallet: (id: string) => Promise<DemoWallet>, readonly ready: Promise<void>, _now?: () => number) {}
}
