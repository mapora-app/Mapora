import { describe as group, expect, it } from 'vitest';
import { describe as explain, runFuzz, shrink, DEFAULT_CONFIG } from './fuzz.ts';
import { loroFactory } from './loro.ts';

/**
 * Gate 6. A short sweep runs on every push; the long run is nightly.
 * See docs/08-quality-gates.md.
 */
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

group('Loro convergence (gate 6, gates ADR-0002)', () => {
  it('converges and holds every invariant across seeded random histories', () => {
    const broken: string[] = [];
    for (const seed of SEEDS) {
      const result = runFuzz(loroFactory, { ...DEFAULT_CONFIG, seed });
      if (result.failures.length > 0) {
        broken.push(explain(shrink(loroFactory, { ...DEFAULT_CONFIG, seed })));
      }
    }
    if (broken.length > 0) {
      throw new Error(
        `${broken.length}/${SEEDS.length} seeds failed.\n\n${broken.slice(0, 2).join('\n\n====\n\n')}`,
      );
    }
    expect(broken).toHaveLength(0);
  }, 120_000);
});
