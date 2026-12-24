/**
 * Drawing the Gantt chart - on the same minimal context as the map, so it
 * draws on a canvas and prints as SVG through the same code.
 *
 * Laid out left to right: the topics in a column, then the days. A header
 * names the months and, when there is room, the days or the weeks.
 */
import type { TopicId } from '@mapora/core';
import { baseDirectionOf, type DrawContext, type Theme } from '@mapora/render';
import type { DaySpan, GanttRow } from './gantt-model.ts';
import { isLate } from './gantt-model.ts';

/** The chart's fixed measures, in CSS pixels. */
export const GANTT = {
  /** The column of topic names. */
  labels: 260,
  header: 44,
  row: 28,
  bar: 14,
  /** How far each level of the map is indented in the column. */
  indent: 14,
  /** The circle at a selected bar's end that a dependency is drawn from. */
  handle: 5,
  minDayWidth: 2,
  maxDayWidth: 64,
} as const;

export interface GanttCamera {
  /** The day at the timeline's left edge - fractional while panning. */
  readonly firstDay: number;
  readonly dayWidth: number;
  /** How far down the rows are scrolled. */
  readonly scrollY: number;
  readonly width: number;
  readonly height: number;
}

export const dayX = (camera: GanttCamera, day: number): number =>
  GANTT.labels + (day - camera.firstDay) * camera.dayWidth;
export const dayAt = (camera: GanttCamera, x: number): number =>
  camera.firstDay + (x - GANTT.labels) / camera.dayWidth;
/** The top of row `index`. */
export const rowTop = (camera: GanttCamera, index: number): number =>
  GANTT.header + index * GANTT.row - camera.scrollY;
export const rowAt = (camera: GanttCamera, y: number): number =>
  Math.floor((y - GANTT.header + camera.scrollY) / GANTT.row);

/** Where a row's bar is: a task's span, or a milestone's diamond. */
export interface BarRect {
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly milestone: boolean;
}

export function barOf(
  camera: GanttCamera,
  index: number,
  span: DaySpan,
  milestone: boolean,
): BarRect {
  const y = rowTop(camera, index) + (GANTT.row - GANTT.bar) / 2;
  if (milestone) {
    const centre = dayX(camera, span.start) + camera.dayWidth / 2;
    return { x0: centre - GANTT.bar / 2, x1: centre + GANTT.bar / 2, y, milestone };
  }
  return { x0: dayX(camera, span.start), x1: dayX(camera, span.end + 1), y, milestone };
}

/** Where a selected bar's dependency handle is. */
export function handleOf(bar: BarRect): { x: number; y: number } {
  return { x: bar.x1 + GANTT.handle + 4, y: bar.y + GANTT.bar / 2 };
}

/** Monday is 0. Day 0, 1970-01-01, was a Thursday. */
const weekday = (day: number): number => (((day + 3) % 7) + 7) % 7;

export interface GanttScene {
  readonly rows: readonly GanttRow[];
  readonly camera: GanttCamera;
  readonly theme: Theme;
  readonly today: number;
  readonly dpr: number;
  readonly selected?: TopicId;
  /** A bar being dragged, drawn where it would land. */
  readonly preview?: { readonly id: TopicId; readonly span: DaySpan };
  /** A dependency being drawn, from the selected bar's end to the pointer. */
  readonly linking?: {
    readonly from: TopicId;
    readonly to: { readonly x: number; readonly y: number };
  };
  /** Text widths with the fonts the chart is drawn in. */
  readonly textWidth: (text: string, size: number) => number;
  /** "November 2026", for the header. */
  readonly monthName: (year: number, month: number) => string;
  /** What the column of names is headed. */
  readonly title?: string;
}

function rect(context: DrawContext, x: number, y: number, w: number, h: number): void {
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + w, y);
  context.lineTo(x + w, y + h);
  context.lineTo(x, y + h);
  context.closePath();
}

