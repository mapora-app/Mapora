/**
 * Drag-to-move, the part that is pure geometry.
 *
 * Kept out of `MapView` so it can be tested without a DOM. Which topic a drop
 * lands on, and which slot among that topic's children it takes, are questions
 * about a `Layout`, not about pointers.
 *
 * The slot is counted the way `moveTopic` reads its `index`: with the moving
 * topic already taken out of the sibling list (`insertAt` in core filters it
 * before splicing). Count it in, and dragging a topic one place down within
 * its own parent lands it one place too far.
 */
import type { TopicId } from '@mapora/core';
import type { Layout, LayoutNode } from '@mapora/layout';
import type { Point } from '@mapora/render';

/** Is `candidate` `ancestor` itself, or anywhere inside its subtree? */
export function isWithin(layout: Layout, candidate: TopicId, ancestor: TopicId): boolean {
  let cursor: TopicId | null | undefined = candidate;
  while (cursor !== null && cursor !== undefined) {
    if (cursor === ancestor) return true;
    cursor = layout.nodes.get(cursor)?.parent;
  }
  return false;
}

/**
 * Where dropping `moving` on `hit` would put it, or `undefined` for nowhere.
 *
 * Refuses the topic itself and anything inside it. `apply` refuses the cycle
 * anyway - it has a `cycle` error for exactly this - but a target that lights
 * up and then silently fails is a worse answer than one that never lights up.
 */
export function dropTarget(
  layout: Layout,
  moving: TopicId,
  hit: TopicId | undefined,
): TopicId | undefined {
  if (hit === undefined) return undefined;
  return isWithin(layout, hit, moving) ? undefined : hit;
}

/**
 * Which slot among `parent`'s children a drop at `point` takes.
 *
 * Each layout stacks siblings along a different axis, so each is asked its own
 * question:
 *
 * - tree-down: siblings run left to right, so x.
 * - radial: siblings run clockwise from the root's start angle, so the point's
 *   angle around the root, unwrapped the same way the engine unwraps them.
 * - left/right at the root: the first children go right and the rest go left,
 *   each side top to bottom. A drop on the left side therefore comes after
 *   every right-hand child, and a plain y count would interleave the columns.
 * - everything else: y.
 *
 * In a two-sided map the balancer re-splits after the move, so a topic dropped
 * near the boundary can end up on the other side. The slot is right; the side
 * is the layout's call.
 */
export function insertionIndex(
  layout: Layout,
  parent: TopicId,
  moving: TopicId,
  point: Point,
): number {
  const siblings: LayoutNode[] = [];
  for (const node of layout.nodes.values()) {
    if (node.parent === parent && node.id !== moving) siblings.push(node);
  }

  if (layout.flow === 'top-down') {
    return siblings.filter((node) => node.x < point.x).length;
  }

  if (layout.flow === 'radial') {
    const start = rootOf(layout)?.angle ?? -Math.PI / 2;
    const angle = unwrap(Math.atan2(point.y, point.x), start);
    return siblings.filter((node) => (node.angle ?? 0) < angle).length;
  }

  const anchor = layout.nodes.get(parent);
  const right = siblings.filter((node) => node.side === 'right');
  const left = siblings.filter((node) => node.side === 'left');
  if (anchor !== undefined && right.length > 0 && left.length > 0) {
    if (point.x < anchor.x) {
      return right.length + left.filter((node) => node.y < point.y).length;
    }
    return right.filter((node) => node.y < point.y).length;
  }

  return siblings.filter((node) => node.y < point.y).length;
}

/**
 * What dropping a dragged topic would do.
 *
 * - `child`: become the hovered topic's LAST subtopic - where MindManager puts
 *   one. The index is the caller's to count, from the document: a folded
 *   topic's children are not on the layout, and counting only the visible
 *   ones would drop it in among the hidden.
 * - `sibling`: slot in just before or after the hovered topic, among its
 *   siblings, with `line` the mark to draw in the gap.
 */
export type DropPlan =
  | { readonly kind: 'child'; readonly parent: TopicId }
  | {
      readonly kind: 'sibling';
      readonly parent: TopicId;
      readonly index: number;
      readonly line: { readonly from: Point; readonly to: Point };
    };

/** The share of a box at each end, along the sibling axis, that means "beside it". */
const EDGE = 0.3;
/** How far past the box's edge the sibling line sits: half the usual gap. */
const LINE_GAP = 6;

/**
 * The plan for dropping `moving` at `point`, over `hit`.
 *
 * The middle of a box means "under it"; its leading and trailing edges along
 * the axis siblings stack on mean "before it" and "after it". The root has no
 * siblings, and a radial map has no axis a band could follow, so there the
 * whole box means "under it". Nowhere - not over a topic, or over the
 * dragged topic's own branch - is `undefined`.
 */
export function dropPlan(
  layout: Layout,
  moving: TopicId,
  point: Point,
  hit: TopicId | undefined,
): DropPlan | undefined {
  const target = dropTarget(layout, moving, hit);
  const node = target === undefined ? undefined : layout.nodes.get(target);
  if (target === undefined || node === undefined) return undefined;
  if (node.parent === null || layout.flow === 'radial')
    return { kind: 'child', parent: target };

  const vertical = layout.flow !== 'top-down';
  const along = vertical
    ? (point.y - node.y) / node.height
    : (point.x - node.x) / node.width; // -0.5 at the leading edge, 0.5 at the trailing
  const before = along < -0.5 + EDGE;
  const after = along > 0.5 - EDGE;
  if (!before && !after) return { kind: 'child', parent: target };

  // The slot: the target's own place among its siblings - counted, like every
  // index here, without the moving topic - or the one after it. A probe just
  // either side of its centre asks `insertionIndex`, which knows each
  // layout's axis and a two-sided map's columns.
  const nudge = before ? -1e-3 : 1e-3;
  const probe = vertical
    ? { x: node.x, y: node.y + nudge }
    : { x: node.x + nudge, y: node.y };
  const index = insertionIndex(layout, node.parent, moving, probe);

  const left = node.x - node.width / 2;
  const right = node.x + node.width / 2;
  const top = node.y - node.height / 2;
  const bottom = node.y + node.height / 2;
  const line = vertical
    ? {
        from: { x: left, y: before ? top - LINE_GAP : bottom + LINE_GAP },
        to: { x: right, y: before ? top - LINE_GAP : bottom + LINE_GAP },
      }
    : {
        from: { x: before ? left - LINE_GAP : right + LINE_GAP, y: top },
        to: { x: before ? left - LINE_GAP : right + LINE_GAP, y: bottom },
      };
  return { kind: 'sibling', parent: node.parent, index, line };
}

function rootOf(layout: Layout): LayoutNode | undefined {
  for (const node of layout.nodes.values()) {
    if (node.parent === null) return node;
  }
  return undefined;
}

/** Bring an angle into `[start, start + 2π)`, the range radial lays out in. */
function unwrap(angle: number, start: number): number {
  const turn = Math.PI * 2;
  let result = angle;
  while (result < start) result += turn;
  while (result >= start + turn) result -= turn;
  return result;
}
