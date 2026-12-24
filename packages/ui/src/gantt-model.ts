/**
 * The Gantt chart's rows and edits, without a DOM - so the rules test alone.
 *
 * A row per topic, in the map's own order, folded branches folded here too:
 * the chart is the map read another way, not a second list to keep in step.
 * A topic's bar is its task's `start` to `due`, both days counted in; a topic
 * with one of the two is a milestone on that day; a topic with neither but
 * dated topics under it gets a summary bar spanning them - derived, never
 * stored. Arrows are `blockedBy`: from the end of what a task waits for to
 * its start.
 */
import {
  dayFromNumber,
  dayNumber,
  type DaySpan,
  type MaporaDocument,
  type Operation,
  type PlainDate,
  type TaskFields,
  type Topic,
  type TopicId,
} from '@mapora/core';

/**
 * Give `topic` these dates - either may be `undefined` to clear it. A plain
 * topic given dates becomes a task, as with priority and progress.
 */
export function setDates(
  topic: Topic,
  start: PlainDate | undefined,
  due: PlainDate | undefined,
): Operation[] {
  if (topic.task?.start === start && topic.task?.due === due) return [];
  const task: Record<string, unknown> = { ...topic.task };
  if (start === undefined) delete task['start'];
  else task['start'] = start;
  if (due === undefined) delete task['due'];
  else task['due'] = due;
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: {
        task: Object.keys(task).length > 0 ? (task as TaskFields) : undefined,
        ...((start !== undefined || due !== undefined) && topic.type === 'topic'
          ? { type: 'task' as const }
          : {}),
      },
    },
  ];
}

/** The span as the task's dates: a one-day task keeps both, so it stays a bar, not a milestone. */
export function spanDates(span: DaySpan): { start: PlainDate; due: PlainDate } {
  return { start: dayFromNumber(span.start), due: dayFromNumber(span.end) };
}

/** Move a task's dates by whole days - a milestone too, whichever date it has. */
export function shiftDates(topic: Topic, days: number): Operation[] {
  const task = topic.task;
  if (days === 0 || (task?.start === undefined && task?.due === undefined)) return [];
  const move = (day: PlainDate | undefined) =>
    day === undefined ? undefined : dayFromNumber(dayNumber(day) + days);
  return setDates(topic, move(task.start), move(task.due));
}

/** Whether `from` already waits, at any remove, for `on` - so making `on` wait for `from` would go round in a circle. */
export function waitsFor(doc: MaporaDocument, from: TopicId, on: TopicId): boolean {
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  const seen = new Set<TopicId>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === on) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const blocker of byId.get(id)?.task?.blockedBy ?? []) stack.push(blocker);
  }
  return false;
}

/**
 * Make `topic` wait for `blocker` to finish - an arrow from the end of one to
 * the start of the other. Refused, as no edit, for a topic waiting for itself,
 * one it already waits for, or one that already waits for it.
 */
export function addBlocker(
  doc: MaporaDocument,
  topic: Topic,
  blocker: TopicId,
): Operation[] {
  const current = topic.task?.blockedBy ?? [];
  if (blocker === topic.id || current.includes(blocker)) return [];
  if (waitsFor(doc, blocker, topic.id)) return [];
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: {
        task: { ...topic.task, blockedBy: [...current, blocker] },
        ...(topic.type === 'topic' ? { type: 'task' as const } : {}),
      },
    },
  ];
}

/** Stop `topic` waiting for `blocker`. */
export function removeBlocker(topic: Topic, blocker: TopicId): Operation[] {
  const current = topic.task?.blockedBy ?? [];
  if (!current.includes(blocker)) return [];
  const rest = current.filter((id) => id !== blocker);
  const task: Record<string, unknown> = { ...topic.task };
  if (rest.length > 0) task['blockedBy'] = rest;
  else delete task['blockedBy'];
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: { task: Object.keys(task).length > 0 ? (task as TaskFields) : undefined },
    },
  ];
}

// The reading moved to core, for the Excel export to share; the edits stay here.
export {
  ganttRange,
  ganttRows,
  isLate,
  taskSpan,
  type DaySpan,
  type GanttRow,
} from '@mapora/core';
