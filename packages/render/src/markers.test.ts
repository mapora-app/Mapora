import { describe, expect, it } from 'vitest';
import {
  syntheticDocument,
  type MaporaDocument,
  type MarkerId,
  type MarkerLegendEntry,
  type Topic,
} from '@mapora/core';
import { horizontalLayout, type LayoutNode, type Measure } from '@mapora/layout';
import {
  LIGHT_THEME,
  decoratedMeasure,
  drawMap,
  linkBadgeOf,
  showHereBadgeOf,
  textBoxOf,
  type DrawContext,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { STOCK_MARKERS, markerShapeOf } from './markers.ts';
import { indexOf } from './spatial.ts';
import { createViewport } from './viewport.ts';

/** What was painted: each fill or stroke with its colour and the points of its path. */
interface Paint {
  readonly op: 'fill' | 'stroke' | 'text' | 'dash';
  readonly style: string;
  readonly points: readonly { x: number; y: number }[];
  readonly text?: string;
}

function recorder(): { context: DrawContext; paints: Paint[] } {
  const paints: Paint[] = [];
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
    quadraticCurveTo(cx, cy, x, y) {
      path.push({ x: cx, y: cy }, { x, y });
    },
    fill() {
      paints.push({ op: 'fill', style: String(this.fillStyle), points: path });
    },
    stroke() {
      paints.push({ op: 'stroke', style: String(this.strokeStyle), points: path });
    },
    setLineDash(segments) {
      paints.push({ op: 'dash', style: segments.join(','), points: [] });
    },
    fillText(text, x, y) {
      paints.push({
        op: 'text',
        style: String(this.fillStyle),
        points: [{ x, y }],
        text,
      });
    },
  };
  return { context, paints };
}

const BASE = syntheticDocument({ topics: 4 });
const LEAF = BASE.topics.find((t) => t.parent !== null)!.id;

/** BASE with the first non-root topic changed, and the vocabulary it uses. */
function withLeaf(
  patch: Partial<Topic>,
  markers: Record<string, MarkerLegendEntry> = {},
): MaporaDocument {
  return {
    ...BASE,
    topics: BASE.topics.map((t) => (t.id === LEAF ? { ...t, ...patch } : t)),
    ...(Object.keys(markers).length > 0 ? { legend: { markers } } : {}),
  };
}

function draw(
  document: MaporaDocument,
  measure: Measure = decoratedMeasure(),
  options: Parameters<typeof drawMap>[5] = {},
): { node: LayoutNode; paints: Paint[] } {
  const layout = horizontalLayout(document, measure);
  const { context, paints } = recorder();
  const b = layout.bounds;
  const viewport = {
    ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
    centreX: (b.minX + b.maxX) / 2,
    centreY: (b.minY + b.maxY) / 2,
  };
  drawMap(context, layout, indexOf(layout), viewport, document, options);
  return { node: layout.nodes.get(LEAF)!, paints };
}

const inside = (node: LayoutNode, p: { x: number; y: number }): boolean =>
  Math.abs(p.x - node.x) <= node.width / 2 && Math.abs(p.y - node.y) <= node.height / 2;

const FLAGS = STOCK_MARKERS.filter((m) => m.group === 'Flags');
const flagColour = (m: (typeof STOCK_MARKERS)[number]): string =>
  m.shape.kind === 'flag' ? (m.shape.color ?? LIGHT_THEME.text) : '';

