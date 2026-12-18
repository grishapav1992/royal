import { closeSync, existsSync, fsyncSync, linkSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { randomGasKey } from '../chain-gateway/signer';

// New key files: the gas payer of sweeps (scripts/crypto-gateway/gas-key.ts), the test Safe owner, the key of the own signing server and the
// secret it shares with the payment service (server/payout-signer/index.ts).

const DIGITS = Buffer.from('0123456789abcdef');
/**
 * A new key file in the format of the gateway's key file reader: 64 hex digits and a line break, owner-only (0400), never over an
 * existing file. The hex text is built in a buffer, not a JavaScript string, so both copies of the key can be wiped. The key is written
 * whole to a temporary owner-only file beside it and then linked to its name: a run cut off at any point leaves either no key file or a
 * complete one, never an empty one. `write` is the file write (tests replace it).
 */
export function createKeyFile(path: string, write: (fd: number, data: Buffer) => number = writeSync) {
  const key = randomGasKey(), text = Buffer.alloc(65), temporary = path + '.' + randomBytes(6).toString('hex') + '.tmp';
  try {
    for (let i = 0; i < 32; i++) { text[2 * i] = DIGITS[key[i] >> 4]; text[2 * i + 1] = DIGITS[key[i] & 15]; }
    text[64] = 0x0a;
    const fd = openSync(temporary, 'wx', 0o400);
    try {
      if (write(fd, text) !== text.length) throw new Error('Key file ' + path + ' was not written whole');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    // A link never replaces an existing name: an existing key stays as it is and this one is dropped.
    linkSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
    key.fill(0);
    text.fill(0);
  }
}

/**
 * Whether a new file at `path` would land inside a Git checkout: its real directory (symlinks resolved, the letter case the disk keeps)
 * or any directory above it has a .git entry. A worktree has a .git file and a clone a .git directory, so this covers this checkout,
 * the main one, every other worktree and clone, a symlink into any of them and a path typed in another case.
 * A directory that cannot be resolved counts as inside: the key goes only into an existing directory known to be outside.
 */
export function insideCheckout(path: string): boolean {
  let directory: string;
  try { directory = realpathSync.native(dirname(resolve(path))); } catch { return true; }
  for (;;) {
    if (existsSync(join(directory, '.git'))) return true;
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}
