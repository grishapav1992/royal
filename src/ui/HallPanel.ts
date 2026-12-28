import type { RoomScene } from '../game/RoomScene';
import { clubText } from './clubMoney';
import { placeInHall, type HallAnchor } from './hallAnchor';
import './player-menu.css';

/** A small panel beside a character or a table. The hall stays live underneath, a press elsewhere closes it. */
export abstract class HallPanel {
  protected root = document.createElement('section');
  protected events = new AbortController();
  private shown = ''; private frame = 0;
  constructor(protected scene: RoomScene, id: string) {
    this.root.id = id; this.root.className = 'player-menu'; this.root.hidden = true; this.root.tabIndex = -1; this.root.setAttribute('role', 'dialog');
    document.body.append(this.root);
    const signal = this.events.signal;
    this.root.addEventListener('click', event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button'); if (!button || button.disabled) return;
      if ('close' in button.dataset) this.close();
      else if ('topUp' in button.dataset) { this.close(); window.dispatchEvent(new Event('royal-open-wallet')); }
      else this.press(button);
    }, { signal });
    this.root.addEventListener('submit', event => { event.preventDefault(); this.submit(this.root.querySelector<HTMLInputElement>('input')!.value); }, { signal });
    // Capture runs before the hall handles the same press, so a press on another character opens their menu.
    document.addEventListener('pointerdown', event => { if (this.isOpen && !this.root.contains(event.target as Node)) this.close(); }, { capture: true, signal });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && this.isOpen) { event.preventDefault(); this.close(); } }, { signal });
  }
  protected abstract anchor(): HallAnchor | null;
  protected abstract render(): void;
  protected abstract press(button: HTMLButtonElement): void;
  protected abstract submit(text: string): void;
  get isOpen() { return !this.root.hidden; }
  protected show(keyboard: boolean) {
    this.root.hidden = false; this.render(); cancelAnimationFrame(this.frame); this.follow();
    if (keyboard) this.root.querySelector<HTMLButtonElement>('button:not(:disabled):not([data-close]):not([data-wave])')?.focus({ preventScroll: true });
  }
  close() {
    if (!this.isOpen) return;
    const focused = this.root.contains(document.activeElement);
    this.root.hidden = true; this.shown = ''; this.root.innerHTML = ''; cancelAnimationFrame(this.frame);
    if (focused) document.querySelector<HTMLElement>('#game')?.focus({ preventScroll: true });
  }
  tick() { if (this.isOpen) { if (document.querySelector('dialog[open]')) this.close(); else this.render(); } }
  private follow = () => { if (!this.isOpen) return; placeInHall(this.root, this.anchor()); this.frame = requestAnimationFrame(this.follow); };
  /** Redraws only what changed and keeps the keyboard on the same button. */
  protected paint(text: string) {
    const html = clubText(text);
    if (html === this.shown) return;
    const focused = document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement) ? document.activeElement : null;
    const key = focused?.dataset.key;
    this.shown = html; this.root.innerHTML = html;
    if (focused) (key && this.root.querySelector<HTMLElement>(`[data-key="${key}"]:not(:disabled)`) || this.root.querySelector<HTMLElement>('input,div button:not(:disabled)') || this.root.querySelector<HTMLElement>('[data-close]'))?.focus({ preventScroll: true });
  }
  /** Changes only the line under the field, so the typed text stays. */
  protected showError(text: string) { const note = this.root.querySelector<HTMLElement>('[data-own-note]'); if (note) { note.textContent = clubText(text); note.classList.add('error'); } }
  destroy() { this.close(); this.events.abort(); this.root.remove(); }
}
