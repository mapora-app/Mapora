/** A topic's sources (ADR-0035), and the search agents use. */
import { describe, expect, it } from 'vitest';
import type {
  ActorRef,
  Instant,
  ProposalId,
  ProposedChange,
  TopicId,
  TopicSource,
} from '@mapora/schema';
import { validateDocument } from '@mapora/schema/validate';
import { apply } from './operations.ts';
import type { Operation } from './operation-types.ts';
import { planChange } from './proposals.ts';
import { searchTopics } from './search.ts';
import { parseDocument, serialiseDocument } from './serialise.ts';
import { MAX_SOURCES, sourcePathProblem, sourcesProblem } from './sources.ts';
import { syntheticDocument } from './synthetic.ts';

const AT = '2026-12-22T10:00:00.000Z' as Instant;
const CTX = { actor: 'user:me' as ActorRef, at: AT };
const HASH = 'a'.repeat(64);
const source = (path: string): TopicSource => ({ path, sha256: HASH, checkedAt: AT });

const BAD = [
  '',
  '/etc/passwd',
  'C:/x.ts',
  'C:x.ts',
  '..',
  '../x.ts',
  'a/../b.ts',
  'a/..',
  './a.ts',
  'a/./b.ts',
  'a//b.ts',
  'a/',
  'a\\b.ts',
  '\\\\host\\share',
  'a.ts:stream',
  'a?.ts',
  'a*.ts',
  'a\n.ts',
  'a\0.ts',
  'x'.repeat(1025),
];
const GOOD = [
  'a.ts',
  'packages/core/src/apply.ts',
  '.github/workflows/ci.yml',
  '..x/a',
  'a..b/c...ts',
  'Kuća i šupa/č š.md',
  '[id]/(group)/page.tsx',
  "it's.md",
];

const doc = syntheticDocument({ topics: 3 });
const leaf = doc.topics.find((t) => t.parent !== null)!.id;
const run = (from: typeof doc, ...operations: Operation[]) => {
  const result = apply(from, operations, CTX);
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe('what a source may be', () => {
  it('is a file by a plain path from the project, and nothing else', () => {
    for (const path of BAD)
      expect(sourcePathProblem(path), JSON.stringify(path)).toBeDefined();
    for (const path of GOOD) expect(sourcePathProblem(path), path).toBeUndefined();
  });

  it('means the same to the schema', () => {
    const base = run(doc, {
      op: 'patchTopic',
      id: leaf,
      patch: { sources: [source('a.ts')] },
    }).document;
    const withPath = (path: string) => ({
      ...base,
      topics: base.topics.map((t) =>
        t.id === leaf ? { ...t, sources: [source(path)] } : t,
      ),
    });
    for (const path of GOOD) expect(validateDocument(withPath(path)).ok, path).toBe(true);
    for (const path of BAD)
      expect(validateDocument(withPath(path)).ok, JSON.stringify(path)).toBe(false);
  });

  it('is refused doubled, empty, too many, unhashed, undated or with anything extra', () => {
    expect(sourcesProblem([source('a.ts')])).toBeUndefined();
    expect(sourcesProblem([])).toBeDefined();
    expect(sourcesProblem([source('a.ts'), source('a.ts')])).toMatch(/twice/);
    expect(
      sourcesProblem(
        Array.from({ length: MAX_SOURCES + 1 }, (_, i) => source(`${i}.ts`)),
      ),
    ).toMatch(/at most/);
    expect(sourcesProblem([{ ...source('a.ts'), sha256: 'abc' }])).toMatch(/SHA-256/);
    expect(sourcesProblem([{ ...source('a.ts'), checkedAt: 'today' }])).toMatch(/when/);
    expect(sourcesProblem([{ ...source('a.ts'), run: 'x' }])).toMatch(/cannot carry/);
  });

  it('is refused by an edit, like anything else the format would not save', () => {
    const result = apply(
      doc,
      [{ op: 'patchTopic', id: leaf, patch: { sources: [source('../../.ssh/id_rsa')] } }],
      CTX,
    );
    expect(result.ok).toBe(false);
  });
});

describe('a topic with sources', () => {
  it('stamps the document 0.9.0, round-trips byte for byte, and undoes', () => {
    const { document, inverse } = run(doc, {
      op: 'patchTopic',
      id: leaf,
      patch: { sources: [source('src/a.ts'), source('src/b.ts')] },
    });
    expect(document.formatVersion).toBe('0.9.0');
    expect(validateDocument(document).ok).toBe(true);
    const text = serialiseDocument(document);
    expect(text).toContain(`{"path":"src/a.ts","sha256":"${HASH}","checkedAt":"${AT}"}`);
    expect(serialiseDocument(parseDocument(text))).toBe(text);
    const undone = run(document, ...inverse).document;
    expect(undone.topics.find((t) => t.id === leaf)?.sources).toBeUndefined();
  });

  it('leaves a document without them at the version it was', () => {
    const { document } = run(doc, {
      op: 'patchTopic',
      id: leaf,
      patch: { text: [{ t: 'x' }] },
    });
    expect(document.formatVersion).toBe(doc.formatVersion);
  });
});

describe('proposing sources', () => {
  const propose = (...changes: ProposedChange[]) =>
    apply(
      doc,
      [{ op: 'propose', id: 'p_00000000000000000000000001' as ProposalId, changes }],
      CTX,
    );

  it('holds them, stamps 0.9.0 while still waiting, and round-trips', () => {
    const t = {
      id: 't_00000000000000000000000abc' as TopicId,
      text: 'New',
      children: [
        {
          id: 't_00000000000000000000000abd' as TopicId,
          text: 'Child',
          sources: [source('src/a.ts')],
        },
      ],
    };
    for (const change of [
      { kind: 'add', parent: leaf, topic: t },
      { kind: 'update', id: leaf, sources: [source('src/a.ts')] },
      { kind: 'update', id: leaf, sources: null },
    ] as ProposedChange[]) {
      const result = propose(change);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.document.formatVersion).toBe('0.9.0');
      expect(validateDocument(result.document).ok).toBe(true);
      const text = serialiseDocument(result.document);
      expect(serialiseDocument(parseDocument(text))).toBe(text);
    }
  });

  it('is refused for a path out of the project', () => {
    expect(propose({ kind: 'update', id: leaf, sources: [source('../x')] }).ok).toBe(
      false,
    );
  });

  it('puts them in when accepted, and takes them off for null', () => {
    const planned = planChange(doc, {
      kind: 'update',
      id: leaf,
      sources: [source('src/a.ts')],
    });
    if ('refused' in planned) throw new Error(planned.refused);
    const after = run(doc, ...planned.operations).document;
    expect(after.topics.find((t) => t.id === leaf)?.sources).toEqual([
      source('src/a.ts'),
    ]);
    const cleared = planChange(after, { kind: 'update', id: leaf, sources: null });
    if ('refused' in cleared) throw new Error(cleared.refused);
    const last = run(after, ...cleared.operations).document;
    expect(last.topics.find((t) => t.id === leaf)).not.toHaveProperty('sources');
  });
});

