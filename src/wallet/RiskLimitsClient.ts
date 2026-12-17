// Наибольшая ставка по каждой игре от сервера: выбор ставки не предлагает суммы, которые сервер сейчас не примет.
import { API_CREDENTIALS, apiUrl } from '../network/apiBase';

const REFRESH_MS = 30_000;
let limits: Record<string, number> = {}, loadedAt = 0, pending: Promise<void> | undefined;

function valid(value: unknown): value is { games: Record<string, number> } {
  if (!value || typeof value !== 'object' || !('games' in value)) return false;
  const games = (value as { games: unknown }).games;
  return !!games && typeof games === 'object' && Object.values(games).every(v => Number.isSafeInteger(v) && (v as number) >= 10);
}

/** Обновляет лимиты не чаще раза в 30 секунд. Ошибка сети оставляет прежние лимиты: сервер всё равно проверяет ставку сам. */
export function refreshRiskLimits(force = false): Promise<void> {
  if (pending) return pending;
  if (!force && Date.now() - loadedAt < REFRESH_MS) return Promise.resolve();
  loadedAt = Date.now();
  pending = fetch(apiUrl('/api/risk/limits'), { credentials: API_CREDENTIALS, cache: 'no-store' })
    .then(response => response.ok ? response.json() : undefined)
    .then(value => { if (valid(value)) limits = { ...value.games }; })
    .catch(() => {})
    .finally(() => { pending = undefined; });
  return pending;
}

/** Наибольшая ставка игры в центах или undefined, если лимит для неё не задан. */
export function riskStakeMaximum(gameId: string): number | undefined {
  void refreshRiskLimits();
  const value = limits[gameId];
  return Number.isSafeInteger(value) && value >= 10 ? value : undefined;
}
