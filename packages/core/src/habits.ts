/**
 * Habit streaks: derived from the days a habit was done, never stored - the
 * stored data is the days themselves. See `FieldDefinition` and docs/11, which
 * keeps derived values out of authored ones so a calculation can never
 * overwrite what someone wrote.
 *
 * A habit's goal is so many times a day, week, month or year. A day's goal
 * counts ticks - water, eight glasses; a longer period's counts DAYS ticked
 * in it - the gym, three days a week, however many times on each.
 *
 * Calendar days in, numbers out. No clock and no timezone: "today" is the
 * caller's, because only the caller knows where the person is.
 */
import type { FieldDefinition, HabitPeriod, PlainDate } from '@mapora/schema';

const DAY_MS = 86_400_000;

/** Days since 1970-01-01 for a `YYYY-MM-DD` - calendar arithmetic, timezone-free. */
export function dayNumber(day: PlainDate): number {
  const [y, m, d] = day.split('-').map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / DAY_MS);
}

export function dayFromNumber(n: number): PlainDate {
  return new Date(n * DAY_MS).toISOString().slice(0, 10) as PlainDate;
}

/** The Monday-to-Sunday week a day falls in. 1970-01-01 was a Thursday. */
function weekOf(day: number): number {
  return Math.floor((day + 3) / 7);
}

/**
 * Which period of its kind a day falls in, as a number that goes up by one
 * from each period to the next - so "in a row" is consecutive numbers for
 * days, weeks, months and years alike.
 */
export function periodOf(day: PlainDate, per: HabitPeriod): number {
  switch (per) {
    case 'day':
      return dayNumber(day);
    case 'week':
      return weekOf(dayNumber(day));
    case 'month':
      return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
    case 'year':
      return Number(day.slice(0, 4));
  }
}

export interface HabitGoal {
  readonly times: number;
  readonly per: HabitPeriod;
}

/**
 * A habit's goal, whichever way the map spelled it: `times` a `per`; 0.2.0's
 * `perWeek`; or neither, which is once a day.
 */
export function habitGoal(field: FieldDefinition): HabitGoal {
  if (field.kind !== 'habit') return { times: 1, per: 'day' };
  if (field.perWeek !== undefined) return { times: field.perWeek, per: 'week' };
  return { times: field.times ?? 1, per: field.per ?? 'day' };
}

/** Whether ticking a day more than once means anything: only for a goal of several a day. */
export function countsTicks(goal: HabitGoal): boolean {
  return goal.per === 'day' && goal.times > 1;
}

export interface Streak {
  /**
   * Periods in a row that met the goal, counting up to the current one. A
   * streak is still alive while the current period is not over: missing the
   * last one ends it, not having made this one yet does not.
   */
  readonly current: number;
  readonly best: number;
  readonly unit: HabitPeriod;
  /** Ticks today. */
  readonly today: number;
  readonly doneToday: boolean;
  /** Towards the goal so far this period: ticks for a day, days for anything longer. */
  readonly thisPeriod: number;
  /** The goal: how many a period needs. */
  readonly times: number;
}

/** The first day of the period `day` falls in: its Monday, the 1st, 1 January. */
export function periodStart(day: PlainDate, per: HabitPeriod): PlainDate {
  switch (per) {
    case 'day':
      return day;
    case 'week':
      return dayFromNumber(weekOf(dayNumber(day)) * 7 - 3);
    case 'month':
      return `${day.slice(0, 7)}-01` as PlainDate;
    case 'year':
      return `${day.slice(0, 4)}-01-01` as PlainDate;
  }
}

/** The longest run of consecutive numbers in an ascending list. */
export function longestRun(sorted: readonly number[]): number {
  let best = 0;
  let run = 0;
  for (let i = 0; i < sorted.length; i++) {
    run = i > 0 && sorted[i] === sorted[i - 1]! + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

/**
 * The streak for a habit ticked on `done` - each day once per tick - as of
 * `today`. Days after today are ignored: ticking tomorrow early does not
 * count yet. Once a day when no goal is given.
 */
export function habitStreak(
  done: readonly PlainDate[],
  today: PlainDate,
  goal: HabitGoal = { times: 1, per: 'day' },
): Streak {
  const t = dayNumber(today);
  const counted = done.filter((day) => dayNumber(day) <= t);
  const ticksToday = counted.filter((day) => day === today).length;

  // How much each period has: every tick for a day's goal, each day once for
  // a longer one.
  const units = goal.per === 'day' ? counted : [...new Set(counted)];
  const tally = new Map<number, number>();
  for (const day of units) {
    const p = periodOf(day, goal.per);
    tally.set(p, (tally.get(p) ?? 0) + 1);
  }
  const made = (p: number): boolean => (tally.get(p) ?? 0) >= goal.times;

  const now = periodOf(today, goal.per);
  let current = 0;
  for (let p = made(now) ? now : now - 1; made(p); p--) current++;
  const madePeriods = [...tally.keys()].filter(made).sort((a, b) => a - b);
  return {
    current,
    best: longestRun(madePeriods),
    unit: goal.per,
    today: ticksToday,
    doneToday: ticksToday > 0,
    thisPeriod: tally.get(now) ?? 0,
    times: goal.times,
  };
}
