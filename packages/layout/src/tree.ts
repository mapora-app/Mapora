/**
 * The indexed tree every layout engine starts from.
 *
 * Extracted when the second layout needed it. Two engines each building their
 * own "document to indexed tree with sizes" would be rule 5 of the
 * constitution happening in slow motion - and the indexing is where the
 * performance work lives, so two copies would also mean two chances to lose it.
 *
 * Topics are mapped once onto dense integer indices and everything downstream
 * is a typed-array loop. The first radial implementation kept `Map`s keyed by
 * `TopicId` and spent 17 of its 21 ms at 10,000 topics on string-keyed lookups
 * repeated in every pass; measurement was only 1.8 ms of it. See
 * docs/08-quality-gates.md.
 */
import type { MaporaDocument, Topic, TopicId } from '@mapora/core';

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface LayoutNode {
  readonly id: TopicId;
  /** Centre of the node's box. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly parent: TopicId | null;
  readonly depth: number;
  /** Radial only: where the node sits on its ring. */
  readonly angle?: number;
  readonly radius?: number;
  /** Left/right only: which side of the root this node hangs off. */
  readonly side?: 'left' | 'right';
}

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * How a layout flows from parent to child.
 *
 * Declared by each engine rather than inferred from coordinates, because an
 * edge router cannot tell the difference reliably: a left/right layout with one
 * child directly beside its parent and an outline layout with one indented
 * child produce nearly the same two points, and they need opposite elbows. The
 * engine knows; nothing downstream should have to guess.
 */
export type LayoutFlow = 'left-right' | 'top-down' | 'outline' | 'radial';

export interface Layout {
  readonly nodes: ReadonlyMap<TopicId, LayoutNode>;
  /**
   * Collapsed topics on screen -> how many descendants they hide. Hidden
   * topics are simply absent from `nodes`.
   */
  readonly hidden: ReadonlyMap<TopicId, number>;
  readonly bounds: Bounds;
  readonly depth: number;
  readonly flow: LayoutFlow;
}

/** Accumulates the bounding box while nodes are placed. */
export class BoundsBuilder {
  #minX = Infinity;
  #minY = Infinity;
  #maxX = -Infinity;
  #maxY = -Infinity;

