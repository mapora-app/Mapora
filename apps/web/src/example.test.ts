import {
  agenda,
  findViolations,
  planChange,
  rollups,
  serialiseDocument,
  type ActorRef,
  type Instant,
  type PlainDate,
} from '@mapora/core';
import { loroFactory } from '@mapora/crdt';
import { MemoryStore, openContainer, saveContainer } from '@mapora/persist';
import { describe, expect, it } from 'vitest';
import { STOCK_MARKERS } from '../../../packages/render/src/markers.ts';
import { validateDocument } from '../../../packages/schema/src/validate.ts';
import { exampleMap } from './example.ts';

const ME = 'user:local' as ActorRef;
const on = (today: string) =>
  exampleMap(ME, `${today}T09:00:00.000Z` as Instant, today as PlainDate);

describe('the example map', () => {
  // A leap day, a year's end, a Monday and a Sunday: its dates are counted from today.
  const days = ['2028-02-29', '2026-12-31', '2026-06-01', '2026-06-07'];

  it.each(days)('is a sound map on %s', (today) => {
    const map = on(today);
    expect(findViolations(map)).toEqual([]);
    const result = validateDocument(map);
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it.each(days)('has something overdue, due and still to tick on %s', (today) => {
    const map = on(today);
    const list = agenda(map, today as PlainDate, { rollups: rollups(map).rollups });
    expect(new Set(list.tasks.map((t) => t.when))).toEqual(
      new Set(['overdue', 'today', 'soon']),
    );
    expect(list.habits.map((h) => [h.open, h.streak.current])).toEqual([[true, 6]]);
    expect(list.time).toHaveLength(1);
  });

  it('holds suggestions that can all be accepted', () => {
    const map = on('2026-06-01');
    const parts = Object.values(map.proposals!).flatMap((p) => p.parts);
    expect(parts).toHaveLength(2);
    for (const part of parts)
      expect(planChange(map, part.change)).toHaveProperty('operations');
  });

  it('uses markers the app offers, so none is offered twice', () => {
    for (const [id, entry] of Object.entries(on('2026-06-01').legend!.markers!))
      expect(STOCK_MARKERS.find((m) => m.id === id)?.entry).toEqual(entry);
  });

  it('merges and saves as itself', async () => {
    const map = on('2026-06-01');
    const crdt = loroFactory.fromDocument('1', map);
    expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(map));
    const store = new MemoryStore();
    await saveContainer(store, map, { crdtState: crdt.exportSnapshot() });
    const opened = (await openContainer(store)).document;
    expect(serialiseDocument(opened)).toBe(serialiseDocument(map));
  });

  it('is a different map each time', () => {
    const [a, b] = [on('2026-06-01'), on('2026-06-01')];
    expect(a.id).not.toBe(b.id);
    expect(a.topics.filter((t) => b.topics.some((u) => u.id === t.id))).toEqual([]);
  });
});
