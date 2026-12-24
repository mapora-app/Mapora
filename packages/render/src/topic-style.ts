/**
 * How a topic looks, from its `style` - presentation only, carrying no
 * meaning (docs/02), and never written by an agent (ADR-0012 rule 4).
 * See ADR-0024.
 *
 *     style: {
 *       fill: '#bfdbfe',      // the box's colour
 *       text: '#1f1d1a',      // the label's; chosen for contrast when absent
 *       shape: 'capsule',     // rounded | rectangle | capsule | underline | none
 *       bold: true,
 *       branch: '#2563eb',    // the line to this topic - and to everything under it
 *       boundary: { shape: 'rounded', colour: '#2563eb' },
 *       callout: true,        // beside its parent, not in the branch
 *     }
 *
 * `style` is open: what is not understood here is kept, untouched. What IS
 * read is checked: a colour is `#rgb` or `#rrggbb` (or MindManager's
 * `aarrggbb`, as the importer finds it) and nothing else, since it reaches a
 * canvas and an SVG.
 */
import type { MaporaDocument, Topic, TopicId } from '@mapora/core';

export type TopicShape = 'rounded' | 'rectangle' | 'capsule' | 'underline' | 'none';
export const TOPIC_SHAPES: readonly TopicShape[] = [
  'rounded',
  'rectangle',
  'capsule',
  'underline',
  'none',
];

export type BoundaryShape = 'rounded' | 'rectangle' | 'wavy';
export const BOUNDARY_SHAPES: readonly BoundaryShape[] = ['rounded', 'rectangle', 'wavy'];

export interface Boundary {
  readonly shape: BoundaryShape;
  readonly colour: string;
}

export interface TopicLook {
  readonly fill?: string;
  readonly text?: string;
  readonly shape: TopicShape;
  readonly bold: boolean;
  readonly branch?: string;
  readonly boundary?: Boundary;
  readonly callout: boolean;
}

/** Colours offered for fills, text, branches and boundaries: light ones to fill, strong ones to draw with. */
export const PALETTE: readonly string[] = [
  '#fef3c7',
  '#fee2e2',
  '#dcfce7',
  '#dbeafe',
  '#ede9fe',
  '#ffedd5',
  '#dc2626',
  '#ea580c',
  '#ca8a04',
  '#16a34a',
  '#2563eb',
  '#7c3aed',
  '#db2777',
  '#0f766e',
  '#4b5563',
  '#1f1d1a',
];

const DEFAULT_BOUNDARY = '#2563eb';

/** A colour as `#rrggbb`, from what a style may hold - or `undefined` for anything that is not one. */
export function colourOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join('')}`;
  // MindManager writes colours as AARRGGBB, without a #.
  if (/^[0-9a-f]{8}$/.test(v)) return `#${v.slice(2)}`;
  return undefined;
}

/** Whether a colour is light enough to want dark text on it. */
export function isLight(colour: string): boolean {
  const n = Number.parseInt(colour.slice(1), 16);
  const channel = (shift: number) => {
    const c = ((n >> shift) & 0xff) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
  return luminance > 0.4;
}

/** Text that reads on `fill`. */
export function textOn(fill: string): string {
  return isLight(fill) ? '#1f1d1a' : '#ffffff';
}

export function lookOf(topic: Topic | undefined): TopicLook {
  const style = (topic?.style ?? {}) as Readonly<Record<string, unknown>>;
  const shape = TOPIC_SHAPES.includes(style['shape'] as TopicShape)
    ? (style['shape'] as TopicShape)
    : 'rounded';
  const fill = colourOf(style['fill']);
  const text = colourOf(style['text']);
  const branch = colourOf(style['branch']);
  const raw = style['boundary'];
  let boundary: Boundary | undefined;
  if (typeof raw === 'object' && raw !== null) {
    const b = raw as Readonly<Record<string, unknown>>;
    boundary = {
      shape: BOUNDARY_SHAPES.includes(b['shape'] as BoundaryShape)
        ? (b['shape'] as BoundaryShape)
        : 'rounded',
      colour: colourOf(b['colour']) ?? DEFAULT_BOUNDARY,
    };
  }
  return {
    ...(fill !== undefined ? { fill } : {}),
    ...(text !== undefined ? { text } : {}),
    shape,
    bold: style['bold'] === true,
    ...(branch !== undefined ? { branch } : {}),
    ...(boundary !== undefined ? { boundary } : {}),
    callout: style['callout'] === true && topic?.parent !== null,
  };
}

const BRANCHES = new WeakMap<MaporaDocument, ReadonlyMap<TopicId, string>>();

/**
 * Each topic's branch colour: its own, or the nearest one above it - so
 * colouring a main branch colours everything under it, as MindManager does.
 * Built once per document.
 */
export function branchColours(doc: MaporaDocument): ReadonlyMap<TopicId, string> {
  const known = BRANCHES.get(doc);
  if (known !== undefined) return known;
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  // `null` remembers "no colour" too, so no topic's ancestors are walked twice.
  const found = new Map<TopicId, string | null>();
  const colourFor = (topic: Topic): string | null => {
    const known = found.get(topic.id);
    if (known !== undefined) return known;
    const own = colourOf(
      (topic.style as Record<string, unknown> | undefined)?.['branch'],
    );
    const parent = topic.parent === null ? undefined : byId.get(topic.parent);
    const colour = own ?? (parent === undefined ? null : colourFor(parent));
    found.set(topic.id, colour);
    return colour;
  };
  const colours = new Map<TopicId, string>();
  for (const topic of doc.topics) {
    const colour = colourFor(topic);
    if (colour !== null) colours.set(topic.id, colour);
  }
  BRANCHES.set(doc, colours);
  return colours;
}
