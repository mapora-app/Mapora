/**
 * The map as a Gantt chart: the same topics, the same selection, the same
 * undo - shown as days instead of branches. It edits nothing of its own: a
 * drag or a key is an operation run through the map view, so the chart, the
 * map, the panel and the save all see one document.
 *
 * - Drag a bar to move it; drag its ends to change its start or due date.
 * - Drag across an empty row to give that topic dates.
 * - Drag from the circle at a selected bar's end onto another bar: that one
 *   now waits for this one.
 * - ← → move the selected task a day; Shift+← → change its due date;
 *   ↑ ↓ select; Space folds; Home shows today.
 */
import {
  dayNumber,
  type MaporaDocument,
  type Operation,
  type Rollup,
  type TopicId,
} from '@mapora/core';
import {
  DARK_THEME,
  LIGHT_THEME,
  PRINT_THEME,
  SvgContext,
  type PrintedMap,
  type Theme,
} from '@mapora/render';
import {
  GANTT,
  barOf,
  dayAt,
  drawGantt,
  handleOf,
  rowAt,
  type BarRect,
  type GanttCamera,
} from './gantt-draw.ts';
import {
  addBlocker,
  ganttRange,
  ganttRows,
  setDates,
  shiftDates,
  spanDates,
  type DaySpan,
  type GanttRow,
} from './gantt-model.ts';
import { canvasTextMeasurer } from './measure.ts';
import { todayLocal } from './today.ts';

/** What the chart needs of the map view. */
export interface GanttHost {
  readonly document: MaporaDocument;
  /** What subtopics add up to: a bar shows its parent's rolled-up progress. */
  readonly rollups: { readonly rollups: ReadonlyMap<TopicId, Rollup> };
  readonly selected: TopicId | undefined;
  select(id: TopicId | undefined): void;
  run(operations: readonly Operation[]): boolean;
  undo(): boolean;
  redo(): boolean;
  toggleCollapse(id?: TopicId): void;
  deleteSelection(): void;
}

export interface GanttOptions {
  /** Text widths with the fonts the chart is drawn in. Defaults to the canvas's own, in the light theme's fonts. */
  readonly textWidth?: (text: string, size: number) => number;
  /** The column's heading: the map's name. */
  readonly title?: () => string;
  /** Said when an edit is refused - a dependency that would go round in a circle. */
  readonly notice?: (text: string) => void;
}

type Drag =
  | {
      readonly kind: 'pan';
      readonly x: number;
      readonly y: number;
      readonly day: number;
      readonly scrollY: number;
    }
  | {
      readonly kind: 'move' | 'start' | 'end' | 'create';
      readonly id: TopicId;
      readonly day: number;
      readonly origin: DaySpan;
    }
  | { readonly kind: 'link'; readonly id: TopicId };

/** Grabbing an end of a bar: this close to it, in pixels. */
const EDGE = 6;
const ZOOM_STEP = 1.25;

