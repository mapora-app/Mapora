/**
 * The layout registry: a stable name for each view, so a host can offer them in
 * a menu and persist the choice without importing four functions and writing
 * its own switch.
 *
 * ADR-0017 made left/right the default and demoted radial to one view among
 * several, after measurement showed radial wasting 101x the area at 2,000
 * topics. The order here is the order a host should show them in.
 */
import type { MaporaDocument } from '@mapora/core';
import {
  horizontalLayout,
  outlineLayout,
  radialLayout,
  treeDownLayout,
  type Layout,
  type Measure,
} from '@mapora/layout';
import { decoratedMeasure } from '@mapora/render';

export type LayoutName = 'horizontal' | 'treeDown' | 'outline' | 'radial';

/** Sized by the flat estimate - for tests and anything without a canvas. */
const ESTIMATED: Measure = decoratedMeasure();

/**
 * Every engine is measured with `decoratedMeasure` rather than its default.
 *
 * A priority badge, a tag chip row and a progress bar all take room inside the
 * box, and the layout is what decides how big a box is. Measuring without them
 * puts the decorations on top of the topic's own text - and widening the box at
 * draw time instead is not an option, because siblings sit 12px apart and the
 * overflow would land on a neighbour.
 *
 * `MapView` passes a measure backed by real fonts (ADR-0018). The default is
 * the estimate, so a caller with no canvas still gets decorated boxes.
 */
export const LAYOUTS: Readonly<
  Record<LayoutName, (document: MaporaDocument, measure?: Measure) => Layout>
> = {
  horizontal: (document, measure = ESTIMATED) => horizontalLayout(document, measure),
  treeDown: (document, measure = ESTIMATED) => treeDownLayout(document, measure),
  outline: (document, measure = ESTIMATED) => outlineLayout(document, measure),
  radial: (document, measure = ESTIMATED) => radialLayout(document, measure),
};

/** Human labels, kept beside the registry so a host cannot miss one. */
export const LAYOUT_LABELS: Readonly<Record<LayoutName, string>> = {
  horizontal: 'left/right',
  treeDown: 'tree-down',
  outline: 'outline',
  radial: 'radial',
};

export const LAYOUT_ORDER: readonly LayoutName[] = [
  'horizontal',
  'treeDown',
  'outline',
  'radial',
];

/** ADR-0017. */
export const DEFAULT_LAYOUT: LayoutName = 'horizontal';

export function isLayoutName(value: string): value is LayoutName {
  return Object.prototype.hasOwnProperty.call(LAYOUTS, value);
}
