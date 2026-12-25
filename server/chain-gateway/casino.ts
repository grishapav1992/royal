import type { DatabaseRow, PostgresDatabase } from '../database';
import { CryptoError } from '../crypto/config';
import type { CryptoStore } from '../crypto/store';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { CHAIN_CASINO_FOREIGN_SIGNATURE, casinoFree, type ChainCasinoBlock, type ChainCasinoNetwork, type ChainCasinoView, type ChainCasinoWithdrawal } from '../../src/shared/chainCasino';
import { isTestNetwork, MAINNET_TOKENS, NATIVE_SYMBOL, payoutsOpen, payoutTokens, type ChainNetwork } from './config';
import type { ChainDepositStore } from './deposits';
import { isTron, showAddress, typedAddress } from './family';
import { past, payoutUsd, type ChainPayouts } from './payouts';
import { ChainRpcError } from './rpc';
import type { SweepReceipt } from './sweep-rpc';
import { MODULE_SELECTORS, readSafeLimits, readSafeOwners, SAFE_SELECTORS, tokenUnits } from './safe';
import { EXECUTION_SUCCESS_TOPIC, ownerSignatures, SAFE_NONCE, SAFE_THRESHOLD, safeExecCall, safeLookup, SafeServiceSilent, safeTransactionHash, transactionFile,
  transactionHashCall, type SafeFound, type SafeLookup } from './safe-owner';
import type { GasSigner } from './signer';
import { payoutGasCap, signedRaw, signingDigest, transactionHash, transferCall, word, type SweepTxFields } from './transaction';
import { TRON_TX_MS } from './tron';
import { tronReference } from './tron-rpc';
import { tronEnd } from './vault';
import { sampleWithdrawal, VAULT_ORDERS, VAULT_THRESHOLD, vaultSignatures, vaultWithdrawCall, withdrawalHash, withdrawalHashCall, withdrawalTypedData, WITHDRAWN_TOPIC,
  type VaultWithdrawal } from './vault-owner';

// «Деньги казино»: the owner takes the casino's own money out of the Safe (owner decision of 23.12.2026: every time by the signature of the
// phone). The cabinet asks for an amount and an address, the phone signs that one transfer on the site of Safe, and this service finds the
// signature, checks it and sends the transfer. The server holds no right to this money: without the signature of the owners of the Safe
// nothing leaves, whoever controls the cabinet or this process. The key that sends pays the network fee and can do nothing else.
//
// No more than the casino owns can be asked for: what its Safe holds, less the players' money (in the cashier, in withdrawals and in the
// games) and less what the payout module always leaves in the Safe. Counted when asked and again right before sending. The phone itself
// can still send anything past the cabinet: it owns the Safe.
//
// On TRON there is no Safe: the casino wallet is a vault of our own (vault-owner.ts). Its owner signs in the cabinet, opened in the browser of the
// wallet on the phone, so the signature comes with «Отправить» and is kept in the request; the rest is the same.
//
// Nothing moves in the ledger: what the casino has is what its Safe holds. A transfer on its way is taken off by ChainReserve.recorded.

/** The site of Safe for a network: how its links name the network, and where it keeps the signatures. */
export interface SafeSite { prefix: string; look: SafeLookup }
// Read on 25.12.2026: the prefixes in the table of Safe's own kit (safe-core-sdk, protocol-kit, eip-3770), the services by their answers. Polygon has
// another name in each. The other test networks have no service of Safe: nobody can sign on its site there.
const SITES: Record<string, { prefix: string; service: string }> = Object.fromEntries([['base', 'base'], ['base-sepolia', 'basesep'], ['ethereum', 'eth'],
  ['ethereum-sepolia', 'sep'], ['optimism', 'oeth'], ['bnb', 'bnb'], ['polygon', 'matic', 'pol'], ['arbitrum', 'arb1'], ['avalanche', 'avax']]
  .map(([id, prefix, service = prefix]) => [id, { prefix, service }]));
/** The game server waits 17 seconds for the whole answer, and one look asks two services. */
const LOOK_MS = 5_000;
export const safeSite = (network: ChainNetwork): SafeSite | null => {
  const site = SITES[network.id];
  return site ? { prefix: site.prefix, look: safeLookup(site.service, undefined, LOOK_MS) } : null;
};

/** Requests of the list in the cabinet. */
const ROWS = 25;
/** The owner may look for a signature this often: the services of Safe answer a few requests without a key. */
const LOOK_AGAIN_MS = 4_000;
/** The money shown is read again after this time; what a request or a sending is checked by is always read anew. */
const SHOWN_MS = 15_000;
const SEND_AGAIN_MS = 30_000, FINAL_CHECK_MS = 60_000;
/** A transfer that is not in a block this long after it was sent is looked for less often, and then the owner hears of it. */
const SLOW_MS = 120_000, STUCK_MS = 600_000;
/** What the players won in the games is known as of the start of a request; counting that lasts longer than this counts too much as free. */
const WON_MS = 20_000;
const RECEIPT_LOGS = 1_000;
/** On TRON a signature of the owner holds for this long; the vault takes nothing by it afterwards. */
const SIGN_MS = 24 * 3_600_000;
const ROLES = ['primary', 'secondary'] as const;
const OPEN = "('signing','sending','mined')";
const max = (a: bigint, b: bigint) => a > b ? a : b;
const min = (a: bigint, b: bigint) => a < b ? a : b;
const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
/** The coin of a casino wallet: the one the payout module pays. */
const coin = (network: ChainNetwork) => payoutTokens(network)[0];
/** The coin of a request. The settings may name another one by now, or no longer have the network. */
const symbolOf = (row: DatabaseRow, network: ChainNetwork | undefined) => network?.tokens.find(t => t.contract === row.token)?.symbol
  ?? Object.values(MAINNET_TOKENS).find(t => t.contract === row.token)?.symbol ?? 'USDC';
