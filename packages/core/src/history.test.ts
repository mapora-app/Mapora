import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ActorRef, MaporaDocument, Instant, Topic, TopicId } from '@mapora/schema';
import { apply, type OpContext, type Operation } from './operations.ts';
import {
  emptyHistory,
  record,
  redoDepth,
  redoLast,
  undoDepth,
  undoLast,
  undoSession,
  type History,
} from './history.ts';
import {
  documentIdFromBytes,
  relationIdFromBytes,
  topicIdFromBytes,
} from './identity.ts';
import { orderKeyAt } from './order.ts';

function topicId(n: number): TopicId {
  const bytes = new Uint8Array(16);
  bytes[14] = (n >> 8) & 0xff;
  bytes[15] = n & 0xff;
  return topicIdFromBytes(bytes);
}

const ROOT = topicId(0);

function ctxFor(actor: string, at: string, session?: string): OpContext {
  return {
    actor: actor as ActorRef,
    at: at as Instant,
    ...(session !== undefined ? { session } : {}),
  };
}

const ANA = ctxFor('user:ana', '2026-10-20T10:00:00.000Z');
const OTHER = ctxFor('user:someone-else', '2026-10-20T10:30:00.000Z');
const AGENT = ctxFor('agent:planner', '2026-10-20T11:00:00.000Z', 'sess-1');
const UNDOER = ctxFor('user:ana', '2026-10-20T12:00:00.000Z');

function emptyDoc(): MaporaDocument {
  return {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(new Uint8Array(16)),
    root: ROOT,
    topics: [
      {
        id: ROOT,
        parent: null,
        order: orderKeyAt(0),
        text: [{ t: 'Root' }],
        type: 'topic',
      },
    ],
    relations: [],
  };
}

function must(result: ReturnType<typeof apply>): MaporaDocument {
  if (!result.ok)
    throw new Error(`apply failed: ${result.error.code} ${result.error.message}`);
  return result.document;
}

/**
 * Provenance is deliberately excluded from the identity property: an undo is a
 * real forward change by a real actor at a real time, so the document should say
 * so rather than pretend nothing happened. See docs/04.
 */
function withoutProvenance(doc: MaporaDocument): unknown {
  const strip = <T extends { provenance?: unknown }>(x: T): Omit<T, 'provenance'> => {
    const { provenance: _drop, ...rest } = x;
    return rest;
  };
  return {
    root: doc.root,
    topics: [...doc.topics].sort((a, b) => (a.id < b.id ? -1 : 1)).map(strip),
    relations: [...(doc.relations ?? [])]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(strip),
  };
}

function create(id: number, parent: TopicId, index = 0): Operation {
  return {
    op: 'createTopic',
    id: topicId(id),
    parent,
    index,
    patch: { text: [{ t: `t${id}` }] },
  };
}

