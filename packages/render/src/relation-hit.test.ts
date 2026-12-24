import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type RelationId,
  type TopicId,
} from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import {
  LIGHT_THEME,
  decoratedMeasure,
  drawMap,
  relationHandles,
  relationLabelPlate,
  type DrawContext,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { ESTIMATED_TEXT } from './label.ts';
import { relationAt } from './relation-hit.ts';
import { quadraticAt, relationPath } from './route.ts';
import { indexOf } from './spatial.ts';
import { createViewport } from './viewport.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-27T10:00:00.000Z' as Instant };
const R1 = 'r_000000000000000000000000r1' as RelationId;
const R2 = 'r_000000000000000000000000r2' as RelationId;

/** Six topics, a relation between two leaves, and the layout they are drawn with. */
function linked(
  extra: (doc: MaporaDocument, from: TopicId, to: TopicId) => MaporaDocument = (d) => d,
) {
  const base = syntheticDocument({ topics: 6 });
  const leaves = base.topics.filter((t) => t.parent !== null).map((t) => t.id);
  const [from, to] = [leaves[0]!, leaves[leaves.length - 1]!];
  const result = apply(
    base,
    [{ op: 'addRelation', relation: { id: R1, from, to, label: 'depends on' } }],
    CTX,
  );
  if (!result.ok) throw new Error(result.error.message);
  const doc = extra(result.document, from, to);
  const layout = horizontalLayout(doc, decoratedMeasure());
  const path = relationPath(layout.nodes.get(from)!, layout.nodes.get(to)!);
  return { doc, layout, path, from, to };
}

describe('clicking a relation', () => {
  it('hits its label anywhere on the plate', () => {
    const { doc, layout, path } = linked();
    const plate = relationLabelPlate(
      path.start,
      path.control,
      path.end,
      'depends on',
      ESTIMATED_TEXT,
    );
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.05, 0.1],
      [0.95, 0.9],
    ] as const) {
      const point = { x: plate.x + fx * plate.width, y: plate.y + fy * plate.height };
      expect(relationAt(layout, doc, point, ESTIMATED_TEXT, 4)).toEqual({
        id: R1,
        on: 'label',
      });
    }
  });

  it('hits its line within the tolerance, and nothing beside it', () => {
    const { doc, layout, path } = linked();
    const on = quadraticAt(path.start, path.control, path.end, 0.2);
    expect(relationAt(layout, doc, on, ESTIMATED_TEXT, 4)).toEqual({
      id: R1,
      on: 'line',
    });
    // Straight off the line, along its normal: just inside, then just outside.
    const ahead = quadraticAt(path.start, path.control, path.end, 0.21);
    const [dx, dy] = [ahead.x - on.x, ahead.y - on.y];
    const length = Math.hypot(dx, dy);
    const normal = { x: -dy / length, y: dx / length };
    const near = { x: on.x + normal.x * 3.5, y: on.y + normal.y * 3.5 };
    const far = { x: on.x + normal.x * 6, y: on.y + normal.y * 6 };
    expect(relationAt(layout, doc, near, ESTIMATED_TEXT, 4)?.id).toBe(R1);
    expect(relationAt(layout, doc, far, ESTIMATED_TEXT, 4)).toBeUndefined();
  });

  it('prefers the one drawn last, where two lie on top of each other', () => {
    const { doc, layout, path } = linked((d, from, to) => ({
      ...d,
      relations: [...(d.relations ?? []), { id: R2, from, to, label: 'depends on' }],
    }));
    const middle = quadraticAt(path.start, path.control, path.end, 0.5);
    expect(relationAt(layout, doc, middle, ESTIMATED_TEXT, 4)?.id).toBe(R2);
  });

  it('cannot hit one whose end is folded away', () => {
    const { doc, path, to } = linked();
    const parent = doc.topics.find((t) => t.id === to)!.parent as TopicId;
    const folded = {
      ...doc,
      topics: doc.topics.map((t) => (t.id === parent ? { ...t, collapsed: true } : t)),
    };
    const layout = horizontalLayout(folded, decoratedMeasure());
    const middle = quadraticAt(path.start, path.control, path.end, 0.5);
    expect(relationAt(layout, folded, middle, ESTIMATED_TEXT, 4)).toBeUndefined();
  });

  // The hidden one is LAST, so looked at first: it must be passed over, not
  // end the search.
  it('passes over a hidden relation to find the visible one under it', () => {
    const base = syntheticDocument({ topics: 12, branching: 3 });
    const deep = base.topics.find((t) => t.parent !== null && t.parent !== base.root)!;
    const parent = deep.parent!;
    const doc: MaporaDocument = {
      ...base,
      topics: base.topics.map((t) => (t.id === parent ? { ...t, collapsed: true } : t)),
      relations: [
        { id: R2, from: base.root, to: parent, label: 'shown' },
        { id: R1, from: base.root, to: deep.id, label: 'hidden' },
      ],
    };
    const layout = horizontalLayout(doc, decoratedMeasure());
    expect(layout.nodes.has(deep.id)).toBe(false);
    const shown = relationPath(layout.nodes.get(base.root)!, layout.nodes.get(parent)!);
    const onShown = quadraticAt(shown.start, shown.control, shown.end, 0.3);
    expect(relationAt(layout, doc, onShown, ESTIMATED_TEXT, 4)?.id).toBe(R2);
  });
});