const written = (units: bigint, symbol: string) => payoutUsd(units, 'down') + ' ' + symbol;
/** What the people call the wallet of the casino in a network. */
const walletName = (network: ChainNetwork) => isTron(network) ? 'кошелёк казино' : 'Safe';
const ADDRESS_FAULT = { tron: 'Адрес в сети TRON начинается с T и содержит 34 символа. Скопируй его из своего кошелька.', evm: 'Адрес должен начинаться с 0x и содержать 40 символов 0-9 и a-f.' };
/** A signature as a wallet gives it, with the last byte the contracts read (27 or 28); null for anything else. */
const readSignature = (value: unknown) => {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{128}(00|01|1b|1c|1B|1C)$/.test(value)) return null;
  const v = parseInt(value.slice(130), 16);
  return value.slice(0, 130).toLowerCase() + (v < 27 ? v + 27 : v).toString(16);
};
const SILENT = 'Сеть сейчас не отвечает. Ничего не отправлено, повтори через минуту.';

type Money = { safe: bigint; reserve: bigint; held: bigint };
type Next = { at: number; sendAt: number; told?: boolean };

export class ChainCasino {
  private looked = new Map<string, number>();
  private next = new Map<string, Next>();
  private shown = new Map<string, { at: number; value: Promise<{ money: Money | null; sender: ChainCasinoNetwork['sender'] }> }>();
  private stopped = false;

  constructor(private chain: ChainDepositStore, private wallet: CryptoStore, private payouts: Pick<ChainPayouts, 'rpc' | 'ownAddress' | 'walletUnits' | 'l1Fee' | 'mostCoin' | 'signerAddresses' | 'inTime'>,
    private signer: GasSigner | null, private site: (network: ChainNetwork) => SafeSite | null = safeSite, private now: () => number = Date.now,
    private log: (message: string) => void = message => console.log(message)) {
    for (const network of this.networks) {
      const taken = [this.chain.config.gasPayer, network.payout!.treasury, network.payout!.safe!.module, network.factory, ...payouts.signerAddresses];
      if (signer && taken.includes(signer.address)) throw new Error('The key of CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE must be a key of its own, used for nothing else');
    }
  }

  stop() { this.stopped = true; }
  private get db(): PostgresDatabase { return this.wallet.db; }
  /** The networks whose casino wallet is a Safe or the vault of TRON: only there the phone of the owner signs. */
  private get networks() { return this.chain.config.enabled ? this.chain.config.networks.filter(n => n.payout?.safe) : []; }
  private network(id: unknown): ChainNetwork {
    return this.networks.find(n => n.id === id) ?? fail(404, 'В этой сети деньги казино сейчас не вывести.');
  }

  /** Why nothing can be taken in this network at all, whatever the amount. */
  private async block(network: ChainNetwork): Promise<ChainCasinoBlock | null> {
    if (!isTron(network) && !this.site(network)) return 'site';
    if (!this.signer) return 'key';
    if (!payoutsOpen(this.chain.config, network)) return 'closed';
    const row = await this.db.prepare('SELECT halted_reason FROM chain_networks WHERE network=?').get(network.id);
    return row && row.halted_reason !== null ? 'halted' : null;
  }

  /** The same answer of both providers; null while they differ (one of them is a block behind). */
  private async both(network: ChainNetwork, to: string, data: string): Promise<string | null> {
    const rpc = this.payouts.rpc(network), [a, b] = await Promise.all(ROLES.map(role => rpc[role].call(to, data)));
    return a === b ? a : null;
  }

  /** What the Safe holds, what the payout module always leaves there, and what lies in all the casino wallets together. */
  private async money(network: ChainNetwork, all = this.wallet.casinoHeld()): Promise<Money> {
    const { treasury, safe } = network.payout!, rpc = this.payouts.rpc(network);
    const [units, held, limits] = await Promise.all([this.payouts.walletUnits(network, treasury),
      all.catch(() => { throw new Error('the wallets of the casino do not answer'); }),
      Promise.all(ROLES.map(role => rpc[role].call(safe!.module, MODULE_SELECTORS.limits)))]);
    return { safe: units, held, reserve: limits.map(answer => readSafeLimits(answer, coin(network).decimals).reserve).reduce(max) };
  }

  /**
   * Withdrawals accepted on the network and not yet final. Money of another network does not pay them: they are kept from what can be taken
   * here. One already in a block counts too, like in casinoOwn(): what is free is smaller for the minutes until it is final.
   */
  private async promised(network: ChainNetwork) {
    const row = (await this.db.prepare(`SELECT coalesce(sum(amount_units),0)::text AS units FROM chain_payouts
      WHERE network=? AND state NOT IN ('paid','rejected','cancelled','failed')`).get(network.id))!;
    return BigInt(String(row.units));
  }

  /** The fee of the network for the key that sends: its coin and what one sending may take at the highest price of the settings. */
  private async sender(network: ChainNetwork): Promise<ChainCasinoNetwork['sender']> {
    if (!this.signer) return null;
    const address = showAddress(network.id, this.signer.address);
    try {
      if (isTron(network)) {
        const { maxFeeWei, treasury } = network.payout!, sample = sampleWithdrawal(network.chainId, treasury, this.signer.address, maxFeeWei);
        const [wei, need] = await this.payouts.inTime(Promise.all([this.payouts.rpc(network).primary.balance(this.signer.address), this.payouts.mostCoin(network, this.signer.address, sample)]));
        return { address, wei: String(wei), needWei: String(need) };
      }
      const fields = this.fields(network, 0n, transferCall(this.signer.address, 1n), '0x' + '11'.repeat(65), network.payout!.maxFeeWei, payoutGasCap(network) / 2n);
      const [wei, data] = await this.payouts.inTime(Promise.all([this.payouts.rpc(network).primary.balance(this.signer.address), this.payouts.l1Fee(network, fields)]));
      return { address, wei: String(wei), needWei: String(fields.gasLimit * fields.maxFee + data * 2n) };
    } catch (error) {
      // inTime: a node that hangs is as good as silent.
      if (!(error instanceof ChainRpcError) && !(error instanceof CryptoError && error.status === 503)) throw error;
      return { address, wei: null, needWei: null };
    }
  }
  private fields(network: ChainNetwork, nonce: bigint, call: string, signatures: string, tip: bigint, gasLimit: bigint): SweepTxFields {
    // The most the settings allow: the network takes only the price of its block, and the transfer is never stuck for a price that rose.
    const maxFee = network.payout!.maxFeeWei;
    return { type: 2, chainId: BigInt(network.chainId), nonce, tip: min(tip, maxFee), maxFee, gasLimit, to: network.payout!.treasury,
      data: safeExecCall(coin(network).contract, call, signatures) };
  }

