import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type TopicId,
} from '@mapora/core';
import type { Layout, LayoutNode } from '@mapora/layout';
import type { Point } from '@mapora/render';
import { dropPlan, dropTarget, insertionIndex, isWithin, type DropPlan } from './drop.ts';
import { LAYOUTS, type LayoutName } from './layouts.ts';

const CTX: OpContext = {
  actor: 'user:test' as ActorRef,
  at: '2026-10-21T10:00:00.000Z' as Instant,
};

// Root (0) with six children (1-6), each with six children (7-42).
const DOCUMENT = syntheticDocument({ topics: 43, branching: 6 });
const id = (index: number): TopicId => DOCUMENT.topics[index]!.id;

function childOrder(document: MaporaDocument, parent: TopicId): TopicId[] {
  return document.topics
    .filter((topic) => topic.parent === parent)
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map((topic) => topic.id);
}

/** Drop `moving` on `parent` at `point`, exactly as `MapView` does. */
function drop(
  layout: Layout,
  moving: TopicId,
  parent: TopicId,
  point: Point,
): MaporaDocument {
  const result = apply(
    DOCUMENT,
    [
      {
        op: 'moveTopic',
        id: moving,
        parent,
        index: insertionIndex(layout, parent, moving, point),
      },
    ],
    CTX,
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

/** The axis siblings are stacked along, as a number per node and per point. */
function axisOf(name: LayoutName): {
  of: (node: LayoutNode) => number;
  at: (value: number, near: LayoutNode) => Point;
} {
  if (name === 'treeDown') {
    return { of: (node) => node.x, at: (value, near) => ({ x: value, y: near.y }) };
  }
  if (name === 'radial') {
    return {
      of: (node) => node.angle ?? 0,
      at: (angle, near) => {
        const radius = near.radius ?? Math.hypot(near.x, near.y);
        return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
      },
    };
  }
  return { of: (node) => node.y, at: (value, near) => ({ x: near.x, y: value }) };
}

/**
 * Every slot among `parent`'s children, each as the point a person would drop
 * on and the sibling they meant to land after (`null` for "first").
 *
 * The expectation comes from intent - "I let go just below S, so it follows S"
 * - not from re-deriving the counting rule, which would only prove the rule
 * agrees with itself.
 */
function slots(
  name: LayoutName,
  layout: Layout,
  parent: TopicId,
  moving: TopicId,
): { point: Point; after: TopicId | null }[] {
  const axis = axisOf(name);
  const siblings = [...layout.nodes.values()]
    .filter((node) => node.parent === parent && node.id !== moving)
    .sort((a, b) => axis.of(a) - axis.of(b));

  const nudge = name === 'radial' ? 0.01 : 10;
  const first = siblings[0]!;
  const last = siblings.at(-1)!;
  const result = [
    { point: axis.at(axis.of(first) - nudge, first), after: null as TopicId | null },
  ];
  for (let i = 0; i < siblings.length - 1; i++) {
    const here = siblings[i]!;
    const next = siblings[i + 1]!;
    result.push({
      point: axis.at((axis.of(here) + axis.of(next)) / 2, here),
      after: here.id,
    });
  }
  result.push({ point: axis.at(axis.of(last) + nudge, last), after: last.id });
  return result;
}

function expectAfter(order: TopicId[], moving: TopicId, after: TopicId | null): void {
  const at = order.indexOf(moving);
  expect(at).toBeGreaterThanOrEqual(0);
  if (after === null) expect(at).toBe(0);
  else expect(order[at - 1]).toBe(after);
}

describe('dropTarget', () => {
  const layout = LAYOUTS.horizontal(DOCUMENT);

  it('refuses nothing under the pointer, the topic itself, and its whole subtree', () => {
    expect(dropTarget(layout, id(1), undefined)).toBeUndefined();
    expect(dropTarget(layout, id(1), id(1))).toBeUndefined();
    // Topic 7 is topic 1's child: dropping a branch into itself is a cycle.
    expect(dropTarget(layout, id(1), id(7))).toBeUndefined();
  });

  it('accepts a sibling, a cousin, and the root', () => {
    expect(dropTarget(layout, id(1), id(2))).toBe(id(2));
    expect(dropTarget(layout, id(7), id(13))).toBe(id(13));
    expect(dropTarget(layout, id(7), id(0))).toBe(id(0));
  });

  it('walks every level, not just direct children', () => {
    const deep = syntheticDocument({ topics: 300, branching: 3 });
    const deepLayout = LAYOUTS.horizontal(deep);
    const leaf = deep.topics.at(-1)!.id;
    // Every ancestor of the leaf contains it; none of them may be dropped on it.
    let cursor = deepLayout.nodes.get(leaf)!.parent;
    while (cursor !== null) {
      expect(isWithin(deepLayout, leaf, cursor)).toBe(true);
      expect(dropTarget(deepLayout, cursor, leaf)).toBeUndefined();
      cursor = deepLayout.nodes.get(cursor)!.parent;
    }
  });
});

describe('insertionIndex lands the topic where it was dropped', () => {
  const names: LayoutName[] = ['horizontal', 'treeDown', 'outline', 'radial'];

  // Every first-level branch, not just one. Each sits in a different place, and
  // a single branch can hide a wrong axis: on radial, topic 1's sector is the
  // upper right, where y happens to rise with angle, so counting by y passed
  // there. On the lower left y runs AGAINST angle and the same mistake reverses
  // the order - which is only caught by asking there too.
  const branches = [1, 2, 3, 4, 5, 6];

  for (const name of names) {
    describe(name, () => {
      const layout = LAYOUTS[name](DOCUMENT);

      it('from another branch, into every slot of every branch', () => {
        for (const branch of branches) {
          const parent = id(branch);
          const moving = id(branch === 1 ? 13 : 7); // a grandchild from elsewhere
          for (const { point, after } of slots(name, layout, parent, moving)) {
            expectAfter(
              childOrder(drop(layout, moving, parent, point), parent),
              moving,
              after,
            );
          }
        }
      });

      // The case that catches counting the moving topic in: `moveTopic` takes
      // it out before inserting, so every slot below its old one is one lower.
      it('within its own parent, into every slot of every branch', () => {
        for (const branch of branches) {
          const parent = id(branch);
          const moving = id(7 + (branch - 1) * 6); // that branch's first child
          for (const { point, after } of slots(name, layout, parent, moving)) {
            expectAfter(
              childOrder(drop(layout, moving, parent, point), parent),
              moving,
              after,
            );
          }
        }
      });
    });
  }

  describe('the root of a two-sided map', () => {
    const layout = LAYOUTS.horizontal(DOCUMENT);
    const root = id(0);
    const moving = id(13);
    const kids = [...layout.nodes.values()].filter((node) => node.parent === root);
    const right = kids.filter((node) => node.side === 'right').sort((a, b) => a.y - b.y);
    const left = kids.filter((node) => node.side === 'left').sort((a, b) => a.y - b.y);

    it('really is two-sided, or this test proves nothing', () => {
      expect(right.length).toBeGreaterThanOrEqual(2);
      expect(left.length).toBeGreaterThanOrEqual(2);
    });

    it('a drop between two right-hand branches lands between them', () => {
      const point = { x: right[0]!.x, y: (right[0]!.y + right[1]!.y) / 2 };
      expectAfter(
        childOrder(drop(layout, moving, root, point), root),
        moving,
        right[0]!.id,
      );
    });

    it('a drop between two left-hand branches lands between them', () => {
      const point = { x: left[0]!.x, y: (left[0]!.y + left[1]!.y) / 2 };
      expectAfter(
        childOrder(drop(layout, moving, root, point), root),
        moving,
        left[0]!.id,
      );
    });

    // A plain y count would put this among the right-hand branches, because the
    // top of the left column is level with the top of the right one.
    it('a drop at the top of the left column comes after every right-hand branch', () => {
      const point = { x: left[0]!.x, y: left[0]!.y - 10 };
      expectAfter(
        childOrder(drop(layout, moving, root, point), root),
        moving,
        right.at(-1)!.id,
      );
    });
  });
});

describe('the drop plan', () => {
  /** Carry a plan out as MapView does: a child goes last, a sibling where planned. */
  function carry(moving: TopicId, plan: DropPlan): MaporaDocument {
    const index =
      plan.kind === 'child'
        ? childOrder(DOCUMENT, plan.parent).filter((t) => t !== moving).length
        : plan.index;
    const result = apply(
      DOCUMENT,
      [{ op: 'moveTopic', id: moving, parent: plan.parent, index }],
      CTX,
    );
    if (!result.ok) throw new Error(result.error.message);
    return result.document;
  }

  /** A point at fraction `f` along the box's sibling axis - -0.5 leading edge, 0.5 trailing. */
  const at = (layout: Layout, node: LayoutNode, f: number): Point =>
    layout.flow === 'top-down'
      ? { x: node.x + f * node.width, y: node.y }
      : { x: node.x, y: node.y + f * node.height };

  for (const name of ['horizontal', 'treeDown', 'outline'] as const) {
    describe(name, () => {
      const layout = LAYOUTS[name](DOCUMENT);
      // A grandchild under topic 1, and topic 2's children as the targets.
      const moving = id(7);
      const parent = id(2);
      const siblings = childOrder(DOCUMENT, parent);
      const target = siblings[2]!;
      const node = layout.nodes.get(target)!;

      it('makes the middle of a box "under it", last among its subtopics', () => {
        const plan = dropPlan(layout, moving, at(layout, node, 0), target);
        expect(plan).toEqual({ kind: 'child', parent: target });
        const after = carry(moving, plan!);
        expect(childOrder(after, target).at(-1)).toBe(moving);
      });

      it('makes its leading edge "just before it", and its trailing edge "just after"', () => {
        for (const [f, offset] of [
          [-0.45, 0],
          [0.45, 1],
        ] as const) {
          const plan = dropPlan(layout, moving, at(layout, node, f), target);
          expect(plan?.kind).toBe('sibling');
          const after = childOrder(carry(moving, plan!), parent);
          expect(after.indexOf(moving)).toBe(
            after.indexOf(target) + (offset === 0 ? -1 : 1),
          );
        }
      });

      it('reorders within the same parent - one down, one up', () => {
        const first = siblings[0]!;
        const second = siblings[1]!;
        const second_ = layout.nodes.get(second)!;
        const down = dropPlan(layout, first, at(layout, second_, 0.45), second)!;
        expect(childOrder(carry(first, down), parent).slice(0, 2)).toEqual([
          second,
          first,
        ]);
        const first_ = layout.nodes.get(first)!;
        const up = dropPlan(layout, second, at(layout, first_, -0.45), first)!;
        expect(childOrder(carry(second, up), parent).slice(0, 2)).toEqual([
          second,
          first,
        ]);
      });

      it('draws its line in the gap, outside the box, along its edge', () => {
        const plan = dropPlan(layout, moving, at(layout, node, -0.45), target);
        if (plan?.kind !== 'sibling') throw new Error('want a sibling plan');
        for (const end of [plan.line.from, plan.line.to]) {
          const outX = Math.abs(end.x - node.x) - node.width / 2;
          const outY = Math.abs(end.y - node.y) - node.height / 2;
          expect(Math.max(outX, outY)).toBeGreaterThan(0);
          expect(Math.max(outX, outY)).toBeLessThanOrEqual(6);
        }
      });
    });
  }

  it('offers only "under it" on the root, and on a radial map', () => {
    for (const name of ['horizontal', 'radial'] as const) {
      const layout = LAYOUTS[name](DOCUMENT);
      const root = layout.nodes.get(DOCUMENT.root)!;
      for (const f of [-0.49, 0, 0.49]) {
        const point = { x: root.x, y: root.y + f * root.height };
        expect(dropPlan(layout, id(7), point, DOCUMENT.root)).toEqual({
          kind: 'child',
          parent: DOCUMENT.root,
        });
      }
    }
    const radial = LAYOUTS.radial(DOCUMENT);
    const node = radial.nodes.get(id(3))!;
    const edge = { x: node.x, y: node.y - 0.45 * node.height };
    expect(dropPlan(radial, id(7), edge, id(3))?.kind).toBe('child');
  });

  it('is nowhere over nothing, the topic itself, or its own branch', () => {
    const layout = LAYOUTS.horizontal(DOCUMENT);
    const n = layout.nodes.get(id(1))!;
    expect(dropPlan(layout, id(1), n, undefined)).toBeUndefined();
    expect(dropPlan(layout, id(1), n, id(1))).toBeUndefined();
    const inside = childOrder(DOCUMENT, id(1))[0]!;
    expect(dropPlan(layout, id(1), layout.nodes.get(inside)!, inside)).toBeUndefined();
  });
});
