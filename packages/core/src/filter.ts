/**
 * Filters: which topics a map shows when the person asks for some of them -
 * those tagged Portal, the overdue ones, the risks (ADR-0028).
 *
 * A topic matches when it meets every kind the filter names, and any value
 * within a kind. What is shown is every match and the way to it from the
 * central topic - so nothing has to be re-parented, which is the rule the
 * roadmap left undecided - and, when asked for, everything under a match.
 * A filter is a way of looking: it changes nothing in the map.
 *
 * Progress and due dates are the ones the map shows: rolled up where the
 * subtopics add up to some (`rollup.ts`), so "not done" finds a project
 * whose tasks are not all done even when nobody set its progress.
 *
 * Time (ADR-0031) is the topic's own: `behind` finds a time field short of
 * its goal so far this period, `running` a timer going.
 *
 * Pure.
 */
import type {
  MaporaDocument,
  PlainDate,
  Topic,
  TopicFilter,
  TopicId,
} from '@mapora/schema';
import { dayFromNumber, dayNumber } from './habits.ts';
import type { Rollup } from './rollup.ts';
import { timeGoal, timeSummary } from './time.ts';

const empty = (list: readonly unknown[] | undefined) =>
  list === undefined || list.length === 0;

/** Whether `filter` asks for anything at all. */
export function filters(filter: TopicFilter | undefined): boolean {
  return (
    filter !== undefined &&
    (!empty(filter.tags) ||
      !empty(filter.markers) ||
      !empty(filter.types) ||
      !empty(filter.priorities) ||
      filter.progress !== undefined ||
      filter.due !== undefined ||
      filter.time !== undefined)
  );
}

export interface FilterContext {
  /** Today, for "overdue" and "this week". */
  readonly today: PlainDate;
  /** Roll-ups, for the progress and due dates the map shows. */
  readonly rollups?: ReadonlyMap<TopicId, Rollup>;
  /** The last day of "this week" - worked out from `today` when not given. */
  readonly weekEnd?: PlainDate;
  /** The map's field definitions, for a time field's goal. */
  readonly fields?: MaporaDocument['fields'];
}

/** Whether a time field on `topic` is as `wanted` says: short of its goal, or timing. */
function timeMatches(
  topic: Topic,
  wanted: 'behind' | 'running',
  context: FilterContext,
): boolean {
  for (const id in topic.fields) {
    const value = topic.fields[id]!;
    if (!('logged' in value)) continue;
    if (wanted === 'running') {
      if (value.running !== undefined) return true;
      continue;
    }
    const field = context.fields?.[id];
    if (field?.kind !== 'time') continue;
    const goal = timeGoal(field);
    if (goal.minutes !== undefined && !timeSummary(value.logged, context.today, goal).met)
      return true;
  }
  return false;
}

/** Whether `topic` itself meets `filter`. */
export function matches(
  topic: Topic,
  filter: TopicFilter,
  context: FilterContext,
): boolean {
  if (!empty(filter.tags) && !(topic.tags ?? []).some((t) => filter.tags!.includes(t)))
    return false;
  if (
    !empty(filter.markers) &&
    !(topic.markers ?? []).some((m) => filter.markers!.includes(m))
  )
    return false;
  if (!empty(filter.types) && !filter.types!.includes(topic.type)) return false;
  if (!empty(filter.priorities)) {
    const priority = topic.task?.priority;
    if (priority === undefined || !filter.priorities!.includes(priority)) return false;
  }
  const rollup = context.rollups?.get(topic.id);
  const progress = rollup?.progress ?? topic.task?.progress;
  const done = progress !== undefined && progress >= 100;
  if (filter.progress === 'done' && !done) return false;
  if (filter.progress === 'open') {
    // Something to be done: a task, or anything with progress short of 100.
    if (done || (progress === undefined && topic.type !== 'task')) return false;
  }
  if (filter.due !== undefined) {
    const due = topic.task?.due ?? rollup?.due;
    if (due === undefined || done) return false;
    if (filter.due === 'overdue' && !(due < context.today)) return false;
    if (filter.due === 'week') {
      const end = context.weekEnd ?? dayFromNumber(dayNumber(context.today) + 7);
      if (due < context.today || due > end) return false;
    }
  }
  if (filter.time !== undefined && !timeMatches(topic, filter.time, context))
    return false;
  return true;
}

/**
 * The topics `filter` shows in `doc`: its matches, their ancestors, and -
 * with `withSubtopics` - all under each match. The central topic is always
 * shown. `keep` are shown whatever they are, with the way to them: topics
 * made while the filter is on, a topic gone to on purpose.
 */
export function shownBy(
  doc: Pick<MaporaDocument, 'root' | 'topics'>,
  filter: TopicFilter,
  context: FilterContext,
  keep: ReadonlySet<TopicId> = new Set(),
): Set<TopicId> {
  const parent = new Map<TopicId, TopicId | null>();
  for (const topic of doc.topics) parent.set(topic.id, topic.parent);
  // Children only when what is under a match is asked for.
  const children = new Map<TopicId, TopicId[]>();
  if (filter.withSubtopics === true) {
    for (const topic of doc.topics) {
      if (topic.parent === null) continue;
      const list = children.get(topic.parent);
      if (list === undefined) children.set(topic.parent, [topic.id]);
      else list.push(topic.id);
    }
  }
  // Worked out once, not once a topic.
  const once: FilterContext = {
    ...context,
    weekEnd: context.weekEnd ?? dayFromNumber(dayNumber(context.today) + 7),
  };
  const shown = new Set<TopicId>([doc.root]);
  const withPath = (id: TopicId) => {
    let cursor: TopicId | null | undefined = id;
    let guard = 0;
    while (
      cursor !== null &&
      cursor !== undefined &&
      !shown.has(cursor) &&
      guard++ < 100_000
    ) {
      shown.add(cursor);
      cursor = parent.get(cursor);
    }
  };
  // Each subtree walked once, however many matches sit in it.
  const walked = new Set<TopicId>();
  const below = (id: TopicId) => {
    const stack = [id];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (walked.has(next)) continue;
      walked.add(next);
      shown.add(next);
      stack.push(...(children.get(next) ?? []));
    }
  };
  for (const topic of doc.topics) {
    if (keep.has(topic.id) || matches(topic, filter, once)) {
      withPath(topic.id);
      if (filter.withSubtopics === true) below(topic.id);
    }
  }
  return shown;
}