  private view(row: DatabaseRow): ChainCasinoWithdrawal {
    const network = this.chain.config.networks.find(n => n.id === row.network), address = showAddress(String(row.network), String(row.address));
    const units = String(row.units), symbol = symbolOf(row, network);
    // Without the token in the settings its decimals are not known, and the request cannot be sent any more (send): no file to sign.
    const token = row.state === 'signing' ? network?.tokens.find(t => t.contract === row.token) : undefined;
    return { id: String(row.id), network: String(row.network), networkName: network?.name ?? String(row.network), token: symbol, units, address, reason: String(row.reason),
      actorId: String(row.actor_id), state: row.state as ChainCasinoWithdrawal['state'], safeNonce: Number(row.safe_nonce), safeHash: String(row.safe_hash),
      txHash: row.tx_hash as string | null, note: row.note as ChainCasinoWithdrawal['note'],
      ...(row.state === 'sending' && this.now() - Number(row.sent_at) >= STUCK_MS ? { late: true } : {}), createdAt: Number(row.created_at),
      sentAt: row.sent_at === null ? null : Number(row.sent_at), endedAt: row.ended_at === null ? null : Number(row.ended_at),
      ...(row.state === 'signing' && row.deadline !== null ? { signUntil: this.signUntil(row), ...(token && this.now() < this.signUntil(row)
        ? { typedData: withdrawalTypedData(this.withdrawal(row)), signedBy: this.given(row).length } : {}) } : token ? { file: transactionFile({ chainId: Number(row.chain_id),
        safe: showAddress(String(row.network), String(row.safe)), to: showAddress(String(row.network), String(row.token)), data: transferCall(String(row.address), tokenUnits(BigInt(units), token.decimals)), name: 'Вывод денег казино', description: `${written(BigInt(units), symbol)} на ${address}`,
        createdAt: Number(row.created_at) }) } : {}) };
  }
  /** When a transaction with the signature could no longer get into a block before the signature ends. */
  private signUntil(row: DatabaseRow) { return Number(row.deadline) * 1000 - Number(TRON_TX_MS); }
  /** The withdrawal of a request as the owners of the vault sign it. */
  private withdrawal(row: DatabaseRow): VaultWithdrawal {
    return { chainId: Number(row.chain_id), vault: String(row.safe), recipient: String(row.address), units: BigInt(row.units), number: BigInt(row.safe_nonce), deadline: BigInt(row.deadline) };
  }
  /** The signatures the cabinet has given for a request of the vault. */
  private given(row: DatabaseRow): string[] { return row.signatures === null ? [] : JSON.parse(String(row.signatures)) as string[]; }
  private async row(id: string) { return this.db.prepare('SELECT * FROM chain_casino_withdrawals WHERE id=?').get(id); }

  /** The tab «Деньги казино»: what can be taken in each network, the request that is open there and the latest ones. */
  async report(wonUnits: bigint | undefined): Promise<ChainCasinoView> {
    await this.chain.ready;
    // The wallets of all the networks are asked once for the whole tab, and only when a network of it is read anew.
    let held: Promise<bigint> | undefined;
    const all = () => held ??= this.wallet.casinoHeld();
    const networks = await Promise.all(this.networks.map(async (network): Promise<ChainCasinoNetwork> => {
      const vault = isTron(network), site = vault ? null : this.site(network), safe = showAddress(network.id, network.payout!.treasury);
      const open = await this.db.prepare(`SELECT * FROM chain_casino_withdrawals WHERE network=? AND state IN ${OPEN}`).get(network.id);
      return { id: network.id, name: network.name, ...(isTestNetwork(network.id, network.chainId) ? { test: true } : {}), ...(vault ? { vault: true } : {}), token: coin(network).symbol,
        tokenAddress: showAddress(network.id, coin(network).contract), native: NATIVE_SYMBOL[network.id], safe,
        safeLink: site && `${site.prefix}:${safe}`, ...await this.reading(network, wonUnits, all), open: open ? this.view(open) : null };
    }));
    const recent = await this.db.prepare('SELECT * FROM chain_casino_withdrawals ORDER BY created_at DESC,id DESC LIMIT ' + ROWS).all();
    const total = (await this.db.prepare('SELECT count(*) AS n FROM chain_casino_withdrawals').get())!;
    return { networks, recent: recent.map(row => ({ ...this.view(row), file: undefined, typedData: undefined })), total: Number(total.n), generatedAt: this.now() };
  }
  private async reading(network: ChainNetwork, won: bigint | undefined, all: () => Promise<bigint>) {
    // The winnings change with every round: they are counted in anew, while the networks are read once in SHOWN_MS whoever keeps the tab open.
    let last = this.shown.get(network.id);
    if (!last || this.now() - last.at >= SHOWN_MS) {
      last = { at: this.now(), value: Promise.all([this.payouts.inTime(this.money(network, all())).catch(error => {
        this.log(`Chain gateway: the casino's own money on ${network.id} is not known now: ${error instanceof Error ? error.message : 'unknown'}`);
        return null;
      }), this.sender(network)]).then(([money, sender]) => ({ money, sender })) };
      this.shown.set(network.id, last);
    }
    const [block, { money, sender }] = await Promise.all([this.block(network), last.value]);
    if (!money) return { block: block ?? 'silent' as const, freeUnits: null, safeUnits: null, reserveUnits: null, sender };
    const { own, promised } = await this.wallet.casinoOwn(money.held, won, async units => ({ own: units, promised: await this.promised(network) }));
    return { block: block ?? (own === null ? 'games' as const : null), freeUnits: own === null ? null : String(casinoFree(money.safe - promised, own, money.reserve)),
      safeUnits: String(money.safe), reserveUnits: String(money.reserve), sender };
  }

