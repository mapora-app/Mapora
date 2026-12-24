/**
 * "Save once the user has paused": a debounce, and nothing more. Whether a
 * save may happen, and keeping saves from overlapping, are MapSession's.
 *
 * The clock is injected so the tests own time instead of waiting for it.
 */

export interface Clock {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realClock: Clock = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class Autosaver {
  readonly #save: () => Promise<unknown>;
  readonly #delay: number;
  readonly #clock: Clock;
  #timer: unknown = undefined;

  constructor(save: () => Promise<unknown>, delayMs: number, clock: Clock = realClock) {
    this.#save = save;
    this.#delay = delayMs;
    this.#clock = clock;
  }

  get pending(): boolean {
    return this.#timer !== undefined;
  }

  /** Something changed: save once nothing more has, for the delay. */
  changed(): void {
    if (this.#timer !== undefined) this.#clock.clear(this.#timer);
    this.#timer = this.#clock.set(() => {
      this.#timer = undefined;
      void this.#save();
    }, this.#delay);
  }

  /** Save now if one is waiting - the window is closing, say. */
  async flush(): Promise<void> {
    if (this.#timer === undefined) return;
    this.cancel();
    await this.#save();
  }

  cancel(): void {
    if (this.#timer !== undefined) this.#clock.clear(this.#timer);
    this.#timer = undefined;
  }
}
