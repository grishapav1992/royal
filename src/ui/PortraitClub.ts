import type { RoomScene } from '../game/RoomScene';
import type { ChatChannel } from '../shared/chat';
import { HALLS, isCasinoFloor } from '../shared/world';
import { language } from '../i18n';
import './portrait-club.css';

export const portraitPhone = window.matchMedia('(pointer: coarse) and (max-width: 700px) and (orientation: portrait)');
export const isPortraitClub = () => portraitPhone.matches && document.body.dataset.entryMode === 'club';

const label = (ru: string, en: string) => language === 'en' ? en : ru;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;

function button(text: string, action: () => void, className = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.onclick = action;
  return b;
}

/** A finger is a tap only after it lifts. A pinch must never walk to its first contact. */
function installGestures(scene: RoomScene, signal: AbortSignal) {
  const canvas = scene.game.canvas;
  let tap: TouchEvent | undefined;
  let zoom = 1, startZoom = zoom, span = 0;
  const distance = (t: TouchList) => Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY);
  const options = { signal, capture: true, passive: false };
  scene.setPhoneZoom(zoom);
  canvas.addEventListener('touchstart', event => {
    event.stopImmediatePropagation();
    tap = event.touches.length === 1 ? event : undefined;
    if (event.touches.length === 2) {
      span = distance(event.touches);
      startZoom = zoom;
    }
  }, options);
  canvas.addEventListener('touchmove', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const first = event.touches[0];
    const origin = tap?.changedTouches[0];
    if (!first || (origin && Math.hypot(first.clientX - origin.clientX, first.clientY - origin.clientY) > 12)) tap = undefined;
    if (event.touches.length === 2 && span && scene.phoneAction !== 'follow') {
      zoom = Math.max(.62, Math.min(1.4, startZoom * distance(event.touches) / span));
      scene.setPhoneZoom(zoom);
    }
  }, options);
  canvas.addEventListener('touchcancel', () => { tap = undefined; span = 0; }, options);
  canvas.addEventListener('touchend', event => {
    const start = tap;
    tap = undefined;
    span = 0;
    // Use Phaser's own hit tests and dispatch to the same NPCs and objects as a mouse click.
    if (start && !event.touches.length) {
      const overview = scene.phoneAction === 'follow';
      scene.input.manager.touch.onTouchStart(start);
      if (overview && scene.phoneAction === 'follow') get('#room-overview').click();
    }
    else { event.preventDefault(); event.stopImmediatePropagation(); }
  }, options);
}

