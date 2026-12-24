import { describe, expect, it } from 'vitest';
import {
  apply,
  findViolations,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type FieldId,
  type Instant,
  type MarkerId,
  type Operation,
  type TagId,
  type TopicId,
} from '@mapora/core';
import { STOCK_MARKERS } from '@mapora/render';
import {
  deleteField,
  deleteMarker,
  deleteTag,
  renameField,
  renameMarker,
  renameTag,
  setHabitGoal,
  setTimeGoal,
  vocabularyOf,
} from './vocabulary.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-30T10:00:00.000Z' as Instant };

function run(doc: MaporaDocument, operations: readonly Operation[]): MaporaDocument {
  const result = apply(doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  expect(findViolations(result.document)).toEqual([]);
  return result.document;
}

const FLAG = STOCK_MARKERS[0]!;
const tag = (id: string) => id as TagId;
const field = (id: string) => id as FieldId;
const marker = (id: string) => id as MarkerId;

/**
 * Three topics: A carries todo and urgent, B carries todo and To do, C
 * carries nothing. Push-ups is a counter on A and B; Run a daily habit on A.
 * The red flag is on A and B; a marker the app does not draw is on C.
 */
function sample(): { doc: MaporaDocument; t: (name: 'A' | 'B' | 'C') => TopicId } {
  let doc = syntheticDocument({ topics: 4 });
  const [a, b, c] = doc.topics.filter((t) => t.parent !== null).map((t) => t.id);
  const ids = { A: a!, B: b!, C: c! };
  doc = run(doc, [
    { op: 'defineTag', id: tag('todo'), tag: { label: 'todo', group: 'state' } },
    { op: 'defineTag', id: tag('to-do'), tag: { label: 'To do' } },
    { op: 'defineTag', id: tag('urgent'), tag: { label: 'Urgent' } },
    { op: 'defineTag', id: tag('spare'), tag: { label: 'Spare' } },
    {
      op: 'defineField',
      id: field('push-ups'),
      field: { label: 'Push-ups', kind: 'counter' },
    },
    { op: 'defineField', id: field('run'), field: { label: 'Run', kind: 'habit' } },
    { op: 'defineMarker', id: FLAG.id, marker: FLAG.entry },
    { op: 'defineMarker', id: marker('odd'), marker: { label: 'Odd one' } },
    {
      op: 'patchTopic',
      id: ids.A,
      patch: {
        tags: [tag('todo'), tag('urgent')],
        markers: [FLAG.id],
        fields: { 'push-ups': { count: 3 }, run: { done: ['2026-10-29' as never] } },
      },
    },
    {
      op: 'patchTopic',
      id: ids.B,
      patch: {
        tags: [tag('to-do'), tag('todo')],
        markers: [FLAG.id],
        fields: { 'push-ups': { count: 2 } },
      },
    },
    { op: 'patchTopic', id: ids.C, patch: { markers: [marker('odd')] } },
  ]);
  return { doc, t: (name) => ids[name] };
}

const topic = (doc: MaporaDocument, id: TopicId) => doc.topics.find((t) => t.id === id)!;

describe("the map's vocabulary", () => {
  it('lists every tag, field and used marker with how many topics carry it', () => {
    const { doc } = sample();
    const v = vocabularyOf(doc);
    expect(v.tags.map((e) => [e.tag.label, e.uses])).toEqual([
      ['Spare', 0],
      ['To do', 1],
      ['todo', 2],
      ['Urgent', 1],
    ]);
    expect(v.fields.map((e) => [e.field.label, e.uses])).toEqual([
      ['Push-ups', 2],
      ['Run', 1],
    ]);
    expect(v.markers.map((e) => [e.marker.id, e.uses])).toEqual([
      [FLAG.id, 2],
      [marker('odd'), 1],
    ]);
  });
});

describe('a tag', () => {
  it('renames in one definition, keeping the rest of it - no topic touched', () => {
    const { doc } = sample();
    const result = renameTag(doc, tag('urgent'), '  Now  ');
    expect(result.kind).toBe('renamed');
    if (result.kind !== 'renamed') return;
    expect(result.operations).toHaveLength(1);
    const after = run(doc, result.operations);
    expect(after.tags?.['urgent']).toEqual({ label: 'Now' });
    // Its group comes along.
    const grouped = renameTag(doc, tag('todo'), 'Todo');
    if (grouped.kind !== 'renamed') throw new Error(grouped.kind);
    expect(run(doc, grouped.operations).tags?.['todo']).toEqual({
      label: 'Todo',
      group: 'state',
    });
  });

  it('changes only its capitals without merging with itself', () => {
    const { doc } = sample();
    expect(renameTag(doc, tag('urgent'), 'URGENT').kind).toBe('renamed');
  });

  it("joins another when given that one's name, once on each topic", () => {
    const { doc, t } = sample();
    const result = renameTag(doc, tag('todo'), 'to DO');
    expect(result.kind).toBe('merge');
    if (result.kind !== 'merge') return;
    expect(result.into).toBe('To do');
    const after = run(doc, result.operations);
    expect(after.tags?.['todo']).toBeUndefined();
    // A had todo: it has To do in its place, before Urgent as todo was.
    expect(topic(after, t('A')).tags).toEqual(['to-do', 'urgent']);
    // B had both: it keeps one.
    expect(topic(after, t('B')).tags).toEqual(['to-do']);
  });

  it('deletes off every topic, then out of the map - in one batch the core accepts', () => {
    const { doc, t } = sample();
    const after = run(doc, deleteTag(doc, tag('todo')));
    expect(after.tags?.['todo']).toBeUndefined();
    expect(topic(after, t('A')).tags).toEqual(['urgent']);
    expect(topic(after, t('B')).tags).toEqual(['to-do']);
    // Unused, it is only the definition.
    expect(deleteTag(doc, tag('spare'))).toEqual([
      { op: 'defineTag', id: 'spare', tag: undefined },
    ]);
  });

  it('ignores an empty name, the same name, and a tag that is not there', () => {
    const { doc } = sample();
    expect(renameTag(doc, tag('todo'), '   ').kind).toBe('unchanged');
    expect(renameTag(doc, tag('todo'), 'todo').kind).toBe('unchanged');
    expect(renameTag(doc, tag('nope'), 'X').kind).toBe('unchanged');
    expect(deleteTag(doc, tag('nope'))).toEqual([]);
  });
});

describe('a counter or habit', () => {
  it('renames, but not into the name of another', () => {
    const { doc } = sample();
    const result = renameField(doc, field('push-ups'), 'Pull-ups');
    expect(result.kind).toBe('renamed');
    if (result.kind === 'renamed') {
      expect(run(doc, result.operations).fields?.['push-ups']).toEqual({
        label: 'Pull-ups',
        kind: 'counter',
      });
    }
    expect(renameField(doc, field('push-ups'), 'run')).toEqual({
      kind: 'taken',
      by: 'Run',
    });
  });

  it("changes a habit's goal to any times a period, keeping the days ticked", () => {
    const { doc, t } = sample();
    const weekly = run(doc, setHabitGoal(doc, field('run'), { times: 3, per: 'week' }));
    expect(weekly.fields?.['run']).toEqual({
      label: 'Run',
      kind: 'habit',
      times: 3,
      per: 'week',
    });
    expect(topic(weekly, t('A')).fields?.['run']).toEqual({ done: ['2026-10-29'] });
    // Shortest form: once a month is just `per`, eight a day just `times`.
    const monthly = run(
      weekly,
      setHabitGoal(weekly, field('run'), { times: 1, per: 'month' }),
    );
    expect(monthly.fields?.['run']).toEqual({
      label: 'Run',
      kind: 'habit',
      per: 'month',
    });
    const water = run(
      monthly,
      setHabitGoal(monthly, field('run'), { times: 8, per: 'day' }),
    );
    expect(water.fields?.['run']).toEqual({ label: 'Run', kind: 'habit', times: 8 });
    // Once a day is no goal at all, as 0.2.0 wrote it.
    const daily = run(water, setHabitGoal(water, field('run'), { times: 1, per: 'day' }));
    expect(daily.fields?.['run']).toEqual({ label: 'Run', kind: 'habit' });
    // Not a counter, and not a change that changes nothing.
    expect(setHabitGoal(doc, field('push-ups'), { times: 3, per: 'week' })).toEqual([]);
    expect(setHabitGoal(doc, field('run'), { times: 1, per: 'day' })).toEqual([]);
  });

  it("changes a time field's goal, or takes it away, keeping what was logged", () => {
    const { doc, t } = sample();
    const timed = run(doc, [
      {
        op: 'defineField',
        id: field('spanish'),
        field: { label: 'Spanish', kind: 'time', minutes: 300 },
      },
      {
        op: 'patchTopic',
        id: t('C'),
        patch: { fields: { spanish: { logged: { '2026-10-29': 45 } } } },
      },
    ]);
    const daily = run(
      timed,
      setTimeGoal(timed, field('spanish'), { minutes: 30, per: 'day' }),
    );
    expect(daily.fields?.['spanish']).toEqual({
      label: 'Spanish',
      kind: 'time',
      minutes: 30,
      per: 'day',
    });
    expect(topic(daily, t('C')).fields?.['spanish']).toEqual({
      logged: { '2026-10-29': 45 },
    });
    // No minutes is no goal; the week is said by saying nothing.
    const none = run(daily, setTimeGoal(daily, field('spanish'), { per: 'week' }));
    expect(none.fields?.['spanish']).toEqual({ label: 'Spanish', kind: 'time' });
    expect(setTimeGoal(none, field('spanish'), { per: 'week' })).toEqual([]);
    expect(setTimeGoal(timed, field('spanish'), { minutes: 300, per: 'week' })).toEqual(
      [],
    );
    expect(setTimeGoal(timed, field('run'), { minutes: 30, per: 'day' })).toEqual([]);
  });

  it("rewrites 0.2.0's perWeek the 0.3.0 way - only when the goal changes", () => {
    const { doc } = sample();
    const old = run(doc, [
      {
        op: 'defineField',
        id: field('run'),
        field: { label: 'Run', kind: 'habit', perWeek: 3 },
      },
    ]);
    // Three a week said the new way is the same goal: nothing to do.
    expect(setHabitGoal(old, field('run'), { times: 3, per: 'week' })).toEqual([]);
    const four = run(old, setHabitGoal(old, field('run'), { times: 4, per: 'week' }));
    expect(four.fields?.['run']).toEqual({
      label: 'Run',
      kind: 'habit',
      times: 4,
      per: 'week',
    });
  });

  it('deletes with its counts off every topic', () => {
    const { doc, t } = sample();
    const after = run(doc, deleteField(doc, field('push-ups')));
    expect(after.fields?.['push-ups']).toBeUndefined();
    expect(topic(after, t('A')).fields).toEqual({ run: { done: ['2026-10-29'] } });
    expect(topic(after, t('B')).fields).toBeUndefined();
  });
});

describe('a marker', () => {
  it('takes a meaning of its own and keeps its icon', () => {
    const { doc } = sample();
    const after = run(doc, renameMarker(doc, FLAG.id, 'Urgent'));
    expect(after.legend?.markers?.[FLAG.id]).toEqual({ ...FLAG.entry, label: 'Urgent' });
    expect(vocabularyOf(after).markers[0]!.marker.shape).toEqual(FLAG.shape);
    expect(renameMarker(doc, FLAG.id, FLAG.entry.label)).toEqual([]);
  });

  it('deletes off every topic and out of the legend', () => {
    const { doc, t } = sample();
    const after = run(doc, deleteMarker(doc, FLAG.id));
    expect(after.legend?.markers?.[FLAG.id]).toBeUndefined();
    expect(topic(after, t('A')).markers).toBeUndefined();
    expect(topic(after, t('B')).markers).toBeUndefined();
    expect(topic(after, t('C')).markers).toEqual(['odd']);
  });
});
