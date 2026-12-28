import { t as translateText, tr, locale, translateMessage } from '../i18n/index';
import { SecurityUI } from './SecurityUI';
import { installGameChat } from './GameChat';
import { ChatMedia } from './ChatMedia';
import { prefetchDemoGames } from '../game/demoGames';
import { AuthUI } from './AuthUI';
import type { ActivitiesUI } from './ActivitiesUI';
import type { PvpUI } from './PvpUI';
import type { ClubHost } from '../ClubHost';
import type { RoomScene } from '../game/RoomScene';
import { LobbyClient, type ConnectionStatus } from '../network/LobbyClient';
import type { PvpSnapshot } from '../shared/pvp';
import { HALLS, type ChatMessage, type PlayerView } from '../shared/world';
import { getIntoxication } from '../shared/intoxication';
import { CHAT_CONFIRMATION_TIMEOUT_MS, CHAT_PENDING_LIMIT, type ChatChannel, type ChatResult, type ChatVisit } from '../shared/chat';
import { CasinoChatPanel } from './CasinoChatPanel';
import { maskChatText } from '../shared/chatConduct';
import { progression } from '../wallet/ProgressionClient';
import { demoWallet } from '../wallet/WalletClient';
import { cashGamesShown } from '../network/apiBase';
import './chat-delivery.css';

type OutgoingMessage = {
  id: string;
  text: string;
  time: number;
  roomId: string;
  visitId: number;
  channel: ChatChannel;
  status: 'sending' | 'queued' | 'published' | 'rejected' | 'cancelled' | 'uncertain';
  message?: string;
  timer?: ReturnType<typeof setTimeout>;
};

