import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { syntheticDocument, type MaporaDocument } from '@mapora/core';
import { horizontalLayout } from './horizontal.ts';
import { radialLayout } from './radial.ts';
import type { Layout, LayoutNode } from './tree.ts';

function nodesOf(layout: Layout): LayoutNode[] {
  return [...layout.nodes.values()];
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
          `${a.id.slice(0, 10)} (d${a.depth} ${a.side ?? 'root'} @ ${a.x.toFixed(1)},${a.y.toFixed(1)}) ` +
          `overlaps ${b.id.slice(0, 10)} (d${b.depth} ${b.side ?? 'root'} @ ${b.x.toFixed(1)},${b.y.toFixed(1)})`
        );
      }
    }
  }
  return undefined;
}

const extentOf = (layout: Layout): number =>
  Math.max(
    layout.bounds.maxX - layout.bounds.minX,
    layout.bounds.maxY - layout.bounds.minY,
  );

describe('left/right layout', () => {
  it('places every topic, with the root at the origin', () => {
    const doc = syntheticDocument({ topics: 50, branching: 4 });
    const layout = horizontalLayout(doc);
    expect(layout.nodes.size).toBe(doc.topics.length);
    const root = layout.nodes.get(doc.root)!;
    expect(root.x).toBe(0);
    expect(root.y).toBe(0);
    expect(root.side).toBeUndefined();
  });

  it('is deterministic, and independent of array order', () => {
    const doc = syntheticDocument({ topics: 120, branching: 3 });
    const shuffled: MaporaDocument = { ...doc, topics: [...doc.topics].reverse() };
    expect([...horizontalLayout(shuffled).nodes.entries()]).toEqual([
      ...horizontalLayout(doc).nodes.entries(),
    ]);
  });

  it('never overlaps two boxes, across shapes and label lengths', () => {
    const shapes = [
      { topics: 2, branching: 1 },
      { topics: 7, branching: 6 },
      { topics: 13, branching: 2 },
      { topics: 60, branching: 3 },
      { topics: 200, branching: 7 },
      { topics: 400, branching: 11 },
    ];
    for (const shape of shapes) {
      for (const labelLength of [1, 8, 40, 120]) {
        const nodes = nodesOf(
          horizontalLayout(syntheticDocument({ ...shape, labelLength })),
        );
        const clash = firstOverlap(nodes);
        expect(
          clash,
          `${JSON.stringify({ ...shape, labelLength })}: ${clash}`,
        ).toBeUndefined();
      }
    }
  });

  it('keeps the two sides on their own halves', () => {
    const layout = horizontalLayout(syntheticDocument({ topics: 200, branching: 5 }));
    for (const node of nodesOf(layout)) {
      if (node.side === 'right') expect(node.x).toBeGreaterThan(0);
      if (node.side === 'left') expect(node.x).toBeLessThan(0);
    }
  });

  it('balances the two sides', () => {
    const layout = horizontalLayout(syntheticDocument({ topics: 200, branching: 6 }));
    const nodes = nodesOf(layout);
    const right = nodes.filter((n) => n.side === 'right').length;
    const left = nodes.filter((n) => n.side === 'left').length;

    expect(right).toBeGreaterThan(0);
    expect(left).toBeGreaterThan(0);
    // Balanced by subtree extent, so counts are close but need not be equal.
    expect(Math.abs(right - left) / (right + left)).toBeLessThan(0.3);
  });

  it('puts a lone branch on the right', () => {
    const layout = horizontalLayout(syntheticDocument({ topics: 4, branching: 1 }));
    for (const node of nodesOf(layout)) {
      if (node.depth > 0) expect(node.side).toBe('right');
    }
  });

  it('can be told to use one side only', () => {
    const layout = horizontalLayout(
      syntheticDocument({ topics: 80, branching: 4 }),
      undefined,
      {
        singleSided: true,
      },
    );
    for (const node of nodesOf(layout)) {
      if (node.depth > 0) expect(node.side).toBe('right');
    }
    expect(firstOverlap(nodesOf(layout))).toBeUndefined();
  });

  it('handles a single topic, and a deep chain, without recursion', () => {
    const only = horizontalLayout(syntheticDocument({ topics: 1 }));
    expect(only.nodes.size).toBe(1);

    const chain = syntheticDocument({ topics: 20_000, branching: 1 });
    const layout = horizontalLayout(chain);
    expect(layout.nodes.size).toBe(20_000);
    expect(layout.depth).toBe(19_999);
  });

  it('keeps every node inside the reported bounds', () => {
    fc.assert(
      fc.property(
        fc.record({
          topics: fc.integer({ min: 1, max: 120 }),
          branching: fc.integer({ min: 1, max: 9 }),
          labelLength: fc.integer({ min: 1, max: 60 }),
        }),
        (shape) => {
          const layout = horizontalLayout(syntheticDocument(shape));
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
});

/**
 * The property this layout exists for - measured as AREA, which is the honest
 * measure.
 *
 * Longest-dimension is not: 2,000 topics need roughly 2,000 box-heights of
 * vertical space in ANY layout that shows them at a readable size, so both
 * engines grow similarly on that axis and the first version of this test
 * asserted a difference that does not exist.
 *
 * What differs is the other dimension. A left/right map stays about as wide as
 * its depth demands - one column per level - while radial's sectors shrink as
 * `2π / branching^depth` and its radius grows to compensate in BOTH
 * directions. The result is a square of mostly whitespace.
 */
describe('why this layout exists', () => {
  const areaOf = (layout: Layout): number =>
    (layout.bounds.maxX - layout.bounds.minX) * (layout.bounds.maxY - layout.bounds.minY);

  it('wastes dramatically less space than radial, increasingly so with size', () => {
    const sizes = [30, 120, 500, 2_000];
    const rows = sizes.map((topics) => {
      const doc = syntheticDocument({ topics, branching: 6 });
      const h = horizontalLayout(doc);
      const r = radialLayout(doc);
      return {
        topics,
        hw: h.bounds.maxX - h.bounds.minX,
        hh: h.bounds.maxY - h.bounds.minY,
        rw: r.bounds.maxX - r.bounds.minX,
        ratio: areaOf(r) / areaOf(h),
      };
    });

    // eslint-disable-next-line no-console
    console.log(
      '\n  topics   left/right (w x h)        radial (square)   area ratio\n' +
        rows
          .map(
            (row) =>
              `  ${String(row.topics).padStart(6)}   ${row.hw.toFixed(0).padStart(7)} x ${row.hh.toFixed(0).padEnd(8)}   ${row.rw.toFixed(0).padStart(13)}   ${row.ratio.toFixed(0).padStart(8)}x`,
          )
          .join('\n') +
        '\n',
    );

    for (const row of rows) expect(row.ratio).toBeGreaterThan(1);
    // And radial falls further behind as the map grows.
    expect(rows[3]!.ratio).toBeGreaterThan(rows[0]!.ratio);
  });

  it('stays narrow: width tracks depth, not topic count', () => {
    const shallow = horizontalLayout(syntheticDocument({ topics: 2_000, branching: 6 }));
    const width = shallow.bounds.maxX - shallow.bounds.minX;
    // Five columns either side of the root, not thousands.
    expect(width).toBeLessThan(4_000);
    expect(extentOf(shallow)).toBeGreaterThan(width);
  });
});
