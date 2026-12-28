import { readFileSync } from 'node:fs';
import { databaseConfig, PostgresDatabase } from '../database';
import { CryptoStore } from '../crypto/store';
import { PaymentOutbox } from './outbox';
import { validateServiceSecret } from './protocol';
import { chainGatewayAvailable, paymentGatewayConfig, type ChainGatewayConfig, type ChainNetwork, type ChainTurnkeySettings } from '../chain-gateway/config';
import { ChainDepositStore } from '../chain-gateway/deposits';
import { JsonRpcReader } from '../chain-gateway/rpc';
import { ChainProviders } from '../chain-gateway/providers';
import { loadGasSigner, loadSafeSenderKey, loadTreasurySigner, treasuryKeyFileAddress, type PayoutSigner } from '../chain-gateway/signer';
import { loadSigningServerSigner } from '../chain-gateway/signing-server';
import { loadTurnkeyPayoutSigner } from '../chain-gateway/turnkey';
import { JsonRpcSweepClient } from '../chain-gateway/sweep-rpc';
import { TronClient } from '../chain-gateway/tron-rpc';
import { isTron } from '../chain-gateway/family';
import { ChainSweeper } from '../chain-gateway/sweeps';
import { ChainPayouts } from '../chain-gateway/payouts';
import { ChainCasino } from '../chain-gateway/casino';
import { OwnerNotices } from '../chain-gateway/notices';
import { loadTelegramToken, TelegramMessenger, type OwnerMessenger } from '../chain-gateway/telegram';
import { loadMistTrackKey, MistTrackScorer, SanctionsList, type RiskScorer } from '../chain-gateway/payout-checks';
import { OfficialSanctions, SanctionsScreen } from '../chain-gateway/sanctions';

export function createPaymentRuntime(env: NodeJS.ProcessEnv = process.env, database?: PostgresDatabase) {
  const secret = (name: string) => env[name + '_FILE'] ? readFileSync(env[name + '_FILE']!, 'utf8').trim() : env[name] ?? '';
  const requestSecret = validateServiceSecret(secret('PAYMENTS_REQUEST_SECRET')), eventSecret = validateServiceSecret(secret('PAYMENTS_EVENT_SECRET'));
  const chainConfig = paymentGatewayConfig(env);
  const destination = env.PAYMENTS_GAME_EVENTS_URL ?? 'http://game:2567/internal/payments/events';
  const url = new URL(destination);
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || url.pathname !== '/internal/payments/events') throw new Error('Invalid game payment-event URL');
  // keepAlive: a connection whose other end is gone without a word fails within minutes instead of holding a step for ever.
  const db = database ?? new PostgresDatabase('royal_payments', { existingSchema: true, config: { ...databaseConfig(), keepAlive: true, keepAliveInitialDelayMillis: 30_000 } });
  const ready = db.exec('CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, destination, eventSecret, ready);
  const store = new CryptoStore(db, outbox.ready, undefined, change => outbox.record(change),
    chainConfig.enabled ? id => chainGatewayAvailable(chainConfig, id) : false);
  // The own gateway: deposit addresses and the transfer search. Its worker does nothing while CHAIN_GATEWAY_ENABLED is false,
  // but the store stays, so earlier deposits remain in the player's history.
  // The scanner, the sweeper and payouts ask the same provider places: what one of them learns about a provider holds for all.
  const providers = new ChainProviders(chainConfig);
  const chain = new ChainDepositStore(store, chainConfig, network => ({ primary: new JsonRpcReader(providers.place(network, 'primary')),
    secondary: new JsonRpcReader(providers.place(network, 'secondary')) }));
  chain.useProviders(providers);
  return { db, store, outbox, requestSecret, chain };
}

const sweepClients = (chain: ChainDepositStore) => (network: ChainNetwork) => {
  const client = (role: 'primary' | 'secondary') => {
    const source = chain.providers?.place(network, role) ?? (role === 'primary' ? network.primaryRpc : network.secondaryRpc);
    return isTron(network) ? new TronClient(source) : new JsonRpcSweepClient(source);
  };
  return { primary: client('primary'), secondary: client('secondary') };
};

/**
 * The sweeper of the own gateway, only for the payment service process (server/payments/index.ts): it alone reads the gas key.
 * createPaymentRuntime never calls it, so tools built on the runtime, such as scripts/crypto-reconcile.ts, never see the key.
 * Undefined while the gateway is off or no network has a sweep block.
 * The key file is required once some network has enabled: true. When it is given, it is read whenever a network has a sweep block,
 * enabled or not: enabled only gates new sweeps, and an open sweep is still repriced while new ones are switched off.
 */
