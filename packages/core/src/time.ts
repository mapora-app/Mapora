/**
 * Time fields: minutes spent, logged by day, against a goal of so long a day,
 * week, month or year (ADR-0031). Derived the way habit streaks are: what is
 * stored is each day's minutes and when a running timer started; a period's
 * total, whether it met the goal and how many periods in a row did are
 * computed, never written.
 *
 * Calendar days and instants in, numbers out. No clock: "today" and "now" are
 * the caller's, because only the caller knows where the person is.
 */
import type { FieldDefinition, HabitPeriod, Instant, PlainDate } from '@mapora/schema';
import { dayFromNumber, dayNumber, longestRun, periodOf, periodStart } from './habits.ts';

/** Whole minutes by `YYYY-MM-DD`, each more than 0. */
export type TimeLog = Readonly<Record<string, number>>;

export interface TimeGoal {
  /** Minutes a period. None: only a total, nothing to meet. */
  readonly minutes?: number;
  readonly per: HabitPeriod;
}

/** A time field's goal: `minutes` a `per`, counted by the week when `per` is not given. */
export function timeGoal(field: FieldDefinition): TimeGoal {
  if (field.kind !== 'time') return { per: 'week' };
  return {
    ...(field.minutes !== undefined ? { minutes: field.minutes } : {}),
    per: field.per ?? 'week',
  };
}

export interface TimeSummary {
  /** Minutes logged today. */
  readonly today: number;
  /** Minutes so far in the period today falls in. */
  readonly thisPeriod: number;
  /** The goal's minutes, if it has one. */
  readonly goal?: number;
  /** This period has reached the goal. Never, without one. */
  readonly met: boolean;
  /**
   * Periods in a row that reached the goal, counting up to this one. Alive
   * while this period is not over, as a habit's streak is: missing the last
   * one ends it, not having reached this one yet does not. 0 without a goal.
   */
  readonly current: number;
  readonly best: number;
  readonly unit: HabitPeriod;
}

/** What `logged` adds up to as of `today`. Days after today are not counted yet. */
export function timeSummary(
  logged: TimeLog,
  today: PlainDate,
  goal: TimeGoal,
): TimeSummary {
  const t = dayNumber(today);
  const tally = new Map<number, number>();
  let minutesToday = 0;
  for (const [day, minutes] of Object.entries(logged)) {
    if (dayNumber(day as PlainDate) > t) continue;
    if (day === today) minutesToday += minutes;
    const p = periodOf(day as PlainDate, goal.per);
    tally.set(p, (tally.get(p) ?? 0) + minutes);
  }
  const now = periodOf(today, goal.per);
  const thisPeriod = tally.get(now) ?? 0;
  if (goal.minutes === undefined) {
    return {
      today: minutesToday,
      thisPeriod,
      met: false,
      current: 0,
      best: 0,
      unit: goal.per,
    };
  }
  const target = goal.minutes;
  const made = (p: number): boolean => (tally.get(p) ?? 0) >= target;
  let current = 0;
  for (let p = made(now) ? now : now - 1; made(p); p--) current++;
  const madePeriods = [...tally.keys()].filter(made).sort((a, b) => a - b);
  return {
    today: minutesToday,
    thisPeriod,
    goal: target,
    met: made(now),
    current,
    best: longestRun(madePeriods),
    unit: goal.per,
  };
}

/** The days from the start of `today`'s period to today: this week, Monday on. */
export function periodSoFar(
  today: PlainDate,
  per: HabitPeriod,
): { readonly from: PlainDate; readonly to: PlainDate } {
  return { from: periodStart(today, per), to: today };
}

/**
 * Minutes logged from `from` to `to`, both included. Days compare as strings,
 * which orders `YYYY-MM-DD` correctly - and a log holds no other kind.
 */
export function minutesBetween(logged: TimeLog, from: PlainDate, to: PlainDate): number {
  let sum = 0;
  for (const day in logged) {
    if (day >= from && day <= to) sum += logged[day]!;
  }
  return sum;
}

/** Every day from `from` to `to`, both included - none if `to` is before `from`. */
export function daysFrom(from: PlainDate, to: PlainDate): PlainDate[] {
  const days: PlainDate[] = [];
  for (let n = dayNumber(from), end = dayNumber(to); n <= end; n++)
    days.push(dayFromNumber(n));
  return days;
}

/**
 * Minutes logged on `days`, looked up one by one: for a short window - a
 * week - over a long log, far cheaper than walking every day ever logged.
 */
export function minutesOn(logged: TimeLog, days: readonly PlainDate[]): number {
  let sum = 0;
  for (let i = 0; i < days.length; i++) {
    const minutes = logged[days[i]!];
    if (minutes !== undefined) sum += minutes;
  }
  return sum;
}

/** The log with `day` at `minutes`, rounded to whole ones; 0 or less takes the day out. Days ascending. */
export function withDayMinutes(
  logged: TimeLog,
  day: PlainDate,
  minutes: number,
): TimeLog {
  const whole = Number.isFinite(minutes) ? Math.round(minutes) : 0;
  const next: Record<string, number> = {};
  for (const d of Object.keys({ ...logged, [day]: 0 }).sort()) {
    const value = d === day ? whole : logged[d]!;
    if (value > 0) next[d] = value;
  }
  return next;
}

/** The log with `minutes` more on `day` - fewer, if negative, never below none. */
export function addMinutes(logged: TimeLog, day: PlainDate, minutes: number): TimeLog {
  return withDayMinutes(logged, day, (logged[day] ?? 0) + minutes);
}

/** Whole minutes from `since` to `now` (milliseconds since 1970), never fewer than 0. */
export function elapsedMinutes(since: Instant, now: number): number {
  const start = Date.parse(since);
  return Number.isNaN(start) ? 0 : Math.max(0, Math.round((now - start) / 60_000));
}

/**
 * Minutes from what a person types: `45`, `45m`, `90min`, `1h`, `1h20`,
 * `1h 20m`, `1.5h`, `1,5h`, `1:20`. Undefined for anything else - and for
 * nothing, so an empty box is told apart from 0.
 */
export function parseMinutes(text: string): number | undefined {
  const s = text.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '') return undefined;
  let m = /^(\d+):([0-5]\d)$/.exec(s);
  if (m !== null) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d+(?:[.,]\d+)?)h(?:(\d+)m?)?$/.exec(s);
  if (m !== null) {
    return (
      Math.round(Number(m[1]!.replace(',', '.')) * 60) +
      (m[2] !== undefined ? Number(m[2]) : 0)
    );
  }
  m = /^(\d+)(?:m|min)?$/.exec(s);
  if (m !== null) return Number(m[1]);
  return undefined;
}

/**
 * Minutes as a person reads them: `45m`, `2h`, `1h20` - or, `long`,
 * `1h 20m`. The short form is for chips, where every character counts.
 */
export function formatMinutes(minutes: number, long = false): string {
  const whole = Math.max(0, Math.round(minutes));
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return long ? `${h}h ${m}m` : `${h}h${String(m).padStart(2, '0')}`;
}
