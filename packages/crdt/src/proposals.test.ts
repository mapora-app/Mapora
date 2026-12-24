/**
 * Proposals through the CRDT: byte-for-byte duality through proposing,
 * accepting and undoing, and an agent proposing on one replica while a
 * person settles on another.
 */
import { describe, expect, it } from 'vitest';
import {
  apply,
  diffToEffects,
  serialiseDocument,
  syntheticDocument,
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
  at: '2026-11-03T10:30:00.000Z' as Instant,
};
const AGENT: OpContext = {
  actor: 'agent:claude' as ActorRef,
  at: '2026-11-03T10:10:00.000Z' as Instant,
};
const DOC = syntheticDocument({ topics: 3 });
const P1 = `p_${'1'.repeat(26)}` as ProposalId;
const P2 = `p_${'2'.repeat(26)}` as ProposalId;
const NEW = `t_${'n'.repeat(26)}` as TopicId;

function step(
  state: { doc: MaporaDocument; crdt: CrdtDocument },
  ctx: OpContext,
  ...operations: Operation[]
): readonly Operation[] {
  const result = apply(state.doc, operations, ctx);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  state.crdt.applyEffects(diffToEffects(state.doc, result.document));
  state.doc = result.document;
  return result.inverse;
}

const same = (crdt: CrdtDocument, doc: MaporaDocument): void =>
  expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(doc));

const add = (parent: TopicId, id: TopicId, text: string) =>
  ({ kind: 'add', parent, topic: { id, text, task: { due: '2026-11-20' } } }) as never;

describe('proposals through the CRDT', () => {
  it('projects exactly the document: proposed, accepted, undone', () => {
    const state = { doc: DOC, crdt: loroFactory.fromDocument('1', DOC) };
    step(state, AGENT, {
      op: 'propose',
      id: P1,
      changes: [
        add(DOC.root, NEW, 'New'),
        { kind: 'update', id: DOC.root, note: null, task: { progress: null } },
      ],
    });
    same(state.crdt, state.doc);
    const inverse = step(state, PERSON, {
      op: 'settle',
      id: P1,
      parts: [0],
      outcome: 'accepted',
    });
    same(state.crdt, state.doc);
    expect(state.doc.topics.some((t) => t.id === NEW)).toBe(true);
    step(state, PERSON, ...inverse);
    same(state.crdt, state.doc);
    expect(state.doc.proposals?.[P1]?.parts.every((p) => p.outcome === undefined)).toBe(
      true,
    );
    // Seeded from a document holding proposals, too.
    same(loroFactory.fromDocument('2', state.doc), state.doc);
  });

  it('keeps both when an agent proposes on one replica while a person settles on another', () => {
    const a = { doc: DOC, crdt: loroFactory.fromDocument('1', DOC) };
    step(a, AGENT, { op: 'propose', id: P1, changes: [add(DOC.root, NEW, 'New')] });
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    // The person accepts P1 in the app; meanwhile the agent proposes P2.
    step(b, PERSON, { op: 'settle', id: P1, parts: [0], outcome: 'accepted' });
    step(a, AGENT, {
      op: 'propose',
      id: P2,
      changes: [{ kind: 'update', id: DOC.root, text: 'Centre' }],
    });
    b.crdt.importBytes(a.crdt.exportSince(undefined));
    a.crdt.importBytes(b.crdt.exportSince(undefined));
    const merged = a.crdt.project();
    expect(serialiseDocument(merged)).toBe(serialiseDocument(b.crdt.project()));
    expect(merged.proposals?.[P1]?.parts[0]?.outcome).toBe('accepted');
    expect(merged.proposals?.[P2]?.parts[0]?.outcome).toBeUndefined();
    expect(merged.topics.some((t) => t.id === NEW)).toBe(true);
  });
});