export function createChainSweeper(chain: ChainDepositStore, db: PostgresDatabase, env: NodeJS.ProcessEnv = process.env,
  load: typeof loadGasSigner = loadGasSigner): ChainSweeper | undefined {
  // Environment values show in docker inspect; the key comes from a file only.
  if (env.CHAIN_GATEWAY_GAS_KEY !== undefined) throw new Error('Use CHAIN_GATEWAY_GAS_KEY_FILE');
  const config = chain.config;
  if (!config.enabled || !config.networks.some(n => n.sweep)) return undefined;
  const file = env.CHAIN_GATEWAY_GAS_KEY_FILE;
  if (config.networks.some(n => n.sweep?.enabled) && !file) throw new Error('CHAIN_GATEWAY_GAS_KEY_FILE is required when sweeping is enabled');
  const signer = file ? load(file, config.gasPayer!) : null;
  return new ChainSweeper(chain, db, config,
    sweepClients(chain), signer);
}

/**
 * MistTrack of the payment service process (server/payments/index.ts), shared by the deposit risk check and payouts. createPaymentRuntime
 * never calls it, so tools built on the runtime never see the key. The key comes from MISTTRACK_API_KEY_FILE only. It is required once
 * the gateway is on and a network checks deposits with MistTrack (depositRisk.mode misttrack, every production network): without it the
 * service does not start, so no deposit waits for a check that cannot run.
 */
export function createRiskScorer(config: ChainGatewayConfig, env: NodeJS.ProcessEnv = process.env, load: typeof loadMistTrackKey = loadMistTrackKey): RiskScorer | null {
  // Environment values show in docker inspect; the key comes from a file only.
  if (env.MISTTRACK_API_KEY !== undefined) throw new Error('Use MISTTRACK_API_KEY_FILE');
  const file = env.MISTTRACK_API_KEY_FILE;
  if (config.enabled && config.networks.some(n => n.depositRisk.mode === 'misttrack') && !file) {
    throw new Error('MISTTRACK_API_KEY_FILE is required when a network checks deposits with MistTrack (depositRisk.mode misttrack)');
  }
  return file ? new MistTrackScorer(load(file)) : null;
}

/**
 * Player payouts of the own gateway, only for the payment service process (server/payments/index.ts): it alone reads the casino wallet's
 * key, the MistTrack key and the sanctions list. createPaymentRuntime never calls it, so tools built on the runtime never see the keys.
 * Made whenever the gateway database exists, also while the gateway is off or no network has a payout block: open payouts stay reachable.
 * The key file signer is the test network signer: ChainPayouts refuses it on Base, where only a remote signer pays, from the Safe. Without the key file, or with the key of another wallet than a network's payout treasury,
 * payouts stay off on that network and the owner's report says why.
 */
export function createChainPayouts(chain: ChainDepositStore, wallet: CryptoStore, env: NodeJS.ProcessEnv = process.env,
  load: typeof loadTreasurySigner = loadTreasurySigner, address: (path: string) => string = treasuryKeyFileAddress, scorer?: RiskScorer | null,
  turnkey: (path: string, settings: ChainTurnkeySettings, options: { ceilings: ReadonlyMap<number, bigint> }) => PayoutSigner = loadTurnkeyPayoutSigner, official?: OfficialSanctions,
  server: typeof loadSigningServerSigner = loadSigningServerSigner): ChainPayouts {
  // Environment values show in docker inspect; keys come from files only.
  if (env.CHAIN_GATEWAY_TREASURY_KEY !== undefined) throw new Error('Use CHAIN_GATEWAY_TREASURY_KEY_FILE');
  if (env.MISTTRACK_API_KEY !== undefined) throw new Error('Use MISTTRACK_API_KEY_FILE');
  if (env.TURNKEY_API_KEY !== undefined) throw new Error('Use TURNKEY_API_KEY_FILE');
  if (env.PAYOUT_SIGNER_SECRET !== undefined) throw new Error('Use PAYOUT_SIGNER_SECRET_FILE');
  // The reserve exists so that no single host holds both keys: its key has no place here.
  if (env.PAYOUT_SIGNER_KEY !== undefined || env.PAYOUT_SIGNER_KEY_FILE !== undefined) throw new Error('PAYOUT_SIGNER_KEY_FILE belongs to the signing server only');
  const config = chain.config;
  // Payouts exist wherever the gateway database does: a payout block removed from the settings closes the network to new requests only,
  // its open payouts are still followed to their end and the player and the owner can still cancel, reject or mark them. That needs the
  // network itself in the settings and the gateway on: money returns only after a search of the payout's chain. Without the network
  // (or with the gateway off) the player is not offered a cancel, the owner's rejection says to put the network back, and the money
  // stays reserved (ChainPayouts.payoutNetwork).
  // The key's own address: a network whose treasury is another wallet keeps payouts off and the owner hears why (ChainPayouts.block).
  // One signer of the casino wallet: a key file (test networks), Turnkey (the turnkey settings and TURNKEY_API_KEY_FILE together) or the own
  // signing server (signingServer and PAYOUT_SIGNER_SECRET_FILE), never two. payoutSigner says which remote one; the owner switches it by
  // hand. With the server chosen Turnkey's settings may stay and its key file is not read; with Turnkey chosen the server is the reserve,
  // checked and never asked to sign a payout. The remote signers ask nothing at load: the payout worker checks them before its first payout.
  const file = env.CHAIN_GATEWAY_TREASURY_KEY_FILE, turnkeyFile = env.TURNKEY_API_KEY_FILE, secretFile = env.PAYOUT_SIGNER_SECRET_FILE;
  const active = config.payoutSigner ?? (config.turnkey ? 'turnkey' : undefined);
  if (active && file) throw new Error('Choose one payout signer: CHAIN_GATEWAY_TREASURY_KEY_FILE or the ' + (active === 'server' ? 'signingServer' : 'turnkey') + ' settings, not both');
  if (config.signingServer && !secretFile) throw new Error('PAYOUT_SIGNER_SECRET_FILE is required with the signingServer settings');
  if (config.enabled && secretFile && !config.signingServer) throw new Error('PAYOUT_SIGNER_SECRET_FILE needs the signingServer settings in CHAIN_GATEWAY_CONFIG_FILE');
  if (active === 'turnkey' && !turnkeyFile) throw new Error('TURNKEY_API_KEY_FILE is required with the turnkey settings');
  if (config.enabled && turnkeyFile && !config.turnkey) throw new Error('TURNKEY_API_KEY_FILE needs the turnkey settings in CHAIN_GATEWAY_CONFIG_FILE');
  const ceilings = new Map(config.networks.filter(n => n.payout?.enabled).map(n => [n.chainId, n.payout!.maxFeeWei]));
  const own = config.signingServer ? server(secretFile!, config.signingServer, { ceilings }) : null;
  const signer = active === 'server' ? own : active === 'turnkey' ? turnkey(turnkeyFile!, config.turnkey!, { ceilings }) : file ? load(file, address(file)) : null;
  // The scorer the deposit check already uses (createRiskScorer), or one of its own when called alone.
  const risk = scorer !== undefined ? scorer : env.MISTTRACK_API_KEY_FILE ? new MistTrackScorer(loadMistTrackKey(env.MISTTRACK_API_KEY_FILE)) : null;
  const list = new SanctionsList(env.CHAIN_GATEWAY_SANCTIONS_FILE || undefined), sanctions = official ? new SanctionsScreen(list, official) : list;
  return new ChainPayouts(chain, wallet, config,
    sweepClients(chain), signer, { sanctions, risk },
    undefined, undefined, active === 'server' ? null : own);
}

