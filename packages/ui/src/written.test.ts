import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type ProposalId,
  type ProposedChange,
  type TopicId,
} from '@mapora/core';
import { ROWS_SHOWN, reviewOperations, writtenRows } from './written.ts';

const PERSON: OpContext = {
  actor: 'user:local' as ActorRef,
  at: '2026-12-22T10:30:00.000Z' as Instant,
};
const AGENT = (minute: number): OpContext => ({
  actor: 'agent:claude' as ActorRef,
  at: `2026-12-22T10:${minute}:00.000Z` as Instant,
});
const t = (body: string) => `t_${body.padEnd(26, '0')}` as TopicId;
const W = (n: number) => `p_${String(n).repeat(26)}` as ProposalId;
const KITCHEN = t('ktchn');
const TILES = t('tes');

function run(
  doc: MaporaDocument,
  operations: readonly Operation[],
  ctx: OpContext,
): MaporaDocument {
  const result = apply(doc, operations, ctx);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}
function map(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  return run(
    base,
    [
      { op: 'patchTopic', id: base.root, patch: { text: [{ t: 'Flat' }] } },
      {
        op: 'createTopic',
        id: KITCHEN,
        parent: base.root,
        index: 0,
        patch: { text: [{ t: 'Kitchen' }], note: [{ t: 'old' }] },
      },
      {
        op: 'createTopic',
        id: TILES,
        parent: KITCHEN,
        index: 0,
        patch: { text: [{ t: 'Tiles' }] },
      },
    ],
    PERSON,
  );
}
const write = (doc: MaporaDocument, n: number, ...changes: ProposedChange[]) =>
  run(doc, [{ op: 'write', id: W(n), changes }], AGENT(10 + n));

describe('direct changes, listed for review', () => {
  it('says what each did and what was there before, newest write first', () => {
    const { rows, total } = writtenRows(
      write(
        write(map(), 1, {
          kind: 'update',
          id: KITCHEN,
          text: 'Cuisine',
          note: 'new',
          task: { progress: 50 },
        }),
        2,
        { kind: 'move', id: TILES, parent: map().root, index: 0 },
        { kind: 'delete', id: KITCHEN },
      ),
    );
    expect(total).toBe(3);
    expect(rows.map((r) => r.text)).toEqual([
      'Moved “Tiles” from under a topic no longer here to under “Flat”',
      'Deleted “Cuisine”',
      'a topic no longer here: renamed from “Kitchen” to “Cuisine”; note rewritten; done 50%, was none',
    ]);
    expect(rows.map((r) => r.problem)).toEqual([
      'the topic it was under is gone',
      undefined,
      'the topic is not in the map any more',
    ]);
    expect(rows[2]!.before).toBe('old');
    // A deleted topic is shown by where it was.
    expect(rows[1]!.target).toBe(map().root);
  });

  it('lists what went with a deleted branch, and says what an undo would leave', () => {
    const gone = writtenRows(write(map(), 1, { kind: 'delete', id: KITCHEN })).rows[0]!;
    expect(gone.text).toBe('Deleted “Kitchen” and 1 under it');
    expect(gone.before).toBe('Tiles');
    const doc = run(
      write(map(), 1, { kind: 'update', id: KITCHEN, text: 'Cuisine', note: 'new' }),
      [{ op: 'patchTopic', id: KITCHEN, patch: { note: [{ t: 'mine' }] } }],
      PERSON,
    );
    expect(writtenRows(doc).rows[0]).toMatchObject({ stays: 'note' });
  });

  it('writes out characters that do not show', () => {
    const { rows } = writtenRows(
      write(map(), 1, { kind: 'update', id: TILES, text: 'Ti\u202eles' }),
    );
    expect(rows[0]!.text).toContain('⟦U+202E⟧');
    expect(rows[0]!.text).not.toContain('\u202e');
  });

  it('undoes several in one step, in whatever order they were built', () => {
    const NEW = t('new');
    const doc = write(
      write(map(), 1, { kind: 'add', parent: KITCHEN, topic: { id: NEW, text: 'Sink' } }),
      2,
      { kind: 'add', parent: NEW, topic: { id: t('tap'), text: 'Tap' } },
    );
    const operations = reviewOperations(writtenRows(doc).rows, 'undone');
    expect(operations).toHaveLength(1);
    const undone = run(doc, operations, PERSON);
    expect(undone.topics).toHaveLength(3);
    expect(writtenRows(undone)).toEqual({ rows: [], total: 0 });
    expect(reviewOperations([], 'kept')).toEqual([]);
  });

  it('draws only so many, and counts them all', () => {
    const doc = write(
      map(),
      1,
      ...Array.from({ length: ROWS_SHOWN + 5 }, (_, i): ProposedChange => ({
        kind: 'update',
        id: TILES,
        note: `n${i}`,
      })),
    );
    const { rows, total } = writtenRows(doc);
    expect([rows.length, total]).toEqual([ROWS_SHOWN, ROWS_SHOWN + 5]);
  });

  it('survives a record from a map someone else made', () => {
    const doc = {
      ...map(),
      written: {
        [W(1)]: {
          by: 'agent:x',
          at: AGENT(10).at,
          parts: [
            {
              change: { kind: 'delete', id: KITCHEN },
              before: { topics: [null], parentPath: [] },
            },
            { change: { kind: 'update', id: KITCHEN, note: 'x' }, before: null },
            { change: { kind: 'move', id: TILES, parent: KITCHEN, index: 0 } },
            { change: null },
          ],
        },
      },
    } as unknown as MaporaDocument;
    const { rows } = writtenRows(doc);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.problem !== undefined)).toBe(true);
  });
});