describe('undo', () => {
  it('reverses a create', () => {
    const start = emptyDoc();
    const result = apply(start, [create(1, ROOT)], ANA);
    if (!result.ok) throw new Error('setup');
    const history = record(emptyHistory, [create(1, ROOT)], result.inverse, ANA);

    const undone = undoLast(result.document, history, 'user:ana' as ActorRef, UNDOER);
    if (!undone.ok) throw new Error(undone.error.message);
    expect(withoutProvenance(undone.document)).toEqual(withoutProvenance(start));
  });

  it('is recorded, so an undo is itself part of the history', () => {
    const result = apply(emptyDoc(), [create(1, ROOT)], ANA);
    if (!result.ok) throw new Error('setup');
    const history = record(emptyHistory, [create(1, ROOT)], result.inverse, ANA);
    const undone = undoLast(result.document, history, 'user:ana' as ActorRef, UNDOER);
    if (!undone.ok) throw new Error('undo');

    expect(undone.history.entries).toHaveLength(2);
    expect(undone.history.entries[0]?.undone).toBe(true);
    // Recorded, and says what it is - but it is not itself outstanding work.
    // This was 1, which is what let a second Ctrl+Z undo the first.
    expect(undone.history.entries[1]).toMatchObject({ kind: 'undo', reverts: 1 });
    expect(undoDepth(undone.history, 'user:ana' as ActorRef)).toBe(0);
  });

  it('reports when there is nothing of this actor to undo', () => {
    const result = undoLast(emptyDoc(), emptyHistory, 'user:ana' as ActorRef, UNDOER);
    expect(result.ok).toBe(false);
  });

  /**
   * docs/04: "Undo of a move whose target has since been deleted is defined,
   * not undefined: the topic lands at its nearest surviving ancestor and the
   * user is told."
   */
  it('rebases onto the nearest surviving ancestor when the old parent is gone', () => {
    let doc = emptyDoc();
    doc = must(apply(doc, [create(1, ROOT)], ANA));
    doc = must(apply(doc, [create(2, topicId(1))], ANA));
    doc = must(apply(doc, [create(3, topicId(2))], ANA));

    // Move t3 out from under t2, remembering how to undo it...
    const moved = apply(
      doc,
      [{ op: 'moveTopic', id: topicId(3), parent: ROOT, index: 0 }],
      ANA,
    );
    if (!moved.ok) throw new Error('move');
    const history = record(emptyHistory, [], moved.inverse, ANA);

    // ...then delete t2, so the undo's destination no longer exists.
    const pruned = must(
      apply(moved.document, [{ op: 'deleteSubtree', id: topicId(2) }], ANA),
    );

    const undone = undoLast(pruned, history, 'user:ana' as ActorRef, UNDOER);
    if (!undone.ok) throw new Error(undone.error.message);

    const t3 = undone.document.topics.find((t) => t.id === topicId(3));
    expect(t3?.parent).toBe(topicId(1)); // nearest surviving ancestor
    expect(undone.adjustments.map((a) => a.kind)).toContain('reparented');
    expect(undone.adjustments[0]?.detail).toMatch(/no longer exists/);
  });

  /**
   * Added because a deliberate break - a move inverse that forgets its original
   * index - slipped past the property test below: the generator rarely produced
   * a mid-position move in a multi-child parent. Deterministic coverage for
   * something that matters beats generator luck.
   */
  it('restores a mid-position sibling to its exact position', () => {
    let doc = emptyDoc();
    for (const [i, n] of [1, 2, 3, 4].entries()) {
      doc = must(apply(doc, [create(n, ROOT, i)], ANA));
    }
    doc = must(apply(doc, [create(5, topicId(1))], ANA));

    const order = (d: MaporaDocument, parent: TopicId): TopicId[] =>
      d.topics
        .filter((t) => t.parent === parent)
        .sort((a, b) => (a.order < b.order ? -1 : 1))
        .map((t) => t.id);

    expect(order(doc, ROOT)).toEqual([topicId(1), topicId(2), topicId(3), topicId(4)]);

    // Move the THIRD child away, then put it back by undo.
    const moved = apply(
      doc,
      [{ op: 'moveTopic', id: topicId(3), parent: topicId(1), index: 0 }],
      ANA,
    );
    if (!moved.ok) throw new Error('move');
    const history = record(emptyHistory, [], moved.inverse, ANA);

    const undone = undoLast(moved.document, history, 'user:ana' as ActorRef, UNDOER);
    if (!undone.ok) throw new Error(undone.error.message);

    expect(order(undone.document, ROOT)).toEqual([
      topicId(1),
      topicId(2),
      topicId(3),
      topicId(4),
    ]);
  });

  /**
   * Also added after a deliberate break survived: the generator never set
   * `task.blockedBy`, so the delete inverse's restore path was untested.
   */
  it('restores blockedBy references and relations that a delete stripped', () => {
    let doc = emptyDoc();
    doc = must(apply(doc, [create(1, ROOT), create(2, ROOT, 1)], ANA));
    doc = must(
      apply(
        doc,
        [
          {
            op: 'patchTopic',
            id: topicId(1),
            patch: { task: { blockedBy: [topicId(2)] } },
          },
          {
            op: 'addRelation',
            relation: {
              id: relationIdFromBytes(new Uint8Array(16)),
              from: topicId(1),
              to: topicId(2),
              label: 'depends-on',
            },
          },
        ],
        ANA,
      ),
    );

    const deleted = apply(doc, [{ op: 'deleteSubtree', id: topicId(2) }], ANA);
    if (!deleted.ok) throw new Error('delete');
    expect(
      deleted.document.topics.find((t) => t.id === topicId(1))?.task?.blockedBy,
    ).toEqual([]);
    expect(deleted.document.relations).toEqual([]);

    const history = record(emptyHistory, [], deleted.inverse, ANA);
    const undone = undoLast(deleted.document, history, 'user:ana' as ActorRef, UNDOER);
    if (!undone.ok) throw new Error(undone.error.message);

    expect(
      undone.document.topics.find((t) => t.id === topicId(1))?.task?.blockedBy,
    ).toEqual([topicId(2)]);
    expect(undone.document.relations).toHaveLength(1);
    expect(withoutProvenance(undone.document)).toEqual(withoutProvenance(doc));
  });

  it('does not clobber a field someone else changed since', () => {
    let doc = must(apply(emptyDoc(), [create(1, ROOT)], ANA));

    // Ana edits the text...
    const mine = apply(
      doc,
      [{ op: 'patchTopic', id: topicId(1), patch: { text: [{ t: 'mine' }] } }],
      ANA,
    );
    if (!mine.ok) throw new Error('patch');
    const history = record(emptyHistory, [], mine.inverse, ANA);
    doc = mine.document;

    // ...then somebody else edits the same topic.
    doc = must(
      apply(
        doc,
        [{ op: 'patchTopic', id: topicId(1), patch: { text: [{ t: 'theirs' }] } }],
        OTHER,
      ),
    );

    const undone = undoLast(doc, history, 'user:ana' as ActorRef, UNDOER);
    if (!undone.ok) throw new Error(undone.error.message);

    expect(undone.document.topics.find((t) => t.id === topicId(1))?.text[0]?.t).toBe(
      'theirs',
    );
    expect(undone.skipped).toHaveLength(1);
    expect(undone.skipped[0]?.reason).toMatch(/last changed by user:someone-else/);
  });
});

