import { t as translateText, tr } from '../i18n/index';
import { CASINO_CHAT_INTERVAL_MS, SMALL_ROOM_PLAYERS, type CasinoRoom, type CasinoSummary, type ChatChannel, type ChatLocation, type ChatPlace } from '../shared/chat';
import { HALLS, ROOM_CAPACITY, ROOM_OVERFLOW_CAPACITY, type ChatMessage } from '../shared/world';
import './casino-chat.css';

const OFFER_PAUSE_MS = 10 * 60_000;

type Hooks = {
  roomId: () => string;
  selfId: () => string;
  busy: () => boolean;
  switchRoom: (roomId: string) => void;
  reply: (name: string) => void;
  tabChanged: () => void;
  toast: (message: string) => void;
};

function hallLabel(hall: ChatLocation) {
  return hall === 'toilet' ? translateText('туалет') : tr`${HALLS[hall].floor} этаж`;
}

// Tabs for the casino-wide and room chats, the offer to leave a nearly empty room and the author card.
export class CasinoChatPanel {
  tab: ChatChannel = 'casino';
  private summary?: CasinoSummary;
  private roomPlayers = 0;
  private paceUntil = 0;
  private paceTimer?: ReturnType<typeof setInterval>;
  private offerPause?: { room: number; until: number };
  private readonly tabs: HTMLButtonElement[];
  private readonly online: HTMLElement;
  private readonly roomCount: HTMLElement;
  private readonly offer: HTMLDivElement;
  private readonly pace: HTMLParagraphElement;
  private readonly card: HTMLDivElement;
  private cardFor?: { name: string; place: ChatPlace };

