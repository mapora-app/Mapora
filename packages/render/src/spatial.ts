/**
 * The spatial index: a uniform grid over node boxes.
 *
 * Two jobs, and both of them are why docs/08's 16 ms budget says a spatial
 * index has to exist early rather than arrive in M3:
 *
 *   culling   - draw only what is on screen, so repaint cost tracks the
 *               VIEWPORT rather than the document. Without it, a 10,000-topic
 *               map repaints 10,000 nodes to show you forty.
 *   hit test  - find the topic under the cursor without scanning every node.
 *
 * A uniform grid rather than a quadtree or R-tree: node boxes in a radial
 * layout are all roughly one size, which is the case a uniform grid handles
 * best and with far less code. If layouts arrive later with wildly varying box
 * sizes, this is the thing to revisit - it is a two-way door.
 *
 * Pure, and free of canvas or DOM, so every behaviour below is tested directly.
 */
import type { TopicId } from '@mapora/core';
import type { Layout } from '@mapora/layout';
import type { Point, Rect } from './viewport.ts';

export interface Box {
  readonly id: TopicId;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  /** Deeper nodes win a hit test, because they are drawn on top. */
  readonly depth: number;
}

const MIN_CELL = 8;

export class SpatialIndex {
  readonly #boxes: readonly Box[];
  readonly #cells = new Map<number, number[]>();
  readonly #cellSize: number;
  readonly #originX: number;
  readonly #originY: number;
  readonly #columns: number;

  constructor(boxes: readonly Box[], cellSize?: number) {
    this.#boxes = boxes;

    if (boxes.length === 0) {
      this.#cellSize = MIN_CELL;
      this.#originX = 0;
      this.#originY = 0;
      this.#columns = 1;
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let widthSum = 0;
    let heightSum = 0;
    for (const box of boxes) {
      if (box.minX < minX) minX = box.minX;
      if (box.minY < minY) minY = box.minY;
      if (box.maxX > maxX) maxX = box.maxX;
      if (box.maxY > maxY) maxY = box.maxY;
      widthSum += box.maxX - box.minX;
      heightSum += box.maxY - box.minY;
    }

    // Cells a little larger than the average box: small enough that a query
    // touches few cells, large enough that a box rarely spans many.
    const averageExtent = Math.max(
      MIN_CELL,
      (widthSum / boxes.length + heightSum / boxes.length) / 2,
    );
    this.#cellSize =
      cellSize !== undefined ? Math.max(MIN_CELL, cellSize) : averageExtent * 2;
    this.#originX = minX;
    this.#originY = minY;
    this.#columns = Math.max(1, Math.ceil((maxX - minX) / this.#cellSize) + 1);

    for (let i = 0; i < boxes.length; i++) this.#insert(i, boxes[i]!);
  }

  get cellSize(): number {
    return this.#cellSize;
  }

  get size(): number {
    return this.#boxes.length;
  }

  #column(x: number): number {
    return Math.floor((x - this.#originX) / this.#cellSize);
  }

  #row(y: number): number {
    return Math.floor((y - this.#originY) / this.#cellSize);
  }

  #key(column: number, row: number): number {
    return row * this.#columns + column;
  }

  #insert(index: number, box: Box): void {
    const fromColumn = this.#column(box.minX);
    const toColumn = this.#column(box.maxX);
    const fromRow = this.#row(box.minY);
    const toRow = this.#row(box.maxY);
    for (let row = fromRow; row <= toRow; row++) {
      for (let column = fromColumn; column <= toColumn; column++) {
        const key = this.#key(column, row);
        const bucket = this.#cells.get(key);
        if (bucket === undefined) this.#cells.set(key, [index]);
        else bucket.push(index);
      }
    }
  }

  /**
   * Indices whose boxes intersect `rect`, ascending.
   *
   * Ascending matters: the caller draws in this order, and the boxes come from
   * layout in breadth-first order, so a parent is drawn before its children.
   */
  queryIndices(rect: Rect): number[] {
    if (this.#boxes.length === 0) return [];
    const fromColumn = this.#column(rect.minX);
    const toColumn = this.#column(rect.maxX);
    const fromRow = this.#row(rect.minY);
    const toRow = this.#row(rect.maxY);

    const seen = new Set<number>();
    for (let row = fromRow; row <= toRow; row++) {
      for (let column = fromColumn; column <= toColumn; column++) {
        const bucket = this.#cells.get(this.#key(column, row));
        if (bucket === undefined) continue;
        for (const index of bucket) {
          const box = this.#boxes[index]!;
          // A box can sit in a touched cell without meeting the rect.
          if (box.maxX < rect.minX || box.minX > rect.maxX) continue;
          if (box.maxY < rect.minY || box.minY > rect.maxY) continue;
          seen.add(index);
        }
      }
    }
    return [...seen].sort((a, b) => a - b);
  }

  query(rect: Rect): Box[] {
    return this.queryIndices(rect).map((index) => this.#boxes[index]!);
  }

  /** The topic under a world point, deepest first. */
  hitTest(point: Point): TopicId | undefined {
    if (this.#boxes.length === 0) return undefined;
    const bucket = this.#cells.get(this.#key(this.#column(point.x), this.#row(point.y)));
    if (bucket === undefined) return undefined;

    let best: Box | undefined;
    for (const index of bucket) {
      const box = this.#boxes[index]!;
      if (point.x < box.minX || point.x > box.maxX) continue;
      if (point.y < box.minY || point.y > box.maxY) continue;
      // Deeper wins; at equal depth the later box is on top.
      if (best === undefined || box.depth >= best.depth) best = box;
    }
    return best?.id;
  }
}

/** Boxes for every node in a layout, in the layout's own order. */
export function boxesOf(layout: Layout): Box[] {
  const boxes: Box[] = [];
  for (const node of layout.nodes.values()) {
    boxes.push({
      id: node.id,
      minX: node.x - node.width / 2,
      minY: node.y - node.height / 2,
      maxX: node.x + node.width / 2,
      maxY: node.y + node.height / 2,
      depth: node.depth,
    });
  }
  return boxes;
}

export function indexOf(layout: Layout, cellSize?: number): SpatialIndex {
  return new SpatialIndex(boxesOf(layout), cellSize);
}
