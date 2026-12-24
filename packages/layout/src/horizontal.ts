/**
 * The left/right "map" layout: root in the middle, branches fanning out to
 * either side, siblings stacked vertically.
 *
 * The default engine, and the shape MindManager uses. Not a style choice -
 * radial's sectors shrink as `2π / branching^depth` so its radius grows to
 * compensate in both directions, wasting 101x the area at 2,000 topics and
 * becoming unreadable well before that. See ADR-0017.
 *
 * The work lives in `stackedTree`, which left/right and tree-down share: this
 * is that algorithm with depth along x and siblings stacked on y.
 */
import type { MaporaDocument, TopicId } from '@mapora/core';
import { stackedTree } from './stacked.ts';
import {
  BoundsBuilder,
  estimateSize,
  indexTree,
  type Layout,
  type LayoutNode,
  type Measure,
} from './tree.ts';

export interface HorizontalOptions {
  /** Clear space between stacked siblings. */
  readonly siblingGap?: number;
  /** Clear space between one depth's column and the next. */
  readonly columnGap?: number;
  /**
   * Put every branch on the right instead of splitting. Useful in a narrow
   * window, where a two-sided map wastes half the width.
   */
  readonly singleSided?: boolean;
}

const DEFAULTS = { siblingGap: 12, columnGap: 56 } as const;

export function horizontalLayout(
  document: MaporaDocument,
  measure: Measure = estimateSize,
  options: HorizontalOptions = {},
): Layout {
  const tree = indexTree(document, measure);
  const placed = stackedTree(
    tree,
    tree.width as Float64Array,
    tree.height as Float64Array,
    {
      majorGap: options.columnGap ?? DEFAULTS.columnGap,
      minorGap: options.siblingGap ?? DEFAULTS.siblingGap,
      split: !(options.singleSided ?? false),
    },
  );

  const nodes = new Map<TopicId, LayoutNode>();
  const bounds = new BoundsBuilder();

  for (let i = 0; i < tree.count; i++) {
    const p = tree.parentIdx[i]!;
    const x = placed.major[i]!;
    const y = placed.minor[i]!;
    nodes.set(tree.ids[i]!, {
      id: tree.ids[i]!,
      x,
      y,
      width: tree.width[i]!,
      height: tree.height[i]!,
      parent: p < 0 ? null : tree.ids[p]!,
      depth: tree.depth[i]!,
      ...(i === 0
        ? {}
        : { side: placed.side[i]! > 0 ? ('right' as const) : ('left' as const) }),
    });
    bounds.add(x, y, tree.width[i]!, tree.height[i]!);
  }

  return {
    nodes,
    hidden: tree.hidden,
    depth: tree.maxDepth,
    bounds: bounds.build(),
    flow: 'left-right',
  };
}
