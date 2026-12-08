/**
 * Generic layout rules that hold for every game, evaluated inside one document
 * (the host page or a game iframe). Serialised by Playwright: keep it self-contained.
 */
export type SweepIssue = {
 rule: 'text-overlap' | 'text-clipped' | 'text-ellipsis' | 'outside-window' | 'control-covered' | 'control-overlap' | 'small-target' | 'host-scroll' | 'page-scroll' | 'small-field';
 severity: 'error' | 'warning';
 target: string;
 detail: string;
 boxes: {x: number; y: number; width: number; height: number}[];
};
export type SweepInput = {scope: string; phone: boolean; ignore: string[]};

export function sweepDocument(input: SweepInput): SweepIssue[] {
 const issues: SweepIssue[] = [];
 const scope = document.querySelector<HTMLElement>(input.scope) ?? document.body;
 const W = innerWidth, H = innerHeight, TOL = 2;
 type Box = {x: number; y: number; width: number; height: number; right: number; bottom: number};
 const box = (r: DOMRect | Box): Box => ({x: r.x, y: r.y, width: r.width, height: r.height, right: r.x + r.width, bottom: r.y + r.height});
 const plain = (b: Box) => ({x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height)});
 const ignored = (el: Element) => input.ignore.some(selector => el.closest(selector));
 const visible = (el: Element) => (el as HTMLElement).checkVisibility?.({opacityProperty: true, visibilityProperty: true}) ?? true;
 // Screen-reader-only text lives in a 1px clipped box: not part of the visual layout.
 const readerOnly = (el: Element) => {
  for (let p: Element | null = el, depth = 0; p && depth < 4; p = p.parentElement, depth++) {
   const r = p.getBoundingClientRect(), s = getComputedStyle(p);
   if ((r.width <= 2 || r.height <= 2) && (s.overflow !== 'visible' || s.clip !== 'auto' || s.clipPath !== 'none')) return true;
  }
  return false;
 };
 const name = (el: Element) => {
  const parts: string[] = [];
  for (let node: Element | null = el; node && node !== scope && parts.length < 3; node = node.parentElement) {
   const classes = [...node.classList].filter(c => !/^(is-|has-)/.test(c)).slice(0, 2).join('.');
   const data = [...node.attributes].find(a => a.name.startsWith('data-') && a.name !== 'data-state')?.name;
   parts.unshift(node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (classes ? '.' + classes : '') + (data && !classes ? `[${data}]` : ''));
  }
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 32);
  return parts.join(' > ') + (text ? ` «${text}»` : '');
 };
 const intersect = (a: Box, b: Box) => ({w: Math.min(a.right, b.right) - Math.max(a.x, b.x), h: Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)});
 const related = (a: Element, b: Element) => a === b || a.contains(b) || b.contains(a);
 const hitAt = (b: Box) => document.elementFromPoint(Math.min(W - 1, Math.max(0, b.x + b.width / 2)), Math.min(H - 1, Math.max(0, b.y + b.height / 2)));

 // Part of a box left after every clipping ancestor; scrolled-away and image-replaced text has none.
 const clippedTo = (el: Element, b: Box): Box | null => {
  let x = b.x, y = b.y, right = b.right, bottom = b.bottom;
  for (let p: Element | null = el; p && p !== document.documentElement; p = p.parentElement) {
   const s = getComputedStyle(p);
   if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
   const r = p.getBoundingClientRect();
   x = Math.max(x, r.left); y = Math.max(y, r.top); right = Math.min(right, r.right); bottom = Math.min(bottom, r.bottom);
  }
  return right - x > 1 && bottom - y > 1 ? {x, y, width: right - x, height: bottom - y, right, bottom} : null;
 };
 const insideScroller = (el: Element) => {
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
   const s = getComputedStyle(p);
   if (/(auto|scroll)/.test(s.overflowX + s.overflowY) && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)) return p;
  }
  return null;
 };
 // Text: one entry per rendered line fragment of every visible text node.
 type Fragment = {el: Element; box: Box; full: Box; text: string};
 const fragments: Fragment[] = [];
 const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
 for (let node = walker.nextNode(); node; node = walker.nextNode()) {
  const text = node.textContent?.replace(/\s+/g, ' ').trim();
  const el = node.parentElement;
  if (!text || !el || ignored(el) || !visible(el) || readerOnly(el) || el.closest('script,style,noscript,template,option')) continue;
  const ink = getComputedStyle(el);
  if (/rgba\(.*,\s*0\)$|transparent/.test(ink.color) && ink.textShadow === 'none' && ink.webkitTextStrokeWidth === '0px') continue; // text kept only for screen readers
  const range = document.createRange(); range.selectNodeContents(node);
  const scroller = insideScroller(el);
  for (const rect of range.getClientRects()) {
   if (rect.width < 2 || rect.height < 4) continue;
   const seen = clippedTo(el, box(rect)); if (!seen) continue; // scrolled away or hidden on purpose
   if (scroller && (seen.width < rect.width * 0.9 || seen.height < rect.height * 0.9)) continue; // half-scrolled list row
   fragments.push({el, box: seen, full: box(rect), text});
  }
 }
 const textOwners = new Set(fragments.map(f => f.el));
 // A fragment counts only when nothing unrelated (a dialog, a card, an overlay) is painted over its centre.
 const shown = fragments.filter(f => {
  const hit = hitAt(f.box); if (!hit) return false;
  if (related(hit, f.el) || getComputedStyle(f.el).pointerEvents === 'none' && f.el.contains(hit)) return true;
  for (let n: Element | null = hit; n; n = n.parentElement) if (textOwners.has(n)) return true; // another label: overlap candidate
  return getComputedStyle(hit).pointerEvents === 'none';
 });
 const reported = new Set<string>();
 const add = (issue: SweepIssue) => { const key = issue.rule + issue.target; if (!reported.has(key)) { reported.add(key); issues.push(issue); } };
 for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
  const a = shown[i], b = shown[j]; if (related(a.el, b.el)) continue;
  if ([a, b].some(f => f.text.length === 1 && !/[\p{L}\p{N}]/u.test(f.text))) continue; // a lone icon glyph (⟳, ✦) set against its label
  const o = intersect(a.box, b.box); if (o.w <= TOL || o.h <= TOL) continue;
  const smaller = Math.min(a.box.width * a.box.height, b.box.width * b.box.height);
  if (o.w * o.h < smaller * 0.12 || o.h < 6 || o.h < Math.min(a.box.height, b.box.height) * 0.4) continue; // tight line boxes, not glyphs
  if (a.text === b.text && o.w * o.h > smaller * 0.8) continue; // deliberate stacked copies (glow, shadow layers)
  add({rule: 'text-overlap', severity: 'error', target: name(a.el) + ' ⟷ ' + name(b.el), detail: `пересечение ${Math.round(o.w)}×${Math.round(o.h)} px`, boxes: [plain(a.box), plain(b.box)]});
 }
 for (const f of shown) {
  if (f.box.x < -TOL || f.box.y < -TOL || f.box.right > W + TOL || f.box.bottom > H + TOL) {
   add({rule: 'outside-window', severity: 'error', target: name(f.el), detail: 'текст за краем окна', boxes: [plain(f.box)]}); continue;
  }
  const own = getComputedStyle(f.el);
  const clamped = own.webkitLineClamp !== 'none' && own.webkitLineClamp !== '' && f.el.scrollHeight > f.el.clientHeight + 1;
  if (clamped || own.textOverflow === 'ellipsis' && f.el.scrollWidth > f.el.clientWidth + 1) {
   add({rule: 'text-ellipsis', severity: 'warning', target: name(f.el), detail: 'текст сокращён многоточием', boxes: [plain(box(f.el.getBoundingClientRect()))]}); continue;
  }
  for (let p = f.el as Element | null; p && p !== document.documentElement; p = p.parentElement) {
   const s = getComputedStyle(p);
   if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
   const scrollable = /(auto|scroll)/.test(s.overflowX + s.overflowY) && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1);
   if (scrollable) break;
   const r = box(p.getBoundingClientRect());
   const cut = Math.max(r.x - f.full.x, f.full.right - r.right, r.y - f.full.y, f.full.bottom - r.bottom);
   if (cut > Math.max(TOL, f.full.height * 0.2)) {
    add({rule: 'text-clipped', severity: 'error', target: name(f.el), detail: `обрезан краем ${name(p).split(' «')[0]} на ${Math.round(cut)} px`, boxes: [plain(f.full)]});
    break;
   }
  }
 }

 // The game's own edge: the host game area on the page, the whole window inside an iframe.
 const E = document.querySelector('#mini-game')?.getBoundingClientRect() ?? {left: 0, top: 0, right: W, bottom: H};
 // Controls: inside the window, not covered, not overlapping, big enough for a finger on phones.
 const controls = [...scope.querySelectorAll<HTMLElement>('button,select,input:not([type=hidden]),textarea,a[href],[role=button],[role=tab],summary')]
  .filter(el => !ignored(el) && visible(el) && !readerOnly(el) && getComputedStyle(el).pointerEvents !== 'none')
  .map(el => ({el, target: (el.matches('input[type=checkbox],input[type=radio]') && el.closest('label')) || el}))
  .map(c => ({...c, box: box(c.target.getBoundingClientRect())}))
  .filter(c => c.box.width >= 1 && c.box.height >= 1)
  .map(c => ({...c, seen: clippedTo(c.target, c.box)}))
  .filter(c => !!c.seen && (!insideScroller(c.target) || c.seen.width >= c.box.width * 0.9 && c.seen.height >= c.box.height * 0.9))
  .map(c => ({...c, full: c.box, box: c.seen!}));
 for (const c of controls) {
  if (c.box.x < -TOL || c.box.y < -TOL || c.box.right > W + TOL || c.box.bottom > H + TOL) {
   add({rule: 'outside-window', severity: 'error', target: name(c.el), detail: 'кнопка за краем окна', boxes: [plain(c.box)]}); continue;
  }
  // Cut off where the visible part meets the window edge: the rest of the button is beyond the screen.
  const atEdge = (c.box.right >= E.right - 1 && c.full.right > c.box.right + 4) || (c.box.x <= E.left + 1 && c.full.x < c.box.x - 4) || (c.box.bottom >= E.bottom - 1 && c.full.bottom > c.box.bottom + 4) || (c.box.y <= E.top + 1 && c.full.y < c.box.y - 4);
  // A large figure that is itself the button (a cropped portrait) stays easy to tap: its frame may meet the window edge.
  const figure = c.box.width >= 120 && c.box.height >= 120;
  if (atEdge && !figure) { add({rule: 'outside-window', severity: 'error', target: name(c.el), detail: 'кнопка обрезана краем окна', boxes: [plain(c.box)]}); continue; }
  const hit = hitAt(c.box);
  if (hit && !related(hit, c.target) && !related(hit, c.el)) {
   add({rule: 'control-covered', severity: 'error', target: name(c.el), detail: 'центр кнопки закрыт: ' + name(hit).split(' «')[0], boxes: [plain(c.box)]});
  }
  if (input.phone && !c.el.matches('input[type=range]') && Math.min(c.box.width, c.box.height) < 40) {
   add({rule: 'small-target', severity: 'warning', target: name(c.el), detail: `${Math.round(c.box.width)}×${Math.round(c.box.height)} px, меньше 40 для пальца`, boxes: [plain(c.box)]});
  }
 }
 for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
  const a = controls[i], b = controls[j]; if (related(a.target, b.target)) continue;
  const o = intersect(a.box, b.box);
  if (o.w > 4 && o.h > 4) add({rule: 'control-overlap', severity: 'error', target: name(a.el) + ' ⟷ ' + name(b.el), detail: `кнопки перекрываются на ${Math.round(o.w)}×${Math.round(o.h)} px`, boxes: [plain(a.box), plain(b.box)]});
 }

 // Scrolling: the host stage must fit, and the page must never scroll sideways.
 const stage = document.querySelector<HTMLElement>('.mini-stage');
 if (stage && (stage.scrollHeight > stage.clientHeight + 2 || stage.scrollWidth > stage.clientWidth + 2)) {
  // A stage with overflow hidden (the scaled "fit" plane) cannot scroll: its extent may include invisible overflow,
  // and anything visible that is cut is reported by the clipping rules, so this case is only a warning.
  const locked = getComputedStyle(stage).overflow === 'hidden';
  add({rule: 'host-scroll', severity: locked ? 'warning' : 'error', target: 'окно игры', detail: `содержимое больше окна: ${stage.scrollWidth}×${stage.scrollHeight} при ${stage.clientWidth}×${stage.clientHeight}${locked ? ', окно не прокручивается' : ''}`, boxes: [plain(box(stage.getBoundingClientRect()))]});
 }
 const page = document.scrollingElement;
 if (page && page.scrollWidth > W + 1) add({rule: 'page-scroll', severity: 'error', target: 'страница', detail: `прокрутка вбок на ${page.scrollWidth - W} px`, boxes: []});
 return issues;
}
