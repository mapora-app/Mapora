/**
 * The duality invariant, from ADR-0003 and gate 3:
 *
 *     project(crdt_state) === document.json, BYTE FOR BYTE
 *
 * docs/08 claimed this as a gate for some time while nothing enforced it. This
 * is the enforcement. It is the join between the two halves of the design: the
 * operation model decides what a change MEANS, `diffToEffects` turns that into
 * mechanical primitives, and the adapter applies them without understanding
 * them. If the two ever disagree, a saved document and its CRDT state describe
 * different maps, and merging would silently resurrect or lose work.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  apply,
  diffToEffects,
  documentIdFromBytes,
  orderKeyAt,
  serialiseDocument,
  syntheticDocument,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type Topic,
  type TopicId,
} from '@mapora/core';
import {
  MemoryStore,
  openContainer,
  saveContainer,
  type ContainerMeta,
} from '@mapora/persist';
import { loroFactory } from './loro.ts';

function topicId(n: number): TopicId {
  const bytes = new Uint8Array(16);
  bytes[14] = (n >> 8) & 0xff;
  bytes[15] = n & 0xff;
  return topicIdFromBytes(bytes);
}

const ROOT = topicId(0);
const ANA: OpContext = {
  actor: 'user:ana' as ActorRef,
  at: '2026-10-20T10:00:00.000Z' as Instant,
};

function seedDocument(extras: Partial<MaporaDocument> = {}): MaporaDocument {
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
    ...extras,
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

describe('duality: project(crdt) === document.json', () => {
  it('holds for a freshly seeded document', () => {
    const doc = seedDocument();
    const replica = loroFactory.fromDocument('1', doc);
    expect(serialiseDocument(replica.project())).toBe(serialiseDocument(doc));
  });

  /**
   * Regression. `fromDocument` used to seed only the root, which was enough for
   * the tests below - they build everything up through effects - and quietly
   * wrong for any caller holding a real document. The CRDT had one node, the
   * document had forty, and the first effect referencing topic 4 threw.
   *
   * The dev harness found it, which is the argument for having one.
   */
  it('seeds a WHOLE document, not just its root', () => {
    const doc = syntheticDocument({ topics: 40, branching: 6 });
    const replica = loroFactory.fromDocument('1', doc);

    expect(replica.liveTopics()).toHaveLength(40);
    expect(serialiseDocument(replica.project())).toBe(serialiseDocument(doc));

    // And it keeps working: an effect referencing a seeded topic must land.
    const target = doc.topics[4]!.id;
    const next = apply(doc, [create(900, target)], ANA);
    if (!next.ok) throw new Error(next.error.message);
    replica.applyEffects(diffToEffects(doc, next.document));
    expect(serialiseDocument(replica.project())).toBe(serialiseDocument(next.document));
  });

  it('carries document-level fields the operation model cannot change', () => {
    const doc = seedDocument({
      tags: { legal: { label: 'Legal' } },
      legend: { markers: { blocked: { label: 'Blocked' } }, labels: ['Complete'] },
      rules: [{ id: 'r_1', kind: 'derived' }],
      bindingRefs: [{ ref: 'ab_jira', label: 'Jira' }],
      ext: { somethingNewer: 1 },
    });
    const replica = loroFactory.fromDocument('1', doc);
    expect(serialiseDocument(replica.project())).toBe(serialiseDocument(doc));
  });

  it('holds after each operation in a hand-built sequence', () => {
    let doc = seedDocument();
    const replica = loroFactory.fromDocument('1', doc);

    const batches: Operation[][] = [
      [create(1, ROOT), create(2, ROOT, 1), create(3, ROOT, 2)],
      [{ op: 'moveTopic', id: topicId(3), parent: topicId(1), index: 0 }],
      [
        {
          op: 'patchTopic',
          id: topicId(2),
          patch: { type: 'task', task: { progress: 40 } },
        },
      ],
      [create(4, topicId(1), 0)],
      [
        {
          op: 'addRelation',
          relation: {
            id: 'r_00000000000000000000000001' as never,
            from: topicId(2),
            to: topicId(4),
            label: 'depends-on',
          },
        },
      ],
      [{ op: 'deleteSubtree', id: topicId(1) }],
    ];

    for (const [i, operations] of batches.entries()) {
      const result = apply(doc, operations, ANA);
      if (!result.ok) throw new Error(`batch ${i}: ${result.error.message}`);
      const effects = diffToEffects(doc, result.document);
      replica.applyEffects(effects);
      doc = result.document;

      expect(serialiseDocument(replica.project()), `after batch ${i}`).toBe(
        serialiseDocument(doc),
      );
    }
  });

  it('survives a save and reopen through the container', async () => {
    let doc = seedDocument();
    const replica = loroFactory.fromDocument('1', doc);

    const result = apply(doc, [create(1, ROOT), create(2, ROOT, 1)], ANA);
    if (!result.ok) throw new Error('setup');
    replica.applyEffects(diffToEffects(doc, result.document));
    doc = result.document;

    const store = new MemoryStore();
    const meta: ContainerMeta = await saveContainer(store, doc, {
      crdtState: replica.exportSnapshot(),
    });
    expect(meta.generation).toBe(1);

    const opened = await openContainer(store);
    expect(opened.crdtState).toBeDefined();
    const rejoined = loroFactory.join('2', opened.crdtState!);

    // The three must agree: what was saved, what was read back, and what the
    // CRDT state projects to.
    expect(serialiseDocument(opened.document)).toBe(serialiseDocument(doc));
    expect(serialiseDocument(rejoined.project())).toBe(serialiseDocument(doc));
    expect(opened.externallyEdited).toBe(false);
  });
});

describe('duality (property)', () => {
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
        return create(nextId, pick(descriptor.a).id, descriptor.b % 5);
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
          index: descriptor.b % 5,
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
        const subject = pick(descriptor.a);
        const blocker = pick(descriptor.b);
        if (blocker.id === subject.id) {
          return { op: 'patchTopic', id: subject.id, patch: { type: 'idea' } };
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

  const descriptorArb = fc.record({ kind: fc.nat(100), a: fc.nat(100), b: fc.nat(100) });

  it('holds after every operation of a random sequence', () => {
    fc.assert(
      fc.property(
        fc.array(descriptorArb, { minLength: 1, maxLength: 20 }),
        (descriptors) => {
          let doc = seedDocument();
          const replica = loroFactory.fromDocument('1', doc);
          let nextId = 100;

          for (const descriptor of descriptors) {
            const operation = interpret(doc, descriptor, nextId++);
            if (operation === undefined) continue;
            const result = apply(doc, [operation], ANA);
            // A rejected operation changed nothing, so there is nothing to mirror.
            if (!result.ok) continue;

            replica.applyEffects(diffToEffects(doc, result.document));
            doc = result.document;

            const projected = serialiseDocument(replica.project());
            const expected = serialiseDocument(doc);
            if (projected !== expected) {
              throw new Error(
                `duality broken after ${operation.op}\n--- document.json ---\n${expected}\n--- project(crdt) ---\n${projected}`,
              );
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
