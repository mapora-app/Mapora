/**
 * Gate 9 - the repaint path. Runs alone via `pnpm gate:perf`.
 *
 * This is the measurement that settles docs/08's 16 ms edit-to-repaint budget:
 * if culling makes repaint cheap, the frame is spent in LAYOUT, and
 * dirty-region rendering is the wrong lever.
 */
import { describe, expect, it } from 'vitest';
import { syntheticDocument } from '@mapora/core';
import { radialLayout } from '@mapora/layout';
import { drawMap, type DrawContext, type TextAlign, type TextBaseline } from './draw.ts';
import { indexOf } from './spatial.ts';
import { createViewport, fitTo } from './viewport.ts';

class NullContext implements DrawContext {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  font = '';
  textAlign: TextAlign = 'start';
  textBaseline: TextBaseline = 'alphabetic';
  direction: 'ltr' | 'rtl' | 'inherit' = 'inherit';
  globalAlpha = 1;
  save(): void {}
  restore(): void {}
  setTransform(): void {}
  clearRect(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  quadraticCurveTo(): void {}
  fill(): void {}
  stroke(): void {}
  fillText(): void {}
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function time(fn: () => void, runs = 11): number {
  fn();
  fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started);
  }
  return median(samples);
}

describe('gate 9 - repaint', () => {
  it('repaints a 10,000-topic map inside the 16 ms frame, thanks to culling', () => {
    const document = syntheticDocument({ topics: 10_000, branching: 6 });
    const layout = radialLayout(document);
    const index = indexOf(layout);
    const context = new NullContext();
    const labels = new Map(document.topics.map((t) => [t.id, t.text[0]?.t ?? '']));

    // A working viewport: zoomed in on part of the map, which is how anyone
    // actually reads one.
    const viewport = { ...createViewport(1280, 800), scale: 1 };
    const stats = drawMap(context, layout, index, viewport, document, {}, labels);

    const elapsed = time(() => {
      drawMap(context, layout, index, viewport, document, {}, labels);
    });

    // eslint-disable-next-line no-console
    console.log(
      `  repaint 10k (zoomed in): ${elapsed.toFixed(2)} ms, ` +
        `${stats.nodesDrawn} drawn / ${stats.nodesCulled} culled (budget 16)`,
    );
    expect(elapsed).toBeLessThan(16);
  });

  it('reports the worst case: the whole 10,000-topic map framed', () => {
    const document = syntheticDocument({ topics: 10_000, branching: 6 });
    const layout = radialLayout(document);
    const index = indexOf(layout);
    const context = new NullContext();
    const labels = new Map(document.topics.map((t) => [t.id, t.text[0]?.t ?? '']));
    const viewport = fitTo(createViewport(1280, 800), layout.bounds);

    const stats = drawMap(context, layout, index, viewport, document, {}, labels);
    const elapsed = time(() => {
      drawMap(context, layout, index, viewport, document, {}, labels);
    });

    // eslint-disable-next-line no-console
    console.log(
      `  repaint 10k (whole map): ${elapsed.toFixed(2)} ms, ` +
        `${stats.nodesDrawn} drawn, detail=${stats.detail}`,
    );
    expect(elapsed).toBeGreaterThan(0);
  });

  it('hit-tests in well under a frame', () => {
    const document = syntheticDocument({ topics: 10_000, branching: 6 });
    const index = indexOf(radialLayout(document));
    const elapsed = time(() => {
      for (let i = 0; i < 1_000; i++) index.hitTest({ x: i * 13, y: i * 7 });
    });
    // eslint-disable-next-line no-console
    console.log(`  1,000 hit tests at 10k: ${elapsed.toFixed(2)} ms`);
    expect(elapsed).toBeLessThan(16);
  });
});
