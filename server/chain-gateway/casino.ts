import type { DatabaseRow, PostgresDatabase } from '../database';
import { CryptoError } from '../crypto/config';
import type { CryptoStore } from '../crypto/store';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { casinoFree, type ChainCasinoBlock, type ChainCasinoNetwork, type ChainCasinoView, type ChainCasinoWithdrawal } from '../../src/shared/chainCasino';
import { checksumAddress } from './address';
import { isTestNetwork, payoutsOpen, type ChainNetwork } from './config';
import type { ChainDepositStore } from './deposits';
import { payoutDestination } from './payout-checks';
import { payoutUsd, type ChainPayouts } from './payouts';
import { ChainRpcError } from './rpc';
import { MODULE_SELECTORS, readSafeLimits, readSafeOwners, SAFE_SELECTORS } from './safe';
import { EXECUTION_SUCCESS_TOPIC, ownerSignatures, SAFE_NONCE, SAFE_THRESHOLD, safeExecCall, safeLookup, SafeServiceSilent, safeTransactionHash, transactionFile,
  transactionHashCall, type SafeFound, type SafeLookup } from './safe-owner';
import type { GasSigner } from './signer';
import { signedRaw, signingDigest, transactionHash, transferCall, word, type SweepTxFields } from './transaction';

// «Деньги казино»: the owner takes the casino's own money out of the Safe (owner decision of 23.12.2026: every time by the signature of the
// phone). The cabinet asks for an amount and an address, the phone signs that one transfer on the site of Safe, and this service finds the
// signature, checks it and sends the transfer. The server holds no right to this money: without the signature of the owners of the Safe
// nothing leaves, whoever controls the cabinet or this process. The key that sends pays the network fee and can do nothing else.
//
// No more than the casino owns can be asked for: what its Safe holds, less the players' money (in the cashier, in withdrawals and in the
// games) and less what the payout module always leaves in the Safe. Counted when asked and again right before sending. The phone itself
// can still send anything past the cabinet: it owns the Safe.
//
// Nothing moves in the ledger: what the casino has is what its Safe holds. A transfer on its way is taken off by ChainReserve.recorded.

/** The site of Safe for a network: how its links name the network, and where it keeps the signatures. */
export interface SafeSite { prefix: string; look: SafeLookup }
const SITES: Record<string, { prefix: string; service: string }> = { base: { prefix: 'base', service: 'base' }, 'base-sepolia': { prefix: 'basesep', service: 'basesep' } };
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
/** Gas of one transfer from the Safe at most: about 90 thousand with one signature. */
const MAX_GAS = 300_000n;
const SEND_AGAIN_MS = 30_000, FINAL_CHECK_MS = 60_000;
const RECEIPT_LOGS = 1_000;
const ROLES = ['primary', 'secondary'] as const;
const OPEN = "('signing','sending','mined')";
const max = (a: bigint, b: bigint) => a > b ? a : b;
const min = (a: bigint, b: bigint) => a < b ? a : b;
const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
const usdc = (units: bigint) => payoutUsd(units, 'down') + ' USDC';
const SILENT = 'Сеть сейчас не отвечает. Ничего не отправлено, повтори через минуту.';

type Money = { safe: bigint; reserve: bigint; held: bigint };

export class ChainCasino {
  private looked = new Map<string, number>();
  private next = new Map<string, { at: number; sendAt: number }>();
  private shown = new Map<string, { at: number; won: bigint | undefined; value: Promise<Pick<ChainCasinoNetwork, 'freeUnits' | 'safeUnits' | 'reserveUnits' | 'sender' | 'block'>> }>();
  private stopped = false;

  constructor(private chain: ChainDepositStore, private wallet: CryptoStore, private payouts: Pick<ChainPayouts, 'rpc' | 'ownAddress' | 'walletUnits' | 'l1Fee'>,
    private signer: GasSigner | null, private site: (network: ChainNetwork) => SafeSite | null = safeSite, private now: () => number = Date.now,
    private log: (message: string) => void = message => console.log(message)) {
    for (const network of this.networks) {
      const taken = [this.chain.config.gasPayer, network.payout!.treasury, network.payout!.safe!.module, network.factory];
      if (signer && taken.includes(signer.address)) throw new Error('The key of CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE must be a key of its own, used for nothing else');
    }
  }

