/**
 * Tree-down and outline.
 *
 * Both are views, not different kinds of document, so the properties that
 * matter are the same ones every engine owes: deterministic, no overlap,
 * everything inside the reported bounds, no recursion on a deep chain.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { syntheticDocument, type MaporaDocument, type TopicId } from '@mapora/core';
import { outlineLayout } from './outline.ts';
import { treeDownLayout } from './tree-down.ts';
import { horizontalLayout } from './horizontal.ts';
import type { Layout, LayoutNode } from './tree.ts';

const engines = {
  'tree-down': treeDownLayout,
  outline: outlineLayout,
} as const;

function nodesOf(layout: Layout): LayoutNode[] {
  return [...layout.nodes.values()];
}

function firstOverlap(nodes: readonly LayoutNode[]): string | undefined {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      if (
        Math.abs(a.x - b.x) * 2 < a.width + b.width &&
        Math.abs(a.y - b.y) * 2 < a.height + b.height
      ) {
        return `${a.id.slice(0, 10)} (d${a.depth}) overlaps ${b.id.slice(0, 10)} (d${b.depth})`;
      }
    }
  }
  return undefined;
}

describe.each(Object.entries(engines))('%s view', (name, engine) => {
  it('places every topic', () => {
    const doc = syntheticDocument({ topics: 80, branching: 4 });
    expect(engine(doc).nodes.size).toBe(doc.topics.length);
  });

  it('is deterministic, and independent of array order', () => {
    const doc = syntheticDocument({ topics: 120, branching: 3 });
    const shuffled: MaporaDocument = { ...doc, topics: [...doc.topics].reverse() };
    expect([...engine(shuffled).nodes.entries()]).toEqual([
      ...engine(doc).nodes.entries(),
    ]);
  });

  it('never overlaps two boxes', () => {
    for (const shape of [
      { topics: 2, branching: 1 },
      { topics: 9, branching: 8 },
      { topics: 60, branching: 3 },
      { topics: 250, branching: 6 },
    ]) {
      for (const labelLength of [1, 20, 90]) {
        const nodes = nodesOf(engine(syntheticDocument({ ...shape, labelLength })));
        const clash = firstOverlap(nodes);
        expect(clash, `${name} ${JSON.stringify(shape)}: ${clash}`).toBeUndefined();
      }
    }
  });

  it('handles one topic, and a deep chain, without recursion', () => {
    expect(engine(syntheticDocument({ topics: 1 })).nodes.size).toBe(1);
    const chain = engine(syntheticDocument({ topics: 20_000, branching: 1 }));
    expect(chain.nodes.size).toBe(20_000);
    expect(chain.depth).toBe(19_999);
  });

  it('keeps every node inside the reported bounds', () => {
    fc.assert(
      fc.property(
        fc.record({
          topics: fc.integer({ min: 1, max: 100 }),
          branching: fc.integer({ min: 1, max: 8 }),
          labelLength: fc.integer({ min: 1, max: 50 }),
        }),
        (shape) => {
          const layout = engine(syntheticDocument(shape));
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
      { numRuns: 150 },
    );
  });
});

describe('tree-down specifics', () => {
  it('puts the root at the top and grows downward', () => {
    const doc = syntheticDocument({ topics: 60, branching: 4 });
    const layout = treeDownLayout(doc);
    const root = layout.nodes.get(doc.root)!;
    expect(root.x).toBe(0);
    expect(root.y).toBe(0);
    for (const node of nodesOf(layout)) {
      if (node.depth > 0) expect(node.y).toBeGreaterThan(0);
    }
  });

  it('gives each depth its own row band', () => {
    const layout = treeDownLayout(syntheticDocument({ topics: 100, branching: 4 }));
    const byDepth = new Map<number, LayoutNode[]>();
    for (const node of nodesOf(layout)) {
      byDepth.set(node.depth, [...(byDepth.get(node.depth) ?? []), node]);
    }
    const depths = [...byDepth.keys()].sort((a, b) => a - b);
    for (let i = 1; i < depths.length; i++) {
      const above = byDepth.get(depths[i - 1]!)!;
      const below = byDepth.get(depths[i]!)!;
      const lowestAbove = Math.max(...above.map((n) => n.y + n.height / 2));
      const highestBelow = Math.min(...below.map((n) => n.y - n.height / 2));
      expect(highestBelow).toBeGreaterThanOrEqual(lowestAbove);
    }
  });

  it('is left/right transposed: wide where that one is tall', () => {
    const doc = syntheticDocument({ topics: 500, branching: 6 });
    const down = treeDownLayout(doc);
    const across = horizontalLayout(doc);
    expect(down.bounds.maxX - down.bounds.minX).toBeGreaterThan(
      across.bounds.maxX - across.bounds.minX,
    );
    expect(down.bounds.maxY - down.bounds.minY).toBeLessThan(
      across.bounds.maxY - across.bounds.minY,
    );
  });
});

describe('outline specifics', () => {
  /**
   * The property that makes it an outline rather than a list of levels.
   * Breadth-first order would give every depth-1 heading, then every depth-2
   * heading, which is not an outline at all.
   */
  it('reads in pre-order: a topic, then its whole subtree', () => {
    // Branching 2 over three levels is enough: pre-order must visit a child's
    // children before that child's sibling, which breadth-first never does.
    const doc = syntheticDocument({ topics: 7, branching: 2 });
    const layout = outlineLayout(doc);
    const order = nodesOf(layout)
      .sort((a, b) => a.y - b.y)
      .map((n) => n.id);

    const byId = new Map(doc.topics.map((t) => [t.id, t]));
    const positionOf = new Map(order.map((id, i) => [id, i]));

    // Every topic appears after its parent, and a subtree is contiguous.
    for (const topic of doc.topics) {
      if (topic.parent === null) continue;
      expect(positionOf.get(topic.id)!).toBeGreaterThan(positionOf.get(topic.parent)!);
    }
    // Contiguity: the span from a topic to its last descendant contains only
    // its own descendants.
    const descendantsOf = (id: TopicId): Set<TopicId> => {
      const out = new Set<TopicId>();
      const stack = [id];
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const t of doc.topics) {
          if (t.parent === current) {
            out.add(t.id);
            stack.push(t.id);
          }
        }
      }
      return out;
    };
    for (const topic of doc.topics) {
      const kids = descendantsOf(topic.id);
      if (kids.size === 0) continue;
      const start = positionOf.get(topic.id)!;
      const end = Math.max(...[...kids].map((k) => positionOf.get(k)!));
      for (let i = start + 1; i <= end; i++) {
        expect(kids.has(order[i]!)).toBe(true);
      }
      expect(byId.has(order[start]!)).toBe(true);
    }
  });

  it('indents by depth', () => {
    const layout = outlineLayout(
      syntheticDocument({ topics: 40, branching: 3 }),
      undefined,
      {
        indent: 30,
      },
    );
    for (const node of nodesOf(layout)) {
      expect(node.x - node.width / 2).toBeCloseTo(30 * node.depth, 6);
    }
  });

  it('stacks rows without gaps in the ordering', () => {
    const layout = outlineLayout(syntheticDocument({ topics: 50, branching: 4 }));
    const ys = nodesOf(layout)
      .map((n) => n.y)
      .sort((a, b) => a - b);
    expect(new Set(ys).size).toBe(ys.length);
  });
});
