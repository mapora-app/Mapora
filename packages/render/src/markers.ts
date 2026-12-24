/**
 * Markers: the small icons a topic carries - flags, faces, symbols, arrows.
 *
 * A marker is a legend entry - id, label, optional icon - and the legend is
 * data: a map imported from MindManager brings its own. What lives HERE is how
 * this renderer draws the ones it recognises, and the stock set the app offers
 * when a map has none yet.
 *
 * Every shape is drawn with paths, not font glyphs. A glyph's look depends on
 * which fonts the machine has, and where an emoji font answers, the colour is
 * ignored entirely - a red flag and a green one would draw the same.
 */
import type { MarkerId, MarkerLegendEntry } from '@mapora/core';
import type { DrawContext } from './context.ts';

export type MarkerSymbol =
  'check' | 'cross' | 'question' | 'exclamation' | 'up' | 'down' | 'left' | 'right';

export type MarkerShape =
  /** `color` undefined: the theme's text colour, so a black flag shows in the dark. */
  | { readonly kind: 'flag'; readonly color: string | undefined }
  | { readonly kind: 'face'; readonly mood: -1 | 0 | 1 }
  | { readonly kind: 'star'; readonly color: string }
  | { readonly kind: 'symbol'; readonly symbol: MarkerSymbol; readonly color: string };

export interface StockMarker {
  readonly id: MarkerId;
  readonly entry: MarkerLegendEntry;
  readonly shape: MarkerShape;
  readonly group: 'Flags' | 'Faces' | 'Symbols' | 'Arrows';
}

// Ids follow the .mmap importer: the icon type, without `urn:mindjet:`,
// lowercased. Flagging a topic in a map imported from MindManager then reuses
// the flag the map already defines instead of adding a second one. Icon types
// are given only where they are MindManager's own names; the rest are ours.
function stock(
  name: string,
  label: string,
  group: StockMarker['group'],
  shape: MarkerShape,
  mindjet: boolean,
): StockMarker {
  return {
    id: name.toLowerCase() as MarkerId,
    entry: mindjet ? { label, icon: `urn:mindjet:${name}` } : { label },
    shape,
    group,
  };
}

const flag = (color: string | undefined): MarkerShape => ({ kind: 'flag', color });
const symbol = (s: MarkerSymbol, color: string): MarkerShape => ({
  kind: 'symbol',
  symbol: s,
  color,
});

/** The markers the app offers, in the order it offers them. */
export const STOCK_MARKERS: readonly StockMarker[] = [
  stock('FlagRed', 'Red flag', 'Flags', flag('#d0392b'), true),
  stock('FlagOrange', 'Orange flag', 'Flags', flag('#e07b24'), true),
  stock('FlagYellow', 'Yellow flag', 'Flags', flag('#e2b714'), true),
  stock('FlagGreen', 'Green flag', 'Flags', flag('#2e9b57'), true),
  stock('FlagBlue', 'Blue flag', 'Flags', flag('#2f78c4'), true),
  stock('FlagPurple', 'Purple flag', 'Flags', flag('#8a4fc2'), true),
  stock('FlagBlack', 'Black flag', 'Flags', flag(undefined), true),
  stock('SmileyHappy', 'Happy', 'Faces', { kind: 'face', mood: 1 }, true),
  stock('SmileyNeutral', 'Neutral', 'Faces', { kind: 'face', mood: 0 }, true),
  stock('SmileySad', 'Sad', 'Faces', { kind: 'face', mood: -1 }, true),
  stock('Check', 'Done', 'Symbols', symbol('check', '#2e9b57'), false),
  stock('Cross', 'No', 'Symbols', symbol('cross', '#d0392b'), false),
  stock('Question', 'Question', 'Symbols', symbol('question', '#2f78c4'), false),
  stock('Exclamation', 'Important', 'Symbols', symbol('exclamation', '#e07b24'), false),
  stock('Star', 'Star', 'Symbols', { kind: 'star', color: '#e2a814' }, false),
  stock('ArrowUp', 'Up', 'Arrows', symbol('up', '#6b665d'), true),
  stock('ArrowDown', 'Down', 'Arrows', symbol('down', '#6b665d'), true),
  stock('ArrowLeft', 'Left', 'Arrows', symbol('left', '#6b665d'), true),
  stock('ArrowRight', 'Right', 'Arrows', symbol('right', '#6b665d'), true),
];

const BY_KEY = new Map(STOCK_MARKERS.map((m) => [m.id as string, m.shape]));

/**
 * The shape to draw for a marker, or undefined for one this renderer does not
 * know - which is then drawn as its label. The icon decides when there is one,
 * because that is what an imported legend carries; the id otherwise.
 */
export function markerShapeOf(
  id: MarkerId,
  entry: MarkerLegendEntry | undefined,
): MarkerShape | undefined {
  const key =
    entry?.icon !== undefined
      ? entry.icon.replace(/^urn:mindjet:/i, '').toLowerCase()
      : id.toLowerCase();
  return BY_KEY.get(key);
}