describe('a selected relation', () => {
  it('is drawn heavier, its label outlined in the selection colour', () => {
    const { doc, layout } = linked();
    const strokes = (selected?: RelationId) => {
      const out: { style: string; width: number }[] = [];
      const context: DrawContext = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'start' as TextAlign,
        textBaseline: 'alphabetic' as TextBaseline,
        direction: 'inherit',
        globalAlpha: 1,
        save() {},
        restore() {},
        setTransform() {},
        clearRect() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        fill() {},
        stroke() {
          out.push({ style: String(this.strokeStyle), width: this.lineWidth });
        },
        fillText() {},
      };
      const b = layout.bounds;
      const viewport = {
        ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
        centreX: (b.minX + b.maxX) / 2,
        centreY: (b.minY + b.maxY) / 2,
      };
      drawMap(context, layout, indexOf(layout), viewport, doc, {
        ...(selected !== undefined ? { selectedRelation: selected } : {}),
      });
      return out;
    };
    const plain = strokes();
    const chosen = strokes(R1);
    const heavy = (list: typeof plain) =>
      list.filter((s) => s.style === LIGHT_THEME.relation && s.width >= 3.5);
    expect(heavy(plain)).toHaveLength(0);
    expect(heavy(chosen)).toHaveLength(1);
    // In the selection colour when chosen: the label's outline, and a handle
    // at each end to drag it by.
    const plateWidth = 2;
    expect(
      chosen.filter(
        (s) => s.style === LIGHT_THEME.selectedStroke && s.width === plateWidth,
      ),
    ).toHaveLength(3);
    expect(
      plain.filter(
        (s) => s.style === LIGHT_THEME.selectedStroke && s.width === plateWidth,
      ),
    ).toHaveLength(0);
  });
});

describe("a relation's handles", () => {
  it('sit on its curve, just outside each box it joins', () => {
    const { layout, from, to, path } = linked();
    const a = layout.nodes.get(from)!;
    const b = layout.nodes.get(to)!;
    const handles = relationHandles(a, b);
    const outside = (p: { x: number; y: number }, n: typeof a) =>
      Math.abs(p.x - n.x) > n.width / 2 || Math.abs(p.y - n.y) > n.height / 2;
    expect(outside(handles.from, a)).toBe(true);
    expect(outside(handles.to, b)).toBe(true);
    // Just outside: one step back along the curve is inside the box again.
    const near = (p: { x: number; y: number }, n: typeof a) =>
      Math.abs(p.x - n.x) - n.width / 2 < 12 && Math.abs(p.y - n.y) - n.height / 2 < 12;
    expect(near(handles.from, a)).toBe(true);
    expect(near(handles.to, b)).toBe(true);
    // On the curve: the nearest of many points along it is very close.
    for (const handle of [handles.from, handles.to]) {
      let best = Infinity;
      for (let i = 0; i <= 400; i++) {
        const q = quadraticAt(path.start, path.control, path.end, i / 400);
        best = Math.min(best, Math.hypot(q.x - handle.x, q.y - handle.y));
      }
      expect(best).toBeLessThan(1);
    }
  });
});
