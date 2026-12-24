/**
 * Edge routing: how a line gets from a parent box to a child box.
 *
 * Two shapes, because they answer different questions. `straight` is a direct
 * line and shows the tree's proportions honestly. `orthogonal` turns only at
 * right angles, which is what you want when a map is dense enough that a
 * diagonal cutting across a neighbouring box becomes ambiguous.
 *
 * # Why orthogonal routing here needs no pathfinding
 *
 * The usual way to make orthogonal edges avoid obstacles is A* over a grid: it
 * is slow and it produces unstable paths that jump around as the map changes.
 * None of that is necessary for a TREE drawn by a layered layout, because the
 * LAYOUT has already made crossings impossible, through two properties worth
 * naming because this code depends on both:
 *
 *  1. `stackedTree` gives every node in a depth level the same leading edge
 *     (`laneStart`) and separates consecutive levels by `majorGap`. So between
 *     level d and level d+1 there is a continuous empty strip running the whole
 *     height of the map.
 *  2. A parent's children are stacked within the parent's own subtree extent,
 *     and sibling subtrees do not overlap. So the turning segment, which spans
 *     only from the parent's row to the child's row, stays inside a band that
 *     contains no other node of the parent's level.
 *
 * Put the turn anywhere inside that strip and it cannot cross a box.
 *
 * # So what is the lane for?
 *
 * Not safety - uniformity. The obvious alternative, turning at the midpoint
 * between the two boxes, is equally safe here, and it was measured to be: a
 * router broken to use it passes the avoidance test in `route.test.ts`
 * unchanged. What it is not is tidy. That midpoint depends on the parent's
 * width, so every parent in a level turns at a different x and the result is a
 * ragged fan.
 *
 * The lane is computed from the LEVEL's extent instead, which puts it exactly
 * halfway down the gap and gives every edge between two levels the same
 * turning line - the org-chart look, and stable under edits that change one
 * node's width. O(nodes) once, O(1) per edge.
 *
 * The avoidance test stays regardless, because it pins the property the user
 * actually asked for, and it does bite: a lane placed inside the next level
 * produces 310 crossings on the test document.
 *
 * # What this does NOT claim
 *
 * - Edges may still cross OTHER EDGES inside a shared lane. Avoiding that needs
 *   per-edge lane assignment, which is a real algorithm and is not here.
 * - `radial` gets straight lines whatever you ask for. There are no levels and
 *   no lanes in a radial fan, and an elbow between two points on different rings
 *   is less readable than the line it replaces, not more.
 * - Relations (the labelled cross-tree links) are NOT tree edges and do not get
 *   this treatment; see `relationPath`.
 */
import type { Layout, LayoutNode } from '@mapora/layout';
import type { Point } from './viewport.ts';

export type EdgeRouting = 'straight' | 'orthogonal';

/** How far into the parent's own column an outline elbow drops. */
const OUTLINE_INSET = 14;

function laneKey(side: string, depth: number): string {
  return `${side}:${depth}`;
}

function sideOf(node: LayoutNode): 'left' | 'right' {
  return node.side ?? 'right';
}

export class EdgeRouter {
  readonly #layout: Layout;
  readonly #routing: EdgeRouting;
  /** Level -> the free coordinate between it and the next level down. */
  readonly #lanes = new Map<string, number>();

  constructor(layout: Layout, routing: EdgeRouting) {
    this.#layout = layout;
    this.#routing =
      // A radial fan has no levels to run a lane between.
      routing === 'orthogonal' && layout.flow === 'radial' ? 'straight' : routing;

    if (this.#routing === 'orthogonal' && layout.flow !== 'outline') {
      this.#computeLanes();
    }
  }

  get routing(): EdgeRouting {
    return this.#routing;
  }

  /**
   * The extent of each depth level along the axis the tree grows on, which is
   * what makes a lane a lane rather than a guess between two boxes.
   */
  #computeLanes(): void {
    const vertical = this.#layout.flow === 'top-down';
    const near = new Map<string, number>(); // smallest leading edge per level
    const far = new Map<string, number>(); // largest trailing edge per level

    for (const node of this.#layout.nodes.values()) {
      const half = vertical ? node.height / 2 : node.width / 2;
      const centre = vertical ? node.y : node.x;
      const lead = centre - half;
      const trail = centre + half;

      // The root sits on the axis between the two sides, so it bounds both.
      const sides: ('left' | 'right')[] =
        node.parent === null ? ['left', 'right'] : [sideOf(node)];
      for (const side of sides) {
        const key = laneKey(side, node.depth);
        const currentNear = near.get(key);
        const currentFar = far.get(key);
        if (currentNear === undefined || lead < currentNear) near.set(key, lead);
        if (currentFar === undefined || trail > currentFar) far.set(key, trail);
      }
    }

