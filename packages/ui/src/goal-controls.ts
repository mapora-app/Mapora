/**
 * A habit goal's two controls - how many, and a day, week, month or year -
 * for the panel's new habit and the map's list alike, and a time goal's -
 * how long, and the period. One module, so the two cannot offer different
 * goals.
 */
import {
  formatMinutes,
  parseMinutes,
  type HabitGoal,
  type HabitPeriod,
  type TimeGoal,
} from '@mapora/core';

const PERIODS: readonly HabitPeriod[] = ['day', 'week', 'month', 'year'];

/** Set up `times` and `per` for choosing the goal of `what`. */
export function goalControls(
  times: HTMLInputElement,
  per: HTMLSelectElement,
  what: string,
): void {
  times.type = 'number';
  times.min = '1';
  times.max = '999';
  times.step = '1';
  times.value = times.value || '1';
  times.setAttribute('aria-label', `How many times, for ${what}`);
  per.setAttribute('aria-label', `In what period, for ${what}`);
  for (const period of PERIODS) {
    const option = document.createElement('option');
    option.textContent = `a ${period}`;
    option.value = period;
    per.append(option);
  }
}

/** What the two controls say: a whole number from 1 to 999, times a period. */
export function goalOf(times: HTMLInputElement, per: HTMLSelectElement): HabitGoal {
  const n = Math.round(Number(times.value));
  return {
    times: Number.isFinite(n) ? Math.min(999, Math.max(1, n)) : 1,
    per: PERIODS.includes(per.value as HabitPeriod) ? (per.value as HabitPeriod) : 'day',
  };
}

/**
 * A time goal's two controls: how long - typed as a person says it, `5h`,
 * `30m`, `1h30`, or left empty for no goal - and a day, week, month or year.
 */
export function timeGoalControls(
  amount: HTMLInputElement,
  per: HTMLSelectElement,
  what: string,
): void {
  amount.type = 'text';
  amount.inputMode = 'text';
  amount.placeholder = 'no goal';
  amount.setAttribute(
    'aria-label',
    `How long, for ${what} - like 5h or 30m; empty for no goal`,
  );
  amount.title = 'How long: 5h, 30m, 1h30 - empty for no goal';
  per.setAttribute('aria-label', `In what period, for ${what}`);
  for (const period of PERIODS) {
    const option = document.createElement('option');
    option.textContent = `a ${period}`;
    option.value = period;
    per.append(option);
  }
  per.value = 'week';
}

/** Show `goal` in the two controls. */
export function showTimeGoal(
  amount: HTMLInputElement,
  per: HTMLSelectElement,
  goal: TimeGoal,
): void {
  amount.value = goal.minutes === undefined ? '' : formatMinutes(goal.minutes);
  per.value = goal.per;
}

/**
 * What the two controls say. Something that does not read as a length of
 * time is `undefined`, so the caller can leave the goal as it was.
 */
export function timeGoalOf(
  amount: HTMLInputElement,
  per: HTMLSelectElement,
): TimeGoal | undefined {
  const period = PERIODS.includes(per.value as HabitPeriod)
    ? (per.value as HabitPeriod)
    : 'week';
  if (amount.value.trim() === '') return { per: period };
  const minutes = parseMinutes(amount.value);
  if (minutes === undefined) return undefined;
  return minutes > 0 ? { minutes, per: period } : { per: period };
}
