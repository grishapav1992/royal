// The slot asks the server for Mira's answer. The server checks the sign-in and the shared
// daily budget; the context only colours her words.
import { API_CREDENTIALS, apiUrl } from '../../src/network/apiBase';
import { language } from '../../src/i18n/index';
import { MIRA_BAR_TALK_PATH, readMiraBarEmotion, type MiraBarEmotion, type MiraBarTalkContext } from '../../src/shared/miraBarTalk';
import type { Face } from './mira';

export type TalkAnswer =
  | { ok: true; reply: string; emotion: MiraBarEmotion }
  | { ok: false; status: number; error: string | null };
/** said: her prepared lines since the guest last wrote, so she answers knowing what she has just said. */
export type MiraBarTalkService = (message: string, context: MiraBarTalkContext, signal?: AbortSignal, said?: readonly string[]) => Promise<TalkAnswer>;

const WAIT_MS = 60_000;

export function createMiraBarTalk(request: typeof fetch = (...args) => fetch(...args)): MiraBarTalkService {
  return async (message, context, signal, said = []) => {
    const timeout = AbortSignal.timeout(WAIT_MS);
    try {
      const response = await request(apiUrl(MIRA_BAR_TALK_PATH), {
        method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept-Language': language },
        body: JSON.stringify({ message, context, said }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const data = await response.json().catch(() => null) as { reply?: unknown; emotion?: unknown; error?: unknown } | null;
      if (response.ok && typeof data?.reply === 'string' && data.reply.trim()) return { ok: true, reply: data.reply.trim(), emotion: readMiraBarEmotion(data.emotion) };
      return { ok: false, status: response.ok ? 502 : response.status, error: typeof data?.error === 'string' ? data.error : null };
    } catch { return { ok: false, status: 0, error: null }; }
  };
}

/** Portrait reactions for each emotion; the "free" frames change her pose. */
const FACES_OF: Record<MiraBarEmotion, readonly Face[]> = {
  neutral: ['brow', 'base'], smile: ['smile'], tease: ['smirk', 'wink', 'eyeroll'], laugh: ['laugh', 'freeLaugh'],
  think: ['think', 'freeThink'], concern: ['sympathy', 'freeSympathy'], surprise: ['surprise', 'freeSurprise'], cold: ['cold', 'freeHips'],
};
export const faceOf = (emotion: MiraBarEmotion): Face => { const faces = FACES_OF[emotion]; return faces[Math.floor(Math.random() * faces.length)]; };