    for (const key of new Set([...near.keys(), ...far.keys()])) {
      const [side, depthText] = key.split(':');
      const depth = Number(depthText);
      const nextKey = laneKey(side!, depth + 1);

      // Left-side branches grow towards smaller x, so their lane sits between
      // this level's leading edge and the next level's trailing edge.
      const growsNegative = side === 'left' && !vertical;
      const here = growsNegative ? near.get(key) : far.get(key);
      const next = growsNegative ? far.get(nextKey) : near.get(nextKey);
      if (here === undefined || next === undefined) continue;
      this.#lanes.set(key, (here + next) / 2);
    }
  }

  /** The polyline for a parent-child edge, in world coordinates. */
  route(parent: LayoutNode, child: LayoutNode): readonly Point[] {
    if (this.#routing === 'straight') {
      return [
        { x: parent.x, y: parent.y },
        { x: child.x, y: child.y },
      ];
    }

    switch (this.#layout.flow) {
      case 'outline':
        return this.#outline(parent, child);
      case 'top-down':
        return this.#topDown(parent, child);
      case 'left-right':
        return this.#leftRight(parent, child);
      default:
        return [
          { x: parent.x, y: parent.y },
          { x: child.x, y: child.y },
        ];
    }
  }

  #leftRight(parent: LayoutNode, child: LayoutNode): readonly Point[] {
    const side = sideOf(child);
    const direction = side === 'left' ? -1 : 1;
    const start = { x: parent.x + (direction * parent.width) / 2, y: parent.y };
    const end = { x: child.x - (direction * child.width) / 2, y: child.y };

    const lane = this.#lanes.get(laneKey(side, parent.depth)) ?? (start.x + end.x) / 2;
    if (start.y === end.y) return [start, end];
    return [start, { x: lane, y: start.y }, { x: lane, y: end.y }, end];
  }

  #topDown(parent: LayoutNode, child: LayoutNode): readonly Point[] {
    const start = { x: parent.x, y: parent.y + parent.height / 2 };
    const end = { x: child.x, y: child.y - child.height / 2 };

    const lane =
      this.#lanes.get(laneKey(sideOf(child), parent.depth)) ?? (start.y + end.y) / 2;
    if (start.x === end.x) return [start, end];
    return [start, { x: start.x, y: lane }, { x: end.x, y: lane }, end];
  }

  /**
   * The file-explorer elbow: straight down the parent's own left margin, then
   * right into the child.
   *
   * No lane needed. Children are indented past the parent's left edge, so a
   * vertical run just inside that edge is clear of every box between them -
   * which, in pre-order, is exactly this parent's earlier children.
   */
  #outline(parent: LayoutNode, child: LayoutNode): readonly Point[] {
    const parentLeft = parent.x - parent.width / 2;
    const childLeft = child.x - child.width / 2;
    const indent = childLeft - parentLeft;
    const inset =
      indent > 0 ? Math.min(OUTLINE_INSET, Math.max(4, indent / 2)) : OUTLINE_INSET;
    const x = parentLeft + inset;

    return [
      { x, y: parent.y + parent.height / 2 },
      { x, y: child.y },
      { x: childLeft, y: child.y },
    ];
  }
}

/**
 * The path for a labelled relation, which is a different animal.
 *
 * A relation joins two arbitrary topics, so there is no lane to use and no
 * guarantee available without real obstacle avoidance. It gets a curve on
 * purpose: it reads as "not part of the tree" at a glance, and a curve that
 * clips a box is obviously a link passing behind it, where a right-angled one
 * would look like a branch that went wrong.
 *
 * Returns the quadratic's start, control and end.
 */
export function relationPath(
  from: Point,
  to: Point,
): { start: Point; control: Point; end: Point } {
  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;

  // Bow perpendicular to the line, by a fraction of its length, so short links
  // stay tight and long ones arc clear of what they pass.
  const bow = Math.min(90, length * 0.18);
  return {
    start: { x: from.x, y: from.y },
    control: { x: midX + (-dy / length) * bow, y: midY + (dx / length) * bow },
    end: { x: to.x, y: to.y },
  };
}

/** The point on a quadratic at `t`, used to place a relation's label. */
export function quadraticAt(start: Point, control: Point, end: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
    y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
  };
}
