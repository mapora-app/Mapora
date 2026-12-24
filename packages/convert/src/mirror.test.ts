import { describe, expect, it } from 'vitest';
import { validateDocument } from '@mapora/schema/validate';
import {
  apply,
  serialiseDocument,
  syntheticDocument,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Topic,
  type TopicId,
} from '@mapora/core';
import {
  MIRROR_EXT,
  mirrorOperations,
  type MirrorItem,
  type MirrorSource,
} from './mirror.ts';
import { githubSource, type GithubData } from './github.ts';
import { linearSource, type LinearIssue } from './linear.ts';

/** A stable id from a key, as the CLI's SHA-256 is - here a small hash, enough for a test. */
function idOf(key: string): TopicId {
  const bytes = new Uint8Array(16);
  let h = 2166136261;
  for (let round = 0; round < 16; round++) {
    for (const ch of `${round}:${key}`)
      h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    bytes[round] = h & 0xff;
  }
  return topicIdFromBytes(bytes);
}

const SYNC = {
  actor: 'agent:github' as ActorRef,
  at: '2026-11-03T12:00:00.000Z' as Instant,
};
const PERSON = {
  actor: 'user:local' as ActorRef,
  at: '2026-11-03T12:30:00.000Z' as Instant,
};

function sync(doc: MaporaDocument, source: MirrorSource, notes = false) {
  const plan = mirrorOperations(doc, source, { idOf, notes });
  const result = apply(doc, plan.operations, SYNC);
  if (!result.ok)
    throw new Error(
      `${result.error.message} ${JSON.stringify(result.error.violations ?? [])}`,
    );
  return { doc: result.document, plan };
}

const byName = (doc: MaporaDocument, text: string): Topic | undefined =>
  doc.topics.find((t) => t.text.map((r) => r.t).join('') === text);
const childrenOf = (doc: MaporaDocument, id: TopicId) =>
  doc.topics
    .filter((t) => t.parent === id)
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map((t) => t.text.map((r) => r.t).join(''));

const SOURCE: MirrorSource = {
  key: 'github:me/app',
  title: 'GitHub · me/app',
  url: 'https://github.com/me/app',
  items: [
    { key: 'm1', text: 'v1.0', type: 'task', due: '2026-12-01', progress: 40 },
    {
      key: 'i1',
      parent: 'm1',
      text: '#1 Login',
      type: 'task',
      url: 'https://github.com/me/app/issues/1',
      labels: ['bug', '@ana'],
      progress: 0,
      note: 'Body one',
    },
    {
      key: 'i2',
      parent: 'm1',
      text: '#2 Logout',
      type: 'task',
      labels: ['bug'],
      progress: 0,
      blockedBy: ['i1'],
    },
    { key: 'i3', parent: 'i1', text: '#3 Remember me', type: 'task', progress: 0 },
  ],
};

