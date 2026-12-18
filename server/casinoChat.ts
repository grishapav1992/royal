import { matchMaker, type Presence } from '@colyseus/core';
import { CASINO_CHAT_INTERVAL_MS, isChatLocation, type CasinoRoom, type CasinoSummary } from '../src/shared/chat';
import type { ChatMessage } from '../src/shared/world';

const TOPIC = 'royal:casino-chat';
const HISTORY_LIMIT = 60;
const POSTED_LIMIT = 5000;

function casinoMessage(value: unknown): ChatMessage | undefined {
  const message = value as ChatMessage | null;
  if (!message || typeof message !== 'object' || typeof message.id !== 'string' || typeof message.text !== 'string'
    || typeof message.name !== 'string' || typeof message.senderId !== 'string' || !Number.isFinite(message.time)) return;
  const place = message.place;
  if (!place || typeof place.roomId !== 'string' || !Number.isSafeInteger(place.room) || !isChatLocation(place.hall)) return;
  return { id: message.id, senderId: message.senderId, name: message.name, text: message.text, time: message.time, channel: 'casino',
    place: { roomId: place.roomId, room: place.room, hall: place.hall }, ...(message.requestId ? { requestId: message.requestId } : {}) };
}

// One casino-wide feed shared by every lobby room. Messages travel through Colyseus presence,
// so every game process receives them and keeps the same recent history.
export class CasinoChat {
  private history: ChatMessage[] = [];
  private listeners = new Set<(message: ChatMessage) => void>();
  private presence?: Presence;
  private subscribed?: Promise<unknown>;
  private posted = new Map<string, number>();
  private numbers = new Set<number>();

  connect(presence: Presence | undefined) {
    if (!presence || this.presence) return;
    this.presence = presence;
    this.subscribed = Promise.resolve(presence.subscribe(TOPIC, this.receive)).catch(() => {
      console.error('Casino chat subscription failed');
      if (this.presence === presence) { this.presence = undefined; this.subscribed = undefined; }
    });
  }

  private receive = (value: unknown) => {
    const message = casinoMessage(value);
    if (!message || this.history.some(item => item.id === message.id)) return;
    this.history.push(message);
    if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT);
    for (const listener of this.listeners) {
      try { listener(message); } catch { console.error('Casino chat delivery failed'); }
    }
  };

  listen(listener: (message: ChatMessage) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  publish(message: ChatMessage) {
    const accepted = casinoMessage(message);
    if (!accepted) throw new Error('invalid-casino-message');
    // Without presence (tests, a single detached room) the feed stays local to this process.
    if (this.presence && this.subscribed) this.presence.publish(TOPIC, accepted);
    else this.receive(accepted);
  }

  read(): ChatMessage[] { return [...this.history]; }

  // Milliseconds this account must still wait before another casino-wide message.
  wait(accountId: string, now = Date.now()): number {
    const last = this.posted.get(accountId);
    return last === undefined ? 0 : Math.max(0, last + CASINO_CHAT_INTERVAL_MS - now);
  }

  post(accountId: string, now = Date.now()) {
    this.posted.delete(accountId);
    this.posted.set(accountId, now);
    if (this.posted.size > POSTED_LIMIT) {
      for (const [id, at] of this.posted) {
        if (this.posted.size <= POSTED_LIMIT && at + CASINO_CHAT_INTERVAL_MS > now) break;
        this.posted.delete(id);
      }
    }
  }

  forget(accountId: string) { this.posted.delete(accountId); }

  // Rooms are numbered from 1 and a closed room frees its number for the next one.
  claimNumber(): number {
    let number = 1;
    while (this.numbers.has(number)) number++;
    this.numbers.add(number);
    return number;
  }

  releaseNumber(number: number) { this.numbers.delete(number); }
}

export const casinoChat = new CasinoChat();

export async function casinoRooms(): Promise<CasinoRoom[]> {
  const listings = await matchMaker.query({ name: 'lobby' });
  return listings.flatMap(listing => {
    const number = (listing.metadata as { number?: unknown } | undefined)?.number;
    return Number.isSafeInteger(number) && typeof listing.roomId === 'string' && Number.isSafeInteger(listing.clients)
      ? [{ id: listing.roomId, number: number as number, players: listing.clients }] : [];
  }).sort((a, b) => a.number - b.number);
}

export function casinoSummary(rooms: CasinoRoom[], room: number): CasinoSummary {
  return { room, online: rooms.reduce((sum, item) => sum + item.players, 0), rooms };
}
