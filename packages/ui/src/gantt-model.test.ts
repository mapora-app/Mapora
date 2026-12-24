import { describe, expect, it } from 'vitest';
import {
  apply,
  dayNumber,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type PlainDate,
  type TaskFields,
  type TopicId,
} from '@mapora/core';
import {
  addBlocker,
  ganttRange,
  ganttRows,
  isLate,
  removeBlocker,
  setDates,
  shiftDates,
  taskSpan,
} from './gantt-model.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-02T10:00:00.000Z' as Instant };
const day = (d: string) => d as PlainDate;
const n = (d: string) => dayNumber(d as PlainDate);

function build(operations: Operation[]): MaporaDocument {
  const result = apply(syntheticDocument({ topics: 1 }), operations, CTX);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}
const id = (s: string) => s as TopicId;

/** Root > Plan (Design, Build), Trip; Plan's children dated, Plan not. */
function plan(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  const task = (
    start?: string,
    due?: string,
    more: Partial<TaskFields> = {},
  ): TaskFields => ({
    ...(start ? { start: day(start) } : {}),
    ...(due ? { due: day(due) } : {}),
    ...more,
  });
  return build([
    {
      op: 'createTopic',
      id: id('plan'),
      parent: base.root,
      index: 0,
      patch: { text: [{ t: 'Plan' }] },
    },
    {
      op: 'createTopic',
      id: id('trip'),
      parent: base.root,
      index: 1,
      patch: { text: [{ t: 'Trip' }], task: task(undefined, '2026-11-20') },
    },
    {
      op: 'createTopic',
      id: id('design'),
      parent: id('plan'),
      index: 0,
      patch: {
        text: [{ t: 'Design' }],
        task: task('2026-11-03', '2026-11-06', { progress: 50 }),
      },
    },
    {
      op: 'createTopic',
      id: id('build'),
      parent: id('plan'),
      index: 1,
      patch: {
        text: [{ t: 'Build' }],
        task: task('2026-11-06', '2026-11-12', { blockedBy: [id('design')] }),
      },
    },
  ]);
}

describe('the rows of a Gantt chart', () => {
  it("are the map's topics, depth first in its own order", () => {
    const rows = ganttRows(plan());
    expect(rows.map((r) => [r.label, r.depth])).toEqual([
      [rows[0]!.label, 0],
      ['Plan', 1],
      ['Design', 2],
      ['Build', 2],
      ['Trip', 1],
    ]);
  });

  it('give a task its days, both counted in - and a one-date task a milestone', () => {
    const rows = new Map(ganttRows(plan()).map((r) => [r.id, r]));
    expect(rows.get(id('design'))?.span).toEqual({
      start: n('2026-11-03'),
      end: n('2026-11-06'),
    });
    expect(rows.get(id('design'))?.milestone).toBe(false);
    expect(rows.get(id('design'))?.progress).toBe(50);
    expect(rows.get(id('trip'))?.span).toEqual({
      start: n('2026-11-20'),
      end: n('2026-11-20'),
    });
    expect(rows.get(id('trip'))?.milestone).toBe(true);
  });

  it('give a topic without dates a summary of the dated ones under it - folded or not', () => {
    const doc = plan();
    const summary = { start: n('2026-11-03'), end: n('2026-11-12') };
    expect(ganttRows(doc).find((r) => r.id === 'plan')?.summary).toEqual(summary);
    const collapsed = apply(
      doc,
      [{ op: 'patchTopic', id: id('plan'), patch: { collapsed: true } }],
      CTX,
    );
    if (!collapsed.ok) throw new Error();
    const rows = ganttRows(collapsed.document);
    expect(rows.map((r) => r.label)).not.toContain('Design');
    expect(rows.find((r) => r.id === 'plan')?.summary).toEqual(summary);
    // The root covers everything under it.
    expect(rows[0]!.summary).toEqual({ start: n('2026-11-03'), end: n('2026-11-20') });
  });

  it('read a due before its start the right way round', () => {
    expect(taskSpan({ start: day('2026-11-10'), due: day('2026-11-08') })).toEqual({
      start: n('2026-11-08'),
      end: n('2026-11-10'),
    });
    expect(taskSpan(undefined)).toBeUndefined();
  });

  it('open on every dated task with room either side - or around today with none', () => {
    expect(ganttRange(ganttRows(plan()), 0)).toEqual({
      start: n('2026-11-03') - 3,
      end: n('2026-11-20') + 7,
    });
    expect(ganttRange(ganttRows(syntheticDocument({ topics: 3 })), 100)).toEqual({
      start: 93,
      end: 128,
    });
  });

  it('say when a task starts before what it waits for has finished', () => {
    const rows = new Map(ganttRows(plan()).map((r) => [r.id, r]));
    // Build starts on the day Design is due: late by a day.
    expect(isLate(rows, rows.get(id('build'))!, id('design'))).toBe(true);
    const moved = apply(
      plan(),
      shiftDates(
        plan().topics.find((t) => t.id === 'build')!,
        1,
      ),
      CTX,
    );
    if (!moved.ok) throw new Error();
    const after = new Map(ganttRows(moved.document).map((r) => [r.id, r]));
    expect(isLate(after, after.get(id('build'))!, id('design'))).toBe(false);
  });
});

