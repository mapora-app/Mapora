import { describe, expect, it } from 'vitest';
import type {
  ActorRef,
  MaporaDocument,
  FractionalIndex,
  Instant,
  RelationId,
  TopicId,
} from '@mapora/schema';
import { apply, type OpContext, type Operation } from './operations.ts';
import { findViolations } from './invariants.ts';
import { parseDocument, serialiseDocument } from './serialise.ts';
import {
  documentIdFromBytes,
  relationIdFromBytes,
  topicIdFromBytes,
} from './identity.ts';
import { orderKeyAt } from './order.ts';

/** Deterministic id minting: core is pure, so ids arrive as parameters. */
function topicId(n: number): TopicId {
  const bytes = new Uint8Array(16);
  bytes[14] = (n >> 8) & 0xff;
  bytes[15] = n & 0xff;
  return topicIdFromBytes(bytes);
}

function relationId(n: number): RelationId {
  const bytes = new Uint8Array(16);
  bytes[13] = n & 0xff;
  return relationIdFromBytes(bytes);
}

const ROOT = topicId(0);

function ctxFor(
  actor: string,
  at = '2026-10-20T10:00:00.000Z',
  session?: string,
): OpContext {
  return {
    actor: actor as ActorRef,
    at: at as Instant,
    ...(session !== undefined ? { session } : {}),
  };
}

const ANA = ctxFor('user:ana');
const AGENT = ctxFor('agent:planner', '2026-10-20T11:00:00.000Z', 'sess-1');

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

function create(id: number, parent: TopicId, index = 0, text = `t${id}`): Operation {
  return {
    op: 'createTopic',
    id: topicId(id),
    parent,
    index,
    patch: { text: [{ t: text }] },
  };
}

/** A root with three children, in order 1, 2, 3. */
function threeChildren(): MaporaDocument {
  let doc = emptyDoc();
  for (const [i, n] of [1, 2, 3].entries()) {
    doc = must(apply(doc, [create(n, ROOT, i)], ANA));
  }
  return doc;
}

function childIdsInOrder(doc: MaporaDocument, parent: TopicId): string[] {
  return doc.topics
    .filter((t) => t.parent === parent)
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map((t) => t.text[0]?.t ?? '');
}

describe('createTopic', () => {
  it('places a child and stamps provenance from the context', () => {
    const doc = must(apply(emptyDoc(), [create(1, ROOT)], ANA));
    const child = doc.topics.find((t) => t.id === topicId(1));
    expect(child?.parent).toBe(ROOT);
    expect(child?.provenance?.createdBy).toBe('user:ana');
    expect(child?.provenance?.changedAt).toBe('2026-10-20T10:00:00.000Z');
    expect(findViolations(doc)).toEqual([]);
  });

  it('keeps sibling order dense and positional at any insert index', () => {
    const doc = threeChildren();
    expect(childIdsInOrder(doc, ROOT)).toEqual(['t1', 't2', 't3']);

    const inserted = must(apply(doc, [create(9, ROOT, 1, 'wedge')], ANA));
    expect(childIdsInOrder(inserted, ROOT)).toEqual(['t1', 'wedge', 't2', 't3']);
    const orders = inserted.topics
      .filter((t) => t.parent === ROOT)
      .map((t) => t.order)
      .sort();
    expect(orders).toEqual([orderKeyAt(0), orderKeyAt(1), orderKeyAt(2), orderKeyAt(3)]);
  });

  it('clamps an out-of-range index rather than failing', () => {
    const doc = must(apply(threeChildren(), [create(9, ROOT, 99, 'last')], ANA));
    expect(childIdsInOrder(doc, ROOT)).toEqual(['t1', 't2', 't3', 'last']);
  });

  it('rejects a duplicate id and an unknown parent', () => {
    const doc = threeChildren();
    expect(apply(doc, [create(1, ROOT)], ANA)).toMatchObject({
      ok: false,
      error: { code: 'duplicate-id' },
    });
    expect(apply(doc, [create(9, topicId(404))], ANA)).toMatchObject({
      ok: false,
      error: { code: 'unknown-topic' },
    });
  });
});

