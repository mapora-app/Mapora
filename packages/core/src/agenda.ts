/**
 * What is on today, read off a map: the tasks due, the habits, the time
 * fields - what the Today pane lists, each with how it stands as of today.
 *
 * Derived, never stored, like the streaks and totals it is made of. A task's
 * progress is the one the map shows: rolled up where its subtopics add up to
 * some (ADR-0028), so a project is done when its tasks are.
 *
 * In the map's own order - depth first, siblings as they are ordered - so the
 * list is where the eye expects it and does not jump as things are ticked.
 * Only the topics with something to list are ordered: the rest of a large
 * map costs one look each.
 *
 * Calendar days in, rows out. No clock: "today" is the caller's.
 */
import type {
  FieldId,
  Instant,
  MaporaDocument,
  PlainDate,
  Topic,
  TopicId,
} from '@mapora/schema';
import {
  dayNumber,
  habitGoal,
  habitStreak,
  type HabitGoal,
  type Streak,
} from './habits.ts';
import type { Rollup } from './rollup.ts';
import { timeGoal, timeSummary, type TimeGoal, type TimeSummary } from './time.ts';

export interface AgendaTask {
  readonly topic: TopicId;
  readonly label: string;
  readonly due: PlainDate;
  /** Days from today to the due date: below 0 is that many days late. */
  readonly days: number;
  readonly when: 'overdue' | 'today' | 'soon';
  /** As the map shows it: rolled up, or its own. */
  readonly progress?: number;
  /** Its progress is what its subtopics add up to: done when they are, not by a tick. */
  readonly rolledUp: boolean;
  readonly done: boolean;
  readonly priority?: 1 | 2 | 3 | 4 | 5;
}

export interface AgendaHabit {
  readonly topic: TopicId;
  readonly topicLabel: string;
  readonly field: FieldId;
  readonly label: string;
  readonly goal: HabitGoal;
  readonly streak: Streak;
  /**
   * Doing it today would still count: today's goal is not made - or, for a
   * goal of so many days a week, month or year, the period's is not, and
   * today is not one of its days yet.
   */
  readonly open: boolean;
}

export interface AgendaTime {
  readonly topic: TopicId;
  readonly topicLabel: string;
  readonly field: FieldId;
  readonly label: string;
  readonly goal: TimeGoal;
  readonly summary: TimeSummary;
  /** When its timer was started, while it runs. */
  readonly running?: Instant;
  /**
   * Time today would still count, as for a habit: it has a goal, the period
   * has not reached it, and - for a goal over a week, month or year - none
   * is logged today yet.
   */
  readonly open: boolean;
}

export interface Agenda {
  /** Not done and due up to `soonDays` from today, the most overdue first. */
  readonly tasks: readonly AgendaTask[];
  readonly habits: readonly AgendaHabit[];
  readonly time: readonly AgendaTime[];
  /** What is still to do today: tasks overdue or due today, habits and time goals still open. */
  readonly open: number;
}

export interface AgendaOptions {
  /**
   * Roll-ups, for the progress the map shows. A topic set to use its own
   * values has none, so its own progress is the one that counts.
   */
  readonly rollups?: ReadonlyMap<TopicId, Rollup>;
  /** How many days ahead a due date is still listed. Default 7. */
  readonly soonDays?: number;
  /** Tasks listed even when done - the ones just ticked, so they do not vanish under the pointer. */
  readonly keep?: ReadonlySet<TopicId>;
}

const plain = (topic: Topic): string => topic.text.map((run) => run.t).join('');

/**
 * Where each of `wanted` comes in the map's order: its sibling keys from the
 * centre down. A parent's path is a prefix of its subtopics', so it sorts
 * first.
 */
