// The own signing server of payouts, a process and a host of its own (docs/crypto-gateway.md, «Запасной сервер подписи»):
//   node payout-signer.js                      runs the server
//   node payout-signer.js new-key <path>       creates the payout key here, on this host (owner-only file, 0400), and prints its address
//   node payout-signer.js new-secret <path>    creates the secret shared with the payment service (owner-only file, 0400)
//   node payout-signer.js address <path>       prints the address of an existing key file
// The key never leaves this host and needs no copy: when it is lost, the owner names another payer in the Safe (setPayer).
import { readFileSync } from 'node:fs';
import { checksumAddress } from '../chain-gateway/address';
import { loadPayoutKey } from '../chain-gateway/signer';
import { listenHost } from '../listenHost';
import { createSigningApp } from './app';
import { createKeyFile, insideCheckout } from './key-file';
import { ledgerFile, SigningLedger } from './ledger';
import { signingNetworks } from './policy';
import { loadSigningSecret } from './wire';

function command(name: string, path: string) {
  if (name !== 'address' && insideCheckout(path)) throw new Error('Keep the file outside every Git checkout, in a directory that exists; nothing was written.');
  if (name !== 'address') createKeyFile(path);
  console.log(name === 'new-secret' ? 'The secret is written. Give the same file to the payment service.' : checksumAddress(loadPayoutKey(path).address));
}

function run(env: NodeJS.ProcessEnv) {
  // Environment values show in docker inspect; the key and the secret come from files only.
  for (const name of ['PAYOUT_SIGNER_KEY', 'PAYOUT_SIGNER_SECRET']) if (env[name] !== undefined) throw new Error(`Use ${name}_FILE`);
  for (const name of ['PAYOUT_SIGNER_KEY_FILE', 'PAYOUT_SIGNER_SECRET_FILE', 'PAYOUT_SIGNER_CONFIG_FILE', 'PAYOUT_SIGNER_LEDGER_FILE']) if (!env[name]) throw new Error(name + ' is required');
  let settings: unknown;
  try { settings = JSON.parse(readFileSync(env.PAYOUT_SIGNER_CONFIG_FILE!, 'utf8')); } catch { throw new Error('PAYOUT_SIGNER_CONFIG_FILE cannot be read as JSON'); }
  const networks = signingNetworks(settings), signer = loadPayoutKey(env.PAYOUT_SIGNER_KEY_FILE!), secret = loadSigningSecret(env.PAYOUT_SIGNER_SECRET_FILE!);
  const port = Number(env.PORT ?? 2590);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid payout signer port');
  const ledger = new SigningLedger(signer.address, ledgerFile(env.PAYOUT_SIGNER_LEDGER_FILE!));
  const server = createSigningApp({ networks, signer, secret, ledger });
  server.listen(port, listenHost(env), () => console.log(`Payout signer ${checksumAddress(signer.address)} signs on chain ids ${[...networks.keys()].join(', ')}`));
  const stop = () => { server.close(); server.closeIdleConnections(); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}

const args = process.argv.slice(2);
try {
  if (!args.length) run(process.env);
  else if (args.length === 2 && ['new-key', 'new-secret', 'address'].includes(args[0])) command(args[0], args[1]);
  else throw new Error('Use: payout-signer.js | payout-signer.js new-key <path> | new-secret <path> | address <path>');
} catch (error) {
  // Every text above is fixed; a system error would name a path.
  const code = (error as NodeJS.ErrnoException).code;
  console.error(code === 'EEXIST' ? 'The file already exists; nothing was written.' : code ? 'Payout signer failed: ' + code : (error as Error).message);
  process.exitCode = 1;
}
