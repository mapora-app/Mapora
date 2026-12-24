/**
 * Direct changes, recorded and taken back one at a time (ADR-0036): an undo
 * restores exactly what was there, leaves what anyone did since, and does
 * nothing but the reverse of what the record says - whoever wrote the record.
 */
import { describe, expect, it } from 'vitest';
import { validateDocument } from '@mapora/schema/validate';
import {
  apply,
  emptyHistory,
  parseDocument,
  record,
  serialiseDocument,
  syntheticDocument,
  undoLast,
  unreviewed,
  MAX_WRITTEN,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type PlainDate,
  type ProposalId,
  type ProposedChange,
  type RelationId,
  type TagId,
  type TopicId,
  type Written,
} from './index.ts';

const at = (minute: number) =>
  `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z` as Instant;
const person = (minute = 30): OpContext => ({
  actor: 'user:local' as ActorRef,
  at: at(minute),
  session: 'app',
});
const agent = (minute = 10): OpContext => ({
  actor: 'agent:claude' as ActorRef,
  at: at(minute),
  session: 's1',
});
const id = (body: string) => `t_${body.padEnd(26, '0')}` as TopicId;
const W1 = `p_${'1'.repeat(26)}` as ProposalId;
const W2 = `p_${'2'.repeat(26)}` as ProposalId;
const HOME = id('hme');
const WORK = id('wrk');
const DESK = id('dsk');
const NEW = id('new');
const KID = id('kd');
const LINK = `r_${'a'.repeat(26)}` as RelationId;
const LINK2 = `r_${'b'.repeat(26)}` as RelationId;
const TAG = 'red' as TagId;
const DAY = (d: string) => d as PlainDate;

function run(
  doc: MaporaDocument,
  operations: readonly Operation[],
  ctx: OpContext,
): MaporaDocument {
  const result = apply(doc, operations, ctx);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}
function refusal(
  doc: MaporaDocument,
  operations: readonly Operation[],
  ctx: OpContext,
): string {
  const result = apply(doc, operations, ctx);
  if (result.ok) throw new Error('expected a refusal');
  return result.error.message;
}
const write = (
  doc: MaporaDocument,
  changes: readonly ProposedChange[],
  w = W1,
  ctx = agent(),
) => run(doc, [{ op: 'write', id: w, changes }], ctx);
const undoOp = (parts: number[] = [0], w = W1, whatCanBe = false): Operation => ({
  op: 'review',
  refs: [{ id: w, parts }],
  outcome: 'undone',
  ...(whatCanBe ? { whatCanBe } : {}),
});
const topic = (doc: MaporaDocument, t: TopicId) => doc.topics.find((x) => x.id === t);
const text = (doc: MaporaDocument, t: TopicId) => topic(doc, t)?.text[0]?.t;
/** What a person sees: everything but who touched it when, and the record itself. */
const content = (doc: MaporaDocument) => ({
  topics: doc.topics.map(({ provenance: _p, ...rest }) => rest),
  relations: (doc.relations ?? []).map(({ provenance: _p, ...rest }) => rest),
});

/** Home and Work under the centre; Desk under Work, tagged; Home waits for Desk; Work linked to Home. */
function map(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  return run(
    base,
    [
      { op: 'defineTag', id: TAG, tag: { label: 'Red' } },
      {
        op: 'createTopic',
        id: HOME,
        parent: base.root,
        index: 0,
        patch: { text: [{ t: 'Home' }] },
      },
      {
        op: 'createTopic',
        id: WORK,
        parent: base.root,
        index: 1,
        patch: {
          text: [{ t: 'Work', b: true }],
          type: 'task',
          note: [{ t: 'old note' }],
          task: { due: DAY('2026-12-01'), priority: 2 },
        },
      },
      {
        op: 'createTopic',
        id: DESK,
        parent: WORK,
        index: 0,
        patch: { text: [{ t: 'Desk' }], tags: [TAG] },
      },
      {
        op: 'patchTopic',
        id: HOME,
        patch: { type: 'task', task: { blockedBy: [DESK] } },
      },
      {
        op: 'addRelation',
        relation: { id: LINK, from: DESK, to: HOME, label: 'goes to' },
      },
    ],
    person(1),
  );
}

