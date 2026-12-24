/**
 * Time fields (ADR-0031): minutes by day, a goal of so long a period, and
 * what is derived from them - this period's total, the goal met, the streak.
 */
import { describe, expect, it } from 'vitest';
import type {
  ActorRef,
  FieldId,
  Instant,
  MaporaDocument,
  PlainDate,
  TopicId,
} from '@mapora/schema';
import { periodStart } from './habits.ts';
import { apply, type Operation } from './operations.ts';
import { filters, matches, shownBy } from './filter.ts';
import { rollups } from './rollup.ts';
import { parseDocument, serialiseDocument } from './serialise.ts';
import { syntheticDocument } from './synthetic.ts';
import {
  addMinutes,
  daysFrom,
  elapsedMinutes,
  formatMinutes,
  minutesBetween,
  minutesOn,
  parseMinutes,
  periodSoFar,
  timeGoal,
  timeSummary,
  withDayMinutes,
} from './time.ts';

const d = (day: string): PlainDate => day as PlainDate;
const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-08T10:00:00.000Z' as Instant };
const SPANISH = 'spanish' as FieldId;

function run(doc: MaporaDocument, ...operations: Operation[]): MaporaDocument {
  const result = apply(doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.document;
}

describe('what a person types', () => {
  it('reads minutes, hours, both, and clock time', () => {
    expect(parseMinutes('45')).toBe(45);
    expect(parseMinutes('45m')).toBe(45);
    expect(parseMinutes('90 min')).toBe(90);
    expect(parseMinutes('2h')).toBe(120);
    expect(parseMinutes('1h20')).toBe(80);
    expect(parseMinutes(' 1h 20m ')).toBe(80);
    expect(parseMinutes('1.5h')).toBe(90);
    expect(parseMinutes('1,5h')).toBe(90);
    expect(parseMinutes('1:05')).toBe(65);
    expect(parseMinutes('0')).toBe(0);
  });

  it('refuses anything else, and tells nothing apart from 0', () => {
    expect(parseMinutes('')).toBeUndefined();
    expect(parseMinutes('  ')).toBeUndefined();
    expect(parseMinutes('-15m')).toBeUndefined();
    expect(parseMinutes('1:75')).toBeUndefined();
    expect(parseMinutes('an hour')).toBeUndefined();
    expect(parseMinutes('1h2h')).toBeUndefined();
  });

  it('writes minutes back short for a chip, and long for the panel', () => {
    expect(formatMinutes(0)).toBe('0m');
    expect(formatMinutes(45)).toBe('45m');
    expect(formatMinutes(120)).toBe('2h');
    expect(formatMinutes(65)).toBe('1h05');
    expect(formatMinutes(80, true)).toBe('1h 20m');
    expect(formatMinutes(-5)).toBe('0m');
  });
});

describe('a log', () => {
  it('keeps days ascending, whole, and above 0', () => {
    const log = withDayMinutes({ '2026-11-08': 30 }, d('2026-11-02'), 44.6);
    expect(Object.keys(log)).toEqual(['2026-11-02', '2026-11-08']);
    expect(log['2026-11-02']).toBe(45);
    expect(withDayMinutes(log, d('2026-11-08'), 0)).toEqual({ '2026-11-02': 45 });
    expect(withDayMinutes(log, d('2026-11-08'), Number.NaN)).toEqual({
      '2026-11-02': 45,
    });
  });

  it('adds to a day, and takes off no more than it has', () => {
    const log = addMinutes({}, d('2026-11-08'), 30);
    expect(addMinutes(log, d('2026-11-08'), 15)).toEqual({ '2026-11-08': 45 });
    expect(addMinutes(log, d('2026-11-08'), -60)).toEqual({});
  });

  it('adds up the days between two dates, both included', () => {
    const log = {
      '2026-11-01': 10,
      '2026-11-02': 20,
      '2026-11-08': 30,
      '2026-11-09': 40,
    };
    expect(minutesBetween(log, d('2026-11-02'), d('2026-11-08'))).toBe(50);
  });

  it('times a timer in whole minutes, never backwards', () => {
    const since = '2026-11-08T09:00:00.000Z' as Instant;
    expect(elapsedMinutes(since, Date.parse('2026-11-08T10:12:31.000Z'))).toBe(73);
    expect(elapsedMinutes(since, Date.parse('2026-11-08T08:00:00.000Z'))).toBe(0);
    expect(elapsedMinutes('not a time' as Instant, 0)).toBe(0);
  });
});

describe('a goal', () => {
  it('is minutes a period, by the week when none is said, and none without minutes', () => {
    expect(timeGoal({ label: 'Spanish', kind: 'time', minutes: 300 })).toEqual({
      minutes: 300,
      per: 'week',
    });
    expect(timeGoal({ label: 'Read', kind: 'time', minutes: 30, per: 'day' })).toEqual({
      minutes: 30,
      per: 'day',
    });
    expect(timeGoal({ label: 'Work', kind: 'time' })).toEqual({ per: 'week' });
  });

  // 2026-11-08 is a Sunday: its week began on Monday the 2nd.
  it('counts this period so far, and weeks run Monday to Sunday', () => {
    expect(periodStart(d('2026-11-08'), 'week')).toBe('2026-11-02');
    expect(periodStart(d('2026-11-02'), 'week')).toBe('2026-11-02');
    expect(periodStart(d('2026-11-08'), 'month')).toBe('2026-11-01');
    expect(periodSoFar(d('2026-11-08'), 'year')).toEqual({
      from: '2026-01-01',
      to: '2026-11-08',
    });
    const log = {
      '2026-11-01': 100,
      '2026-11-02': 60,
      '2026-11-08': 45,
      '2026-11-09': 500,
    };
    const week = timeSummary(log, d('2026-11-08'), { minutes: 300, per: 'week' });
    // Sunday the 1st is last week; Monday the 9th has not come yet.
    expect(week).toMatchObject({ today: 45, thisPeriod: 105, goal: 300, met: false });
  });

  it('is met at the goal, and periods in a row that met it are a streak', () => {
    const log = {
      '2026-10-19': 200, // week of 19 Oct: made with 300
      '2026-10-21': 100,
      '2026-10-26': 300, // week of 26 Oct: made
      '2026-11-03': 150, // this week: not yet
    };
    const goal = { minutes: 300, per: 'week' } as const;
    const now = timeSummary(log, d('2026-11-08'), goal);
    expect(now).toMatchObject({
      thisPeriod: 150,
      met: false,
      current: 2,
      best: 2,
      unit: 'week',
    });
    // Missing last week ends it; not having made this one yet does not.
    expect(timeSummary(log, d('2026-11-10'), goal).current).toBe(0);
    const made = timeSummary({ ...log, '2026-11-08': 150 }, d('2026-11-08'), goal);
    expect(made).toMatchObject({ thisPeriod: 300, met: true, current: 3, best: 3 });
  });

  it('has no streak and is never met without minutes', () => {
    const s = timeSummary({ '2026-11-08': 600 }, d('2026-11-08'), { per: 'day' });
    expect(s).toEqual({
      today: 600,
      thisPeriod: 600,
      met: false,
      current: 0,
      best: 0,
      unit: 'day',
    });
  });
});

describe('in a map', () => {
  const doc = syntheticDocument({ topics: 4 });
  const [first, second] = doc.topics
    .filter((t) => t.parent === doc.root)
    .map((t) => t.id);
  const defined = (): MaporaDocument =>
    run(doc, {
      op: 'defineField',
      id: SPANISH,
      field: { label: 'Spanish', kind: 'time', minutes: 300 },
    });
  const logged = (on: TopicId, value: Record<string, unknown>): Operation => ({
    op: 'patchTopic',
    id: on,
    patch: { fields: { [SPANISH]: value as never } },
  });

  it('stamps the version that has time, and round-trips its values', () => {
    expect(doc.formatVersion).toBe('0.1.0');
    const map = run(
      defined(),
      logged(first!, {
        logged: { '2026-11-08': 45, '2026-11-02': 60 },
        running: '2026-11-08T09:00:00.000Z',
      }),
    );
    expect(map.formatVersion).toBe('0.8.0');
    const text = serialiseDocument(map);
    // Days ascending in the file, whatever order they were given in.
    expect(text.indexOf('2026-11-02')).toBeLessThan(text.indexOf('2026-11-08'));
    expect(serialiseDocument(parseDocument(text))).toBe(text);
  });

  it('refuses minutes that are not whole, not above 0, or not by date', () => {
    const map = defined();
    const refused = (value: Record<string, unknown>): boolean =>
      !apply(map, [logged(first!, value)], CTX).ok;
    expect(refused({ logged: { '2026-11-08': 30 } })).toBe(false);
    expect(refused({ logged: {} })).toBe(false);
    expect(refused({ logged: { '2026-11-08': 0 } })).toBe(true);
    expect(refused({ logged: { '2026-11-08': 1.5 } })).toBe(true);
    expect(refused({ logged: { '8.11.2026': 30 } })).toBe(true);
    expect(refused({ logged: [] })).toBe(true);
    expect(refused({ logged: {}, running: 'soon' })).toBe(true);
    expect(refused({ logged: {}, extra: 1 })).toBe(true);
    expect(refused({ done: [] })).toBe(true);
    expect(refused({ count: 3 })).toBe(true);
  });

  it('rolls up the time under a topic in the window, its own included', () => {
    const map = run(
      defined(),
      {
        op: 'patchTopic',
        id: doc.root,
        patch: { fields: { [SPANISH]: { logged: { '2026-11-03': 10 } } } },
      },
      logged(first!, { logged: { '2026-11-03': 30, '2026-10-01': 999 } }),
      logged(second!, { logged: { '2026-11-08': 45 } }),
    );
    const week = { from: d('2026-11-02'), to: d('2026-11-08') };
    expect(rollups(map, { time: week }).rollups.get(doc.root)?.minutes).toBe(85);
    // A leaf of its own has nothing under it to roll up.
    expect(rollups(map, { time: week }).rollups.get(first!)).toBeUndefined();
    // No window, no time.
    expect(rollups(map).rollups.get(doc.root)).toBeUndefined();
    // An excluded branch counts for nothing above it.
    const excluded = run(map, {
      op: 'patchTopic',
      id: second!,
      patch: { rollup: 'exclude' },
    });
    expect(rollups(excluded, { time: week }).rollups.get(doc.root)?.minutes).toBe(40);
    // Following a filter: only what it shows.
    const shown = rollups(map, { time: week, counts: (id) => id !== first });
    expect(shown.rollups.get(doc.root)?.minutes).toBe(55);
    // A window too long to look up day by day is walked, to the same sums.
    const year = { from: d('2026-01-01'), to: d('2026-12-31') };
    expect(rollups(map, { time: year }).rollups.get(doc.root)?.minutes).toBe(1084);
    const october = { from: d('2026-10-01'), to: d('2026-10-31') };
    expect(rollups(map, { time: october }).rollups.get(doc.root)?.minutes).toBe(999);
  });

  it('looks a short window up day by day', () => {
    expect(daysFrom(d('2026-10-30'), d('2026-11-02'))).toEqual([
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ]);
    expect(daysFrom(d('2026-11-02'), d('2026-11-01'))).toEqual([]);
    const log = { '2026-10-31': 10, '2026-11-02': 20, '2026-11-03': 40 };
    expect(minutesOn(log, daysFrom(d('2026-10-30'), d('2026-11-02')))).toBe(30);
  });

  it('is filtered on: behind on its goal, or timing', () => {
    const map = run(
      defined(),
      logged(first!, { logged: { '2026-11-03': 300 } }), // this week's goal met
      logged(second!, {
        logged: { '2026-11-03': 60 },
        running: '2026-11-08T09:00:00.000Z',
      }),
    );
    const context = { today: d('2026-11-08'), fields: map.fields };
    const topic = (id: TopicId) => map.topics.find((t) => t.id === id)!;
    expect(filters({ time: 'behind' })).toBe(true);
    expect(matches(topic(first!), { time: 'behind' }, context)).toBe(false);
    expect(matches(topic(second!), { time: 'behind' }, context)).toBe(true);
    expect(matches(topic(first!), { time: 'running' }, context)).toBe(false);
    expect(matches(topic(second!), { time: 'running' }, context)).toBe(true);
    // No time field, or a goal of none, is never behind.
    expect(matches(topic(doc.root), { time: 'behind' }, context)).toBe(false);
    const goalless = run(map, {
      op: 'defineField',
      id: SPANISH,
      field: { label: 'Spanish', kind: 'time' },
    });
    expect(
      matches(
        topic(second!),
        { time: 'behind' },
        { ...context, fields: goalless.fields },
      ),
    ).toBe(false);
    expect(shownBy(map, { time: 'behind' }, context).has(second!)).toBe(true);
  });

  it('saves a view that filters on time as the version that has it', () => {
    const map = run(doc, {
      op: 'defineView',
      id: 'behind' as never,
      view: { name: 'Behind', filter: { time: 'behind' } },
    });
    expect(map.formatVersion).toBe('0.8.0');
    const plain = run(doc, {
      op: 'defineView',
      id: 'risks' as never,
      view: { name: 'Risks', filter: { types: ['risk'] } },
    });
    expect(plain.formatVersion).toBe('0.7.0');
    expect(
      apply(
        doc,
        [
          {
            op: 'defineView',
            id: 'x' as never,
            view: { name: 'X', filter: { time: 'late' as never } },
          },
        ],
        CTX,
      ).ok,
    ).toBe(false);
  });
});
