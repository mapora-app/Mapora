import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  syntheticDocument,
  type MaporaDocument,
  type RelationId,
  type TagId,
  type TopicId,
} from '@mapora/core';
import { radialLayout, type Layout } from '@mapora/layout';
import {
  DARK_THEME,
  drawMap,
  type DrawContext,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { SpatialIndex, boxesOf, indexOf } from './spatial.ts';
import {
  FIT_MAX_SCALE,
  clampScale,
  createViewport,
  fitTo,
  pan,
  screenToWorld,
  visibleWorld,
  worldToScreen,
  zoomAt,
  type Viewport,
} from './viewport.ts';

/** A DrawContext that records what it was asked to do. */
class RecordingContext implements DrawContext {
  readonly calls: string[] = [];
  readonly texts: string[] = [];
  /** The `direction` in force at each `fillText`, parallel to `texts`. */
  readonly directions: string[] = [];
  readonly strokeStyles: string[] = [];
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  font = '';
  textAlign: TextAlign = 'start';
  textBaseline: TextBaseline = 'alphabetic';
  direction: 'ltr' | 'rtl' | 'inherit' = 'inherit';
  globalAlpha = 1;

  save(): void {
    this.calls.push('save');
  }
  restore(): void {
    this.calls.push('restore');
  }
  setTransform(): void {
    this.calls.push('setTransform');
  }
  clearRect(): void {
    this.calls.push('clearRect');
  }
  beginPath(): void {
    this.calls.push('beginPath');
  }
  closePath(): void {
    this.calls.push('closePath');
  }
  moveTo(): void {
    this.calls.push('moveTo');
  }
  lineTo(): void {
    this.calls.push('lineTo');
  }
  quadraticCurveTo(): void {
    this.calls.push('quadraticCurveTo');
  }
  fill(): void {
    this.calls.push('fill');
  }
  stroke(): void {
    this.calls.push('stroke');
    this.strokeStyles.push(this.strokeStyle);
  }
  fillText(text: string): void {
    this.calls.push('fillText');
    this.texts.push(text);
    this.directions.push(this.direction);
  }
}

function scene(
  topics: number,
  branching = 6,
): {
  document: MaporaDocument;
  layout: Layout;
  index: SpatialIndex;
} {
  const document = syntheticDocument({ topics, branching });
  const layout = radialLayout(document);
  return { document, layout, index: indexOf(layout) };
}

describe('viewport', () => {
  it('round-trips world and screen coordinates', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -5000, max: 5000, noNaN: true }),
        fc.double({ min: -5000, max: 5000, noNaN: true }),
        fc.double({ min: 0.05, max: 6, noNaN: true }),
        (x, y, scale) => {
          const viewport: Viewport = {
            ...createViewport(800, 600),
            scale,
            centreX: 12,
            centreY: -8,
          };
          const back = screenToWorld(viewport, worldToScreen(viewport, { x, y }));
          expect(back.x).toBeCloseTo(x, 6);
          expect(back.y).toBeCloseTo(y, 6);
        },
      ),
      { numRuns: 500 },
    );
  });

  /**
   * The property that makes zooming feel right rather than merely correct: the
   * world point under the cursor must not move. A transform bug here shows up
   * as "zooming drifts", which is maddening to debug through a canvas.
   */
  it('keeps the anchor point fixed while zooming', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 800, noNaN: true }),
        fc.double({ min: 0, max: 600, noNaN: true }),
        fc.double({ min: 0.2, max: 5, noNaN: true }),
        (ax, ay, factor) => {
          const viewport = {
            ...createViewport(800, 600),
            centreX: 40,
            centreY: -25,
            scale: 1.3,
          };
          const anchor = { x: ax, y: ay };
          const before = screenToWorld(viewport, anchor);
          const after = screenToWorld(zoomAt(viewport, anchor, factor), anchor);
          expect(after.x).toBeCloseTo(before.x, 6);
          expect(after.y).toBeCloseTo(before.y, 6);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('clamps scale, and stops zooming at the limits', () => {
    expect(clampScale(1e9)).toBe(8);
    expect(clampScale(1e-9)).toBe(0.02);
    const far = { ...createViewport(800, 600), scale: 8 };
    expect(zoomAt(far, { x: 400, y: 300 }, 2)).toBe(far);
  });

  it('pans in world units, scaled', () => {
    const viewport = { ...createViewport(800, 600), scale: 2 };
    const moved = pan(viewport, 100, -50);
    expect(moved.centreX).toBe(-50);
    expect(moved.centreY).toBe(25);
  });

  it('frames bounds with a margin', () => {
    const { layout } = scene(60);
    const fitted = fitTo(createViewport(800, 600), layout.bounds, 40);
    const rect = visibleWorld(fitted);
    expect(rect.minX).toBeLessThanOrEqual(layout.bounds.minX);
    expect(rect.maxX).toBeGreaterThanOrEqual(layout.bounds.maxX);
    expect(rect.minY).toBeLessThanOrEqual(layout.bounds.minY);
    expect(rect.maxY).toBeGreaterThanOrEqual(layout.bounds.maxY);
  });

  it('never fits a small map larger than life size', () => {
    const { layout } = scene(1);
    const fitted = fitTo(createViewport(1280, 800), layout.bounds);
    expect(fitted.scale).toBe(FIT_MAX_SCALE);
    // ...and still centres it.
    expect(fitted.centreX).toBe((layout.bounds.minX + layout.bounds.maxX) / 2);
    expect(fitted.centreY).toBe((layout.bounds.minY + layout.bounds.maxY) / 2);
  });
});

