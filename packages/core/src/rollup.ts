/**
 * Roll-ups: what a topic's subtopics add up to - how far along they are, when
 * they start, when they are due (docs/11, ADR-0009, ADR-0028).
 *
 * Derived, never written. A roll-up is computed from the map as it is, at
 * read time, into a namespace of its own: a parent keeps its own progress and
 * dates, and has a rolled-up progress and dates beside them. MindManager's
 * roll-up deletes a parent's authored due date; here that is a state the
 * model cannot hold.
 *
 * Each topic's `rollup` says how it takes part:
 *
 * - `aggregate` - its value is what its subtopics add up to (the default).
 * - `leaf` - its own values, its subtopics ignored; passed down, so `leaf` on
 *   a branch turns roll-ups off for all of it.
 * - `exclude` - it and all under it count for nothing above it; within it,
 *   roll-ups go on as its parent's would. Not passed down: excluding a branch
 *   from a total is not turning its own roll-ups off.
 * - `inherit` or none - as the parent passes down.
 *
 * What a subtopic adds: its rolled-up values if it rolls up, else its own.
 * Progress is the mean of the subtopics that have progress - a task with none
 * counts as not started; a topic that is not a task and has none counts for
 * nothing. Start is the earliest start under it, due the latest due.
 *
 * Time (ADR-0031) is a sum, not a mean: the minutes a topic's time fields
 * logged in the window `time` gives - this week, say - plus everything its
 * subtopics add up to. A topic with time under it rolls up the time spent on
 * all of it, its own included.
 *
 * `counts` limits what is counted - the topics a filter shows, when roll-ups
 * should follow the filter (docs/11: "rollup ignores filtering" is one of the
 * frustrations designed against).
 *
 * Pure, and one pass over the map.
 */
import type {
  MaporaDocument,
  PlainDate,
  RollupPolicy,
  Topic,
  TopicId,
} from '@mapora/schema';
import { daysFrom, minutesBetween, minutesOn } from './time.ts';

export interface Rollup {
  /** 0 to 100, not rounded. */
  readonly progress?: number;
  readonly start?: PlainDate;
  readonly due?: PlainDate;
  /** Subtopics counted for progress, and how many of them are done. */
  readonly counted: number;
  readonly done: number;
  /**
   * Minutes logged in the window, by this topic and all under it - when its
   * subtopics logged some. Only with `time` in the options.
   */
  readonly minutes?: number;
}

/** How a topic takes part, inheritance resolved. */
export type EffectivePolicy = Exclude<RollupPolicy, 'inherit'>;

export interface RollupOptions {
  /** Count only these topics; default every topic. */
  readonly counts?: (id: TopicId) => boolean;
  /** Add up the time logged on these days, both included. Without it, no time is added up. */
  readonly time?: { readonly from: PlainDate; readonly to: PlainDate };
}

/**
 * The minutes `topic`'s own time fields logged in the window: `days` looked
 * up one by one when the window is short - a week of lookups, however long
 * the log - and the log walked when it is not.
 */
function ownMinutes(
  topic: Topic,
  window: { readonly from: PlainDate; readonly to: PlainDate },
  days: readonly PlainDate[] | undefined,
): number {
  let sum = 0;
  for (const id in topic.fields) {
    const value = topic.fields[id]!;
    if (!('logged' in value)) continue;
    sum +=
      days !== undefined
        ? minutesOn(value.logged, days)
        : minutesBetween(value.logged, window.from, window.to);
  }
  return sum;
}

/** Longest window looked up day by day; past it, a log is walked instead. */
const LOOKED_UP_DAYS = 62;

const POLICIES: readonly EffectivePolicy[] = ['aggregate', 'leaf', 'exclude'];
const AGGREGATE = 0;
const LEAF = 1;
const EXCLUDE = 2;

/**
 * Every topic's roll-up, for those whose subtopics add up to something -
 * and how each takes part.
 *
 * Over flat arrays, indexed by each topic's place in the document: an object
 * per topic, spread together, took 16 ms at 10k topics - the whole frame.
 */
