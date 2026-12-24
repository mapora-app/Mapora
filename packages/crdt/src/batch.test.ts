/**
 * Several topics created in ONE batch - a paste - through the CRDT.
 *
 * Found in the browser: pasting a four-line outline put two siblings in the
 * wrong order in the CRDT while the document had them right, and the map's
 * merge-state indicator said BROKEN. `diffToEffects` creates new topics in id
 * order, which is random, each at its final index - and an index means
 * nothing while the siblings before it do not exist yet.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  apply,
  diffToEffects,
  serialiseDocument,
  syntheticDocument,
  topicIdFromBytes,
  type ActorRef,
  type Instant,
  type MaporaDocument,
  type Operation,
  type TopicId,
} from '@mapora/core';
import { loroFactory } from './loro.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-22T10:00:00.000Z' as Instant };

function idFrom(n: number): TopicId {
  const bytes = new Uint8Array(16);
  bytes[0] = n & 0xff;
  bytes[1] = (n >> 8) & 0xff;
  return topicIdFromBytes(bytes);
}

describe('one change that rearranges the tree', () => {
  /** A chain: root -> a -> b. */
  function chain() {
    const doc = syntheticDocument({ topics: 3, branching: 1 });
    const a = doc.topics.find((t) => t.parent === doc.root)!.id;
    const b = doc.topics.find((t) => t.parent === a)!.id;
    return { doc, a, b };
  }

  function through(doc: MaporaDocument, operations: Operation[]): void {
    let after = doc;
    for (const operation of operations) {
      const result = apply(after, [operation], CTX);
      if (!result.ok) throw new Error(result.error.message);
      after = result.document;
    }
    const crdt = loroFactory.fromDocument('1', doc);
    crdt.applyEffects(diffToEffects(doc, after));
    expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(after));
  }

  // Found by the property test below as "Cycle move": placing a's new parent
  // b first, while b is still inside a, asks the CRDT for a cycle.
  it('lets a topic and the one inside it swap places', () => {
    const { doc, a, b } = chain();
    through(doc, [
      { op: 'moveTopic', id: b, parent: doc.root, index: 0 },
      { op: 'moveTopic', id: a, parent: b, index: 0 },
    ]);
  });

  // Found the same way as "no live topic": deleting a first took b with it.
  it('keeps a topic moved out of a branch the same change deletes', () => {
    const { doc, a, b } = chain();
    through(doc, [
      { op: 'moveTopic', id: b, parent: doc.root, index: 0 },
      { op: 'deleteSubtree', id: a },
    ]);
  });
});

describe('a batch of new topics', () => {
  // Creates, moves and deletes in one diff - the case where new topics sit
  // beside old ones that are still being placed, and where a parent's old
  // children leave as new ones arrive.
  it('holds for any mix of creates, moves and deletes in one change', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom('create', 'create', 'move', 'delete'),
            id: fc.integer({ min: 1, max: 5000 }),
            pick: fc.nat(40),
            under: fc.nat(40),
            at: fc.nat(6),
          }),
          { minLength: 2, maxLength: 14 },
        ),
        (steps) => {
          const base = syntheticDocument({ topics: 9, branching: 3 });
          const crdt = loroFactory.fromDocument('1', base);
          let doc = base;
          for (const step of steps) {
            const ids = doc.topics.map((t) => t.id);
            const parent = ids[step.under % ids.length]!;
            const target = ids[step.pick % ids.length]!;
            const operation: Operation =
              step.kind === 'create'
                ? { op: 'createTopic', id: idFrom(step.id), parent, index: step.at }
                : step.kind === 'move'
                  ? { op: 'moveTopic', id: target, parent, index: step.at }
                  : { op: 'deleteSubtree', id: target };
            // One at a time, skipping any `apply` refuses - a cycle, the root -
            // then ONE diff from where it started to where it ended.
            const result = apply(doc, [operation], CTX);
            if (result.ok) doc = result.document;
          }
          crdt.applyEffects(diffToEffects(base, doc));
          expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(doc));
        },
      ),
      { numRuns: 120 },
    );
  });

  it('lands in the CRDT in the order the document has, whatever their ids', () => {
    const base = syntheticDocument({ topics: 3 });
    const crdt = loroFactory.fromDocument('1', base);
    // Ids DESCENDING down the list, so id order is the reverse of sibling order.
    const ops: Operation[] = [0, 1, 2, 3].map((i) => ({
      op: 'createTopic',
      id: idFrom(200 - i),
      parent: base.root,
      index: 99, // after whatever is there, as a paste appends
      patch: { text: [{ t: `pasted ${i}` }] },
    }));
    ops.push({
      op: 'createTopic',
      id: idFrom(5),
      parent: idFrom(199),
      index: 0,
      patch: { text: [{ t: 'nested' }] },
    });
    const result = apply(base, ops, CTX);
    if (!result.ok) throw new Error(result.error.message);
    crdt.applyEffects(diffToEffects(base, result.document));
    expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(result.document));
  });

  it('holds for any batch of creates at any positions', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 5000 }),
            at: fc.nat(6),
            under: fc.nat(3),
          }),
          { minLength: 2, maxLength: 9 },
        ),
        (creates) => {
          const base = syntheticDocument({ topics: 4 });
          const crdt = loroFactory.fromDocument('1', base);
          const parents = base.topics.map((t) => t.id);
          const seen = new Set<number>();
          const ops: Operation[] = [];
          for (const { id, at, under } of creates) {
            if (seen.has(id)) continue;
            seen.add(id);
            ops.push({
              op: 'createTopic',
              id: idFrom(id),
              parent: parents[under]!,
              index: at,
            });
          }
          const result = apply(base, ops, CTX);
          if (!result.ok) return;
          crdt.applyEffects(diffToEffects(base, result.document));
          expect(serialiseDocument(crdt.project())).toBe(
            serialiseDocument(result.document),
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});
