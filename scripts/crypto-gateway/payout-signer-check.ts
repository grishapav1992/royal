// Check of the own signing server from the payment service's side, run by the owner by hand before and after a switch to it, never in
// production (NODE_ENV=production is refused):
//   CHAIN_GATEWAY_CONFIG_FILE=<network settings> PAYOUT_SIGNER_SECRET_FILE=<shared secret file> node --import tsx scripts/crypto-gateway/payout-signer-check.ts
// Reads the settings and the secret with the same code as the payment service and makes its daily check on every chain id with a payout
// network in Safe mode: the address of the key on the server, its price ceiling, and probe signatures of pay, pause and a transfer to itself
// that can never be mined (nonce 2^63-1, zero fees; on TRON calls of the vault that ended long ago), which its allowance of 24 hours does not count. Nothing is sent to any chain, and the
// payer of the module is not read: only the payment service's card shows it. Prints facts that are not secret: the signing address, chain
// ids, modules, what is used of the allowance, ok or a fixed code.
import { readFileSync } from 'node:fs';
import { checksumAddress } from '../../server/chain-gateway/address';
import { showAddress } from '../../server/chain-gateway/family';
import { chainGatewayConfig, networkOfChain, type ChainGatewayConfig } from '../../server/chain-gateway/config';
import { SignerFault, SignerUnavailable } from '../../server/chain-gateway/signer';
import { loadSigningServerSigner } from '../../server/chain-gateway/signing-server';

const fail = (text: string, code = 1): never => {
  console.error(text);
  process.exit(code);
};

if (process.env.NODE_ENV === 'production') fail('The check of the signing server is not run in production.', 2);
if (process.argv.length > 2) fail('Use: payout-signer-check.ts', 2);
const settingsPath = process.env.CHAIN_GATEWAY_CONFIG_FILE, secretPath = process.env.PAYOUT_SIGNER_SECRET_FILE;
if (!settingsPath || !secretPath) fail('Set CHAIN_GATEWAY_CONFIG_FILE and PAYOUT_SIGNER_SECRET_FILE.', 2);
if (process.env.PAYOUT_SIGNER_SECRET !== undefined) fail('Use PAYOUT_SIGNER_SECRET_FILE.', 2);

let text = '', ids: string[] = [];
try {
  text = readFileSync(settingsPath!, 'utf8');
  ids = (JSON.parse(text) as { networks: { id: unknown }[] }).networks.map(n => String(n.id));
} catch { fail('CHAIN_GATEWAY_CONFIG_FILE cannot be read as JSON with networks.'); }
let config: ChainGatewayConfig;
try {
  // The whole file is checked as at the start of the payment service; the providers are not asked, so their addresses are placeholders.
  config = chainGatewayConfig({ CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: settingsPath,
    ...Object.fromEntries(ids.flatMap(id => ['PRIMARY', 'SECONDARY'].map(role =>
      [`CHAIN_GATEWAY_RPC_${id.toUpperCase().replaceAll('-', '_')}_${role}`, `https://${role.toLowerCase()}.invalid`]))) }, () => text);
} catch (error) { fail((error as Error).message); }
const settings = config!.signingServer;
if (!settings) fail('The network settings have no signingServer block.');
const networks = config!.networks.filter(n => n.payout?.enabled && n.payout.safe);
if (!networks.length) fail('The network settings have no payout network in Safe mode.');

console.log(`Signing address: ${checksumAddress(settings!.address)}`);
console.log(`payoutSigner: ${config!.payoutSigner}${config!.payoutSigner === 'server' ? '' : ' (the server is the reserve)'}`);
try {
  const signer = loadSigningServerSigner(secretPath!, settings!, { ceilings: new Map(networks.map(n => [n.chainId, n.payout!.maxFeeWei])) });
  for (const chainId of new Set(networks.map(n => n.chainId))) {
    const modules = [...new Set(networks.filter(n => n.chainId === chainId).map(n => n.payout!.safe!.module))];
    console.log(`Chain id ${chainId}, modules ${modules.map(module => showAddress(networkOfChain(chainId) ?? '', module)).join(', ')}`);
    await signer.probe(chainId, modules);
    const use = signer.dailyUse!(chainId)!;
    console.log(`Signed in 24 hours: ${use.transactions} of ${use.maxTransactions} transactions, at most ${use.feeWei} of ${use.maxFeeWei} wei of fees`);
  }
  console.log('Probe signatures: ok');
} catch (error) {
  // The texts of the signer and of the secret's reader are fixed and name neither the path nor the secret nor the server.
  fail(error instanceof SignerFault && error.refusal ? 'The signing server refused: ' + error.refusal
    : error instanceof SignerUnavailable ? 'The signing server is unavailable: ' + error.outage
      : error instanceof Error && /^(Invalid PAYOUT_SIGNER_SECRET_FILE$|PAYOUT_SIGNER_SECRET_FILE )/.test(error.message) ? error.message : 'The check of the signing server failed.');
}