describe('markers', () => {
  it('knows every stock marker by id, and by the icon an imported legend carries', () => {
    expect(new Set(STOCK_MARKERS.map((m) => m.id)).size).toBe(STOCK_MARKERS.length);
    for (const m of STOCK_MARKERS) {
      expect(markerShapeOf(m.id, m.entry)).toEqual(m.shape);
      expect(markerShapeOf(m.id, undefined)).toEqual(m.shape);
    }
    // As the .mmap importer writes it: the icon decides, whatever the id.
    const imported = { label: 'FlagGreen', icon: 'urn:mindjet:FlagGreen' };
    expect(markerShapeOf('m-7' as MarkerId, imported)).toEqual({
      kind: 'flag',
      color: '#2e9b57',
    });
    expect(
      markerShapeOf('m-8' as MarkerId, { label: 'X', icon: 'urn:mindjet:Unheard' }),
    ).toBe(undefined);
  });

  it('draws every one of a short topic’s markers inside its box', () => {
    const legend = Object.fromEntries(FLAGS.map((m) => [m.id, m.entry]));
    const doc = withLeaf({ text: [{ t: 'A' }], markers: FLAGS.map((m) => m.id) }, legend);
    const { node, paints } = draw(doc);
    const colours = new Set(FLAGS.map(flagColour));
    const flagPaints = paints.filter((p) => p.op === 'fill' && colours.has(p.style));
    // One pennant per flag, each of its own colour, nothing outside the box.
    expect(new Set(flagPaints.map((p) => p.style))).toEqual(colours);
    for (const paint of flagPaints) {
      for (const point of paint.points) expect(inside(node, point)).toBe(true);
    }
  });

  // A layout sized by some other measure - an older one, a plugin's - can
  // hand the renderer a box too small. It still draws nothing outside it.
  it('leaves off the markers a box too narrow for them cannot hold', () => {
    const legend = Object.fromEntries(FLAGS.map((m) => [m.id, m.entry]));
    const doc = withLeaf({ markers: FLAGS.map((m) => m.id) }, legend);
    const { node, paints } = draw(doc, () => ({ width: 48, height: 60 }));
    const colours = new Set(FLAGS.map(flagColour));
    const flagPaints = paints.filter((p) => p.op === 'fill' && colours.has(p.style));
    expect(flagPaints.length).toBeGreaterThan(0);
    expect(flagPaints.length).toBeLessThan(FLAGS.length);
    for (const paint of flagPaints) {
      for (const point of paint.points) expect(inside(node, point)).toBe(true);
    }
  });

  it('gives markers alone their row, and keeps the label clear of it', () => {
    const plain = horizontalLayout(BASE, decoratedMeasure()).nodes.get(LEAF)!;
    const doc = withLeaf(
      { markers: [FLAGS[0]!.id] },
      { [FLAGS[0]!.id]: FLAGS[0]!.entry },
    );
    const marked = horizontalLayout(doc, decoratedMeasure()).nodes.get(LEAF)!;
    expect(marked.height).toBe(plain.height + 16);
    const topic = doc.topics.find((t) => t.id === LEAF)!;
    expect(textBoxOf(marked, topic).height).toBe(
      textBoxOf(
        plain,
        BASE.topics.find((t) => t.id === LEAF),
      ).height,
    );
  });

  it('shows a marker it has no shape for as its label', () => {
    const doc = withLeaf(
      { markers: ['taskatrisk' as MarkerId] },
      { taskatrisk: { label: 'TaskAtRisk', icon: 'urn:mindjet:TaskAtRisk' } },
    );
    const { paints } = draw(doc);
    expect(paints.some((p) => p.op === 'text' && p.text === 'TaskAtRisk')).toBe(true);
  });
});

describe('the note mark', () => {
  const marks = (doc: MaporaDocument): Paint[] =>
    draw(doc).paints.filter((p) => p.op === 'fill' && p.style === LIGHT_THEME.noteMark);

  it('folds the corner of a topic with a note, inside its box', () => {
    const doc = withLeaf({ note: [{ t: 'Remember the milk' }] });
    const found = marks(doc);
    expect(found).toHaveLength(1);
    const { node } = draw(doc);
    for (const point of found[0]!.points) {
      expect(inside(node, point)).toBe(true);
      expect(point.x).toBeGreaterThan(node.x); // the right-hand corner
      expect(point.y).toBeLessThan(node.y); // at the top
    }
  });

  it('is not drawn for no note, or a note of only whitespace', () => {
    expect(marks(BASE)).toHaveLength(0);
    expect(marks(withLeaf({ note: [{ t: '  \n ' }] }))).toHaveLength(0);
  });
});