describe('spatial index', () => {
  it('finds the topic under a point', () => {
    const { layout, index } = scene(80);
    for (const node of layout.nodes.values()) {
      expect(index.hitTest({ x: node.x, y: node.y })).toBe(node.id);
    }
  });

  it('misses empty space', () => {
    const { layout, index } = scene(40);
    expect(index.hitTest({ x: layout.bounds.maxX + 5_000, y: 0 })).toBeUndefined();
  });

  it('returns the deeper topic when boxes overlap', () => {
    const shallow = 't_00000000000000000000000001' as TopicId;
    const deep = 't_00000000000000000000000002' as TopicId;
    const index = new SpatialIndex([
      { id: shallow, minX: 0, minY: 0, maxX: 100, maxY: 100, depth: 0 },
      { id: deep, minX: 40, minY: 40, maxX: 60, maxY: 60, depth: 3 },
    ]);
    expect(index.hitTest({ x: 50, y: 50 })).toBe(deep);
    expect(index.hitTest({ x: 10, y: 10 })).toBe(shallow);
  });

  it('queries a rect, ascending, and matches a brute-force scan', () => {
    const { layout, index } = scene(300, 5);
    const boxes = boxesOf(layout);
    const rect = {
      minX: layout.bounds.minX,
      minY: layout.bounds.minY,
      maxX: (layout.bounds.minX + layout.bounds.maxX) / 2,
      maxY: (layout.bounds.minY + layout.bounds.maxY) / 2,
    };

    const got = index.queryIndices(rect);
    expect([...got].sort((a, b) => a - b)).toEqual(got);

    const brute: number[] = [];
    boxes.forEach((box, i) => {
      if (box.maxX < rect.minX || box.minX > rect.maxX) return;
      if (box.maxY < rect.minY || box.minY > rect.maxY) return;
      brute.push(i);
    });
    expect(got).toEqual(brute);
  });

  it('handles an empty index and a box spanning many cells', () => {
    expect(new SpatialIndex([]).hitTest({ x: 0, y: 0 })).toBeUndefined();
    expect(new SpatialIndex([]).query({ minX: -1, minY: -1, maxX: 1, maxY: 1 })).toEqual(
      [],
    );

    const wide = 't_00000000000000000000000003' as TopicId;
    const index = new SpatialIndex(
      [{ id: wide, minX: -500, minY: -10, maxX: 500, maxY: 10, depth: 1 }],
      20,
    );
    expect(index.hitTest({ x: 480, y: 0 })).toBe(wide);
    expect(index.hitTest({ x: -480, y: 0 })).toBe(wide);
  });
});

