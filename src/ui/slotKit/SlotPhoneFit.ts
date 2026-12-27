/**
 * Gives a slot the size of the host window on a phone, so the whole cabinet fits without scrolling.
 * Presentation only: sets `data-fit` ("portrait" or "landscape") and `--fit-height` on the frame element.
 * Without the attribute (desktop, tablet held sideways, a page without the host window) the game keeps its own layout.
 */
export type PhoneFitProfile = 'portrait' | 'landscape';

export function phoneFitProfile(width: number, height: number, portraitWidth = 720): PhoneFitProfile | undefined {
  // Above 640 px the host lays the game out at least 800 px wide and scales it down (GameViewport).
  const laidOut = width > 640 ? Math.max(width, 800) : width;
  if (width <= portraitWidth && height >= 400 && height >= laidOut * 1.05) return 'portrait';
  if (height > 0 && height <= 440 && width >= 480 && width >= height * 1.5) return 'landscape';
  return undefined;
}

/** Time for the on-screen keyboard to slide away after the field loses focus. */
const KEYBOARD_CLOSING_MS = 400;

const typing = () => {
  const active = document.activeElement;
  return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
};

export function createPhoneFit(options: { portraitWidth?: number } = {}) {
  let frame: HTMLElement | null = null, stage: HTMLElement | null = null, observer: ResizeObserver | undefined;
  let width = 0, height = 0, closingUntil = 0, timer = 0;
  const measure = () => {
    if (!frame || !stage) return;
    const nextWidth = stage.clientWidth, nextHeight = stage.clientHeight;
    if (!nextWidth || !nextHeight) return;
    // The on-screen keyboard only shortens the window: keep the layout and let the host scroll to the field.
    if (nextWidth === width && nextHeight < height && (typing() || performance.now() < closingUntil)) return;
    width = nextWidth; height = nextHeight;
    const profile = phoneFitProfile(width, height, options.portraitWidth);
    if (profile) { frame.dataset.fit = profile; frame.style.setProperty('--fit-height', `${height}px`); }
    else { delete frame.dataset.fit; frame.style.removeProperty('--fit-height'); }
  };
  const left = () => {
    closingUntil = performance.now() + KEYBOARD_CLOSING_MS;
    clearTimeout(timer); timer = window.setTimeout(measure, KEYBOARD_CLOSING_MS + 20);
  };
  const detach = () => {
    observer?.disconnect(); observer = undefined;
    document.removeEventListener('focusout', left);
    window.removeEventListener('resize', measure);
    clearTimeout(timer); frame = stage = null; width = height = closingUntil = 0;
  };
  /** React ref of the frame element. */
  return (element: HTMLElement | null) => {
    detach();
    // The phone layouts use nested CSS rules: a browser without them (iOS before 16.5) keeps the scrolling layout.
    if (!element || !CSS.supports('selector(&)')) return;
    frame = element; stage = element.closest<HTMLElement>('.mini-stage');
    if (!stage) return;
    observer = new ResizeObserver(measure); observer.observe(stage);
    document.addEventListener('focusout', left);
    // Before the host's own animation frame: otherwise after a rotation it measures the previous layout and stops centering the game.
    window.addEventListener('resize', measure);
    measure();
  };
}