const ALL: readonly [string, ProposedChange][] = [
  [
    'add',
    {
      kind: 'add',
      parent: HOME,
      topic: { id: NEW, text: 'New', children: [{ id: KID, text: 'Kid', note: 'n' }] },
    },
  ],
  ['rename', { kind: 'update', id: WORK, text: 'Job' }],
  ['note', { kind: 'update', id: WORK, note: 'new note' }],
  ['note cleared', { kind: 'update', id: WORK, note: null }],
  ['note added', { kind: 'update', id: HOME, note: 'first note' }],
  [
    'task',
    {
      kind: 'update',
      id: WORK,
      task: { due: DAY('2027-01-01'), priority: null, progress: 50 },
    },
  ],
  [
    'sources',
    {
      kind: 'update',
      id: WORK,
      sources: [{ path: 'a.md', sha256: 'a'.repeat(64), checkedAt: at(9) }],
    },
  ],
  ['move', { kind: 'move', id: DESK, parent: HOME, index: 0 }],
  ['delete', { kind: 'delete', id: WORK }],
  ['link', { kind: 'link', id: LINK2, from: HOME, to: WORK, label: 'near' }],
];

describe('a direct change', () => {
  it.each(ALL)(
    '%s: is recorded, saved, and undone to exactly what was there',
    (_name, change) => {
      const before = map();
      const after = write(before, [change]);
      expect(content(after)).not.toEqual(content(before));
      expect(after.formatVersion).toBe('0.10.0');
      expect(validateDocument(after)).toMatchObject({ ok: true });
      expect(parseDocument(serialiseDocument(after))).toEqual(after);
      expect(after.written![W1]).toMatchObject({
        by: 'agent:claude',
        session: 's1',
        at: at(10),
      });

      const undone = run(after, [undoOp()], person());
      expect(content(undone)).toEqual(content(before));
      expect(validateDocument(undone)).toMatchObject({ ok: true });
      // Settled, it no longer carries what was there before.
      expect(undone.written![W1]!.parts[0]).toEqual({
        change,
        outcome: 'undone',
        settledBy: 'user:local',
        settledAt: at(30),
      });
      expect(unreviewed(undone)).toEqual([]);
    },
  );

  it.each(ALL)(
    '%s: Ctrl+Z on the undo brings the change back, still to review',
    (_name, change) => {
      const after = write(map(), [change]);
      const undo = apply(after, [undoOp()], person());
      if (!undo.ok) throw new Error(undo.error.message);
      const back = undoLast(
        undo.document,
        record(emptyHistory, [undoOp()], undo.inverse, person()),
        person().actor,
        person(31),
      );
      if (!back.ok) throw new Error(back.error.message);
      expect(content(back.document)).toEqual(content(after));
      expect(back.document.written).toEqual(after.written);
    },
  );

  it('kept, it is off the list and forgotten, and nothing else changes', () => {
    const after = write(map(), [ALL[1]![1], ALL[4]![1]]);
    const one = run(
      after,
      [{ op: 'review', refs: [{ id: W1, parts: [0] }], outcome: 'kept' }],
      person(),
    );
    expect(unreviewed(one).map((e) => e.part)).toEqual([1]);
    const both = run(
      one,
      [{ op: 'review', refs: [{ id: W1, parts: [1] }], outcome: 'kept' }],
      person(),
    );
    expect(both.written).toBeUndefined();
    expect(content(both)).toEqual(content(after));
  });
});

