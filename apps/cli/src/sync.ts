/**
 * `mapora sync`: bring a map's mirrors of GitHub repositories and Linear
 * teams up to date (ADR-0027) - as one more writer on the map's folder, so
 * the open app takes the changes in within seconds, the way it takes in an
 * agent's.
 *
 * What it may read is decided here, by the person running it: the token is
 * GitHub's own login (`gh auth token`) or GITHUB_TOKEN, and LINEAR_API_KEY.
 * Neither is written anywhere - not to the map, not to the output - and the
 * map never names one (ADR-0010). It only reads from either service.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import {
  GITHUB_ISSUES_QUERY,
  GITHUB_PULLS_QUERY,
  GITHUB_REPO_QUERY,
  LINEAR_ISSUES_QUERY,
  githubSource,
  linearSource,
  mirrorOperations,
  type GithubData,
  type GithubIssue,
  type GithubMilestone,
  type GithubPull,
  type LinearIssue,
  type MirrorReport,
  type MirrorSource,
} from '@mapora/convert';
import {
  apply,
  topicIdFromBytes,
  type ActorRef,
  type Instant,
  type TopicId,
} from '@mapora/core';
import type { SharedMap } from '@mapora/agent';

/** Most items one connection is read to: past it, the sync says so and carries on. */
const MAX_ITEMS = 1000;

export interface SyncOptions {
  readonly github: readonly string[];
  readonly linear: readonly string[];
  /** Finished work this recent stays in the mirror. */
  readonly days: number;
  readonly notes: boolean;
  readonly under?: TopicId;
  readonly say: (line: string) => void;
}

/** A topic id from a key: SHA-256, so every device derives the same one. */
export function mirrorId(key: string): TopicId {
  return topicIdFromBytes(
    createHash('sha256').update(`mapora-mirror\0${key}`).digest().subarray(0, 16),
  );
}

class SyncFailure extends Error {}

async function graphql<T>(
  url: string,
  authorization: string,
  query: string,
  variables: Readonly<Record<string, unknown>>,
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'application/json',
      'user-agent': 'mapora-sync',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json().catch(() => ({}))) as {
    data?: T;
    errors?: { message?: string }[];
  };
  if (!response.ok || body.errors !== undefined || body.data === undefined) {
    const why =
      body.errors?.map((e) => e.message).join('; ') ?? `HTTP ${response.status}`;
    throw new SyncFailure(`${new URL(url).host} said: ${why}`);
  }
  return body.data;
}

async function githubToken(): Promise<string> {
  const fromEnv = process.env['GITHUB_TOKEN'] ?? process.env['GH_TOKEN'];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  try {
    const { stdout } = await promisify(execFile)('gh', ['auth', 'token'], {
      timeout: 15_000,
      windowsHide: true,
    });
    const token = stdout.trim();
    if (token !== '') return token;
  } catch {
    // no gh, or not logged in: said below
  }
  throw new SyncFailure(
    'no GitHub login: run `gh auth login`, or set GITHUB_TOKEN to a token that can read the repository',
  );
}

interface Page<T> {
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
  readonly nodes: readonly (T | null)[];
}

/** Every page, or up to `MAX_ITEMS`; `enough` stops early once a page is all older than wanted. */
async function pages<T>(
  read: (after: string | null) => Promise<Page<T>>,
  enough: (page: readonly T[]) => boolean,
  say: (line: string) => void,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await read(after);
    const nodes = page.nodes.filter((n): n is T => n !== null);
    out.push(...nodes);
    if (!page.pageInfo.hasNextPage || enough(nodes)) return out;
    if (out.length >= MAX_ITEMS) {
      say(`  ${what}: the first ${out.length} only`);
      return out;
    }
    after = page.pageInfo.endCursor;
  }
}

