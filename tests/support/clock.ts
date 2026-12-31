/** A clock that moves only when told to. Sleeping ends when the time comes. */
export class ManualClock {
  #now: number;
  readonly #sleepers = new Set<{ readonly until: number; readonly wake: () => void }>();

  constructor(start = Date.UTC(2026, 0, 1)) {
    this.#now = start;
  }

  readonly now = (): number => this.#now;

  readonly sleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const finish = (end: () => void): void => {
        this.#sleepers.delete(sleeper);
        signal.removeEventListener('abort', stop);
        end();
      };
      const sleeper = {
        until: this.#now + ms,
        wake: () => {
          finish(resolve);
        },
      };
      const stop = (): void => {
        finish(() => {
          reject(new Error('the sleep was aborted', { cause: signal.reason }));
        });
      };
      this.#sleepers.add(sleeper);
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
    });

  advance(ms: number): void {
    if (ms < 0) throw new Error('time does not go backwards');
    this.#now += ms;
    for (const sleeper of [...this.#sleepers]) if (sleeper.until <= this.#now) sleeper.wake();
  }

  /** Advances in small steps and lets everything react after each, as real time would. */
  async pass(ms: number, stepMs = 5000): Promise<void> {
    for (let left = ms; left > 0; left -= stepMs) {
      this.advance(Math.min(left, stepMs));
      await settle();
    }
  }
}

/** Lets promises and file operations that are already under way finish. */
export async function settle(turns = 3): Promise<void> {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Waits until something becomes true, for work that runs in the background. */
export async function until(condition: () => boolean, withinMs = 5000): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('the condition did not become true');
    await settle(1);
  }
}
