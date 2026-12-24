/**
 * Edge routing, and the one claim that matters: an orthogonal branch does not
 * cross a box.
 *
 * That is the whole reason to offer right-angled edges rather than diagonal
 * ones, so it is asserted against every node of a real layout rather than
 * eyeballed on a screenshot. The test also pins the two properties the shape
 * depends on - segments are axis-aligned, and the turning segment sits in the
 * gap between depth levels - because a future change to either would break
 * avoidance quietly, while still looking roughly right.
 */
import { describe, expect, it } from 'vitest';
import { syntheticDocument } from '@mapora/core';
import {
  horizontalLayout,
  outlineLayout,
  radialLayout,
  treeDownLayout,
  type Layout,
  type Measure,
} from '@mapora/layout';
import { EdgeRouter } from './route.ts';
import { boxesOf } from './spatial.ts';
import type { Point } from './viewport.ts';

/** Half a pixel: touching the box you connect to is contact, not a crossing. */
const EPSILON = 0.5;

/**
 * Exact for axis-aligned segments, which is all orthogonal routing produces:
 * the segment's bounding box IS the segment, so an overlap test is the test.
 */
function overlaps(
  a: Point,
  b: Point,
  box: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return (
    Math.max(a.x, b.x) > box.minX + EPSILON &&
    Math.min(a.x, b.x) < box.maxX - EPSILON &&
    Math.max(a.y, b.y) > box.minY + EPSILON &&
    Math.min(a.y, b.y) < box.maxY - EPSILON
  );
}

interface Crossing {
  edge: string;
  crosses: string;
}

/** Every box an edge's own segments pass through, excluding its endpoints. */
function crossings(layout: Layout, routing: 'straight' | 'orthogonal'): Crossing[] {
  const router = new EdgeRouter(layout, routing);
  const boxes = boxesOf(layout);
  const found: Crossing[] = [];

  for (const node of layout.nodes.values()) {
    if (node.parent === null) continue;
    const parent = layout.nodes.get(node.parent);
    if (parent === undefined) continue;

    const points = router.route(parent, node);
    for (let i = 0; i < points.length - 1; i++) {
      for (const box of boxes) {
        if (box.id === node.id || box.id === parent.id) continue;
        if (overlaps(points[i]!, points[i + 1]!, box)) {
          found.push({ edge: `${parent.id} -> ${node.id}`, crosses: box.id });
        }
      }
    }
  }
  return found;
}

const DOCUMENT = syntheticDocument({ topics: 300, branching: 5 });

/**
 * Box widths that vary a lot WITHIN a level.
 *
 * This matters more than it looks. `syntheticDocument` gives every topic a
 * label of the same length, so every box in a level is the same width, the
 * levels separate cleanly, and a naive "turn at the midpoint between the two
 * boxes" router lands in the gutter by luck. A first version of this test used
 * it and happily passed against a deliberately broken router.
 *
 * Real maps have a two-word topic beside a sentence. Then a narrow parent's
 * midpoint falls inside a WIDE SIBLING at its own depth, and only a lane
 * computed from the whole level's extent clears it.
 */
const varyingSize: Measure = (topic) => {
  let hash = 0;
  for (const character of topic.id) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return { width: 60 + (hash % 210), height: 32 };
};

describe('edge routing', () => {
  describe('orthogonal edges avoid every other box', () => {
    const layered: readonly (readonly [string, Layout])[] = [
      ['left/right, uniform boxes', horizontalLayout(DOCUMENT)],
      ['left/right, varying widths', horizontalLayout(DOCUMENT, varyingSize)],
      ['tree-down, uniform boxes', treeDownLayout(DOCUMENT)],
      ['tree-down, varying widths', treeDownLayout(DOCUMENT, varyingSize)],
      ['outline, uniform boxes', outlineLayout(DOCUMENT)],
      ['outline, varying widths', outlineLayout(DOCUMENT, varyingSize)],
    ];

    for (const [name, layout] of layered) {
      it(`holds for ${name}`, () => {
        const hits = crossings(layout, 'orthogonal');
        expect(
          hits.slice(0, 5),
          `${hits.length} orthogonal segment(s) cross a box they do not connect`,
        ).toEqual([]);
      });
    }

    /**
     * The control. Diagonals are not expected to avoid anything, and if this
     * ever came back empty the avoidance test above would be passing for the
     * wrong reason - a layout too sparse to have a crossing to find.
     */
    it('and straight edges, on the same layout, do not', () => {
      expect(crossings(horizontalLayout(DOCUMENT), 'straight').length).toBeGreaterThan(0);
    });
  });

  it('turns only at right angles', () => {
    const layout = horizontalLayout(DOCUMENT);
    const router = new EdgeRouter(layout, 'orthogonal');

    for (const node of layout.nodes.values()) {
      if (node.parent === null) continue;
      const parent = layout.nodes.get(node.parent)!;
      const points = router.route(parent, node);
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        const axisAligned = Math.abs(a.x - b.x) < 1e-9 || Math.abs(a.y - b.y) < 1e-9;
        expect(
          axisAligned,
          `segment ${i} of ${parent.id} -> ${node.id} is diagonal`,
        ).toBe(true);
      }
    }
  });

  it('straight routing is two points, parent centre to child centre', () => {
    const layout = horizontalLayout(DOCUMENT);
    const router = new EdgeRouter(layout, 'straight');
    const node = [...layout.nodes.values()].find((n) => n.parent !== null)!;
    const parent = layout.nodes.get(node.parent!)!;

    expect(router.route(parent, node)).toEqual([
      { x: parent.x, y: parent.y },
      { x: node.x, y: node.y },
    ]);
  });

  it('falls back to straight on a radial layout, which has no lanes', () => {
    const layout = radialLayout(DOCUMENT);
    const router = new EdgeRouter(layout, 'orthogonal');
    expect(router.routing).toBe('straight');

    const node = [...layout.nodes.values()].find((n) => n.parent !== null)!;
    const parent = layout.nodes.get(node.parent!)!;
    expect(router.route(parent, node)).toHaveLength(2);
  });

  it('routes a single-topic document without throwing', () => {
    const alone = syntheticDocument({ topics: 1 });
    for (const layout of [horizontalLayout(alone), outlineLayout(alone)]) {
      expect(() => new EdgeRouter(layout, 'orthogonal')).not.toThrow();
    }
  });
});
