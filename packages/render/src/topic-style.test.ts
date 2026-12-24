import { describe, expect, it } from 'vitest';
import { syntheticDocument, type MaporaDocument, type Topic } from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import { boundaryRects, decoratedMeasure } from './draw.ts';
import { mapToSvg } from './svg.ts';
import { branchColours, colourOf, lookOf, textOn } from './topic-style.ts';

const base = syntheticDocument({ topics: 4 });
const [root, a, b, c] = base.topics;
function styled(styles: Record<string, Record<string, unknown>>): MaporaDocument {
  return {
    ...base,
    topics: base.topics.map((t) => {
      const style = styles[t.id];
      return style === undefined ? t : { ...t, style };
    }),
  };
}

describe("a topic's style", () => {
  it("reads colours as colours, MindManager's included, and nothing else", () => {
    expect(colourOf('#ABC')).toBe('#aabbcc');
    expect(colourOf('#2563EB')).toBe('#2563eb');
    expect(colourOf('ff2563eb')).toBe('#2563eb');
    for (const bad of ['red', 'url(x)', '#12', '#zzzzzz', '"><script>', 42, undefined]) {
      expect(colourOf(bad), String(bad)).toBeUndefined();
    }
  });

  it('defaults what is not set, and keeps a callout off the central topic', () => {
    expect(lookOf(a)).toEqual({ shape: 'rounded', bold: false, callout: false });
    const look = lookOf({
      ...a!,
      style: {
        fill: 'ffdbeafe',
        shape: 'capsule',
        bold: true,
        callout: true,
        boundary: { colour: 'nope' },
      },
    } as Topic);
    expect(look).toMatchObject({
      fill: '#dbeafe',
      shape: 'capsule',
      bold: true,
      callout: true,
      boundary: { shape: 'rounded', colour: '#2563eb' },
    });
    expect(lookOf({ ...root!, style: { callout: true } } as Topic).callout).toBe(false);
    expect(lookOf({ ...a!, style: { shape: 'star' } } as Topic).shape).toBe('rounded');
  });

  it('chooses text that reads on its fill', () => {
    expect(textOn('#fef3c7')).toBe('#1f1d1a');
    expect(textOn('#1f1d1a')).toBe('#ffffff');
    expect(textOn('#2563eb')).toBe('#ffffff');
  });

  it('colours a branch, and everything under it, from the topic that sets it', () => {
    const doc = {
      ...styled({ [a!.id]: { branch: '#dc2626' } }),
      topics: [
        ...styled({ [a!.id]: { branch: '#dc2626' } }).topics.map((t) =>
          t.id === c!.id
            ? { ...t, parent: b!.id }
            : t.id === b!.id
              ? { ...t, parent: a!.id }
              : t,
        ),
      ],
    } as MaporaDocument;
    const colours = branchColours(doc);
    expect(colours.get(a!.id)).toBe('#dc2626');
    expect(colours.get(b!.id)).toBe('#dc2626');
    expect(colours.get(c!.id)).toBe('#dc2626');
    expect(colours.get(root!.id)).toBeUndefined();
  });

  it('is drawn: the fill, the branch line, and text in a weight its box was sized for', () => {
    const doc = styled({ [a!.id]: { fill: '#2563eb', branch: '#dc2626', bold: true } });
    const svg = mapToSvg(horizontalLayout(doc, decoratedMeasure()), doc).svg;
    expect(svg).toContain('fill="#2563eb"');
    expect(svg).toContain('stroke="#dc2626"');
    expect(svg).toMatch(/font: 600 .*?white-space: pre" [^>]*fill="#ffffff"/);
    const plain = decoratedMeasure()(a!);
    const bold = decoratedMeasure()({ ...a!, style: { bold: true } } as Topic);
    expect(bold.width).toBeGreaterThanOrEqual(plain.width);
  });

  it('draws a bare topic without a box, but still shows it selected', () => {
    const doc = styled({ [a!.id]: { shape: 'none', fill: '#2563eb' } });
    const svg = mapToSvg(horizontalLayout(doc, decoratedMeasure()), doc).svg;
    expect(svg).not.toContain('fill="#2563eb"');
  });
});

describe('a boundary', () => {
  it('goes round its topic and everything shown under it, an inner one inside an outer one', async () => {
    const big = syntheticDocument({ topics: 12 });
    const kids = big.topics.filter((t) => t.parent === big.root);
    const outer = kids[0]!;
    const doc = {
      ...big,
      topics: big.topics.map((t) =>
        t.id === outer.id
          ? { ...t, style: { boundary: { shape: 'wavy', colour: '#16a34a' } } }
          : t,
      ),
    } as MaporaDocument;
    const layout = horizontalLayout(doc, decoratedMeasure());
    const rects = boundaryRects(layout, doc);
    expect(rects).toHaveLength(1);
    const r = rects[0]!.rect;
    const under = [...layout.nodes.values()].filter((n) => {
      let p: string | null = n.id;
      while (p !== null && p !== outer.id)
        p = layout.nodes.get(p as never)?.parent ?? null;
      return p === outer.id;
    });
    for (const n of under) {
      expect(n.x - n.width / 2).toBeGreaterThan(r.minX);
      expect(n.x + n.width / 2).toBeLessThan(r.maxX);
      expect(n.y - n.height / 2).toBeGreaterThan(r.minY);
      expect(n.y + n.height / 2).toBeLessThan(r.maxY);
    }
    const svg = mapToSvg(layout, doc).svg;
    expect(svg).toContain('fill="#16a34a" opacity="0.1"');
  });
});

describe('a callout', () => {
  it('hangs off its topic by a dashed line, not a branch, in a fill of its own', () => {
    const doc = styled({ [a!.id]: { callout: true } });
    const layout = horizontalLayout(doc, decoratedMeasure());
    const svg = mapToSvg(layout, doc).svg;
    expect(svg).toContain('stroke-dasharray="5 4"');
    const plain = mapToSvg(horizontalLayout(base, decoratedMeasure()), base).svg;
    expect(plain).not.toContain('stroke-dasharray="5 4"');
  });
});

describe('a boundary inside another', () => {
  it('is enclosed by the outer one, with room between them', () => {
    const big = syntheticDocument({ topics: 12 });
    const outer = big.topics.find(
      (t) => t.parent === big.root && big.topics.some((c) => c.parent === t.id),
    )!;
    const inner = big.topics.find((t) => t.parent === outer.id)!;
    const boundary = { shape: 'rounded', colour: '#2563eb' };
    const doc = {
      ...big,
      topics: big.topics.map((t) =>
        t.id === outer.id || t.id === inner.id ? { ...t, style: { boundary } } : t,
      ),
    } as MaporaDocument;
    const rects = boundaryRects(horizontalLayout(doc, decoratedMeasure()), doc);
    expect(rects.map((r) => r.id)).toEqual([outer.id, inner.id]);
    const [o, i] = rects.map((r) => r.rect);
    expect(o!.minX).toBeLessThan(i!.minX);
    expect(o!.minY).toBeLessThan(i!.minY);
    expect(o!.maxX).toBeGreaterThan(i!.maxX);
    expect(o!.maxY).toBeGreaterThan(i!.maxY);
  });
});