function mount(scene: RoomScene, closePanels: () => void) {
  const events = new AbortController();
  const { signal } = events;
  const body = document.body, app = get('#app'), footer = get('.room-dock'), room = get('.room-panel');
  const tabs = get('.panel-tabs'), games = get('#games-tab'), overview = get('#room-overview');
  const interaction = get('#interact') as HTMLButtonElement, interactLabel = get('#interact-label');
  const dock = document.querySelector<HTMLElement>('#club-chat-dock');
  const nav = document.createElement('div');
  nav.className = 'phone-nav';
  const shade = button('', () => close(), 'phone-shade');
  shade.setAttribute('aria-label', label('Закрыть', 'Close'));
  const sheet = document.createElement('section');
  sheet.className = 'phone-sheet';
  const heading = document.createElement('h2');
  const closeButton = () => {
    const b = button('×', () => close(), 'phone-close');
    b.setAttribute('aria-label', label('Закрыть', 'Close'));
    return b;
  };
  const chatClose = closeButton();
  let active: 'routes' | 'more' | 'chat' | '' = '';
  const unread = new Map<ChatChannel, number>();
  const chatPanel = dock?.querySelector<HTMLElement>('#chat-panel');
  const selectedChannel = (): ChatChannel => chatPanel?.dataset.tab === 'room' ? 'room' : 'casino';
  const previewChannel = () => Array.from(unread.keys()).at(-1) ?? selectedChannel();
  const summary = button('', () => open('chat'), 'phone-summary');
  const preview = document.createElement('span'), count = document.createElement('b');
  summary.append(label('Чат', 'Chat'), preview, count);
  summary.setAttribute('aria-controls', 'club-chat-dock');
  const floor = button('', () => open('routes'), 'phone-floor');
  floor.setAttribute('aria-haspopup', 'dialog');
  const mapHint = document.createElement('span');
  mapHint.className = 'phone-map-hint';
  mapHint.textContent = label('Коснись места на карте, чтобы пойти туда', 'Tap a spot on the map to walk there');
  const map = button(label('Карта', 'Map'), () => {
    closePanels();
    overview.click();
  }, 'phone-map');
  const more = button(label('Ещё', 'More'), () => open('more'), 'phone-more');
  const main = button('', () => {
    closePanels();
    if (scene.phoneAction === 'routes') open('routes');
    else if (scene.phoneAction === 'follow') overview.click();
    else scene.usePhoneAction();
  }, 'phone-action');
  const icon = (b: HTMLElement, path: string) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(svg.namespaceURI, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    b.prepend(svg);
  };
  icon(map, 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16');
  icon(more, 'M5 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 1 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 1 0 0-2');
  icon(summary, 'M21 11a9 9 0 0 1-13 8l-5 2 1.5-5A9 9 0 1 1 21 11z');
  nav.append(map, main, more);
  if (dock) {
    dock.querySelector('.chat-heading')!.append(chatClose);
    footer.append(summary);
  }
  footer.append(nav);
  get('.header-actions').before(tabs);
  room.append(floor, mapHint);
  app.append(shade, sheet);
  body.classList.add('portrait-club');
  installGestures(scene, signal);

  const updateChat = () => {
    if (!dock) return;
    summary.hidden = dock.hasAttribute('data-chat-unavailable');
    if (summary.hidden && active === 'chat') close();
    if (active === 'chat') unread.delete(selectedChannel());
    const rows = dock.querySelectorAll<HTMLElement>(`#chat-log > .chat-message[data-chat-channel="${previewChannel()}"][data-message-id]`);
    const row = rows[rows.length - 1];
    const author = row?.querySelector('.chat-author, .chat-meta strong')?.textContent;
    const text = row?.querySelector('p')?.textContent || row?.querySelector('img')?.alt;
    preview.textContent = text ? [author, text].filter(Boolean).join(' · ') : label('Открыть переписку', 'Open conversation');
    const total = (unread.get('casino') ?? 0) + (unread.get('room') ?? 0);
    count.hidden = !total;
    count.textContent = total > 99 ? '99+' : String(total);
  };
  const observer = new MutationObserver(records => {
    if (records.some(record => record.target === dock)) unread.clear();
    updateChat();
  });
  if (dock && chatPanel) {
    observer.observe(get('#chat-log'), { childList: true });
    observer.observe(dock, { attributeFilter: ['data-chat-unavailable', 'data-chat-hall'] });
    observer.observe(chatPanel, { attributeFilter: ['data-tab'] });
    dock.addEventListener('clubmessage', event => {
      if (dock.classList.contains('game-chat-dock')) return;
      const channel = (event as CustomEvent<ChatChannel>).detail;
      if (active !== 'chat' || selectedChannel() !== channel) {
        const next = (unread.get(channel) ?? 0) + 1;
        // Keep the most recent unread channel last for the preview and its tap target.
        unread.delete(channel);
        unread.set(channel, next);
      }
      updateChat();
    }, { signal });
    updateChat();
  }
  function close() {
    if (active === 'chat' && dock?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    active = '';
    shade.hidden = sheet.hidden = true;
    summary.setAttribute('aria-expanded', 'false');
    body.removeAttribute('data-phone-panel');
    app.style.removeProperty('--phone-height');
    app.style.removeProperty('--phone-top');
  }
  const syncViewport = () => {
    if (active === 'chat') app.style.setProperty('--phone-top', (window.visualViewport?.offsetTop ?? 0) + 'px');
  };
  window.visualViewport?.addEventListener('resize', syncViewport, { signal });
  window.visualViewport?.addEventListener('scroll', syncViewport, { signal });
  function open(type: Exclude<typeof active, ''>) {
    if (type === 'chat' && (!dock || dock.hasAttribute('data-chat-unavailable'))) return;
    closePanels();
    close();
    active = type;
    shade.hidden = false;
    if (type === 'chat') app.style.setProperty('--phone-height', app.clientHeight + 'px');
    body.dataset.phonePanel = type;
    if (type === 'chat' && dock) {
      syncViewport();
      const channel = previewChannel();
      if (channel !== selectedChannel()) get(`#chat-panel [data-chat-tab="${channel}"]`).click();
      updateChat();
      summary.setAttribute('aria-expanded', 'true');
      const log = get('#chat-log');
      log.scrollTop = log.scrollHeight;
      // Focusing a control inside the composer stops walking. Reading should not.
      dock.tabIndex = -1;
      dock.focus({ preventScroll: true });
      dock.removeAttribute('tabindex');
      return;
    }
    const row = (title: string, run: () => void) => sheet.append(button(title, () => {
      close();
      if (scene.phoneAction === 'follow') overview.click();
      run();
    }));
    const shortcut = (selector: string, title?: string) => {
      const target = document.querySelector<HTMLButtonElement>(selector);
      if (target && !target.hidden) row(title ?? target.textContent!.trim(), () => target.click());
    };
    const dismiss = closeButton();
    sheet.hidden = false;
    heading.textContent = type === 'routes' ? label('Куда пойти?', 'Where to?') : label('Действия', 'Actions');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', heading.textContent);
    sheet.replaceChildren(heading, dismiss);
    if (type === 'routes') {
      if (scene.hall === 'arcade') {
        shortcut('#visit-bar', label('К бару Миры', 'Mira’s bar'));
        shortcut('#holiday-tree-shortcut', label('К новогодней ёлке', 'Visit the holiday tree'));
        shortcut('#luelon-zone-shortcut');
      }
      if (isCasinoFloor(scene.hall)) shortcut('#elevator-shortcut');
      get('#floor-links').querySelectorAll<HTMLButtonElement>('button').forEach(b => row(b.textContent!.trim(), () => b.click()));
      for (const { id, name } of scene.phoneGuests()) {
        row(label('Игрок · ', 'Player · ') + name, () => scene.onPlayer(id));
      }
    } else {
      row(label('Куда пойти?', 'Where to?'), () => open('routes'));
      if (dock) shortcut('#emote-toggle');
      row(body.classList.contains('phone-leaps') ? label('Скрыть прыжок и подкат', 'Hide jump and slide') : label('Показать прыжок и подкат', 'Show jump and slide'), () => body.classList.toggle('phone-leaps'));
      if (isCasinoFloor(scene.hall)) shortcut('.flag-tote-announcement', label('Флаговый тотализатор', 'Flag totalizator'));
      shortcut('#help', label('Как играть', 'How to play'));
    }
    dismiss.focus({ preventScroll: true });
  }
  close();
  const captions = {
    bar: label('К бару', 'Go to bar'), talk: label('Поговорить', 'Talk'), stop: label('Остановиться', 'Stop'),
    stand: label('Встать', 'Stand up'), lift: label('Лифт', 'Elevator'), routes: label('Куда пойти?', 'Where to?'),
    follow: label('К персонажу', 'Back to player'), chest: label('Осмотреть сундук', 'Inspect chest'),
  };
  let lastPursuit = false;
  const update = () => {
    const key = scene.phoneAction;
    const pursuit = scene.pursued;
    if (pursuit !== lastPursuit) {
      body.classList.toggle('phone-pursuit', pursuit);
      lastPursuit = pursuit;
    }
    const text = key === 'play' ? interactLabel.textContent! : captions[key];
    if (main.textContent !== text) main.textContent = text;
    const disabled = key === 'play' && interaction.disabled;
    if (main.disabled !== disabled) main.disabled = disabled;
    const title = HALLS[scene.hall].name + '  ▾';
    if (floor.textContent !== title) floor.textContent = title;
  };
  scene.events.on('postupdate', update);
  update();
  games.addEventListener('click', () => close(), { signal });
  document.addEventListener('keydown', e => {
    if (active && e.key === 'Escape') { e.preventDefault(); close(); }
  }, { signal });
  return () => {
    close();
    events.abort();
    observer.disconnect();
    scene.events.off('postupdate', update);
    scene.setPhoneZoom(undefined);
    footer.prepend(tabs);
    for (const el of [summary, nav, floor, mapHint, chatClose, shade, sheet]) el.remove();
    body.classList.remove('portrait-club', 'phone-leaps', 'phone-pursuit');
  };
}

export function installPortraitClub(scene: RoomScene, closePanels: () => void) {
  let unmount: (() => void) | undefined;
  const sync = () => {
    if (isPortraitClub()) unmount ??= mount(scene, closePanels);
    else { unmount?.(); unmount = undefined; }
  };
  const modes = new MutationObserver(sync);
  modes.observe(document.body, { attributes: true, attributeFilter: ['data-entry-mode'] });
  portraitPhone.addEventListener('change', sync);
  scene.events.once('shutdown', () => {
    modes.disconnect();
    portraitPhone.removeEventListener('change', sync);
    unmount?.();
  });
  sync();
}