describe('a mirror of another system', () => {
  it('is made under the central topic: its items nested, labelled, dated, linked and waiting on each other', () => {
    const { doc, plan } = sync(syntheticDocument({ topics: 1 }), SOURCE);
    const root = byName(doc, 'GitHub · me/app')!;
    expect(root.parent).toBe(doc.root);
    expect(root.link).toEqual({ href: 'https://github.com/me/app' });
    expect(root.collapsed).toBe(true); // folded when made; the person's after
    expect(childrenOf(doc, root.id)).toEqual(['v1.0']);
    expect(childrenOf(doc, byName(doc, 'v1.0')!.id)).toEqual(['#1 Login', '#2 Logout']);
    expect(byName(doc, '#3 Remember me')?.parent).toBe(byName(doc, '#1 Login')?.id);
    const login = byName(doc, '#1 Login')!;
    expect(login.id).toBe(idOf('github:me/app\ni1'));
    expect(login.tags?.map((t) => doc.tags?.[t]?.label)).toEqual(['bug', '@ana']);
    expect(login.note).toBeUndefined(); // only when asked
    expect(login.ext?.[MIRROR_EXT]).toMatchObject({ source: 'github:me/app', key: 'i1' });
    expect(byName(doc, '#2 Logout')?.task?.blockedBy).toEqual([login.id]);
    expect(byName(doc, 'v1.0')?.task).toEqual({ due: '2026-12-01', progress: 40 });
    expect(plan.report.added).toHaveLength(4);
    expect(validateDocument(JSON.parse(serialiseDocument(doc))).ok).toBe(true);
  });

  it('changes nothing when synced again with nothing new', () => {
    const { doc } = sync(syntheticDocument({ topics: 1 }), SOURCE);
    expect(mirrorOperations(doc, SOURCE, { idOf }).operations).toEqual([]);
    // The same values with their keys in another order - as a map read back
    // through the merge state, or edited by hand, can have them - are no change.
    const v1 = byName(doc, 'v1.0')!;
    const reordered = apply(
      doc,
      [
        {
          op: 'patchTopic',
          id: v1.id,
          patch: { task: { progress: 40, due: v1.task!.due! } },
        },
      ],
      PERSON,
    );
    if (!reordered.ok) throw new Error(reordered.error.message);
    expect(Object.keys(byName(reordered.document, 'v1.0')!.task!)).toEqual([
      'progress',
      'due',
    ]);
    expect(mirrorOperations(reordered.document, SOURCE, { idOf }).operations).toEqual([]);
  });

  it("brings changes in and leaves the person's own things: subtopics, notes, tags, an estimate", () => {
    let { doc } = sync(syntheticDocument({ topics: 1 }), SOURCE);
    const login = byName(doc, '#1 Login')!;
    const mine = 't_mymymymymymymymymymymymym' as TopicId;
    const person = apply(
      doc,
      [
        {
          op: 'createTopic',
          id: mine,
          parent: login.id,
          index: 0,
          patch: { text: [{ t: 'My idea' }] },
        },
        { op: 'defineTag', id: 'later' as never, tag: { label: 'later' } },
        {
          op: 'patchTopic',
          id: login.id,
          patch: {
            note: [{ t: 'My note' }],
            tags: [...(login.tags ?? []), 'later' as never],
            task: { ...login.task, estimate: 'P2D' as never },
          },
        },
      ],
      PERSON,
    );
    if (!person.ok) throw new Error(person.error.message);
    doc = person.document;
    // Upstream: #1 closed and its bug label taken off; #2 moved out of the milestone, before it.
    const next: MirrorSource = {
      ...SOURCE,
      items: [
        {
          key: 'i2',
          text: '#2 Logout',
          type: 'task',
          labels: ['bug'],
          progress: 0,
          blockedBy: ['i1'],
        },
        { key: 'm1', text: 'v1.0', type: 'task', due: '2026-12-01', progress: 60 },
        {
          key: 'i1',
          parent: 'm1',
          text: '#1 Login',
          type: 'task',
          url: 'https://github.com/me/app/issues/1',
          labels: ['@ana'],
          progress: 100,
        },
        { key: 'i3', parent: 'i1', text: '#3 Remember me', type: 'task', progress: 0 },
      ],
    };
    ({ doc } = sync(doc, next));
    const after = byName(doc, '#1 Login')!;
    expect(after.task).toEqual({ progress: 100, estimate: 'P2D' });
    expect(after.note).toEqual([{ t: 'My note' }]);
    expect(after.tags?.map((t) => doc.tags?.[t]?.label)).toEqual(['@ana', 'later']);
    // Synced subtopics first, in the source's order; the person's after.
    expect(childrenOf(doc, after.id)).toEqual(['#3 Remember me', 'My idea']);
    expect(childrenOf(doc, byName(doc, 'GitHub · me/app')!.id)).toEqual([
      '#2 Logout',
      'v1.0',
    ]);
    expect(mirrorOperations(doc, next, { idOf }).operations).toEqual([]);
  });

  it("removes what the source no longer has - but keeps, as the person's, what they built on", () => {
    let { doc } = sync(syntheticDocument({ topics: 1 }), SOURCE);
    const person = apply(
      doc,
      [
        {
          op: 'createTopic',
          id: 't_mymymymymymymymymymymymym' as TopicId,
          parent: byName(doc, '#2 Logout')!.id,
          index: 0,
          patch: { text: [{ t: 'Mine' }] },
        },
      ],
      PERSON,
    );
    if (!person.ok) throw new Error(person.error.message);
    doc = person.document;
    const { doc: after, plan } = sync(doc, {
      ...SOURCE,
      items: SOURCE.items.filter((i) => i.key === 'm1'),
    });
    expect([...plan.report.removed]).toEqual(['#1 Login']); // #3 went with it
    expect(plan.report.kept).toEqual(['#2 Logout']);
    expect(byName(after, '#3 Remember me')).toBeUndefined();
    expect(byName(after, '#2 Logout')?.ext?.[MIRROR_EXT]).toBeUndefined();
    expect(byName(after, 'Mine')).toBeDefined();
  });

  it('takes what strangers wrote as text only: no script links, no impossible dates, nothing out of range, no loops', () => {
    const hostile: MirrorItem[] = [
      {
        key: 'a',
        parent: 'b',
        text: 'x'.repeat(5000),
        url: 'javascript:alert(1)',
        due: '2026-02-30',
        priority: 9,
        progress: 150,
      },
      {
        key: 'b',
        parent: 'a',
        text: 'Loop',
        url: 'file:///C:/Windows/win.ini',
        start: '2026-03-10',
        due: '2026-03-01',
      },
    ];
    const { doc } = sync(syntheticDocument({ topics: 1 }), {
      key: 'github:x/y',
      title: 'X',
      url: 'mailto:a@b.c',
      items: hostile,
    });
    const long = doc.topics.find((t) => (t.text[0]?.t.length ?? 0) > 900)!;
    expect(long.text[0]!.t.length).toBe(1000);
    expect(long.link).toBeUndefined();
    expect(long.task).toBeUndefined();
    const loop = byName(doc, 'Loop')!;
    expect(loop.link).toBeUndefined();
    expect(loop.task).toEqual({ start: '2026-03-10' }); // a due date before the start is dropped
    expect(validateDocument(JSON.parse(serialiseDocument(doc))).ok).toBe(true);
  });

  it("asks for each key's id once, so an item is one topic even if ids came out differently each time", () => {
    const asked = new Map<string, number>();
    const unstable = (key: string) => {
      asked.set(key, (asked.get(key) ?? 0) + 1);
      return idOf(`${key}#${Math.random()}`);
    };
    const plan = mirrorOperations(syntheticDocument({ topics: 1 }), SOURCE, {
      idOf: unstable,
    });
    expect([...asked.values()].every((n) => n === 1)).toBe(true);
    expect(plan.report.added).toHaveLength(4);
    expect(plan.report.removed).toEqual([]);
  });

  it("writes the source's text to notes only when asked", () => {
    const { doc } = sync(syntheticDocument({ topics: 1 }), SOURCE, true);
    expect(byName(doc, '#1 Login')?.note).toEqual([{ t: 'Body one' }]);
  });

  it('keeps a note up to date while it is what the sync wrote - and leaves it once the person edits it', () => {
    const withBody = (body: string, also = ''): MirrorSource => ({
      ...SOURCE,
      items: SOURCE.items.map((i) =>
        i.key === 'i1'
          ? { ...i, note: body }
          : i.key === 'i2'
            ? { ...i, note: `Two ${also}` }
            : i,
      ),
    });
    let { doc } = sync(syntheticDocument({ topics: 1 }), withBody('First'), true);
    // Upstream edits the body: the untouched note follows.
    ({ doc } = sync(doc, withBody('Second'), true));
    expect(byName(doc, '#1 Login')?.note).toEqual([{ t: 'Second' }]);
    // And again: what it wrote last time is what it recognises.
    ({ doc } = sync(doc, withBody('Second'), true));
    ({ doc } = sync(doc, withBody('Second', 'again'), true));
    expect(byName(doc, '#2 Logout')?.note).toEqual([{ t: 'Two again' }]);
    ({ doc } = sync(doc, withBody('Second', 'once more'), true));
    expect(byName(doc, '#2 Logout')?.note).toEqual([{ t: 'Two once more' }]);
    // The person writes in it; upstream edits again: the note is theirs now.
    const login = byName(doc, '#1 Login')!;
    const edited = apply(
      doc,
      [
        {
          op: 'patchTopic',
          id: login.id,
          patch: { note: [{ t: 'Second - and my plan' }] },
        },
      ],
      PERSON,
    );
    if (!edited.ok) throw new Error(edited.error.message);
    ({ doc } = sync(edited.document, withBody('Third', 'changed'), true));
    expect(byName(doc, '#1 Login')?.note).toEqual([{ t: 'Second - and my plan' }]);
    // The untouched one went on following.
    expect(byName(doc, '#2 Logout')?.note).toEqual([{ t: 'Two changed' }]);
    // And nothing more to do after that.
    expect(
      mirrorOperations(doc, withBody('Third', 'changed'), { idOf, notes: true })
        .operations,
    ).toEqual([]);
  });

  it('never writes over a note the person wrote before notes were asked for', () => {
    let { doc } = sync(syntheticDocument({ topics: 1 }), SOURCE);
    const login = byName(doc, '#1 Login')!;
    const mine = apply(
      doc,
      [{ op: 'patchTopic', id: login.id, patch: { note: [{ t: 'Mine' }] } }],
      PERSON,
    );
    if (!mine.ok) throw new Error(mine.error.message);
    ({ doc } = sync(mine.document, SOURCE, true));
    expect(byName(doc, '#1 Login')?.note).toEqual([{ t: 'Mine' }]);
  });
});

