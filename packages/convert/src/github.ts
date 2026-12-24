/**
 * A GitHub repository as a mirror (ADR-0027): its open milestones, its open
 * issues and the ones closed lately, with their sub-issues and what blocks
 * them, and its pull requests - each under the issue it closes.
 *
 * The queries are here, beside what reads their answers, so the two cannot
 * drift; the fetching - the network, the token - is the caller's.
 */
import type { MirrorItem, MirrorSource } from './mirror.ts';

const ISSUE = `id number title url body state stateReason closedAt updatedAt
  milestone { id } parent { id }
  labels(first: 20) { nodes { name } }
  assignees(first: 10) { nodes { login } }
  blockedBy(first: 20) { nodes { id } }`;

const PULL = `id number title url body state isDraft mergedAt closedAt updatedAt
  milestone { id }
  labels(first: 20) { nodes { name } }
  assignees(first: 10) { nodes { login } }
  closingIssuesReferences(first: 10) { nodes { id } }`;

/** The repository, and its open milestones. */
export const GITHUB_REPO_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner url
    milestones(first: 50, states: OPEN, orderBy: { field: DUE_DATE, direction: ASC }) {
      nodes { id number title url dueOn progressPercentage }
    }
  }
}`;

/** One page of issues: open ones in the order they were opened, closed ones the latest first. */
export const GITHUB_ISSUES_QUERY = `query($owner: String!, $name: String!, $states: [IssueState!], $order: IssueOrderField!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $after, states: $states, orderBy: { field: $order, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${ISSUE} }
    }
  }
}`;

/** One page of pull requests, the latest changed first. */
export const GITHUB_PULLS_QUERY = `query($owner: String!, $name: String!, $states: [PullRequestState!], $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 100, after: $after, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PULL} }
    }
  }
}`;

interface Nodes<T> {
  readonly nodes?: readonly (T | null)[] | null;
}

export interface GithubMilestone {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url?: string;
  readonly dueOn?: string | null;
  readonly progressPercentage?: number | null;
}

export interface GithubIssue {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url?: string;
  readonly body?: string | null;
  readonly state: 'OPEN' | 'CLOSED';
  readonly stateReason?: string | null;
  readonly closedAt?: string | null;
  readonly updatedAt?: string | null;
  readonly milestone?: { readonly id: string } | null;
  readonly parent?: { readonly id: string } | null;
  readonly labels?: Nodes<{ readonly name: string }> | null;
  readonly assignees?: Nodes<{ readonly login: string }> | null;
  readonly blockedBy?: Nodes<{ readonly id: string }> | null;
}

export interface GithubPull {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly url?: string;
  readonly body?: string | null;
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly isDraft?: boolean;
  readonly mergedAt?: string | null;
  readonly closedAt?: string | null;
  readonly updatedAt?: string | null;
  readonly milestone?: { readonly id: string } | null;
  readonly labels?: Nodes<{ readonly name: string }> | null;
  readonly assignees?: Nodes<{ readonly login: string }> | null;
  readonly closingIssuesReferences?: Nodes<{ readonly id: string }> | null;
}

/** What the queries above found, put together by the caller. */
export interface GithubData {
  readonly repository: { readonly nameWithOwner: string; readonly url?: string };
  readonly milestones: readonly GithubMilestone[];
  readonly issues: readonly GithubIssue[];
  readonly pulls: readonly GithubPull[];
}

const each = <T>(nodes: Nodes<T> | null | undefined): T[] =>
  (nodes?.nodes ?? []).filter((n): n is T => n !== null && n !== undefined);

const NO_MILESTONE = 'no-milestone';
const PULLS = 'pull-requests';

export function githubSource(data: GithubData): MirrorSource {
  const issueIds = new Set(data.issues.map((i) => i.id));
  // Only milestones that hold something mirrored: an empty one says nothing.
  const used = new Set(
    data.issues
      .filter((i) => !(i.parent && issueIds.has(i.parent.id)))
      .map((i) => i.milestone?.id)
      .filter((id): id is string => id !== undefined),
  );
  const milestones = data.milestones.filter((m) => used.has(m.id));
  const milestoneIds = new Set(milestones.map((m) => m.id));
  const grouped = milestones.length > 0;
  const items: MirrorItem[] = [];

  for (const m of milestones) {
    items.push({
      key: `milestone:${m.id}`,
      text: m.title,
      type: 'task',
      ...(m.url !== undefined ? { url: m.url } : {}),
      ...(m.dueOn ? { due: m.dueOn } : {}),
      ...(typeof m.progressPercentage === 'number'
        ? { progress: Math.round(m.progressPercentage) }
        : {}),
    });
  }
  // Under its parent issue, else its milestone, else - if there are milestones - "No milestone".
  const parentOf = (issue: GithubIssue): string | undefined =>
    issue.parent && issueIds.has(issue.parent.id)
      ? issue.parent.id
      : issue.milestone && milestoneIds.has(issue.milestone.id)
        ? `milestone:${issue.milestone.id}`
        : grouped
          ? NO_MILESTONE
          : undefined;
  if (data.issues.some((i) => parentOf(i) === NO_MILESTONE))
    items.push({ key: NO_MILESTONE, text: 'No milestone' });

  const people = (assignees: GithubIssue['assignees']) =>
    each(assignees).map((a) => `@${a.login}`);
  for (const issue of [...data.issues].sort((a, b) => a.number - b.number)) {
    const parent = parentOf(issue);
    items.push({
      key: issue.id,
      ...(parent !== undefined ? { parent } : {}),
      text: `#${issue.number} ${issue.title}`,
      type: 'task',
      ...(issue.url !== undefined ? { url: issue.url } : {}),
      ...(issue.body ? { note: issue.body } : {}),
      progress: issue.state === 'CLOSED' ? 100 : 0,
      labels: [
        ...each(issue.labels).map((l) => l.name),
        ...people(issue.assignees),
        ...(issue.stateReason === 'NOT_PLANNED' ? ['not planned'] : []),
      ],
      blockedBy: each(issue.blockedBy).map((b) => b.id),
    });
  }

  const pulls = [...data.pulls].sort((a, b) => a.number - b.number);
  const closes = (pull: GithubPull) =>
    each(pull.closingIssuesReferences).find((i) => issueIds.has(i.id))?.id;
  if (pulls.some((p) => closes(p) === undefined))
    items.push({ key: PULLS, text: 'Pull requests' });
  for (const pull of pulls) {
    items.push({
      key: pull.id,
      parent: closes(pull) ?? PULLS,
      text: `PR #${pull.number} ${pull.title}`,
      type: 'task',
      ...(pull.url !== undefined ? { url: pull.url } : {}),
      ...(pull.body ? { note: pull.body } : {}),
      progress: pull.state === 'OPEN' ? 0 : 100,
      labels: [
        ...each(pull.labels).map((l) => l.name),
        ...people(pull.assignees),
        ...(pull.isDraft === true ? ['draft'] : []),
        ...(pull.state === 'CLOSED' ? ['not merged'] : []),
      ],
    });
  }

  return {
    key: `github:${data.repository.nameWithOwner}`,
    title: `GitHub · ${data.repository.nameWithOwner}`,
    ...(data.repository.url !== undefined ? { url: data.repository.url } : {}),
    items,
  };
}