function pathsOf(
  doc: Pick<MaporaDocument, 'topics'>,
  wanted: ReadonlySet<TopicId>,
): Map<TopicId, readonly string[]> {
  const byId = new Map<TopicId, Topic>();
  for (const topic of doc.topics) byId.set(topic.id, topic);
  const paths = new Map<TopicId, readonly string[]>();
  for (const id of wanted) {
    const path: string[] = [];
    let cursor = byId.get(id);
    // The guard: a cycle, were there one, must not hang the pane.
    for (
      let guard = 0;
      cursor !== undefined && cursor.parent !== null && guard < 10_000;
      guard++
    ) {
      path.push(cursor.order);
      cursor = byId.get(cursor.parent);
    }
    paths.set(id, path.reverse());
  }
  return paths;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
}

/** What `doc` has on as of `today`. */
export function agenda(
  doc: Pick<MaporaDocument, 'topics' | 'fields'>,
  today: PlainDate,
  options: AgendaOptions = {},
): Agenda {
  const soonDays = options.soonDays ?? 7;
  const t = dayNumber(today);
  const tasks: AgendaTask[] = [];
  const habits: AgendaHabit[] = [];
  const time: AgendaTime[] = [];
  const listed = new Set<TopicId>();

  for (const topic of doc.topics) {
    const due = topic.task?.due;
    if (due !== undefined) {
      const rollup = options.rollups?.get(topic.id);
      const rolledUp = rollup?.progress !== undefined;
      const progress = rolledUp ? Math.round(rollup.progress!) : topic.task?.progress;
      const done = progress !== undefined && progress >= 100;
      const days = dayNumber(due) - t;
      if ((!done || options.keep?.has(topic.id) === true) && days <= soonDays) {
        tasks.push({
          topic: topic.id,
          label: plain(topic),
          due,
          days,
          when: days < 0 ? 'overdue' : days === 0 ? 'today' : 'soon',
          ...(progress !== undefined ? { progress } : {}),
          rolledUp,
          done,
          ...(topic.task?.priority !== undefined
            ? { priority: topic.task.priority }
            : {}),
        });
        listed.add(topic.id);
      }
    }
    if (topic.fields === undefined) continue;
    for (const id of Object.keys(topic.fields).sort()) {
      const field = doc.fields?.[id];
      const value = topic.fields[id]!;
      if (field === undefined) continue;
      if (field.kind === 'habit' && 'done' in value) {
        const goal = habitGoal(field);
        const streak = habitStreak(value.done, today, goal);
        habits.push({
          topic: topic.id,
          topicLabel: plain(topic),
          field: id as FieldId,
          label: field.label,
          goal,
          streak,
          open:
            goal.per === 'day'
              ? streak.today < goal.times
              : streak.thisPeriod < goal.times && !streak.doneToday,
        });
        listed.add(topic.id);
      } else if (field.kind === 'time' && 'logged' in value) {
        const goal = timeGoal(field);
        const summary = timeSummary(value.logged, today, goal);
        time.push({
          topic: topic.id,
          topicLabel: plain(topic),
          field: id as FieldId,
          label: field.label,
          goal,
          summary,
          ...(value.running !== undefined ? { running: value.running } : {}),
          open:
            summary.goal !== undefined &&
            !summary.met &&
            (goal.per === 'day' || summary.today === 0),
        });
        listed.add(topic.id);
      }
    }
  }

  if (listed.size > 0) {
    const paths = pathsOf(doc, listed);
    const inMapOrder = (
      a: { readonly topic: TopicId },
      b: { readonly topic: TopicId },
    ): number => comparePaths(paths.get(a.topic) ?? [], paths.get(b.topic) ?? []);
    // Stable sorts: a topic's fields stay in the order of their ids.
    habits.sort(inMapOrder);
    time.sort(inMapOrder);
    // The most overdue first; the same day, the more pressing, then the map's order.
    tasks.sort(
      (a, b) =>
        a.days - b.days || (a.priority ?? 9) - (b.priority ?? 9) || inMapOrder(a, b),
    );
  }

  const open =
    tasks.filter((task) => !task.done && task.days <= 0).length +
    habits.filter((habit) => habit.open).length +
    time.filter((entry) => entry.open).length;
  return { tasks, habits, time, open };
}
