/**
 * A time field's timer: its Start/Stop button, and what stopping asks
 * (ADR-0031). One module, for the topic panel and the Today pane alike, so
 * the two cannot time differently.
 *
 * Stopping asks how long, the timer's count filled in, so a timer left
 * running over lunch is put right before it is logged, not after. Esc leaves
 * it running; Discard stops it and logs nothing.
 *
 * It holds no state of its own beyond what is typed: whether the timer runs
 * is the map's, shown with `show`.
 */
import { elapsedMinutes, formatMinutes, parseMinutes, type Instant } from '@mapora/core';

export interface TimerControl {
  /** Start - or, running, Stop with how long it has run. */
  readonly button: HTMLButtonElement;
  /** What stopping asks. Hidden until Stop is pressed; place it near the button. */
  readonly stopping: HTMLElement;
  /** Show the timer as the map has it: running since `running`, or not. */
  show(running: Instant | undefined): void;
}

export interface TimerActions {
  /** Start it, as of `at`. */
  start(at: Instant): void;
  /** Stop it and log `minutes` to today; 0 logs nothing. */
  stop(minutes: number): void;
}

/** How often a running timer's count is shown again. */
const TICK_MS = 15_000;

/** The timer of the time field called `label`. */
export function timerControl(label: string, actions: TimerActions): TimerControl {
  let running: Instant | undefined;
  const button = document.createElement('button');
  button.className = 'timer';

  const amount = document.createElement('input');
  amount.setAttribute('aria-label', `${label}: how long to log`);
  const log = document.createElement('button');
  log.textContent = 'Log';
  log.title = 'Stop the timer and log this to today';
  const discard = document.createElement('button');
  discard.textContent = 'Discard';
  discard.title = 'Stop the timer and log nothing';
  const text = (value: string): HTMLSpanElement => {
    const span = document.createElement('span');
    span.textContent = value;
    return span;
  };
  const stopping = document.createElement('div');
  stopping.className = 'time-stop';
  stopping.append(text('Log'), amount, text('to today'), log, discard);
  stopping.hidden = true;

  const stop = (minutes: number): void => {
    stopping.hidden = true;
    actions.stop(minutes);
  };
  log.addEventListener('click', () => {
    const minutes = parseMinutes(amount.value);
    if (minutes === undefined) {
      amount.setCustomValidity('Not a length of time - try 45m or 1h20');
      amount.reportValidity();
      return;
    }
    stop(minutes);
  });
  amount.addEventListener('input', () => amount.setCustomValidity(''));
  amount.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      log.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      // Not the pane's Escape, which would go back to the map.
      event.stopPropagation();
      stopping.hidden = true; // still running
      button.focus();
    }
  });
  discard.addEventListener('click', () => stop(0));

  const draw = (): void => {
    if (running === undefined) {
      button.textContent = '▶ Start';
      button.title = 'Start timing - stop it to log the time';
      button.setAttribute('aria-label', `Start timing ${label}`);
      button.classList.remove('running');
      return;
    }
    const elapsed = formatMinutes(elapsedMinutes(running, Date.now()), true);
    button.textContent = `■ Stop · ${elapsed}`;
    const since = new Date(running).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    });
    button.title = `Running since ${since} - stop it to log the time`;
    button.setAttribute('aria-label', `Stop timing ${label}, running ${elapsed}`);
    button.classList.add('running');
  };
  button.addEventListener('click', () => {
    if (running === undefined) {
      actions.start(new Date().toISOString() as Instant);
      return;
    }
    amount.value = formatMinutes(elapsedMinutes(running, Date.now()));
    amount.setCustomValidity('');
    stopping.hidden = false;
    amount.focus();
    amount.select();
  });
  // The count on the button moves on while it runs; once the button is gone
  // from the page, so is this.
  const tick = setInterval(() => {
    if (!button.isConnected) clearInterval(tick);
    else if (running !== undefined) draw();
  }, TICK_MS);

  return {
    button,
    stopping,
    show(now) {
      running = now;
      if (running === undefined) stopping.hidden = true;
      draw();
    },
  };
}