describe('undo and redo, through the history', () => {
  const ME = 'user:ana' as ActorRef;

  /** Rename the root to each label in turn, recording each as an edit. */
  function edits(...labels: string[]): { doc: MaporaDocument; history: History } {
    let doc = emptyDoc();
    let history = emptyHistory;
    for (const t of labels) {
      const operations: Operation[] = [
        { op: 'patchTopic', id: ROOT, patch: { text: [{ t }] } },
      ];
      const result = apply(doc, operations, ANA);
      if (!result.ok) throw new Error(result.error.message);
      doc = result.document;
      history = record(history, operations, result.inverse, ANA);
    }
    return { doc, history };
  }

  const label = (doc: MaporaDocument): string =>
    doc.topics
      .find((t) => t.id === ROOT)!
      .text.map((r) => r.t)
      .join('');

  /** Press undo (or redo) `times` times; the labels seen after each press. */
  function press(
    which: typeof undoLast,
    state: { doc: MaporaDocument; history: History },
    times: number,
  ): string[] {
    const seen: string[] = [];
    for (let i = 0; i < times; i++) {
      const result = which(state.doc, state.history, ME, UNDOER);
      if (!result.ok) {
        seen.push('(nothing)');
        continue;
      }
      state.doc = result.document;
      state.history = result.history;
      seen.push(label(state.doc));
    }
    return seen;
  }

  // The bug: C -> B -> C -> B. Undo must keep walking back.
  it('steps back through every edit, one per undo', () => {
    const state = edits('A', 'B', 'C');
    const start = label(emptyDoc());
    expect(press(undoLast, state, 4)).toEqual(['B', 'A', start, '(nothing)']);
  });

  it('redoes in the order things were undone, and stops at the present', () => {
    const state = edits('A', 'B', 'C');
    press(undoLast, state, 2);
    expect(redoDepth(state.history, ME)).toBe(2);
    expect(press(redoLast, state, 3)).toEqual(['B', 'C', '(nothing)']);
  });

  it('forgets the undone future once a new edit is made', () => {
    const state = edits('A', 'B', 'C');
    press(undoLast, state, 1);
    const operations: Operation[] = [
      { op: 'patchTopic', id: ROOT, patch: { text: [{ t: 'D' }] } },
    ];
    const result = apply(state.doc, operations, ANA);
    if (!result.ok) throw new Error('edit');
    state.doc = result.document;
    state.history = record(state.history, operations, result.inverse, ANA);

    expect(redoDepth(state.history, ME)).toBe(0);
    expect(press(redoLast, state, 1)).toEqual(['(nothing)']);
    // ...and undo still walks back past it, to before the undone edit.
    expect(press(undoLast, state, 2)).toEqual(['B', 'A']);
  });

  it('undoes a redo, and redoes it again', () => {
    const state = edits('A', 'B');
    press(undoLast, state, 1);
    press(redoLast, state, 1);
    expect(press(undoLast, state, 2)).toEqual(['A', label(emptyDoc())]);
    expect(press(redoLast, state, 2)).toEqual(['A', 'B']);
  });
});