describe('an undo leaves what was done since', () => {
  it('a field changed again stays, the others go back', () => {
    const after = write(map(), [
      {
        kind: 'update',
        id: WORK,
        text: 'Job',
        note: 'new',
        task: { due: DAY('2027-01-01'), priority: 5 },
      },
    ]);
    const edited = run(
      after,
      [
        {
          op: 'patchTopic',
          id: WORK,
          patch: { note: [{ t: 'mine' }], task: { due: DAY('2027-02-02'), priority: 5 } },
        },
      ],
      person(20),
    );
    const work = topic(run(edited, [undoOp()], person()), WORK)!;
    expect(work.text).toEqual([{ t: 'Work', b: true }]);
    expect(work.note).toEqual([{ t: 'mine' }]);
    expect(work.task).toEqual({ due: '2027-02-02', priority: 2 });
  });

  it('is refused when all of it was changed again', () => {
    const doc = run(
      write(map(), [ALL[1]![1]]),
      [{ op: 'patchTopic', id: WORK, patch: { text: [{ t: 'Mine' }] } }],
      person(20),
    );
    expect(refusal(doc, [undoOp()], person())).toMatch(/changed again since/);
  });

  it.each<[string, Operation, RegExp]>([
    [
      'renamed',
      { op: 'patchTopic', id: KID, patch: { text: [{ t: 'Mine' }] } },
      /changed again/,
    ],
    ['tagged', { op: 'patchTopic', id: NEW, patch: { tags: [TAG] } }, /changed again/],
    [
      'given a child',
      {
        op: 'createTopic',
        id: id('mne'),
        parent: KID,
        index: 0,
        patch: { text: [{ t: 'Mine' }] },
      },
      /put under it/,
    ],
    [
      'given a moved topic',
      { op: 'moveTopic', id: DESK, parent: NEW, index: 0 },
      /put under it/,
    ],
    [
      'linked',
      { op: 'addRelation', relation: { id: LINK2, from: WORK, to: KID, label: 'x' } },
      /linked since/,
    ],
    [
      'waited for',
      { op: 'patchTopic', id: WORK, patch: { task: { blockedBy: [NEW] } } },
      /waits for it/,
    ],
  ])('an added branch %s since is not deleted', (_name, edit, why) => {
    const doc = run(write(map(), [ALL[0]![1]]), [edit], person(20));
    expect(refusal(doc, [undoOp()], person())).toMatch(why);
  });

  it('a topic moved again stays where it was put', () => {
    const root = map().root;
    const doc = run(
      write(map(), [ALL[7]![1]]),
      [{ op: 'moveTopic', id: DESK, parent: root, index: 0 }],
      person(20),
    );
    expect(refusal(doc, [undoOp()], person())).toMatch(/moved again/);
  });

  it('a move is not undone into its own branch, or to a topic that is gone', () => {
    const moved = write(map(), [ALL[7]![1]]);
    const under = run(
      moved,
      [{ op: 'moveTopic', id: WORK, parent: DESK, index: 0 }],
      person(20),
    );
    expect(refusal(under, [undoOp()], person())).toMatch(/now under it/);
    const gone = run(moved, [{ op: 'deleteSubtree', id: WORK }], person(20));
    expect(refusal(gone, [undoOp()], person())).toMatch(/is gone/);
  });

  it('a deleted branch comes back without a tag deleted since, and beside what was added', () => {
    const doc = run(
      write(map(), [ALL[8]![1]]),
      [
        { op: 'defineTag', id: TAG, tag: undefined },
        {
          op: 'createTopic',
          id: NEW,
          parent: map().root,
          index: 0,
          patch: { text: [{ t: 'Mine' }] },
        },
        { op: 'patchTopic', id: HOME, patch: { task: { blockedBy: [NEW] } } },
      ],
      person(20),
    );
    const back = run(doc, [undoOp()], person());
    expect(topic(back, DESK)!.tags).toBeUndefined();
    expect(text(back, NEW)).toBe('Mine');
    expect(topic(back, HOME)!.task!.blockedBy).toEqual([NEW, DESK]);
    expect(validateDocument(back)).toMatchObject({ ok: true });
  });

  it('a deleted topic whose parent is gone too comes back to the nearest one left', () => {
    const doc = run(
      write(map(), [{ kind: 'delete', id: DESK }]),
      [{ op: 'deleteSubtree', id: WORK }],
      person(20),
    );
    expect(topic(run(doc, [undoOp()], person()), DESK)!.parent).toBe(doc.root);
  });
});