describe('drawing', () => {
  it('culls: a tight viewport draws far fewer nodes than the document holds', () => {
    const { document, layout, index } = scene(4_000);
    const context = new RecordingContext();
    const tight: Viewport = {
      ...createViewport(800, 600),
      scale: 1,
      centreX: 0,
      centreY: 0,
    };

    const stats = drawMap(context, layout, index, tight, document);
    expect(stats.nodesDrawn).toBeGreaterThan(0);
    expect(stats.nodesDrawn).toBeLessThan(400);
    expect(stats.nodesCulled).toBeGreaterThan(3_000);
    expect(stats.nodesDrawn + stats.nodesCulled).toBe(layout.nodes.size);
  });

  it('draws everything when the whole map is framed', () => {
    const { document, layout, index } = scene(120);
    const context = new RecordingContext();
    const fitted = fitTo(createViewport(1200, 900), layout.bounds);
    const stats = drawMap(context, layout, index, fitted, document);
    expect(stats.nodesDrawn).toBe(layout.nodes.size);
    expect(stats.nodesCulled).toBe(0);
  });

  it('drops to boxes, then to dots, as it zooms out', () => {
    const { document, layout, index } = scene(200);
    const context = new RecordingContext();
    const at = (scale: number): ReturnType<typeof drawMap> =>
      drawMap(context, layout, index, { ...createViewport(800, 600), scale }, document);

    expect(at(1).detail).toBe('full');
    expect(at(0.3).detail).toBe('boxes');
    expect(at(0.05).detail).toBe('dots');
  });

  it('draws no text below the text threshold', () => {
    const { document, layout, index } = scene(200);

    const full = new RecordingContext();
    drawMap(full, layout, index, { ...createViewport(800, 600), scale: 1 }, document);
    expect(full.texts.length).toBeGreaterThan(0);

    const coarse = new RecordingContext();
    drawMap(coarse, layout, index, { ...createViewport(800, 600), scale: 0.2 }, document);
    expect(coarse.texts).toEqual([]);
  });

  it('draws edges before nodes, so nodes sit on top', () => {
    const { document, layout, index } = scene(60);
    const context = new RecordingContext();
    drawMap(
      context,
      layout,
      index,
      fitTo(createViewport(900, 700), layout.bounds),
      document,
    );

    // fill[0] is the background; fill[1] is the first node body. The edge batch
    // is stroked between them.
    const fills = context.calls.reduce<number[]>((acc, call, i) => {
      if (call === 'fill') acc.push(i);
      return acc;
    }, []);
    const firstStroke = context.calls.indexOf('stroke');

    expect(fills.length).toBeGreaterThan(1);
    expect(firstStroke).toBeGreaterThan(fills[0]!);
    expect(firstStroke).toBeLessThan(fills[1]!);
  });

  it('strokes a selected topic differently', () => {
    const { document, layout, index } = scene(30);
    const selected = new Set([[...layout.nodes.keys()][3]!]);
    const context = new RecordingContext();
    drawMap(
      context,
      layout,
      index,
      fitTo(createViewport(900, 700), layout.bounds),
      document,
      { selected, theme: DARK_THEME },
    );
    expect(context.strokeStyles).toContain(DARK_THEME.selectedStroke);
    expect(context.strokeStyles).toContain(DARK_THEME.nodeStroke);
  });

  it('clears and restores the context exactly once per frame', () => {
    const { document, layout, index } = scene(40);
    const context = new RecordingContext();
    drawMap(context, layout, index, createViewport(800, 600), document);
    expect(context.calls.filter((c) => c === 'clearRect')).toHaveLength(1);
    expect(context.calls.filter((c) => c === 'save')).toHaveLength(1);
    expect(context.calls.filter((c) => c === 'restore')).toHaveLength(1);
  });

  it('uses supplied labels instead of scanning the document', () => {
    const { document, layout, index } = scene(20);
    const labels = new Map([...layout.nodes.keys()].map((id) => [id, 'LABEL']));
    const context = new RecordingContext();
    drawMap(
      context,
      layout,
      index,
      fitTo(createViewport(900, 700), layout.bounds),
      document,
      {},
      labels,
    );
    expect(new Set(context.texts)).toEqual(new Set(['LABEL']));
  });

  // A canvas left at `direction = 'inherit'` takes the page's LTR base for
  // every string, and an all-RTL label puts its "!" on the wrong end. Each of
  // the three kinds of user text - topic label, tag chip, relation label - must
  // set its own, and an LTR string drawn after an RTL one must be set back.
  it("sets every string's base direction from its own text", () => {
    const base = syntheticDocument({ topics: 20, branching: 6 });
    const [, arabic, hebrew, serbian] = base.topics;
    const texts = new Map([
      [arabic!.id, 'مرحبا بالعالم!'],
      [hebrew!.id, 'שלום!'],
      [serbian!.id, 'Čačak — ćevapi i šljive!'],
    ]);
    const document: MaporaDocument = {
      ...base,
      tags: { urgent: { label: 'דחוף' }, local: { label: 'hitno' } },
      topics: base.topics.map((topic) => {
        const text = texts.get(topic.id);
        if (text === undefined) return topic;
        return {
          ...topic,
          text: [{ t: text }],
          ...(topic.id === serbian!.id
            ? { tags: ['urgent' as TagId, 'local' as TagId] }
            : {}),
        };
      }),
      relations: [
        { id: 'r_1' as RelationId, from: arabic!.id, to: hebrew!.id, label: 'מקושר' },
      ],
    };
    const layout = radialLayout(document);
    const context = new RecordingContext();
    // Large enough to frame the map above the text threshold: at 900x700 the
    // longer labels push the scale to 0.42, the map draws as bare boxes, and
    // every assertion below would be checking nothing.
    const viewport = fitTo(createViewport(1800, 1400), layout.bounds);
    const stats = drawMap(context, layout, indexOf(layout), viewport, document);
    expect(stats.detail).toBe('full');

    const drawnAs = new Map(
      context.texts.map((text, i) => [text, context.directions[i]]),
    );
    expect(drawnAs.get('مرحبا بالعالم!')).toBe('rtl');
    expect(drawnAs.get('שלום!')).toBe('rtl');
    expect(drawnAs.get('Čačak — ćevapi i šljive!')).toBe('ltr');
    expect(drawnAs.get('דחוף')).toBe('rtl'); // tag chip
    expect(drawnAs.get('hitno')).toBe('ltr'); // tag chip, after an RTL one
    expect(drawnAs.get('מקושר')).toBe('rtl'); // relation label

    const plain = context.texts
      .map((text, i) => [text, context.directions[i]] as const)
      .filter(([text]) => text.startsWith('Topic'));
    expect(plain.length).toBeGreaterThan(10);
    for (const [, direction] of plain) expect(direction).toBe('ltr');
  });
});
