/**
 * What is on today: tasks due, habits and time fields, as the Today pane
 * lists them.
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
import { agenda } from './agenda.ts';
import { apply, type Operation } from './operations.ts';
import { rollups } from './rollup.ts';
import { syntheticDocument } from './synthetic.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-16T10:00:00.000Z' as Instant };
// A Monday: its week runs to Sunday the 22nd.
const TODAY = '2026-11-16' as PlainDate;
const d = (day: string): PlainDate => day as PlainDate;
const tid = (n: number): TopicId => `t_${String(n).padStart(26, '0')}` as TopicId;

function run(doc: MaporaDocument, ...operations: Operation[]): MaporaDocument {
  const result = apply(doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.document;
}

const BASE = syntheticDocument({ topics: 1 });
const ROOT = BASE.root;
// Ids against the map's order on purpose: B is made first and sits last.
const B = tid(1);
const A = tid(2);
const A1 = tid(4);
const A2 = tid(3);

const make = (id: TopicId, parent: TopicId, index: number, text: string): Operation => ({
  op: 'createTopic',
  id,
  parent,
  index,
  patch: { text: [{ t: text }] },
});

/** Centre > A (> A1, A2), B. */
const TREE = run(
  BASE,
  make(B, ROOT, 0, 'B'),
  make(A, ROOT, 0, 'A'),
  make(A2, A, 0, 'A2'),
  make(A1, A, 0, 'A1'),
);

const task = (id: TopicId, fields: Record<string, unknown>): Operation => ({
  op: 'patchTopic',
  id,
  patch: { type: 'task', task: fields as never },
});

function withRollups(doc: MaporaDocument, keep?: ReadonlySet<TopicId>) {
  const derived = rollups(doc);
  return agenda(doc, TODAY, {
    rollups: derived.rollups,
    ...(keep !== undefined ? { keep } : {}),
  });
}

describe('tasks due', () => {
  it('lists what is late, due today and due this week - the most overdue first', () => {
    const doc = run(
      TREE,
      task(B, { due: d('2026-11-16') }),
      task(A1, { due: d('2026-11-10'), progress: 40 }),
      task(A2, { due: d('2026-11-23') }),
      task(ROOT, { due: d('2026-11-24') }), // eight days on: not yet
    );
    const { tasks, open } = withRollups(doc);
    expect(tasks.map((t) => [t.label, t.when, t.days])).toEqual([
      ['A1', 'overdue', -6],
      ['B', 'today', 0],
      ['A2', 'soon', 7],
    ]);
    expect(tasks[0]).toMatchObject({ progress: 40, rolledUp: false, done: false });
    // Late or today is to do today; next week is not.
    expect(open).toBe(2);
  });

  it('leaves out what is done - unless it was just ticked', () => {
    const doc = run(TREE, task(B, { due: d('2026-11-16'), progress: 100 }));
    expect(withRollups(doc).tasks).toEqual([]);
    const kept = withRollups(doc, new Set([B]));
    expect(kept.tasks).toMatchObject([{ label: 'B', done: true }]);
    expect(kept.open).toBe(0);
  });

  it('takes progress as the map shows it: rolled up, or its own where it is a leaf', () => {
    const half = run(
      TREE,
      task(A, { due: d('2026-11-16'), progress: 100 }),
      task(A1, { progress: 100 }),
      task(A2, { progress: 0 }),
    );
    // Its own says done; its subtopics say half.
    expect(withRollups(half).tasks).toMatchObject([
      { label: 'A', progress: 50, rolledUp: true, done: false },
    ]);
    const all = run(half, task(A2, { progress: 100 }));
    expect(withRollups(all).tasks).toEqual([]);
    const leaf = run(half, { op: 'patchTopic', id: A, patch: { rollup: 'leaf' } });
    expect(withRollups(leaf).tasks).toEqual([]);
    // With no roll-ups given, its own.
    expect(agenda(half, TODAY).tasks).toEqual([]);
  });

  it('puts the more pressing first on the same day, then the map order', () => {
    const doc = run(
      TREE,
      task(B, { due: d('2026-11-16'), priority: 1 }),
      task(A2, { due: d('2026-11-16') }),
      task(A1, { due: d('2026-11-16') }),
      task(A, { due: d('2026-11-16'), priority: 3 }),
    );
    expect(withRollups(doc).tasks.map((t) => t.label)).toEqual(['B', 'A', 'A1', 'A2']);
  });
});

