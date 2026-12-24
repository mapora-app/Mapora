/**
 * A task that runs once the page is idle, however many times it was asked for
 * in between.
 *
 * Made for the duality check, which compares the whole CRDT with the whole
 * document: ~0.5 s at 10k topics, and it ran inside every edit. Correctness
 * does not need it there - the edit already applied both sides - only the
 * indicator does, and the indicator can wait for the user to stop typing.
 * Five edits in a burst then cost one check, not five.
 */

/** Run `task` later; returns a function that cancels it. */
export type Scheduler = (task: () => void) => () => void;

/**
 * `requestIdleCallback` where there is one - Chromium, so the dev harness and
 * WebView2 - with a deadline so a page that is never idle still gets checked.
 * Elsewhere a short timeout: later than the edit, which is all that matters.
 */
export const idleScheduler: Scheduler = (task) => {
  const host = globalThis as {
    requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (host.requestIdleCallback !== undefined && host.cancelIdleCallback !== undefined) {
    const handle = host.requestIdleCallback(task, { timeout: 1000 });
    const cancel = host.cancelIdleCallback;
    return () => cancel(handle);
  }
  const handle = setTimeout(task, 50);
  return () => clearTimeout(handle);
};

export class IdleTask {
  readonly #task: () => void;
  readonly #schedule: Scheduler;
  #cancel: (() => void) | undefined = undefined;

  constructor(task: () => void, schedule: Scheduler = idleScheduler) {
    this.#task = task;
    this.#schedule = schedule;
  }

  /** True between a request and the run that answers it. */
  get pending(): boolean {
    return this.#cancel !== undefined;
  }

  /** Ask for a run. A request while one is pending joins it. */
  request(): void {
    if (this.#cancel !== undefined) return;
    this.#cancel = this.#schedule(() => {
      this.#cancel = undefined;
      this.#task();
    });
  }

  cancel(): void {
    this.#cancel?.();
    this.#cancel = undefined;
  }
}
