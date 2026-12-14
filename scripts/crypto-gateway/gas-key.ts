// Gas payer key of crypto gateway sweeps. Run by the owner on their own computer, never in a service image:
//   node --import tsx scripts/crypto-gateway/gas-key.ts new <path>       creates the key file (owner-only, 0400) and prints its address
//   node --import tsx scripts/crypto-gateway/gas-key.ts address <path>   prints the address of an existing key file
// Keep the file outside every Git checkout. Only the EIP-55 address is printed; it goes to gasPayer in the network settings.
import { closeSync, existsSync, openSync, realpathSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { checksumAddress } from '../../server/chain-gateway/address';
import { gasKeyFileAddress, randomGasKey } from '../../server/chain-gateway/signer';

const DIGITS = Buffer.from('0123456789abcdef');

/**
 * Whether a new file at `path` would land inside a Git checkout: its real directory (symlinks resolved, the letter case the disk keeps)
 * or any directory above it has a .git entry. A worktree has a .git file and a clone a .git directory, so this covers this checkout,
 * the main one, every other worktree and clone, a symlink into any of them and a path typed in another case.
 * A directory that cannot be resolved counts as inside: the key goes only into an existing directory known to be outside.
 */
function insideCheckout(path: string): boolean {
  let directory: string;
  try { directory = realpathSync.native(dirname(resolve(path))); } catch { return true; }
  for (;;) {
    if (existsSync(join(directory, '.git'))) return true;
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function createKeyFile(path: string) {
  // The hex text is built in a buffer, not a JavaScript string, so both copies of the key can be wiped.
  const key = randomGasKey(), text = Buffer.alloc(65);
  try {
    for (let i = 0; i < 32; i++) { text[2 * i] = DIGITS[key[i] >> 4]; text[2 * i + 1] = DIGITS[key[i] & 15]; }
    text[64] = 0x0a;
    const fd = openSync(path, 'wx', 0o400);
    try { writeSync(fd, text); } finally { closeSync(fd); }
  } finally {
    key.fill(0);
    text.fill(0);
  }
}

const [command, path] = process.argv.slice(2);
if (process.argv.length !== 4 || !path || !['new', 'address'].includes(command)) {
  console.error('Use: gas-key.ts new <path> | gas-key.ts address <path>');
  process.exit(2);
}
if (command === 'new' && insideCheckout(path)) {
  console.error('Keep the key file outside every Git checkout, in a directory that exists; nothing was written.');
  process.exit(2);
}
try {
  if (command === 'new') createKeyFile(path);
  console.log(checksumAddress(gasKeyFileAddress(path)));
} catch (error) {
  // The key reader's texts are fixed and name neither the path nor the key.
  console.error(error instanceof Error && /^(Invalid CHAIN_GATEWAY_GAS_KEY_FILE$|CHAIN_GATEWAY_GAS_KEY_FILE )/.test(error.message) ? error.message
    : (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'The key file already exists; nothing was written.' : 'Gas key command failed.');
  process.exit(1);
}