describe('habits and time', () => {
  const RUN = 'run' as FieldId;
  const GYM = 'gym' as FieldId;
  const WATER = 'water' as FieldId;
  const SPANISH = 'spanish' as FieldId;
  const READ = 'read' as FieldId;
  const WORK = 'work' as FieldId;
  const defined = run(
    TREE,
    { op: 'defineField', id: RUN, field: { label: 'Run', kind: 'habit' } },
    {
      op: 'defineField',
      id: GYM,
      field: { label: 'Gym', kind: 'habit', times: 3, per: 'week' },
    },
    { op: 'defineField', id: WATER, field: { label: 'Water', kind: 'habit', times: 8 } },
    {
      op: 'defineField',
      id: SPANISH,
      field: { label: 'Spanish', kind: 'time', minutes: 300 },
    },
    {
      op: 'defineField',
      id: READ,
      field: { label: 'Read', kind: 'time', minutes: 30, per: 'day' },
    },
    { op: 'defineField', id: WORK, field: { label: 'Work', kind: 'time' } },
    {
      op: 'defineField',
      id: 'reps' as FieldId,
      field: { label: 'Reps', kind: 'counter' },
    },
  );
  const fields = (id: TopicId, values: Record<string, unknown>): Operation => ({
    op: 'patchTopic',
    id,
    patch: { fields: values as never },
  });

  it('lists habits in the order of the map, each with whether today still counts', () => {
    const doc = run(
      defined,
      fields(B, { [RUN]: { done: ['2026-11-14', '2026-11-15'] } }),
      fields(A2, { [GYM]: { done: ['2026-11-16'] }, [WATER]: { done: ['2026-11-16'] } }),
      fields(A1, { [RUN]: { done: ['2026-11-16'] }, reps: { count: 4 } }),
      fields(ROOT, { [GYM]: { done: [] } }),
    );
    const { habits, open } = agenda(doc, TODAY);
    expect(habits.map((h) => [h.topicLabel, h.label, h.open])).toEqual([
      [BASE.topics[0]!.text[0]!.t, 'Gym', true], // none this week yet
      ['A1', 'Run', false], // ticked today
      ['A2', 'Gym', false], // one of three, and today is one of its days
      ['A2', 'Water', true], // one glass of eight
      ['B', 'Run', true], // not yet today
    ]);
    expect(habits[4]!.streak).toMatchObject({ current: 2, doneToday: false });
    expect(open).toBe(3);
  });

  it('counts a weekly habit as closed once its week is made', () => {
    const doc = run(
      defined,
      fields(B, { [GYM]: { done: ['2026-11-09', '2026-11-10', '2026-11-11'] } }),
    );
    // Last week's three do not make this week's.
    expect(agenda(doc, TODAY).habits[0]).toMatchObject({ open: true });
    expect(agenda(doc, d('2026-11-12')).habits[0]).toMatchObject({ open: false });
  });

  it('lists time fields with this period against the goal, and a running timer', () => {
    const doc = run(
      defined,
      fields(A, {
        [SPANISH]: { logged: { '2026-11-15': 200 }, running: '2026-11-16T09:00:00.000Z' },
        [READ]: { logged: { '2026-11-16': 10 } },
        [WORK]: { logged: { '2026-11-16': 500 } },
      }),
      fields(B, { [SPANISH]: { logged: { '2026-11-16': 20 } } }),
    );
    const { time, open } = agenda(doc, TODAY);
    expect(
      time.map((t) => [t.topicLabel, t.label, t.summary.thisPeriod, t.open]),
    ).toEqual([
      ['A', 'Read', 10, true], // a day's goal, not reached
      ['A', 'Spanish', 0, true], // a week's goal, nothing today - Sunday was last week
      ['A', 'Work', 500, false], // no goal
      ['B', 'Spanish', 20, false], // a week's goal, some today
    ]);
    expect(time[1]!.running).toBe('2026-11-16T09:00:00.000Z');
    expect(time[0]!.running).toBeUndefined();
    expect(open).toBe(2);
    // Reached, it is closed.
    const read = run(doc, fields(A, { [READ]: { logged: { '2026-11-16': 30 } } }));
    expect(agenda(read, TODAY).time[0]).toMatchObject({ label: 'Read', open: false });
  });

  it('has nothing for a map with no dates, habits or time', () => {
    expect(agenda(TREE, TODAY)).toEqual({ tasks: [], habits: [], time: [], open: 0 });
  });
});