function line(
  context: DrawContext,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  context.beginPath();
  context.moveTo(x0, y0);
  context.lineTo(x1, y1);
  context.stroke();
}

/** `text`, cut short with an ellipsis to fit `max`. */
function fitted(
  text: string,
  max: number,
  size: number,
  width: GanttScene['textWidth'],
): string {
  if (width(text, size) <= max) return text;
  const chars = [...text];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (width(`${chars.slice(0, mid).join('')}…`, size) <= max) low = mid;
    else high = mid - 1;
  }
  return `${chars.slice(0, low).join('')}…`;
}

export function drawGantt(context: DrawContext, scene: GanttScene): void {
  const { camera, theme, rows } = scene;
  const { width, height, dayWidth } = camera;
  const font = (size: number, weight = '') => `${weight}${size}px ${theme.fontFamily}`;

  context.save();
  context.setTransform(scene.dpr, 0, 0, scene.dpr, 0, 0);
  context.globalAlpha = 1;
  context.fillStyle = theme.background;
  rect(context, 0, 0, width, height);
  context.fill();

  const firstRow = Math.max(0, rowAt(camera, GANTT.header));
  const lastRow = Math.min(rows.length - 1, rowAt(camera, height));
  const firstDay = Math.floor(dayAt(camera, GANTT.labels));
  const lastDay = Math.ceil(dayAt(camera, width));

  // ---- the days behind the bars ----
  if (dayWidth >= 4) {
    context.fillStyle = theme.elsewhereFill;
    for (let day = firstDay; day <= lastDay; day++) {
      if (weekday(day) < 5) continue;
      rect(context, dayX(camera, day), GANTT.header, dayWidth, height - GANTT.header);
      context.fill();
    }
  }
  const index = new Map<TopicId, number>();
  rows.forEach((row, i) => index.set(row.id, i));
  const selectedIndex =
    scene.selected === undefined ? undefined : index.get(scene.selected);
  if (
    selectedIndex !== undefined &&
    selectedIndex >= firstRow &&
    selectedIndex <= lastRow
  ) {
    context.fillStyle = theme.chipFill;
    rect(context, 0, rowTop(camera, selectedIndex), width, GANTT.row);
    context.fill();
  }
  // Today, as a line down the middle of its day.
  const todayX = dayX(camera, scene.today) + dayWidth / 2;
  if (todayX >= GANTT.labels && todayX <= width) {
    context.strokeStyle = theme.match;
    context.lineWidth = 1.5;
    line(context, todayX, GANTT.header, todayX, height);
  }

  // ---- bars ----
  const spanOf = (row: GanttRow): DaySpan | undefined =>
    scene.preview?.id === row.id ? scene.preview.span : row.span;
  const bars = new Map<TopicId, BarRect>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const span = spanOf(row);
    if (span !== undefined) bars.set(row.id, barOf(camera, i, span, row.milestone));
  }
  for (let i = firstRow; i <= lastRow; i++) {
    const row = rows[i]!;
    const bar = bars.get(row.id);
    const selected = row.id === scene.selected;
    if (bar === undefined) {
      if (row.summary === undefined) continue;
      // Derived from what is under it: a bracket, not a bar to drag.
      const x0 = dayX(camera, row.summary.start);
      const x1 = dayX(camera, row.summary.end + 1);
      const y = rowTop(camera, i) + GANTT.row / 2 - 3;
      context.fillStyle = theme.text;
      context.beginPath();
      context.moveTo(x0, y);
      context.lineTo(x1, y);
      context.lineTo(x1, y + 9);
      context.lineTo(x1 - 5, y + 5);
      context.lineTo(x0 + 5, y + 5);
      context.lineTo(x0, y + 9);
      context.closePath();
      context.fill();
      continue;
    }
    if (bar.milestone) {
      const cx = (bar.x0 + bar.x1) / 2;
      const cy = bar.y + GANTT.bar / 2;
      const r = GANTT.bar / 2;
      context.beginPath();
      context.moveTo(cx, cy - r);
      context.lineTo(cx + r, cy);
      context.lineTo(cx, cy + r);
      context.lineTo(cx - r, cy);
      context.closePath();
      context.fillStyle = theme.text;
      context.fill();
    } else {
      const w = Math.max(2, bar.x1 - bar.x0);
      rect(context, bar.x0, bar.y, w, GANTT.bar);
      context.fillStyle = theme.progressTrack;
      context.fill();
      if (row.progress !== undefined && row.progress > 0) {
        rect(context, bar.x0, bar.y, (w * Math.min(100, row.progress)) / 100, GANTT.bar);
        context.fillStyle = theme.progressFill;
        context.fill();
      }
      rect(context, bar.x0, bar.y, w, GANTT.bar);
      context.strokeStyle = selected ? theme.selectedStroke : theme.nodeStroke;
      context.lineWidth = selected ? 2 : 1;
      context.stroke();
    }
    if (selected) {
      // Drag from here to another bar: that one waits for this one.
      const handle = handleOf(bar);
      context.beginPath();
      for (let step = 0; step <= 16; step++) {
        const a = (step / 16) * Math.PI * 2;
        const x = handle.x + GANTT.handle * Math.cos(a);
        const y = handle.y + GANTT.handle * Math.sin(a);
        if (step === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.closePath();
      context.fillStyle = theme.background;
      context.fill();
      context.strokeStyle = theme.selectedStroke;
      context.lineWidth = 1.5;
      context.stroke();
    }
  }

  // ---- what waits for what ----
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of rows) {
    const to = bars.get(row.id);
    if (to === undefined) continue;
    for (const blocker of row.blockedBy) {
      const from = bars.get(blocker);
      if (from === undefined) continue;
      const fy = from.y + GANTT.bar / 2;
      const ty = to.y + GANTT.bar / 2;
      if (Math.max(fy, ty) < GANTT.header || Math.min(fy, ty) > height) continue;
      const late = isLate(byId, row, blocker);
      context.strokeStyle = late ? (theme.priority[0] ?? theme.edge) : theme.edge;
      context.fillStyle = context.strokeStyle;
      context.lineWidth = late ? 1.6 : 1.2;
      const out = from.x1 + 6;
      context.beginPath();
      context.moveTo(from.x1, fy);
      if (to.x0 - 6 >= out) {
        context.lineTo(out, fy);
        context.lineTo(out, ty);
      } else {
        // Back past where it came from: down between the rows, then across.
        const between = (fy < ty ? to.y : to.y + GANTT.bar) + (fy < ty ? -7 : 7);
        context.lineTo(out, fy);
        context.lineTo(out, between);
        context.lineTo(to.x0 - 8, between);
        context.lineTo(to.x0 - 8, ty);
      }
      context.lineTo(to.x0 - 1, ty);
      context.stroke();
      context.beginPath();
      context.moveTo(to.x0, ty);
      context.lineTo(to.x0 - 6, ty - 4);
      context.lineTo(to.x0 - 6, ty + 4);
      context.closePath();
      context.fill();
    }
  }
  if (scene.linking !== undefined) {
    const from = bars.get(scene.linking.from);
    if (from !== undefined) {
      const start = handleOf(from);
      context.strokeStyle = theme.selectedStroke;
      context.lineWidth = 1.5;
      context.setLineDash?.([4, 3]);
      line(context, start.x, start.y, scene.linking.to.x, scene.linking.to.y);
      context.setLineDash?.([]);
    }
  }

  // ---- the column of names, over anything scrolled under it ----
  context.fillStyle = theme.background;
  rect(context, 0, GANTT.header, GANTT.labels, height - GANTT.header);
  context.fill();
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  for (let i = firstRow; i <= lastRow; i++) {
    const row = rows[i]!;
    const top = rowTop(camera, i);
    const middle = top + GANTT.row / 2;
    if (row.id === scene.selected) {
      context.fillStyle = theme.chipFill;
      rect(context, 0, top, GANTT.labels, GANTT.row);
      context.fill();
    }
    const x = 8 + row.depth * GANTT.indent;
    if (row.hasChildren) {
      context.fillStyle = theme.text;
      context.beginPath();
      if (row.collapsed) {
        context.moveTo(x + 2, middle - 4);
        context.lineTo(x + 7, middle);
        context.lineTo(x + 2, middle + 4);
      } else {
        context.moveTo(x, middle - 2.5);
        context.lineTo(x + 8, middle - 2.5);
        context.lineTo(x + 4, middle + 2.5);
      }
      context.closePath();
      context.fill();
    }
    const size = 13;
    const textX = x + 14;
    context.font = font(size, row.depth === 0 ? '600 ' : '');
    context.fillStyle = theme.text;
    context.direction = baseDirectionOf(row.label);
    context.textAlign = 'left';
    context.fillText(
      fitted(row.label, GANTT.labels - textX - 8, size, scene.textWidth),
      textX,
      middle,
    );
  }
  context.strokeStyle = theme.nodeStroke;
  context.lineWidth = 1;
  line(context, GANTT.labels + 0.5, 0, GANTT.labels + 0.5, height);

  // ---- the header: months, then days or weeks ----
  context.fillStyle = theme.background;
  rect(context, 0, 0, width, GANTT.header);
  context.fill();
  line(context, 0, GANTT.header - 0.5, width, GANTT.header - 0.5);
  context.direction = 'ltr';

  const half = GANTT.header / 2;
  context.font = font(12, '600 ');
  context.textAlign = 'left';
  for (let day = firstDay; day <= lastDay; day++) {
    const date = new Date(day * 86_400_000);
    const first = date.getUTCDate() === 1;
    if (!first && day !== firstDay) continue;
    const x = dayX(camera, day);
    if (first) {
      context.strokeStyle = theme.nodeStroke;
      line(context, x, 0, x, GANTT.header);
    }
    const name = scene.monthName(date.getUTCFullYear(), date.getUTCMonth());
    const textX = Math.max(GANTT.labels + 4, x + 4);
    // The month whose first day is off screen keeps its name at the edge,
    // until the next one's name would run into it.
    const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 86_400_000;
    const room = dayX(camera, next) - textX - 6;
    if (room > 20) {
      context.fillStyle = theme.text;
      context.fillText(fitted(name, room, 12, scene.textWidth), textX, half / 2 + 2);
    }
  }
  context.font = font(11);
  context.textAlign = 'center';
  context.fillStyle = theme.chipText;
  const step = dayWidth >= 16 ? 1 : dayWidth >= 3 ? 7 : 0;
  if (step > 0) {
    for (let day = firstDay; day <= lastDay; day++) {
      if (step === 7 && weekday(day) !== 0) continue;
      const x = dayX(camera, day);
      if (x < GANTT.labels) continue;
      const date = new Date(day * 86_400_000).getUTCDate();
      context.fillText(
        String(date),
        x + (step === 1 ? dayWidth / 2 : 0) + (step === 7 ? 8 : 0),
        half + half / 2,
      );
    }
  }
  // The column header sits over the timeline's.
  context.fillStyle = theme.background;
  rect(context, 0, 0, GANTT.labels, GANTT.header - 1);
  context.fill();
  context.fillStyle = theme.text;
  context.font = font(12, '600 ');
  context.textAlign = 'left';
  context.fillText(
    fitted(scene.title ?? 'Topic', GANTT.labels - 16, 12, scene.textWidth),
    8,
    GANTT.header / 2,
  );
  context.strokeStyle = theme.nodeStroke;
  line(context, GANTT.labels + 0.5, 0, GANTT.labels + 0.5, GANTT.header);
  context.restore();
}