describe('GitHub, read as a mirror', () => {
  const data: GithubData = {
    repository: { nameWithOwner: 'me/app', url: 'https://github.com/me/app' },
    milestones: [
      {
        id: 'M1',
        number: 1,
        title: 'v1.0',
        dueOn: '2026-12-01T00:00:00Z',
        progressPercentage: 33.4,
      },
    ],
    issues: [
      {
        id: 'I2',
        number: 2,
        title: 'Child',
        state: 'OPEN',
        parent: { id: 'I1' },
        labels: { nodes: [{ name: 'ui' }] },
      },
      {
        id: 'I1',
        number: 1,
        title: 'Parent',
        state: 'OPEN',
        milestone: { id: 'M1' },
        assignees: { nodes: [{ login: 'ana' }] },
      },
      {
        id: 'I3',
        number: 3,
        title: 'Loose',
        state: 'CLOSED',
        stateReason: 'NOT_PLANNED',
        blockedBy: { nodes: [{ id: 'I1' }, { id: 'GONE' }] },
      },
    ],
    pulls: [
      {
        id: 'P9',
        number: 9,
        title: 'Fix parent',
        state: 'MERGED',
        closingIssuesReferences: { nodes: [{ id: 'I1' }] },
      },
      { id: 'P8', number: 8, title: 'Docs', state: 'OPEN', isDraft: true },
    ],
  };

  it('nests sub-issues under their parent, issues under milestones, pull requests under what they close', () => {
    const source = githubSource(data);
    const parent = (key: string) => source.items.find((i) => i.key === key)?.parent;
    expect(source.key).toBe('github:me/app');
    expect(source.items.map((i) => i.text)).toEqual([
      'v1.0',
      'No milestone',
      '#1 Parent',
      '#2 Child',
      '#3 Loose',
      'Pull requests',
      'PR #8 Docs',
      'PR #9 Fix parent',
    ]);
    expect([
      parent('I1'),
      parent('I2'),
      parent('I3'),
      parent('P9'),
      parent('P8'),
    ]).toEqual(['milestone:M1', 'I1', 'no-milestone', 'I1', 'pull-requests']);
    const loose = source.items.find((i) => i.key === 'I3')!;
    expect(loose).toMatchObject({
      progress: 100,
      labels: ['not planned'],
      blockedBy: ['I1', 'GONE'],
    });
    expect(source.items.find((i) => i.key === 'I1')?.labels).toEqual(['@ana']);
    expect(source.items.find((i) => i.key === 'P8')?.labels).toEqual(['draft']);
    expect(
      source.items.find((i) => i.key === 'M1' || i.key === 'milestone:M1')?.progress,
    ).toBe(33);
    // And as a map: the blocker that is not in the mirror is dropped.
    const { doc } = sync(syntheticDocument({ topics: 1 }), source);
    expect(byName(doc, '#3 Loose')?.task?.blockedBy).toEqual([
      byName(doc, '#1 Parent')!.id,
    ]);
  });
});

