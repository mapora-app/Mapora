/**
 * The stacked-tree algorithm, shared by every hierarchical view.
 *
 * Left/right and tree-down are the same algorithm transposed: one runs depth
 * along x and stacks siblings on y, the other does the opposite. Writing it
 * twice would be rule 5 of the constitution happening again, and the overlap
 * guarantee would then have to be argued twice too.
 *
 * So it works in axis-neutral terms:
 *
 *   MAJOR - along the depth axis. Each depth is a lane, and a lane is as thick
 *           as its widest member.
 *   MINOR - across it. Siblings stack, and a subtree owns a contiguous band of
 *           exactly its own extent.
 *
 * ## Why it cannot overlap
 *
 * Two nodes can only collide if they share a lane AND a band. Lanes are
 * disjoint by construction - each starts after the previous one plus a gap -
 * and within a lane every subtree owns a disjoint band. When the root's
 * children are split between two sides, the sides occupy opposite signs of the
 * major axis and so cannot meet either.
 *
 * No diagonal reasoning is needed, unlike radial: these boxes are never
 * rotated, so their extents along each axis are simply their width and height.
 */
import type { TreeIndex } from './tree.ts';

export interface StackedOptions {
  /** Clear space between one depth lane and the next. */
  readonly majorGap: number;
  /** Clear space between stacked siblings. */
  readonly minorGap: number;
  /**
   * Split the root's children between two sides, balancing their extents.
   * Left/right maps do; an org chart does not.
   */
  readonly split: boolean;
}

export interface StackedResult {
  /** Centre along the depth axis. Signed when `split` is on. */
  readonly major: Float64Array;
  /** Centre across it. */
  readonly minor: Float64Array;
  /** +1 and -1 for the two sides, 0 for the root. All +1 when not split. */
  readonly side: Int8Array;
}

export function stackedTree(
  tree: TreeIndex,
  /** Size along the depth axis: width for left/right, height for tree-down. */
  majorSize: Float64Array,
  /** Size across it: height for left/right, width for tree-down. */
  minorSize: Float64Array,
  options: StackedOptions,
): StackedResult {
  const { count: n, childStart, childCount, childAt, depth, parentIdx, maxDepth } = tree;

  const major = new Float64Array(n);
  const minor = new Float64Array(n);
  const side = new Int8Array(n);
  if (n === 0) return { major, minor, side };

  // ---- 1. each subtree's extent across the minor axis, bottom-up ----
  // Breadth-first order puts children after parents, so one backward pass does it.
  const extent = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const kids = childCount[i]!;
    if (kids === 0) {
      extent[i] = minorSize[i]!;
      continue;
    }
    let stacked = options.minorGap * (kids - 1);
    const from = childStart[i]!;
    for (let k = 0; k < kids; k++) stacked += extent[childAt[from + k]!]!;
    extent[i] = Math.max(minorSize[i]!, stacked);
  }

  // ---- 2. split the root's children, preserving document order ----
  const rootKids = childCount[0]!;
  const rootFrom = childStart[0]!;
  let splitAt = rootKids;

  if (options.split && rootKids > 0) {
    let total = 0;
    for (let k = 0; k < rootKids; k++) total += extent[childAt[rootFrom + k]!]!;

    let best = Infinity;
    let running = 0;
    // `<=` so a tie prefers the larger positive side: a lone branch goes
    // right, which is what anyone expects of a map with one branch.
    for (let k = 0; k <= rootKids; k++) {
      const imbalance = Math.abs(running - (total - running));
      if (imbalance <= best) {
        best = imbalance;
        splitAt = k;
      }
      if (k < rootKids) running += extent[childAt[rootFrom + k]!]!;
    }
  }

  for (let k = 0; k < rootKids; k++) {
    side[childAt[rootFrom + k]!] = k < splitAt ? 1 : -1;
  }
  for (let i = 1; i < n; i++) {
    if (depth[i]! > 1) side[i] = side[parentIdx[i]!]!;
  }

  // ---- 3. lanes, measured per side ----
  const laneThickness: [Float64Array, Float64Array] = [
    new Float64Array(maxDepth + 1),
    new Float64Array(maxDepth + 1),
  ];
  for (let i = 1; i < n; i++) {
    const lane = side[i]! > 0 ? 1 : 0;
    const d = depth[i]!;
    if (majorSize[i]! > laneThickness[lane]![d]!) laneThickness[lane]![d] = majorSize[i]!;
  }

  const laneStart: [Float64Array, Float64Array] = [
    new Float64Array(maxDepth + 2),
    new Float64Array(maxDepth + 2),
  ];
  for (const lane of [0, 1] as const) {
    laneStart[lane]![1] = majorSize[0]! / 2 + options.majorGap;
    for (let d = 2; d <= maxDepth; d++) {
      laneStart[lane]![d] =
        laneStart[lane]![d - 1]! + laneThickness[lane]![d - 1]! + options.majorGap;
    }
  }

  // ---- 4. placement ----
  /** Stack a run of siblings so their combined extent is centred on `centre`. */
  const stack = (members: readonly number[], centre: number): void => {
    let total = options.minorGap * Math.max(0, members.length - 1);
    for (const m of members) total += extent[m]!;
    let cursor = centre - total / 2;
    for (const m of members) {
      minor[m] = cursor + extent[m]! / 2;
      cursor += extent[m]! + options.minorGap;
    }
  };

  const positive: number[] = [];
  const negative: number[] = [];
  for (let k = 0; k < rootKids; k++) {
    const child = childAt[rootFrom + k]!;
    (side[child]! > 0 ? positive : negative).push(child);
  }
  stack(positive, 0);
  stack(negative, 0);

  // Breadth-first order guarantees a parent is placed before its children.
  for (let i = 1; i < n; i++) {
    const kids = childCount[i]!;
    if (kids === 0) continue;
    const from = childStart[i]!;
    const members: number[] = [];
    for (let k = 0; k < kids; k++) members.push(childAt[from + k]!);
    stack(members, minor[i]!);
  }

  for (let i = 1; i < n; i++) {
    const lane = side[i]! > 0 ? 1 : 0;
    const offset = laneStart[lane]![depth[i]!]! + majorSize[i]! / 2;
    major[i] = side[i]! > 0 ? offset : -offset;
  }

  return { major, minor, side };
}
