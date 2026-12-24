/**
 * Radial layout: the root at the centre, each depth a ring.
 *
 * Honest about its limits. Sectors shrink as `2π / branching^depth`, and the
 * chord constraint then forces the radius to grow to compensate, so world size
 * grows GEOMETRICALLY with depth: 30 topics span 1,800 units, 2,000 topics span
 * 86,000 and cannot be framed on screen at all. Beautiful for a shallow map,
 * unusable for a deep one, which is why MindManager uses a left/right layout
 * and why `horizontalLayout` is the default here.
 *
 * ## The algorithm
 *
 *   1. count the leaves under every topic (from the shared tree index)
 *   2. hand the root the whole circle, and give each child a slice of its
 *      parent's sector in proportion to that child's leaf count
 *   3. choose each ring's radius so nothing at that depth overlaps
 *   4. place each topic at the centre of its sector, on its ring
 *
 * ## Why diagonals, not widths
 *
 * Spacing uses each node's DIAGONAL. A node at 45 degrees presents neither its
 * width nor its height to its neighbour, so width leaves overlaps near the
 * diagonals and height leaves them near the poles. The diagonal is the
 * conservative bound that holds at every angle, which is what lets the tests
 * assert that no two boxes overlap ANYWHERE.
 */
import type { MaporaDocument, TopicId } from '@mapora/core';
import {
  BoundsBuilder,
  estimateSize,
  indexTree,
  type Layout,
  type LayoutNode,
  type Measure,
} from './tree.ts';

export interface RadialOptions {
  /** Clear space between neighbours on the same ring. */
  readonly siblingGap?: number;
  /** Clear space between consecutive rings. */
  readonly ringGap?: number;
  /** Where the first ring starts, before gaps and sizes are considered. */
  readonly innerRadius?: number;
  /** Rotation of the whole map, in radians. */
  readonly startAngle?: number;
}

const DEFAULTS = {
  siblingGap: 16,
  ringGap: 48,
  innerRadius: 0,
  startAngle: -Math.PI / 2,
} as const;

const TAU = Math.PI * 2;

export function radialLayout(
  document: MaporaDocument,
  measure: Measure = estimateSize,
  options: RadialOptions = {},
): Layout {
  const siblingGap = options.siblingGap ?? DEFAULTS.siblingGap;
  const ringGap = options.ringGap ?? DEFAULTS.ringGap;
  const innerRadius = options.innerRadius ?? DEFAULTS.innerRadius;
  const startAngle = options.startAngle ?? DEFAULTS.startAngle;

  const tree = indexTree(document, measure);
  const {
    count: n,
    childStart,
    childCount,
    childAt,
    leaves,
    depth,
    ringBegin,
    maxDepth,
  } = tree;

  // Sectors, top-down. The root owns the whole circle.
  const sectorStart = new Float64Array(n);
  const sectorSpan = new Float64Array(n);
  if (n > 0) {
    sectorStart[0] = startAngle;
    sectorSpan[0] = TAU;
  }
  for (let i = 0; i < n; i++) {
    const kids = childCount[i]!;
    if (kids === 0) continue;
    const from = childStart[i]!;
    const span = sectorSpan[i]!;
    const total = leaves[i]!;
    let cursor = sectorStart[i]!;
    for (let k = 0; k < kids; k++) {
      const child = childAt[from + k]!;
      const share = (leaves[child]! / total) * span;
      sectorStart[child] = cursor;
      sectorSpan[child] = share;
      cursor += share;
    }
  }

  const maxReach = (from: number, to: number): number => {
    let largest = 0;
    for (let i = from; i < to; i++) {
      const half = tree.reach[i]! / 2;
      if (half > largest) largest = half;
    }
    return largest;
  };

  const radii = new Float64Array(maxDepth + 1);
  radii[0] = innerRadius;
  for (let d = 1; d <= maxDepth; d++) {
    let radius =
      radii[d - 1]! +
      maxReach(ringBegin[d - 1]!, ringBegin[d]!) +
      maxReach(ringBegin[d]!, ringBegin[d + 1]!) +
      ringGap;

    // Each node needs a chord at least its diagonal wide inside its sector:
    //   2 * r * sin(span / 2) >= diagonal + gap
    for (let i = ringBegin[d]!; i < ringBegin[d + 1]!; i++) {
      const half = Math.sin(Math.min(sectorSpan[i]!, Math.PI) / 2);
      if (half <= 0) continue;
      const needed = (tree.reach[i]! + siblingGap) / (2 * half);
      if (needed > radius) radius = needed;
    }
    radii[d] = radius;
  }

  const nodes = new Map<TopicId, LayoutNode>();
  const bounds = new BoundsBuilder();

  for (let i = 0; i < n; i++) {
    const d = depth[i]!;
    const radius = radii[d]!;
    const angle = i === 0 ? startAngle : sectorStart[i]! + sectorSpan[i]! / 2;
    const x = i === 0 ? 0 : Math.cos(angle) * radius;
    const y = i === 0 ? 0 : Math.sin(angle) * radius;
    const w = tree.width[i]!;
    const h = tree.height[i]!;
    const p = tree.parentIdx[i]!;

    nodes.set(tree.ids[i]!, {
      id: tree.ids[i]!,
      x,
      y,
      width: w,
      height: h,
      parent: p < 0 ? null : tree.ids[p]!,
      depth: d,
      angle,
      radius,
    });
    bounds.add(x, y, w, h);
  }

  return {
    nodes,
    hidden: tree.hidden,
    depth: maxDepth,
    bounds: bounds.build(),
    flow: 'radial',
  };
}
