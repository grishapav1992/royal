// «Чертог грома»: the board, played from a confirmed story. The order and rhythm follow the frame-by-frame
// analysis in docs/game-layout/norse-concept/animation-reference.md; the art and effects are our own.
// The stage never decides an outcome. Skipping jumps to the settled field of the same record.
import { TH_COLS, TH_ROWS, TH_SCATTER, type ThFrame, type ThSpin } from '../../src/shared/thunderHallMath';
import { t, tr } from './i18n';
import type { ThSfx } from './sound';
import {
  BOLT, ORB_GLOW, isScatter, orbArt, orbColour, position, symbolArt, symbolName, thIsOrb, thOrbValue, tierOf, TIER_TITLES,
  type ThSpinStory, type ThStory,
} from './story';

export type Banner = Readonly<{ main: string; sub?: string }>;
export type BonusHud = Readonly<{ on: boolean; left: number; multiplier: number; played: number }>;
export type Plate = Readonly<{ kind: 'big' | 'bonus' | 'retrigger' | 'end'; title: string; amount: string; note: string; countMilli?: number }>;

export interface StageUi {
  status(text: string): void;
  win(milli: number): void;
  bonus(hud: BonusHud): void;
  multiplierBump(): void;
  plate(plate: Plate, ms: number): Promise<void>;
  sfx(sfx: ThSfx, variant?: number): void;
  strike(holdMs: number): void;
  rest(): void;
  /** The element the bonus multiplier flies into, in the overlay's coordinates. */
  multiplierTarget(): HTMLElement | null;
}

type Item = { el: HTMLElement; cell: number };
class Skipped extends Error {}

const BASE_DROP = 90, CLEAR_STEP = 60, REFILL_STEP = 60;

export class BoardStage {
  readonly element: HTMLElement;
  private well: HTMLElement;
  private bannerEl: HTMLElement;
  private items: (Item | null)[] = new Array(TH_COLS * TH_ROWS).fill(null);
  private token = 0;
  private waits = new Set<() => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private speed = 1;
  private reduced = false;
  private story: ThStory | null = null;
  private moneyOf: (milli: number) => string = milli => (milli / 1000).toFixed(2);

  constructor(private doc: Document, private overlay: HTMLElement, label: string) {
    this.element = doc.createElement('div');
    this.element.className = 'th-board';
    this.bannerEl = doc.createElement('div');
    this.bannerEl.className = 'th-banner';
    this.bannerEl.setAttribute('aria-hidden', 'true');
    this.well = doc.createElement('div');
    this.well.className = 'th-well';
    this.well.setAttribute('role', 'img');
    this.well.setAttribute('aria-label', label);
    this.element.append(this.bannerEl, this.well);
  }

  setSpeed(speed: number) { this.speed = speed; }
  setReduced(reduced: boolean) { this.reduced = reduced; }

  // ---------- static field ----------

  /** Draws a settled field at once, with every orb's number shown. */
  show(grid: readonly number[], label?: string) {
    for (const item of this.items) item?.el.remove();
    this.items = grid.map((cell, p) => { const item = this.make(cell, true); this.place(item, p, position(p).row); this.well.append(item.el); return item; });
    this.clearEffects();
    if (label) this.well.setAttribute('aria-label', label);
  }

  private make(cell: number, revealed: boolean): Item {
    const el = this.doc.createElement('div');
    el.className = 'th-it';
    const img = this.doc.createElement('img');
    img.alt = ''; img.draggable = false;
    if (thIsOrb(cell)) {
      const value = thOrbValue(cell);
      el.classList.add('th-orb');
      if (!revealed) el.classList.add('th-hidden');
      el.style.setProperty('--glow', ORB_GLOW[orbColour(value)]);
      img.src = orbArt(value);
      const b = this.doc.createElement('b');
      b.textContent = '×' + value;
      el.append(img, b);
    } else {
      if (isScatter(cell)) el.classList.add('th-tree');
      img.src = symbolArt(cell);
      el.append(img);
    }
    el.title = t(symbolName(cell));
    return { el, cell };
  }

