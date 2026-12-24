/**
 * The record of direct changes through the CRDT: byte-for-byte duality
 * through writing, undoing and keeping, and a person reviewing on one replica
 * while the agent writes on another.
 */
import { describe, expect, it } from 'vitest';
import {
  apply,
  diffToEffects,
  serialiseDocument,
  syntheticDocument,
  unreviewed,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type ProposalId,
  type TopicId,
} from '@mapora/core';
import { loroFactory } from './loro.ts';
import type { CrdtDocument } from './port.ts';

const PERSON: OpContext = {
  actor: 'user:local' as ActorRef,
  at: '2026-12-22T10:30:00.000Z' as Instant,
};
const AGENT: OpContext = {
  actor: 'agent:claude' as ActorRef,
  at: '2026-12-22T10:10:00.000Z' as Instant,
};
const DOC = syntheticDocument({ topics: 6 });
const W1 = `p_${'1'.repeat(26)}` as ProposalId;
const W2 = `p_${'2'.repeat(26)}` as ProposalId;
const [A, B] = DOC.topics.filter((t) => t.id !== DOC.root).map((t) => t.id) as [
  TopicId,
  TopicId,
];

interface State {
  doc: MaporaDocument;
  crdt: CrdtDocument;
}
function step(
  state: State,
  ctx: OpContext,
  ...operations: Operation[]
): readonly Operation[] {
  const result = apply(state.doc, operations, ctx);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  state.crdt.applyEffects(diffToEffects(state.doc, result.document));
  state.doc = result.document;
  return result.inverse;
}
const same = ({ doc, crdt }: State) =>
  expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(doc));
const undo = (id: ProposalId): Operation => ({
  op: 'review',
  refs: [{ id, parts: [0] }],
  outcome: 'undone',
});

describe('the record of direct changes, merged', () => {
  it('projects the same bytes through writing, undoing, undoing that, and keeping', () => {
    const state: State = { doc: DOC, crdt: loroFactory.fromDocument('1', DOC) };
    step(state, AGENT, { op: 'write', id: W1, changes: [{ kind: 'delete', id: A }] });
    same(state);
    const back = step(state, PERSON, undo(W1));
    same(state);
    step(state, PERSON, ...back);
    same(state);
    step(state, PERSON, {
      op: 'review',
      refs: [{ id: W1, parts: [0] }],
      outcome: 'kept',
    });
    same(state);
    expect(state.doc.written).toBeUndefined();
  });

  it('undoes a change that came back from the merge state, whatever order it gives members in', () => {
    const state: State = { doc: DOC, crdt: loroFactory.fromDocument('1', DOC) };
    step(state, AGENT, {
      op: 'write',
      id: W1,
      changes: [
        {
          kind: 'update',
          id: A,
          sources: [{ path: 'a.md', sha256: 'a'.repeat(64), checkedAt: AGENT.at }],
          link: { href: '../shop/Shop.mapora' },
        },
      ],
    });
    state.doc = loroFactory.join('9', state.crdt.exportSnapshot()).project();
    const undone = apply(state.doc, [undo(W1)], PERSON);
    if (!undone.ok) throw new Error(undone.error.message);
    expect(state.doc.formatVersion).toBe('0.11.0');
    expect(undone.document.topics.find((t) => t.id === A)!.sources).toBeUndefined();
    expect(undone.document.topics.find((t) => t.id === A)!.link).toBeUndefined();
  });

  it('keeps both when a person undoes one write while the agent makes another', () => {
    const one: State = { doc: DOC, crdt: loroFactory.fromDocument('1', DOC) };
    step(one, AGENT, {
      op: 'write',
      id: W1,
      changes: [{ kind: 'update', id: A, text: 'Agent' }],
    });
    const crdt = loroFactory.join('2', one.crdt.exportSnapshot());
    const two: State = { doc: crdt.project(), crdt };
    step(one, PERSON, undo(W1));
    step(two, AGENT, {
      op: 'write',
      id: W2,
      changes: [{ kind: 'update', id: B, note: 'more' }],
    });
    one.crdt.importBytes(two.crdt.exportSnapshot());
    two.crdt.importBytes(one.crdt.exportSnapshot());
    const merged = one.crdt.project();
    expect(serialiseDocument(two.crdt.project())).toBe(serialiseDocument(merged));
    expect(merged.topics.find((t) => t.id === A)!.text).toEqual(
      DOC.topics.find((t) => t.id === A)!.text,
    );
    expect(unreviewed(merged).map((e) => e.proposal)).toEqual([W2]);
  });
});
