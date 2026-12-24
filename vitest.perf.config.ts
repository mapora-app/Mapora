import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Gate 9 only, and alone: one fork, no parallelism, so a measurement is of
    // the code and not of whatever else the machine was doing.
    include: ['packages/**/bench.test.ts'],
    exclude: ['**/node_modules/**'],
    pool: 'forks',
    // One worker. Vitest 5 has no `poolOptions` - an earlier
    // `poolOptions: { forks: { singleFork: true } }` here was silently ignored -
    // and `fileParallelism: false` is what limits it to one (it overrides
    // `maxWorkers` to 1).
    fileParallelism: false,
    // `--expose-gc` so a benchmark can collect between runs. Without it the
    // CRDT import benchmark measured the garbage of its own earlier runs: five
    // back-to-back 10k imports went 871 -> 1,978 ms, and with a collection
    // between each they hold at 600-880 ms. The app never sees that pile-up -
    // a browser collects between user actions. Top-level: vitest 5 reads it
    // here, not under the pool.
    execArgv: ['--expose-gc'],
    reporters: ['default'],
  },
});
