/**
 * What the Today pane says of each row. The rows themselves are DOM, checked
 * in the browser; what is listed is `agenda` in core, tested there.
 */
import { describe, expect, it } from 'vitest';
import type {
  AgendaHabit,
  AgendaTask,
  AgendaTime,
  FieldId,
  PlainDate,
  TopicId,
} from '@mapora/core';
import { dueText, habitText, timeText } from './today-pane.ts';

const T = 't_00000000000000000000000001' as TopicId;

const task = (over: Partial<AgendaTask>): AgendaTask => ({
  topic: T,
  label: 'Report',
  due: '2026-11-16' as PlainDate,
  days: 0,
  when: 'today',
  rolledUp: false,
  done: false,
  ...over,
});

describe('a task due', () => {
  it('says how late, today, tomorrow, or the day', () => {
    expect(dueText(task({ days: -1, when: 'overdue' }))).toBe('1 day late');
    expect(dueText(task({ days: -6, when: 'overdue' }))).toBe('6 days late');
    expect(dueText(task({}))).toBe('due today');
    expect(dueText(task({ days: 1, when: 'soon' }))).toBe('due tomorrow');
    // A weekday and a date, however this machine writes them.
    expect(
      dueText(task({ days: 3, when: 'soon', due: '2026-11-19' as PlainDate })),
    ).toMatch(/^due .*19/);
  });

  it('adds its priority and how far along it is, while it is not done', () => {
    expect(dueText(task({ priority: 1, progress: 40 }))).toBe(
      'due today · priority 1 · 40%',
    );
    expect(dueText(task({ progress: 50, rolledUp: true }))).toBe(
      'due today · 50% of its subtopics',
    );
    expect(dueText(task({ progress: 0 }))).toBe('due today');
    expect(dueText(task({ progress: 100, done: true }))).toBe('due today');
  });
});

describe('a habit', () => {
  const streak = {
    current: 5,
    best: 9,
    unit: 'day' as const,
    today: 0,
    doneToday: false,
    thisPeriod: 0,
    times: 1,
  };
  const habit = (over: Partial<AgendaHabit>): AgendaHabit => ({
    topic: T,
    topicLabel: 'Health',
    field: 'run' as FieldId,
    label: 'Run',
    goal: { times: 1, per: 'day' },
    streak,
    open: true,
    ...over,
  });

  it('says its streak, today against a goal of several, or the period against its goal', () => {
    expect(habitText(habit({}))).toBe('5 days in a row');
    expect(habitText(habit({ streak: { ...streak, current: 1 } }))).toBe(
      '1 day in a row',
    );
    expect(
      habitText(
        habit({ goal: { times: 8, per: 'day' }, streak: { ...streak, today: 3 } }),
      ),
    ).toBe('3 of 8 today · 5 days in a row');
    expect(
      habitText(
        habit({ goal: { times: 3, per: 'week' }, streak: { ...streak, thisPeriod: 1 } }),
      ),
    ).toBe('1 of 3 this week');
  });
});

describe('a time field', () => {
  const entry = (over: Partial<AgendaTime>): AgendaTime => ({
    topic: T,
    topicLabel: 'Languages',
    field: 'spanish' as FieldId,
    label: 'Spanish',
    goal: { minutes: 300, per: 'week' },
    summary: {
      today: 20,
      thisPeriod: 200,
      goal: 300,
      met: false,
      current: 0,
      best: 0,
      unit: 'week',
    },
    open: false,
    ...over,
  });

  it('says this period against the goal - or alone, without one', () => {
    expect(timeText(entry({}))).toBe('3h 20m of 5h this week');
    expect(
      timeText(
        entry({
          goal: { minutes: 30, per: 'day' },
          summary: {
            today: 10,
            thisPeriod: 10,
            goal: 30,
            met: false,
            current: 0,
            best: 0,
            unit: 'day',
          },
        }),
      ),
    ).toBe('10m of 30m today');
    expect(
      timeText(
        entry({
          goal: { per: 'week' },
          summary: {
            today: 0,
            thisPeriod: 45,
            met: false,
            current: 0,
            best: 0,
            unit: 'week',
          },
        }),
      ),
    ).toBe('45m this week');
  });
});
