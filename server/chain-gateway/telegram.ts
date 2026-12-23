import { inspect } from 'node:util';
import type { ChainTelegramFault } from '../../src/shared/chainGatewayAdmin';
import { readCheckedFile, type CheckFileIo } from './payout-checks';

// Messages of the gateway to the owner through the Telegram Bot API (owner decision of 17.12.2026). Only sendMessage is ever called: the
// bot is shared with the rest of the casino, and its webhook and updates belong to another program. The Bot API carries the token in the request
// address, so no error, log or report here ever holds an address or an error of fetch: faults are fixed codes.

export const TELEGRAM_API = 'https://api.telegram.org';
/** The longest text Telegram accepts in one message. */
export const TELEGRAM_TEXT_MAX = 4096;
const TOKEN = /^[1-9]\d{4,19}:[A-Za-z0-9_-]{30,128}$/;
/** Telegram's answers here are about a kilobyte. */
const MAX_ANSWER_BYTES = 64 * 1024;
const MAX_RETRY_AFTER_MS = 3600_000;

/** Telegram did not accept a message. network, timeout, server and busy pass by themselves; token, blocked, chat and request need the owner. */
export class TelegramFault extends Error {
  constructor(readonly fault: ChainTelegramFault, readonly retryAfterMs?: number) { super('Telegram message not accepted: ' + fault); }
}

/** Reads CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE: a regular file only the service can read, holding the bot token. */
export function loadTelegramToken(path: string, io?: CheckFileIo): string {
  const { bytes } = readCheckedFile(path, 'CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE', io, true);
  try {
    const text = bytes.toString('utf8').trim();
    if (!TOKEN.test(text)) throw new Error('Invalid CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE');
    return text;
  } finally { bytes.fill(0); }
}

export interface OwnerMessenger { send(text: string, signal?: AbortSignal): Promise<void> }

/** Writes to one private chat. Resolves once Telegram accepted the message; otherwise throws TelegramFault. */
export class TelegramMessenger implements OwnerMessenger {
  readonly #token: string;
  constructor(token: string, private chatId: string, private fetcher: typeof fetch = fetch, private timeoutMs = 10_000) {
    if (!TOKEN.test(token)) throw new Error('Invalid CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE');
    this.#token = token;
    // Keep the computed property inside construction so the reconciliation bundle can drop the entire messenger.
    Object.defineProperty(this, inspect.custom, { value: () => '[telegram messenger]' });
  }

  toJSON() { return '[telegram messenger]'; }

  async send(text: string, signal?: AbortSignal): Promise<void> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let status: number, answer: { ok?: unknown; description?: unknown; parameters?: { retry_after?: unknown } } | null;
    try {
      const response = await this.fetcher(TELEGRAM_API + '/bot' + this.#token + '/sendMessage', {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        headers: { 'Content-Type': 'application/json' },
        // Plain text without parse_mode: nothing in an alert can turn into markup or a link with another text.
        body: JSON.stringify({ chat_id: this.chatId, text, link_preview_options: { is_disabled: true } }),
      });
      status = response.status;
      answer = await readAnswer(response);
    } catch { throw new TelegramFault(timeout.aborted ? 'timeout' : 'network'); }
    if (status === 200 && answer?.ok === true) return;
    if (status === 429) {
      const seconds = Number(answer?.parameters?.retry_after);
      throw new TelegramFault('busy', Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS) : undefined);
    }
    if (status >= 500) throw new TelegramFault('server');
    // Telegram always answers JSON with ok: anything else came from something on the way, such as a proxy or a captive portal.
    if (answer?.ok !== false) throw new TelegramFault('network');
    if (status === 401 || status === 404) throw new TelegramFault('token');
    if (status === 403) throw new TelegramFault('blocked');
    throw new TelegramFault(/chat not found/i.test(String(answer.description ?? '')) ? 'chat' : 'request');
  }
}

async function readAnswer(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}