  stop() { this.stopped = true; }
  private get db(): PostgresDatabase { return this.wallet.db; }
  /** The networks whose casino wallet is a Safe: only there the phone of the owner signs. */
  private get networks() { return this.chain.config.enabled ? this.chain.config.networks.filter(n => n.payout?.safe) : []; }
  private network(id: unknown): ChainNetwork {
    return this.networks.find(n => n.id === id) ?? fail(404, 'В этой сети деньги казино лежат не в Safe.');
  }

  /** Why nothing can be taken in this network at all, whatever the amount. */
  private async block(network: ChainNetwork): Promise<ChainCasinoBlock | null> {
    if (!this.site(network)) return 'site';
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
  private async money(network: ChainNetwork): Promise<Money> {
    const { treasury, safe } = network.payout!, rpc = this.payouts.rpc(network);
    const [units, held, limits] = await Promise.all([this.payouts.walletUnits(network, treasury),
      this.wallet.casinoHeld().catch(() => { throw new Error('the wallets of the casino do not answer'); }),
      Promise.all(ROLES.map(role => rpc[role].call(safe!.module, MODULE_SELECTORS.limits)))]);
    return { safe: units, held, reserve: limits.map(answer => readSafeLimits(answer).reserve).reduce(max) };
  }

  /** The fee of the network for the key that sends: its coin and what one sending may take at the highest price of the settings. */
  private async sender(network: ChainNetwork): Promise<ChainCasinoNetwork['sender']> {
    if (!this.signer) return null;
    const address = checksumAddress(this.signer.address);
    try {
      const fields = this.fields(network, 0n, transferCall(this.signer.address, 1n), '0x' + '11'.repeat(65), network.payout!.maxFeeWei, MAX_GAS / 2n);
      const [wei, data] = await Promise.all([this.payouts.rpc(network).primary.balance(this.signer.address), this.payouts.l1Fee(network, fields)]);
      return { address, wei: String(wei), needWei: String(fields.gasLimit * fields.maxFee + data * 2n) };
    } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      return { address, wei: null, needWei: null };
    }
  }
  private fields(network: ChainNetwork, nonce: bigint, call: string, signatures: string, tip: bigint, gasLimit: bigint): SweepTxFields {
    // The most the settings allow: the network takes only the price of its block, and the transfer is never stuck for a price that rose.
    const maxFee = network.payout!.maxFeeWei;
    return { type: 2, chainId: BigInt(network.chainId), nonce, tip: min(tip, maxFee), maxFee, gasLimit, to: network.payout!.treasury,
      data: safeExecCall(network.tokens[0].contract, call, signatures) };
  }

  private view(row: DatabaseRow): ChainCasinoWithdrawal {
    const network = this.chain.config.networks.find(n => n.id === row.network), address = checksumAddress(String(row.address));
    const signing = row.state === 'signing', units = String(row.units);
    return { id: String(row.id), network: String(row.network), networkName: network?.name ?? String(row.network), units, address, reason: String(row.reason),
      actorId: String(row.actor_id), state: row.state as ChainCasinoWithdrawal['state'], safeNonce: Number(row.safe_nonce), safeHash: String(row.safe_hash),
      txHash: row.tx_hash as string | null, note: row.note as ChainCasinoWithdrawal['note'], createdAt: Number(row.created_at),
      sentAt: row.sent_at === null ? null : Number(row.sent_at), endedAt: row.ended_at === null ? null : Number(row.ended_at),
      ...(signing ? { file: transactionFile({ chainId: Number(row.chain_id), safe: checksumAddress(String(row.safe)), to: checksumAddress(String(row.token)),
        data: transferCall(String(row.address), BigInt(units)), name: 'Вывод денег казино', description: `${usdc(BigInt(units))} на ${address}`,
        createdAt: Number(row.created_at) }) } : {}) };
  }
  private async row(id: string) { return this.db.prepare('SELECT * FROM chain_casino_withdrawals WHERE id=?').get(id); }