  private place(item: Item, p: number, row: number) {
    item.el.style.setProperty('--c', String(position(p).col));
    item.el.style.setProperty('--r', String(row));
  }

  private layer(cls: string, vars: Record<string, string | number>, html?: string) {
    const el = this.doc.createElement('div');
    el.className = cls;
    if (html !== undefined) el.textContent = html;
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, String(v));
    this.well.append(el);
    return el;
  }

  private clearEffects() {
    this.well.querySelectorAll('.th-edge,.th-amt,.th-burst,.th-ring,.th-dust').forEach(el => el.remove());
    this.overlay.querySelectorAll('.th-bolt,.th-fly').forEach(el => el.remove());
    for (const item of this.items) item?.el.classList.remove('th-dim', 'th-win', 'th-gone', 'th-charge', 'th-pulse');
  }

  private banner(main: string | null, sub?: string) {
    if (main === null) { this.bannerEl.classList.remove('th-on'); return; }
    this.bannerEl.replaceChildren(this.doc.createTextNode(main));
    if (sub) { const small = this.doc.createElement('small'); small.textContent = sub; this.bannerEl.append(small); }
    this.bannerEl.classList.add('th-on');
    this.bannerEl.classList.remove('th-bump'); void this.bannerEl.offsetWidth; this.bannerEl.classList.add('th-bump');
  }

  // ---------- timing ----------

  private wait(ms: number, token = this.token) {
    if (token !== this.token) throw new Skipped();
    const length = this.reduced ? Math.min(ms, 60) : ms / this.speed;
    return new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); this.timers.delete(timer); this.waits.delete(done); resolve(); };
      const timer = setTimeout(done, length);
      this.timers.add(timer); this.waits.add(done);
    }).then(() => { if (token !== this.token) throw new Skipped(); });
  }
  private later(ms: number, run: () => void) {
    const timer = setTimeout(() => { this.timers.delete(timer); run(); }, ms);
    this.timers.add(timer);
  }

  /** Ends the current playback: pending waits resolve and the caller renders the settled picture. */
  skip() {
    this.token++;
    for (const done of [...this.waits]) done();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.clearEffects();
  }

  // ---------- geometry ----------

  private point(el: HTMLElement): [number, number] {
    const o = this.overlay.getBoundingClientRect(), r = el.getBoundingClientRect();
    return [r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top];
  }
  private cellSize() { return this.well.getBoundingClientRect().width / TH_COLS; }

  // ---------- effects ----------

  private bolt(target: HTMLElement) {
    const [x, y] = this.point(target), bolt = this.doc.createElement('div');
    bolt.className = 'th-bolt';
    bolt.style.left = x + 'px'; bolt.style.top = y + 'px';
    bolt.style.backgroundImage = `url(${BOLT})`;
    this.overlay.append(bolt);
    bolt.animate([{ transform: 'translateY(-100%) scaleY(0)', opacity: 1 }, { transform: 'translateY(-100%) scaleY(1)', opacity: 1, offset: .35 }, { transform: 'translateY(-100%) scaleY(1)', opacity: 0 }],
      { duration: this.reduced ? 80 : 420 / this.speed });
    this.later(460 / this.speed, () => bolt.remove());
  }

  private burst(p: number, item: Item) {
    const { col, row } = position(p);
    const b = this.layer('th-burst', { '--c': col, '--r': row });
    this.later(380, () => b.remove());
    if (this.reduced) return;
    const cell = this.cellSize(), wr = this.well.getBoundingClientRect(), ir = item.el.getBoundingClientRect();
    const x = ir.left + ir.width / 2 - wr.left, y = ir.top + ir.height / 2 - wr.top;
    for (let i = 0; i < 7; i++) {
      const d = this.layer('th-dust', {});
      d.style.left = x + 'px'; d.style.top = y + 'px';
      const a = i / 7 * Math.PI * 2 + Math.random(), r = cell * (.18 + Math.random() * .3);
      d.animate([
        { transform: 'translate(-50%,-50%)', opacity: 1 },
        { transform: `translate(calc(-50% + ${Math.cos(a) * r}px),calc(-50% + ${Math.sin(a) * r}px))`, opacity: 1, offset: .5 },
        { transform: `translate(calc(-50% + ${Math.cos(a + 1.6) * r * 1.4}px),calc(-50% + ${Math.sin(a + 1.6) * r * 1.4 - cell * .25}px)) scale(.3)`, opacity: 0 },
      ], { duration: 900 / this.speed, easing: 'ease-out' });
      this.later(920 / this.speed, () => d.remove());
    }
  }

  /** A glowing outline around the outer edges of a winning group, and its amount at the centre. */
  private outline(positions: readonly number[], amount: string) {
    const set = new Set(positions);
    let sx = 0, sy = 0;
    for (const p of positions) {
      const { col, row } = position(p);
      sx += col + .5; sy += row + .5;
      const e = this.layer('th-edge', { '--c': col, '--r': row });
      const has = (c: number, r: number) => c >= 0 && c < TH_COLS && r >= 0 && r < TH_ROWS && set.has(r * TH_COLS + c);
      if (!has(col, row - 1)) e.dataset.t = '';
      if (!has(col, row + 1)) e.dataset.b = '';
      if (!has(col - 1, row)) e.dataset.l = '';
      if (!has(col + 1, row)) e.dataset.r = '';
    }
    this.layer('th-amt', { '--x': sx / positions.length, '--y': sy / positions.length }, amount);
  }

  private async fly(text: string, from: HTMLElement, to: HTMLElement, glow: string, token: number) {
    const [x1, y1] = this.point(from), [x2, y2] = this.point(to), f = this.doc.createElement('div');
    f.className = 'th-fly'; f.textContent = text; f.style.setProperty('--glow', glow);
    f.style.left = x1 + 'px'; f.style.top = y1 + 'px';
    this.overlay.append(f);
    const animation = f.animate([
      { transform: 'translate(-50%,-50%) scale(1)' },
      { transform: 'translate(-50%,-50%) scale(1.35)', offset: .2 },
      { transform: `translate(calc(-50% + ${x2 - x1}px),calc(-50% + ${y2 - y1}px)) scale(.7)`, opacity: .9 },
    ], { duration: this.reduced ? 60 : 620 / this.speed, easing: 'cubic-bezier(.45,0,.6,1)' });
    try { await Promise.race([animation.finished, this.wait(700, token)]); } finally { f.remove(); }
    if (token !== this.token) throw new Skipped();
  }

  /** Thor raises the hammer, lightning strikes each new orb, a ring of its colour spreads, then the number lights. */
  private async strikeOrbs(ui: StageUi, list: readonly number[], token: number) {
    if (!list.length) return;
    ui.strike(300 + list.length * 450);
    for (const p of list) {
      const item = this.items[p];
      if (!item) continue;
      ui.sfx('bolt');
      this.bolt(item.el);
      await this.wait(150, token);
      const { col, row } = position(p), ring = this.layer('th-ring', { '--c': col, '--r': row, '--glow': item.el.style.getPropertyValue('--glow') });
      this.later(540, () => ring.remove());
      item.el.classList.add('th-charge');
      await this.wait(160, token);
      item.el.classList.remove('th-hidden');
      ui.sfx('orb', Math.min(8, Math.round(Math.log2(thOrbValue(item.cell)))));
      this.later(400, () => item.el.classList.remove('th-charge'));
      await this.wait(140, token);
    }
    ui.status(t('Руна-множитель!'));
    await this.wait(200, token);
  }

  // ---------- one spin ----------

  /** The old field slides down column by column, Thor strikes on the empty board, the new field falls in. */
  private async dropIn(ui: StageUi, spin: ThSpin, token: number) {
    this.banner(null);
    const old = this.items.filter((x): x is Item => !!x);
    if (old.length) {
      ui.sfx('clear');
      for (const item of old) {
        const col = Number(item.el.style.getPropertyValue('--c'));
        item.el.style.transition = `top ${.35 / this.speed}s cubic-bezier(.5,0,.9,.6) ${col * CLEAR_STEP / this.speed}ms`;
        item.el.style.setProperty('--r', String(Number(item.el.style.getPropertyValue('--r')) + 6));
      }
      await this.wait(350 + 5 * CLEAR_STEP + 40, token);
      for (const item of old) item.el.remove();
    }
    this.items = new Array(TH_COLS * TH_ROWS).fill(null);
    ui.strike(320);
    ui.sfx('bolt');
    await this.wait(420, token);
    spin.initial.forEach((cell, p) => {
      const item = this.make(cell, false);
      item.el.style.transition = 'none';
      this.place(item, p, position(p).row - 6);
      this.well.append(item.el);
      this.items[p] = item;
    });
    void this.well.offsetHeight;
    this.settle(BASE_DROP, .42);
    for (let col = 0; col < TH_COLS; col++) this.later((420 + col * BASE_DROP) / this.speed, () => ui.sfx('land', col));
    await this.wait(420 + 5 * BASE_DROP + 80, token);
    await this.strikeOrbs(ui, spin.initial.flatMap((cell, p) => thIsOrb(cell) ? [p] : []), token);
  }

  /** Every item moves to its row with a bounce; columns start one step apart. */
  private settle(step: number, seconds: number) {
    this.items.forEach((item, p) => {
      if (!item) return;
      const { col, row } = position(p);
      item.el.style.transition = `top ${seconds / this.speed}s cubic-bezier(.3,1.25,.5,1) ${col * step / this.speed}ms,opacity .3s,transform .3s`;
      item.el.style.setProperty('--r', String(row));
    });
  }

  private async tumble(ui: StageUi, frame: ThFrame, chain: number, token: number) {
    const hit = new Set(frame.wins.flatMap(w => w.positions));
    for (const [p, item] of this.items.entries()) item?.el.classList.toggle('th-dim', !hit.has(p));
    for (const p of hit) this.items[p]?.el.classList.add('th-win');
    const lines: string[] = [];
    for (const w of frame.wins) {
      this.outline(w.positions, this.moneyOf(w.payMilli));
      lines.push(tr`${w.positions.length}× ${t(symbolName(w.symbol))} платит ${this.moneyOf(w.payMilli)}`);
    }
    ui.sfx('win');
    ui.status(lines.join(' · '));
    this.banner(tr`Выигрыш каскадов ${this.moneyOf(chain)}`);
    await this.wait(900, token);
    this.well.querySelectorAll('.th-edge,.th-amt').forEach(el => el.remove());
    ui.sfx('shatter');
    for (const p of hit) { const item = this.items[p]; if (item) { this.burst(p, item); item.el.classList.add('th-gone'); } }
    for (const item of this.items) item?.el.classList.remove('th-dim');
    await this.wait(330, token);
    for (const p of hit) { this.items[p]?.el.remove(); this.items[p] = null; }
    // Survivors fall into place, new cells drop in from above the field, column by column.
    const next: (Item | null)[] = new Array(TH_COLS * TH_ROWS).fill(null), moved = new Set(frame.drops.map(d => d.from));
    for (const [p, item] of this.items.entries()) if (item && !moved.has(p)) next[p] = item;
    for (const drop of frame.drops) next[drop.to] = this.items[drop.from];
    const perColumn = new Array(TH_COLS).fill(0);
    for (const refill of frame.refills) perColumn[position(refill.position).col]++;
    for (const refill of frame.refills) {
      const item = this.make(refill.cell, false), { col, row } = position(refill.position);
      item.el.style.transition = 'none';
      this.place(item, refill.position, row - perColumn[col]);
      this.well.append(item.el);
      next[refill.position] = item;
    }
    this.items = next;
    void this.well.offsetHeight;
    this.settle(REFILL_STEP, .4);
    for (let col = 0; col < TH_COLS; col++) if (perColumn[col]) this.later((400 + col * REFILL_STEP) / this.speed, () => ui.sfx('land', col));
    await this.wait(400 + 5 * REFILL_STEP + 120, token);
    await this.strikeOrbs(ui, frame.refills.filter(r => thIsOrb(r.cell)).map(r => r.position), token);
  }

  private orbItems() { return this.items.flatMap((item, p) => item && thIsOrb(item.cell) ? [{ item, p }] : []); }

  private async collect(ui: StageUi, s: ThSpinStory, token: number) {
    const spin = s.spin, orbs = this.orbItems();
    if (!spin.tumbleMilli) {
      if (orbs.length) ui.status(s.free ? t('Руны без выигрыша не входят в множитель') : t('Руна без выигрыша не срабатывает'));
      return;
    }
    const chain = this.moneyOf(spin.tumbleMilli);
    if (!s.free) {
      if (!orbs.length) return;
      let sum = 0;
      for (const [index, { item }] of orbs.entries()) {
        const value = thOrbValue(item.cell);
        item.el.classList.add('th-spent');
        await this.fly('×' + value, item.el, this.bannerEl, item.el.style.getPropertyValue('--glow'), token);
        sum += value;
        ui.sfx('collect', Math.min(6, index));
        this.banner(`${chain} × ${sum}`, t('Выигрыш каскадов × руны'));
        await this.wait(140, token);
      }
      await this.wait(600, token);
      const result = this.moneyOf(spin.tumbleMilli * sum);
      this.banner(result, t('Выигрыш вращения'));
      ui.status(`${chain} × ${sum} = ${result}`);
      await this.wait(650, token);
      return;
    }
    // Free spin: the orbs on the field join the bonus multiplier, then the whole multiplier applies.
    let multiplier = s.multiplierBefore;
    const target = ui.multiplierTarget();
    for (const { item } of orbs) {
      const value = thOrbValue(item.cell);
      item.el.classList.add('th-spent');
      if (target) await this.fly('×' + value, item.el, target, item.el.style.getPropertyValue('--glow'), token);
      multiplier += value;
      ui.bonus({ on: true, left: s.awardedAfter - s.playedAfter, multiplier, played: s.playedAfter });
      ui.multiplierBump(); ui.sfx('mult');
      await this.wait(140, token);
    }
    const applied = Math.max(1, s.multiplierAfter);
    if (s.multiplierAfter > 0 && target) await this.fly('×' + s.multiplierAfter, target, this.bannerEl, '#ffb547', token);
    this.banner(`${chain} × ${applied}`, t('Общий множитель бонуса'));
    await this.wait(600, token);
    const result = this.moneyOf(spin.tumbleMilli * applied);
    this.banner(result, t('Выигрыш вращения'));
    ui.status(`${chain} × ${applied} = ${result}`);
    await this.wait(650, token);
  }

  private trees() { return this.items.flatMap((item, p) => item && item.cell === TH_SCATTER ? [{ item, p }] : []); }

  private async pulseTrees(ui: StageUi, ms: number, token: number) {
    const trees = this.trees();
    for (const { item } of trees) item.el.classList.add('th-pulse');
    ui.sfx('scatter');
    await this.wait(ms, token);
    for (const { item } of trees) item.el.classList.remove('th-pulse');
  }

  private async playSpin(ui: StageUi, s: ThSpinStory, token: number, bonus: { left: number; multiplier: number }) {
    if (s.free) ui.bonus({ on: true, left: bonus.left - 1, multiplier: s.multiplierBefore, played: s.playedAfter });
    ui.status(s.free ? tr`Бесплатное вращение ${s.playedAfter}` : t('Вращение'));
    await this.dropIn(ui, s.spin, token);
    let chain = 0;
    for (const frame of s.spin.frames) { chain += frame.winMilli; await this.tumble(ui, frame, chain, token); }
    if (s.spin.limited) ui.status(t('Достигнут предел каскадов: поле засчитано как есть'));
    await this.collect(ui, s, token);
    if (!s.free && s.scatterMilli) {
      await this.pulseTrees(ui, 900, token);
      ui.status(tr`Иггдрасиль ×${s.spin.scatters} платит ${this.moneyOf(s.scatterMilli)}`);
      await this.wait(500, token);
    }
    ui.win(s.totalAfter);
    if (!s.milli && !s.spin.frames.length && !this.orbItems().length) ui.status(s.free ? t('Пустое вращение') : t('Без выигрыша'));
    const tier = tierOf(s.milli);
    if (tier === 'big' || tier === 'mighty' || tier === 'legend') {
      ui.sfx('big');
      await ui.plate({ kind: 'big', title: t(TIER_TITLES[tier]), amount: this.moneyOf(s.milli), note: t('Нажмите, чтобы продолжить'), countMilli: s.milli }, this.reduced ? 400 : 4200 / this.speed);
      if (token !== this.token) throw new Skipped();
    }
    if (s.free && s.extraSpins > 0) {
      await this.pulseTrees(ui, 1000, token);
      ui.bonus({ on: true, left: s.awardedAfter - s.playedAfter, multiplier: s.multiplierAfter, played: s.playedAfter });
      ui.sfx('retrigger');
      await ui.plate({ kind: 'retrigger', title: t('Поздравляем!'), amount: '+' + s.extraSpins, note: t('бесплатных вращений') }, 2200 / this.speed);
      if (token !== this.token) throw new Skipped();
    }
  }

  /** Plays the whole confirmed round. Resolves `false` when skipped; the caller then shows the settled picture. */
  async play(story: ThStory, ui: StageUi, money: (milli: number) => string): Promise<boolean> {
    this.skip();
    const token = this.token;
    this.story = story; this.moneyOf = money;
    try {
      let bonus = { left: 0, multiplier: 0 }, inBonus = false;
      if (story.mode === 'buy') {
        ui.sfx('bonus');
        await ui.plate({ kind: 'bonus', title: t('Бонус куплен'), amount: String(story.spins[0]?.awardedAfter ?? 15), note: t('бесплатных вращений · руны копятся до конца бонуса') }, 2600 / this.speed);
        if (token !== this.token) throw new Skipped();
        inBonus = true; bonus = { left: 15, multiplier: 0 };
        ui.bonus({ on: true, left: 15, multiplier: 0, played: 0 });
      }
      for (const s of story.spins) {
        if (s.free && !inBonus) {
          // The paid spin triggered the bonus: the trees pulse, then the plate opens the free spins.
          await this.pulseTrees(ui, 1400, token);
          inBonus = true; bonus = { left: 15, multiplier: 0 };
          ui.bonus({ on: true, left: 15, multiplier: 0, played: 0 });
          ui.sfx('bonus');
          await ui.plate({ kind: 'bonus', title: t('Поздравляем!'), amount: '15', note: t('бесплатных вращений · руны копятся до конца бонуса') }, 2600 / this.speed);
          if (token !== this.token) throw new Skipped();
        }
        await this.playSpin(ui, s, token, bonus);
        if (s.free) bonus = { left: s.awardedAfter - s.playedAfter, multiplier: s.multiplierAfter };
        await this.wait(s.free ? 450 : 200, token);
      }
      if (story.capped) ui.status(t('Достигнут предел выигрыша 5000 ставок'));
      if (inBonus) {
        const won = story.totalMilli - (story.mode === 'buy' ? 0 : story.spins[0].milli);
        ui.sfx('end');
        await ui.plate({ kind: 'end', title: t('Бонус завершён'), amount: money(Math.max(0, won)), note: tr`Сыграно вращений: ${story.spins.filter(s => s.free).length}` }, 3200 / this.speed);
        if (token !== this.token) throw new Skipped();
      }
      ui.rest();
      return true;
    } catch (error) {
      if (error instanceof Skipped) return false;
      throw error;
    }
  }

  /** The settled picture of a round: its last field, every orb shown, nothing pending. */
  settled(story: ThStory, label?: string) {
    this.skip();
    const last = story.spins[story.spins.length - 1];
    if (last) this.show(last.spin.final, label);
    this.banner(null);
  }

  destroy() { this.skip(); this.element.remove(); }
}
