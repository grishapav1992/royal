import type { Client } from '@colyseus/core';
import { WebSocketTransport, type TransportOptions } from '@colyseus/ws-transport';
import type WebSocket from 'ws';

/** Unsent bytes one connection may keep in the memory of the server. The full state of a full room is far below it. */
export const MAX_UNSENT_BYTES = 2 * 1024 * 1024;
const CHECK_MS = 1000;
/** What a kept message costs besides its bytes. */
const MESSAGE_BYTES = 256;

/** The page always names its room and its seat; the seat itself is checked by the room. */
export function namesSeat(url: string | undefined) {
  try {
    const { pathname, searchParams } = new URL(url ?? '/', 'http://socket.local');
    return !!searchParams.get('sessionId') && /\/[\w-]+\/[\w-]+$/.test(pathname);
  } catch { return false; }
}

/**
 * Until a client confirms that it joined, the room keeps everything for it in a list of its own and nothing reaches the socket, so the
 * transport below does not see it. The page confirms at once; one that never does and goes on asking is dropped like one that never reads.
 * A room calls this every second.
 */
export function dropUnconfirmed(clients: Iterable<Client>, maxUnsentBytes = MAX_UNSENT_BYTES) {
  for (const client of clients) {
    const kept = (client as Client & { _enqueuedMessages?: { byteLength: number }[] })._enqueuedMessages;
    if (kept && kept.reduce((bytes, message) => bytes + message.byteLength + MESSAGE_BYTES, 0) > maxUnsentBytes) (client.ref as unknown as WebSocket).terminate();
  }
}

/**
 * The websocket transport of the game server, closed to clients that ask for answers and never read them: the answers wait in the memory
 * of the server until it dies, and one connection was enough (GHSA-37g9-w4hg-h9qr).
 * - ping frames get no answer. A browser cannot send them; the server's own heartbeat is not affected.
 * - a connection without a room and a seat is refused before it opens. The framework answers every message of such a connection for a second.
 * - a connection that leaves more than MAX_UNSENT_BYTES unread is dropped. The heartbeat alone does not find it: pongs can be sent unasked.
 */
export class GuardedWebSocketTransport extends WebSocketTransport {
  private guard: NodeJS.Timeout;
  constructor(options: Omit<TransportOptions, 'verifyClient' | 'autoPong'> = {}, maxUnsentBytes = MAX_UNSENT_BYTES) {
    super({ ...options, autoPong: false, verifyClient: ({ req }: { req: { url?: string } }) => namesSeat(req.url) });
    this.guard = setInterval(() => {
      for (const client of this.wss.clients) if (client.bufferedAmount > maxUnsentBytes) client.terminate();
    }, CHECK_MS);
    this.guard.unref();
  }
  override shutdown() {
    clearInterval(this.guard);
    super.shutdown();
  }
}
