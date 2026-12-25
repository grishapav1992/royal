// Gas payer key of crypto gateway sweeps. Run by the owner on their own computer, never in a service image:
//   node --import tsx scripts/crypto-gateway/gas-key.ts new <path>       creates the key file (owner-only, 0400) and prints its address
//   node --import tsx scripts/crypto-gateway/gas-key.ts address <path>   prints the address of an existing key file
//   node --import tsx scripts/crypto-gateway/gas-key.ts tron <path>      prints the same address as TRON writes it
// Keep the file outside every Git checkout. Only the address is printed; it goes to gasPayer in the network settings.
import { checksumAddress } from '../../server/chain-gateway/address';
import { gasKeyFileAddress } from '../../server/chain-gateway/signer';
import { tronAddress } from '../../server/chain-gateway/tron';
import { createKeyFile, insideCheckout } from '../../server/payout-signer/key-file';

const [command, path] = process.argv.slice(2);
if (process.argv.length !== 4 || !path || !['new', 'address', 'tron'].includes(command)) {
  console.error('Use: gas-key.ts new <path> | gas-key.ts address <path> | gas-key.ts tron <path>');
  process.exit(2);
}
if (command === 'new' && insideCheckout(path)) {
  console.error('Keep the key file outside every Git checkout, in a directory that exists; nothing was written.');
  process.exit(2);
}
try {
  if (command === 'new') createKeyFile(path);
  console.log((command === 'tron' ? tronAddress : checksumAddress)(gasKeyFileAddress(path)));
} catch (error) {
  // The key reader's texts are fixed and name neither the path nor the key.
  console.error(error instanceof Error && /^(Invalid CHAIN_GATEWAY_GAS_KEY_FILE$|CHAIN_GATEWAY_GAS_KEY_FILE )/.test(error.message) ? error.message
    : (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'The key file already exists; nothing was written.' : 'Gas key command failed.');
  process.exit(1);
}
