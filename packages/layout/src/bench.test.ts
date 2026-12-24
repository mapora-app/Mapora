/**
 * Gate 9 - performance budgets, layout portion. See docs/08-quality-gates.md.
 *
 * Budgets exist from day one for one reason: the 16 ms edit-to-repaint figure
 * is what forces incremental layout and a spatial index to exist EARLY rather
 * than arriving as a rewrite in M3. A budget discovered late is a rewrite.
 *
 * Timing in CI is noisy, so every figure here is the median of several runs
 * after a warm-up, and the budgets are the documented ones rather than
 * whatever today's machine happens to manage. A number this test prints is
 * more useful than the pass itself.
 */
import { describe, expect, it } from 'vitest';
import { syntheticDocument } from '@mapora/core';
import { radialLayout } from './radial.ts';
import { horizontalLayout } from './horizontal.ts';
import { outlineLayout } from './outline.ts';
import { treeDownLayout } from './tree-down.ts';

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

function timeHorizontal(topics: number, runs = 7): number {
  const document = syntheticDocument({ topics, branching: 6 });
  horizontalLayout(document);
  horizontalLayout(document);
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    horizontalLayout(document);
    samples.push(performance.now() - started);
  }
  return median(samples);
}

function timeLayout(topics: number, runs = 7): number {
  const document = syntheticDocument({ topics, branching: 6 });
  // Warm-up: the first run pays for JIT and for the document's own allocation.
  radialLayout(document);
  radialLayout(document);

  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    radialLayout(document);
    samples.push(performance.now() - started);
  }
  return median(samples);
}

describe('gate 9 - layout performance', () => {
  it('lays out 1,000 topics inside the 30 ms budget', () => {
    const elapsed = timeLayout(1_000);
    // eslint-disable-next-line no-console
    console.log(`  layout 1k:  ${elapsed.toFixed(2)} ms (budget 30)`);
    expect(elapsed).toBeLessThan(30);
  });

  it('lays out 10,000 topics inside the 250 ms budget', () => {
    const elapsed = timeLayout(10_000);
    // eslint-disable-next-line no-console
    console.log(`  layout 10k: ${elapsed.toFixed(2)} ms (budget 250)`);
    expect(elapsed).toBeLessThan(250);
  });

  /**
   * Not a budget - a measurement that decides a design question.
   *
   * If a FULL recompute at 10k fits inside the 16 ms frame, then incremental
   * layout is machinery nobody needs yet, and building it now would be
   * speculative work on a two-way door. This prints the answer so the decision
   * rests on evidence.
   */
  it('reports whether a full recompute already fits in one frame at 10k', () => {
    const elapsed = timeLayout(10_000);
    const fits = elapsed < 16;
    // eslint-disable-next-line no-console
    console.log(
      `  full recompute at 10k: ${elapsed.toFixed(2)} ms - ` +
        `${fits ? 'fits in a 16 ms frame; incremental layout not needed yet' : 'does NOT fit; incremental layout is required'}`,
    );
    expect(elapsed).toBeGreaterThan(0);
  });

  it('reports 50,000 topics, which is beyond the current budget table', () => {
    const elapsed = timeLayout(50_000, 3);
    // eslint-disable-next-line no-console
    console.log(
      `  layout 50k: ${elapsed.toFixed(2)} ms (no budget; ADR-0011 deferred it)`,
    );
    expect(elapsed).toBeGreaterThan(0);
  }, 60_000);
  it('lays out 10,000 topics left/right, the default engine', () => {
    const elapsed = timeHorizontal(10_000);
    // eslint-disable-next-line no-console
    console.log(`  left/right 10k: ${elapsed.toFixed(2)} ms (budget 250)`);
    expect(elapsed).toBeLessThan(250);
  });

  it('reports left/right at 50,000', () => {
    const elapsed = timeHorizontal(50_000, 3);
    // eslint-disable-next-line no-console
    console.log(`  left/right 50k: ${elapsed.toFixed(2)} ms`);
    expect(elapsed).toBeGreaterThan(0);
  }, 60_000);
  it('lays out 10,000 topics in every view, inside budget', () => {
    const document = syntheticDocument({ topics: 10_000, branching: 6 });
    const engines = {
      'left/right': horizontalLayout,
      'tree-down': treeDownLayout,
      outline: outlineLayout,
    } as const;

    for (const [name, engine] of Object.entries(engines)) {
      engine(document);
      engine(document);
      const samples: number[] = [];
      for (let i = 0; i < 7; i++) {
        const started = performance.now();
        engine(document);
        samples.push(performance.now() - started);
      }
      const elapsed = median(samples);
      // eslint-disable-next-line no-console
      console.log(`  ${name.padEnd(12)} 10k: ${elapsed.toFixed(2)} ms (budget 250)`);
      expect(elapsed, name).toBeLessThan(250);
    }
  }, 60_000);
});