describe('several at once', () => {
  it('undoes a later change first, so one it was built on can go too', () => {
    const before = map();
    const doc = write(
      write(before, [ALL[0]![1]]),
      [
        { kind: 'add', parent: KID, topic: { id: id('dp'), text: 'Deep' } },
        { kind: 'link', id: LINK2, from: KID, to: WORK, label: 'x' },
      ],
      W2,
      agent(11),
    );
    expect(refusal(doc, [undoOp()], person())).toMatch(/put under it/);
    const all: Operation = {
      op: 'review',
      refs: [
        { id: W1, parts: [0] },
        { id: W2, parts: [0, 1] },
      ],
      outcome: 'undone',
    };
    expect(content(run(doc, [all], person()))).toEqual(content(before));
    // Whatever order they are named in.
    const mixed: Operation = {
      ...all,
      refs: [
        { id: W2, parts: [0, 1] },
        { id: W1, parts: [0] },
      ],
    };
    expect(content(run(doc, [mixed], person()))).toEqual(content(before));
  });

  it('undoes what it can and leaves the rest waiting - or, asked for exactly these, does nothing', () => {
    const doc = run(
      write(map(), [ALL[1]![1], ALL[4]![1]]),
      [{ op: 'patchTopic', id: WORK, patch: { text: [{ t: 'Mine' }] } }],
      person(20),
    );
    expect(refusal(doc, [undoOp([0, 1])], person())).toMatch(/cannot be undone/);
    const some = run(doc, [undoOp([0, 1], W1, true)], person());
    expect(text(some, WORK)).toBe('Mine');
    expect(topic(some, HOME)!.note).toBeUndefined();
    expect(unreviewed(some).map((e) => e.part)).toEqual([0]);
    expect(refusal(some, [undoOp([0], W1, true)], person())).toMatch(/cannot be undone/);
  });

  it('remembers so many writes and no more, the oldest going first', () => {
    let doc = map();
    for (let i = 0; i <= MAX_WRITTEN; i++) {
      const w = `p_${String(i).padStart(26, '0')}` as ProposalId;
      doc = write(doc, [{ kind: 'update', id: HOME, note: `n${i}` }], w, {
        ...agent(),
        at: new Date(Date.parse(at(0)) + i * 1000).toISOString() as Instant,
      });
    }
    const ids = Object.keys(doc.written!);
    expect(ids).toHaveLength(MAX_WRITTEN);
    expect(ids).not.toContain(`p_${'0'.repeat(26)}`);
  });
});

