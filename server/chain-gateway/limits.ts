import type { DatabaseRow, PostgresDatabase } from '../database';
import { CryptoError } from '../crypto/config';
import { gameAccountId } from '../../src/shared/nileWallet';
import { inNetworkWords } from '../../src/shared/chainTron';
import { CHAIN_LIMIT_DEPOSIT_CEILING_UNITS, CHAIN_LIMIT_FLOOR_UNITS, CHAIN_LIMIT_GRACE_MS, CHAIN_LIMIT_NAMES, CHAIN_SHARE_FLOOR_UNITS, CHAIN_SHARE_START_UNITS,
  chainLimitAmount, chainLimitFault, chainShareUnits, chainUsd, type ChainLimitBound,
  type ChainLimitChange, type ChainLimitName, type ChainLimitTotal, type ChainLimitValue, type ChainLimitsStatus } from '../../src/shared/chainLimits';
import type { ChainGatewayConfig, ChainNetwork } from './config';
import type { SafeLimits } from './safe';

// The limits the owner changes in the cabinet. The settings file gives the number a limit starts with; the newest change of
// chain_limit_changes holds instead of it at once, in every process that reads it. Everything here reads the database each time: a change is
// one row, so nothing can keep an old number.
// What the cabinet cannot raise: the ceiling of all players in 24 hours (casinoDailyUnits of the settings file) and every limit of the payout
// module in the Safe. Under that ceiling the owner names the share of the network's money all players withdraw in a day (casino-share). A player's limit is at most both, so whoever steals the cabinet takes no more in a day than the two allow anyway.

const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
const min = (a: bigint, b: bigint) => a < b ? a : b;
/** Changes of one report; the payment service keeps them all. */
const ROWS = 25;
const DEPOSIT = '';

/** casinoShare: what all players withdraw in 24 hours, in percent of the money of the day (chainShareDay); null on a network that pays without a Safe. */
export interface ChainPayoutLimits { minUnits: bigint; maxUnits: bigint; playerDailyUnits: bigint; casinoShare: bigint | null }
/** The limits the payout module in the Safe was last seen with: null not read yet, undefined: the network pays without a Safe. */
export type ModuleLimits = (network: ChainNetwork) => SafeLimits | null | undefined;

export class ChainLimits {
  constructor(private db: PostgresDatabase, private config: ChainGatewayConfig, private now: () => number) {}

  private async latest(network: string, name: ChainLimitName): Promise<{ units: bigint; at: number } | null> {
    const row = await this.db.prepare('SELECT units,created_at FROM chain_limit_changes WHERE network=? AND name=? ORDER BY seq DESC LIMIT 1').get(network, name);
    return row ? { units: BigInt(row.units), at: Number(row.created_at) } : null;
  }

  /** The smallest deposit the cashier names now. */
  async depositMin(): Promise<bigint> {
    return (await this.latest(DEPOSIT, 'deposit-min'))?.units ?? this.config.minDepositUnits;
  }

  /**
   * The smallest amount credited now: the lowest of the numbers the cashier named in the last 24 hours. A transfer sent by the number the
   * player saw is credited by it, though the owner raised the number while it was on its way.
   */
  async creditMin(): Promise<bigint> {
    return (await this.grace()).units;
  }

  private async grace(): Promise<{ units: bigint; until: number | null }> {
    const current = await this.depositMin();
    const row = await this.db.prepare(`SELECT before_units,created_at FROM chain_limit_changes WHERE network=? AND name='deposit-min' AND created_at>?
      AND before_units<? ORDER BY before_units,created_at DESC LIMIT 1`).get(DEPOSIT, this.now() - CHAIN_LIMIT_GRACE_MS, String(current));
    return row ? { units: BigInt(row.before_units), until: Number(row.created_at) + CHAIN_LIMIT_GRACE_MS } : { units: current, until: null };
  }