async function readGithub(
  repo: string,
  since: string,
  say: (line: string) => void,
): Promise<GithubData> {
  const [owner, name] = repo.split('/');
  if (owner === undefined || name === undefined || repo.split('/').length !== 2) {
    throw new SyncFailure(
      `--github wants owner/repository, as in --github loro-dev/loro - not ${JSON.stringify(repo)}`,
    );
  }
  const auth = `bearer ${await githubToken()}`;
  const api = 'https://api.github.com/graphql';
  const head = await graphql<{
    repository: {
      nameWithOwner: string;
      url: string;
      milestones: { nodes: GithubMilestone[] };
    } | null;
  }>(api, auth, GITHUB_REPO_QUERY, { owner, name });
  if (head.repository === null)
    throw new SyncFailure(`no repository ${repo} that this login can read`);

  type Issues = { repository: { issues: Page<GithubIssue> } };
  type Pulls = { repository: { pullRequests: Page<GithubPull> } };
  const older = (at: string | null | undefined) =>
    at !== undefined && at !== null && at < since;
  const open = await pages(
    async (after) =>
      (
        await graphql<Issues>(api, auth, GITHUB_ISSUES_QUERY, {
          owner,
          name,
          states: ['OPEN'],
          order: 'CREATED_AT',
          after,
        })
      ).repository.issues,
    () => false,
    say,
    'open issues',
  );
  // Closed ones, the latest changed first, until they are all older than wanted.
  const closed = (
    await pages(
      async (after) =>
        (
          await graphql<Issues>(api, auth, GITHUB_ISSUES_QUERY, {
            owner,
            name,
            states: ['CLOSED'],
            order: 'UPDATED_AT',
            after,
          })
        ).repository.issues,
      (page) => page.every((i) => older(i.updatedAt)),
      say,
      'closed issues',
    )
  ).filter((i) => !older(i.closedAt));
  const openPulls = await pages(
    async (after) =>
      (
        await graphql<Pulls>(api, auth, GITHUB_PULLS_QUERY, {
          owner,
          name,
          states: ['OPEN'],
          after,
        })
      ).repository.pullRequests,
    () => false,
    say,
    'open pull requests',
  );
  const donePulls = (
    await pages(
      async (after) =>
        (
          await graphql<Pulls>(api, auth, GITHUB_PULLS_QUERY, {
            owner,
            name,
            states: ['CLOSED', 'MERGED'],
            after,
          })
        ).repository.pullRequests,
      (page) => page.every((p) => older(p.updatedAt)),
      say,
      'finished pull requests',
    )
  ).filter((p) => !older(p.mergedAt ?? p.closedAt));
  return {
    repository: {
      nameWithOwner: head.repository.nameWithOwner,
      url: head.repository.url,
    },
    milestones: head.repository.milestones.nodes,
    issues: [...open, ...closed],
    pulls: [...openPulls, ...donePulls],
  };
}

async function readLinear(
  team: string,
  since: string,
  say: (line: string) => void,
): Promise<LinearIssue[]> {
  const key = process.env['LINEAR_API_KEY'];
  if (key === undefined || key === '') {
    throw new SyncFailure(
      'no Linear key: set LINEAR_API_KEY to a personal API key (Linear: Settings, Security & access)',
    );
  }
  if (!/^[A-Za-z0-9]{1,16}$/.test(team))
    throw new SyncFailure(
      `--linear wants a team key, as in --linear ENG - not ${JSON.stringify(team)}`,
    );
  return pages(
    async (after) =>
      (
        await graphql<{ issues: Page<LinearIssue> }>(
          'https://api.linear.app/graphql',
          key,
          LINEAR_ISSUES_QUERY,
          { team, since, after },
        )
      ).issues,
    () => false,
    say,
    `${team} issues`,
  );
}

const tally = (r: MirrorReport) =>
  [
    `${r.added.length} added`,
    `${r.updated.length} updated`,
    `${r.removed.length} removed`,
    ...(r.kept.length > 0
      ? [`${r.kept.length} kept as yours (gone upstream, with your topics under them)`]
      : []),
    ...(r.skipped.length > 0 ? [`${r.skipped.length} skipped`] : []),
  ].join(', ');

/** Bring every mirror up to date once - each source its own write, saved at once. */
export async function syncOnce(
  map: SharedMap,
  options: SyncOptions,
  now: () => Instant,
): Promise<boolean> {
  const since = new Date(Date.parse(now()) - options.days * 86_400_000).toISOString();
  const sources: {
    readonly actor: ActorRef;
    readonly name: string;
    readonly read: () => Promise<MirrorSource>;
  }[] = [
    ...options.github.map((repo) => ({
      actor: 'agent:github' as ActorRef,
      name: repo,
      read: async () => githubSource(await readGithub(repo, since, options.say)),
    })),
    ...options.linear.map((team) => ({
      actor: 'agent:linear' as ActorRef,
      name: `Linear ${team}`,
      read: async () => linearSource(team, await readLinear(team, since, options.say)),
    })),
  ];
  let ok = true;
  for (const source of sources) {
    try {
      const mirror = await source.read();
      // What the app and anyone else saved, first: the mirror is planned against it.
      await map.refresh();
      const plan = mirrorOperations(map.document, mirror, {
        idOf: mirrorId,
        notes: options.notes,
        ...(options.under !== undefined ? { under: options.under } : {}),
      });
      if (plan.operations.length === 0) {
        options.say(`${source.name}: up to date (${mirror.items.length} items)`);
        continue;
      }
      const result = apply(map.document, plan.operations, {
        actor: source.actor,
        at: now(),
        session: 'sync',
      });
      if (!result.ok)
        throw new SyncFailure(`the map refused the changes: ${result.error.message}`);
      await map.commit(result.document);
      options.say(`${source.name}: ${tally(plan.report)}`);
    } catch (error) {
      ok = false;
      options.say(
        `${source.name}: not synced - ${error instanceof SyncFailure ? error.message : String(error)}`,
      );
    }
  }
  return ok;
}