describe('moveTopic', () => {
  it('reparents and renumbers both parents', () => {
    const doc = threeChildren();
    const moved = must(
      apply(
        doc,
        [{ op: 'moveTopic', id: topicId(3), parent: topicId(1), index: 0 }],
        ANA,
      ),
    );
    expect(childIdsInOrder(moved, ROOT)).toEqual(['t1', 't2']);
    expect(childIdsInOrder(moved, topicId(1))).toEqual(['t3']);
    expect(findViolations(moved)).toEqual([]);
  });

  it('refuses to make a topic its own ancestor', () => {
    let doc = threeChildren();
    doc = must(apply(doc, [create(4, topicId(1))], ANA));
    const result = apply(
      doc,
      [{ op: 'moveTopic', id: topicId(1), parent: topicId(4), index: 0 }],
      ANA,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'cycle' } });
  });

  it('refuses to move or delete the root', () => {
    const doc = threeChildren();
    expect(
      apply(doc, [{ op: 'moveTopic', id: ROOT, parent: topicId(1), index: 0 }], ANA),
    ).toMatchObject({ ok: false, error: { code: 'root-immutable' } });
    expect(apply(doc, [{ op: 'deleteSubtree', id: ROOT }], ANA)).toMatchObject({
      ok: false,
      error: { code: 'root-immutable' },
    });
  });
});

describe('patchTopic', () => {
  it('sets fields, and clears them when given undefined', () => {
    let doc = must(apply(emptyDoc(), [create(1, ROOT)], ANA));
    doc = must(
      apply(
        doc,
        [{ op: 'patchTopic', id: topicId(1), patch: { type: 'task', collapsed: true } }],
        ANA,
      ),
    );
    expect(doc.topics.find((t) => t.id === topicId(1))?.type).toBe('task');

    doc = must(
      apply(doc, [{ op: 'patchTopic', id: topicId(1), patch: { task: undefined } }], ANA),
    );
    expect(doc.topics.find((t) => t.id === topicId(1))?.task).toBeUndefined();
  });

  /**
   * ADR-0012 rule 5: provenance comes from the caller's identity, never from
   * the payload. TypeScript cannot enforce this across a wire, so the patch
   * keys are allowlisted at runtime.
   */
  it('ignores a payload trying to forge provenance or structure', () => {
    const doc = must(apply(emptyDoc(), [create(1, ROOT)], ANA));
    const forged = {
      op: 'patchTopic',
      id: topicId(1),
      patch: {
        text: [{ t: 'legit' }],
        provenance: {
          createdBy: 'user:someone-else',
          createdAt: '1999-01-01T00:00:00.000Z',
          changedBy: 'user:someone-else',
          changedAt: '1999-01-01T00:00:00.000Z',
        },
        parent: ROOT,
        id: topicId(999),
      },
    } as unknown as Operation;

    const patched = must(apply(doc, [forged], AGENT));
    const topic = patched.topics.find((t) => t.id === topicId(1));
    expect(topic?.text[0]?.t).toBe('legit');
    expect(topic?.provenance?.createdBy).toBe('user:ana');
    expect(topic?.provenance?.changedBy).toBe('agent:planner');
    expect(patched.topics.some((t) => t.id === topicId(999))).toBe(false);
  });

  it('rejects a patch that would violate an invariant', () => {
    const doc = must(apply(emptyDoc(), [create(1, ROOT)], ANA));
    const result = apply(
      doc,
      [{ op: 'patchTopic', id: topicId(1), patch: { task: { progress: 150 } } }],
      ANA,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'invariant' } });
  });
});

describe('deleteSubtree', () => {
  it('removes descendants, dangling relations and blockedBy references', () => {
    let doc = threeChildren();
    doc = must(apply(doc, [create(4, topicId(1))], ANA));
    doc = must(
      apply(
        doc,
        [
          {
            op: 'addRelation',
            relation: {
              id: relationId(1),
              from: topicId(2),
              to: topicId(4),
              label: 'depends-on',
            },
          },
          {
            op: 'patchTopic',
            id: topicId(2),
            patch: { task: { blockedBy: [topicId(4)] } },
          },
        ],
        ANA,
      ),
    );

    const after = must(apply(doc, [{ op: 'deleteSubtree', id: topicId(1) }], ANA));
    expect(after.topics.map((t) => t.id)).not.toContain(topicId(1));
    expect(after.topics.map((t) => t.id)).not.toContain(topicId(4));
    expect(after.relations).toEqual([]);
    expect(after.topics.find((t) => t.id === topicId(2))?.task?.blockedBy).toEqual([]);
    expect(findViolations(after)).toEqual([]);
  });
});

