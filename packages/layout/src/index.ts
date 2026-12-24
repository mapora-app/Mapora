/**
 * @mapora/layout - deterministic, pure layout engines.
 *
 * Apache-2.0 and part of the interop surface: anyone can lay out a `.mapora`
 * file identically to us using only the format and this package. See
 * docs/01-architecture.md.
 *
 * `horizontalLayout` is the one to reach for. `radialLayout` is correct and
 * fast but its world size grows geometrically with depth, which makes it
 * unusable beyond a shallow map - see its own notes and ADR-0017.
 */
export { horizontalLayout, type HorizontalOptions } from './horizontal.ts';
export { outlineLayout, type OutlineOptions } from './outline.ts';
export { treeDownLayout, type TreeDownOptions } from './tree-down.ts';
export { stackedTree, type StackedOptions, type StackedResult } from './stacked.ts';
export { radialLayout, type RadialOptions } from './radial.ts';
export {
  BoundsBuilder,
  estimateSize,
  indexTree,
  type Bounds,
  type Layout,
  type LayoutFlow,
  type LayoutNode,
  type Measure,
  type Size,
  type TreeIndex,
} from './tree.ts';
