// Talking to Mira inside «Бар Миры»: the request and answer shared by the slot module and the server.
// The context only colours her words. It never reaches the round, the wallet or the outfits.

export const MIRA_BAR_TALK_PATH = '/api/npc/mira/slot';
export const MIRA_BAR_TALK_MAX = 300;

export const MIRA_BAR_TALK_EVENTS = ['none', 'dry', 'win', 'big', 'bonus', 'end'] as const;
export type MiraBarTalkEvent = typeof MIRA_BAR_TALK_EVENTS[number];

export const MIRA_BAR_EMOTIONS = ['neutral', 'smile', 'tease', 'laugh', 'think', 'concern', 'surprise', 'cold'] as const;
export type MiraBarEmotion = typeof MIRA_BAR_EMOTIONS[number];

/** What the player sees at the slot right now. */
export type MiraBarTalkContext = Readonly<{ mode: 'base' | 'bonus'; event: MiraBarTalkEvent; stage: 0 | 1 | 2 | 3; adult: boolean }>;
export type MiraBarTalkRequest = Readonly<{ message: string; context: MiraBarTalkContext }>;
export type MiraBarTalkReply = Readonly<{ reply: string; emotion: MiraBarEmotion }>;

export const quietContext: MiraBarTalkContext = { mode: 'base', event: 'none', stage: 0, adult: false };

/** Reads an untrusted context; anything unknown falls back to the quiet, non-adult picture. */
export function readMiraBarTalkContext(value: unknown): MiraBarTalkContext {
  if (!value || typeof value !== 'object') return quietContext;
  const raw = value as Record<string, unknown>;
  const event = MIRA_BAR_TALK_EVENTS.includes(raw.event as MiraBarTalkEvent) ? raw.event as MiraBarTalkEvent : 'none';
  const stage = raw.stage === 1 || raw.stage === 2 || raw.stage === 3 ? raw.stage : 0;
  return { mode: raw.mode === 'bonus' ? 'bonus' : 'base', event, stage, adult: raw.adult === true };
}

export function readMiraBarEmotion(value: unknown): MiraBarEmotion {
  return MIRA_BAR_EMOTIONS.includes(value as MiraBarEmotion) ? value as MiraBarEmotion : 'neutral';
}
