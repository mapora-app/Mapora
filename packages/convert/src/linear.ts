/**
 * A Linear team as a mirror (ADR-0027): its issues still open and the ones
 * finished lately, under their projects, with sub-issues under their parent
 * and "blocks" as what a task waits for - so the Gantt chart draws the
 * arrows.
 *
 * The query is here, beside what reads its answer; the fetching - the
 * network, the API key - is the caller's. Written from Linear's published
 * schema; see ADR-0027 for what was and was not checked against the service.
 */
import type { MirrorItem, MirrorSource } from './mirror.ts';

/** One page of a team's issues: unfinished, or finished since `$since`. */
export const LINEAR_ISSUES_QUERY = `query($team: String!, $since: DateTimeOrDuration!, $after: String) {
  issues(
    first: 100
    after: $after
    filter: {
      team: { key: { eq: $team } }
      or: [
        { completedAt: { null: true }, canceledAt: { null: true } }
        { completedAt: { gte: $since } }
        { canceledAt: { gte: $since } }
      ]
    }
  ) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id identifier title url description priority dueDate
      state { name type }
      labels { nodes { name } }
      assignee { displayName }
      parent { id }
      project { id name url startDate targetDate progress }
      cycle { number }
      inverseRelations { nodes { type issue { id } } }
    }
  }
}`;

interface Nodes<T> {
  readonly nodes?: readonly (T | null)[] | null;
}

export interface LinearProject {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly startDate?: string | null;
  readonly targetDate?: string | null;
  /** 0 to 1. */
  readonly progress?: number | null;
}

export interface LinearIssue {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly url?: string;
  readonly description?: string | null;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  readonly priority?: number | null;
  readonly dueDate?: string | null;
  /** `type`: triage, backlog, unstarted, started, completed or canceled. */
  readonly state?: { readonly name: string; readonly type: string } | null;
  readonly labels?: Nodes<{ readonly name: string }> | null;
  readonly assignee?: { readonly displayName: string } | null;
  readonly parent?: { readonly id: string } | null;
  readonly project?: LinearProject | null;
  readonly cycle?: { readonly number: number } | null;
  /** Relations other issues have to this one: `blocks` means that one blocks this. */
  readonly inverseRelations?: Nodes<{
    readonly type: string;
    readonly issue?: { readonly id: string } | null;
  }> | null;
}

const each = <T>(nodes: Nodes<T> | null | undefined): T[] =>
  (nodes?.nodes ?? []).filter((n): n is T => n !== null && n !== undefined);

const PROGRESS: Readonly<Record<string, number>> = {
  started: 50,
  completed: 100,
  canceled: 100,
};
const NO_PROJECT = 'no-project';

export function linearSource(team: string, issues: readonly LinearIssue[]): MirrorSource {
  const ids = new Set(issues.map((i) => i.id));
  const projects = new Map<string, LinearProject>();
  for (const issue of issues)
    if (issue.project) projects.set(issue.project.id, issue.project);
  const items: MirrorItem[] = [];

  for (const project of [...projects.values()].sort((a, b) =>
    (a.targetDate ?? '9999') < (b.targetDate ?? '9999') ? -1 : a.name < b.name ? -1 : 1,
  )) {
    items.push({
      key: `project:${project.id}`,
      text: project.name,
      type: 'task',
      ...(project.url !== undefined ? { url: project.url } : {}),
      ...(project.startDate ? { start: project.startDate } : {}),
      ...(project.targetDate ? { due: project.targetDate } : {}),
      ...(typeof project.progress === 'number'
        ? { progress: Math.round(project.progress * 100) }
        : {}),
    });
  }
  const grouped = projects.size > 0;
  if (grouped && issues.some((i) => !i.project && !(i.parent && ids.has(i.parent.id)))) {
    items.push({ key: NO_PROJECT, text: 'No project' });
  }

  const number = (identifier: string) => Number(/(\d+)$/.exec(identifier)?.[1] ?? 0);
  for (const issue of [...issues].sort(
    (a, b) => number(a.identifier) - number(b.identifier),
  )) {
    const parent =
      issue.parent && ids.has(issue.parent.id)
        ? issue.parent.id
        : issue.project
          ? `project:${issue.project.id}`
          : grouped
            ? NO_PROJECT
            : undefined;
    const type = issue.state?.type ?? '';
    items.push({
      key: issue.id,
      ...(parent !== undefined ? { parent } : {}),
      text: `${issue.identifier} ${issue.title}`,
      type: 'task',
      ...(issue.url !== undefined ? { url: issue.url } : {}),
      ...(issue.description ? { note: issue.description } : {}),
      ...(issue.dueDate ? { due: issue.dueDate } : {}),
      progress: PROGRESS[type] ?? 0,
      // Linear's 1 urgent to 4 low read as Mapora's 1 to 4; none is none.
      ...(issue.priority !== undefined &&
      issue.priority !== null &&
      issue.priority >= 1 &&
      issue.priority <= 4
        ? { priority: issue.priority }
        : {}),
      labels: [
        ...each(issue.labels).map((l) => l.name),
        ...(issue.state?.name ? [issue.state.name] : []),
        ...(issue.assignee ? [`@${issue.assignee.displayName}`] : []),
        ...(issue.cycle ? [`Cycle ${issue.cycle.number}`] : []),
      ],
      blockedBy: each(issue.inverseRelations)
        .filter((r) => r.type === 'blocks' && r.issue)
        .map((r) => r.issue!.id),
    });
  }

  return { key: `linear:${team}`, title: `Linear · ${team}`, items };
}
