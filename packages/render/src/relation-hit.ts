/**
 * Which relation is under a point - so a relation can be clicked like a topic.
 *
 * A relation is a thin curve with a small label plate on it, so it is hit two
 * ways: anywhere on the plate, or near enough to the line. The plate is what
 * people aim for; the line has a tolerance, because a 1.5px curve cannot be
 * hit exactly by anyone.
 */
import type { MaporaDocument, RelationId } from '@mapora/core';
import type { Layout } from '@mapora/layout';
import { relationLabelPlate } from './draw.ts';
import type { TextMeasurer } from './label.ts';
import { quadraticAt, relationPath } from './route.ts';
import type { Point } from './viewport.ts';

export interface RelationHit {
  readonly id: RelationId;
  /** On its label plate - drawn over topics, so it wins over one - or near its line. */
  readonly on: 'label' | 'line';
}

/** Segments a curve is cut into for the distance test: plenty for a gentle bow. */
const SEGMENTS = 24;

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The relation under `point`, in world coordinates. `tolerance` is how far
 * from the line still counts, in world units - a few screen pixels divided by
 * the scale. A label beats a line; among several, the one drawn last - the
 * one on top - wins. Relations with an end folded away are not on the map and
 * cannot be hit.
 */
export function relationAt(
  layout: Layout,
  document: MaporaDocument,
  point: Point,
  text: TextMeasurer,
  tolerance: number,
): RelationHit | undefined {
  let line: RelationHit | undefined;
  const relations = document.relations ?? [];
  for (let i = relations.length - 1; i >= 0; i--) {
    const relation = relations[i]!;
    const from = layout.nodes.get(relation.from);
    const to = layout.nodes.get(relation.to);
    if (from === undefined || to === undefined) continue;
    const { start, control, end } = relationPath(from, to);

    const plate = relationLabelPlate(start, control, end, relation.label, text);
    if (
      point.x >= plate.x &&
      point.x <= plate.x + plate.width &&
      point.y >= plate.y &&
      point.y <= plate.y + plate.height
    ) {
      return { id: relation.id, on: 'label' };
    }

    if (line !== undefined) continue;
    let previous = start;
    for (let step = 1; step <= SEGMENTS; step++) {
      const next = quadraticAt(start, control, end, step / SEGMENTS);
      if (distanceToSegment(point, previous, next) <= tolerance) {
        line = { id: relation.id, on: 'line' };
        break;
      }
      previous = next;
    }
  }
  return line;
}
