import { describe, expect, it } from 'vitest';
import { validateDocument } from '@mapora/schema/validate';
import {
  apply,
  emptyHistory,
  parseDocument,
  pendingParts,
  planChange,
  record,
  serialiseDocument,
  syntheticDocument,
  undoLast,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type PlainDate,
  type ProposalId,
  type ProposedChange,
  type RelationId,
  type TopicId,
} from './index.ts';

const PERSON = 'user:local' as ActorRef;
const AGENT = 'agent:claude' as ActorRef;
const at = (minute: number) =>
  `2026-11-03T10:${String(minute).padStart(2, '0')}:00.000Z` as Instant;
const person = (minute = 30): OpContext => ({
  actor: PERSON,
  at: at(minute),
  session: 'app',
});
const agent = (minute = 10): OpContext => ({
  actor: AGENT,
  at: at(minute),
  session: 's1',
});
const id = (body: string) => `t_${body.padEnd(26, '0')}` as TopicId;
const P1 = `p_${'1'.repeat(26)}` as ProposalId;
const P2 = `p_${'2'.repeat(26)}` as ProposalId;
const HOME = id('hme');
const WORK = id('wrk');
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

/** A map with Home and Work under the centre; Work is a task with a start. */
function map(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  return run(
    base,
    [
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
          text: [{ t: 'Work' }],
          type: 'task',
          task: { start: DAY('2026-11-01') },
        },
      },
    ],
    person(0),
  );
}

const KITCHEN = id('ktchn');
const TILES = id('tes');
const addKitchen: ProposedChange = {
  kind: 'add',
  parent: HOME,
  topic: {
    id: KITCHEN,
    text: 'Kitchen',
    children: [{ id: TILES, text: 'Tiles', task: { due: DAY('2026-11-20') } }],
  },
};
const workDue: ProposedChange = {
  kind: 'update',
  id: WORK,
  task: { due: DAY('2026-11-09'), progress: 50 },
};
const LINK = `r_${'a'.repeat(26)}` as RelationId;

const proposed = (
  doc = map(),
  changes: readonly ProposedChange[] = [addKitchen, workDue],
) => run(doc, [{ op: 'propose', id: P1, changes }], agent());

const topic = (doc: MaporaDocument, t: TopicId) => doc.topics.find((x) => x.id === t);

