/**
 * A plan, read off a map: a row per topic in the map's own order, each with
 * the days its task covers - what the Gantt chart draws and the Excel export
 * writes, read the same way by both. Pure.
 *
 * A topic's bar is its task's `start` to `due`, both days counted in; one
 * date is a milestone; a topic with neither but dated topics under it gets a
 * summary of them - derived, never stored. Folded branches are left out of
 * the rows (the chart), unless asked for (an export: a fold is a way of
 * looking, not what is in the plan). Given roll-ups, a topic whose
 * subtopics add up to some progress shows that (ADR-0028).
 */
import { dayNumber } from './habits.ts';
import type { Rollup } from './rollup.ts';
import type { MaporaDocument, TaskFields, Topic, TopicId } from '@mapora/schema';

/** A span of days, both ends counted in, as day numbers (see `dayNumber`). */
export interface DaySpan {
  readonly start: number;
  readonly end: number;
}

export interface GanttRow {
  readonly id: TopicId;
  readonly depth: number;
  readonly label: string;
  readonly hasChildren: boolean;
  readonly collapsed: boolean;
  /** Its own dates, when it has any. */
  readonly span?: DaySpan;
  /** One date only: drawn as a diamond on it. */
  readonly milestone: boolean;
  /** No dates of its own, and dated topics under it: the days they cover. */
  readonly summary?: DaySpan;
  readonly progress?: number;
  readonly blockedBy: readonly TopicId[];
}

/** A task's days, or `undefined` for one with no dates. A due before the start is read the right way round. */
export function taskSpan(task: TaskFields | undefined): DaySpan | undefined {
  const start = task?.start === undefined ? undefined : dayNumber(task.start);
  const due = task?.due === undefined ? undefined : dayNumber(task.due);
  if (start === undefined && due === undefined) return undefined;
  const a = start ?? due!;
  const b = due ?? start!;
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function byOrder(a: Topic, b: Topic): number {
  return a.order < b.order ? -1 : a.order > b.order ? 1 : 0;
}

/** Every topic as a row, depth first in sibling order; under a folded topic, nothing. */
export function ganttRows(
  doc: MaporaDocument,
  options: {
    readonly unfolded?: boolean;
    readonly rollups?: ReadonlyMap<TopicId, Rollup>;
  } = {},
): GanttRow[] {
  const children = new Map<TopicId, Topic[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent);
    if (list === undefined) children.set(topic.parent, [topic]);
    else list.push(topic);
  }
  for (const list of children.values()) list.sort(byOrder);

  // The days each subtree covers, whether or not it is folded: a summary bar
  // spans what is under it, shown or not.
  const covered = new Map<TopicId, DaySpan | undefined>();
  const cover = (topic: Topic): DaySpan | undefined => {
    let span = taskSpan(topic.task);
    for (const child of children.get(topic.id) ?? []) {
      const under = cover(child);
      if (under === undefined) continue;
      span =
        span === undefined
          ? under
          : {
              start: Math.min(span.start, under.start),
              end: Math.max(span.end, under.end),
            };
    }
    covered.set(topic.id, span);
    return span;
  };

  const progressOf = (topic: Topic): number | undefined => {
    const rolled = options.rollups?.get(topic.id)?.progress;
    return rolled !== undefined ? Math.round(rolled) : topic.task?.progress;
  };
  const rows: GanttRow[] = [];
  const visit = (topic: Topic, depth: number): void => {
    const own = taskSpan(topic.task);
    const kids = children.get(topic.id) ?? [];
    const summary = own === undefined ? covered.get(topic.id) : undefined;
    rows.push({
      id: topic.id,
      depth,
      label: topic.text.map((run) => run.t).join('') || 'Untitled',
      hasChildren: kids.length > 0,
      collapsed: topic.collapsed === true,
      ...(own !== undefined ? { span: own } : {}),
      milestone:
        own !== undefined &&
        (topic.task?.start === undefined || topic.task?.due === undefined),
      ...(summary !== undefined ? { summary } : {}),
      ...(progressOf(topic) !== undefined ? { progress: progressOf(topic)! } : {}),
      blockedBy: topic.task?.blockedBy ?? [],
    });
    if (topic.collapsed === true && options.unfolded !== true) return;
    for (const child of kids) visit(child, depth + 1);
  };
  const root = doc.topics.find((t) => t.id === doc.root);
  if (root !== undefined) {
    cover(root);
    visit(root, 0);
  }
  return rows;
}

/** The days the chart opens on: every dated row with room either side, or the weeks around today. */
export function ganttRange(rows: readonly GanttRow[], today: number): DaySpan {
  let start = Infinity;
  let end = -Infinity;
  for (const row of rows) {
    const span = row.span ?? row.summary;
    if (span === undefined) continue;
    start = Math.min(start, span.start);
    end = Math.max(end, span.end);
  }
  if (start === Infinity) return { start: today - 7, end: today + 28 };
  return { start: start - 3, end: end + 7 };
}

/** Whether a task starts before what it waits for has finished: its arrow is drawn as a warning. */
export function isLate(
  rows: ReadonlyMap<TopicId, GanttRow>,
  row: GanttRow,
  blocker: TopicId,
): boolean {
  const mine = row.span;
  const theirs = rows.get(blocker)?.span ?? rows.get(blocker)?.summary;
  return mine !== undefined && theirs !== undefined && mine.start <= theirs.end;
}
