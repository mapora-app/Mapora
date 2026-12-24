import { describe, expect, it } from 'vitest';
import { syntheticDocument, type MaporaDocument } from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import { SvgContext, escapeXml, mapToSvg } from './svg.ts';

function named(text: string): MaporaDocument {
  const base = syntheticDocument({ topics: 3 });
  return {
    ...base,
    topics: base.topics.map((t) =>
      t.id === base.root ? { ...t, text: [{ t: text }] } : t,
    ),
  };
}

describe('a map printed as SVG', () => {
  it('keeps its text as text', () => {
    const doc = named('Zdravlje - ćčšđž');
    const { svg } = mapToSvg(horizontalLayout(doc), doc);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('>Zdravlje - ćčšđž</text>');
  });

  it('cannot be broken out of by what a topic says', () => {
    const doc = named('</text><script>alert(1)</script><text a="');
    const { svg } = mapToSvg(horizontalLayout(doc), doc);
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;/text&gt;&lt;script&gt;');
  });

  it('is the whole map, at actual size, with room around it', () => {
    const doc = syntheticDocument({ topics: 40 });
    const layout = horizontalLayout(doc);
    const printed = mapToSvg(layout, doc);
    const { minX, minY, maxX, maxY } = layout.bounds;
    expect(printed.width).toBeCloseTo(maxX - minX + 200);
    expect(printed.height).toBeCloseTo(maxY - minY + 200);
    // Nothing culled: every topic's label is there, not only the ones a screen would show.
    const texts = printed.svg.match(/<text /g) ?? [];
    expect(texts.length).toBeGreaterThanOrEqual(doc.topics.length);
  });
});

describe('the SVG drawing surface', () => {
  it('puts paths in device units and scales the pen with them', () => {
    const context = new SvgContext();
    context.setTransform(2, 0, 0, 2, 10, 20);
    context.strokeStyle = '#123456';
    context.lineWidth = 1.5;
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(5, 5);
    context.stroke();
    expect(context.toSvg(100, 100)).toContain(
      '<path d="M10 20L20 30" fill="none" stroke="#123456" stroke-width="3"/>',
    );
  });

  it('dashes in device units too', () => {
    const context = new SvgContext();
    context.setTransform(2, 0, 0, 2, 0, 0);
    context.setLineDash([4, 3]);
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(1, 0);
    context.stroke();
    expect(context.toSvg(10, 10)).toContain('stroke-dasharray="8 6"');
  });

  it('restores what save kept', () => {
    const context = new SvgContext();
    context.fillStyle = '#111111';
    context.save();
    context.fillStyle = '#222222';
    context.globalAlpha = 0.5;
    context.restore();
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(1, 1);
    context.fill();
    expect(context.toSvg(1, 1)).toContain('fill="#111111"/>');
  });

  it('refuses a colour that is not one', () => {
    const context = new SvgContext();
    context.fillStyle = 'red" onload="alert(1)';
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(1, 1);
    context.fill();
    const svg = context.toSvg(1, 1);
    expect(svg).toContain('fill="none"');
    expect(svg).not.toContain('onload');
  });

  it('says which way text runs and where it is anchored', () => {
    const context = new SvgContext();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.direction = 'rtl';
    context.fillText('مرحبا', 5, 6);
    const svg = context.toSvg(10, 10);
    expect(svg).toContain('text-anchor="middle"');
    expect(svg).toContain('dominant-baseline="central"');
    expect(svg).toContain('direction="rtl"');
  });

  it('escapes all five', () => {
    expect(escapeXml(`<a href="x" b='y'>&`)).toBe(
      '&lt;a href=&quot;x&quot; b=&#39;y&#39;&gt;&amp;',
    );
  });
});