describe('a proposal', () => {
  it('is held in the map, stamped with who made it, and changes nothing else', () => {
    const before = map();
    const doc = proposed(before);
    expect(doc.topics).toEqual(before.topics);
    expect(doc.formatVersion).toBe('0.6.0');
    expect(doc.proposals?.[P1]).toEqual({
      by: AGENT,
      at: at(10),
      session: 's1',
      parts: [{ change: addKitchen }, { change: workDue }],
    });
    expect(pendingParts(doc).map((p) => p.part)).toEqual([0, 1]);
  });

  it('is accepted part by part: one made, by the person, written by the agent; the other left waiting', () => {
    const doc = run(
      proposed(),
      [{ op: 'settle', id: P1, parts: [0], outcome: 'accepted' }],
      person(),
    );
    expect(topic(doc, KITCHEN)?.parent).toBe(HOME);
    expect(topic(doc, TILES)?.parent).toBe(KITCHEN);
    expect(topic(doc, TILES)?.type).toBe('task');
    expect(topic(doc, KITCHEN)?.provenance).toMatchObject({
      createdBy: AGENT,
      changedBy: PERSON,
    });
    expect(topic(doc, WORK)?.task?.due).toBeUndefined();
    expect(doc.proposals?.[P1]?.parts[0]).toMatchObject({
      outcome: 'accepted',
      settledBy: PERSON,
      settledAt: at(30),
    });
    expect(doc.proposals?.[P1]?.parts[1]?.outcome).toBeUndefined();
    expect(pendingParts(doc).map((p) => p.part)).toEqual([1]);
  });

  it('follows a map that moved on: under the parent where it is now, keeping what the person set since', () => {
    let doc = proposed();
    // Since it was proposed: Home renamed and moved under Work; Work's start moved, its priority set.
    doc = run(
      doc,
      [
        { op: 'patchTopic', id: HOME, patch: { text: [{ t: 'House' }] } },
        { op: 'moveTopic', id: HOME, parent: WORK, index: 0 },
        {
          op: 'patchTopic',
          id: WORK,
          patch: { task: { start: DAY('2026-11-04'), priority: 1 } },
        },
      ],
      person(20),
    );
    doc = run(
      doc,
      [{ op: 'settle', id: P1, parts: [0, 1], outcome: 'accepted' }],
      person(),
    );
    expect(topic(doc, KITCHEN)?.parent).toBe(HOME);
    expect(topic(doc, HOME)?.parent).toBe(WORK);
    expect(topic(doc, HOME)?.text).toEqual([{ t: 'House' }]);
    // The part set due and progress; the start and priority are the person's.
    expect(topic(doc, WORK)?.task).toEqual({
      start: '2026-11-04',
      due: '2026-11-09',
      progress: 50,
      priority: 1,
    });
  });

  it('cannot be accepted where its topic is gone - and then nothing at all changes', () => {
    let doc = proposed();
    doc = run(doc, [{ op: 'deleteSubtree', id: WORK }], person(20));
    expect(
      refusal(
        doc,
        [{ op: 'settle', id: P1, parts: [0, 1], outcome: 'accepted' }],
        person(),
      ),
    ).toMatch(/part 2 cannot be accepted now: topic .* is not in the map/);
    // Rejecting it is still possible.
    const rejected = run(
      doc,
      [{ op: 'settle', id: P1, parts: [1], outcome: 'rejected' }],
      person(),
    );
    expect(rejected.topics).toEqual(doc.topics);
    expect(rejected.proposals?.[P1]?.parts[1]?.outcome).toBe('rejected');
  });

  it('is settled by a person only - never by the agent that made it, nor any agent', () => {
    const doc = proposed();
    const accept: Operation = { op: 'settle', id: P1, parts: [0], outcome: 'accepted' };
    expect(refusal(doc, [accept], agent(20))).toMatch(/only a person/);
    expect(
      refusal(doc, [accept], { actor: 'agent:other' as ActorRef, at: at(20) }),
    ).toMatch(/only a person/);
    expect(
      refusal(doc, [accept], { actor: 'rule:auto' as ActorRef, at: at(20) }),
    ).toMatch(/only a person/);
    // Withdrawing is its own agent's, and no one else's.
    const withdraw: Operation = {
      op: 'settle',
      id: P1,
      parts: [0, 1],
      outcome: 'withdrawn',
    };
    expect(refusal(doc, [withdraw], person())).toMatch(/only the agent that proposed it/);
    const withdrawn = run(doc, [withdraw], agent(20));
    expect(pendingParts(withdrawn)).toEqual([]);
    expect(withdrawn.topics).toEqual(doc.topics);
    // Settled once, never again.
    expect(
      refusal(
        withdrawn,
        [{ op: 'settle', id: P1, parts: [0], outcome: 'accepted' }],
        person(),
      ),
    ).toMatch(/already withdrawn/);
  });

  it('read from a file anyone could edit, still only does what an agent may ask', () => {
    const doc = proposed();
    const forge = (change: unknown): MaporaDocument => ({
      ...doc,
      proposals: {
        [P1]: { ...doc.proposals![P1]!, parts: [{ change: change as ProposedChange }] },
      },
    });
    const accept: Operation = { op: 'settle', id: P1, parts: [0], outcome: 'accepted' };
    for (const change of [
      { kind: 'update', id: WORK, style: { fill: '#f00' } },
      { kind: 'update', id: WORK, link: { href: 'https://evil.example' } },
      { kind: 'update', id: WORK, task: { owner: 'user:someone' } },
      {
        kind: 'add',
        parent: HOME,
        topic: { id: KITCHEN, text: 'x', provenance: { createdBy: 'user:local' } },
      },
      { kind: 'link', id: LINK, from: HOME, to: WORK, label: 'x'.repeat(65) },
      { kind: 'rules', id: WORK },
    ]) {
      expect(refusal(forge(change), [accept], person())).toMatch(
        /cannot be accepted now/,
      );
    }
    // And never proposed in the first place.
    expect(
      refusal(
        map(),
        [
          {
            op: 'propose',
            id: P2,
            changes: [{ kind: 'update', id: WORK, style: {} } as never],
          },
        ],
        agent(),
      ),
    ).toMatch(/cannot carry style/);
  });

  it('undoes as one step - the topics it made and the part settled - and redoes', () => {
    const doc = proposed();
    const operations: Operation[] = [
      { op: 'settle', id: P1, parts: [0, 1], outcome: 'accepted' },
    ];
    const result = apply(doc, operations, person());
    if (!result.ok) throw new Error(result.error.message);
    const history = record(emptyHistory, operations, result.inverse, person());
    const undone = undoLast(result.document, history, PERSON, person(31));
    if (!undone.ok) throw new Error(undone.error.message);
    expect(undone.skipped).toEqual([]);
    expect(undone.document.topics.map((t) => t.id).sort()).toEqual(
      doc.topics.map((t) => t.id).sort(),
    );
    expect(topic(undone.document, WORK)?.task).toEqual({ start: '2026-11-01' });
    expect(undone.document.proposals).toEqual(doc.proposals);
  });

  it('settled a month ago, goes when its agent proposes again; a proposal still waiting stays', () => {
    let doc = run(
      proposed(),
      [{ op: 'settle', id: P1, parts: [0, 1], outcome: 'rejected' }],
      person(),
    );
    const waiting = `p_${'3'.repeat(26)}` as ProposalId;
    doc = run(doc, [{ op: 'propose', id: waiting, changes: [workDue] }], agent(40));
    const later: OpContext = { actor: AGENT, at: '2026-12-05T10:00:00.000Z' as Instant };
    const next = run(doc, [{ op: 'propose', id: P2, changes: [workDue] }], later);
    expect(Object.keys(next.proposals ?? {}).sort()).toEqual([P2, waiting].sort());
    // Not yet a month: kept.
    const sooner = run(doc, [{ op: 'propose', id: P2, changes: [workDue] }], {
      ...later,
      at: '2026-11-20T10:00:00.000Z' as Instant,
    });
    expect(Object.keys(sooner.proposals ?? {})).toContain(P1);
  });

  it('writes deterministically, reads back the same, and is valid by the schema', () => {
    let doc = proposed(map(), [
      addKitchen,
      { kind: 'update', id: WORK, note: null, task: { start: null, priority: 2 } },
      { kind: 'move', id: HOME, parent: WORK },
      { kind: 'delete', id: HOME },
      { kind: 'link', id: LINK, from: HOME, to: WORK, label: 'depends on' },
    ]);
    doc = run(doc, [{ op: 'settle', id: P1, parts: [2], outcome: 'rejected' }], person());
    const bytes = serialiseDocument(doc);
    expect(parseDocument(bytes)).toEqual(doc);
    expect(serialiseDocument(parseDocument(bytes))).toBe(bytes);
    const validation = validateDocument(JSON.parse(bytes));
    expect(validation.ok ? [] : validation.errors).toEqual([]);
    expect(bytes).toMatch(/\n {2}"proposals": \{\n {4}"p_1{26}": \{"by":"agent:claude"/);
  });

  it('plans a link against the map, never to a topic itself, with its label trimmed', () => {
    const doc = map();
    expect(
      planChange(doc, { kind: 'link', id: LINK, from: HOME, to: HOME, label: 'same' }),
    ).toEqual({
      refused: 'a topic cannot be linked to itself',
    });
    const planned = planChange(doc, {
      kind: 'link',
      id: LINK,
      from: HOME,
      to: WORK,
      label: '  depends on ',
    });
    expect('operations' in planned && planned.operations[0]).toMatchObject({
      relation: { label: 'depends on' },
    });
  });
});
