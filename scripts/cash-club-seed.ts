import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { AccountStore } from '../server/accounts';

// The local stand of games against other players and gifts with the money of the cashier (scripts/pvp-local.ts with PVP_CASH=1).
// The payment service is a stand-in that knows every deposit as final; the balances are in the temporary database of the stand.

const units = (usd: number) => String(usd * 1_000_000);

/** Gives the players 200 $ of the cashier, the last one also a club fine, the others free spins and a code. Answers the settings of the game server. */
export async function seedCash(accounts: AccountStore, players: string[]) {
  const { PostgresDatabase } = await import('../server/database');
  const { CashGames } = await import('../server/cash/store');
  const { PromoStore } = await import('../server/promo/store');
  const db = new PostgresDatabase('royal_cash'), cash = new CashGames({} as never, { db }); await cash.ready;
  for (const id of players) await cash.deposit(id, createHash('sha256').update(randomUUID()).digest('hex'), BigInt(units(200)));
  const game = accounts.progression.db, lucky = players.slice(0, -1);
  const grant = (player: string, count: number, usd: number) => game.prepare(`INSERT INTO progression_rewards(id,account_id,location_id,milestone_id,policy_version,type,level,game_id,count,remaining,nominal_units,currency,rules_version,created_at,pool_id)
    VALUES(?,?,?,?,'promo-v1','free_spins',5,'',?,?,?,?,1,?,'royal-slots-v1')`).run(randomUUID(), player, accounts.progression.locationId, 'stand:' + randomUUID(), count, count, units(usd), accounts.progression.environment, Date.now());
  for (const player of lucky) { await grant(player, 5, 0.1); await grant(player, 5, 5); }
  const promo = new PromoStore(game, { prerequisite: accounts.ready }); await promo.ready;
  const campaign = await promo.createCampaign(randomUUID(), { id: randomUUID(), code: 'STAND', type: 'freespin_instant', title: 'Вращения стенда', description: '', freeSpinCount: 10,
    freeSpinStakeUnits: units(0.1), bonusPercent: null, maxBonusCents: null, minDepositCents: 0, maxDepositCents: null, depositWindowHours: null, validUntil: Date.now() + 7 * 86_400_000 } as never);
  await promo.issue(randomUUID(), { id: randomUUID(), campaignId: campaign.id, players: lucky });
  await accounts.clubSanctions.ready;
  await game.prepare('INSERT INTO club_sanctions(account_id,episode_id,expires_at,amount_cents,revision) VALUES(?,?,?,?,1)').run(players.at(-1)!, randomUUID(), Date.now() + 3_600_000, 1000);
  await db.close();

  const wallet = { state: 'enabled', provider: 'nowpayments', asset: 'USDT', scale: 6, balanceUnits: '0', reservedUnits: '0', withdrawalsEnabled: true, gamesEnabled: false,
    ready: true, maxStakeUnits: { 'royal-coins': '0', 'royal-roulette': '0' }, operations: [], rounds: [] };
  const service = createServer((req, res) => {
    const answer = req.url?.endsWith('/chain/unsettled') ? { units: '0' } : req.url?.endsWith('/snapshot') ? wallet : null;
    res.writeHead(answer ? 200 : 503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answer ?? { error: 'Стенд этого не умеет.' }));
  }).listen(0, '127.0.0.1');
  await once(service, 'listening');
  return { stop: () => { service.closeAllConnections(); service.close(); }, env: { CASH_GAMES_ENABLED: 'true', PAYMENTS_SERVICE_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}/`,
    PAYMENTS_REQUEST_SECRET: 'a'.repeat(64), PAYMENTS_EVENT_SECRET: 'b'.repeat(64) } };
}
