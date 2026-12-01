/**
 * Runtime configuration for the split deployment topology.
 *
 * The frontend host keeps the public origin, TLS and the client bundle.
 * The backend host runs the API, the game sockets and the game module assets.
 * Both halves talk through one public origin, so the client keeps sending
 * same-origin requests with the `royal_session` cookie and the server keeps
 * checking `PUBLIC_ORIGIN` and `sec-fetch-site` without any CORS relaxation.
 */

export type ServeMode = 'all' | 'api';

export interface RuntimeConfig {
  /** `all` serves the client bundle, `api` serves only the API, sockets and module assets. */
  serveMode: ServeMode;
  /** Number of trusted reverse proxy hops in front of this process. */
  trustProxyHops: number;
  /** The public origin of the frontend host. */
  publicOrigin: string;
  /** Whether plain HTTP requests are redirected to the public HTTPS origin. */
  requireHttpsRedirect: boolean;
}

const SERVE_MODES: readonly ServeMode[] = ['all', 'api'];

export function readRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const rawMode = (env.ROYAL_SERVE_MODE ?? 'all').trim().toLowerCase();
  if (!SERVE_MODES.includes(rawMode as ServeMode)) throw new Error('ROYAL_SERVE_MODE must be "all" or "api"');
  const serveMode = rawMode as ServeMode;
  const rawHops = (env.ROYAL_TRUST_PROXY_HOPS ?? '1').trim();
  const trustProxyHops = Number(rawHops);
  if (!/^\d+$/.test(rawHops) || !Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 10) {
    throw new Error('ROYAL_TRUST_PROXY_HOPS must be an integer between 0 and 10');
  }
  const rawRedirect = (env.ROYAL_REQUIRE_HTTPS_REDIRECT ?? '').trim().toLowerCase();
  let requireHttpsRedirect: boolean;
  if (!rawRedirect) requireHttpsRedirect = serveMode === 'all';
  else if (rawRedirect === 'true') requireHttpsRedirect = true;
  else if (rawRedirect === 'false') requireHttpsRedirect = false;
  else throw new Error('ROYAL_REQUIRE_HTTPS_REDIRECT must be "true" or "false"');
  const publicOrigin = (env.PUBLIC_ORIGIN ?? '').trim();
  if (serveMode === 'api' && !publicOrigin) throw new Error('An API-only host requires PUBLIC_ORIGIN of the frontend host');
  return { serveMode, trustProxyHops, publicOrigin, requireHttpsRedirect };
}

/** The client bundle belongs to the frontend host when the backend runs in API mode. */
export function servesClient(config: RuntimeConfig): boolean {
  return config.serveMode === 'all';
}
