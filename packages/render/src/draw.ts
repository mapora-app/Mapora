/**
 * The canvas renderer.
 *
 * The drawing surface arrives as a parameter, described by the smallest
 * structural interface this module actually uses. A real
 * `CanvasRenderingContext2D` satisfies it, and so does a recording fake - which
 * is how culling, level-of-detail and draw order are tested without a browser.
 *
 * Culling is not an optimisation here, it is the design: repaint cost tracks
 * the VIEWPORT, not the document. A 10,000-topic map showing forty topics draws
 * forty.
 */
import {
  countsTicks,
  formatMinutes,
  habitGoal,
  habitStreak,
  linkKind,
  revealInvisible,
  timeGoal,
  timeSummary,
  type MaporaDocument,
  type FieldDefinition,
  type FieldValue,
  type PlainDate,
  type RelationId,
  type Topic,
  type TopicId,
  type TopicImage,
} from '@mapora/core';
import type { Layout, LayoutFlow, LayoutNode, Measure } from '@mapora/layout';
import {
  ESTIMATED_TEXT,
  LABEL_FONT_SIZE,
  LABEL_LINE_HEIGHT,
  LABEL_PAD_X,
  LABEL_PAD_Y,
  type TextMeasurer,
} from './label.ts';
import type { SpatialIndex } from './spatial.ts';
import { EdgeRouter, quadraticAt, relationPath, type EdgeRouting } from './route.ts';
import { drawMarker, markerShapeOf } from './markers.ts';
import {
  branchColours,
  lookOf,
  textOn,
  type Boundary,
  type TopicLook,
} from './topic-style.ts';
import type { DrawContext } from './context.ts';
import { baseDirectionOf } from './text.ts';
import { visibleWorld, type Point, type Rect, type Viewport } from './viewport.ts';

export type { DrawContext, TextAlign, TextBaseline } from './context.ts';

export interface Theme {
  readonly background: string;
  readonly nodeFill: string;
  readonly rootFill: string;
  readonly nodeStroke: string;
  readonly selectedStroke: string;
  readonly text: string;
  readonly rootText: string;
  readonly edge: string;
  readonly fontFamily: string;

  /** Cross-tree relations, drawn unlike branches so they read as not-the-tree. */
  readonly relation: string;
  readonly relationText: string;
  /** Tag chips, and the plate behind a relation's label. */
  readonly chipFill: string;
  readonly chipText: string;
  readonly progressTrack: string;
  readonly progressFill: string;
  /** Priority 1 through 5, most urgent first. */
  readonly priority: readonly [string, string, string, string, string];
  readonly priorityText: string;
  /** The folded corner that says a topic has a note. */
  readonly noteMark: string;
  /** The ring around a topic a search matched. */
  readonly match: string;
  /** A topic shown from a linked map: here to read, not this map's own. */
  readonly elsewhereFill: string;
}

export const LIGHT_THEME: Theme = {
  background: '#fbfaf8',
  nodeFill: '#ffffff',
  rootFill: '#2f6f4f',
  nodeStroke: '#d6d2cb',
  selectedStroke: '#2f6f4f',
  text: '#23201c',
  rootText: '#ffffff',
  edge: '#c9c4bb',
  fontFamily:
    'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  relation: '#7a74c9',
  relationText: '#4a4580',
  chipFill: '#efebe3',
  chipText: '#5c564c',
  progressTrack: '#e8e3da',
  progressFill: '#2f6f4f',
  priority: ['#b4392c', '#c2662a', '#b08a16', '#3f7fa3', '#8b857a'],
  priorityText: '#ffffff',
  noteMark: '#b3ab9e',
  match: '#e0a400',
  elsewhereFill: '#f4f1ec',
};

export const DARK_THEME: Theme = {
  background: '#17181a',
  nodeFill: '#232528',
  rootFill: '#4e9c73',
  nodeStroke: '#34373c',
  selectedStroke: '#6fcf97',
  text: '#e8e6e3',
  rootText: '#10110f',
  edge: '#3a3d42',
  fontFamily: LIGHT_THEME.fontFamily,
  relation: '#9a93ea',
  relationText: '#c2bdf5',
  chipFill: '#2b2e33',
  chipText: '#b5b0a7',
  progressTrack: '#2d3034',
  progressFill: '#6fcf97',
  priority: ['#e0756f', '#e0945a', '#d8bb6a', '#72aed0', '#8d877c'],
  priorityText: '#14150f',
  noteMark: '#7a756c',
  match: '#e8c35a',
  elsewhereFill: '#1d1f22',
};

export interface DrawOptions {
  readonly theme?: Theme;
  readonly selected?: ReadonlySet<TopicId>;
  /** Extra world margin so a node half off-screen still draws. */
  readonly marginPx?: number;
  /** How branches get from parent to child. Default `straight`. */
  readonly routing?: EdgeRouting;
  /** Draw task priority, progress, markers, tag chips and the note mark. Default true. */
  readonly decorations?: boolean;
  /** Tag id -> label, for the chips. Without it, tags are not drawn. */
  readonly tagLabels?: ReadonlyMap<string, string>;
  /** Drawn faded: it is being dragged and is not where it will end up. */
  readonly dragging?: TopicId;
  /** Drawn with an accent outline: dropping here is what would happen. */
  readonly dropTarget?: TopicId;
  /** Ringed: what a search found. */
  readonly highlighted?: ReadonlySet<TopicId>;
  /** Drawn heavier, its label outlined: the relation that is selected. */
  readonly selectedRelation?: RelationId;
  /**
   * A relation being made: a curve from `from` to `to`, a topic's centre or
   * the pointer. Pass the topic it would join as `dropTarget` to outline it.
   */
  readonly linkPreview?: { readonly from: TopicId; readonly to: Point };
  /**
   * Where a dragged topic would go among its new siblings: a line drawn in the
   * gap, so "before this one" reads differently from "under this one", which
   * outlines the topic instead (`dropTarget`).
   */
  readonly dropLine?: { readonly from: Point; readonly to: Point };
  /**
   * The viewer's today, for habit streaks. The renderer has no clock - and
   * should not: "today" depends on where the person is.
   */
  readonly today?: PlainDate;
  /**
   * Topics shown from a linked map - drawn dashed and paler, so what belongs
   * to this map and what is only shown in it never look the same.
   */
  readonly fromElsewhere?: (id: TopicId) => boolean;
  /** Topics whose linked map is shown under them: their toggle points down. */
  readonly shownHere?: ReadonlySet<TopicId>;
  /**
   * Topics whose progress is what their subtopics add up to, not what was
   * set on them (ADR-0028): the bar is outlined and its fill lighter, so a
   * rolled-up figure is never mistaken for one somebody typed.
   */
  readonly rolledUp?: ReadonlySet<TopicId>;
  /**
   * A topic's picture, ready to draw - something the context's `drawImage`
   * takes - or `'missing'` when its file is nowhere, or `undefined` while it
   * is still being read. The renderer reads no files: it draws what it is
   * handed, and a frame for the rest.
   */
  readonly imageOf?: (image: TopicImage) => object | 'missing' | undefined;
  /**
   * The measurer the layout was sized with. It MUST be the same one: the
   * lines drawn are the lines it measured, and a box sized by anything else
   * may not hold them. Defaults to the flat estimate, for Node and tests.
   */
  readonly text?: TextMeasurer;
}