function traceCircle(context: DrawContext, cx: number, cy: number, r: number): void {
  context.beginPath();
  context.moveTo(cx + r, cy);
  for (let step = 1; step <= 20; step++) {
    const a = (step / 20) * Math.PI * 2;
    context.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  context.closePath();
}

/** An arrow's points pointing up, turned to face `symbol`. */
function arrowPoints(symbol: 'up' | 'down' | 'left' | 'right'): [number, number][] {
  const up: [number, number][] = [
    [0, 2.8],
    [0, -2.8],
    [-2.4, -0.4],
    [0, -2.8],
    [2.4, -0.4],
  ];
  const turn = (f: (x: number, y: number) => [number, number]) =>
    up.map(([x, y]) => f(x, y));
  switch (symbol) {
    case 'up':
      return up;
    case 'down':
      return turn((x, y) => [x, -y]);
    case 'left':
      return turn((x, y) => [y, x]);
    case 'right':
      return turn((x, y) => [-y, x]);
  }
}

/**
 * Draw one marker in the `size`-square whose top-left is (x, y), in world
 * coordinates. Leaves fill, stroke, font and alignment changed - callers set
 * what they need before drawing anything else.
 */
export function drawMarker(
  context: DrawContext,
  shape: MarkerShape,
  x: number,
  y: number,
  size: number,
  ink: { readonly text: string; readonly fontFamily: string },
): void {
  const cx = x + size / 2;
  const cy = y + size / 2;
  const s = size / 12; // the shapes below are drawn on a 12-unit square
  switch (shape.kind) {
    case 'flag': {
      const color = shape.color ?? ink.text;
      context.strokeStyle = color;
      context.lineWidth = 1.2 * s;
      context.beginPath();
      context.moveTo(x + 2.5 * s, y + 1 * s);
      context.lineTo(x + 2.5 * s, y + 11.5 * s);
      context.stroke();
      context.fillStyle = color;
      context.beginPath();
      context.moveTo(x + 3 * s, y + 1.2 * s);
      context.lineTo(x + 11 * s, y + 4 * s);
      context.lineTo(x + 3 * s, y + 6.8 * s);
      context.closePath();
      context.fill();
      return;
    }
    case 'face': {
      traceCircle(context, cx, cy, 5.5 * s);
      context.fillStyle = '#f2c94c';
      context.fill();
      context.strokeStyle = '#9a7b16';
      context.lineWidth = 0.9 * s;
      context.stroke();
      context.fillStyle = '#5a4708';
      for (const ex of [-2, 2]) {
        traceCircle(context, cx + ex * s, cy - 1.4 * s, 0.85 * s);
        context.fill();
      }
      context.beginPath();
      context.moveTo(cx - 2.6 * s, cy + 1.9 * s);
      context.quadraticCurveTo(
        cx,
        cy + (1.9 + shape.mood * 2.6) * s,
        cx + 2.6 * s,
        cy + 1.9 * s,
      );
      context.strokeStyle = '#5a4708';
      context.stroke();
      return;
    }
    case 'star': {
      context.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = (i % 2 === 0 ? 5.8 : 2.4) * s;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const px = cx + r * Math.cos(a);
        const py = cy + 0.4 * s + r * Math.sin(a);
        if (i === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      }
      context.closePath();
      context.fillStyle = shape.color;
      context.fill();
      return;
    }
    case 'symbol': {
      traceCircle(context, cx, cy, 5.8 * s);
      context.fillStyle = shape.color;
      context.fill();
      context.strokeStyle = '#ffffff';
      context.fillStyle = '#ffffff';
      context.lineWidth = 1.5 * s;
      const { symbol: mark } = shape;
      if (mark === 'question' || mark === 'exclamation') {
        context.font = `700 ${Math.round(9 * s)}px ${ink.fontFamily}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.direction = 'ltr';
        context.fillText(mark === 'question' ? '?' : '!', cx, cy + 0.5 * s);
        return;
      }
      context.beginPath();
      if (mark === 'check') {
        context.moveTo(cx - 2.7 * s, cy + 0.1 * s);
        context.lineTo(cx - 0.8 * s, cy + 2.1 * s);
        context.lineTo(cx + 2.8 * s, cy - 2.2 * s);
      } else if (mark === 'cross') {
        context.moveTo(cx - 2.2 * s, cy - 2.2 * s);
        context.lineTo(cx + 2.2 * s, cy + 2.2 * s);
        context.moveTo(cx + 2.2 * s, cy - 2.2 * s);
        context.lineTo(cx - 2.2 * s, cy + 2.2 * s);
      } else {
        const points = arrowPoints(mark);
        points.forEach(([px, py], i) => {
          if (i === 0) context.moveTo(cx + px * s, cy + py * s);
          else context.lineTo(cx + px * s, cy + py * s);
        });
      }
      context.stroke();
      return;
    }
  }
}
