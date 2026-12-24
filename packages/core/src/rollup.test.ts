import { describe, expect, it } from 'vitest';
import { validateDocument } from '@mapora/schema/validate';
import {
  apply,
  ganttRows,
  matches,
  parseDocument,
  rollups,
  serialiseDocument,
  shownBy,
  shownProgress,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type PlainDate,
  type RollupPolicy,
  type TagId,
  type TaskFields,
  type TopicId,
  type TopicType,
} from './index.ts';

const CTX = {
  actor: 'user:local' as ActorRef,
  at: '2026-11-03T10:00:00.000Z' as Instant,
};
const t = (body: string) => `t_${body.padEnd(26, '0')}` as TopicId;
const day = (d: string) => d as PlainDate;

interface Spec {
  readonly id: string;
  readonly under?: string;
  readonly type?: TopicType;
  readonly task?: TaskFields;
  readonly rollup?: RollupPolicy;
  readonly tags?: readonly string[];
}

/** A map built from a list: each topic under the one named, or the centre. */
function build(specs: readonly Spec[]): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  const tags = [...new Set(specs.flatMap((s) => s.tags ?? []))];
  const ops: Operation[] = tags.map((tag) => ({
    op: 'defineTag',
    id: tag as TagId,
    tag: { label: tag },
  }));
  specs.forEach((s, i) =>
    ops.push({
      op: 'createTopic',
      id: t(s.id),
      parent: s.under === undefined ? base.root : t(s.under),
      index: i,
      patch: {
        text: [{ t: s.id }],
        ...(s.type !== undefined ? { type: s.type } : {}),
        ...(s.task !== undefined ? { task: s.task } : {}),
        ...(s.rollup !== undefined ? { rollup: s.rollup } : {}),
        ...(s.tags !== undefined ? { tags: s.tags as TagId[] } : {}),
      },
    }),
  );
  const result = apply(base, ops, CTX);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

const of = (doc: MaporaDocument, id: string) => rollups(doc).rollups.get(t(id));