export interface DrawStats {
  readonly nodesDrawn: number;
  readonly nodesCulled: number;
  readonly edgesDrawn: number;
  readonly relationsDrawn: number;
  /** Which level of detail was used, chosen from the current scale. */
  readonly detail: 'dots' | 'boxes' | 'full';
}

// ---- decoration metrics ----
//
// These are shared between `decoratedMeasure` and the drawing code below, because
// a box whose size was measured without its decorations gets them drawn on top
// of its text. Sibling boxes sit only 12px apart by default, so anything drawn
// OUTSIDE a box lands on a neighbour - every decoration therefore lives inside
// the box, and the box is measured large enough to hold it.

/** Width the priority badge claims at the left of a box. */
const PRIORITY_WIDTH = 22;
/** Height the row of markers and tag chips claims at the bottom of a box. */
const ROW_HEIGHT = 16;
/** Where that row starts, inside the box's left edge. */
const ROW_PAD = 7;
/** A marker's square, and the distance from one marker to the next. */
const MARKER_SIZE = 12;
const MARKER_STEP = 15;
/** Height the progress bar claims at the bottom of a box. */
const PROGRESS_HEIGHT = 7;
/** The note mark's folded corner. */
const NOTE_FOLD = 7;
/** Space around a topic's picture, which sits above its label. */
const IMAGE_PAD = 6;
/**
 * A box wide enough for `n` markers: the row's start, the markers, and the 5px
 * the drawing keeps clear of the right edge - plus one spare pixel, so a box
 * centred on a fractional x does not lose its last marker to rounding.
 */
function markersWidth(n: number): number {
  return ROW_PAD + n * MARKER_STEP - (MARKER_STEP - MARKER_SIZE) + 5 + 1;
}

function hasTags(topic: Topic): boolean {
  return topic.tags !== undefined && topic.tags.length > 0;
}

function hasMarkers(topic: Topic): boolean {
  return topic.markers !== undefined && topic.markers.length > 0;
}

function hasFields(topic: Topic): boolean {
  return topic.fields !== undefined && Object.keys(topic.fields).length > 0;
}

function hasLink(topic: Topic): boolean {
  return topic.link !== undefined;
}

function hasAttachments(topic: Topic): boolean {
  return topic.attachments !== undefined && topic.attachments.length > 0;
}

/** Height a topic's picture claims at the top of its box: the picture and the space above it. */
function imageBlock(topic: Topic | undefined): number {
  return topic?.image === undefined ? 0 : topic.image.height + IMAGE_PAD;
}

/** Marks before the markers: a link's, a map link's "show here", and the attachments'. */
function leadingMarks(topic: Topic): number {
  const link = !hasLink(topic) ? 0 : linkKind(topic.link!.href) === 'map' ? 2 : 1;
  return link + (hasAttachments(topic) ? 1 : 0);
}

/**
 * A link, markers, counters and habits, and tags share one row: all short,
 * and two rows is a tall box.
 */
function hasRow(topic: Topic): boolean {
  return (
    hasLink(topic) ||
    hasAttachments(topic) ||
    hasTags(topic) ||
    hasMarkers(topic) ||
    hasFields(topic)
  );
}

/** Where the line from `box`'s centre towards `toward`'s leaves `box`'s edge. */
function edgeOfBox(box: LayoutNode, toward: LayoutNode): Point {
  const dx = toward.x - box.x;
  const dy = toward.y - box.y;
  if (dx === 0 && dy === 0) return { x: box.x, y: box.y };
  const sx = dx === 0 ? Infinity : box.width / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : box.height / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: box.x + dx * s, y: box.y + dy * s };
}

/** Room a boundary leaves around what it holds: under half the 12px between siblings. */
const BOUNDARY_PAD = 5;

/**
 * Every boundary's rectangle, outermost first: around its topic and every
 * topic shown under it, and around any boundary inside it with room to spare.
 * Exported for tests.
 */
export function boundaryRects(
  layout: Layout,
  document: MaporaDocument,
): { readonly id: TopicId; readonly rect: Rect; readonly boundary: Boundary }[] {
  const withBoundary = document.topics.filter((t) => lookOf(t).boundary !== undefined);
  if (withBoundary.length === 0) return [];
  const children = new Map<TopicId, TopicId[]>();
  for (const node of layout.nodes.values()) {
    if (node.parent === null) continue;
    const list = children.get(node.parent);
    if (list === undefined) children.set(node.parent, [node.id]);
    else list.push(node.id);
  }
  const rects = new Map<TopicId, Rect>();
  const placed = withBoundary
    .map((t) => layout.nodes.get(t.id))
    .filter((n): n is LayoutNode => n !== undefined)
    // Deepest first, so a boundary inside another is known when the outer one is sized.
    .sort((a, b) => b.depth - a.depth);
  for (const node of placed) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const stack: TopicId[] = [node.id];
    while (stack.length > 0) {
      const id = stack.pop()!;
      const inner = id === node.id ? undefined : rects.get(id);
      const n = layout.nodes.get(id)!;
      const box = inner ?? {
        minX: n.x - n.width / 2,
        minY: n.y - n.height / 2,
        maxX: n.x + n.width / 2,
        maxY: n.y + n.height / 2,
      };
      minX = Math.min(minX, box.minX);
      minY = Math.min(minY, box.minY);
      maxX = Math.max(maxX, box.maxX);
      maxY = Math.max(maxY, box.maxY);
      for (const child of children.get(id) ?? []) stack.push(child);
    }
    rects.set(node.id, {
      minX: minX - BOUNDARY_PAD,
      minY: minY - BOUNDARY_PAD,
      maxX: maxX + BOUNDARY_PAD,
      maxY: maxY + BOUNDARY_PAD,
    });
  }
  return placed
    .slice()
    .reverse()
    .map((node) => ({
      id: node.id,
      rect: rects.get(node.id)!,
      boundary: lookOf(document.topics.find((t) => t.id === node.id)).boundary!,
    }));
}

function traceBoundary(context: DrawContext, r: Rect, shape: Boundary['shape']): void {
  const width = r.maxX - r.minX;
  const height = r.maxY - r.minY;
  if (shape !== 'wavy') {
    roundedRect(context, r.minX, r.minY, width, height, shape === 'rectangle' ? 3 : 14);
    return;
  }
  // Small even bumps round all four sides.
  const bump = 3;
  const sides: [number, number, number, number, number, number][] = [
    [r.minX, r.minY, r.maxX, r.minY, 0, -bump],
    [r.maxX, r.minY, r.maxX, r.maxY, bump, 0],
    [r.maxX, r.maxY, r.minX, r.maxY, 0, bump],
    [r.minX, r.maxY, r.minX, r.minY, -bump, 0],
  ];
  context.beginPath();
  context.moveTo(r.minX, r.minY);
  for (const [x0, y0, x1, y1, ox, oy] of sides) {
    const length = Math.hypot(x1 - x0, y1 - y0);
    const count = Math.max(2, Math.round(length / 14));
    for (let i = 0; i < count; i++) {
      const t0 = i / count;
      const t1 = (i + 1) / count;
      const mx = x0 + (x1 - x0) * ((t0 + t1) / 2) + ox;
      const my = y0 + (y1 - y0) * ((t0 + t1) / 2) + oy;
      context.quadraticCurveTo(mx, my, x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1);
    }
  }
  context.closePath();
}

