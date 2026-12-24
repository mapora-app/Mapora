import { describe, expect, it } from 'vitest';
import type { PlainDate } from '@mapora/schema';
import {
  countsTicks,
  dayFromNumber,
  dayNumber,
  habitGoal,
  habitStreak,
} from './habits.ts';

const TODAY = '2026-10-27' as PlainDate; // a Tuesday
/** The day `n` days before TODAY (negative: after it). */
const ago = (n: number): PlainDate => dayFromNumber(dayNumber(TODAY) - n);

describe('calendar days', () => {
  it('count and come back across months, years and leap days', () => {
    for (const day of [
      '1970-01-01',
      '2024-02-29',
      '2026-12-31',
      '2027-01-01',
      '2000-03-01',
    ]) {
      expect(dayFromNumber(dayNumber(day as PlainDate))).toBe(day);
    }
    expect(
      dayNumber('2024-03-01' as PlainDate) - dayNumber('2024-02-28' as PlainDate),
    ).toBe(2);
    expect(
      dayNumber('2025-03-01' as PlainDate) - dayNumber('2025-02-28' as PlainDate),
    ).toBe(1);
  });
});

describe('a daily habit', () => {
  it('counts the days in a row up to today', () => {
    const s = habitStreak([ago(2), ago(1), ago(0)], TODAY);
    expect(s).toMatchObject({ current: 3, best: 3, unit: 'day', doneToday: true });
  });

  it('is still alive when today is not done yet, and over once yesterday was missed', () => {
    expect(habitStreak([ago(2), ago(1)], TODAY)).toMatchObject({
      current: 2,
      doneToday: false,
    });
    expect(habitStreak([ago(3), ago(2)], TODAY).current).toBe(0);
  });

  it('remembers the best run, whatever the order or repeats it was given in', () => {
    const s = habitStreak(
      [ago(10), ago(1), ago(12), ago(11), ago(0), ago(11), ago(9)],
      TODAY,
    );
    expect(s.best).toBe(4); // ago 12..9
    expect(s.current).toBe(2);
  });

  it('does not count days after today', () => {
    expect(habitStreak([ago(-1), ago(0)], TODAY)).toMatchObject({ current: 1, best: 1 });
    expect(habitStreak([], TODAY)).toMatchObject({ current: 0, best: 0, thisPeriod: 0 });
  });
});

describe('a habit done so many times a week', () => {
  // TODAY is a Tuesday, so this week's Monday was yesterday. `week(w, ...d)`
  // is weekday d (0 = Monday) of the week w weeks back.
  const week = (w: number, ...weekdays: number[]) =>
    weekdays.map((d) => ago(1 + 7 * w - d));

  it('counts the weeks that made it, this one only once it has', () => {
    // Three days in each of the last two weeks; one so far this week.
    const done = [...week(1, 0, 2, 4), ...week(2, 0, 2, 4), ...week(0, 0)];
    expect(habitStreak(done, TODAY, THREE_A_WEEK)).toMatchObject({
      current: 2,
      unit: 'week',
      thisPeriod: 1,
      times: 3,
    });
    // Today too: two this week, still short of three, still two in a row.
    expect(habitStreak([...done, ...week(0, 1)], TODAY, THREE_A_WEEK).current).toBe(2);
    // At two a week, this week has made it, and counts.
    expect(
      habitStreak([...done, ...week(0, 1)], TODAY, { times: 2, per: 'week' }).current,
    ).toBe(3);
  });

  it('breaks on a week that fell short', () => {
    const done = [...week(1, 0, 2, 4), ...week(2, 0), ...week(3, 0, 2, 4)];
    const s = habitStreak(done, TODAY, THREE_A_WEEK);
    expect(s.current).toBe(1);
    expect(s.best).toBe(1);
  });

  it('counts days, not ticks: three times on one day is one day of three', () => {
    const done = [...week(1, 0, 0, 0)];
    expect(habitStreak(done, TODAY, THREE_A_WEEK).best).toBe(0);
  });
});

const THREE_A_WEEK = { times: 3, per: 'week' } as const;

describe('a habit done several times a day', () => {
  const EIGHT_A_DAY = { times: 8, per: 'day' } as const;
  const times = (n: number, day: PlainDate): PlainDate[] => Array(n).fill(day);

  it("counts today's ticks towards the goal, and the days that made it in a row", () => {
    const done = [...times(8, ago(2)), ...times(9, ago(1)), ...times(3, ago(0))];
    expect(habitStreak(done, TODAY, EIGHT_A_DAY)).toMatchObject({
      current: 2, // today is not made yet, and is not over
      best: 2,
      today: 3,
      thisPeriod: 3,
      times: 8,
      doneToday: true,
    });
    expect(habitStreak([...done, ...times(5, ago(0))], TODAY, EIGHT_A_DAY).current).toBe(
      3,
    );
  });

  it('breaks on a day that fell short', () => {
    const done = [...times(8, ago(2)), ...times(7, ago(1))];
    expect(habitStreak(done, TODAY, EIGHT_A_DAY).current).toBe(0);
  });
});

describe('a habit done so many times a month, or a year', () => {
  it('counts calendar months, across a new year', () => {
    const MONTHLY = { times: 2, per: 'month' } as const;
    const done = [
      '2025-11-03',
      '2025-11-20',
      '2025-12-01',
      '2025-12-31',
      '2026-01-15',
      '2026-01-16',
    ] as PlainDate[];
    const s = habitStreak(done, '2026-02-10' as PlainDate, MONTHLY);
    expect(s).toMatchObject({ current: 3, best: 3, unit: 'month', thisPeriod: 0 });
    // One day twice is still one day of the two a month needs.
    expect(
      habitStreak(
        ['2026-01-15', '2026-01-15'] as PlainDate[],
        '2026-01-20' as PlainDate,
        MONTHLY,
      ).current,
    ).toBe(0);
  });

  it('counts calendar years', () => {
    const done = ['2025-03-01', '2025-09-01', '2026-01-01'] as PlainDate[];
    expect(
      habitStreak(done, '2026-06-01' as PlainDate, { times: 2, per: 'year' }),
    ).toMatchObject({ current: 1, unit: 'year', thisPeriod: 1 });
  });
});

describe("a habit's goal", () => {
  it('reads every spelling: times a period, 0.2.0 perWeek, or once a day', () => {
    expect(habitGoal({ label: 'W', kind: 'habit', times: 8, per: 'day' })).toEqual({
      times: 8,
      per: 'day',
    });
    expect(habitGoal({ label: 'W', kind: 'habit', perWeek: 3 })).toEqual({
      times: 3,
      per: 'week',
    });
    expect(habitGoal({ label: 'W', kind: 'habit' })).toEqual({ times: 1, per: 'day' });
    expect(habitGoal({ label: 'W', kind: 'habit', per: 'month' })).toEqual({
      times: 1,
      per: 'month',
    });
  });

  it('counts ticks only when it asks for several a day', () => {
    expect(countsTicks({ times: 8, per: 'day' })).toBe(true);
    expect(countsTicks({ times: 1, per: 'day' })).toBe(false);
    expect(countsTicks({ times: 8, per: 'week' })).toBe(false);
  });
});
