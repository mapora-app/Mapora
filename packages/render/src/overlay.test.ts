/** What find and linking add on top of a map: the match ring and the preview curve. */
import { describe, expect, it } from 'vitest';
import { syntheticDocument, type TopicId } from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import {
  LIGHT_THEME,
  decoratedMeasure,
  drawMap,
  type DrawContext,
  type DrawOptions,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { indexOf } from './spatial.ts';
import { createViewport } from './viewport.ts';

interface Stroke {
  readonly style: string;
  readonly points: readonly { x: number; y: number }[];
}

const DOC = syntheticDocument({ topics: 6 });
const LAYOUT = horizontalLayout(DOC, decoratedMeasure());

function strokes(options: DrawOptions): Stroke[] {
  const out: Stroke[] = [];
  let path: { x: number; y: number }[] = [];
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
    beginPath() {
      path = [];
    },
    closePath() {},
    moveTo(x, y) {
      path.push({ x, y });
    },
    lineTo(x, y) {
      path.push({ x, y });
    },
    quadraticCurveTo(_cx, _cy, x, y) {
      path.push({ x, y });
    },
    fill() {},
    stroke() {
      out.push({ style: String(this.strokeStyle), points: path });
    },
    fillText() {},
  };
  const b = LAYOUT.bounds;
  const viewport = {
    ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
    centreX: (b.minX + b.maxX) / 2,
    centreY: (b.minY + b.maxY) / 2,
  };
  drawMap(context, LAYOUT, indexOf(LAYOUT), viewport, DOC, options);
  return out;
}

const LEAF = DOC.topics.find((t) => t.parent !== null)!.id;

describe('the match ring', () => {
  it('rings exactly the topics a search found, just outside each', () => {
    const rings = strokes({ highlighted: new Set([LEAF]) }).filter(
      (s) => s.style === LIGHT_THEME.match,
    );
    expect(rings).toHaveLength(1);
    const node = LAYOUT.nodes.get(LEAF)!;
    for (const point of rings[0]!.points) {
      const outX = Math.abs(point.x - node.x) - node.width / 2;
      const outY = Math.abs(point.y - node.y) - node.height / 2;
      // Outside the box, never further than the ring's few pixels.
      expect(Math.max(outX, outY)).toBeGreaterThan(0);
      expect(Math.max(outX, outY)).toBeLessThanOrEqual(4);
    }
    expect(strokes({}).some((s) => s.style === LIGHT_THEME.match)).toBe(false);
  });
});

describe('the link preview', () => {
  it('runs from the topic being linked to wherever the pointer is', () => {
    const from = LAYOUT.nodes.get(DOC.root)!;
    const to = { x: from.x + 300, y: from.y - 120 };
    const before = strokes({}).filter((s) => s.style === LIGHT_THEME.relation).length;
    const curves = strokes({ linkPreview: { from: DOC.root, to } }).filter(
      (s) => s.style === LIGHT_THEME.relation,
    );
    expect(curves).toHaveLength(before + 1);
    const preview = curves[curves.length - 1]!;
    expect(preview.points[0]).toEqual({ x: from.x, y: from.y });
    expect(preview.points[preview.points.length - 1]).toEqual(to);
    // From a topic not on the map - folded away - nothing is drawn.
    const gone = strokes({ linkPreview: { from: 't_nowhere' as TopicId, to } });
    expect(gone.filter((s) => s.style === LIGHT_THEME.relation)).toHaveLength(before);
  });
});

describe('the drop line', () => {
  it('is drawn where it is asked for, in the selection colour, and only then', () => {
    const from = { x: 10, y: 20 };
    const to = { x: 90, y: 20 };
    const lines = strokes({ dropLine: { from, to } }).filter(
      (s) => s.style === LIGHT_THEME.selectedStroke,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.points).toEqual([from, to]);
    expect(strokes({}).some((s) => s.style === LIGHT_THEME.selectedStroke)).toBe(false);
  });
});