describe('atomicity', () => {
  it('applies every operation or none', () => {
    const doc = threeChildren();
    const before = JSON.stringify(doc);
    const result = apply(
      doc,
      [
        create(9, ROOT),
        create(10, ROOT),
        // Fails: parent does not exist. The two above must not survive.
        create(11, topicId(404)),
      ],
      ANA,
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('relations', () => {
  it('requires both endpoints to exist', () => {
    const doc = threeChildren();
    const result = apply(
      doc,
      [
        {
          op: 'addRelation',
          relation: {
            id: relationId(1),
            from: topicId(1),
            to: topicId(404),
            label: 'blocks',
          },
        },
      ],
      ANA,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'unknown-topic' } });
  });

  it('rejects an unlabelled relation', () => {
    const doc = threeChildren();
    const result = apply(
      doc,
      [
        {
          op: 'addRelation',
          relation: { id: relationId(1), from: topicId(1), to: topicId(2), label: '' },
        },
      ],
      ANA,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'invariant' } });
  });
});

describe('invariant checker', () => {
  it('catches a cycle, a second root, and a dangling reference', () => {
    const doc = threeChildren();

    const cyclic: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1)
          ? { ...t, parent: topicId(2) }
          : t.id === topicId(2)
            ? { ...t, parent: topicId(1) }
            : t,
      ),
    };
    expect(findViolations(cyclic).some((v) => v.invariant === 'acyclic')).toBe(true);

    const twoRoots: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) => (t.id === topicId(1) ? { ...t, parent: null } : t)),
    };
    expect(findViolations(twoRoots).some((v) => v.invariant === 'single-root')).toBe(
      true,
    );

    const dangling: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1) ? { ...t, parent: topicId(404) } : t,
      ),
    };
    expect(
      findViolations(dangling).some((v) => v.invariant === 'references-resolve'),
    ).toBe(true);
  });

  /**
   * Reserved in v0 and executed by nothing, but still validated - a document
   * can arrive carrying one from an import or a hand edit. See ADR-0015.
   */
  it('validates transclusion even though nothing executes it', () => {
    const doc = threeChildren();

    const dangling: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1) ? { ...t, transclude: { target: topicId(404) } } : t,
      ),
    };
    expect(
      findViolations(dangling).some((v) => v.invariant === 'references-resolve'),
    ).toBe(true);

    const itself: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1) ? { ...t, transclude: { target: topicId(1) } } : t,
      ),
    };
    expect(findViolations(itself).some((v) => v.invariant === 'references-resolve')).toBe(
      true,
    );

    const fine: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1) ? { ...t, transclude: { target: topicId(2), depth: 2 } } : t,
      ),
    };
    expect(findViolations(fine)).toEqual([]);
  });

  it('serialises a transclusion in its declared key position', () => {
    const doc = threeChildren();
    const withRef: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1) ? { ...t, transclude: { target: topicId(2) } } : t,
      ),
    };
    const bytes = serialiseDocument(withRef);
    expect(bytes).toContain('"transclude"');
    // Still deterministic, and still a valid document.
    expect(serialiseDocument(parseDocument(bytes))).toBe(bytes);
    expect(findViolations(parseDocument(bytes))).toEqual([]);
  });

  it('catches duplicate sibling order keys', () => {
    const doc = threeChildren();
    const clashing: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.parent === ROOT ? { ...t, order: orderKeyAt(0) as FractionalIndex } : t,
      ),
    };
    expect(
      findViolations(clashing).some((v) => v.invariant === 'sibling-order-unique'),
    ).toBe(true);
  });

  it('catches a due date before its start, and self-blocking', () => {
    const doc = threeChildren();
    const backwards: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1)
          ? { ...t, task: { start: '2026-05-05', due: '2026-05-01' } as never }
          : t,
      ),
    };
    expect(findViolations(backwards).some((v) => v.invariant === 'task-ranges')).toBe(
      true,
    );

    const selfBlocked: MaporaDocument = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === topicId(1) ? { ...t, task: { blockedBy: [topicId(1)] } } : t,
      ),
    };
    expect(findViolations(selfBlocked).some((v) => v.invariant === 'task-ranges')).toBe(
      true,
    );
  });
});