describe('Linear, read as a mirror', () => {
  const issues: LinearIssue[] = [
    {
      id: 'L1',
      identifier: 'ENG-1',
      title: 'Plan',
      priority: 1,
      dueDate: '2026-11-20',
      state: { name: 'In Progress', type: 'started' },
      project: {
        id: 'P',
        name: 'Launch',
        startDate: '2026-11-01',
        targetDate: '2026-12-15',
        progress: 0.25,
      },
      cycle: { number: 7 },
      assignee: { displayName: 'Ana' },
    },
    {
      id: 'L2',
      identifier: 'ENG-2',
      title: 'Build',
      priority: 0,
      state: { name: 'Todo', type: 'unstarted' },
      parent: { id: 'L1' },
      inverseRelations: {
        nodes: [
          { type: 'blocks', issue: { id: 'L3' } },
          { type: 'related', issue: { id: 'L1' } },
        ],
      },
    },
    {
      id: 'L3',
      identifier: 'ENG-3',
      title: 'Spec',
      state: { name: 'Canceled', type: 'canceled' },
    },
  ];

  it('nests issues under projects and parents, with priority, progress by state, and what blocks them', () => {
    const source = linearSource('ENG', issues);
    const item = (key: string) => source.items.find((i) => i.key === key)!;
    expect(source.items.map((i) => i.text)).toEqual([
      'Launch',
      'No project',
      'ENG-1 Plan',
      'ENG-2 Build',
      'ENG-3 Spec',
    ]);
    expect(item('project:P')).toMatchObject({
      start: '2026-11-01',
      due: '2026-12-15',
      progress: 25,
    });
    expect(item('L1')).toMatchObject({
      parent: 'project:P',
      priority: 1,
      progress: 50,
      due: '2026-11-20',
    });
    expect(item('L1').labels).toEqual(['In Progress', '@Ana', 'Cycle 7']);
    expect(item('L2')).toMatchObject({ parent: 'L1', progress: 0, blockedBy: ['L3'] });
    expect(item('L2').priority).toBeUndefined();
    expect(item('L3')).toMatchObject({ parent: 'no-project', progress: 100 });
    const { doc } = sync(syntheticDocument({ topics: 1 }), source);
    expect(byName(doc, 'ENG-2 Build')?.task?.blockedBy).toEqual([
      byName(doc, 'ENG-3 Spec')!.id,
    ]);
  });
});
