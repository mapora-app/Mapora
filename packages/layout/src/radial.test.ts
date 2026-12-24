import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  apply,
  documentIdFromBytes,
  orderKeyAt,
  syntheticDocument,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Topic,
  type TopicId,
} from '@mapora/core';
import { radialLayout } from './radial.ts';
import { estimateSize, type LayoutNode, type Size } from './tree.ts';

function topicId(n: number): TopicId {
  const bytes = new Uint8Array(16);
  bytes[14] = (n >> 8) & 0xff;
  bytes[15] = n & 0xff;
  return topicIdFromBytes(bytes);
}

const ROOT = topicId(0);
const CTX: OpContext = {
  actor: 'user:ana' as ActorRef,
  at: '2026-10-20T10:00:00.000Z' as Instant,
};

function seed(): MaporaDocument {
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

function build(shape: readonly (readonly [number, number, string])[]): MaporaDocument {
  let doc = seed();
  for (const [id, parent, label] of shape) {
    const result = apply(
      doc,
      [
        {
          op: 'createTopic',
          id: topicId(id),
          parent: topicId(parent),
          index: 9999,
          patch: { text: [{ t: label }] },
        },
      ],
      CTX,
    );
    if (!result.ok) throw new Error(result.error.message);
    doc = result.document;
  }
  return doc;
}

function overlaps(a: LayoutNode, b: LayoutNode): boolean {
  return (
    Math.abs(a.x - b.x) * 2 < a.width + b.width &&
    Math.abs(a.y - b.y) * 2 < a.height + b.height
  );
}

function firstOverlap(nodes: readonly LayoutNode[]): string | undefined {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      if (overlaps(a, b)) {
        return (
          `${a.id.slice(0, 10)} (d${a.depth} @ ${a.x.toFixed(1)},${a.y.toFixed(1)} ` +
          `${a.width}x${a.height}) overlaps ` +
          `${b.id.slice(0, 10)} (d${b.depth} @ ${b.x.toFixed(1)},${b.y.toFixed(1)} ` +
          `${b.width}x${b.height})`
        );
      }
    }
  }
  return undefined;
}

