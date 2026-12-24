import { describe, expect, it } from 'vitest';
import { dayNumber, type PlainDate, type TopicId } from '@mapora/core';
import { LIGHT_THEME, SvgContext } from '@mapora/render';
import {
  GANTT,
  barOf,
  dayAt,
  dayX,
  drawGantt,
  rowAt,
  type GanttCamera,
} from './gantt-draw.ts';
import type { GanttRow } from './gantt-model.ts';

const n = (d: string) => dayNumber(d as PlainDate);
const id = (s: string) => s as TopicId;
const row = (over: Partial<GanttRow> & { id: TopicId; label: string }): GanttRow => ({
  depth: 1,
  hasChildren: false,
  collapsed: false,
  milestone: false,
  blockedBy: [],
  ...over,
});

const ROWS: GanttRow[] = [
  row({
    id: id('design'),
    label: 'Design',
    span: { start: n('2026-11-03'), end: n('2026-11-06') },
    progress: 50,
  }),
  row({
    id: id('build'),
    label: 'Build',
    span: { start: n('2026-11-06'), end: n('2026-11-12') },
    blockedBy: [id('design')],
  }),
  row({
    id: id('trip'),
    label: 'Trip & <go>',
    span: { start: n('2026-11-20'), end: n('2026-11-20') },
    milestone: true,
  }),
];
const CAMERA: GanttCamera = {
  firstDay: n('2026-11-01'),
  dayWidth: 20,
  scrollY: 0,
  width: 1000,
  height: 300,
};

function drawn(rows = ROWS): string {
  const context = new SvgContext();
  drawGantt(context, {
    rows,
    camera: CAMERA,
    theme: LIGHT_THEME,
    today: n('2026-11-02'),
    dpr: 1,
    textWidth: (text, size) => text.length * size * 0.55,
    monthName: () => 'November 2026',
  });
  return context.toSvg(CAMERA.width, CAMERA.height);
}

describe('the Gantt chart, drawn', () => {
  it('puts a day where a click finds it, and a row likewise', () => {
    const day = n('2026-11-10');
    expect(Math.floor(dayAt(CAMERA, dayX(CAMERA, day) + 1))).toBe(day);
    expect(rowAt(CAMERA, GANTT.header + GANTT.row * 2 + 3)).toBe(2);
    const bar = barOf(CAMERA, 0, ROWS[0]!.span!, false);
    // Both days counted in: four days wide.
    expect(bar.x1 - bar.x0).toBe(4 * CAMERA.dayWidth);
  });

  it('names every row, escaped, and the month', () => {
    const svg = drawn();
    for (const label of [
      '>Design<',
      '>Build<',
      '>Trip &amp; &lt;go&gt;<',
      '>November 2026<',
    ]) {
      expect(svg).toContain(label);
    }
  });

  it('warns, in red, of a task starting before what it waits for is done', () => {
    expect(drawn()).toContain(`stroke="${LIGHT_THEME.priority[0]}"`);
    const onTime = ROWS.map((r) =>
      r.id === 'build'
        ? { ...r, span: { start: n('2026-11-07'), end: n('2026-11-12') } }
        : r,
    );
    expect(drawn(onTime)).not.toContain(`stroke="${LIGHT_THEME.priority[0]}"`);
    expect(drawn(onTime)).toContain(`stroke="${LIGHT_THEME.edge}"`);
  });

  it('fills a bar as far as its progress', () => {
    const svg = drawn();
    const bar = barOf(CAMERA, 0, ROWS[0]!.span!, false);
    const half = bar.x0 + (bar.x1 - bar.x0) / 2;
    expect(svg).toContain(`L${half} ${bar.y}`);
    expect(svg).toContain(`fill="${LIGHT_THEME.progressFill}"`);
  });
});