  add(x: number, y: number, width: number, height: number): void {
    if (x - width / 2 < this.#minX) this.#minX = x - width / 2;
    if (y - height / 2 < this.#minY) this.#minY = y - height / 2;
    if (x + width / 2 > this.#maxX) this.#maxX = x + width / 2;
    if (y + height / 2 > this.#maxY) this.#maxY = y + height / 2;
  }

  build(): Bounds {
    return {
      minX: Number.isFinite(this.#minX) ? this.#minX : 0,
      minY: Number.isFinite(this.#minY) ? this.#minY : 0,
      maxX: Number.isFinite(this.#maxX) ? this.#maxX : 0,
      maxY: Number.isFinite(this.#maxY) ? this.#maxY : 0,
    };
  }
}

/** Injected, because measuring text needs a renderer and this package is pure. */
export type Measure = (topic: Topic) => Size;

export interface TreeIndex {
  /** Topic ids in breadth-first order; index `i` means `ids[i]` throughout. */
  readonly ids: readonly TopicId[];
  readonly count: number;
  /** Collapsed topics still on screen -> how many descendants they hide. */
  readonly hidden: ReadonlyMap<TopicId, number>;
  /** -1 for the root. */
  readonly parentIdx: Int32Array;
  readonly depth: Int32Array;
  readonly width: Float64Array;
  readonly height: Float64Array;
  /** Half the diagonal: the radius that bounds a box at any rotation. */
  readonly reach: Float64Array;
  /** Children of `i` are `childAt[childStart[i] .. +childCount[i])`. */
  readonly childStart: Int32Array;
  readonly childCount: Int32Array;
  readonly childAt: Int32Array;
  /** Leaves under `i`, inclusive of `i` when it is a leaf. */
  readonly leaves: Float64Array;
  readonly maxDepth: number;
  /** Depth `d` occupies indices `ringBegin[d] .. ringBegin[d + 1]`. */
  readonly ringBegin: Int32Array;
}

/**
 * Build the index.
 *
 * Exactly two string-keyed passes - one to map ids to indices, one to resolve
 * parents - and typed arrays after that. Each topic is measured once.
 */
export function indexTree(document: MaporaDocument, measure: Measure): TreeIndex {
  const topics = document.topics;

  const byId = new Map<TopicId, Topic>();
  for (const topic of topics) byId.set(topic.id, topic);
  if (!byId.has(document.root)) throw new Error('document.root does not name a topic');

  // Children by parent, ordered by `order`. One sort, then never again.
  // ADR-0013 makes `order` positional, so this is the order a reader of
  // document.json sees.
  const sorted = [...topics].sort((a, b) =>
    a.order < b.order ? -1 : a.order > b.order ? 1 : 0,
  );
  const childIds = new Map<TopicId, TopicId[]>();
  for (const topic of sorted) {
    if (topic.parent === null) continue;
    const list = childIds.get(topic.parent);
    if (list === undefined) childIds.set(topic.parent, [topic.id]);
    else list.push(topic.id);
  }

  // Breadth-first order assigns the indices, and groups depths contiguously so
  // `ringBegin` is a scan rather than an array of arrays.
  const ids: TopicId[] = new Array<TopicId>(topics.length);
  const indexOf = new Map<TopicId, number>();
  ids[0] = document.root;
  indexOf.set(document.root, 0);
  let written = 1;
  for (let cursor = 0; cursor < written; cursor++) {
    // A collapsed topic's branch is not laid out at all. Every engine, the
    // spatial index, the arrow keys and drag-and-drop then see only what is on
    // screen, without any of them having to know what "collapsed" means.
    if (byId.get(ids[cursor]!)!.collapsed === true) continue;
    for (const child of childIds.get(ids[cursor]!) ?? []) {
      if (indexOf.has(child)) continue; // defensive: invariants forbid it
      indexOf.set(child, written);
      ids[written] = child;
      written++;
    }
  }
  const count = written;

  // How much each visible collapsed topic hides, for its "+N" marker. Only
  // the outermost collapse counts: anything collapsed inside it is hidden too.
  const hidden = new Map<TopicId, number>();
  for (let i = 0; i < count; i++) {
    if (byId.get(ids[i]!)!.collapsed !== true) continue;
    let below = 0;
    const stack = [...(childIds.get(ids[i]!) ?? [])];
    while (stack.length > 0) {
      below++;
      stack.push(...(childIds.get(stack.pop()!) ?? []));
    }
    if (below > 0) hidden.set(ids[i]!, below);
  }

  const parentIdx = new Int32Array(count).fill(-1);
  const depth = new Int32Array(count);
  const width = new Float64Array(count);
  const height = new Float64Array(count);
  const reach = new Float64Array(count);
  const childCount = new Int32Array(count);

  for (let i = 0; i < count; i++) {
    const topic = byId.get(ids[i]!)!;
    const size = measure(topic);
    width[i] = size.width;
    height[i] = size.height;
    reach[i] = Math.hypot(size.width, size.height);
    if (topic.parent !== null) {
      const p = indexOf.get(topic.parent);
      if (p !== undefined) {
        parentIdx[i] = p;
        childCount[p]!++;
      }
    }
  }
  for (let i = 1; i < count; i++) depth[i] = depth[parentIdx[i]!]! + 1;

  const childStart = new Int32Array(count + 1);
  for (let i = 0; i < count; i++) childStart[i + 1] = childStart[i]! + childCount[i]!;
  const childAt = new Int32Array(count);
  const fill = new Int32Array(count);
  for (let i = 1; i < count; i++) {
    const p = parentIdx[i]!;
    childAt[childStart[p]! + fill[p]!] = i;
    fill[p]!++;
  }

  // Leaf counts, bottom-up. Breadth-first order puts children after parents.
  const leaves = new Float64Array(count);
  for (let i = count - 1; i >= 0; i--) {
    if (childCount[i] === 0) {
      leaves[i] = 1;
      continue;
    }
    let total = 0;
    const from = childStart[i]!;
    for (let k = 0; k < childCount[i]!; k++) total += leaves[childAt[from + k]!]!;
    leaves[i] = total;
  }

  const maxDepth = count === 0 ? 0 : depth[count - 1]!;
  const ringBegin = new Int32Array(maxDepth + 2);
  {
    let d = 0;
    ringBegin[0] = 0;
    for (let i = 0; i < count; i++) {
      while (depth[i]! > d) {
        d++;
        ringBegin[d] = i;
      }
    }
    ringBegin[maxDepth + 1] = count;
  }

  return {
    ids,
    count,
    hidden,
    parentIdx,
    depth,
    width,
    height,
    reach,
    childStart,
    childCount,
    childAt,
    leaves,
    maxDepth,
    ringBegin,
  };
}

/**
 * A measurement that needs no renderer: proportional-ish width from the label
 * length. Good enough for tests and benchmarks, which run in Node with no
 * fonts; the app passes a real canvas measurer (see ADR-0018).
 *
 * The text width the box offers is computed directly rather than recovered
 * from the box width. Recovering it - `(12 + n * 7.2) - 12` - is not exact in
 * floating point: at 8 characters it came back a hair under `n * 7.2`, the
 * ratio rounded up to 2, and every 8-character label ("Planning", "Business")
 * got a two-line box for one line of text. `x / x` is exactly 1.
 */
export function estimateSize(topic: Topic): Size {
  const text = topic.text.map((run) => run.t).join('');
  const textWidth = [...text].length * 7.2;
  const available = Math.min(268, Math.max(36, textWidth));
  const lines = Math.max(1, Math.ceil(textWidth / available));
  return { width: 12 + available, height: 12 + lines * 20 };
}
