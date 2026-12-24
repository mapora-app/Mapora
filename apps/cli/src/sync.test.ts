/**
 * `mapora sync` against a GitHub that answers from memory: what it asks
 * for, when it stops paging, what finished work it keeps, and that a second
 * sync with nothing new writes nothing. The token goes to GitHub and nowhere
 * else.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syntheticDocument, type Instant } from '@mapora/core';
import { MIRROR_EXT } from '@mapora/convert';
import { SharedMap } from '@mapora/agent';
import { MemoryStore, saveContainer } from '@mapora/persist';
import { mirrorId, syncOnce } from './sync.ts';

const NOW = '2026-11-03T12:00:00.000Z' as Instant;
const TOKEN = 'ghp_test_token_never_shown';
const page = <T>(nodes: T[], hasNextPage = false) => ({
  pageInfo: { hasNextPage, endCursor: hasNextPage ? 'next' : null },
  nodes,
});
const issue = (
  n: number,
  state: 'OPEN' | 'CLOSED',
  extra: Record<string, unknown> = {},
) => ({
  id: `I${n}`,
  number: n,
  title: `Issue ${n}`,
  url: `https://github.com/me/app/issues/${n}`,
  state,
  ...extra,
});

/** A GitHub that answers each query from memory, and remembers what it was asked. */
function fakeGithub() {
  const asked: {
    query: string;
    variables: Record<string, unknown>;
    authorization: string;
  }[] = [];
  const fetch = vi.fn(
    async (_url: string, init: { body: string; headers: Record<string, string> }) => {
      const { query, variables } = JSON.parse(init.body) as {
        query: string;
        variables: Record<string, unknown>;
      };
      asked.push({
        query,
        variables,
        authorization: init.headers['authorization'] ?? '',
      });
      const answer = (data: unknown) => ({
        ok: true,
        status: 200,
        json: async () => ({ data }),
      });
      if (query.includes('milestones')) {
        return answer({
          repository: {
            nameWithOwner: 'me/app',
            url: 'https://github.com/me/app',
            milestones: { nodes: [] },
          },
        });
      }
      if (query.includes('issues(')) {
        const states = variables['states'] as string[];
        if (states.includes('OPEN'))
          return answer({
            repository: {
              issues: page([
                issue(1, 'OPEN'),
                issue(2, 'OPEN', { labels: { nodes: [{ name: 'bug' }] } }),
              ]),
            },
          });
        // Closed, latest changed first: one recent, one closed long ago but touched lately, then a page of old ones.
        if (variables['after'] === null) {
          return answer({
            repository: {
              issues: page(
                [
                  issue(3, 'CLOSED', {
                    closedAt: '2026-11-01T00:00:00Z',
                    updatedAt: '2026-11-01T00:00:00Z',
                  }),
                  issue(4, 'CLOSED', {
                    closedAt: '2025-01-01T00:00:00Z',
                    updatedAt: '2026-11-02T00:00:00Z',
                  }),
                ],
                true,
              ),
            },
          });
        }
        return answer({
          repository: {
            issues: page(
              [
                issue(5, 'CLOSED', {
                  closedAt: '2025-06-01T00:00:00Z',
                  updatedAt: '2025-06-01T00:00:00Z',
                }),
              ],
              true,
            ),
          },
        });
      }
      if (query.includes('pullRequests(')) {
        const states = variables['states'] as string[];
        if (states.includes('OPEN'))
          return answer({ repository: { pullRequests: page([]) } });
        return answer({
          repository: {
            pullRequests: page([
              {
                id: 'P7',
                number: 7,
                title: 'Fix 1',
                state: 'MERGED',
                mergedAt: '2026-11-02T00:00:00Z',
                updatedAt: '2026-11-02T00:00:00Z',
                closingIssuesReferences: { nodes: [{ id: 'I1' }] },
              },
            ]),
          },
        });
      }
      throw new Error(`unexpected query: ${query.slice(0, 60)}`);
    },
  );
  return { fetch, asked };
}

async function mapInMemory(): Promise<SharedMap> {
  const store = new MemoryStore();
  await saveContainer(store, syntheticDocument({ topics: 1 }));
  return SharedMap.open(store);
}

describe('mapora sync, against GitHub', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('mirrors open issues, work finished lately, and stops paging once the rest is older', async () => {
    const github = fakeGithub();
    vi.stubGlobal('fetch', github.fetch);
    vi.stubEnv('GITHUB_TOKEN', TOKEN);
    const said: string[] = [];
    const map = await mapInMemory();
    const ok = await syncOnce(
      map,
      {
        github: ['me/app'],
        linear: [],
        days: 14,
        notes: false,
        say: (l) => said.push(l),
      },
      () => NOW,
    );
    expect(ok).toBe(true);
    const names = map.document.topics
      .map((t) => t.text[0]?.t)
      .filter((t) => t?.startsWith('#') || t?.startsWith('PR'));
    // #4 closed long ago, though touched lately; #5 is on a page never needed.
    expect(names.sort()).toEqual([
      '#1 Issue 1',
      '#2 Issue 2',
      '#3 Issue 3',
      'PR #7 Fix 1',
    ]);
    const closedPages = github.asked.filter(
      (a) =>
        a.query.includes('issues(') &&
        (a.variables['states'] as string[]).includes('CLOSED'),
    );
    expect(closedPages).toHaveLength(2);
    // The PR sits under the issue it closes.
    const pr = map.document.topics.find((t) => t.text[0]?.t === 'PR #7 Fix 1')!;
    expect(pr.parent).toBe(mirrorId('github:me/app\nI1'));
    expect(pr.ext?.[MIRROR_EXT]).toMatchObject({ source: 'github:me/app', key: 'P7' });
    expect(said).toEqual(['me/app: 4 added, 0 updated, 0 removed']);
    // The token went to GitHub, and nowhere else.
    expect(github.asked.every((a) => a.authorization === `bearer ${TOKEN}`)).toBe(true);
    expect(JSON.stringify(map.document)).not.toContain(TOKEN);
    expect(said.join('\n')).not.toContain(TOKEN);

    // Again, nothing new: nothing written.
    const before = map.rev;
    await syncOnce(
      map,
      {
        github: ['me/app'],
        linear: [],
        days: 14,
        notes: false,
        say: (l) => said.push(l),
      },
      () => NOW,
    );
    expect(said.at(-1)).toBe('me/app: up to date (4 items)');
    expect(map.rev).toBe(before);
  });

  it('says what is missing, and writes nothing, when it cannot read', async () => {
    vi.stubEnv('LINEAR_API_KEY', '');
    const said: string[] = [];
    const map = await mapInMemory();
    const before = map.rev;
    const ok = await syncOnce(
      map,
      {
        github: ['not a repo'],
        linear: ['ENG'],
        days: 14,
        notes: false,
        say: (l) => said.push(l),
      },
      () => NOW,
    );
    expect(ok).toBe(false);
    expect(said[0]).toMatch(/not a repo: not synced - --github wants owner\/repository/);
    expect(said[1]).toMatch(/Linear ENG: not synced - no Linear key: set LINEAR_API_KEY/);
    expect(map.rev).toBe(before);
  });
});