  constructor(private panel: HTMLElement, private dock: HTMLElement, private hooks: Hooks) {
    this.tabs = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-chat-tab]'));
    this.online = panel.querySelector<HTMLElement>('#casino-online')!;
    this.roomCount = panel.querySelector<HTMLElement>('#room-count')!;
    this.offer = panel.querySelector<HTMLDivElement>('#room-offer')!;
    this.pace = panel.querySelector<HTMLParagraphElement>('#chat-pace')!;
    for (const button of this.tabs) button.addEventListener('click', () => this.setTab(button.dataset.chatTab as ChatChannel));
    this.card = document.createElement('div');
    this.card.className = 'chat-player-card'; this.card.hidden = true;
    this.card.setAttribute('role', 'dialog'); this.card.setAttribute('aria-modal', 'false');
    this.card.addEventListener('click', event => { if (event.target === this.card) this.closeCard(); });
    this.card.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); this.closeCard(); } });
    dock.append(this.card);
    this.setTab('casino', false);
  }

  setTab(tab: ChatChannel, notify = true) {
    this.tab = tab;
    this.panel.dataset.tab = tab;
    for (const button of this.tabs) {
      const selected = button.dataset.chatTab === tab;
      button.setAttribute('aria-pressed', String(selected)); button.setAttribute('aria-selected', String(selected));
      if (selected) button.classList.remove('has-new');
    }
    this.renderPace();
    if (notify) this.hooks.tabChanged();
  }

  // A message arrived in a tab the player is not looking at.
  noticeMessage(channel: ChatChannel) {
    if (channel !== this.tab) this.tabs.find(button => button.dataset.chatTab === channel)?.classList.add('has-new');
  }

  setSummary(summary: CasinoSummary) {
    this.summary = summary;
    this.online.textContent = tr`онлайн ${summary.online}`;
    this.renderOffer();
    if (this.cardFor) this.renderCard();
  }

  setRoomPlayers(players: number) {
    this.roomPlayers = players;
    this.roomCount.textContent = `${players}/${ROOM_CAPACITY}`;
    this.renderOffer();
  }

  roomChanged() {
    this.summary = undefined;
    this.offer.hidden = true;
    this.closeCard();
  }

  // Milliseconds until the next casino-wide message may be sent.
  paceRemaining() { return Math.max(0, this.paceUntil - Date.now()); }

  startPace() {
    this.paceUntil = Date.now() + CASINO_CHAT_INTERVAL_MS;
    clearInterval(this.paceTimer);
    this.paceTimer = setInterval(() => {
      this.renderPace();
      if (!this.paceRemaining()) { clearInterval(this.paceTimer); this.paceTimer = undefined; this.hooks.tabChanged(); }
    }, 250);
    this.renderPace();
  }

  private renderPace() {
    const remaining = this.paceRemaining();
    this.pace.hidden = this.tab !== 'casino' || !remaining;
    if (!this.pace.hidden) this.pace.textContent = tr`Следующее сообщение всем через ${Math.ceil(remaining / 1000)} с`;
  }

  placeholder() {
    return this.tab === 'casino' ? translateText('Написать всему казино…') : translateText('Написать в комнату…');
  }

  // Marks the channel of a chat row and, for casino messages, shows where the author is.
  decorate(row: HTMLElement, item: Pick<ChatMessage, 'channel' | 'place' | 'name' | 'senderId' | 'system'>) {
    const channel = item.channel === 'casino' ? 'casino' : 'room';
    row.dataset.chatChannel = channel;
    const place = item.place;
    if (channel !== 'casino' || item.system || !place) return;
    const meta = row.querySelector<HTMLElement>('.chat-meta');
    const name = meta?.querySelector('strong');
    if (!meta || !name) return;
    const who = document.createElement('span'); who.className = 'chat-who';
    const own = place.roomId === this.hooks.roomId();
    const badge = document.createElement('span'); badge.className = 'chat-place'; badge.classList.toggle('own', own);
    badge.textContent = (own ? translateText('Твоя комната') : tr`Комната ${place.room}`) + ' · ' + hallLabel(place.hall);
    if (item.senderId !== this.hooks.selfId()) {
      const author = document.createElement('button'); author.type = 'button'; author.className = 'chat-author';
      author.textContent = name.textContent; author.title = translateText('Где сейчас этот игрок');
      author.addEventListener('click', () => this.openCard(item.name, place));
      name.replaceWith(author); who.append(author, badge);
    } else { name.replaceWith(who); who.append(name, badge); }
    meta.prepend(who);
  }

  private room(id: string): CasinoRoom | undefined { return this.summary?.rooms.find(room => room.id === id); }

  private renderOffer() {
    const summary = this.summary, roomId = this.hooks.roomId();
    const players = this.room(roomId)?.players ?? this.roomPlayers;
    const target = summary && players > 0 && players <= SMALL_ROOM_PLAYERS ? summary.rooms
      .filter(room => room.id !== roomId && room.players > players && room.players < ROOM_OVERFLOW_CAPACITY)
      .sort((a, b) => Number(b.players < ROOM_CAPACITY) - Number(a.players < ROOM_CAPACITY) || b.players - a.players)[0] : undefined;
    const paused = target && this.offerPause?.room === target.number && this.offerPause.until > Date.now();
    if (!target || paused) { this.offer.hidden = true; this.offer.replaceChildren(); return; }
    if (!this.offer.hidden && this.offer.dataset.room === target.id && this.offer.dataset.players === `${players}:${target.players}`) return;
    this.offer.dataset.room = target.id; this.offer.dataset.players = `${players}:${target.players}`;
    const text = document.createElement('p');
    text.textContent = tr`В твоей комнате сейчас мало людей: ${players}. В комнате ${target.number} их ${target.players}, там есть места.`;
    const actions = document.createElement('div'); actions.className = 'room-offer-actions';
    const go = document.createElement('button'); go.type = 'button'; go.className = 'room-offer-go';
    go.textContent = tr`Перейти в комнату ${target.number}`;
    go.addEventListener('click', () => this.go(target.id));
    const stay = document.createElement('button'); stay.type = 'button'; stay.className = 'room-offer-stay';
    stay.textContent = translateText('Остаться');
    stay.addEventListener('click', () => { this.offerPause = { room: target.number, until: Date.now() + OFFER_PAUSE_MS }; this.renderOffer(); });
    actions.append(go, stay);
    this.offer.replaceChildren(text, actions);
    this.offer.hidden = false;
  }

  private go(roomId: string) {
    if (this.hooks.busy()) { this.hooks.toast(translateText('Сначала закончи игру, потом переходи в другую комнату.')); return; }
    this.closeCard();
    this.hooks.switchRoom(roomId);
  }

  private openCard(name: string, place: ChatPlace) {
    this.cardFor = { name, place };
    this.renderCard();
    this.card.hidden = false;
    this.card.querySelector<HTMLButtonElement>('.chat-card-go:not(:disabled), .chat-card-reply')?.focus();
  }

  closeCard() {
    this.cardFor = undefined;
    this.card.hidden = true;
    this.card.replaceChildren();
  }

  private renderCard() {
    const current = this.cardFor;
    if (!current) return;
    const { name, place } = current, room = this.room(place.roomId), own = place.roomId === this.hooks.roomId();
    const box = document.createElement('div'); box.className = 'chat-card-box'; box.setAttribute('aria-label', name);
    const close = document.createElement('button'); close.type = 'button'; close.className = 'chat-card-close';
    close.setAttribute('aria-label', translateText('Закрыть')); close.textContent = '×'; close.addEventListener('click', () => this.closeCard());
    const title = document.createElement('h3'); title.textContent = name;
    const where = document.createElement('dl'); where.className = 'chat-card-where';
    const line = (label: string, value: string, good = false) => {
      const term = document.createElement('dt'); term.textContent = label;
      const detail = document.createElement('dd'); detail.textContent = value; detail.classList.toggle('good', good);
      where.append(term, detail);
    };
    line(translateText('Где сейчас'), tr`Комната ${place.room}` + ' · ' + hallLabel(place.hall));
    if (room) line(translateText('Людей в комнате'), `${room.players} / ${ROOM_CAPACITY}`, room.players < ROOM_CAPACITY);
    const go = document.createElement('button'); go.type = 'button'; go.className = 'chat-card-go';
    if (own) { go.textContent = translateText('Вы в одной комнате'); go.disabled = true; }
    else if (!room) { go.textContent = translateText('Комната уже закрылась'); go.disabled = true; }
    else if (room.players >= ROOM_OVERFLOW_CAPACITY) { go.textContent = translateText('Комната заполнена'); go.disabled = true; }
    else { go.textContent = tr`Перейти в комнату ${place.room}`; go.addEventListener('click', () => this.go(place.roomId)); }
    const reply = document.createElement('button'); reply.type = 'button'; reply.className = 'chat-card-reply';
    reply.textContent = translateText('Ответить в чате');
    reply.addEventListener('click', () => { this.closeCard(); this.setTab('casino'); this.hooks.reply(name); });
    const note = document.createElement('p'); note.className = 'chat-card-note';
    note.textContent = translateText('Ты окажешься у входа в комнату. Общий чат останется с тобой.');
    box.append(close, title, where, go, reply);
    if (!own && room) box.append(note);
    this.card.replaceChildren(box);
  }
}
