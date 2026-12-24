/**
 * Gate 9 - performance, CRDT portion: seeding a CRDT from a whole document,
 * which is what opening a map does. See docs/08-quality-gates.md.
 *
 * It took 68 s at 1,000 topics and never finished at 10,000: every effect
 * found its node by scanning the whole tree across the WASM boundary. The
 * fix leaves behaviour exactly as it was, which is why tests cannot guard it
 * - forgetting to index a new node, or an array scan creeping back into
 * `diffToEffects`, would still give every right answer, minutes later. Only a
 * clock catches that, so this is a clock.
 *
 * Run alone, single-threaded, by `pnpm gate:perf`; numbers measured alongside
 * other suites measure contention, not code.
 */
import { describe, expect, it } from 'vitest';
import { syntheticDocument } from '@mapora/core';
import { loroFactory } from './loro.ts';

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/**
 * Collect the previous run's garbage before timing the next. Every node and
 * data map the import touches is a WASM object, freed only when its JS
 * wrapper is finalized; without this, run five pays for runs one to four
 * (871 -> 1,978 ms at 10k, measured). `gc` comes from `--expose-gc` in the
 * perf config; outside it, this measures the pile-up and says so.
 */
let warned = false;

async function settle(): Promise<void> {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (gc === undefined) {
    if (!warned) {
      // eslint-disable-next-line no-console
      console.log('  (gc not exposed: timings include earlier runs’ garbage)');
      warned = true;
    }
    return;
  }
  gc();
  gc();
  await new Promise((resolve) => setTimeout(resolve, 20)); // let finalizers run
}

/** Every sample, so a caller can pick the statistic its question needs. */
async function timeImport(topics: number, runs: number): Promise<number[]> {
  const document = syntheticDocument({ topics, branching: 6 });
  // Warm-up: the first runs pay for JIT and for the WASM module's start.
  loroFactory.fromDocument('1', document);
  loroFactory.fromDocument('1', document);

  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    await settle();
    const started = performance.now();
    loroFactory.fromDocument('1', document);
    samples.push(performance.now() - started);
  }
  return samples;
}

describe('gate 9 - CRDT import performance', () => {
  // The whole open-to-first-paint budget at 1k. Importing has to fit inside
  // it with layout and the first paint still to come.
  it('seeds 1,000 topics inside the 150 ms open budget', async () => {
    const elapsed = median(await timeImport(1_000, 7));
    // eslint-disable-next-line no-console
    console.log(`  import 1k:  ${elapsed.toFixed(1)} ms (budget 150)`);
    expect(elapsed).toBeLessThan(150);
  });

  /**
   * NOT the product budget. Opening a 10k map has 600 ms to first paint, and
   * the import alone does not fit that yet - see docs/08. What this asserts is
   * that the cost does not go quadratic. Measured, ten times the topics costs
   * 10-20 times the time - a little worse than linear (Loro's own structures
   * grow) - while the quadratic it replaced would be ~100x, and an array scan
   * slipped back into `diffToEffects` measured 38.6x. 30x sits between them.
   */
  it('seeds 10,000 topics without going quadratic - under 30x the 1k time', async () => {
    // The FASTEST run of each, not the median. Background load only ever adds
    // time, so the minimum is the best estimate of what the code itself costs -
    // and a ratio of two noisy medians swung from 11.9x to 22.9x on a busy
    // laptop, too close to this threshold, while the regression it exists to
    // catch (an array scan in diffToEffects) measured 38.6x.
    const small = Math.min(...(await timeImport(1_000, 5)));
    const large = Math.min(...(await timeImport(10_000, 5)));
    // eslint-disable-next-line no-console
    console.log(
      `  import 10k: ${large.toFixed(1)} ms, ${(large / small).toFixed(1)}x the 1k time (normal 10-20x, quadratic ~100x)`,
    );
    expect(large / small).toBeLessThan(30);
    // Five 10k imports with collections between them take several seconds -
    // past vitest's 5 s default, which would report a timeout, not a result.
  }, 120_000);
});
