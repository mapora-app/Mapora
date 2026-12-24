/**
 * Tree-down: the org-chart shape. Root at the top, each depth a row, siblings
 * side by side.
 *
 * Literally `stackedTree` transposed - depth runs down y, siblings stack
 * across x - which is the whole reason that algorithm is axis-neutral. No
 * split: an org chart grows downward, not in both directions.
 *
 * Good for shallow, wide structures where the hierarchy IS the point, and poor
 * for deep ones: width grows with the number of leaves, so a deep tree becomes
 * a very wide picture. Left/right handles that case better by trading width
 * for height, which screens have more of once you accept scrolling.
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

export interface TreeDownOptions {
  /** Clear space between siblings, horizontally. */
  readonly siblingGap?: number;
  /** Clear space between one row and the next. */
  readonly rowGap?: number;
}

const DEFAULTS = { siblingGap: 20, rowGap: 44 } as const;

export function treeDownLayout(
  document: MaporaDocument,
  measure: Measure = estimateSize,
  options: TreeDownOptions = {},
): Layout {
  const tree = indexTree(document, measure);
  // Transposed: height is the depth axis, width is the sibling axis.
  const placed = stackedTree(
    tree,
    tree.height as Float64Array,
    tree.width as Float64Array,
    {
      majorGap: options.rowGap ?? DEFAULTS.rowGap,
      minorGap: options.siblingGap ?? DEFAULTS.siblingGap,
      split: false,
    },
  );

  const nodes = new Map<TopicId, LayoutNode>();
  const bounds = new BoundsBuilder();

  for (let i = 0; i < tree.count; i++) {
    const p = tree.parentIdx[i]!;
    const x = placed.minor[i]!;
    const y = placed.major[i]!;
    nodes.set(tree.ids[i]!, {
      id: tree.ids[i]!,
      x,
      y,
      width: tree.width[i]!,
      height: tree.height[i]!,
      parent: p < 0 ? null : tree.ids[p]!,
      depth: tree.depth[i]!,
    });
    bounds.add(x, y, tree.width[i]!, tree.height[i]!);
  }

  return {
    nodes,
    hidden: tree.hidden,
    depth: tree.maxDepth,
    bounds: bounds.build(),
    flow: 'top-down',
  };
}