/** A topic's outline, by its shape - see `TopicLook`. */
function traceShape(context: DrawContext, node: LayoutNode, look: TopicLook): void {
  const x = node.x - node.width / 2;
  const y = node.y - node.height / 2;
  const radius =
    look.shape === 'rectangle'
      ? 2
      : look.shape === 'capsule'
        ? node.height / 2
        : Math.min(10, node.height / 3);
  roundedRect(context, x, y, node.width, node.height, Math.min(radius, node.width / 2));
}

/** A rectangle in world coordinates. */
export interface WorldRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where a topic's link is drawn - first in its row, a marker's size - or
 * `undefined` for a topic with none. Exported because MapView follows a link
 * on a click there: two copies would let the drawn mark and the clickable one
 * drift apart.
 */
export function linkBadgeOf(
  node: LayoutNode,
  topic: Topic | undefined,
): WorldRect | undefined {
  if (topic === undefined || !hasLink(topic)) return undefined;
  const box = textBoxOf(node, topic);
  return {
    x: node.x - node.width / 2 + ROW_PAD,
    y: box.y + box.height + 1,
    width: MARKER_SIZE,
    height: MARKER_SIZE,
  };
}

/**
 * Where a map link's "show here" toggle is drawn - just after its link mark -
 * or `undefined` for a topic without a link to a MAP. Exported for MapView's
 * clicks, like `linkBadgeOf`.
 */
export function showHereBadgeOf(
  node: LayoutNode,
  topic: Topic | undefined,
): WorldRect | undefined {
  const link = linkBadgeOf(node, topic);
  if (link === undefined || linkKind(topic!.link!.href) !== 'map') return undefined;
  return { ...link, x: link.x + MARKER_STEP };
}

/**
 * Where a topic's attachments mark is drawn - after its link marks - or
 * `undefined` for a topic with none. Exported for MapView's clicks.
 */
export function attachmentBadgeOf(
  node: LayoutNode,
  topic: Topic | undefined,
): WorldRect | undefined {
  if (topic === undefined || !hasAttachments(topic)) return undefined;
  const box = textBoxOf(node, topic);
  return {
    x: node.x - node.width / 2 + ROW_PAD + (leadingMarks(topic) - 1) * MARKER_STEP,
    y: box.y + box.height + 1,
    width: MARKER_SIZE,
    height: MARKER_SIZE,
  };
}

/** Where a topic's picture is drawn, or `undefined` for a topic without one. */
export function imageRectOf(
  node: LayoutNode,
  topic: Topic | undefined,
): WorldRect | undefined {
  const image = topic?.image;
  if (image === undefined) return undefined;
  return {
    x: node.x - image.width / 2,
    y: node.y - node.height / 2 + IMAGE_PAD,
    width: image.width,
    height: image.height,
  };
}

/** The toggle: a chevron, right while the linked map is hidden, down while it shows. */
function drawShowHereMark(
  context: DrawContext,
  at: WorldRect,
  open: boolean,
  colour: string,
): void {
  const { x, y, width: size } = at;
  const c = size / 2;
  context.strokeStyle = colour;
  context.lineWidth = 1.5;
  context.beginPath();
  if (open) {
    context.moveTo(x + 2.5, y + c - 2);
    context.lineTo(x + c, y + c + 2.5);
    context.lineTo(x + size - 2.5, y + c - 2);
  } else {
    context.moveTo(x + c - 2, y + 2.5);
    context.lineTo(x + c + 2.5, y + c);
    context.lineTo(x + c - 2, y + size - 2.5);
  }
  context.stroke();
}

/** The link mark: an arrow leaving a box, for "this leads somewhere else". */
function drawLinkMark(context: DrawContext, at: WorldRect, colour: string): void {
  const { x, y, width: size } = at;
  context.strokeStyle = colour;
  context.lineWidth = 1.3;
  roundedRect(context, x + 0.65, y + 0.65, size - 1.3, size - 1.3, 2.5);
  context.stroke();
  context.beginPath();
  context.moveTo(x + 3.5, y + size - 3.5);
  context.lineTo(x + size - 3.5, y + 3.5);
  context.moveTo(x + size - 7.5, y + 3.5);
  context.lineTo(x + size - 3.5, y + 3.5);
  context.lineTo(x + size - 3.5, y + 7.5);
  context.stroke();
}

/** The attachments mark: a paperclip, for "files are kept with this". */
function drawAttachmentMark(context: DrawContext, at: WorldRect, colour: string): void {
  const { x, y, width: size } = at;
  const left = x + 3.2;
  const right = x + size - 3.2;
  const middle = x + size / 2;
  context.strokeStyle = colour;
  context.lineWidth = 1.3;
  context.beginPath();
  // Down the inner wire, round the bottom, up the outer one, over the top
  // and back down: a clip, in three bends.
  context.moveTo(middle, y + 4.5);
  context.lineTo(middle, y + size - 3.5);
  context.quadraticCurveTo(middle, y + size - 1, left + 2, y + size - 1);
  context.quadraticCurveTo(left, y + size - 1, left, y + size - 3.5);
  context.lineTo(left, y + 3);
  context.quadraticCurveTo(left, y + 0.6, (left + right) / 2, y + 0.6);
  context.quadraticCurveTo(right, y + 0.6, right, y + 3);
  context.lineTo(right, y + size - 4.5);
  context.stroke();
}

/** A label short enough for a chip: a long one would push everything after it off the box. */
function chipLabel(label: string): string {
  return [...label].length > 14 ? `${[...label].slice(0, 13).join('')}…` : label;
}

/**
 * A field's chip: "Push-ups 12", or a habit's streak - "Run 5d", "Gym 3w" -
 * `done` when today is ticked, so it can be told apart at a glance. Time is
 * this period's against the goal - "Spanish 3h20/5h wk" - `done` once it is
 * reached, and marked with a dot while its timer runs.
 */
export function fieldChip(
  field: FieldDefinition,
  value: FieldValue,
  today: PlainDate | undefined,
): { readonly text: string; readonly done: boolean } {
  const label = chipLabel(field.label);
  if ('count' in value) return { text: `${label} ${value.count}`, done: false };
  if ('logged' in value) {
    const running = value.running !== undefined ? '● ' : '';
    if (today === undefined || field.kind !== 'time')
      return { text: `${running}${label}`, done: false };
    const goal = timeGoal(field);
    const spent = timeSummary(value.logged, today, goal);
    const target = spent.goal !== undefined ? `/${formatMinutes(spent.goal)}` : '';
    return {
      text: `${running}${label} ${formatMinutes(spent.thisPeriod)}${target} ${PERIOD[goal.per]}`,
      done: spent.met,
    };
  }
  if (today === undefined || field.kind !== 'habit') return { text: label, done: false };
  const goal = habitGoal(field);
  const streak = habitStreak(value.done, today, goal);
  // Several a day: how today is going is what is worth a glance - "Water 3/8",
  // green once it is made. Otherwise the streak, in its own unit.
  if (countsTicks(goal)) {
    return {
      text: `${label} ${streak.today}/${goal.times}`,
      done: streak.today >= goal.times,
    };
  }
  return { text: `${label} ${streak.current}${UNIT[goal.per]}`, done: streak.doneToday };
}

