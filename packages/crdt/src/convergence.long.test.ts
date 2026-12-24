import { expect, it } from 'vitest';
import { describe as explain, runFuzz, shrink, DEFAULT_CONFIG } from './fuzz.ts';
import { loroFactory } from './loro.ts';

/**
 * The long run. Nightly, not on every push - see docs/08-quality-gates.md.
 *
 *   CP_LONG_FUZZ=1 pnpm gate:fuzz-long
 *
 * Defaults are sized to clear M0's exit criterion of 10^6 operations with no
 * invariant violation and no lost topics. Override with CP_FUZZ_SEEDS and
 * CP_FUZZ_OPS to sweep a different shape (many short histories find different
 * bugs from few long ones).
 */
const enabled = process.env['CP_LONG_FUZZ'] === '1';
const seeds = Number(process.env['CP_FUZZ_SEEDS'] ?? 10_000);
const operations = Number(process.env['CP_FUZZ_OPS'] ?? 100);

it.runIf(enabled)(
  `converges over ${seeds * operations} operations`,
  () => {
    const broken: string[] = [];
    const started = Date.now();
    for (let seed = 1; seed <= seeds; seed++) {
      const result = runFuzz(loroFactory, { ...DEFAULT_CONFIG, seed, operations });
      if (result.failures.length > 0) {
        broken.push(
          explain(shrink(loroFactory, { ...DEFAULT_CONFIG, seed, operations })),
        );
        if (broken.length >= 3) break;
      }
    }
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    // eslint-disable-next-line no-console
    console.log(`${seeds} histories x ${operations} ops in ${elapsed}s`);
    if (broken.length > 0) throw new Error(broken.join('\n\n====\n\n'));
    expect(broken).toHaveLength(0);
  },
  3_600_000,
);