  /**
   * The limits of a network's withdrawals. A player's limit set in the cabinet is also the largest single withdrawal: the player may take the
   * whole day at once. The total of all players stays above it whatever the cabinet says.
   */
  async payout(network: ChainNetwork): Promise<ChainPayoutLimits> {
    const settings = network.payout!;
    const least = await this.latest(network.id, 'payout-min'), day = await this.latest(network.id, 'player-day');
    const player = day && min(day.units, settings.casinoDailyUnits);
    return { minUnits: least?.units ?? settings.minUnits, maxUnits: player ?? settings.maxUnits, playerDailyUnits: player ?? settings.playerDailyUnits,
      casinoShare: settings.safe ? (await this.latest(network.id, 'casino-share'))?.units ?? CHAIN_SHARE_START_UNITS : null };
  }

  /** What a player withdraws in 24 hours by the settings file: the number of withdrawals counts too. */
  private startDay(network: ChainNetwork) {
    const settings = network.payout!, count = BigInt(this.config.playerDailyWithdrawals ?? 1);
    return min(min(settings.maxUnits * count, settings.playerDailyUnits), settings.casinoDailyUnits);
  }

  private async values(module: ModuleLimits): Promise<ChainLimitValue[]> {
    const bound = (units: bigint | null, reason: ChainLimitBound['reason']): ChainLimitBound => ({ units: units === null ? null : String(units), reason });
    const deposit = await this.latest(DEPOSIT, 'deposit-min'), grace = await this.grace(), least = deposit?.units ?? this.config.minDepositUnits;
    const values: ChainLimitValue[] = [{ name: 'deposit-min', network: DEPOSIT, networkName: '', units: String(least), startUnits: String(this.config.minDepositUnits),
      changedAt: deposit?.at ?? null, lowest: bound(CHAIN_LIMIT_FLOOR_UNITS, 'floor'), highest: bound(CHAIN_LIMIT_DEPOSIT_CEILING_UNITS, 'typo'), safe: null,
      graceUnits: grace.until === null ? null : String(grace.units), graceUntil: grace.until }];
    for (const network of this.config.networks) {
      const settings = network.payout;
      if (!settings) continue;
      const payoutMin = await this.latest(network.id, 'payout-min'), playerDay = await this.latest(network.id, 'player-day');
      const smallest = payoutMin?.units ?? settings.minUnits, day = playerDay ? min(playerDay.units, settings.casinoDailyUnits) : this.startDay(network);
      const safe = module(network);
      const count = safe ? BigInt(Math.min(safe.withdrawals, this.config.playerDailyWithdrawals ?? 1)) : 1n;
      // The largest single withdrawal in force (payout()): a smallest one above it would leave the players nothing to withdraw.
      const single = playerDay ? day : settings.maxUnits;
      const ceiling = safe ? min(safe.playerDay, safe.maximum * count) : null;
      const common = { network: network.id, networkName: network.name, graceUnits: null, graceUntil: null };
      values.push({ ...common, name: 'payout-min', units: String(smallest), startUnits: String(settings.minUnits), changedAt: payoutMin?.at ?? null,
        lowest: safe === null ? bound(null, 'safe') : safe && safe.minimum > CHAIN_LIMIT_FLOOR_UNITS ? bound(safe.minimum, 'safe') : bound(CHAIN_LIMIT_FLOOR_UNITS, 'floor'),
        highest: safe && safe.maximum < single ? bound(safe.maximum, 'safe') : bound(single, single < day ? 'single' : 'player-day'), safe: safe && safe.minimum > smallest ? String(safe.minimum) : null });
      values.push({ ...common, name: 'player-day', units: String(day), startUnits: String(this.startDay(network)), changedAt: playerDay?.at ?? null,
        lowest: bound(smallest, 'payout-min'),
        highest: safe === null ? bound(null, 'safe') : ceiling !== null && ceiling < settings.casinoDailyUnits ? bound(ceiling, 'safe') : bound(settings.casinoDailyUnits, 'casino'),
        safe: ceiling !== null && ceiling < day ? String(ceiling) : null });
      if (!settings.safe) continue;
      const changed = await this.latest(network.id, 'casino-share'), share = changed?.units ?? CHAIN_SHARE_START_UNITS, most = safe ? chainShareUnits(safe.casinoBps) : null;
      values.push({ ...common, name: 'casino-share', units: String(share), startUnits: String(CHAIN_SHARE_START_UNITS), changedAt: changed?.at ?? null,
        lowest: bound(CHAIN_SHARE_FLOOR_UNITS, 'share-floor'), highest: bound(most, 'safe'), safe: most !== null && most < share ? String(most) : null });
    }
    return values;
  }

