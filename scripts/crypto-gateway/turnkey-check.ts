// Check of the Turnkey payout signer, run by the owner by hand, never in production (NODE_ENV=production is refused):
//   CHAIN_GATEWAY_CONFIG_FILE=<network settings> TURNKEY_API_KEY_FILE=<API key file> node --import tsx scripts/crypto-gateway/turnkey-check.ts [chain id]
// Reads the turnkey block of the network settings and the API key file with the same code as the payment service, asks Turnkey whoami
// and signs one probe transaction that can never be mined (nonce 2^63-1, zero fees, a transfer of nothing to itself), checked like a
// payout signature. With payout networks in Safe mode (payout.safe) on that chain id it also signs the module's pay call with zero arguments
// and the module's pause() (the emergency pause of the payout key) for each module, at the same nonce and fees, as the payment service's
// weekly check does. On TRON the three are calls of the vault (pay, pause, skip) that ended long ago. Nothing is sent to any chain. Every probe signature counts in the monthly signatures of Turnkey's plan (3 for one
// module; the free plan has 25). The chain id is the first payout network of the settings, or the argument
// (Base and test chain ids only). Prints only facts that are not secret: organization, user, signing address, chain id, the Safe modules
// probed, ok or a fixed code.
import { readFileSync } from 'node:fs';
import { checksumAddress } from '../../server/chain-gateway/address';
import { showAddress } from '../../server/chain-gateway/family';
import { MAINNET_TOKENS, networkOfChain, TEST_CHAIN_IDS, turnkeySettings } from '../../server/chain-gateway/config';
import { SignerFault, SignerUnavailable } from '../../server/chain-gateway/signer';
import { isTronChain, readTronAddress, SUN } from '../../server/chain-gateway/tron';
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

// Where payouts may run (config.ts): test chain ids and the production networks of the cashier.
const payable = (chainId: number) => TEST_CHAIN_IDS.has(chainId) || networkOfChain(chainId) !== undefined;
// The probe's chain: the argument, or the first payout network of the settings, preferring the signing wallet's (the
// treasury itself, or in Safe mode a network whose payout key it is).
type PayoutNetwork = { chainId?: unknown; treasury?: unknown; payout?: { treasury?: unknown; maxEnergySun?: unknown; safe?: { module?: unknown } } };
const payoutNetworks = (Array.isArray(file!.networks) ? file!.networks : [])
  .map(n => n as PayoutNetwork)
  .filter(n => n && typeof n.chainId === 'number' && payable(n.chainId) && n.payout && typeof n.payout === 'object');
const vault = (n: PayoutNetwork) => isTronChain(n.chainId as number);
const own = (n: PayoutNetwork) => Number(vault(n) || !!n.payout!.safe || String(n.payout!.treasury).toLowerCase() === settings!.signWith);
const payoutChains = [...payoutNetworks].sort((a, b) => own(b) - own(a)).map(n => n.chainId as number);
const chainId = args.length ? Number(args[0]) : payoutChains[0];
if (chainId === undefined) fail('No payout network in the settings: give the chain id.', 2);
if (!payable(chainId!)) fail(`Turnkey payouts are allowed on ${Object.entries(MAINNET_TOKENS).map(([id, coin]) => `${id} (${coin.chainId})`).join(', ')} and on test chain ids ${[...TEST_CHAIN_IDS].join(', ')} only.`, 2);
// The Safe payout modules of that chain id, checked as addresses; config.ts checks the rest of the block when the payment service starts.
const modules = [...new Set(payoutNetworks.filter(n => n.chainId === chainId && (vault(n) || n.payout!.safe)).map(n => {
  // On TRON the vault of the network is its payout module.
  if (vault(n)) {
    const text = String(n.treasury), address = /^0x[0-9a-fA-F]{40}$/.test(text) ? text.toLowerCase() : readTronAddress(text);
    return address ?? fail('Invalid treasury of the TRON network in the settings.', 2);
  }
  const module = n.payout!.safe!.module;
  if (typeof module !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(module)) fail('Invalid payout.safe.module in the settings.', 2);
  return String(module).toLowerCase();
}))];
// The highest price of energy of the TRON network: the policy limits the fee, so the check asks for the dearest payment the service may send.
const ceilings = new Map<number, bigint>();
if (isTronChain(chainId!)) {
  const prices = payoutNetworks.filter(n => n.chainId === chainId).map(n => String(n.payout!.maxEnergySun));
  if (!prices.length) fail('The settings have no payouts on this TRON network: without its vault there is nothing to check.', 2);
  if (!prices.every(price => /^[1-9][0-9]{0,3}$/.test(price))) fail('Invalid payout.maxEnergySun in the settings.', 2);
  ceilings.set(chainId!, prices.map(price => BigInt(price) * SUN).reduce((a, b) => a > b ? a : b));
}

try {
  const signer = loadTurnkeyPayoutSigner(keyPath!, settings!, { ceilings });
  const names = await (modules.length ? signer.probe(chainId!, modules) : signer.probe(chainId!));
  console.log(`Organization: ${names.organizationName}`);
  console.log(`User: ${names.userName}`);
  console.log(`Signing address: ${showAddress(networkOfChain(chainId!) ?? '', signer.address)}`);
  console.log(`Chain id: ${chainId}`);
  for (const module of modules) console.log(`Safe payout module probed (pay and pause): ${showAddress(networkOfChain(chainId!) ?? '', module)}`);
  console.log('Probe signature: ok');
} catch (error) {
  // The signer's and the key reader's texts are fixed and name neither the path nor the key.
  console.log(`Signing address: ${checksumAddress(settings!.signWith)}`);
  console.log(`Chain id: ${chainId}`);
  fail(error instanceof SignerFault && error.refusal ? 'Turnkey refused: ' + error.refusal
    : error instanceof SignerUnavailable ? 'Turnkey unavailable: ' + error.outage
      : error instanceof Error && /^(Invalid TURNKEY_API_KEY_FILE$|TURNKEY_API_KEY_FILE )/.test(error.message) ? error.message : 'Turnkey check failed.');
}
