import { describe, expect, it } from 'vitest';
import { syntheticDocument, type TopicId } from '@mapora/core';
import type { Layout, LayoutNode } from '@mapora/layout';
import { LAYOUTS } from './layouts.ts';
import { neighbour, type Direction } from './navigate.ts';

// A root, six branches, six children each.
const DOCUMENT = syntheticDocument({ topics: 43, branching: 6 });
const ROOT = DOCUMENT.root;

function childrenOf(layout: Layout, id: TopicId): LayoutNode[] {
  return [...layout.nodes.values()].filter((n) => n.parent === id);
}

/** A node's children, top to bottom (left to right in tree-down). */
function column(layout: Layout, id: TopicId, byX = false): LayoutNode[] {
  return childrenOf(layout, id).sort((a, b) => (byX ? a.x - b.x : a.y - b.y));
}

describe('arrow keys, left/right map', () => {
  const layout = LAYOUTS.horizontal(DOCUMENT);
  const right = column(layout, ROOT).filter((n) => n.side === 'right');
  const left = column(layout, ROOT).filter((n) => n.side === 'left');

  it('really has branches on both sides, or these tests prove nothing', () => {
    expect(right.length).toBeGreaterThanOrEqual(2);
    expect(left.length).toBeGreaterThanOrEqual(2);
  });

  it('from the root, Left and Right go into that side; Up and Down go nowhere', () => {
    expect(right.map((n) => n.id)).toContain(neighbour(layout, ROOT, 'right'));
    expect(left.map((n) => n.id)).toContain(neighbour(layout, ROOT, 'left'));
    expect(neighbour(layout, ROOT, 'up')).toBeUndefined();
    expect(neighbour(layout, ROOT, 'down')).toBeUndefined();
  });

  it('on the right side, Right goes in and Left comes back out', () => {
    const branch = right[0]!;
    const into = neighbour(layout, branch.id, 'right');
    expect(childrenOf(layout, branch.id).map((n) => n.id)).toContain(into);
    expect(neighbour(layout, into!, 'left')).toBe(branch.id);
    expect(neighbour(layout, branch.id, 'left')).toBe(ROOT);
  });

  // The mirror image. Getting this backwards is the classic arrow-key bug.
  it('on the left side, Left goes in and Right comes back out', () => {
    const branch = left[0]!;
    const into = neighbour(layout, branch.id, 'left');
    expect(childrenOf(layout, branch.id).map((n) => n.id)).toContain(into);
    expect(neighbour(layout, into!, 'right')).toBe(branch.id);
    expect(neighbour(layout, branch.id, 'right')).toBe(ROOT);
  });

  it('Right into a branch lands on the child level with it, not the first one', () => {
    const branch = right[0]!;
    const into = layout.nodes.get(neighbour(layout, branch.id, 'right')!)!;
    for (const child of childrenOf(layout, branch.id)) {
      expect(Math.abs(into.y - branch.y)).toBeLessThanOrEqual(
        Math.abs(child.y - branch.y),
      );
    }
  });

  it('Up and Down walk siblings, and carry on into the next branch at the end', () => {
    expect(neighbour(layout, right[0]!.id, 'down')).toBe(right[1]!.id);
    expect(neighbour(layout, right[1]!.id, 'up')).toBe(right[0]!.id);

    const lastOfFirst = column(layout, right[0]!.id).at(-1)!;
    const firstOfSecond = column(layout, right[1]!.id)[0]!;
    expect(neighbour(layout, lastOfFirst.id, 'down')).toBe(firstOfSecond.id);
  });
});

describe('arrow keys, tree-down', () => {
  const layout = LAYOUTS.treeDown(DOCUMENT);
  const branches = column(layout, ROOT, true);

  it('Down goes in, Up comes out, Left and Right walk siblings', () => {
    expect(branches.map((n) => n.id)).toContain(neighbour(layout, ROOT, 'down'));
    expect(neighbour(layout, branches[0]!.id, 'up')).toBe(ROOT);
    expect(neighbour(layout, branches[0]!.id, 'right')).toBe(branches[1]!.id);
    expect(neighbour(layout, branches[1]!.id, 'left')).toBe(branches[0]!.id);
  });
});

describe('arrow keys, outline', () => {
  const layout = LAYOUTS.outline(DOCUMENT);
  const rows = [...layout.nodes.values()].sort((a, b) => a.y - b.y);

  it('Down and Up follow reading order, whatever the indent', () => {
    for (let i = 0; i < rows.length - 1; i++) {
      expect(neighbour(layout, rows[i]!.id, 'down'), `row ${i}`).toBe(rows[i + 1]!.id);
      expect(neighbour(layout, rows[i + 1]!.id, 'up'), `row ${i + 1}`).toBe(rows[i]!.id);
    }
    expect(neighbour(layout, rows.at(-1)!.id, 'down')).toBeUndefined();
  });

  it('Right goes in, Left comes out', () => {
    const branch = column(layout, ROOT)[0]!;
    expect(childrenOf(layout, branch.id).map((n) => n.id)).toContain(
      neighbour(layout, branch.id, 'right'),
    );
    expect(neighbour(layout, branch.id, 'left')).toBe(ROOT);
  });
});

describe('arrow keys, every layout', () => {
  const directions: Direction[] = ['left', 'right', 'up', 'down'];

  for (const name of ['horizontal', 'treeDown', 'outline', 'radial'] as const) {
    it(`${name}: never stays put, and never lands somewhere that is not a topic`, () => {
      const layout = LAYOUTS[name](DOCUMENT);
      for (const node of layout.nodes.values()) {
        for (const direction of directions) {
          const to = neighbour(layout, node.id, direction);
          if (to === undefined) continue;
          expect(to).not.toBe(node.id);
          expect(layout.nodes.has(to)).toBe(true);
        }
      }
    });
  }

  // Radial has no axes, so every move must at least go the way the key points.
  it('radial: every move goes the way the key points', () => {
    const layout = LAYOUTS.radial(DOCUMENT);
    const vector = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;
    for (const node of layout.nodes.values()) {
      for (const direction of directions) {
        const to = neighbour(layout, node.id, direction);
        if (to === undefined) continue;
        const target = layout.nodes.get(to)!;
        const [vx, vy] = vector[direction];
        expect((target.x - node.x) * vx + (target.y - node.y) * vy).toBeGreaterThan(0);
      }
    }
  });
});