describe('roll-ups', () => {
  it("add up subtopics' progress and dates - and write nothing", () => {
    const doc = build([
      { id: 'prj', task: { progress: 10, due: day('2026-11-01') } },
      {
        id: 'a',
        under: 'prj',
        type: 'task',
        task: { progress: 100, start: day('2026-11-05') },
      },
      {
        id: 'b',
        under: 'prj',
        type: 'task',
        task: { progress: 50, start: day('2026-11-09'), due: day('2026-12-20') },
      },
      { id: 'c', under: 'prj', type: 'task', task: { due: day('2026-11-30') } }, // no progress: not started
      { id: 'n', under: 'prj' }, // not a task, no progress: counts for nothing
    ]);
    const before = serialiseDocument(doc);
    const rolled = of(doc, 'prj')!;
    expect(rolled.progress).toBe(50);
    expect([rolled.counted, rolled.done]).toEqual([3, 1]);
    // The earliest start and the latest due of those under it.
    expect([rolled.start, rolled.due]).toEqual(['2026-11-05', '2026-12-20']);
    // The parent keeps its own: authored and rolled-up stand side by side.
    expect(doc.topics.find((x) => x.id === t('prj'))?.task).toEqual({
      progress: 10,
      due: '2026-11-01',
    });
    expect(serialiseDocument(doc)).toBe(before);
    expect(
      shownProgress(
        doc.topics.find((x) => x.id === t('prj'))!,
        rolled,
      ),
    ).toBe(50);
  });

  it('roll up through levels: a parent counts what its subtopics rolled up to', () => {
    const doc = build([
      { id: 'prj' },
      { id: 'ph1', under: 'prj' },
      { id: 'x', under: 'ph1', type: 'task', task: { progress: 100 } },
      { id: 'y', under: 'ph1', type: 'task', task: { progress: 100 } },
      { id: 'ph2', under: 'prj', type: 'task', task: { progress: 0 } },
    ]);
    expect(of(doc, 'ph1')?.progress).toBe(100);
    expect(of(doc, 'prj')).toMatchObject({ progress: 50, counted: 2, done: 1 });
  });

  it('leave out an excluded branch from the total, while it still rolls up within', () => {
    const doc = build([
      { id: 'prj' },
      { id: 'a', under: 'prj', type: 'task', task: { progress: 100 } },
      { id: 'side', under: 'prj', rollup: 'exclude' },
      { id: 's1', under: 'side', type: 'task', task: { progress: 0 } },
      { id: 's2', under: 'side', type: 'task', task: { progress: 50 } },
    ]);
    expect(of(doc, 'prj')).toMatchObject({ progress: 100, counted: 1 });
    expect(of(doc, 'side')?.progress).toBe(25);
  });

  it("use a leaf's own values, and turn roll-ups off for all under it", () => {
    const doc = build([
      { id: 'prj' },
      { id: 'mine', under: 'prj', rollup: 'leaf', task: { progress: 80 } },
      { id: 'm1', under: 'mine' },
      { id: 'm11', under: 'm1', type: 'task', task: { progress: 0 } },
      { id: 'other', under: 'prj', type: 'task', task: { progress: 20 } },
    ]);
    expect(of(doc, 'prj')?.progress).toBe(50); // 80 and 20 - not m11's 0
    expect(of(doc, 'mine')).toBeUndefined();
    expect(of(doc, 'm1')).toBeUndefined(); // leaf passed down
    // `inherit` is the same as saying nothing.
    const inherit = build([
      { id: 'p' },
      { id: 'q', under: 'p', rollup: 'inherit', type: 'task', task: { progress: 40 } },
    ]);
    expect(of(inherit, 'p')?.progress).toBe(40);
  });

  it('show on the Gantt chart: a parent bar carries what its subtopics add up to', () => {
    const doc = build([
      { id: 'prj', task: { progress: 10 } },
      {
        id: 'a',
        under: 'prj',
        type: 'task',
        task: { progress: 100, start: day('2026-11-02'), due: day('2026-11-04') },
      },
      {
        id: 'b',
        under: 'prj',
        type: 'task',
        task: { progress: 0, start: day('2026-11-05'), due: day('2026-11-09') },
      },
    ]);
    const row = (rows: ReturnType<typeof ganttRows>) =>
      rows.find((r) => r.id === t('prj'))!;
    expect(row(ganttRows(doc)).progress).toBe(10);
    expect(row(ganttRows(doc, { rollups: rollups(doc).rollups })).progress).toBe(50);
  });

  it('count only what is shown, when roll-ups follow a filter', () => {
    const doc = build([
      { id: 'prj' },
      { id: 'a', under: 'prj', type: 'task', task: { progress: 100 }, tags: ['portal'] },
      { id: 'b', under: 'prj', type: 'task', task: { progress: 0 } },
    ]);
    const shown = shownBy(
      doc,
      { tags: ['portal' as TagId] },
      { today: day('2026-11-03') },
    );
    expect(rollups(doc).rollups.get(t('prj'))?.progress).toBe(50);
    expect(
      rollups(doc, { counts: (id) => shown.has(id) }).rollups.get(t('prj'))?.progress,
    ).toBe(100);
  });
});