  /** Provider failures become one refusal: nothing was saved or sent, so the owner simply repeats. */
  private async asked<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); } catch (error) {
      if (error instanceof CryptoError) throw error;
      this.log(`Chain gateway: casino money: ${error instanceof Error ? error.message : 'unknown'}`);
      return fail(409, SILENT);
    }
  }
  private async refuseBlocked(network: ChainNetwork) {
    const block = await this.block(network);
    if (block === 'key') fail(409, 'На сервере нет ключа, который отправляет подписанный перевод.');
    if (block === 'halted') fail(409, 'Сеть остановлена. Сначала разбери остановку: «Настройки», «Сети».');
    if (block) fail(409, 'Вывод денег казино в этой сети сейчас недоступен.');
  }
  private async refuseOver(network: ChainNetwork, units: bigint, own: bigint | null, money: Money, since: number) {
    if (this.now() - since > WON_MS) return fail(409, 'Сеть отвечала слишком долго, за это время игроки могли выиграть. Ничего не отправлено, повтори.');
    if (own === null) return fail(409, 'Выигрыши игроков в играх сейчас не проверить. Ничего не отправлено, повтори через минуту.');
    const free = casinoFree(money.safe - await this.promised(network), own, money.reserve);
    if (units > free) fail(409, `Столько забрать нельзя: сейчас свободно ${written(free, coin(network).symbol)}. Остальное в ${isTron(network) ? 'кошельке казино нужно игрокам или остаётся там по его лимиту' : 'Safe нужно игрокам или остаётся там по лимиту Safe'}.`);
  }

  /** «Забрать»: { commandId, network, address, units, reason }. commandId makes it idempotent. Nothing is sent: the phone signs first. */
  async request(actorId: string, value: unknown, wonUnits: bigint | undefined) {
    await this.chain.ready;
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'address,commandId,network,reason,units' || !gameAccountId(v.commandId)
      || typeof v.network !== 'string' || !nileUnits(v.units) || v.units === '0' || v.units.length > 15 || typeof v.reason !== 'string' || v.reason.length > 500
      || /[\x00-\x1f\x7f]/.test(v.reason)) return fail(400, 'Укажи сумму и адрес.');
    const id = v.commandId as string, units = BigInt(v.units), network = this.network(v.network), reason = v.reason;
    const destination = typedAddress(network, v.address);
    if ('fault' in destination) return fail(400, destination.fault === 'checksum' ? 'В адресе ошибка: не сходится контрольная сумма. Скопируй адрес из кошелька заново.'
      : ADDRESS_FAULT[isTron(network) ? 'tron' : 'evm']);
    const { address } = destination;
    if (units % 10_000n) fail(400, 'Сумма указывается с точностью до цента.');
    const same = (row: DatabaseRow) => row.actor_id === actorId && row.network === network.id && row.address === address && String(row.units) === String(units);
    const prior = await this.row(id), since = this.now();
    if (prior) return same(prior) ? { ...this.view(prior), replayed: true } : fail(409, 'Номер действия уже использован с другими параметрами.');
    let replayed = false;
    await this.refuseBlocked(network);
    if (address === this.signer!.address || await this.payouts.ownAddress(network, address, actorId)) {
      fail(400, 'Это адрес самой кассы или адрес пополнения игрока. Укажи адрес своего кошелька.');
    }
    const { contract: token, decimals, symbol } = coin(network), safe = network.payout!.treasury, call = transferCall(address, tokenUnits(units, decimals));
    await this.asked(async () => {
      const money = await this.money(network), nonce = await this.nonce(network, safe);
      const deadline = isTron(network) ? BigInt(Math.floor((this.now() + SIGN_MS) / 1000)) : null;
      const order = deadline === null ? null : { chainId: network.chainId, vault: safe, recipient: address, units, number: nonce, deadline };
      const hash = order ? withdrawalHash(order) : safeTransactionHash(network.chainId, safe, token, call, nonce);
      const counted = await this.both(network, safe, order ? withdrawalHashCall(order) : transactionHashCall(token, call, nonce));
      if (counted !== hash) fail(409, `Хеш операции не совпал с тем, что считает сам ${walletName(network)}. Ничего не создано, ничего не подписывай.`);
      await this.wallet.casinoOwn(money.held, wonUnits, async own => {
        await this.refuseOver(network, units, own, money, since);
        const { changes } = await this.db.prepare(`INSERT INTO chain_casino_withdrawals(id,actor_id,network,chain_id,safe,token,address,units,reason,state,safe_nonce,safe_hash,created_at,deadline)
          VALUES (?,?,?,?,?,?,?,?,?,'signing',?,?,?,?) ON CONFLICT DO NOTHING`).run(id, actorId, network.id, network.chainId, safe, token, address, String(units), reason,
          String(nonce), hash, this.now(), deadline === null ? null : String(deadline));
        // The same command arrived twice at once, and the other one was faster.
        const twin = changes ? undefined : await this.row(id);
        if (twin && same(twin)) { replayed = true; return; }
        if (!changes) fail(409, 'В этой сети уже есть незаконченный вывод денег казино. Закончи его или отмени.');
        await this.chain.recordAlert({ network: network.id, code: 'casino-request', subject: id, params: { units: String(units), token: symbol, address: showAddress(network.id, address) } },
          `Chain gateway: the owner asked for ${units} units of the casino's own money on ${network.id} to ${address} (${id})`);
      });
    });
    return { ...this.view((await this.row(id))!), replayed };
  }

  /** The number of the next operation of the Safe (of the next order of the vault), by both providers; null while they differ. */
  private async number(network: ChainNetwork, safe: string): Promise<bigint | null> {
    const answer = await this.both(network, safe, isTron(network) ? VAULT_ORDERS : SAFE_NONCE);
    return answer !== null && /^0x[0-9a-f]{64}$/.test(answer) ? BigInt(answer) : null;
  }
  private async nonce(network: ChainNetwork, safe: string) {
    return await this.number(network, safe) ?? fail(409, 'Узлы сети отвечают по-разному. Ничего не отправлено, повтори через минуту.');
  }
  private look(network: ChainNetwork, hash: string): Promise<SafeFound> {
    // No service keeps anything about the vault: its signatures are in the request, and only this service carries them out.
    if (isTron(network)) return Promise.resolve({ signatures: [], executed: null });
    return this.site(network)!.look(hash).catch((error): SafeFound => {
      if (!(error instanceof SafeServiceSilent)) throw error;
      return fail(409, error.busy ? 'Сайт Safe просит подождать. Проверь ещё раз через минуту.' : 'Сайт Safe не ответил. Проверь ещё раз через минуту.');
    });
  }

  private async open(id: unknown): Promise<DatabaseRow> {
    if (!gameAccountId(id)) fail(400, 'Некорректный номер вывода.');
    return await this.row(id as string) ?? fail(404, 'Такого вывода нет.');
  }

  /** Keeps a signature the cabinet brought with the button, once it is one of an owner of the vault for this very request; gives all of them. */
  private async keep(network: ChainNetwork, row: DatabaseRow, value: unknown, owners: string[]): Promise<string[]> {
    const signature = value === undefined ? undefined : readSignature(value), hash = String(row.safe_hash);
    if (signature === undefined) return this.given(row);
    if (signature === null || !ownerSignatures([signature], owners, 1, hash)) {
      return fail(409, CHAIN_CASINO_FOREIGN_SIGNATURE);
    }
    // Two owners may sign at once: each adds to what is there.
    return this.db.transaction(async () => {
      const live = (await this.db.prepare('SELECT * FROM chain_casino_withdrawals WHERE id=? FOR UPDATE').get(String(row.id)))!, all = [...new Set([...this.given(live), signature])];
      await this.db.prepare(`UPDATE chain_casino_withdrawals SET signatures=? WHERE id=? AND state='signing'`).run(JSON.stringify(all), String(row.id));
      return all;
    });
  }

  /** «Проверить подпись и отправить»: finds the signature of the phone (on TRON it comes with the button), checks everything again, saves the transaction and sends it. */
  async send(value: unknown, wonUnits: bigint | undefined, actorId: string): Promise<ChainCasinoWithdrawal> {
    await this.chain.ready;
    const row = await this.open((value as { id?: unknown } | null)?.id), id = String(row.id), signature = (value as { signature?: unknown }).signature;
    if (row.state !== 'signing') return this.view(row);
    if (signature !== undefined && row.deadline === null) fail(400, 'Некорректный запрос.');
    const at = this.now();
    // A signature brought with the button asks no service of Safe.
    if (signature === undefined && at - (this.looked.get(id) ?? 0) < LOOK_AGAIN_MS) fail(429, 'Подожди несколько секунд и проверь ещё раз.');
    this.looked.set(id, at);
    const network = this.network(row.network), units = BigInt(row.units), hash = String(row.safe_hash);
    await this.refuseBlocked(network);
    // Another Safe or token in the settings than the phone was asked to sign for.
    if (row.safe !== network.payout!.treasury || row.token !== coin(network).contract || Number(row.chain_id) !== network.chainId) {
      fail(409, 'Настройки сети изменились после заявки. Отмени её и создай новую.');
    }
    try { await this.asked(async () => {
      const nonce = await this.nonce(network, String(row.safe)), number = BigInt(row.safe_nonce);
      const found = await this.look(network, hash);
      if (nonce > number) return this.carried(network, row, found.executed);
      if (nonce < number) fail(409, 'Узел сети отстаёт. Ничего не отправлено, повтори через минуту.');
      // Its transaction must be in a block before the signature ends.
      if (row.deadline !== null && at >= this.signUntil(row)) fail(409, 'Срок подписи вышел, она действует сутки. Ничего не отправлено. Отмени заявку и создай новую.');
      const { contract: token, decimals } = coin(network), safe = network.payout!.treasury, call = transferCall(String(row.address), tokenUnits(units, decimals));
      const [list, needed] = await Promise.all([this.both(network, safe, SAFE_SELECTORS.getOwners), this.both(network, safe, isTron(network) ? VAULT_THRESHOLD : SAFE_THRESHOLD)]);
      const owners = list === null ? null : readSafeOwners(list), threshold = needed && /^0x[0-9a-f]{64}$/.test(needed) ? BigInt(needed) : 0n;
      if (!owners?.length || threshold < 1n || threshold > BigInt(owners.length)) return fail(409, 'Владельцев кошелька казино сейчас не прочитать. Ничего не отправлено, повтори через минуту.');
      if (owners.includes(this.signer!.address)) fail(409, `Ключ отправки на сервере оказался ключом владельца ${isTron(network) ? 'кошелька казино' : 'Safe'}. Так нельзя: дай серверу отдельный ключ.`);
      const given = row.deadline === null ? found.signatures : await this.keep(network, row, signature, owners);
      const signatures = ownerSignatures(given, owners, Number(threshold), hash);
      if (!signatures && row.deadline !== null) return fail(409, given.length ? `Подпись принята, но нужно ещё: подписей ${owners.filter(owner => ownerSignatures(given, [owner], 1, hash)).length} из ${threshold}. Пусть эту заявку подпишет другой владелец.`
        : 'Подписи пока нет. Открой эту страницу в браузере своего кошелька и нажми «Подписать и отправить».');
      if (!signatures) return fail(409, `Подписи пока нет. Подпиши на сайте Safe операцию с номером ${number} и проверь ещё раз. Если подписал только что, подожди минуту.`);
      const sender = this.signer!, rpc = this.payouts.rpc(network), order = row.deadline === null ? null : this.withdrawal(row);
      const data = order ? vaultWithdrawCall(order, vaultSignatures(signatures, Number(threshold))) : safeExecCall(token, call, signatures);
      const unwilling = isTron(network) ? 'Кошелёк казино не принимает этот перевод сейчас. Ничего не отправлено. Отмени заявку и создай новую.'
        : 'Safe не принимает этот перевод сейчас. Ничего не отправлено. Отмени заявку и создай новую.';
      const tried = await Promise.all(ROLES.map(role => rpc[role].call(safe, data, sender.address))).catch(error => {
        if (error instanceof ChainRpcError && error.reason === 'reverted') return fail(409, unwilling);
        throw error;
      });
      // execTransaction of a Safe answers whether the transfer went; the vault answers nothing and fails when it did not.
      if (tried.some(answer => answer !== (order ? '0x' : '0x' + word(1n)))) fail(409, unwilling);
      const fields = order ? await this.tronPrice(network, order, data) : await this.price(network, call, signatures, data);
      const raw = signedRaw(fields, sender.sign(signingDigest(fields))), sent = transactionHash(raw), money = await this.money(network);
      const saved = await this.wallet.casinoOwn(money.held, wonUnits, async own => {
        await this.refuseOver(network, units, own, money, at);
        return (await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='sending',tx_hash=?,tx_raw=?,tx_nonce=?,tx_from=?,note=NULL,sent_at=?,sent_by=? WHERE id=? AND state='signing'`)
          .run(sent, raw, String(fields.nonce), sender.address, this.now(), actorId, id)).changes > 0;
      });
      if (!saved) return;
      this.log(`Chain gateway: casino money ${id} on ${network.id}: signed by the owners of ${order ? 'the vault' : 'the Safe'}, sending ${sent} for ${actorId}`);
      this.next.set(id, { at: 0, sendAt: this.now() + SEND_AGAIN_MS });
      await this.broadcast(network, raw, sent);
    }); } catch (error) {
      // Another press of the button sent it, or the request was cancelled, while this one was counting: that is the answer, not a refusal.
      const live = await this.row(id);
      if (!live || live.state === 'signing') throw error;
    }
    this.shown.delete(network.id);
    return this.view((await this.row(id))!);
  }

  /** The number of the Safe is behind the request: somebody carried out this very operation («Execute» on the site), or another one. */
  private async carried(network: ChainNetwork, row: DatabaseRow, executed: string | null) {
    if (!await this.found(network, row, executed)) {
      // A signature that was sent once is known to the network, and anybody may carry it.
      return fail(409, isTron(network) ? row.note ? 'Операция владельца с этим номером уже выполнена. Подпись этой заявки уже уходила в сеть, поэтому это может быть и этот самый перевод. '
        + 'Посмотри переводы кошелька казино в обозревателе блоков. Потом отмени заявку, а новую создавай, только если этого перевода там нет.'
        : 'Владельцы кошелька казино уже выполнили другую операцию с этим номером. Ничего не отправлено. Отмени заявку и создай новую.'
        : 'Операция с этим номером в Safe уже выполнена, но этот ли перевод, пока не видно. Проверь ещё раз через минуту. '
        + 'Если выполнялась другая операция, отмени заявку и создай новую.');
    }
  }
  /** Saves which transaction carried the request out, when both providers confirm it: the one the site of Safe names, or our own last one. */
  private async found(network: ChainNetwork, row: DatabaseRow, executed: string | null): Promise<boolean> {
    const id = String(row.id);
    for (const tx of new Set([executed, row.failed_hash as string | null])) {
      if (!tx || await this.executed(network, tx, row) === null) continue;
      await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='mined',tx_hash=?,note=NULL,sent_at=?,mined_at=? WHERE id=? AND state='signing'`)
        .run(tx, this.now(), this.now(), id);
      this.log(`Chain gateway: casino money ${id} on ${network.id}: carried out from outside in ${tx}`);
      this.shown.delete(network.id);
      return true;
    }
    return false;
  }
  /** The block where `tx` carried out the request, by both providers; null when it did not, or not both say so. */
  private async executed(network: ChainNetwork, tx: string, row: DatabaseRow): Promise<bigint | null> {
    const receipts = await this.receipts(network, tx, network.payout!.treasury);
    if (receipts.some(r => !this.carries(r, row))) return null;
    return receipts[0]!.blockHash === receipts[1]!.blockHash ? receipts[0]!.blockNumber : null;
  }
  private receipts(network: ChainNetwork, tx: string, safe: string) {
    const rpc = this.payouts.rpc(network);
    return Promise.all(ROLES.map(role => rpc[role].receipt(tx, safe, RECEIPT_LOGS, [isTron(network) ? WITHDRAWN_TOPIC : EXECUTION_SUCCESS_TOPIC])));
  }
  /** Whether a receipt shows that the request went through: a Safe names the hash the owners signed, the vault the number, the recipient and the sum. */
  private carries(receipt: SweepReceipt | null, row: DatabaseRow): boolean {
    return !!receipt?.status && receipt.logs.some(log => row.deadline === null ? log.topics[1] === row.safe_hash
      : log.topics[1] === '0x' + word(BigInt(row.safe_nonce)) && log.topics[2] === '0x' + word(String(row.address)) && log.data === '0x' + word(BigInt(row.units)));
  }

  /** The transaction of TRON that carries the signatures: a fresh reference and the price of energy, within the ceiling of the settings. */
  private async tronPrice(network: ChainNetwork, order: VaultWithdrawal, data: string): Promise<SweepTxFields> {
    const both = this.payouts.rpc(network), rpc = both.primary, sender = this.signer!.address, settings = network.payout!, cap = payoutGasCap(network);
    const [estimate, { gasPrice }, wei, reference] = await Promise.all([rpc.estimateGas(sender, order.vault, data), rpc.fees('tron'), rpc.balance(sender), tronReference(both, this.now())]);
    if (gasPrice === null) throw new ChainRpcError('Invalid energy price');
    if (estimate > cap || gasPrice > settings.maxFeeWei) fail(409, 'Комиссия сети сейчас выше предела из настроек. Ничего не отправлено, повтори позже.');
    const fields: SweepTxFields = { type: 41, chainId: BigInt(network.chainId), nonce: order.number, tip: gasPrice, maxFee: gasPrice, gasLimit: min(estimate * 13n / 10n + 5_000n, cap),
      to: order.vault, data, tron: { owner: sender, ...reference } };
    this.refuseShort(network, wei, await this.payouts.mostCoin(network, sender, fields));
    return fields;
  }
  private refuseShort(network: ChainNetwork, wei: bigint, need: bigint) {
    if (wei >= need) return;
    const amount = (value: bigint) => (Number(value / 10n ** 12n) / 1e6).toFixed(6).replace('.', ',');
    fail(409, `На ключе отправки ${showAddress(network.id, this.signer!.address)} не хватает ${NATIVE_SYMBOL[network.id]} на комиссию: есть ${amount(wei)}, нужно ${amount(need + 10n ** 12n)}. Пополни его и проверь ещё раз.`);
  }

  private async price(network: ChainNetwork, call: string, signatures: string, data: string): Promise<SweepTxFields> {
    const rpc = this.payouts.rpc(network), sender = this.signer!.address, settings = network.payout!, cap = payoutGasCap(network);
    const [estimate, fees, wei, ...nonces] = await Promise.all([rpc.primary.estimateGas(sender, settings.treasury, data), rpc.primary.fees('eip1559'), rpc.primary.balance(sender),
      ...ROLES.map(role => rpc[role].nonce(sender, 'latest')), rpc.primary.nonce(sender, 'pending')] as const);
    if (nonces.some(n => n !== nonces[0])) fail(409, 'Прошлая отправка с этого ключа ещё не в блоке. Повтори через минуту.');
    if (fees.nextBase === null) throw new ChainRpcError('Invalid fee history');
    const tip = min(max(fees.tip ?? 0n, settings.minTipWei), settings.maxFeeWei), gasLimit = min(estimate * 13n / 10n + 5_000n, cap);
    if (estimate > cap || fees.nextBase + tip > settings.maxFeeWei) fail(409, 'Комиссия сети сейчас выше предела из настроек. Ничего не отправлено, повтори позже.');
    const fields = this.fields(network, nonces[0], call, signatures, tip, gasLimit);
    this.refuseShort(network, wei, gasLimit * fields.maxFee + await this.payouts.l1Fee(network, fields) * 2n);
    return fields;
  }

  private async broadcast(network: ChainNetwork, raw: string, hash: string) {
    const rpc = this.payouts.rpc(network);
    // Saved before: a provider that refuses or stays silent changes nothing, step() sends the same bytes again.
    await Promise.all(ROLES.map(role => rpc[role].send(raw, hash).catch(error => {
      if (!(error instanceof ChainRpcError)) throw error;
      this.log(`Chain gateway: casino money on ${network.id}: ${role} did not take ${hash}: ${error.message}`);
    })));
  }

  /**
   * «Отменить»: before anything is sent. A signature already given stays on the site of Safe, which the cabinet tells. When the Safe is past
   * the number of the request, the very transfer may have gone through («Execute» on the site): then it is found here instead of cancelled,
   * or the owner would ask for the same money again.
   */
  async cancel(value: unknown, actorId: string): Promise<ChainCasinoWithdrawal> {
    await this.chain.ready;
    const row = await this.open((value as { id?: unknown } | null)?.id), id = String(row.id);
    if (row.state === 'cancelled') return this.view(row);
    const network = this.networks.find(n => n.id === row.network), safe = String(row.safe);
    let used = false;
    if (row.state === 'signing' && network && network.payout!.treasury === safe && (isTron(network) || this.site(network))) {
      const paid = await this.asked(async () => {
        used = await this.nonce(network, safe) > BigInt(row.safe_nonce);
        return used && await this.found(network, row, (await this.look(network, String(row.safe_hash))).executed);
      });
      if (paid) return this.view((await this.row(id))!);
    }
    await this.db.transaction(async () => {
      const { changes } = await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='cancelled',ended_at=?,cancelled_by=?,note=coalesce(?,note) WHERE id=? AND state='signing'`)
        .run(this.now(), actorId, used ? 'used' : null, id);
      if (changes) await this.chain.recordAlert({ network: String(row.network), code: 'casino-cancelled', subject: id, params: { units: String(row.units), token: symbolOf(row, network), address: showAddress(String(row.network), String(row.address)) } },
        `Chain gateway: casino money ${id} on ${row.network}: ${row.units} units to ${row.address} cancelled by ${actorId}`);
    });
    const ended = (await this.row(id))!;
    return ended.state === 'cancelled' ? this.view(ended) : fail(409, 'Перевод уже отправлен в сеть, отменить его нельзя.');
  }

  /** Follows what was sent to its final block; errors of one request do not stop the others. */
  async step(): Promise<void> {
    await this.chain.ready;
    if (this.stopped || !this.networks.length) return;
    const rows = await this.db.prepare(`SELECT * FROM chain_casino_withdrawals WHERE state IN ('sending','mined')`).all();
    for (const row of rows) {
      const network = this.networks.find(n => n.id === row.network), id = String(row.id), next = this.next.get(id) ?? { at: 0, sendAt: 0 };
      if (!network || this.now() < next.at) continue;
      this.next.set(id, next);
      try { await this.follow(network, row, next); } catch (error) {
        next.at = this.now() + SEND_AGAIN_MS;
        this.log(`Chain gateway: casino money ${id} on ${network.id}: ${error instanceof ChainRpcError ? error.message : 'internal error'}; repeated`);
      }
    }
  }

  /** A transfer that is long on its way: looked for less often, and after STUCK_MS the owner hears of it. */
  private async late(network: ChainNetwork, row: DatabaseRow, next: Next) {
    const waited = this.now() - Number(row.sent_at), id = String(row.id);
    if (waited >= SLOW_MS) next.at = this.now() + SEND_AGAIN_MS;
    if (waited < STUCK_MS || next.told) return;
    await this.db.transaction(() => this.chain.recordAlert({ network: network.id, code: 'casino-slow', subject: id,
      params: { units: String(row.units), token: symbolOf(row, network), native: NATIVE_SYMBOL[network.id], address: showAddress(network.id, String(row.address)), tx: String(row.tx_hash) } },
      `Chain gateway: casino money ${id} on ${network.id}: ${row.tx_hash} is not in a block after ${Math.round(waited / 60_000)} minutes`));
    next.told = true;
  }

  private async follow(network: ChainNetwork, row: DatabaseRow, next: Next) {
    // The Safe and the key are those of the transfer itself: the settings may name others by now.
    const id = String(row.id), tx = String(row.tx_hash), safe = String(row.safe), rpc = this.payouts.rpc(network), receipts = await this.receipts(network, tx, safe);
    const where = `WHERE id=? AND state IN ('sending','mined') AND tx_hash=?`;
    const back = async (note: 'reverted' | 'lost' | 'used') => {
      await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='signing',tx_hash=NULL,tx_raw=NULL,tx_nonce=NULL,tx_from=NULL,sent_at=NULL,sent_by=NULL,mined_at=NULL,note=?,failed_hash=? ${where}`).run(note, tx, id, tx);
      this.next.delete(id); this.shown.delete(network.id);
      this.log(`Chain gateway: casino money ${id} on ${network.id}: ${tx} did not go through (${note}); the request waits for the owner`);
    };
    if (row.state === 'sending') await this.late(network, row, next);
    if (receipts.every(r => r === null)) {
      if (row.state === 'mined') await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='sending',mined_at=NULL ${where} AND tx_raw IS NOT NULL`).run(id, tx);
      const number = await this.number(network, safe);
      // Carried out from outside in a block that is gone: the Safe is at the number of the request again.
      if (row.tx_raw === null) return number !== null && number <= BigInt(row.safe_nonce) ? back('lost') : undefined;
      // The Safe is past the number of the request, and not by these bytes (looked for once more: they may have got into a block just now).
      // They can only fail from here on. The very transfer may have gone through by «Execute» on the site: the button finds it.
      if (number !== null && number > BigInt(row.safe_nonce) && (await this.receipts(network, tx, safe)).every(r => r === null)) return back('used');
      if (isTron(network)) {
        // The final blocks of both providers are past its end: it is in one of them by now, or it never gets into any.
        const end = tronEnd(String(row.tx_raw)), heads = await Promise.all(ROLES.map(role => rpc[role].finalized()));
        if (past(end, heads) && (await this.receipts(network, tx, safe)).every(r => r === null)) {
          // A block took it and it failed there: receipts() shows nothing of such a one either.
          return back((await Promise.all(ROLES.map(role => rpc[role].failed!(tx)))).includes(true) ? 'reverted' : 'lost');
        }
      } else {
        // Its number is used up in the final blocks of both providers and neither knows it: these bytes can never get into a block.
        const used = await Promise.all(ROLES.map(role => rpc[role].nonce(String(row.tx_from), 'finalized')));
        if (used.every(n => n > BigInt(row.tx_nonce))) return back('lost');
      }
      if (this.now() >= next.sendAt) { next.sendAt = this.now() + SEND_AGAIN_MS; await this.broadcast(network, String(row.tx_raw), tx); }
      return;
    }
    if (receipts.some(r => r === null) || receipts[0]!.blockHash !== receipts[1]!.blockHash) return;
    const block = receipts[0]!.blockNumber, heads = await Promise.all(ROLES.map(role => rpc[role].finalized())), final = heads.every(h => h.number >= block);
    const done = receipts.every(r => this.carries(r, row));
    if (final && !done) {
      const number = await this.number(network, safe);
      return number === null ? undefined : back(number > BigInt(row.safe_nonce) ? 'used' : 'reverted');
    }
    if (!final) {
      next.at = this.now() + FINAL_CHECK_MS;
      if (done && row.state === 'sending') { await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='mined',mined_at=? ${where}`).run(this.now(), id, tx); this.shown.delete(network.id); }
      return;
    }
    await this.db.transaction(async () => {
      const { changes } = await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='done',mined_at=coalesce(mined_at,?),ended_at=? ${where}`)
        .run(this.now(), this.now(), id, tx);
      if (changes) await this.chain.recordAlert({ network: network.id, code: 'casino-paid', subject: id, params: { units: String(row.units), token: symbolOf(row, network), address: showAddress(network.id, String(row.address)), tx } },
        `Chain gateway: casino money ${id} on ${network.id}: ${row.units} units reached ${row.address} in ${tx}`);
    });
    this.next.delete(id); this.shown.delete(network.id);
  }
}