/** A streak's unit, as short as a chip needs: 3d, 2w, 4mo, 1y. */
const UNIT = { day: 'd', week: 'w', month: 'mo', year: 'y' } as const;

/** The period a time chip counts over, as short as a chip needs. */
const PERIOD = { day: 'today', week: 'wk', month: 'mo', year: 'yr' } as const;

/** A note of nothing but whitespace is not worth a mark. */
export function hasNote(topic: Topic): boolean {
  return topic.note?.some((run) => run.t.trim() !== '') === true;
}

/** Where a topic's label sits inside its box, in world coordinates. */
export interface TextBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly lineHeight: number;
  /** Space between the text and the area's edge - the editor's padding. */
  readonly padX: number;
  readonly padY: number;
}

/**
 * The label's area, with the decoration rows taken off.
 *
 * Exported because the in-canvas editor has to sit exactly where the label is
 * drawn. Two copies of this arithmetic would drift the moment a decoration
 * changes size, and the symptom would be an edit box that does not line up
 * with the text it replaces.
 */
export function textBoxOf(node: LayoutNode, topic: Topic | undefined): TextBox {
  const left = node.x - node.width / 2;
  const right = node.x + node.width / 2;
  const top = node.y - node.height / 2;
  const bottom = node.y + node.height / 2;

  const progressRow = topic?.task?.progress !== undefined ? PROGRESS_HEIGHT : 0;
  const row = topic !== undefined && hasRow(topic) ? ROW_HEIGHT : 0;
  const textBottom = bottom - progressRow - row;
  const textLeft = left + (topic?.task?.priority !== undefined ? PRIORITY_WIDTH : 0);
  // Below the picture, when there is one.
  const textTop = top + imageBlock(topic);

  return {
    x: textLeft,
    y: textTop,
    width: right - textLeft,
    height: textBottom - textTop,
    // Fixed. It used to be 0.42 of the area's height, so a box the layout made
    // taller for wrapped lines drew ONE line in a bigger font instead.
    fontSize: LABEL_FONT_SIZE,
    lineHeight: LABEL_LINE_HEIGHT,
    padX: LABEL_PAD_X,
    padY: LABEL_PAD_Y,
  };
}

/**
 * The label's box from `text`, plus room for whatever this topic carries.
 *
 * Pass it to a layout engine as its `Measure`, and pass the same `text` to
 * `drawMap`. Keeping it here rather than in `layout` is deliberate: the space
 * a badge needs is a fact about how this renderer draws it, and `layout` is
 * Apache-licensed interop that should not have to know.
 */
/**
 * What a measure may look up beyond the topic: the map's field definitions,
 * for a counter's or habit's chip, and the viewer's today, for a streak.
 * Called at measure time, so it answers for the document being laid out.
 */
export type MeasureContext = () => {
  readonly fields?: MaporaDocument['fields'];
  readonly today?: PlainDate;
};

export function decoratedMeasure(
  text: TextMeasurer = ESTIMATED_TEXT,
  context?: MeasureContext,
): Measure {
  return (topic) => {
    // Sized for what is drawn: characters that do not show, written out, and
    // in the weight it is drawn in.
    let { width, height } = text.labelSize(
      revealInvisible(topic.text.map((run) => run.t).join('')),
      lookOf(topic).bold,
    );
    if (topic.task?.priority !== undefined) width += PRIORITY_WIDTH;
    if (hasRow(topic)) height += ROW_HEIGHT;
    if (topic.task?.progress !== undefined) height += PROGRESS_HEIGHT;
    if (topic.image !== undefined) {
      height += imageBlock(topic);
      width = Math.max(width, topic.image.width + 2 * IMAGE_PAD);
    }
    // Wide enough for every marker, and every counter and habit. Tag chips
    // are still clipped at the edge - their width needs the document's
    // labels, and widening for them would move every tagged map - but a
    // marker or a count is lost if it is the one that does not show. A short
    // name with two counters showed none: the first chip alone was wider
    // than the box.
    // The link and the paperclip take a marker's place each, first in the row.
    const marks = leadingMarks(topic) + (topic.markers?.length ?? 0);
    let row = marks > 0 ? markersWidth(marks) : 0;
    if (hasFields(topic) && context !== undefined) {
      const { fields, today } = context();
      row = row === 0 ? ROW_PAD + 6 : row + 3; // the 6: right margin and spare pixel
      for (const [id, value] of Object.entries(topic.fields!)) {
        const field = fields?.[id];
        if (field === undefined) continue;
        row += 9 + text.width(fieldChip(field, value, today).text, 10) + 4;
      }
      row -= 4;
    }
    width = Math.max(width, row);
    return { width, height };
  };
}

