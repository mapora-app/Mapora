import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type TopicId,
} from '@mapora/core';
import { arrivals } from './arrivals.ts';

const ME = 'user:local' as ActorRef;
const at = '2026-11-03T12:00:00.000Z' as Instant;
const id = (s: string) => `t_${s.padEnd(26, '0')}` as TopicId;

function run(
  doc: MaporaDocument,
  actor: string,
  operations: Operation[],
): MaporaDocument {
  const result = apply(doc, operations, { actor: actor as ActorRef, at });
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

describe("what another writer's save changed", () => {
  const base = run(syntheticDocument({ topics: 1 }), 'user:local', [
    {
      op: 'createTopic',
      id: id('a'),
      parent: syntheticDocument({ topics: 1 }).root,
      index: 0,
      patch: { text: [{ t: 'A' }] },
    },
    {
      op: 'createTopic',
      id: id('b'),
      parent: syntheticDocument({ topics: 1 }).root,
      index: 1,
      patch: { text: [{ t: 'B' }] },
    },
  ]);

  it('says who added and changed what, and what went', () => {
    let after = run(base, 'agent:github', [
      {
        op: 'createTopic',
        id: id('c'),
        parent: base.root,
        index: 2,
        patch: { text: [{ t: 'C' }] },
      },
      {
        op: 'createTopic',
        id: id('d'),
        parent: base.root,
        index: 3,
        patch: { text: [{ t: 'D' }] },
      },
      { op: 'patchTopic', id: id('a'), patch: { task: { progress: 100 } } },
    ]);
    after = run(after, 'user:local', [{ op: 'deleteSubtree', id: id('b') }]);
    expect(arrivals(base, after, ME)).toBe(
      'GitHub added 2 topics and changed 1 topic; 1 topic was removed.',
    );
  });

  it("calls the person's own changes from elsewhere another window, and stays quiet when no topic changed", () => {
    const after = run(base, 'user:local', [
      { op: 'patchTopic', id: id('a'), patch: { text: [{ t: 'A2' }] } },
    ]);
    expect(arrivals(base, after, ME)).toBe('Another window changed 1 topic.');
    // Written directly by an agent: where to look it over (ADR-0036).
    const wrote = run(base, 'agent:claude', [
      {
        op: 'write',
        id: `p_${'1'.repeat(26)}` as never,
        changes: [{ kind: 'update', id: id('a'), text: 'X' }],
      },
    ]);
    expect(arrivals(base, wrote, ME)).toBe(
      'Claude changed 1 topic. Suggestions, or Alt+S, to review or undo it.',
    );
    // A proposal only: the suggestions pane says that.
    const proposed = run(base, 'agent:claude', [
      {
        op: 'propose',
        id: `p_${'1'.repeat(26)}` as never,
        changes: [{ kind: 'update', id: id('a'), text: 'X' }],
      },
    ]);
    expect(arrivals(base, proposed, ME)).toBeUndefined();
    // Re-projected, the same topics are new objects: still nothing.
    expect(
      arrivals(base, JSON.parse(JSON.stringify(base)) as MaporaDocument, ME),
    ).toBeUndefined();
  });
});
