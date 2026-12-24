/**
 * Counters and habits: defined once per map, valued per topic. Format 0.2.0.
 */
import { describe, expect, it } from 'vitest';
import type {
  ActorRef,
  MaporaDocument,
  FieldId,
  Instant,
  PlainDate,
} from '@mapora/schema';
import { emptyHistory, record, undoLast } from './history.ts';
import { apply, type Operation } from './operations.ts';
import { parseDocument, serialiseDocument } from './serialise.ts';
import { syntheticDocument } from './synthetic.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-27T10:00:00.000Z' as Instant };
const PUSH = 'push-ups' as FieldId;
const RUN = 'run' as FieldId;
const DOC = syntheticDocument({ topics: 3 });
const LEAF = DOC.topics.find((t) => t.parent !== null)!.id;

function run(doc: MaporaDocument, ...operations: Operation[]): MaporaDocument {
  const result = apply(doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.document;
}

const refused = (doc: MaporaDocument, ...operations: Operation[]): string | undefined => {
  const result = apply(doc, operations, CTX);
  return result.ok ? undefined : result.error.code;
};

const refusal = (doc: MaporaDocument, ...operations: Operation[]): string => {
  const result = apply(doc, operations, CTX);
  return result.ok ? '' : result.error.message;
};

const tracked = (): MaporaDocument =>
  run(
    DOC,
    { op: 'defineField', id: PUSH, field: { label: 'Push-ups', kind: 'counter' } },
    { op: 'defineField', id: RUN, field: { label: 'Run', kind: 'habit', perWeek: 3 } },
    {
      op: 'patchTopic',
      id: LEAF,
      patch: {
        fields: {
          [PUSH]: { count: 12 },
          [RUN]: { done: ['2026-10-25', '2026-10-27'] as PlainDate[] },
        },
      },
    },
  );

describe('fields', () => {
  it('are defined per map and valued per topic, in canonical order', () => {
    const doc = tracked();
    expect(doc.fields?.[RUN]).toEqual({ label: 'Run', kind: 'habit', perWeek: 3 });
    expect(doc.topics.find((t) => t.id === LEAF)?.fields?.[PUSH]).toEqual({ count: 12 });
    // Keys sorted, values in their declared order, and the bytes round-trip.
    const text = serialiseDocument(doc);
    expect(text.indexOf('"push-ups"')).toBeLessThan(text.indexOf('"run"'));
    expect(serialiseDocument(parseDocument(text))).toBe(text);
  });

  // A reader of 0.1.0 does not know fields; a document that has them says so.
  it('stamp the document with the version that has them, and keep it on undo', () => {
    expect(DOC.formatVersion).toBe('0.1.0');
    const operation: Operation = {
      op: 'defineField',
      id: PUSH,
      field: { label: 'Push-ups', kind: 'counter' },
    };
    const result = apply(DOC, [operation], CTX);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.document.formatVersion).toBe('0.2.0');
    const undone = undoLast(
      result.document,
      record(emptyHistory, [operation], result.inverse, CTX),
      CTX.actor,
      CTX,
    );
    if (!undone.ok) throw new Error(undone.error.message);
    expect(undone.document.fields).toBeUndefined();
    expect(undone.document.formatVersion).toBe('0.2.0');
    // Never lowered: a document already newer stays as it is.
    const newer = run({ ...DOC, formatVersion: '0.3.1' }, operation);
    expect(newer.formatVersion).toBe('0.3.1');
  });

  it('cannot be removed, or change kind, while a topic carries them - but can be renamed', () => {
    const doc = tracked();
    expect(refused(doc, { op: 'defineField', id: PUSH, field: undefined })).toBe(
      'invariant',
    );
    // Said plainly, before the invariant would catch the counts as the wrong kind.
    expect(
      refusal(doc, {
        op: 'defineField',
        id: PUSH,
        field: { label: 'Push-ups', kind: 'habit' },
      }),
    ).toMatch(/cannot become a habit/);
    const renamed = run(doc, {
      op: 'defineField',
      id: PUSH,
      field: { label: 'Press-ups', kind: 'counter' },
    });
    expect(renamed.fields?.[PUSH]?.label).toBe('Press-ups');
  });

  it('refuse values that do not belong to their field', () => {
    const doc = tracked();
    const set = (fields: Record<string, unknown>) =>
      refused(doc, { op: 'patchTopic', id: LEAF, patch: { fields: fields as never } });
    expect(set({ nowhere: { count: 1 } })).toBe('invariant');
    expect(set({ [PUSH]: { count: 1.5 } })).toBe('invariant');
    expect(set({ [PUSH]: { done: [] } })).toBe('invariant');
    expect(set({ [RUN]: { count: 3 } })).toBe('invariant');
    expect(set({ [RUN]: { done: ['2026-10-27', '2026-10-25'] } })).toBe('invariant');
    expect(set({ [RUN]: { done: ['27.10.2026'] } })).toBe('invariant');
    expect(set({ [PUSH]: { count: -3 }, [RUN]: { done: [] } })).toBeUndefined();
    // A day once per tick, side by side.
    expect(set({ [RUN]: { done: ['2026-10-25', '2026-10-25'] } })).toBeUndefined();
    expect(set({ [RUN]: { done: ['2026-10-25', '2026-10-26', '2026-10-25'] } })).toBe(
      'invariant',
    );
  });

  // 0.3.0 says a goal as times a period, and lets a day be ticked twice; a
  // document using either says so. 0.2.0's perWeek stays 0.2.0.
  it('stamp 0.3.0 for a goal of times a period, or a day ticked twice - not for perWeek', () => {
    const defined = (field: Record<string, unknown>) =>
      run(DOC, { op: 'defineField', id: RUN, field: field as never }).formatVersion;
    expect(defined({ label: 'Run', kind: 'habit', perWeek: 3 })).toBe('0.2.0');
    expect(defined({ label: 'Run', kind: 'habit' })).toBe('0.2.0');
    expect(defined({ label: 'Water', kind: 'habit', times: 8, per: 'day' })).toBe(
      '0.3.0',
    );
    const daily = run(DOC, {
      op: 'defineField',
      id: RUN,
      field: { label: 'Run', kind: 'habit' },
    });
    const ticked = (done: string[]) =>
      run(daily, {
        op: 'patchTopic',
        id: LEAF,
        patch: { fields: { [RUN]: { done: done as PlainDate[] } } },
      }).formatVersion;
    expect(ticked(['2026-10-25', '2026-10-26'])).toBe('0.2.0');
    expect(ticked(['2026-10-25', '2026-10-25'])).toBe('0.3.0');
    // A new topic created with them, as a paste does.
    expect(
      run(daily, {
        op: 'createTopic',
        id: 't-new' as never,
        parent: DOC.root,
        index: 0,
        patch: {
          fields: { [RUN]: { done: ['2026-10-25', '2026-10-25'] as PlainDate[] } },
        },
      }).formatVersion,
    ).toBe('0.3.0');
  });
});
