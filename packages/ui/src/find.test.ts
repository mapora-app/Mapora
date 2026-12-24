import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type TopicId,
} from '@mapora/core';
import { findTopics, foldForSearch, stepMatch } from './find.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-22T10:00:00.000Z' as Instant };

/** root -> A (-> A1, A2), B; created out of order so order keys, not array order, decide. */
function tree(): { doc: MaporaDocument; ids: Record<string, TopicId> } {
  const base = syntheticDocument({ topics: 1 });
  const ids: Record<string, TopicId> = {
    root: base.root,
    a: 't_0000000000000000000000000a' as TopicId,
    b: 't_0000000000000000000000000b' as TopicId,
    a1: 't_00000000000000000000000a01' as TopicId,
    a2: 't_00000000000000000000000a02' as TopicId,
  };
  const ops: Operation[] = [
    { op: 'patchTopic', id: base.root, patch: { text: [{ t: 'Plan' }] } },
    {
      op: 'createTopic',
      id: ids.b!,
      parent: base.root,
      index: 0,
      patch: { text: [{ t: 'Budžet' }] },
    },
    // Inserted BEFORE b, so it reads first though it was made second.
    {
      op: 'createTopic',
      id: ids.a!,
      parent: base.root,
      index: 0,
      patch: { text: [{ t: 'Na čekanju' }] },
    },
    {
      op: 'createTopic',
      id: ids.a2!,
      parent: ids.a!,
      index: 0,
      patch: { text: [{ t: 'Second' }] },
    },
    {
      op: 'createTopic',
      id: ids.a1!,
      parent: ids.a!,
      index: 0,
      patch: { text: [{ t: 'First' }], note: [{ t: 'Ask about the  BUDGET' }] },
    },
  ];
  const result = apply(base, ops, CTX);
  if (!result.ok) throw new Error(result.error.message);
  return { doc: result.document, ids };
}

describe('find', () => {
  it('folds case, accents and spacing the way people type', () => {
    expect(foldForSearch('Na Čekanju')).toBe('na cekanju');
    expect(foldForSearch('Résumé   draft\n')).toBe('resume draft ');
    expect(foldForSearch('Đurđevdan')).toBe('durdevdan');
  });

  it('matches names and notes, in reading order, not creation order', () => {
    const { doc, ids } = tree();
    expect(findTopics(doc, 'CEKANJU').map((m) => m.id)).toEqual([ids.a]);
    // "budzet" in a name, "budget" in a note - each its own match.
    expect(findTopics(doc, 'budzet')).toEqual([
      { id: ids.b, inName: true, inNote: false },
    ]);
    expect(findTopics(doc, 'budget')).toEqual([
      { id: ids.a1, inName: false, inNote: true },
    ]);
    expect(findTopics(doc, 'budget', { notes: false })).toEqual([]);
    // Reading order: a, then a's children in order, then b.
    expect(findTopics(doc, 's').map((m) => m.id)).toEqual([ids.a1, ids.a2]);
    expect(findTopics(doc, 'e').map((m) => m.id)).toEqual([ids.a, ids.a1, ids.a2, ids.b]);
    expect(findTopics(doc, '   ')).toEqual([]);
  });

  it('steps forward and back from where the selection is, going round', () => {
    const { doc, ids } = tree();
    const matches = findTopics(doc, 'e'); // a, a1, a2, b
    expect(stepMatch(doc, matches, undefined, 1, false)).toBe(0);
    expect(stepMatch(doc, matches, undefined, -1, false)).toBe(3);
    expect(stepMatch(doc, matches, ids.a1, 1, false)).toBe(2);
    expect(stepMatch(doc, matches, ids.a1, -1, false)).toBe(0);
    expect(stepMatch(doc, matches, ids.b, 1, false)).toBe(0); // round the end
    expect(stepMatch(doc, matches, ids.a, -1, false)).toBe(3); // round the start
    // Typing on: the selection still matches, so it stays.
    expect(stepMatch(doc, matches, ids.a1, 1, true)).toBe(1);
    // From a topic that is not a match: the next one after it.
    expect(stepMatch(doc, matches, ids.root, 1, true)).toBe(0);
    expect(stepMatch(doc, [], ids.a, 1, true)).toBe(-1);
  });
});
