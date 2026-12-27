// Leave room for browser throttling and the bounded client retry schedule.
export const LOBBY_RECONNECT_GRACE_SECONDS = 90;
export const LOBBY_RECOVERY_WINDOW_MS = 120_000;
export const LOBBY_MATCHMAKING_TIMEOUT_MS = 10_000;
/** Refused join: the account already holds a place in a hall. The player may ask to take it over. */
export const LOBBY_PLACE_HELD = 409;
/** Refused takeover: the held place is in a match that must not be broken. */
export const LOBBY_PLACE_IN_MATCH = 423;
/** Close code of a connection whose place was taken over. Clients must not reconnect after it. */
export const LOBBY_TAKEN_OVER = 4020;