export function rollups(
  doc: Pick<MaporaDocument, 'root' | 'topics'>,
  options: RollupOptions = {},
): {
  readonly rollups: ReadonlyMap<TopicId, Rollup>;
  readonly policy: ReadonlyMap<TopicId, EffectivePolicy>;
} {
  const topics = doc.topics;
  const n = topics.length;
  const index = new Map<TopicId, number>();
  for (let i = 0; i < n; i++) index.set(topics[i]!.id, i);
  // Children as linked lists: first child, next sibling.
  const firstChild = new Int32Array(n).fill(-1);
  const nextSibling = new Int32Array(n).fill(-1);
  for (let i = n - 1; i >= 0; i--) {
    const parent = topics[i]!.parent;
    if (parent === null) continue;
    const p = index.get(parent);
    if (p === undefined) continue;
    nextSibling[i] = firstChild[p]!;
    firstChild[p] = i;
  }
  const counts = options.counts;
  const policyOf = new Uint8Array(n);
  const passed = new Uint8Array(n);
  const seen = new Uint8Array(n);
  const policy = new Map<TopicId, EffectivePolicy>();
  const out = new Map<TopicId, Rollup>();
  const root = index.get(doc.root);
  if (root === undefined) return { rollups: out, policy };

  // Top-down: each topic's policy, and what it passes to its subtopics -
  // iteratively, so a deep map cannot overflow the stack.
  const order = new Int32Array(n);
  let visited = 0;
  const stack: number[] = [root];
  passed[root] = AGGREGATE; // what the centre is given
  const given = new Uint8Array(n);
  while (stack.length > 0) {
    const i = stack.pop()!;
    if (seen[i] === 1) continue; // a cycle, were there one: once each
    seen[i] = 1;
    const own = topics[i]!.rollup;
    const effective =
      own === 'leaf'
        ? LEAF
        : own === 'exclude'
          ? EXCLUDE
          : own === 'aggregate'
            ? AGGREGATE
            : given[i]!;
    policyOf[i] = effective;
    passed[i] = effective === EXCLUDE ? given[i]! : effective;
    order[visited++] = i;
    for (let c = firstChild[i]!; c !== -1; c = nextSibling[c]!) {
      given[c] = passed[i]!;
      stack.push(c);
    }
  }

  // Bottom-up: what each subtree adds up to. NaN: no progress; '': no date.
  const progress = new Float64Array(n).fill(Number.NaN);
  const start: string[] = new Array<string>(n).fill('');
  const due: string[] = new Array<string>(n).fill('');
  // Minutes in the window, each subtree's own included: 0 without a window.
  const time = options.time;
  const minutes = new Float64Array(n);
  const window = time === undefined ? undefined : daysFrom(time.from, time.to);
  const days =
    window !== undefined && window.length <= LOOKED_UP_DAYS ? window : undefined;
  for (let k = visited - 1; k >= 0; k--) {
    const i = order[k]!;
    const topic = topics[i]!;
    const task = topic.task;
    const ownProgress = task?.progress ?? (topic.type === 'task' ? 0 : Number.NaN);
    const ownStart = task?.start ?? '';
    const ownDue = task?.due ?? '';
    const own =
      time === undefined || topic.fields === undefined
        ? 0
        : ownMinutes(topic, time, days);
    policy.set(topic.id, POLICIES[policyOf[i]!]!);
    if (policyOf[i] === LEAF) {
      progress[i] = ownProgress;
      start[i] = ownStart;
      due[i] = ownDue;
      minutes[i] = own;
      continue;
    }
    let sum = 0;
    let counted = 0;
    let done = 0;
    let first = '';
    let last = '';
    let under = 0;
    for (let c = firstChild[i]!; c !== -1; c = nextSibling[c]!) {
      if (policyOf[c] === EXCLUDE || seen[c] !== 1) continue;
      if (counts !== undefined && !counts(topics[c]!.id)) continue;
      const value = progress[c]!;
      if (!Number.isNaN(value)) {
        sum += value;
        counted++;
        if (value >= 100) done++;
      }
      const s = start[c]!;
      if (s !== '' && (first === '' || s < first)) first = s;
      const d = due[c]!;
      if (d !== '' && d > last) last = d;
      under += minutes[c]!;
    }
    minutes[i] = own + under;
    if (counted === 0 && first === '' && last === '' && under === 0) {
      progress[i] = ownProgress;
      start[i] = ownStart;
      due[i] = ownDue;
      continue;
    }
    const rollup: {
      progress?: number;
      start?: PlainDate;
      due?: PlainDate;
      counted: number;
      done: number;
      minutes?: number;
    } = {
      counted,
      done,
    };
    if (counted > 0) rollup.progress = sum / counted;
    if (first !== '') rollup.start = first as PlainDate;
    if (last !== '') rollup.due = last as PlainDate;
    if (under > 0) rollup.minutes = own + under;
    out.set(topic.id, rollup);
    // Upward, what rolled up - and its own where nothing did.
    progress[i] = counted > 0 ? sum / counted : ownProgress;
    start[i] = first !== '' ? first : ownStart;
    due[i] = last !== '' ? last : ownDue;
  }
  return { rollups: out, policy };
}

/** A topic's progress as the map shows it: rolled up where its subtopics add up to some, else its own. */
export function shownProgress(
  topic: Topic,
  rollup: Rollup | undefined,
): number | undefined {
  return rollup?.progress !== undefined
    ? Math.round(rollup.progress)
    : topic.task?.progress;
}
