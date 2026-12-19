/**
 * The address of the backend for the mirror topology.
 *
 * A mirror serves the client bundle from its own domain and calls the backend
 * over a public API domain. The address is fixed at build time, so every
 * mirror runs the same verified bytes and the backend can refuse any origin
 * that the owner did not declare.
 *
 * With no configured origin the client talks to its own host, which keeps the
 * monolithic deployment and the local development proxy working unchanged.
 */
import { CASH_LIMITS_PATH, CASH_WALLET_PATH, PLAY_LIMITS_PATH, PLAY_WALLET_PATH } from '../shared/cashBalance';

/** The build environment of the client. The server side replay has no build environment. */
function buildEnvironment(): Record<string, string | undefined> {
  return ((import.meta as unknown as { env?: Record<string, string | undefined> }).env) ?? {};
}

const configured = String(buildEnvironment().VITE_API_ORIGIN ?? '').trim();

/** The public API origin, empty when the client talks to its own host. */
export const API_ORIGIN = configured.replace(/\/+$/, '');

/** Whether the backend lives on another origin than the page. */
export const CROSS_ORIGIN = API_ORIGIN !== '' && API_ORIGIN !== (typeof location === 'undefined' ? '' : location.origin);

/** The credential mode an API call needs to carry the session cookie. */
export const API_CREDENTIALS: RequestCredentials = CROSS_ORIGIN ? 'include' : 'same-origin';

/** The games on this page use the money of the cashier (src/wallet/GameMoney.ts decides). */
let cashGames = false;
export const cashGamesShown = () => cashGames;
export function showCashGames(shown: boolean) { cashGames = shown; }

/**
 * The absolute address of an API path. The games always ask for their usual addresses; while the page shows the money of the cashier, the
 * same requests go to the addresses of that balance, also from game modules built before it existed: they use the apiUrl of this page.
 */
export function apiUrl(path: string): string {
  return API_ORIGIN + (cashGames ? cashPath(path) : path);
}
function cashPath(path: string) {
  for (const [play, cash] of [[PLAY_WALLET_PATH, CASH_WALLET_PATH], [PLAY_LIMITS_PATH, CASH_LIMITS_PATH]]) {
    if (path.startsWith(play) && /^(?:[/?]|$)/.test(path.slice(play.length))) return cash + path.slice(play.length);
  }
  return path;
}

type StorageAccessDocument = Document & {
  requestStorageAccess?: () => Promise<void>;
};

/**
 * Ask the browser for storage access before the session cookie is needed.
 *
 * A session cookie of the API domain is a third-party cookie on a mirror with
 * another domain. Safari and Firefox block such cookies until the page asks
 * for storage access, and the request has to happen inside a user gesture.
 */
export async function grantStorageAccess(): Promise<boolean> {
  if (!CROSS_ORIGIN || typeof document === 'undefined') return false;
  const storage = document as StorageAccessDocument;
  if (!storage.requestStorageAccess) return false;
  try {
    // The request comes first, because a browser only accepts it while the user gesture is alive.
    // A granted access resolves without a prompt.
    await storage.requestStorageAccess();
    return true;
  } catch {
    // A refused or unsupported request leaves the session to a fresh login on this mirror.
    return false;
  }
}
