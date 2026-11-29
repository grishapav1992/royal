/** Last Convoy presentation effects: living backdrop, reel stops, bursts, payouts, defense and beacons. They never change a result. */
import './convoy-fx.css';

const COLS = 6;
const EMBERS = 14;

export class ConvoyFx {
  private readonly layer: HTMLElement;
  private readonly atmosphere: HTMLElement;
  private readonly frame: HTMLElement;
  private readonly animations = new Set<Animation>();

  constructor(private readonly root: HTMLElement, private readonly motion: () => boolean) {
    this.frame = root.querySelector<HTMLElement>('.cc-board-frame')!;
    this.layer = document.createElement('div');
    this.layer.className = 'cv-fx';
    this.layer.setAttribute('aria-hidden', 'true');
    this.frame.append(this.layer);
    this.atmosphere = document.createElement('div');
    this.atmosphere.className = 'cv-atmo';
    this.atmosphere.setAttribute('aria-hidden', 'true');
    this.atmosphere.innerHTML = '<i class="cv-fog"></i><i class="cv-fog cv-fog-b"></i><i class="cv-beam"></i><i class="cv-beam cv-beam-b"></i>'
      + Array.from({length: EMBERS}, (_, i) => `<b class="cv-ember" style="--x:${(i * 37 + 11) % 100}%;--d:${7 + (i * 7) % 8}s;--w:-${(i * 1.7) % 9}s;--s:${2 + i % 3}px"></b>`).join('');
    root.prepend(this.atmosphere);
  }

  /** Dust under a stopping reel; the last reel also jolts the board. */
  reelStop(column: number) {
    if (!this.motion()) return;
    const frame = this.frame.getBoundingClientRect(), board = this.board();
    if (!board) return;
    const width = board.width / COLS, x = board.left - frame.left + width * (column + .5), y = board.bottom - frame.top;
    const dust = this.piece('cv-dust', x, y);
    dust.style.width = `${width * .9}px`;
    this.play(dust, [{opacity: .75, transform: 'translate(-50%,-50%) scale(.4,.6)'}, {opacity: 0, transform: 'translate(-50%,-80%) scale(1.3,1)'}], 520);
    if (column === COLS - 1) this.play(this.frame, [{transform: 'translateY(0)'}, {transform: 'translateY(4px)'}, {transform: 'translateY(-2px)'}, {transform: 'translateY(0)'}], 220, false);
  }

  /** Sparks fly from every winning cell as it breaks. */
  burst(positions: readonly number[]) {
    if (!this.motion()) return;
    for (const position of positions) {
      const point = this.center(position);
      if (!point) continue;
      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2 + position, distance = 26 + (i % 3) * 12;
        const spark = this.piece('cv-spark', point.x, point.y);
        this.play(spark, [{opacity: 1, transform: 'translate(-50%,-50%) scale(1)'}, {opacity: 0, transform: `translate(calc(-50% + ${Math.cos(angle) * distance}px),calc(-50% + ${Math.sin(angle) * distance}px)) scale(.3)`}], 460);
      }
    }
  }

  /** The cascade payout rises over the board. */
  payout(text: string) {
    if (!this.motion()) return;
    const frame = this.frame.getBoundingClientRect();
    const label = this.piece('cv-payout', frame.width / 2, frame.height * .45);
    label.textContent = text;
    this.play(label, [{opacity: 0, transform: 'translate(-50%,-30%) scale(.7)'}, {opacity: 1, transform: 'translate(-50%,-60%) scale(1.08)', offset: .25}, {opacity: 1, transform: 'translate(-50%,-90%) scale(1)', offset: .7}, {opacity: 0, transform: 'translate(-50%,-130%) scale(.96)'}], 1000);
  }

  /** A barricade hit: the defense card flashes and the board takes an impact. */
  defense() {
    if (!this.motion()) return;
    const card = this.root.querySelector<HTMLElement>('.cv-defense');
    if (card) this.play(card, [{transform: 'scale(1)', filter: 'brightness(1)'}, {transform: 'scale(1.06)', filter: 'brightness(1.8)', offset: .2}, {transform: 'scale(1)', filter: 'brightness(1)'}], 520, false);
    const flash = this.piece('cv-flash', 0, 0);
    this.play(flash, [{opacity: .55}, {opacity: 0}], 420);
    this.play(this.frame, [{transform: 'translateX(0)'}, {transform: 'translateX(-5px)'}, {transform: 'translateX(4px)'}, {transform: 'translateX(-2px)'}, {transform: 'translateX(0)'}], 260, false);
  }

  /** A new beacon: red smoke over every beacon cell and the lamp in the panel lights up. */
  beacon(lamp: Element | undefined) {
    if (!this.motion()) return;
    this.root.querySelectorAll<HTMLElement>('.cc-board [data-cc-cell][data-symbol="7"]').forEach(cell => {
      const point = this.center(Number(cell.dataset.ccCell));
      if (!point) return;
      const smoke = this.piece('cv-smoke', point.x, point.y);
      this.play(smoke, [{opacity: 0, transform: 'translate(-50%,-40%) scale(.5)'}, {opacity: .8, transform: 'translate(-50%,-90%) scale(1)', offset: .3}, {opacity: 0, transform: 'translate(-50%,-190%) scale(1.6)'}], 1300);
    });
    if (lamp instanceof HTMLElement) this.play(lamp, [{filter: 'brightness(1) drop-shadow(0 0 0 #ff4b2b)'}, {filter: 'brightness(2.2) drop-shadow(0 0 10px #ff4b2b)', offset: .3}, {filter: 'brightness(1.2) drop-shadow(0 0 4px #ff4b2b)'}], 900, false);
  }

  cancel() {
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
    this.layer.replaceChildren();
  }

  destroy() {
    this.cancel();
    this.layer.remove();
    this.atmosphere.remove();
  }

  private board() {
    return this.root.querySelector<HTMLElement>('.cc-board')?.getBoundingClientRect();
  }

  private center(position: number) {
    const cell = this.root.querySelector<HTMLElement>(`.cc-board [data-cc-cell="${position}"]`);
    if (!cell) return undefined;
    const frame = this.frame.getBoundingClientRect(), rect = cell.getBoundingClientRect();
    return {x: rect.left - frame.left + rect.width / 2, y: rect.top - frame.top + rect.height / 2};
  }

  private piece(className: string, x: number, y: number) {
    const element = document.createElement('div');
    element.className = className;
    element.style.left = `${x}px`;
    element.style.top = `${y}px`;
    this.layer.append(element);
    return element;
  }

  private play(element: HTMLElement, keyframes: Keyframe[], duration: number, removeAfter = true) {
    const animation = element.animate(keyframes, {duration, easing: 'cubic-bezier(.2,.7,.3,1)'});
    this.animations.add(animation);
    const done = () => { this.animations.delete(animation); if (removeAfter) element.remove(); };
    animation.onfinish = done;
    animation.oncancel = done;
  }
}