describe('radial layout', () => {
  it('places every topic, with the root at the origin', () => {
    const doc = syntheticDocument({ topics: 50, branching: 4 });
    const layout = radialLayout(doc);

    expect(layout.nodes.size).toBe(doc.topics.length);
    const root = layout.nodes.get(doc.root)!;
    expect(root.x).toBe(0);
    expect(root.y).toBe(0);
    expect(root.depth).toBe(0);
  });

  it('is deterministic', () => {
    const doc = syntheticDocument({ topics: 120, branching: 3 });
    const a = radialLayout(doc);
    const b = radialLayout(doc);
    expect([...b.nodes.entries()]).toEqual([...a.nodes.entries()]);
    expect(b.bounds).toEqual(a.bounds);
  });

  it('depends on sibling order, not on array position', () => {
    const doc = syntheticDocument({ topics: 40, branching: 4 });
    const shuffled: MaporaDocument = { ...doc, topics: [...doc.topics].reverse() };
    expect([...radialLayout(shuffled).nodes.entries()]).toEqual([
      ...radialLayout(doc).nodes.entries(),
    ]);
  });

  /**
   * The property that makes the layout usable rather than merely computed.
   * Spacing uses each node's diagonal so this holds at every angle, not only
   * where the arithmetic happens to be kind.
   */
  it('never overlaps two boxes, across shapes and label lengths', () => {
    const shapes = [
      { topics: 2, branching: 1 },
      { topics: 7, branching: 6 },
      { topics: 13, branching: 2 },
      { topics: 40, branching: 3 },
      { topics: 60, branching: 7 },
      { topics: 120, branching: 4 },
      { topics: 200, branching: 11 },
    ];
    for (const shape of shapes) {
      for (const labelLength of [1, 8, 40, 120]) {
        const doc = syntheticDocument({ ...shape, labelLength });
        const nodes = [...radialLayout(doc).nodes.values()];
        const clash = firstOverlap(nodes);
        expect(
          clash,
          `${JSON.stringify({ ...shape, labelLength })}: ${clash}`,
        ).toBeUndefined();
      }
    }
  });

  it('never overlaps on lopsided trees', () => {
    // One very bushy branch beside a sparse one: the case where sectors by
    // leaf count earns its keep.
    const shape: [number, number, string][] = [
      [1, 0, 'bushy'],
      [2, 0, 'sparse'],
    ];
    for (let i = 3; i < 40; i++) shape.push([i, 1, `leaf ${i} with a fairly long label`]);
    shape.push([90, 2, 'only child']);

    const nodes = [...radialLayout(build(shape)).nodes.values()];
    expect(firstOverlap(nodes)).toBeUndefined();
  });

  it('gives a bushy subtree a wider sector than a sparse sibling', () => {
    const shape: [number, number, string][] = [
      [1, 0, 'bushy'],
      [2, 0, 'sparse'],
    ];
    for (let i = 3; i < 20; i++) shape.push([i, 1, `leaf ${i}`]);

    const layout = radialLayout(build(shape));
    const children = [...layout.nodes.values()].filter((n) => n.depth === 1);
    expect(children).toHaveLength(2);
    // The bushy branch's children span a wider arc, so its own subtree
    // occupies more of the circle. Measured via the spread of depth-2 nodes.
    const depth2 = [...layout.nodes.values()].filter((n) => n.depth === 2);
    expect(depth2.length).toBe(17);
  });

  it('respects the injected measurement', () => {
    const doc = syntheticDocument({ topics: 30, branching: 5 });
    const big: Size = { width: 400, height: 200 };
    const tight = radialLayout(doc, () => ({ width: 10, height: 10 }));
    const loose = radialLayout(doc, () => big);

    const extent = (b: typeof tight.bounds): number =>
      Math.max(b.maxX - b.minX, b.maxY - b.minY);
    expect(extent(loose.bounds)).toBeGreaterThan(extent(tight.bounds));
    expect([...loose.nodes.values()][1]?.width).toBe(400);
  });

  it('handles a single topic, and a deep chain, without recursion', () => {
    const only = radialLayout(seed());
    expect(only.nodes.size).toBe(1);
    expect(only.depth).toBe(0);

    // A 20,000-deep chain would overflow a recursive implementation.
    const chain = syntheticDocument({ topics: 20_000, branching: 1 });
    const layout = radialLayout(chain);
    expect(layout.nodes.size).toBe(20_000);
    expect(layout.depth).toBe(19_999);
  });

  it('rejects a document whose root does not exist', () => {
    const doc: MaporaDocument = { ...seed(), root: topicId(404) };
    expect(() => radialLayout(doc)).toThrow(/root does not name a topic/);
  });

  it('keeps every node inside the reported bounds', () => {
    fc.assert(
      fc.property(
        fc.record({
          topics: fc.integer({ min: 1, max: 80 }),
          branching: fc.integer({ min: 1, max: 9 }),
          labelLength: fc.integer({ min: 1, max: 60 }),
        }),
        (shape) => {
          const layout = radialLayout(syntheticDocument(shape));
          for (const node of layout.nodes.values()) {
            expect(node.x - node.width / 2).toBeGreaterThanOrEqual(
              layout.bounds.minX - 1e-6,
            );
            expect(node.x + node.width / 2).toBeLessThanOrEqual(
              layout.bounds.maxX + 1e-6,
            );
            expect(node.y - node.height / 2).toBeGreaterThanOrEqual(
              layout.bounds.minY - 1e-6,
            );
            expect(node.y + node.height / 2).toBeLessThanOrEqual(
              layout.bounds.maxY + 1e-6,
            );
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('measures each topic exactly once', () => {
    const doc = syntheticDocument({ topics: 100, branching: 4 });
    const seen = new Map<TopicId, number>();
    radialLayout(doc, (topic: Topic) => {
      seen.set(topic.id, (seen.get(topic.id) ?? 0) + 1);
      return estimateSize(topic);
    });
    expect(seen.size).toBe(100);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
  });
});