/** A collapsed topic's "+N" marker: a circle, in world coordinates. */
export interface Badge {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

const BADGE_RADIUS = 9;
const BADGE_GAP = 3;

/**
 * Where a collapsed topic's marker sits: just outside its box, on the side its
 * children would grow - so it points at what is folded away. Outline is the
 * exception: its children grow below, and the left edge is where the line in
 * from the parent arrives, so the marker goes after the text instead.
 *
 * Exported because MapView hit-tests clicks with the same geometry; two
 * copies would let the drawn circle and the clickable one drift apart.
 */
export function collapseBadgeOf(node: LayoutNode, flow: LayoutFlow): Badge {
  const r = BADGE_RADIUS;
  const out = BADGE_GAP + r;
  switch (flow) {
    case 'top-down':
      return { x: node.x, y: node.y + node.height / 2 + out, r };
    case 'outline':
      return { x: node.x + node.width / 2 + out, y: node.y, r };
    case 'radial': {
      // Outward from the centre: where that ray leaves the box GROWN by the
      // marker's clearance. Every point on the grown box is at least that far
      // from the real one. An earlier version stepped a fixed distance past
      // where the ray left the real box, which along a shallow exit is less
      // than that distance AWAY from it - the marker clipped its own box.
      const angle = node.parent === null ? 0 : (node.angle ?? 0);
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const along = Math.min(
        ux === 0 ? Number.POSITIVE_INFINITY : (node.width / 2 + out) / Math.abs(ux),
        uy === 0 ? Number.POSITIVE_INFINITY : (node.height / 2 + out) / Math.abs(uy),
      );
      return { x: node.x + ux * along, y: node.y + uy * along, r };
    }
    case 'left-right':
      return node.side === 'left'
        ? { x: node.x - node.width / 2 - out, y: node.y, r }
        : { x: node.x + node.width / 2 + out, y: node.y, r };
  }
}

/** Below these scales, text and then boxes stop being worth drawing. */
const TEXT_SCALE = 0.45;
const BOX_SCALE = 0.12;

function labelOf(document: MaporaDocument, id: TopicId): string {
  const topic = document.topics.find((t) => t.id === id);
  return revealInvisible(topic?.text.map((run) => run.t).join('') ?? '');
}

/** How much to round an orthogonal elbow. Purely cosmetic. */
const CORNER_RADIUS = 8;

/**
 * Trace a polyline into the current path, rounding its interior corners.
 *
 * Rounded rather than mitred because a right angle at every turn makes a dense
 * map look like a circuit diagram, and the radius collapses automatically on
 * short segments so a tight elbow stays a corner instead of becoming a blob.
 */
function tracePolyline(
  context: DrawContext,
  points: readonly Point[],
  radius: number,
): void {
  if (points.length < 2) return;
  const first = points[0]!;
  context.moveTo(first.x, first.y);

  for (let i = 1; i < points.length - 1; i++) {
    const previous = points[i - 1]!;
    const corner = points[i]!;
    const next = points[i + 1]!;
    const inLength = Math.hypot(corner.x - previous.x, corner.y - previous.y);
    const outLength = Math.hypot(next.x - corner.x, next.y - corner.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    if (!(r > 0.5)) {
      context.lineTo(corner.x, corner.y);
      continue;
    }
    const enter = (inLength - r) / inLength;
    const exit = r / outLength;
    context.lineTo(
      previous.x + (corner.x - previous.x) * enter,
      previous.y + (corner.y - previous.y) * enter,
    );
    context.quadraticCurveTo(
      corner.x,
      corner.y,
      corner.x + (next.x - corner.x) * exit,
      corner.y + (next.y - corner.y) * exit,
    );
  }

  const last = points[points.length - 1]!;
  context.lineTo(last.x, last.y);
}

function roundedRect(
  context: DrawContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

/**
 * Topic lookup, cached per document version.
 *
 * Decorations need a topic's task fields and tags, which means a lookup by id,
 * and building that index inside the draw call costs O(document) EVERY FRAME.
 * At 10,000 topics that measured 3.55 ms to draw seven visible nodes - the
 * exact failure this renderer is built to avoid, since repaint cost is supposed
 * to track the viewport and not the document.
 *
 * A `WeakMap` keyed on the document fixes it without changing any signature:
 * documents are immutable and `apply` returns a new one per edit, so the index
 * is built once per VERSION and reused across every pan, zoom and repaint of
 * it. The old document becomes garbage and takes its index with it.
 */
const TOPIC_INDEX = new WeakMap<MaporaDocument, Map<TopicId, Topic>>();

function topicIndexOf(document: MaporaDocument): Map<TopicId, Topic> {
  let index = TOPIC_INDEX.get(document);
  if (index === undefined) {
    index = new Map(document.topics.map((topic) => [topic.id, topic]));
    TOPIC_INDEX.set(document, index);
  }
  return index;
}

function tagLabelsOf(document: MaporaDocument): ReadonlyMap<string, string> | undefined {
  const tags = document.tags;
  if (tags === undefined) return undefined;
  return new Map(Object.entries(tags).map(([id, tag]) => [id, tag.label]));
}

/** The widest a relation's bow can push its curve past its endpoints. */
const MAX_BOW = 90;

const RELATION_FONT_SIZE = 11;
const RELATION_PLATE_HEIGHT = 17;

/** A relation end's drag handle, in screen pixels: constant whatever the zoom. */
export const HANDLE_RADIUS_PX = 5;

/**
 * Where a relation's ends can be grabbed: the points where its curve leaves
 * each box. At the boxes' centres, where the curve starts, a handle would sit
 * on the topic's own name, and a press there could not tell "drag this end"
 * from "drag this topic".
 *
 * Exported for the reason `relationLabelPlate` is: the handle drawn and the
 * handle hit-tested must be the same handle.
 */
export function relationHandles(
  from: LayoutNode,
  to: LayoutNode,
): { readonly from: Point; readonly to: Point } {
  const { start, control, end } = relationPath(from, to);
  const inside = (p: Point, node: LayoutNode): boolean =>
    Math.abs(p.x - node.x) <= node.width / 2 && Math.abs(p.y - node.y) <= node.height / 2;
  const STEPS = 64;
  let out: Point = start;
  for (let i = 0; i <= STEPS; i++) {
    out = quadraticAt(start, control, end, i / STEPS);
    if (!inside(out, from)) break;
  }
  let into: Point = end;
  for (let i = STEPS; i >= 0; i--) {
    into = quadraticAt(start, control, end, i / STEPS);
    if (!inside(into, to)) break;
  }
  return { from: out, to: into };
}

/** A relation's label plate, in world coordinates. */
export interface LabelPlate {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
}

/**
 * Where a relation's label plate sits, for a curve from `start` to `end`.
 *
 * Exported for the reason `textBoxOf` is: clicking a label, and the editor
 * that renames it, must use the geometry the plate is drawn with - two
 * copies would drift, and the click would miss the label it is on.
 */
export function relationLabelPlate(
  start: Point,
  control: Point,
  end: Point,
  label: string,
  text: TextMeasurer,
): LabelPlate {
  const at = quadraticAt(start, control, end, 0.5);
  const width = 11 + text.width(label, RELATION_FONT_SIZE);
  return {
    x: at.x - width / 2,
    y: at.y - RELATION_PLATE_HEIGHT / 2,
    width,
    height: RELATION_PLATE_HEIGHT,
    fontSize: RELATION_FONT_SIZE,
  };
}

/**
 * Relations: the labelled, directional, cross-tree links.
 *
 * Drawn after the nodes rather than before, unlike branches. A branch
 * disappearing under the boxes it joins is correct - it IS the join. A relation
 * is an assertion about two topics that happen to sit wherever the layout put
 * them, and hiding it under an unrelated box in between loses it entirely.
 */
function drawRelations(
  context: DrawContext,
  layout: Layout,
  document: MaporaDocument,
  rect: Rect,
  theme: Theme,
  detail: DrawStats['detail'],
  k: number,
  text: TextMeasurer,
  selected: RelationId | undefined,
  dpr: number,
): number {
  const labelled: {
    label: string;
    plate: LabelPlate;
    angle: number;
    tip: Point;
    selected: boolean;
  }[] = [];
  let drawn = 0;
  let selectedCurve: { start: Point; control: Point; end: Point } | undefined;
  let selectedEnds: { readonly from: Point; readonly to: Point } | undefined;

  context.strokeStyle = theme.relation;
  context.lineWidth = Math.max(1.5 / k, 1.5);
  context.beginPath();

  for (const relation of document.relations ?? []) {
    const from = layout.nodes.get(relation.from);
    const to = layout.nodes.get(relation.to);
    if (from === undefined || to === undefined) continue;

    // Reject on the SEGMENT's box, inflated by the bow - not on whether either
    // endpoint is visible. A relation with both ends off-screen can still cross
    // the middle of the view, and testing endpoints would drop exactly those.
    if (Math.max(from.x, to.x) + MAX_BOW < rect.minX) continue;
    if (Math.min(from.x, to.x) - MAX_BOW > rect.maxX) continue;
    if (Math.max(from.y, to.y) + MAX_BOW < rect.minY) continue;
    if (Math.min(from.y, to.y) - MAX_BOW > rect.maxY) continue;

    const { start, control, end } = relationPath(from, to);
    context.moveTo(start.x, start.y);
    context.quadraticCurveTo(control.x, control.y, end.x, end.y);
    drawn++;
    if (relation.id === selected) {
      selectedCurve = { start, control, end };
      selectedEnds = relationHandles(from, to);
    }

    if (detail === 'full') {
      labelled.push({
        label: relation.label,
        plate: relationLabelPlate(start, control, end, relation.label, text),
        // The tangent at the end is end - control, which is where the arrow
        // has to point for a curve rather than the straight-line direction.
        angle: Math.atan2(end.y - control.y, end.x - control.x),
        tip: end,
        selected: relation.id === selected,
      });
    }
  }
  context.stroke();

  // The selected one again, heavier, over the rest.
  if (selectedCurve !== undefined) {
    const { start, control, end } = selectedCurve;
    context.lineWidth = Math.max(3.5 / k, 3.5);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.quadraticCurveTo(control.x, control.y, end.x, end.y);
    context.stroke();
  }

  // Arrowheads: a relation is directional, and an unmarked line would leave
  // "blocks" and "is blocked by" looking identical.
  context.fillStyle = theme.relation;
  context.beginPath();
  for (const { angle, tip } of labelled) {
    const size = Math.max(9, 9 / k);
    const spread = 0.42;
    context.moveTo(tip.x, tip.y);
    context.lineTo(
      tip.x - size * Math.cos(angle - spread),
      tip.y - size * Math.sin(angle - spread),
    );
    context.lineTo(
      tip.x - size * Math.cos(angle + spread),
      tip.y - size * Math.sin(angle + spread),
    );
    context.closePath();
  }
  context.fill();

  for (const { label, plate, selected: isSelected } of labelled) {
    roundedRect(context, plate.x, plate.y, plate.width, plate.height, plate.height / 2);
    context.fillStyle = theme.chipFill;
    context.fill();
    context.strokeStyle = isSelected ? theme.selectedStroke : theme.relation;
    context.lineWidth = isSelected ? Math.max(2 / k, 2) : Math.max(1 / k, 1);
    context.stroke();

    context.fillStyle = theme.relationText;
    context.font = `${plate.fontSize}px ${theme.fontFamily}`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.direction = baseDirectionOf(label);
    context.fillText(label, plate.x + plate.width / 2, plate.y + plate.height / 2);
  }

  // The selected relation's ends, to be dragged to another topic.
  if (selectedEnds !== undefined) {
    const r = (HANDLE_RADIUS_PX * dpr) / k;
    for (const at of [selectedEnds.from, selectedEnds.to]) {
      traceDisc(context, at, r);
      context.fillStyle = theme.nodeFill;
      context.fill();
      context.strokeStyle = theme.selectedStroke;
      context.lineWidth = (2 * dpr) / k;
      context.stroke();
    }
  }

  return drawn;
}

function traceDisc(context: DrawContext, at: Point, r: number): void {
  context.beginPath();
  context.moveTo(at.x + r, at.y);
  for (let step = 1; step <= 20; step++) {
    const a = (step / 20) * Math.PI * 2;
    context.lineTo(at.x + r * Math.cos(a), at.y + r * Math.sin(a));
  }
  context.closePath();
}

/**
 * Draw the visible part of the map.
 *
 * `labels` lets a caller supply its own text lookup; the default searches the
 * document, which is O(n) per node and therefore fine only for small maps. The
 * dev harness passes a prepared map - see the note in its source.
 */
export function drawMap(
  context: DrawContext,
  layout: Layout,
  index: SpatialIndex,
  viewport: Viewport,
  document: MaporaDocument,
  options: DrawOptions = {},
  labels?: ReadonlyMap<TopicId, string>,
): DrawStats {
  const theme = options.theme ?? LIGHT_THEME;
  const selected = options.selected ?? new Set<TopicId>();
  const margin = options.marginPx ?? 64;
  const decorations = options.decorations ?? true;
  const text = options.text ?? ESTIMATED_TEXT;
  const tagLabels =
    options.tagLabels ?? (decorations ? tagLabelsOf(document) : undefined);
  const legend = document.legend?.markers;
  const fieldDefinitions = document.fields;

  // Built once per document version, not per frame. See `topicIndexOf`.
  const topicOf = (id: TopicId): Topic | undefined => topicIndexOf(document).get(id);

  const deviceWidth = viewport.width * viewport.dpr;
  const deviceHeight = viewport.height * viewport.dpr;

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, deviceWidth, deviceHeight);
  context.fillStyle = theme.background;
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(deviceWidth, 0);
  context.lineTo(deviceWidth, deviceHeight);
  context.lineTo(0, deviceHeight);
  context.closePath();
  context.fill();

  // World -> device in one transform, so everything below is world coordinates.
  const k = viewport.scale * viewport.dpr;
  context.setTransform(
    k,
    0,
    0,
    k,
    deviceWidth / 2 - viewport.centreX * k,
    deviceHeight / 2 - viewport.centreY * k,
  );

  const rect = visibleWorld(viewport, margin);
  const visible = index.query(rect);
  const detail: DrawStats['detail'] =
    viewport.scale < BOX_SCALE ? 'dots' : viewport.scale < TEXT_SCALE ? 'boxes' : 'full';

  // Boundaries first, behind everything: outer ones before the ones inside them.
  const boundaries = boundaryRects(layout, document);
  for (const { rect: b, boundary } of boundaries) {
    traceBoundary(context, b, boundary.shape);
    context.globalAlpha = 0.1;
    context.fillStyle = boundary.colour;
    context.fill();
    context.globalAlpha = 1;
    context.strokeStyle = boundary.colour;
    context.lineWidth = Math.max(1.25 / k, 1.5);
    context.stroke();
  }

  // Edges first, so nodes sit on top of them.
  //
  // The previous version called `quadraticCurveTo` with its control point at
  // the exact midpoint of the two endpoints and called that "a gentle curve".
  // A quadratic whose control point is the midpoint of its endpoints IS the
  // straight segment between them, so it has only ever drawn straight lines.
  // Now straight is chosen rather than arrived at, and `orthogonal` is the
  // alternative.
  const router = new EdgeRouter(layout, options.routing ?? 'straight');
  let edgesDrawn = 0;
  // Each edge in its branch's colour - one path a colour, not one a topic.
  const branches = branchColours(document);
  const byColour = new Map<string, LayoutNode[]>();
  const callouts: LayoutNode[] = [];
  for (const box of visible) {
    const node = layout.nodes.get(box.id);
    if (node === undefined || node.parent === null) continue;
    // A callout hangs off its topic by a dashed line, not a branch.
    if (lookOf(topicOf(node.id)).callout) {
      callouts.push(node);
      continue;
    }
    const colour = branches.get(node.id) ?? theme.edge;
    const list = byColour.get(colour);
    if (list === undefined) byColour.set(colour, [node]);
    else list.push(node);
  }
  for (const [colour, list] of byColour) {
    context.strokeStyle = colour;
    context.lineWidth =
      colour === theme.edge ? Math.max(1 / k, 1.25) : Math.max(1.5 / k, 2);
    context.beginPath();
    for (const node of list) {
      const parent = layout.nodes.get(node.parent!);
      if (parent === undefined) continue;
      tracePolyline(context, router.route(parent, node), CORNER_RADIUS);
      edgesDrawn++;
    }
    context.stroke();
  }
  if (callouts.length > 0) {
    context.strokeStyle = theme.edge;
    context.lineWidth = Math.max(1 / k, 1.25);
    context.setLineDash?.([5, 4]);
    context.beginPath();
    for (const node of callouts) {
      const parent = layout.nodes.get(node.parent!);
      if (parent === undefined) continue;
      const from = edgeOfBox(parent, node);
      const to = edgeOfBox(node, parent);
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      edgesDrawn++;
    }
    context.stroke();
    context.setLineDash?.([]);
  }

  const nodes: LayoutNode[] = [];
  for (const box of visible) {
    const node = layout.nodes.get(box.id);
    if (node !== undefined) nodes.push(node);
  }

  if (detail === 'dots') {
    context.fillStyle = theme.nodeStroke;
    context.beginPath();
    for (const node of nodes) {
      const r = Math.max(2 / k, 3);
      context.moveTo(node.x - r, node.y - r);
      context.lineTo(node.x + r, node.y - r);
      context.lineTo(node.x + r, node.y + r);
      context.lineTo(node.x - r, node.y + r);
      context.closePath();
    }
    context.fill();
  } else {
    for (const node of nodes) {
      const isRoot = node.parent === null;
      const isSelected = selected.has(node.id);
      const isDragging = node.id === options.dragging;
      const isDropTarget = node.id === options.dropTarget;

      // Faded for the whole node, text included: it is not where it will end
      // up, and a solid box under the cursor reads as "already moved".
      context.globalAlpha = isDragging ? 0.4 : 1;

      const look = lookOf(topicOf(node.id));
      const elsewhere = options.fromElsewhere?.(node.id) === true;
      const marked = isDropTarget || isSelected;
      const bare = look.shape === 'underline' || look.shape === 'none';
      traceShape(context, node, look);
      // A bare topic - text only, or underlined - has no box to fill, but a
      // selected one is still outlined, or the selection could not be seen.
      if (!bare) {
        context.fillStyle =
          look.fill ??
          (isRoot
            ? theme.rootFill
            : elsewhere
              ? theme.elsewhereFill
              : look.callout
                ? theme.chipFill
                : theme.nodeFill);
        context.fill();
      }
      if (!bare || marked) {
        context.strokeStyle = marked ? theme.selectedStroke : theme.nodeStroke;
        context.lineWidth = isDropTarget
          ? Math.max(3 / k, 3)
          : isSelected
            ? Math.max(2 / k, 2)
            : Math.max(1 / k, 1);
        if (elsewhere) context.setLineDash?.([4, 3]);
        context.stroke();
        if (elsewhere) context.setLineDash?.([]);
      }
      if (look.shape === 'underline') {
        const y = node.y + node.height / 2 - 1;
        context.beginPath();
        context.moveTo(node.x - node.width / 2, y);
        context.lineTo(node.x + node.width / 2, y);
        context.strokeStyle = look.branch ?? branches.get(node.id) ?? theme.edge;
        context.lineWidth = Math.max(1.5 / k, 2);
        context.stroke();
      }

      // Outside the box by a few pixels, in the 12px between neighbours, so
      // it reads as a mark ON the topic rather than a change to its border.
      if (options.highlighted?.has(node.id) === true) {
        const ring = 3.5;
        roundedRect(
          context,
          node.x - node.width / 2 - ring,
          node.y - node.height / 2 - ring,
          node.width + 2 * ring,
          node.height + 2 * ring,
          Math.min(10, node.height / 3) + ring,
        );
        context.strokeStyle = theme.match;
        context.lineWidth = Math.max(2.5 / k, 2.5);
        context.stroke();
      }

      const folded = layout.hidden.get(node.id);
      if (folded !== undefined) {
        const badge = collapseBadgeOf(node, layout.flow);
        context.beginPath();
        context.moveTo(badge.x + badge.r, badge.y);
        for (let step = 1; step <= 24; step++) {
          const a = (step / 24) * Math.PI * 2;
          context.lineTo(
            badge.x + badge.r * Math.cos(a),
            badge.y + badge.r * Math.sin(a),
          );
        }
        context.closePath();
        context.fillStyle = theme.nodeFill;
        context.fill();
        context.strokeStyle = theme.selectedStroke;
        context.lineWidth = Math.max(1.5 / k, 1.5);
        context.stroke();
        if (detail === 'full') {
          context.fillStyle = theme.selectedStroke;
          context.font = `600 9px ${theme.fontFamily}`;
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.direction = 'ltr';
          context.fillText(folded > 99 ? '99+' : `+${folded}`, badge.x, badge.y);
        }
      }

      if (detail === 'full') {
        const topic = decorations ? topicOf(node.id) : undefined;
        const priority = topic?.task?.priority;
        const progress = topic?.task?.progress;
        const tags = topic !== undefined && hasTags(topic) ? topic.tags : undefined;
        const markers =
          topic !== undefined && hasMarkers(topic) ? topic.markers : undefined;

        const left = node.x - node.width / 2;
        const right = node.x + node.width / 2;
        const top = node.y - node.height / 2;
        const bottom = node.y + node.height / 2;

        // Decorations claim rows off the bottom and a column off the left, the
        // same ones `decoratedSize` measured, so the text gets what is left
        // rather than being written over. `textBoxOf` owns that arithmetic, and
        // the in-canvas editor positions itself with the same call.
        const box = textBoxOf(node, topic);
        const progressRow = progress !== undefined ? PROGRESS_HEIGHT : 0;
        const textBottom = box.y + box.height;
        const textLeft = box.x;

        const look = lookOf(topic ?? topicOf(node.id));
        context.font = `${look.bold ? '600 ' : ''}${box.fontSize}px ${theme.fontFamily}`;
        context.fillStyle =
          look.text ??
          (look.fill !== undefined && look.shape !== 'underline' && look.shape !== 'none'
            ? textOn(look.fill)
            : isRoot && look.shape !== 'underline' && look.shape !== 'none'
              ? theme.rootText
              : theme.text);
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        const label = labels?.get(node.id) ?? labelOf(document, node.id);
        // One direction for the whole label, not per line: a wrapped line of
        // an Arabic sentence that happens to start with a Latin word is still
        // part of a right-to-left paragraph.
        context.direction = baseDirectionOf(label);
        // The lines the layout measured - the same cached object - stacked
        // about the middle of the label area.
        const { lines } = text.label(label, box.fontSize, look.bold);
        const centreX = (textLeft + right) / 2;
        const firstY =
          (box.y + textBottom) / 2 - ((lines.length - 1) * box.lineHeight) / 2;
        for (let i = 0; i < lines.length; i++) {
          context.fillText(lines[i]!, centreX, firstY + i * box.lineHeight);
        }

        if (priority !== undefined) {
          const badge = 16;
          const bx = left + 4;
          const by = (box.y + textBottom) / 2 - badge / 2;
          roundedRect(context, bx, by, badge, badge, 4);
          context.fillStyle = theme.priority[priority - 1] ?? theme.priority[4];
          context.fill();
          context.fillStyle = theme.priorityText;
          context.font = `600 ${Math.round(badge * 0.66)}px ${theme.fontFamily}`;
          context.fillText(String(priority), bx + badge / 2, by + badge / 2);
        }

        // The row: markers first, then tags. Silently clipped rather than
        // overflowing: anything crossing the box's edge would land on a
        // neighbour 12px away.
        let rowX = left + ROW_PAD;
        const rowY = textBottom + 1;
        const chipH = ROW_HEIGHT - 4;
        const picture = imageRectOf(node, topic);
        if (picture !== undefined) {
          const drawn = options.imageOf?.(topic!.image!);
          if (typeof drawn === 'object' && context.drawImage !== undefined) {
            context.drawImage(drawn, picture.x, picture.y, picture.width, picture.height);
          } else {
            // A frame where it will be - or, said in it, why it is not there.
            roundedRect(context, picture.x, picture.y, picture.width, picture.height, 3);
            context.fillStyle = theme.chipFill;
            context.fill();
            if (drawn === 'missing') {
              context.font = `10px ${theme.fontFamily}`;
              context.textAlign = 'center';
              context.textBaseline = 'middle';
              context.direction = 'ltr';
              context.fillStyle = theme.chipText;
              context.fillText(
                'Picture missing',
                picture.x + picture.width / 2,
                picture.y + picture.height / 2,
              );
            }
          }
        }

        const link = linkBadgeOf(node, topic);
        if (link !== undefined && rowX + MARKER_SIZE <= right - 5) {
          drawLinkMark(context, link, isRoot ? theme.rootText : theme.text);
          rowX += MARKER_STEP;
          const toggle = showHereBadgeOf(node, topic);
          if (toggle !== undefined && rowX + MARKER_SIZE <= right - 5) {
            drawShowHereMark(
              context,
              toggle,
              options.shownHere?.has(node.id) === true,
              isRoot ? theme.rootText : theme.text,
            );
            rowX += MARKER_STEP;
          }
        }
        const clip = attachmentBadgeOf(node, topic);
        if (clip !== undefined && rowX + MARKER_SIZE <= right - 5) {
          drawAttachmentMark(context, clip, isRoot ? theme.rootText : theme.text);
          rowX += MARKER_STEP;
        }
        for (const marker of markers ?? []) {
          const entry = legend?.[marker];
          const shape = markerShapeOf(marker, entry);
          if (shape !== undefined) {
            if (rowX + MARKER_SIZE > right - 5) break;
            drawMarker(context, shape, rowX, rowY, MARKER_SIZE, theme);
            rowX += MARKER_STEP;
            continue;
          }
          // One this renderer has no shape for shows as its label, outlined
          // so it does not read as a tag.
          const markerText = entry?.label ?? marker;
          const chipW = 9 + text.width(markerText, 10);
          if (rowX + chipW > right - 5) break;
          roundedRect(context, rowX, rowY, chipW, chipH, 3);
          context.strokeStyle = theme.nodeStroke;
          context.lineWidth = Math.max(1 / k, 1);
          context.stroke();
          context.font = `10px ${theme.fontFamily}`;
          context.textAlign = 'left';
          context.textBaseline = 'middle';
          context.fillStyle = theme.chipText;
          context.direction = baseDirectionOf(markerText);
          context.fillText(markerText, rowX + 4.5, rowY + chipH / 2);
          rowX += chipW + 4;
        }
        // Counters and habits, after the markers, before the tags.
        const fieldIds =
          topic?.fields === undefined ? [] : Object.keys(topic.fields).sort();
        for (const fieldId of fieldIds) {
          const field = fieldDefinitions?.[fieldId];
          const value = topic?.fields?.[fieldId];
          if (field === undefined || value === undefined) continue;
          const chip = fieldChip(field, value, options.today);
          const chipW = 9 + text.width(chip.text, 10);
          if (rowX + chipW > right - 5) break;
          roundedRect(context, rowX, rowY, chipW, chipH, 3);
          context.fillStyle = chip.done ? theme.progressFill : theme.chipFill;
          context.fill();
          context.font = `10px ${theme.fontFamily}`;
          context.textAlign = 'left';
          context.textBaseline = 'middle';
          context.fillStyle = chip.done ? theme.priorityText : theme.chipText;
          context.direction = baseDirectionOf(chip.text);
          context.fillText(chip.text, rowX + 4.5, rowY + chipH / 2);
          rowX += chipW + 4;
        }
        if (tags !== undefined) {
          context.font = `10px ${theme.fontFamily}`;
          context.textAlign = 'left';
          context.textBaseline = 'middle';
          for (const tag of tags) {
            const tagText = tagLabels?.get(tag) ?? tag;
            const chipW = 9 + text.width(tagText, 10);
            if (rowX + chipW > right - 5) break;
            roundedRect(context, rowX, rowY, chipW, chipH, chipH / 2);
            context.fillStyle = theme.chipFill;
            context.fill();
            context.fillStyle = theme.chipText;
            context.direction = baseDirectionOf(tagText);
            context.fillText(tagText, rowX + 4.5, rowY + chipH / 2);
            rowX += chipW + 4;
          }
        }

        // A folded top-right corner says this topic has a note. Inside the
        // box, and above where the first line of text starts.
        if (topic !== undefined && hasNote(topic)) {
          context.beginPath();
          context.moveTo(right - NOTE_FOLD - 1.5, top + 1.5);
          context.lineTo(right - 1.5, top + NOTE_FOLD + 1.5);
          context.lineTo(right - NOTE_FOLD - 1.5, top + NOTE_FOLD + 1.5);
          context.closePath();
          context.fillStyle = isRoot ? theme.rootText : theme.noteMark;
          context.fill();
        }

        if (progress !== undefined) {
          const barH = 4;
          const barX = left + 7;
          const barW = node.width - 14;
          const barY = bottom - progressRow + 1;
          const rolled = options.rolledUp?.has(node.id) === true;
          roundedRect(context, barX, barY, barW, barH, barH / 2);
          context.fillStyle = theme.progressTrack;
          context.fill();
          if (progress > 0) {
            const filled = Math.max(barH, (barW * Math.min(100, progress)) / 100);
            roundedRect(context, barX, barY, filled, barH, barH / 2);
            context.fillStyle = theme.progressFill;
            if (rolled) context.globalAlpha *= 0.55;
            context.fill();
            if (rolled) context.globalAlpha /= 0.55;
          }
          if (rolled) {
            roundedRect(context, barX, barY, barW, barH, barH / 2);
            context.strokeStyle = theme.progressFill;
            context.lineWidth = Math.max(1 / k, 0.75);
            context.stroke();
          }
        }
      }

      context.globalAlpha = 1;
    }
  }

  // Relations last: they cross the tree, so they belong on top of it rather
  // than hidden behind the boxes they connect.
  let relationsDrawn = 0;
  if (document.relations !== undefined && document.relations.length > 0) {
    relationsDrawn = drawRelations(
      context,
      layout,
      document,
      rect,
      theme,
      detail,
      k,
      text,
      options.selectedRelation,
      viewport.dpr,
    );
  }

  // Where a dragged topic would land among siblings: a bar in the gap,
  // capped with dots so a short one still reads as a mark, not a stray edge.
  const line = options.dropLine;
  if (line !== undefined) {
    context.strokeStyle = theme.selectedStroke;
    context.lineWidth = Math.max(3 / k, 3);
    context.beginPath();
    context.moveTo(line.from.x, line.from.y);
    context.lineTo(line.to.x, line.to.y);
    context.stroke();
    context.fillStyle = theme.selectedStroke;
    for (const end of [line.from, line.to]) {
      traceDisc(context, end, Math.max(4 / k, 4));
      context.fill();
    }
  }

  const preview = options.linkPreview;
  const previewFrom = preview === undefined ? undefined : layout.nodes.get(preview.from);
  if (preview !== undefined && previewFrom !== undefined) {
    const { start, control, end } = relationPath(previewFrom, preview.to);
    context.globalAlpha = 0.75;
    context.strokeStyle = theme.relation;
    context.lineWidth = Math.max(2 / k, 2);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.quadraticCurveTo(control.x, control.y, end.x, end.y);
    context.stroke();
    context.globalAlpha = 1;
  }

  context.restore();

  return {
    nodesDrawn: nodes.length,
    nodesCulled: layout.nodes.size - nodes.length,
    edgesDrawn,
    relationsDrawn,
    detail,
  };
}