describe('editing dates on the chart', () => {
  const doc = plan();
  const topic = (s: string) => doc.topics.find((t) => t.id === s)!;
  const result = (operations: Operation[]) => {
    const r = apply(doc, operations, CTX);
    if (!r.ok) throw new Error(r.error.message);
    return r.document;
  };

  it('moves a task by whole days, both dates together - a milestone by its one', () => {
    const moved = result(shiftDates(topic('design'), 3)).topics.find(
      (t) => t.id === 'design',
    )!;
    expect([moved.task?.start, moved.task?.due]).toEqual(['2026-11-06', '2026-11-09']);
    expect(moved.task?.progress).toBe(50);
    const trip = result(shiftDates(topic('trip'), -1)).topics.find(
      (t) => t.id === 'trip',
    )!;
    expect(trip.task).toEqual({ due: '2026-11-19' });
    expect(shiftDates(topic('plan'), 2)).toEqual([]);
  });

  it('gives a plain topic dates and makes it a task; clearing both leaves no empty task', () => {
    const dated = result(
      setDates(topic('plan'), day('2026-11-01'), day('2026-11-02')),
    ).topics.find((t) => t.id === 'plan')!;
    expect(dated.type).toBe('task');
    expect(dated.task).toEqual({ start: '2026-11-01', due: '2026-11-02' });
    const cleared = result(setDates(topic('trip'), undefined, undefined)).topics.find(
      (t) => t.id === 'trip',
    )!;
    expect(cleared.task).toBeUndefined();
  });

  it('makes a task wait for another - but never for itself, twice, or in a circle', () => {
    const waits = result(addBlocker(doc, topic('trip'), id('build'))).topics.find(
      (t) => t.id === 'trip',
    )!;
    expect(waits.task?.blockedBy).toEqual(['build']);
    expect(addBlocker(doc, topic('build'), id('build'))).toEqual([]);
    expect(addBlocker(doc, topic('build'), id('design'))).toEqual([]);
    // Design waiting for Build, which already waits for Design: a circle.
    expect(addBlocker(doc, topic('design'), id('build'))).toEqual([]);
  });

  it('stops a task waiting, leaving the rest of its task alone', () => {
    const freed = result(removeBlocker(topic('build'), id('design'))).topics.find(
      (t) => t.id === 'build',
    )!;
    expect(freed.task).toEqual({ start: '2026-11-06', due: '2026-11-12' });
    expect(removeBlocker(topic('design'), id('build'))).toEqual([]);
  });
});
