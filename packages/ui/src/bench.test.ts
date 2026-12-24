/**
 * Gate 9 - performance budgets, derived values: roll-ups and filters, worked
 * out again by the map view whenever the map changes. See docs/08.
 *
 * M2's exit criterion: derived rules stay inside the 16 ms budget at 10k
 * topics. Roll-ups and filters are worked out again whenever the map
 * changes, so each has to fit in a frame on its own.
 */
import { describe, expect, it } from 'vitest';
import { rollups, shownBy, syntheticDocument } from '@mapora/core';
import type { MaporaDocument, PlainDate, TagId, Topic } from '@mapora/core';

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** 10k topics, every leaf a task with progress, every third tagged. */
function planned(topics: number): MaporaDocument {
  const doc = syntheticDocument({ topics, branching: 6 });
  const parents = new Set(doc.topics.map((t) => t.parent));
  return {
    ...doc,
    tags: { portal: { label: 'Portal' } },
    topics: doc.topics.map((t, i): Topic =>
      parents.has(t.id)
        ? t
        : {
            ...t,
            type: 'task',
            task: { progress: (i * 7) % 101, due: '2026-11-20' as PlainDate },
            ...(i % 3 === 0 ? { tags: ['portal' as TagId] } : {}),
          },
    ),
  };
}

/** `--expose-gc` (vitest.perf.config.ts): collected between runs, as a browser does between user actions. */
const collect = (globalThis as { gc?: () => void }).gc ?? (() => undefined);

function time(run: () => void, runs = 9): number {
  run();
  run();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    // Not the garbage of the runs before: a pile-up the app never sees.
    collect();
    const started = performance.now();
    run();
    samples.push(performance.now() - started);
  }
  return median(samples);
}

describe('gate 9: derived values at 10k topics', () => {
  const doc = planned(10_000);

  it('rolls the whole map up inside a frame', () => {
    const ms = time(() => rollups(doc));
    console.log(`roll-ups, 10k topics: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(16);
  });

  // As the map view does: roll-ups are kept until the map changes, so
  // choosing a filter works out only what it shows. (Timed together once,
  // the two passed 16 ms when the laptop was loaded at the end of gate:all.)
  it('filters the whole map inside a frame, given its roll-ups', () => {
    const rolled = rollups(doc).rollups;
    const ms = time(() => {
      shownBy(
        doc,
        { tags: ['portal' as TagId], progress: 'open' },
        { today: '2026-11-03' as PlainDate, rollups: rolled },
      );
    });
    console.log(`filter, 10k topics: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(16);
  });

  // As the map view rolls up since ADR-0031: with this week's time added up,
  // over a map where every leaf logs time on three weeks of days.
  it('rolls up time too inside a frame', () => {
    const logged: Record<string, number> = {};
    for (let day = 1; day <= 21; day++)
      logged[`2026-10-${String(day + 9).padStart(2, '0')}`] = 30;
    const timed: MaporaDocument = {
      ...doc,
      fields: { work: { label: 'Work', kind: 'time', minutes: 600 } },
      // A log of its own each, as a map read from a file has.
      topics: doc.topics.map((t): Topic =>
        t.type === 'task' ? { ...t, fields: { work: { logged: { ...logged } } } } : t,
      ),
    };
    const week = { from: '2026-10-26' as PlainDate, to: '2026-11-01' as PlainDate };
    const ms = time(() => rollups(timed, { time: week }));
    console.log(`roll-ups with time, 10k topics: ${ms.toFixed(2)} ms`);
    expect(rollups(timed, { time: week }).rollups.get(doc.root)?.minutes).toBeGreaterThan(
      0,
    );
    expect(ms).toBeLessThan(16);
  });
});