describe('filters', () => {
  const today = day('2026-11-03');
  const doc = build([
    { id: 'work', tags: ['portal'] },
    { id: 'w1', under: 'work', type: 'task', task: { progress: 100 }, tags: ['portal'] },
    {
      id: 'w2',
      under: 'work',
      type: 'task',
      task: { due: day('2026-11-01'), priority: 1 },
    },
    { id: 'w21', under: 'w2' },
    { id: 'home' },
    { id: 'h1', under: 'home', type: 'risk', task: { due: day('2026-11-08') } },
    { id: 'h2', under: 'home', type: 'task', task: { progress: 100 } },
  ]);
  const shown = (filter: Parameters<typeof shownBy>[1], keep?: Set<TopicId>) =>
    [...shownBy(doc, filter, { today, rollups: rollups(doc).rollups }, keep)]
      .filter((id) => id !== doc.root)
      .map((id) => doc.topics.find((x) => x.id === id)!.text[0]!.t)
      .sort();

  it('show what matches and the way to it; any value within a kind, every kind', () => {
    expect(shown({ tags: ['portal' as TagId] })).toEqual(['w1', 'work']);
    expect(shown({ types: ['risk', 'task'] })).toEqual([
      'h1',
      'h2',
      'home',
      'w1',
      'w2',
      'work',
    ]);
    expect(shown({ types: ['task'], progress: 'done' })).toEqual([
      'h2',
      'home',
      'w1',
      'work',
    ]);
    expect(shown({ priorities: [1] })).toEqual(['w2', 'work']);
  });

  it('show what is under a match when asked', () => {
    expect(shown({ priorities: [1], withSubtopics: true })).toEqual([
      'w2',
      'w21',
      'work',
    ]);
  });

  it('use the dates and progress the map shows - rolled up where nobody set any', () => {
    expect(shown({ due: 'overdue' })).toEqual(['w2', 'work']);
    expect(shown({ due: 'week' })).toEqual(['h1', 'home']);
    // Neither project has progress of its own. work's tasks roll up to 50%, so
    // it is open; home's one task is done (the risk has no progress to count).
    expect(shown({ progress: 'open' })).toEqual(['w2', 'work']);
    expect(shown({ progress: 'done' })).toEqual(['h2', 'home', 'w1', 'work']);
    // Matched in their own right, not only shown as the way to a match.
    const context = { today, rollups: rollups(doc).rollups };
    const topic = (id: string) => doc.topics.find((x) => x.id === t(id))!;
    expect(matches(topic('home'), { progress: 'done' }, context)).toBe(true);
    expect(matches(topic('work'), { progress: 'open' }, context)).toBe(true);
    expect(matches(topic('work'), { due: 'overdue' }, context)).toBe(true); // its rolled-up due
  });

  it('keep what was made or gone to while the filter is on', () => {
    expect(shown({ tags: ['portal' as TagId] }, new Set([t('h1')]))).toEqual([
      'h1',
      'home',
      'w1',
      'work',
    ]);
  });
});

describe('saved views', () => {
  it('are kept in the map, undone like any edit, and written as the format says', () => {
    const doc = build([{ id: 'a', tags: ['portal'] }]);
    const result = apply(
      doc,
      [
        {
          op: 'defineView',
          id: 'portal-work',
          view: {
            name: 'Portal work',
            filter: { tags: ['portal' as TagId], progress: 'open' },
            rollupShown: true,
          },
        },
      ],
      CTX,
    );
    if (!result.ok) throw new Error(result.error.message);
    expect(result.document.formatVersion).toBe('0.7.0');
    expect(result.document.views?.['portal-work']?.name).toBe('Portal work');
    const bytes = serialiseDocument(result.document);
    expect(parseDocument(bytes)).toEqual(result.document);
    expect(validateDocument(JSON.parse(bytes)).ok).toBe(true);
    const undone = apply(result.document, result.inverse, CTX);
    expect(undone.ok && undone.document.views).toBeUndefined();
    // Nothing a filter cannot hold, and an id the format allows.
    const bad = apply(
      doc,
      [
        {
          op: 'defineView',
          id: 'x',
          view: { name: 'X', filter: { sql: 'drop' } as never },
        },
      ],
      CTX,
    );
    expect(bad.ok).toBe(false);
    expect(
      apply(
        doc,
        [{ op: 'defineView', id: 'Not ok', view: { name: 'X', filter: {} } }],
        CTX,
      ).ok,
    ).toBe(false);
  });
});
