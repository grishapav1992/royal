const MINUTE = 60_000;
/** A loop that finished no step for this long is not working. One step may take minutes while a provider keeps it waiting; the service ends itself later (repair.ts). */
export const PULSE_SILENCE_MS = 15 * MINUTE;

type Loop = { step(): Promise<void>; stop(): void };

/**
 * Whether the loops of the payment service still work: when each of them last finished a step without an error. The service writes to the
 * owner by itself about everything it sees, so only somebody outside can tell that it stopped seeing: GET /healthz/loops answers this to
 * the game server, which says it at GET /healthz/cashier.
 */
export class ServicePulse {
  private last = new Map<string, number>();
  constructor(private now = Date.now) {}

  /** The step of a loop, counted from now on: silence is measured from the start of the service. */
  watch<T>(part: string, step: () => Promise<T>): () => Promise<T> {
    this.last.set(part, this.now());
    return async () => { const value = await step(); this.last.set(part, this.now()); return value; };
  }
  loop<T extends Loop>(part: string, loop: T | undefined): Loop | undefined {
    return loop && { step: this.watch(part, () => loop.step()), stop: () => loop.stop() };
  }
  /** The loops that finished no step for so long. */
  silent(ms = PULSE_SILENCE_MS): string[] {
    const now = this.now();
    return [...this.last].filter(([, at]) => now - at > ms).map(([part]) => part);
  }
}