describe('session rollback', () => {
  it('reverts everything an agent session did, in one step', () => {
    const start = emptyDoc();
    let doc = start;
    let history = emptyHistory;

    for (const n of [1, 2, 3]) {
      const result = apply(doc, [create(n, ROOT)], AGENT);
      if (!result.ok) throw new Error('setup');
      doc = result.document;
      history = record(history, [create(n, ROOT)], result.inverse, AGENT);
    }
    expect(doc.topics).toHaveLength(4);

    const rolled = undoSession(doc, history, 'sess-1', UNDOER);
    if (!rolled.ok) throw new Error(rolled.error.message);

    expect(rolled.reverted).toHaveLength(3);
    expect(withoutProvenance(rolled.document)).toEqual(withoutProvenance(start));
  });

  it('leaves work by another actor alone', () => {
    let doc = emptyDoc();
    let history = emptyHistory;

    const human = apply(doc, [create(1, ROOT)], ANA);
    if (!human.ok) throw new Error('setup');
    doc = human.document;
    history = record(history, [], human.inverse, ANA);

    const agent = apply(doc, [create(2, ROOT)], AGENT);
    if (!agent.ok) throw new Error('setup');
    doc = agent.document;
    history = record(history, [], agent.inverse, AGENT);

    const rolled = undoSession(doc, history, 'sess-1', UNDOER);
    if (!rolled.ok) throw new Error(rolled.error.message);

    const ids = rolled.document.topics.map((t) => t.id);
    expect(ids).toContain(topicId(1));
    expect(ids).not.toContain(topicId(2));
  });
});