describe('the link mark', () => {
  const linked = withLeaf({ link: { href: 'Health.mapora' } });

  it('is drawn where linkBadgeOf says - inside the box, below the label - which is where a click follows it', () => {
    const { node, paints } = draw(linked);
    const topic = linked.topics.find((t) => t.id === LEAF);
    const badge = linkBadgeOf(node, topic)!;
    expect(badge).toBeDefined();
    const text = textBoxOf(node, topic);
    expect(badge.y).toBeGreaterThanOrEqual(text.y + text.height);
    expect(inside(node, { x: badge.x, y: badge.y })).toBe(true);
    expect(inside(node, { x: badge.x + badge.width, y: badge.y + badge.height })).toBe(
      true,
    );
    // Strokes in the theme's text colour, every point within the badge.
    const marks = paints.filter(
      (p) =>
        p.op === 'stroke' &&
        p.style === LIGHT_THEME.text &&
        p.points.length > 0 &&
        p.points.every(
          (q) =>
            q.x >= badge.x &&
            q.x <= badge.x + badge.width &&
            q.y >= badge.y &&
            q.y <= badge.y + badge.height,
        ),
    );
    expect(marks.length).toBeGreaterThanOrEqual(2); // the box, and the arrow
  });

  it('is nowhere on a topic without a link', () => {
    const { node } = draw(BASE);
    expect(
      linkBadgeOf(
        node,
        BASE.topics.find((t) => t.id === LEAF),
      ),
    ).toBeUndefined();
  });

  it('gets the box the room for it, before any markers', () => {
    const measure = decoratedMeasure();
    const plain = BASE.topics.find((t) => t.id === LEAF)!;
    const withLink = linked.topics.find((t) => t.id === LEAF)!;
    expect(measure(withLink).height).toBeGreaterThan(measure(plain).height);
    // Enough markers that the row, not the label, decides the width.
    const flags = { markers: STOCK_MARKERS.slice(0, 10).map((m) => m.id) };
    expect(measure({ ...withLink, ...flags }).width).toBeGreaterThan(
      measure({ ...plain, ...flags }).width,
    );
  });
});

describe('a linked map shown here', () => {
  const toMap = withLeaf({ link: { href: 'Health.mapora' } });
  const toWeb = withLeaf({ link: { href: 'https://example.com' } });

  it('has a toggle just after the link mark - for a map link only', () => {
    const { node } = draw(toMap);
    const topic = toMap.topics.find((t) => t.id === LEAF);
    const link = linkBadgeOf(node, topic)!;
    const toggle = showHereBadgeOf(node, topic)!;
    expect(toggle.y).toBe(link.y);
    expect(toggle.x).toBeGreaterThan(link.x + link.width);
    expect(
      inside(node, { x: toggle.x + toggle.width, y: toggle.y + toggle.height }),
    ).toBe(true);
    const web = draw(toWeb);
    expect(
      showHereBadgeOf(
        web.node,
        toWeb.topics.find((t) => t.id === LEAF),
      ),
    ).toBeUndefined();
  });

  it('points right while hidden and down while shown', () => {
    const chevron = (shownHere: ReadonlySet<string>) => {
      const { node, paints } = draw(toMap, decoratedMeasure(), {
        shownHere: shownHere as never,
      });
      const at = showHereBadgeOf(
        node,
        toMap.topics.find((t) => t.id === LEAF),
      )!;
      const mark = paints.find(
        (p) =>
          p.op === 'stroke' &&
          p.points.length === 3 &&
          p.points.every(
            (q) =>
              q.x >= at.x &&
              q.x <= at.x + at.width &&
              q.y >= at.y &&
              q.y <= at.y + at.height,
          ),
      )!;
      const [a, tip, b] = mark.points;
      return tip!.x > a!.x && tip!.x > b!.x
        ? 'right'
        : tip!.y > a!.y && tip!.y > b!.y
          ? 'down'
          : '?';
    };
    expect(chevron(new Set())).toBe('right');
    expect(chevron(new Set([LEAF]))).toBe('down');
  });

  it('draws a topic from the other map paler and dashed', () => {
    const { node, paints } = draw(BASE, decoratedMeasure(), {
      fromElsewhere: (id) => id === LEAF,
    });
    const fill = paints.find(
      (p) =>
        p.op === 'fill' &&
        p.style === LIGHT_THEME.elsewhereFill &&
        p.points.some((q) => inside(node, q)),
    );
    expect(fill).toBeDefined();
    expect(paints.filter((p) => p.op === 'dash').map((p) => p.style)).toEqual([
      '4,3',
      '',
    ]);
    // Not for this map's own.
    expect(draw(BASE).paints.filter((p) => p.op === 'dash')).toEqual([]);
  });
});