const MONTH = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export class GanttView {
  readonly #canvas: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #host: GanttHost;
  readonly #options: GanttOptions;
  readonly #dark = matchMedia('(prefers-color-scheme: dark)');
  readonly #abort = new AbortController();
  readonly #textWidth: (text: string, size: number) => number;

  #rows: GanttRow[] = [];
  #rowsOf: MaporaDocument | undefined = undefined;
  #index = new Map<TopicId, number>();
  #firstDay = 0;
  #dayWidth = 24;
  #scrollY = 0;
  #width = 0;
  #height = 0;
  #dpr = 1;
  /** The document the chart was last fitted to: it fits once per map opened, not per edit. */
  #fittedRoot: TopicId | undefined = undefined;
  #drag: Drag | undefined = undefined;
  #preview: { id: TopicId; span: DaySpan } | undefined = undefined;
  #pointer: { x: number; y: number } | undefined = undefined;

  constructor(canvas: HTMLCanvasElement, host: GanttHost, options: GanttOptions) {
    this.#canvas = canvas;
    this.#context = canvas.getContext('2d')!;
    this.#host = host;
    this.#options = options;
    const measurer = canvasTextMeasurer(LIGHT_THEME.fontFamily);
    this.#textWidth = options.textWidth ?? ((text, size) => measurer.width(text, size));
    canvas.tabIndex = 0;
    canvas.classList.add('gantt');
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', 'Gantt chart');
    canvas.hidden = true;
    new ResizeObserver(() => this.#resize()).observe(canvas);
    this.#dark.addEventListener('change', () => this.draw(), {
      signal: this.#abort.signal,
    });
    this.#bind();
  }

  get visible(): boolean {
    return !this.#canvas.hidden;
  }

  show(): void {
    this.#canvas.hidden = false;
    this.#canvas.parentElement?.classList.add('gantt-shown');
    this.#resize();
    this.#sync();
    if (this.#fittedRoot !== this.#host.document.root) this.fit();
    this.draw();
    this.focus();
  }

  hide(): void {
    this.#canvas.hidden = true;
    this.#canvas.parentElement?.classList.remove('gantt-shown');
    this.#drag = undefined;
    this.#preview = undefined;
  }

  focus(): void {
    this.#canvas.focus();
  }

  /** The document or the selection changed: draw again, if showing - fitted afresh to another map. */
  refresh(): void {
    if (!this.visible) return;
    if (this.#fittedRoot !== this.#host.document.root) this.fit();
    else this.draw();
  }

  get dayWidth(): number {
    return this.#dayWidth;
  }

  zoomBy(factor: number, aboutX = (GANTT.labels + this.#width) / 2): void {
    const anchor = dayAt(this.#camera(), aboutX);
    this.#dayWidth = Math.min(
      GANTT.maxDayWidth,
      Math.max(GANTT.minDayWidth, this.#dayWidth * factor),
    );
    this.#firstDay = anchor - (aboutX - GANTT.labels) / this.#dayWidth;
    this.draw();
  }

  /** Every dated topic in view - or the weeks around today, with none. */
  fit(): void {
    this.#sync();
    const range = ganttRange(this.#rows, this.#today());
    const days = range.end - range.start + 1;
    const room = Math.max(100, this.#width - GANTT.labels);
    this.#dayWidth = Math.min(
      GANTT.maxDayWidth,
      Math.max(GANTT.minDayWidth, room / days),
    );
    this.#firstDay = range.start;
    this.#fittedRoot = this.#host.document.root;
    this.draw();
  }

  /** Today, a little in from the left. */
  showToday(): void {
    this.#firstDay =
      this.#today() - Math.floor((this.#width - GANTT.labels) / this.#dayWidth / 4);
    this.draw();
  }

  /** The whole chart for paper: every row, every dated day - see `printDrawing`. */
  printable(): PrintedMap {
    this.#sync();
    const range = ganttRange(this.#rows, this.#today());
    const days = range.end - range.start + 1;
    // Wide enough to read, not so wide a page shrinks it to nothing.
    const dayWidth = Math.max(GANTT.minDayWidth, Math.min(this.#dayWidth, 3000 / days));
    const width = GANTT.labels + days * dayWidth + 16;
    const height = GANTT.header + this.#rows.length * GANTT.row + 8;
    const context = new SvgContext();
    drawGantt(context, {
      ...this.#scene(PRINT_THEME),
      camera: { firstDay: range.start, dayWidth, scrollY: 0, width, height },
      dpr: 1,
    });
    return { svg: context.toSvg(width, height), width, height };
  }

  draw(): void {
    if (!this.visible || this.#width === 0) return;
    this.#sync();
    drawGantt(this.#context, this.#scene(this.#dark.matches ? DARK_THEME : LIGHT_THEME));
  }

  destroy(): void {
    this.#abort.abort();
  }

  // ---- internals ----

  #scene(theme: Theme) {
    const selected = this.#host.selected;
    const linking =
      this.#drag?.kind === 'link' && this.#pointer !== undefined
        ? { from: this.#drag.id, to: this.#pointer }
        : undefined;
    return {
      rows: this.#rows,
      camera: this.#camera(),
      theme,
      today: this.#today(),
      dpr: this.#dpr,
      textWidth: this.#textWidth,
      monthName: (year: number, month: number) => MONTH.format(Date.UTC(year, month, 1)),
      ...(this.#options.title !== undefined ? { title: this.#options.title() } : {}),
      ...(selected !== undefined ? { selected } : {}),
      ...(this.#preview !== undefined ? { preview: this.#preview } : {}),
      ...(linking !== undefined ? { linking } : {}),
    };
  }

  #camera(): GanttCamera {
    return {
      firstDay: this.#firstDay,
      dayWidth: this.#dayWidth,
      scrollY: this.#scrollY,
      width: this.#width,
      height: this.#height,
    };
  }

  #today(): number {
    return dayNumber(todayLocal());
  }

  /** Rows for the document as it is now - rebuilt only when it has changed. */
  #sync(): void {
    const doc = this.#host.document;
    if (doc === this.#rowsOf) return;
    this.#rowsOf = doc;
    this.#rows = ganttRows(doc, { rollups: this.#host.rollups.rollups });
    this.#index = new Map(this.#rows.map((row, i) => [row.id, i]));
    this.#scrollY = Math.min(this.#scrollY, this.#maxScroll());
  }

  #maxScroll(): number {
    return Math.max(
      0,
      this.#rows.length * GANTT.row - (this.#height - GANTT.header) + GANTT.row,
    );
  }

  #resize(): void {
    const box = this.#canvas.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    this.#dpr = window.devicePixelRatio || 1;
    this.#width = box.width;
    this.#height = box.height;
    this.#canvas.width = Math.round(box.width * this.#dpr);
    this.#canvas.height = Math.round(box.height * this.#dpr);
    this.draw();
  }

  #bar(index: number): BarRect | undefined {
    const row = this.#rows[index];
    const span = row?.span;
    return span === undefined
      ? undefined
      : barOf(this.#camera(), index, span, row!.milestone);
  }

  #topic(id: TopicId) {
    return this.#host.document.topics.find((t) => t.id === id);
  }

  #point(event: MouseEvent): { x: number; y: number } {
    const box = this.#canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  /** What a press at `at` would grab. */
  #grab(at: { x: number; y: number }): Drag | 'fold' | 'select' | undefined {
    const camera = this.#camera();
    if (at.y < GANTT.header) {
      return {
        kind: 'pan',
        x: at.x,
        y: at.y,
        day: this.#firstDay,
        scrollY: this.#scrollY,
      };
    }
    const index = rowAt(camera, at.y);
    const row = this.#rows[index];
    if (row === undefined) {
      return {
        kind: 'pan',
        x: at.x,
        y: at.y,
        day: this.#firstDay,
        scrollY: this.#scrollY,
      };
    }
    if (at.x < GANTT.labels) {
      const fold = 8 + row.depth * GANTT.indent;
      return row.hasChildren && at.x >= fold - 4 && at.x <= fold + 12 ? 'fold' : 'select';
    }
    const day = Math.floor(dayAt(camera, at.x));
    const bar = this.#bar(index);
    if (bar !== undefined && row.span !== undefined) {
      if (row.id === this.#host.selected) {
        const handle = handleOf(bar);
        if (Math.hypot(at.x - handle.x, at.y - handle.y) <= GANTT.handle + 3) {
          return { kind: 'link', id: row.id };
        }
      }
      const within = at.y >= bar.y - 4 && at.y <= bar.y + GANTT.bar + 4;
      if (within && !bar.milestone && Math.abs(at.x - bar.x0) <= EDGE) {
        return { kind: 'start', id: row.id, day, origin: row.span };
      }
      if (within && !bar.milestone && Math.abs(at.x - bar.x1) <= EDGE) {
        return { kind: 'end', id: row.id, day, origin: row.span };
      }
      if (within && at.x > bar.x0 - 2 && at.x < bar.x1 + 2) {
        return { kind: 'move', id: row.id, day, origin: row.span };
      }
      return {
        kind: 'pan',
        x: at.x,
        y: at.y,
        day: this.#firstDay,
        scrollY: this.#scrollY,
      };
    }
    if (row.summary !== undefined) {
      return {
        kind: 'pan',
        x: at.x,
        y: at.y,
        day: this.#firstDay,
        scrollY: this.#scrollY,
      };
    }
    return { kind: 'create', id: row.id, day, origin: { start: day, end: day } };
  }

  /** Where a drag would put the bar, at the day under `x`. */
  #dragSpan(drag: Extract<Drag, { origin: DaySpan }>, x: number): DaySpan {
    const day = Math.floor(dayAt(this.#camera(), x));
    const delta = day - drag.day;
    const { start, end } = drag.origin;
    switch (drag.kind) {
      case 'move':
        return { start: start + delta, end: end + delta };
      case 'start':
        return { start: Math.min(start + delta, end), end };
      case 'end':
        return { start, end: Math.max(end + delta, start) };
      case 'create':
        return { start: Math.min(drag.day, day), end: Math.max(drag.day, day) };
    }
  }

  /** The edit a finished drag makes. */
  #commit(drag: Extract<Drag, { origin: DaySpan }>, span: DaySpan): void {
    const topic = this.#topic(drag.id);
    if (topic === undefined) return;
    if (drag.kind === 'move') {
      this.#host.run(shiftDates(topic, span.start - drag.origin.start));
      return;
    }
    const dates = spanDates(span);
    this.#host.run(setDates(topic, dates.start, dates.due));
  }

  #select(id: TopicId): void {
    if (this.#host.selected !== id) this.#host.select(id);
    this.draw();
  }

  /** Move the selection a row up or down, keeping it in view. */
  #step(delta: number): void {
    const current =
      this.#host.selected === undefined
        ? -1
        : (this.#index.get(this.#host.selected) ?? -1);
    const next = Math.max(0, Math.min(this.#rows.length - 1, current + delta));
    const row = this.#rows[next];
    if (row === undefined) return;
    const top = GANTT.header + next * GANTT.row - this.#scrollY;
    if (top < GANTT.header) this.#scrollY = next * GANTT.row;
    else if (top + GANTT.row > this.#height) {
      this.#scrollY = Math.min(
        this.#maxScroll(),
        next * GANTT.row - (this.#height - GANTT.header) + GANTT.row,
      );
    }
    this.#select(row.id);
  }

  #bind(): void {
    const canvas = this.#canvas;
    const signal = this.#abort.signal;

    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0) return;
        canvas.focus();
        this.#sync();
        const at = this.#point(event);
        const grab = this.#grab(at);
        const index = rowAt(this.#camera(), at.y);
        const row = at.y >= GANTT.header ? this.#rows[index] : undefined;
        if (row !== undefined) this.#select(row.id);
        if (grab === 'fold') {
          this.#host.toggleCollapse(row!.id);
          return;
        }
        if (grab === 'select' || grab === undefined) return;
        this.#drag = grab;
        this.#pointer = at;
        canvas.setPointerCapture(event.pointerId);
      },
      { signal },
    );

    canvas.addEventListener(
      'pointermove',
      (event) => {
        const at = this.#point(event);
        this.#pointer = at;
        const drag = this.#drag;
        if (drag === undefined) {
          const grab = at.x >= GANTT.labels ? this.#grab(at) : undefined;
          const kind = typeof grab === 'object' ? grab.kind : undefined;
          canvas.style.cursor =
            kind === 'start' || kind === 'end'
              ? 'ew-resize'
              : kind === 'move'
                ? 'grab'
                : kind === 'link' || kind === 'create'
                  ? 'crosshair'
                  : '';
          return;
        }
        if (drag.kind === 'pan') {
          this.#firstDay = drag.day - (at.x - drag.x) / this.#dayWidth;
          this.#scrollY = Math.max(
            0,
            Math.min(this.#maxScroll(), drag.scrollY - (at.y - drag.y)),
          );
        } else if (drag.kind !== 'link') {
          this.#preview = { id: drag.id, span: this.#dragSpan(drag, at.x) };
        }
        this.draw();
      },
      { signal },
    );

    const finish = (event: PointerEvent): void => {
      const drag = this.#drag;
      this.#drag = undefined;
      const preview = this.#preview;
      this.#preview = undefined;
      if (drag === undefined) return;
      const at = this.#point(event);
      if (drag.kind === 'link') {
        const target = this.#rows[rowAt(this.#camera(), at.y)];
        const topic = target === undefined ? undefined : this.#topic(target.id);
        if (topic !== undefined && target!.id !== drag.id && at.x >= GANTT.labels) {
          const operations = addBlocker(this.#host.document, topic, drag.id);
          if (operations.length > 0) this.#host.run(operations);
          else if (!(topic.task?.blockedBy ?? []).includes(drag.id)) {
            this.#options.notice?.(
              `"${target!.label}" cannot wait for that: it already comes before it.`,
            );
          }
        }
      } else if (drag.kind !== 'pan' && preview !== undefined) {
        const unchanged =
          preview.span.start === drag.origin.start &&
          preview.span.end === drag.origin.end;
        if (!unchanged || drag.kind === 'create') this.#commit(drag, preview.span);
      }
      this.draw();
    };
    canvas.addEventListener('pointerup', finish, { signal });
    canvas.addEventListener(
      'pointercancel',
      () => {
        this.#drag = undefined;
        this.#preview = undefined;
        this.draw();
      },
      { signal },
    );

    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        if (event.ctrlKey) {
          this.zoomBy(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, this.#point(event).x);
          return;
        }
        if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
          const delta = event.shiftKey ? event.deltaY : event.deltaX;
          this.#firstDay += delta / this.#dayWidth;
        } else {
          this.#scrollY = Math.max(
            0,
            Math.min(this.#maxScroll(), this.#scrollY + event.deltaY),
          );
        }
        this.draw();
      },
      { signal, passive: false },
    );

    canvas.addEventListener(
      'keydown',
      (event) => {
        const chord = event.ctrlKey || event.metaKey;
        const key = event.key;
        const id = this.#host.selected;
        const topic = id === undefined ? undefined : this.#topic(id);
        let handled = true;
        if (chord && !event.altKey && key.toLowerCase() === 'z') {
          if (event.shiftKey) this.#host.redo();
          else this.#host.undo();
        } else if (chord && !event.altKey && key.toLowerCase() === 'y') {
          this.#host.redo();
        } else if (chord || event.altKey) {
          handled = false;
        } else if (key === 'ArrowUp' || key === 'ArrowDown') {
          this.#step(key === 'ArrowUp' ? -1 : 1);
        } else if ((key === 'ArrowLeft' || key === 'ArrowRight') && topic !== undefined) {
          const delta = key === 'ArrowLeft' ? -1 : 1;
          if (event.shiftKey) {
            // The due date - the bar's length - never before its start.
            const span = this.#rows[this.#index.get(topic.id) ?? -1]?.span;
            if (span !== undefined) {
              const end = Math.max(span.start, span.end + delta);
              const dates = spanDates({ start: span.start, end });
              this.#host.run(setDates(topic, dates.start, dates.due));
            }
          } else {
            this.#host.run(shiftDates(topic, delta));
          }
        } else if (key === ' ' && id !== undefined) {
          this.#host.toggleCollapse(id);
        } else if (key === 'Delete') {
          this.#host.deleteSelection();
        } else if (key === 'Home') {
          this.showToday();
        } else {
          handled = false;
        }
        if (handled) {
          event.preventDefault();
          this.draw();
        }
      },
      { signal },
    );
  }
}
