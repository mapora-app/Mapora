/**
 * Arrow keys between topics - pure geometry over a `Layout`, so it is tested
 * without a browser.
 *
 * Two kinds of move, because a map has two kinds of axis:
 *
 * - toward the PARENT and toward the CHILDREN follow the tree, with the
 *   direction taken from how the layout flows. In left/right that depends on
 *   the side: a branch on the left grows leftwards, so there Left goes in and
 *   Right comes back out, the mirror of the right side.
 * - along the SIBLING axis it goes to the nearest topic that way on screen.
 *   That is the next sibling while there is one, and the first topic of the
 *   next branch after the last - so a column can be walked end to end, which
 *   is what MindManager does.
 *
 * Outline reads top to bottom, so Up and Down follow reading order. Radial has
 * no axes worth the name, so every key there is "nearest that way".
 *
 * Hidden topics - inside a collapsed branch - are not in the layout, so they
 * are never landed on.
 */
import type { TopicId } from '@mapora/core';
import type { Layout, LayoutNode } from '@mapora/layout';

export type Direction = 'left' | 'right' | 'up' | 'down';

const VECTOR: Record<Direction, readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

/** Where this node's children lie and where its parent lies, in key terms. */
function treeDirections(
  layout: Layout,
  node: LayoutNode,
): { child: Direction | undefined; parent: Direction | undefined } {
  switch (layout.flow) {
    case 'top-down':
      return { child: 'down', parent: 'up' };
    case 'outline':
      return { child: 'right', parent: 'left' };
    case 'left-right':
      // The root has children on both sides; it is handled by the caller.
      if (node.parent === null) return { child: undefined, parent: undefined };
      return node.side === 'left'
        ? { child: 'left', parent: 'right' }
        : { child: 'right', parent: 'left' };
    case 'radial':
      return { child: undefined, parent: undefined };
  }
}

/**
 * The topic nearest `from` in `direction`: strictly that way, scored by how
 * far that way plus twice how far off to the side. The weight keeps a move
 * within its column - the sibling directly below beats a closer-looking topic
 * in the next column over.
 */
function nearest(
  candidates: Iterable<LayoutNode>,
  from: LayoutNode,
  direction: Direction,
  sideWeight = 2,
): LayoutNode | undefined {
  const [vx, vy] = VECTOR[direction];
  let best: LayoutNode | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const node of candidates) {
    if (node.id === from.id) continue;
    const dx = node.x - from.x;
    const dy = node.y - from.y;
    const along = dx * vx + dy * vy;
    if (along <= 0.5) continue;
    const across = Math.abs(dx * vy - dy * vx);
    const score = along + sideWeight * across;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return best;
}

/** The child nearest the parent's own position across the axis - where the eye is. */
function nearestChild(
  children: readonly LayoutNode[],
  from: LayoutNode,
  acrossX: boolean,
): LayoutNode | undefined {
  let best: LayoutNode | undefined;
  for (const child of children) {
    const distance = acrossX ? Math.abs(child.x - from.x) : Math.abs(child.y - from.y);
    const bestDistance =
      best === undefined
        ? Number.POSITIVE_INFINITY
        : acrossX
          ? Math.abs(best.x - from.x)
          : Math.abs(best.y - from.y);
    if (distance < bestDistance) best = child;
  }
  return best;
}

/** Where an arrow key goes from `from`, or `undefined` for nowhere. */
export function neighbour(
  layout: Layout,
  from: TopicId,
  direction: Direction,
): TopicId | undefined {
  const node = layout.nodes.get(from);
  if (node === undefined) return undefined;
  const all = [...layout.nodes.values()];

  if (layout.flow === 'radial') return nearest(all, node, direction)?.id;

  const children = all.filter((n) => n.parent === from);

  // The root of a left/right map: Left and Right go into that side's branches.
  if (layout.flow === 'left-right' && node.parent === null) {
    if (direction === 'left' || direction === 'right') {
      const side = children.filter((n) => (n.side ?? 'right') === direction);
      return nearestChild(side, node, false)?.id;
    }
    return undefined;
  }

  const { child, parent } = treeDirections(layout, node);
  if (direction === parent) return node.parent ?? undefined;
  if (direction === child)
    return nearestChild(children, node, layout.flow === 'top-down')?.id;

  // The sibling axis. Outline is a list, read top to bottom: the next or
  // previous row, whatever its indent.
  if (layout.flow === 'outline') return nearest(all, node, direction, 0)?.id;

  // Elsewhere, the same LEVEL first. Without that, tree-down went wrong: its
  // siblings sit far apart - a branch is as wide as its children - so Right
  // from a branch scored its own child, one row down, as nearer than the
  // next branch six children away. Same depth is what a person means by
  // "the next one", and it also carries a move from the end of one branch to
  // the start of the next. Only with nothing left at this level does any
  // topic that way do.
  const level = all.filter((n) => n.depth === node.depth);
  return (nearest(level, node, direction) ?? nearest(all, node, direction))?.id;
}