/**
 * «Деньги казино» of the cabinet, only for the payment service process (server/payments/index.ts): it alone reads the key that sends what the
 * phone of the owner signed. The key pays the network fee and has no right anywhere; without its file the cabinet says that nothing can be taken.
 */
export function createChainCasino(chain: ChainDepositStore, wallet: CryptoStore, payouts: ChainPayouts, env: NodeJS.ProcessEnv = process.env,
  load: typeof loadSafeSenderKey = loadSafeSenderKey): ChainCasino {
  // Environment values show in docker inspect; the key comes from a file only.
  if (env.CHAIN_GATEWAY_SAFE_SENDER_KEY !== undefined) throw new Error('Use CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE');
  const file = chain.config.enabled ? env.CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE : undefined;
  return new ChainCasino(chain, wallet, payouts, file ? load(file) : null);
}

/**
 * The official sanctions lists of the payout check, only for the payment service process (server/payments/index.ts), which keeps them up to
 * date itself. Undefined while the gateway is off or its file has no sanctions block: a production chain id then pays nothing out.
 */
export function createOfficialSanctions(chain: ChainDepositStore, db: PostgresDatabase): OfficialSanctions | undefined {
  return chain.config.enabled && chain.config.sanctions ? new OfficialSanctions(chain, db, chain.config.sanctions) : undefined;
}

/**
 * The owner's Telegram notices of the own gateway, only for the payment service process (server/payments/index.ts): it alone reads the bot
 * token. createPaymentRuntime never calls it, so tools built on the runtime never see the token. Undefined while the gateway is off or the
 * gateway file has no telegram block; the block and CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE are given together. Nothing is sent at load, and an
 * outage or a refusal of Telegram never stops the service.
 */
export function createOwnerNotices(chain: ChainDepositStore, db: PostgresDatabase, env: NodeJS.ProcessEnv = process.env,
  messenger: (path: string, chatId: string) => OwnerMessenger = (path, chatId) => new TelegramMessenger(loadTelegramToken(path), chatId)): OwnerNotices | undefined {
  // Environment values show in docker inspect; the token comes from a file only.
  if (env.CHAIN_GATEWAY_TELEGRAM_TOKEN !== undefined) throw new Error('Use CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE');
  const config = chain.config, file = env.CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE;
  if (!config.enabled) return undefined;
  if (config.telegram && !file) throw new Error('CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE is required with the telegram settings');
  if (file && !config.telegram) throw new Error('CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE needs the telegram settings in CHAIN_GATEWAY_CONFIG_FILE');
  return config.telegram ? new OwnerNotices(chain, db, messenger(file!, config.telegram.chatId)) : undefined;
}