  /** The tab «Деньги казино»: what can be taken in each network, the request that is open there and the latest ones. */
  async report(wonUnits: bigint | undefined): Promise<ChainCasinoView> {
    await this.chain.ready;
    const networks = await Promise.all(this.networks.map(async (network): Promise<ChainCasinoNetwork> => {
      const site = this.site(network), safe = checksumAddress(network.payout!.treasury);
      const open = await this.db.prepare(`SELECT * FROM chain_casino_withdrawals WHERE network=? AND state IN ${OPEN}`).get(network.id);
      return { id: network.id, name: network.name, ...(isTestNetwork(network.id, network.chainId) ? { test: true } : {}), token: network.tokens[0].symbol, safe,
        safeLink: site && `${site.prefix}:${safe}`, ...await this.reading(network, wonUnits), open: open ? this.view(open) : null };
    }));
    const recent = await this.db.prepare('SELECT * FROM chain_casino_withdrawals ORDER BY created_at DESC,id DESC LIMIT ' + ROWS).all();
    const total = (await this.db.prepare('SELECT count(*) AS n FROM chain_casino_withdrawals').get())!;
    return { networks, recent: recent.map(row => ({ ...this.view(row), file: undefined })), total: Number(total.n), generatedAt: this.now() };
  }
  private reading(network: ChainNetwork, won: bigint | undefined) {
    const last = this.shown.get(network.id);
    if (last && last.won === won && this.now() - last.at < SHOWN_MS) return last.value;
    const value = (async () => {
      const block = await this.block(network), sender = await this.sender(network);
      try {
        const money = await this.money(network), own = await this.wallet.casinoOwn(money.held, won, async units => units);
        return { block: block ?? (own === null ? 'games' as const : null), freeUnits: own === null ? null : String(casinoFree(money.safe, own, money.reserve)),
          safeUnits: String(money.safe), reserveUnits: String(money.reserve), sender };
      } catch (error) {
        this.log(`Chain gateway: the casino's own money on ${network.id} is not known now: ${error instanceof Error ? error.message : 'unknown'}`);
        return { block: block ?? 'silent' as const, freeUnits: null, safeUnits: null, reserveUnits: null, sender };
      }
    })();
    this.shown.set(network.id, { at: this.now(), won, value });
    return value;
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
    if (block === 'halted') fail(409, 'Сеть остановлена. Сначала разбери остановку во вкладке «Шлюз».');
    if (block) fail(409, 'Вывод денег казино в этой сети сейчас недоступен.');
  }
  private refuseOver(units: bigint, own: bigint | null, money: Money) {
    if (own === null) return fail(409, 'Выигрыши игроков в играх сейчас не проверить. Ничего не отправлено, повтори через минуту.');
    const free = casinoFree(money.safe, own, money.reserve);
    if (units > free) fail(409, `Столько забрать нельзя: сейчас свободно ${usdc(free)}. Остальное в Safe нужно игрокам или остаётся там по лимиту Safe.`);
  }

