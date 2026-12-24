import { describe, expect, it } from 'vitest';
import { syntheticDocument, type MaporaDocument, type TopicId } from '@mapora/core';
import {
  horizontalLayout,
  outlineLayout,
  radialLayout,
  treeDownLayout,
  type Layout,
  type LayoutNode,
} from '@mapora/layout';
import {
  collapseBadgeOf,
  decoratedMeasure,
  drawMap,
  type DrawContext,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { indexOf } from './spatial.ts';
import { createViewport } from './viewport.ts';

const BASE = syntheticDocument({ topics: 100, branching: 3 });
const measure = decoratedMeasure();
const ENGINES: Record<string, (d: MaporaDocument) => Layout> = {
  horizontal: (d) => horizontalLayout(d, measure),
  treeDown: (d) => treeDownLayout(d, measure),
  outline: (d) => outlineLayout(d, measure),
  radial: (d) => radialLayout(d, measure),
};

/** Collapse every branch at depth 2, so markers sit beside one another. */
function collapsedAtDepth2(): { document: MaporaDocument; collapsed: TopicId[] } {
  const depth1 = new Set(
    BASE.topics.filter((t) => t.parent === BASE.root).map((t) => t.id),
  );
  const collapsed = BASE.topics
    .filter((t) => t.parent !== null && depth1.has(t.parent))
    .map((t) => t.id);
  const set = new Set(collapsed);
  return {
    document: {
      ...BASE,
      topics: BASE.topics.map((t) => (set.has(t.id) ? { ...t, collapsed: true } : t)),
    },
    collapsed,
  };
}

function boxGap(node: LayoutNode, x: number, y: number): number {
  const dx = Math.max(Math.abs(x - node.x) - node.width / 2, 0);
  const dy = Math.max(Math.abs(y - node.y) - node.height / 2, 0);
  return Math.hypot(dx, dy);
}

describe('the collapse marker', () => {
  const { document } = collapsedAtDepth2();

  for (const [name, engine] of Object.entries(ENGINES)) {
    it(`${name}: sits outside its box, on the side the branch grows, touching no topic`, () => {
      const layout = engine(document);
      expect(layout.hidden.size).toBeGreaterThan(3);
      for (const id of layout.hidden.keys()) {
        const node = layout.nodes.get(id)!;
        const badge = collapseBadgeOf(node, layout.flow);

        // Clear of its own box.
        expect(boxGap(node, badge.x, badge.y)).toBeGreaterThanOrEqual(badge.r);

        // On the side the children would be.
        if (layout.flow === 'left-right') {
          if (node.side === 'left') expect(badge.x).toBeLessThan(node.x);
          else expect(badge.x).toBeGreaterThan(node.x);
        } else if (layout.flow === 'top-down') {
          expect(badge.y).toBeGreaterThan(node.y);
        } else if (layout.flow === 'outline') {
          expect(badge.x).toBeGreaterThan(node.x);
        } else {
          // Radial: outward, away from the root at the origin.
          expect(badge.x * node.x + badge.y * node.y).toBeGreaterThan(
            node.x ** 2 + node.y ** 2,
          );
        }

        // Touching no other topic - it is clickable, so it must be unambiguous.
        for (const other of layout.nodes.values()) {
          if (other.id === id) continue;
          expect(
            boxGap(other, badge.x, badge.y),
            `${name}: marker of ${id} overlaps ${other.id}`,
          ).toBeGreaterThanOrEqual(badge.r);
        }
      }
    });
  }

  it('is drawn only for collapsed topics that hide something, with the count', () => {
    const layout = ENGINES['horizontal']!(document);
    const texts: string[] = [];
    const context: DrawContext = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'start' as TextAlign,
      textBaseline: 'alphabetic' as TextBaseline,
      direction: 'inherit',
      globalAlpha: 1,
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      fill() {},
      stroke() {},
      fillText(text: string) {
        texts.push(text);
      },
    };
    const b = layout.bounds;
    const viewport = {
      ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
      centreX: (b.minX + b.maxX) / 2,
      centreY: (b.minY + b.maxY) / 2,
    };
    drawMap(context, layout, indexOf(layout), viewport, document);
    const markers = texts.filter((t) => /^\+\d+$|^99\+$/.test(t));
    expect(markers).toHaveLength(layout.hidden.size);
    expect(markers.sort()).toEqual(
      [...layout.hidden.values()].map((n) => `+${n}`).sort(),
    );
  });
});