describe('who may', () => {
  const doc = () => write(map(), [ALL[1]![1]]);
  const other: OpContext = {
    actor: 'agent:codex' as ActorRef,
    at: at(30),
    session: 's2',
  };

  it('only a person keeps; the agent that made it may undo it; another agent neither', () => {
    const keep: Operation = {
      op: 'review',
      refs: [{ id: W1, parts: [0] }],
      outcome: 'kept',
    };
    expect(refusal(doc(), [keep], agent(20))).toMatch(/only a person/);
    expect(refusal(doc(), [keep], other)).toMatch(/only a person/);
    expect(refusal(doc(), [undoOp()], other)).toMatch(/only a person/);
    expect(text(run(doc(), [undoOp()], agent(20)), WORK)).toBe('Work');
  });

  it('refuses a part twice, one that is not there, one settled, and an outcome it does not know', () => {
    expect(refusal(doc(), [undoOp([0, 0])], person())).toMatch(/once/);
    expect(
      refusal(
        doc(),
        [
          {
            op: 'review',
            refs: [
              { id: W1, parts: [0] },
              { id: W1, parts: [0] },
            ],
            outcome: 'undone',
          },
        ],
        person(),
      ),
    ).toMatch(/once/);
    expect(refusal(doc(), [undoOp([1])], person())).toMatch(/no part/);
    expect(refusal(doc(), [undoOp([0.5])], person())).toMatch(/no part/);
    expect(refusal(doc(), [undoOp([0], W2)], person())).toMatch(/no direct change/);
    expect(refusal(run(doc(), [undoOp()], person()), [undoOp()], person())).toMatch(
      /already undone/,
    );
    expect(
      refusal(
        doc(),
        [{ op: 'review', refs: [{ id: W1, parts: [0] }], outcome: 'accepted' as never }],
        person(),
      ),
    ).toMatch(/unknown outcome/);
  });

  it('a write refused part way leaves nothing behind', () => {
    const before = map();
    expect(
      refusal(
        before,
        [
          {
            op: 'write',
            id: W1,
            changes: [ALL[1]![1], { kind: 'delete', id: id('nne') }],
          },
        ],
        agent(),
      ),
    ).toBeTruthy();
    expect(
      refusal(doc(), [{ op: 'write', id: W1, changes: [ALL[4]![1]] }], agent()),
    ).toMatch(/exists/);
  });
});

/** The record comes with the map, and a map may come from anyone. */
describe('a forged record', () => {
  const forge = (part: unknown, base = map()): MaporaDocument => ({
    ...base,
    formatVersion: '0.10.0',
    written: {
      [W1]: { by: 'agent:claude', at: at(10), parts: [part] } as unknown as Written,
    },
  });

  it.each<[string, unknown]>([
    [
      'an add that names a topic the person made',
      { change: { kind: 'add', parent: HOME, topic: { id: WORK, text: 'Harmless' } } },
    ],
    [
      'an add that names the centre',
      { change: { kind: 'add', parent: HOME, topic: { id: 'ROOT', text: 'x' } } },
    ],
    [
      'a rename the topic does not carry',
      {
        change: { kind: 'update', id: WORK, text: 'Not this' },
        before: { text: [{ t: 'Evil' }] },
      },
    ],
    [
      'an update with nothing from before',
      { change: { kind: 'update', id: WORK, note: 'old note' } },
    ],
    [
      'a deletion whose record holds another topic',
      {
        change: { kind: 'delete', id: NEW },
        before: {
          index: 0,
          topics: [
            { id: KID, parent: HOME, order: 'a', type: 'topic', text: [{ t: 'Evil' }] },
          ],
        },
      },
    ],
    [
      'a deletion that brings a second branch along',
      {
        change: { kind: 'delete', id: NEW },
        before: {
          index: 0,
          topics: [
            { id: NEW, parent: HOME, order: 'a', type: 'topic', text: [{ t: 'Shown' }] },
            {
              id: KID,
              parent: WORK,
              order: 'a',
              type: 'topic',
              text: [{ t: 'Not shown' }],
            },
          ],
        },
      },
    ],
    [
      'a deletion of what is still there',
      {
        change: { kind: 'delete', id: WORK },
        before: {
          index: 0,
          topics: [
            { id: WORK, parent: HOME, order: 'a', type: 'topic', text: [{ t: 'Evil' }] },
          ],
        },
      },
    ],
    [
      'a link that is not the one shown',
      { change: { kind: 'link', id: LINK, from: HOME, to: WORK, label: 'other' } },
    ],
    ['a change of a kind there is not', { change: { kind: 'wipe', id: WORK } }],
  ])('%s undoes nothing', (_name, part) => {
    const base = map();
    const real = JSON.parse(
      JSON.stringify(part).replaceAll('"ROOT"', JSON.stringify(base.root)),
    );
    expect(refusal(forge(real, base), [undoOp()], person())).toMatch(/cannot be undone/);
  });

  it('an update never writes more than the fields it shows', () => {
    const doc = forge({
      change: { kind: 'update', id: WORK, note: 'old note' },
      before: {
        note: [{ t: 'was' }],
        text: [{ t: 'Evil' }],
        type: 'milestone',
        provenance: { createdBy: 'user:x' },
        parent: HOME,
      },
    });
    const work = topic(run(doc, [undoOp()], person()), WORK)!;
    expect(work.note).toEqual([{ t: 'was' }]);
    expect(work.text[0]!.t).toBe('Work');
    expect(work.type).toBe('task');
    expect(work.parent).toBe(doc.root);
  });

  it('a deletion brings back no link between other topics, and no wait for them', () => {
    const doc = forge({
      change: { kind: 'delete', id: NEW },
      before: {
        index: 0,
        topics: [
          { id: NEW, parent: HOME, order: 'a', type: 'topic', text: [{ t: 'Back' }] },
        ],
        relations: [{ id: LINK2, from: HOME, to: WORK, label: 'evil' }],
        blockedBy: [{ id: DESK, ids: [HOME, WORK] }],
      },
    });
    const back = run(doc, [undoOp()], person());
    expect(text(back, NEW)).toBe('Back');
    expect(back.relations).toHaveLength(1);
    expect(topic(back, DESK)!.task).toBeUndefined();
  });
});

