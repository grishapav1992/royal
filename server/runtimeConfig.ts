/**
 * Runtime configuration for the split deployment topology.
 *
 * A mirror serves the client bundle from its own domain and calls the backend
 * over a public API domain. The backend therefore serves only the API, the
 * sockets and the game module assets, and it accepts requests only from the
 * origins the owner declared. The session cookie travels from a mirror to the
 * API as a third-party cookie, so the cross-origin mode also decides the
 * cookie attributes.
 */

import { crossOriginEnabled, readAllowedOrigins } from './cors';

export type ServeMode = 'all' | 'api';

export interface RuntimeConfig {
  /** `all` serves the client bundle, `api` serves only the API, sockets and module assets. */
  serveMode: ServeMode;
  /** Number of trusted reverse proxy hops in front of this process. */
  trustProxyHops: number;
  /** The public origin of the canonical site. */
  publicOrigin: string;
  /** Whether plain HTTP requests are redirected to the public HTTPS origin. */
  requireHttpsRedirect: boolean;
  /** The origins that may send requests: the canonical site and every declared mirror. */
  allowedOrigins: string[];
  /** Whether the client runs on another domain than this API. */
  crossOrigin: boolean;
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
  if (serveMode === 'api' && !publicOrigin) throw new Error('An API-only host requires PUBLIC_ORIGIN of the canonical site');
  const allowedOrigins = readAllowedOrigins(env);
  const crossOrigin = crossOriginEnabled(env);
  if (crossOrigin && !allowedOrigins.length) throw new Error('The cross-origin mode requires at least one allowed origin');
  return { serveMode, trustProxyHops, publicOrigin, requireHttpsRedirect, allowedOrigins, crossOrigin };
}

/** The client bundle belongs to a mirror or a frontend host when the backend runs in API mode. */
export function servesClient(config: RuntimeConfig): boolean {
  return config.serveMode === 'all';
}
