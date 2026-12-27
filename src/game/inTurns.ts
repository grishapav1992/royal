/** Longer work without a pause is felt as a frozen page. */
const TURN_MS = 30;

/** Lets the page draw and answer. A hidden page has nobody to answer and its timers are slow. */
export const pageTurn = () => document.hidden ? Promise.resolve() : new Promise<void>(resolve => setTimeout(resolve));

/** Runs the steps in order and gives the page a turn between them. `goOn` stops the rest, e.g. after the game was closed. */
export async function inTurns(steps: readonly (() => void)[], goOn: () => boolean, onStep: (share: number) => void) {
  let started = performance.now();
  for (const [index, step] of steps.entries()) {
    if (!goOn()) return false;
    step();
    onStep((index + 1) / steps.length);
    if (performance.now() - started < TURN_MS) continue;
    await pageTurn();
    started = performance.now();
  }
  return goOn();
}