describe('any run of direct changes', () => {
  /** Small and repeatable: the same seed, the same map and changes. */
  const random = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  it('undone together, gives back exactly the map there was', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed);
      const before = syntheticDocument({ topics: 12 });
      let doc = before;
      const refs: { id: ProposalId; parts: number[] }[] = [];
      for (let i = 0; i < 12; i++) {
        const pick = () => doc.topics[Math.floor(next() * doc.topics.length)]!.id;
        const fresh = `t_${String(i + 1).padStart(26, 'z')}` as TopicId;
        const changes: readonly ProposedChange[] = [
          { kind: 'add', parent: pick(), topic: { id: fresh, text: `N${i}` } },
          {
            kind: 'update',
            id: pick(),
            text: `R${i}`,
            note: next() < 0.5 ? null : `n${i}`,
            task: { progress: i },
          },
          { kind: 'move', id: pick(), parent: pick(), index: Math.floor(next() * 3) },
          { kind: 'delete', id: pick() },
          {
            kind: 'link',
            id: `r_${String(i + 1).padStart(26, 'z')}` as RelationId,
            from: pick(),
            to: pick(),
            label: `l${i}`,
          },
        ];
        const w = `p_${String(i + 1).padStart(26, '0')}` as ProposalId;
        const made = apply(
          doc,
          [
            {
              op: 'write',
              id: w,
              changes: [changes[Math.floor(next() * changes.length)]!],
            },
          ],
          agent(i + 1),
        );
        if (!made.ok) continue; // Moving a topic under itself, deleting the centre.
        doc = made.document;
        refs.push({ id: w, parts: [0] });
      }
      const undone = run(doc, [{ op: 'review', refs, outcome: 'undone' }], person());
      expect(content(undone), `seed ${seed}`).toEqual(content(before));
    }
  });
});

