export type ChatLocation = 'arcade' | 'tables' | 'github' | 'toilet';
export const ROOM_CHAT_PROTOCOL = 2;
/** Room-only chat of clients published before the casino-wide chat; the server keeps serving them their floor chat. */
export const ROOM_ONLY_CHAT_PROTOCOL = 1;
export const isChatProtocol = (value: unknown): value is number => value === ROOM_CHAT_PROTOCOL || value === ROOM_ONLY_CHAT_PROTOCOL;
export type ChatVisit = { id: number; hall: ChatLocation };
export type ChatChannel = 'room' | 'casino';
export type ChatRequest = { id: string; text: string; visitId?: number; channel?: ChatChannel };
export function isChatChannel(value: unknown): value is ChatChannel { return value === 'room' || value === 'casino'; }
// Where the author of a casino-wide message stood when it was accepted.
export type ChatPlace = { roomId: string; room: number; hall: ChatLocation };
export type CasinoRoom = { id: string; number: number; players: number };
export type CasinoSummary = { room: number; online: number; rooms: CasinoRoom[] };
// One casino-wide message per account in this interval; room chat keeps its own spam limits.
export const CASINO_CHAT_INTERVAL_MS = 5000;
// A room with this many players or fewer is offered a move to a fuller room.
export const SMALL_ROOM_PLAYERS = 5;
export function isChatLocation(hall: string): hall is ChatLocation {
  return hall === 'arcade' || hall === 'tables' || hall === 'github' || hall === 'toilet';
}
export type ChatResult = {
 id: string;
 status: 'queued' | 'published' | 'rejected' | 'cancelled';
 message?: string;
};

export const CHAT_PENDING_LIMIT = 3;
export const CHAT_CONFIRMATION_TIMEOUT_MS = 20000;