export class SocialUI {
  readonly client: LobbyClient;
  activities?: ActivitiesUI;
  pvp?: PvpUI;
  private lateTables: string[] = [];
  /** The server repeats an unchanged view only every 30 seconds, so one that comes before the match window is loaded waits for it. */
  private earlyPvp?: { value: PvpSnapshot; at: number };
  private security: SecurityUI;
  private sanctioned = false;
  private selfId = '';
  private publicLevel?: number;
  private roomId = '';
  private messages = new Map<string, ChatMessage>();
  private chatVisit?: ChatVisit | null;
  private chatReady = false;
  private chatDock: HTMLElement;
  private dialog: HTMLDialogElement;
  private list: HTMLDivElement;
  private input: HTMLInputElement;
  private people: HTMLDivElement;
  private statusLabel = document.querySelector<HTMLElement>('.local-label')!;
  private auth: AuthUI;
  private error: HTMLParagraphElement;
  private invite: HTMLButtonElement;
  private followChat = true;
  private unread = 0;
  private scrollAnchor?: { id: string; offset: number };
  private newMessages: HTMLButtonElement;
  private media: ChatMedia;
  private gameChat: ReturnType<typeof installGameChat>;
  private outgoing = new Map<string, OutgoingMessage>();
  private outbox = document.createElement('div');
  private deliveryStatus = document.createElement('p');
  private casino: CasinoChatPanel;
  private self?: PlayerView;
  constructor(private scene: ClubHost, private toast: (message: string) => void) {
    window.addEventListener('royal-skin-loaded', () => {
      const portrait = document.querySelector<HTMLImageElement>('#player-portrait img');
      if (portrait) portrait.src = scene.getPortraitFrame('idle', 0);
    });
    const sidebar = document.querySelector<HTMLElement>('.sidebar')!;
    const catalog = document.createElement('div'); catalog.className = 'catalog-panel'; catalog.id = 'catalog-panel';
    while(sidebar.firstChild) catalog.append(sidebar.firstChild);
    sidebar.append(catalog);
    const tabs = document.createElement('div'); tabs.className = 'social-tabs'; tabs.setAttribute('aria-label',translateText('Панели клуба'));
    tabs.innerHTML = translateText('<button id="games-tab" type="button" aria-pressed="false">Игры</button>');
    document.querySelector('.panel-tabs')!.append(tabs);
    const chat = document.createElement('section'); chat.className = 'chat-panel'; chat.id = 'chat-panel';
    chat.innerHTML = translateText('<div class="chat-heading"><strong>Чат</strong><span id="casino-online"></span></div><div class="chat-tabs" role="tablist" aria-label="Чаты"><button type="button" role="tab" data-chat-tab="casino" aria-pressed="true" aria-selected="true">Общий</button><button type="button" role="tab" data-chat-tab="room" aria-pressed="false" aria-selected="false">Комната <b id="room-count">0/30</b></button></div><div class="room-offer" id="room-offer" hidden></div><div class="people-list" id="people-list" aria-label="Игроки в клубе"></div><div class="chat-log" id="chat-log" role="log" aria-live="polite" aria-label="Сообщения зала"></div><form id="chat-form" class="chat-form"><label for="chat-input" class="sr-only">Сообщение в общий чат</label><input id="chat-input" maxlength="300" autocomplete="off" placeholder="Напиши что-нибудь…" disabled/><button id="send-chat" type="submit" aria-label="Отправить сообщение" disabled>↵</button></form><p class="chat-pace" id="chat-pace" hidden></p>')
    const dock=document.createElement('aside');dock.className='chat-dock';dock.setAttribute('aria-label',translateText('Общий чат клуба'));dock.append(chat);
    this.chatDock = dock;
    document.querySelector('.workspace')!.append(dock);document.querySelector('.workspace')!.classList.add('with-chat');
    this.gameChat = installGameChat(dock, document.querySelector<HTMLDialogElement>('#mini-dialog')!);
    this.casino = new CasinoChatPanel(chat, dock, {
      roomId: () => this.roomId, selfId: () => this.selfId,
      busy: () => Boolean(this.self?.playing || this.self?.activity),
      switchRoom: roomId => { void this.client.switchRoom(roomId, this.auth.account?.id); },
      reply: name => {
        this.input.value = name + ', '; this.input.dispatchEvent(new Event('input', { bubbles: true }));
        if (!this.input.disabled) this.input.focus();
      },
      tabChanged: () => { this.chatAvailability(); this.showLatest(); },
      toast: message => this.toast(message),
    });
    catalog.hidden = false;
    this.people = chat.querySelector<HTMLDivElement>('#people-list')!;
    this.list = chat.querySelector<HTMLDivElement>('#chat-log')!;
    this.outbox.className = 'chat-outbox'; this.outbox.dataset.chatAnchor = 'outbox'; this.outbox.hidden = true;
    this.list.append(this.outbox);
    this.deliveryStatus.id = 'chat-delivery-status'; this.deliveryStatus.className = 'chat-delivery-status';
    this.deliveryStatus.setAttribute('role', 'status'); this.deliveryStatus.hidden = true;
    this.list.before(this.deliveryStatus);
    this.newMessages = document.createElement('button');
    this.newMessages.type = 'button'; this.newMessages.id = 'new-messages';
    this.newMessages.className = 'new-messages'; this.newMessages.hidden = true;
    this.list.after(this.newMessages);
    this.newMessages.addEventListener('click', () => this.showLatest());
    this.list.addEventListener('scroll', () => this.saveChatPosition());
    new ResizeObserver(()=>this.restoreChatPosition()).observe(this.list);
    this.input = chat.querySelector<HTMLInputElement>('#chat-input')!;
    this.media = new ChatMedia(chat, this.input, text => {
      return this.sendChat(text);
    }, value => this.scene.setTyping(value));
    this.invite = document.createElement('button'); this.invite.className = 'invite-button'; this.invite.id='invite'; this.invite.textContent = translateText('Пригласить'); this.invite.title = this.invite.textContent; this.invite.disabled = true;
    document.querySelector('.room-tools')!.prepend(this.invite);
    this.invite.addEventListener('click', async () => {
      const url = new URL(location.href); url.search = ''; url.searchParams.set('room', this.roomId);
      try { await navigator.clipboard.writeText(url.toString()); this.toast(translateText('Ссылка на эту комнату скопирована. Отправь её другу.')); }
      catch { window.prompt(translateText('Ссылка для приглашения в эту комнату:'), url.toString()); }
    });
    this.auth = new AuthUI(scene, async takeover => {
      const roomId = new URL(location.href).searchParams.get('room') || undefined;
      await this.client.join(roomId, Boolean(roomId && history.state?.royalJoinedRoom === roomId), this.auth.account?.id, takeover);
    }, () => this.client.leave());
    this.dialog = this.auth.dialog; this.error = this.auth.error;
    this.security = new SecurityUI(scene);
    this.client = new LobbyClient({
      npcTime: (simulationAt, guestsAt) => this.scene.syncNpcTime(simulationAt, guestsAt),
      guests: guests => this.scene.syncGuests(guests),
      cat: cat => this.scene.syncCat(cat),
      guards: guards => this.scene.syncGuards(guards),
      mira: mira => this.scene.syncMira(mira),
      clubCapture: () => {
        this.sanctioned = true;
        this.security.capture();
        this.chatAvailability();
      },
      clubEjected: () => {
        this.sanctioned = false;
        this.scene.setSecurity(false);
        this.chatAvailability();
      },
      clubSanctionChanged: () => window.dispatchEvent(new Event('royal-club-sanction')),
      status: status => this.connectionStatus(status),
      joined: (roomId, selfId, recovering) => {
        this.pvp?.client.setAccount(this.auth.account?.id??null);this.earlyPvp=undefined;
        document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(dialog => {
          if (dialog !== this.dialog && !recovering) dialog.close();
        });
        this.sanctioned = false; this.scene.setSecurity(false);
        const roomChanged = this.roomId !== roomId;
        this.roomId = roomId; this.selfId = selfId;
        if (roomChanged) { this.setChatVisit(undefined); this.casino.roomChanged(); }
        this.messages.clear(); if (!recovering) this.gameChat.reset(); this.list.replaceChildren(this.outbox); this.media.prune(); this.media.close(false);
        this.showLatest();
        const url = new URL(location.href); url.searchParams.set('room', roomId); history.replaceState({ royalJoinedRoom: roomId }, '', url);
        this.scene.enableOnline({ street: (type, value) => this.client.send(type, value), recover: () => this.client.recoverPlayer(), miraAttention: phase => this.client.send('mira-attention',{phase}), stairWindow: () => { this.client.send('stair-window'); }, elevator: target => this.client.travelByElevator(target), inputs: inputs => this.client.send('inputs',inputs), move: (x,y) => this.client.send('move',{x,y}), target: (x,y) => this.client.send('target',{x,y}), stop: () => this.client.send('stop'), sit: seat => this.client.send('sit',seat), stand: () => this.client.send('stand'), drink: drink => this.client.send('drink',drink), cat: action => this.client.send('cat',action), cabinetPlay: id => this.client.claimCabinet(id), cabinetLeave: () => this.client.releaseCabinet(), cabinetReaction: (id,reaction) => this.client.send('cabinet-reaction',{id,reaction}) });
        this.dialog.close(); this.scene.setLocked(Boolean(document.querySelector('dialog[open]')));
        document.querySelector('.profile-name')!.firstChild!.textContent = this.auth.account?.name || translateText('Игрок');
      },
      players: (players, selfId) => this.updatePlayers(players, selfId),
      snowball: event => this.scene.streetSnowball(event),
      firework: event => this.scene.roofFirework(event),
      toiletAct: event => this.scene.toiletAct(event),
      snowmen: snowmen => this.scene.setStreetSnowmen(snowmen),
      chatVisit: visit => {
        this.chatReady = true;
        // A new floor clears the log, so fetch the casino-wide history again.
        const moved = this.chatVisit !== undefined && !!visit && visit.id !== this.chatVisit?.id;
        this.setChatVisit(visit);
        if (moved) this.client.requestChatHistory();
        this.chatAvailability();
      },
      casino: summary => this.casino.setSummary(summary),
      chat: message => {
        const fresh = this.addMessage(message);
        if (fresh) this.casino.noticeMessage(message.channel === 'casino' ? 'casino' : 'room');
        if (fresh && !message.system && message.senderId !== this.selfId) {
          this.gameChat.messageReceived();
          if (document.body.classList.contains('portrait-club')) {
            this.chatDock.dispatchEvent(new CustomEvent<ChatChannel>('clubmessage', { detail: message.channel === 'casino' ? 'casino' : 'room' }));
          }
        }
      },
      delivery: result => this.chatResult(result),
      history: messages => { messages.forEach(message => this.addMessage(message)); },
      notice: message => this.toast(message),
      activities: state => this.activities?.update(state),
      pvp:value=>{if(this.pvp)this.pvp.client.receive(value);else this.earlyPvp={value,at:performance.now()};},
      tableLate:tables=>{this.lateTables=tables;this.pvp?.setLateTables(tables);},
      pvpResult:value=>this.pvp?.client.rejected(value),
      note: note => this.activities?.receive(note),
    });
    chat.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault(); const text = this.input.value.trim();
      if (this.sendChat(text)) { this.input.value = ''; this.input.dispatchEvent(new Event('input', { bubbles: true })); this.input.focus(); }
    });
    this.input.addEventListener('input', () => this.chatAvailability());
    this.input.addEventListener('focus', () => this.scene.setTyping(true));
    this.input.addEventListener('blur', () => this.scene.setTyping(false));
    this.input.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Escape') { this.input.blur(); document.querySelector<HTMLElement>('#game')!.focus(); } });
    // Phaser keeps the browser from moving focus on a canvas click, so any focused chat control is released here.
    document.querySelector('#game')!.addEventListener('pointerdown', () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && chat.contains(active)) active.blur();
      this.scene.setTyping(false);
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.scene.finishMovement(() => this.client.send('stop')); });
    // Page teardown closes the socket; keep its recovery token for a reload.
    window.addEventListener('pagehide', () => this.client.send('stop'));
    this.statusLabel.textContent = translateText('Вход в зал');
    document.querySelector('.npc-count')!.textContent = '';
    this.scene.setLocked(true);
  }
  private connectionStatus(status: ConnectionStatus) {
    this.pvp?.client.setConnected(status==='connected');
    if(status==='disconnected')this.earlyPvp=undefined;
    if (status !== 'connected') {
      this.chatReady = false;
      for (const entry of this.outgoing.values()) if (entry.status === 'sending' || entry.status === 'queued') {
        clearTimeout(entry.timer); entry.timer = undefined; entry.status = 'uncertain';
        entry.message = translateText('Связь прервалась. Доставка не подтверждена. Текст сохранён.');
      }
      this.renderOutbox();
    }
    if (status === 'connected') {
      this.activities?.connected();
      window.dispatchEvent(new Event('royal-club-sanction'));
    }
    if(status==='disconnected'||status==='reconnecting')this.activities?.disconnected();
    this.statusLabel.textContent = { connecting: translateText('Подключаемся…'), connected: translateText('В сети'), reconnecting: translateText('Восстанавливаем связь…'), disconnected: translateText('Нет подключения') }[status];
    this.statusLabel.dataset.status = status;
    this.chatAvailability();
    this.invite.disabled = status !== 'connected';
    if (status === 'reconnecting' || status === 'disconnected') { this.scene.onElevatorCancel(); this.scene.cancelMovement(); this.scene.setLocked(true); }
    if (status === 'connected' && !document.querySelector('dialog[open]')) this.scene.setLocked(false);
    if (status === 'disconnected' && this.roomId && !this.dialog.open) {
      document.querySelector<HTMLDialogElement>('#mini-dialog')?.close();
      this.auth.showRejoin(this.client.takenOver); this.scene.setLocked(true);
    }
  }
  private setChatVisit(visit: ChatVisit | null | undefined) {
    if (this.chatVisit === visit || (visit && visit.id === this.chatVisit?.id)) return;
    this.chatVisit = visit;
    this.chatDock.toggleAttribute('data-chat-unavailable', visit === null);
    if (visit) this.chatDock.dataset.chatHall = visit.hall;
    else delete this.chatDock.dataset.chatHall;
    document.querySelector('.workspace')!.classList.toggle('with-chat', visit !== null);
    this.messages.clear();
    this.list.replaceChildren(this.outbox);
    this.scrollAnchor = undefined;
    this.media.close(false);
    this.gameChat.reset();
    this.renderOutbox();
    this.showLatest();
  }
  private isCurrentChatVisit(entry: OutgoingMessage) {
    return !!this.chatVisit && entry.roomId === this.roomId && entry.visitId === this.chatVisit.id;
  }
  private chatAvailability() {
    const disabled = this.client.status !== 'connected' || !this.chatReady || this.sanctioned || !this.chatVisit;
    // A field disabled while focused may skip its blur event.
    if (disabled && document.activeElement === this.input) this.input.blur();
    this.input.disabled = disabled;
    this.media?.setDisabled(disabled);
    this.input.placeholder = this.sanctioned ? translateText('Подожди, охранник обращается к тебе') : this.casino?.placeholder() ?? translateText('Напиши что-нибудь…');
    const waiting = this.pendingChatCount(), paced = this.casino?.tab === 'casino' && this.casino.paceRemaining() > 0;
    document.querySelector<HTMLButtonElement>('#send-chat')!.disabled = disabled || paced || waiting >= CHAT_PENDING_LIMIT || !this.input.value.trim();
    const uncertain = [...this.outgoing.values()].some(entry => entry.status === 'uncertain');
    this.deliveryStatus.textContent = uncertain ? translateText('Доставка не подтверждена. Проверь историю перед повторной отправкой.')
      : waiting >= CHAT_PENDING_LIMIT ? translateText('Дождись доставки предыдущих сообщений.') : '';
    this.deliveryStatus.hidden = !this.deliveryStatus.textContent;
    for (const button of Array.from(this.outbox.querySelectorAll<HTMLButtonElement>('[data-chat-retry]'))) button.disabled = disabled || waiting >= CHAT_PENDING_LIMIT;
  }
  private pendingChatCount() {
    return [...this.outgoing.values()].filter(entry => entry.status === 'sending' || entry.status === 'queued' || entry.status === 'uncertain').length;
  }
  private sendChat(text: string, channel: ChatChannel = this.casino.tab): boolean {
    text = text.trim();
    const visit = this.chatVisit;
    if (!text || !visit || this.input.disabled || this.client.status !== 'connected' || this.sanctioned) return false;
    const pace = channel === 'casino' ? this.casino.paceRemaining() : 0;
    if (pace) { this.toast(tr`В общий чат можно писать раз в 5 секунд. Подожди ещё ${Math.ceil(pace / 1000)} с.`); return false; }
    if (this.pendingChatCount() >= CHAT_PENDING_LIMIT) {
      this.toast(translateText('Сначала дождись ответа на сохранённые сообщения.')); return false;
    }
    if ([...this.outgoing.values()].some(entry => entry.text === text && entry.status !== 'rejected' && entry.status !== 'cancelled')) {
      this.toast(translateText('Это сообщение ещё не подтверждено. Проверь историю перед повтором.')); return false;
    }
    const id = crypto.randomUUID();
    const entry: OutgoingMessage = { id, text, time: Date.now(), roomId: this.roomId, visitId: visit.id, channel, status: 'sending' };
    this.outgoing.set(id, entry);
    entry.timer = setTimeout(() => {
      if (entry.status !== 'sending' && entry.status !== 'queued') return;
      entry.timer = undefined; entry.status = 'uncertain';
      entry.message = translateText('Ответ задерживается. Доставка не подтверждена. Текст сохранён.');
      this.renderOutbox();
    }, CHAT_CONFIRMATION_TIMEOUT_MS);
    this.showLatest(); this.renderOutbox();
    try {
      if (this.client.sendChat({ id, text, visitId: visit.id, channel })) { if (channel === 'casino') this.casino.startPace(); return true; }
      clearTimeout(entry.timer); this.outgoing.delete(id); this.renderOutbox();
      this.toast(translateText('Нет подключения. Текст остался в поле.')); return false;
    } catch {
      clearTimeout(entry.timer); entry.timer = undefined; entry.status = 'uncertain';
      entry.message = translateText('Не удалось подтвердить отправку. Текст сохранён.');
      this.renderOutbox(); return false;
    }
  }
  private chatResult(result: ChatResult) {
    const entry = this.outgoing.get(result.id);
    if (!entry) return;
    // A delayed queue acknowledgement cannot undo a final result or restart its deadline.
    if (result.status === 'queued') {
      if (entry.status === 'sending') entry.status = 'queued';
    } else {
      clearTimeout(entry.timer); entry.timer = undefined;
      entry.status = result.status; entry.message = result.message;
      if (result.status === 'published') {
        if (!this.isCurrentChatVisit(entry)) { this.removeOutgoing(entry.id); return; }
        try { this.client.requestChatHistory(); } catch { /* The published result remains valid while history reconnects. */ }
      }
    }
    this.renderOutbox();
  }
  private removeOutgoing(id: string) {
    const entry = this.outgoing.get(id);
    if (!entry) return;
    clearTimeout(entry.timer); this.outgoing.delete(id);
    this.renderOutbox();
  }
  private restoreDraft(entry: OutgoingMessage) {
    if (this.input.value.trim()) { this.toast(translateText('В поле уже есть черновик. Он сохранён без изменений.')); return; }
    this.input.value = entry.text;
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
    this.input.focus({ preventScroll: true });
    if (entry.status === 'uncertain') this.toast(translateText('Доставка не подтверждена. Проверь историю перед повторной отправкой.'));
  }
  private renderOutbox() {
    this.saveChatPosition(); this.outbox.replaceChildren();
    for (const entry of this.outgoing.values()) {
      const current = this.isCurrentChatVisit(entry);
      const state = entry.status;
      const failed = state === 'rejected' || state === 'cancelled' || state === 'uncertain';
      if (!current && state === 'published') this.outgoing.delete(entry.id);
      if (!current && !failed) continue;
      const row = current
        ? this.chatRow({ senderId: this.selfId, name: this.auth.account?.name || translateText('Игрок'), text: maskChatText(entry.text), time: entry.time })
        : document.createElement('div');
      row.classList.add('chat-outgoing'); row.dataset.chatChannel = entry.channel;
      if (!current) row.classList.add('chat-message');
      row.dataset.requestId = entry.id; row.dataset.delivery = state;
      if (failed) {
        const status = document.createElement('strong'); status.className = 'chat-outgoing-status';
        status.textContent = !current ? translateText('Черновик из другой локации') : {
          rejected: translateText('Не опубликовано'), cancelled: translateText('Отправка отменена'),
          uncertain: translateText('Доставка не подтверждена'),
        }[state];
        row.append(status);
        if (entry.message) { const detail = document.createElement('p'); detail.className = 'chat-outgoing-detail'; detail.textContent = entry.message; row.append(detail); }
        const actions = document.createElement('div'); actions.className = 'chat-outgoing-actions';
        const restore = document.createElement('button'); restore.type = 'button'; restore.dataset.chatRestore = entry.id;
        restore.textContent = translateText('Вернуть в поле'); restore.addEventListener('click', () => this.restoreDraft(entry)); actions.append(restore);
        if (current && state !== 'uncertain') {
          const retry = document.createElement('button'); retry.type = 'button'; retry.dataset.chatRetry = entry.id;
          retry.textContent = translateText('Повторить');
          retry.addEventListener('click', () => { if (this.sendChat(entry.text, entry.channel)) this.removeOutgoing(entry.id); }); actions.append(retry);
        }
        const remove = document.createElement('button'); remove.type = 'button'; remove.dataset.chatDismiss = entry.id;
        remove.textContent = translateText('Убрать'); remove.addEventListener('click', () => this.removeOutgoing(entry.id)); actions.append(remove);
        row.append(actions);
      }
      this.outbox.append(row);
    }
    this.outbox.hidden = !this.outbox.childElementCount;
    this.media?.prune(); this.chatAvailability(); this.restoreChatPosition();
  }
  private updatePlayers(players: PlayerView[], selfId: string) {
    this.scene.syncPlayers(players, selfId);
    const self = players.find(player => player.id === selfId);
    if (self?.level) progression.rememberInitialPublicLevel(this.auth.account?.id, self.level);
    if (self?.level !== this.publicLevel) {
      this.publicLevel = self?.level;
      if (self?.level && self.level !== progression.snapshot?.level) void progression.refresh();
    }
    this.self = self;
    if (self) { this.sanctioned = Boolean(self.security); this.chatAvailability(); }
    const portrait = document.querySelector<HTMLImageElement>('#player-portrait img');
    if (self && portrait && portrait.dataset.appearance !== `${self.skin}:${self.appearance ?? ''}`) {
      portrait.src = this.scene.getPortraitFrame('idle', 0);
      portrait.dataset.appearance = `${self.skin}:${self.appearance ?? ''}`;
    }
    this.activities?.updatePlayers(players,selfId);
    this.pvp?.updatePlayers(players,selfId);
    this.casino.setRoomPlayers(players.length);
    (document.querySelector('.npc-count') as HTMLElement).dataset.players=String(players.filter(p=>p.hall===this.scene.hall).length);
    const tags=new Map(Array.from(this.people.querySelectorAll<HTMLElement>('[data-player-id]'),tag=>[tag.dataset.playerId!,tag]));
    for (const player of players) {
      const tag = tags.get(player.id)??document.createElement(player.id===selfId?'span':'button'); tag.className = 'person-tag';tag.dataset.playerId=player.id;tags.delete(player.id);
      if(tag instanceof HTMLButtonElement){tag.type='button';tag.disabled=!player.connected || !this.pvp;tag.title=translateText('Действия с игроком');tag.onclick=()=>this.pvp?.openPlayer(player.id);}
      tag.textContent = player.name + ' · ' + HALLS[player.hall].number + (player.id === selfId ? translateText(' (ты)') : '') + (player.ears?' · 🙉':'') + (player.activity==='piano'?translateText(' · рояль'):player.playing ? translateText(' · играет') : player.action === 'drink' ? translateText(' · пьёт') : player.seat ? translateText(' · сидит') : '');
      const intoxication = getIntoxication(player.soberAt);
      if (intoxication.stage) tag.textContent += ' · ' + intoxication.label.toLowerCase();
      if (!player.connected) tag.classList.add('away');
      if(!tag.parentElement)this.people.append(tag);
    }
    for(const tag of tags.values())tag.remove();
  }
  private chatRow(item: Omit<ChatMessage, 'id'>) {
    const row = document.createElement('div'); row.className = item.system ? 'chat-system' : 'chat-message';
    const security = item.senderId === 'security';
    if (security) row.classList.add('security-message');
    if (!item.system) {
      const meta = document.createElement('div'); meta.className = 'chat-meta';
      const name = document.createElement('strong'); name.textContent = (security ? translateText(item.name) : item.name) + (item.senderId === this.selfId ? translateText(' · ты') : '');
      const time = document.createElement('time'); time.textContent = new Date(item.time).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
      meta.append(name, time); row.append(meta);
    }
    row.append(this.media.content(item.system || security ? translateMessage(item.text) : item.text, item.system));
    this.casino.decorate(row, item);
    return row;
  }
  private addMessage(message: ChatMessage): boolean {
    if (!this.chatReady || !this.chatVisit || message?.visitId !== this.chatVisit.id) return false;
    if (message.senderId === this.selfId && message.requestId) this.removeOutgoing(message.requestId);
    if (this.messages.has(message.id)) return false;
    this.saveChatPosition();
    this.messages.set(message.id, message);
    // Sort by server timestamps because history and new messages can cross in flight.
    const ordered = [...this.messages.values()].sort((a,b) => a.time - b.time);
    const kept = new Set([...ordered.filter(m => m.channel === 'casino').slice(-60), ...ordered.filter(m => m.channel !== 'casino').slice(-60)]);
    const sorted = ordered.filter(m => kept.has(m));
    this.messages = new Map(sorted.map(m => [m.id,m]));
    const existing = new Map(Array.from(this.list.querySelectorAll<HTMLElement>(':scope > [data-message-id]'), row => [row.dataset.messageId!, row]));
    for (const [id, row] of existing) if (!this.messages.has(id)) row.remove();
    for(const item of sorted){
      if (existing.has(item.id)) continue;
      const row = this.chatRow(item);
      row.dataset.messageId = item.id;
      this.list.insertBefore(row, this.outbox);
    }
    // Reorder only nodes that moved, keeping the current reading position intact.
    const rows = new Map(Array.from(this.list.querySelectorAll<HTMLElement>(':scope > [data-message-id]'), row => [row.dataset.messageId!, row]));
    sorted.forEach((item, index) => {
      const row = rows.get(item.id)!;
      if (this.list.children[index] !== row) this.list.insertBefore(row, this.list.children[index] || null);
    });
    this.media.prune();
    if (!this.followChat && (message.channel === 'casino' ? 'casino' : 'room') === this.casino.tab) {
      this.unread++;
      this.newMessages.textContent = tr`Новые сообщения: ${this.unread} ↓`;
      this.newMessages.hidden = false;
    }
    this.restoreChatPosition();
    return true;
  }
  private saveChatPosition() {
    if (!this.list.clientHeight) return;
    this.followChat = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 45;
    const top = this.list.getBoundingClientRect().top;
    const row = Array.from(this.list.children).find(row => row.getBoundingClientRect().bottom > top);
    this.scrollAnchor = row ? { id: (row as HTMLElement).dataset.messageId || (row as HTMLElement).dataset.chatAnchor!, offset: row.getBoundingClientRect().top - top } : undefined;
    if (this.followChat) { this.unread = 0; this.newMessages.hidden = true; }
  }
  private restoreChatPosition() {
    if (!this.list.clientHeight) return;
    if (this.followChat) this.list.scrollTop = this.list.scrollHeight;
    else if (this.scrollAnchor) {
      const row = Array.from(this.list.children).find(row => ((row as HTMLElement).dataset.messageId || (row as HTMLElement).dataset.chatAnchor) === this.scrollAnchor!.id);
      if (row) this.list.scrollTop += row.getBoundingClientRect().top - this.list.getBoundingClientRect().top - this.scrollAnchor.offset;
      else this.list.scrollTop = 0;
    }
  }
  private showLatest() {
    this.followChat = true; this.unread = 0; this.newMessages.hidden = true;
    this.restoreChatPosition();
  }
  async attachWorld(scene: RoomScene) {
    if (this.activities) return;
    const [{ ActivitiesUI }, { PvpUI }] = await Promise.all([import('./ActivitiesUI'), import('./PvpUI')]);
    this.activities = new ActivitiesUI(scene, value => {
      const type = (value as { type?: string })?.type;
      if (type === 'join' || type === 'leave') this.scene.finishMovement(() => this.client.send('activity', value));
      else this.client.send('activity', value);
    });
    this.pvp = new PvpUI(scene, this.activities, value => this.client.send('pvp', value));
    // The games turn to the money of the cashier while the player is here: the hall and the open windows hear so at once.
    let cash = cashGamesShown();
    demoWallet.addEventListener('change', () => {
      if (cash === cashGamesShown()) return;
      cash = !cash; this.client.tellMoney(); this.pvp?.moneyChanged();
    });
    this.pvp.setLateTables(this.lateTables);
    this.pvp.client.setAccount(this.auth.account?.id ?? null);
    if (this.earlyPvp) this.pvp.client.receive(this.earlyPvp.value, this.earlyPvp.at);
    this.earlyPvp = undefined;
    this.pvp.client.setConnected(this.client.status === 'connected');
    this.client.send('activities');
    prefetchDemoGames();
  }
  setPlaying(playing: boolean) { this.scene.finishMovement(() => { if (playing) this.client.send('playing',true); else this.client.releaseCabinet(); }); }
}