describe('undo identity (property)', () => {
  type Descriptor = { kind: number; a: number; b: number };

  function ancestors(doc: MaporaDocument, id: TopicId): TopicId[] {
    const byId = new Map(doc.topics.map((t) => [t.id, t]));
    const path: TopicId[] = [];
    let cursor = byId.get(id)?.parent ?? null;
    while (cursor !== null) {
      path.push(cursor);
      cursor = byId.get(cursor)?.parent ?? null;
    }
    return path;
  }

  function interpret(
    doc: MaporaDocument,
    descriptor: Descriptor,
    nextId: number,
  ): Operation | undefined {
    const topics: readonly Topic[] = doc.topics;
    const pick = (n: number): Topic => topics[n % topics.length]!;
    const movable = topics.filter((t) => t.id !== doc.root);

    switch (descriptor.kind % 5) {
      case 0:
        return create(nextId, pick(descriptor.a).id, descriptor.b % 4);
      case 1: {
        if (movable.length === 0) return undefined;
        const target = movable[descriptor.a % movable.length]!;
        const parent = pick(descriptor.b);
        if (parent.id === target.id) return undefined;
        if (ancestors(doc, parent.id).includes(target.id)) return undefined;
        return {
          op: 'moveTopic',
          id: target.id,
          parent: parent.id,
          index: descriptor.b % 3,
        };
      }
      case 2:
        return {
          op: 'patchTopic',
          id: pick(descriptor.a).id,
          patch: { text: [{ t: `edit-${descriptor.b}` }] },
        };
      case 3: {
        if (movable.length === 0) return undefined;
        return { op: 'deleteSubtree', id: movable[descriptor.a % movable.length]!.id };
      }
      default: {
        // blockedBy, so that a delete has cross-references to strip and an undo
        // has them to restore. Without this the generator never reached that
        // path, and a deliberate break survived 500 runs.
        const subject = pick(descriptor.a);
        const blocker = pick(descriptor.b);
        if (blocker.id === subject.id) {
          return {
            op: 'patchTopic',
            id: subject.id,
            patch: { type: descriptor.b % 2 === 0 ? 'task' : 'idea' },
          };
        }
        return {
          op: 'patchTopic',
          id: subject.id,
          patch: {
            type: 'task',
            task: { blockedBy: [blocker.id], progress: descriptor.b % 101 },
          },
        };
      }
    }
  }

  const descriptorArb = fc.record({
    kind: fc.nat(100),
    a: fc.nat(100),
    b: fc.nat(100),
  });

  /**
   * The same property, through the functions the app actually calls. The test
   * below applies the inverses directly, which is why it never noticed that
   * `undoLast` could not step back more than once.
   */
  it('undoLast all the way back restores the document, and redoLast all the way forward restores the edit', () => {
    fc.assert(
      fc.property(
        fc.array(descriptorArb, { minLength: 1, maxLength: 16 }),
        (descriptors) => {
          const start = emptyDoc();
          let doc = start;
          let history = emptyHistory;
          let nextId = 100;
          for (const descriptor of descriptors) {
            const operation = interpret(doc, descriptor, nextId++);
            if (operation === undefined) continue;
            const result = apply(doc, [operation], ANA);
            if (!result.ok) continue;
            doc = result.document;
            history = record(history, [operation], result.inverse, ANA);
          }
          const end = doc;
          const actor = 'user:ana' as ActorRef;
          // Bounded. When an undo could itself be undone, undo never ran out,
          // and an unbounded loop hung the suite rather than failing it - a
          // synchronous loop is past the reach of any test timeout.
          const limit = history.entries.length + 1;

          for (let steps = 0; ; steps++) {
            expect(
              steps,
              'undo never runs out: an undo is being undone',
            ).toBeLessThanOrEqual(limit);
            const result = undoLast(doc, history, actor, UNDOER);
            if (!result.ok) break;
            doc = result.document;
            history = result.history;
          }
          expect(withoutProvenance(doc)).toEqual(withoutProvenance(start));

          for (let steps = 0; ; steps++) {
            expect(steps, 'redo never runs out').toBeLessThanOrEqual(limit);
            const result = redoLast(doc, history, actor, UNDOER);
            if (!result.ok) break;
            doc = result.document;
            history = result.history;
          }
          expect(withoutProvenance(doc)).toEqual(withoutProvenance(end));
        },
      ),
      { numRuns: 300 },
    );
  });

  /**
   * The property the whole undo design rests on: applying a sequence and then
   * undoing it, newest first, restores the document - provenance aside.
   */
  it('undoing a whole sequence restores the document', () => {
    fc.assert(
      fc.property(
        fc.array(descriptorArb, { minLength: 1, maxLength: 24 }),
        (descriptors) => {
          const start = emptyDoc();
          let doc = start;
          const trail: Operation[][] = [];
          let nextId = 100;

          for (const descriptor of descriptors) {
            const operation = interpret(doc, descriptor, nextId++);
            if (operation === undefined) continue;
            const result = apply(doc, [operation], ANA);
            // A rejected operation is fine - it changed nothing, so there is
            // nothing to undo. What must never happen is a partial application.
            if (!result.ok) continue;
            doc = result.document;
            trail.push([...result.inverse]);
          }

          for (const inverse of [...trail].reverse()) {
            const result = apply(doc, inverse, UNDOER);
            if (!result.ok) {
              throw new Error(
                `undo failed: ${result.error.code} ${result.error.message}`,
              );
            }
            doc = result.document;
          }

          expect(withoutProvenance(doc)).toEqual(withoutProvenance(start));
        },
      ),
      { numRuns: 500 },
    );
  });
});
