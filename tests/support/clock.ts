/** A clock that moves only when told to. */
export class ManualClock {
  #now: number;

  constructor(start = Date.UTC(2026, 0, 1)) {
    this.#now = start;
  }

  readonly now = (): number => this.#now;

  advance(ms: number): void {
    if (ms < 0) throw new Error('time does not go backwards');
    this.#now += ms;
  }
}