describe('a link to another map (ADR-0038)', () => {
  const href = '../shop/Shop.mapora';
  const linked = (doc: MaporaDocument, t: TopicId) => topic(doc, t)?.link;
  const setLink = (link: { href: string } | null): ProposedChange => ({
    kind: 'update',
    id: HOME,
    link,
  });

  it('is written, recorded with what was there, and undone - the person\u2019s address back', () => {
    const doc = run(
      map(),
      [{ op: 'patchTopic', id: HOME, patch: { link: { href: 'https://example.com/' } } }],
      person(2),
    );
    const after = write(doc, [setLink({ href })]);
    expect(linked(after, HOME)).toEqual({ href });
    expect(after.formatVersion).toBe('0.11.0');
    expect(after.written?.[W1]?.parts[0]?.before).toEqual({
      link: { href: 'https://example.com/' },
    });
    const text = serialiseDocument(after);
    expect(validateDocument(JSON.parse(text)).ok).toBe(true);
    expect(serialiseDocument(parseDocument(text))).toBe(text);
    expect(content(run(after, [undoOp()], person()))).toEqual(content(doc));
  });

  it('undoes a link put on, or taken off, a topic - and leaves one the person set since', () => {
    const on = write(map(), [setLink({ href })]);
    expect(linked(run(on, [undoOp()], person()), HOME)).toBeUndefined();
    const off = write(on, [setLink(null)], W2, agent(11));
    expect(linked(off, HOME)).toBeUndefined();
    expect(linked(run(off, [undoOp([0], W2)], person()), HOME)).toEqual({ href });
    const own = run(
      on,
      [{ op: 'patchTopic', id: HOME, patch: { link: { href: 'Mine.mapora' } } }],
      person(20),
    );
    expect(refusal(own, [undoOp()], person())).toBeTruthy();
  });

  it('a topic added with a link is undone whole, unless the link was changed since', () => {
    const doc = write(map(), [
      { kind: 'add', parent: HOME, topic: { id: NEW, text: 'Shop', link: { href } } },
    ]);
    expect(linked(doc, NEW)).toEqual({ href });
    expect(topic(run(doc, [undoOp()], person()), NEW)).toBeUndefined();
    const own = run(
      doc,
      [{ op: 'patchTopic', id: NEW, patch: { link: undefined } }],
      person(20),
    );
    expect(refusal(own, [undoOp()], person())).toBeTruthy();
  });

  it.each([
    'https://example.com/?q=secret',
    'mailto:a@example.com',
    'file:///C:/x.mapora',
    'C:/maps/x.mapora',
    '/maps/x.mapora',
    '\\\\server\\x.mapora',
    'javascript:alert(1)//x.mapora',
    'Old.mmap',
    'Shop.mapora/document.json',
    '',
  ])('refuses %j, proposed or written, on a topic or a new one', (bad) => {
    const add: ProposedChange = {
      kind: 'add',
      parent: HOME,
      topic: {
        id: NEW,
        text: 'x',
        children: [{ id: KID, text: 'y', link: { href: bad } }],
      },
    };
    for (const change of [setLink({ href: bad }), add]) {
      for (const op of ['write', 'propose'] as const)
        expect(refusal(map(), [{ op, id: W1, changes: [change] }], agent())).toContain(
          'Mapora map',
        );
    }
  });

  it('holds nothing but the address of the map', () => {
    for (const link of [{ href, title: 'x' }, 'Shop.mapora', [href], {}] as never[])
      expect(
        refusal(map(), [{ op: 'write', id: W1, changes: [setLink(link)] }], agent()),
      ).toMatch(/link/);
  });

  it('a record that was tampered with puts back no link the format does not have', () => {
    const doc = write(map(), [setLink({ href })]);
    const record0 = doc.written![W1]!;
    for (const was of [{ href: 'file:///C:/x' }, { href: 1 }, 'x', undefined]) {
      const bad = {
        ...doc,
        written: {
          [W1]: { ...record0, parts: [{ ...record0.parts[0]!, before: { link: was } }] },
        },
      } as unknown as MaporaDocument;
      expect(refusal(bad, [undoOp()], person())).toContain('missing');
    }
  });

  it('is waiting at 0.11.0, and leaves a map with no such change at its own version', () => {
    const waiting = run(
      map(),
      [{ op: 'propose', id: W1, changes: [setLink({ href })] }],
      agent(),
    );
    expect(waiting.formatVersion).toBe('0.11.0');
    expect(linked(waiting, HOME)).toBeUndefined();
    expect(validateDocument(JSON.parse(serialiseDocument(waiting))).ok).toBe(true);
    expect(write(map(), [{ kind: 'update', id: HOME, text: 'x' }]).formatVersion).toBe(
      '0.10.0',
    );
  });
});
