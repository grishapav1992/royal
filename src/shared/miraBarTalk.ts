// Talking to Mira inside «Бар Миры»: the request and answer shared by the slot module and the server.
// The context only colours her words. It never reaches the round, the wallet or the outfits.

export const MIRA_BAR_TALK_PATH = '/api/npc/mira/slot';
export const MIRA_BAR_TALK_MAX = 300;

export const MIRA_BAR_TALK_EVENTS = ['none', 'dry', 'win', 'big', 'bonus', 'end'] as const;
export type MiraBarTalkEvent = typeof MIRA_BAR_TALK_EVENTS[number];

export const MIRA_BAR_EMOTIONS = ['neutral', 'smile', 'tease', 'laugh', 'think', 'concern', 'surprise', 'cold'] as const;
export type MiraBarEmotion = typeof MIRA_BAR_EMOTIONS[number];

/**
 * This visit at the slot, counted by the module: rounds played, rounds in a row without a win,
 * bonuses seen, the last and the best win as hundredths of the stake. Only colours her words.
 */
export type MiraBarTalkSession = Readonly<{ spins: number; dry: number; shifts: number; lastWin: number; bestWin: number }>;

/** What the player sees at the slot right now. */
export type MiraBarTalkContext = Readonly<{ mode: 'base' | 'bonus'; event: MiraBarTalkEvent; stage: 0 | 1 | 2 | 3; adult: boolean; session: MiraBarTalkSession }>;
/** said: Mira's prepared lines since the guest last wrote; the server keeps only known lines. */
export type MiraBarTalkRequest = Readonly<{ message: string; context: MiraBarTalkContext; said?: readonly string[] }>;
export type MiraBarTalkReply = Readonly<{ reply: string; emotion: MiraBarEmotion }>;

export const quietSession: MiraBarTalkSession = { spins: 0, dry: 0, shifts: 0, lastWin: 0, bestWin: 0 };
export const quietContext: MiraBarTalkContext = { mode: 'base', event: 'none', stage: 0, adult: false, session: quietSession };

const count = (value: unknown, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, max) : 0;

/** Reads untrusted visit counters; anything unknown counts as zero. */
export function readMiraBarTalkSession(value: unknown): MiraBarTalkSession {
  if (!value || typeof value !== 'object') return quietSession;
  const raw = value as Record<string, unknown>;
  return { spins: count(raw.spins, 100000), dry: count(raw.dry, 100000), shifts: count(raw.shifts, 10000),
    lastWin: count(raw.lastWin, 1000000), bestWin: count(raw.bestWin, 1000000) };
}

/** Reads an untrusted context; anything unknown falls back to the quiet, non-adult picture. */
export function readMiraBarTalkContext(value: unknown): MiraBarTalkContext {
  if (!value || typeof value !== 'object') return quietContext;
  const raw = value as Record<string, unknown>;
  const event = MIRA_BAR_TALK_EVENTS.includes(raw.event as MiraBarTalkEvent) ? raw.event as MiraBarTalkEvent : 'none';
  const stage = raw.stage === 1 || raw.stage === 2 || raw.stage === 3 ? raw.stage : 0;
  return { mode: raw.mode === 'bonus' ? 'bonus' : 'base', event, stage, adult: raw.adult === true, session: readMiraBarTalkSession(raw.session) };
}

export function readMiraBarEmotion(value: unknown): MiraBarEmotion {
  return MIRA_BAR_EMOTIONS.includes(value as MiraBarEmotion) ? value as MiraBarEmotion : 'neutral';
}
