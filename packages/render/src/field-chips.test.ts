import { describe, expect, it } from 'vitest';
import {
  syntheticDocument,
  type MaporaDocument,
  type FieldDefinition,
  type PlainDate,
} from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import {
  LIGHT_THEME,
  decoratedMeasure,
  drawMap,
  fieldChip,
  type DrawContext,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { indexOf } from './spatial.ts';
import { createViewport } from './viewport.ts';

const TODAY = '2026-10-27' as PlainDate;
const COUNTER: FieldDefinition = { label: 'Push-ups', kind: 'counter' };
const DAILY: FieldDefinition = { label: 'Run', kind: 'habit' };
const WEEKLY: FieldDefinition = { label: 'Gym', kind: 'habit', perWeek: 2 };

describe('a field chip', () => {
  it('says a count, or a streak in days or weeks', () => {
    expect(fieldChip(COUNTER, { count: 12 }, TODAY)).toEqual({
      text: 'Push-ups 12',
      done: false,
    });
    const run = { done: ['2026-10-25', '2026-10-26', '2026-10-27'] as PlainDate[] };
    expect(fieldChip(DAILY, run, TODAY)).toEqual({ text: 'Run 3d', done: true });
    const notYet = { done: ['2026-10-25', '2026-10-26'] as PlainDate[] };
    expect(fieldChip(DAILY, notYet, TODAY)).toEqual({ text: 'Run 2d', done: false });
    // Last week Mon + Wed: one week made, this week not yet.
    const gym = { done: ['2026-10-19', '2026-10-21'] as PlainDate[] };
    expect(fieldChip(WEEKLY, gym, TODAY).text).toBe('Gym 1w');
    // The same goal said the 0.3.0 way, and a monthly one.
    expect(
      fieldChip({ label: 'Gym', kind: 'habit', times: 2, per: 'week' }, gym, TODAY).text,
    ).toBe('Gym 1w');
    expect(
      fieldChip({ label: 'Call', kind: 'habit', per: 'month' }, gym, TODAY).text,
    ).toBe('Call 1mo');
  });

  it("says today's progress for a habit done several times a day", () => {
    const water: FieldDefinition = {
      label: 'Water',
      kind: 'habit',
      times: 8,
      per: 'day',
    };
    const glasses = (n: number) => ({ done: Array<PlainDate>(n).fill(TODAY) });
    expect(fieldChip(water, glasses(3), TODAY)).toEqual({
      text: 'Water 3/8',
      done: false,
    });
    expect(fieldChip(water, glasses(8), TODAY)).toEqual({
      text: 'Water 8/8',
      done: true,
    });
  });

  it('shortens a long label, and with no today shows the label alone', () => {
    const long: FieldDefinition = { label: 'Pages of the novel read', kind: 'counter' };
    expect(fieldChip(long, { count: 40 }, TODAY).text).toBe('Pages of the … 40');
    expect(fieldChip(DAILY, { done: [] }, undefined).text).toBe('Run');
  });

  // 2026-10-27 is a Tuesday: its week began on Monday the 26th.
  it('says time this period against the goal, done once reached, dotted while timing', () => {
    const spanish: FieldDefinition = { label: 'Spanish', kind: 'time', minutes: 300 };
    const week = { logged: { '2026-10-25': 500, '2026-10-26': 120, '2026-10-27': 80 } };
    expect(fieldChip(spanish, week, TODAY)).toEqual({
      text: 'Spanish 3h20/5h wk',
      done: false,
    });
    const made = { logged: { '2026-10-26': 300 } };
    expect(fieldChip(spanish, made, TODAY)).toEqual({
      text: 'Spanish 5h/5h wk',
      done: true,
    });
    const read: FieldDefinition = {
      label: 'Read',
      kind: 'time',
      minutes: 30,
      per: 'day',
    };
    expect(fieldChip(read, { logged: { '2026-10-27': 25 } }, TODAY).text).toBe(
      'Read 25m/30m today',
    );
    const work: FieldDefinition = { label: 'Work', kind: 'time' };
    const timing = {
      logged: { '2026-10-27': 45 },
      running: '2026-10-27T09:00:00.000Z' as never,
    };
    expect(fieldChip(work, timing, TODAY)).toEqual({
      text: '● Work 45m wk',
      done: false,
    });
    expect(fieldChip(work, timing, undefined).text).toBe('● Work');
  });
});

describe('field chips on the map', () => {
  // A short name made a box narrower than one chip, and the row - which
  // leaves off whatever would cross the edge - showed nothing at all.
  it('widen a short topic until every chip shows', () => {
    const base = syntheticDocument({ topics: 3 });
    const leaf = base.topics.find((t) => t.parent !== null)!.id;
    const doc: MaporaDocument = {
      ...base,
      formatVersion: '0.2.0',
      fields: { 'push-ups': COUNTER, run: DAILY },
      topics: base.topics.map((t) =>
        t.id === leaf
          ? {
              ...t,
              text: [{ t: 'Fit' }],
              fields: { 'push-ups': { count: 19 }, run: { done: [TODAY] } },
            }
          : t,
      ),
    };
    const measure = decoratedMeasure(undefined, () => ({
      fields: doc.fields,
      today: TODAY,
    }));
    const layout = horizontalLayout(doc, measure);
    const texts: string[] = [];
    const context = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'start' as TextAlign,
      textBaseline: 'alphabetic' as TextBaseline,
      direction: 'inherit' as const,
      globalAlpha: 1,
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      fill() {},
      stroke() {},
      fillText(text: string) {
        texts.push(text);
      },
    } satisfies DrawContext;
    const b = layout.bounds;
    const viewport = {
      ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
      centreX: (b.minX + b.maxX) / 2,
      centreY: (b.minY + b.maxY) / 2,
    };
    drawMap(context, layout, indexOf(layout), viewport, doc, { today: TODAY });
    expect(texts).toContain('Push-ups 19');
    expect(texts).toContain('Run 1d');
  });

  it('take the row, and are drawn - green when today is ticked', () => {
    const base = syntheticDocument({ topics: 3 });
    const leaf = base.topics.find((t) => t.parent !== null)!.id;
    const doc: MaporaDocument = {
      ...base,
      formatVersion: '0.2.0',
      fields: { 'push-ups': COUNTER, run: DAILY },
      topics: base.topics.map((t) =>
        t.id === leaf
          ? {
              ...t,
              text: [{ t: 'Fitness, with a long enough name' }],
              fields: { 'push-ups': { count: 4 }, run: { done: [TODAY] } },
            }
          : t,
      ),
    };
    const plain = horizontalLayout(base, decoratedMeasure()).nodes.get(leaf)!;
    const layout = horizontalLayout(doc, decoratedMeasure());
    expect(layout.nodes.get(leaf)!.height).toBeGreaterThan(plain.height);

    const painted: { text: string; fill: string }[] = [];
    let lastFill = '';
    const context: DrawContext = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'start' as TextAlign,
      textBaseline: 'alphabetic' as TextBaseline,
      direction: 'inherit',
      globalAlpha: 1,
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      fill() {
        lastFill = String(this.fillStyle);
      },
      stroke() {},
      fillText(text: string) {
        painted.push({ text, fill: lastFill });
      },
    };
    const b = layout.bounds;
    const viewport = {
      ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
      centreX: (b.minX + b.maxX) / 2,
      centreY: (b.minY + b.maxY) / 2,
    };
    drawMap(context, layout, indexOf(layout), viewport, doc, { today: TODAY });
    expect(painted.find((p) => p.text === 'Push-ups 4')?.fill).toBe(LIGHT_THEME.chipFill);
    expect(painted.find((p) => p.text === 'Run 1d')?.fill).toBe(LIGHT_THEME.progressFill);
  });
});