describe('searchTopics', () => {
  const id = (n: number) => `t_${String(n).padStart(26, '0')}` as TopicId;
  const add = (
    n: number,
    parent: TopicId,
    text: string,
    patch: object = {},
  ): Operation => ({
    op: 'createTopic',
    id: id(n),
    parent,
    index: 99,
    patch: { text: [{ t: text }], ...patch },
  });
  const empty = syntheticDocument({ topics: 1 });
  const map = run(
    empty,
    add(1, empty.root, 'Učenje i đaci'),
    add(2, id(1), 'Saving a map', {
      note: [{ t: 'First line\nThe journal makes a save atomic\nLast' }],
      type: 'decision',
    }),
    add(3, id(2), 'Journal', { sources: [source('packages/persist/src/journal.ts')] }),
    add(4, id(1), 'Atomic journal writes'),
  ).document;
  const names = (query: string, options = {}) =>
    searchTopics(map, query, { limit: 20, ...options }).hits.map((h) => h.topic.id);

  it('puts an exact name first, then a name with it, then a note', () => {
    expect(names('journal')).toEqual([id(3), id(4), id(2)]);
  });

  it("needs every word, in any order and any of a topic's text", () => {
    expect(names('map journal')).toEqual([id(2)]);
    expect(names('journal elephants')).toEqual([]);
  });

  it('ignores accents and case', () => {
    expect(names('UCENJE daci')).toEqual([id(1)]);
  });

  it('finds the topics written from a file, and says the way to them', () => {
    const { hits } = searchTopics(map, 'persist/src/journal.ts', { limit: 5 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.sources).toEqual(['packages/persist/src/journal.ts']);
    expect(hits[0]!.path.map((t) => t.id)).toEqual([id(1), id(2)]);
  });

  it('quotes the line that matched, keeps to a type and a limit, and counts them all', () => {
    expect(
      searchTopics(map, 'atomic journal', { limit: 9, type: 'decision' }).hits[0]!
        .noteLine,
    ).toBe('The journal makes a save atomic');
    const one = searchTopics(map, 'journal', { limit: 1 });
    expect([one.hits.length, one.total]).toEqual([1, 3]);
    expect(searchTopics(map, '  ', { limit: 5 })).toEqual({ hits: [], total: 0 });
  });
});