  /** «Забрать»: { commandId, network, address, units, reason }. commandId makes it idempotent. Nothing is sent: the phone signs first. */
  async request(actorId: string, value: unknown, wonUnits: bigint | undefined) {
    await this.chain.ready;
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'address,commandId,network,reason,units' || !gameAccountId(v.commandId)
      || typeof v.network !== 'string' || !nileUnits(v.units) || v.units === '0' || v.units.length > 15 || typeof v.reason !== 'string' || v.reason.length > 500
      || /[\x00-\x1f\x7f]/.test(v.reason)) return fail(400, 'Укажи сумму и адрес.');
    const id = v.commandId as string, units = BigInt(v.units), network = this.network(v.network), reason = v.reason;
    const destination = payoutDestination(v.address);
    if ('fault' in destination) return fail(400, destination.fault === 'checksum' ? 'В адресе ошибка: не сходится контрольная сумма. Скопируй адрес из кошелька заново.'
      : 'Адрес должен начинаться с 0x и содержать 40 символов 0-9 и a-f.');
    const { address } = destination;
    if (units % 10_000n) fail(400, 'Сумма указывается с точностью до цента.');
    const same = (row: DatabaseRow) => row.actor_id === actorId && row.network === network.id && row.address === address && String(row.units) === String(units);
    const prior = await this.row(id);
    if (prior) return same(prior) ? { ...this.view(prior), replayed: true } : fail(409, 'Номер действия уже использован с другими параметрами.');
    await this.refuseBlocked(network);
    if (address === this.signer!.address || await this.payouts.ownAddress(network, address, actorId)) {
      fail(400, 'Это адрес самой кассы или адрес пополнения игрока. Укажи адрес своего кошелька.');
    }
    const token = network.tokens[0].contract, safe = network.payout!.treasury, call = transferCall(address, units);
    await this.asked(async () => {
      const money = await this.money(network), nonce = await this.nonce(network);
      const hash = safeTransactionHash(network.chainId, safe, token, call, nonce);
      const counted = await this.both(network, safe, transactionHashCall(token, call, nonce));
      if (counted !== hash) fail(409, 'Хеш операции не совпал с тем, что считает сам Safe. Ничего не создано, ничего не подписывай.');
      await this.wallet.casinoOwn(money.held, wonUnits, async own => {
        this.refuseOver(units, own, money);
        const at = this.now();
        const { changes } = await this.db.prepare(`INSERT INTO chain_casino_withdrawals(id,actor_id,network,chain_id,safe,token,address,units,reason,state,safe_nonce,safe_hash,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,'signing',?,?,?) ON CONFLICT DO NOTHING`).run(id, actorId, network.id, network.chainId, safe, token, address, String(units), reason,
          String(nonce), hash, at);
        if (!changes) fail(409, 'В этой сети уже есть незаконченный вывод денег казино. Закончи его или отмени.');
        await this.chain.recordAlert({ network: network.id, code: 'casino-request', subject: id, params: { units: String(units), address: checksumAddress(address) } },
          `Chain gateway: the owner asked for ${units} units of the casino's own money on ${network.id} to ${address} (${id})`);
      });
    });
    return { ...this.view((await this.row(id))!), replayed: false };
  }

  private async nonce(network: ChainNetwork) {
    const answer = await this.both(network, network.payout!.treasury, SAFE_NONCE);
    if (answer === null || !/^0x[0-9a-f]{64}$/.test(answer)) return fail(409, 'Узлы сети отвечают по-разному. Ничего не отправлено, повтори через минуту.');
    return BigInt(answer);
  }

  private async open(id: unknown): Promise<DatabaseRow> {
    if (!gameAccountId(id)) fail(400, 'Некорректный номер вывода.');
    return await this.row(id as string) ?? fail(404, 'Такого вывода нет.');
  }

  /** «Проверить подпись и отправить»: finds the signature of the phone, checks everything again, saves the transaction and sends it. */
  async send(value: unknown, wonUnits: bigint | undefined): Promise<ChainCasinoWithdrawal> {
    await this.chain.ready;
    const row = await this.open((value as { id?: unknown } | null)?.id), id = String(row.id);
    if (row.state !== 'signing') return this.view(row);
    const at = this.now();
    if (at - (this.looked.get(id) ?? 0) < LOOK_AGAIN_MS) fail(429, 'Подожди несколько секунд и проверь ещё раз.');
    this.looked.set(id, at);
    const network = this.network(row.network), units = BigInt(row.units), hash = String(row.safe_hash);
    await this.refuseBlocked(network);
    // Another Safe or token in the settings than the phone was asked to sign for.
    if (row.safe !== network.payout!.treasury || row.token !== network.tokens[0].contract || Number(row.chain_id) !== network.chainId) {
      fail(409, 'Настройки сети изменились после заявки. Отмени её и создай новую.');
    }
    await this.asked(async () => {
      const nonce = await this.nonce(network), number = BigInt(row.safe_nonce);
      const found = await this.site(network)!.look(hash).catch((error): SafeFound => {
        if (!(error instanceof SafeServiceSilent)) throw error;
        return fail(409, error.busy ? 'Сайт Safe просит подождать. Проверь ещё раз через минуту.' : 'Сайт Safe не ответил. Проверь ещё раз через минуту.');
      });
      if (nonce > number) return this.carried(network, id, hash, found.executed);
      if (nonce < number) fail(409, 'Узел сети отстаёт. Ничего не отправлено, повтори через минуту.');
      const safe = network.payout!.treasury, token = network.tokens[0].contract, call = transferCall(String(row.address), units);
      const [list, needed] = await Promise.all([this.both(network, safe, SAFE_SELECTORS.getOwners), this.both(network, safe, SAFE_THRESHOLD)]);
      const owners = list === null ? null : readSafeOwners(list), threshold = needed && /^0x[0-9a-f]{64}$/.test(needed) ? BigInt(needed) : 0n;
      if (!owners?.length || threshold < 1n || threshold > BigInt(owners.length)) return fail(409, 'Владельцев Safe сейчас не прочитать. Ничего не отправлено, повтори через минуту.');
      const signatures = ownerSignatures(found.signatures, owners, Number(threshold), hash);
      if (!signatures) return fail(409, `Подписи пока нет. Подпиши на сайте Safe операцию с номером ${number} и проверь ещё раз. Если подписал только что, подожди минуту.`);
      const sender = this.signer!, data = safeExecCall(token, call, signatures), rpc = this.payouts.rpc(network);
      const tried = await Promise.all(ROLES.map(role => rpc[role].call(safe, data, sender.address))).catch(error => {
        if (error instanceof ChainRpcError && error.reason === 'reverted') return fail(409, 'Safe не принимает этот перевод сейчас. Ничего не отправлено. Отмени заявку и создай новую.');
        throw error;
      });
      if (tried.some(answer => answer !== '0x' + word(1n))) fail(409, 'Safe не принимает этот перевод сейчас. Ничего не отправлено. Отмени заявку и создай новую.');
      const fields = await this.price(network, call, signatures, data);
      const raw = signedRaw(fields, sender.sign(signingDigest(fields))), sent = transactionHash(raw), money = await this.money(network);
      const saved = await this.wallet.casinoOwn(money.held, wonUnits, async own => {
        this.refuseOver(units, own, money);
        return (await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='sending',tx_hash=?,tx_raw=?,tx_nonce=?,note=NULL,sent_at=? WHERE id=? AND state='signing'`)
          .run(sent, raw, String(fields.nonce), this.now(), id)).changes > 0;
      });
      if (!saved) return;
      this.log(`Chain gateway: casino money ${id} on ${network.id}: signed by the owners of the Safe, sending ${sent}`);
      this.next.set(id, { at: 0, sendAt: this.now() + SEND_AGAIN_MS });
      await this.broadcast(network, raw, sent);
    });
    this.shown.delete(network.id);
    return this.view((await this.row(id))!);
  }

  /** The number of the Safe is behind the request: somebody carried out this very operation («Execute» on the site), or another one. */
  private async carried(network: ChainNetwork, id: string, hash: string, executed: string | null) {
    const block = executed && await this.executed(network, executed, hash);
    if (!block) {
      return fail(409, 'Операция с этим номером в Safe уже выполнена, но этот ли перевод, пока не видно. Проверь ещё раз через минуту. '
        + 'Если выполнялась другая операция, отмени заявку и создай новую.');
    }
    await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='mined',tx_hash=?,note=NULL,sent_at=?,mined_at=? WHERE id=? AND state='signing'`)
      .run(executed, this.now(), this.now(), id);
    this.log(`Chain gateway: casino money ${id} on ${network.id}: carried out from outside in ${executed}`);
  }
  /** The block where `tx` carried out the Safe transaction `hash`, by both providers; null when it did not, or not both say so. */
  private async executed(network: ChainNetwork, tx: string, hash: string): Promise<bigint | null> {
    const receipts = await this.receipts(network, tx);
    if (receipts.some(r => !r?.status || !r.logs.some(log => log.topics[1] === hash))) return null;
    return receipts[0]!.blockHash === receipts[1]!.blockHash ? receipts[0]!.blockNumber : null;
  }
  private receipts(network: ChainNetwork, tx: string) {
    const rpc = this.payouts.rpc(network);
    return Promise.all(ROLES.map(role => rpc[role].receipt(tx, network.payout!.treasury, RECEIPT_LOGS, [EXECUTION_SUCCESS_TOPIC])));
  }

  private async price(network: ChainNetwork, call: string, signatures: string, data: string): Promise<SweepTxFields> {
    const rpc = this.payouts.rpc(network), sender = this.signer!.address, settings = network.payout!;
    const [estimate, fees, wei, ...nonces] = await Promise.all([rpc.primary.estimateGas(sender, settings.treasury, data), rpc.primary.fees('eip1559'), rpc.primary.balance(sender),
      ...ROLES.map(role => rpc[role].nonce(sender, 'latest')), rpc.primary.nonce(sender, 'pending')] as const);
    if (nonces.some(n => n !== nonces[0])) fail(409, 'Прошлая отправка с этого ключа ещё не в блоке. Повтори через минуту.');
    if (fees.nextBase === null) throw new ChainRpcError('Invalid fee history');
    const tip = min(max(fees.tip ?? 0n, settings.minTipWei), settings.maxFeeWei), gasLimit = min(estimate * 13n / 10n + 5_000n, MAX_GAS);
    if (estimate > MAX_GAS || fees.nextBase + tip > settings.maxFeeWei) fail(409, 'Комиссия сети сейчас выше предела из настроек. Ничего не отправлено, повтори позже.');
    const fields = this.fields(network, nonces[0], call, signatures, tip, gasLimit), need = gasLimit * fields.maxFee + await this.payouts.l1Fee(network, fields) * 2n;
    if (wei < need) {
      const eth = (value: bigint) => (Number(value / 10n ** 12n) / 1e6).toFixed(6).replace('.', ',');
      fail(409, `На ключе отправки ${checksumAddress(sender)} не хватает ETH на комиссию: есть ${eth(wei)}, нужно ${eth(need + 10n ** 12n)}. Пополни его и проверь ещё раз.`);
    }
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

  /** «Отменить»: before anything is sent. A signature already given stays on the site of Safe, which the cabinet tells. */
  async cancel(value: unknown): Promise<ChainCasinoWithdrawal> {
    await this.chain.ready;
    const row = await this.open((value as { id?: unknown } | null)?.id), id = String(row.id);
    if (row.state === 'cancelled') return this.view(row);
    const { changes } = await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='cancelled',ended_at=? WHERE id=? AND state='signing'`).run(this.now(), id);
    if (!changes) fail(409, 'Перевод уже отправлен в сеть, отменить его нельзя.');
    return this.view((await this.row(id))!);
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

  private async follow(network: ChainNetwork, row: DatabaseRow, next: { at: number; sendAt: number }) {
    const id = String(row.id), tx = String(row.tx_hash), rpc = this.payouts.rpc(network), receipts = await this.receipts(network, tx);
    const where = `WHERE id=? AND state IN ('sending','mined') AND tx_hash=?`;
    const back = async (note: 'reverted' | 'lost') => {
      await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='signing',tx_hash=NULL,tx_raw=NULL,tx_nonce=NULL,sent_at=NULL,mined_at=NULL,note=?,failed_hash=? ${where}`).run(note, tx, id, tx);
      this.next.delete(id); this.shown.delete(network.id);
      this.log(`Chain gateway: casino money ${id} on ${network.id}: ${tx} did not go through (${note}); the request waits for the owner`);
    };
    if (receipts.every(r => r === null)) {
      if (row.state === 'mined') await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='sending',mined_at=NULL ${where} AND tx_raw IS NOT NULL`).run(id, tx);
      // Its number is used up in the final blocks of both providers and neither knows it: these bytes can never get into a block.
      // Carried out from outside in a block that is gone: the Safe is at the number of the request again.
      if (row.tx_raw === null) return await this.nonce(network) <= BigInt(row.safe_nonce) ? back('lost') : undefined;
      if (this.signer) {
        const used = await Promise.all(ROLES.map(role => rpc[role].nonce(this.signer!.address, 'finalized')));
        if (used.every(n => n > BigInt(row.tx_nonce))) return back('lost');
      }
      if (this.now() >= next.sendAt) { next.sendAt = this.now() + SEND_AGAIN_MS; await this.broadcast(network, String(row.tx_raw), tx); }
      return;
    }
    if (receipts.some(r => r === null) || receipts[0]!.blockHash !== receipts[1]!.blockHash) return;
    const block = receipts[0]!.blockNumber, heads = await Promise.all(ROLES.map(role => rpc[role].finalized())), final = heads.every(h => h.number >= block);
    const done = receipts.every(r => r!.status && r!.logs.some(log => log.topics[1] === row.safe_hash));
    if (final && !done) return back('reverted');
    if (!final) {
      next.at = this.now() + FINAL_CHECK_MS;
      if (done && row.state === 'sending') { await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='mined',mined_at=? ${where}`).run(this.now(), id, tx); this.shown.delete(network.id); }
      return;
    }
    await this.db.transaction(async () => {
      const { changes } = await this.db.prepare(`UPDATE chain_casino_withdrawals SET state='done',mined_at=coalesce(mined_at,?),ended_at=? ${where}`)
        .run(this.now(), this.now(), id, tx);
      if (changes) await this.chain.recordAlert({ network: network.id, code: 'casino-paid', subject: id, params: { units: String(row.units), address: checksumAddress(String(row.address)), tx } },
        `Chain gateway: casino money ${id} on ${network.id}: ${row.units} units reached ${row.address} in ${tx}`);
    });
    this.next.delete(id); this.shown.delete(network.id);
  }
}
