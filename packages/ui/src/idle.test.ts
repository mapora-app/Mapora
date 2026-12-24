import { describe, expect, it } from 'vitest';
import { IdleTask, type Scheduler } from './idle.ts';

/** A scheduler the test drives: nothing runs until `idle()` is called. */
function manual(): { schedule: Scheduler; idle: () => void; waiting: () => number } {
  let queue: { run: () => void; live: boolean }[] = [];
  return {
    schedule: (run) => {
      const entry = { run, live: true };
      queue.push(entry);
      return () => {
        entry.live = false;
      };
    },
    idle: () => {
      const due = queue;
      queue = [];
      for (const entry of due) if (entry.live) entry.run();
    },
    waiting: () => queue.filter((entry) => entry.live).length,
  };
}

describe('IdleTask', () => {
  it('does not run inside the call that asked for it', () => {
    const clock = manual();
    let runs = 0;
    const task = new IdleTask(() => runs++, clock.schedule);
    task.request();
    expect(runs).toBe(0);
    expect(task.pending).toBe(true);
    clock.idle();
    expect(runs).toBe(1);
    expect(task.pending).toBe(false);
  });

  // The point of it: a burst of edits costs one check, not one each.
  it('runs once for any number of requests before the page is idle', () => {
    const clock = manual();
    let runs = 0;
    const task = new IdleTask(() => runs++, clock.schedule);
    for (let i = 0; i < 5; i++) task.request();
    expect(clock.waiting()).toBe(1);
    clock.idle();
    expect(runs).toBe(1);
  });

  it('can be asked again once it has run', () => {
    const clock = manual();
    let runs = 0;
    const task = new IdleTask(() => runs++, clock.schedule);
    task.request();
    clock.idle();
    task.request();
    clock.idle();
    expect(runs).toBe(2);
  });

  // A view destroyed with a check pending must not run it against a dead
  // document a moment later.
  it('never runs after it is cancelled', () => {
    const clock = manual();
    let runs = 0;
    const task = new IdleTask(() => runs++, clock.schedule);
    task.request();
    task.cancel();
    expect(task.pending).toBe(false);
    clock.idle();
    expect(runs).toBe(0);
  });

  // Asked for from inside its own run - an edit made by whatever reacts to the
  // check - it schedules again rather than being swallowed as already pending.
  it('can be requested from inside its own run', () => {
    const clock = manual();
    let runs = 0;
    const task: IdleTask = new IdleTask(() => {
      runs++;
      if (runs === 1) task.request();
    }, clock.schedule);
    task.request();
    clock.idle();
    clock.idle();
    expect(runs).toBe(2);
  });
});