  private totals(module: ModuleLimits): ChainLimitTotal[] {
    return this.config.networks.flatMap(network => {
      const settings = network.payout, safe = settings && module(network);
      return settings ? [{ network: network.id, networkName: network.name, units: String(settings.casinoDailyUnits),
        safeUnits: safe ? String(safe.casinoDay) : null, delaySeconds: settings.safe?.delay ?? null }] : [];
    });
  }

  private change(row: DatabaseRow): ChainLimitChange {
    const network = String(row.network);
    return { id: String(row.command_id), name: String(row.name) as ChainLimitName, network, networkName: this.config.networks.find(n => n.id === network)?.name ?? network,
      beforeUnits: String(row.before_units), units: String(row.units), actorId: String(row.actor_id), reason: String(row.reason), at: Number(row.created_at) };
  }

  /** The limits in force, how far the cabinet may move each now, and the latest changes, for the owner's report. */
  async status(module: ModuleLimits): Promise<ChainLimitsStatus> {
    const rows = await this.db.prepare(`SELECT * FROM chain_limit_changes ORDER BY seq DESC LIMIT ${ROWS}`).all();
    const total = await this.db.prepare('SELECT count(*) AS n FROM chain_limit_changes').get();
    return { values: this.config.enabled ? await this.values(module) : [], totals: this.config.enabled ? this.totals(module) : [],
      changes: rows.map(row => this.change(row)), changeTotal: Number(total?.n ?? 0) };
  }

  /**
   * The owner changes one limit: { commandId, name, network, fromUnits, units, reason }. fromUnits is the number the owner saw: another one in
   * force refuses the change, so two open pages never undo each other unseen. Idempotent per command. Payouts and deposits already accepted
   * keep the terms they were accepted by.
   */
  async set(actorId: string, value: unknown, module: ModuleLimits): Promise<{ change: ChainLimitChange; replayed: boolean }> {
    const v = value as Record<string, unknown>, invalid = () => fail(400, 'Некорректный запрос владельца.');
    const amount = (raw: unknown): raw is string => typeof raw === 'string' && /^[1-9]\d{0,12}$/.test(raw);
    if (!gameAccountId(actorId) || !v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'commandId,fromUnits,name,network,reason,units'
      || !gameAccountId(v.commandId) || !CHAIN_LIMIT_NAMES.includes(v.name as ChainLimitName) || typeof v.network !== 'string' || !amount(v.fromUnits) || !amount(v.units)
      || typeof v.reason !== 'string' || v.reason.length > 500 || /[\x00-\x1f\x7f]/.test(v.reason)) invalid();
    const commandId = v.commandId as string, name = v.name as ChainLimitName, network = v.network as string, units = BigInt(v.units as string), reason = (v.reason as string).trim();
    return this.db.transaction(async () => {
      const prior = await this.db.prepare('SELECT * FROM chain_limit_changes WHERE command_id=?').get(commandId);
      if (prior) {
        if (prior.network !== network || prior.name !== name || BigInt(prior.units) !== units || String(prior.before_units) !== v.fromUnits || prior.actor_id !== actorId
          || prior.reason !== reason) fail(409, 'Номер действия уже использован с другими параметрами.');
        return { change: this.change(prior), replayed: true };
      }
      const limit = (await this.values(module)).find(l => l.name === name && l.network === network);
      if (!limit) return fail(400, 'Такого лимита нет в настройках шлюза.');
      if (limit.units !== v.fromUnits) fail(409, `Лимит уже изменили, сейчас ${chainLimitAmount(name, limit.units, chainUsd)}. Обнови страницу и проверь число.`);
      const said = chainLimitFault(limit, units, chainUsd), fault = said && inNetworkWords(limit.network, said);
      if (fault) fail(400, fault);
      await this.db.prepare('INSERT INTO chain_limit_changes(command_id,network,name,before_units,units,actor_id,reason,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(commandId, network, name, limit.units, String(units), actorId, reason, this.now());
      return { change: this.change((await this.db.prepare('SELECT * FROM chain_limit_changes WHERE command_id=?').get(commandId))!), replayed: false };
    }, { lockKey: 'chain-limits' });
  }
}
