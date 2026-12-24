import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Benchmarks are excluded from the default run on purpose. Run alongside
    // other suites they measure CPU contention between parallel workers rather
    // than the code: the same 10k layout reports ~20 ms alone and ~50 ms under
    // full-suite load. `pnpm gate:perf` runs them on their own, single-threaded.
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/*.bench.test.ts', '**/bench.test.ts'],

    // The default is 5s, and the property tests sit close enough to it that
    // load decides the outcome: the duality sequence property takes ~1.9s on an
    // idle machine and timed out at 6.5s while a dev server and a browser were
    // running beside it. Nothing was wrong with the code, which is exactly the
    // problem - a gate that fails for reasons unrelated to what it guards
    // teaches you to rerun it rather than read it, and then it guards nothing.
    //
    // Correctness here does not depend on how fast a test finishes, so the
    // budget is generous. Speed has its own gate, `pnpm gate:perf`, which runs
    // single-threaded precisely so its numbers mean something.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    reporters: ['default'],
  },
});
