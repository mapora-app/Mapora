/**
 * Outline: one row per topic, indented by depth, in reading order.
 *
 * A view, not a different kind of document - which is the point. Because a
 * view is just a layout function, the outline inherits culling, hit testing,
 * selection and the renderer unchanged. Nothing else had to learn about it.
 *
 * Reading order is PRE-ORDER - a topic, then its whole subtree, then its next
 * sibling - not the breadth-first order the tree index is built in. An outline
 * in breadth-first order would list every depth-1 heading, then every depth-2
 * heading, which is not an outline at all.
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

export interface OutlineOptions {
  /** Horizontal step per level of depth. */
  readonly indent?: number;
  /** Clear space between rows. */
  readonly rowGap?: number;
}

const DEFAULTS = { indent: 28, rowGap: 6 } as const;

export function outlineLayout(
  document: MaporaDocument,
  measure: Measure = estimateSize,
  options: OutlineOptions = {},
): Layout {
  const indent = options.indent ?? DEFAULTS.indent;
  const rowGap = options.rowGap ?? DEFAULTS.rowGap;

  const tree = indexTree(document, measure);
  const { count: n, childStart, childCount, childAt } = tree;

  const nodes = new Map<TopicId, LayoutNode>();
  const bounds = new BoundsBuilder();
  if (n === 0) {
    return {
      nodes,
      hidden: tree.hidden,
      depth: 0,
      bounds: bounds.build(),
      flow: 'outline',
    };
  }

  // Pre-order, iteratively. Children are pushed in reverse so the stack pops
  // them forwards, and a 20,000-deep chain must not touch the call stack.
  const stack: number[] = [0];
  let cursor = 0;

  while (stack.length > 0) {
    const i = stack.pop()!;
    const w = tree.width[i]!;
    const h = tree.height[i]!;
    const x = indent * tree.depth[i]! + w / 2;
    const y = cursor + h / 2;
    cursor += h + rowGap;

    const p = tree.parentIdx[i]!;
    nodes.set(tree.ids[i]!, {
      id: tree.ids[i]!,
      x,
      y,
      width: w,
      height: h,
      parent: p < 0 ? null : tree.ids[p]!,
      depth: tree.depth[i]!,
    });
    bounds.add(x, y, w, h);

    const from = childStart[i]!;
    for (let k = childCount[i]! - 1; k >= 0; k--) stack.push(childAt[from + k]!);
  }

  return {
    nodes,
    hidden: tree.hidden,
    depth: tree.maxDepth,
    bounds: bounds.build(),
    flow: 'outline',
  };
}
