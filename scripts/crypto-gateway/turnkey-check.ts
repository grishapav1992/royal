// Check of the Turnkey payout signer, run by the owner by hand, never in production (NODE_ENV=production is refused):
//   CHAIN_GATEWAY_CONFIG_FILE=<network settings> TURNKEY_API_KEY_FILE=<API key file> node --import tsx scripts/crypto-gateway/turnkey-check.ts [chain id]
// Reads the turnkey block of the network settings and the API key file with the same code as the payment service, asks Turnkey whoami
// and signs one probe transaction that can never be mined (nonce 2^63-1, zero fees, a transfer of nothing to itself), checked like a
// payout signature. Nothing is sent to any chain. The chain id is the first payout network of the settings on a test chain id, or the
// argument (test chain ids only). Prints only facts that are not secret: organization, user, signing address, chain id, ok or a fixed code.
import { readFileSync } from 'node:fs';
import { checksumAddress } from '../../server/chain-gateway/address';
import { TEST_CHAIN_IDS, turnkeySettings } from '../../server/chain-gateway/config';
import { SignerFault, SignerUnavailable } from '../../server/chain-gateway/signer';
import { loadTurnkeyPayoutSigner } from '../../server/chain-gateway/turnkey';

const fail = (text: string, code = 1): never => {
  console.error(text);
  process.exit(code);
};

if (process.env.NODE_ENV === 'production') fail('The Turnkey check is not run in production.', 2);
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && !/^[1-9][0-9]{0,9}$/.test(args[0]))) fail('Use: turnkey-check.ts [chain id]', 2);
const settingsPath = process.env.CHAIN_GATEWAY_CONFIG_FILE, keyPath = process.env.TURNKEY_API_KEY_FILE;
if (!settingsPath || !keyPath) fail('Set CHAIN_GATEWAY_CONFIG_FILE and TURNKEY_API_KEY_FILE.', 2);
if (process.env.TURNKEY_API_KEY !== undefined) fail('Use TURNKEY_API_KEY_FILE.', 2);

let file: { networks?: unknown; turnkey?: unknown };
try { file = JSON.parse(readFileSync(settingsPath!, 'utf8')); } catch { fail('CHAIN_GATEWAY_CONFIG_FILE cannot be read as JSON.'); }
let settings: ReturnType<typeof turnkeySettings>;
try { settings = turnkeySettings(file!.turnkey); } catch (error) {
  fail(file!.turnkey === undefined ? 'The network settings have no turnkey block.' : (error as Error).message);
}

// The probe's chain: the argument, or the first payout network of the settings on a test chain id, preferring the signing wallet's.
const payoutChains = (Array.isArray(file!.networks) ? file!.networks : [])
  .map(n => n as { chainId?: unknown; payout?: { treasury?: unknown } })
  .filter(n => n && typeof n.chainId === 'number' && TEST_CHAIN_IDS.has(n.chainId) && n.payout && typeof n.payout === 'object')
  .sort((a, b) => Number(String(b.payout!.treasury).toLowerCase() === settings!.signWith) - Number(String(a.payout!.treasury).toLowerCase() === settings!.signWith))
  .map(n => n.chainId as number);
const chainId = args.length ? Number(args[0]) : payoutChains[0];
if (chainId === undefined) fail('No payout network on a test chain id in the settings: give the chain id.', 2);
if (!TEST_CHAIN_IDS.has(chainId!)) fail('Turnkey payouts are allowed on test chain ids only: 84532, 11155111, 80002, 421614 and 97.', 2);

try {
  const signer = loadTurnkeyPayoutSigner(keyPath!, settings!);
  const names = await signer.probe(chainId!);
  console.log(`Organization: ${names.organizationName}`);
  console.log(`User: ${names.userName}`);
  console.log(`Signing address: ${checksumAddress(signer.address)}`);
  console.log(`Chain id: ${chainId}`);
  console.log('Probe signature: ok');
} catch (error) {
  // The signer's and the key reader's texts are fixed and name neither the path nor the key.
  console.log(`Signing address: ${checksumAddress(settings!.signWith)}`);
  console.log(`Chain id: ${chainId}`);
  fail(error instanceof SignerFault && error.refusal ? 'Turnkey refused: ' + error.refusal
    : error instanceof SignerUnavailable ? 'Turnkey unavailable: ' + error.outage
      : error instanceof Error && /^(Invalid TURNKEY_API_KEY_FILE$|TURNKEY_API_KEY_FILE )/.test(error.message) ? error.message : 'Turnkey check failed.');
}
