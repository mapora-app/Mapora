/**
 * @mapora/render - canvas renderer, spatial index and camera.
 *
 * AGPL-3.0: this is the application, not the interop surface. See
 * docs/06-licensing.md.
 */
export {
  DARK_THEME,
  LIGHT_THEME,
  collapseBadgeOf,
  decoratedMeasure,
  drawMap,
  fieldChip,
  HANDLE_RADIUS_PX,
  hasNote,
  attachmentBadgeOf,
  boundaryRects,
  imageRectOf,
  linkBadgeOf,
  showHereBadgeOf,
  relationHandles,
  relationLabelPlate,
  textBoxOf,
  type Badge,
  type DrawContext,
  type DrawOptions,
  type DrawStats,
  type LabelPlate,
  type MeasureContext,
  type TextAlign,
  type TextBox,
  type TextBaseline,
  type Theme,
  type WorldRect,
} from './draw.ts';

export {
  ESTIMATED_TEXT,
  LABEL_FONT_SIZE,
  LABEL_LINE_HEIGHT,
  LABEL_MAX_WIDTH,
  LABEL_TEXT_WIDTH,
  TextMeasurer,
  breakLines,
  estimatedWidth,
  type LabelLines,
  type WidthOf,
} from './label.ts';

export {
  STOCK_MARKERS,
  drawMarker,
  markerShapeOf,
  type MarkerShape,
  type MarkerSymbol,
  type StockMarker,
} from './markers.ts';

export { relationAt, type RelationHit } from './relation-hit.ts';

export {
  BOUNDARY_SHAPES,
  PALETTE,
  TOPIC_SHAPES,
  branchColours,
  colourOf,
  isLight,
  lookOf,
  textOn,
  type Boundary,
  type BoundaryShape,
  type TopicLook,
  type TopicShape,
} from './topic-style.ts';

export {
  PRINT_THEME,
  SvgContext,
  escapeXml,
  mapToSvg,
  type PrintedImage,
  type PrintedMap,
} from './svg.ts';

export { baseDirectionOf, type TextDirection } from './text.ts';

export { EdgeRouter, quadraticAt, relationPath, type EdgeRouting } from './route.ts';

export { SpatialIndex, boxesOf, indexOf, type Box } from './spatial.ts';

export {
  FIT_MAX_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  clampScale,
  createViewport,
  fitTo,
  pan,
  resize,
  screenToWorld,
  visibleWorld,
  worldToScreen,
  zoomAt,
  type Point,
  type Rect,
  type Viewport,
} from './viewport.ts';
